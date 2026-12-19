# Phase 18 Acceptance — Infrastructure and Scaling

## Scope Delivered
- **Infrastructure Configuration (`src/config.ts`, `.env.example`)**: Added validated `InfraConfig` settings (`DRIFT_NODE_ID`, `DRIFT_TRUST_PROXY`, `DRIFT_MAX_INFLIGHT_REQUESTS`, `DRIFT_EVENT_LOOP_LAG_MAX_MS`, `DRIFT_RATE_LIMIT_AUTH_PER_MIN`, `DRIFT_RATE_LIMIT_API_PER_MIN`, `DRIFT_PERSISTENCE_DIR`, `DRIFT_SNAPSHOT_ENABLED`, `DRIFT_SNAPSHOT_INTERVAL_SECS`, `DRIFT_SNAPSHOT_MAX_RETAINED`, `DRIFT_CACHE_MAX_ENTRIES`, `DRIFT_OPERATOR_TOKEN`).
- **Store Snapshotting & Persistence Driver (`src/store.ts`, `src/infrastructure.ts`)**: Added `exportSnapshot()`, `importSnapshot()`, and `getEntityCounts()` plus `FileSnapshotPersistenceDriver` with atomic writes (`0o600`/`0o700`), SHA-256 integrity verification (`timingSafeEqual`), bounded checkpoint retention, startup hydration, and shutdown flush.
- **Traffic Protection & Caching (`src/infrastructure.ts`, `server.ts`)**: Added `TieredRateLimiter` (`auth`, `media_upload`, `scim`, `api`), `LoadShedder` with `monitorEventLoopDelay`, and bounded `InProcessCacheStore` (`CacheAdapter`) wired to OpenAPI spec and default discovery queries with invalidation on workspace mutations.
- **Supervised Background Jobs (`TaskSupervisor`)**: Registered `sweep_expired_leases`, `sweep_rate_limits_and_cache`, and `checkpoint_store_snapshot` with re-entrancy guards and bounded graceful drain.
- **Health Probes & Operator Observability (`server.ts`, `src/realtime.ts`)**: Extended `/api/v1/health/live`, `/api/v1/health/ready`, and `/api/v1/health/startup`, plus RBAC-protected `/api/v1/infra/status`, `/api/v1/infra/metrics` (Prometheus text exposition), `/api/v1/infra/tasks`, `/api/v1/infra/snapshots`, and `/api/v1/infra/cache/purge`.
- **Deployment & Scaling Manifests**: Added `.dockerignore`, multi-stage non-root `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf`, and `deploy/k8s-deployment.yaml` (Deployment, Service, HPA, PDB).

## Verification Checklist
- [x] `npm run build` (`tsc && vite build`) compiles cleanly.
- [x] `npm run lint` (`tsc --noEmit && tsc -p tsconfig.client.json --noEmit`) passes.
- [x] Live verification against `http://127.0.0.1:3000` (health live/ready/startup probes, operator RBAC `403` for unprivileged user vs `200` for workspace owner, Prometheus `/api/v1/infra/metrics` format, supervised task trigger, atomic snapshot create/list + SHA-256 checkpoint verification, store `importSnapshot` roundtrip fidelity, cache hit/purge verification, and rate-limit header/throttling checks).
