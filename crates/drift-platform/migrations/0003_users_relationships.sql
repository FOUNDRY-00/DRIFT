-- Phase 04: user profiles, relationships, privacy, preferences, and presence.
-- Media bytes remain owned by the future media subsystem; this table stores only
-- an optional HTTPS avatar reference and never fetches or proxies user URLs.

CREATE TABLE drift_user_profiles (
    account_id UUID PRIMARY KEY REFERENCES drift_accounts(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    avatar_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_user_profiles_username_format
        CHECK (username ~ '^[a-z0-9][a-z0-9_]{2,31}$'),
    CONSTRAINT drift_user_profiles_bio_length
        CHECK (char_length(bio) <= 280),
    CONSTRAINT drift_user_profiles_avatar_url_length
        CHECK (avatar_url IS NULL OR char_length(avatar_url) <= 2048),
    CONSTRAINT drift_user_profiles_avatar_url_https
        CHECK (avatar_url IS NULL OR avatar_url ~ '^https://')
);

CREATE UNIQUE INDEX drift_user_profiles_username_unique
    ON drift_user_profiles (username);

-- Every existing account receives a deterministic, editable username. The full
-- MD5 hex digest is 32 lowercase alphanumeric characters and provides a
-- collision-resistant initial handle without leaking email local-parts.
INSERT INTO drift_user_profiles (account_id, username)
SELECT id, md5(id::TEXT)
FROM drift_accounts
ON CONFLICT (account_id) DO NOTHING;

CREATE TABLE drift_user_privacy_settings (
    account_id UUID PRIMARY KEY REFERENCES drift_accounts(id) ON DELETE CASCADE,
    profile_visibility TEXT NOT NULL DEFAULT 'friends'
        CHECK (profile_visibility IN ('public', 'friends', 'private')),
    contact_request_policy TEXT NOT NULL DEFAULT 'everyone'
        CHECK (contact_request_policy IN ('everyone', 'none')),
    show_online_status BOOLEAN NOT NULL DEFAULT FALSE,
    show_activity_status BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO drift_user_privacy_settings (account_id)
SELECT id FROM drift_accounts
ON CONFLICT (account_id) DO NOTHING;

CREATE TABLE drift_user_preferences (
    account_id UUID PRIMARY KEY REFERENCES drift_accounts(id) ON DELETE CASCADE,
    locale TEXT NOT NULL DEFAULT 'en',
    theme TEXT NOT NULL DEFAULT 'system'
        CHECK (theme IN ('system', 'light', 'dark')),
    reduce_motion BOOLEAN NOT NULL DEFAULT FALSE,
    compact_mode BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_user_preferences_locale_format
        CHECK (locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$')
);

INSERT INTO drift_user_preferences (account_id)
SELECT id FROM drift_accounts
ON CONFLICT (account_id) DO NOTHING;

CREATE TABLE drift_relationships (
    requester_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (requester_id, recipient_id),
    CONSTRAINT drift_relationships_no_self CHECK (requester_id <> recipient_id)
);

CREATE INDEX drift_relationships_recipient_pending
    ON drift_relationships (recipient_id, created_at DESC)
    WHERE status = 'pending';

CREATE INDEX drift_relationships_requester_pending
    ON drift_relationships (requester_id, created_at DESC)
    WHERE status = 'pending';

CREATE INDEX drift_relationships_accepted_requester
    ON drift_relationships (requester_id, recipient_id)
    WHERE status = 'accepted';

CREATE INDEX drift_relationships_accepted_recipient
    ON drift_relationships (recipient_id, requester_id)
    WHERE status = 'accepted';

CREATE TABLE drift_user_blocks (
    blocker_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    blocked_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (blocker_id, blocked_id),
    CONSTRAINT drift_user_blocks_no_self CHECK (blocker_id <> blocked_id)
);

CREATE INDEX drift_user_blocks_reverse
    ON drift_user_blocks (blocked_id, blocker_id);

CREATE TABLE drift_user_presence (
    account_id UUID PRIMARY KEY REFERENCES drift_accounts(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('online', 'idle', 'dnd')),
    activity TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_user_presence_activity_length
        CHECK (activity IS NULL OR char_length(activity) <= 128),
    CONSTRAINT drift_user_presence_expiry
        CHECK (expires_at > updated_at)
);

CREATE INDEX drift_user_presence_expiry
    ON drift_user_presence (expires_at);

CREATE TABLE drift_user_audit_events (
    id UUID PRIMARY KEY,
    actor_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    subject_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN (
        'user.profile.updated',
        'user.privacy.updated',
        'user.preferences.updated',
        'relationship.requested',
        'relationship.accepted',
        'relationship.declined',
        'relationship.removed',
        'relationship.blocked',
        'relationship.unblocked',
        'user.presence.updated'
    )),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX drift_user_audit_actor_created
    ON drift_user_audit_events (actor_id, created_at DESC);

CREATE INDEX drift_user_audit_subject_created
    ON drift_user_audit_events (subject_id, created_at DESC);

-- New accounts created after this migration must receive the same profile,
-- privacy, and preference defaults as pre-existing accounts.
CREATE FUNCTION drift_initialize_user_defaults()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO drift_user_profiles (account_id, username)
    VALUES (NEW.id, md5(NEW.id::TEXT))
    ON CONFLICT (account_id) DO NOTHING;

    INSERT INTO drift_user_privacy_settings (account_id)
    VALUES (NEW.id)
    ON CONFLICT (account_id) DO NOTHING;

    INSERT INTO drift_user_preferences (account_id)
    VALUES (NEW.id)
    ON CONFLICT (account_id) DO NOTHING;

    RETURN NEW;
END;
$$;

CREATE TRIGGER drift_accounts_initialize_user_defaults
AFTER INSERT ON drift_accounts
FOR EACH ROW
EXECUTE FUNCTION drift_initialize_user_defaults();
