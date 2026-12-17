//! Structured logging and tracing initialization.

use thiserror::Error;
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

use crate::config::DriftConfig;

/// Errors installing the process-wide tracing subscriber.
#[derive(Debug, Error)]
pub enum TelemetryError {
    /// The configured filter is invalid.
    #[error("invalid tracing filter: {0}")]
    InvalidFilter(String),
    /// Another subscriber is already installed.
    #[error("a global tracing subscriber is already installed")]
    AlreadyInitialized,
}

/// Install the process-wide JSON tracing subscriber; call once during startup.
///
/// # Errors
///
/// Returns an error if the filter is invalid or another global subscriber
/// has already been installed in this process.
pub fn init_telemetry(config: &DriftConfig) -> Result<(), TelemetryError> {
    let filter = EnvFilter::try_new(&config.log_filter)
        .map_err(|error| TelemetryError::InvalidFilter(error.to_string()))?;

    tracing_subscriber::registry()
        .with(filter)
        .with(tracing_subscriber::fmt::layer().json())
        .try_init()
        .map_err(|_| TelemetryError::AlreadyInitialized)
}
