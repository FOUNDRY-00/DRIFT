# ADR 0008 — Realtime Presence and Synchronization

- Status: Accepted for Phase 08 foundation
- Date: 2026-12-18

## Context

Phase 04 introduced a PostgreSQL-backed 90-second presence lease. Phase 07 completed durable channel messages and explicitly deferred realtime fan-out. Phase 08 needs a transport-independent coordination boundary that can model multiple authenticated devices and publish ordered state changes without coupling domain modules to WebSocket details.

## Decision

- Add a transport-independent RealtimeHub to drift-platform.
- Track independently authenticated sessions per account; never store bearer credentials in the hub.
- Derive account presence from all connected sessions. A user becomes offline only when the final session disconnects.
- Bound concurrent sessions per account and subscriber queues.
- Publish versioned, uniquely identified, process-sequenced presence events.
- Keep the hub process-local and explicitly treat it as a first implementation stage, not a multi-node bus or durable event log.
- Require callers to authenticate session identifiers and enforce privacy, relationship, workspace, and channel authorization before event fan-out.
- Keep PostgreSQL presence leases as the durable source of truth until a shared adapter and reconciliation strategy are implemented.

## Consequences

The core state machine can be unit-tested independently of network transport. Slow subscribers are isolated by bounded broadcast queues and must recover from lag through an authoritative state refresh. Process restarts discard hub-local sessions; clients must reconnect and re-authenticate. Cross-node delivery, WebSocket lifecycle, lease reconciliation, audience filtering, and replayable message synchronization remain explicit Phase 08 acceptance gates.

## Security

The hub accepts account IDs only from trusted server-side callers. It does not authenticate tokens, decide who may see a presence record, or authorize channel membership. Those checks remain mandatory at the transport/API boundary. Presence activity is user-controlled text with strict length and blank-value validation.
