# ADR 0009: Voice and Video Session Orchestration and Signaling

## Status

Accepted for Phase 09 implementation (Node.js/TypeScript runtime on `InMemoryStore` and `WS /api/v1/realtime`).

## Context

Phase 06 introduced voice channels and `CONNECT` / `SPEAK` permissions as authorization metadata, and Phase 08 shipped the first-party WebSocket gateway (`WS /api/v1/realtime`). Phase 09 needs DRIFT-owned voice/video session orchestration, moderation, participant state sync, and standards-based WebRTC signaling without introducing any third-party communication platform account or backend dependency.

## Decision

1. **First-party control plane and signaling over existing HTTP + WebSocket transport**
   - REST routes under `/api/v1` handle ICE configuration lookup, active session inspection, join/leave, media state updates, and moderation.
   - WebSocket operations (`voice.join`, `voice.leave`, `voice.heartbeat`, `voice.state.update`, `voice.signal`) share the Phase 08 authenticated gateway, rate limits, frame caps (`16 KiB`), and session revocation hooks.

2. **Standards-based WebRTC media negotiation with ephemeral point-to-point signaling**
   - Supported signal types: `offer`, `answer`, `ice_candidate`, and `renegotiate`.
   - Strict schema and size limits: SDP payloads capped at `12 KiB`; ICE candidates capped at `2 KiB`; `sdp_mid` capped at `64` bytes; `sdp_m_line_index` bounded to `0..1024`.
   - Signaling requires both sender and target to be active participants in the exact same voice session with current `VIEW_CHANNEL` and `CONNECT` permissions.
   - Signals are relayed directly to the target connection (or active connections if joined via REST) and are **never** stored in the replay buffer or audit/request logs.

3. **Server-authoritative permissions, leases, and moderation**
   - Reuses `evaluateChannelPermissionInStore` from Phase 06 so HTTP, realtime, and voice share one single source of truth for `VIEW_CHANNEL`, `CONNECT`, `SPEAK`, and `MANAGE_MEMBERS`.
   - Text and announcement channels reject voice session operations (`400`).
   - Participants lacking `SPEAK` or marked `server_muted` cannot unmute, enable video, or start screen sharing (`403`).
   - Voice participation holds a `90s` lease refreshed by `voice.heartbeat` or state updates; expired leases and dropped WebSocket connections automatically emit `voice.participant.left` and end empty sessions (`voice.session.ended`).
   - Channel permission changes, role edits, member removal/leave, community archive/delete, logout, and password changes immediately evict affected voice participants and emit `voice.revoked`.
   - One active voice channel per account: joining a second channel cleanly leaves the first.

4. **Optional environment-driven STUN/TURN relay configuration**
   - `DRIFT_STUN_URLS`, `DRIFT_TURN_URLS`, and `DRIFT_TURN_SHARED_SECRET` are read strictly from server environment variables and validated to allow only `stun:`, `stuns:`, `turn:`, or `turns:` schemes.
   - When TURN URLs and shared secret are configured, DRIFT issues short-lived (10-minute) HMAC-SHA1 time-limited credentials scoped to the caller's account ID; the shared secret never leaves the server.
   - When no external relay is configured, DRIFT returns `ice_servers: []` and `media_relay_configured: false` honestly (no hardcoded or third-party credentials).

5. **Media topology boundary**
   - Sessions default to `media_mode: "mesh"` with configurable `DRIFT_VOICE_MAX_PARTICIPANTS` (default `25`, range `2..100`) and `DRIFT_VOICE_REGION`.
   - Selective Forwarding Unit (SFU) media servers for large rooms are intentionally deferred to dedicated deployment infrastructure behind the `media_mode: "mesh" | "sfu"` contract.

## Consequences

- Clients can discover active voice rooms, negotiate peer-to-peer WebRTC audio/video/screen sessions, synchronize mute/deafen/camera/screen state, and enforce moderation entirely through DRIFT-owned APIs.
- Sensitive signaling payloads remain ephemeral and strictly scoped to verified co-participants.
- Media plane forwarding (TURN relay / SFU) requires external self-hostable infrastructure (such as coturn or an SFU) in production networks behind strict NATs or for large calls.
