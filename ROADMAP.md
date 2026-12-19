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
| 15 | Enterprise features (organizations, custom roles, linked workspaces, security policies, compliance, retention, legal holds, audit exports, SSO config, SCIM provisioning) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-15-ACCEPTANCE.md |
| 16 | Client applications (DRIFT web client, responsive layout, themes, accessibility, realtime sync, offline-aware queue, device/session management; desktop/Android/iOS documented as future native targets) | Implemented on the Node.js/TypeScript + React/Vite runtime; see docs/phases/PHASE-16-ACCEPTANCE.md |
| 17 | Platform APIs and SDKs (developer apps, scoped API tokens, signed webhooks, plugin manifests, OpenAPI 3.1, zero-dependency TypeScript SDK) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-17-ACCEPTANCE.md |
| 18 | Infrastructure and scaling (atomic snapshot persistence, LRU/TTL cache, tiered rate limiting, concurrency/event-loop load shedding, supervised tasks, probes, Prometheus metrics, Docker/Nginx/K8s manifests) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-18-ACCEPTANCE.md |
| 19 | Security and reliability hardening (RFC 6238 TOTP MFA, single-use backup codes, offline recovery keys, email verification, brute-force lockouts, strict CORS/CSP security headers, Idempotency-Key replay, circuit breakers, platform security posture audit) | Implemented on the Node.js/TypeScript runtime; see docs/phases/PHASE-19-ACCEPTANCE.md |
| 20 | Release | Released (v1.0.0 GA) on Node.js/TypeScript runtime; see docs/phases/PHASE-20-ACCEPTANCE.md and docs/RELEASE.md |

## Phase 01 completion gate

Phase 01 remains open until the dependency checksum discrepancy is resolved from trusted registry metadata, Cargo.lock is generated from a clean verified build, locked tests pass, and the acceptance report records actual evidence.

## Phase 02 completion gate

Phase 02's implementation and CI/PostgreSQL verification gate passed before merge to main. Additional production hardening remains tracked in its acceptance report.
