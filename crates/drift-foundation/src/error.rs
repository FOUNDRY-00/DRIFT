//! Shared error classification for platform components.

use thiserror::Error;

use crate::config::ConfigError;

/// Errors that can cross DRIFT module boundaries.
#[derive(Debug, Error)]
pub enum DriftError {
    /// Configuration could not be loaded or validated.
    #[error(transparent)]
    Configuration(#[from] ConfigError),
    /// A required subsystem could not be initialized.
    #[error("{component} initialization failed: {reason}")]
    Initialization {
        /// Subsystem that failed.
        component: &'static str,
        /// Safe diagnostic detail.
        reason: String,
    },
}

impl DriftError {
    /// Construct a subsystem initialization error.
    pub fn initialization(component: &'static str, reason: impl Into<String>) -> Self {
        Self::Initialization {
            component,
            reason: reason.into(),
        }
    }
}
