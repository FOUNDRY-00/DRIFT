//! Database contracts, PostgreSQL adapter, and transaction boundary.

use std::time::Duration;

use async_trait::async_trait;
use sqlx::{
    postgres::{PgPool, PgPoolOptions},
    Postgres, Transaction,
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
}

/// Parameterized SQL command.
///
/// SQL text must be a developer-owned statement with positional placeholders.
/// Untrusted values belong in parameters, never interpolated into SQL text.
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
        Ok(Box::new(PgTransaction { inner: Some(transaction) }))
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
            };
        }
        let transaction = self.inner.as_mut().ok_or(DatabaseError::TransactionClosed)?;
        query
            .execute(&mut **transaction)
            .await
            .map(|result| result.rows_affected())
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

    #[test]
    fn rejects_empty_sql() {
        assert!(matches!(SqlStatement::new(" ", Vec::new()), Err(DatabaseError::InvalidStatement)));
    }

    #[test]
    fn keeps_parameters_separate_from_statement_text() {
        let statement = SqlStatement::new(
            "INSERT INTO sample(value) VALUES ($1)",
            vec![SqlValue::Text("user input".into())],
        );
        assert_eq!(statement.as_ref().map(|value| value.parameters.len()), Ok(1));
        assert!(!statement.as_ref().is_ok_and(|value| value.sql.contains("user input")));
    }
}
