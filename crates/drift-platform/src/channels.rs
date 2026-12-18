//! Channels, categories, community roles, and inherited permission enforcement.
//!
//! All authorization decisions are performed against PostgreSQL state inside the
//! service. Clients never supply an authoritative role or permission decision.
//! Channel visibility uses the workspace role set plus channel-specific overrides;
//! explicit denies are applied before role allows. Workspace owners bypass checks.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;
use uuid::Uuid;

use crate::{
    communities::CommunityStatus,
    persistence::{Database, DatabaseError, DatabaseTransaction, SqlStatement, SqlValue},
};

/// Permission bit: see a channel and its metadata.
pub const VIEW_CHANNEL: i64 = 1 << 0;
/// Permission bit: send messages in text channels.
pub const SEND_MESSAGES: i64 = 1 << 1;
/// Permission bit: manage messages (message storage is implemented in a later phase).
pub const MANAGE_MESSAGES: i64 = 1 << 2;
/// Permission bit: connect to voice channels (realtime media is implemented later).
pub const CONNECT: i64 = 1 << 3;
/// Permission bit: speak in voice channels (realtime media is implemented later).
pub const SPEAK: i64 = 1 << 4;
/// Permission bit: create, edit, reorder, archive, and delete channels/categories.
pub const MANAGE_CHANNELS: i64 = 1 << 5;
/// Permission bit: create roles, edit role grants, and manage channel overrides.
pub const MANAGE_ROLES: i64 = 1 << 6;
/// Permission bit: manage community memberships and assign non-administrator roles.
pub const MANAGE_MEMBERS: i64 = 1 << 7;
/// Permission bit: change community-wide settings and lifecycle.
pub const MANAGE_COMMUNITY: i64 = 1 << 8;
/// Permission bit: invite members.
pub const INVITE_MEMBERS: i64 = 1 << 9;
/// Permission bit: view security and administration audit history.
pub const VIEW_AUDIT_LOG: i64 = 1 << 10;
/// Permission bit: bypass all channel permissions. Only the workspace owner may grant it.
pub const ADMINISTRATOR: i64 = 1 << 11;
const CHANNEL_OVERRIDE_PERMISSIONS: i64 =
    VIEW_CHANNEL | SEND_MESSAGES | MANAGE_MESSAGES | CONNECT | SPEAK;
const DEFAULT_MEMBER_PERMISSIONS: i64 = VIEW_CHANNEL | SEND_MESSAGES | CONNECT | SPEAK;
const KNOWN_PERMISSIONS: i64 = VIEW_CHANNEL
    | SEND_MESSAGES
    | MANAGE_MESSAGES
    | CONNECT
    | SPEAK
    | MANAGE_CHANNELS
    | MANAGE_ROLES
    | MANAGE_MEMBERS
    | MANAGE_COMMUNITY
    | INVITE_MEMBERS
    | VIEW_AUDIT_LOG
    | ADMINISTRATOR;
const LEGACY_ADMIN_PERMISSIONS: i64 = DEFAULT_MEMBER_PERMISSIONS
    | MANAGE_MESSAGES
    | MANAGE_CHANNELS
    | MANAGE_ROLES
    | MANAGE_MEMBERS
    | MANAGE_COMMUNITY
    | INVITE_MEMBERS
    | VIEW_AUDIT_LOG;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
/// Channel kind. Voice transport and message delivery are implemented by later phases.
pub enum ChannelKind {
    /// Persistent text discussion channel.
    Text,
    /// Announcement channel with restricted posting policy.
    Announcement,
    /// Voice room metadata; realtime transport is not part of this phase.
    Voice,
}

impl ChannelKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Announcement => "announcement",
            Self::Voice => "voice",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
/// Supported permission identifier for channel and role policy operations.
pub enum Permission {
    /// View a channel.
    ViewChannel,
    /// Send messages.
    SendMessages,
    /// Manage messages.
    ManageMessages,
    /// Connect to a voice channel.
    Connect,
    /// Speak in a voice channel.
    Speak,
    /// Manage channels and categories.
    ManageChannels,
    /// Manage roles and permission overrides.
    ManageRoles,
    /// Manage workspace members.
    ManageMembers,
    /// Manage workspace settings.
    ManageCommunity,
    /// Invite workspace members.
    InviteMembers,
    /// View audit history.
    ViewAuditLog,
    /// Administrator bypass.
    Administrator,
}

impl Permission {
    /// Return the stable permission bit used by PostgreSQL and API responses.
    #[must_use]
    pub const fn bit(self) -> i64 {
        match self {
            Self::ViewChannel => VIEW_CHANNEL,
            Self::SendMessages => SEND_MESSAGES,
            Self::ManageMessages => MANAGE_MESSAGES,
            Self::Connect => CONNECT,
            Self::Speak => SPEAK,
            Self::ManageChannels => MANAGE_CHANNELS,
            Self::ManageRoles => MANAGE_ROLES,
            Self::ManageMembers => MANAGE_MEMBERS,
            Self::ManageCommunity => MANAGE_COMMUNITY,
            Self::InviteMembers => INVITE_MEMBERS,
            Self::ViewAuditLog => VIEW_AUDIT_LOG,
            Self::Administrator => ADMINISTRATOR,
        }
    }
}

/// Category grouping channels within one workspace.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct ChannelCategory {
    /// Category identifier.
    pub id: Uuid,
    /// Owning workspace identifier.
    pub community_id: Uuid,
    /// Category name.
    pub name: String,
    /// Stable ordering position.
    pub position: i32,
    /// Creation timestamp.
    pub created_at: String,
}

/// Channel metadata visible to the requesting account.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Channel {
    /// Channel identifier.
    pub id: Uuid,
    /// Owning workspace identifier.
    pub community_id: Uuid,
    /// Optional category identifier.
    pub category_id: Option<Uuid>,
    /// URL-safe channel name.
    pub name: String,
    /// Optional channel topic.
    pub topic: String,
    /// Channel kind.
    pub kind: ChannelKind,
    /// Ordering within its category.
    pub position: i32,
    /// Archived channels are hidden from ordinary channel listing.
    pub archived: bool,
    /// Whether the requesting account may view the channel.
    pub can_view: bool,
    /// Whether the requesting account may send messages.
    pub can_send: bool,
    /// Whether the requesting account may connect to this voice channel.
    pub can_connect: bool,
    /// Whether the requesting account may speak in this voice channel.
    pub can_speak: bool,
    /// Creation timestamp.
    pub created_at: String,
    /// Last update timestamp.
    pub updated_at: String,
}

/// Community-scoped role and its explicit permission grant.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct CommunityRole {
    /// Role identifier.
    pub id: Uuid,
    /// Owning workspace identifier.
    pub community_id: Uuid,
    /// Role name.
    pub name: String,
    /// Optional display color as a six-digit hexadecimal value.
    pub color: Option<String>,
    /// Role ordering; larger values are displayed higher.
    pub position: i32,
    /// Permission bitset.
    pub permissions: i64,
    /// True for the immutable @everyone baseline role.
    pub is_default: bool,
    /// Creation timestamp.
    pub created_at: String,
}

/// Errors from channel and permission operations.
#[derive(Debug, Error)]
pub enum ChannelError {
    /// Input did not satisfy the channel/role contract.
    #[error("invalid channel or permission input: {0}")]
    InvalidInput(&'static str),
    /// Resource is unavailable or intentionally hidden by channel privacy.
    #[error("channel resource was not found")]
    NotFound,
    /// Caller is a member but does not have the required permission.
    #[error("channel operation is not permitted")]
    Forbidden,
    /// Unique constraints or lifecycle state prevent the operation.
    #[error("channel state conflicts with the requested operation")]
    Conflict,
    /// PostgreSQL or persistence adapter failed.
    #[error(transparent)]
    Database(#[from] DatabaseError),
    /// A stored row violates the typed response contract.
    #[error("stored channel data is invalid: {0}")]
    InvalidStoredData(String),
}

/// Validated input fields for creating a channel.
#[derive(Clone, Debug)]
pub struct CreateChannelInput {
    /// Channel name.
    pub name: String,
    /// Optional topic text.
    pub topic: String,
    /// Channel kind.
    pub kind: ChannelKind,
    /// Optional category in the same workspace.
    pub category_id: Option<Uuid>,
    /// Channel ordering position.
    pub position: i32,
}

/// Validated input fields for updating channel metadata.
#[derive(Clone, Debug)]
pub struct UpdateChannelInput {
    /// Channel name.
    pub name: String,
    /// Optional topic text.
    pub topic: String,
    /// Optional category in the same workspace.
    pub category_id: Option<Uuid>,
    /// Channel ordering position.
    pub position: i32,
}

/// Validated input fields for updating a custom role.
#[derive(Clone, Debug)]
pub struct RoleInput {
    /// Role name.
    pub name: String,
    /// Optional #RRGGBB display color.
    pub color: Option<String>,
    /// Role hierarchy position.
    pub position: i32,
    /// Permission bitset.
    pub permissions: i64,
}

/// Database-backed channel/category/role and authorization service.
pub struct ChannelService {
    database: Arc<dyn Database>,
}

impl ChannelService {
    /// Construct the service over DRIFT's shared database abstraction.
    #[must_use]
    pub fn new(database: Arc<dyn Database>) -> Self {
        Self { database }
    }

    /// List visible categories and active channels for a workspace.
    pub async fn list_channels(
        &self,
        account_id: Uuid,
        slug: &str,
    ) -> Result<(Vec<ChannelCategory>, Vec<Channel>), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, false).await?;
        require_active(&community)?;
        require_member(&mut *tx, community.id, account_id).await?;
        let categories = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', id, 'community_id', community_id, 'name', name, 'position', position, 'created_at', created_at::TEXT) FROM drift_channel_categories WHERE community_id = $1 ORDER BY position, id",
            vec![SqlValue::Uuid(community.id)],
        )?).await?;
        let channel_rows = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', ch.id, 'community_id', ch.community_id, 'category_id', ch.category_id, 'name', ch.name, 'topic', ch.topic, 'kind', ch.kind, 'position', ch.position, 'archived', ch.archived, 'created_at', ch.created_at::TEXT, 'updated_at', ch.updated_at::TEXT) FROM drift_channels ch WHERE ch.community_id = $1 AND ch.archived = FALSE ORDER BY ch.category_id NULLS FIRST, ch.position, ch.id",
            vec![SqlValue::Uuid(community.id)],
        )?).await?;
        let mut channels = Vec::new();
        for row in channel_rows {
            let channel = parse_channel(row)?;
            if self
                .has_channel_permission(
                    &mut *tx,
                    community.id,
                    channel.id,
                    account_id,
                    VIEW_CHANNEL,
                )
                .await?
            {
                let can_send = channel.kind != ChannelKind::Voice
                    && self
                        .has_channel_permission(
                            &mut *tx,
                            community.id,
                            channel.id,
                            account_id,
                            SEND_MESSAGES,
                        )
                        .await?
                    && (channel.kind != ChannelKind::Announcement
                        || self
                            .has_channel_permission(
                                &mut *tx,
                                community.id,
                                channel.id,
                                account_id,
                                MANAGE_MESSAGES,
                            )
                            .await?);
                let can_connect = channel.kind == ChannelKind::Voice
                    && self
                        .has_channel_permission(
                            &mut *tx,
                            community.id,
                            channel.id,
                            account_id,
                            CONNECT,
                        )
                        .await?;
                let can_speak = channel.kind == ChannelKind::Voice
                    && self
                        .has_channel_permission(
                            &mut *tx,
                            community.id,
                            channel.id,
                            account_id,
                            SPEAK,
                        )
                        .await?;
                channels.push(Channel {
                    can_view: true,
                    can_send,
                    can_connect,
                    can_speak,
                    ..channel
                });
            }
        }
        let can_manage_channels = match self
            .require_workspace_permission(&mut *tx, community.id, account_id, MANAGE_CHANNELS)
            .await
        {
            Ok(()) => true,
            Err(ChannelError::Forbidden) => false,
            Err(error) => return Err(error),
        };
        let visible_category_ids = channels
            .iter()
            .filter_map(|channel| channel.category_id)
            .collect::<Vec<_>>();
        let categories = categories
            .into_iter()
            .map(parse_category)
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .filter(|category| can_manage_channels || visible_category_ids.contains(&category.id))
            .collect();
        tx.rollback().await?;
        Ok((categories, channels))
    }

    /// Fetch one channel only if the caller has effective VIEW_CHANNEL permission.
    pub async fn get_channel(
        &self,
        account_id: Uuid,
        slug: &str,
        channel_id: Uuid,
    ) -> Result<Channel, ChannelError> {
        let mut tx = self.database.begin().await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', ch.id, 'community_id', ch.community_id, 'category_id', ch.category_id, 'name', ch.name, 'topic', ch.topic, 'kind', ch.kind, 'position', ch.position, 'archived', ch.archived, 'created_at', ch.created_at::TEXT, 'updated_at', ch.updated_at::TEXT, 'community_status', c.status) FROM drift_channels ch JOIN drift_communities c ON c.id = ch.community_id WHERE ch.id = $1 AND c.slug = $2 AND ch.archived = FALSE AND c.status = 'active'",
            vec![SqlValue::Uuid(channel_id), SqlValue::Text(validate_slug(slug)?)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        let community_id = uuid_field(&row, "community_id")?;
        require_member(&mut *tx, community_id, account_id).await?;
        if !self
            .has_channel_permission(&mut *tx, community_id, channel_id, account_id, VIEW_CHANNEL)
            .await?
        {
            return Err(ChannelError::NotFound);
        }
        let parsed = parse_channel(row.clone())?;
        let can_send = parsed.kind != ChannelKind::Voice
            && self
                .has_channel_permission(
                    &mut *tx,
                    community_id,
                    channel_id,
                    account_id,
                    SEND_MESSAGES,
                )
                .await?
            && (parsed.kind != ChannelKind::Announcement
                || self
                    .has_channel_permission(
                        &mut *tx,
                        community_id,
                        channel_id,
                        account_id,
                        MANAGE_MESSAGES,
                    )
                    .await?);
        let can_connect = parsed.kind == ChannelKind::Voice
            && self
                .has_channel_permission(&mut *tx, community_id, channel_id, account_id, CONNECT)
                .await?;
        let can_speak = parsed.kind == ChannelKind::Voice
            && self
                .has_channel_permission(&mut *tx, community_id, channel_id, account_id, SPEAK)
                .await?;
        let channel = Channel {
            can_view: true,
            can_send,
            can_connect,
            can_speak,
            ..parsed
        };
        tx.rollback().await?;
        Ok(channel)
    }

    /// Create a category. Requires workspace MANAGE_CHANNELS.
    pub async fn create_category(
        &self,
        actor_id: Uuid,
        slug: &str,
        name: &str,
        position: i32,
    ) -> Result<ChannelCategory, ChannelError> {
        let name = validate_name(name)?;
        validate_position(position)?;
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_CHANNELS)
            .await?;
        ensure_capacity(&mut *tx, "drift_channel_categories", community.id, 100).await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "INSERT INTO drift_channel_categories (id, community_id, name, position) VALUES ($1, $2, $3, $4::INTEGER) RETURNING jsonb_build_object('id', id, 'community_id', community_id, 'name', name, 'position', position, 'created_at', created_at::TEXT)",
            vec![SqlValue::Uuid(Uuid::new_v4()), SqlValue::Uuid(community.id), SqlValue::Text(name), SqlValue::I64(i64::from(position))],
        )?).await.map_err(map_conflict)?.ok_or_else(|| ChannelError::InvalidStoredData("category insert returned no row".into()))?;
        let category = parse_category(row)?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "category.created",
            json!({"category_id": category.id, "name": category.name}),
        )
        .await?;
        tx.commit().await?;
        Ok(category)
    }

    /// Rename or reorder a category. Requires workspace MANAGE_CHANNELS.
    pub async fn update_category(
        &self,
        actor_id: Uuid,
        slug: &str,
        category_id: Uuid,
        name: &str,
        position: i32,
    ) -> Result<ChannelCategory, ChannelError> {
        let name = validate_name(name)?;
        validate_position(position)?;
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_CHANNELS)
            .await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "UPDATE drift_channel_categories SET name = $3, position = $4::INTEGER WHERE id = $1 AND community_id = $2 RETURNING jsonb_build_object('id', id, 'community_id', community_id, 'name', name, 'position', position, 'created_at', created_at::TEXT)",
            vec![SqlValue::Uuid(category_id), SqlValue::Uuid(community.id), SqlValue::Text(name), SqlValue::I64(i64::from(position))],
        )?).await.map_err(map_conflict)?.ok_or(ChannelError::NotFound)?;
        let category = parse_category(row)?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "category.updated",
            json!({"category_id": category_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(category)
    }

    /// Delete a category and move its channels to the uncategorized group.
    pub async fn delete_category(
        &self,
        actor_id: Uuid,
        slug: &str,
        category_id: Uuid,
    ) -> Result<(), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_CHANNELS)
            .await?;
        let changed = tx
            .execute(SqlStatement::new(
                "DELETE FROM drift_channel_categories WHERE id = $1 AND community_id = $2",
                vec![SqlValue::Uuid(category_id), SqlValue::Uuid(community.id)],
            )?)
            .await?;
        if changed == 0 {
            return Err(ChannelError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "category.deleted",
            json!({"category_id": category_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Create a text, announcement, or voice channel.
    pub async fn create_channel(
        &self,
        actor_id: Uuid,
        slug: &str,
        input: CreateChannelInput,
    ) -> Result<Channel, ChannelError> {
        let name = validate_channel_name(&input.name)?;
        let topic = validate_topic(&input.topic)?;
        validate_position(input.position)?;
        let kind = input.kind;
        let category_id = input.category_id;
        let position = input.position;
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_CHANNELS)
            .await?;
        ensure_capacity(&mut *tx, "drift_channels", community.id, 500).await?;
        if let Some(category_id) = category_id {
            let exists = tx.fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('id', id) FROM drift_channel_categories WHERE id = $1 AND community_id = $2",
                vec![SqlValue::Uuid(category_id), SqlValue::Uuid(community.id)],
            )?).await?.is_some();
            if !exists {
                return Err(ChannelError::InvalidInput(
                    "category must belong to the same workspace",
                ));
            }
        }
        let row = tx.fetch_optional_json(SqlStatement::new(
            "INSERT INTO drift_channels (id, community_id, category_id, name, topic, kind, position) VALUES ($1, $2, NULLIF($3, '')::UUID, $4, $5, $6, $7::INTEGER) RETURNING jsonb_build_object('id', id, 'community_id', community_id, 'category_id', category_id, 'name', name, 'topic', topic, 'kind', kind, 'position', position, 'archived', archived, 'created_at', created_at::TEXT, 'updated_at', updated_at::TEXT)",
            vec![SqlValue::Uuid(Uuid::new_v4()), SqlValue::Uuid(community.id), category_id.map_or_else(|| SqlValue::Text(String::new()), |id| SqlValue::Text(id.to_string())), SqlValue::Text(name), SqlValue::Text(topic), SqlValue::Text(kind.as_str().to_owned()), SqlValue::I64(i64::from(position))],
        )?).await.map_err(map_conflict)?.ok_or_else(|| ChannelError::InvalidStoredData("channel insert returned no row".into()))?;
        let channel = parse_channel(row)?;
        let can_send = channel.kind != ChannelKind::Voice
            && self
                .has_channel_permission(&mut *tx, community.id, channel.id, actor_id, SEND_MESSAGES)
                .await?
            && (channel.kind != ChannelKind::Announcement
                || self
                    .has_channel_permission(
                        &mut *tx,
                        community.id,
                        channel.id,
                        actor_id,
                        MANAGE_MESSAGES,
                    )
                    .await?);
        let can_connect = channel.kind == ChannelKind::Voice
            && self
                .has_channel_permission(&mut *tx, community.id, channel.id, actor_id, CONNECT)
                .await?;
        let can_speak = channel.kind == ChannelKind::Voice
            && self
                .has_channel_permission(&mut *tx, community.id, channel.id, actor_id, SPEAK)
                .await?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "channel.created",
            json!({"channel_id": channel.id, "kind": kind}),
        )
        .await?;
        tx.commit().await?;
        Ok(Channel {
            can_view: true,
            can_send,
            can_connect,
            can_speak,
            ..channel
        })
    }

    /// Update channel metadata, category, and ordering.
    pub async fn update_channel(
        &self,
        actor_id: Uuid,
        slug: &str,
        channel_id: Uuid,
        input: UpdateChannelInput,
    ) -> Result<Channel, ChannelError> {
        let name = validate_channel_name(&input.name)?;
        let topic = validate_topic(&input.topic)?;
        validate_position(input.position)?;
        let category_id = input.category_id;
        let position = input.position;
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_CHANNELS)
            .await?;
        if let Some(category_id) = category_id {
            if tx.fetch_optional_json(SqlStatement::new("SELECT jsonb_build_object('id', id) FROM drift_channel_categories WHERE id = $1 AND community_id = $2", vec![SqlValue::Uuid(category_id), SqlValue::Uuid(community.id)])?).await?.is_none() {
                return Err(ChannelError::InvalidInput("category must belong to the same workspace"));
            }
        }
        let row = tx.fetch_optional_json(SqlStatement::new(
            "UPDATE drift_channels SET name = $3, topic = $4, category_id = NULLIF($5, '')::UUID, position = $6::INTEGER, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND community_id = $2 AND archived = FALSE RETURNING jsonb_build_object('id', id, 'community_id', community_id, 'category_id', category_id, 'name', name, 'topic', topic, 'kind', kind, 'position', position, 'archived', archived, 'created_at', created_at::TEXT, 'updated_at', updated_at::TEXT)",
            vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(community.id), SqlValue::Text(name), SqlValue::Text(topic), category_id.map_or_else(|| SqlValue::Text(String::new()), |id| SqlValue::Text(id.to_string())), SqlValue::I64(i64::from(position))],
        )?).await.map_err(map_conflict)?.ok_or(ChannelError::NotFound)?;
        let channel = parse_channel(row)?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "channel.updated",
            json!({"channel_id": channel_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(channel)
    }

    /// Archive a channel. Archived channels cannot be read or modified by ordinary routes.
    pub async fn archive_channel(
        &self,
        actor_id: Uuid,
        slug: &str,
        channel_id: Uuid,
    ) -> Result<(), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_CHANNELS)
            .await?;
        let changed = tx.execute(SqlStatement::new("UPDATE drift_channels SET archived = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND community_id = $2 AND archived = FALSE", vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(community.id)])?).await?;
        if changed == 0 {
            return Err(ChannelError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "channel.archived",
            json!({"channel_id": channel_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Restore an archived channel after verifying the channel name remains unique.
    pub async fn restore_channel(
        &self,
        actor_id: Uuid,
        slug: &str,
        channel_id: Uuid,
    ) -> Result<(), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_CHANNELS)
            .await?;
        let changed = tx.execute(SqlStatement::new(
            "UPDATE drift_channels SET archived = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND community_id = $2 AND archived = TRUE",
            vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(community.id)],
        )?).await.map_err(map_conflict)?;
        if changed == 0 {
            return Err(ChannelError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "channel.restored",
            json!({"channel_id": channel_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// List workspace roles. Requires membership; the @everyone role is always returned.
    pub async fn list_roles(
        &self,
        account_id: Uuid,
        slug: &str,
    ) -> Result<Vec<CommunityRole>, ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, false).await?;
        require_member(&mut *tx, community.id, account_id).await?;
        let rows = tx.fetch_all_json(SqlStatement::new("SELECT jsonb_build_object('id', id, 'community_id', community_id, 'name', name, 'color', color, 'position', position, 'permissions', permissions, 'is_default', is_default, 'created_at', created_at::TEXT) FROM drift_community_roles WHERE community_id = $1 ORDER BY is_default DESC, position DESC, id", vec![SqlValue::Uuid(community.id)])?).await?;
        let roles = rows
            .into_iter()
            .map(parse_role)
            .collect::<Result<Vec<_>, _>>()?;
        tx.rollback().await?;
        Ok(roles)
    }

    /// List the custom roles assigned to a workspace member.
    pub async fn member_roles(
        &self,
        account_id: Uuid,
        slug: &str,
        username: &str,
    ) -> Result<Vec<CommunityRole>, ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, false).await?;
        require_member(&mut *tx, community.id, account_id).await?;
        let target = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', a.id) FROM drift_accounts a JOIN drift_user_profiles p ON p.account_id = a.id JOIN drift_community_members cm ON cm.account_id = a.id AND cm.community_id = $2 WHERE p.username = $1 AND a.status = 'active'",
            vec![SqlValue::Text(username.to_owned()), SqlValue::Uuid(community.id)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        let target_id = uuid_field(&target, "id")?;
        let rows = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', r.id, 'community_id', r.community_id, 'name', r.name, 'color', r.color, 'position', r.position, 'permissions', r.permissions, 'is_default', r.is_default, 'created_at', r.created_at::TEXT) FROM drift_member_roles mr JOIN drift_community_roles r ON r.id = mr.role_id AND r.community_id = mr.community_id WHERE mr.community_id = $1 AND mr.account_id = $2 ORDER BY r.position DESC, r.id",
            vec![SqlValue::Uuid(community.id), SqlValue::Uuid(target_id)],
        )?).await?;
        let roles = rows
            .into_iter()
            .map(parse_role)
            .collect::<Result<Vec<_>, _>>()?;
        tx.rollback().await?;
        Ok(roles)
    }

    /// Create a custom role. Administrator bypass can only be granted by the workspace owner.
    pub async fn create_role(
        &self,
        actor_id: Uuid,
        slug: &str,
        name: &str,
        color: Option<&str>,
        position: i32,
        permissions: i64,
    ) -> Result<CommunityRole, ChannelError> {
        let name = validate_name(name)?;
        let color = validate_color(color)?;
        validate_position(position)?;
        validate_permissions(permissions)?;
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_ROLES)
            .await?;
        ensure_capacity(&mut *tx, "drift_community_roles", community.id, 50).await?;
        self.validate_role_grant(&mut *tx, community.id, actor_id, position, permissions)
            .await?;
        let row = tx.fetch_optional_json(SqlStatement::new("INSERT INTO drift_community_roles (id, community_id, name, color, position, permissions) VALUES ($1, $2, $3, NULLIF($4, ''), $5::INTEGER, $6) RETURNING jsonb_build_object('id', id, 'community_id', community_id, 'name', name, 'color', color, 'position', position, 'permissions', permissions, 'is_default', is_default, 'created_at', created_at::TEXT)", vec![SqlValue::Uuid(Uuid::new_v4()), SqlValue::Uuid(community.id), SqlValue::Text(name), color.map_or(SqlValue::Text(String::new()), SqlValue::Text), SqlValue::I64(i64::from(position)), SqlValue::I64(permissions)])?).await.map_err(map_conflict)?.ok_or_else(|| ChannelError::InvalidStoredData("role insert returned no row".into()))?;
        let role = parse_role(row)?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "role.created",
            json!({"role_id": role.id, "permissions": permissions}),
        )
        .await?;
        tx.commit().await?;
        Ok(role)
    }

    /// Update a custom role. The default role is immutable; owner-only administrator grants remain enforced.
    pub async fn update_role(
        &self,
        actor_id: Uuid,
        slug: &str,
        role_id: Uuid,
        input: RoleInput,
    ) -> Result<CommunityRole, ChannelError> {
        let name = validate_name(&input.name)?;
        let color = validate_color(input.color.as_deref())?;
        let position = input.position;
        let permissions = input.permissions;
        validate_position(position)?;
        validate_permissions(permissions)?;
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_ROLES)
            .await?;
        self.validate_role_grant(&mut *tx, community.id, actor_id, position, permissions)
            .await?;
        self.require_role_authority(&mut *tx, community.id, actor_id, role_id)
            .await?;
        let row = tx.fetch_optional_json(SqlStatement::new("UPDATE drift_community_roles SET name = $3, color = NULLIF($4, ''), position = $5::INTEGER, permissions = $6 WHERE id = $1 AND community_id = $2 AND is_default = FALSE RETURNING jsonb_build_object('id', id, 'community_id', community_id, 'name', name, 'color', color, 'position', position, 'permissions', permissions, 'is_default', is_default, 'created_at', created_at::TEXT)", vec![SqlValue::Uuid(role_id), SqlValue::Uuid(community.id), SqlValue::Text(name), color.map_or(SqlValue::Text(String::new()), SqlValue::Text), SqlValue::I64(i64::from(position)), SqlValue::I64(permissions)])?).await.map_err(map_conflict)?.ok_or(ChannelError::NotFound)?;
        let role = parse_role(row)?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "role.updated",
            json!({"role_id": role_id, "permissions": permissions}),
        )
        .await?;
        tx.commit().await?;
        Ok(role)
    }

    /// Delete a custom role and all its assignments/overrides. The default role cannot be deleted.
    pub async fn delete_role(
        &self,
        actor_id: Uuid,
        slug: &str,
        role_id: Uuid,
    ) -> Result<(), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_ROLES)
            .await?;
        self.require_role_authority(&mut *tx, community.id, actor_id, role_id)
            .await?;
        let changed = tx.execute(SqlStatement::new("DELETE FROM drift_community_roles WHERE id = $1 AND community_id = $2 AND is_default = FALSE", vec![SqlValue::Uuid(role_id), SqlValue::Uuid(community.id)])?).await?;
        if changed == 0 {
            return Err(ChannelError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "role.deleted",
            json!({"role_id": role_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Assign a role to a current workspace member.
    pub async fn assign_role(
        &self,
        actor_id: Uuid,
        slug: &str,
        username: &str,
        role_id: Uuid,
    ) -> Result<(), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_ROLES)
            .await?;
        let target = tx.fetch_optional_json(SqlStatement::new("SELECT jsonb_build_object('id', a.id) FROM drift_accounts a JOIN drift_user_profiles p ON p.account_id = a.id WHERE p.username = $1 AND a.status = 'active'", vec![SqlValue::Text(username.to_owned())])?).await?.ok_or(ChannelError::NotFound)?;
        let target_id = uuid_field(&target, "id")?;
        if target_id == community.owner_id {
            return Err(ChannelError::Conflict);
        }
        self.require_member_hierarchy(&mut *tx, community.id, actor_id, target_id)
            .await?;
        let role = tx.fetch_optional_json(SqlStatement::new("SELECT jsonb_build_object('id', id, 'permissions', permissions, 'position', position, 'is_default', is_default) FROM drift_community_roles WHERE id = $1 AND community_id = $2", vec![SqlValue::Uuid(role_id), SqlValue::Uuid(community.id)])?).await?.ok_or(ChannelError::NotFound)?;
        if bool_field(&role, "is_default")? {
            return Err(ChannelError::InvalidInput(
                "the @everyone role is implicit and cannot be assigned",
            ));
        }
        self.require_role_authority(&mut *tx, community.id, actor_id, role_id)
            .await?;
        let authority = self
            .role_authority(&mut *tx, community.id, actor_id)
            .await?;
        if !authority.owner
            && (i64_field(&role, "permissions")? & !authority.permissions != 0
                || i64_field(&role, "permissions")? & ADMINISTRATOR != 0)
        {
            return Err(ChannelError::Forbidden);
        }
        let member_exists = tx.fetch_optional_json(SqlStatement::new("SELECT jsonb_build_object('account_id', account_id) FROM drift_community_members WHERE community_id = $1 AND account_id = $2", vec![SqlValue::Uuid(community.id), SqlValue::Uuid(target_id)])?).await?.is_some();
        if !member_exists {
            return Err(ChannelError::NotFound);
        }
        let inserted = tx.execute(SqlStatement::new("INSERT INTO drift_member_roles (community_id, account_id, role_id) SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM drift_community_members WHERE community_id = $1 AND account_id = $2) ON CONFLICT DO NOTHING", vec![SqlValue::Uuid(community.id), SqlValue::Uuid(target_id), SqlValue::Uuid(role_id)])?).await?;
        if inserted == 0 {
            return Err(ChannelError::Conflict);
        }
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "role.assigned",
            json!({"role_id": role_id, "account_id": target_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Remove a custom role from a member.
    pub async fn unassign_role(
        &self,
        actor_id: Uuid,
        slug: &str,
        username: &str,
        role_id: Uuid,
    ) -> Result<(), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_ROLES)
            .await?;
        let target = tx.fetch_optional_json(SqlStatement::new("SELECT jsonb_build_object('id', a.id) FROM drift_accounts a JOIN drift_user_profiles p ON p.account_id = a.id WHERE p.username = $1 AND a.status = 'active'", vec![SqlValue::Text(username.to_owned())])?).await?.ok_or(ChannelError::NotFound)?;
        let target_id = uuid_field(&target, "id")?;
        self.require_member_hierarchy(&mut *tx, community.id, actor_id, target_id)
            .await?;
        self.require_role_authority(&mut *tx, community.id, actor_id, role_id)
            .await?;
        let changed = tx.execute(SqlStatement::new("DELETE FROM drift_member_roles WHERE community_id = $1 AND account_id = $2 AND role_id = $3", vec![SqlValue::Uuid(community.id), SqlValue::Uuid(target_id), SqlValue::Uuid(role_id)])?).await?;
        if changed == 0 {
            return Err(ChannelError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "role.unassigned",
            json!({"role_id": role_id, "account_id": target_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Set a role's allow/deny override for one channel. Deny bits are applied before allows.
    pub async fn set_channel_override(
        &self,
        actor_id: Uuid,
        slug: &str,
        channel_id: Uuid,
        role_id: Uuid,
        allow: i64,
        deny: i64,
    ) -> Result<(), ChannelError> {
        validate_permissions(allow)?;
        validate_permissions(deny)?;
        if (allow | deny) & !CHANNEL_OVERRIDE_PERMISSIONS != 0 {
            return Err(ChannelError::InvalidInput(
                "channel overrides may only change channel-scoped permissions",
            ));
        }
        if allow & deny != 0 {
            return Err(ChannelError::InvalidInput(
                "a permission cannot be both allowed and denied",
            ));
        }
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_ROLES)
            .await?;
        self.require_role_authority(&mut *tx, community.id, actor_id, role_id)
            .await?;
        let valid = tx.fetch_optional_json(SqlStatement::new("SELECT jsonb_build_object('id', ch.id) FROM drift_channels ch JOIN drift_community_roles r ON r.community_id = ch.community_id WHERE ch.id = $1 AND r.id = $2 AND ch.community_id = $3 AND ch.archived = FALSE", vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(role_id), SqlValue::Uuid(community.id)])?).await?.is_some();
        if !valid {
            return Err(ChannelError::NotFound);
        }
        tx.execute(SqlStatement::new("INSERT INTO drift_channel_role_overrides (channel_id, role_id, allow_permissions, deny_permissions) VALUES ($1, $2, $3, $4) ON CONFLICT (channel_id, role_id) DO UPDATE SET allow_permissions = EXCLUDED.allow_permissions, deny_permissions = EXCLUDED.deny_permissions", vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(role_id), SqlValue::I64(allow), SqlValue::I64(deny)])?).await?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "channel.permissions.updated",
            json!({"channel_id": channel_id, "role_id": role_id, "allow": allow, "deny": deny}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Remove one channel role override, restoring inherited workspace permissions.
    pub async fn delete_channel_override(
        &self,
        actor_id: Uuid,
        slug: &str,
        channel_id: Uuid,
        role_id: Uuid,
    ) -> Result<(), ChannelError> {
        let mut tx = self.database.begin().await?;
        let community = community_by_slug(&mut *tx, slug, true).await?;
        require_active(&community)?;
        self.require_workspace_permission(&mut *tx, community.id, actor_id, MANAGE_ROLES)
            .await?;
        self.require_role_authority(&mut *tx, community.id, actor_id, role_id)
            .await?;
        let changed = tx.execute(SqlStatement::new("DELETE FROM drift_channel_role_overrides o USING drift_channels ch WHERE o.channel_id = ch.id AND ch.community_id = $1 AND o.channel_id = $2 AND o.role_id = $3", vec![SqlValue::Uuid(community.id), SqlValue::Uuid(channel_id), SqlValue::Uuid(role_id)])?).await?;
        if changed == 0 {
            return Err(ChannelError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "channel.permissions.reset",
            json!({"channel_id": channel_id, "role_id": role_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Evaluate an effective channel permission for a member, using inherited roles and overrides.
    pub async fn check_permission(
        &self,
        account_id: Uuid,
        channel_id: Uuid,
        permission: Permission,
    ) -> Result<bool, ChannelError> {
        let mut tx = self.database.begin().await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('community_id', ch.community_id, 'kind', ch.kind, 'base', COALESCE((SELECT bit_or(r.permissions) FROM drift_community_roles r LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $2 WHERE r.community_id = ch.community_id AND (r.is_default OR mr.account_id IS NOT NULL)), 0) | CASE WHEN cm.role = 'admin' THEN $3 ELSE 0 END, 'allow', COALESCE((SELECT bit_or(o.allow_permissions) FROM drift_channel_role_overrides o JOIN drift_community_roles r ON r.id = o.role_id LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $2 WHERE o.channel_id = ch.id AND r.community_id = ch.community_id AND (r.is_default OR mr.account_id IS NOT NULL)), 0), 'deny', COALESCE((SELECT bit_or(o.deny_permissions) FROM drift_channel_role_overrides o JOIN drift_community_roles r ON r.id = o.role_id LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $2 WHERE o.channel_id = ch.id AND r.community_id = ch.community_id AND (r.is_default OR mr.account_id IS NOT NULL)), 0), 'owner', c.owner_id = $2, 'member', cm.account_id IS NOT NULL, 'status', c.status, 'archived', ch.archived) FROM drift_channels ch JOIN drift_communities c ON c.id = ch.community_id LEFT JOIN drift_community_members cm ON cm.community_id = ch.community_id AND cm.account_id = $2 WHERE ch.id = $1",
            vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(account_id), SqlValue::I64(LEGACY_ADMIN_PERMISSIONS)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        if string_field(&row, "status")? != "active" || bool_field(&row, "archived")? {
            tx.rollback().await?;
            return Ok(false);
        }
        if bool_field(&row, "owner")? {
            tx.rollback().await?;
            return Ok(true);
        }
        if !bool_field(&row, "member")? {
            tx.rollback().await?;
            return Ok(false);
        }
        let base = i64_field(&row, "base")?;
        if base & ADMINISTRATOR != 0 {
            tx.rollback().await?;
            return Ok(true);
        }
        let effective =
            apply_permission_overrides(base, i64_field(&row, "allow")?, i64_field(&row, "deny")?);
        let kind = string_field(&row, "kind")?;
        tx.rollback().await?;
        Ok(effective_channel_permission(
            &kind,
            effective,
            permission,
            base & MANAGE_CHANNELS != 0,
        ))
    }

    async fn has_channel_permission(
        &self,
        tx: &mut dyn DatabaseTransaction,
        community_id: Uuid,
        channel_id: Uuid,
        account_id: Uuid,
        permission: i64,
    ) -> Result<bool, ChannelError> {
        let row = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('base', COALESCE((SELECT bit_or(r.permissions) FROM drift_community_roles r LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $3 WHERE r.community_id = $1 AND (r.is_default OR mr.account_id IS NOT NULL)), 0) | CASE WHEN cm.role = 'admin' THEN $4 ELSE 0 END, 'allow', COALESCE((SELECT bit_or(o.allow_permissions) FROM drift_channel_role_overrides o JOIN drift_community_roles r ON r.id = o.role_id LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $3 WHERE o.channel_id = $2 AND (r.is_default OR mr.account_id IS NOT NULL)), 0), 'deny', COALESCE((SELECT bit_or(o.deny_permissions) FROM drift_channel_role_overrides o JOIN drift_community_roles r ON r.id = o.role_id LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $3 WHERE o.channel_id = $2 AND (r.is_default OR mr.account_id IS NOT NULL)), 0), 'owner', c.owner_id = $3) FROM drift_communities c LEFT JOIN drift_community_members cm ON cm.community_id = c.id AND cm.account_id = $3 WHERE c.id = $1",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(channel_id), SqlValue::Uuid(account_id), SqlValue::I64(LEGACY_ADMIN_PERMISSIONS)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        if bool_field(&row, "owner")? {
            return Ok(true);
        }
        let base = i64_field(&row, "base")?;
        if base & ADMINISTRATOR != 0 {
            return Ok(true);
        }
        if permission == VIEW_CHANNEL && base & MANAGE_CHANNELS != 0 {
            return Ok(true);
        }
        let effective = (base & !i64_field(&row, "deny")?) | i64_field(&row, "allow")?;
        Ok(effective & permission == permission)
    }

    async fn role_authority(
        &self,
        tx: &mut dyn DatabaseTransaction,
        community_id: Uuid,
        actor_id: Uuid,
    ) -> Result<RoleAuthority, ChannelError> {
        let row = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('owner', c.owner_id = $2, 'max_position', COALESCE(max(r.position), -1), 'permissions', COALESCE(bit_or(r.permissions), 0) | CASE WHEN cm.role = 'admin' THEN $3 ELSE 0 END) FROM drift_communities c LEFT JOIN drift_community_members cm ON cm.community_id = c.id AND cm.account_id = $2 LEFT JOIN drift_community_roles r ON r.community_id = c.id AND (r.is_default OR EXISTS (SELECT 1 FROM drift_member_roles mr WHERE mr.community_id = c.id AND mr.account_id = $2 AND mr.role_id = r.id)) WHERE c.id = $1 GROUP BY c.owner_id, cm.role",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(actor_id), SqlValue::I64(LEGACY_ADMIN_PERMISSIONS)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        let mut permissions = i64_field(&row, "permissions")?;
        if permissions & ADMINISTRATOR != 0 {
            permissions = KNOWN_PERMISSIONS;
        }
        if !bool_field(&row, "owner")? && permissions & MANAGE_ROLES == 0 {
            return Err(ChannelError::Forbidden);
        }
        Ok(RoleAuthority {
            owner: bool_field(&row, "owner")?,
            max_position: i64_field(&row, "max_position")?.try_into().map_err(|_| {
                ChannelError::InvalidStoredData("role hierarchy position overflow".into())
            })?,
            permissions,
        })
    }

    async fn require_member_hierarchy(
        &self,
        tx: &mut dyn DatabaseTransaction,
        community_id: Uuid,
        actor_id: Uuid,
        target_id: Uuid,
    ) -> Result<(), ChannelError> {
        let authority = self.role_authority(tx, community_id, actor_id).await?;
        if authority.owner {
            return Ok(());
        }
        let target = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('max_position', COALESCE(max(r.position), 0)) FROM drift_community_members cm LEFT JOIN drift_community_roles r ON r.community_id = cm.community_id AND (r.is_default OR EXISTS (SELECT 1 FROM drift_member_roles mr WHERE mr.community_id = cm.community_id AND mr.account_id = cm.account_id AND mr.role_id = r.id)) WHERE cm.community_id = $1 AND cm.account_id = $2 GROUP BY cm.account_id",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(target_id)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        if i64_field(&target, "max_position")? >= i64::from(authority.max_position) {
            return Err(ChannelError::Forbidden);
        }
        Ok(())
    }

    async fn require_role_authority(
        &self,
        tx: &mut dyn DatabaseTransaction,
        community_id: Uuid,
        actor_id: Uuid,
        role_id: Uuid,
    ) -> Result<(), ChannelError> {
        let role = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('position', position, 'permissions', permissions, 'is_default', is_default) FROM drift_community_roles WHERE community_id = $1 AND id = $2",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(role_id)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        let authority = self.role_authority(tx, community_id, actor_id).await?;
        if bool_field(&role, "is_default")? {
            if !authority.owner && authority.max_position <= 0 {
                return Err(ChannelError::Forbidden);
            }
            return Ok(());
        }
        if !authority.owner
            && (i64_field(&role, "position")? >= i64::from(authority.max_position)
                || i64_field(&role, "permissions")? & !authority.permissions != 0
                || i64_field(&role, "permissions")? & ADMINISTRATOR != 0)
        {
            return Err(ChannelError::Forbidden);
        }
        Ok(())
    }

    async fn validate_role_grant(
        &self,
        tx: &mut dyn DatabaseTransaction,
        community_id: Uuid,
        actor_id: Uuid,
        position: i32,
        permissions: i64,
    ) -> Result<(), ChannelError> {
        let authority = self.role_authority(tx, community_id, actor_id).await?;
        if !authority.owner
            && (position >= authority.max_position
                || permissions & !authority.permissions != 0
                || permissions & ADMINISTRATOR != 0)
        {
            return Err(ChannelError::Forbidden);
        }
        Ok(())
    }

    async fn require_workspace_permission(
        &self,
        tx: &mut dyn DatabaseTransaction,
        community_id: Uuid,
        actor_id: Uuid,
        permission: i64,
    ) -> Result<(), ChannelError> {
        let row = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('owner', c.owner_id = $2, 'member', cm.account_id IS NOT NULL, 'base', COALESCE((SELECT bit_or(r.permissions) FROM drift_community_roles r LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $2 WHERE r.community_id = c.id AND (r.is_default OR mr.account_id IS NOT NULL)), 0) | CASE WHEN cm.role = 'admin' THEN $3 ELSE 0 END) FROM drift_communities c LEFT JOIN drift_community_members cm ON cm.community_id = c.id AND cm.account_id = $2 WHERE c.id = $1",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(actor_id), SqlValue::I64(LEGACY_ADMIN_PERMISSIONS)],
        )?).await?.ok_or(ChannelError::NotFound)?;
        if bool_field(&row, "owner")? {
            return Ok(());
        }
        if !bool_field(&row, "member")? {
            return Err(ChannelError::NotFound);
        }
        let base = i64_field(&row, "base")?;
        if base & ADMINISTRATOR != 0 || base & permission == permission {
            Ok(())
        } else {
            Err(ChannelError::Forbidden)
        }
    }
}

#[derive(Clone, Debug)]
struct RoleAuthority {
    owner: bool,
    max_position: i32,
    permissions: i64,
}

struct CommunityRow {
    id: Uuid,
    owner_id: Uuid,
    status: CommunityStatus,
}

async fn community_by_slug(
    tx: &mut dyn DatabaseTransaction,
    slug: &str,
    lock: bool,
) -> Result<CommunityRow, ChannelError> {
    let slug = validate_slug(slug)?;
    let suffix = if lock { " FOR UPDATE" } else { "" };
    let sql = format!(
        "SELECT jsonb_build_object('id', id, 'owner_id', owner_id, 'status', status) FROM drift_communities WHERE slug = $1 AND status <> 'deleted'{suffix}"
    );
    let row = tx
        .fetch_optional_json(SqlStatement::new(sql, vec![SqlValue::Text(slug)])?)
        .await?
        .ok_or(ChannelError::NotFound)?;
    Ok(CommunityRow {
        id: uuid_field(&row, "id")?,
        owner_id: uuid_field(&row, "owner_id")?,
        status: match string_field(&row, "status")?.as_str() {
            "active" => CommunityStatus::Active,
            "archived" => CommunityStatus::Archived,
            _ => {
                return Err(ChannelError::InvalidStoredData(
                    "unknown community status".into(),
                ));
            }
        },
    })
}

async fn require_member(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    account_id: Uuid,
) -> Result<(), ChannelError> {
    let member = tx.fetch_optional_json(SqlStatement::new("SELECT jsonb_build_object('account_id', account_id) FROM drift_community_members WHERE community_id = $1 AND account_id = $2", vec![SqlValue::Uuid(community_id), SqlValue::Uuid(account_id)])?).await?.is_some();
    if member {
        Ok(())
    } else {
        Err(ChannelError::NotFound)
    }
}

fn require_active(community: &CommunityRow) -> Result<(), ChannelError> {
    if community.status == CommunityStatus::Active {
        Ok(())
    } else {
        Err(ChannelError::Conflict)
    }
}

async fn ensure_capacity(
    tx: &mut dyn DatabaseTransaction,
    table: &'static str,
    community_id: Uuid,
    limit: i64,
) -> Result<(), ChannelError> {
    let active_filter = if table == "drift_channels" {
        " AND archived = FALSE"
    } else {
        ""
    };
    let sql = format!(
        "SELECT jsonb_build_object('count', count(*)) FROM {table} WHERE community_id = $1{active_filter}"
    );
    let row = tx
        .fetch_optional_json(SqlStatement::new(sql, vec![SqlValue::Uuid(community_id)])?)
        .await?
        .ok_or_else(|| {
            ChannelError::InvalidStoredData("resource count query returned no row".into())
        })?;
    if i64_field(&row, "count")? >= limit {
        return Err(ChannelError::Conflict);
    }
    Ok(())
}

async fn record_audit(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    actor_id: Uuid,
    action: &str,
    metadata: Value,
) -> Result<(), ChannelError> {
    tx.execute(SqlStatement::new("INSERT INTO drift_channel_audit_events (id, community_id, actor_id, action, metadata) VALUES ($1, $2, $3, $4, $5)", vec![SqlValue::Uuid(Uuid::new_v4()), SqlValue::Uuid(community_id), SqlValue::Uuid(actor_id), SqlValue::Text(action.to_owned()), SqlValue::Json(metadata)])?).await?;
    Ok(())
}

fn validate_name(value: &str) -> Result<String, ChannelError> {
    let value = value.trim();
    let length = value.chars().count();
    if !(2..=80).contains(&length) || value.chars().any(char::is_control) {
        return Err(ChannelError::InvalidInput(
            "name must contain 2-80 visible characters",
        ));
    }
    Ok(value.to_owned())
}

fn validate_channel_name(value: &str) -> Result<String, ChannelError> {
    let value = value.trim().to_ascii_lowercase();
    if !(2..=64).contains(&value.len())
        || !value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value.as_bytes()[value.len() - 1].is_ascii_alphanumeric()
    {
        return Err(ChannelError::InvalidInput(
            "channel name must be 2-64 lowercase letters, digits, hyphens, or underscores",
        ));
    }
    Ok(value)
}

fn validate_topic(value: &str) -> Result<String, ChannelError> {
    let value = value.trim();
    if value.chars().count() > 1024 || value.chars().any(char::is_control) {
        return Err(ChannelError::InvalidInput(
            "topic must be at most 1024 visible characters",
        ));
    }
    Ok(value.to_owned())
}

fn validate_color(value: Option<&str>) -> Result<Option<String>, ChannelError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let value = value.trim();
    if value.len() != 7
        || !value.starts_with('#')
        || !value[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(ChannelError::InvalidInput("role color must be #RRGGBB"));
    }
    Ok(Some(value.to_ascii_uppercase()))
}

fn effective_channel_permission(
    kind: &str,
    effective: i64,
    permission: Permission,
    manages_channels: bool,
) -> bool {
    if permission == Permission::ViewChannel && manages_channels {
        return true;
    }
    if effective & VIEW_CHANNEL == 0 && !manages_channels {
        return false;
    }
    match (kind, permission) {
        ("voice", Permission::SendMessages) => false,
        ("voice", Permission::Connect | Permission::Speak) => effective & permission.bit() != 0,
        ("text" | "announcement", Permission::Connect | Permission::Speak) => false,
        ("announcement", Permission::SendMessages) => {
            effective & SEND_MESSAGES != 0 && effective & MANAGE_MESSAGES != 0
        }
        (_, permission) => effective & permission.bit() == permission.bit(),
    }
}

fn apply_permission_overrides(base: i64, allow: i64, deny: i64) -> i64 {
    (base & !deny) | allow
}

fn validate_position(value: i32) -> Result<(), ChannelError> {
    if value < 0 {
        return Err(ChannelError::InvalidInput("position cannot be negative"));
    }
    Ok(())
}

fn validate_permissions(value: i64) -> Result<(), ChannelError> {
    if value < 0 || value & !KNOWN_PERMISSIONS != 0 {
        return Err(ChannelError::InvalidInput(
            "permission bitset contains unknown or negative bits",
        ));
    }
    Ok(())
}

fn validate_slug(value: &str) -> Result<String, ChannelError> {
    let value = value.trim();
    if !(3..=48).contains(&value.len())
        || !value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        || value.starts_with('-')
        || value.ends_with('-')
        || value.contains("--")
    {
        return Err(ChannelError::InvalidInput("workspace slug is invalid"));
    }
    Ok(value.to_owned())
}

fn map_conflict(error: DatabaseError) -> ChannelError {
    match error {
        DatabaseError::Driver(ref driver)
            if driver.to_string().contains("unique")
                || driver.to_string().contains("duplicate") =>
        {
            ChannelError::Conflict
        }
        other => ChannelError::Database(other),
    }
}

fn string_field(value: &Value, key: &str) -> Result<String, ChannelError> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .ok_or_else(|| ChannelError::InvalidStoredData(format!("missing string field {key}")))
}
fn uuid_field(value: &Value, key: &str) -> Result<Uuid, ChannelError> {
    value
        .get(key)
        .and_then(Value::as_str)
        .and_then(|v| Uuid::parse_str(v).ok())
        .ok_or_else(|| ChannelError::InvalidStoredData(format!("missing UUID field {key}")))
}
fn i64_field(value: &Value, key: &str) -> Result<i64, ChannelError> {
    value
        .get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| ChannelError::InvalidStoredData(format!("missing integer field {key}")))
}
fn bool_field(value: &Value, key: &str) -> Result<bool, ChannelError> {
    value
        .get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| ChannelError::InvalidStoredData(format!("missing boolean field {key}")))
}
fn optional_uuid(value: &Value, key: &str) -> Result<Option<Uuid>, ChannelError> {
    match value.get(key) {
        Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Uuid::parse_str(value)
            .map(Some)
            .map_err(|_| ChannelError::InvalidStoredData(format!("invalid UUID field {key}"))),
        _ => Err(ChannelError::InvalidStoredData(format!(
            "missing optional UUID field {key}"
        ))),
    }
}
fn parse_category(value: Value) -> Result<ChannelCategory, ChannelError> {
    Ok(ChannelCategory {
        id: uuid_field(&value, "id")?,
        community_id: uuid_field(&value, "community_id")?,
        name: string_field(&value, "name")?,
        position: i64_field(&value, "position")?
            .try_into()
            .map_err(|_| ChannelError::InvalidStoredData("category position overflow".into()))?,
        created_at: string_field(&value, "created_at")?,
    })
}
fn parse_channel(value: Value) -> Result<Channel, ChannelError> {
    let kind = match string_field(&value, "kind")?.as_str() {
        "text" => ChannelKind::Text,
        "announcement" => ChannelKind::Announcement,
        "voice" => ChannelKind::Voice,
        _ => {
            return Err(ChannelError::InvalidStoredData(
                "unknown channel kind".into(),
            ));
        }
    };
    Ok(Channel {
        id: uuid_field(&value, "id")?,
        community_id: uuid_field(&value, "community_id")?,
        category_id: optional_uuid(&value, "category_id")?,
        name: string_field(&value, "name")?,
        topic: string_field(&value, "topic")?,
        kind,
        position: i64_field(&value, "position")?
            .try_into()
            .map_err(|_| ChannelError::InvalidStoredData("channel position overflow".into()))?,
        archived: bool_field(&value, "archived")?,
        can_view: false,
        can_send: false,
        can_connect: false,
        can_speak: false,
        created_at: string_field(&value, "created_at")?,
        updated_at: string_field(&value, "updated_at")?,
    })
}
fn parse_role(value: Value) -> Result<CommunityRole, ChannelError> {
    Ok(CommunityRole {
        id: uuid_field(&value, "id")?,
        community_id: uuid_field(&value, "community_id")?,
        name: string_field(&value, "name")?,
        color: match value.get("color") {
            Some(Value::Null) => None,
            Some(Value::String(v)) => Some(v.clone()),
            _ => return Err(ChannelError::InvalidStoredData("invalid role color".into())),
        },
        position: i64_field(&value, "position")?
            .try_into()
            .map_err(|_| ChannelError::InvalidStoredData("role position overflow".into()))?,
        permissions: i64_field(&value, "permissions")?,
        is_default: bool_field(&value, "is_default")?,
        created_at: string_field(&value, "created_at")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_overrides_apply_deny_then_explicit_allow() {
        let inherited = VIEW_CHANNEL | SEND_MESSAGES;
        assert_eq!(
            apply_permission_overrides(inherited, 0, VIEW_CHANNEL),
            SEND_MESSAGES
        );
        assert_eq!(
            apply_permission_overrides(inherited, VIEW_CHANNEL, VIEW_CHANNEL),
            inherited
        );
    }

    #[test]
    fn channel_kind_limits_message_and_voice_capabilities() {
        let inherited = VIEW_CHANNEL | SEND_MESSAGES | CONNECT | SPEAK;
        assert!(!effective_channel_permission(
            "voice",
            inherited,
            Permission::SendMessages,
            false
        ));
        assert!(!effective_channel_permission(
            "text",
            inherited,
            Permission::Connect,
            false
        ));
        assert!(effective_channel_permission(
            "voice",
            inherited,
            Permission::Connect,
            false
        ));
        assert!(!effective_channel_permission(
            "announcement",
            inherited,
            Permission::SendMessages,
            false
        ));
        assert!(effective_channel_permission(
            "announcement",
            inherited | MANAGE_MESSAGES,
            Permission::SendMessages,
            false
        ));
        assert!(effective_channel_permission(
            "text",
            inherited,
            Permission::ViewChannel,
            true
        ));
    }

    #[test]
    fn channel_override_permissions_exclude_workspace_authority() {
        assert!(validate_permissions(VIEW_CHANNEL | SEND_MESSAGES).is_ok());
        assert!(matches!(validate_permissions(ADMINISTRATOR), Ok(())));
        assert_ne!(
            (MANAGE_ROLES | VIEW_CHANNEL) & !CHANNEL_OVERRIDE_PERMISSIONS,
            0
        );
        assert_eq!(
            (SEND_MESSAGES | VIEW_CHANNEL) & !CHANNEL_OVERRIDE_PERMISSIONS,
            0
        );
    }

    #[test]
    fn rejects_unknown_permission_bits_and_negative_positions() {
        assert!(matches!(
            validate_permissions(1 << 20),
            Err(ChannelError::InvalidInput(_))
        ));
        assert!(matches!(
            validate_permissions(-1),
            Err(ChannelError::InvalidInput(_))
        ));
        assert!(matches!(
            validate_position(-1),
            Err(ChannelError::InvalidInput(_))
        ));
        assert!(validate_position(0).is_ok());
    }

    #[test]
    fn validates_channel_names_and_role_colors() {
        assert_eq!(
            validate_channel_name("general").ok().as_deref(),
            Some("general")
        );
        assert!(validate_channel_name("General Room").is_err());
        assert!(validate_channel_name("_general").is_err());
        assert!(validate_channel_name("general_").is_err());
        assert_eq!(
            validate_color(Some("#a1B2c3")).ok().flatten().as_deref(),
            Some("#A1B2C3")
        );
        assert!(validate_color(Some("red")).is_err());
    }

    #[test]
    fn administrator_is_a_distinct_high_bit() {
        assert_eq!(ADMINISTRATOR & KNOWN_PERMISSIONS, ADMINISTRATOR);
        assert_eq!(ADMINISTRATOR & LEGACY_ADMIN_PERMISSIONS, 0);
    }
    #[tokio::test]
    #[ignore = "requires PostgreSQL; CI runs this against its PostgreSQL service"]
    async fn channel_roles_and_permission_inheritance_are_persisted()
    -> Result<(), Box<dyn std::error::Error>> {
        let database_url = std::env::var("DRIFT_TEST_DATABASE_URL")?;
        let database = Arc::new(crate::persistence::PgDatabase::connect(&database_url).await?);
        let identity = crate::identity::IdentityService::new(database.clone());
        let communities = crate::communities::CommunityService::new(database.clone());
        let profiles = crate::profiles::ProfileService::new(database.clone());
        let channels = ChannelService::new(database.clone());

        let owner = identity
            .register(
                &format!("phase06-owner-{}@example.test", Uuid::new_v4()),
                "Channel Owner",
                "owner-password-long-enough",
            )
            .await?;
        let member = identity
            .register(
                &format!("phase06-member-{}@example.test", Uuid::new_v4()),
                "Channel Member",
                "member-password-long-enough",
            )
            .await?;
        let owner_id = owner.account.id;
        let member_id = member.account.id;
        let member_username = profiles.my_profile(member_id).await?.username;
        let slug = format!("phase06-{}", Uuid::new_v4().simple());

        let community = communities
            .create(
                owner_id,
                "Phase Six Workspace",
                &slug,
                "Channel and permission integration fixture",
                crate::communities::CommunityVisibility::Public,
            )
            .await?;
        communities.join(member_id, &slug).await?;

        let category = channels
            .create_category(owner_id, &slug, "Discussion", 0)
            .await?;
        let general = channels
            .create_channel(
                owner_id,
                &slug,
                CreateChannelInput {
                    name: "general".into(),
                    topic: "Public discussion".into(),
                    kind: ChannelKind::Text,
                    category_id: Some(category.id),
                    position: 0,
                },
            )
            .await?;
        let private_room = channels
            .create_channel(
                owner_id,
                &slug,
                CreateChannelInput {
                    name: "private-room".into(),
                    topic: "Staff only".into(),
                    kind: ChannelKind::Text,
                    category_id: Some(category.id),
                    position: 1,
                },
            )
            .await?;

        let roles = channels.list_roles(owner_id, &slug).await?;
        let everyone = roles
            .iter()
            .find(|role| role.is_default)
            .ok_or_else(|| std::io::Error::other("missing @everyone role"))?;
        let everyone_id = everyone.id;
        let staff = channels
            .create_role(
                owner_id,
                &slug,
                "Staff",
                None,
                20,
                VIEW_CHANNEL | SEND_MESSAGES,
            )
            .await?;
        let moderators = channels
            .create_role(
                owner_id,
                &slug,
                "Moderators",
                None,
                50,
                VIEW_CHANNEL | SEND_MESSAGES | MANAGE_ROLES,
            )
            .await?;

        channels
            .set_channel_override(
                owner_id,
                &slug,
                private_room.id,
                everyone_id,
                0,
                VIEW_CHANNEL,
            )
            .await?;
        channels
            .set_channel_override(
                owner_id,
                &slug,
                private_room.id,
                staff.id,
                VIEW_CHANNEL | SEND_MESSAGES,
                0,
            )
            .await?;

        assert!(
            !channels
                .check_permission(member_id, private_room.id, Permission::ViewChannel)
                .await?
        );
        let (visible_categories, visible_channels) =
            channels.list_channels(member_id, &slug).await?;
        assert_eq!(visible_categories.len(), 1);
        assert_eq!(visible_channels.len(), 1);
        assert_eq!(visible_channels[0].id, general.id);

        channels
            .assign_role(owner_id, &slug, &member_username, staff.id)
            .await?;
        channels
            .assign_role(owner_id, &slug, &member_username, moderators.id)
            .await?;
        assert!(
            channels
                .check_permission(member_id, private_room.id, Permission::ViewChannel)
                .await?
        );
        assert!(
            channels
                .check_permission(member_id, private_room.id, Permission::SendMessages)
                .await?
        );
        assert!(matches!(
            channels
                .get_channel(member_id, "different-workspace", private_room.id)
                .await,
            Err(ChannelError::NotFound)
        ));
        let (_, visible_channels) = channels.list_channels(member_id, &slug).await?;
        assert_eq!(visible_channels.len(), 2);

        let helper = channels
            .create_role(member_id, &slug, "Helper", None, 10, VIEW_CHANNEL)
            .await?;
        assert_eq!(helper.name, "Helper");
        assert!(matches!(
            channels
                .create_role(member_id, &slug, "Escalated", None, 10, MANAGE_COMMUNITY)
                .await,
            Err(ChannelError::Forbidden)
        ));
        assert!(matches!(
            channels
                .create_role(member_id, &slug, "Superuser", None, 10, ADMINISTRATOR)
                .await,
            Err(ChannelError::Forbidden)
        ));
        assert!(matches!(
            channels.delete_role(member_id, &slug, moderators.id).await,
            Err(ChannelError::Forbidden)
        ));

        channels
            .archive_channel(owner_id, &slug, private_room.id)
            .await?;
        assert!(matches!(
            channels
                .get_channel(member_id, &slug, private_room.id)
                .await,
            Err(ChannelError::NotFound)
        ));
        channels
            .restore_channel(owner_id, &slug, private_room.id)
            .await?;
        assert!(
            channels
                .get_channel(member_id, &slug, private_room.id)
                .await?
                .can_view
        );

        let mut cleanup = database.begin().await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_channel_audit_events WHERE community_id = $1",
                vec![SqlValue::Uuid(community.id)],
            )?)
            .await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_communities WHERE id = $1",
                vec![SqlValue::Uuid(community.id)],
            )?)
            .await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_accounts WHERE id IN ($1, $2)",
                vec![SqlValue::Uuid(owner_id), SqlValue::Uuid(member_id)],
            )?)
            .await?;
        cleanup.commit().await?;
        Ok(())
    }
}
