# Phase 13 Acceptance Report — Roles and Permission Evaluation

**Status**: Accepted (Node.js/TypeScript runtime)

## Scope delivered

1. **Permission Inheritance & Evaluation Engine** (`src/permissions.ts`, `src/channels.ts`, `src/messaging.ts`, `src/store.ts`, `src/communities.ts`):
   - Added canonical permission catalog (`PERMISSION_CATALOG`), bidirectional flag decoding/encoding, and `PermissionEvaluationService`.
   - Upgraded `evaluateChannelPermissionInStore` and `evaluateChannelPermissions` to evaluate deterministic multi-layer inheritance (`workspace base -> category role overrides -> channel role overrides -> channel member overrides`) while preserving owner/`ADMINISTRATOR` and `MANAGE_CHANNELS` invariants, and delegated `MessageService` permission checks to `evaluateChannelPermissionInStore`.
   - Added configurable `@everyone` baseline permissions (`PUT /roles/default` rejecting `ADMINISTRATOR`), atomic role reordering (`PUT /roles/reorder`), role member rosters (`GET /roles/:role_id/members`), category role overrides, member channel overrides, override listing, and `VIEW_AUDIT_LOG`-gated permission audit history.
   - Added non-escalation enforcement on category/channel/member allow overrides and orphan cleanup when deleting categories, roles, or removing/leaving members.

2. **REST & Realtime Integration** (`server.ts`):
   - Mounted all Phase 13 endpoints under `/api/v1/permissions` and `/api/v1/communities/:slug/*` with strict route precedence before parameterized `:role_id` routes.
   - Published realtime `role.default.updated`, `role.reordered`, `category.permissions.*`, and `channel.member_permissions.*` events with immediate WebSocket subscriber revalidation.

3. **Documentation**:
   - Added `docs/adr/0013-roles-and-permission-evaluation.md`.
   - Updated `docs/API.md`, `ROADMAP.md`, `CHANGELOG.md`, and `ARCHITECTURE.md`.

## Runtime boundaries (explicit)

- Role and override records operate in `InMemoryStore` in this runtime environment (matching Phases 02–12).

## Verification

- `compile_applet` (`npm run build` / `tsc`) passed cleanly.
- `lint_applet` (`npm run lint` / `tsc --noEmit`) passed with zero errors.
- Live HTTP and WebSocket integration suite passed against `http://127.0.0.1:3000`:
  - Verified unauthenticated `401` across all Phase 13 endpoints, non-member `404` isolation, permission catalog completeness (`12` flags), and `@everyone` updates rejecting `ADMINISTRATOR` even for owners.
  - Verified atomic role reordering (`PUT /roles/reorder`) hierarchy boundaries, duplicate position rejection (`400`), `@everyone` protection (`404`), and role member rosters (`GET /roles/:role_id/members`).
  - Verified four-tier inheritance (`workspace base -> category role override -> channel role override -> channel member override`), allow-bit non-escalation (`403` when non-owner grants bits not held), live `MessageService.send` enforcement (`403` on member `SEND_MESSAGES` deny), and instant WebSocket `channel.revoked` push on member `VIEW_CHANNEL` deny.
  - Verified `VIEW_AUDIT_LOG` gating and cursor pagination across `/api/v1/communities/:slug/permissions/audit-log`.

