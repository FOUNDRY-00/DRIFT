//! Versioned HTTP API and request lifecycle middleware.

use std::time::Instant;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::{
    events::EventBus,
    health::HealthService,
    identity::{Account, AuthSession, IdentityError, IdentityService},
};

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

#[derive(Clone)]
struct ApiState {
    health: std::sync::Arc<HealthService>,
    identity: std::sync::Arc<IdentityService>,
}

/// Construct the API router with health, account, authentication, and lifecycle routes.
/// JSON request bodies are capped at 16 KiB before deserialization.
pub fn router(
    health: std::sync::Arc<HealthService>,
    events: EventBus,
    identity: std::sync::Arc<IdentityService>,
) -> Router {
    Router::new()
        .route("/api/v1/health/live", get(liveness))
        .route("/api/v1/health/ready", get(readiness))
        .route("/api/v1/auth/register", post(register))
        .route("/api/v1/auth/login", post(login))
        .route("/api/v1/auth/logout", post(logout))
        .route("/api/v1/accounts/me", get(current_account))
        .route("/api/v1/accounts/me/password", post(change_password))
        .with_state(ApiState { health, identity })
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(middleware::from_fn_with_state(events, request_lifecycle))
}

async fn liveness(State(state): State<ApiState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: state.health.service_name().to_owned(),
        api_version: API_VERSION,
    })
}

async fn readiness(State(state): State<ApiState>) -> (StatusCode, Json<HealthResponse>) {
    let ready = state.health.is_ready().await;
    let response = HealthResponse {
        status: if ready { "ok" } else { "unavailable" },
        service: state.health.service_name().to_owned(),
        api_version: API_VERSION,
    };
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(response))
}

#[derive(Debug, Deserialize)]
struct RegisterRequest {
    email: String,
    display_name: String,
    password: String,
}

#[derive(Debug, Deserialize)]
struct LoginRequest {
    email: String,
    password: String,
}

#[derive(Debug, Deserialize)]
struct ChangePasswordRequest {
    current_password: String,
    new_password: String,
}

struct ApiError(IdentityError);

impl From<IdentityError> for ApiError {
    fn from(error: IdentityError) -> Self {
        Self(error)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self.0 {
            IdentityError::InvalidInput(message) => {
                (StatusCode::BAD_REQUEST, "invalid_request", message)
            }
            IdentityError::EmailAlreadyRegistered => (
                StatusCode::CONFLICT,
                "account_exists",
                "an account with this email address already exists",
            ),
            IdentityError::InvalidCredentials => (
                StatusCode::UNAUTHORIZED,
                "invalid_credentials",
                "email or password is incorrect",
            ),
            IdentityError::InvalidSession => (
                StatusCode::UNAUTHORIZED,
                "invalid_session",
                "session is invalid or expired",
            ),
            IdentityError::Database(_)
            | IdentityError::PasswordProcessing
            | IdentityError::WorkerFailure => {
                tracing::error!("identity operation failed internally");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "the request could not be completed",
                )
            }
        };
        (
            status,
            Json(json!({
                "error": {
                    "code": code,
                    "message": message
                }
            })),
        )
            .into_response()
    }
}

async fn register(
    State(state): State<ApiState>,
    Json(request): Json<RegisterRequest>,
) -> Result<(StatusCode, Json<AuthSession>), ApiError> {
    let session = state
        .identity
        .register(&request.email, &request.display_name, &request.password)
        .await?;
    Ok((StatusCode::CREATED, Json(session)))
}

async fn login(
    State(state): State<ApiState>,
    Json(request): Json<LoginRequest>,
) -> Result<Json<AuthSession>, ApiError> {
    let session = state
        .identity
        .login(&request.email, &request.password)
        .await?;
    Ok(Json(session))
}

async fn logout(State(state): State<ApiState>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let token = bearer_token(&headers)?;
    state.identity.logout(token).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn current_account(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<Account>, ApiError> {
    let token = bearer_token(&headers)?;
    Ok(Json(state.identity.authenticate(token).await?))
}

async fn change_password(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<ChangePasswordRequest>,
) -> Result<StatusCode, ApiError> {
    let token = bearer_token(&headers)?;
    let account = state.identity.authenticate(token).await?;
    state
        .identity
        .change_password(account.id, &request.current_password, &request.new_password)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

fn bearer_token(headers: &HeaderMap) -> Result<&str, ApiError> {
    let value = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ApiError(IdentityError::InvalidSession))?;
    let (scheme, token) = value
        .split_once(' ')
        .ok_or_else(|| ApiError(IdentityError::InvalidSession))?;
    if !scheme.eq_ignore_ascii_case("Bearer") || token.is_empty() || token.contains(' ') {
        return Err(ApiError(IdentityError::InvalidSession));
    }
    Ok(token)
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
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response
        .headers_mut()
        .insert("referrer-policy", HeaderValue::from_static("no-referrer"));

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
        let identity = Arc::new(IdentityService::new(Arc::new(TestDatabase { ready: true })));
        let app = router(health, EventBus::default(), identity);
        let mut request = Request::new(Body::empty());
        *request.uri_mut() = axum::http::Uri::from_static("/api/v1/health/live");
        let response = app.oneshot(request).await;
        let response = match response {
            Ok(response) => response,
            Err(never) => match never {},
        };
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers().contains_key("x-request-id"));
        assert_eq!(
            response
                .headers()
                .get("x-drift-api-version")
                .and_then(|value| value.to_str().ok()),
            Some("v1")
        );
    }

    #[tokio::test]
    async fn readiness_fails_when_database_is_unavailable() {
        let health = Arc::new(HealthService::new(
            "test-service",
            Arc::new(TestDatabase { ready: false }),
        ));
        let identity = Arc::new(IdentityService::new(Arc::new(TestDatabase {
            ready: false,
        })));
        let app = router(health, EventBus::default(), identity);
        let mut request = Request::new(Body::empty());
        *request.uri_mut() = axum::http::Uri::from_static("/api/v1/health/ready");
        let response = app.oneshot(request).await;
        let response = match response {
            Ok(response) => response,
            Err(never) => match never {},
        };
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn protected_account_route_requires_a_bearer_session() {
        let database = Arc::new(TestDatabase { ready: true });
        let health = Arc::new(HealthService::new("test-service", database.clone()));
        let identity = Arc::new(IdentityService::new(database));
        let app = router(health, EventBus::default(), identity);
        let mut request = Request::new(Body::empty());
        *request.uri_mut() = axum::http::Uri::from_static("/api/v1/accounts/me");
        let response = app.oneshot(request).await;
        let response = match response {
            Ok(response) => response,
            Err(never) => match never {},
        };
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            response
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|value| value.to_str().ok()),
            Some("no-store")
        );
    }

    #[tokio::test]
    async fn authentication_endpoint_rejects_oversized_json_before_handling() {
        let database = Arc::new(TestDatabase { ready: true });
        let health = Arc::new(HealthService::new("test-service", database.clone()));
        let identity = Arc::new(IdentityService::new(database));
        let app = router(health, EventBus::default(), identity);
        let body = format!(r#"{{"email":"{}"}}"#, "a".repeat(20 * 1024));
        let request = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/login")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body));
        assert!(request.is_ok());
        let Some(request) = request.ok() else {
            return;
        };
        let response = app.oneshot(request).await;
        let response = match response {
            Ok(response) => response,
            Err(never) => match never {},
        };
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
