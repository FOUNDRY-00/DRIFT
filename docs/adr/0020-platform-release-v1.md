# ADR 0020: DRIFT v1.0.0 GA Release Contract and Verification Pipeline

- Status: Accepted
- Date: 2026-12-19

## Context

Phases 00–19 established DRIFT's full communication, community, messaging, realtime, voice/video, media, notifications, search, permissions, moderation, enterprise governance, React web client, platform APIs/SDKs, scaling/persistence infrastructure, and security/reliability hardening. For the `v1.0.0` GA release (Phase 20), DRIFT requires a single source of truth for version metadata, an automated end-to-end release test gate, release artifact packaging with integrity checksums, and operational rollout/rollback documentation.

## Decision

1. **Canonical Version & Channel Metadata (`src/config.ts`, `package.json`, `sdk/drift-sdk.ts`, `src/platform.ts`)**:
   - Export `PLATFORM_VERSION = "1.0.0"` and `RELEASE_CHANNEL = "ga"` from `src/config.ts`, matched by `package.json` (`"version": "1.0.0"`), `DRIFT_SDK_VERSION` in `sdk/drift-sdk.ts`, and `info.version` (`"1.0.0 (v1)"`) in `GET /api/v1/platform/openapi.json`.
   - Expose unauthenticated runtime version discovery via `GET /api/v1/release` (returning `name`, `version`, `release_channel`, `api_version`, `node_runtime`, `storage`, and `capabilities`) alongside `version` and `release_channel` fields on `GET /api/v1`, `GET /api/v1/health/live`, and `GET /api/v1/infra/status`, plus `DriftClient.getReleaseInfo()` in the SDK.

2. **Automated Release Test Suite & Single Verification Gate (`tests/release.test.ts`, `package.json`)**:
   - Implement `tests/release.test.ts` on Node's built-in `node:test` runner (`npm test`) exercising version consistency, identity + TOTP MFA + replay protection + offline recovery + brute-force lockouts, workspace messaging/permissions/moderation/enterprise compliance, OpenAPI + SDK HMAC webhook verification, atomic snapshot persistence roundtrips, idempotency replay, circuit breakers, and platform security posture checks.
   - Define `"verify": "npm run lint && npm run build && npm test"` as the unified pre-release gate executed by both `.github/workflows/ci.yml` and `.github/workflows/release.yml`.

3. **Tag-Triggered Release Packaging & Operational Runbook (`.github/workflows/release.yml`, `docs/RELEASE.md`)**:
   - Trigger `.github/workflows/release.yml` on `v*.*.*` tags to run `npm run verify`, package compiled `dist/` + `sdk/` + `deploy/` + container definitions into `drift-<tag>.tar.gz` with `SHA256SUMS.txt`, and publish build artifacts.
   - Document production environment requirements, Docker/Kubernetes rollouts, snapshot recovery, and post-deploy verification probes in `docs/RELEASE.md`.
