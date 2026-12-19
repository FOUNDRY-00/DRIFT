# DRIFT Roadmap

This file tracks repository execution status. The master build directive remains the source for full phase requirements. Status below describes the current implementation baseline; it is not a production-readiness claim.

| Phase | Scope | Status |
|---|---|---|
| 00 | Governance and architecture | Initial repository documents established; review and governance closure remain open |
| 01 | Workspace, configuration, logging, errors, shared types, versioning, dependencies, CI, formatting, static analysis, tests | Core implementation exists; acceptance remains open pending a verified lockfile and clean locked build |
| 02 | Bootstrap, module registration, internal contracts, API and event lifecycles, persistence and transactions, tasks, health, shutdown | Implemented and merged to main; CI and live PostgreSQL integration previously verified; current integrated-head regression run still required |
| 03 | Accounts and authentication | Core account/session lifecycle merged to main; email verification, recovery, MFA/OAuth and operational hardening remain open |
| 04 | Users and relationships | Core profiles, relationships, blocks, privacy and preferences implemented; full cross-feature privacy regression verification remains open |
| 05 | Communities and workspaces | Core workspace/community lifecycle implemented; current integrated-head regression verification remains open |
| 06 | Channels and permissions | Core channel and permission implementation merged to main; acceptance report contains stale pending-verification text that must be reconciled with current-head CI evidence |
| 07 | Messaging and conversations | Core durable text messaging implemented and PR #6 merged to main; reactions, mentions, richer thread semantics and additional abuse controls remain outside the current implementation |
| 08 | Realtime presence and synchronization | Process-local hub foundation present on the integrated remediation branch; authenticated transport, database leases, durable replay and multi-node delivery remain open |
| 09 | Notifications and durable inbox (provisional scope) | Notification foundation present on the integrated remediation branch; scope must be reconciled with the master directive; service/API, event producers, outbox, privacy integration and acceptance tests remain open |
| 10 | Avatar uploads and media storage | Media metadata lifecycle foundation present on the integrated remediation branch; object storage, upload API, scanning, delivery and cleanup remain open |
| 11–20 | Platform capabilities, clients, infrastructure, security, and release | Not started |

## Phase 01 completion gate

Phase 01 remains open until the historical dependency checksum discrepancy is resolved from trusted registry metadata, a lockfile is generated from a clean verified build, locked tests pass, and the acceptance report records actual evidence. Do not hand-edit or bypass checksum validation.

## Phase 02 completion gate

Phase 02's implementation and CI/PostgreSQL verification gate passed before merge to main. Re-run the checks on the integrated remediation branch and keep any additional production hardening tracked separately.

## Integration note

Phases 08–10 are present on `work/phase-01-10-remediation`, which is based on `phase-10/media-storage`. Their presence on that branch does not mean they are merged to `main` or accepted as complete.