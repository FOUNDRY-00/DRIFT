# ADR 0018 — Infrastructure, Scaling, Persistence, and Deployment

## Status
Accepted

## Context
Through Phase 17, DRIFT established full domain, enterprise, client, and platform-extensibility capabilities on its Node.js/TypeScript modular monolith runtime. Production operation and horizontal scaling require:
1. Durable local snapshot persistence behind a replaceable `PersistenceDriver` contract when an external PostgreSQL TCP database is not attached.
2. Traffic protection via tiered sliding-window rate limiting and concurrency/event-loop load shedding.
3. Ephemeral read-through caching (`CacheAdapter`) for hot unauthenticated/public endpoints without leaking private or tenant-scoped state.
4. Supervised background maintenance tasks with cooperative cancellation and bounded shutdown draining.
5. Kubernetes-compatible startup/liveness/readiness probes and operator-gated Prometheus metrics.
6. Reproducible containerization, reverse-proxy, and autoscaling manifests.

## Decision
1. **Atomic Snapshot Persistence (`FileSnapshotPersistenceDriver`)**:
   - `InMemoryStore` exposes schema-versioned `exportSnapshot()` and `importSnapshot()` covering all entity maps, sequences, and audit logs.
   - `FileSnapshotPersistenceDriver` writes SHA-256-checksummed JSON envelopes atomically (`temp` + `fsync` + `rename`, `0o600`/`0o700`), skips redundant periodic writes via canonical digest comparison, retains bounded checkpoints (`DRIFT_SNAPSHOT_MAX_RETAINED`), and verifies SHA-256 integrity (`timingSafeEqual`) before hydrating on startup.
2. **Traffic Protection (`TieredRateLimiter`, `LoadShedder`)**:
   - `TieredRateLimiter` applies sliding 60-second windows per client IP (`auth`, `media_upload`, `scim`, `api`) with standard `X-RateLimit-*` and `Retry-After` headers. `X-Forwarded-For` is honored only when `DRIFT_TRUST_PROXY=true`.
   - `LoadShedder` combines in-flight concurrency capping (`DRIFT_MAX_INFLIGHT_REQUESTS`) with `perf_hooks.monitorEventLoopDelay` p99 monitoring (`DRIFT_EVENT_LOOP_LAG_MAX_MS`), shedding overload with `503` while exempting `/api/v1/health/*` probes.
3. **Graceful Drain & Supervised Maintenance (`TaskSupervisor`)**:
   - Maintenance sweeps (expired sessions/presence/timeouts, rate-limit/cache cleanup, and periodic snapshots) run under `TaskSupervisor` with `AbortController` and bounded `drain(5000)`.
   - On `SIGTERM`/`SIGINT`, `loadShedder.beginDrain()` immediately flips `/api/v1/health/ready` to `503`, closes WebSocket connections cleanly, drains supervised tasks, flushes any changed snapshot, and closes the HTTP listener.
4. **Operator-Gated Observability**:
   - Unauthenticated `/api/v1/health/{live,ready,startup}` return probe state without domain data or secrets.
   - `/api/v1/infra/{status,metrics,tasks,snapshots,cache/purge}` require either a matching constant-time-verified `DRIFT_OPERATOR_TOKEN` or an active owner/admin session.
5. **Container & Cluster Deployment**:
   - Shipped multi-stage non-root `Dockerfile`, `docker-compose.yml` (with optional `horizontal` Postgres/Redis profile), `deploy/nginx.conf`, and `deploy/k8s-deployment.yaml` (Deployment, Service, HPA, PDB).

## Consequences
- Single-node deployments persist state across restarts without requiring external database daemons.
- Multi-node horizontal deployments can swap `InProcessRealtimeBroker`, `InProcessCacheStore`, and `FileSnapshotPersistenceDriver` behind their existing TypeScript interfaces without modifying route or domain logic.
