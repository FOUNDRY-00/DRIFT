# ADR 0009 — Durable In-App Notifications

- Status: Proposed
- Date: 2026-12-18

## Scope assumption

The repository roadmap does not contain the original Phase 09 master-directive scope. This ADR proposes notifications as the next platform capability after Phase 08 realtime synchronization and before the explicitly documented Phase 10 media/attachments milestone. It must be reconciled with the master directive before merge.

## Decision

- PostgreSQL is the durable source of truth for in-app notification inboxes.
- Notifications reference recipient, optional actor, typed resource, opaque JSON payload, creation time, and read time.
- A recipient-scoped optional dedupe key makes retries idempotent.
- Preferences support a global in-app switch and muted notification types.
- Realtime delivery is a best-effort projection of committed durable notifications; clients can always recover from the inbox API.
- Notification generation must be performed by trusted domain services after authorization and business rules have been evaluated. Never accept arbitrary actor identity or recipient lists from untrusted clients.
- Payloads must contain minimal display metadata, never credentials, message bodies, or private profile fields.
- Inbox queries must be recipient-scoped, bounded, and cursor-paginated.

## Consequences

This schema establishes durable storage and query indexes. It does not yet provide notification-producing domain hooks, inbox APIs, preference APIs, retention jobs, or outbox-backed realtime fan-out. Those remain acceptance gates.
