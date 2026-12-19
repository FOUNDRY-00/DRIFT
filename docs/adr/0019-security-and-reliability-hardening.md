# ADR 0019: Security and Reliability Hardening

- Status: Accepted
- Date: 2026-12-19

## Context

Prior phases implemented DRIFT identity, workspaces, permissions, messaging, realtime WebSockets, enterprise governance, platform APIs, and infrastructure scaling. Before release, the platform requires end-to-end authentication hardening (TOTP MFA, recovery keys, email verification, brute-force lockouts), strict browser security boundaries (CSP, security headers, origin allowlisting), mutation replay safety (`Idempotency-Key`), fault-isolation circuit breakers, and an operator security posture audit endpoint.

## Decision

1. **First-Party RFC 6238 TOTP MFA (`src/security.ts`, `src/identity.ts`)**:
   - Accounts enroll via `POST /api/v1/accounts/me/mfa/enroll` (generating a 160-bit Base32 secret and `otpauth://` URI) and activate via `POST /api/v1/accounts/me/mfa/enable` after proving a valid 6-digit TOTP code (`±1` 30-second window with `last_used_step` replay blocking).
   - Activation issues 8 single-use backup recovery codes stored solely as SHA-256 digests (`timingSafeEqual` verified and atomically consumed on use).
   - Password validation runs prior to checking MFA status during `POST /api/v1/auth/login` so unauthenticated callers cannot enumerate MFA adoption.

2. **Offline Recovery Keys & Account Recovery (`POST /api/v1/accounts/me/recovery-key`, `POST /api/v1/auth/recovery/confirm`)**:
   - Recovery never returns plaintext reset tokens on an unauthenticated route. Instead, signed-in accounts generate single-use `drift_rk_*` offline recovery keys (SHA-256 hashed at rest).
   - Submitting a valid recovery key or MFA backup code resets the passphrase via scrypt, revokes every active session and WebSocket connection, consumes the used credential, and clears auth lockouts.

3. **Brute-Force Lockout (`AuthLockoutManager`)**:
   - Tracks consecutive sign-in and recovery failures per hashed email key across a configurable window (`DRIFT_AUTH_MAX_ATTEMPTS`, `DRIFT_AUTH_LOCKOUT_SECS`), rejecting locked accounts with HTTP `429 auth_temporarily_locked` and emitting security audit events without logging secrets or plaintext emails.

4. **Strict HTTP Security Headers & CORS Allowlist (`server.ts`, `src/config.ts`)**:
   - Responses enforce `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`, and strict `Content-Security-Policy` policies (`default-src 'none'` on `/api/*`; framing blocked on `/`).
   - Wildcard CORS (`*`) is never sent; cross-origin `/api/*` requests require an explicit match in `DRIFT_ALLOWED_ORIGINS` or same-origin `Host`, returning `403 origin_not_allowed` otherwise.

5. **Mutation Idempotency Replay & Circuit Breakers (`IdempotencyManager`, `CircuitBreakerRegistry`)**:
   - Mutating `/api/v1/*` JSON endpoints honor `Idempotency-Key` scoped per caller token hash, method, and path, replaying exact `2xx` responses (`X-Idempotency-Replayed: true`) and returning `409 idempotency_conflict` when payloads differ under the same key.
   - `CircuitBreakerRegistry` (`closed`/`open`/`half_open`) guards persistence and dependency boundaries and surfaces health checks plus reset controls via `/api/v1/security/posture` and `/api/v1/security/circuit-breakers/:name/reset`.
