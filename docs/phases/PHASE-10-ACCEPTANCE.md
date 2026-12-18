# Phase 10 Acceptance — Media uploads and storage

**Status: In progress.** The original master directive only confirms that Phase 10 is reserved for actual avatar uploads and media storage; detailed acceptance criteria were not recovered. This checklist is an explicit implementation proposal, not a claim that the full directive has been reconstructed.

## Implemented foundation
- [x] PostgreSQL media metadata with account ownership, opaque storage key, purpose, MIME type, size, SHA-256, and lifecycle state.
- [x] Purpose-specific limits: avatar 5 MiB; image attachment 25 MiB.
- [x] Explicit image MIME allowlist.
- [x] Database service to reserve, confirm, retrieve, and soft-delete owned assets.
- [x] Public media projection omits storage key and content digest.
- [x] Confirmation requires matching server-verified byte size and SHA-256.

## Production acceptance still required
- [ ] Production object-storage adapter and private bucket policy.
- [ ] Authenticated upload reservation and completion API.
- [ ] Short-lived scoped upload authorization; no public arbitrary object keys.
- [ ] Server-side magic-byte/MIME verification and image decoding limits.
- [ ] Malware/content scanning and abuse/rate controls.
- [ ] Avatar assignment integrated transactionally with profile metadata.
- [ ] Authenticated attachment linking and authorization checks.
- [ ] Signed/private media delivery or controlled CDN policy.
- [ ] Deletion outbox and retryable physical object cleanup.
- [ ] Expired pending-upload sweeper and orphan reconciliation.
- [ ] PostgreSQL integration tests, object-store contract tests, fmt, Clippy, workspace CI.

No live storage adapter, API, integration test, or CI success is claimed by this foundation change.
