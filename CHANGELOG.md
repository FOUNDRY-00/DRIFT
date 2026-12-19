# Changelog

## 1.0.0 (2026-12-19)

- Promoted DRIFT to `1.0.0` GA (`PLATFORM_VERSION = "1.0.0"`, `RELEASE_CHANNEL = "ga"`) across `package.json`, `src/config.ts`, OpenAPI 3.1 metadata (`1.0.0 (v1)`), and `sdk/drift-sdk.ts` (`DRIFT_SDK_VERSION` + `DriftClient.getReleaseInfo()`).
- Added unauthenticated release manifest endpoint `GET /api/v1/release` and included `version` and `release_channel` fields across `/api/v1`, `/api/v1/health/live`, and `/api/v1/infra/status`.
- Added automated `node:test` release verification suite (`tests/release.test.ts`, `npm test`, `npm run verify`) covering versioning, identity/MFA/recovery/lockouts, workspaces/messaging/enterprise compliance, OpenAPI/SDK webhook verification, atomic snapshot persistence, idempotency replay, circuit breakers, and security posture.
- Updated `.github/workflows/ci.yml` to enforce `npm test` alongside lint and build, and added `.github/workflows/release.yml` for tag-driven (`v*.*.*`) release artifact packaging and `SHA256SUMS.txt` checksum generation.
- Published `docs/RELEASE.md` (v1.0.0 GA release & operations runbook), ADR 0020 (`docs/adr/0020-platform-release-v1.md`), `docs/phases/PHASE-20-ACCEPTANCE.md`, and updated `README.md`, `ROADMAP.md`, `ARCHITECTURE.md`, and `docs/API.md`.

## Unreleased

- Added Phase 04 user profiles, normalized usernames, profile visibility, and validated avatar references.
- Added contact requests, friend relationships, blocking, privacy controls, and durable user audit events.
- Added user preferences and database-backed expiring online/activity presence leases.
- Added authenticated versioned user and relationship API routes and PostgreSQL integration coverage.

- Added the Phase 02 platform runtime crate and executable.
- Added typed module registration, dependency ordering, service contracts, and reverse-order shutdown.
- Added versioned API health endpoints and request correlation middleware.
- Added versioned in-process event envelopes and bounded event fan-out.
- Added PostgreSQL persistence contracts, transaction boundaries, and embedded schema migrations.
- Added supervised background task cancellation and draining.
- Added phase 02 architecture decision and acceptance documentation.
- Established formatting, Clippy, and workspace test CI for the Rust workspace.

## Phase 01

- Established the Rust workspace and drift-foundation crate.
- Added typed environment configuration and validation.
- Added shared error and opaque identifier types.
- Added structured JSON tracing initialization.
- Added formatting, Clippy, and test CI workflow.
- Added initial architecture, security, dependency, contribution, roadmap, and licensing documentation.


## Unreleased — Phase 05

- Added first-party public/private communities and workspaces with unique slugs and privacy-aware reads.
- Added membership, public join, leave, member listing/removal, and ownership transfer.
- Added seven-day account-bound invitations with expiry, decline, block checks, and uniqueness constraints.
- Added bounded public discovery, workspace settings, archive/restore, and owner-controlled soft deletion.
- Added durable transactional community audit events and authenticated versioned API routes.
- Added PostgreSQL migration, community module, architecture decision, API reference, security documentation, and acceptance criteria.


## Unreleased — Phase 06

- Added channel categories and text, announcement, and voice channel metadata with archive/restore lifecycle.
- Added community-scoped custom roles, inherited @everyone permissions, member role assignments, and role hierarchy checks.
- Added channel-level allow/deny overrides with non-escalating permission scope and server-side visibility enforcement.
- Added authenticated channel, category, role, assignment, and override APIs with transactional audit events.
- Added PostgreSQL schema migration, architecture decision, API reference, security policy, roadmap, and phase acceptance record.


## Unreleased — Phase 07

- Added durable channel messages with same-workspace membership and channel referential integrity.
- Added authenticated send, cursor-paginated timeline, reply, edit, and soft-delete operations.
- Added idempotent message creation using client-generated nonces and conflict detection for mismatched retries.
- Added server-side channel visibility/send permission checks and announcement publisher restrictions.
- Added author/moderator message controls and transactional audit events that exclude message content.
- Added messaging module lifecycle integration, PostgreSQL migration, API documentation, and integration coverage.


## Unreleased — Phase 08

- Added first-party WebSocket realtime gateway (`WS /api/v1/realtime`) and authenticated `GET /api/v1/realtime/status` endpoint.
- Added bearer header and `identify`-frame authentication (with query-string token rejection), handshake timeout, heartbeat sweep, and immediate revocation on logout and password change.
- Added versioned `dispatch` event envelopes with monotonic sequencing, `ack` tracking, bounded replay buffer, and permission-rechecked `resume` recovery.
- Added live fan-out for messaging, channels, categories, roles, permissions, communities, profiles, privacy, relationships, and privacy-filtered presence synchronization.
- Added immediate subscription revalidation and eviction (`channel.revoked` / `community.revoked`) on permission, membership, and lifecycle changes.
- Added global/per-account connection limits, subscription caps, frame size caps, sliding-window rate limiting, and outbound backpressure disconnects.
- Added replaceable `RealtimeBroker` multi-node coordination contract with `InProcessRealtimeBroker` for single-node execution.
- Added ADR 0008, Phase 08 acceptance report, and updated API/architecture documentation.


## Unreleased — Phase 09

- Added first-party voice and video session orchestration (`src/voice.ts`) with one active session per voice channel, one active channel per account, 90-second leases, and automatic empty-session cleanup.
- Added authenticated REST routes for ICE server config, active session listing, join/leave, self media state updates (`self_muted`, `self_deafened`, `video_enabled`, `screen_sharing`), and moderation (`server_muted`, `server_deafened`, `kick`).
- Added WebSocket signaling operations (`voice.join`, `voice.leave`, `voice.heartbeat`, `voice.state.update`, `voice.signal`) with ephemeral point-to-point SDP/ICE relay excluded from replay buffer and logs.
- Added shared `evaluateChannelPermissionInStore` helper enforcing `VIEW_CHANNEL`, `CONNECT`, `SPEAK`, and `MANAGE_MEMBERS`, plus immediate `voice.revoked` eviction on permission, role, membership, lifecycle, logout, or password-change events.
- Added environment-validated STUN/TURN configuration (`DRIFT_STUN_URLS`, `DRIFT_TURN_URLS`, `DRIFT_TURN_SHARED_SECRET`) with short-lived HMAC-SHA1 TURN credential generation.
- Added ADR 0009, Phase 09 acceptance report, and updated API/architecture documentation.


## Unreleased — Phase 10

- Added replaceable `ObjectStorageAdapter` contract and `LocalDiskObjectStorage` implementation with UUID-only object keys, path-confinement checks, and atomic writes (`0o600`/`0o700`).
- Added authenticated raw binary upload (`POST /api/v1/media/upload`) while keeping the global `16 KiB` JSON body limit on all other routes.
- Added strict MIME allowlisting, magic-byte validation, UTF-8/no-NUL text checks, PNG/GIF header dimension extraction, filename sanitization, and per-file/avatar/account quotas.
- Added short-lived HMAC-SHA256 signed download URLs (`timingSafeEqual` verification), permission-checked metadata/signing/bearer access, safe delivery headers (`nosniff`, `default-src 'none'; sandbox`, `Content-Disposition`), and deletion/purge with quota reclamation.
- Added optional `attachment_ids` linking (max 5) on channel messages with idempotency fingerprint integration and live `media.uploaded` / `media.deleted` realtime events.
- Added ADR 0010, Phase 10 acceptance report, and updated API/roadmap/architecture documentation.


## Unreleased — Phase 11

- Added first-party notification service (`src/notifications.ts`) covering `@username` mentions (capped at 20 per message), message replies, friend requests/acceptances, workspace invitations, role assignments, and ownership transfers.
- Added cursor-paginated notification inbox, single/bulk mark-read, dismissal, preference toggles, community/channel muting, and aggregated unread message/mention summaries.
- Added monotonic per-channel read-state tracking (`PUT /api/v1/communities/:slug/channels/:channel_id/read`) and WebSocket `notification.read` / `channel.read` sync operations.
- Enforced bilateral block suppression, deleted-message filtering, and `VIEW_CHANNEL` re-verification across inbox reads, unread counts, and `resume` replay.
- Added ADR 0011, Phase 11 acceptance report, and updated API/roadmap/architecture documentation.


## Unreleased — Phase 12

- Added first-party search and discovery service (`src/search.ts`) with deterministic tokenization, relevance scoring, contextual snippets, and bounded pagination.
- Added authenticated REST endpoints for unified search (`/api/v1/search`), message search (with author/attachment/channel/workspace filters), channel search, public community search/discovery, and privacy-respecting user search.
- Enforced live `VIEW_CHANNEL`, active workspace membership, deleted-message exclusion, public visibility rules, bilateral blocks, and `profile_visibility` across every search path.
- Added ADR 0012, Phase 12 acceptance report, and updated API/roadmap/architecture documentation.


## Unreleased — Phase 13

- Added first-party permission catalog and evaluation service (`src/permissions.ts`) with explainable workspace/channel effective bitsets and flag verification.
- Upgraded `evaluateChannelPermissionInStore` to evaluate deterministic multi-layer inheritance (`workspace base -> category role -> channel role -> channel member`) consistently across all HTTP, WebSocket, voice, media, notification, and search paths.
- Added category role overrides, member-specific channel overrides, override listing endpoints, atomic custom role reordering, configurable `@everyone` baseline permissions, role member rosters, and `VIEW_AUDIT_LOG`-gated permission audit history.
- Enforced allow-bit non-escalation checks on category, channel, and member overrides, and cleaned up orphaned overrides on category/role deletion and member departure.
- Added ADR 0013, Phase 13 acceptance report, and updated API/roadmap/architecture documentation.


## Unreleased — Phase 14

- Added first-party moderation and safety engine (`src/moderation.ts`) with role-hierarchy-enforced workspace bans (plus invite/membership removal, message purge window, and real-time eviction), timed timeouts, and warnings.
- Added channel slowmode cooldowns (`0..21600s`, HTTP `429`), atomic single-channel bulk message purges (`2..100` IDs), and automatic realtime `message.deleted` fan-out.
- Added workspace safety rules supporting normalized literal blocked terms (`reject` / `reject_and_warn` automatic warnings) and per-message mention limits across `MessageService.send` and `MessageService.edit`.
- Added cross-subsystem runtime enforcement blocking banned accounts from public join/invites and blocking timed-out accounts from sending/editing messages, uploading channel attachments, and joining/staying in voice channels.
- Added non-disclosing abuse/safety reporting (`/api/v1/reports`, `/api/v1/reports/mine`, workspace moderation review queue) and filtered moderation audit logs (`/api/v1/communities/:slug/moderation/logs`).
- Added ADR 0014, Phase 14 acceptance report, and updated API/roadmap/architecture documentation.


## Unreleased — Phase 15

- Added first-party enterprise governance service (`src/enterprise.ts`) managing organizations (`self_hosted`, `dedicated`, `sovereign`), linked enterprise workspaces, custom enterprise RBAC roles, and seeded system roles (`Security Admin`, `Compliance Officer`).
- Added organization security policies (MFA/SSO flags, private-only workspaces, external-invite restriction, email domain allowlist, password/session policy) enforced inside `CommunityService`, `EnterpriseService`, and SCIM provisioning.
- Added retention policies, `dry_run`-capable retention sweeps, and active legal holds enforced across `MessageService.delete`, `ModerationService.bulkDeleteMessages`, `ModerationService.banMember`, `CommunityService.delete`, workspace unlinking, and retention sweeps.
- Added compliance configuration (residency region, classification, frameworks, DPA acceptance) and redacted `json`/`ndjson` audit exports with SHA-256 checksums (`X-Drift-Export-Sha256`).
- Added HTTPS/SSRF-validated OIDC/SAML SSO provider registration (storing only SHA-256 secret fingerprints) and org-scoped SCIM v2 provisioning (`/api/v1/scim/v2/Users`) using one-time SHA-256-hashed `drift_scim_*` tokens with realtime workspace revocation on deprovision.
- Added security posture scoring endpoint, ADR 0015, Phase 15 acceptance report, and updated API/roadmap/architecture documentation.


## Unreleased — Phase 16

- Added the first-party DRIFT web client (`/client`) built with React, TypeScript, Tailwind CSS v4, and Vite, served directly by Express (`GET /` serves HTML; API index moved to `GET /api/v1`).
- Added responsive 3-column workspace shell with mobile drawer, dual light/dark themes, compact mode, reduced-motion support, keyboard shortcuts, and accessible landmarks.
- Added views for messaging (replies, edits, deletes, signed attachments), voice channel orchestration, notifications & alert preferences, unified search & public workspace discovery, enterprise governance (security posture, linked workspaces, legal holds, audit exports), and account settings.
- Added first-party WebSocket client (`WS /api/v1/realtime`) using `identify` frame auth, `resume`, heartbeats, and live dispatch updates.
- Added offline-aware status banner and in-memory outbound message retry queue using idempotent `client_nonce` UUIDs.
- Added backend active device & session management (`GET /api/v1/accounts/me/sessions`, `DELETE /api/v1/accounts/me/sessions/:session_id`, `POST /api/v1/accounts/me/sessions/revoke-others`) with immediate revocation hooks.
- Documented desktop, Android, and iOS as future native targets sharing `/api/v1` and `WS /api/v1/realtime`.
- Added ADR 0016, Phase 16 acceptance report, and updated API/roadmap/architecture documentation.


## Unreleased — Phase 17

- Added first-party platform service (`src/platform.ts`) managing developer apps, least-privilege `drift_pat_*` API tokens (SHA-256 hashed, `timingSafeEqual` verified, rate-limited), workspace plugins/extensions, and OpenAPI 3.1 introspection (`/api/v1/platform/openapi.json`).
- Added HTTPS/SSRF-validated outgoing workspace webhooks with HMAC-SHA256 `X-Drift-Signature` signing, secret rotation, signed test pings, delivery logs, and automatic event emission on message, channel, and membership mutations.
- Added token-scoped Bot SDK endpoints under `/api/v1/platform/bot/*` enforcing scope checks, optional workspace scoping, and live channel permissions.
- Added zero-dependency first-party TypeScript SDK (`sdk/drift-sdk.ts`) with Web Crypto webhook signature verification and usage guide (`sdk/README.md`).
- Added Developer APIs tab in the DRIFT web client (`DeveloperView.tsx`) plus ADR 0017, Phase 17 acceptance report, and updated API/roadmap/architecture docs.


## Unreleased — Phase 18

- Added `InfraConfig` environment validation (`src/config.ts`) covering node identity, trusted proxy handling, concurrency caps, event-loop lag thresholds, auth/API rate limits, snapshot persistence, cache sizing, and optional `DRIFT_OPERATOR_TOKEN`.
- Added schema-versioned `InMemoryStore` snapshot serialization/restoration (`src/store.ts`) and atomic SHA-256-verified `FileSnapshotPersistenceDriver` (`src/infrastructure.ts`) with startup hydration and shutdown checkpoints.
- Added bounded `InProcessCacheStore`, `TieredRateLimiter` (`X-RateLimit-*` headers and `429`), `LoadShedder` (`monitorEventLoopDelay` + in-flight cap), and `TaskSupervisor` with graceful shutdown drain.
- Extended `/api/v1/health/{live,ready,startup}` probes and added RBAC-protected `/api/v1/infra/{status,metrics,tasks,snapshots,cache/purge}` endpoints with Prometheus exposition format.
- Added multi-stage non-root `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `deploy/nginx.conf`, and `deploy/k8s-deployment.yaml` (Deployment, Service, HPA, PDB), plus ADR 0018 and Phase 18 acceptance documentation.


## Unreleased — Phase 19

- Added first-party RFC 6238 TOTP two-factor authentication (`enroll`, `enable`, `disable`, `status`) with step-replay prevention and 8 single-use SHA-256-hashed backup recovery codes (`src/security.ts`, `src/identity.ts`).
- Added authenticated `drift_rk_*` offline recovery keys, `POST /api/v1/auth/recovery/confirm` (rotating password and revoking all sessions + WebSocket connections), and email verification workflows.
- Added `AuthLockoutManager` brute-force throttling (`429 auth_temporarily_locked`) with configurable thresholds (`DRIFT_AUTH_MAX_ATTEMPTS`, `DRIFT_AUTH_LOCKOUT_SECS`).
- Added strict security headers (`X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`, API and HTML `Content-Security-Policy`) and `DRIFT_ALLOWED_ORIGINS` origin allowlisting (`403 origin_not_allowed`).
- Added `Idempotency-Key` replay middleware (`X-Idempotency-Replayed`, `409 idempotency_conflict`), `CircuitBreakerRegistry` fault isolation, operator-gated `GET /api/v1/security/posture` + circuit breaker reset endpoint, and web client MFA/recovery settings & sign-in flows.
