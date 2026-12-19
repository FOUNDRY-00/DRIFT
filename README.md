# DRIFT v1.0.0

DRIFT is an independently designed, sovereign communication, community, collaboration, and enterprise platform.

Built as a modular first-party platform on Node.js 22 and TypeScript (`express`, `ws`, React/Vite web client, and zero-dependency TypeScript SDK), DRIFT operates without runtime dependency on Discord, Slack, Telegram, Teams, or other third-party chat backends.

## Release Status (`v1.0.0` GA)

All 20 development phases (Phases 00–20) are implemented and verified:

- **Identity, Auth & Security (`src/identity.ts`, `src/security.ts`)**: Account registration, scrypt password hashing, opaque SHA-256 bearer sessions, device/session management, RFC 6238 TOTP 2FA with step-replay guards and backup codes, `drift_rk_*` offline recovery keys, email verification, brute-force lockouts, strict security/CSP headers, origin allowlisting, `Idempotency-Key` replay, and circuit breakers.
- **Profiles, Relationships & Workspaces (`src/profiles.ts`, `src/communities.ts`, `src/channels.ts`, `src/permissions.ts`)**: Normalized usernames, privacy-filtered profiles/presence, friends/requests/blocks, public/private communities, categories, text/announcement/voice channels, and 4-layer inherited RBAC permissions (`workspace -> category -> channel role -> channel member`).
- **Messaging, Realtime & Voice (`src/messaging.ts`, `src/realtime.ts`, `src/voice.ts`, `src/media.ts`)**: Idempotent channel timelines with replies, `WS /api/v1/realtime` sequenced event replay & live sync, WebRTC mesh orchestration with STUN/TURN ICE issuance, and local disk binary media uploads with magic-byte validation, quotas, and signed URLs.
- **Notifications, Search & Moderation (`src/notifications.ts`, `src/search.ts`, `src/moderation.ts`)**: Mentions/replies inbox, monotonic read cursors, permission-filtered unified search, workspace bans/timeouts/warnings, channel slowmode, bulk purges, safety policies, and abuse reports.
- **Enterprise, Platform SDK & Client (`src/enterprise.ts`, `src/platform.ts`, `client/`, `sdk/`)**: Organizations, legal holds, retention sweeps, redacted compliance audit exports, HTTPS/SSRF-validated SSO & SCIM v2 provisioning, scoped `drift_pat_*` developer tokens, HMAC-signed webhooks, OpenAPI 3.1, zero-dependency `DriftClient` SDK, and the React/Tailwind DRIFT web app.
- **Infrastructure & Operations (`src/infrastructure.ts`, `deploy/`, `docs/RELEASE.md`)**: Atomic SHA-256 snapshot persistence, LRU/TTL caching, tiered rate limiting, event-loop load shedding, supervised task draining, Prometheus metrics, health probes, Docker/Compose, Nginx, and Kubernetes manifests.

## Workspace Layout

- `server.ts` — Express HTTP + WebSocket server entrypoint and lifecycle orchestration.
- `src/` — Core platform modules (`config`, `errors`, `events`, `store`, `identity`, `profiles`, `communities`, `channels`, `permissions`, `messaging`, `realtime`, `voice`, `media`, `notifications`, `search`, `moderation`, `enterprise`, `platform`, `infrastructure`, `security`).
- `client/` — First-party React + TypeScript + Tailwind CSS v4 web client.
- `sdk/` — Zero-dependency TypeScript SDK (`sdk/drift-sdk.ts`) and guide (`sdk/README.md`).
- `tests/` — Automated `node:test` release verification suite (`tests/release.test.ts`).
- `deploy/` & `docker-compose.yml` — Nginx reverse proxy, Kubernetes deployment/HPA/PDB, and container definitions.
- `docs/` — API reference (`docs/API.md`), GA release runbook (`docs/RELEASE.md`), ADRs (`docs/adr/`), and phase acceptance records (`docs/phases/`).

## Build, Verify, and Run

Requirements: Node.js 22+ and npm.

```bash
# Run type checks, server + client production build, and automated release tests
npm run verify

# Development server (HTTP + WebSocket on port 3000)
npm run dev

# Production execution after build
npm run build
npm start
```

See [`.env.example`](.env.example) and [`docs/RELEASE.md`](docs/RELEASE.md) for full configuration and production rollout guidance.

## Key API Entrypoints

- `GET /` — First-party DRIFT web application.
- `GET /api/v1` — Versioned API index (`X-Request-Id`, `X-Drift-Api-Version: v1`).
- `GET /api/v1/release` — Platform release version, channel (`ga`), storage status, and capability manifest.
- `GET /api/v1/health/{live,ready,startup}` — Kubernetes-ready liveness, readiness, and startup probes.
- `GET /api/v1/platform/openapi.json` — OpenAPI 3.1 contract (`1.0.0 (v1)`).
- `WS /api/v1/realtime` — Authenticated first-party JSON realtime & WebRTC signaling gateway.

## Engineering Documentation

- [Release Runbook (v1.0.0)](docs/RELEASE.md)
- [HTTP & WebSocket API Reference](docs/API.md)
- [Architecture Overview](ARCHITECTURE.md)
- [Security Policy](SECURITY.md)
- [Roadmap](ROADMAP.md) | [Changelog](CHANGELOG.md) | [Dependencies](DEPENDENCIES.md) | [Contributing](CONTRIBUTING.md) | [License Decision](LICENSE-DECISION.md)
