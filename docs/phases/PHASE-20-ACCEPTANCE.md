# Phase 20 Acceptance — Release (v1.0.0 GA)

## Scope Delivered
- **Canonical v1.0.0 Release Metadata & Endpoint (`package.json`, `src/config.ts`, `src/platform.ts`, `server.ts`, `sdk/drift-sdk.ts`)**: Synchronized `PLATFORM_VERSION = "1.0.0"` and `RELEASE_CHANNEL = "ga"` across package manifest, server runtime, OpenAPI 3.1 metadata (`1.0.0 (v1)`), `DriftClient.getReleaseInfo()`, `GET /api/v1`, `GET /api/v1/health/live`, `GET /api/v1/infra/status`, and the new `GET /api/v1/release` endpoint.
- **Automated Release Test Suite (`tests/release.test.ts`, `package.json`)**: Added `"test"` (`tsx --test tests/release.test.ts`) and `"verify"` (`npm run lint && npm run build && npm test`) covering version alignment, identity/MFA/recovery/lockouts, workspaces/channels/messaging/enterprise governance, platform OpenAPI + SDK webhook verification, and atomic snapshot persistence + idempotency + circuit breakers + security posture.
- **CI/CD & Tag Release Automation (`.github/workflows/ci.yml`, `.github/workflows/release.yml`)**: Integrated `npm test` into CI and added a tag-triggered (`v*.*.*`) release workflow producing `drift-<tag>.tar.gz` and `SHA256SUMS.txt` artifacts after `npm run verify`.
- **Release Runbook & Documentation (`docs/RELEASE.md`, `docs/adr/0020-platform-release-v1.md`, `README.md`, `ROADMAP.md`, `CHANGELOG.md`, `ARCHITECTURE.md`, `docs/API.md`)**: Published the `v1.0.0` GA runbook, architecture decision record, and complete platform documentation alignment.

## Verification Checklist
- [x] `npm run verify` (`npm run lint && npm run build && npm test`) passes with all automated release tests green.
- [x] `compile_applet` and `lint_applet` succeed cleanly on the updated codebase.
- [x] Live `v1.0.0` verification against `http://127.0.0.1:3000` confirms `GET /api/v1/release`, `GET /api/v1`, `GET /api/v1/health/{live,ready,startup}`, `GET /api/v1/platform/openapi.json` (`1.0.0 (v1)`), `DriftClient.getReleaseInfo()`, and `GET /` web client delivery.
