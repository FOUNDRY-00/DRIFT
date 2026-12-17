//! Process liveness and dependency-aware readiness services.

use std::sync::Arc;

use crate::persistence::Database;

/// Health contract shared by the versioned HTTP API.
pub struct HealthService {
    service_name: String,
    database: Arc<dyn Database>,
}

impl HealthService {
    /// Construct the health service for one process identity and database contract.
    #[must_use]
    pub fn new(service_name: impl Into<String>, database: Arc<dyn Database>) -> Self {
        Self {
            service_name: service_name.into(),
            database,
        }
    }

    /// Return the service identity used in health responses.
    #[must_use]
    pub fn service_name(&self) -> &str {
        &self.service_name
    }

    /// Check persistence connectivity for readiness.
    pub async fn is_ready(&self) -> bool {
        self.database.ping().await.is_ok()
    }
}
