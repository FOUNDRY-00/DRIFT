# Phase 05 — Communities and Workspaces Acceptance

## Scope

- Community creation and workspace metadata.
- Public/private visibility and discovery.
- Membership, join, leave, and member management.
- Targeted invitations with expiry, acceptance, decline, and block enforcement.
- Community settings and ownership transfer.
- Archive, restore, and soft-delete lifecycle.
- Durable audit events for community state transitions.
- Authenticated versioned API and module lifecycle integration.

## Implementation checklist

- [x] Dedicated CommunitiesModule registered after UsersModule through the Phase 02 typed module lifecycle.
- [x] PostgreSQL schema for communities, memberships, invitations, and audit events.
- [x] Unique normalized slugs with reserved-name and input validation.
- [x] Public and private visibility with server-side non-disclosing access checks.
- [x] Owner membership invariant enforced by deferred database constraint triggers and a unique partial index.
- [x] Community creation and initial owner membership committed atomically.
- [x] Bounded public discovery search with pagination.
- [x] Authenticated account community listing.
- [x] Public community join and member leave workflows.
- [x] Owner cannot leave before transferring ownership.
- [x] Active member listing with community-scoped owner/admin/member labels.
- [x] Invitations target existing active accounts through DRIFT usernames.
- [x] Invitations expire after seven days and pending invitation uniqueness is database-enforced.
- [x] Only the intended invitee may accept or decline an invitation.
- [x] Invitation creation and acceptance enforce bilateral Phase 04 blocks.
- [x] Owners and administrators can update settings and invite members.
- [x] Administrator/member removal boundaries enforced; only owner can remove administrators.
- [x] Ownership transfer requires an existing active member; prior owner becomes administrator.
- [x] Owner-only archive, restore, and archive-before-delete lifecycle.
- [x] Soft deletion retains audit history and revokes pending invitations.
- [x] Community state changes and audit records are transactional.
- [x] Authenticated, versioned REST endpoints and stable error mapping.
- [x] Architecture decision, API reference, README, security policy, roadmap, and changelog updated.
- [x] Unit validation tests and PostgreSQL integration coverage added.

## API contract

| Method | Path | Behavior |
|---|---|---|
| POST | /api/v1/communities | Create public/private community |
| GET | /api/v1/communities/mine | List caller's memberships |
| GET | /api/v1/communities/discover | Discover active public communities |
| GET/PUT/DELETE | /api/v1/communities/{slug} | Read/update/soft-delete archived community |
| GET | /api/v1/communities/{slug}/members | List active members |
| POST | /api/v1/communities/{slug}/join | Join public community |
| DELETE | /api/v1/communities/{slug}/membership | Leave community |
| POST | /api/v1/communities/{slug}/invitations | Invite a username |
| GET | /api/v1/communities/invitations | List pending invitations |
| POST | /api/v1/communities/invitations/{id}/accept | Accept invitation |
| POST | /api/v1/communities/invitations/{id}/decline | Decline invitation |
| DELETE | /api/v1/communities/{slug}/members/{username} | Remove member |
| PUT | /api/v1/communities/{slug}/ownership | Transfer ownership |
| POST | /api/v1/communities/{slug}/archive | Archive |
| POST | /api/v1/communities/{slug}/restore | Restore |

All routes require a valid bearer session. The discovery endpoint returns public, active communities only.

## Security and architecture boundaries

- Private community metadata and member lists are not exposed to non-members.
- All workspace mutations are authorized in CommunityService, not trusted to route/UI checks.
- Community row locks serialize state transitions; each state change and its audit event share one transaction.
- The database enforces a single owner membership and verifies that the community owner is a member at transaction commit.
- Invitations are account-bound, expire, and are rechecked against bilateral blocks at acceptance.
- Deleted communities are soft-deleted; audit records are retained and pending invitations revoked.
- Search uses bounded PostgreSQL queries. Dedicated search infrastructure and index rebuilding remain Phase 12.
- Channel creation, channel categories, granular roles, permission inheritance, and channel authorization remain Phase 06.
- No Discord/Slack/Telegram runtime dependency is introduced.

## Verification status

**Verification result: PASS.** GitHub Actions run 50281451597 passed on final implementation commit a5674e69cdaaf60434fbe1deb79a4ed73d14515d.

- `cargo fmt --all -- --check` — passed.
- `cargo clippy --workspace --all-targets --all-features -- -D clippy::all` — passed.
- `cargo test --workspace --all-features` — passed (26 passed, 4 intentionally ignored PostgreSQL integration tests).
- `cargo test -p drift-platform --all-features -- --ignored` against PostgreSQL 16 — passed (4 integration tests, including the full community membership/invitation/ownership/lifecycle scenario).

The community integration test also verifies private visibility, blocked invitation rejection, expiry and replacement, ownership transfer, archive/restore, soft deletion, and cleanup. This is CI-verified implementation work, not a claim of production deployment.

## Explicit limitations

- No channels, channel categories, or channel-level permission inheritance (Phase 06).
- No community search service or dedicated search index (Phase 12).
- No realtime fan-out or multi-node synchronization (Phase 08).
- No bots, moderation queue, or enterprise policy engine (later phases).
- This phase is CI-verifiable implementation work, not a claim of production deployment.
