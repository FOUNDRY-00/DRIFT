# Phase 02 — Core Platform Architecture Acceptance

## Scope from the master build directive

- Application bootstrap.
- Module registration.
- Internal service contracts.
- API versioning.
- Request lifecycle.
- Event lifecycle.
- Database abstraction.
- Transaction management.
- Background task execution.
- Health endpoints.
- Graceful shutdown.

## Implemented in this phase branch

- [x] Rust application entry point with validated foundation configuration.
- [x] PostgreSQL connection pool, startup connectivity check, and embedded schema migrations.
- [x] Object-safe database and transaction contracts with parameter-bound command execution and JSON reads.
- [x] Typed service registry with duplicate and missing-service detection.
- [x] Module registration, dependency validation, deterministic topological startup, rollback on startup failure, and reverse-order shutdown.
- [x] Versioned /api/v1 health routes.
- [x] Request correlation IDs, response version headers, structured request logs, and completion events.
- [x] Versioned event envelopes with correlation IDs, bounded broadcast fan-out, and process-local sequence numbers.
- [x] Supervised background tasks with cooperative cancellation, join/error collection, and bounded shutdown.
- [x] Liveness independent of dependencies and readiness gated on PostgreSQL connectivity.
- [x] SIGINT/Ctrl-C and Unix SIGTERM graceful shutdown handling.
- [x] Unit and router tests for service contracts, event ordering, module ordering, task cancellation, SQL statement validation, and health behavior.
- [x] Ignored live PostgreSQL integration test for schema migration, parameterized writes, committed reads, and rollback behavior.
- [x] CI PostgreSQL service and explicit execution of the database integration test.

## Verification status

Implementation is committed to the phase branch. Acceptance remains pending until the branch CI run completes successfully. No successful compiler, lint, unit-test, or database-integration result is claimed before the workflow reports it.

## Operational contract

- Set DRIFT_DATABASE_URL to a PostgreSQL connection string before starting the executable.
- Set DRIFT_TEST_DATABASE_URL when running the ignored PostgreSQL integration test.
- Existing DRIFT_* foundation variables continue to configure service identity, environment, bind address, tracing, and shutdown grace.
- The database URL is not stored in DriftConfig and is never emitted in startup logs.
- PostgreSQL migrations are applied before the HTTP listener binds.
- GET /api/v1/health/live reports process liveness.
- GET /api/v1/health/ready returns 200 only when PostgreSQL responds to a health query; otherwise it returns 503.
- The in-process event bus is bounded and ephemeral. It is not a durable broker, event store, or transactional outbox.
- Background tasks must observe the supervisor cancellation token and finish within the process shutdown budget.
- API version v1 is explicit in route paths and response headers.

## Remaining limitations and next gates

1. Run branch CI and resolve every compiler, lint, unit-test, and integration-test failure.
2. Verify module rollback behavior with an injected startup failure and dependency-cycle test.
3. Exercise shutdown under active HTTP requests and non-cooperative background tasks.
4. Add request-body limits, timeout policy, and API error envelopes before exposing non-health endpoints.
5. Add durable event delivery/outbox only with the domain transaction design that requires it.
6. Resolve the Phase 01 Cargo.lock checksum integrity gate independently; do not bypass checksum verification.

No production deployment, multi-node event delivery, durable queue, authentication, authorization, or distributed transaction guarantee is claimed.
