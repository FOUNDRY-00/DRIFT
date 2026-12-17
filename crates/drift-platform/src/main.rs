//! DRIFT platform executable.

#[tokio::main]
async fn main() -> Result<(), drift_platform::PlatformError> {
    drift_platform::run().await
}
