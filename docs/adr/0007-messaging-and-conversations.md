# ADR 0007 — Durable Channel Messaging

- Status: Proposed for review with Phase 07
- Date: 2026-12-18
- Decision owners: DRIFT platform maintainers

## Context

Phase 06 established workspace-scoped channels and server-side channel permissions, but intentionally left text-message persistence and delivery to a later phase. Message writes must honor current channel visibility and posting policy, survive process restarts, support retries without duplicate sends, and preserve moderation history without retaining deleted message bodies.

## Decision

Implement messaging as a first-party module in the existing modular monolith.

1. Store messages in PostgreSQL with explicit workspace and channel ownership.
2. Require active workspace membership and effective channel permissions on every read and mutation. Text writes require SEND_MESSAGES; announcement writes also require MANAGE_MESSAGES; voice channels reject text messages.
3. Use client-generated UUID nonces scoped to author and channel for idempotent message creation. A matching retry returns the original message; a different payload with the same nonce conflicts.
4. Support replies only within the same channel and use deterministic bounded cursor pagination ordered by (created_at, id).
5. Allow authors to edit and soft-delete their messages. Members with MANAGE_MESSAGES may moderate other authors' messages.
6. Retain deleted message tombstones to preserve timeline and reply references while clearing the body.
7. Write message lifecycle audit events in the same transaction as the message mutation. Audit metadata never includes message content.
8. Keep the messaging module dependent on the Channels module and use the existing Database / DatabaseTransaction contracts.

## Consequences

- PostgreSQL is the durable source of truth; the in-process event bus is not used as a delivery guarantee.
- Channel permission changes are enforced on subsequent message operations without trusting client-provided role state.
- Message history survives membership removal; the author account is retained while message records exist.
- Realtime delivery, message reactions, media/attachments, voice transport, and search indexing remain separate capabilities.
