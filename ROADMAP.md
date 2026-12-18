# DRIFT Roadmap

This file tracks repository execution status. The master build directive remains the source for full phase requirements.

| Phase | Scope | Status |
|---|---|---|
| 00 | Governance and architecture | Initial repository documents established; review open |
| 01 | Workspace, configuration, logging, errors, shared types, versioning, dependencies, CI, formatting, static analysis, tests | Implementation committed; acceptance open pending verified lockfile and clean locked build |
| 02 | Bootstrap, module registration, internal contracts, API and event lifecycles, persistence and transactions, tasks, health, shutdown | Merged to main; CI and live PostgreSQL integration verified |
| 03 | Accounts and authentication | Merged to main; CI and live PostgreSQL identity lifecycle tests passed; public-deployment hardening gates remain open |
| 04 | Users and relationships | Implementation CI-verified on phase-04/users-relationships; PR #3 ready for review; media uploads/realtime/discovery remain in their later phases |
| 05 | Communities and workspaces | Implementation underway on phase-05/communities-workspaces; CI and PostgreSQL acceptance pending; PR will stack on Phase 04 |
| 06–20 | Platform capabilities, clients, infrastructure, security, and release | Not started |

## Phase 01 completion gate

Phase 01 remains open until the dependency checksum discrepancy is resolved from trusted registry metadata, Cargo.lock is generated from a clean verified build, locked tests pass, and the acceptance report records actual evidence.

## Phase 02 completion gate

Phase 02's implementation and CI/PostgreSQL verification gate passed before merge to main. Additional production hardening remains tracked in its acceptance report.
