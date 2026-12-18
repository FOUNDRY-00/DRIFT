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
- Realtime fan-out and multi-node synchronization remain Phase 08; media/attachments remain Phase 10; search/indexing remains Phase 12. Voice channel transport is not introduced here.
