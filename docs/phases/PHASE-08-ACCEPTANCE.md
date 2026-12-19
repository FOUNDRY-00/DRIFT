# Phase 08 Acceptance Report — Realtime Infrastructure

## Status

**Implemented & verified on the Node.js/TypeScript runtime** (`InMemoryStore` + `InProcessRealtimeBroker`).
Multi-node distributed transport (Redis/NATS/PostgreSQL `LISTEN/NOTIFY`) and durable outbox replay remain future deployment adapters behind the `RealtimeBroker` interface.

## Delivered Capabilities

- **Realtime gateway (`WS /api/v1/realtime`)** attached directly to the main HTTP listener with explicit `upgrade` routing and clean shutdown (`4010`).
- **Authenticated status endpoint (`GET /api/v1/realtime/status`)** reporting protocol version, node ID, limits, current sequence, and caller/global connection counts.
- **Connection lifecycle & authentication**:
  - Protocol `hello` frame on connect.
  - Authentication via `Authorization: Bearer <token>` on upgrade or `identify` frame within 10 seconds (`4002` on timeout).
  - Query-string bearer tokens (`token`, `access_token`) rejected at HTTP upgrade (`400`).
  - Immediate socket and resume-session revocation on logout and password change (`4001`).
  - Per-command session liveness checks and 30-second heartbeat ping/pong sweep.
- **Versioned event envelopes & sequencing**:
  - `dispatch` envelopes carry `v`, `event_id`, monotonic `seq`, `topic`, `timestamp`, `correlation_id`, `community_id`, `channel_id`, and `data`.
  - Internal routing metadata (`origin_node`, `target_account_ids`) is stripped prior to transmission.
  - Duplicate `message.created` events are suppressed on idempotent REST retries (reused `client_nonce`).
- **Reconnection, replay, and delivery acknowledgments**:
  - `ack` tracks highest acknowledged `seq` per connection.
  - `resume` validates active session, matching account and session hash, and replay window (`REPLAY_BUFFER_SIZE = 1024`, `RESUME_SESSION_TTL_MS = 5m`).
  - Re-attached subscriptions and replayed envelopes are strictly re-authorized against current permissions and block state; expired windows return `resume_expired`.
- **Presence synchronization & privacy**:
  - Inbound `presence.update` refreshes the 90-second presence lease and returns `presence.ack`.
  - Both REST and WebSocket presence updates fan out privacy-filtered `presence.updated` envelopes using the shared `filterPresenceForViewer` rule.
- **Authorization & live revocation**:
  - `channel.subscribe` and `community.subscribe` reuse `canViewChannelInStore` and workspace membership checks, returning non-disclosing `not_found` when denied.
  - Role edits/deletions/assignments, channel permission overrides, channel archiving, ownership transfers, member removals, leaves, and community archive/delete immediately revalidate or evict affected subscribers and emit `channel.revoked` / `community.revoked`.
- **Backpressure, limits & abuse protection**:
  - `MAX_FRAME_BYTES = 16 KiB`, `perMessageDeflate: false`, binary frames rejected (`4000`).
  - `MAX_GLOBAL_CONNECTIONS = 1000` (`503` on upgrade), `MAX_CONNECTIONS_PER_ACCOUNT = 8` (`4004`), `MAX_SUBSCRIPTIONS_PER_CONNECTION = 200`.
  - Sliding-window frame rate limit: `30` frames / `10s` (`4008`).
  - Outbound backpressure cap: `256 KiB` buffered (`4009`).
- **Multi-node coordination contract**:
  - `RealtimeBroker` interface decouples fan-out from gateway logic; `InProcessRealtimeBroker` ships as the single-node implementation.

## Verification Status

Passed on the Node.js/TypeScript runtime:
- `npm run build` (`tsc`) and `npm run lint` (`tsc --noEmit`): passed cleanly with zero errors.
- Live WebSocket + HTTP integration tests against `http://127.0.0.1:3000` / `ws://127.0.0.1:3000/api/v1/realtime`: passed for all checks:
  - Query-string `token` and `access_token` rejected with HTTP `400`.
  - Unauthenticated `GET /api/v1/realtime/status` rejected with `401`; authenticated status returned `v1` metadata and caller connection counts.
  - `hello`, `heartbeat` → `heartbeat_ack`, `identify` → `ready`, `Authorization: Bearer` header upgrade auth, and duplicate `resume` rejection (`already_authenticated`).
  - Non-member `channel.subscribe` returned non-disclosing `not_found`; authorized member subscribed successfully with case-normalized slug.
  - Live `message.created`, `message.updated`, and `message.deleted` events delivered with monotonic `seq`, `correlation_id`, and stripped internal routing fields; idempotent REST retries suppressed duplicate `message.created`.
  - Presence updates fanned out with privacy filtering and stopped reaching blocking users after a block.
  - Disconnect + `resume` replayed missed authorized messages cleanly with `resumed`.
  - Denying `VIEW_CHANNEL` on `@everyone` immediately emitted `channel.revoked` and stopped subsequent broadcasts.
  - Binary frames closed with `4000`; logout and password change immediately closed active sockets with `4001`.
- Dependency audit: skipped because no `package-lock.json` is committed in this workspace.

## Known Production Gaps (Explicitly Out of Scope for Single-Node Runtime)

1. `InProcessRealtimeBroker` delivers events only within a single Node.js process; horizontal scaling requires swapping in a distributed broker adapter.
2. Replay buffer (`1,024` envelopes) is in-memory and shared across topics, including per-viewer `presence.updated` dispatches; high-scale deployments should store durable message/event outboxes in PostgreSQL and separate presence fan-out.
3. No TLS termination inside the Node.js process; production deployments must terminate `wss://` at a trusted reverse proxy or edge gateway.
