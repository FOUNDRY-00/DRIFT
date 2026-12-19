# Phase 08 — Realtime Presence and Synchronization Acceptance

## Scope

- Multi-device authenticated presence and session lifecycle.
- WebSocket transport with bounded connection resources.
- Heartbeats, stale connection cleanup, and lease reconciliation.
- Privacy-aware presence visibility and authorized workspace/channel audiences.
- Realtime message fan-out with ordered event identifiers.
- Reconnect recovery and explicit handling of subscriber lag.
- Graceful shutdown, observability, security review, and automated tests.
- Shared delivery/reconciliation for multi-instance deployment.

## Implemented foundation

- [x] Transport-independent RealtimeHub in drift-platform.
- [x] Multi-session account aggregation; online state remains while any session is connected.
- [x] Offline is derived only after the final session disconnects.
- [x] Idempotent session registration and bounded per-account session count (16).
- [x] Server-owned session IDs; no bearer token storage in the hub.
- [x] Account-wide online, idle, and do-not-disturb states; offline cannot be client-selected.
- [x] Activity text validation (1–128 Unicode characters after trimming).
- [x] Unique event IDs, process-local monotonic sequence, revisioned snapshots.
- [x] Bounded broadcast queue (512) with explicit lag semantics.
- [x] Unit tests for multi-device disconnect, invalid sessions/activity, and event publication.
- [x] Authenticated WebSocket upgrade using the existing bearer-session service (Authorization header; no bearer tokens in URLs).
- [x] Server-owned realtime session registration and disconnect cleanup for WebSocket connections.
- [x] WebSocket ping/pong keepalive and 90-second idle connection expiry.
- [x] Per-account (16) and process-wide (10,000) connection caps, with 16 KiB WebSocket frame/message limits.
- [x] ADR 0008 documenting boundaries and security responsibilities.

## Remaining acceptance gates

- [ ] Integrate connection lifecycle with PostgreSQL presence leases and privacy settings.
- [ ] Enforce bilateral block and profile visibility rules for presence audiences.
- [ ] Enforce current workspace membership and VIEW_CHANNEL before channel-scoped fan-out.
- [ ] Add heartbeats, stale-session sweeper, lease expiry reconciliation, and shutdown cancellation.
- [ ] Add realtime message events emitted only after the message transaction commits.
- [ ] Add reconnect cursor/replay semantics backed by durable event/outbox records.
- [ ] Add multi-instance shared fan-out and integration tests.
- [ ] Add load, backpressure, authorization regression, and PostgreSQL integration coverage.
- [ ] Verify formatting, Clippy, complete workspace tests, and live PostgreSQL acceptance.

## Architecture and operational limits

The current hub is process-local. Its event sequence is not globally ordered across processes, events are not durable, and a process restart clears active sessions. Broadcast receivers can report lag when their bounded queue overflows; clients must refresh authoritative state rather than assuming complete delivery. No production deployment or complete Phase 08 acceptance is claimed.

## Verification status

The initial foundation is committed on phase-08/realtime-presence. CI and live PostgreSQL verification are pending. Do not mark Phase 08 complete until every remaining acceptance gate above has evidence.
