//! Account lifecycle, Argon2id credentials, and opaque bearer sessions.
//!
//! This module deliberately owns identity persistence and never exposes password
//! hashes or session digests through its public response types.

use std::sync::{Arc, OnceLock};

use argon2::{
    Algorithm, Argon2, Params, Version,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use email_address::EmailAddress;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::persistence::{Database, DatabaseError, DatabaseTransaction, SqlStatement, SqlValue};

/// Lifetime of an issued opaque bearer session, in seconds.
pub const SESSION_TTL_SECS: u64 = 7 * 24 * 60 * 60;
const MIN_PASSWORD_BYTES: usize = 15;
const MAX_PASSWORD_BYTES: usize = 128;
const MAX_EMAIL_BYTES: usize = 254;
const ARGON_MEMORY_KIB: u32 = 19_456;
const ARGON_ITERATIONS: u32 = 2;
const ARGON_LANES: u32 = 1;
const MAX_CONCURRENT_PASSWORD_OPERATIONS: usize = 4;

/// Public account data. Credential material is intentionally absent.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Account {
    /// Stable account identity.
    pub id: Uuid,
    /// Normalized, unique email address.
    pub email: String,
    /// User-visible account name.
    pub display_name: String,
    /// Whether an email-verification workflow has confirmed this address.
    pub email_verified: bool,
}

/// One-time session creation response. The opaque token is shown only once.
#[derive(Clone, Debug, Serialize)]
pub struct AuthSession {
    /// 256-bit random bearer token, encoded with URL-safe Base64 without padding.
    pub access_token: String,
    /// Authentication scheme clients must use in the Authorization header.
    pub token_type: &'static str,
    /// Session lifetime from issuance, in seconds.
    pub expires_in: u64,
    /// Public account information associated with this session.
    pub account: Account,
}

/// Identity failures with deliberately non-sensitive public error messages.
#[derive(Debug, Error)]
pub enum IdentityError {
    /// Input failed validation.
    #[error("invalid identity input: {0}")]
    InvalidInput(&'static str),
    /// An account already owns the normalized email address.
    #[error("an account with this email address already exists")]
    EmailAlreadyRegistered,
    /// Credentials did not authenticate an active account.
    #[error("email or password is incorrect")]
    InvalidCredentials,
    /// A bearer session is malformed, expired, or revoked.
    #[error("session is invalid or expired")]
    InvalidSession,
    /// The persistence adapter failed.
    #[error(transparent)]
    Database(#[from] DatabaseError),
    /// Password hashing or verification failed.
    #[error("credential processing failed")]
    PasswordProcessing,
    /// A bounded blocking worker could not be joined.
    #[error("credential worker failed")]
    WorkerFailure,
}

/// Identity application service backed by the platform database contract.
pub struct IdentityService {
    database: Arc<dyn Database>,
    password_work: Arc<Semaphore>,
}

impl IdentityService {
    /// Construct the identity service over the shared persistence abstraction.
    #[must_use]
    pub fn new(database: Arc<dyn Database>) -> Self {
        // Initialize the dummy verifier during startup so the first unknown
        // account lookup does not incur an extra one-time hash-generation cost.
        let _ = dummy_password_hash();
        Self {
            database,
            password_work: Arc::new(Semaphore::new(MAX_CONCURRENT_PASSWORD_OPERATIONS)),
        }
    }

    async fn hash_password(&self, password: String) -> Result<String, IdentityError> {
        let permit = Arc::clone(&self.password_work)
            .acquire_owned()
            .await
            .map_err(|_| IdentityError::WorkerFailure)?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            hash_password_sync(password.as_bytes())
        })
        .await
        .map_err(|_| IdentityError::WorkerFailure)?
    }

    async fn verify_password(
        &self,
        password: String,
        encoded_hash: String,
    ) -> Result<bool, IdentityError> {
        let permit = Arc::clone(&self.password_work)
            .acquire_owned()
            .await
            .map_err(|_| IdentityError::WorkerFailure)?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            verify_password_sync(password.as_bytes(), &encoded_hash)
        })
        .await
        .map_err(|_| IdentityError::WorkerFailure)?
    }

    /// Create an account and its first session atomically.
    ///
    /// Passwords are hashed off the async executor with Argon2id. The raw
    /// password is never written to the database or emitted in telemetry.
    ///
    /// # Errors
    ///
    /// Returns validation, duplicate-email, persistence, or credential errors.
    pub async fn register(
        &self,
        email: &str,
        display_name: &str,
        password: &str,
    ) -> Result<AuthSession, IdentityError> {
        let email = normalize_email(email)?;
        let display_name = validate_display_name(display_name)?;
        validate_password(password)?;

        let password_hash = self.hash_password(password.to_owned()).await?;

        let account_id = Uuid::new_v4();
        let account_statement = SqlStatement::new(
            "INSERT INTO drift_accounts (id, email, display_name, password_hash) \
             VALUES ($1, $2, $3, $4) \
             RETURNING jsonb_build_object(\
                 'id', id, 'email', email, 'display_name', display_name, \
                 'email_verified', email_verified_at IS NOT NULL\
             )",
            vec![
                SqlValue::Uuid(account_id),
                SqlValue::Text(email),
                SqlValue::Text(display_name),
                SqlValue::Text(password_hash),
            ],
        )?;

        let mut transaction = self.database.begin().await?;
        let account_value = transaction
            .fetch_optional_json(account_statement)
            .await
            .map_err(map_database_error)?;
        let account = parse_account(account_value.ok_or(IdentityError::PasswordProcessing)?)?;
        let session = create_session(&mut *transaction, account).await?;
        record_audit(
            &mut *transaction,
            "account.created",
            Some(account_id),
            None,
            json!({ "email_verified": false }),
        )
        .await?;
        transaction.commit().await?;
        Ok(session)
    }

    /// Authenticate an email/password pair and issue a new independent session.
    ///
    /// Unknown accounts still execute an Argon2id verification against a
    /// process-local dummy hash, reducing account-enumeration timing signals.
    ///
    /// # Errors
    ///
    /// Returns InvalidCredentials for unknown, inactive, or incorrectly
    /// authenticated accounts; persistence failures remain internal errors.
    pub async fn login(&self, email: &str, password: &str) -> Result<AuthSession, IdentityError> {
        validate_password_length_for_login(password)?;
        let email = match normalize_email(email) {
            Ok(email) => email,
            Err(_) => return Err(IdentityError::InvalidCredentials),
        };

        let mut lookup = self.database.begin().await?;
        let stored = lookup
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object(\
                    'id', id, 'email', email, 'display_name', display_name, \
                    'email_verified', email_verified_at IS NOT NULL, \
                    'password_hash', password_hash, 'status', status\
                 ) FROM drift_accounts WHERE email = $1",
                vec![SqlValue::Text(email)],
            )?)
            .await?;
        lookup.rollback().await?;

        let Some(stored) = stored else {
            let dummy = dummy_password_hash()?.to_owned();
            let _ = self.verify_password(password.to_owned(), dummy).await?;
            return Err(IdentityError::InvalidCredentials);
        };

        let stored: StoredAccount =
            serde_json::from_value(stored).map_err(|_| IdentityError::PasswordProcessing)?;
        let valid = self
            .verify_password(password.to_owned(), stored.password_hash.clone())
            .await?;

        if !valid || stored.status != "active" {
            return Err(IdentityError::InvalidCredentials);
        }

        let account = Account {
            id: stored.id,
            email: stored.email,
            display_name: stored.display_name,
            email_verified: stored.email_verified,
        };
        let mut transaction = self.database.begin().await?;
        let session = create_session(&mut *transaction, account).await?;
        transaction.commit().await?;
        Ok(session)
    }

    /// Resolve an active account from its opaque bearer token.
    ///
    /// Only a SHA-256 digest of the token is stored. The raw token is never
    /// persisted, logged, or returned by this method.
    ///
    /// # Errors
    ///
    /// Returns InvalidSession for malformed, expired, revoked, or inactive sessions.
    pub async fn authenticate(&self, token: &str) -> Result<Account, IdentityError> {
        let token_hash = token_digest(token)?;
        let mut transaction = self.database.begin().await?;
        let account = transaction
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object(\
                    'id', a.id, 'email', a.email, 'display_name', a.display_name, \
                    'email_verified', a.email_verified_at IS NOT NULL\
                 ) \
                 FROM drift_sessions s \
                 JOIN drift_accounts a ON a.id = s.account_id \
                 WHERE s.token_hash = $1 AND s.revoked_at IS NULL \
                   AND s.expires_at > CURRENT_TIMESTAMP AND a.status = 'active'",
                vec![SqlValue::Bytes(token_hash)],
            )?)
            .await?;
        transaction.rollback().await?;
        account
            .map(parse_account)
            .transpose()?
            .ok_or(IdentityError::InvalidSession)
    }

    /// Revoke one bearer session. Repeating revocation is reported as invalid.
    ///
    /// # Errors
    ///
    /// Returns InvalidSession if the token does not identify an active session.
    pub async fn logout(&self, token: &str) -> Result<(), IdentityError> {
        let token_hash = token_digest(token)?;
        let mut transaction = self.database.begin().await?;
        let revoked = transaction
            .fetch_optional_json(SqlStatement::new(
                "UPDATE drift_sessions SET revoked_at = CURRENT_TIMESTAMP \
                 WHERE token_hash = $1 AND revoked_at IS NULL \
                   AND expires_at > CURRENT_TIMESTAMP \
                 RETURNING jsonb_build_object('account_id', account_id, 'session_id', id)",
                vec![SqlValue::Bytes(token_hash)],
            )?)
            .await?;
        let revoked = revoked.ok_or(IdentityError::InvalidSession)?;
        let account_id = json_uuid(&revoked, "account_id")?;
        let session_id = json_uuid(&revoked, "session_id")?;
        record_audit(
            &mut *transaction,
            "auth.session.revoked",
            Some(account_id),
            Some(session_id),
            json!({ "reason": "user_logout" }),
        )
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Change an account password and revoke every existing session atomically.
    ///
    /// The caller must authenticate separately. A successful change invalidates
    /// the caller's current bearer token as well as every other session.
    ///
    /// # Errors
    ///
    /// Returns InvalidCredentials when the current password is wrong or another
    /// password change wins the concurrent update race.
    pub async fn change_password(
        &self,
        account_id: Uuid,
        current_password: &str,
        new_password: &str,
    ) -> Result<(), IdentityError> {
        validate_password_length_for_login(current_password)?;
        validate_password(new_password)?;

        let mut lookup = self.database.begin().await?;
        let stored = lookup
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('password_hash', password_hash) \
                 FROM drift_accounts WHERE id = $1 AND status = 'active'",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        lookup.rollback().await?;
        let stored = stored.ok_or(IdentityError::InvalidCredentials)?;
        let stored_hash = stored
            .get("password_hash")
            .and_then(Value::as_str)
            .ok_or(IdentityError::PasswordProcessing)?
            .to_owned();

        let valid = self
            .verify_password(current_password.to_owned(), stored_hash.clone())
            .await?;
        if !valid {
            return Err(IdentityError::InvalidCredentials);
        }

        let new_hash = self.hash_password(new_password.to_owned()).await?;

        let mut transaction = self.database.begin().await?;
        let changed = transaction
            .execute(SqlStatement::new(
                "UPDATE drift_accounts SET password_hash = $1, updated_at = CURRENT_TIMESTAMP \
                 WHERE id = $2 AND password_hash = $3 AND status = 'active'",
                vec![
                    SqlValue::Text(new_hash),
                    SqlValue::Uuid(account_id),
                    SqlValue::Text(stored_hash),
                ],
            )?)
            .await?;
        if changed != 1 {
            return Err(IdentityError::InvalidCredentials);
        }
        transaction
            .execute(SqlStatement::new(
                "UPDATE drift_sessions SET revoked_at = CURRENT_TIMESTAMP \
                 WHERE account_id = $1 AND revoked_at IS NULL",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        record_audit(
            &mut *transaction,
            "auth.password.changed",
            Some(account_id),
            None,
            json!({ "sessions_revoked": true }),
        )
        .await?;
        transaction.commit().await?;
        Ok(())
    }
}

#[derive(Deserialize)]
struct StoredAccount {
    id: Uuid,
    email: String,
    display_name: String,
    email_verified: bool,
    password_hash: String,
    status: String,
}

fn normalize_email(email: &str) -> Result<String, IdentityError> {
    let email = email.trim();
    if email.len() > MAX_EMAIL_BYTES || !EmailAddress::is_valid(email) {
        return Err(IdentityError::InvalidInput("email address is invalid"));
    }
    Ok(email.to_lowercase())
}

fn validate_display_name(display_name: &str) -> Result<String, IdentityError> {
    let display_name = display_name.trim();
    let length = display_name.chars().count();
    if !(1..=80).contains(&length) || display_name.chars().any(char::is_control) {
        return Err(IdentityError::InvalidInput(
            "display name must contain 1 to 80 visible characters",
        ));
    }
    Ok(display_name.to_owned())
}

fn validate_password(password: &str) -> Result<(), IdentityError> {
    if !(MIN_PASSWORD_BYTES..=MAX_PASSWORD_BYTES).contains(&password.len()) {
        return Err(IdentityError::InvalidInput(
            "password must contain 15 to 128 UTF-8 bytes",
        ));
    }
    Ok(())
}

fn validate_password_length_for_login(password: &str) -> Result<(), IdentityError> {
    if password.is_empty() || password.len() > MAX_PASSWORD_BYTES {
        return Err(IdentityError::InvalidCredentials);
    }
    Ok(())
}

fn argon2id() -> Result<Argon2<'static>, IdentityError> {
    let params = Params::new(ARGON_MEMORY_KIB, ARGON_ITERATIONS, ARGON_LANES, Some(32))
        .map_err(|_| IdentityError::PasswordProcessing)?;
    Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
}

fn hash_password_sync(password: &[u8]) -> Result<String, IdentityError> {
    let salt = SaltString::generate(&mut OsRng);
    argon2id()?
        .hash_password(password, &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| IdentityError::PasswordProcessing)
}

fn verify_password_sync(password: &[u8], encoded_hash: &str) -> Result<bool, IdentityError> {
    let parsed = PasswordHash::new(encoded_hash).map_err(|_| IdentityError::PasswordProcessing)?;
    Ok(argon2id()?.verify_password(password, &parsed).is_ok())
}

fn dummy_password_hash() -> Result<&'static str, IdentityError> {
    static DUMMY_HASH: OnceLock<Option<String>> = OnceLock::new();
    DUMMY_HASH
        .get_or_init(|| hash_password_sync(b"drift-dummy-account-password").ok())
        .as_deref()
        .ok_or(IdentityError::PasswordProcessing)
}

fn token_digest(token: &str) -> Result<Vec<u8>, IdentityError> {
    let decoded = URL_SAFE_NO_PAD
        .decode(token)
        .map_err(|_| IdentityError::InvalidSession)?;
    if decoded.len() != 32 {
        return Err(IdentityError::InvalidSession);
    }
    Ok(Sha256::digest(decoded).to_vec())
}

fn issue_token() -> (String, Vec<u8>) {
    let mut bytes = [0_u8; 32];
    let mut rng = OsRng;
    rng.fill_bytes(&mut bytes);
    let token = URL_SAFE_NO_PAD.encode(bytes);
    let digest = Sha256::digest(bytes).to_vec();
    (token, digest)
}

// Session audit records use the database-generated session identity. The token
// digest is intentionally not reversible; the session id is captured by insert.
async fn create_session(
    transaction: &mut dyn DatabaseTransaction,
    account: Account,
) -> Result<AuthSession, IdentityError> {
    let session_id = Uuid::new_v4();
    let (access_token, digest) = issue_token();
    transaction
        .execute(SqlStatement::new(
            "INSERT INTO drift_sessions (id, account_id, token_hash, expires_at) \
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP + ($4::BIGINT * INTERVAL '1 second'))",
            vec![
                SqlValue::Uuid(session_id),
                SqlValue::Uuid(account.id),
                SqlValue::Bytes(digest),
                SqlValue::I64(SESSION_TTL_SECS as i64),
            ],
        )?)
        .await?;
    record_audit(
        transaction,
        "auth.session.created",
        Some(account.id),
        Some(session_id),
        json!({ "token_type": "Bearer", "expires_in": SESSION_TTL_SECS }),
    )
    .await?;
    Ok(AuthSession {
        access_token,
        token_type: "Bearer",
        expires_in: SESSION_TTL_SECS,
        account,
    })
}

async fn record_audit(
    transaction: &mut dyn DatabaseTransaction,
    action: &str,
    account_id: Option<Uuid>,
    session_id: Option<Uuid>,
    metadata: Value,
) -> Result<(), IdentityError> {
    transaction
        .execute(SqlStatement::new(
            "INSERT INTO drift_identity_audit_events (id, account_id, session_id, action, metadata) \
             VALUES ($1, NULLIF($2, '')::UUID, NULLIF($3, '')::UUID, $4, $5)",
            vec![
                SqlValue::Uuid(Uuid::new_v4()),
                SqlValue::Text(account_id.map(|id| id.to_string()).unwrap_or_default()),
                SqlValue::Text(session_id.map(|id| id.to_string()).unwrap_or_default()),
                SqlValue::Text(action.to_owned()),
                SqlValue::Json(metadata),
            ],
        )?)
        .await?;
    Ok(())
}

fn parse_account(value: Value) -> Result<Account, IdentityError> {
    serde_json::from_value(value).map_err(|_| IdentityError::PasswordProcessing)
}

fn json_uuid(value: &Value, key: &'static str) -> Result<Uuid, IdentityError> {
    value
        .get(key)
        .and_then(Value::as_str)
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or(IdentityError::PasswordProcessing)
}

fn map_database_error(error: DatabaseError) -> IdentityError {
    match &error {
        DatabaseError::Driver(driver)
            if driver
                .as_database_error()
                .is_some_and(|database| database.code().as_deref() == Some("23505")) =>
        {
            IdentityError::EmailAlreadyRegistered
        }
        _ => IdentityError::Database(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_email_and_rejects_invalid_addresses() {
        assert_eq!(
            normalize_email("  Person@Example.COM ").ok(),
            Some("person@example.com".to_owned())
        );
        assert!(normalize_email("not-an-email").is_err());
        assert!(normalize_email(&"a".repeat(300)).is_err());
    }

    #[test]
    fn validates_display_names_and_password_policy() {
        assert_eq!(
            validate_display_name("  Drift User  ").ok(),
            Some("Drift User".to_owned())
        );
        assert!(validate_display_name(" ").is_err());
        assert!(validate_display_name("invalid\nname").is_err());
        assert!(validate_password("short-password").is_err());
        assert!(validate_password("long-enough-password").is_ok());
        assert!(validate_password(&"x".repeat(129)).is_err());
    }

    #[test]
    fn argon2id_hashes_are_salted_and_verified() {
        let first = hash_password_sync(b"correct horse battery staple");
        let second = hash_password_sync(b"correct horse battery staple");
        assert!(first.is_ok());
        assert!(second.is_ok());
        if let (Ok(first), Ok(second)) = (first, second) {
            assert_ne!(first, second);
            assert_eq!(
                verify_password_sync(b"correct horse battery staple", &first).ok(),
                Some(true)
            );
            assert_eq!(
                verify_password_sync(b"wrong password", &first).ok(),
                Some(false)
            );
        }
    }

    #[test]
    fn bearer_tokens_are_random_and_only_the_digest_is_derived() {
        let (first, first_digest) = issue_token();
        let (second, second_digest) = issue_token();
        assert_ne!(first, second);
        assert_ne!(first_digest, second_digest);
        assert_eq!(token_digest(&first).ok(), Some(first_digest));
        assert!(token_digest("not-a-token").is_err());
    }

    #[tokio::test]
    #[ignore = "requires PostgreSQL; CI runs this against its PostgreSQL service"]
    async fn account_registration_login_password_change_and_revocation_are_real()
    -> Result<(), Box<dyn std::error::Error>> {
        let database_url = std::env::var("DRIFT_TEST_DATABASE_URL")?;
        let database = Arc::new(crate::persistence::PgDatabase::connect(&database_url).await?);
        let service = IdentityService::new(database.clone());
        let email = format!("phase03-{}@example.test", Uuid::new_v4());
        let initial_password = "initial-password-that-is-long-enough";
        let registered = service
            .register(&email, "Phase Three Test", initial_password)
            .await?;
        let account_id = registered.account.id;
        assert_eq!(
            service.authenticate(&registered.access_token).await?,
            registered.account
        );

        let mut storage_check = database.begin().await?;
        let stored_account = storage_check
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('password_hash', password_hash) \
                 FROM drift_accounts WHERE id = $1",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        let stored_hash = stored_account.and_then(|value| {
            value
                .get("password_hash")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
        assert!(stored_hash.is_some_and(|hash| hash.starts_with("$argon2id$")));
        let token_hash = token_digest(&registered.access_token)?;
        let stored_session = storage_check
            .fetch_optional_json(SqlStatement::new(
                "SELECT jsonb_build_object('digest', encode(token_hash, 'hex')) \
                 FROM drift_sessions WHERE token_hash = $1",
                vec![SqlValue::Bytes(token_hash)],
            )?)
            .await?;
        assert!(stored_session.is_some());
        storage_check.rollback().await?;

        let duplicate = service
            .register(&email, "Duplicate Account", initial_password)
            .await;
        assert!(matches!(
            duplicate,
            Err(IdentityError::EmailAlreadyRegistered)
        ));

        let logged_in = service.login(&email, initial_password).await?;
        assert_eq!(logged_in.account.id, account_id);
        assert!(service.login(&email, "incorrect-password").await.is_err());
        assert!(
            service
                .login("missing@example.test", initial_password)
                .await
                .is_err()
        );

        service
            .change_password(account_id, initial_password, "replacement-password-is-long")
            .await?;
        assert!(
            service
                .authenticate(&registered.access_token)
                .await
                .is_err()
        );
        assert!(service.authenticate(&logged_in.access_token).await.is_err());

        let replacement = service
            .login(&email, "replacement-password-is-long")
            .await?;
        let expiring = service
            .login(&email, "replacement-password-is-long")
            .await?;
        let expiring_digest = token_digest(&expiring.access_token)?;
        let mut expire_session = database.begin().await?;
        expire_session
            .execute(SqlStatement::new(
                "UPDATE drift_sessions \
                 SET created_at = CURRENT_TIMESTAMP - INTERVAL '1 day', \
                     expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' \
                 WHERE token_hash = $1",
                vec![SqlValue::Bytes(expiring_digest)],
            )?)
            .await?;
        expire_session.commit().await?;
        assert!(service.authenticate(&expiring.access_token).await.is_err());

        service.logout(&replacement.access_token).await?;
        assert!(
            service
                .authenticate(&replacement.access_token)
                .await
                .is_err()
        );

        let mut cleanup = database.begin().await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_accounts WHERE id = $1",
                vec![SqlValue::Uuid(account_id)],
            )?)
            .await?;
        cleanup.commit().await?;
        Ok(())
    }
}
