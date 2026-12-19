# Phase 10 Acceptance Report — File and Media Management

**Status**: Accepted (Node.js/TypeScript runtime)

## Scope delivered

1. **Configuration & Storage Abstraction** (`src/config.ts`, `src/store.ts`, `src/media.ts`, `.env.example`, `.gitignore`):
   - Added `MediaConfig` (`DRIFT_MEDIA_STORAGE_DIR`, `DRIFT_MEDIA_MAX_FILE_BYTES`, `DRIFT_MEDIA_USER_QUOTA_BYTES`, `DRIFT_MEDIA_SIGNED_URL_TTL_SECS`, optional server-only `DRIFT_MEDIA_SIGNING_SECRET` with random ephemeral fallback).
   - Added `ObjectStorageAdapter` contract and `LocalDiskObjectStorage` implementation with strict UUID key regex validation, base-directory path confinement, atomic write-and-rename, and owner-only file/dir modes (`0o600`/`0o700`).
   - Added `MediaObjectRecord`, `MediaScope`, `message.attachment_ids`, and `"media"` audit scope to `InMemoryStore`.

2. **Media Service & Validation** (`src/media.ts`):
   - Allowlisted safe MIME types by scope (raster images for all scopes; PDF, UTF-8 plain text, MP3, OGG, MP4, WebM for `channel_attachment`; SVG/HTML/JS rejected).
   - Magic-byte signature verification matching declared `Content-Type` and strict UTF-8 / no-NUL check for `text/plain`.
   - Safe pure-buffer dimension extraction for PNG/GIF headers.
   - Filename sanitization for metadata and ASCII-safe `Content-Disposition` headers.
   - Per-file, avatar (`2 MiB`), and per-account quota (`50 MiB` default) enforcement.
   - Short-lived HMAC-SHA256 signed download URLs verified with `crypto.timingSafeEqual`.
   - Permission-checked upload, metadata read, URL signing, bearer content read, and delete/purge (unlinks physical object, frees quota, emits audit record).

3. **HTTP API, Message Attachments & Realtime Events** (`server.ts`, `src/messaging.ts`, `src/realtime.ts`):
   - Preserved global `16 KiB` JSON body limit; bypassed strictly on `POST /api/v1/media/upload`, where bearer authentication runs *before* `express.raw({ type: () => true, limit: config.media.maxFileBytes })`.
   - Added `POST /api/v1/media/upload`, `GET /api/v1/media/me`, `GET /api/v1/media/:media_id`, `POST /api/v1/media/:media_id/sign`, `GET /api/v1/media/:media_id/content`, and `DELETE /api/v1/media/:media_id`.
   - Content delivery sets `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition` (`inline` for raster images, `attachment` otherwise), `Cache-Control`, and `Content-Length`.
   - Extended message send with optional `attachment_ids` (up to 5 active, same-channel, caller-owned unlinked attachments), updated idempotency fingerprinting, cleared attachments on message tombstone delete, and omitted deleted attachments on message reads.
   - Added `publishChannelMediaEvent` on `RealtimeGateway` so `media.uploaded` and `media.deleted` route to authorized channel subscribers and enforce `VIEW_CHANNEL` on replay.

4. **Documentation**:
   - Added `docs/adr/0010-file-and-media-management.md`.
   - Updated `docs/API.md`, `ROADMAP.md`, `CHANGELOG.md`, and `ARCHITECTURE.md`.

## Runtime boundaries (explicit)

- File payloads persist locally on disk in `.drift-media` via `LocalDiskObjectStorage` behind the replaceable `ObjectStorageAdapter` interface; S3/MinIO is not bundled or required.
- Media metadata resides in `InMemoryStore` in this runtime environment (matching Phases 02–09).
- Malware scanning, image re-encoding/EXIF stripping, thumbnail generation, and chunked resumable uploads are out of scope for Phase 10.

## Verification

- TypeScript build (`npm run build` / `tsc`) and type-check (`npm run lint` / `tsc --noEmit`) passed with zero errors.
- Live HTTP and WebSocket integration suite passed against `http://127.0.0.1:3000` and `ws://127.0.0.1:3000/api/v1/realtime` (`ALL PHASE 10 MEDIA INTEGRATION TESTS PASSED`), covering unauthenticated rejection, MIME/magic-byte rejection, `MANAGE_COMMUNITY` enforcement, PNG header dimension parsing, disk persistence and purge, sandboxed content headers, constant-time signed URL validation/expiry, non-disclosing `404` access checks, attachment linking and idempotency conflicts, account quota tracking, live `media.uploaded` / `media.deleted` dispatch, and `16 KiB` JSON limit enforcement.
