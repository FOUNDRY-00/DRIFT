# DRIFT v1.0.0 GA Release Runbook

This runbook documents the release verification gates, semantic versioning contract, production configuration checklist, container/Kubernetes rollout procedures, snapshot recovery steps, and post-deploy verification probes for DRIFT `v1.0.0`.

## 1. Pre-Release Gate (`npm run verify`)

Every release candidate and git tag (`v*.*.*`) must pass the full verification gate on Node.js 22+:

```bash
npm ci
npm run verify
```

`npm run verify` executes:
1. `npm run lint` — TypeScript static checks for both server (`tsconfig.json`) and web client (`tsconfig.client.json`).
2. `npm run build` — compiles the server runtime into `dist/` and bundles the React/Vite client into `dist/client/`.
3. `npm test` — executes `tsx --test tests/release.test.ts` validating version alignment, identity/MFA/recovery flows, workspace messaging/permissions, enterprise governance, OpenAPI/SDK signature verification, atomic snapshots, idempotency replay, circuit breakers, and platform security posture.

Tagged CI releases (`.github/workflows/release.yml`) automatically run `npm run verify`, package `drift-<tag>.tar.gz` containing compiled server/client artifacts, TypeScript SDK (`sdk/`), deployment manifests (`deploy/`), `Dockerfile`, `docker-compose.yml`, and `package.json`/`package-lock.json`, generate `SHA256SUMS.txt`, and upload release artifacts.

## 2. Semantic Versioning & Release Introspection

DRIFT follows Semantic Versioning (`MAJOR.MINOR.PATCH`):
- `1.0.0` marks the GA platform contract across `/api/v1` and `WS /api/v1/realtime`.
- Platform version and channel (`PLATFORM_VERSION = "1.0.0"`, `RELEASE_CHANNEL = "ga"`) are synchronized across:
  - `package.json` (`"version": "1.0.0"`)
  - `src/config.ts` (`PLATFORM_VERSION`, `RELEASE_CHANNEL`)
  - `sdk/drift-sdk.ts` (`DRIFT_SDK_VERSION` + `DriftClient.getReleaseInfo()`)
  - `GET /api/v1/platform/openapi.json` (`info.version`: `"1.0.0 (v1)"`)
  - `GET /api/v1`, `GET /api/v1/health/live`, `GET /api/v1/infra/status`, and `GET /api/v1/release`

## 3. Production Environment Checklist

Set these environment variables prior to starting production instances (see `.env.example`):

| Variable | Requirement | Purpose |
|---|---|---|
| `DRIFT_ENVIRONMENT` | `production` | Enables production runtime mode |
| `DRIFT_SERVICE_NAME` | `drift` (or service name) | Emitted in logs, metrics, and health endpoints |
| `DRIFT_NODE_ID` | Unique host/pod ID | Distinguishes nodes in `/api/v1/infra/status` and realtime gateway |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | HTTP & WebSocket listener bind address |
| `DRIFT_TRUST_PROXY` | `true` behind Nginx/LB | Honors `X-Forwarded-For` for rate limits and audit metadata |
| `DRIFT_ALLOWED_ORIGINS` | Comma-separated HTTPS origins | Explicit cross-origin browser allowlist (`403` otherwise) |
| `DRIFT_OPERATOR_TOKEN` | High-entropy random secret | Authorizes `/api/v1/infra/*` and `/api/v1/security/*` automation |
| `DRIFT_MEDIA_SIGNING_SECRET` | High-entropy random secret | Signs short-lived HMAC-SHA256 media download URLs |
| `DRIFT_PERSISTENCE_DIR` | Durable volume path | Stores atomic SHA-256 verified store snapshots |
| `DRIFT_MEDIA_STORAGE_DIR` | Durable volume path | Stores binary media uploads (`0o600`/`0o700`) |
| `DRIFT_SNAPSHOT_ENABLED` | `true` | Enables periodic & shutdown store checkpoints |
| `DRIFT_SNAPSHOT_INTERVAL_SECS` | `60` (or tuned interval) | Periodic checkpoint cadence |
| `DRIFT_AUTH_MAX_ATTEMPTS` | `5` (default) | Per-email brute-force lockout threshold |
| `DRIFT_AUTH_LOCKOUT_SECS` | `300` (default) | Lockout cooldown duration |

Optional integrations:
- `DRIFT_STUN_URLS`, `DRIFT_TURN_URLS`, `DRIFT_TURN_SHARED_SECRET` for managed WebRTC relay ICE credentials.

## 4. Deployment Procedures

### Docker Compose

```bash
docker compose build
docker compose up -d
```

Mount durable volumes to `/var/lib/drift/data` (`DRIFT_PERSISTENCE_DIR`) and `/var/lib/drift/media` (`DRIFT_MEDIA_STORAGE_DIR`). Stop gracefully with `docker compose stop` (`stop_grace_period: 35s` matches `DRIFT_SHUTDOWN_GRACE_SECS=30` so in-flight HTTP requests drain, WebSocket clients receive close code `4010`, and a final snapshot checkpoint commits before exit).

### Kubernetes (`deploy/k8s-deployment.yaml` & `deploy/nginx.conf`)

1. Apply secrets (`DRIFT_OPERATOR_TOKEN`, `DRIFT_MEDIA_SIGNING_SECRET`) and ConfigMap environment settings.
2. Apply `deploy/k8s-deployment.yaml` (`Deployment`, `Service`, `HorizontalPodAutoscaler`, `PodDisruptionBudget`).
3. Route external HTTPS traffic through TLS termination (`deploy/nginx.conf` provides WebSocket upgrade headers and HTTP/1.1 keepalive configuration).
4. Readiness checks poll `GET /api/v1/health/ready`, startup checks poll `GET /api/v1/health/startup`, and liveness checks poll `GET /api/v1/health/live`.

## 5. Rollback & Snapshot Recovery

1. **Application Rollback**: Re-deploy the previous container tag or release tarball (`drift-<previous-tag>.tar.gz`) verified against `SHA256SUMS.txt`.
2. **State Checkpoint Recovery**:
   - Trigger an on-demand checkpoint before upgrades via `POST /api/v1/infra/snapshots` (`Authorization: Bearer $DRIFT_OPERATOR_TOKEN`).
   - Snapshots inside `DRIFT_PERSISTENCE_DIR` include SHA-256 integrity verification (`timingSafeEqual`). On startup, DRIFT restores the newest valid snapshot automatically.
   - If a snapshot file is externally restored, restart the node so startup hydration validates its digest and loads state cleanly before `GET /api/v1/health/startup` flips to `200`.

## 6. Post-Deploy Verification Probes

Run these smoke checks immediately after deployment (replace host/token accordingly):

```bash
curl -fsS https://your-host.example/api/v1/health/live
curl -fsS https://your-host.example/api/v1/health/ready
curl -fsS https://your-host.example/api/v1/health/startup
curl -fsS https://your-host.example/api/v1/release
curl -fsS -H "Authorization: Bearer $DRIFT_OPERATOR_TOKEN" https://your-host.example/api/v1/security/posture
```

Confirm:
- `GET /api/v1/release` returns `"version": "1.0.0"` and `"release_channel": "ga"`.
- `GET /` returns HTTP `200` with `X-Frame-Options: DENY` and CSP headers.
- `GET /api/v1/security/posture` reports `overall_status: "healthy"` (or expected operator alerts resolved).
