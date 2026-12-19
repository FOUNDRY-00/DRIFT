# Phase 11 Acceptance Report — Notifications

**Status**: Accepted (Node.js/TypeScript runtime)

## Scope delivered

1. **Notification & Unread State Model** (`src/store.ts`, `src/notifications.ts`):
   - Added `NotificationRecord`, `NotificationKind` (`mention`, `reply`, `contact_request`, `contact_accepted`, `community_invitation`, `role_assigned`, `ownership_transferred`), `NotificationSettingsRecord`, `ChannelReadStateRecord`, and `"notification"` audit scope.
   - Implemented `NotificationService` with inbox pagination, mention/reply/relationship/invite/role/ownership triggers, bounded `@username` extraction (`MAX_MENTIONS_PER_MESSAGE = 20`), per-account inbox pruning (`MAX_NOTIFICATIONS_PER_ACCOUNT = 200`), settings/mute controls, and monotonic channel read-state tracking.
   - Enforced bilateral block checks, deleted-message suppression, and live `VIEW_CHANNEL` / membership checks on creation, inbox reads, unread summaries, and WebSocket replay.

2. **HTTP Endpoints & Domain Triggers** (`server.ts`):
   - Mounted `/api/v1/notifications`, `/api/v1/notifications/unread`, `/api/v1/notifications/:notification_id/read`, `/api/v1/notifications/read-all`, `/api/v1/notifications/:notification_id`, `/api/v1/notifications/settings`, `/api/v1/notifications/mutes/communities/:slug`, `/api/v1/notifications/mutes/channels/:channel_id`, and `PUT /api/v1/communities/:slug/channels/:channel_id/read`.
   - Wired triggers into message creation, friend requests/accepts, community invitations, ownership transfers, and role assignments.

3. **Realtime Delivery & Sync** (`src/realtime.ts`):
   - Added `publishNotificationCreated` and `notification.*` / `channel.read.updated` user-targeted dispatch envelopes.
   - Added `notification.read` and `channel.read` client WebSocket operations with acknowledgment frames and cross-session state sync.
   - Guarded `notification.created` delivery and `resume` replay against revoked access, blocks, or deleted records.

4. **Documentation**:
   - Added `docs/adr/0011-notifications.md`.
   - Updated `docs/API.md`, `ROADMAP.md`, `CHANGELOG.md`, and `ARCHITECTURE.md`.

## Runtime boundaries (explicit)

- Notifications, settings, and channel read states are stored in `InMemoryStore` in this runtime environment (matching Phases 02–10).
- Native mobile/browser push gateway integration (APNs/FCM/Web Push) is out of scope and leaves a clean extension point behind `notification.created`.

## Verification

- TypeScript build (`npm run build` / `tsc`) and type-check (`npm run lint` / `tsc --noEmit`) passed with zero errors.
- Live HTTP and WebSocket integration suite passed against `http://127.0.0.1:3000` and `ws://127.0.0.1:3000/api/v1/realtime` (`ALL PHASE 11 NOTIFICATIONS INTEGRATION TESTS PASSED`), covering unauthenticated `401` rejections, live WebSocket `notification.created` for contact requests/acceptances, workspace invitations, role assignments, `@username` mentions, and replies, non-member suppression, unread summary counters, WebSocket `channel.read` and `notification.read` cross-session sync, non-recipient `404` isolation, channel muting, deleted-message notification removal, preference toggles, mark-all-read, and dismissal.
