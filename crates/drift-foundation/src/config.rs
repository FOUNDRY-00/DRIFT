//! Typed, validated process configuration.

use std::{env, net::SocketAddr, str::FromStr, time::Duration};

use thiserror::Error;

/// Runtime deployment environment.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Environment {
    /// Local development.
    Development,
    /// Automated test execution.
    Test,
    /// Production deployment.
    Production,
}

impl FromStr for Environment {
    type Err = ConfigError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value.trim().to_ascii_lowercase().as_str() {
            "development" | "dev" => Ok(Self::Development),
            "test" => Ok(Self::Test),
            "production" | "prod" => Ok(Self::Production),
            _ => Err(ConfigError::InvalidValue {
                key: "DRIFT_ENVIRONMENT",
                reason: "expected development, test, or production".into(),
            }),
        }
    }
}

/// Configuration loading and validation failures.
#[derive(Debug, Error)]
pub enum ConfigError {
    /// Environment variable contains invalid Unicode.
    #[error("environment variable {key} is not valid Unicode")]
    InvalidUnicode {
        /// Name of the environment variable.
        key: &'static str,
    },
    /// A configured value cannot be parsed or is outside its supported range.
    #[error("invalid configuration for {key}: {reason}")]
    InvalidValue {
        /// Name of the invalid environment variable.
        key: &'static str,
        /// Safe explanation of the validation failure.
        reason: String,
    },
}

/// Validated settings shared by DRIFT processes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DriftConfig {
    /// Stable service identifier used in logs and telemetry.
    pub service_name: String,
    /// Deployment environment.
    pub environment: Environment,
    /// Network address reserved for the application bootstrap.
    pub bind_address: SocketAddr,
    /// Default tracing filter directive.
    pub log_filter: String,
    /// Maximum time allowed for graceful process shutdown.
    pub shutdown_grace_period: Duration,
}

impl Default for DriftConfig {
    fn default() -> Self {
        Self {
            service_name: "drift".into(),
            environment: Environment::Development,
            bind_address: SocketAddr::from(([127, 0, 0, 1], 8080)),
            log_filter: "info".into(),
            shutdown_grace_period: Duration::from_secs(30),
        }
    }
}

impl DriftConfig {
    /// Load DRIFT_* environment variables and validate the result.
    ///
    /// # Errors
    ///
    /// Returns an error if an environment variable cannot be decoded, parsed,
    /// or if the resulting configuration violates a validation rule.
    pub fn from_env() -> Result<Self, ConfigError> {
        let defaults = Self::default();
        let service_name = read_string("DRIFT_SERVICE_NAME")?.unwrap_or(defaults.service_name);
        let environment = read_string("DRIFT_ENVIRONMENT")?
            .map(|value| Environment::from_str(&value))
            .transpose()?
            .unwrap_or(defaults.environment);
        let bind_address = read_string("DRIFT_BIND_ADDRESS")?
            .map(|value| parse_value("DRIFT_BIND_ADDRESS", &value))
            .transpose()?
            .unwrap_or(defaults.bind_address);
        let log_filter = read_string("DRIFT_LOG_FILTER")?.unwrap_or(defaults.log_filter);
        let shutdown_seconds = read_string("DRIFT_SHUTDOWN_GRACE_SECS")?
            .map(|value| parse_value::<u64>("DRIFT_SHUTDOWN_GRACE_SECS", &value))
            .transpose()?
            .unwrap_or(defaults.shutdown_grace_period.as_secs());

        let config = Self {
            service_name,
            environment,
            bind_address,
            log_filter,
            shutdown_grace_period: Duration::from_secs(shutdown_seconds),
        };
        config.validate()?;
        Ok(config)
    }

    /// Reject invalid configuration before a process starts.
    ///
    /// # Errors
    ///
    /// Returns an error when a configured value is outside its supported range
    /// or the tracing filter cannot be parsed.
    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.service_name.trim().is_empty() || self.service_name.len() > 64 {
            return Err(ConfigError::InvalidValue {
                key: "DRIFT_SERVICE_NAME",
                reason: "must contain between 1 and 64 bytes".into(),
            });
        }
        if self.shutdown_grace_period.is_zero()
            || self.shutdown_grace_period > Duration::from_secs(300)
        {
            return Err(ConfigError::InvalidValue {
                key: "DRIFT_SHUTDOWN_GRACE_SECS",
                reason: "must be between 1 and 300 seconds".into(),
            });
        }
        tracing_subscriber::EnvFilter::try_new(&self.log_filter).map_err(|error| {
            ConfigError::InvalidValue {
                key: "DRIFT_LOG_FILTER",
                reason: error.to_string(),
            }
        })?;
        Ok(())
    }
}

fn read_string(key: &'static str) -> Result<Option<String>, ConfigError> {
    match env::var(key) {
        Ok(value) => Ok(Some(value)),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(env::VarError::NotUnicode(_)) => Err(ConfigError::InvalidUnicode { key }),
    }
}

fn parse_value<T: FromStr>(key: &'static str, value: &str) -> Result<T, ConfigError>
where
    T::Err: std::fmt::Display,
{
    value
        .parse()
        .map_err(|error: T::Err| ConfigError::InvalidValue {
            key,
            reason: error.to_string(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_valid() {
        let config = DriftConfig::default();
        assert!(config.validate().is_ok());
        assert_eq!(config.bind_address.port(), 8080);
    }

    #[test]
    fn rejects_empty_service_name() {
        let config = DriftConfig {
            service_name: "  ".into(),
            ..DriftConfig::default()
        };
        assert!(matches!(
            config.validate(),
            Err(ConfigError::InvalidValue {
                key: "DRIFT_SERVICE_NAME",
                ..
            })
        ));
    }

    #[test]
    fn rejects_zero_shutdown_grace_period() {
        let config = DriftConfig {
            shutdown_grace_period: Duration::ZERO,
            ..DriftConfig::default()
        };
        assert!(config.validate().is_err());
    }

    #[test]
    fn parses_environment_aliases() {
        assert!(matches!(
            Environment::from_str("prod"),
            Ok(Environment::Production)
        ));
        assert!(matches!(
            Environment::from_str("dev"),
            Ok(Environment::Development)
        ));
    }

    #[test]
    fn rejects_unknown_environment() {
        assert!(Environment::from_str("staging").is_err());
    }

    #[test]
    fn rejects_malformed_bind_address() {
        assert!(parse_value::<SocketAddr>("DRIFT_BIND_ADDRESS", "not-an-address").is_err());
    }

    #[test]
    fn rejects_non_numeric_shutdown_budget() {
        assert!(parse_value::<u64>("DRIFT_SHUTDOWN_GRACE_SECS", "many").is_err());
    }
}
