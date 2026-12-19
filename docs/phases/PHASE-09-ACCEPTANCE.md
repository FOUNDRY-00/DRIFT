# Phase 09 Acceptance Report — Voice and Video

## Status

**Implemented & verified** on the Node.js/TypeScript runtime (`InMemoryStore` + `WS /api/v1/realtime` signaling plane).

## Delivered Capabilities

- **Voice session orchestration (`src/voice.ts`)**:
  - One active voice session per voice channel (`region`, `media_mode: "mesh" | "sfu"`, configurable `max_participants`).
  - One active voice channel per account (joining another channel cleanly leaves the previous one).
  - Automatic session start on first join and automatic session end (`voice.session.ended`) when last participant leaves.
  - `90s` participant leases with `voice.heartbeat` renewal, disconnect cleanup, and periodic expiry sweep.
- **REST API routes under `/api/v1`**:
  - `GET /api/v1/voice/ice-servers`
  - `GET /api/v1/communities/:slug/voice/sessions`
  - `GET /api/v1/communities/:slug/channels/:channel_id/voice`
  - `POST /api/v1/communities/:slug/channels/:channel_id/voice/join`
  - `DELETE /api/v1/communities/:slug/channels/:channel_id/voice/leave`
  - `PUT /api/v1/communities/:slug/channels/:channel_id/voice/state`
  - `PUT /api/v1/communities/:slug/channels/:channel_id/voice/participants/:username`
- **WebSocket signaling & control ops on `WS /api/v1/realtime`**:
  - `voice.join` → `voice.joined` (+ `voice.participant.joined`)
  - `voice.leave` → `voice.left` (+ `voice.participant.left`, optional `voice.session.ended`)
  - `voice.heartbeat` → `voice.heartbeat_ack`
  - `voice.state.update` → `voice.state.ack` (+ `voice.participant.updated`)
  - `voice.signal` (`offer`, `answer`, `ice_candidate`, `renegotiate`) → direct ephemeral relay to target co-participant + `voice.signal.ack`
- **Authorization, moderation, and revocation**:
  - Shared `evaluateChannelPermissionInStore` helper enforces `VIEW_CHANNEL`, `CONNECT`, `SPEAK`, and `MANAGE_MEMBERS`.
  - Non-voice channels reject voice session requests (`400`); callers lacking `VIEW_CHANNEL` receive non-disclosing `404`; callers lacking `CONNECT` or `SPEAK` receive `403`.
  - Server-mute, server-deafen (forces mute + disables video/screen), and kick moderation endpoints; non-owners cannot moderate the community owner.
  - Permission changes, role updates, membership removals/leaves, community archive/delete, logout, and password changes immediately evict affected voice participants and emit `voice.revoked`.
  - Ephemeral SDP/ICE payloads are validated, size-capped (`12 KiB` SDP, `2 KiB` ICE candidate), relayed only between active co-participants, and never stored in the replay buffer or logs.
- **Environment-driven ICE/TURN config**:
  - Validates `DRIFT_STUN_URLS` (`stun:`/`stuns:`) and `DRIFT_TURN_URLS` (`turn:`/`turns:`), issuing 10-minute HMAC-SHA1 TURN credentials when `DRIFT_TURN_SHARED_SECRET` is configured.
  - Returns `ice_servers: []` and `media_relay_configured: false` when unconfigured (no hardcoded credentials).

## Verification Status

Passed on the Node.js/TypeScript runtime:
- `npm run build` (`tsc`) and `npm run lint` (`tsc --noEmit`): passed cleanly with zero errors.
- Live WebSocket + HTTP Phase 09 integration suite against `http://127.0.0.1:3000` / `ws://127.0.0.1:3000/api/v1/realtime`: passed for all checks:
  - Unauthenticated `GET /api/v1/voice/ice-servers` rejected (`401`); authenticated request returned `{ ice_servers: [], media_relay_configured: false }` when no external relay env vars are set.
  - Voice join rejected on text channels (`400`) and for non-members (`404`, non-disclosing).
  - `voice.join`, `voice.heartbeat`, active session listing, channel switching (auto-leaving previous room), and automatic empty-session termination (`voice.session.ended`).
  - Direct ephemeral WebRTC signaling (`offer`, `ice_candidate`) relayed between verified co-participants; oversized SDP (`>12 KiB`) and self-signaling rejected; ephemeral signals confirmed absent from `resume` replay.
  - Server-mute moderation, non-moderator rejection (`403`), server-muted unmute/video rejection (`403`), kick moderation emitting `voice.revoked` (`kicked`), `CONNECT` permission revocation emitting `voice.revoked` (`permissions_changed`), and disconnect cleanup.
- Unit check on `VoiceService.getIceConfig` with test STUN/TURN config: verified account-scoped HMAC-SHA1 credential generation and `media_relay_configured: true`.

## Known Production Gaps (Explicitly Out of Scope for Single-Node Runtime)

1. No embedded SFU media server or TURN relay daemon is run inside AI Studio; production NAT traversal and large rooms require external self-hosted TURN/SFU infrastructure.
2. Voice sessions and leases live in `InMemoryStore` and `InProcessRealtimeBroker`; multi-node coordination and durable voice session history require PostgreSQL + a distributed broker adapter.
3. No hardware audio/video capture UI exists in this backend API service.
