# Phase 19 Acceptance — Security and Reliability Hardening

## Scope Delivered
- **RFC 6238 TOTP MFA & Backup Codes (`src/security.ts`, `src/identity.ts`)**: Added Base32 secret enrollment, `±1` step verification with step-replay blocking, 8 single-use SHA-256-hashed backup recovery codes, and `mfa_required` / `invalid_mfa_code` enforcement on login after password verification.
- **Offline Account Recovery & Email Verification (`src/identity.ts`, `server.ts`)**: Added authenticated `drift_rk_*` offline recovery key generation, single-use passphrase recovery with full session + WebSocket revocation (`POST /api/v1/auth/recovery/confirm`), and authenticated email verification (`verification-request` / `verify`).
- **Brute-Force Lockouts & Auth Rate Limits (`src/security.ts`, `src/infrastructure.ts`, `src/config.ts`)**: Added `AuthLockoutManager` (`DRIFT_AUTH_MAX_ATTEMPTS`, `DRIFT_AUTH_LOCKOUT_SECS`) returning `429 auth_temporarily_locked` after repeated failures and extended `"auth"` tier rate limiting to recovery attempts.
- **Security Headers & Strict Origin Policy (`server.ts`, `src/config.ts`)**: Enforced `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`, strict API/HTML `Content-Security-Policy`, and `DRIFT_ALLOWED_ORIGINS` cross-origin validation (`403 origin_not_allowed`).
- **Idempotency Replay, Circuit Breakers & Security Posture (`src/security.ts`, `server.ts`)**: Added caller-scoped SHA-256 `Idempotency-Key` replay middleware (`X-Idempotency-Replayed`, `409 idempotency_conflict`), `CircuitBreakerRegistry` wrapping snapshot persistence, and operator-gated `GET /api/v1/security/posture` + `POST /api/v1/security/circuit-breakers/:name/reset`.
- **Web Client Controls (`client/src/`)**: Added inline TOTP / backup-code sign-in challenge, "Recover access" tab (`AuthScreen.tsx`), and Two-Factor Authentication, backup codes, offline recovery key, and email verification management (`SettingsView.tsx`).

## Verification Checklist
- [x] `npm run build` (`tsc && vite build`) compiles cleanly.
- [x] `npm run lint` (`tsc --noEmit && tsc -p tsconfig.client.json --noEmit`) passes.
- [x] Live security & reliability verification against `http://127.0.0.1:3000` (strict security headers & CSP, disallowed CORS rejection, email verification, RFC 6238 TOTP enrollment/login/replay-blocking, single-use backup recovery codes, offline recovery key passphrase reset with full session revocation, 5-attempt brute-force lockout `429`, `Idempotency-Key` replay & `409` conflict, operator-gated `/api/v1/security/posture`, and circuit breaker open/reset recovery).
