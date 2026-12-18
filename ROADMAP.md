# DRIFT Roadmap

This file tracks repository execution status. The master build directive remains the source for full phase requirements.

| Phase | Scope | Status |
|---|---|---|
| 00 | Governance and architecture | Initial repository documents established; review open |
| 01 | Workspace, configuration, logging, errors, shared types, versioning, dependencies, CI, formatting, static analysis, tests | Implementation committed; acceptance open pending verified lockfile and clean locked build |
| 02 | Bootstrap, module registration, internal contracts, API and event lifecycles, persistence and transactions, tasks, health, shutdown | Merged to main; CI and live PostgreSQL integration verified |
| 03 | Accounts and authentication | Merged to main; CI and live PostgreSQL identity lifecycle tests passed; public-deployment hardening gates remain open |
| 04 | Users and relationships | Merged to main in PR #3; CI and PostgreSQL acceptance verified; media uploads/realtime/discovery remain in their later phases |
| 05 | Communities and workspaces | Merged to main in PR #4; formatting, Clippy, workspace tests, and PostgreSQL integration verified |
| 06 | Channels and permissions | Merged to main in PR #5; implementation and PostgreSQL acceptance recorded in docs/phases/PHASE-06-ACCEPTANCE.md |
| 07 | Messaging and conversations | Implemented on phase-07/messaging; PR #6 open for review; formatting, Clippy, workspace tests, and PostgreSQL integration all pass |
| 08 | Realtime presence and synchronization | Foundation implemented on phase-08/realtime-presence; transport, persistence integration, replay, and multi-node acceptance remain open |\n| 09 | Notifications and durable inbox (provisional scope) | Foundation implemented on phase-09/notifications; authenticated API, producers, outbox, privacy integration, and CI remain open |\n| 10 | Avatar uploads and media storage | Metadata lifecycle foundation implemented on phase-10/media-storage; object storage, upload API, scanning, delivery, and cleanup remain open |\n| 11–20 | Platform capabilities, clients, infrastructure, security, and release | Not started |

## Phase 01 completion gate

Phase 01 remains open until the dependency checksum discrepancy is resolved from trusted registry metadata, Cargo.lock is generated from a clean verified build, locked tests pass, and the acceptance report records actual evidence.

## Phase 02 completion gate

Phase 02's implementation and CI/PostgreSQL verification gate passed before merge to main. Additional production hardening remains tracked in its acceptance report.
