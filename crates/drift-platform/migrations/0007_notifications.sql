-- Phase 09: durable in-app notifications.
CREATE TABLE drift_notifications (
    id UUID PRIMARY KEY,
    recipient_account_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    actor_account_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    notification_type TEXT NOT NULL CHECK (length(notification_type) BETWEEN 1 AND 64),
    resource_type TEXT NOT NULL CHECK (length(resource_type) BETWEEN 1 AND 64),
    resource_id UUID,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at TIMESTAMPTZ,
    dedupe_key TEXT,
    CONSTRAINT drift_notifications_dedupe_key_length CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 200)
);

CREATE INDEX drift_notifications_inbox_idx
    ON drift_notifications (recipient_account_id, created_at DESC, id DESC);
CREATE INDEX drift_notifications_unread_idx
    ON drift_notifications (recipient_account_id, created_at DESC, id DESC)
    WHERE read_at IS NULL;
CREATE UNIQUE INDEX drift_notifications_dedupe_idx
    ON drift_notifications (recipient_account_id, dedupe_key)
    WHERE dedupe_key IS NOT NULL;

CREATE TABLE drift_notification_preferences (
    account_id UUID PRIMARY KEY REFERENCES drift_accounts(id) ON DELETE CASCADE,
    in_app_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    muted_types TEXT[] NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
