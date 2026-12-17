# ADR 0002: Core Platform Runtime Boundaries

- Status: Accepted for Phase 02 implementation
- Date: 2026-12-17

## Context

Phase 02 requires bootstrap, module registration, internal service contracts, API versioning, request and event lifecycles, database abstraction and transactions, background tasks, health endpoints, and graceful shutdown. DRIFT is a modular monolith; the runtime must not force premature service extraction.

## Decisions

1. Keep one Rust process and one Cargo workspace package boundary for the platform runtime.
2. Use Axum over Tokio for the versioned HTTP server and asynchronous request handling.
3. Use PostgreSQL through SQLx as the initial persistence adapter. Keep application modules dependent on object-safe Database and DatabaseTransaction contracts rather than the concrete pool.
4. Apply versioned SQL migrations before binding the HTTP listener.
5. Use typed in-process service registration and explicit module lifecycle hooks. Validate dependencies and start in topological order; stop in reverse order.
6. Use a process-local Tokio broadcast event bus with versioned envelopes and correlation IDs. It is explicitly non-durable; a transactional outbox is deferred until a domain workflow needs it.
7. Supervise long-running tasks through a process-owned cancellation token and bounded join/drain behavior.
8. Keep liveness separate from readiness. Readiness includes PostgreSQL connectivity; liveness does not.
9. Generate server-side request IDs, return them to clients, and use them to correlate logs and completion events.
10. Keep database credentials outside the general DriftConfig structure and never log the connection string.

## Consequences

- Axum, Tokio, SQLx, and their transitive dependencies become operational dependencies and must be reviewed for license, update, and vulnerability impact.
- PostgreSQL is required for the initial executable; tests may use fake Database implementations for deterministic unit coverage.
- Event consumers in this phase are in-process only and can miss events while disconnected.
- Modules are independently testable and have explicit contracts, but are not separate deployable services.
- Durable events, authentication, authorization, rate limiting, public business endpoints, and distributed coordination remain out of scope for Phase 02.
