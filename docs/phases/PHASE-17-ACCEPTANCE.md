# Phase 17 Acceptance — Platform APIs, SDKs, Webhooks, and Plugins

## Scope Delivered
- **Developer Applications** (`/api/v1/platform/apps`): create, list, inspect, update (enable/disable), delete with cascading token revocation and plugin cleanup.
- **Scoped API Tokens (`drift_pat_*`)**: SHA-256 hashed storage, `timingSafeEqual` verification, one-time plaintext issuance, least-privilege scope enforcement, optional workspace scoping, expiry, revocation, and per-token rate limiting (`120 req/min`).
- **Bot / SDK Endpoints** (`/api/v1/platform/bot/*`): `me`, `communities`, `channels`, `messages` (read/send with idempotent `client_nonce` and live WS + webhook emission), and `members`.
- **Signed Workspace Webhooks** (`/api/v1/communities/:slug/webhooks`): HTTPS/SSRF validation, HMAC-SHA256 `X-Drift-Signature` generation, secret rotation, signed test pings, delivery logs, and automatic signed event recording on messages, channels, and membership changes.
- **Workspace Plugins & Extensions** (`/api/v1/communities/:slug/plugins`): semver manifest registration, capability lists, unique workspace slash-command enforcement, enable/disable toggle, and uninstall.
- **OpenAPI 3.1 & Catalogs**: `/api/v1/platform/scopes`, `/api/v1/platform/events`, `/api/v1/platform/openapi.json`.
- **First-Party TypeScript SDK**: `/sdk/drift-sdk.ts` + `/sdk/README.md` with zero dependencies and Web Crypto signature verification.
- **Web Client Developer Tab**: `DeveloperView.tsx` for managing apps, tokens (with one-time copy banner), webhooks, signed test pings, and installed extensions.

## Verification Checklist
- [x] `npm run build` (`tsc && vite build`) compiles cleanly (including `sdk/**/*.ts`).
- [x] `npm run lint` (`tsc --noEmit && tsc -p tsconfig.client.json --noEmit`) passes.
- [x] Live end-to-end verification against `http://127.0.0.1:3000` (apps, scoped tokens, scope denial `403`, workspace scoping `404`, Bot SDK send/read, SSRF webhook rejection `400`, signed ping + signature verification, plugin install + command conflict `409`, OpenAPI 3.1, token revocation `401`).
