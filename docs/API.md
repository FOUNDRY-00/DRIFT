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

### WebSocket gateway (initial Phase 08 slice)

`GET /api/v1/realtime` upgrades an authenticated HTTP request to a WebSocket connection. The client must send the existing session token in the `Authorization: Bearer <session-token>` header; tokens in URL query strings are not accepted. The server assigns a separate realtime session ID and sends the current process-local presence snapshot after upgrade.

The server sends WebSocket ping frames every 30 seconds. A connection is closed after 90 seconds without an incoming frame. The process permits at most 10,000 concurrent WebSocket connections and 16 concurrent realtime sessions per account; individual frames and messages are limited to 16 KiB. Closing a socket removes its realtime session, and an account is considered offline only after its final session disconnects.

This initial gateway is not yet a durable or multi-node event stream. It does not yet fan out privacy-filtered presence or message events to other accounts, reconcile PostgreSQL presence leases, or provide replay after reconnect. Browser clients that cannot set an Authorization header require a future short-lived, single-use connection-ticket flow.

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

The database enforces same-workspace channel membership for authors and same-channel reply references. Message creation, edit, delete, and their audit events commit atomically. Audit metadata intentionally excludes message content. Realtime delivery, reactions, attachments, voice transport, and message search are not part of this API phase.
