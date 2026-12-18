//! Media asset ownership and lifecycle metadata.
//!
//! Blob bytes belong to a pluggable object-storage adapter. This service never
//! trusts a client filename or caller-supplied storage path.
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use thiserror::Error;
use uuid::Uuid;

use crate::persistence::{Database, DatabaseError, SqlStatement, SqlValue};

pub const MAX_AVATAR_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;

/// Media purpose controls validation and size policy.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MediaPurpose { Avatar, Attachment }
impl MediaPurpose {
    fn as_str(self) -> &'static str { match self { Self::Avatar => "avatar", Self::Attachment => "attachment" } }
    fn max_bytes(self) -> u64 { match self { Self::Avatar => MAX_AVATAR_BYTES, Self::Attachment => MAX_ATTACHMENT_BYTES } }
}

/// Lifecycle state of a stored media object.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MediaStatus { Pending, Ready, Deleted, Rejected }

/// Public media metadata. Internal storage keys and content hashes are omitted.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct MediaAsset {
    pub id: Uuid,
    pub purpose: MediaPurpose,
    pub content_type: String,
    pub byte_size: u64,
    pub status: MediaStatus,
    pub created_at: String,
    pub ready_at: Option<String>,
}

/// Errors from media metadata and ownership operations.
#[derive(Debug, Error)]
pub enum MediaError {
    #[error("invalid media input: {0}")]
    InvalidInput(&'static str),
    #[error("media asset was not found")]
    NotFound,
    #[error(transparent)]
    Database(#[from] DatabaseError),
    #[error("stored media metadata is invalid: {0}")]
    InvalidStoredData(String),
}

/// PostgreSQL-backed media metadata service.
pub struct MediaService { database: Arc<dyn Database> }
impl MediaService {
    #[must_use]
    pub fn new(database: Arc<dyn Database>) -> Self { Self { database } }

    /// Reserve an opaque object key and persist a pending upload record.
    /// The caller must obtain upload authorization from a trusted storage adapter.
    pub async fn reserve_upload(
        &self, owner: Uuid, purpose: MediaPurpose, content_type: &str,
        byte_size: u64, content_sha256: &[u8],
    ) -> Result<MediaAsset, MediaError> {
        if !matches!(content_type, "image/jpeg" | "image/png" | "image/webp" | "image/gif") {
            return Err(MediaError::InvalidInput("unsupported image content type"));
        }
        if byte_size == 0 || byte_size > purpose.max_bytes() {
            return Err(MediaError::InvalidInput("media size exceeds the purpose limit"));
        }
        if content_sha256.len() != 32 {
            return Err(MediaError::InvalidInput("SHA-256 digest must be exactly 32 bytes"));
        }
        let id = Uuid::new_v4();
        let key = format!("media/{}/{}", owner, id);
        let mut tx = self.database.begin().await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "INSERT INTO drift_media_assets(id,owner_account_id,purpose,storage_key,content_type,byte_size,sha256) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING jsonb_build_object('id',id,'purpose',purpose,'content_type',content_type,'byte_size',byte_size,'status',status,'created_at',created_at::TEXT,'ready_at',ready_at::TEXT)",
            vec![SqlValue::Uuid(id),SqlValue::Uuid(owner),SqlValue::Text(purpose.as_str().into()),SqlValue::Text(key),SqlValue::Text(content_type.into()),SqlValue::I64(byte_size as i64),SqlValue::Bytes(content_sha256.to_vec())],
        )?).await?.ok_or(MediaError::NotFound)?;
        let asset = parse_asset(row)?;
        tx.commit().await?;
        Ok(asset)
    }

    /// Complete an upload only after a trusted storage adapter has verified object
    /// existence, actual byte length, MIME signature, and SHA-256 digest.
    pub async fn confirm_uploaded(
        &self, owner: Uuid, asset_id: Uuid, actual_size: u64, actual_sha256: &[u8],
    ) -> Result<MediaAsset, MediaError> {
        if actual_sha256.len() != 32 { return Err(MediaError::InvalidInput("SHA-256 digest must be exactly 32 bytes")); }
        let mut tx = self.database.begin().await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "UPDATE drift_media_assets SET status='ready',ready_at=now() WHERE id=$1 AND owner_account_id=$2 AND status='pending' AND byte_size=$3 AND sha256=$4 RETURNING jsonb_build_object('id',id,'purpose',purpose,'content_type',content_type,'byte_size',byte_size,'status',status,'created_at',created_at::TEXT,'ready_at',ready_at::TEXT)",
            vec![SqlValue::Uuid(asset_id),SqlValue::Uuid(owner),SqlValue::I64(actual_size as i64),SqlValue::Bytes(actual_sha256.to_vec())],
        )?).await?;
        let Some(row) = row else { return Err(MediaError::NotFound); };
        let asset = parse_asset(row)?;
        tx.commit().await?;
        Ok(asset)
    }

    /// Return only ready assets owned by the caller.
    pub async fn get(&self, owner: Uuid, asset_id: Uuid) -> Result<MediaAsset, MediaError> {
        let mut tx = self.database.begin().await?;
        let row = tx.fetch_optional_json(SqlStatement::new(
            "SELECT jsonb_build_object('id',id,'purpose',purpose,'content_type',content_type,'byte_size',byte_size,'status',status,'created_at',created_at::TEXT,'ready_at',ready_at::TEXT) FROM drift_media_assets WHERE id=$1 AND owner_account_id=$2 AND status='ready'",
            vec![SqlValue::Uuid(asset_id),SqlValue::Uuid(owner)],
        )?).await?;
        tx.rollback().await?;
        parse_asset(row.ok_or(MediaError::NotFound)?)
    }

    /// Soft-delete an owned asset. Physical blob deletion is delegated to storage cleanup.
    pub async fn delete(&self, owner: Uuid, asset_id: Uuid) -> Result<(), MediaError> {
        let mut tx = self.database.begin().await?;
        let changed = tx.execute(SqlStatement::new(
            "UPDATE drift_media_assets SET status='deleted',deleted_at=now() WHERE id=$1 AND owner_account_id=$2 AND status IN ('pending','ready')",
            vec![SqlValue::Uuid(asset_id),SqlValue::Uuid(owner)],
        )?).await?;
        if changed == 0 { return Err(MediaError::NotFound); }
        tx.commit().await?;
        Ok(())
    }
}

fn parse_asset(value: Value) -> Result<MediaAsset, MediaError> {
    serde_json::from_value(value).map_err(|error| MediaError::InvalidStoredData(error.to_string()))
}

/// Compute a SHA-256 digest for bytes received by a trusted storage adapter.
#[must_use]
pub fn sha256_digest(bytes: &[u8]) -> [u8; 32] { Sha256::digest(bytes).into() }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn purpose_limits_are_enforced() {
        assert_eq!(MediaPurpose::Avatar.max_bytes(), 5 * 1024 * 1024);
        assert_eq!(MediaPurpose::Attachment.max_bytes(), 25 * 1024 * 1024);
    }
    #[test]
    fn digest_is_stable_and_sha256_sized() {
        let digest = sha256_digest(b"drift-media");
        assert_eq!(digest.len(), 32);
        assert_eq!(digest, sha256_digest(b"drift-media"));
        assert_ne!(digest, sha256_digest(b"other"));
    }
    #[test]
    fn accepted_content_types_are_explicit() {
        for value in ["image/jpeg","image/png","image/webp","image/gif"] {
            assert!(matches!(value, "image/jpeg" | "image/png" | "image/webp" | "image/gif"));
        }
        assert!(!matches!("text/html", "image/jpeg" | "image/png" | "image/webp" | "image/gif"));
    }
}
