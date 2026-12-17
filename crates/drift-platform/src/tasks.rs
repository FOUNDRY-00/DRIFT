//! Structured background task supervision and cancellation.

use std::{future::Future, time::Duration};

use thiserror::Error;
use tokio::{task::JoinSet, time::timeout};
use tokio_util::sync::CancellationToken;

/// Errors from background task registration and draining.
#[derive(Debug, Error, Eq, PartialEq)]
pub enum TaskError {
    /// A task name was empty or exceeded the supported length.
    #[error("task name must contain between 1 and 96 bytes")]
    InvalidName,
    /// New work was submitted after shutdown began.
    #[error("task supervisor is shutting down")]
    ShuttingDown,
    /// One or more tasks failed while being drained.
    #[error("background task failures: {0}")]
    Failures(String),
    /// Tasks did not finish within the supplied shutdown budget.
    #[error("background tasks exceeded the graceful shutdown budget")]
    ShutdownTimeout,
}

/// Owns background tasks and provides cooperative cancellation plus bounded draining.
pub struct TaskSupervisor {
    cancellation: CancellationToken,
    tasks: tokio::sync::Mutex<JoinSet<(String, Result<(), String>)>>,
}

impl Default for TaskSupervisor {
    fn default() -> Self {
        Self {
            cancellation: CancellationToken::new(),
            tasks: tokio::sync::Mutex::new(JoinSet::new()),
        }
    }
}

impl TaskSupervisor {
    /// Obtain a cancellation token for long-running supervised task loops.
    #[must_use]
    pub fn cancellation_token(&self) -> CancellationToken {
        self.cancellation.clone()
    }

    /// Spawn a named task owned by this supervisor.
    ///
    /// Tasks should observe cancellation_token() and return promptly when it
    /// is cancelled. Panics are captured as join failures during shutdown.
    ///
    /// # Errors
    ///
    /// Returns an error when the task name is invalid or shutdown has started.
    pub async fn spawn<F>(&self, name: impl Into<String>, future: F) -> Result<(), TaskError>
    where
        F: Future<Output = Result<(), String>> + Send + 'static,
    {
        let name = name.into();
        if name.trim().is_empty() || name.len() > 96 {
            return Err(TaskError::InvalidName);
        }
        if self.cancellation.is_cancelled() {
            return Err(TaskError::ShuttingDown);
        }
        let mut tasks = self.tasks.lock().await;
        if self.cancellation.is_cancelled() {
            return Err(TaskError::ShuttingDown);
        }
        tasks.spawn(async move { (name, future.await) });
        Ok(())
    }

    /// Cancel all supervised tasks and wait for completion within the given budget.
    ///
    /// # Errors
    ///
    /// Returns aggregated task failures or ShutdownTimeout if tasks must be aborted.
    pub async fn shutdown(&self, grace_period: Duration) -> Result<(), TaskError> {
        self.cancellation.cancel();
        let mut tasks = self.tasks.lock().await;
        let drain = async {
            let mut failures = Vec::new();
            while let Some(result) = tasks.join_next().await {
                match result {
                    Ok((name, Ok(()))) => tracing::debug!(task = %name, "background task stopped"),
                    Ok((name, Err(error))) => failures.push(format!("{name}: {error}")),
                    Err(error) => failures.push(format!("task join failure: {error}")),
                }
            }
            failures
        };

        match timeout(grace_period, drain).await {
            Ok(failures) if failures.is_empty() => Ok(()),
            Ok(failures) => Err(TaskError::Failures(failures.join("; "))),
            Err(_) => {
                tasks.abort_all();
                while tasks.join_next().await.is_some() {}
                Err(TaskError::ShutdownTimeout)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancels_and_joins_a_cooperative_task() {
        let supervisor = TaskSupervisor::default();
        let cancellation = supervisor.cancellation_token();
        let spawn_result = supervisor
            .spawn("cooperative-worker", async move {
                cancellation.cancelled().await;
                Ok(())
            })
            .await;
        assert!(spawn_result.is_ok());
        assert!(supervisor.shutdown(Duration::from_secs(1)).await.is_ok());
        assert!(matches!(
            supervisor.spawn("late-task", async { Ok(()) }).await,
            Err(TaskError::ShuttingDown)
        ));
    }

    #[tokio::test]
    async fn rejects_empty_task_names() {
        let supervisor = TaskSupervisor::default();
        assert_eq!(
            supervisor.spawn(" ", async { Ok(()) }).await.err(),
            Some(TaskError::InvalidName)
        );
    }
}
