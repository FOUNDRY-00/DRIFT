# ADR 0005: Communities and Workspaces

- Status: Accepted for Phase 05 implementation
- Date: 2026-12-18

## Context

Phase 05 introduces durable community/workspace ownership, public/private visibility, membership, invitations, discovery, and lifecycle operations. Phase 03 remains authoritative for account identity and Phase 04 for user profiles and bilateral blocking. Phase 06 will own channels, role hierarchies, permission inheritance, and channel-level access control.

## Decisions

1. Implement communities as a first-party module inside the existing modular monolith. The module depends on the users module and uses the shared parameterized PostgreSQL transaction abstraction.
2. A community has a globally unique, normalized URL slug, display name, description, public/private visibility, one owner, and active/archived/deleted lifecycle state.
3. A community owner is always an active member with the owner membership role. A deferred database constraint trigger validates this invariant at transaction commit, and a partial unique index prevents multiple owner memberships.
4. Membership is unique per community/account. Phase 05 uses owner/admin/member membership labels for the limited workspace administration behavior needed here; Phase 06 owns generalized roles and permission inheritance.
5. Public communities can be discovered and joined by authenticated active accounts. Private communities are excluded from discovery and are visible only to active members; they can be joined only through an invitation.
6. Invitations target existing DRIFT usernames, are bound to one invitee account, expire after seven days, and can be accepted or declined only by that invitee. A partial unique index permits at most one pending invitation per community/account. Expired pending rows are transitioned before a replacement invitation is created.
7. Invitation creation and acceptance recheck bilateral Phase 04 blocks. A block added after an invitation is sent prevents its acceptance and revokes the invitation.
8. Community-row locks serialize membership, settings, invitation, ownership, and lifecycle mutations. Every state transition and audit record commit in one transaction.
9. Only owners may transfer ownership, archive, restore, or soft-delete. Ownership transfer requires an existing active member; the prior owner becomes an administrator and the new owner becomes the sole owner.
10. Owners and administrators may manage community settings and invite members. Administrators may remove ordinary members; only the owner may remove administrators. Members may leave, but an owner must transfer ownership before leaving.
11. Deletion is soft and requires the community to be archived. Audit history remains retained; pending invitations are revoked.
12. Discovery uses bounded PostgreSQL search and offset pagination (limit 1–50, offset 0–100000). A dedicated search index is reserved for Phase 12.
13. Channels, channel categories, granular roles, permission inheritance, and channel authorization are explicitly deferred to Phase 06.

## Consequences

- Private community existence is not disclosed to non-members through get/member endpoints.
- API handlers authenticate every community endpoint and delegate authorization to CommunityService.
- Community member counts are derived from current membership rows rather than denormalized counters.
- Community lifecycle and membership actions are auditable without storing credentials or private profile content.
- Public deployment still requires the independent identity/security hardening gates documented by Phases 03 and 19.
