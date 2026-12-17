//! Foundational primitives shared by DRIFT platform components.
pub mod config;
pub mod error;
pub mod identity;
pub mod telemetry;
pub mod version;

pub use config::{DriftConfig, Environment};
pub use error::DriftError;
pub use identity::DriftId;
pub use version::VERSION;
