# Changelog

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


