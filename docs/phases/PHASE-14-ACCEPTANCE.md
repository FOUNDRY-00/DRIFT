# Phase 14 Acceptance Report — Moderation and Safety

**Status**: Accepted (Node.js/TypeScript runtime)

## Scope delivered

1. **Moderation & Safety Engine** (`src/moderation.ts`, `src/store.ts`, `src/errors.ts`, `src/channels.ts`):
   - Added `ModerationService` covering workspace bans (with optional message purge window `0..604800s`, membership/role/override/invite removal, and live connection eviction), member timeouts (`60..2419200s`), warnings (moderator-issued and automatic `safety_rule`), channel slowmode (`0..21600s`), atomic single-channel bulk message deletion (`2..100` IDs), workspace safety policies (normalized literal `blocked_terms` + `max_mentions_per_message`), abuse/safety reporting intake and review workflows, and cursor-paginated moderation audit logs.
   - Added `DriftApiError.tooManyRequests` (`429`) and exposed `slowmode_seconds` in `ChannelRecord` and `ChannelView`.

2. **Cross-Subsystem Enforcement & Realtime Sync** (`src/communities.ts`, `src/messaging.ts`, `src/media.ts`, `src/voice.ts`, `src/realtime.ts`, `server.ts`):
   - Enforced bans across public join, workspace invite creation, and invitation acceptance (`CommunityService`), with immediate `community.revoked` and `voice.revoked` eviction on ban.
   - Enforced active timeouts across `MessageService.send`/`edit`, `MediaService.upload` (`channel_attachment`), and `VoiceService.join` / active voice session persistence, plus immediate `voice.revoked` eviction on timeout creation.
   - Enforced workspace safety policies on `MessageService.send` and `edit` (issuing `reject_and_warn` automatic warnings without logging raw blocked text) and per-channel slowmode on `MessageService.send` after idempotency nonce checks.
   - Mounted all Phase 14 REST routes and realtime event emissions in `server.ts`.

3. **Documentation**:
   - Added `docs/adr/0014-moderation-and-safety.md`.
   - Updated `docs/API.md`, `ROADMAP.md`, `CHANGELOG.md`, and `ARCHITECTURE.md`.

## Runtime boundaries (explicit)

- Moderation, safety policy, warning, report, and slowmode state operate in `InMemoryStore` in this runtime environment (matching Phases 02–13).

## Verification

- `compile_applet` (`npm run build` / `tsc`) passed cleanly.
- `lint_applet` (`npm run lint` / `tsc --noEmit`) passed with zero errors.
- Live HTTP and WebSocket integration suite passed against `http://127.0.0.1:3000`:
  - Verified unauthenticated `401` across Phase 14 endpoints, non-member `404` isolation, and strict role hierarchy enforcement (preventing moderation of self, workspace owner, or equal/higher role ranks).
  - Verified channel slowmode (`PUT /slowmode`), `ChannelView.slowmode_seconds` exposure, idempotent nonce retry bypass, new message `429` throttling (`slowmode_active`), and moderator bypass.
  - Verified atomic bulk message purge (`2..100` messages, single-channel restriction, `message.deleted` WebSocket broadcast).
  - Verified workspace safety rules (`MANAGE_COMMUNITY` gate, case-insensitive literal blocked terms, mention limit cap, rejection on send and edit, automatic `safety_rule` warnings without leaking blocked text).
  - Verified manual warnings CRUD and warning removal.
  - Verified member timeout lifecycle: instant voice eviction (`voice.revoked` with reason `timed_out`), read-only channel access retained, write/edit/upload/voice blocked with `403`, and full restoration on `DELETE /timeout`.
  - Verified abuse reporting: non-disclosing `404` on hidden channels/private communities, self-report `409` block, duplicate open report `409` conflict, personal queue (`/api/v1/reports/mine`), and workspace moderation review/resolution.
  - Verified workspace bans: immediate membership/role/override/timeout stripping, invite revocation, message purge (`delete_message_seconds`), real-time WebSocket eviction (`community.revoked`), public join block (`403`), invite creation block (`403`), pre-join ban invite acceptance block (`403`), and unban re-join (`204`).
  - Verified moderation audit logs with action filtering (`?action=moderation.member.banned`) and cursor pagination (`limit`, `before`, `has_more`).
