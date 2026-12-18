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
