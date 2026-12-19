# Phase 16 Acceptance — Client Applications

## Scope Delivered
- **Web client application (`/client`)**: React 19, TypeScript, Tailwind CSS v4, Vite, served by Express (`dist/client` in production, Vite middleware in dev).
- **Responsive layout & navigation**: Workspace icon rail, contextual channel sidebar, collapsible mobile drawer, optional members panel, and tab views for Workspace, Notifications, Search & Discover, Enterprise, and Settings.
- **Real-time synchronization**: First-party WebSocket client (`WS /api/v1/realtime`) authenticating via `identify` frame, supporting `resume`, heartbeats, `ack`, and live updates for messages, voice participants, notifications, and unread state.
- **Offline-aware messaging**: Detects `online`/`offline` state, shows an inline status bar, and keeps an in-memory outbound message queue with idempotent `client_nonce` UUIDs for safe automatic retry on reconnect.
- **Themes & accessibility**: Syncs `system`/`light`/`dark`, `compact_mode`, and `reduce_motion` with `/api/v1/users/me/preferences`; includes skip link, ARIA landmarks/labels, keyboard controls, and visible focus rings.
- **Active device & session management**:
  - `GET /api/v1/accounts/me/sessions`
  - `DELETE /api/v1/accounts/me/sessions/:session_id`
  - `POST /api/v1/accounts/me/sessions/revoke-others`
  - Immediate revocation hooks closing active WebSocket connections.
- **Web app manifest**: `/client/public/manifest.webmanifest` for installable metadata.

## Explicitly Deferred Native Targets
Desktop (Tauri), Android, and iOS applications are documented future client targets that will consume the exact same `/api/v1` HTTP and `WS /api/v1/realtime` protocols. No native binaries are claimed or bundled in Phase 16.

## Security Guarantees
- Bearer tokens live solely in runtime memory (never `localStorage`/`sessionStorage`).
- WebSocket authentication uses `identify` frames (never query strings).
- Untrusted message/profile text renders through standard React escaping (no `dangerouslySetInnerHTML`).
- Dynamic attachment/avatar URLs are validated to HTTPS or same-origin `/api/v1/media/` paths with `referrerPolicy="no-referrer"`.
- Session metadata sanitizes `User-Agent` and `device_label` to reject control characters and bound lengths.

## Verification Checklist
- [x] `npm run build` (`tsc && vite build`) compiles cleanly.
- [x] `npm run lint` (`tsc --noEmit && tsc -p tsconfig.client.json --noEmit`) passes.
- [x] Live HTTP & WebSocket smoke verification against `http://127.0.0.1:3000`:
  - `GET /` serves web client HTML.
  - `GET /api/v1` serves JSON API index including session endpoints.
  - `GET /api/v1/health/live` returns `200 ok`.
  - Session lifecycle: register -> login second & third devices -> list sessions -> revoke single session (`401` verified) -> revoke other sessions (`revoked_count: 1`, `401` verified).
  - WebSocket `identify` frame auth returns `ready`.
