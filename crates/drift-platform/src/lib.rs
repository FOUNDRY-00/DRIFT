//! Core DRIFT application runtime, service contracts, and infrastructure boundaries.

pub mod api;
pub mod channels;
pub mod communities;
pub mod contracts;
pub mod events;
pub mod health;
pub mod identity;
pub mod messaging;
pub mod media;
pub mod notifications;
pub mod modules;
pub mod persistence;
pub mod profiles;
pub mod realtime;
pub mod shutdown;
pub mod tasks;

use std::{env, io, net::TcpListener, sync::Arc};

use drift_foundation::{
    DriftConfig,
    config::ConfigError,
    telemetry::{TelemetryError, init_telemetry},
};
use thiserror::Error;
use tokio::time::timeout_at;
use tokio_util::sync::CancellationToken;

use crate::{
    contracts::{ContractError, ModuleContext, ServiceRegistry},
    events::EventBus,
    health::HealthService,
    modules::{
        ChannelModule, CommunitiesModule, CoreModule, IdentityModule, MediaModule, MessagingModule, ModuleError,
        ModuleRegistry, NotificationsModule, UsersModule,
    },
    persistence::{Database, DatabaseError, DatabaseHandle, PgDatabase},
    shutdown::shutdown_signal,
    tasks::{TaskError, TaskSupervisor},
};

/// Errors that prevent the platform runtime from starting or shutting down cleanly.
#[derive(Debug, Error)]
pub enum PlatformError {
    /// Runtime configuration could not be loaded or validated.
    #[error(transparent)]
    Configuration(#[from] ConfigError),
    /// Process-wide telemetry could not be installed.
    #[error(transparent)]
    Telemetry(#[from] TelemetryError),
    /// The PostgreSQL persistence adapter failed.
    #[error(transparent)]
    Database(#[from] DatabaseError),
    /// A module failed to register, start, or stop.
    #[error(transparent)]
    Module(#[from] ModuleError),
    /// A typed service contract failed.
    #[error(transparent)]
    Contract(#[from] ContractError),
    /// A background task failed or exceeded the shutdown budget.
    #[error(transparent)]
    Task(#[from] TaskError),
    /// A required database connection string is missing.
    #[error("DRIFT_DATABASE_URL must be configured before starting DRIFT")]
    MissingDatabaseUrl,
    /// The network listener or operating-system signal handler failed.
    #[error("operating-system operation failed: {0}")]
    OperatingSystem(#[from] io::Error),
    /// The HTTP server failed.
    #[error("HTTP server failed: {0}")]
    Server(#[source] io::Error),
    /// The HTTP server did not drain within the configured shutdown budget.
    #[error("HTTP server exceeded the graceful shutdown budget")]
    ServerDrainTimeout,
}

/// Start the DRIFT platform process using validated environment configuration.
///
/// PostgreSQL is required for readiness and application startup. The database
/// connection string is read separately from DriftConfig so credentials are
/// never stored in or formatted through the general configuration structure.
///
/// # Errors
///
/// Returns an error when configuration, telemetry, database migration, module
/// startup, network binding, serving, or graceful shutdown fails.
pub async fn run() -> Result<(), PlatformError> {
    let config = DriftConfig::from_env()?;
    init_telemetry(&config)?;

    let database_url =
        env::var("DRIFT_DATABASE_URL").map_err(|_| PlatformError::MissingDatabaseUrl)?;
    let database = Arc::new(PgDatabase::connect(&database_url).await?);
    let database_contract: Arc<dyn Database> = database;

    // Acquire the listening socket before starting modules so a bind failure
    // cannot leave already-started module resources behind.
    let listener = TcpListener::bind(config.bind_address)?;
    listener.set_nonblocking(true)?;
    let listener = tokio::net::TcpListener::from_std(listener)?;

    let services = ServiceRegistry::default();
    services.register(DatabaseHandle(database_contract))?;

    let events = EventBus::default();
    let tasks = Arc::new(TaskSupervisor::default());
    let context = ModuleContext::new(services.clone(), events.clone(), Arc::clone(&tasks));

    let mut registry = ModuleRegistry::default();
    registry.register(Arc::new(CoreModule::new(config.service_name.clone())))?;
    registry.register(Arc::new(IdentityModule))?;
    registry.register(Arc::new(UsersModule))?;
    registry.register(Arc::new(CommunitiesModule))?;
    registry.register(Arc::new(ChannelModule))?;
    registry.register(Arc::new(MessagingModule))?;
    registry.register(Arc::new(NotificationsModule))?;
    registry.register(Arc::new(MediaModule))?;
    let module_runtime = registry.start_all(context).await?;
    let health = services.resolve::<HealthService>()?;
    let identity = services.resolve::<crate::identity::IdentityService>()?;
    let profiles = services.resolve::<crate::profiles::ProfileService>()?;
    let communities = services.resolve::<crate::communities::CommunityService>()?;
    let channels = services.resolve::<crate::channels::ChannelService>()?;
    let messages = services.resolve::<crate::messaging::MessageService>()?;
    let router = api::router(
        health,
        events,
        identity,
        profiles,
        communities,
        channels,
        messages,
    );

    tracing::info!(
        service = %config.service_name,
        address = %config.bind_address,
        environment = ?config.environment,
        "DRIFT platform listening"
    );

    let shutdown_token = CancellationToken::new();
    let server_shutdown = shutdown_token.clone();
    let server = async move {
        axum::serve(listener, router)
            .with_graceful_shutdown(server_shutdown.cancelled_owned())
            .await
    };
    tokio::pin!(server);

    let mut shutdown_deadline: Option<tokio::time::Instant> = None;
    let mut shutdown_signal_error: Option<io::Error> = None;
    let server_result = tokio::select! {
        result = &mut server => result.map_err(PlatformError::Server),
        signal_result = shutdown_signal() => {
            let deadline = tokio::time::Instant::now() + config.shutdown_grace_period;
            shutdown_deadline = Some(deadline);
            shutdown_token.cancel();
            match signal_result {
                Ok(()) => match timeout_at(deadline, &mut server).await {
                    Ok(result) => result.map_err(PlatformError::Server),
                    Err(_) => Err(PlatformError::ServerDrainTimeout),
                },
                Err(error) => {
                    tracing::error!(%error, "shutdown signal handler failed");
                    shutdown_signal_error = Some(error);
                    match timeout_at(deadline, &mut server).await {
                        Ok(result) => result.map_err(PlatformError::Server),
                        Err(_) => Err(PlatformError::ServerDrainTimeout),
                    }
                }
            }
        }
    };

    shutdown_token.cancel();
    let deadline = shutdown_deadline
        .unwrap_or_else(|| tokio::time::Instant::now() + config.shutdown_grace_period);
    let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());

    let task_result = tasks.shutdown(remaining).await;
    let module_remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
    let module_result = module_runtime.shutdown(module_remaining).await;

    if let Some(error) = shutdown_signal_error {
        return Err(PlatformError::OperatingSystem(error));
    }
    server_result?;
    task_result?;
    module_result?;
    tracing::info!("DRIFT platform stopped cleanly");
    Ok(())
}
