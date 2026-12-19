# ADR 0011 — Notifications and Unread State

- **Status**: Accepted (Node.js/TypeScript runtime)
- **Date**: 2026-12-19
- **Phase**: Phase 11 — Notifications

## Context

DRIFT requires a first-party notification inbox, per-user notification preferences and workspace/channel muting, per-channel unread message tracking, and realtime notification delivery without relying on third-party notification services or leaking restricted channel or relationship state.

## Decision

1. **First-Party Notification Model (`src/store.ts`, `src/notifications.ts`)**:
   - Store `NotificationRecord`, `NotificationSettingsRecord`, and `ChannelReadStateRecord` per account.
   - Supported `NotificationKind` values cover `mention`, `reply`, `contact_request`, `contact_accepted`, `community_invitation`, `role_assigned`, and `ownership_transferred`.
   - Cap active notifications retained per account (`MAX_NOTIFICATIONS_PER_ACCOUNT = 200`), pruning oldest entries on insert to bound memory growth.

2. **Safe Mention Parsing & Privacy/Permission Enforcement**:
   - Extract `@username` mentions with a bounded pattern capped at `MAX_MENTIONS_PER_MESSAGE = 20` to prevent mention-bomb fan-out.
   - Suppress self-notifications and respect bilateral blocks (`isBlockedEitherWay`) on both creation and read.
   - Enforce current channel visibility (`VIEW_CHANNEL`) and workspace membership both when creating channel-scoped notifications and when querying the inbox, reading/summarizing unread counts, or replaying `notification.created` envelopes on WebSocket `resume`.
   - Hide notifications referencing soft-deleted messages so deleted message previews do not linger.
   - Deduplicate combined reply + mention on the same recipient within a single message.

3. **Channel Unread & Read-State Synchronization**:
   - Track monotonic per-user, per-channel `last_read_seq` and `last_read_message_id` markers.
   - Compute `unread_count` from active non-deleted messages authored by others with `created_seq > last_read_seq`.
   - Mute flags suppress ping notification creation for muted communities/channels while preserving accurate unread counts with `muted: true` in `GET /api/v1/notifications/unread`.

4. **REST and Realtime Delivery**:
   - Expose inbox, unread summary, mark-read, mark-all-read, delete, settings, mutes, and channel read-state REST endpoints under `/api/v1`.
   - Deliver `notification.created`, `notification.read`, `notification.read_all`, `notification.deleted`, `notification.settings.updated`, and `channel.read.updated` exclusively to the recipient's active WebSocket sessions, and support `notification.read` and `channel.read` client frames over `WS /api/v1/realtime`.

## Consequences

- Multi-device notification read state and channel unread counters stay synchronized over WebSockets without external push brokers.
- Notification records currently reside in `InMemoryStore` in this runtime environment (matching Phases 02–10); external Web Push / APNs / FCM transport adapters can subscribe to `notification.created` in Phase 18+ deployment work without altering core authorization or read-state semantics.
