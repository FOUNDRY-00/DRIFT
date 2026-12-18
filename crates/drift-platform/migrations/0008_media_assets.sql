-- Phase 10: media asset metadata and ownership lifecycle.
CREATE TABLE drift_media_assets (
    id UUID PRIMARY KEY,
    owner_account_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('avatar','attachment')),
    storage_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','image/gif')),
    byte_size BIGINT NOT NULL CHECK (byte_size > 0),
    sha256 BYTEA NOT NULL CHECK (octet_length(sha256) = 32),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','deleted','rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ready_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    CONSTRAINT drift_media_assets_ready_consistency CHECK ((status = 'ready') = (ready_at IS NOT NULL)),
    CONSTRAINT drift_media_assets_deleted_consistency CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
CREATE INDEX drift_media_assets_owner_idx
    ON drift_media_assets(owner_account_id, created_at DESC, id DESC);
CREATE INDEX drift_media_assets_pending_idx
    ON drift_media_assets(created_at)
    WHERE status = 'pending';
