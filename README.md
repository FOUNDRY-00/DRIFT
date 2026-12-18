# DRIFT

DRIFT is an independently designed communication, community, collaboration, and enterprise platform.

This repository is the canonical source for DRIFT platform code. Development proceeds in verified phases; a phase is not complete until implementation, tests, documentation, security review, and acceptance checks pass.

## Engineering status

- Phase 00 — Initial governance and architecture documents exist; governance review remains open.
- Phase 01 — Foundation implementation is present. Acceptance remains open because a verified Cargo.lock and clean locked build are outstanding.
- Phase 02 — Core platform runtime is merged to main; formatting, Clippy, workspace tests, and live PostgreSQL integration passed in CI.
- Phase 03 — Accounts and authentication are merged to main. Formatting, Clippy, workspace tests, and live PostgreSQL identity lifecycle tests passed in CI. Email verification, recovery, MFA, and trusted-edge rate limiting remain production gates.
- Phase 04 — Users and relationships are merged to main in PR #3. Formatting, Clippy, workspace tests, and live PostgreSQL integration tests passed in CI. Media uploads, realtime fan-out, and user discovery remain assigned to Phases 10, 08, and 12.
- Phase 05 — Communities and workspaces are merged to main in PR #4. Formatting, Clippy, workspace tests, and live PostgreSQL integration tests passed in CI.
- Phase 06 — Channels, categories, granular workspace roles, inherited permissions, and channel authorization are merged to main in PR #5.
- Phase 07 — Durable channel messaging, replies, pagination, editing, and moderation are implemented on branch phase-07/messaging; PR #6 is open for review and CI/PostgreSQL acceptance passes.

## Workspace layout

- crates/drift-foundation — cross-cutting configuration, errors, identifiers, telemetry, and version metadata.
- crates/drift-platform — application bootstrap, module lifecycle, API, events, persistence, health, task supervision, account identity, user relationships, communities/workspaces, channels, permission enforcement, and durable messaging.
- migrations — versioned PostgreSQL schema migrations embedded into the platform binary.
- docs/adr — architecture decision records.
- docs/phases — phase acceptance evidence.
- .github/workflows — automated formatting, lint, and test checks.

## Build and verify

Requirements: stable Rust 1.85 or newer, Cargo, rustfmt, and Clippy.

    cargo fmt --all -- --check
    cargo clippy --workspace --all-targets --all-features -- -D clippy::all
    cargo test --workspace --all-features

The live PostgreSQL integration test is intentionally ignored in the ordinary unit-test run. To execute it, set DRIFT_TEST_DATABASE_URL to a disposable PostgreSQL database and run:

    cargo test -p drift-platform --all-features -- --ignored

## Run the platform

A PostgreSQL instance is required. Set the connection string without placing it in source control:

    export DRIFT_DATABASE_URL='postgres://user:password@localhost:5432/drift'
    cargo run -p drift-platform

The process applies embedded migrations before binding the HTTP listener. Configure the listener and process behavior with the existing foundation variables:

| Variable | Default | Meaning |
|---|---|---|
| DRIFT_SERVICE_NAME | drift | Service identity |
| DRIFT_ENVIRONMENT | development | development, test, or production |
| DRIFT_BIND_ADDRESS | 127.0.0.1:8080 | HTTP listener address |
| DRIFT_LOG_FILTER | info | Tracing filter directives |
| DRIFT_SHUTDOWN_GRACE_SECS | 30 | Graceful shutdown budget, 1–300 seconds |
| DRIFT_DATABASE_URL | Required by platform runtime | PostgreSQL connection string; never logged |

## HTTP API

- GET /api/v1/health/live — process liveness; does not depend on PostgreSQL.
- GET /api/v1/health/ready — readiness; returns 503 when PostgreSQL is unavailable.
- POST /api/v1/auth/register — create an account and issue a bearer session.
- POST /api/v1/auth/login — authenticate credentials and issue a bearer session.
- POST /api/v1/auth/logout — revoke the presented bearer session.
- GET /api/v1/accounts/me — return the authenticated account.
- POST /api/v1/accounts/me/password — change the password and revoke all sessions.

Send protected requests with Authorization: Bearer <token>. Tokens are opaque, random, and shown only at session creation; the database stores only their SHA-256 digests. Sessions expire after seven days. Passwords use Argon2id and must contain 15–128 UTF-8 bytes. API JSON bodies are capped at 16 KiB and responses are marked no-store.

Responses include X-Request-Id and X-Drift-Api-Version headers. Account email addresses are not verified in this phase; the account response exposes email_verified=false until a later verification workflow completes. Public deployment requires TLS termination and trusted-edge throttling for registration and login.

## Engineering documents

See ARCHITECTURE.md, ROADMAP.md, SECURITY.md, DEPENDENCIES.md, CONTRIBUTING.md, LICENSE-DECISION.md, CHANGELOG.md, [API reference](docs/API.md), docs/adr, and docs/phases.


## Event delivery guarantees

The Phase 02 event bus is process-local broadcast with a bounded 1,024-message subscriber buffer. It does not persist events, replay missed history, or guarantee delivery across restarts. Consumers must handle lag notifications; security audit records and business-critical events must not rely on this bus.
