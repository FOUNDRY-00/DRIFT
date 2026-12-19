# Phases 01–10 Remediation Work Plan

**Working branch:** `work/phase-01-10-remediation`  
**Baseline:** `phase-10/media-storage`  
**Status:** Active remediation; no phase is promoted to complete by this plan.

This plan turns the open acceptance gates in Phases 01–10 into implementation work. A phase is complete only when its required code, security invariants, automated tests, and clean CI evidence are present. Documentation checkboxes alone are not completion evidence.

## Execution rules

1. Preserve existing behavior and migrations; do not rewrite working subsystems without a demonstrated defect.
2. Implement in dependency order. Later phases may depend on earlier contracts, especially identity, authorization, persistence, and realtime delivery.
3. Every new endpoint must authenticate, authorize against current database state, validate bounded input, and avoid disclosing resources the caller cannot see.
4. Database state changes and durable event/outbox writes must share a transaction.
5. Tests must cover successful behavior, invalid input, unauthorized access, cross-tenant/resource isolation, retries/idempotency, and relevant failure paths.
6. Run formatting, Clippy, workspace tests, and PostgreSQL integration tests on the final branch head. Do not mark a gate passed without a recorded run.
7. Do not add a generated `Cargo.lock` unless it is produced and verified by a clean build using trusted registry checksums.

## Phase-by-phase work queue

| Phase | Existing state | Work required before acceptance |
|---|---|---|
| 01 — Foundation | Workspace, config, errors, IDs, versioning, tracing, CI exist. Locked dependency verification is unresolved. | Resolve the historical checksum discrepancy from trusted registry metadata; generate and commit a verified lockfile; make CI use locked builds; record clean-checkout evidence; review dependency policy. |
| 02 — Core runtime | Bootstrap, module lifecycle, persistence, transactions, events, tasks, health and shutdown are implemented. | Re-run all gates on the integrated branch; add regression tests for lifecycle failure/cancellation and transaction rollback where coverage is absent; reconcile acceptance evidence with current code. |
| 03 — Identity | Account/session lifecycle exists; email verification, recovery, MFA, OAuth/OIDC and operational controls are deferred. | Audit password/session lifecycle and token handling; add abuse/rate controls at a trusted boundary; define and implement email verification and recovery requirements before claiming production-ready identity; add security regression tests. |
| 04 — Users and relationships | Profiles, relationships, blocks, privacy and preferences exist. | Verify privacy/block enforcement across every read path, especially presence, notifications, and media; add negative cross-account tests; integrate actual media ownership/assignment after Phase 10 is ready. |
| 05 — Communities and workspaces | Workspace/community membership, invitations and roles exist. | Re-test tenant isolation and invitation lifecycle; verify concurrent membership/invitation operations; add missing abuse/rate controls and complete PostgreSQL regression coverage. |
| 06 — Channels and permissions | Channel/category/role and permission engine exist; acceptance report has stale pending verification text. | Re-run current-head format, lint, unit and PostgreSQL suites; update the acceptance report with actual run identifiers; add regression coverage for role hierarchy, deny/allow precedence and concurrent mutations if missing. |
| 07 — Messaging | Durable text messages, edit/delete, replies, pagination and idempotency exist. | Audit authorization on send/read/edit/delete and replies; add abuse/rate controls; add the required conversation features only after their requirements are confirmed (e.g. reactions, mentions, thread semantics); verify transactional event publication. |
| 08 — Realtime | Process-local hub foundation exists; no complete authenticated transport, durable replay or multi-instance delivery. | Implement authenticated WebSocket upgrade; DB-backed leases and heartbeat/sweeper; privacy and channel audience authorization; publish only committed domain events; durable cursor/replay; multi-instance fan-out; load/backpressure and integration tests. |
| 09 — Master-directive Phase 09 | Current branch labels this phase Notifications, but its own acceptance report calls that scope provisional because the master directive was unavailable. | Recover and verify the authoritative Phase 09 requirements before implementation is considered aligned. Keep the existing notification slice separately identified; if Notifications is required, complete service/API/producers/outbox/privacy/recovery/retention/tests. If the master directive specifies another capability, create a separately scoped implementation rather than silently substituting. |
| 10 — Media | Metadata lifecycle foundation exists; no production object store or upload/delivery pipeline. | Implement private object storage adapter and policy; authenticated reserve/upload/complete APIs; short-lived scoped upload authorization; server-side content sniffing and decode limits; scanning/abuse controls; transactional avatar and attachment linking; private/signed delivery; deletion outbox, cleanup and expiry reconciliation; contract and PostgreSQL tests. |

## Integration and verification gates

- The current phase branches are stacked. This working branch starts from `phase-10/media-storage`, so it includes the Phase 08–10 branch content as well as the earlier phases. Keep this branch as the integration candidate; do not merge it to `main` until the full branch has passed review and CI.
- Reconcile roadmap and acceptance reports with the actual integrated tree. In particular, Phase 06's verification paragraph must not remain marked pending after successful current-head verification, and Phase 09's scope must not be presented as authoritative until reconciled with the master directive.
- Run at minimum:
  ```sh
  cargo fmt --all -- --check
  cargo clippy --workspace --all-targets --all-features -- -D clippy::all
  cargo test --workspace --all-features
  DRIFT_TEST_DATABASE_URL=... cargo test -p drift-platform --all-features -- --ignored
  ```
- The CI workflow must run the same checks against the final PR head. Where a service such as object storage is introduced, add a deterministic local test service or contract-test harness; do not silently skip those tests in CI.

## Current execution checkpoint

The integration branch has been created from `phase-10/media-storage`. This is a tracking baseline, not a claim that implementation work or verification is complete. The next code change should target the smallest high-impact acceptance gap with a test-first change, beginning with Phase 01's reproducible locked build and then moving through the runtime/security dependencies above.
