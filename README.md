# DRIFT

DRIFT is an independently designed communication, community, collaboration, and enterprise platform.

This repository is the canonical source for DRIFT platform code. Development proceeds in verified phases; a phase is not complete until implementation, tests, documentation, and acceptance checks pass.

## Engineering status

- Phase 00 — Initial repository governance and architecture documentation established; governance review remains open.
- Phase 01 — Initial Rust workspace and shared foundation implementation committed.
- Phase 01 acceptance — Pending execution of CI. No successful remote build is claimed yet.

## Layout

- crates/drift-foundation — cross-cutting configuration, errors, identifiers, telemetry, and version metadata.
- .github/workflows — automated formatting, lint, and test checks.
- docs/phases — phase acceptance evidence.

## Build locally

Requirements: stable Rust, Cargo, rustfmt, and Clippy.

    cargo fmt --all -- --check
    cargo clippy --workspace --all-targets --all-features -- -D clippy::all
    cargo test --workspace --all-features

## Runtime configuration

| Variable | Default | Meaning |
|---|---|---|
| DRIFT_SERVICE_NAME | drift | Service identity |
| DRIFT_ENVIRONMENT | development | development, test, or production |
| DRIFT_BIND_ADDRESS | 127.0.0.1:8080 | Reserved application bind address |
| DRIFT_LOG_FILTER | info | Tracing filter directives |
| DRIFT_SHUTDOWN_GRACE_SECS | 30 | Graceful shutdown budget, 1–300 seconds |

Configuration is parsed and validated before use. Secrets are excluded from this foundation model.

## Engineering documents

See ARCHITECTURE.md, ROADMAP.md, SECURITY.md, DEPENDENCIES.md, CONTRIBUTING.md, LICENSE-DECISION.md, CHANGELOG.md, and docs/phases/PHASE-01-ACCEPTANCE.md.
