# Phase 09 — Notifications Acceptance

> Provisional scope: the original master build directive's Phase 09 requirements were not available in the repository history inspected for this implementation. Reconcile this phase with that directive before merging.

## Objective

Provide durable, privacy-aware in-app notifications with recoverable inbox state and best-effort realtime delivery.

## Initial implementation slice

- [x] Create recipient-scoped notification persistence schema.
- [x] Add inbox and unread indexes for bounded recipient queries.
- [x] Add recipient-scoped idempotency key.
- [x] Add in-app preferences and muted notification types.
- [x] Record ADR 0009 and explicitly document current implementation boundaries.

## Remaining acceptance gates

- [ ] Implement typed notification domain service using Database/DatabaseTransaction contracts.
- [ ] Add authenticated, recipient-scoped inbox listing with stable cursor pagination.
- [ ] Add mark-one-read, mark-all-read, and unread-count operations.
- [ ] Add preference read/update API with strict allow-listed notification types.
- [ ] Generate notifications from authorized domain events (relationships, community/workspace invitations, membership changes, and messaging mentions) without trusting client-supplied actors.
- [ ] Add transactional outbox so notification persistence and event publication cannot diverge.
- [ ] Deliver committed notifications through Phase 08 transport with reconnect recovery from the durable inbox.
- [ ] Enforce privacy/block rules and avoid leaking hidden resource metadata.
- [ ] Add retention policy, bounded cleanup, metrics, tracing, and abuse controls.
- [ ] Add unit, API authorization, migration, idempotency, cursor, and PostgreSQL integration tests.
- [ ] Verify fmt, Clippy, complete workspace tests, and live PostgreSQL acceptance.

## Security invariants

- Every inbox read/write is scoped to the authenticated recipient.
- Actor identity is derived from trusted domain context, never request payload.
- Resource visibility is re-authorized before exposing resource details.
- Payloads are minimal display metadata; never store message content, secrets, or credentials.
- Repeated event delivery cannot create duplicate notifications when a dedupe key is supplied.
- Realtime delivery is not the source of truth; inbox state is durable.

## Verification

This first slice contains a migration and architecture documentation only. Domain service, APIs, event producers, outbox, tests, and CI verification remain incomplete. Phase 09 is not complete.
