# Phase 06 — Channels and Permissions Acceptance

## Scope

- Workspace channel categories and ordering.
- Text, announcement, and voice channel metadata.
- Channel create, update, archive, and restore lifecycle.
- Workspace-scoped custom roles and permission bitsets.
- Default `@everyone` role and Phase 05 administrator compatibility.
- Member role assignment and removal.
- Inherited permission evaluation and per-channel role overrides.
- Server-side channel visibility and permission enforcement.
- Durable transactional channel/role audit events.
- Authenticated versioned API, migration, module registration, documentation, and security review.

## Implementation checklist

- [x] Dedicated Channels module registered after CommunitiesModule.
- [x] PostgreSQL schema for categories, channels, roles, member role assignments, overrides, and audit events.
- [x] Default `@everyone` and Administrators roles seeded for existing and newly created workspaces.
- [x] Existing Phase 05 administrators mapped to the Administrators permission grant.
- [x] Workspace-scoped category and channel constraints, unique names, ordering, and lifecycle.
- [x] Text, announcement, and voice channel metadata models.
- [x] Custom role CRUD with validated permission bitsets and role hierarchy enforcement.
- [x] Role assignment restricted to current workspace members.
- [x] Owner-only `ADMINISTRATOR` permission grant.
- [x] Channel allow/deny overrides restricted to channel-scoped permission bits.
- [x] Permission inheritance and deny-then-allow override evaluation.
- [x] Server-side `VIEW_CHANNEL` enforcement and non-disclosing channel reads.
- [x] Workspace slug/channel ID cross-check on individual channel reads.
- [x] Archive and restore operations retain channel audit history.
- [x] Workspace row locks and transactional audit writes for channel/role mutations.
- [x] Authenticated API routes for channels, categories, roles, assignments, and overrides.
- [x] API reference, README, roadmap, changelog, security policy, and ADR 0006 updated.
- [x] Unit tests for permission override precedence, bitset validation, role colors, channel names, and administrator bit isolation.
- [x] API authentication test for channel routes.
- [x] PostgreSQL integration scenario for role inheritance, private channel visibility, hierarchy limits, and archive/restore.

## API contract

| Method | Path | Behavior |
|---|---|---|
| GET/POST | /api/v1/communities/{slug}/channels | List visible channels / create channel |
| GET/PUT/DELETE | /api/v1/communities/{slug}/channels/{channel_id} | Read/update/archive |
| POST | /api/v1/communities/{slug}/channels/{channel_id}/restore | Restore archived channel |
| POST | /api/v1/communities/{slug}/categories | Create category |
| PUT/DELETE | /api/v1/communities/{slug}/categories/{category_id} | Update/delete category |
| GET/POST | /api/v1/communities/{slug}/roles | List/create roles |
| PUT/DELETE | /api/v1/communities/{slug}/roles/{role_id} | Update/delete custom role |
| GET | /api/v1/communities/{slug}/members/{username}/roles | List assigned roles |
| PUT/DELETE | /api/v1/communities/{slug}/members/{username}/roles/{role_id} | Assign/unassign role |
| PUT/DELETE | /api/v1/communities/{slug}/channels/{channel_id}/permissions/{role_id} | Set/reset role override |

All routes require an active bearer session. Authorization is enforced in ChannelService and backed by current PostgreSQL membership and role state.

## Security and architecture boundaries

- A channel is never returned to a non-member or to a member lacking effective `VIEW_CHANNEL`.
- A channel ID cannot be read through a different workspace slug.
- Role assignments have composite workspace/member/role foreign keys.
- Channel category references are constrained to the same workspace.
- Channel overrides are checked for workspace consistency and cannot alter workspace-level permissions.
- Non-owner role managers cannot manage equal/higher-ranked roles or grant permissions outside their own effective authority.
- Only workspace owners may grant the administrator bypass.
- Every state mutation and audit event is transactional; audit metadata contains no credentials or message body.
- Voice transport, message delivery, realtime fan-out, and media uploads remain later phases.

## Verification status

**Rust formatting has been applied; Clippy, workspace tests, and live PostgreSQL integration verification are pending.** This report must be updated with actual final-head evidence after formatting, Clippy, workspace tests, and live PostgreSQL integration tests complete. No production deployment is claimed.

Required commands:

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D clippy::all
cargo test --workspace --all-features
DRIFT_TEST_DATABASE_URL=... cargo test -p drift-platform --all-features -- --ignored
```

## Explicit limitations

- No text-message persistence or delivery (later phase).
- No voice transport or realtime presence fan-out (Phase 08 and later).
- No media upload or channel attachment storage (Phase 10).
- No dedicated channel/workspace search index (Phase 12).
- No external communication platform runtime dependency.
