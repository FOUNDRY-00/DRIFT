# ADR 0014 — Moderation and Safety

## Status

Accepted for the Node.js/TypeScript platform runtime (`src/moderation.ts`, `src/messaging.ts`, `src/communities.ts`, `src/media.ts`, `src/voice.ts`, `server.ts`).

## Context

DRIFT workspaces require first-party moderation tools, automated content guardrails, rate throttling, and abuse reporting workflows that remain deterministic, permission-bounded, and consistent across REST, WebSocket, voice, and media upload paths.

## Decision

1. **Sanction model and role hierarchy**:
   - Workspace bans (`CommunityBanRecord`), member timeouts (`MemberTimeoutRecord`), and warnings (`ModerationWarningRecord`) require `MANAGE_MEMBERS` (or owner/`ADMINISTRATOR`) and enforce strict target hierarchy: non-owners cannot moderate themselves, the workspace owner, or any member with an equal or higher role position.
   - Bans atomically strip membership, role grants, member channel overrides, timeouts, and pending invitations, optionally purge messages authored within a bounded window (`0..604800s`), evict active WebSocket and voice sessions (`realtime.evictCommunityMember`), and block future joins, invitations, and acceptances until unbanned.
   - Timeouts lock active participation (`MessageService.send`, `MessageService.edit`, `MediaService.upload` channel attachments, `VoiceService.join`) and immediately evict active voice participants (`realtime.evictVoiceMember`) while preserving read-only access.
2. **Slowmode, bulk purge, and deterministic safety policies**:
   - Channel slowmode (`0..21600s`) is checked on `MessageService.send` after idempotency replay checks (so retried requests succeed cleanly) and returns HTTP `429` (`slowmode_active`), exempting owners, `ADMINISTRATOR`, `MANAGE_MESSAGES`, and `MANAGE_CHANNELS`.
   - Bulk message delete (`2..100` unique IDs) requires single-channel ownership and `MANAGE_MESSAGES`, soft-deleting all matching messages atomically and broadcasting `message.deleted`.
   - Safety rules (`WorkspaceSafetyPolicyRecord`) match normalized literal blocked terms (`2..64` chars, max `50`) and bounded `@username` mention counts (`1..20`) without dynamic regular expressions, enforcing both `send` and `edit` and optionally issuing non-content-disclosing automatic `safety_rule` warnings (`reject_and_warn`).
3. **Abuse reporting and moderation audit log**:
   - Users submit reports (`/api/v1/reports`) on visible messages, active accounts, or accessible communities with non-disclosing `404` on hidden resources and duplicate-open checks; workspace moderators (`MANAGE_MEMBERS | MANAGE_MESSAGES`) triage queues via `reviewing`/`resolved`/`dismissed` workflows.
   - Moderation mutations emit `scope: "moderation"` entries queried via cursor-paginated `GET /api/v1/communities/:slug/moderation/logs`.

## Consequences

- Moderation sanctions, safety policies, and slowmode are enforced directly inside domain services (`communities`, `messaging`, `media`, `voice`) regardless of caller entrypoint.
- Records reside in `InMemoryStore` in this preview runtime; durable relational schema and cross-node pub/sub adapters can back the same service boundaries in distributed PostgreSQL deployments.
