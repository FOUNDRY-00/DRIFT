# ADR 0006: Channels and Permission Inheritance

- Status: Accepted for Phase 06 implementation
- Date: 2026-12-18

## Context

Phase 05 established durable communities/workspaces and owner/admin/member membership. That limited membership label cannot express channel visibility, posting authority, voice participation, moderation authority, or safe delegation of administration. Phase 06 introduces channel organization and a first-party permission model without moving the platform out of its modular monolith.

## Decisions

1. Channels and channel categories remain inside the DRIFT platform module and use the shared parameterized PostgreSQL transaction contract.
2. Each workspace receives an immutable `@everyone` baseline role and an Administrators role. Existing Phase 05 administrators are mapped to the latter; workspace ownership remains an implicit all-permissions bypass.
3. Custom roles are workspace-scoped, ordered by hierarchy position, and contain a stable 64-bit permission bitset. Role assignments are valid only for current workspace members and cannot cross workspace boundaries.
4. Only the workspace owner may grant the `ADMINISTRATOR` bypass bit. Non-owner role managers can manage only lower-ranked roles and cannot grant permissions they do not hold.
5. Categories group channels and are workspace-scoped. Channels support text, announcement, and voice metadata kinds; channels can be archived and restored without destroying audit history.
6. Channel visibility and access are enforced server-side. A channel route must match both the channel identifier and its workspace slug. A caller without effective `VIEW_CHANNEL` receives a non-disclosing not-found result.
7. Effective channel permissions inherit the union of the member's `@everyone` and assigned role grants. Per-channel overrides are role-scoped, can modify only channel-scoped permission bits, and apply explicit denies before explicit allows.
8. Channel overrides cannot grant workspace-wide administration, role management, membership management, invitations, or audit-log authority.
9. Workspace-row locks serialize channel, category, role, assignment, and override mutations. Each mutation and its durable audit event commit in one transaction.
10. Database constraints enforce category/channel workspace consistency, member/role assignment consistency, one default role per workspace, unique normalized names, and channel override scope.
11. Voice channels in this phase are metadata and authorization resources only. Message storage/delivery, realtime fan-out, voice transport, and media uploads remain in their designated later phases.
12. Search/discovery infrastructure remains Phase 12; this phase uses indexed workspace-scoped reads and does not add an external service dependency.

## Permission bits

| Permission | Bit |
|---|---:|
| VIEW_CHANNEL | 1 |
| SEND_MESSAGES | 2 |
| MANAGE_MESSAGES | 4 |
| CONNECT | 8 |
| SPEAK | 16 |
| MANAGE_CHANNELS | 32 |
| MANAGE_ROLES | 64 |
| MANAGE_MEMBERS | 128 |
| MANAGE_COMMUNITY | 256 |
| INVITE_MEMBERS | 512 |
| VIEW_AUDIT_LOG | 1024 |
| ADMINISTRATOR | 1152921504606846976 |

## Consequences

- Clients receive only channels they are authorized to view and also receive effective capability flags for the channel kind.
- The baseline role cannot be deleted or edited as a normal custom role. Channel managers may configure its channel-scoped overrides.
- Custom role assignment and mutation are hierarchy constrained to prevent privilege escalation by delegated role managers.
- Audit records retain actor, workspace, action, and structured metadata without storing credentials or message content.
- Phase 06 does not claim message delivery, voice connectivity, realtime synchronization, or production deployment readiness.
