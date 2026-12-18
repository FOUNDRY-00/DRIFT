-- Phase 05: first-party communities, workspaces, membership, invitations, and lifecycle.
-- Channels and fine-grained permission inheritance are intentionally introduced in Phase 06.

CREATE TABLE drift_communities (
    id UUID PRIMARY KEY,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'public'
        CHECK (visibility IN ('public', 'private')),
    owner_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'archived', 'deleted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    CONSTRAINT drift_communities_slug_format
        CHECK (char_length(slug) BETWEEN 3 AND 48 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT drift_communities_name_length
        CHECK (char_length(name) BETWEEN 2 AND 80),
    CONSTRAINT drift_communities_description_length
        CHECK (char_length(description) <= 2000),
    CONSTRAINT drift_communities_deleted_timestamp
        CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);

CREATE UNIQUE INDEX drift_communities_slug_unique ON drift_communities (slug);
CREATE INDEX drift_communities_public_discovery
    ON drift_communities (created_at DESC, id)
    WHERE visibility = 'public' AND status = 'active';

CREATE TABLE drift_community_members (
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member'
        CHECK (role IN ('owner', 'admin', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (community_id, account_id)
);

CREATE UNIQUE INDEX drift_community_members_one_owner
    ON drift_community_members (community_id)
    WHERE role = 'owner';

CREATE INDEX drift_community_members_account
    ON drift_community_members (account_id, joined_at DESC);
CREATE INDEX drift_community_members_role
    ON drift_community_members (community_id, role, joined_at);

-- Each community has exactly one owner, and that owner must be an active member.
-- The deferred constraint trigger permits ownership and role updates in one transaction.
CREATE FUNCTION drift_check_community_owner_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    target_community UUID;
    target_owner UUID;
BEGIN
    IF TG_TABLE_NAME = 'drift_communities' THEN
        target_community := COALESCE(NEW.id, OLD.id);
    ELSE
        target_community := COALESCE(NEW.community_id, OLD.community_id);
    END IF;
    SELECT owner_id INTO target_owner
    FROM drift_communities WHERE id = target_community;
    IF FOUND AND NOT EXISTS (
        SELECT 1 FROM drift_community_members
        WHERE community_id = target_community
          AND account_id = target_owner
          AND role = 'owner'
    ) THEN
        RAISE EXCEPTION 'community owner must have owner membership'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER drift_communities_owner_membership_check
AFTER INSERT OR UPDATE ON drift_communities
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION drift_check_community_owner_membership();

CREATE CONSTRAINT TRIGGER drift_community_members_owner_check
AFTER INSERT OR UPDATE OR DELETE ON drift_community_members
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION drift_check_community_owner_membership();

CREATE TABLE drift_community_invitations (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE CASCADE,
    inviter_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    invitee_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    responded_at TIMESTAMPTZ,
    CONSTRAINT drift_community_invitations_not_self CHECK (inviter_id <> invitee_id),
    CONSTRAINT drift_community_invitations_expiry CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX drift_community_invitations_pending_unique
    ON drift_community_invitations (community_id, invitee_id)
    WHERE status = 'pending';
CREATE INDEX drift_community_invitations_inbox
    ON drift_community_invitations (invitee_id, created_at DESC)
    WHERE status = 'pending';

CREATE TABLE drift_community_audit_events (
    id UUID PRIMARY KEY,
    community_id UUID REFERENCES drift_communities(id) ON DELETE SET NULL,
    actor_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN (
        'community.created',
        'community.settings.updated',
        'community.member.joined',
        'community.member.left',
        'community.member.removed',
        'community.invitation.created',
        'community.invitation.accepted',
        'community.invitation.declined',
        'community.invitation.revoked',
        'community.invitation.expired',
        'community.ownership.transferred',
        'community.archived',
        'community.restored',
        'community.deleted'
    )),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX drift_community_audit_community_created
    ON drift_community_audit_events (community_id, created_at DESC);
CREATE INDEX drift_community_audit_actor_created
    ON drift_community_audit_events (actor_id, created_at DESC);
