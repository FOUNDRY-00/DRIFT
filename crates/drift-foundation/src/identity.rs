//! Strongly typed identifiers used across DRIFT data models.

use std::{fmt, str::FromStr};

use uuid::Uuid;

/// Opaque globally unique identifier for DRIFT entities.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct DriftId(Uuid);

impl DriftId {
    /// Generate a random UUID v4 identifier.
    #[must_use]
    pub fn new() -> Self {
        Self(Uuid::new_v4())
    }

    /// Wrap an existing UUID without changing its value.
    #[must_use]
    pub const fn from_uuid(value: Uuid) -> Self {
        Self(value)
    }

    /// Return the underlying UUID.
    #[must_use]
    pub const fn as_uuid(&self) -> &Uuid {
        &self.0
    }
}

impl Default for DriftId {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Display for DriftId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(formatter)
    }
}

impl FromStr for DriftId {
    type Err = uuid::Error;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Uuid::parse_str(value).map(Self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_ids_round_trip() {
        let id = DriftId::new();
        assert!(matches!(
            id.to_string().parse::<DriftId>(),
            Ok(parsed) if parsed == id
        ));
    }

    #[test]
    fn generated_ids_are_distinct() {
        assert_ne!(DriftId::new(), DriftId::new());
    }
}
