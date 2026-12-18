# DRIFT HTTP API — v1

All application routes are rooted at `/api/v1`. Protected endpoints require:

```http
Authorization: Bearer <session-token>
```

Session tokens are issued by the Phase 03 registration/login endpoints. Responses use JSON unless the status is `204 No Content`. Middleware adds `X-Request-Id`, `X-Drift-Api-Version`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`. JSON request bodies are limited to 16 KiB.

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

Common status codes are 400 for invalid input, 401 for missing/invalid sessions, 404 for missing or privacy-hidden users/relationships, 409 for username/relationship conflicts, 413 for oversized JSON bodies, and 500 for internal failures. Database and driver details are never returned.
