# ADR 0008: Realtime Infrastructure and Event Gateway

## Status

Accepted for Phase 08 implementation (Node.js/TypeScript runtime on `InProcessRealtimeBroker`).

## Context

Phases 02–07 established REST APIs, identity/session management, privacy-aware profiles and presence leases, communities, role/override-based channel permissions, and idempotent messaging. Clients previously had to poll HTTP endpoints for new messages, channel/role changes, relationship updates, and presence changes.

Phase 08 requires a first-party realtime gateway supporting connection lifecycle, authentication, session routing, versioned event envelopes, event sequencing, reconnection/replay, delivery acknowledgments, privacy-filtered presence fan-out, backpressure, connection limits, and a multi-node coordination boundary.

## Decision

1. **First-party WebSocket gateway (`WS /api/v1/realtime`)**
   - Mounted on the same HTTP server port (`3000` by default) via explicit HTTP `upgrade` routing.
   - Uses `ws` (`noServer: true`, `maxPayload: 16 KiB`, `perMessageDeflate: false` to avoid compression memory amplification).
   - Rejects bearer tokens supplied in query parameters (`token`, `access_token`) with HTTP `400` to prevent leakage in access logs.

2. **Authentication and immediate session revocation**
   - Accepts the existing Phase 03 opaque bearer token either via `Authorization: Bearer <token>` on HTTP upgrade or via an `identify` frame within a 10-second handshake timeout.
   - Re-validates session liveness (expiry, revocation, active account status) on every inbound command frame and during periodic heartbeat sweeps.
   - Connects `IdentityService` revocation hooks so logout revokes matching sockets/resume records immediately and password changes revoke every active socket/resume record for that account (close code `4001`).

3. **Versioned event envelopes and sequencing**
   - Every server dispatch uses `{ op: "dispatch", v: "v1", event_id, seq, topic, timestamp, correlation_id, community_id, channel_id, data }`.
   - Internal routing fields (`origin_node`, `target_account_ids`) are stripped before serialization to clients.
   - Sequences are strictly monotonic within the node; a bounded replay buffer (1,024 envelopes) supports short-window reconnection via `resume`.

4. **Single source of truth for authorization and privacy**
   - Channel subscriptions, live broadcasts, and replay delivery all evaluate `canViewChannelInStore`, matching the Phase 06 REST permission model (owner bypass, legacy admin bits, role inheritance, deny-then-allow channel overrides).
   - Unauthorized channel or community subscriptions return a non-disclosing `not_found` error.
   - Permission, role, ownership, archive, delete, leave, and removal mutations immediately revalidate or evict affected subscribers and notify them via `channel.revoked` or `community.revoked`.
   - Presence fan-out evaluates `filterPresenceForViewer` per recipient and re-checks bilateral blocks during replay so private or blocked status never leaks.

5. **Backpressure, rate limiting, and connection bounds**
   - Global connection cap: `1,000` concurrent sockets (`503` on upgrade when exceeded).
   - Per-account connection cap: `8` concurrent sockets (close code `4004`).
   - Per-connection subscription cap: `200` combined channel/community subscriptions.
   - Inbound frame rate limit: `30` frames per `10s` sliding window (close code `4008`).
   - Outbound backpressure cap: `256 KiB` `bufferedAmount` (close code `4009`).
   - Heartbeat sweep every `30s` with ping/pong liveness detection and graceful shutdown close code `4010`.

6. **Multi-node coordination boundary**
   - `RealtimeBroker` abstracts publish/subscribe fan-out between nodes.
   - This runtime ships `InProcessRealtimeBroker` for single-node execution.
   - Future horizontally scaled deployments can plug in a Redis, NATS, or PostgreSQL `LISTEN/NOTIFY` adapter behind `RealtimeBroker` without changing gateway authorization, framing, or client contracts.

## Consequences

- Real-time delivery works end-to-end with zero third-party communication platform dependencies.
- Clients receive deterministic `seq` cursors and idempotent `event_id` identifiers, enabling safe reconnection and de-duplication.
- Because the AI Studio runtime uses an in-memory store and `InProcessRealtimeBroker`, cross-process replay, durable outbox guarantees, and multi-node sequencing are deferred until backed by PostgreSQL and a distributed `RealtimeBroker` adapter.
- Per-viewer `presence.updated` envelopes share the bounded node replay buffer; high-scale deployments should partition presence fan-out separately from channel event replay.
