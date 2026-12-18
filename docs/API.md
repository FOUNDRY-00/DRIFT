# DRIFT HTTP API — v1

All application routes are rooted at `/api/v1`. Protected endpoints require:

```http
Authorization: Bearer <session-token>
```

Responses use JSON unless the status is `204 No Content`. Middleware adds `X-Request-Id`, `X-Drift-Api-Version`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`. JSON request bodies are limited to 16 KiB.

## Communities and workspaces

| Method | Path | Result |
|---|---|---|
| POST | `/communities` | 201, create public/private community and owner membership |
| GET | `/communities/mine` | 200, caller's active/archived memberships |
| GET | `/communities/discover?q=&limit=20&offset=0` | 200, active public communities |
| GET | `/communities/{slug}` | 200, visible community metadata |
| PUT | `/communities/{slug}` | 200, update name, description, visibility |
| GET | `/communities/{slug}/members` | 200, active members and workspace membership labels |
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

Invite and ownership-transfer bodies both use:

```json
{ "username": "another_user" }
```

Invitations target an existing active DRIFT account and expire after seven days. Only the intended invitee can accept or decline. Invitations are invalidated by bilateral blocks and community archive/deletion. Private communities are excluded from discovery and are hidden from non-members. Public communities may be discovered and joined by authenticated active accounts.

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

## User profiles, privacy, relationships, and presence

See the Phase 04 API contract in the user and relationship section of the platform API reference and `docs/phases/PHASE-04-ACCEPTANCE.md`.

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
