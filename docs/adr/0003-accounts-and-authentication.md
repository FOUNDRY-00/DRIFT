# ADR 0003: Account Credentials and Bearer Sessions

- Status: Accepted for Phase 03 implementation
- Date: 2026-12-18

## Context

Phase 03 introduces the first end-user identity boundary. It must integrate with the Phase 02 modular monolith and PostgreSQL abstraction without leaking credentials into shared configuration, logs, events, or unrelated modules.

## Decisions

1. Keep accounts and authentication inside the existing Rust platform process as a dedicated identity module. Do not introduce a separate identity microservice.
2. Normalize email addresses for case-insensitive account lookup and enforce uniqueness in PostgreSQL.
3. Hash passwords with Argon2id v1.3 using explicit parameters of 19,456 KiB memory, two iterations, one lane, and a 32-byte output. Enforce a 15-byte minimum and 128-byte maximum. Execute password hashing and verification on Tokio's blocking pool, with a four-operation semaphore to bound per-process Argon2 memory use.
4. Issue 256-bit cryptographically random opaque bearer tokens. Return a token only at session creation; persist only its SHA-256 digest. Never log or serialize token digests.
5. Give sessions a seven-day absolute lifetime. Logout revokes one session. A password change revokes every account session.
6. Commit account creation, initial session creation, and their durable audit records in one database transaction.
7. Persist security lifecycle audit events in PostgreSQL. Audit metadata must never contain passwords, bearer tokens, password hashes, or raw authentication headers.
8. Use generic login failure responses and perform a dummy Argon2 verification for unknown email addresses to reduce account-enumeration timing signals.
9. Expose versioned REST endpoints under /api/v1. Use Authorization: Bearer; do not set browser cookies in this phase, so cookie-based CSRF handling is not introduced.
10. Cap JSON request bodies at 16 KiB and mark API responses no-store. Authentication endpoints return structured, non-sensitive error envelopes.
11. Email verification, password recovery, MFA, federation, role/permission authorization, and distributed rate limiting require separate delivery and policy decisions. Unverified accounts are explicitly marked; product actions that require verified ownership must enforce that state.

## Consequences

- Argon2id is a deliberate CPU and memory cost and must be load-tested against deployment capacity.
- Database compromise does not directly reveal reusable bearer tokens; password hashes remain subject to offline cracking risk.
- Session revocation is immediately effective because every authenticated request checks PostgreSQL.
- The database is required for authentication. This phase does not provide stateless JWT verification or offline authentication.
- Public internet deployment is gated on TLS termination, trusted-edge request throttling for registration/login, email verification/recovery, and an operational abuse-response policy.
