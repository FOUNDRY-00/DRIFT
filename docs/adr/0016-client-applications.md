# ADR 0016 — Client Applications Architecture

## Status
Accepted (Phase 16 — Node.js/TypeScript web client implemented; native clients documented as future targets)

## Context
DRIFT exposes a versioned HTTP API (`/api/v1`) and realtime WebSocket gateway (`WS /api/v1/realtime`). Phase 16 delivers the first-party DRIFT web application while establishing clean, portable contracts for future desktop, Android, and iOS clients.

## Decisions
1. **First-party React + TypeScript + Tailwind v4 web client (`/client`)**
   - Built with Vite (`outDir: dist/client`) and served directly by Express in both development (Vite middleware, HMR disabled) and production (`dist/client` static assets + SPA fallback for non-`/api/` GETs).
   - Root API JSON index moved to `GET /api/v1`; `GET /` serves the web client HTML.
   - `Cache-Control: no-store` applies strictly to `/api/*` routes.

2. **In-memory session storage & device management**
   - Bearer access tokens are kept strictly in JavaScript/React memory (never persisted in `localStorage` or `sessionStorage`).
   - Added session metadata (`device_label`, `user_agent`, `last_seen_at`) and account session management routes:
     - `GET /api/v1/accounts/me/sessions`
     - `DELETE /api/v1/accounts/me/sessions/:session_id`
     - `POST /api/v1/accounts/me/sessions/revoke-others`
   - Revoking a session immediately triggers `onSessionRevoked`, closing matching WebSocket and voice sessions.

3. **Realtime synchronization & offline-aware behavior**
   - `client/src/realtime.ts` speaks the DRIFT `v1` WebSocket protocol using `identify` frame authentication (never query-string tokens), `heartbeat`, `ack`, `resume`, and scoped community/channel subscriptions.
   - The client listens to browser `online`/`offline` events, displays a non-blocking offline banner, and queues outbound messages in memory with idempotent `client_nonce` UUIDs that retry automatically upon reconnection.

4. **Accessibility, themes, and responsive design**
   - Dual light/dark theme synced to user preferences (`system`, `light`, `dark`), plus `compact_mode` and `reduce_motion` settings.
   - Semantic landmarks, skip link, keyboard navigation (`Escape`, `Enter`/`Shift+Enter`), visible `focus-visible` outlines, responsive mobile drawer, and touch-friendly controls.

5. **Native client targets (future scope)**
   - Desktop (Tauri or equivalent), Android (native Kotlin/Compose), and iOS (native Swift/SwiftUI) are **not** fabricated or bundled as binaries in this repository. They will share the exact `/api/v1` REST contracts, `WS /api/v1/realtime` protocol, and session/device APIs established here.
