# DRIFT HTTP API — v1

All application routes are rooted at `/api/v1`. Protected endpoints require:

```http
Authorization: Bearer <session-token>
```

Session tokens are issued by the Phase 03 registration/login endpoints. Responses use JSON unless the status is `204 No Content`. Middleware adds `X-Request-Id`, `X-Drift-Api-Version`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`. JSON request bodies are limited to 16 KiB.

## Communities and workspaces

| Method | Path | Result |
|---|---|---|
| POST | `/communities` | 201, create public/private community and owner membership |
| GET | `/communities/mine` | 200, caller's active/archived memberships |
| GET | `/communities/discover?q=&limit=20&offset=0` | 200, active public communities |
| GET | `/communities/{slug}` | 200, visible community metadata |
| PUT | `/communities/{slug}` | 200, update name, description, visibility |
| GET | `/communities/{slug}/members` | 200, active members |
| POST | `/communities/{slug}/join` | 204, join active public community |
| DELETE | `/communities/{slug}/membership` | 204, leave; owner must transfer ownership first |
| POST | `/communities/{slug}/invitations` | 201, invite existing username |
| GET | `/communities/invitations` | 200, caller's unexpired pending invitations |
| POST | `/communities/invitations/{id}/accept` | 204, accept invitation |
| POST | `/communities/invitations/{id}/decline` | 204, decline invitation |
| DELETE | `/communities/{slug}/members/{username}` | 204, remove member under workspace authority rules |
| PUT | `/communities/{slug}/ownership` | 200, transfer ownership to existing member |
| POST | `/communities/{slug}/archive` | 200, owner archives community |
| POST | `/communities/{slug}/restore` | 200, owner restores archived community |
| DELETE | `/communities/{slug}` | 204, owner soft-deletes archived community |

Create body:

```json
{
  "name": "DRIFT Builders",
  "slug": "drift-builders",
  "description": "Build together.",
  "visibility": "public"
}
```

Visibility is `public` or `private`. Names are 2–80 characters; slugs are normalized to lowercase and must contain 3–48 ASCII letters/digits separated by single hyphens. Descriptions are limited to 2,000 characters. Reserved slugs include `admin`, `api`, `discover`, `drift`, `help`, and `system`.

Update body:

```json
{
  "name": "DRIFT Builders",
  "description": "An updated community description.",
  "visibility": "private"
}
```

Invite and ownership-transfer bodies both use `{ "username": "another_user" }`.

Invitations target an existing active DRIFT account and expire after seven days. Only the intended invitee can accept or decline. Invitations are invalidated by bilateral blocks and community archive/deletion. Private communities are excluded from discovery and hidden from non-members. Public communities may be discovered and joined by authenticated active accounts.

Only owners and administrators can update settings or invite members. Administrators may remove ordinary members; only the owner may remove administrators. Only the owner may transfer ownership, archive, restore, or delete. Ownership transfer requires an existing active member; the previous owner becomes an administrator. A community must be archived before soft deletion. The owner cannot leave until ownership is transferred.

Discovery accepts an optional `q` term, a `limit` from 1 to 50, and an `offset` from 0 to 100000. Results are public, active communities sorted by member count and creation time.

## Identity

| Method | Path | Authentication | Result |
|---|---|---|---|
| POST | `/auth/register` | None | 201, account and one-time bearer token |
| POST | `/auth/login` | None | 200, account and one-time bearer token |
| POST | `/auth/logout` | Bearer | 204 |
| GET | `/accounts/me` | Bearer | 200, public account projection |
| GET | `/accounts/me/sessions` | Bearer | 200, active device sessions with `device_label`, `is_current`, `last_seen_at`, and `expires_at` |
| DELETE | `/accounts/me/sessions/{session_id}` | Bearer | 204, revokes a specific device session and closes live sockets |
| POST | `/accounts/me/sessions/revoke-others` | Bearer | 200, revokes all active sessions except the current token (`revoked_count`) |
| POST | `/accounts/me/password` | Bearer | 204; all sessions revoked |

## User profiles

| Method | Path | Result |
|---|---|---|
| GET | `/users/me/profile` | 200, caller's editable profile |
| PUT | `/users/me/profile` | 200, updated profile |
| GET | `/users/{username}` | 200, privacy-filtered public profile |

Profile update body:

```json
{
  "username": "drift_user",
  "display_name": "Drift User",
  "bio": "Building a better platform.",
  "avatar_url": "https://cdn.example.test/avatar.webp"
}
```

Set `avatar_url` to `null` to clear the reference. Usernames are normalized to lowercase, 3–32 characters, and limited to ASCII letters, digits, and underscores. Display names are 1–80 characters; biographies are at most 280 characters.

Avatar URLs must be HTTPS, contain no user information or fragment, and cannot target local/private literal IP addresses. DRIFT does not fetch or proxy them. Binary upload and first-party media storage are Phase 10.

## Privacy and preferences

| Method | Path | Result |
|---|---|---|
| GET | `/users/me/privacy` | 200, current privacy controls |
| PUT | `/users/me/privacy` | 200, updated privacy controls |
| GET | `/users/me/preferences` | 200, current preferences |
| PUT | `/users/me/preferences` | 200, updated preferences |

Privacy body:

```json
{
  "profile_visibility": "public",
  "contact_request_policy": "everyone",
  "show_online_status": true,
  "show_activity_status": true
}
```

Visibility values are `public`, `friends`, and `private`. Contact-request policy values are `everyone` and `none`. New accounts default to friends-only profiles with online and activity visibility disabled.

Preferences body:

```json
{
  "locale": "en-US",
  "theme": "system",
  "reduce_motion": false,
  "compact_mode": false
}
```

Theme values are `system`, `light`, and `dark`. Locale accepts a 2–3 letter lowercase language tag and an optional two-letter uppercase region.

## Relationships

| Method | Path | Result |
|---|---|---|
| GET | `/relationships` | 200, friends and incoming/outgoing requests |
| POST | `/relationships/requests` | 204, send request |
| POST | `/relationships/requests/{username}/accept` | 204 |
| POST | `/relationships/requests/{username}/decline` | 204 |
| DELETE | `/relationships/requests/{username}` | 204, cancel outgoing request |
| DELETE | `/relationships/friends/{username}` | 204, remove friend |
| GET | `/relationships/blocks` | 200, blocked users |
| PUT | `/relationships/blocks/{username}` | 204, block |
| DELETE | `/relationships/blocks/{username}` | 204, unblock |

Send-request body:

```json
{ "username": "another_user" }
```

The relationships response contains `friends`, `incoming_requests`, and `outgoing_requests` arrays. A block removes pending requests and accepted relationships in both directions. Blocked users are hidden from profile and presence lookups.

## Presence and activity

| Method | Path | Result |
|---|---|---|
| PUT | `/users/me/presence` | 200, current presence lease |
| GET | `/users/{username}/presence` | 200, privacy-filtered presence |

Set-presence body:

```json
{
  "state": "online",
  "activity": "Building DRIFT"
}
```

States are `online`, `idle`, `dnd`, and `offline`. Online/idle/DND leases expire after 90 seconds and must be refreshed by the client. Setting offline removes the lease. Expired leases are returned as offline. Privacy settings control who can see status and activity. Realtime fan-out and multi-node synchronization are Phase 08.

## Error envelope

Errors use a stable shape:

```json
{
  "error": {
    "code": "invalid_request",
    "message": "..."
  }
}
```

Common status codes are 400 for invalid input, 401 for missing/invalid sessions, 403 for insufficient community authority, 404 for missing or privacy-hidden resources, 409 for state conflicts, 413 for oversized JSON bodies, and 500 for internal failures. Database and driver details are never returned.


## Phase 06 — Channels and permissions

All routes below require an authenticated bearer session and an active workspace. The service enforces permissions against current database state; clients must not treat hidden UI controls as authorization.

| Method | Path | Behavior / required authority |
|---|---|---|
| GET | `/api/v1/communities/{slug}/channels` | List visible categories and channels; channels without effective `VIEW_CHANNEL` are omitted |
| POST | `/api/v1/communities/{slug}/channels` | Create text, announcement, or voice channel; `MANAGE_CHANNELS` |
| GET | `/api/v1/communities/{slug}/channels/{channel_id}` | Read channel only with effective `VIEW_CHANNEL`; slug and channel workspace must match |
| PUT | `/api/v1/communities/{slug}/channels/{channel_id}` | Update name, topic, category, and position; `MANAGE_CHANNELS` |
| DELETE | `/api/v1/communities/{slug}/channels/{channel_id}` | Archive channel; `MANAGE_CHANNELS` |
| POST | `/api/v1/communities/{slug}/channels/{channel_id}/restore` | Restore archived channel; `MANAGE_CHANNELS` |
| POST | `/api/v1/communities/{slug}/categories` | Create category; `MANAGE_CHANNELS` |
| PUT/DELETE | `/api/v1/communities/{slug}/categories/{category_id}` | Rename/reorder or delete category; `MANAGE_CHANNELS` |
| GET/POST | `/api/v1/communities/{slug}/roles` | List roles or create role; creation requires `MANAGE_ROLES` |
| PUT/DELETE | `/api/v1/communities/{slug}/roles/{role_id}` | Update or delete a custom role; `MANAGE_ROLES` and role hierarchy |
| GET | `/api/v1/communities/{slug}/members/{username}/roles` | List a member's assigned custom roles |
| PUT/DELETE | `/api/v1/communities/{slug}/members/{username}/roles/{role_id}` | Assign or remove a custom role; `MANAGE_ROLES` and role hierarchy |
| PUT/DELETE | `/api/v1/communities/{slug}/channels/{channel_id}/permissions/{role_id}` | Set or reset channel role override; `MANAGE_ROLES` and role hierarchy |

Channel create/update JSON fields: `name`, `topic`, `kind` (`text`, `announcement`, `voice`), `category_id` (nullable), and non-negative `position`. Role create/update fields: `name`, `color` (nullable `#RRGGBB`), `position`, and `permissions` (integer bitset). Channel override fields are integer bitsets `allow` and `deny`; a bit cannot be present in both.

### Permission bitset

| Permission | Decimal bit |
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
| ADMINISTRATOR | 2048 |

Every workspace has an immutable `@everyone` baseline role. New members inherit it without a separate assignment. Existing Phase 05 administrators receive a community-scoped Administrators role; the existing owner/admin/member membership model remains compatible. Owners bypass permission checks. Only owners may create or grant the `ADMINISTRATOR` bit. Non-owners with `MANAGE_ROLES` may manage only roles below their highest assigned role and cannot grant permissions they do not themselves hold.

Channel overrides are limited to `VIEW_CHANNEL`, `SEND_MESSAGES`, `MANAGE_MESSAGES`, `CONNECT`, and `SPEAK`; they cannot grant workspace-wide authority. Effective channel permissions are calculated from inherited role grants, with explicit denies applied before explicit role allows. Private channels are implemented by denying `VIEW_CHANNEL` to the baseline role and allowing it to selected roles. A caller lacking channel visibility receives a non-disclosing not-found response.

Voice channels in this phase are metadata and authorization resources only. Message persistence/delivery, voice transport, realtime fan-out, and media remain in their separately scheduled phases.


## Phase 07 — Messaging and Conversations

All message routes require a valid bearer session. The service resolves the workspace slug, channel identity, active workspace state, current membership, and effective channel permissions from PostgreSQL on every request.

| Method | Path | Behavior |
|---|---|---|
| GET | /api/v1/communities/{slug}/channels/{channel_id}/messages | Read a channel timeline; optional before message UUID and limit (1–100; default 50) |
| POST | /api/v1/communities/{slug}/channels/{channel_id}/messages | Persist a message with a client-generated idempotency nonce and optional same-channel reply |
| PUT | /api/v1/communities/{slug}/channels/{channel_id}/messages/{message_id} | Edit own message or a message with effective MANAGE_MESSAGES |
| DELETE | /api/v1/communities/{slug}/channels/{channel_id}/messages/{message_id} | Soft-delete own message or a message with effective MANAGE_MESSAGES |

Send request fields: client_nonce (UUID generated by the client and reused for retries), content (1–4,000 visible Unicode characters), and optional reply_to_id (message UUID in the same channel). Edit request contains content. Timeline responses return chronological items and next_before; pass that cursor to retrieve the next older page. A nonce reused with the exact same content and reply target returns the original message. Reusing it with a different payload returns HTTP 409.

Message reads require effective VIEW_CHANNEL. Sending requires effective SEND_MESSAGES; announcement channels additionally require MANAGE_MESSAGES. Voice channels do not accept text messages. Authors may edit or delete their own messages while they retain channel visibility; moderators with MANAGE_MESSAGES may moderate any message in the channel. Deleted messages retain their identity and timeline position but expose an empty body and deleted: true.

The database enforces same-workspace channel membership for authors and same-channel reply references. Message creation, edit, delete, and their audit events commit atomically. Audit metadata intentionally excludes message content. Reactions, attachments, voice transport, and message search are not part of this API phase.

## Phase 08 — Realtime Infrastructure

| Protocol / Method | Path | Authentication | Behavior |
|---|---|---|---|
| WS | `/api/v1/realtime` | `Authorization: Bearer <token>` header on upgrade OR `identify` frame within 10s | First-party JSON realtime gateway (`v1`) |
| GET | `/api/v1/realtime/status` | Bearer | Returns protocol version, node ID, limits, current `active_sequence`, and caller/global connection counts |

Bearer tokens sent in query parameters (`token`, `access_token`) are rejected at HTTP upgrade with `400 Bad Request`. Text JSON frames are capped at 16 KiB; binary frames are rejected with close code `4000`.

### Client operations

| `op` | Key fields | Result |
|---|---|---|
| `identify` | `token`, optional `request_id` | Authenticates connection and returns `ready` with `session_id` and `latest_seq` |
| `resume` | `token`, `session_id`, `last_seq` | Re-authenticates, re-attaches still-authorized subscriptions, replays missed authorized events, and returns `resumed` (or `resume_expired`) |
| `heartbeat` | optional `request_id` | Returns `heartbeat_ack` with latest `seq` |
| `ack` | `seq` | Advances the connection's acknowledged sequence watermark |
| `channel.subscribe` | `community_slug`, `channel_id` | Verifies effective `VIEW_CHANNEL`; returns `channel.subscribed` or non-disclosing `not_found` |
| `channel.unsubscribe` | `channel_id` | Removes channel subscription and returns `channel.unsubscribed` |
| `community.subscribe` | `community_slug` | Verifies active membership; returns `community.subscribed` or non-disclosing `not_found` |
| `community.unsubscribe` | `community_id` | Removes community subscription and returns `community.unsubscribed` |
| `presence.update` | `state`, optional `activity` | Updates 90-second presence lease, fans out privacy-filtered `presence.updated`, and returns `presence.ack` |

### Server envelopes and control frames

All live domain events use a versioned `dispatch` envelope:

```json
{
  "op": "dispatch",
  "v": "v1",
  "event_id": "<uuid>",
  "seq": 42,
  "topic": "message.created",
  "timestamp": "<iso-8601>",
  "correlation_id": "<request-id-or-null>",
  "community_id": "<uuid-or-null>",
  "channel_id": "<uuid-or-null>",
  "data": {}
}
```

Topics emitted by REST and realtime mutations include `message.created`, `message.updated`, `message.deleted`, `channel.created`, `channel.updated`, `channel.archived`, `channel.restored`, `channel.permissions.updated`, `channel.permissions.reset`, `category.created`, `category.updated`, `category.deleted`, `role.created`, `role.updated`, `role.deleted`, `role.assigned`, `role.unassigned`, `community.updated`, `community.deleted`, `community.archived`, `community.restored`, `community.ownership.transferred`, `community.member.joined`, `community.member.left`, `community.member.removed`, `community.invitation.created`, `user.profile.updated`, `user.privacy.updated`, `relationship.request.sent`, `relationship.request.accepted`, `relationship.request.declined`, `relationship.request.cancelled`, `relationship.friend.removed`, `relationship.blocked`, `relationship.unblocked`, and `presence.updated`.

Control frames include `hello`, `ready`, `resumed`, `resume_expired`, `heartbeat_ack`, `channel.subscribed`, `channel.unsubscribed`, `channel.revoked`, `community.subscribed`, `community.unsubscribed`, `community.revoked`, `presence.ack`, and `error`.

### Close codes and limits

| Close code | Meaning |
|---:|---|
| `4000` | Invalid payload / binary frame |
| `4001` | Unauthorized, expired, or revoked session |
| `4002` | Handshake timeout (10s) |
| `4003` | Forbidden |
| `4004` | Per-account connection limit exceeded (max 8) |
| `4008` | Inbound frame rate limit exceeded (30 frames / 10s) |
| `4009` | Slow consumer backpressure limit exceeded (`256 KiB`) |
| `4010` | Server shutdown |

Global capacity is capped at 1,000 concurrent connections (`503` on upgrade), subscriptions at 200 per connection, and in-memory replay retention at 1,024 envelopes (5-minute resume window).

## Phase 09 — Voice and Video Orchestration & Signaling

Phase 09 adds DRIFT-owned voice/video session state, moderation, ICE/TURN configuration issuance, and standards-based WebRTC signaling on top of Phase 06 voice channels and the Phase 08 WebSocket gateway.

### REST endpoints

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/voice/ice-servers` | Returns validated STUN/TURN configuration and short-lived (10m) account-scoped TURN credentials when configured via environment |
| GET | `/api/v1/communities/{slug}/voice/sessions` | Lists active voice sessions in voice channels where caller currently has `VIEW_CHANNEL` |
| GET | `/api/v1/communities/{slug}/channels/{channel_id}/voice` | Returns active session snapshot (or `session: null`) for a voice channel |
| POST | `/api/v1/communities/{slug}/channels/{channel_id}/voice/join` | Joins voice channel (requires `VIEW_CHANNEL` + `CONNECT`), leaving any previous voice channel, and returns session, participant, `ice_config`, and `self_permissions` |
| DELETE | `/api/v1/communities/{slug}/channels/{channel_id}/voice/leave` | Leaves voice channel; ends the session automatically when last participant leaves |
| PUT | `/api/v1/communities/{slug}/channels/{channel_id}/voice/state` | Updates `self_muted`, `self_deafened`, `video_enabled`, and `screen_sharing` (requires `SPEAK` and no server mute to unmute/transmit video/screen) |
| PUT | `/api/v1/communities/{slug}/channels/{channel_id}/voice/participants/{username}` | Moderates participant (`server_muted`, `server_deafened`, `kick`); requires `MANAGE_MEMBERS` or `ADMINISTRATOR` (only owner may moderate owner) |

### WebSocket signaling operations (`WS /api/v1/realtime`)

| `op` | Key fields | Result |
|---|---|---|
| `voice.join` | `community_slug`, `channel_id`, optional media flags | Joins session bound to connection ID; returns `voice.joined` and broadcasts `voice.participant.joined` |
| `voice.leave` | `channel_id` | Leaves session; returns `voice.left` and broadcasts `voice.participant.left` (and `voice.session.ended` when empty) |
| `voice.heartbeat` | `channel_id` | Refreshes 90-second voice lease; returns `voice.heartbeat_ack` |
| `voice.state.update` | `channel_id`, optional media flags | Updates media state; returns `voice.state.ack` and broadcasts `voice.participant.updated` |
| `voice.signal` | `channel_id`, `target_account_id`, `signal_type`, `payload` | Validates co-participation and payload size (`12 KiB` SDP, `2 KiB` ICE candidate), relays ephemeral `voice.signal` directly to target only (never replayed or logged), and returns `voice.signal.ack` |

Lifecycle events (`voice.participant.joined`, `voice.participant.updated`, `voice.participant.left`, `voice.session.ended`) are dispatched only to accounts with current `VIEW_CHANNEL` access on the voice channel and are re-authorized on replay. Evicted, kicked, or permission-revoked participants receive `voice.revoked`.

## Phase 10 — File and Media Management

Phase 10 adds first-party binary media storage (`ObjectStorageAdapter` / `LocalDiskObjectStorage`), magic-byte validation, per-account storage quotas, short-lived HMAC-SHA256 signed access URLs, safe delivery headers, deletion/purge, and channel message attachments.

| Method | Path | Authentication | Behavior |
|---|---|---|---|
| POST | `/api/v1/media/upload?scope=&community_slug=&channel_id=&filename=` | Bearer | Raw binary upload (`Content-Type` must match file magic bytes). Authenticated before buffering; capped by `DRIFT_MEDIA_MAX_FILE_BYTES` (default `5 MiB`, avatars `2 MiB`). Returns `201` with metadata and signed `download_url`. |
| GET | `/api/v1/media/me` | Bearer | Lists caller's active media objects with `used_bytes` and `quota_bytes`. |
| GET | `/api/v1/media/{media_id}` | Bearer | Returns metadata and freshly signed URL if caller passes scope authorization (`404` otherwise). |
| POST | `/api/v1/media/{media_id}/sign` | Bearer | Issues a new short-lived signed download URL (`download_url`, `expires_at`, `ttl_secs`). |
| GET | `/api/v1/media/{media_id}/content?expires=&sig=` | Signed URL OR Bearer | Streams binary content with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Content-Disposition` (`inline` for raster images, `attachment` otherwise). |
| DELETE | `/api/v1/media/{media_id}` | Bearer | Soft-deletes metadata, unlinks object from storage, frees quota, invalidates signed URLs, and emits `media.deleted`. |

Optional header `X-Drift-Filename` may be used instead of the `filename` query parameter.

### Scopes and allowlisted MIME types

- `avatar`: `image/png`, `image/jpeg`, `image/gif`, `image/webp` (max `2 MiB`). Visibility follows profile visibility and bilateral blocks.
- `community_asset`: `image/png`, `image/jpeg`, `image/gif`, `image/webp`. Upload requires `MANAGE_COMMUNITY` or owner.
- `channel_attachment`: raster images plus `application/pdf`, `text/plain` (valid UTF-8, no NUL bytes), `audio/mpeg`, `audio/ogg`, `video/mp4`, and `video/webm`. Upload requires `VIEW_CHANNEL` + `SEND_MESSAGES` (and `MANAGE_MESSAGES` in announcement channels).

Active content types such as `image/svg+xml` and `text/html` are rejected. All JSON routes keep the `16 KiB` body limit.

### Message attachments

`POST /api/v1/communities/{slug}/channels/{channel_id}/messages` accepts an optional `attachment_ids` array (up to 5 UUIDs). Each ID must reference an active, unlinked `channel_attachment` uploaded by the caller in that same channel. The idempotency fingerprint includes sorted `attachment_ids`, so retrying with the same `client_nonce` and different attachments returns `409 Conflict`. Message objects include an `attachments` array of `MediaView` entries (omitting deleted objects).

### Realtime events

- `media.uploaded` and `media.deleted` are dispatched to the appropriate channel, community, or uploader user stream.

## Phase 11 — Notifications and Unread State

Phase 11 adds first-party notifications, preference toggles, workspace/channel mutes, monotonic channel read-state tracking, and live WebSocket notification sync.

### REST endpoints

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/notifications?unread_only=&before=&limit=` | Cursor-paginated caller notification inbox (`items`, `unread_count`, `next_before`). Filters out notifications from blocked actors, deleted messages, or channels where caller lost `VIEW_CHANNEL`. |
| GET | `/api/v1/notifications/unread` | Aggregated `unread_notifications`, `unread_mentions`, `total_unread_messages`, and per-channel unread/mute summary across visible active channels. |
| POST | `/api/v1/notifications/{notification_id}/read` | Marks one notification read and emits `notification.read` across caller sessions. |
| POST | `/api/v1/notifications/read-all` | Marks all unread notifications read (optional `{ "community_slug", "channel_id" }` filter) and emits `notification.read_all`. |
| DELETE | `/api/v1/notifications/{notification_id}` | Dismisses/deletes a notification (`204`) and emits `notification.deleted`. |
| GET / PUT | `/api/v1/notifications/settings` | Reads or updates `{ mentions_enabled, replies_enabled, relationships_enabled, invitations_enabled, role_updates_enabled }`. |
| PUT / DELETE | `/api/v1/notifications/mutes/communities/{slug}` | Mutes or unmutes a member community (non-disclosing `404` for non-members). |
| PUT / DELETE | `/api/v1/notifications/mutes/channels/{channel_id}` | Mutes or unmutes a visible channel (`VIEW_CHANNEL`). |
| PUT | `/api/v1/communities/{slug}/channels/{channel_id}/read` | Advances channel read cursor (`last_read_message_id` optional; defaults to latest channel message) and emits `channel.read.updated`. |

### Triggers and Realtime operations

- Notifications are emitted for `@username` mentions (max 20 per message), message replies, friend requests/acceptances, workspace invitations, role assignments, and ownership transfers, respecting bilateral blocks, channel permissions, user toggles, and mutes.
- Live WebSocket topics pushed exclusively to the recipient: `notification.created`, `notification.read`, `notification.read_all`, `notification.deleted`, `notification.settings.updated`, and `channel.read.updated`.
- Client WebSocket operations on `WS /api/v1/realtime`: `notification.read` (`notification_id`) and `channel.read` (`community_slug`, `channel_id`, optional `last_read_message_id`).

## Phase 12 — Search and Discovery

Phase 12 adds authenticated, permission- and privacy-enforcing search across messages, channels, communities, and users alongside enriched public workspace discovery.

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/search?q=&types=&community_slug=&limit=` | Unified search across `messages`, `channels`, `communities`, and `users` (`limit` `1..25`, default `10` per category). |
| GET | `/api/v1/search/messages?q=&community_slug=&channel_id=&author_username=&has_attachments=&limit=&offset=` | Searches non-deleted messages strictly across active channels where caller holds `VIEW_CHANNEL`. Returns hits with `snippet`, `score`, and `message` projections (`limit` `1..50`). |
| GET | `/api/v1/search/channels?q=&community_slug=&kind=&limit=&offset=` | Searches non-archived visible channels (name/topic) where caller holds `VIEW_CHANNEL`. |
| GET | `/api/v1/search/communities?q=&sort=&limit=&offset=` | Searches active `public` communities (`sort`: `relevance`, `members`, or `newest`), returning member, active channel, and 24-hour message counts. |
| GET | `/api/v1/discover/communities?q=&sort=&limit=&offset=` | Browse/discover active `public` communities (optional `q` query, defaults to `members` ordering). |
| GET | `/api/v1/search/users?q=&limit=&offset=` | Searches active user profiles visible to caller (`public` or `friends` when connected), excluding blocked accounts and private profiles. |

Requests scoped to an unauthorized `community_slug` or `channel_id` return non-disclosing `404`. Queries are bounded to 1–128 visible characters (`q`).

## Phase 13 — Roles and Permission Evaluation

Phase 13 exposes canonical permission bitset introspection, multi-layer override inheritance (`workspace base -> category role -> channel role -> channel member`), explainable effective permission evaluation, bulk role reordering, `@everyone` baseline configuration, and `VIEW_AUDIT_LOG`-gated authorization history.

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/permissions` | Returns canonical permission catalog (`key`, `bit`, `value`, `scope`, `owner_only_grant`, `description`). |
| GET | `/api/v1/communities/{slug}/permissions/me?channel_id=` | Evaluates caller's effective workspace or channel permissions with inheritance breakdown. |
| POST | `/api/v1/communities/{slug}/permissions/evaluate` | Evaluates `{ permissions: string[], channel_id?, username? }` returning `{ allowed, missing_permissions, effective_bitset, effective_permissions }`. |
| GET | `/api/v1/communities/{slug}/members/{username}/permissions?channel_id=` | Evaluates another member's effective workspace or channel permissions (requires `MANAGE_ROLES`, `ADMINISTRATOR`, or owner). |
| GET | `/api/v1/communities/{slug}/permissions/audit-log?before=&limit=` | Cursor-paginated role and permission audit events (requires `VIEW_AUDIT_LOG`, `ADMINISTRATOR`, or owner). |
| PUT | `/api/v1/communities/{slug}/roles/default` | Updates `@everyone` baseline `permissions` (cannot grant `ADMINISTRATOR`; keeps `is_default` and `position: 0`). |
| PUT | `/api/v1/communities/{slug}/roles/reorder` | Atomically reorders custom roles (`{ roles: [{ role_id, position }] }`) enforcing role hierarchy bounds. |
| GET | `/api/v1/communities/{slug}/roles/{role_id}/members` | Lists active workspace members holding a role (or all active members for `@everyone`). |
| GET | `/api/v1/communities/{slug}/categories/{category_id}/permissions` | Lists category-level role overrides (`MANAGE_ROLES` or `MANAGE_CHANNELS`). |
| PUT / DELETE | `/api/v1/communities/{slug}/categories/{category_id}/permissions/{role_id}` | Sets or resets category role `allow`/`deny` overrides inherited by member channels. |
| GET | `/api/v1/communities/{slug}/channels/{channel_id}/permissions` | Lists channel role overrides, inherited category role overrides, and member channel overrides. |
| GET | `/api/v1/communities/{slug}/channels/{channel_id}/permissions/effective?username=` | Evaluates effective channel permissions and per-layer trace (self or `MANAGE_ROLES` for target). |
| PUT / DELETE | `/api/v1/communities/{slug}/channels/{channel_id}/permissions/members/{username}` | Sets or resets member-specific channel `allow`/`deny` overrides enforcing hierarchy and non-escalation. |

## Phase 14 — Moderation and Safety

Phase 14 provides first-party workspace moderation actions (bans, timed timeouts, warnings), channel slowmode, atomic bulk message purges, workspace safety policies (literal blocked terms and mention caps), safety/abuse reporting, and cursor-paginated moderation audit logs.

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/communities/{slug}/moderation/bans` | Lists active workspace bans (requires `MANAGE_MEMBERS`). |
| PUT / DELETE | `/api/v1/communities/{slug}/moderation/bans/{username}` | Bans (optional `reason`, `delete_message_seconds` `0..604800`, evicts live WS + voice and revokes invites) or unbans an account. |
| GET | `/api/v1/communities/{slug}/moderation/timeouts` | Lists active (non-expired) workspace member timeouts (`MANAGE_MEMBERS`). |
| PUT / DELETE | `/api/v1/communities/{slug}/moderation/members/{username}/timeout` | Sets (`duration_seconds` `60..2419200`, evicts voice while keeping read-only access) or clears a member timeout. |
| GET / POST | `/api/v1/communities/{slug}/moderation/warnings` | Lists warnings (optional `?username=`) or issues a moderator warning (`username`, `reason`). |
| DELETE | `/api/v1/communities/{slug}/moderation/warnings/{warning_id}` | Removes a moderation warning respecting target hierarchy. |
| PUT | `/api/v1/communities/{slug}/channels/{channel_id}/slowmode` | Sets per-channel send cooldown (`slowmode_seconds` `0..21600`, requires `MANAGE_CHANNELS` or `MANAGE_MESSAGES`). |
| POST | `/api/v1/communities/{slug}/channels/{channel_id}/messages/bulk-delete` | Soft-deletes `2..100` active messages in a single channel and fans out `message.deleted` (`MANAGE_MESSAGES`). |
| GET / PUT | `/api/v1/communities/{slug}/moderation/safety-rules` | Reads (`MANAGE_COMMUNITY | MANAGE_MESSAGES`) or configures (`MANAGE_COMMUNITY`) literal `blocked_terms` (`max 50`), `block_action` (`reject` / `reject_and_warn`), and `max_mentions_per_message` (`1..20` or `null`). |
| POST | `/api/v1/reports` | Submits an abuse/safety report targeting a readable `message`, `user`, or visible `community` (non-disclosing `404`, duplicate active report `409`). |
| GET | `/api/v1/reports/mine` | Lists caller-submitted reports. |
| GET / PUT | `/api/v1/communities/{slug}/moderation/reports` | Reviews workspace report queue (`?status=open|reviewing|resolved|dismissed`) and updates status/resolution notes (`PUT .../reports/{report_id}`). |
| GET | `/api/v1/communities/{slug}/moderation/logs?action=&before=&limit=` | Cursor-paginated moderation audit feed (`VIEW_AUDIT_LOG | MANAGE_MEMBERS`). |

## Phase 15 — Enterprise Features

Phase 15 introduces organization governance, linked enterprise workspaces, custom enterprise RBAC roles, security policies, compliance metadata, retention policies and legal holds, verifiable audit exports, validated OIDC/SAML SSO provider registration, SCIM v2 provisioning interfaces, and security posture reporting.

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/enterprise/permissions` | Returns canonical 11-bit enterprise organization permission catalog. |
| POST / GET | `/api/v1/organizations` / `/api/v1/organizations/mine` | Creates an organization (`deployment_mode`: `self_hosted`, `dedicated`, `sovereign`) or lists caller organizations. |
| GET / PUT | `/api/v1/organizations/{slug}` | Reads (member) or updates (`ORG_MANAGE_ORGANIZATION`) organization metadata and deployment mode. |
| GET | `/api/v1/organizations/{slug}/security-posture` | Returns policy checklist, active SSO/token/hold counts, compliance state, and 0–100 security posture score. |
| GET / POST | `/api/v1/organizations/{slug}/members` | Lists org members or adds an active DRIFT user (enforces `allowed_email_domains`). |
| PUT / DELETE | `/api/v1/organizations/{slug}/members/{username}` | Updates base role/status or removes member (suspension/removal revokes linked workspace access and evicts WS sessions). |
| GET / POST / DELETE | `/api/v1/organizations/{slug}/roles` (`/{role_id}`) | Lists, creates, or deletes custom enterprise roles (system roles protected; non-owners cannot escalate). |
| PUT / DELETE | `/api/v1/organizations/{slug}/members/{username}/roles/{role_id}` | Assigns or removes an enterprise role from an organization member. |
| GET / PUT / DELETE | `/api/v1/organizations/{slug}/workspaces` (`/{community_slug}`) | Lists, links (workspace owner only), or unlinks communities (blocked if legal hold active). |
| GET / PUT | `/api/v1/organizations/{slug}/policies` | Reads or updates MFA/SSO/visibility/external-invite/domain/password/session policies. |
| GET / PUT | `/api/v1/organizations/{slug}/compliance` | Reads or updates residency region, data classification, frameworks (`soc2`, `iso27001`, `gdpr`, `hipaa`, `fedramp`), DPA acceptance, and security contact email. |
| GET / PUT | `/api/v1/organizations/{slug}/retention` | Reads or updates message, audit, and media retention windows (`1..3650` days or `null`). |
| POST | `/api/v1/organizations/{slug}/retention/sweep` | Previews (`dry_run: true`, default) or executes retention sweep across linked workspaces while preserving records under legal hold. |
| GET / POST | `/api/v1/organizations/{slug}/legal-holds` | Lists or creates org/workspace/channel legal holds (`POST .../legal-holds/{hold_id}/release` releases). |
| GET / POST / DELETE | `/api/v1/organizations/{slug}/sso/providers` (`/{provider_id}`) | Registers HTTPS-only OIDC/SAML providers (private/loopback hosts blocked; client secret stored only as SHA-256 fingerprint). |
| GET / POST / DELETE | `/api/v1/organizations/{slug}/provisioning/tokens` (`/{token_id}`) | Issues one-time `drift_scim_*` tokens (stored as SHA-256 hash) or revokes existing tokens. |
| GET / POST | `/api/v1/organizations/{slug}/audit-exports` | Lists or generates `json`/`ndjson` compliance audit exports with redacted metadata and SHA-256 digest. |
| GET | `/api/v1/organizations/{slug}/audit-exports/{export_id}/download` | Downloads export payload as an attachment with `X-Drift-Export-Sha256`. |
| GET / POST | `/api/v1/scim/v2/Users` | SCIM v2 directory listing and user provisioning (authenticated via org provisioning bearer token). |
| PATCH / DELETE | `/api/v1/scim/v2/Users/{account_id}` | SCIM v2 user activation/deactivation or deprovisioning (revokes linked workspace memberships). |

## Phase 17 — Platform APIs, Webhooks, Plugins, and SDKs

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/platform/scopes` | Canonical API token scope catalog. |
| GET | `/api/v1/platform/events` | Canonical outgoing webhook event catalog. |
| GET | `/api/v1/platform/openapi.json` | Machine-readable OpenAPI 3.1 specification. |
| GET / POST | `/api/v1/platform/apps` | List or create developer applications (`bot`, `integration`, `extension`). |
| GET / PUT / DELETE | `/api/v1/platform/apps/{app_id}` | Inspect, update/disable, or delete an owned developer app (revokes tokens and removes plugins). |
| GET / POST | `/api/v1/platform/apps/{app_id}/tokens` | List or issue scoped `drift_pat_*` API tokens (plaintext returned once). |
| DELETE | `/api/v1/platform/apps/{app_id}/tokens/{token_id}` | Immediately revoke an API token. |
| GET / POST | `/api/v1/communities/{slug}/webhooks` | List or register HTTPS/SSRF-validated workspace webhooks (`MANAGE_COMMUNITY`). |
| PUT / DELETE | `/api/v1/communities/{slug}/webhooks/{webhook_id}` | Update/toggle or delete a workspace webhook. |
| POST | `/api/v1/communities/{slug}/webhooks/{webhook_id}/rotate-secret` | Rotate HMAC signing secret (returned once). |
| POST | `/api/v1/communities/{slug}/webhooks/{webhook_id}/ping` | Record a signed `webhook.ping` delivery envelope. |
| GET | `/api/v1/communities/{slug}/webhooks/{webhook_id}/deliveries` | List recent signed delivery records with SHA-256 digests. |
| GET / POST | `/api/v1/communities/{slug}/plugins` | List or install workspace extension manifests (enforces unique slash commands). |
| PUT / DELETE | `/api/v1/communities/{slug}/plugins/{plugin_id}` | Enable/disable or uninstall a workspace extension. |
| GET | `/api/v1/platform/bot/me` | Token-scoped (`profile:read`) app and token identity. |
| GET | `/api/v1/platform/bot/communities` | Token-scoped (`communities:read`) workspace listing. |
| GET | `/api/v1/platform/bot/communities/{slug}/channels` | Token-scoped (`channels:read`) visible channels. |
| GET / POST | `/api/v1/platform/bot/communities/{slug}/channels/{channel_id}/messages` | Token-scoped (`messages:read` / `messages:write`) message read and send. |
| GET | `/api/v1/platform/bot/communities/{slug}/members` | Token-scoped (`members:read`) member roster. |

## Phase 18 — Infrastructure, Probes, and Scaling Controls

| Method | Path | Authentication | Behavior |
|---|---|---|---|
| GET | `/api/v1/health/live` | None | Process liveness probe (`status`, `service`, `api_version`, `node_id`). |
| GET | `/api/v1/health/ready` | None | Readiness probe; flips to `503` while draining or if store/persistence unavailable. |
| GET | `/api/v1/health/startup` | None | Startup completion probe (`200` once initial snapshot restore and setup finish). |
| GET | `/api/v1/infra/status` | Operator | Node runtime, memory, load-shedding/event-loop lag, rate limits, cache, persistence, realtime, and entity counts. |
| GET | `/api/v1/infra/metrics` | Operator | Prometheus `text/plain; version=0.0.4` metrics exposition. |
| GET | `/api/v1/infra/tasks` | Operator | List supervised background maintenance tasks and run histories. |
| POST | `/api/v1/infra/tasks/{task_name}/run` | Operator | Trigger a supervised maintenance task on demand (`sweep_expired_leases`, `sweep_rate_limits_and_cache`, `checkpoint_store_snapshot`). |
| GET / POST | `/api/v1/infra/snapshots` | Operator | List verified checkpoints or trigger an immediate atomic store snapshot (`201`). |
| POST | `/api/v1/infra/cache/purge` | Operator | Purge all entries from the ephemeral cache store. |

Operator endpoints accept either `Authorization: Bearer <DRIFT_OPERATOR_TOKEN>` (when configured) or an active session belonging to an organization or workspace owner/admin.

## Phase 19 — Security, MFA, Recovery, and Posture Controls

| Method | Path | Authentication | Behavior |
|---|---|---|---|
| POST | `/api/v1/auth/recovery/confirm` | None (rate-limited) | Resets passphrase using an offline recovery key or MFA backup code and revokes all active sessions + WebSockets. |
| GET | `/api/v1/accounts/me/mfa/status` | Bearer | Returns account TOTP 2FA state, remaining backup code count, and offline recovery key prefix. |
| POST | `/api/v1/accounts/me/mfa/enroll` | Bearer | Starts TOTP 2FA enrollment and returns a Base32 secret and `otpauth://` URI. |
| POST | `/api/v1/accounts/me/mfa/enable` | Bearer | Confirms a 6-digit TOTP code (`±1` step, replay-guarded), enables 2FA, and returns 8 one-time backup codes. |
| POST | `/api/v1/accounts/me/mfa/disable` | Bearer | Verifies current passphrase plus a TOTP or backup code to disable 2FA. |
| POST | `/api/v1/accounts/me/recovery-key` | Bearer | Verifies current passphrase and issues/rotates a single-use `drift_rk_*` offline recovery key. |
| POST | `/api/v1/accounts/me/email/verification-request` | Bearer | Issues a 15-minute single-use email verification code for unverified accounts. |
| POST | `/api/v1/accounts/me/email/verify` | Bearer | Consumes a verification code and marks the account `email_verified: true`. |
| GET | `/api/v1/security/posture` | Operator | Returns live security posture checks, MFA/verification counts, active lockouts, circuit breakers, and idempotency stats. |
| POST | `/api/v1/security/circuit-breakers/{name}/reset` | Operator | Manually resets an open/half-open circuit breaker back to `closed`. |

`POST`, `PUT`, and `PATCH` requests under `/api/v1/*` (excluding `/auth/*` and `/media/upload`) accept an `Idempotency-Key` header: matching retries replay the stored response (`X-Idempotency-Replayed: true`), while payload mismatches fail with `409 idempotency_conflict`.

## Phase 20 — Release Metadata

| Method | Path | Authentication | Behavior |
|---|---|---|---|
| GET | `/api/v1/release` | None | Returns platform release manifest (`name`, `version`, `release_channel`, `api_version`, `node_runtime`, `storage`, and `capabilities`). |
