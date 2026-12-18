//! Durable, recipient-scoped in-app notification inbox.
//!
//! Notifications are persisted in PostgreSQL. Realtime delivery is deliberately
//! treated as a best-effort projection; the inbox remains the source of truth.
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use uuid::Uuid;

use crate::persistence::{Database, DatabaseError, DatabaseTransaction, SqlStatement, SqlValue};

pub const DEFAULT_NOTIFICATION_PAGE_SIZE: u32 = 30;
pub const MAX_NOTIFICATION_PAGE_SIZE: u32 = 100;
const MAX_PAYLOAD_BYTES: usize = 8 * 1024;
const MAX_MUTED_TYPES: usize = 64;

/// Durable notification record returned to its recipient.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Notification {
    pub id: Uuid,
    pub actor_account_id: Option<Uuid>,
    pub notification_type: String,
    pub resource_type: String,
    pub resource_id: Option<Uuid>,
    pub payload: Value,
    pub created_at: String,
    pub read_at: Option<String>,
}

/// Cursor-paginated inbox. Items are ordered newest first.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct NotificationPage {
    pub items: Vec<Notification>,
    pub next_before: Option<Uuid>,
    pub unread_count: u64,
}

/// Per-account in-app notification preferences.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct NotificationPreferences {
    pub in_app_enabled: bool,
    pub muted_types: Vec<String>,
}

/// Input for a trusted domain service creating a notification.
#[derive(Clone, Debug)]
pub struct CreateNotification {
    pub recipient_account_id: Uuid,
    pub actor_account_id: Option<Uuid>,
    pub notification_type: String,
    pub resource_type: String,
    pub resource_id: Option<Uuid>,
    pub payload: Value,
    /// Stable per-recipient key for retry-safe delivery; optional.
    pub dedupe_key: Option<String>,
}

#[derive(Debug, Error)]
pub enum NotificationError {
    #[error("invalid notification input: {0}")]
    InvalidInput(&'static str),
    #[error("notification was not found")]
    NotFound,
    #[error(transparent)]
    Database(#[from] DatabaseError),
    #[error("stored notification data is invalid: {0}")]
    InvalidStoredData(String),
}

/// PostgreSQL-backed durable inbox service.
pub struct NotificationService {
    database: Arc<dyn Database>,
}

impl NotificationService {
    #[must_use]
    pub fn new(database: Arc<dyn Database>) -> Self {
        Self { database }
    }

    /// Insert a notification atomically. Duplicate dedupe keys return the original row.
    pub async fn create(&self, input: CreateNotification) -> Result<Notification, NotificationError> {
        validate_token(&input.notification_type, 64)?;
        validate_token(&input.resource_type, 64)?;
        if input.payload.as_object().is_none() || input.payload.to_string().len() > MAX_PAYLOAD_BYTES {
            return Err(NotificationError::InvalidInput("payload must be a JSON object no larger than 8 KiB"));
        }
        if input.dedupe_key.as_ref().is_some_and(|key| key.is_empty() || key.len() > 200) {
            return Err(NotificationError::InvalidInput("dedupe key must contain 1 to 200 bytes"));
        }

        let mut tx = self.database.begin().await?;
        let prefs = tx.fetch_optional_json(SqlStatement::new(
            "SELECT to_jsonb(p) FROM drift_notification_preferences p WHERE p.account_id = $1",
            vec![SqlValue::Uuid(input.recipient_account_id)],
        )?).await?;
        if prefs.as_ref().is_some_and(|value| {
            value.get("in_app_enabled").and_then(Value::as_bool) == Some(false)
                || value.get("muted_types").and_then(Value::as_array)
                    .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(&input.notification_type)))
        }) {
            tx.commit().await?;
            return Err(NotificationError::InvalidInput("recipient has disabled this notification type"));
        }

        let row = tx.fetch_optional_json(SqlStatement::new(
            "INSERT INTO drift_notifications (id, recipient_account_id, actor_account_id, notification_type, resource_type, resource_id, payload, dedupe_key) VALUES ($1,$2,NULLIF($3,'')::UUID,$4,$5,NULLIF($6,'')::UUID,$7,NULLIF($8,'')) ON CONFLICT (recipient_account_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING jsonb_build_object('id', id, 'actor_account_id', actor_account_id, 'notification_type', notification_type, 'resource_type', resource_type, 'resource_id', resource_id, 'payload', payload, 'created_at', created_at::TEXT, 'read_at', read_at::TEXT)",
            vec![
                SqlValue::Uuid(Uuid::new_v4()), SqlValue::Uuid(input.recipient_account_id),
                input.actor_account_id.map_or_else(|| SqlValue::Text(String::new()), SqlValue::Uuid),
                SqlValue::Text(input.notification_type.clone()), SqlValue::Text(input.resource_type),
                input.resource_id.map_or_else(|| SqlValue::Text(String::new()), SqlValue::Uuid),
                SqlValue::Json(input.payload), input.dedupe_key.clone().map_or_else(|| SqlValue::Text(String::new()), SqlValue::Text),
            ],
        )?).await?;

        let row = match row {
            Some(row) => row,
            None => tx.fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('id', id, 'actor_account_id', actor_account_id, 'notification_type', notification_type, 'resource_type', resource_type, 'resource_id', resource_id, 'payload', payload, 'created_at', created_at::TEXT, 'read_at', read_at::TEXT) FROM drift_notifications WHERE recipient_account_id = $1 AND dedupe_key = $2",
                vec![SqlValue::Uuid(input.recipient_account_id), SqlValue::Text(input.dedupe_key.clone().unwrap_or_default())],
            )?).await?.ok_or(NotificationError::InvalidStoredData("deduplicated notification disappeared".into()))?,
        };
        let notification = parse_notification(row)?;
        tx.commit().await?;
        Ok(notification)
    }

    /// Read only the authenticated recipient's inbox with stable timestamp/ID cursor ordering.
    pub async fn list(&self, recipient: Uuid, before: Option<Uuid>, limit: Option<u32>) -> Result<NotificationPage, NotificationError> {
        let limit = limit.unwrap_or(DEFAULT_NOTIFICATION_PAGE_SIZE);
        if !(1..=MAX_NOTIFICATION_PAGE_SIZE).contains(&limit) {
            return Err(NotificationError::InvalidInput("page size must be between 1 and 100"));
        }
        let mut tx = self.database.begin().await?;
        let sql = if before.is_some() {
            "SELECT jsonb_build_object('id', n.id, 'actor_account_id', n.actor_account_id, 'notification_type', n.notification_type, 'resource_type', n.resource_type, 'resource_id', n.resource_id, 'payload', n.payload, 'created_at', n.created_at::TEXT, 'read_at', n.read_at::TEXT) FROM drift_notifications n WHERE n.recipient_account_id = $1 AND (n.created_at,n.id) < (SELECT c.created_at,c.id FROM drift_notifications c WHERE c.recipient_account_id=$1 AND c.id=$2) ORDER BY n.created_at DESC,n.id DESC LIMIT $3"
        } else {
            "SELECT jsonb_build_object('id', n.id, 'actor_account_id', n.actor_account_id, 'notification_type', n.notification_type, 'resource_type', n.resource_type, 'resource_id', n.resource_id, 'payload', n.payload, 'created_at', n.created_at::TEXT, 'read_at', n.read_at::TEXT) FROM drift_notifications n WHERE n.recipient_account_id = $1 ORDER BY n.created_at DESC,n.id DESC LIMIT $2"
        };
        let params = if let Some(cursor) = before {
            vec![SqlValue::Uuid(recipient), SqlValue::Uuid(cursor), SqlValue::I64(i64::from(limit)+1)]
        } else { vec![SqlValue::Uuid(recipient), SqlValue::I64(i64::from(limit)+1)] };
        let mut rows = tx.fetch_all_json(SqlStatement::new(sql, params)?).await?;
        let has_more = rows.len() > limit as usize;
        if has_more { rows.truncate(limit as usize); }
        let mut items = rows.into_iter().map(parse_notification).collect::<Result<Vec<_>,_>>()?;
        let next_before = if has_more { items.last().map(|item| item.id) } else { None };
        let count = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('count', count(*)) FROM drift_notifications WHERE recipient_account_id=$1 AND read_at IS NULL",
            vec![SqlValue::Uuid(recipient)],
        )?).await?.and_then(|v| v.get("count").and_then(Value::as_u64)).unwrap_or(0);
        tx.rollback().await?;
        Ok(NotificationPage { items, next_before, unread_count: count })
    }

    /// Mark one notification read, constrained by recipient ownership.
    pub async fn mark_read(&self, recipient: Uuid, notification_id: Uuid) -> Result<(), NotificationError> {
        let mut tx = self.database.begin().await?;
        let changed = tx.execute(SqlStatement::new(
            "UPDATE drift_notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND recipient_account_id=$2",
            vec![SqlValue::Uuid(notification_id), SqlValue::Uuid(recipient)],
        )?).await?;
        if changed == 0 { return Err(NotificationError::NotFound); }
        tx.commit().await?;
        Ok(())
    }

    /// Mark all of the recipient's unread notifications read.
    pub async fn mark_all_read(&self, recipient: Uuid) -> Result<u64, NotificationError> {
        let mut tx = self.database.begin().await?;
        let changed = tx.execute(SqlStatement::new(
            "UPDATE drift_notifications SET read_at=now() WHERE recipient_account_id=$1 AND read_at IS NULL",
            vec![SqlValue::Uuid(recipient)],
        )?).await?;
        tx.commit().await?;
        Ok(changed)
    }

    pub async fn preferences(&self, account: Uuid) -> Result<NotificationPreferences, NotificationError> {
        let mut tx = self.database.begin().await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('in_app_enabled',in_app_enabled,'muted_types',to_jsonb(muted_types)) FROM drift_notification_preferences WHERE account_id=$1",
            vec![SqlValue::Uuid(account)],
        )?).await?;
        tx.rollback().await?;
        match row { Some(value) => parse_preferences(value), None => Ok(NotificationPreferences { in_app_enabled: true, muted_types: Vec::new() }) }
    }

    pub async fn update_preferences(&self, account: Uuid, preferences: NotificationPreferences) -> Result<NotificationPreferences, NotificationError> {
        if preferences.muted_types.len() > MAX_MUTED_TYPES { return Err(NotificationError::InvalidInput("at most 64 notification types may be muted")); }
        for item in &preferences.muted_types { validate_token(item,64)?; }
        let mut unique = preferences.muted_types.clone();
        unique.sort(); unique.dedup();
        if unique.len() != preferences.muted_types.len() { return Err(NotificationError::InvalidInput("muted notification types must be unique")); }
        let muted = serde_json::to_value(&unique).map_err(|_| NotificationError::InvalidInput("invalid muted types"))?;
        let mut tx = self.database.begin().await?;
        tx.execute(SqlStatement::new(
            "INSERT INTO drift_notification_preferences(account_id,in_app_enabled,muted_types,updated_at) VALUES($1,$2,ARRAY(SELECT jsonb_array_elements_text($3::jsonb)),now()) ON CONFLICT(account_id) DO UPDATE SET in_app_enabled=EXCLUDED.in_app_enabled,muted_types=EXCLUDED.muted_types,updated_at=now()",
            vec![SqlValue::Uuid(account),SqlValue::Boolean(preferences.in_app_enabled),SqlValue::Json(muted)],
        )?).await?;
        tx.commit().await?;
        Ok(NotificationPreferences { in_app_enabled: preferences.in_app_enabled, muted_types: unique })
    }
}

fn validate_token(value: &str, max: usize) -> Result<(), NotificationError> {
    if value.is_empty() || value.len() > max || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) {
        return Err(NotificationError::InvalidInput("type and resource names must use ASCII letters, digits, dot, underscore, or hyphen"));
    }
    Ok(())
}
fn parse_notification(value: Value) -> Result<Notification, NotificationError> {
    serde_json::from_value(value).map_err(|e| NotificationError::InvalidStoredData(e.to_string()))
}
fn parse_preferences(value: Value) -> Result<NotificationPreferences, NotificationError> {
    serde_json::from_value(value).map_err(|e| NotificationError::InvalidStoredData(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_notification_tokens_and_payload() {
        assert!(validate_token("message.created",64).is_ok());
        assert!(validate_token("../admin",64).is_err());
        assert!(validate_token("",64).is_err());
        assert!(serde_json::json!({"safe":true}).is_object());
        assert!(!serde_json::json!(["not","an","object"]).is_object());
    }
    #[test]
    fn page_limits_are_bounded() {
        assert!((1..=MAX_NOTIFICATION_PAGE_SIZE).contains(&DEFAULT_NOTIFICATION_PAGE_SIZE));
        assert!(!(1..=MAX_NOTIFICATION_PAGE_SIZE).contains(&0));
        assert!(!(1..=MAX_NOTIFICATION_PAGE_SIZE).contains(&101));
    }
}
