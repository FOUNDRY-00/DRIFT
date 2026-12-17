//! Typed service registration and module-to-module contracts.

use std::{
    any::{Any, TypeId},
    collections::HashMap,
    sync::{Arc, RwLock},
};

use thiserror::Error;

use crate::{events::EventBus, tasks::TaskSupervisor};

/// Failures from the typed in-process service registry.
#[derive(Debug, Error, Eq, PartialEq)]
pub enum ContractError {
    /// A service of the same concrete type is already registered.
    #[error("service type is already registered")]
    DuplicateService,
    /// No service of the requested concrete type is registered.
    #[error("requested service type is not registered")]
    MissingService,
    /// The registry lock was poisoned by a panicking thread.
    #[error("service registry lock is poisoned")]
    RegistryPoisoned,
}

/// Thread-safe typed registry for in-process module services.
///
/// Services are registered once by concrete type. Consumers resolve an Arc
/// rather than depending on global mutable state or concrete module internals.
#[derive(Clone, Default)]
pub struct ServiceRegistry {
    entries: Arc<RwLock<HashMap<TypeId, Arc<dyn Any + Send + Sync>>>>,
}

impl ServiceRegistry {
    /// Register one service instance under its concrete Rust type.
    ///
    /// # Errors
    ///
    /// Returns DuplicateService if that type already has an owner, or
    /// RegistryPoisoned if another thread panicked while holding the lock.
    pub fn register<T>(&self, service: T) -> Result<(), ContractError>
    where
        T: Any + Send + Sync,
    {
        let mut entries = self
            .entries
            .write()
            .map_err(|_| ContractError::RegistryPoisoned)?;
        match entries.entry(TypeId::of::<T>()) {
            std::collections::hash_map::Entry::Vacant(entry) => {
                entry.insert(Arc::new(service));
                Ok(())
            }
            std::collections::hash_map::Entry::Occupied(_) => Err(ContractError::DuplicateService),
        }
    }

    /// Resolve a previously registered service by its concrete type.
    ///
    /// # Errors
    ///
    /// Returns MissingService when no instance is registered and
    /// RegistryPoisoned if the registry lock cannot be acquired.
    pub fn resolve<T>(&self) -> Result<Arc<T>, ContractError>
    where
        T: Any + Send + Sync,
    {
        let service = self
            .entries
            .read()
            .map_err(|_| ContractError::RegistryPoisoned)?
            .get(&TypeId::of::<T>())
            .cloned()
            .ok_or(ContractError::MissingService)?;
        service
            .downcast::<T>()
            .map_err(|_| ContractError::MissingService)
    }

    /// Return the number of registered concrete service types.
    ///
    /// # Errors
    ///
    /// Returns RegistryPoisoned if the registry lock cannot be acquired.
    pub fn len(&self) -> Result<usize, ContractError> {
        self.entries
            .read()
            .map(|entries| entries.len())
            .map_err(|_| ContractError::RegistryPoisoned)
    }

    /// Report whether the registry contains no services.
    ///
    /// # Errors
    ///
    /// Returns RegistryPoisoned if the registry lock cannot be acquired.
    pub fn is_empty(&self) -> Result<bool, ContractError> {
        self.len().map(|length| length == 0)
    }
}

/// Shared, explicitly passed context available to every platform module.
#[derive(Clone)]
pub struct ModuleContext {
    /// Typed services registered by platform modules.
    pub services: ServiceRegistry,
    /// In-process event publication and subscription.
    pub events: EventBus,
    /// Supervised background work owned by the application process.
    pub tasks: Arc<TaskSupervisor>,
}

impl ModuleContext {
    /// Construct a module context from the process-owned infrastructure.
    #[must_use]
    pub fn new(services: ServiceRegistry, events: EventBus, tasks: Arc<TaskSupervisor>) -> Self {
        Self {
            services,
            events,
            tasks,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_and_resolves_a_service_once() {
        let registry = ServiceRegistry::default();
        assert!(registry.register(String::from("service")).is_ok());
        assert_eq!(
            registry
                .resolve::<String>()
                .map(|value| value.as_str().to_owned()),
            Ok("service".into())
        );
        assert_eq!(
            registry.register(String::from("duplicate")),
            Err(ContractError::DuplicateService)
        );
    }

    #[test]
    fn missing_service_is_reported() {
        let registry = ServiceRegistry::default();
        assert_eq!(
            registry.resolve::<u64>().err(),
            Some(ContractError::MissingService)
        );
    }
}
