# Phase 03 — Accounts and Authentication Acceptance

## Scope

- Account creation and normalized identity.
- Password credential storage and verification.
- Login and logout.
- Opaque session issuance, expiry, and revocation.
- Authenticated account access.
- Password change and global session invalidation.
- Durable identity lifecycle audit records.
- Versioned authentication and account HTTP endpoints.

## Implementation

- [x] Dedicated identity module registered through Phase 02 typed service contracts and module lifecycle.
- [x] PostgreSQL account, session, and identity-audit schema with unique normalized email and integrity constraints.
- [x] Argon2id password hashing (19,456 KiB, two iterations, one lane, 32-byte output).
- [x] Password length policy: 15–128 UTF-8 bytes; display-name and email validation.
- [x] Password hashing and verification executed through Tokio's blocking pool with a four-operation semaphore to bound Argon2 memory use.
- [x] Random 256-bit URL-safe opaque bearer tokens; only SHA-256 token digests are stored.
- [x] Seven-day absolute session expiry, logout revocation, and password-change revocation of all sessions.
- [x] Atomic account + initial session + audit event transaction.
- [x] Durable audit events for account creation, session creation/revocation, and password change; no credentials in audit metadata.
- [x] Generic login failure and dummy Argon2 verification for unknown accounts.
- [x] Versioned endpoints for register, login, logout, current account, and password change.
- [x] Structured non-sensitive error envelopes, 16 KiB JSON body limit, no-store and security response headers.
- [x] Unit tests for validation, Argon2 salted hashing/verification, token generation/digests, and protected routes.
- [x] Live PostgreSQL integration test for registration, normalized-email uniqueness, persisted Argon2 hashes and token digests, login failures, session authentication/expiry, password change, all-session revocation, logout, and cleanup.

## API contract

| Method | Path | Authentication | Result |
|---|---|---|---|
| POST | /api/v1/auth/register | None | 201 + account and one-time bearer session |
| POST | /api/v1/auth/login | None | 200 + account and one-time bearer session |
| POST | /api/v1/auth/logout | Bearer | 204; revokes current session |
| GET | /api/v1/accounts/me | Bearer | 200 + public account |
| POST | /api/v1/accounts/me/password | Bearer | 204; changes password and revokes all sessions |

## Verification status

**Verification result: PASS.** GitHub Actions run 50271115233 passed on implementation commit d41fb7adad2bd5f1ec6c7155d41163b384f08e38.

- cargo fmt --all -- --check — passed.
- cargo clippy --workspace --all-targets --all-features -- -D clippy::all — passed.
- cargo test --workspace --all-features — passed.
- cargo test -p drift-platform --all-features -- --ignored — passed against PostgreSQL 16, including both the Phase 02 persistence test and Phase 03 identity lifecycle test.

The implementation is CI-verified and ready for review. Production deployment gates below remain open; this does not imply that email verification, MFA, recovery, or distributed abuse controls exist.

## Explicit limitations and production gates

- Email addresses are not verified by this phase. The public account response exposes email_verified=false until a future verification workflow confirms ownership.
- Password reset/recovery, MFA, OAuth/OIDC federation, roles, permissions, account suspension administration, and device/session listing are not implemented.
- Registration and login require trusted-edge rate limiting before exposure to the public internet. Do not trust arbitrary X-Forwarded-For headers in the application.
- Production deployment requires HTTPS/TLS termination, secret-safe operations, monitoring for authentication abuse, and a documented recovery/incident process.
- This service is database-backed; it does not provide stateless JWTs or offline authentication.
