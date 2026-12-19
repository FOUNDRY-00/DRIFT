# DRIFT Architecture

## Architectural baseline

DRIFT begins as a modular monolith. Modules own their data and expose explicit Rust interfaces. Independently deployable services are introduced only when operational evidence justifies extraction.

## Phase 01 foundation boundary

The drift-foundation crate owns cross-cutting primitives only:

- Typed runtime configuration and validation.
- Shared error classification.
- Opaque platform identifiers.
- Process-wide tracing setup.
- Build version metadata.

It does not own domain behavior, persistence, networking, identity workflows, or application startup.

## Phase 02 platform runtime

The drift-platform crate owns process orchestration and infrastructure adapters:

- Application bootstrap validates configuration, installs telemetry, connects PostgreSQL, applies migrations, registers modules, and starts the HTTP listener.
- Module contracts define registration, startup, and shutdown hooks. The registry validates dependency declarations, starts in topological order, rolls back partial startup, and stops in reverse order.
- ServiceRegistry provides explicit typed in-process contracts. Modules do not discover each other through global mutable state.
- The HTTP API is versioned under /api/v1. Request middleware generates a correlation ID, adds response headers, emits structured request logs, and publishes a completion event.
- Database and DatabaseTransaction are object-safe persistence boundaries. PostgreSQL is the first adapter; parameter values are bound separately from developer-owned SQL text.
- SQLx migrations are embedded and applied before the listener binds.
- EventBus provides bounded process-local broadcast with versioned envelopes, unique event IDs, sequence numbers, timestamps, and optional correlation IDs. It is not durable.
- TaskSupervisor owns background tasks and coordinates cancellation and bounded joining.
- Liveness is independent of dependencies; readiness checks PostgreSQL.

## Phase 03 identity module

The identity module owns account registration, password credentials, bearer sessions, and identity lifecycle audit records. It is registered through the Phase 02 module lifecycle and depends on the platform database interface rather than the SQLx pool.

- Accounts use normalized unique email addresses and public account projections that never include credential material.
- Passwords are stored as Argon2id hashes and are processed on Tokio's blocking pool.
- Sessions use opaque 256-bit random bearer tokens. Only token digests are persisted; expiry and revocation are checked against PostgreSQL.
- Password changes revoke every active session for that account.
- Identity lifecycle audit events are durable PostgreSQL records and exclude secrets.
- The API exposes registration, login, logout, current-account, and password-change routes under /api/v1.

Email verification delivery, password recovery, MFA, federation, role/permission authorization, and trusted-edge rate limiting are intentionally separate capabilities. Unverified accounts are marked explicitly; workflows requiring proof of email ownership must check that flag.

## Dependency direction

Application and domain modules may depend on foundation contracts and platform interfaces. Foundation must not depend on domain modules. Cyclic dependencies and business rules in shared utilities are prohibited. The platform runtime owns adapters; future domain modules own their data and repository contracts.

## Technology decisions

- Backend language: stable Rust.
- HTTP runtime: Axum on Tokio.
- Persistence: PostgreSQL through SQLx, behind a DRIFT-owned database interface.
- API: DRIFT-owned versioned REST routes.
- Event lifecycle: in-process broadcast in this phase; durable delivery requires a future outbox design.
- PostgreSQL, HTTP framework, and async runtime selection is recorded in ADR 0002.
- The configured bind address is now used by the Phase 02 executable; it is no longer metadata-only.

## Evolution rules

1. Add modules only with a defined responsibility and owner.
2. Prefer in-process contracts before distributed services.
3. Record consequential technology and protocol decisions as ADRs.
4. Review ownership, failure modes, observability, security, and migration impact before adding infrastructure.
5. Keep external dependencies replaceable where practical.


## Phase 04 users and relationships

The users module depends on identity and owns public profile metadata, usernames, contact relationships, blocks, privacy controls, client preferences, and expiring presence leases. It uses the Phase 02 database contract and registers through the typed module lifecycle.

- Profile projections exclude email addresses and credential material.
- Username uniqueness is enforced in PostgreSQL as well as validated in application code.
- Contact requests are directional; accepted relationships are mutual.
- Relationship mutations lock account rows in deterministic UUID order. Blocks remove requests and accepted relationships in the same transaction.
- Profile and presence reads enforce privacy and bilateral block visibility.
- Presence is a 90-second database lease. Phase 08 owns realtime fan-out and multi-node synchronization.
- Phase 04 stores only validated HTTPS avatar references. Phase 10 owns uploads, media processing, storage, and signed access.


## Phase 07 messaging module

The messaging module owns durable channel message persistence and message lifecycle policy. It depends on the Channels module and uses the platform database contract; authorization is re-evaluated from current workspace membership, role grants, and channel overrides on every request.

- Messages are workspace- and channel-scoped records. Composite foreign keys prevent a message author from being outside the workspace and prevent replies from crossing channel boundaries.
- Message creation uses client-generated idempotency nonces unique to an author/channel pair. Replays with identical payloads return the existing message; changed payloads conflict.
- Timeline reads use bounded cursor pagination ordered by (created_at, id). The API returns messages chronologically within each page.
- Edit and delete operations are restricted to the author or a member with MANAGE_MESSAGES. Deletes are soft deletes, retaining tombstones and references.
- Message audit records are durable and transactional, and deliberately omit message content.
- The HTTP API exposes send, list, edit, and delete endpoints under the workspace/channel route hierarchy.
- Realtime fan-out and multi-node synchronization are implemented in Phase 08; media/attachments remain Phase 10; search/indexing remains Phase 12. Voice channel transport is not introduced here.


## Phase 08 realtime infrastructure

The realtime gateway (`WS /api/v1/realtime`, `GET /api/v1/realtime/status`) attaches directly to the platform HTTP listener and shares authorization and privacy logic with REST services.

- Authentication reuses Phase 03 bearer tokens via the `Authorization` header on upgrade or an `identify` frame within 10 seconds. Query-string tokens are rejected to protect access logs.
- Revocation hooks on `IdentityService` immediately terminate matching WebSocket connections and invalidate resume sessions on logout and password change.
- Event envelopes carry version `v1`, unique `event_id`, monotonic `seq`, `topic`, `timestamp`, and optional `correlation_id`, with internal routing metadata stripped prior to client delivery.
- Subscription, live broadcast, and replay authorization all call `canViewChannelInStore`; presence broadcasts and replays enforce `filterPresenceForViewer` and bilateral blocks.
- Connection, subscription, frame size, inbound rate, and outbound buffer limits protect gateway stability.
- `RealtimeBroker` defines the multi-node pub/sub boundary. The current runtime ships `InProcessRealtimeBroker` behind this contract; multi-node deployments can substitute a Redis, NATS, or PostgreSQL `LISTEN/NOTIFY` adapter.


## Phase 09 voice and video orchestration

The voice module (`src/voice.ts`) coordinates standards-based WebRTC voice, video, and screen-share sessions across REST endpoints and the Phase 08 WebSocket gateway.

- Permissions reuse `evaluateChannelPermissionInStore` (`VIEW_CHANNEL`, `CONNECT`, `SPEAK`, `MANAGE_MEMBERS`) across REST and signaling paths.
- SDP/ICE signaling frames (`offer`, `answer`, `ice_candidate`, `renegotiate`) are schema- and size-validated (`12 KiB` SDP, `2 KiB` ICE candidate), relayed strictly between active co-participants in the same session, and excluded from the replay buffer and logs.
- Participation uses 90-second leases swept automatically alongside disconnect cleanup and permission/membership/session revocation hooks.
- Optional STUN/TURN relay URLs and HMAC-SHA1 TURN credentials are loaded strictly from server environment variables (`DRIFT_STUN_URLS`, `DRIFT_TURN_URLS`, `DRIFT_TURN_SHARED_SECRET`). No external communication platform or embedded SFU daemon is required at runtime; SFU forwarding remains an optional future media-plane adapter behind `media_mode: "mesh" | "sfu"`.


## Phase 10 file and media management

The media module (`src/media.ts`) owns first-party file storage, upload validation, quota enforcement, signed access URLs, safe delivery headers, and message attachment linking.

- Storage sits behind `ObjectStorageAdapter` (`put`, `get`, `delete`); single-node execution ships `LocalDiskObjectStorage` with UUID-only object keys, strict base-directory confinement, atomic temp-file rename, and owner-only permissions (`0o600`/`0o700`).
- `POST /api/v1/media/upload` authenticates before buffering raw binary bodies under `DRIFT_MEDIA_MAX_FILE_BYTES`, leaving the global `16 KiB` JSON body cap intact across all JSON endpoints.
- Uploaded content is checked against a scope-aware MIME allowlist, magic-byte signatures, and per-account quotas, and served with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and appropriate `Content-Disposition`.
- Short-lived HMAC-SHA256 signed URLs (`crypto.timingSafeEqual`) or scope-authorized bearer requests govern binary downloads. Deleting media soft-marks metadata, unlinks the stored object, frees quota immediately, and publishes `media.deleted`.
- Message creation accepts up to 5 active, unlinked, caller-owned `channel_attachment` IDs scoped to the target channel and folds them into the idempotency fingerprint.


## Phase 11 notifications and unread state

The notification module (`src/notifications.ts`) owns first-party notification records, user preference and mute settings, and per-channel unread tracking.

- Event triggers convert verified domain actions (channel `@mentions`, message replies, contact requests/acceptances, community invitations, role assignments, and ownership transfers) into bounded per-account notification records while suppressing self-pings, bilateral blocks, and muted scopes.
- Channel-scoped notifications and unread summaries re-evaluate active membership, `VIEW_CHANNEL`, and deleted-message state on every query and WebSocket replay so revoked access never discloses hidden channel activity.
- `ChannelReadStateRecord` tracks monotonic `last_read_seq` and `last_read_message_id` pointers per `(account, channel)` pair and fans out `notification.*` and `channel.read.updated` events strictly to the owner's active sessions.


## Phase 12 search and discovery

The search module (`src/search.ts`) provides first-party query parsing, relevance ranking, and multi-scope discovery over messages, channels, communities, and user profiles.

- Queries are normalized and tokenized into bounded word terms (`1..128` characters, max `10` terms) without constructing dynamic regular expressions.
- Message and channel search enforce live workspace membership and `VIEW_CHANNEL` permissions, excluding deleted messages and archived channels, and returning non-disclosing `404` for unauthorized scope filters.
- Public community discovery exposes only active public communities with member, active-channel, and recent-message counts; user search enforces bilateral block exclusion and `profile_visibility` rules (`public` or mutual `friends`).


## Phase 13 roles and permission evaluation

The permission evaluation module (`src/permissions.ts`) and shared evaluator in `src/channels.ts` govern role management, permission introspection, and deterministic inheritance across the platform:

- Channel permissions resolve across four layered tiers: workspace role base (`@everyone`, assigned roles, legacy admin compatibility) -> category role overrides -> channel role overrides -> per-member channel overrides, with owner/`ADMINISTRATOR` bypass and `MANAGE_CHANNELS` `VIEW_CHANNEL` retention applied consistently across REST, WebSocket, voice, media, notifications, and search.
- Non-owner `MANAGE_ROLES` actors are constrained to roles strictly below their highest assigned position, cannot grant `ADMINISTRATOR`, and cannot grant channel/category/member `allow` override bits they do not hold.
- `@everyone` permissions remain customizable without changing `is_default` or `position: 0`, and permission audit logs are gated behind `VIEW_AUDIT_LOG` / `ADMINISTRATOR` / owner.


## Phase 14 moderation and safety

The moderation and safety module (`src/moderation.ts`) owns workspace sanctions, automated message safety policies, channel slowmode, bulk purge, abuse reports, and moderation audit feeds:

- Moderation hierarchy prevents targeting self, workspace owner, or members with equal or higher role positions unless the actor is the workspace owner.
- Workspace bans immediately remove membership, roles, member overrides, and timeouts, revoke pending invitations, purge recent authored messages when requested, evict live WebSocket and voice connections, and block public join, invitation issuance, and invitation acceptance.
- Member timeouts restrict active participation across subsystems (`MessageService.send`/`edit`, `MediaService.upload` channel attachments, and `VoiceService.join`/voice eviction) while allowing read-only observation until expiry or manual clearance.
- Channel slowmode enforces per-`(channel, account)` send intervals (`429`) after idempotent replay resolution and exempts owners, `ADMINISTRATOR`, `MANAGE_MESSAGES`, and `MANAGE_CHANNELS`.
- Safety policies evaluate normalized literal substrings and unique `@username` mention caps without dynamic regular expressions; violations either reject or reject with automatic `safety_rule` warnings recorded without logging raw blocked text.
- Safety reports prevent self-reporting and duplicate active reports while returning non-disclosing `404` on inaccessible targets or private workspaces.


## Phase 15 enterprise features

The enterprise module (`src/enterprise.ts`) provides organization-level governance spanning linked workspaces:

- Organizations group communities under explicit deployment modes (`self_hosted`, `dedicated`, `sovereign`), an 11-bit enterprise permission catalog, seeded system roles (`Security Admin`, `Compliance Officer`), and non-escalating custom roles.
- Organization security policies enforce private-only workspace visibility, organization-member-only joins/invitations, and email domain allowlists directly inside `CommunityService`, `EnterpriseService`, and SCIM provisioning routes.
- Active legal holds block message deletion (`MessageService.delete`), bulk deletion (`ModerationService.bulkDeleteMessages`), workspace deletion (`CommunityService.delete`), workspace unlinking, and retention sweeps; ban message purges skip held messages.
- Audit exports produce redacted `json` or `ndjson` bundles with SHA-256 integrity digests (`X-Drift-Export-Sha256`).
- OIDC/SAML SSO provider registration requires `https://` endpoints without embedded credentials or private/loopback/internal hosts and keeps only SHA-256 secret fingerprints. SCIM v2 provisioning endpoints authenticate strictly with constant-time-verified, SHA-256-hashed `drift_scim_*` tokens bound to one organization.


## Phase 16 client applications

The DRIFT web client (`/client`) is a first-party React + TypeScript + Tailwind CSS v4 application bundled with Vite into `dist/client` and served by Express alongside `/api/v1` and `WS /api/v1/realtime`.

- `GET /` serves the web application; the JSON API index is served at `GET /api/v1`. `Cache-Control: no-store` applies strictly to `/api/*` responses.
- Bearer session tokens remain strictly in runtime memory (never `localStorage`/`sessionStorage`), and WebSocket connections authenticate via `identify` frames rather than query strings.
- Device & session management (`GET /api/v1/accounts/me/sessions`, `DELETE /api/v1/accounts/me/sessions/:session_id`, `POST /api/v1/accounts/me/sessions/revoke-others`) exposes sanitized device labels and last-active timestamps and immediately revokes live WebSocket sessions.
- Offline-aware behavior queues outbound messages in memory with idempotent `client_nonce` UUIDs for automatic retry on reconnect.
- Desktop (Tauri), Android, and iOS clients are documented future native targets sharing the exact same `/api/v1` HTTP and `WS /api/v1/realtime` contracts.


## Phase 17 platform APIs and SDKs

The platform module (`src/platform.ts`) exposes DRIFT's first-party extensibility layer:

- Developer applications own scoped `drift_pat_*` API tokens stored strictly as SHA-256 hashes, verified via `crypto.timingSafeEqual`, rate-limited per token (`120 req/min`), and gated by explicit scopes and optional workspace confinement.
- Outgoing workspace webhooks enforce strict HTTPS/SSRF rules and sign payloads with `X-Drift-Signature: t=<unix>,v1=<hmac-sha256>`. Secrets are returned only on creation or rotation.
- Workspace plugins register semver manifests, requested capabilities, optional HTTPS endpoints, and unique workspace slash commands.
- `/api/v1/platform/openapi.json` publishes the OpenAPI 3.1 contract, and `sdk/drift-sdk.ts` provides a zero-dependency TypeScript SDK with Web Crypto signature verification.


## Phase 18 infrastructure and scaling

The infrastructure layer (`src/infrastructure.ts`) hardens DRIFT for stateful single-node durability and horizontal multi-replica deployment:

- `PersistenceDriver` (`FileSnapshotPersistenceDriver`) exports and restores schema-versioned `InMemoryStore` snapshots atomically with SHA-256 checksums (`timingSafeEqual`) and bounded checkpoint history.
- `CacheAdapter` (`InProcessCacheStore`) provides bounded LRU + TTL read-through caching for hot unauthenticated/public endpoints with automatic mutation invalidation.
- `TieredRateLimiter` and `LoadShedder` protect `/api/v1/*` routes using per-tier sliding windows, trusted-proxy IP resolution, in-flight request caps, and `perf_hooks` event-loop lag monitoring while keeping `/api/v1/health/{live,ready,startup}` exempt.
- `TaskSupervisor` orchestrates periodic maintenance sweeps and snapshot checkpoints with cooperative cancellation and graceful shutdown draining (`SIGTERM`/`SIGINT`).
- Operator-gated `/api/v1/infra/*` endpoints expose node status, Prometheus metrics, task execution, snapshots, and cache invalidation; `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf`, and `deploy/k8s-deployment.yaml` package containerized scaling deployments.

## Security and Reliability Hardening (Phase 19)

`src/security.ts` and `src/identity.ts` enforce defense-in-depth protections across authentication, browser transport boundaries, and state mutations:

- **TOTP MFA & Account Recovery**: `IdentityService` stores Base32 TOTP secrets with step-replay guards (`last_used_step`), single-use SHA-256 backup recovery codes, and `drift_rk_*` offline recovery keys. Account recovery revokes all active bearer sessions and WebSocket connections atomically.
- **Brute-Force Protection**: `AuthLockoutManager` enforces per-account lockout windows across login and recovery endpoints alongside IP-tiered rate limiting.
- **Browser Hardening**: `server.ts` applies `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`, strict API/HTML `Content-Security-Policy` headers, and explicit `DRIFT_ALLOWED_ORIGINS` validation (`403 origin_not_allowed`).
- **Mutation Replay & Fault Isolation**: `IdempotencyManager` provides SHA-256 payload-verified `Idempotency-Key` replay (`409` on mismatch), while `CircuitBreakerRegistry` isolates snapshot persistence failures and powers `GET /api/v1/security/posture`.

## Release and Lifecycle Operations (Phase 20 — `v1.0.0` GA)

- **Canonical Release Metadata**: `PLATFORM_VERSION` (`1.0.0`) and `RELEASE_CHANNEL` (`ga`) in `src/config.ts` synchronize `package.json`, OpenAPI 3.1 (`1.0.0 (v1)`), `sdk/drift-sdk.ts`, `GET /api/v1/release`, `/api/v1/health/live`, and `/api/v1/infra/status`.
- **Verification Gate & Packaging**: `npm run verify` (`npm run lint && npm run build && npm test`) enforces static checks, server/client production compilation, and `tests/release.test.ts` before CI passes or `.github/workflows/release.yml` packages checksummed release tarballs (`SHA256SUMS.txt`). Operational procedures and rollback instructions live in `docs/RELEASE.md`.
