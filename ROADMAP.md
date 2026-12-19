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
| 08 | Realtime infrastructure (WebSocket gateway, auth, sequencing, resume/replay, presence sync, backpressure, limits, broker contract) | Implemented on the Node.js/TypeScript runtime (`InProcessRealtimeBroker`); see docs/phases/PHASE-08-ACCEPTANCE.md |
| 09 | Voice and video (session orchestration, WebRTC signaling, moderation, leases, ICE/TURN config) | Implemented on the Node.js/TypeScript runtime (`media_mode: "mesh"`); see docs/phases/PHASE-09-ACCEPTANCE.md |
| 10 | File and media management (object storage adapter, binary upload validation, quotas, signed URLs, message attachments) | Implemented on the Node.js/TypeScript runtime (`LocalDiskObjectStorage`); see docs/phases/PHASE-10-ACCEPTANCE.md |
| 11 | Notifications (inbox, mention/reply/relationship/invite/role triggers, preferences, mutes, channel read state, realtime sync) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-11-ACCEPTANCE.md |
| 12 | Search and discovery (unified search, message/channel/community/user search, enriched public discovery) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-12-ACCEPTANCE.md |
| 13 | Roles and permission evaluation (catalog, inheritance, category/member overrides, effective traces, role defaults/reorder, audit log) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-13-ACCEPTANCE.md |
| 14 | Moderation and safety (bans, timeouts, warnings, slowmode, bulk purge, safety rules, abuse reports, moderation logs) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-14-ACCEPTANCE.md |
| 15–20 | Admin, SDKs, plugins, observability, deployment, and release | Not started |

## Phase 01 completion gate

Phase 01 remains open until the dependency checksum discrepancy is resolved from trusted registry metadata, Cargo.lock is generated from a clean verified build, locked tests pass, and the acceptance report records actual evidence.

## Phase 02 completion gate

Phase 02's implementation and CI/PostgreSQL verification gate passed before merge to main. Additional production hardening remains tracked in its acceptance report.
