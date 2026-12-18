//! Durable channel messaging, cursor pagination, replies, and author/moderator controls.
//!
//! Every read and mutation re-evaluates workspace membership and effective channel
//! permissions from PostgreSQL. Message content is never copied into audit metadata.
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;
use uuid::Uuid;

use crate::{
    channels::{ADMINISTRATOR, MANAGE_CHANNELS, MANAGE_MESSAGES, SEND_MESSAGES, VIEW_CHANNEL},
    persistence::{Database, DatabaseError, DatabaseTransaction, SqlStatement, SqlValue},
};

/// Maximum message body length in Unicode scalar values.
pub const MESSAGE_CONTENT_MAX: usize = 4_000;
/// Default number of messages returned by a timeline request.
pub const DEFAULT_MESSAGE_PAGE_SIZE: u32 = 50;
/// Maximum number of messages returned by a timeline request.
pub const MAX_MESSAGE_PAGE_SIZE: u32 = 100;

/// A channel message with a privacy-safe public author projection.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Message {
    /// Stable message identifier.
    pub id: Uuid,
    /// Owning workspace identifier.
    pub community_id: Uuid,
    /// Channel containing this message.
    pub channel_id: Uuid,
    /// Author account identifier.
    pub author_id: Uuid,
    /// Author's public username.
    pub author_username: String,
    /// Author's public display name.
    pub author_display_name: String,
    /// Message body; empty when the message has been deleted.
    pub content: String,
    /// Optional parent message in the same channel.
    pub reply_to_id: Option<Uuid>,
    /// Whether the body has been soft-deleted.
    pub deleted: bool,
    /// Message creation timestamp.
    pub created_at: String,
    /// Last successful edit timestamp, if edited.
    pub edited_at: Option<String>,
}

/// A bounded timeline page. Pass next_before as the next request's before cursor.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct MessagePage {
    /// Messages in chronological order.
    pub items: Vec<Message>,
    /// Cursor for the next older page; absent when the timeline is exhausted.
    pub next_before: Option<Uuid>,
}

/// Errors from channel messaging operations.
#[derive(Debug, Error)]
pub enum MessageError {
    /// Message input failed validation.
    #[error("invalid message input: {0}")]
    InvalidInput(&'static str),
    /// The channel or message is unavailable to this account.
    #[error("message resource was not found")]
    NotFound,
    /// The account lacks permission for the requested operation.
    #[error("message operation is not permitted")]
    Forbidden,
    /// A message state or idempotency key conflicts with the request.
    #[error("message state conflicts with the requested operation")]
    Conflict,
    /// PostgreSQL or the persistence adapter failed.
    #[error(transparent)]
    Database(#[from] DatabaseError),
    /// Stored message data violated the response contract.
    #[error("stored message data is invalid: {0}")]
    InvalidStoredData(String),
}

/// Database-backed channel messaging service.
pub struct MessageService {
    database: Arc<dyn Database>,
}

impl MessageService {
    /// Construct the service over the shared platform persistence contract.
    #[must_use]
    pub fn new(database: Arc<dyn Database>) -> Self {
        Self { database }
    }

    /// Persist a message with a client-generated idempotency key.
    ///
    /// Repeating the same nonce and payload returns the original message. Reusing
    /// a nonce with different content or reply target returns Conflict.
    pub async fn send(
        &self,
        account_id: Uuid,
        slug: &str,
        channel_id: Uuid,
        client_nonce: Uuid,
        content: &str,
        reply_to_id: Option<Uuid>,
    ) -> Result<Message, MessageError> {
        let content = validate_content(content)?;
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let channel = channel_context(&mut *tx, &slug, channel_id, account_id).await?;
        require_readable(&channel)?;
        if !can_send(&channel) {
            return Err(MessageError::Forbidden);
        }
        if let Some(parent_id) = reply_to_id {
            let parent = tx.fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('id', id) FROM drift_messages WHERE community_id = $1 AND channel_id = $2 AND id = $3",
                vec![SqlValue::Uuid(channel.community_id), SqlValue::Uuid(channel_id), SqlValue::Uuid(parent_id)],
            )?).await?;
            if parent.is_none() {
                return Err(MessageError::InvalidInput(
                    "reply target must be a message in this channel",
                ));
            }
        }
        let id = Uuid::new_v4();
        let fingerprint = request_fingerprint(&content, reply_to_id);
        let fingerprint_hex = fingerprint
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let row = tx.fetch_optional_json(SqlStatement::new(
            "INSERT INTO drift_messages (id, community_id, channel_id, author_id, client_nonce, reply_to_id, content, idempotency_fingerprint) VALUES ($1, $2, $3, $4, $5, NULLIF($6, '')::UUID, $7, $8) ON CONFLICT (channel_id, author_id, client_nonce) DO NOTHING RETURNING jsonb_build_object('id', id, 'community_id', community_id, 'channel_id', channel_id, 'author_id', author_id, 'reply_to_id', reply_to_id, 'content', content, 'fingerprint', encode(idempotency_fingerprint, 'hex'), 'deleted', FALSE, 'created_at', created_at::TEXT, 'edited_at', NULL::TEXT)",
            vec![
                SqlValue::Uuid(id), SqlValue::Uuid(channel.community_id), SqlValue::Uuid(channel_id),
                SqlValue::Uuid(account_id), SqlValue::Uuid(client_nonce),
                SqlValue::Text(reply_to_id.map_or_else(String::new, |value| value.to_string())),
                SqlValue::Text(content.clone()),
                SqlValue::Bytes(fingerprint.to_vec()),
            ],
        )?).await?;
        let (row, created) = if let Some(row) = row {
            (row, true)
        } else {
            let existing = tx.fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('id', id, 'community_id', community_id, 'channel_id', channel_id, 'author_id', author_id, 'reply_to_id', reply_to_id, 'content', content, 'fingerprint', encode(idempotency_fingerprint, 'hex'), 'deleted', deleted_at IS NOT NULL, 'created_at', created_at::TEXT, 'edited_at', edited_at::TEXT) FROM drift_messages WHERE channel_id = $1 AND author_id = $2 AND client_nonce = $3",
                vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(account_id), SqlValue::Uuid(client_nonce)],
            )?).await?.ok_or(MessageError::Conflict)?;
            if string_field(&existing, "fingerprint")? != fingerprint_hex {
                return Err(MessageError::Conflict);
            }
            (existing, false)
        };
        let message_id = uuid_field(&row, "id")?;
        if created {
            record_audit(
                &mut *tx,
                channel.community_id,
                channel_id,
                message_id,
                account_id,
                "message.created",
            )
            .await?;
        }
        let message = load_message(&mut *tx, message_id).await?;
        tx.commit().await?;
        Ok(message)
    }

    /// Read a channel timeline using an opaque message-ID cursor.
    pub async fn list(
        &self,
        account_id: Uuid,
        slug: &str,
        channel_id: Uuid,
        before: Option<Uuid>,
        limit: Option<u32>,
    ) -> Result<MessagePage, MessageError> {
        let limit = limit.unwrap_or(DEFAULT_MESSAGE_PAGE_SIZE);
        if !(1..=MAX_MESSAGE_PAGE_SIZE).contains(&limit) {
            return Err(MessageError::InvalidInput(
                "message page size must be between 1 and 100",
            ));
        }
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let channel = channel_context(&mut *tx, &slug, channel_id, account_id).await?;
        require_readable(&channel)?;
        let sql = if before.is_some() {
            "SELECT jsonb_build_object('id', m.id, 'community_id', m.community_id, 'channel_id', m.channel_id, 'author_id', m.author_id, 'author_username', p.username, 'author_display_name', a.display_name, 'content', m.content, 'reply_to_id', m.reply_to_id, 'deleted', m.deleted_at IS NOT NULL, 'created_at', m.created_at::TEXT, 'edited_at', m.edited_at::TEXT) FROM drift_messages m JOIN drift_accounts a ON a.id = m.author_id JOIN drift_user_profiles p ON p.account_id = m.author_id WHERE m.channel_id = $1 AND (m.created_at, m.id) < (SELECT cursor.created_at, cursor.id FROM drift_messages cursor WHERE cursor.channel_id = $1 AND cursor.id = $2) ORDER BY m.created_at DESC, m.id DESC LIMIT $3"
        } else {
            "SELECT jsonb_build_object('id', m.id, 'community_id', m.community_id, 'channel_id', m.channel_id, 'author_id', m.author_id, 'author_username', p.username, 'author_display_name', a.display_name, 'content', m.content, 'reply_to_id', m.reply_to_id, 'deleted', m.deleted_at IS NOT NULL, 'created_at', m.created_at::TEXT, 'edited_at', m.edited_at::TEXT) FROM drift_messages m JOIN drift_accounts a ON a.id = m.author_id JOIN drift_user_profiles p ON p.account_id = m.author_id WHERE m.channel_id = $1 ORDER BY m.created_at DESC, m.id DESC LIMIT $2"
        };
        let parameters = if let Some(before) = before {
            vec![
                SqlValue::Uuid(channel_id),
                SqlValue::Uuid(before),
                SqlValue::I64(i64::from(limit) + 1),
            ]
        } else {
            vec![
                SqlValue::Uuid(channel_id),
                SqlValue::I64(i64::from(limit) + 1),
            ]
        };
        let mut rows = tx
            .fetch_all_json(SqlStatement::new(sql, parameters)?)
            .await?;
        if before.is_some() && rows.is_empty() {
            let cursor_exists = tx.fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('id', id) FROM drift_messages WHERE channel_id = $1 AND id = $2",
                vec![SqlValue::Uuid(channel_id), SqlValue::Uuid(before.unwrap_or(Uuid::nil()))],
            )?).await?;
            if cursor_exists.is_none() {
                return Err(MessageError::InvalidInput(
                    "before cursor must identify a message in this channel",
                ));
            }
        }
        let has_more = rows.len() > limit as usize;
        if has_more {
            rows.truncate(limit as usize);
        }
        let mut items = rows
            .into_iter()
            .map(parse_message)
            .collect::<Result<Vec<_>, _>>()?;
        items.reverse();
        let next_before = if has_more {
            items.first().map(|item| item.id)
        } else {
            None
        };
        tx.rollback().await?;
        Ok(MessagePage { items, next_before })
    }

    /// Edit a message as its author or a member with MANAGE_MESSAGES.
    pub async fn edit(
        &self,
        account_id: Uuid,
        slug: &str,
        channel_id: Uuid,
        message_id: Uuid,
        content: &str,
    ) -> Result<Message, MessageError> {
        let content = validate_content(content)?;
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let channel = channel_context(&mut *tx, &slug, channel_id, account_id).await?;
        require_readable(&channel)?;
        let existing = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('author_id', author_id, 'deleted', deleted_at IS NOT NULL) FROM drift_messages WHERE community_id = $1 AND channel_id = $2 AND id = $3 FOR UPDATE",
            vec![SqlValue::Uuid(channel.community_id), SqlValue::Uuid(channel_id), SqlValue::Uuid(message_id)],
        )?).await?.ok_or(MessageError::NotFound)?;
        if bool_field(&existing, "deleted")? {
            return Err(MessageError::Conflict);
        }
        if uuid_field(&existing, "author_id")? != account_id
            && !has_permission(&channel, MANAGE_MESSAGES)
        {
            return Err(MessageError::Forbidden);
        }
        tx.execute(SqlStatement::new(
            "UPDATE drift_messages SET content = $1, edited_at = CURRENT_TIMESTAMP WHERE id = $2 AND channel_id = $3 AND deleted_at IS NULL",
            vec![SqlValue::Text(content), SqlValue::Uuid(message_id), SqlValue::Uuid(channel_id)],
        )?).await?;
        record_audit(
            &mut *tx,
            channel.community_id,
            channel_id,
            message_id,
            account_id,
            "message.edited",
        )
        .await?;
        let message = load_message(&mut *tx, message_id).await?;
        tx.commit().await?;
        Ok(message)
    }

    /// Soft-delete a message as its author or a member with MANAGE_MESSAGES.
    pub async fn delete(
        &self,
        account_id: Uuid,
        slug: &str,
        channel_id: Uuid,
        message_id: Uuid,
    ) -> Result<(), MessageError> {
        let slug = validate_slug(slug)?;
        let mut tx = self.database.begin().await?;
        let channel = channel_context(&mut *tx, &slug, channel_id, account_id).await?;
        require_readable(&channel)?;
        let existing = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('author_id', author_id, 'deleted', deleted_at IS NOT NULL) FROM drift_messages WHERE community_id = $1 AND channel_id = $2 AND id = $3 FOR UPDATE",
            vec![SqlValue::Uuid(channel.community_id), SqlValue::Uuid(channel_id), SqlValue::Uuid(message_id)],
        )?).await?.ok_or(MessageError::NotFound)?;
        if bool_field(&existing, "deleted")? {
            return Err(MessageError::NotFound);
        }
        if uuid_field(&existing, "author_id")? != account_id
            && !has_permission(&channel, MANAGE_MESSAGES)
        {
            return Err(MessageError::Forbidden);
        }
        tx.execute(SqlStatement::new(
            "UPDATE drift_messages SET content = '', deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL",
            vec![SqlValue::Uuid(message_id), SqlValue::Uuid(channel_id)],
        )?).await?;
        record_audit(
            &mut *tx,
            channel.community_id,
            channel_id,
            message_id,
            account_id,
            "message.deleted",
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
}

struct ChannelContext {
    community_id: Uuid,
    kind: String,
    archived: bool,
    community_active: bool,
    member: bool,
    owner: bool,
    base: i64,
    allow: i64,
    deny: i64,
}

async fn channel_context(
    tx: &mut dyn DatabaseTransaction,
    slug: &str,
    channel_id: Uuid,
    account_id: Uuid,
) -> Result<ChannelContext, MessageError> {
    let row = tx.fetch_optional_json(SqlStatement::new(
        "SELECT jsonb_build_object('community_id', c.id, 'kind', ch.kind, 'archived', ch.archived, 'community_active', c.status = 'active', 'member', cm.account_id IS NOT NULL, 'owner', c.owner_id = $3, 'base', COALESCE((SELECT bit_or(r.permissions) FROM drift_community_roles r LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $3 WHERE r.community_id = c.id AND (r.is_default OR mr.account_id IS NOT NULL)), 0) | CASE WHEN cm.role = 'admin' THEN 2047 ELSE 0 END, 'allow', COALESCE((SELECT bit_or(o.allow_permissions) FROM drift_channel_role_overrides o JOIN drift_community_roles r ON r.id = o.role_id LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $3 WHERE o.channel_id = ch.id AND (r.is_default OR mr.account_id IS NOT NULL)), 0), 'deny', COALESCE((SELECT bit_or(o.deny_permissions) FROM drift_channel_role_overrides o JOIN drift_community_roles r ON r.id = o.role_id LEFT JOIN drift_member_roles mr ON mr.role_id = r.id AND mr.account_id = $3 WHERE o.channel_id = ch.id AND (r.is_default OR mr.account_id IS NOT NULL)), 0)) FROM drift_channels ch JOIN drift_communities c ON c.id = ch.community_id LEFT JOIN drift_community_members cm ON cm.community_id = c.id AND cm.account_id = $3 WHERE c.slug = $1 AND ch.id = $2 FOR SHARE OF c, ch",
        vec![SqlValue::Text(slug.to_owned()), SqlValue::Uuid(channel_id), SqlValue::Uuid(account_id)],
    )?).await?.ok_or(MessageError::NotFound)?;
    Ok(ChannelContext {
        community_id: uuid_field(&row, "community_id")?,
        kind: string_field(&row, "kind")?,
        archived: bool_field(&row, "archived")?,
        community_active: bool_field(&row, "community_active")?,
        member: bool_field(&row, "member")?,
        owner: bool_field(&row, "owner")?,
        base: i64_field(&row, "base")?,
        allow: i64_field(&row, "allow")?,
        deny: i64_field(&row, "deny")?,
    })
}

fn require_readable(channel: &ChannelContext) -> Result<(), MessageError> {
    if !channel.community_active || channel.archived || !channel.member {
        return Err(MessageError::NotFound);
    }
    if !has_permission(channel, VIEW_CHANNEL) {
        return Err(MessageError::NotFound);
    }
    Ok(())
}

fn has_permission(channel: &ChannelContext, permission: i64) -> bool {
    if channel.owner || channel.base & ADMINISTRATOR != 0 {
        return true;
    }
    if permission == VIEW_CHANNEL && channel.base & MANAGE_CHANNELS != 0 {
        return true;
    }
    let effective = (channel.base & !channel.deny) | channel.allow;
    effective & permission == permission
}

fn can_send(channel: &ChannelContext) -> bool {
    if channel.kind == "voice" {
        return false;
    }
    has_permission(channel, SEND_MESSAGES)
        && (channel.kind != "announcement" || has_permission(channel, MANAGE_MESSAGES))
}

async fn load_message(
    tx: &mut dyn DatabaseTransaction,
    message_id: Uuid,
) -> Result<Message, MessageError> {
    let row = tx.fetch_optional_json(SqlStatement::new(
        "SELECT jsonb_build_object('id', m.id, 'community_id', m.community_id, 'channel_id', m.channel_id, 'author_id', m.author_id, 'author_username', p.username, 'author_display_name', a.display_name, 'content', m.content, 'reply_to_id', m.reply_to_id, 'deleted', m.deleted_at IS NOT NULL, 'created_at', m.created_at::TEXT, 'edited_at', m.edited_at::TEXT) FROM drift_messages m JOIN drift_accounts a ON a.id = m.author_id JOIN drift_user_profiles p ON p.account_id = m.author_id WHERE m.id = $1",
        vec![SqlValue::Uuid(message_id)],
    )?).await?.ok_or(MessageError::NotFound)?;
    parse_message(row)
}

async fn record_audit(
    tx: &mut dyn DatabaseTransaction,
    community_id: Uuid,
    channel_id: Uuid,
    message_id: Uuid,
    actor_id: Uuid,
    action: &str,
) -> Result<(), MessageError> {
    tx.execute(SqlStatement::new(
        "INSERT INTO drift_message_audit_events (id, community_id, channel_id, message_id, actor_id, action, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        vec![SqlValue::Uuid(Uuid::new_v4()), SqlValue::Uuid(community_id), SqlValue::Uuid(channel_id), SqlValue::Uuid(message_id), SqlValue::Uuid(actor_id), SqlValue::Text(action.to_owned()), SqlValue::Json(json!({}))],
    )?).await?;
    Ok(())
}

fn parse_message(value: Value) -> Result<Message, MessageError> {
    Ok(Message {
        id: uuid_field(&value, "id")?,
        community_id: uuid_field(&value, "community_id")?,
        channel_id: uuid_field(&value, "channel_id")?,
        author_id: uuid_field(&value, "author_id")?,
        author_username: string_field(&value, "author_username")?,
        author_display_name: string_field(&value, "author_display_name")?,
        content: string_field(&value, "content")?,
        reply_to_id: optional_uuid(&value, "reply_to_id")?,
        deleted: bool_field(&value, "deleted")?,
        created_at: string_field(&value, "created_at")?,
        edited_at: optional_string(&value, "edited_at")?,
    })
}

fn request_fingerprint(content: &str, reply_to_id: Option<Uuid>) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(content.as_bytes());
    digest.update([0]);
    if let Some(reply_to_id) = reply_to_id {
        digest.update(reply_to_id.as_bytes());
    } else {
        digest.update([0; 16]);
    }
    digest.finalize().into()
}

fn validate_content(value: &str) -> Result<String, MessageError> {
    let value = value.trim();
    let length = value.chars().count();
    if length == 0
        || length > MESSAGE_CONTENT_MAX
        || value
            .chars()
            .any(|character| character.is_control() && character != '\n' && character != '\t')
    {
        return Err(MessageError::InvalidInput(
            "message content must contain 1-4000 visible characters",
        ));
    }
    Ok(value.to_owned())
}

fn validate_slug(value: &str) -> Result<String, MessageError> {
    let value = value.trim();
    if !(3..=48).contains(&value.len())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value.as_bytes()[value.len() - 1].is_ascii_alphanumeric()
    {
        return Err(MessageError::InvalidInput("workspace slug is invalid"));
    }
    Ok(value.to_owned())
}

fn uuid_field(value: &Value, key: &str) -> Result<Uuid, MessageError> {
    value
        .get(key)
        .and_then(Value::as_str)
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(|| {
            MessageError::InvalidStoredData(format!("missing or invalid UUID field {key}"))
        })
}
fn optional_uuid(value: &Value, key: &str) -> Result<Option<Uuid>, MessageError> {
    match value.get(key) {
        Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Uuid::parse_str(value)
            .map(Some)
            .map_err(|_| MessageError::InvalidStoredData(format!("invalid UUID field {key}"))),
        _ => Err(MessageError::InvalidStoredData(format!(
            "missing optional UUID field {key}"
        ))),
    }
}
fn string_field(value: &Value, key: &str) -> Result<String, MessageError> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| MessageError::InvalidStoredData(format!("missing string field {key}")))
}
fn optional_string(value: &Value, key: &str) -> Result<Option<String>, MessageError> {
    match value.get(key) {
        Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        _ => Err(MessageError::InvalidStoredData(format!(
            "missing optional string field {key}"
        ))),
    }
}
fn bool_field(value: &Value, key: &str) -> Result<bool, MessageError> {
    value
        .get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| MessageError::InvalidStoredData(format!("missing boolean field {key}")))
}
fn i64_field(value: &Value, key: &str) -> Result<i64, MessageError> {
    value
        .get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| MessageError::InvalidStoredData(format!("missing integer field {key}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_message_body_and_preserves_newlines() {
        assert_eq!(
            validate_content("  hello\nworld  ").ok().as_deref(),
            Some("hello\nworld")
        );
        assert!(validate_content("  ").is_err());
        assert!(validate_content("bad\u{0007}body").is_err());
        assert!(validate_content(&"x".repeat(MESSAGE_CONTENT_MAX + 1)).is_err());
        assert!(validate_content(&"x".repeat(MESSAGE_CONTENT_MAX)).is_ok());
    }

    #[test]
    fn channel_permission_inheritance_obeys_deny_then_allow() {
        let context = ChannelContext {
            community_id: Uuid::nil(),
            kind: "text".into(),
            archived: false,
            community_active: true,
            member: true,
            owner: false,
            base: VIEW_CHANNEL | SEND_MESSAGES,
            allow: 0,
            deny: VIEW_CHANNEL,
        };
        assert!(!has_permission(&context, VIEW_CHANNEL));
        let allowed = ChannelContext {
            allow: VIEW_CHANNEL,
            ..context
        };
        assert!(has_permission(&allowed, VIEW_CHANNEL));
    }

    #[test]
    fn voice_and_announcement_channels_apply_distinct_send_policy() {
        let base = ChannelContext {
            community_id: Uuid::nil(),
            kind: "text".into(),
            archived: false,
            community_active: true,
            member: true,
            owner: false,
            base: VIEW_CHANNEL | SEND_MESSAGES,
            allow: 0,
            deny: 0,
        };
        assert!(can_send(&base));
        let voice = ChannelContext {
            kind: "voice".into(),
            ..base
        };
        assert!(!can_send(&voice));
        let announcement = ChannelContext {
            kind: "announcement".into(),
            ..base
        };
        assert!(!can_send(&announcement));
        let publisher = ChannelContext {
            base: VIEW_CHANNEL | SEND_MESSAGES | MANAGE_MESSAGES,
            ..announcement
        };
        assert!(can_send(&publisher));
    }

    #[test]
    fn workspace_owner_and_administrator_bypass_channel_policy() {
        let context = ChannelContext {
            community_id: Uuid::nil(),
            kind: "text".into(),
            archived: false,
            community_active: true,
            member: true,
            owner: true,
            base: 0,
            allow: 0,
            deny: VIEW_CHANNEL | SEND_MESSAGES,
        };
        assert!(has_permission(&context, VIEW_CHANNEL));
        let admin = ChannelContext {
            owner: false,
            base: ADMINISTRATOR,
            ..context
        };
        assert!(has_permission(&admin, SEND_MESSAGES));
    }

    #[test]
    fn slug_and_page_size_validation_are_bounded() {
        assert!(validate_slug("my-space").is_ok());
        assert!(validate_slug("UpperCase").is_err());
        assert!(!(1..=MAX_MESSAGE_PAGE_SIZE).contains(&0));
        assert!((1..=MAX_MESSAGE_PAGE_SIZE).contains(&MAX_MESSAGE_PAGE_SIZE));
        assert!(!(1..=MAX_MESSAGE_PAGE_SIZE).contains(&(MAX_MESSAGE_PAGE_SIZE + 1)));
    }

    #[tokio::test]
    #[ignore = "requires PostgreSQL; CI runs this against its PostgreSQL service"]
    async fn channel_messages_persist_paginate_edit_delete_and_enforce_access()
    -> Result<(), Box<dyn std::error::Error>> {
        use crate::{
            channels::{ChannelKind, ChannelService, CreateChannelInput},
            communities::{CommunityService, CommunityVisibility},
            identity::IdentityService,
            persistence::PgDatabase,
        };
        let database_url = std::env::var("DRIFT_TEST_DATABASE_URL")?;
        let database = Arc::new(PgDatabase::connect(&database_url).await?);
        let identity = IdentityService::new(database.clone());
        let communities = CommunityService::new(database.clone());
        let channels = ChannelService::new(database.clone());
        let messages = MessageService::new(database.clone());
        let owner = identity
            .register(
                &format!("phase07-owner-{}@example.test", Uuid::new_v4()),
                "Message Owner",
                "owner-password-long-enough",
            )
            .await?;
        let member = identity
            .register(
                &format!("phase07-member-{}@example.test", Uuid::new_v4()),
                "Message Member",
                "member-password-long-enough",
            )
            .await?;
        let owner_id = owner.account.id;
        let member_id = member.account.id;
        let slug = format!("phase07-{}", Uuid::new_v4().simple());
        let community = communities
            .create(
                owner_id,
                "Messaging Workspace",
                &slug,
                "Phase 07 integration fixture",
                CommunityVisibility::Public,
            )
            .await?;
        communities.join(member_id, &slug).await?;
        let channel = channels
            .create_channel(
                owner_id,
                &slug,
                CreateChannelInput {
                    name: "general".into(),
                    topic: "Messaging test".into(),
                    kind: ChannelKind::Text,
                    category_id: None,
                    position: 0,
                },
            )
            .await?;
        let nonce = Uuid::new_v4();
        let first = messages
            .send(
                member_id,
                &slug,
                channel.id,
                nonce,
                "first durable message",
                None,
            )
            .await?;
        assert_eq!(first.content, "first durable message");
        let replay = messages
            .send(
                member_id,
                &slug,
                channel.id,
                nonce,
                "first durable message",
                None,
            )
            .await?;
        assert_eq!(replay.id, first.id);
        assert!(matches!(
            messages
                .send(
                    member_id,
                    &slug,
                    channel.id,
                    nonce,
                    "different payload",
                    None
                )
                .await,
            Err(MessageError::Conflict)
        ));
        let second = messages
            .send(
                member_id,
                &slug,
                channel.id,
                Uuid::new_v4(),
                "reply message",
                Some(first.id),
            )
            .await?;
        let page = messages
            .list(member_id, &slug, channel.id, None, Some(1))
            .await?;
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].id, second.id);
        assert_eq!(page.next_before, Some(second.id));
        let older = messages
            .list(member_id, &slug, channel.id, page.next_before, Some(10))
            .await?;
        assert_eq!(older.items.len(), 1);
        assert_eq!(older.items[0].id, first.id);
        let edited = messages
            .edit(
                member_id,
                &slug,
                channel.id,
                first.id,
                "edited durable message",
            )
            .await?;
        assert_eq!(edited.content, "edited durable message");
        let retry_after_edit = messages
            .send(
                member_id,
                &slug,
                channel.id,
                nonce,
                "first durable message",
                None,
            )
            .await?;
        assert_eq!(retry_after_edit.id, first.id);
        assert_eq!(retry_after_edit.content, "edited durable message");
        assert!(
            messages
                .delete(owner_id, &slug, channel.id, first.id)
                .await
                .is_ok()
        );
        let deleted = messages
            .list(member_id, &slug, channel.id, None, Some(10))
            .await?;
        assert!(deleted.items.iter().any(|message| message.id == first.id
            && message.deleted
            && message.content.is_empty()));
        assert!(matches!(
            messages
                .list(Uuid::new_v4(), &slug, channel.id, None, None)
                .await,
            Err(MessageError::NotFound)
        ));

        let mut cleanup = database.begin().await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_message_audit_events WHERE community_id = $1",
                vec![SqlValue::Uuid(community.id)],
            )?)
            .await?;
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
