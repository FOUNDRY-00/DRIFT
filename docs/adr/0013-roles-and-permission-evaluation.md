# ADR 0013 — Roles and Permission Evaluation

## Status

Accepted for the Node.js/TypeScript platform runtime (`src/permissions.ts`, `src/channels.ts`, `server.ts`).

## Context

Phase 06 introduced workspace roles, `@everyone`, and channel-level role overrides, and Phase 08–12 consumers rely on `evaluateChannelPermissionInStore` to enforce `VIEW_CHANNEL` and action gates. However, DRIFT lacked:

1. A canonical permission catalog exposing bitset flags, scopes, and owner-only rules to clients.
2. Explainable effective permission evaluation and policy checking (`workspace -> category -> channel role -> channel member`) with step-by-step override tracing.
3. Category-level role permission inheritance, member-specific channel overrides, bulk role reordering, `@everyone` baseline permission configuration, and a `VIEW_AUDIT_LOG`-gated permission audit feed.

## Decision

1. **Multi-layer deterministic inheritance**:
   - Extend `evaluateChannelPermissionInStore` and `PermissionEvaluationService` to apply overrides in deterministic order:
     1. Workspace baseline (`@everyone` | assigned roles | legacy admin compatibility).
     2. Owner / `ADMINISTRATOR` full bypass (and `MANAGE_CHANNELS` `VIEW_CHANNEL` preservation).
     3. Category role overrides (`CategoryRoleOverrideRecord`) inherited by channels in that category.
     4. Channel role overrides (`ChannelRoleOverrideRecord`).
     5. Per-member channel overrides (`ChannelMemberOverrideRecord`).
   - Within each override tier, all matching explicit denies apply before explicit allows: `(effective & ~deny) | allow`.
2. **Non-escalation and cleanup invariants**:
   - Non-owner role managers (`MANAGE_ROLES`) may only reorder or modify roles strictly below their highest role position, may not grant `ADMINISTRATOR`, and may not grant `allow` override bits they do not hold.
   - `@everyone` keeps `is_default: true` and `position: 0`, and never accepts `ADMINISTRATOR` even by the workspace owner.
   - Deleting a category, role, or workspace membership removes orphaned category and member overrides.
3. **Inspection, evaluation, and auditability**:
   - Expose `GET /api/v1/permissions`, `GET .../permissions/me`, `POST .../permissions/evaluate`, `GET .../members/:username/permissions`, `GET .../channels/:channel_id/permissions/effective`, and `GET .../permissions/audit-log` (strictly gated by `VIEW_AUDIT_LOG` / `ADMINISTRATOR` / owner).
   - Emit realtime channel/role events and invoke `revalidateCommunityChannelSubscribers` / `revalidateChannelSubscribers` whenever defaults, role order, category overrides, or member overrides change.

## Consequences

- Every DRIFT subsystem (`channels`, `messaging`, `realtime`, `voice`, `media`, `notifications`, and `search`) automatically enforces category and member overrides through the unified `evaluateChannelPermissionInStore` evaluator.
- State stays in `InMemoryStore` in this preview runtime; SQL persistence tables for category and member overrides remain straightforward migrations in PostgreSQL deployments.
