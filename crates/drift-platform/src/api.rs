//! Versioned HTTP API and request lifecycle middleware.

use std::time::Instant;

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderValue, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::get,
};
use serde::Serialize;
use serde_json::json;
use uuid::Uuid;

use crate::{events::EventBus, health::HealthService};

/// Current stable HTTP API version.
pub const API_VERSION: &str = "v1";

/// Health response returned by the versioned API.
#[derive(Debug, Serialize)]
pub struct HealthResponse {
    /// Health state: ok or unavailable.
    pub status: &'static str,
    /// Stable process service identifier.
    pub service: String,
    /// Current API contract version.
    pub api_version: &'static str,
}

/// Request-scoped metadata propagated through the API lifecycle.
#[derive(Clone, Copy, Debug)]
pub struct RequestMetadata {
    /// Server-generated correlation identifier.
    pub request_id: Uuid,
}

/// Construct the API router with health endpoints and lifecycle instrumentation.
pub fn router(health: std::sync::Arc<HealthService>, events: EventBus) -> Router {
    Router::new()
        .route("/api/v1/health/live", get(liveness))
        .route("/api/v1/health/ready", get(readiness))
        .with_state(health)
        .layer(middleware::from_fn_with_state(events, request_lifecycle))
}

async fn liveness(State(health): State<std::sync::Arc<HealthService>>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: health.service_name().to_owned(),
        api_version: API_VERSION,
    })
}

async fn readiness(
    State(health): State<std::sync::Arc<HealthService>>,
) -> (StatusCode, Json<HealthResponse>) {
    let ready = health.is_ready().await;
    let response = HealthResponse {
        status: if ready { "ok" } else { "unavailable" },
        service: health.service_name().to_owned(),
        api_version: API_VERSION,
    };
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(response))
}

async fn request_lifecycle(
    State(events): State<EventBus>,
    mut request: Request,
    next: Next,
) -> Response {
    let request_id = Uuid::new_v4();
    let method = request.method().as_str().to_owned();
    let started = Instant::now();
    request
        .extensions_mut()
        .insert(RequestMetadata { request_id });

    let mut response = next.run(request).await;
    let status = response.status().as_u16();
    if let Ok(value) = HeaderValue::try_from(request_id.to_string()) {
        response.headers_mut().insert("x-request-id", value);
    }
    if let Ok(value) = HeaderValue::try_from(API_VERSION) {
        response.headers_mut().insert("x-drift-api-version", value);
    }

    let duration_ms = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
    if let Err(error) = events.publish(
        "platform.http.request.completed",
        Some(request_id),
        json!({ "method": method, "status": status, "duration_ms": duration_ms }),
    ) {
        tracing::warn!(%error, request_id = %request_id, "request lifecycle event could not be published");
    }
    tracing::info!(
        request_id = %request_id,
        method = %method,
        status,
        duration_ms,
        "HTTP request completed"
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::{Database, DatabaseError, DatabaseTransaction};
    use async_trait::async_trait;
    use axum::{body::Body, http::Request};
    use std::sync::Arc;
    use tower::ServiceExt;

    struct TestDatabase {
        ready: bool,
    }

    #[async_trait]
    impl Database for TestDatabase {
        async fn ping(&self) -> Result<(), DatabaseError> {
            if self.ready {
                Ok(())
            } else {
                Err(DatabaseError::InvalidStatement)
            }
        }
        async fn begin(&self) -> Result<Box<dyn DatabaseTransaction>, DatabaseError> {
            Err(DatabaseError::InvalidStatement)
        }
    }

    #[tokio::test]
    async fn exposes_versioned_liveness_and_request_identity() {
        let health = Arc::new(HealthService::new(
            "test-service",
            Arc::new(TestDatabase { ready: true }),
        ));
        let app = router(health, EventBus::default());
        let request = Request::builder()
            .uri("/api/v1/health/live")
            .body(Body::empty());
        assert!(request.is_ok());
        if let Ok(request) = request {
            let response = app.oneshot(request).await;
            assert!(response.is_ok());
            if let Ok(response) = response {
                assert_eq!(response.status(), StatusCode::OK);
                assert!(response.headers().contains_key("x-request-id"));
                assert_eq!(
                    response
                        .headers()
                        .get("x-drift-api-version")
                        .and_then(|v| v.to_str().ok()),
                    Some("v1")
                );
            }
        }
    }

    #[tokio::test]
    async fn readiness_fails_when_database_is_unavailable() {
        let health = Arc::new(HealthService::new(
            "test-service",
            Arc::new(TestDatabase { ready: false }),
        ));
        let app = router(health, EventBus::default());
        let request = Request::builder()
            .uri("/api/v1/health/ready")
            .body(Body::empty());
        assert!(request.is_ok());
        if let Ok(request) = request {
            let response = app.oneshot(request).await;
            assert!(response.is_ok());
            if let Ok(response) = response {
                assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            }
        }
    }
}
