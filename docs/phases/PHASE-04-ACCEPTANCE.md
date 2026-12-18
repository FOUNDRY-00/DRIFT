# Phase 04 — Users and Relationships Acceptance

## Scope

- User profiles and editable unique usernames.
- Avatar reference management.
- Contact requests, friends, blocking, and relationship lifecycle.
- Profile visibility and contact-request privacy.
- User preferences.
- Online status and activity state.
- Durable user and relationship audit events.

## Implementation

- [x] Dedicated users module registered after identity through the Phase 02 typed module lifecycle.
- [x] PostgreSQL profile, privacy, preference, relationship, block, presence, and user-audit schema.
- [x] Existing accounts receive deterministic, editable usernames during migration.
- [x] Username normalization, format validation, and unique database constraint.
- [x] Profile editing for display name, biography, and optional validated HTTPS avatar URL.
- [x] Profile responses exclude email addresses and all credential material.
- [x] Public profile reads enforce public/friends/private visibility and hide blocked users.
- [x] Contact request send, incoming/outgoing lists, accept, decline, cancellation, mutual-request acceptance, friend listing, and removal.
- [x] Relationship operations serialize account-row locks in UUID order to avoid lock-order deadlocks.
- [x] Blocking removes both-direction requests and accepted relationships atomically; block checks apply in both directions.
- [x] Privacy settings govern profile visibility, request acceptance, online status, and activity visibility.
- [x] Locale, theme, reduced-motion, and compact-layout preferences.
- [x] PostgreSQL-backed presence leases for online, idle, DND, and offline with a 90-second expiry.
- [x] Presence privacy and relationship visibility enforced server-side.
- [x] Durable user audit events for profile/privacy/preferences, relationship, block, and presence changes.
- [x] Versioned authenticated APIs for profiles, relationships, privacy, preferences, and presence.
- [x] Validation unit tests for usernames, profile fields, avatar URLs, locale, and activity.
- [x] Live PostgreSQL integration coverage for profile updates, contact-request policy, request acceptance, preferences, presence privacy, blocking, profile visibility, and cleanup.

## API contract

| Method | Path | Authentication | Behavior |
|---|---|---|---|
| GET | /api/v1/users/me/profile | Bearer | Read editable profile |
| PUT | /api/v1/users/me/profile | Bearer | Replace username/display name/bio/avatar reference |
| GET | /api/v1/users/{username} | Bearer | Read profile subject to privacy and block rules |
| GET/PUT | /api/v1/users/me/privacy | Bearer | Read/update privacy controls |
| GET/PUT | /api/v1/users/me/preferences | Bearer | Read/update client preferences |
| PUT | /api/v1/users/me/presence | Bearer | Set/refresh presence lease or go offline |
| GET | /api/v1/users/{username}/presence | Bearer | Read presence subject to privacy |
| GET | /api/v1/relationships | Bearer | Friends and incoming/outgoing requests |
| POST | /api/v1/relationships/requests | Bearer | Send contact request |
| POST | /api/v1/relationships/requests/{username}/accept | Bearer | Accept incoming request |
| POST | /api/v1/relationships/requests/{username}/decline | Bearer | Decline incoming request |
| DELETE | /api/v1/relationships/requests/{username} | Bearer | Cancel outgoing request |
| DELETE | /api/v1/relationships/friends/{username} | Bearer | Remove friend |
| GET | /api/v1/relationships/blocks | Bearer | List blocked accounts |
| PUT/DELETE | /api/v1/relationships/blocks/{username} | Bearer | Block/unblock account |

## Security and architectural boundaries

- Avatar URLs must be absolute HTTPS URLs, contain no credentials or fragments, and must not target local/private literal IP addresses. DRIFT does not fetch or proxy these URLs; clients load them directly. Avatar bytes, upload validation, storage quotas, and signed media delivery belong to Phase 10.
- Relationship mutations lock both account rows in deterministic UUID order and check blocks in both directions.
- Blocked users are indistinguishable from unavailable users on profile/presence lookup.
- Presence is a database-backed expiring lease. Clients must refresh it; realtime fan-out, cross-node session routing, and synchronization belong to Phase 08.
- User search/discovery belongs to Phase 12.
- Email verification, recovery, MFA, and account/device security remain Phase 03 hardening gates and are not claimed by this phase.

## Verification status

**Verification result: PASS.** GitHub Actions run 50275687759 passed on implementation commit 097574ba4df45bc1f746f5f5e63bfc45832df3e2.

- `cargo fmt --all -- --check` — passed.
- `cargo clippy --workspace --all-targets --all-features -- -D clippy::all` — passed.
- `cargo test --workspace --all-features` — passed (24 platform/workspace tests passed; PostgreSQL integration tests are intentionally ignored in this stage).
- `cargo test -p drift-platform --all-features -- --ignored` against PostgreSQL 16 — passed (3 integration tests, including profile/relationship/privacy/preferences/presence lifecycle).

The phase implementation is CI-verified and ready for review. This does not imply production deployment or implementation of the explicitly deferred Phase 08, 10, and 12 capabilities.

## Explicit limitations

- This phase does not implement binary avatar uploads or media storage.
- Presence leases provide durable current-state reads, not realtime delivery or guaranteed multi-node synchronization.
- User search and discovery are not implemented.
- Privacy is enforced by the currently exposed profile, relationship, and presence endpoints; future domain endpoints must call the same policy boundary before exposing user-associated data.
