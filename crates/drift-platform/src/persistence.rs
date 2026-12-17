//! Database contracts, PostgreSQL adapter, and transaction boundary.

use std::time::Duration;

use async_trait::async_trait;
use serde_json::Value;
use sqlx::{
    Postgres, Transaction,
    postgres::{PgPool, PgPoolOptions},
};
use thiserror::Error;
use uuid::Uuid;

/// Bind value accepted by the database abstraction.
#[derive(Clone, Debug, PartialEq)]
pub enum SqlValue {
    /// UTF-8 text value.
    Text(String),
    /// Signed 64-bit integer value.
    I64(i64),
    /// Boolean value.
    Boolean(bool),
    /// UUID value.
    Uuid(Uuid),
    /// Opaque binary value.
    Bytes(Vec<u8>),
    /// JSON value, bound as PostgreSQL JSONB.
    Json(Value),
}

/// Parameterized SQL command or query.
///
/// SQL text must be a developer-owned statement with positional placeholders.
/// Untrusted values belong in parameters, never interpolated into SQL text.
/// JSON reads must select a single JSON/JSONB column per row.
#[derive(Clone, Debug, PartialEq)]
pub struct SqlStatement {
    /// Trusted SQL statement text.
    pub sql: String,
    /// Values bound to PostgreSQL positional placeholders.
    pub parameters: Vec<SqlValue>,
}

impl SqlStatement {
    /// Construct a parameterized SQL statement.
    ///
    /// # Errors
    ///
    /// Returns InvalidStatement for empty SQL or embedded NUL bytes.
    pub fn new(sql: impl Into<String>, parameters: Vec<SqlValue>) -> Result<Self, DatabaseError> {
        let sql = sql.into();
        if sql.trim().is_empty() || sql.contains('\0') {
            return Err(DatabaseError::InvalidStatement);
        }
        Ok(Self { sql, parameters })
    }
}

/// Errors returned by the database boundary.
#[derive(Debug, Error)]
pub enum DatabaseError {
    /// A database driver operation failed.
    #[error("database operation failed")]
    Driver(#[source] sqlx::Error),
    /// A schema migration failed.
    #[error("database schema migration failed")]
    Migration(#[source] sqlx::migrate::MigrateError),
    /// A transaction was already committed or rolled back.
    #[error("database transaction is already closed")]
    TransactionClosed,
    /// A statement is empty or structurally invalid.
    #[error("SQL statement must not be empty or contain NUL bytes")]
    InvalidStatement,
}

/// Database operations required by platform modules.
#[async_trait]
pub trait Database: Send + Sync {
    /// Verify that the persistence backend can execute a trivial query.
    async fn ping(&self) -> Result<(), DatabaseError>;

    /// Begin an explicit transaction with rollback-on-drop semantics.
    async fn begin(&self) -> Result<Box<dyn DatabaseTransaction>, DatabaseError>;
}

/// Transaction operations exposed to repositories without exposing pool ownership.
#[async_trait]
pub trait DatabaseTransaction: Send {
    /// Execute one parameterized command inside this transaction.
    async fn execute(&mut self, statement: SqlStatement) -> Result<u64, DatabaseError>;

    /// Fetch at most one JSON/JSONB value inside this transaction.
    async fn fetch_optional_json(
        &mut self,
        statement: SqlStatement,
    ) -> Result<Option<Value>, DatabaseError>;

    /// Fetch all JSON/JSONB values inside this transaction.
    async fn fetch_all_json(
        &mut self,
        statement: SqlStatement,
    ) -> Result<Vec<Value>, DatabaseError>;

    /// Commit the transaction.
    async fn commit(self: Box<Self>) -> Result<(), DatabaseError>;

    /// Roll back the transaction.
    async fn rollback(self: Box<Self>) -> Result<(), DatabaseError>;
}

/// PostgreSQL-backed implementation of the platform persistence contract.
pub struct PgDatabase {
    pool: PgPool,
}

impl PgDatabase {
    /// Connect to PostgreSQL, apply embedded schema migrations, and validate access.
    ///
    /// # Errors
    ///
    /// Returns an error when the connection pool cannot be established, the
    /// migration set fails, or the database cannot be queried.
    pub async fn connect(database_url: &str) -> Result<Self, DatabaseError> {
        let pool = PgPoolOptions::new()
            .min_connections(1)
            .max_connections(20)
            .acquire_timeout(Duration::from_secs(5))
            .connect(database_url)
            .await
            .map_err(DatabaseError::Driver)?;
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .map_err(DatabaseError::Migration)?;
        let database = Self { pool };
        database.ping().await?;
        Ok(database)
    }
}

#[async_trait]
impl Database for PgDatabase {
    async fn ping(&self) -> Result<(), DatabaseError> {
        sqlx::query("SELECT 1")
            .execute(&self.pool)
            .await
            .map(|_| ())
            .map_err(DatabaseError::Driver)
    }

    async fn begin(&self) -> Result<Box<dyn DatabaseTransaction>, DatabaseError> {
        let transaction = self.pool.begin().await.map_err(DatabaseError::Driver)?;
        Ok(Box::new(PgTransaction {
            inner: Some(transaction),
        }))
    }
}

struct PgTransaction {
    inner: Option<Transaction<'static, Postgres>>,
}

#[async_trait]
impl DatabaseTransaction for PgTransaction {
    async fn execute(&mut self, statement: SqlStatement) -> Result<u64, DatabaseError> {
        let mut query = sqlx::query(&statement.sql);
        for parameter in statement.parameters {
            query = match parameter {
                SqlValue::Text(value) => query.bind(value),
                SqlValue::I64(value) => query.bind(value),
                SqlValue::Boolean(value) => query.bind(value),
                SqlValue::Uuid(value) => query.bind(value),
                SqlValue::Bytes(value) => query.bind(value),
                SqlValue::Json(value) => query.bind(value),
            };
        }
        let transaction = self
            .inner
            .as_mut()
            .ok_or(DatabaseError::TransactionClosed)?;
        query
            .execute(&mut **transaction)
            .await
            .map(|result| result.rows_affected())
            .map_err(DatabaseError::Driver)
    }

    async fn fetch_optional_json(
        &mut self,
        statement: SqlStatement,
    ) -> Result<Option<Value>, DatabaseError> {
        let mut query = sqlx::query_scalar::<_, Value>(&statement.sql);
        for parameter in statement.parameters {
            query = match parameter {
                SqlValue::Text(value) => query.bind(value),
                SqlValue::I64(value) => query.bind(value),
                SqlValue::Boolean(value) => query.bind(value),
                SqlValue::Uuid(value) => query.bind(value),
                SqlValue::Bytes(value) => query.bind(value),
                SqlValue::Json(value) => query.bind(value),
            };
        }
        let transaction = self
            .inner
            .as_mut()
            .ok_or(DatabaseError::TransactionClosed)?;
        query
            .fetch_optional(&mut **transaction)
            .await
            .map_err(DatabaseError::Driver)
    }

    async fn fetch_all_json(
        &mut self,
        statement: SqlStatement,
    ) -> Result<Vec<Value>, DatabaseError> {
        let mut query = sqlx::query_scalar::<_, Value>(&statement.sql);
        for parameter in statement.parameters {
            query = match parameter {
                SqlValue::Text(value) => query.bind(value),
                SqlValue::I64(value) => query.bind(value),
                SqlValue::Boolean(value) => query.bind(value),
                SqlValue::Uuid(value) => query.bind(value),
                SqlValue::Bytes(value) => query.bind(value),
                SqlValue::Json(value) => query.bind(value),
            };
        }
        let transaction = self
            .inner
            .as_mut()
            .ok_or(DatabaseError::TransactionClosed)?;
        query
            .fetch_all(&mut **transaction)
            .await
            .map_err(DatabaseError::Driver)
    }

    async fn commit(mut self: Box<Self>) -> Result<(), DatabaseError> {
        let transaction = self.inner.take().ok_or(DatabaseError::TransactionClosed)?;
        transaction.commit().await.map_err(DatabaseError::Driver)
    }

    async fn rollback(mut self: Box<Self>) -> Result<(), DatabaseError> {
        let transaction = self.inner.take().ok_or(DatabaseError::TransactionClosed)?;
        transaction.rollback().await.map_err(DatabaseError::Driver)
    }
}

/// Typed wrapper used to publish the object-safe database contract to modules.
#[derive(Clone)]
pub struct DatabaseHandle(pub std::sync::Arc<dyn Database>);

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_empty_sql() {
        assert!(matches!(
            SqlStatement::new(" ", Vec::new()),
            Err(DatabaseError::InvalidStatement)
        ));
    }

    #[test]
    fn keeps_parameters_separate_from_statement_text() {
        let statement = SqlStatement::new(
            "INSERT INTO sample(value) VALUES ($1)",
            vec![SqlValue::Text("user input".into())],
        );
        assert_eq!(
            statement.as_ref().map(|value| value.parameters.len()).ok(),
            Some(1)
        );
        assert!(
            !statement
                .as_ref()
                .is_ok_and(|value| value.sql.contains("user input"))
        );
    }

    #[tokio::test]
    #[ignore = "requires a live PostgreSQL service; CI runs this explicitly"]
    async fn postgres_migrations_and_transactions_are_real()
    -> Result<(), Box<dyn std::error::Error>> {
        let database_url = std::env::var("DRIFT_TEST_DATABASE_URL")?;
        let database = PgDatabase::connect(&database_url).await?;

        let committed_key = format!("phase02-commit-{}", Uuid::new_v4());
        let mut transaction = database.begin().await?;
        transaction
            .execute(SqlStatement::new(
                "INSERT INTO drift_platform_metadata(key, value) VALUES ($1, $2)",
                vec![
                    SqlValue::Text(committed_key.clone()),
                    SqlValue::Json(json!({"committed": true})),
                ],
            )?)
            .await?;
        transaction.commit().await?;

        let mut read_transaction = database.begin().await?;
        let committed = read_transaction
            .fetch_optional_json(SqlStatement::new(
                "SELECT value FROM drift_platform_metadata WHERE key = $1",
                vec![SqlValue::Text(committed_key.clone())],
            )?)
            .await?;
        assert_eq!(committed, Some(json!({"committed": true})));
        read_transaction.rollback().await?;

        let rolled_back_key = format!("phase02-rollback-{}", Uuid::new_v4());
        let mut transaction = database.begin().await?;
        transaction
            .execute(SqlStatement::new(
                "INSERT INTO drift_platform_metadata(key, value) VALUES ($1, $2)",
                vec![
                    SqlValue::Text(rolled_back_key.clone()),
                    SqlValue::Json(json!({"rolled_back": true})),
                ],
            )?)
            .await?;
        transaction.rollback().await?;

        let mut verify_transaction = database.begin().await?;
        let rolled_back = verify_transaction
            .fetch_optional_json(SqlStatement::new(
                "SELECT value FROM drift_platform_metadata WHERE key = $1",
                vec![SqlValue::Text(rolled_back_key)],
            )?)
            .await?;
        assert_eq!(rolled_back, None);
        verify_transaction.rollback().await?;

        let mut cleanup = database.begin().await?;
        cleanup
            .execute(SqlStatement::new(
                "DELETE FROM drift_platform_metadata WHERE key = $1",
                vec![SqlValue::Text(committed_key)],
            )?)
            .await?;
        cleanup.commit().await?;
        Ok(())
    }
}
