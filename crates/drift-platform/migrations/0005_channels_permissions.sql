-- Phase 06: channel hierarchy, community roles, and inherited permission policy.
-- Role and channel mutations are serialized by locking the owning workspace row.

CREATE TABLE drift_channel_categories (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_channel_categories_name_length CHECK (char_length(name) BETWEEN 2 AND 80),
    CONSTRAINT drift_channel_categories_position CHECK (position >= 0),
    CONSTRAINT drift_channel_categories_community_id_unique UNIQUE (community_id, id)
);
CREATE UNIQUE INDEX drift_channel_categories_name_unique
    ON drift_channel_categories (community_id, lower(name));
CREATE INDEX drift_channel_categories_order
    ON drift_channel_categories (community_id, position, id);

CREATE TABLE drift_channels (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE CASCADE,
    category_id UUID,
    name TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('text', 'announcement', 'voice')),
    position INTEGER NOT NULL DEFAULT 0,
    archived BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_channels_category_same_community
        FOREIGN KEY (community_id, category_id)
        REFERENCES drift_channel_categories (community_id, id) ON DELETE SET NULL (category_id),
    CONSTRAINT drift_channels_name_length CHECK (char_length(name) BETWEEN 2 AND 64),
    CONSTRAINT drift_channels_name_format CHECK (name ~ '^[a-z0-9]([a-z0-9_-]*[a-z0-9])?$'),
    CONSTRAINT drift_channels_topic_length CHECK (char_length(topic) <= 1024),
    CONSTRAINT drift_channels_position CHECK (position >= 0),
    CONSTRAINT drift_channels_community_id_unique UNIQUE (community_id, id)
);
CREATE UNIQUE INDEX drift_channels_name_unique
    ON drift_channels (community_id, lower(name)) WHERE archived = FALSE;
CREATE INDEX drift_channels_order
    ON drift_channels (community_id, category_id, position, id) WHERE archived = FALSE;

CREATE TABLE drift_community_roles (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    permissions BIGINT NOT NULL DEFAULT 0,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_community_roles_name_length CHECK (char_length(name) BETWEEN 2 AND 80),
    CONSTRAINT drift_community_roles_color CHECK (color IS NULL OR color ~ '^#[0-9A-Fa-f]{6}$'),
    CONSTRAINT drift_community_roles_position CHECK (position >= 0),
    CONSTRAINT drift_community_roles_permissions CHECK (permissions >= 0),
    CONSTRAINT drift_community_roles_default_name CHECK (NOT is_default OR name = '@everyone'),
    CONSTRAINT drift_community_roles_community_id_unique UNIQUE (community_id, id)
);
CREATE UNIQUE INDEX drift_community_roles_name_unique
    ON drift_community_roles (community_id, lower(name));
CREATE UNIQUE INDEX drift_community_roles_one_default
    ON drift_community_roles (community_id) WHERE is_default = TRUE;
CREATE INDEX drift_community_roles_order
    ON drift_community_roles (community_id, is_default DESC, position DESC, id);

CREATE TABLE drift_member_roles (
    community_id UUID NOT NULL,
    account_id UUID NOT NULL,
    role_id UUID NOT NULL,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (community_id, account_id, role_id),
    CONSTRAINT drift_member_roles_member_fk
        FOREIGN KEY (community_id, account_id)
        REFERENCES drift_community_members (community_id, account_id) ON DELETE CASCADE,
    CONSTRAINT drift_member_roles_role_fk
        FOREIGN KEY (community_id, role_id)
        REFERENCES drift_community_roles (community_id, id) ON DELETE CASCADE
);
CREATE INDEX drift_member_roles_account
    ON drift_member_roles (community_id, account_id, role_id);

CREATE TABLE drift_channel_role_overrides (
    channel_id UUID NOT NULL,
    role_id UUID NOT NULL,
    allow_permissions BIGINT NOT NULL DEFAULT 0,
    deny_permissions BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (channel_id, role_id),
    CONSTRAINT drift_channel_overrides_channel_fk
        FOREIGN KEY (channel_id) REFERENCES drift_channels(id) ON DELETE CASCADE,
    CONSTRAINT drift_channel_overrides_role_fk
        FOREIGN KEY (role_id) REFERENCES drift_community_roles(id) ON DELETE CASCADE,
    CONSTRAINT drift_channel_overrides_nonnegative
        CHECK (allow_permissions >= 0 AND deny_permissions >= 0),
    CONSTRAINT drift_channel_overrides_channel_scoped
        CHECK (((allow_permissions | deny_permissions) & ~31) = 0),
    CONSTRAINT drift_channel_overrides_no_overlap
        CHECK ((allow_permissions & deny_permissions) = 0)
);
CREATE INDEX drift_channel_overrides_role ON drift_channel_role_overrides (role_id, channel_id);

CREATE TABLE drift_channel_audit_events (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE RESTRICT,
    actor_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN (
        'category.created', 'category.updated', 'category.deleted',
        'channel.created', 'channel.updated', 'channel.archived', 'channel.restored',
        'role.created', 'role.updated', 'role.deleted',
        'role.assigned', 'role.unassigned',
        'channel.permissions.updated', 'channel.permissions.reset'
    )),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX drift_channel_audit_community_created
    ON drift_channel_audit_events (community_id, created_at DESC);
CREATE INDEX drift_channel_audit_actor_created
    ON drift_channel_audit_events (actor_id, created_at DESC);

-- Every existing and future workspace receives a least-privilege @everyone role
-- and an Administrators role. Existing Phase 05 administrators receive the latter.
CREATE FUNCTION drift_seed_community_roles()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO drift_community_roles (id, community_id, name, position, permissions, is_default)
    VALUES
        (gen_random_uuid(), NEW.id, '@everyone', 0, 27, TRUE),
        (gen_random_uuid(), NEW.id, 'Administrators', 100, 2047, FALSE);
    RETURN NEW;
END;
$$;
CREATE TRIGGER drift_communities_seed_roles
AFTER INSERT ON drift_communities
FOR EACH ROW EXECUTE FUNCTION drift_seed_community_roles();

INSERT INTO drift_community_roles (id, community_id, name, position, permissions, is_default)
SELECT gen_random_uuid(), c.id, '@everyone', 0, 27, TRUE
FROM drift_communities c
WHERE NOT EXISTS (
    SELECT 1 FROM drift_community_roles r
    WHERE r.community_id = c.id AND r.is_default = TRUE
);
INSERT INTO drift_community_roles (id, community_id, name, position, permissions, is_default)
SELECT gen_random_uuid(), c.id, 'Administrators', 100, 2047, FALSE
FROM drift_communities c
WHERE NOT EXISTS (
    SELECT 1 FROM drift_community_roles r
    WHERE r.community_id = c.id AND lower(r.name) = 'administrators'
);
INSERT INTO drift_member_roles (community_id, account_id, role_id)
SELECT m.community_id, m.account_id, r.id
FROM drift_community_members m
JOIN drift_community_roles r ON r.community_id = m.community_id AND lower(r.name) = 'administrators'
WHERE m.role = 'admin'
ON CONFLICT DO NOTHING;

CREATE FUNCTION drift_assign_legacy_admin_role()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    admin_role UUID;
BEGIN
    SELECT id INTO admin_role
    FROM drift_community_roles
    WHERE community_id = NEW.community_id AND lower(name) = 'administrators';
    IF admin_role IS NOT NULL AND NEW.role = 'admin' THEN
        INSERT INTO drift_member_roles (community_id, account_id, role_id)
        VALUES (NEW.community_id, NEW.account_id, admin_role)
        ON CONFLICT DO NOTHING;
    ELSIF admin_role IS NOT NULL THEN
        DELETE FROM drift_member_roles
        WHERE community_id = NEW.community_id
          AND account_id = NEW.account_id
          AND role_id = admin_role;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER drift_community_members_sync_admin_role
AFTER INSERT OR UPDATE OF role ON drift_community_members
FOR EACH ROW EXECUTE FUNCTION drift_assign_legacy_admin_role();

-- Enforce that channel overrides cannot reference a role from another workspace.
-- The pair of foreign keys above guarantees each row points to existing resources;
-- this trigger verifies their community ownership agrees.
CREATE FUNCTION drift_check_channel_override_community()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    channel_community UUID;
    role_community UUID;
BEGIN
    SELECT community_id INTO channel_community FROM drift_channels WHERE id = NEW.channel_id;
    SELECT community_id INTO role_community FROM drift_community_roles WHERE id = NEW.role_id;
    IF channel_community IS DISTINCT FROM role_community THEN
        RAISE EXCEPTION 'channel override role must belong to the channel workspace'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER drift_channel_override_community_check
BEFORE INSERT OR UPDATE ON drift_channel_role_overrides
FOR EACH ROW EXECUTE FUNCTION drift_check_channel_override_community();
),
    CONSTRAINT drift_channels_topic_length CHECK (char_length(topic) <= 1024),
    CONSTRAINT drift_channels_position CHECK (position >= 0),
    CONSTRAINT drift_channels_community_id_unique UNIQUE (community_id, id)
);
CREATE UNIQUE INDEX drift_channels_name_unique
    ON drift_channels (community_id, lower(name)) WHERE archived = FALSE;
CREATE INDEX drift_channels_order
    ON drift_channels (community_id, category_id, position, id) WHERE archived = FALSE;

CREATE TABLE drift_community_roles (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    permissions BIGINT NOT NULL DEFAULT 0,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_community_roles_name_length CHECK (char_length(name) BETWEEN 2 AND 80),
    CONSTRAINT drift_community_roles_color CHECK (color IS NULL OR color ~ '^#[0-9A-Fa-f]{6}$'),
    CONSTRAINT drift_community_roles_position CHECK (position >= 0),
    CONSTRAINT drift_community_roles_permissions CHECK (permissions >= 0),
    CONSTRAINT drift_community_roles_default_name CHECK (NOT is_default OR name = '@everyone'),
    CONSTRAINT drift_community_roles_community_id_unique UNIQUE (community_id, id)
);
CREATE UNIQUE INDEX drift_community_roles_name_unique
    ON drift_community_roles (community_id, lower(name));
CREATE UNIQUE INDEX drift_community_roles_one_default
    ON drift_community_roles (community_id) WHERE is_default = TRUE;
CREATE INDEX drift_community_roles_order
    ON drift_community_roles (community_id, is_default DESC, position DESC, id);

CREATE TABLE drift_member_roles (
    community_id UUID NOT NULL,
    account_id UUID NOT NULL,
    role_id UUID NOT NULL,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (community_id, account_id, role_id),
    CONSTRAINT drift_member_roles_member_fk
        FOREIGN KEY (community_id, account_id)
        REFERENCES drift_community_members (community_id, account_id) ON DELETE CASCADE,
    CONSTRAINT drift_member_roles_role_fk
        FOREIGN KEY (community_id, role_id)
        REFERENCES drift_community_roles (community_id, id) ON DELETE CASCADE
);
CREATE INDEX drift_member_roles_account
    ON drift_member_roles (community_id, account_id, role_id);

CREATE TABLE drift_channel_role_overrides (
    channel_id UUID NOT NULL,
    role_id UUID NOT NULL,
    allow_permissions BIGINT NOT NULL DEFAULT 0,
    deny_permissions BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (channel_id, role_id),
    CONSTRAINT drift_channel_overrides_channel_fk
        FOREIGN KEY (channel_id) REFERENCES drift_channels(id) ON DELETE CASCADE,
    CONSTRAINT drift_channel_overrides_role_fk
        FOREIGN KEY (role_id) REFERENCES drift_community_roles(id) ON DELETE CASCADE,
    CONSTRAINT drift_channel_overrides_nonnegative
        CHECK (allow_permissions >= 0 AND deny_permissions >= 0),
    CONSTRAINT drift_channel_overrides_channel_scoped
        CHECK (((allow_permissions | deny_permissions) & ~31) = 0),
    CONSTRAINT drift_channel_overrides_no_overlap
        CHECK ((allow_permissions & deny_permissions) = 0)
);
CREATE INDEX drift_channel_overrides_role ON drift_channel_role_overrides (role_id, channel_id);

CREATE TABLE drift_channel_audit_events (
    id UUID PRIMARY KEY,
    community_id UUID NOT NULL REFERENCES drift_communities(id) ON DELETE RESTRICT,
    actor_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN (
        'category.created', 'category.updated', 'category.deleted',
        'channel.created', 'channel.updated', 'channel.archived', 'channel.restored',
        'role.created', 'role.updated', 'role.deleted',
        'role.assigned', 'role.unassigned',
        'channel.permissions.updated', 'channel.permissions.reset'
    )),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX drift_channel_audit_community_created
    ON drift_channel_audit_events (community_id, created_at DESC);
CREATE INDEX drift_channel_audit_actor_created
    ON drift_channel_audit_events (actor_id, created_at DESC);

-- Every existing and future workspace receives a least-privilege @everyone role
-- and an Administrators role. Existing Phase 05 administrators receive the latter.
CREATE FUNCTION drift_seed_community_roles()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO drift_community_roles (id, community_id, name, position, permissions, is_default)
    VALUES
        (gen_random_uuid(), NEW.id, '@everyone', 0, 27, TRUE),
        (gen_random_uuid(), NEW.id, 'Administrators', 100, 2047, FALSE);
    RETURN NEW;
END;
$$;
CREATE TRIGGER drift_communities_seed_roles
AFTER INSERT ON drift_communities
FOR EACH ROW EXECUTE FUNCTION drift_seed_community_roles();

INSERT INTO drift_community_roles (id, community_id, name, position, permissions, is_default)
SELECT gen_random_uuid(), c.id, '@everyone', 0, 27, TRUE
FROM drift_communities c
WHERE NOT EXISTS (
    SELECT 1 FROM drift_community_roles r
    WHERE r.community_id = c.id AND r.is_default = TRUE
);
INSERT INTO drift_community_roles (id, community_id, name, position, permissions, is_default)
SELECT gen_random_uuid(), c.id, 'Administrators', 100, 2047, FALSE
FROM drift_communities c
WHERE NOT EXISTS (
    SELECT 1 FROM drift_community_roles r
    WHERE r.community_id = c.id AND lower(r.name) = 'administrators'
);
INSERT INTO drift_member_roles (community_id, account_id, role_id)
SELECT m.community_id, m.account_id, r.id
FROM drift_community_members m
JOIN drift_community_roles r ON r.community_id = m.community_id AND lower(r.name) = 'administrators'
WHERE m.role = 'admin'
ON CONFLICT DO NOTHING;

CREATE FUNCTION drift_assign_legacy_admin_role()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    admin_role UUID;
BEGIN
    SELECT id INTO admin_role
    FROM drift_community_roles
    WHERE community_id = NEW.community_id AND lower(name) = 'administrators';
    IF admin_role IS NOT NULL AND NEW.role = 'admin' THEN
        INSERT INTO drift_member_roles (community_id, account_id, role_id)
        VALUES (NEW.community_id, NEW.account_id, admin_role)
        ON CONFLICT DO NOTHING;
    ELSIF admin_role IS NOT NULL THEN
        DELETE FROM drift_member_roles
        WHERE community_id = NEW.community_id
          AND account_id = NEW.account_id
          AND role_id = admin_role;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER drift_community_members_sync_admin_role
AFTER INSERT OR UPDATE OF role ON drift_community_members
FOR EACH ROW EXECUTE FUNCTION drift_assign_legacy_admin_role();

-- Enforce that channel overrides cannot reference a role from another workspace.
-- The pair of foreign keys above guarantees each row points to existing resources;
-- this trigger verifies their community ownership agrees.
CREATE FUNCTION drift_check_channel_override_community()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    channel_community UUID;
    role_community UUID;
BEGIN
    SELECT community_id INTO channel_community FROM drift_channels WHERE id = NEW.channel_id;
    SELECT community_id INTO role_community FROM drift_community_roles WHERE id = NEW.role_id;
    IF channel_community IS DISTINCT FROM role_community THEN
        RAISE EXCEPTION 'channel override role must belong to the channel workspace'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER drift_channel_override_community_check
BEFORE INSERT OR UPDATE ON drift_channel_role_overrides
FOR EACH ROW EXECUTE FUNCTION drift_check_channel_override_community();
