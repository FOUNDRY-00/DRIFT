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


