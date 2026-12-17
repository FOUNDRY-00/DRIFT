//! Cross-platform process shutdown signal handling.

use std::io;

/// Wait for the operating system graceful shutdown signal.
///
/// Unix processes observe both SIGINT and SIGTERM. Other platforms observe
/// Ctrl-C. Signal registration failures are returned to the caller.
///
/// # Errors
///
/// Returns an I/O error if the operating system signal handler cannot be installed.
pub async fn shutdown_signal() -> io::Result<()> {
    let ctrl_c = tokio::signal::ctrl_c();

    #[cfg(unix)]
    {
        let mut terminate = tokio::signal::unix::signal(
            tokio::signal::unix::SignalKind::terminate(),
        )?;
        tokio::select! {
            result = ctrl_c => result,
            _ = terminate.recv() => Ok(()),
        }
    }

    #[cfg(not(unix))]
    {
        ctrl_c.await
    }
}
