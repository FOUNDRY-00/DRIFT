//! Deterministic module registration, dependency ordering, and lifecycle management.

use std::{collections::HashSet, sync::Arc, time::Duration};

use async_trait::async_trait;
use thiserror::Error;
use tokio::time::timeout;

use crate::{
    channels::ChannelService,
    communities::CommunityService,
    contracts::{ContractError, ModuleContext},
    health::HealthService,
    identity::IdentityService,
    messaging::MessageService,
    notifications::NotificationService,
    media::MediaService,
    persistence::DatabaseHandle,
    profiles::ProfileService,
};

/// Errors produced by the platform module lifecycle.
#[derive(Debug, Error)]
pub enum ModuleError {
    /// Two modules attempted to register the same module name.
    #[error("module {0} is already registered")]
    Duplicate(&'static str),
    /// A declared dependency is not present in the registry.
    #[error("module {module} requires missing module {dependency}")]
    MissingDependency {
        module: &'static str,
        dependency: &'static str,
    },
    /// Module dependencies contain a cycle.
    #[error("module dependency graph contains a cycle")]
    DependencyCycle,
    /// A module failed during registration or startup.
    #[error("module {module} failed during {stage}: {reason}")]
    Lifecycle {
        module: &'static str,
        stage: &'static str,
        reason: String,
    },
    /// Module shutdown exceeded its allotted time.
    #[error("module shutdown exceeded the graceful shutdown budget")]
    ShutdownTimeout,
    /// One or more modules failed while stopping.
    #[error("one or more modules failed to stop: {0}")]
    ShutdownFailures(String),
    /// A typed service contract could not be resolved or registered.
    #[error(transparent)]
    Contract(#[from] ContractError),
}

/// Lifecycle contract implemented by each first-party platform module.
#[async_trait]
pub trait PlatformModule: Send + Sync {
    /// Stable module name used for dependency declarations and diagnostics.
    fn name(&self) -> &'static str;

    /// Names of modules that must finish startup before this module.
    fn dependencies(&self) -> &'static [&'static str] {
        &[]
    }

    /// Register this module services before any module starts.
    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError>;

    /// Start module-owned resources after every module has registered.
    async fn start(&self, context: &ModuleContext) -> Result<(), ModuleError>;

    /// Stop module-owned resources during reverse-order shutdown.
    async fn stop(&self, context: &ModuleContext) -> Result<(), ModuleError>;
}

/// Registry that validates and starts modules in dependency order.
#[derive(Default)]
pub struct ModuleRegistry {
    modules: Vec<Arc<dyn PlatformModule>>,
}

impl ModuleRegistry {
    /// Add a module before startup.
    ///
    /// # Errors
    ///
    /// Returns Duplicate when a module with the same stable name exists.
    pub fn register(&mut self, module: Arc<dyn PlatformModule>) -> Result<(), ModuleError> {
        if self
            .modules
            .iter()
            .any(|registered| registered.name() == module.name())
        {
            return Err(ModuleError::Duplicate(module.name()));
        }
        self.modules.push(module);
        Ok(())
    }

    /// Register every module, then start them in a deterministic dependency order.
    ///
    /// If startup fails, already-started modules are stopped in reverse order
    /// before the error is returned.
    ///
    /// # Errors
    ///
    /// Returns an error for missing dependencies, cycles, registration failures,
    /// or startup failures.
    pub async fn start_all(&self, context: ModuleContext) -> Result<ModuleRuntime, ModuleError> {
        let ordered = self.ordered_modules()?;
        for module in &ordered {
            module
                .register(&context)
                .await
                .map_err(|error| ModuleError::Lifecycle {
                    module: module.name(),
                    stage: "registration",
                    reason: error.to_string(),
                })?;
        }

        let mut started: Vec<Arc<dyn PlatformModule>> = Vec::new();
        for module in ordered {
            if let Err(error) = module.start(&context).await {
                for started_module in started.iter().rev() {
                    if let Err(stop_error) = started_module.stop(&context).await {
                        tracing::error!(
                            module = started_module.name(),
                            error = %stop_error,
                            "module rollback after startup failure failed"
                        );
                    }
                }
                return Err(ModuleError::Lifecycle {
                    module: module.name(),
                    stage: "startup",
                    reason: error.to_string(),
                });
            }
            tracing::info!(module = module.name(), "platform module started");
            started.push(module);
        }

        Ok(ModuleRuntime { context, started })
    }

    fn ordered_modules(&self) -> Result<Vec<Arc<dyn PlatformModule>>, ModuleError> {
        let known: HashSet<&'static str> =
            self.modules.iter().map(|module| module.name()).collect();
        for module in &self.modules {
            for dependency in module.dependencies() {
                if !known.contains(dependency) {
                    return Err(ModuleError::MissingDependency {
                        module: module.name(),
                        dependency,
                    });
                }
            }
        }

        let mut ordered = Vec::with_capacity(self.modules.len());
        let mut completed = HashSet::new();
        while ordered.len() < self.modules.len() {
            let next = self.modules.iter().find(|module| {
                !completed.contains(module.name())
                    && module
                        .dependencies()
                        .iter()
                        .all(|dependency| completed.contains(dependency))
            });
            let Some(module) = next else {
                return Err(ModuleError::DependencyCycle);
            };
            completed.insert(module.name());
            ordered.push(Arc::clone(module));
        }
        Ok(ordered)
    }
}

/// Started modules and their shared context, shut down in reverse dependency order.
pub struct ModuleRuntime {
    context: ModuleContext,
    started: Vec<Arc<dyn PlatformModule>>,
}

impl ModuleRuntime {
    /// Stop all started modules in reverse dependency order within the supplied budget.
    ///
    /// # Errors
    ///
    /// Returns an error if a module fails to stop or the shutdown budget expires.
    pub async fn shutdown(self, grace_period: Duration) -> Result<(), ModuleError> {
        let stop_all = async {
            let mut failures = Vec::new();
            for module in self.started.iter().rev() {
                if let Err(error) = module.stop(&self.context).await {
                    failures.push(format!("{}: {error}", module.name()));
                } else {
                    tracing::info!(module = module.name(), "platform module stopped");
                }
            }
            failures
        };

        match timeout(grace_period, stop_all).await {
            Ok(failures) if failures.is_empty() => Ok(()),
            Ok(failures) => Err(ModuleError::ShutdownFailures(failures.join("; "))),
            Err(_) => Err(ModuleError::ShutdownTimeout),
        }
    }
}

/// Core module providing the dependency-aware health service.
pub struct CoreModule {
    service_name: String,
}

impl CoreModule {
    /// Construct the core module with the process service identity.
    #[must_use]
    pub fn new(service_name: impl Into<String>) -> Self {
        Self {
            service_name: service_name.into(),
        }
    }
}

#[async_trait]
impl PlatformModule for CoreModule {
    fn name(&self) -> &'static str {
        "core-health"
    }

    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context.services.register(HealthService::new(
            self.service_name.clone(),
            Arc::clone(&database.0),
        ))?;
        Ok(())
    }

    async fn start(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let health = context.services.resolve::<HealthService>()?;
        if !health.is_ready().await {
            return Err(ModuleError::Lifecycle {
                module: self.name(),
                stage: "startup",
                reason: "database readiness check failed".into(),
            });
        }
        Ok(())
    }

    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }
}

/// User module that publishes profile, relationship, privacy, and presence services.
pub struct UsersModule;

#[async_trait]
impl PlatformModule for UsersModule {
    fn name(&self) -> &'static str {
        "users"
    }

    fn dependencies(&self) -> &'static [&'static str] {
        &["identity"]
    }

    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context
            .services
            .register(ProfileService::new(Arc::clone(&database.0)))?;
        Ok(())
    }

    async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }

    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }
}

/// Identity module that publishes the account and authentication service.
pub struct IdentityModule;

#[async_trait]
impl PlatformModule for IdentityModule {
    fn name(&self) -> &'static str {
        "identity"
    }

    fn dependencies(&self) -> &'static [&'static str] {
        &["core-health"]
    }

    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context
            .services
            .register(IdentityService::new(Arc::clone(&database.0)))?;
        Ok(())
    }

    async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }

    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }
}

/// Channel module that publishes channel, role, and permission services.
pub struct ChannelModule;

#[async_trait]
impl PlatformModule for ChannelModule {
    fn name(&self) -> &'static str {
        "channels"
    }

    fn dependencies(&self) -> &'static [&'static str] {
        &["communities"]
    }

    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context
            .services
            .register(ChannelService::new(Arc::clone(&database.0)))?;
        Ok(())
    }

    async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }

    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }
}

/// Messaging module that publishes durable channel message operations.
pub struct MessagingModule;

#[async_trait]
impl PlatformModule for MessagingModule {
    fn name(&self) -> &'static str {
        "messaging"
    }

    fn dependencies(&self) -> &'static [&'static str] {
        &["channels"]
    }

    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context
            .services
            .register(MessageService::new(Arc::clone(&database.0)))?;
        Ok(())
    }

    async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }

    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }
}

/// Media module that publishes the owned media lifecycle service.
pub struct MediaModule;

#[async_trait]
impl PlatformModule for MediaModule {
    fn name(&self) -> &'static str { "media" }
    fn dependencies(&self) -> &'static [&'static str] { &["users"] }
    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context.services.register(MediaService::new(Arc::clone(&database.0)))?;
        Ok(())
    }
    async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> { Ok(()) }
    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> { Ok(()) }
}

/// Notifications module that publishes the durable recipient inbox service.
pub struct NotificationsModule;

#[async_trait]
impl PlatformModule for NotificationsModule {
    fn name(&self) -> &'static str { "notifications" }
    fn dependencies(&self) -> &'static [&'static str] { &["messaging"] }
    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context.services.register(NotificationService::new(Arc::clone(&database.0)))?;
        Ok(())
    }
    async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> { Ok(()) }
    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> { Ok(()) }
}

/// Communities module that publishes the workspace and membership service.
pub struct CommunitiesModule;

#[async_trait]
impl PlatformModule for CommunitiesModule {
    fn name(&self) -> &'static str {
        "communities"
    }

    fn dependencies(&self) -> &'static [&'static str] {
        &["users"]
    }

    async fn register(&self, context: &ModuleContext) -> Result<(), ModuleError> {
        let database = context.services.resolve::<DatabaseHandle>()?;
        context
            .services
            .register(CommunityService::new(Arc::clone(&database.0)))?;
        Ok(())
    }

    async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }

    async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct RecordingModule {
        module_name: &'static str,
        required: &'static [&'static str],
        order: Arc<Mutex<Vec<&'static str>>>,
        fail_start: bool,
    }

    #[async_trait]
    impl PlatformModule for RecordingModule {
        fn name(&self) -> &'static str {
            self.module_name
        }
        fn dependencies(&self) -> &'static [&'static str] {
            self.required
        }
        async fn register(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
            Ok(())
        }
        async fn start(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
            if self.fail_start {
                return Err(ModuleError::Lifecycle {
                    module: self.module_name,
                    stage: "test startup",
                    reason: "injected failure".into(),
                });
            }
            if let Ok(mut order) = self.order.lock() {
                order.push(self.module_name);
            }
            Ok(())
        }
        async fn stop(&self, _context: &ModuleContext) -> Result<(), ModuleError> {
            if let Ok(mut order) = self.order.lock() {
                order.push(self.module_name);
            }
            Ok(())
        }
    }

    fn context() -> ModuleContext {
        ModuleContext::new(
            crate::contracts::ServiceRegistry::default(),
            crate::events::EventBus::default(),
            Arc::new(crate::tasks::TaskSupervisor::default()),
        )
    }

    #[tokio::test]
    async fn starts_in_dependency_order_and_stops_in_reverse() {
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut registry = ModuleRegistry::default();
        assert!(
            registry
                .register(Arc::new(RecordingModule {
                    module_name: "second",
                    required: &["first"],
                    order: Arc::clone(&order),
                    fail_start: false
                }))
                .is_ok()
        );
        assert!(
            registry
                .register(Arc::new(RecordingModule {
                    module_name: "first",
                    required: &[],
                    order: Arc::clone(&order),
                    fail_start: false
                }))
                .is_ok()
        );
        let runtime = registry.start_all(context()).await;
        assert!(runtime.is_ok());
        if let Ok(runtime) = runtime {
            assert!(runtime.shutdown(Duration::from_secs(1)).await.is_ok());
        }
        assert_eq!(
            order.lock().map(|value| value.clone()).ok(),
            Some(vec!["first", "second", "second", "first"])
        );
    }

    #[tokio::test]
    async fn rejects_missing_dependencies_before_startup() {
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut registry = ModuleRegistry::default();
        assert!(
            registry
                .register(Arc::new(RecordingModule {
                    module_name: "child",
                    required: &["missing"],
                    order,
                    fail_start: false
                }))
                .is_ok()
        );
        assert!(matches!(
            registry.start_all(context()).await,
            Err(ModuleError::MissingDependency { .. })
        ));
    }

    #[tokio::test]
    async fn rejects_dependency_cycles() {
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut registry = ModuleRegistry::default();
        assert!(
            registry
                .register(Arc::new(RecordingModule {
                    module_name: "left",
                    required: &["right"],
                    order: Arc::clone(&order),
                    fail_start: false
                }))
                .is_ok()
        );
        assert!(
            registry
                .register(Arc::new(RecordingModule {
                    module_name: "right",
                    required: &["left"],
                    order,
                    fail_start: false
                }))
                .is_ok()
        );
        assert!(matches!(
            registry.start_all(context()).await,
            Err(ModuleError::DependencyCycle)
        ));
    }

    #[tokio::test]
    async fn rolls_back_started_modules_after_startup_failure() {
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut registry = ModuleRegistry::default();
        assert!(
            registry
                .register(Arc::new(RecordingModule {
                    module_name: "first",
                    required: &[],
                    order: Arc::clone(&order),
                    fail_start: false
                }))
                .is_ok()
        );
        assert!(
            registry
                .register(Arc::new(RecordingModule {
                    module_name: "second",
                    required: &["first"],
                    order: Arc::clone(&order),
                    fail_start: true
                }))
                .is_ok()
        );
        assert!(matches!(
            registry.start_all(context()).await,
            Err(ModuleError::Lifecycle {
                stage: "startup",
                ..
            })
        ));
        assert_eq!(
            order.lock().map(|value| value.clone()).ok(),
            Some(vec!["first", "first"])
        );
    }
}
