//! Communities and workspaces: ownership, membership, invitations, discovery, and lifecycle.
//!
//! Community visibility and membership are enforced in this service, never by
//! client-side filtering. Every state transition and its audit record share one
//! PostgreSQL transaction. Channels and fine-grained permission inheritance are
//! intentionally owned by Phase 06.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;
use uuid::Uuid;

use crate::persistence::{Database, DatabaseError, DatabaseTransaction, SqlStatement, SqlValue};

/// Maximum community name length in Unicode scalar values.
pub const COMMUNITY_NAME_MAX: usize = 80;
/// Maximum community description length in Unicode scalar values.
pub const COMMUNITY_DESCRIPTION_MAX: usize = 2_000;
/// Default invitation lifetime.
pub const INVITATION_TTL_DAYS: i64 = 7;

/// Community visibility policy.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CommunityVisibility {
    /// Anyone can discover the community and join it.
    Public,
    /// Only members can discover or view the community; membership is invitation-only.
    Private,
}

impl CommunityVisibility {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Public => "public",
            Self::Private => "private",
        }
    }
}

/// Community lifecycle state.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CommunityStatus {
    /// Community is active and accepts its normal workflows.
    Active,
    /// Community is archived and read-only; its owner may restore or delete it.
    Archived,
    /// Community is soft-deleted and no longer visible to members or discovery.
    Deleted,
}

/// A community/workspace visible to the requesting account.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Community {
    /// Stable community identifier.
    pub id: Uuid,
    /// Globally unique URL-safe community handle.
    pub slug: String,
    /// User-visible community name.
    pub name: String,
    /// Community description.
    pub description: String,
    /// Discovery and join policy.
    pub visibility: CommunityVisibility,
    /// Current owner account identifier.
    pub owner_id: Uuid,
    /// Current lifecycle state.
    pub status: CommunityStatus,
    /// Number of active members.
    pub member_count: i64,
    /// Creation timestamp.
    pub created_at: String,
    /// Last settings/lifecycle update timestamp.
    pub updated_at: String,
}

/// An active community member.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct CommunityMember {
    /// Stable account identifier.
    pub account_id: Uuid,
    /// Public username.
    pub username: String,
    /// Public display name.
    pub display_name: String,
    /// Community-scoped role: owner, admin, or member.
    pub role: String,
    /// Membership creation timestamp.
    pub joined_at: String,
}

/// Invitation state returned to the invitee.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct CommunityInvitation {
    /// Invitation identifier.
    pub id: Uuid,
    /// Community identifier.
    pub community_id: Uuid,
    /// Community handle.
    pub community_slug: String,
    /// Community name.
    pub community_name: String,
    /// Username of the inviting member.
    pub inviter_username: String,
    /// Username of the invited account.
    pub invitee_username: String,
    /// pending, accepted, declined, revoked, or expired.
    pub status: String,
    /// Invitation expiry timestamp.
    pub expires_at: String,
    /// Invitation creation timestamp.
    pub created_at: String,
}

/// Errors from community/workspace operations.
#[derive(Debug, Error)]
pub enum CommunityError {
    /// Input did not satisfy the community contract.
    #[error("invalid community input: {0}")]
    InvalidInput(&'static str),
    /// Community, membership, or invitation is unavailable to this caller.
    #[error("community resource was not found")]
    NotFound,
    /// The caller is authenticated but lacks the required community authority.
    #[error("community operation is not permitted")]
    Forbidden,
    /// A unique constraint or state transition prevents the requested operation.
    #[error("community state conflicts with the requested operation")]
    Conflict,
    /// PostgreSQL or the persistence adapter failed.
    #[error(transparent)]
    Database(#[from] DatabaseError),
    /// A stored row violated the service's typed response contract.
    #[error("stored community data is invalid: {0}")]
    InvalidStoredData(String),
}

/// Database-backed community/workspace application service.
pub struct CommunityService {
    database: Arc<dyn Database>,
}

impl CommunityService {
    /// Construct the service over DRIFT's shared PostgreSQL abstraction.
    #[must_use]
    pub fn new(database: Arc<dyn Database>) -> Self {
        Self { database }
    }

    /// Create a public or private community and establish its owner membership.
    pub async fn create(
        &self,
        owner_id: Uuid,
        name: &str,
        slug: &str,
        description: &str,
        visibility: CommunityVisibility,
    ) -> Result<Community, CommunityError> {
        let name = validate_name(name)?;
        let slug = validate_slug(slug)?;
        let description = validate_description(description)?;
        let mut tx = self.database.begin().await?;
        let account = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', id) FROM drift_accounts WHERE id = $1 AND status = 'active' FOR UPDATE",
            vec![SqlValue::Uuid(owner_id)],
        )?).await?;
        if account.is_none() {
            return Err(CommunityError::NotFound);
        }
        let created = tx
            .fetch_optional_json(SqlStatement::new(
                "INSERT INTO drift_communities (id, slug, name, description, visibility, owner_id) \
             VALUES ($1, $2, $3, $4, $5, $6) \
             RETURNING jsonb_build_object('id', id)",
                vec![
                    SqlValue::Uuid(Uuid::new_v4()),
                    SqlValue::Text(slug.clone()),
                    SqlValue::Text(name),
                    SqlValue::Text(description),
                    SqlValue::Text(visibility.as_str().to_owned()),
                    SqlValue::Uuid(owner_id),
                ],
            )?)
            .await
            .map_err(map_conflict)?;
        let community_id = created
            .as_ref()
            .and_then(|v| uuid_field(v, "id"))
            .ok_or_else(|| {
                CommunityError::InvalidStoredData("created community has no id".to_owned())
            })?;
        tx.execute(SqlStatement::new(
            "INSERT INTO drift_community_members (community_id, account_id, role) VALUES ($1, $2, 'owner')",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(owner_id)],
        )?).await?;
        record_audit(
            &mut *tx,
            community_id,
            owner_id,
            "community.created",
            json!({"slug": slug}),
        )
        .await?;
        let community = fetch_community(&mut *tx, &slug, true).await?;
        tx.commit().await?;
        Ok(community)
    }

    /// Read a community subject to public/private visibility and lifecycle state.
    pub async fn get(&self, account_id: Uuid, slug: &str) -> Result<Community, CommunityError> {
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let community = fetch_community(&mut *tx, &slug, false).await?;
        let visible = if community.visibility == CommunityVisibility::Public {
            true
        } else {
            is_member(&mut *tx, community.id, account_id).await?
        };
        tx.rollback().await?;
        if !visible {
            return Err(CommunityError::NotFound);
        }
        Ok(community)
    }

    /// Discover active public communities, with bounded search and offset pagination.
    pub async fn discover(
        &self,
        query: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Community>, CommunityError> {
        if !(1..=50).contains(&limit) || !(0..=100_000).contains(&offset) {
            return Err(CommunityError::InvalidInput(
                "discovery limit must be 1-50 and offset must be 0-100000",
            ));
        }
        let query = query.unwrap_or_default().trim();
        if query.chars().count() > 80 || query.chars().any(char::is_control) {
            return Err(CommunityError::InvalidInput(
                "discovery query must be at most 80 visible characters",
            ));
        }
        let mut tx = self.database.begin().await?;
        let values = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object( \
                'id', c.id, 'slug', c.slug, 'name', c.name, 'description', c.description, \
                'visibility', c.visibility, 'owner_id', c.owner_id, 'status', c.status, \
                'member_count', (SELECT count(*) FROM drift_community_members m WHERE m.community_id = c.id), \
                'created_at', c.created_at::TEXT, 'updated_at', c.updated_at::TEXT) \
             FROM drift_communities c \
             WHERE c.visibility = 'public' AND c.status = 'active' \
               AND ($1 = '' OR c.name ILIKE '%' || $1 || '%' OR c.slug ILIKE '%' || $1 || '%' OR c.description ILIKE '%' || $1 || '%') \
             ORDER BY (SELECT count(*) FROM drift_community_members m WHERE m.community_id = c.id) DESC, c.created_at DESC, c.id \
             LIMIT $2 OFFSET $3",
            vec![SqlValue::Text(query.to_owned()), SqlValue::I64(limit), SqlValue::I64(offset)],
        )?).await?;
        tx.rollback().await?;
        parse_list(values)
    }

    /// List the caller's active community memberships.
    pub async fn my_communities(&self, account_id: Uuid) -> Result<Vec<Community>, CommunityError> {
        let mut tx = self.database.begin().await?;
        let values = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object( \
                'id', c.id, 'slug', c.slug, 'name', c.name, 'description', c.description, \
                'visibility', c.visibility, 'owner_id', c.owner_id, 'status', c.status, \
                'member_count', (SELECT count(*) FROM drift_community_members all_members WHERE all_members.community_id = c.id), \
                'created_at', c.created_at::TEXT, 'updated_at', c.updated_at::TEXT) \
             FROM drift_communities c JOIN drift_community_members mine ON mine.community_id = c.id \
             WHERE mine.account_id = $1 AND c.status IN ('active', 'archived') \
             ORDER BY c.updated_at DESC, c.id",
            vec![SqlValue::Uuid(account_id)],
        )?).await?;
        tx.rollback().await?;
        parse_list(values)
    }

    /// Update community name, description, and visibility as an owner or administrator.
    pub async fn update_settings(
        &self,
        actor_id: Uuid,
        slug: &str,
        name: &str,
        description: &str,
        visibility: CommunityVisibility,
    ) -> Result<Community, CommunityError> {
        let slug = validate_slug(slug)?;
        let name = validate_name(name)?;
        let description = validate_description(description)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        require_manager(&mut *tx, community.id, actor_id).await?;
        if community.status != CommunityStatus::Active {
            return Err(CommunityError::Conflict);
        }
        tx.execute(SqlStatement::new(
            "UPDATE drift_communities SET name = $2, description = $3, visibility = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
            vec![
                SqlValue::Uuid(community.id),
                SqlValue::Text(name),
                SqlValue::Text(description),
                SqlValue::Text(visibility.as_str().to_owned()),
            ],
        )?).await?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "community.settings.updated",
            json!({"visibility": visibility.as_str()}),
        )
        .await?;
        let updated = fetch_community(&mut *tx, &slug, true).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Join an active public community. Private communities require an invitation.
    pub async fn join(&self, account_id: Uuid, slug: &str) -> Result<Community, CommunityError> {
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        if community.status != CommunityStatus::Active
            || community.visibility != CommunityVisibility::Public
        {
            return Err(CommunityError::NotFound);
        }
        if is_member(&mut *tx, community.id, account_id).await? {
            return Err(CommunityError::Conflict);
        }
        let inserted = tx
            .execute(SqlStatement::new(
                "INSERT INTO drift_community_members (community_id, account_id, role) \
                 SELECT $1, a.id, 'member' FROM drift_accounts a WHERE a.id = $2 AND a.status = 'active'",
                vec![SqlValue::Uuid(community.id), SqlValue::Uuid(account_id)],
            )?)
            .await
            .map_err(map_conflict)?;
        if inserted != 1 {
            return Err(CommunityError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            account_id,
            "community.member.joined",
            json!({"source": "public_join"}),
        )
        .await?;
        let updated = fetch_community(&mut *tx, &slug, true).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Leave a community. The owner must transfer ownership or archive/delete it first.
    pub async fn leave(&self, account_id: Uuid, slug: &str) -> Result<(), CommunityError> {
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        let role = member_role(&mut *tx, community.id, account_id).await?;
        if role == "owner" {
            return Err(CommunityError::Conflict);
        }
        let affected = tx
            .execute(SqlStatement::new(
                "DELETE FROM drift_community_members WHERE community_id = $1 AND account_id = $2",
                vec![SqlValue::Uuid(community.id), SqlValue::Uuid(account_id)],
            )?)
            .await?;
        if affected == 0 {
            return Err(CommunityError::NotFound);
        }
        record_audit(
            &mut *tx,
            community.id,
            account_id,
            "community.member.left",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Return the active member list to a member, or to anyone for a public community.
    pub async fn members(
        &self,
        account_id: Uuid,
        slug: &str,
    ) -> Result<Vec<CommunityMember>, CommunityError> {
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let community = fetch_community(&mut *tx, &slug, false).await?;
        if community.visibility == CommunityVisibility::Private
            && !is_member(&mut *tx, community.id, account_id).await?
        {
            return Err(CommunityError::NotFound);
        }
        let values = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('account_id', a.id, 'username', p.username, 'display_name', a.display_name, \
                'role', m.role, 'joined_at', m.joined_at::TEXT) \
             FROM drift_community_members m \
             JOIN drift_accounts a ON a.id = m.account_id AND a.status = 'active' \
             JOIN drift_user_profiles p ON p.account_id = a.id \
             WHERE m.community_id = $1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.joined_at, a.id",
            vec![SqlValue::Uuid(community.id)],
        )?).await?;
        tx.rollback().await?;
        parse_list(values)
    }

    /// Invite an existing user by username. Only owners and administrators may invite.
    pub async fn invite(
        &self,
        actor_id: Uuid,
        slug: &str,
        username: &str,
    ) -> Result<CommunityInvitation, CommunityError> {
        let slug = validate_slug(slug)?;
        let username = validate_username_lookup(username)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        if community.status != CommunityStatus::Active {
            return Err(CommunityError::Conflict);
        }
        require_manager(&mut *tx, community.id, actor_id).await?;
        let target = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('id', a.id) FROM drift_user_profiles p \
             JOIN drift_accounts a ON a.id = p.account_id \
             WHERE p.username = $1 AND a.status = 'active' FOR UPDATE OF a",
                vec![SqlValue::Text(username)],
            )?)
            .await?
            .ok_or(CommunityError::NotFound)?;
        let target_id = uuid_field(&target, "id").ok_or_else(|| {
            CommunityError::InvalidStoredData("invite target id is invalid".to_owned())
        })?;
        if target_id == actor_id || is_member(&mut *tx, community.id, target_id).await? {
            return Err(CommunityError::Conflict);
        }
        let blocked = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('blocked', TRUE) FROM drift_user_blocks \
             WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1) LIMIT 1",
            vec![SqlValue::Uuid(actor_id), SqlValue::Uuid(target_id)],
        )?).await?;
        if blocked.is_some() {
            return Err(CommunityError::NotFound);
        }
        expire_pending_invitations(&mut *tx, community.id, actor_id, Some(target_id)).await?;
        let id = Uuid::new_v4();
        tx.execute(SqlStatement::new(
            "INSERT INTO drift_community_invitations (id, community_id, inviter_id, invitee_id, status, expires_at) \
             VALUES ($1, $2, $3, $4, 'pending', CURRENT_TIMESTAMP + make_interval(days => $5::int))",
            vec![
                SqlValue::Uuid(id), SqlValue::Uuid(community.id), SqlValue::Uuid(actor_id),
                SqlValue::Uuid(target_id), SqlValue::I64(INVITATION_TTL_DAYS),
            ],
        )?).await.map_err(map_conflict)?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "community.invitation.created",
            json!({"invitee_id": target_id}),
        )
        .await?;
        let invitation = fetch_invitation(&mut *tx, id).await?;
        tx.commit().await?;
        Ok(invitation)
    }

    /// List unexpired pending invitations addressed to the caller.
    pub async fn invitations(
        &self,
        account_id: Uuid,
    ) -> Result<Vec<CommunityInvitation>, CommunityError> {
        let mut tx = self.database.begin().await?;
        let values = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', i.id, 'community_id', c.id, 'community_slug', c.slug, \
                'community_name', c.name, 'inviter_username', inviter.username, 'invitee_username', invitee.username, \
                'status', i.status, 'expires_at', i.expires_at::TEXT, 'created_at', i.created_at::TEXT) \
             FROM drift_community_invitations i \
             JOIN drift_communities c ON c.id = i.community_id \
             JOIN drift_user_profiles inviter ON inviter.account_id = i.inviter_id \
             JOIN drift_user_profiles invitee ON invitee.account_id = i.invitee_id \
             WHERE i.invitee_id = $1 AND i.status = 'pending' AND i.expires_at > CURRENT_TIMESTAMP \
               AND c.status = 'active' ORDER BY i.created_at DESC, i.id",
            vec![SqlValue::Uuid(account_id)],
        )?).await?;
        tx.rollback().await?;
        parse_list(values)
    }

    /// Accept or decline an invitation belonging to the caller.
    pub async fn respond_invitation(
        &self,
        account_id: Uuid,
        invitation_id: Uuid,
        accept: bool,
    ) -> Result<(), CommunityError> {
        let mut tx = self.database.begin().await?;
        let reference = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('community_id', community_id) FROM drift_community_invitations WHERE id = $1 AND invitee_id = $2",
            vec![SqlValue::Uuid(invitation_id), SqlValue::Uuid(account_id)],
        )?).await?.ok_or(CommunityError::NotFound)?;
        let community_id = uuid_field(&reference, "community_id").ok_or_else(|| {
            CommunityError::InvalidStoredData("invitation community id is invalid".to_owned())
        })?;
        let community_lock = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('status', status) FROM drift_communities WHERE id = $1 FOR UPDATE",
            vec![SqlValue::Uuid(community_id)],
        )?).await?.ok_or(CommunityError::NotFound)?;
        let invitation = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('status', status, 'expires', expires_at > CURRENT_TIMESTAMP, 'inviter_id', inviter_id) \
             FROM drift_community_invitations WHERE id = $1 AND invitee_id = $2 FOR UPDATE",
            vec![SqlValue::Uuid(invitation_id), SqlValue::Uuid(account_id)],
        )?).await?.ok_or(CommunityError::NotFound)?;
        if invitation.get("status").and_then(Value::as_str) != Some("pending") {
            return Err(CommunityError::Conflict);
        }
        if invitation.get("expires").and_then(Value::as_bool) != Some(true) {
            tx.execute(SqlStatement::new(
                "UPDATE drift_community_invitations SET status = 'expired', responded_at = CURRENT_TIMESTAMP WHERE id = $1",
                vec![SqlValue::Uuid(invitation_id)],
            )?).await?;
            record_audit(
                &mut *tx,
                community_id,
                account_id,
                "community.invitation.expired",
                json!({"invitation_id": invitation_id}),
            )
            .await?;
            tx.commit().await?;
            return Err(CommunityError::Conflict);
        }
        if community_lock.get("status").and_then(Value::as_str) != Some("active") {
            return Err(CommunityError::Conflict);
        }
        if accept {
            let inviter_id = uuid_field(&invitation, "inviter_id").ok_or_else(|| {
                CommunityError::InvalidStoredData("inviter id is invalid".to_owned())
            })?;
            let blocked = tx.fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('blocked', TRUE) FROM drift_user_blocks \
                 WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1) LIMIT 1",
                vec![SqlValue::Uuid(inviter_id), SqlValue::Uuid(account_id)],
            )?).await?;
            if blocked.is_some() {
                tx.execute(SqlStatement::new(
                    "UPDATE drift_community_invitations SET status = 'revoked', responded_at = CURRENT_TIMESTAMP WHERE id = $1",
                    vec![SqlValue::Uuid(invitation_id)],
                )?).await?;
                record_audit(
                    &mut *tx,
                    community_id,
                    account_id,
                    "community.invitation.revoked",
                    json!({"invitation_id": invitation_id}),
                )
                .await?;
                tx.commit().await?;
                return Err(CommunityError::Conflict);
            }
            let inserted = tx
                .execute(SqlStatement::new(
                    "INSERT INTO drift_community_members (community_id, account_id, role) \
                     SELECT $1, a.id, 'member' FROM drift_accounts a WHERE a.id = $2 AND a.status = 'active'",
                    vec![SqlValue::Uuid(community_id), SqlValue::Uuid(account_id)],
                )?)
                .await
                .map_err(map_conflict)?;
            if inserted != 1 {
                return Err(CommunityError::NotFound);
            }
        }
        let status = if accept { "accepted" } else { "declined" };
        tx.execute(SqlStatement::new(
            "UPDATE drift_community_invitations SET status = $2, responded_at = CURRENT_TIMESTAMP WHERE id = $1",
            vec![SqlValue::Uuid(invitation_id), SqlValue::Text(status.to_owned())],
        )?).await?;
        record_audit(
            &mut *tx,
            community_id,
            account_id,
            if accept {
                "community.invitation.accepted"
            } else {
                "community.invitation.declined"
            },
            json!({"invitation_id": invitation_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Transfer ownership to an existing active member. The prior owner becomes an admin.
    pub async fn transfer_ownership(
        &self,
        actor_id: Uuid,
        slug: &str,
        new_owner_username: &str,
    ) -> Result<Community, CommunityError> {
        let slug = validate_slug(slug)?;
        let new_owner_username = validate_username_lookup(new_owner_username)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        if community.owner_id != actor_id || community.status != CommunityStatus::Active {
            return Err(CommunityError::Forbidden);
        }
        let target = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('account_id', m.account_id) FROM drift_community_members m \
             JOIN drift_user_profiles p ON p.account_id = m.account_id \
             JOIN drift_accounts a ON a.id = m.account_id AND a.status = 'active' \
             WHERE m.community_id = $1 AND p.username = $2 AND m.role <> 'owner' FOR UPDATE OF m",
            vec![SqlValue::Uuid(community.id), SqlValue::Text(new_owner_username)],
        )?).await?.ok_or(CommunityError::NotFound)?;
        let new_owner_id = uuid_field(&target, "account_id").ok_or_else(|| {
            CommunityError::InvalidStoredData("new owner id is invalid".to_owned())
        })?;
        tx.execute(SqlStatement::new(
            "UPDATE drift_community_members SET role = 'admin' WHERE community_id = $1 AND account_id = $2",
            vec![SqlValue::Uuid(community.id), SqlValue::Uuid(actor_id)],
        )?).await?;
        tx.execute(SqlStatement::new(
            "UPDATE drift_community_members SET role = 'owner' WHERE community_id = $1 AND account_id = $2",
            vec![SqlValue::Uuid(community.id), SqlValue::Uuid(new_owner_id)],
        )?).await?;
        tx.execute(SqlStatement::new(
            "UPDATE drift_communities SET owner_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
            vec![SqlValue::Uuid(community.id), SqlValue::Uuid(new_owner_id)],
        )?).await?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "community.ownership.transferred",
            json!({"new_owner_id": new_owner_id}),
        )
        .await?;
        let updated = fetch_community(&mut *tx, &slug, true).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Remove a member. Administrators may remove members; only the owner may remove admins.
    pub async fn remove_member(
        &self,
        actor_id: Uuid,
        slug: &str,
        username: &str,
    ) -> Result<(), CommunityError> {
        let slug = validate_slug(slug)?;
        let username = validate_username_lookup(username)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        let actor_role = member_role(&mut *tx, community.id, actor_id).await?;
        let target = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('account_id', m.account_id, 'role', m.role) FROM drift_community_members m \
             JOIN drift_user_profiles p ON p.account_id = m.account_id WHERE m.community_id = $1 AND p.username = $2 FOR UPDATE OF m",
            vec![SqlValue::Uuid(community.id), SqlValue::Text(username)],
        )?).await?.ok_or(CommunityError::NotFound)?;
        let target_id = uuid_field(&target, "account_id")
            .ok_or_else(|| CommunityError::InvalidStoredData("member id is invalid".to_owned()))?;
        let target_role = target
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("member");
        if target_id == actor_id
            || target_role == "owner"
            || actor_role == "member"
            || (actor_role == "admin" && target_role != "member")
        {
            return Err(CommunityError::Forbidden);
        }
        tx.execute(SqlStatement::new(
            "DELETE FROM drift_community_members WHERE community_id = $1 AND account_id = $2",
            vec![SqlValue::Uuid(community.id), SqlValue::Uuid(target_id)],
        )?)
        .await?;
        revoke_pending_invitations(
            &mut *tx,
            community.id,
            actor_id,
            Some(target_id),
            "member_removed",
        )
        .await?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "community.member.removed",
            json!({"member_id": target_id}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Archive an active community. Only its current owner may do so.
    pub async fn archive(&self, actor_id: Uuid, slug: &str) -> Result<Community, CommunityError> {
        self.change_lifecycle(actor_id, slug, "active", "archived", "community.archived")
            .await
    }

    /// Restore an archived community. Only its current owner may do so.
    pub async fn restore(&self, actor_id: Uuid, slug: &str) -> Result<Community, CommunityError> {
        self.change_lifecycle(actor_id, slug, "archived", "active", "community.restored")
            .await
    }

    /// Soft-delete an archived community. Its audit history is retained.
    pub async fn delete(&self, actor_id: Uuid, slug: &str) -> Result<(), CommunityError> {
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        if community.owner_id != actor_id {
            return Err(CommunityError::Forbidden);
        }
        if community.status != CommunityStatus::Archived {
            return Err(CommunityError::Conflict);
        }
        tx.execute(SqlStatement::new(
            "UPDATE drift_communities SET status = 'deleted', deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
            vec![SqlValue::Uuid(community.id)],
        )?).await?;
        revoke_pending_invitations(&mut *tx, community.id, actor_id, None, "community_deleted")
            .await?;
        record_audit(
            &mut *tx,
            community.id,
            actor_id,
            "community.deleted",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    async fn change_lifecycle(
        &self,
        actor_id: Uuid,
        slug: &str,
        from: &str,
        to: &str,
        action: &str,
    ) -> Result<Community, CommunityError> {
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let community = lock_community(&mut *tx, &slug).await?;
        if community.owner_id != actor_id {
            return Err(CommunityError::Forbidden);
        }
        if community.status.as_str() != from {
            return Err(CommunityError::Conflict);
        }
        tx.execute(SqlStatement::new(
            "UPDATE drift_communities SET status = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
            vec![SqlValue::Uuid(community.id), SqlValue::Text(to.to_owned())],
        )?).await?;
        if to == "archived" {
            revoke_pending_invitations(
                &mut *tx,
                community.id,
                actor_id,
                None,
                "community_archived",
            )
            .await?;
        }
        record_audit(&mut *tx, community.id, actor_id, action, json!({})).await?;
        let updated = fetch_community(&mut *tx, &slug, true).await?;
        tx.commit().await?;
        Ok(updated)
    }
}

impl CommunityStatus {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Archived => "archived",
            Self::Deleted => "deleted",
        }
    }
}

async fn fetch_community(
    tx: &mut dyn DatabaseTransaction,
    slug: &str,
    lock: bool,
) -> Result<Community, CommunityError> {
    let suffix = if lock { " FOR UPDATE" } else { "" };
    let sql = format!(
        "SELECT jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name, 'description', c.description, \
         'visibility', c.visibility, 'owner_id', c.owner_id, 'status', c.status, \
         'member_count', (SELECT count(*) FROM drift_community_members m WHERE m.community_id = c.id), \
         'created_at', c.created_at::TEXT, 'updated_at', c.updated_at::TEXT) \
         FROM drift_communities c WHERE c.slug = $1 AND c.status <> 'deleted'{}",
        suffix
    );
    let value = tx
        .fetch_optional_json(SqlStatement::new(
            sql,
            vec![SqlValue::Text(slug.to_owned())],
        )?)
        .await?
        .ok_or(CommunityError::NotFound)?;
    parse(value)
}

async fn lock_community(
    tx: &mut dyn DatabaseTransaction,
    slug: &str,
) -> Result<Community, CommunityError> {
    fetch_community(tx, slug, true).await
}

async fn is_member(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    account_id: Uuid,
) -> Result<bool, CommunityError> {
    let value = tx.fetch_optional_json(SqlStatement::new(
        "SELECT jsonb_build_object('member', TRUE) FROM drift_community_members WHERE community_id = $1 AND account_id = $2",
        vec![SqlValue::Uuid(community_id), SqlValue::Uuid(account_id)],
    )?).await?;
    Ok(value.is_some())
}

async fn member_role(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    account_id: Uuid,
) -> Result<String, CommunityError> {
    let value = tx.fetch_optional_json(SqlStatement::new(
        "SELECT jsonb_build_object('role', role) FROM drift_community_members WHERE community_id = $1 AND account_id = $2",
        vec![SqlValue::Uuid(community_id), SqlValue::Uuid(account_id)],
    )?).await?.ok_or(CommunityError::NotFound)?;
    value
        .get("role")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| CommunityError::InvalidStoredData("member role is missing".to_owned()))
}

async fn require_manager(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    account_id: Uuid,
) -> Result<(), CommunityError> {
    let role = member_role(tx, community_id, account_id).await?;
    if role == "owner" || role == "admin" {
        Ok(())
    } else {
        Err(CommunityError::Forbidden)
    }
}

async fn fetch_invitation(
    tx: &mut dyn DatabaseTransaction,
    invitation_id: Uuid,
) -> Result<CommunityInvitation, CommunityError> {
    let value = tx.fetch_optional_json(SqlStatement::new(
        "SELECT jsonb_build_object('id', i.id, 'community_id', c.id, 'community_slug', c.slug, \
            'community_name', c.name, 'inviter_username', inviter.username, 'invitee_username', invitee.username, \
            'status', i.status, 'expires_at', i.expires_at::TEXT, 'created_at', i.created_at::TEXT) \
         FROM drift_community_invitations i JOIN drift_communities c ON c.id = i.community_id \
         JOIN drift_user_profiles inviter ON inviter.account_id = i.inviter_id \
         JOIN drift_user_profiles invitee ON invitee.account_id = i.invitee_id WHERE i.id = $1",
        vec![SqlValue::Uuid(invitation_id)],
    )?).await?.ok_or(CommunityError::NotFound)?;
    parse(value)
}

async fn expire_pending_invitations(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    actor_id: Uuid,
    invitee_id: Option<Uuid>,
) -> Result<(), CommunityError> {
    let rows = if let Some(invitee_id) = invitee_id {
        tx.fetch_all_json(SqlStatement::new(
            "UPDATE drift_community_invitations SET status = 'expired', responded_at = CURRENT_TIMESTAMP WHERE community_id = $1 AND invitee_id = $2 AND status = 'pending' AND expires_at <= CURRENT_TIMESTAMP RETURNING jsonb_build_object('id', id)",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(invitee_id)],
        )?).await?
    } else {
        tx.fetch_all_json(SqlStatement::new(
            "UPDATE drift_community_invitations SET status = 'expired', responded_at = CURRENT_TIMESTAMP WHERE community_id = $1 AND status = 'pending' AND expires_at <= CURRENT_TIMESTAMP RETURNING jsonb_build_object('id', id)",
            vec![SqlValue::Uuid(community_id)],
        )?).await?
    };
    for row in rows {
        let invitation_id = uuid_field(&row, "id").ok_or_else(|| {
            CommunityError::InvalidStoredData("expired invitation id is invalid".to_owned())
        })?;
        record_audit(
            tx,
            community_id,
            actor_id,
            "community.invitation.expired",
            json!({"invitation_id": invitation_id}),
        )
        .await?;
    }
    Ok(())
}

async fn revoke_pending_invitations(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    actor_id: Uuid,
    invitee_id: Option<Uuid>,
    reason: &str,
) -> Result<(), CommunityError> {
    let rows = if let Some(invitee_id) = invitee_id {
        tx.fetch_all_json(SqlStatement::new(
            "UPDATE drift_community_invitations SET status = 'revoked', responded_at = CURRENT_TIMESTAMP WHERE community_id = $1 AND invitee_id = $2 AND status = 'pending' RETURNING jsonb_build_object('id', id)",
            vec![SqlValue::Uuid(community_id), SqlValue::Uuid(invitee_id)],
        )?).await?
    } else {
        tx.fetch_all_json(SqlStatement::new(
            "UPDATE drift_community_invitations SET status = 'revoked', responded_at = CURRENT_TIMESTAMP WHERE community_id = $1 AND status = 'pending' RETURNING jsonb_build_object('id', id)",
            vec![SqlValue::Uuid(community_id)],
        )?).await?
    };
    for row in rows {
        let invitation_id = uuid_field(&row, "id").ok_or_else(|| {
            CommunityError::InvalidStoredData("revoked invitation id is invalid".to_owned())
        })?;
        record_audit(
            tx,
            community_id,
            actor_id,
            "community.invitation.revoked",
            json!({"invitation_id": invitation_id, "reason": reason}),
        )
        .await?;
    }
    Ok(())
}

async fn record_audit(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    actor_id: Uuid,
    action: &str,
    metadata: Value,
) -> Result<(), CommunityError> {
    tx.execute(SqlStatement::new(
        "INSERT INTO drift_community_audit_events (id, community_id, actor_id, action, metadata) VALUES ($1, $2, $3, $4, $5)",
        vec![
            SqlValue::Uuid(Uuid::new_v4()), SqlValue::Uuid(community_id), SqlValue::Uuid(actor_id),
            SqlValue::Text(action.to_owned()), SqlValue::Json(metadata),
        ],
    )?).await?;
    Ok(())
}

fn validate_name(input: &str) -> Result<String, CommunityError> {
    let value = input.trim();
    let length = value.chars().count();
    if !(2..=COMMUNITY_NAME_MAX).contains(&length) || value.chars().any(char::is_control) {
        return Err(CommunityError::InvalidInput(
            "community name must contain 2-80 visible characters",
        ));
    }
    Ok(value.to_owned())
}

fn validate_slug(input: &str) -> Result<String, CommunityError> {
    let value = input.trim().to_ascii_lowercase();
    let bytes = value.as_bytes();
    if !(3..=48).contains(&bytes.len())
        || !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit()
        || !bytes.last().is_some_and(u8::is_ascii_alphanumeric)
        || !bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
        || value.contains("--")
    {
        return Err(CommunityError::InvalidInput(
            "community slug must be 3-48 lowercase letters, digits, or single hyphens",
        ));
    }
    if ["admin", "api", "discover", "drift", "help", "system"].contains(&value.as_str()) {
        return Err(CommunityError::InvalidInput("community slug is reserved"));
    }
    Ok(value)
}

fn validate_description(input: &str) -> Result<String, CommunityError> {
    let value = input.trim();
    if value.chars().count() > COMMUNITY_DESCRIPTION_MAX
        || value
            .chars()
            .any(|ch| ch.is_control() && ch != '\n' && ch != '\t')
    {
        return Err(CommunityError::InvalidInput(
            "community description must be at most 2000 characters",
        ));
    }
    Ok(value.to_owned())
}

fn validate_username_lookup(input: &str) -> Result<String, CommunityError> {
    let value = input.trim().to_ascii_lowercase();
    let bytes = value.as_bytes();
    if !(3..=32).contains(&bytes.len())
        || !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit()
        || !bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'_')
    {
        return Err(CommunityError::InvalidInput(
            "username must be a valid DRIFT username",
        ));
    }
    Ok(value)
}

fn map_conflict(error: DatabaseError) -> CommunityError {
    match &error {
        DatabaseError::Driver(driver)
            if driver
                .as_database_error()
                .is_some_and(|database| database.code().as_deref() == Some("23505")) =>
        {
            CommunityError::Conflict
        }
        _ => CommunityError::Database(error),
    }
}

fn uuid_field(value: &Value, field: &str) -> Option<Uuid> {
    value
        .get(field)
        .and_then(Value::as_str)
        .and_then(|text| Uuid::parse_str(text).ok())
}

fn parse<T: for<'de> Deserialize<'de>>(value: Value) -> Result<T, CommunityError> {
    serde_json::from_value(value)
        .map_err(|error| CommunityError::InvalidStoredData(error.to_string()))
}

fn parse_list<T: for<'de> Deserialize<'de>>(values: Vec<Value>) -> Result<Vec<T>, CommunityError> {
    values.into_iter().map(parse).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn community_names_slugs_and_descriptions_are_validated() {
        assert_eq!(
            validate_name(" DRIFT Community ").ok().as_deref(),
            Some("DRIFT Community")
        );
        assert_eq!(
            validate_slug(" Drift-Core ").ok().as_deref(),
            Some("drift-core")
        );
        assert!(validate_name("x").is_err());
        assert!(validate_name("bad\nname").is_err());
        assert!(validate_slug("ab").is_err());
        assert!(validate_slug("-invalid").is_err());
        assert!(validate_slug("bad--slug").is_err());
        assert!(validate_slug("admin").is_err());
        assert!(validate_description(&"x".repeat(COMMUNITY_DESCRIPTION_MAX + 1)).is_err());
    }

    #[tokio::test]
    #[ignore = "requires PostgreSQL; CI runs this against its PostgreSQL service"]
    async fn community_membership_invitation_ownership_and_lifecycle_are_persisted()
    -> Result<(), Box<dyn std::error::Error>> {
        let database_url = std::env::var("DRIFT_TEST_DATABASE_URL")?;
        let database = Arc::new(crate::persistence::PgDatabase::connect(&database_url).await?);
        let identity = crate::identity::IdentityService::new(database.clone());
        let service = CommunityService::new(database.clone());
        let owner = identity
            .register(
                &format!("phase05-owner-{}@example.test", Uuid::new_v4()),
                "Owner",
                "owner-password-long-enough",
            )
            .await?;
        let member = identity
            .register(
                &format!("phase05-member-{}@example.test", Uuid::new_v4()),
                "Member",
                "member-password-long-enough",
            )
            .await?;
        let invitee = identity
            .register(
                &format!("phase05-invitee-{}@example.test", Uuid::new_v4()),
                "Invitee",
                "invitee-password-long-enough",
            )
            .await?;
        let owner_id = owner.account.id;
        let member_id = member.account.id;
        let invitee_id = invitee.account.id;
        let owner_username = crate::profiles::ProfileService::new(database.clone())
            .my_profile(owner_id)
            .await?
            .username;
        let member_username = crate::profiles::ProfileService::new(database.clone())
            .update_profile(member_id, "phase05_member", "Member", "", None)
            .await?
            .username;
        let invitee_username = crate::profiles::ProfileService::new(database.clone())
            .update_profile(invitee_id, "phase05_invitee", "Invitee", "", None)
            .await?
            .username;

        let community = service
            .create(
                owner_id,
                "DRIFT Builders",
                "drift-builders",
                "Build together",
                CommunityVisibility::Public,
            )
            .await?;
        assert_eq!(community.member_count, 1);
        assert_eq!(
            service.get(member_id, "drift-builders").await?.id,
            community.id
        );
        service.join(member_id, "drift-builders").await?;
        assert_eq!(service.members(owner_id, "drift-builders").await?.len(), 2);
        assert!(matches!(
            service.join(member_id, "drift-builders").await,
            Err(CommunityError::Conflict)
        ));
        service.leave(member_id, "drift-builders").await?;
        assert!(matches!(
            service.leave(owner_id, "drift-builders").await,
            Err(CommunityError::Conflict)
        ));

        let private = service
            .create(
                owner_id,
                "Private Lab",
                "private-lab",
                "",
                CommunityVisibility::Private,
            )
            .await?;
        let profiles = crate::profiles::ProfileService::new(database.clone());
        let blocked_invitation = service
            .invite(owner_id, "private-lab", &member_username)
            .await?;
        profiles.block_user(owner_id, &member_username).await?;
        assert!(matches!(
            service
                .respond_invitation(member_id, blocked_invitation.id, true)
                .await,
            Err(CommunityError::Conflict)
        ));
        profiles.unblock_user(owner_id, &member_username).await?;

        let expiring_invitation = service
            .invite(owner_id, "private-lab", &member_username)
            .await?;
        let mut expire = database.begin().await?;
        expire.execute(SqlStatement::new(
            "UPDATE drift_community_invitations SET created_at = CURRENT_TIMESTAMP - INTERVAL '8 days', expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1",
            vec![SqlValue::Uuid(expiring_invitation.id)],
        )?).await?;
        expire.commit().await?;
        assert!(matches!(
            service
                .respond_invitation(member_id, expiring_invitation.id, true)
                .await,
            Err(CommunityError::Conflict)
        ));
        let replacement_invitation = service
            .invite(owner_id, "private-lab", &member_username)
            .await?;
        service
            .respond_invitation(member_id, replacement_invitation.id, false)
            .await?;

        assert!(matches!(
            service.get(invitee_id, "private-lab").await,
            Err(CommunityError::NotFound)
        ));
        let invitation = service
            .invite(owner_id, "private-lab", &invitee_username)
            .await?;
        assert_eq!(invitation.community_id, private.id);
        assert_eq!(invitation.invitee_username, invitee_username);
        assert_eq!(service.invitations(invitee_id).await?.len(), 1);
        service
            .respond_invitation(invitee_id, invitation.id, true)
            .await?;
        assert_eq!(service.members(invitee_id, "private-lab").await?.len(), 2);
        assert!(matches!(
            service
                .respond_invitation(invitee_id, invitation.id, true)
                .await,
            Err(CommunityError::Conflict)
        ));

        service.join(member_id, "drift-builders").await?;
        service
            .transfer_ownership(owner_id, "drift-builders", &member_username)
            .await?;
        assert!(matches!(
            service
                .transfer_ownership(owner_id, "drift-builders", &owner_username)
                .await,
            Err(CommunityError::Forbidden)
        ));
        assert_eq!(
            service.get(member_id, "drift-builders").await?.owner_id,
            member_id
        );
        service.archive(member_id, "drift-builders").await?;
        assert!(matches!(
            service.join(invitee_id, "drift-builders").await,
            Err(CommunityError::NotFound)
        ));
        service.restore(member_id, "drift-builders").await?;
        service.archive(member_id, "drift-builders").await?;
        service.delete(member_id, "drift-builders").await?;
        assert!(matches!(
            service.get(member_id, "drift-builders").await,
            Err(CommunityError::NotFound)
        ));
        assert!(
            service
                .discover(None, 50, 0)
                .await?
                .iter()
                .all(|item| item.slug != "drift-builders")
        );

        let mut cleanup = database.begin().await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_communities WHERE slug IN ('drift-builders', 'private-lab')",
                Vec::new(),
            )?)
            .await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_accounts WHERE id IN ($1, $2, $3)",
                vec![
                    SqlValue::Uuid(owner_id),
                    SqlValue::Uuid(member_id),
                    SqlValue::Uuid(invitee_id),
                ],
            )?)
            .await?;
        cleanup.commit().await?;
        Ok(())
    }
}
