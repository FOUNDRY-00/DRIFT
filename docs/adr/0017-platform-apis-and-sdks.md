# ADR 0017 — Platform APIs, SDKs, Webhooks, and Plugin Architecture

## Status
Accepted (Phase 17 — Implemented on the Node.js/TypeScript runtime)

## Context
To support bots, enterprise automations, third-party integrations, and workspace extensions without introducing external platform dependencies, DRIFT needs first-party developer applications, least-privilege API tokens, signed outgoing webhooks, workspace extension manifests, a machine-readable OpenAPI 3.1 contract, and a zero-dependency TypeScript SDK.

## Decisions
1. **Developer applications & scoped `drift_pat_*` API tokens**
   - Users manage developer apps under `/api/v1/platform/apps` (`bot`, `integration`, `extension`).
   - API tokens use 256-bit cryptographically random secrets prefixed with `drift_pat_`. Plaintext tokens are returned **once** upon issuance and stored exclusively as SHA-256 digests verified with `crypto.timingSafeEqual`.
   - Tokens carry explicit least-privilege scopes (`profile:read`, `communities:read`, `channels:read`, `channels:write`, `messages:read`, `messages:write`, `members:read`, `webhooks:manage`, `plugins:manage`), optional workspace scoping (`community_id`), expiry (`1..365` days), immediate revocation, and a per-token sliding-window rate limiter (`120 req / 60s`).

2. **Signed outgoing workspace webhooks**
   - Managed under `/api/v1/communities/:slug/webhooks` (`MANAGE_COMMUNITY` or owner).
   - Target URLs require `https://` without credentials, fragments, or local/private/loopback/metadata hosts.
   - Payloads carry `X-Drift-Signature: t=<unix>,v1=<hmac-sha256>` with a signing secret returned once on creation (and on explicit rotation).
   - Delivery logs store SHA-256 payload digests and signatures for auditability and replay verification (`status: "signed"` when recorded without remote outbound delivery).

3. **Workspace plugins & extension manifests**
   - Installed under `/api/v1/communities/:slug/plugins` (`MANAGE_COMMUNITY` or owner, app owner required).
   - Declares semantic version, requested capabilities, optional SSRF-validated HTTPS callback URL, and unique workspace-scoped slash commands (`2..24` lowercase alphanumeric/hyphen names).

4. **OpenAPI 3.1 contract & zero-dependency TypeScript SDK**
   - `GET /api/v1/platform/openapi.json` exposes DRIFT's machine-readable OpenAPI 3.1 document.
   - `/sdk/drift-sdk.ts` ships a zero-dependency `DriftClient` plus Web Crypto `verifyDriftWebhookSignature` helper for Node.js 18+ and browsers.
