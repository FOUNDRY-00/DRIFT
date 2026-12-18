# Phase 07 — Messaging and Conversations Acceptance

## Scope

- Durable messages in text and announcement channels.
- Authenticated message send, timeline read, edit, and soft-delete APIs.
- Current membership and channel permission enforcement.
- Same-channel replies and bounded cursor pagination.
- Idempotent send retries using client-generated nonces.
- Author and moderator message controls.
- Transactional message audit records that exclude message content.
- Module lifecycle registration, PostgreSQL migration, API documentation, security review, and integration tests.

## Implementation checklist

- [x] Dedicated Messaging module registered after ChannelsModule.
- [x] PostgreSQL schema with channel/workspace scoping, message author retention, reply integrity, idempotency, timeline indexes, and audit records.
- [x] Message service using the platform Database abstraction.
- [x] Active workspace/channel and current membership checks on message operations.
- [x] Effective VIEW_CHANNEL and SEND_MESSAGES checks using inherited role grants and channel overrides.
- [x] Announcement publishing requires MANAGE_MESSAGES; voice channels reject text sends.
- [x] Bounded 1–4,000 character message validation.
- [x] Same-channel reply validation.
- [x] Deterministic timeline ordering and bounded before-cursor pagination.
- [x] Idempotent creation; mismatched nonce payloads return conflict.
- [x] Author-only edit/delete with MANAGE_MESSAGES moderator override.
- [x] Soft deletion clears the body while retaining message identity and reply references.
- [x] Message creation/edit/delete audit events share the message transaction and omit content.
- [x] Authenticated API routes and authentication regression test.
- [x] Unit tests for content validation, permission inheritance, announcement/voice policy, and page bounds.
- [x] PostgreSQL integration scenario for send, idempotency, replies, pagination, edit, delete, and membership enforcement.
- [x] API reference, architecture, security policy, ADR 0007, README, changelog, and roadmap updated.

## API contract

| Method | Path | Behavior |
|---|---|---|
| GET/POST | /api/v1/communities/{slug}/channels/{channel_id}/messages | Read timeline / send message |
| PUT/DELETE | /api/v1/communities/{slug}/channels/{channel_id}/messages/{message_id} | Edit / soft-delete message |

All endpoints require a valid bearer session. Timeline page size is 1–100 (default 50). Send requests require client_nonce and content, and may include reply_to_id. Deleted messages remain as empty-body tombstones.

## Security and architecture boundaries

- Message reads require effective VIEW_CHANNEL and current workspace membership.
- Sends require SEND_MESSAGES; announcements additionally require MANAGE_MESSAGES.
- Replies cannot cross channel boundaries due to composite foreign keys.
- A client nonce is unique per author/channel; payload mismatch is a conflict.
- Message content is never copied into audit metadata.
- Message bodies are plain text and clients must not interpret them as HTML.
- Realtime fan-out is Phase 08; media/attachments are Phase 10; search/indexing is Phase 12. Voice transport is not included.

## Verification status

**Passed on commit 9d9a93afe120c0890f35c4bc48c8e3d937114bc5.** CI run: https://github.com/FOUNDRY-00/DRIFT/actions/runs/50331898136

- Formatting: passed.
- Clippy: passed.
- Workspace tests: 39 passed, 6 intentionally ignored in the normal workspace run.
- PostgreSQL integration suite: 6 passed, including the Phase 07 messaging lifecycle scenario and migration/transaction checks.
- No failed tests. No production deployment is claimed.

Required commands:

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D clippy::all
cargo test --workspace --all-features
DRIFT_TEST_DATABASE_URL=... cargo test -p drift-platform --all-features -- --ignored
```

No production deployment is claimed.
