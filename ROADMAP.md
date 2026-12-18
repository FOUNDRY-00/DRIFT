# DRIFT Roadmap

This file tracks repository execution status. The master build directive remains the source for full phase requirements.

| Phase | Scope | Status |
|---|---|---|
| 00 | Governance and architecture | Initial repository documents established; review open |
| 01 | Workspace, configuration, logging, errors, shared types, versioning, dependencies, CI, formatting, static analysis, tests | Implementation committed; acceptance open pending verified lockfile and clean locked build |
| 02 | Bootstrap, module registration, internal contracts, API and event lifecycles, persistence and transactions, tasks, health, shutdown | Merged to main; CI and live PostgreSQL integration verified |
| 03 | Accounts and authentication | Implementation underway on phase-03/accounts-authentication; CI and PostgreSQL acceptance pending |
| 04–20 | Platform capabilities, clients, infrastructure, security, and release | Not started |

## Phase 01 completion gate

Phase 01 remains open until the dependency checksum discrepancy is resolved from trusted registry metadata, Cargo.lock is generated from a clean verified build, locked tests pass, and the acceptance report records actual evidence.

## Phase 02 completion gate

Phase 02 remains open until formatting, Clippy, workspace tests, PostgreSQL migration and transaction integration tests, startup/shutdown behavior, and the acceptance report all pass in CI.
