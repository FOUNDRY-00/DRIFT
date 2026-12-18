//! User profiles, relationship workflows, privacy, preferences, and presence.
//!
//! Profile metadata is distinct from identity credentials. Relationship and
//! privacy checks are performed in this service before returning user data.

use std::{net::IpAddr, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;
use url::Url;
use uuid::Uuid;

use crate::persistence::{Database, DatabaseError, DatabaseTransaction, SqlStatement, SqlValue};

/// Presence lease duration. Clients refresh presence before this expires.
pub const PRESENCE_TTL_SECS: i64 = 90;

/// Public profile projection; it never contains email or credential material.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct UserProfile {
    /// Stable account identifier.
    pub account_id: Uuid,
    /// Unique, lowercase public username.
    pub username: String,
    /// User-visible display name.
    pub display_name: String,
    /// Optional short biography.
    pub bio: String,
    /// Optional HTTPS avatar URL. The server never fetches or proxies this URL.
    pub avatar_url: Option<String>,
    /// Profile creation timestamp.
    pub created_at: String,
    /// Last profile update timestamp.
    pub updated_at: String,
}

/// Profile visibility policy.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProfileVisibility {
    /// Anyone may view the profile.
    Public,
    /// Only the owner and accepted contacts may view the profile.
    Friends,
    /// Only the owner may view the profile.
    Private,
}

impl ProfileVisibility {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Public => "public",
            Self::Friends => "friends",
            Self::Private => "private",
        }
    }
}

/// Contact request policy.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ContactRequestPolicy {
    /// Any non-blocked account may send a request.
    Everyone,
    /// Contact requests are disabled.
    None,
}

impl ContactRequestPolicy {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Everyone => "everyone",
            Self::None => "none",
        }
    }
}

/// Account privacy controls.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct PrivacySettings {
    /// Who can view the profile.
    pub profile_visibility: ProfileVisibility,
    /// Who can initiate a contact request.
    pub contact_request_policy: ContactRequestPolicy,
    /// Whether permitted viewers can see online/idle/do-not-disturb state.
    pub show_online_status: bool,
    /// Whether permitted viewers can see the current activity text.
    pub show_activity_status: bool,
}

/// User-controlled client preferences.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct UserPreferences {
    /// BCP-47-like locale tag, e.g. en or en-US.
    pub locale: String,
    /// Client appearance preference.
    pub theme: String,
    /// Reduce non-essential motion in supported clients.
    pub reduce_motion: bool,
    /// Prefer denser client layouts where supported.
    pub compact_mode: bool,
}

/// Current presence state.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Presence {
    /// online, idle, dnd, or offline.
    pub state: String,
    /// Optional user-authored activity text.
    pub activity: Option<String>,
    /// Lease expiry timestamp; null when offline or hidden.
    pub expires_at: Option<String>,
}

/// A relationship list entry.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct RelationshipUser {
    /// Stable account identifier.
    pub account_id: Uuid,
    /// Public username.
    pub username: String,
    /// Public display name.
    pub display_name: String,
    /// When the relationship row was created.
    pub created_at: String,
}

/// Incoming, outgoing, and accepted relationships for the caller.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct RelationshipLists {
    /// Accepted contacts.
    pub friends: Vec<RelationshipUser>,
    /// Requests awaiting the caller's decision.
    pub incoming_requests: Vec<RelationshipUser>,
    /// Requests sent by the caller that have not been answered.
    pub outgoing_requests: Vec<RelationshipUser>,
}

/// Errors from user profile and relationship operations.
#[derive(Debug, Error)]
pub enum ProfileError {
    /// Input failed validation.
    #[error("invalid user input: {0}")]
    InvalidInput(&'static str),
    /// The username does not identify a visible user or relationship.
    #[error("user or relationship was not found")]
    NotFound,
    /// Username is already assigned.
    #[error("username is unavailable")]
    UsernameUnavailable,
    /// A relationship or policy prevents the requested operation.
    #[error("relationship operation is not permitted")]
    Conflict,
    /// The persistence adapter failed.
    #[error(transparent)]
    Database(#[from] DatabaseError),
    /// Stored profile data violated its typed contract.
    #[error("stored user data is invalid: {0}")]
    InvalidStoredData(String),
}

/// Database-backed user and relationship application service.
pub struct ProfileService {
    database: Arc<dyn Database>,
}

impl ProfileService {
    /// Construct the service over the shared platform persistence contract.
    #[must_use]
    pub fn new(database: Arc<dyn Database>) -> Self {
        Self { database }
    }

    /// Return the caller's editable profile.
    pub async fn my_profile(&self, account_id: Uuid) -> Result<UserProfile, ProfileError> {
        let mut tx = self.database.begin().await?;
        let value = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object(\
                'account_id', p.account_id, 'username', p.username, \
                'display_name', a.display_name, 'bio', p.bio, 'avatar_url', p.avatar_url, \
                'created_at', p.created_at, 'updated_at', p.updated_at\
             ) FROM drift_user_profiles p \
             JOIN drift_accounts a ON a.id = p.account_id \
             WHERE p.account_id = $1 AND a.status = 'active'",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        tx.rollback().await?;
        parse(value.ok_or(ProfileError::NotFound)?)
    }

    /// Replace editable profile fields atomically.
    ///
    /// # Errors
    ///
    /// Returns validation, username-conflict, missing-account, or persistence errors.
    pub async fn update_profile(
        &self,
        account_id: Uuid,
        username: &str,
        display_name: &str,
        bio: &str,
        avatar_url: Option<&str>,
    ) -> Result<UserProfile, ProfileError> {
        let username = validate_username(username)?;
        let display_name = validate_display_name(display_name)?;
        let bio = validate_bio(bio)?;
        let avatar_url = avatar_url.map(validate_avatar_url).transpose()?;

        let mut tx = self.database.begin().await?;
        let updated = tx
            .execute(SqlStatement::new(
                "UPDATE drift_accounts SET display_name = $1, updated_at = CURRENT_TIMESTAMP \
             WHERE id = $2 AND status = 'active'",
                vec![SqlValue::Text(display_name), SqlValue::Uuid(account_id)],
            )?)
            .await?;
        if updated != 1 {
            return Err(ProfileError::NotFound);
        }
        let profile_changed = tx
            .execute(SqlStatement::new(
                "UPDATE drift_user_profiles \
             SET username = $1, bio = $2, avatar_url = NULLIF($3, ''), \
                 updated_at = CURRENT_TIMESTAMP \
             WHERE account_id = $4",
                vec![
                    SqlValue::Text(username),
                    SqlValue::Text(bio),
                    SqlValue::Text(avatar_url.unwrap_or_default()),
                    SqlValue::Uuid(account_id),
                ],
            )?)
            .await
            .map_err(map_database_error)?;
        if profile_changed != 1 {
            return Err(ProfileError::NotFound);
        }
        record_audit(
            &mut *tx,
            account_id,
            account_id,
            "user.profile.updated",
            json!({}),
        )
        .await?;
        let value = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object(\
                'account_id', p.account_id, 'username', p.username, \
                'display_name', a.display_name, 'bio', p.bio, 'avatar_url', p.avatar_url, \
                'created_at', p.created_at, 'updated_at', p.updated_at\
             ) FROM drift_user_profiles p \
             JOIN drift_accounts a ON a.id = p.account_id WHERE p.account_id = $1",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        tx.commit().await?;
        parse(value.ok_or(ProfileError::NotFound)?)
    }

    /// Resolve a profile by username while enforcing visibility and block rules.
    pub async fn public_profile(
        &self,
        viewer_id: Uuid,
        username: &str,
    ) -> Result<UserProfile, ProfileError> {
        let username = normalize_username_lookup(username)?;
        let mut tx = self.database.begin().await?;
        let value = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object(\
                'profile', jsonb_build_object(\
                    'account_id', p.account_id, 'username', p.username, \
                    'display_name', a.display_name, 'bio', p.bio, 'avatar_url', p.avatar_url, \
                    'created_at', p.created_at, 'updated_at', p.updated_at\
                ), \
                'visibility', privacy.profile_visibility, \
                'is_friend', EXISTS (SELECT 1 FROM drift_relationships r \
                    WHERE r.status = 'accepted' AND \
                    ((r.requester_id = $1 AND r.recipient_id = p.account_id) OR \
                     (r.requester_id = p.account_id AND r.recipient_id = $1))), \
                'blocked', EXISTS (SELECT 1 FROM drift_user_blocks b \
                    WHERE (b.blocker_id = $1 AND b.blocked_id = p.account_id) OR \
                          (b.blocker_id = p.account_id AND b.blocked_id = $1))\
             ) FROM drift_user_profiles p \
             JOIN drift_accounts a ON a.id = p.account_id \
             JOIN drift_user_privacy_settings privacy ON privacy.account_id = p.account_id \
             WHERE p.username = $2 AND a.status = 'active'",
                vec![SqlValue::Uuid(viewer_id), SqlValue::Text(username)],
            )?)
            .await?;
        tx.rollback().await?;
        let value = value.ok_or(ProfileError::NotFound)?;
        let blocked = value
            .get("blocked")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let visibility = value
            .get("visibility")
            .and_then(Value::as_str)
            .unwrap_or("private");
        let is_friend = value
            .get("is_friend")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let profile_value = value
            .get("profile")
            .cloned()
            .ok_or(ProfileError::NotFound)?;
        let profile: UserProfile = parse(profile_value)?;
        let is_self = profile.account_id == viewer_id;
        if blocked
            || (!is_self && visibility == "private")
            || (!is_self && visibility == "friends" && !is_friend)
        {
            return Err(ProfileError::NotFound);
        }
        Ok(profile)
    }

    /// Read the caller's privacy controls.
    pub async fn privacy(&self, account_id: Uuid) -> Result<PrivacySettings, ProfileError> {
        let mut tx = self.database.begin().await?;
        let value = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object(\
                'profile_visibility', profile_visibility, \
                'contact_request_policy', contact_request_policy, \
                'show_online_status', show_online_status, \
                'show_activity_status', show_activity_status\
             ) FROM drift_user_privacy_settings WHERE account_id = $1",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        tx.rollback().await?;
        parse(value.ok_or(ProfileError::NotFound)?)
    }

    /// Replace the caller's privacy controls.
    pub async fn update_privacy(
        &self,
        account_id: Uuid,
        settings: PrivacySettings,
    ) -> Result<PrivacySettings, ProfileError> {
        let mut tx = self.database.begin().await?;
        let changed = tx
            .execute(SqlStatement::new(
                "UPDATE drift_user_privacy_settings \
             SET profile_visibility = $1, contact_request_policy = $2, \
                 show_online_status = $3, show_activity_status = $4, \
                 updated_at = CURRENT_TIMESTAMP WHERE account_id = $5",
                vec![
                    SqlValue::Text(settings.profile_visibility.as_str().to_owned()),
                    SqlValue::Text(settings.contact_request_policy.as_str().to_owned()),
                    SqlValue::Boolean(settings.show_online_status),
                    SqlValue::Boolean(settings.show_activity_status),
                    SqlValue::Uuid(account_id),
                ],
            )?)
            .await?;
        if changed != 1 {
            return Err(ProfileError::NotFound);
        }
        record_audit(
            &mut *tx,
            account_id,
            account_id,
            "user.privacy.updated",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(settings)
    }

    /// Read the caller's client preferences.
    pub async fn preferences(&self, account_id: Uuid) -> Result<UserPreferences, ProfileError> {
        let mut tx = self.database.begin().await?;
        let value = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object(\
                'locale', locale, 'theme', theme, \
                'reduce_motion', reduce_motion, 'compact_mode', compact_mode\
             ) FROM drift_user_preferences WHERE account_id = $1",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        tx.rollback().await?;
        parse(value.ok_or(ProfileError::NotFound)?)
    }

    /// Replace validated client preferences.
    pub async fn update_preferences(
        &self,
        account_id: Uuid,
        preferences: UserPreferences,
    ) -> Result<UserPreferences, ProfileError> {
        let locale = validate_locale(&preferences.locale)?;
        let theme = match preferences.theme.as_str() {
            "system" | "light" | "dark" => preferences.theme.as_str(),
            _ => {
                return Err(ProfileError::InvalidInput(
                    "theme must be system, light, or dark",
                ));
            }
        };
        let mut tx = self.database.begin().await?;
        let changed = tx
            .execute(SqlStatement::new(
                "UPDATE drift_user_preferences SET locale = $1, theme = $2, \
             reduce_motion = $3, compact_mode = $4, updated_at = CURRENT_TIMESTAMP \
             WHERE account_id = $5",
                vec![
                    SqlValue::Text(locale.clone()),
                    SqlValue::Text(theme.to_owned()),
                    SqlValue::Boolean(preferences.reduce_motion),
                    SqlValue::Boolean(preferences.compact_mode),
                    SqlValue::Uuid(account_id),
                ],
            )?)
            .await?;
        if changed != 1 {
            return Err(ProfileError::NotFound);
        }
        record_audit(
            &mut *tx,
            account_id,
            account_id,
            "user.preferences.updated",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(UserPreferences {
            locale,
            ..preferences
        })
    }

    /// Send a contact request, or accept a pending request in the reverse direction.
    pub async fn send_request(
        &self,
        account_id: Uuid,
        target_username: &str,
    ) -> Result<(), ProfileError> {
        let target = self.account_id_for_username(target_username).await?;
        if target == account_id {
            return Err(ProfileError::Conflict);
        }
        let mut tx = self.database.begin().await?;
        lock_accounts(&mut *tx, account_id, target).await?;
        ensure_not_blocked(&mut *tx, account_id, target).await?;
        let rows = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('requester_id', requester_id, 'recipient_id', recipient_id, 'status', status) \
             FROM drift_relationships WHERE \
             (requester_id = $1 AND recipient_id = $2) OR \
             (requester_id = $2 AND recipient_id = $1) FOR UPDATE",
            vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
        )?).await?;
        let outgoing = rows
            .iter()
            .find(|row| uuid_field(row, "requester_id") == Some(account_id));
        let incoming = rows
            .iter()
            .find(|row| uuid_field(row, "requester_id") == Some(target));
        if rows
            .iter()
            .any(|row| row.get("status").and_then(Value::as_str) == Some("accepted"))
        {
            return Err(ProfileError::Conflict);
        }
        if let Some(row) = incoming {
            if row.get("status").and_then(Value::as_str) == Some("pending") {
                tx.execute(SqlStatement::new(
                    "UPDATE drift_relationships SET status = 'accepted', updated_at = CURRENT_TIMESTAMP \
                     WHERE requester_id = $1 AND recipient_id = $2 AND status = 'pending'",
                    vec![SqlValue::Uuid(target), SqlValue::Uuid(account_id)],
                )?).await?;
                record_audit(
                    &mut *tx,
                    account_id,
                    target,
                    "relationship.accepted",
                    json!({ "mutual_request": true }),
                )
                .await?;
                tx.commit().await?;
                return Ok(());
            }
            return Err(ProfileError::Conflict);
        }
        let policy = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('policy', contact_request_policy) \
             FROM drift_user_privacy_settings WHERE account_id = $1",
                vec![SqlValue::Uuid(target)],
            )?)
            .await?
            .ok_or(ProfileError::NotFound)?;
        if policy.get("policy").and_then(Value::as_str) == Some("none") {
            return Err(ProfileError::Conflict);
        }
        if let Some(row) = outgoing {
            if row.get("status").and_then(Value::as_str) == Some("pending") {
                return Err(ProfileError::Conflict);
            }
            tx.execute(SqlStatement::new(
                "UPDATE drift_relationships SET status = 'pending', created_at = CURRENT_TIMESTAMP, \
                 updated_at = CURRENT_TIMESTAMP WHERE requester_id = $1 AND recipient_id = $2",
                vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
            )?).await?;
        } else {
            tx.execute(SqlStatement::new(
                "INSERT INTO drift_relationships (requester_id, recipient_id, status) VALUES ($1, $2, 'pending')",
                vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
            )?).await.map_err(map_relationship_error)?;
        }
        record_audit(
            &mut *tx,
            account_id,
            target,
            "relationship.requested",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Accept or decline an incoming request from the named username.
    pub async fn respond_request(
        &self,
        account_id: Uuid,
        requester_username: &str,
        accept: bool,
    ) -> Result<(), ProfileError> {
        let requester = self.account_id_for_username(requester_username).await?;
        let mut tx = self.database.begin().await?;
        lock_accounts(&mut *tx, account_id, requester).await?;
        ensure_not_blocked(&mut *tx, account_id, requester).await?;
        let status = if accept { "accepted" } else { "declined" };
        let changed = tx
            .execute(SqlStatement::new(
                "UPDATE drift_relationships SET status = $1, updated_at = CURRENT_TIMESTAMP \
             WHERE requester_id = $2 AND recipient_id = $3 AND status = 'pending'",
                vec![
                    SqlValue::Text(status.to_owned()),
                    SqlValue::Uuid(requester),
                    SqlValue::Uuid(account_id),
                ],
            )?)
            .await?;
        if changed != 1 {
            return Err(ProfileError::NotFound);
        }
        record_audit(
            &mut *tx,
            account_id,
            requester,
            if accept {
                "relationship.accepted"
            } else {
                "relationship.declined"
            },
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Cancel an outgoing pending request.
    pub async fn cancel_request(
        &self,
        account_id: Uuid,
        target_username: &str,
    ) -> Result<(), ProfileError> {
        let target = self.account_id_for_username(target_username).await?;
        let mut tx = self.database.begin().await?;
        lock_accounts(&mut *tx, account_id, target).await?;
        let changed = tx.execute(SqlStatement::new(
            "DELETE FROM drift_relationships WHERE requester_id = $1 AND recipient_id = $2 AND status = 'pending'",
            vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
        )?).await?;
        if changed != 1 {
            return Err(ProfileError::NotFound);
        }
        record_audit(
            &mut *tx,
            account_id,
            target,
            "relationship.removed",
            json!({ "reason": "request_cancelled" }),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Remove an accepted contact relationship in either direction.
    pub async fn remove_friend(
        &self,
        account_id: Uuid,
        target_username: &str,
    ) -> Result<(), ProfileError> {
        let target = self.account_id_for_username(target_username).await?;
        let mut tx = self.database.begin().await?;
        lock_accounts(&mut *tx, account_id, target).await?;
        let changed = tx.execute(SqlStatement::new(
            "DELETE FROM drift_relationships WHERE status = 'accepted' AND \
             ((requester_id = $1 AND recipient_id = $2) OR (requester_id = $2 AND recipient_id = $1))",
            vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
        )?).await?;
        if changed == 0 {
            return Err(ProfileError::NotFound);
        }
        record_audit(
            &mut *tx,
            account_id,
            target,
            "relationship.removed",
            json!({ "reason": "friend_removed" }),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Block an account and atomically remove requests and accepted relationships.
    pub async fn block_user(
        &self,
        account_id: Uuid,
        target_username: &str,
    ) -> Result<(), ProfileError> {
        let target = self.account_id_for_username(target_username).await?;
        if target == account_id {
            return Err(ProfileError::Conflict);
        }
        let mut tx = self.database.begin().await?;
        lock_accounts(&mut *tx, account_id, target).await?;
        tx.execute(SqlStatement::new(
            "INSERT INTO drift_user_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
        )?).await?;
        tx.execute(SqlStatement::new(
            "DELETE FROM drift_relationships WHERE \
             (requester_id = $1 AND recipient_id = $2) OR \
             (requester_id = $2 AND recipient_id = $1)",
            vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
        )?)
        .await?;
        record_audit(
            &mut *tx,
            account_id,
            target,
            "relationship.blocked",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Remove a block owned by the caller.
    pub async fn unblock_user(
        &self,
        account_id: Uuid,
        target_username: &str,
    ) -> Result<(), ProfileError> {
        let target = self.account_id_for_username(target_username).await?;
        let mut tx = self.database.begin().await?;
        lock_accounts(&mut *tx, account_id, target).await?;
        let changed = tx
            .execute(SqlStatement::new(
                "DELETE FROM drift_user_blocks WHERE blocker_id = $1 AND blocked_id = $2",
                vec![SqlValue::Uuid(account_id), SqlValue::Uuid(target)],
            )?)
            .await?;
        if changed == 0 {
            return Err(ProfileError::NotFound);
        }
        record_audit(
            &mut *tx,
            account_id,
            target,
            "relationship.unblocked",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// List friends and pending requests with public usernames and display names.
    pub async fn relationships(&self, account_id: Uuid) -> Result<RelationshipLists, ProfileError> {
        let mut tx = self.database.begin().await?;
        let friends = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('account_id', a.id, 'username', p.username, \
             'display_name', a.display_name, 'created_at', r.created_at) \
             FROM drift_relationships r \
             JOIN drift_accounts a ON a.id = CASE WHEN r.requester_id = $1 THEN r.recipient_id ELSE r.requester_id END \
             JOIN drift_user_profiles p ON p.account_id = a.id \
             WHERE r.status = 'accepted' AND (r.requester_id = $1 OR r.recipient_id = $1) \
             AND a.status = 'active' \
             AND NOT EXISTS (SELECT 1 FROM drift_user_blocks b WHERE \
                 (b.blocker_id = $1 AND b.blocked_id = a.id) OR (b.blocker_id = a.id AND b.blocked_id = $1)) \
             ORDER BY p.username",
            vec![SqlValue::Uuid(account_id)],
        )?).await?;
        let incoming = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('account_id', a.id, 'username', p.username, \
             'display_name', a.display_name, 'created_at', r.created_at) \
             FROM drift_relationships r JOIN drift_accounts a ON a.id = r.requester_id \
             JOIN drift_user_profiles p ON p.account_id = a.id \
             WHERE r.recipient_id = $1 AND r.status = 'pending' AND a.status = 'active' \
             AND NOT EXISTS (SELECT 1 FROM drift_user_blocks b WHERE \
                 (b.blocker_id = $1 AND b.blocked_id = a.id) OR (b.blocker_id = a.id AND b.blocked_id = $1)) \
             ORDER BY r.created_at DESC",
            vec![SqlValue::Uuid(account_id)],
        )?).await?;
        let outgoing = tx.fetch_all_json(SqlStatement::new(
            "SELECT jsonb_build_object('account_id', a.id, 'username', p.username, \
             'display_name', a.display_name, 'created_at', r.created_at) \
             FROM drift_relationships r JOIN drift_accounts a ON a.id = r.recipient_id \
             JOIN drift_user_profiles p ON p.account_id = a.id \
             WHERE r.requester_id = $1 AND r.status = 'pending' AND a.status = 'active' \
             AND NOT EXISTS (SELECT 1 FROM drift_user_blocks b WHERE \
                 (b.blocker_id = $1 AND b.blocked_id = a.id) OR (b.blocker_id = a.id AND b.blocked_id = $1)) \
             ORDER BY r.created_at DESC",
            vec![SqlValue::Uuid(account_id)],
        )?).await?;
        tx.rollback().await?;
        Ok(RelationshipLists {
            friends: parse_list(friends)?,
            incoming_requests: parse_list(incoming)?,
            outgoing_requests: parse_list(outgoing)?,
        })
    }

    /// List accounts blocked by the caller.
    pub async fn blocked_users(
        &self,
        account_id: Uuid,
    ) -> Result<Vec<RelationshipUser>, ProfileError> {
        let mut tx = self.database.begin().await?;
        let rows = tx
            .fetch_all_json(SqlStatement::new(
                "SELECT jsonb_build_object('account_id', a.id, 'username', p.username, \
             'display_name', a.display_name, 'created_at', b.created_at) \
             FROM drift_user_blocks b JOIN drift_accounts a ON a.id = b.blocked_id \
             JOIN drift_user_profiles p ON p.account_id = a.id \
             WHERE b.blocker_id = $1 AND a.status = 'active' ORDER BY p.username",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        tx.rollback().await?;
        parse_list(rows)
    }

    /// Set the caller's presence lease; offline removes the lease immediately.
    pub async fn set_presence(
        &self,
        account_id: Uuid,
        state: &str,
        activity: Option<&str>,
    ) -> Result<Presence, ProfileError> {
        let state = match state {
            "online" | "idle" | "dnd" | "offline" => state,
            _ => {
                return Err(ProfileError::InvalidInput(
                    "presence state must be online, idle, dnd, or offline",
                ));
            }
        };
        let activity = activity.map(validate_activity).transpose()?;
        let mut tx = self.database.begin().await?;
        if state == "offline" {
            let existed = tx.fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('state', state) FROM drift_user_presence WHERE account_id = $1 FOR UPDATE",
                vec![SqlValue::Uuid(account_id)],
            )?).await?.is_some();
            tx.execute(SqlStatement::new(
                "DELETE FROM drift_user_presence WHERE account_id = $1",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
            if existed {
                record_audit(
                    &mut *tx,
                    account_id,
                    account_id,
                    "user.presence.updated",
                    json!({ "state": "offline" }),
                )
                .await?;
            }
            tx.commit().await?;
            return Ok(Presence {
                state: "offline".to_owned(),
                activity: None,
                expires_at: None,
            });
        }
        let previous = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('state', state, 'activity', activity, \
             'active', expires_at > CURRENT_TIMESTAMP) \
             FROM drift_user_presence WHERE account_id = $1 FOR UPDATE",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        let changed_state = previous.as_ref().is_none_or(|value| {
            value.get("state").and_then(Value::as_str) != Some(state)
                || value.get("activity").and_then(Value::as_str) != activity.as_deref()
                || !value
                    .get("active")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
        });
        tx.execute(SqlStatement::new(
            "INSERT INTO drift_user_presence (account_id, state, activity, expires_at) \
             VALUES ($1, $2, NULLIF($3, ''), CURRENT_TIMESTAMP + ($4::BIGINT * INTERVAL '1 second')) \
             ON CONFLICT (account_id) DO UPDATE SET state = EXCLUDED.state, activity = EXCLUDED.activity, \
             expires_at = EXCLUDED.expires_at, updated_at = CURRENT_TIMESTAMP",
            vec![
                SqlValue::Uuid(account_id),
                SqlValue::Text(state.to_owned()),
                SqlValue::Text(activity.clone().unwrap_or_default()),
                SqlValue::I64(PRESENCE_TTL_SECS),
            ],
        )?).await?;
        if changed_state {
            record_audit(
                &mut *tx,
                account_id,
                account_id,
                "user.presence.updated",
                json!({ "state": state }),
            )
            .await?;
        }
        let value = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('state', state, 'activity', activity, 'expires_at', expires_at) \
             FROM drift_user_presence WHERE account_id = $1",
            vec![SqlValue::Uuid(account_id)],
        )?).await?;
        tx.commit().await?;
        parse(value.ok_or(ProfileError::NotFound)?)
    }

    /// Read presence subject to blocks and the subject's privacy preferences.
    pub async fn presence(
        &self,
        viewer_id: Uuid,
        username: &str,
    ) -> Result<Presence, ProfileError> {
        let username = normalize_username_lookup(username)?;
        let mut tx = self.database.begin().await?;
        let value = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object(\
                'account_id', a.id, \
                'blocked', EXISTS (SELECT 1 FROM drift_user_blocks b WHERE \
                    (b.blocker_id = $1 AND b.blocked_id = a.id) OR \
                    (b.blocker_id = a.id AND b.blocked_id = $1)), \
                'is_friend', EXISTS (SELECT 1 FROM drift_relationships r WHERE r.status = 'accepted' AND \
                    ((r.requester_id = $1 AND r.recipient_id = a.id) OR \
                     (r.requester_id = a.id AND r.recipient_id = $1))), \
                'show_online_status', privacy.show_online_status, \
                'show_activity_status', privacy.show_activity_status, \
                'profile_visibility', privacy.profile_visibility, \
                'presence', (SELECT jsonb_build_object('state', CASE WHEN p.expires_at > CURRENT_TIMESTAMP \
                    THEN p.state ELSE 'offline' END, \
                    'activity', CASE WHEN p.expires_at > CURRENT_TIMESTAMP THEN p.activity ELSE NULL END, \
                    'expires_at', CASE WHEN p.expires_at > CURRENT_TIMESTAMP THEN p.expires_at ELSE NULL END) \
                    FROM drift_user_presence p WHERE p.account_id = a.id)\
             ) FROM drift_user_profiles profile \
             JOIN drift_accounts a ON a.id = profile.account_id \
             JOIN drift_user_privacy_settings privacy ON privacy.account_id = a.id \
             WHERE profile.username = $2 AND a.status = 'active'",
            vec![SqlValue::Uuid(viewer_id), SqlValue::Text(username)],
        )?).await?;
        tx.rollback().await?;
        let value = value.ok_or(ProfileError::NotFound)?;
        if value
            .get("blocked")
            .and_then(Value::as_bool)
            .unwrap_or(true)
        {
            return Err(ProfileError::NotFound);
        }
        let is_self = uuid_field(&value, "account_id") == Some(viewer_id);
        let is_friend = value
            .get("is_friend")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let visibility = value
            .get("profile_visibility")
            .and_then(Value::as_str)
            .unwrap_or("private");
        let visible = is_self || (visibility == "public") || (visibility == "friends" && is_friend);
        if !visible {
            return Err(ProfileError::NotFound);
        }
        if !is_self
            && !value
                .get("show_online_status")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        {
            return Ok(Presence {
                state: "offline".to_owned(),
                activity: None,
                expires_at: None,
            });
        }
        let presence = value
            .get("presence")
            .filter(|presence| !presence.is_null())
            .cloned()
            .unwrap_or_else(|| {
                json!({
                    "state": "offline", "activity": null, "expires_at": null
                })
            });
        let mut presence: Presence = parse(presence)?;
        if !is_self
            && !value
                .get("show_activity_status")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        {
            presence.activity = None;
        }
        Ok(presence)
    }

    async fn account_id_for_username(&self, username: &str) -> Result<Uuid, ProfileError> {
        let username = normalize_username_lookup(username)?;
        let mut tx = self.database.begin().await?;
        let value = tx
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('account_id', p.account_id) \
             FROM drift_user_profiles p JOIN drift_accounts a ON a.id = p.account_id \
             WHERE p.username = $1 AND a.status = 'active'",
                vec![SqlValue::Text(username)],
            )?)
            .await?;
        tx.rollback().await?;
        value
            .as_ref()
            .and_then(|v| uuid_field(v, "account_id"))
            .ok_or(ProfileError::NotFound)
    }
}

async fn lock_accounts(
    tx: &mut dyn DatabaseTransaction,
    first: Uuid,
    second: Uuid,
) -> Result<(), ProfileError> {
    let (low, high) = if first.as_bytes() <= second.as_bytes() {
        (first, second)
    } else {
        (second, first)
    };
    for id in [low, high] {
        let locked = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('id', id) FROM drift_accounts WHERE id = $1 AND status = 'active' FOR UPDATE",
            vec![SqlValue::Uuid(id)],
        )?).await?;
        if locked.is_none() {
            return Err(ProfileError::NotFound);
        }
    }
    Ok(())
}

async fn ensure_not_blocked(
    tx: &mut dyn DatabaseTransaction,
    first: Uuid,
    second: Uuid,
) -> Result<(), ProfileError> {
    let blocked = tx.fetch_optional_json(SqlStatement::new(
        "SELECT jsonb_build_object('blocked', TRUE) FROM drift_user_blocks \
         WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1) LIMIT 1",
        vec![SqlValue::Uuid(first), SqlValue::Uuid(second)],
    )?).await?;
    if blocked.is_some() {
        return Err(ProfileError::NotFound);
    }
    Ok(())
}

async fn record_audit(
    tx: &mut dyn DatabaseTransaction,
    actor: Uuid,
    subject: Uuid,
    action: &str,
    metadata: Value,
) -> Result<(), ProfileError> {
    tx.execute(SqlStatement::new(
        "INSERT INTO drift_user_audit_events (id, actor_id, subject_id, action, metadata) \
         VALUES ($1, $2, $3, $4, $5)",
        vec![
            SqlValue::Uuid(Uuid::new_v4()),
            SqlValue::Uuid(actor),
            SqlValue::Uuid(subject),
            SqlValue::Text(action.to_owned()),
            SqlValue::Json(metadata),
        ],
    )?)
    .await?;
    Ok(())
}

const RESERVED_USERNAMES: &[&str] = &[
    "admin",
    "administrator",
    "api",
    "drift",
    "help",
    "moderator",
    "root",
    "security",
    "support",
    "system",
];

fn validate_username(input: &str) -> Result<String, ProfileError> {
    let value = input.trim().to_ascii_lowercase();
    let bytes = value.as_bytes();
    if !(3..=32).contains(&bytes.len())
        || !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit()
        || !bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'_')
    {
        return Err(ProfileError::InvalidInput(
            "username must be 3-32 lowercase letters, digits, or underscores and start with a letter or digit",
        ));
    }
    if RESERVED_USERNAMES.contains(&value.as_str()) {
        return Err(ProfileError::InvalidInput("username is reserved"));
    }
    Ok(value)
}

fn normalize_username_lookup(input: &str) -> Result<String, ProfileError> {
    validate_username(input)
}

fn validate_display_name(input: &str) -> Result<String, ProfileError> {
    let value = input.trim();
    let length = value.chars().count();
    if !(1..=80).contains(&length) || value.chars().any(char::is_control) {
        return Err(ProfileError::InvalidInput(
            "display name must contain 1-80 visible characters",
        ));
    }
    Ok(value.to_owned())
}

fn validate_bio(input: &str) -> Result<String, ProfileError> {
    if input.chars().count() > 280
        || input
            .chars()
            .any(|character| character.is_control() && character != '\n' && character != '\t')
    {
        return Err(ProfileError::InvalidInput(
            "bio must be at most 280 characters without control characters",
        ));
    }
    Ok(input.trim().to_owned())
}

fn validate_avatar_url(input: &str) -> Result<String, ProfileError> {
    let value = input.trim();
    if value.len() > 2048 {
        return Err(ProfileError::InvalidInput(
            "avatar URL must be at most 2048 bytes",
        ));
    }
    let parsed = Url::parse(value)
        .map_err(|_| ProfileError::InvalidInput("avatar URL must be an absolute HTTPS URL"))?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
    {
        return Err(ProfileError::InvalidInput(
            "avatar URL must use HTTPS without credentials or fragments",
        ));
    }
    if let Some(host) = parsed.host_str() {
        if host.eq_ignore_ascii_case("localhost")
            || host.ends_with(".localhost")
            || host.ends_with(".local")
        {
            return Err(ProfileError::InvalidInput(
                "avatar URL host is not permitted",
            ));
        }
        if let Ok(ip) = host.parse::<IpAddr>() {
            let forbidden = match ip {
                IpAddr::V4(address) => {
                    address.is_private()
                        || address.is_loopback()
                        || address.is_link_local()
                        || address.is_unspecified()
                        || address.is_broadcast()
                }
                IpAddr::V6(address) => {
                    address.is_loopback()
                        || address.is_unspecified()
                        || address.is_unique_local()
                        || address.is_unicast_link_local()
                        || address.is_multicast()
                }
            };
            if forbidden {
                return Err(ProfileError::InvalidInput(
                    "avatar URL host is not publicly routable",
                ));
            }
        }
    }
    Ok(parsed.to_string())
}

fn validate_locale(input: &str) -> Result<String, ProfileError> {
    let value = input.trim();
    let mut parts = value.split('-');
    let language = parts.next().unwrap_or_default();
    let region = parts.next();
    let valid_language =
        (2..=3).contains(&language.len()) && language.bytes().all(|byte| byte.is_ascii_lowercase());
    let valid_region = region
        .is_none_or(|part| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_uppercase()));
    if !valid_language || !valid_region || parts.next().is_some() {
        return Err(ProfileError::InvalidInput(
            "locale must be a language tag such as en or en-US",
        ));
    }
    Ok(value.to_owned())
}

fn validate_activity(input: &str) -> Result<String, ProfileError> {
    let value = input.trim();
    if value.chars().count() > 128 || value.chars().any(char::is_control) {
        return Err(ProfileError::InvalidInput(
            "activity must be at most 128 visible characters",
        ));
    }
    Ok(value.to_owned())
}

fn uuid_field(value: &Value, field: &str) -> Option<Uuid> {
    value
        .get(field)
        .and_then(Value::as_str)
        .and_then(|text| Uuid::parse_str(text).ok())
}

fn parse<T: for<'de> Deserialize<'de>>(value: Value) -> Result<T, ProfileError> {
    serde_json::from_value(value)
        .map_err(|error| ProfileError::InvalidStoredData(error.to_string()))
}

fn parse_list<T: for<'de> Deserialize<'de>>(values: Vec<Value>) -> Result<Vec<T>, ProfileError> {
    values.into_iter().map(parse).collect()
}

fn map_relationship_error(error: DatabaseError) -> ProfileError {
    match &error {
        DatabaseError::Driver(driver)
            if driver
                .as_database_error()
                .is_some_and(|database| database.code().as_deref() == Some("23505")) =>
        {
            ProfileError::Conflict
        }
        _ => ProfileError::Database(error),
    }
}

fn map_database_error(error: DatabaseError) -> ProfileError {
    match &error {
        DatabaseError::Driver(driver)
            if driver
                .as_database_error()
                .is_some_and(|database| database.code().as_deref() == Some("23505")) =>
        {
            ProfileError::UsernameUnavailable
        }
        _ => ProfileError::Database(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn username_validation_normalizes_case_and_rejects_reserved_shapes() {
        assert_eq!(
            validate_username(" Drift_User ").ok().as_deref(),
            Some("drift_user")
        );
        assert!(validate_username("ab").is_err());
        assert!(validate_username("_drift").is_err());
        assert!(validate_username("drift-user").is_err());
        assert!(validate_username("admin").is_err());
        assert!(validate_username(&"a".repeat(33)).is_err());
    }

    #[test]
    fn profile_fields_enforce_limits_and_reject_control_characters() {
        assert_eq!(
            validate_display_name(" Drift ").ok().as_deref(),
            Some("Drift")
        );
        assert!(validate_display_name("bad\nname").is_err());
        assert!(validate_bio(&"x".repeat(281)).is_err());
        assert!(validate_bio("hello\nworld").is_ok());
        assert!(validate_activity("playing\nsecret").is_err());
    }

    #[test]
    fn avatar_urls_require_public_https_without_credentials_or_fragments() {
        assert!(validate_avatar_url("https://cdn.example.test/avatar.webp").is_ok());
        assert!(validate_avatar_url("http://cdn.example.test/avatar.webp").is_err());
        assert!(validate_avatar_url("https://user:pass@cdn.example.test/a.webp").is_err());
        assert!(validate_avatar_url("https://localhost/avatar.webp").is_err());
        assert!(validate_avatar_url("https://127.0.0.1/avatar.webp").is_err());
        assert!(validate_avatar_url("https://cdn.example.test/a.webp#fragment").is_err());
    }

    #[test]
    fn locale_validation_accepts_language_and_region_tags() {
        assert!(validate_locale("en").is_ok());
        assert!(validate_locale("en-US").is_ok());
        assert!(validate_locale("eng-US").is_ok());
        assert!(validate_locale("EN-us").is_err());
        assert!(validate_locale("english").is_err());
    }

    #[tokio::test]
    #[ignore = "requires PostgreSQL; CI runs this against its PostgreSQL service"]
    async fn profile_relationship_privacy_preferences_and_presence_are_persisted()
    -> Result<(), Box<dyn std::error::Error>> {
        let database_url = std::env::var("DRIFT_TEST_DATABASE_URL")?;
        let database = Arc::new(crate::persistence::PgDatabase::connect(&database_url).await?);
        let identity = crate::identity::IdentityService::new(database.clone());
        let service = ProfileService::new(database.clone());

        let alice_email = format!("phase04-alice-{}@example.test", Uuid::new_v4());
        let bob_email = format!("phase04-bob-{}@example.test", Uuid::new_v4());
        let alice = identity
            .register(&alice_email, "Alice Original", "alice-password-long-enough")
            .await?;
        let bob = identity
            .register(&bob_email, "Bob Original", "bob-password-long-enough")
            .await?;
        let alice_id = alice.account.id;
        let bob_id = bob.account.id;

        let initial_profile = service.my_profile(alice_id).await?;
        assert_eq!(initial_profile.display_name, "Alice Original");
        assert_eq!(initial_profile.username.len(), 32);

        let alice_profile = service
            .update_profile(
                alice_id,
                "Alice_DRIFT",
                "Alice",
                "Building a better platform",
                Some("https://cdn.example.test/alice.webp"),
            )
            .await?;
        let bob_profile = service
            .update_profile(bob_id, "Bob_DRIFT", "Bob", "Hello from DRIFT", None)
            .await?;
        assert_eq!(alice_profile.username, "alice_drift");
        assert_eq!(bob_profile.username, "bob_drift");
        assert_eq!(
            alice_profile.avatar_url.as_deref(),
            Some("https://cdn.example.test/alice.webp")
        );
        assert_eq!(
            service.presence(alice_id, "alice_drift").await?.state,
            "offline"
        );
        assert!(matches!(
            service
                .update_profile(bob_id, "alice_drift", "Bob", "", None)
                .await,
            Err(ProfileError::UsernameUnavailable)
        ));
        assert_eq!(service.my_profile(bob_id).await?.username, "bob_drift");

        let bob_privacy = PrivacySettings {
            profile_visibility: ProfileVisibility::Public,
            contact_request_policy: ContactRequestPolicy::None,
            show_online_status: true,
            show_activity_status: true,
        };
        service.update_privacy(bob_id, bob_privacy.clone()).await?;
        assert!(matches!(
            service.send_request(alice_id, "bob_drift").await,
            Err(ProfileError::Conflict)
        ));
        let mut bob_privacy = bob_privacy;
        bob_privacy.contact_request_policy = ContactRequestPolicy::Everyone;
        service.update_privacy(bob_id, bob_privacy.clone()).await?;

        service.send_request(alice_id, "bob_drift").await?;
        assert_eq!(
            service.relationships(bob_id).await?.incoming_requests.len(),
            1
        );
        service
            .respond_request(bob_id, "alice_drift", false)
            .await?;
        assert!(
            service
                .relationships(alice_id)
                .await?
                .outgoing_requests
                .is_empty()
        );
        service.send_request(alice_id, "bob_drift").await?;
        let incoming = service.relationships(bob_id).await?;
        assert_eq!(incoming.incoming_requests.len(), 1);
        assert_eq!(incoming.incoming_requests[0].username, "alice_drift");
        service.respond_request(bob_id, "alice_drift", true).await?;
        assert_eq!(service.relationships(alice_id).await?.friends.len(), 1);

        let preferences = UserPreferences {
            locale: "en-US".to_owned(),
            theme: "dark".to_owned(),
            reduce_motion: true,
            compact_mode: true,
        };
        service
            .update_preferences(alice_id, preferences.clone())
            .await?;
        assert_eq!(service.preferences(alice_id).await?, preferences);

        let mut alice_privacy = service.privacy(alice_id).await?;
        alice_privacy.show_online_status = true;
        alice_privacy.show_activity_status = true;
        service
            .update_privacy(alice_id, alice_privacy.clone())
            .await?;

        let online = service
            .set_presence(alice_id, "online", Some("Building DRIFT"))
            .await?;
        assert_eq!(online.state, "online");
        let visible = service.presence(bob_id, "alice_drift").await?;
        assert_eq!(visible.state, "online");
        assert_eq!(visible.activity.as_deref(), Some("Building DRIFT"));

        alice_privacy.show_activity_status = false;
        service.update_privacy(alice_id, alice_privacy).await?;
        let hidden_activity = service.presence(bob_id, "alice_drift").await?;
        assert_eq!(hidden_activity.state, "online");
        assert_eq!(hidden_activity.activity, None);

        service.block_user(bob_id, "alice_drift").await?;
        assert!(service.public_profile(alice_id, "bob_drift").await.is_err());
        assert!(service.send_request(alice_id, "bob_drift").await.is_err());
        assert!(service.relationships(alice_id).await?.friends.is_empty());
        assert_eq!(service.blocked_users(bob_id).await?.len(), 1);
        service.unblock_user(bob_id, "alice_drift").await?;

        let mut private_settings = service.privacy(alice_id).await?;
        private_settings.profile_visibility = ProfileVisibility::Private;
        service.update_privacy(alice_id, private_settings).await?;
        assert!(matches!(
            service.public_profile(bob_id, "alice_drift").await,
            Err(ProfileError::NotFound)
        ));
        assert!(matches!(
            service.presence(bob_id, "alice_drift").await,
            Err(ProfileError::NotFound)
        ));
        assert_eq!(
            service
                .public_profile(alice_id, "alice_drift")
                .await?
                .account_id,
            alice_id
        );

        service.set_presence(alice_id, "offline", None).await?;
        assert_eq!(
            service.presence(alice_id, "alice_drift").await?.state,
            "offline"
        );

        let mut cleanup = database.begin().await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_accounts WHERE id IN ($1, $2)",
                vec![SqlValue::Uuid(alice_id), SqlValue::Uuid(bob_id)],
            )?)
            .await?;
        cleanup.commit().await?;
        Ok(())
    }
}
