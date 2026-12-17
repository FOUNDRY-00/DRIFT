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

## Dependency direction

Application and domain modules may depend on foundation contracts. Foundation must not depend on domain modules. Cyclic dependencies and business rules in shared utilities are prohibited.

## Technology baseline

- Backend language: stable Rust.
- Package and dependency boundary: Cargo workspace.
- PostgreSQL, HTTP framework, async runtime, and realtime transport are deferred to Phase 02 architecture evaluation.
- The configured bind address is metadata only; Phase 01 starts no listener.

## Evolution rules

1. Add modules only with a defined responsibility and owner.
2. Prefer in-process contracts before distributed services.
3. Record consequential technology and protocol decisions as ADRs.
4. Review ownership, failure modes, observability, security, and migration impact before adding infrastructure.
5. Keep external dependencies replaceable where practical.
