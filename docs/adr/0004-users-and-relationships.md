# ADR 0004: Users and Relationships

- Status: Accepted for Phase 04 implementation
- Date: 2026-12-18

## Context

Phase 04 introduces user-facing profile data, relationship state, privacy preferences, and online/activity status. The Phase 03 identity subsystem remains the authority for account identity and credentials. User data must not leak email addresses or authentication material, and privacy/block rules must be enforced on the server.

## Decisions

1. Keep profiles and relationships in a dedicated users module registered after identity through the existing typed module contract.
2. Keep profile metadata separate from account credentials. Public profile projections contain account ID, username, display name, biography, and avatar reference only.
3. Store normalized lowercase usernames with a database unique constraint. Existing accounts receive deterministic editable initial usernames during migration.
4. Model contact requests as directional rows with pending/accepted/declined states. Accepted relationships are mutual regardless of row direction.
5. Serialize two-account relationship mutations by locking account rows in ascending UUID order. This gives block and request operations a consistent lock order.
6. Blocking is directional, but profile/presence privacy treats a block in either direction as a visibility boundary. Creating a block removes both-direction requests and accepted relationships atomically.
7. Store profile visibility, contact-request policy, online visibility, and activity visibility separately from user client preferences. Defaults are friends-only profile visibility and hidden online/activity status; users explicitly opt into broader exposure.
8. Store preferences as typed columns rather than arbitrary JSON so validation and future migrations remain explicit.
9. Represent online/idle/DND as PostgreSQL leases with a 90-second expiry. Offline removes the lease. Phase 08 owns realtime fan-out and multi-node synchronization.
10. Phase 04 stores only an optional validated HTTPS avatar URL. DRIFT does not fetch/proxy it; Phase 10 owns binary upload, media scanning, storage and signed delivery.
11. Record user/relationship lifecycle actions in a dedicated durable audit table without private biography content, avatar URLs, credentials, or session tokens.

## Consequences

- Profile and presence reads are privacy-aware and return not-found for blocked or hidden users to avoid revealing account existence.
- Contact requests are subject to the recipient's policy and bilateral block state.
- A client must refresh presence before the lease expires.
- Avatar references currently point to client-loaded HTTPS resources; this is intentionally temporary until Phase 10's first-party media asset model exists.
- New endpoints that expose user-associated information must reuse the privacy/block boundary rather than querying user tables directly.
