-- Phase 07: durable channel messages, replies, idempotent sends, and edit/delete audit.
CREATE TABLE drift_messages (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL,
    channel_id UUID NOT NULL,
    author_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE RESTRICT,
    client_nonce UUID NOT NULL,
    idempotency_fingerprint BYTEA NOT NULL,
    reply_to_id UUID,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    CONSTRAINT drift_messages_channel_fk
        FOREIGN KEY (community_id, channel_id)
        REFERENCES drift_channels (community_id, id) ON DELETE CASCADE,
    CONSTRAINT drift_messages_reply_same_channel_fk
        FOREIGN KEY (community_id, channel_id, reply_to_id)
        REFERENCES drift_messages (community_id, channel_id, id) ON DELETE CASCADE,
    CONSTRAINT drift_messages_idempotency_fingerprint_length
        CHECK (octet_length(idempotency_fingerprint) = 32),
    CONSTRAINT drift_messages_content_length
        CHECK (char_length(content) <= 4000),
    CONSTRAINT drift_messages_deleted_content
        CHECK ((deleted_at IS NULL AND char_length(btrim(content)) BETWEEN 1 AND 4000)
            OR (deleted_at IS NOT NULL AND content = '')),
    CONSTRAINT drift_messages_edit_after_create
        CHECK (edited_at IS NULL OR edited_at >= created_at),
    CONSTRAINT drift_messages_delete_after_create
        CHECK (deleted_at IS NULL OR deleted_at >= created_at),
    CONSTRAINT drift_messages_idempotency_unique
        UNIQUE (channel_id, author_id, client_nonce),
    CONSTRAINT drift_messages_channel_identity_unique
        UNIQUE (community_id, channel_id, id)
);
CREATE INDEX drift_messages_channel_timeline
    ON drift_messages (channel_id, created_at DESC, id DESC);
CREATE INDEX drift_messages_author_timeline
    ON drift_messages (author_id, created_at DESC, id DESC);
CREATE INDEX drift_messages_replies
    ON drift_messages (community_id, channel_id, reply_to_id, created_at, id)
    WHERE reply_to_id IS NOT NULL;

CREATE TABLE drift_message_audit_events (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE RESTRICT,
    channel_id UUID NOT NULL,
    message_id UUID NOT NULL,
    actor_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('message.created', 'message.edited', 'message.deleted')),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_message_audit_channel_fk
        FOREIGN KEY (community_id, channel_id)
        REFERENCES drift_channels (community_id, id) ON DELETE RESTRICT,
    CONSTRAINT drift_message_audit_message_fk
        FOREIGN KEY (community_id, channel_id, message_id)
        REFERENCES drift_messages (community_id, channel_id, id) ON DELETE RESTRICT
);
CREATE INDEX drift_message_audit_channel_created
    ON drift_message_audit_events (community_id, channel_id, created_at DESC);
CREATE INDEX drift_message_audit_message
    ON drift_message_audit_events (message_id, created_at DESC);
