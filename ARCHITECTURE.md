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
