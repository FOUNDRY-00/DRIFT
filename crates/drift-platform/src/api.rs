//! Versioned HTTP API and request lifecycle middleware.

use std::time::{Duration, Instant};

use axum::{
    Json, Router,
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        DefaultBodyLimit, Path, Query, Request, State,
    },
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::{
    channels::{
        Channel, ChannelCategory, ChannelError, ChannelKind, ChannelService, CommunityRole,
        CreateChannelInput, RoleInput, UpdateChannelInput,
    },
    communities::{
        Community, CommunityError, CommunityInvitation, CommunityMember, CommunityService,
        CommunityVisibility,
    },
    events::EventBus,
    health::HealthService,
    identity::{Account, AuthSession, IdentityError, IdentityService},
    messaging::{Message, MessageError, MessagePage, MessageService},
    profiles::{
        ContactRequestPolicy, Presence, PrivacySettings, ProfileError, ProfileService,
        ProfileVisibility, RelationshipLists, UserPreferences, UserProfile,
    },
    realtime::RealtimeHub,
};

/// Current stable HTTP API version.
pub const API_VERSION: &str = "v1";
/// Maximum number of concurrent WebSocket sessions in one platform process.
pub const MAX_REALTIME_CONNECTIONS: usize = 10_000;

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
    profiles: std::sync::Arc<ProfileService>,
    communities: std::sync::Arc<CommunityService>,
    channels: std::sync::Arc<ChannelService>,
    messages: std::sync::Arc<MessageService>,
    realtime: RealtimeHub,
    realtime_slots: std::sync::Arc<tokio::sync::Semaphore>,
}

/// Construct the API router with health, account, authentication, and lifecycle routes.
/// JSON request bodies are capped at 16 KiB before deserialization.
pub fn router(
    health: std::sync::Arc<HealthService>,
    events: EventBus,
    identity: std::sync::Arc<IdentityService>,
    profiles: std::sync::Arc<ProfileService>,
    communities: std::sync::Arc<CommunityService>,
    channels: std::sync::Arc<ChannelService>,
    messages: std::sync::Arc<MessageService>,
) -> Router {
    Router::new()
        .route("/api/v1/health/live", get(liveness))
        .route("/api/v1/health/ready", get(readiness))
        .route("/api/v1/realtime", get(realtime_upgrade))
        .route("/api/v1/auth/register", post(register))
        .route("/api/v1/auth/login", post(login))
        .route("/api/v1/auth/logout", post(logout))
        .route("/api/v1/accounts/me", get(current_account))
        .route("/api/v1/accounts/me/password", post(change_password))
        .route(
            "/api/v1/users/me/profile",
            get(my_profile).put(update_profile),
        )
        .route("/api/v1/users/{username}", get(public_profile))
        .route(
            "/api/v1/users/me/privacy",
            get(get_privacy).put(update_privacy),
        )
        .route(
            "/api/v1/users/me/preferences",
            get(get_preferences).put(update_preferences),
        )
        .route(
            "/api/v1/users/me/presence",
            axum::routing::put(update_presence),
        )
        .route("/api/v1/users/{username}/presence", get(get_presence))
        .route("/api/v1/relationships", get(get_relationships))
        .route("/api/v1/relationships/requests", post(send_contact_request))
        .route(
            "/api/v1/relationships/requests/{username}/accept",
            post(accept_contact_request),
        )
        .route(
            "/api/v1/relationships/requests/{username}/decline",
            post(decline_contact_request),
        )
        .route(
            "/api/v1/relationships/requests/{username}",
            axum::routing::delete(cancel_contact_request),
        )
        .route(
            "/api/v1/relationships/friends/{username}",
            axum::routing::delete(remove_friend),
        )
        .route("/api/v1/relationships/blocks", get(list_blocked_users))
        .route(
            "/api/v1/relationships/blocks/{username}",
            axum::routing::put(block_user).delete(unblock_user),
        )
        .route("/api/v1/communities", post(create_community))
        .route("/api/v1/communities/mine", get(my_communities))
        .route("/api/v1/communities/discover", get(discover_communities))
        .route(
            "/api/v1/communities/invitations",
            get(my_community_invitations),
        )
        .route(
            "/api/v1/communities/invitations/{invitation_id}/accept",
            post(accept_community_invitation),
        )
        .route(
            "/api/v1/communities/invitations/{invitation_id}/decline",
            post(decline_community_invitation),
        )
        .route(
            "/api/v1/communities/{slug}",
            get(get_community)
                .put(update_community)
                .delete(delete_community),
        )
        .route("/api/v1/communities/{slug}/members", get(community_members))
        .route(
            "/api/v1/communities/{slug}/members/{username}",
            axum::routing::delete(remove_community_member),
        )
        .route("/api/v1/communities/{slug}/join", post(join_community))
        .route(
            "/api/v1/communities/{slug}/membership",
            axum::routing::delete(leave_community),
        )
        .route(
            "/api/v1/communities/{slug}/invitations",
            post(invite_to_community),
        )
        .route(
            "/api/v1/communities/{slug}/ownership",
            axum::routing::put(transfer_community_ownership),
        )
        .route(
            "/api/v1/communities/{slug}/archive",
            post(archive_community),
        )
        .route(
            "/api/v1/communities/{slug}/restore",
            post(restore_community),
        )
        .route(
            "/api/v1/communities/{slug}/channels",
            get(list_channels).post(create_channel),
        )
        .route(
            "/api/v1/communities/{slug}/channels/{channel_id}",
            get(get_channel).put(update_channel).delete(archive_channel),
        )
        .route(
            "/api/v1/communities/{slug}/channels/{channel_id}/restore",
            post(restore_channel),
        )
        .route(
            "/api/v1/communities/{slug}/categories",
            post(create_category),
        )
        .route(
            "/api/v1/communities/{slug}/categories/{category_id}",
            axum::routing::put(update_category).delete(delete_category),
        )
        .route(
            "/api/v1/communities/{slug}/roles",
            get(list_roles).post(create_role),
        )
        .route(
            "/api/v1/communities/{slug}/roles/{role_id}",
            axum::routing::put(update_role).delete(delete_role),
        )
        .route(
            "/api/v1/communities/{slug}/members/{username}/roles",
            get(get_member_roles),
        )
        .route(
            "/api/v1/communities/{slug}/members/{username}/roles/{role_id}",
            axum::routing::put(assign_role).delete(unassign_role),
        )
        .route(
            "/api/v1/communities/{slug}/channels/{channel_id}/permissions/{role_id}",
            axum::routing::put(set_channel_override).delete(delete_channel_override),
        )
        .route(
            "/api/v1/communities/{slug}/channels/{channel_id}/messages",
            get(list_messages).post(send_message),
        )
        .route(
            "/api/v1/communities/{slug}/channels/{channel_id}/messages/{message_id}",
            axum::routing::put(edit_message).delete(delete_message),
        )
        .with_state(ApiState {
            health,
            identity,
            profiles,
            communities,
            channels,
            messages,
            realtime: RealtimeHub::default(),
            realtime_slots: std::sync::Arc::new(tokio::sync::Semaphore::new(
                MAX_REALTIME_CONNECTIONS,
            )),
        })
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

#[derive(Debug, Deserialize)]
struct UpdateProfileRequest {
    username: String,
    display_name: String,
    bio: String,
    avatar_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpdatePrivacyRequest {
    profile_visibility: ProfileVisibility,
    contact_request_policy: ContactRequestPolicy,
    show_online_status: bool,
    show_activity_status: bool,
}

#[derive(Debug, Deserialize)]
struct UpdatePreferencesRequest {
    locale: String,
    theme: String,
    reduce_motion: bool,
    compact_mode: bool,
}

#[derive(Debug, Deserialize)]
struct ContactRequestBody {
    username: String,
}

#[derive(Debug, Deserialize)]
struct PresenceRequest {
    state: String,
    activity: Option<String>,
}

enum ProfileApiError {
    Unauthorized,
    Profile(ProfileError),
}

impl From<ProfileError> for ProfileApiError {
    fn from(error: ProfileError) -> Self {
        Self::Profile(error)
    }
}

impl IntoResponse for ProfileApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "invalid_session",
                "session is invalid or expired",
            ),
            Self::Profile(ProfileError::InvalidInput(message)) => {
                (StatusCode::BAD_REQUEST, "invalid_request", message)
            }
            Self::Profile(ProfileError::NotFound) => (
                StatusCode::NOT_FOUND,
                "not_found",
                "user or relationship was not found",
            ),
            Self::Profile(ProfileError::UsernameUnavailable) => (
                StatusCode::CONFLICT,
                "username_unavailable",
                "username is unavailable",
            ),
            Self::Profile(ProfileError::Conflict) => (
                StatusCode::CONFLICT,
                "relationship_conflict",
                "the requested relationship operation is not permitted",
            ),
            Self::Profile(ProfileError::Database(_) | ProfileError::InvalidStoredData(_)) => {
                tracing::error!("user profile operation failed internally");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "the request could not be completed",
                )
            }
        };
        (
            status,
            Json(json!({ "error": { "code": code, "message": message } })),
        )
            .into_response()
    }
}

async fn my_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<UserProfile>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .my_profile(account.id)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn update_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<UpdateProfileRequest>,
) -> Result<Json<UserProfile>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .update_profile(
            account.id,
            &request.username,
            &request.display_name,
            &request.bio,
            request.avatar_url.as_deref(),
        )
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn public_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<Json<UserProfile>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .public_profile(account.id, &username)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn get_privacy(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<PrivacySettings>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .privacy(account.id)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn update_privacy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<UpdatePrivacyRequest>,
) -> Result<Json<PrivacySettings>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    let settings = PrivacySettings {
        profile_visibility: request.profile_visibility,
        contact_request_policy: request.contact_request_policy,
        show_online_status: request.show_online_status,
        show_activity_status: request.show_activity_status,
    };
    state
        .profiles
        .update_privacy(account.id, settings)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn get_preferences(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<UserPreferences>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .preferences(account.id)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn update_preferences(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<UpdatePreferencesRequest>,
) -> Result<Json<UserPreferences>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    let preferences = UserPreferences {
        locale: request.locale,
        theme: request.theme,
        reduce_motion: request.reduce_motion,
        compact_mode: request.compact_mode,
    };
    state
        .profiles
        .update_preferences(account.id, preferences)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn get_relationships(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<RelationshipLists>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .relationships(account.id)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn send_contact_request(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<ContactRequestBody>,
) -> Result<StatusCode, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .send_request(account.id, &request.username)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn accept_contact_request(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<StatusCode, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .respond_request(account.id, &username, true)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn decline_contact_request(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<StatusCode, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .respond_request(account.id, &username, false)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn cancel_contact_request(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<StatusCode, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state.profiles.cancel_request(account.id, &username).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_friend(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<StatusCode, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state.profiles.remove_friend(account.id, &username).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_blocked_users(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<Vec<crate::profiles::RelationshipUser>>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .blocked_users(account.id)
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn block_user(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<StatusCode, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state.profiles.block_user(account.id, &username).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unblock_user(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<StatusCode, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state.profiles.unblock_user(account.id, &username).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn update_presence(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<PresenceRequest>,
) -> Result<Json<Presence>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .set_presence(account.id, &request.state, request.activity.as_deref())
        .await
        .map(Json)
        .map_err(Into::into)
}

async fn get_presence(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<Json<Presence>, ProfileApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ProfileApiError::Unauthorized)?)
        .await
        .map_err(|_| ProfileApiError::Unauthorized)?;
    state
        .profiles
        .presence(account.id, &username)
        .await
        .map(Json)
        .map_err(Into::into)
}

#[derive(Debug, Deserialize)]
struct CreateCommunityRequest {
    name: String,
    slug: String,
    description: String,
    visibility: CommunityVisibility,
}

#[derive(Debug, Deserialize)]
struct UpdateCommunityRequest {
    name: String,
    description: String,
    visibility: CommunityVisibility,
}

#[derive(Debug, Deserialize)]
struct CommunityUsernameRequest {
    username: String,
}

#[derive(Debug, Deserialize)]
struct CommunityDiscoveryQuery {
    q: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct CreateChannelRequest {
    name: String,
    topic: String,
    kind: ChannelKind,
    category_id: Option<Uuid>,
    position: i32,
}
#[derive(Debug, Deserialize)]
struct UpdateChannelRequest {
    name: String,
    topic: String,
    category_id: Option<Uuid>,
    position: i32,
}
#[derive(Debug, Deserialize)]
struct CategoryRequest {
    name: String,
    position: i32,
}
#[derive(Debug, Deserialize)]
struct RoleRequest {
    name: String,
    color: Option<String>,
    position: i32,
    permissions: i64,
}
#[derive(Debug, Deserialize)]
struct ChannelOverrideRequest {
    allow: i64,
    deny: i64,
}

enum CommunityApiError {
    Unauthorized,
    Community(CommunityError),
}

impl From<CommunityError> for CommunityApiError {
    fn from(error: CommunityError) -> Self {
        Self::Community(error)
    }
}

impl IntoResponse for CommunityApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "invalid_session",
                "session is invalid or expired",
            ),
            Self::Community(CommunityError::InvalidInput(message)) => {
                (StatusCode::BAD_REQUEST, "invalid_request", message)
            }
            Self::Community(CommunityError::NotFound) => (
                StatusCode::NOT_FOUND,
                "not_found",
                "community resource was not found",
            ),
            Self::Community(CommunityError::Forbidden) => (
                StatusCode::FORBIDDEN,
                "forbidden",
                "community operation is not permitted",
            ),
            Self::Community(CommunityError::Conflict) => (
                StatusCode::CONFLICT,
                "community_conflict",
                "community state conflicts with the requested operation",
            ),
            Self::Community(CommunityError::Database(_) | CommunityError::InvalidStoredData(_)) => {
                tracing::error!("community operation failed internally");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "the request could not be completed",
                )
            }
        };
        (
            status,
            Json(json!({ "error": { "code": code, "message": message } })),
        )
            .into_response()
    }
}

async fn create_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<CreateCommunityRequest>,
) -> Result<(StatusCode, Json<Community>), CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    let community = state
        .communities
        .create(
            account.id,
            &request.name,
            &request.slug,
            &request.description,
            request.visibility,
        )
        .await?;
    Ok((StatusCode::CREATED, Json(community)))
}

async fn my_communities(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<Vec<Community>>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(state.communities.my_communities(account.id).await?))
}

async fn discover_communities(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(query): Query<CommunityDiscoveryQuery>,
) -> Result<Json<Vec<Community>>, CommunityApiError> {
    let _account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(
        state
            .communities
            .discover(
                query.q.as_deref(),
                query.limit.unwrap_or(20),
                query.offset.unwrap_or(0),
            )
            .await?,
    ))
}

async fn get_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<Json<Community>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(state.communities.get(account.id, &slug).await?))
}

async fn update_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(request): Json<UpdateCommunityRequest>,
) -> Result<Json<Community>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(
        state
            .communities
            .update_settings(
                account.id,
                &slug,
                &request.name,
                &request.description,
                request.visibility,
            )
            .await?,
    ))
}

async fn community_members(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<Json<Vec<CommunityMember>>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(state.communities.members(account.id, &slug).await?))
}

async fn join_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<StatusCode, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    state.communities.join(account.id, &slug).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn leave_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<StatusCode, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    state.communities.leave(account.id, &slug).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn invite_to_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(request): Json<CommunityUsernameRequest>,
) -> Result<(StatusCode, Json<CommunityInvitation>), CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    let invitation = state
        .communities
        .invite(account.id, &slug, &request.username)
        .await?;
    Ok((StatusCode::CREATED, Json(invitation)))
}

async fn my_community_invitations(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<Vec<CommunityInvitation>>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(state.communities.invitations(account.id).await?))
}

async fn accept_community_invitation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(invitation_id): Path<Uuid>,
) -> Result<StatusCode, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    state
        .communities
        .respond_invitation(account.id, invitation_id, true)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn decline_community_invitation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(invitation_id): Path<Uuid>,
) -> Result<StatusCode, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    state
        .communities
        .respond_invitation(account.id, invitation_id, false)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn transfer_community_ownership(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(request): Json<CommunityUsernameRequest>,
) -> Result<Json<Community>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(
        state
            .communities
            .transfer_ownership(account.id, &slug, &request.username)
            .await?,
    ))
}

async fn remove_community_member(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, username)): Path<(String, String)>,
) -> Result<StatusCode, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    state
        .communities
        .remove_member(account.id, &slug, &username)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn archive_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<Json<Community>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(state.communities.archive(account.id, &slug).await?))
}

async fn restore_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<Json<Community>, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    Ok(Json(state.communities.restore(account.id, &slug).await?))
}

async fn delete_community(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<StatusCode, CommunityApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| CommunityApiError::Unauthorized)?)
        .await
        .map_err(|_| CommunityApiError::Unauthorized)?;
    state.communities.delete(account.id, &slug).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct SendMessageRequest {
    client_nonce: Uuid,
    content: String,
    reply_to_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
struct EditMessageRequest {
    content: String,
}

#[derive(Debug, Deserialize)]
struct MessageListQuery {
    before: Option<Uuid>,
    limit: Option<u32>,
}

enum MessageApiError {
    Unauthorized,
    Message(MessageError),
}

impl From<MessageError> for MessageApiError {
    fn from(error: MessageError) -> Self {
        Self::Message(error)
    }
}

impl IntoResponse for MessageApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "invalid_session",
                "session is invalid or expired",
            ),
            Self::Message(MessageError::InvalidInput(message)) => {
                (StatusCode::BAD_REQUEST, "invalid_request", message)
            }
            Self::Message(MessageError::NotFound) => (
                StatusCode::NOT_FOUND,
                "not_found",
                "message resource was not found",
            ),
            Self::Message(MessageError::Forbidden) => (
                StatusCode::FORBIDDEN,
                "forbidden",
                "message operation is not permitted",
            ),
            Self::Message(MessageError::Conflict) => (
                StatusCode::CONFLICT,
                "message_conflict",
                "message state conflicts with the request",
            ),
            Self::Message(MessageError::Database(error)) => {
                tracing::error!(%error, "message operation failed internally");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "the request could not be completed",
                )
            }
            Self::Message(MessageError::InvalidStoredData(reason)) => {
                tracing::error!(%reason, "message storage contract failed");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "the request could not be completed",
                )
            }
        };
        (
            status,
            Json(json!({ "error": { "code": code, "message": message } })),
        )
            .into_response()
    }
}

enum ChannelApiError {
    Unauthorized,
    Channel(ChannelError),
}
impl From<ChannelError> for ChannelApiError {
    fn from(error: ChannelError) -> Self {
        Self::Channel(error)
    }
}
impl IntoResponse for ChannelApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "invalid_session",
                "session is invalid or expired",
            ),
            Self::Channel(ChannelError::InvalidInput(message)) => {
                (StatusCode::BAD_REQUEST, "invalid_request", message)
            }
            Self::Channel(ChannelError::NotFound) => (
                StatusCode::NOT_FOUND,
                "not_found",
                "channel resource was not found",
            ),
            Self::Channel(ChannelError::Forbidden) => (
                StatusCode::FORBIDDEN,
                "forbidden",
                "channel operation is not permitted",
            ),
            Self::Channel(ChannelError::Conflict) => (
                StatusCode::CONFLICT,
                "channel_conflict",
                "channel state conflicts with the requested operation",
            ),
            Self::Channel(ChannelError::Database(error)) => {
                tracing::error!(%error, "channel operation failed internally");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "the request could not be completed",
                )
            }
            Self::Channel(ChannelError::InvalidStoredData(error)) => {
                tracing::error!(reason = %error, "channel storage contract failed");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "the request could not be completed",
                )
            }
        };
        (
            status,
            Json(json!({ "error": { "code": code, "message": message } })),
        )
            .into_response()
    }
}

async fn list_messages(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id)): Path<(String, Uuid)>,
    Query(query): Query<MessageListQuery>,
) -> Result<Json<MessagePage>, MessageApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| MessageApiError::Unauthorized)?)
        .await
        .map_err(|_| MessageApiError::Unauthorized)?;
    Ok(Json(
        state
            .messages
            .list(account.id, &slug, channel_id, query.before, query.limit)
            .await?,
    ))
}

async fn send_message(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id)): Path<(String, Uuid)>,
    Json(request): Json<SendMessageRequest>,
) -> Result<(StatusCode, Json<Message>), MessageApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| MessageApiError::Unauthorized)?)
        .await
        .map_err(|_| MessageApiError::Unauthorized)?;
    let message = state
        .messages
        .send(
            account.id,
            &slug,
            channel_id,
            request.client_nonce,
            &request.content,
            request.reply_to_id,
        )
        .await?;
    Ok((StatusCode::CREATED, Json(message)))
}

async fn edit_message(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id, message_id)): Path<(String, Uuid, Uuid)>,
    Json(request): Json<EditMessageRequest>,
) -> Result<Json<Message>, MessageApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| MessageApiError::Unauthorized)?)
        .await
        .map_err(|_| MessageApiError::Unauthorized)?;
    Ok(Json(
        state
            .messages
            .edit(account.id, &slug, channel_id, message_id, &request.content)
            .await?,
    ))
}

async fn delete_message(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id, message_id)): Path<(String, Uuid, Uuid)>,
) -> Result<StatusCode, MessageApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| MessageApiError::Unauthorized)?)
        .await
        .map_err(|_| MessageApiError::Unauthorized)?;
    state
        .messages
        .delete(account.id, &slug, channel_id, message_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_channels(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<Json<serde_json::Value>, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    let (categories, channels) = state.channels.list_channels(account.id, &slug).await?;
    Ok(Json(
        json!({"categories": categories, "channels": channels}),
    ))
}
async fn get_channel(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id)): Path<(String, Uuid)>,
) -> Result<Json<Channel>, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    Ok(Json(
        state
            .channels
            .get_channel(account.id, &slug, channel_id)
            .await?,
    ))
}
async fn create_channel(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(request): Json<CreateChannelRequest>,
) -> Result<(StatusCode, Json<Channel>), ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    let channel = state
        .channels
        .create_channel(
            account.id,
            &slug,
            CreateChannelInput {
                name: request.name,
                topic: request.topic,
                kind: request.kind,
                category_id: request.category_id,
                position: request.position,
            },
        )
        .await?;
    Ok((StatusCode::CREATED, Json(channel)))
}
async fn update_channel(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id)): Path<(String, Uuid)>,
    Json(request): Json<UpdateChannelRequest>,
) -> Result<Json<Channel>, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    Ok(Json(
        state
            .channels
            .update_channel(
                account.id,
                &slug,
                channel_id,
                UpdateChannelInput {
                    name: request.name,
                    topic: request.topic,
                    category_id: request.category_id,
                    position: request.position,
                },
            )
            .await?,
    ))
}
async fn archive_channel(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id)): Path<(String, Uuid)>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .archive_channel(account.id, &slug, channel_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn restore_channel(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id)): Path<(String, Uuid)>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .restore_channel(account.id, &slug, channel_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn create_category(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(request): Json<CategoryRequest>,
) -> Result<(StatusCode, Json<ChannelCategory>), ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    let category = state
        .channels
        .create_category(account.id, &slug, &request.name, request.position)
        .await?;
    Ok((StatusCode::CREATED, Json(category)))
}
async fn update_category(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, category_id)): Path<(String, Uuid)>,
    Json(request): Json<CategoryRequest>,
) -> Result<Json<ChannelCategory>, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    Ok(Json(
        state
            .channels
            .update_category(
                account.id,
                &slug,
                category_id,
                &request.name,
                request.position,
            )
            .await?,
    ))
}
async fn delete_category(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, category_id)): Path<(String, Uuid)>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .delete_category(account.id, &slug, category_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn list_roles(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<Json<Vec<CommunityRole>>, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    Ok(Json(state.channels.list_roles(account.id, &slug).await?))
}
async fn create_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    Json(request): Json<RoleRequest>,
) -> Result<(StatusCode, Json<CommunityRole>), ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    let role = state
        .channels
        .create_role(
            account.id,
            &slug,
            &request.name,
            request.color.as_deref(),
            request.position,
            request.permissions,
        )
        .await?;
    Ok((StatusCode::CREATED, Json(role)))
}
async fn update_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, role_id)): Path<(String, Uuid)>,
    Json(request): Json<RoleRequest>,
) -> Result<Json<CommunityRole>, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    Ok(Json(
        state
            .channels
            .update_role(
                account.id,
                &slug,
                role_id,
                RoleInput {
                    name: request.name,
                    color: request.color,
                    position: request.position,
                    permissions: request.permissions,
                },
            )
            .await?,
    ))
}
async fn delete_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, role_id)): Path<(String, Uuid)>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .delete_role(account.id, &slug, role_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn get_member_roles(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, username)): Path<(String, String)>,
) -> Result<Json<Vec<CommunityRole>>, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    Ok(Json(
        state
            .channels
            .member_roles(account.id, &slug, &username)
            .await?,
    ))
}

async fn assign_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, username, role_id)): Path<(String, String, Uuid)>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .assign_role(account.id, &slug, &username, role_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn unassign_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, username, role_id)): Path<(String, String, Uuid)>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .unassign_role(account.id, &slug, &username, role_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn set_channel_override(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id, role_id)): Path<(String, Uuid, Uuid)>,
    Json(request): Json<ChannelOverrideRequest>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .set_channel_override(
            account.id,
            &slug,
            channel_id,
            role_id,
            request.allow,
            request.deny,
        )
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn delete_channel_override(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path((slug, channel_id, role_id)): Path<(String, Uuid, Uuid)>,
) -> Result<StatusCode, ChannelApiError> {
    let account = state
        .identity
        .authenticate(bearer_token(&headers).map_err(|_| ChannelApiError::Unauthorized)?)
        .await
        .map_err(|_| ChannelApiError::Unauthorized)?;
    state
        .channels
        .delete_channel_override(account.id, &slug, channel_id, role_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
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

/// Authenticate and upgrade a client to the DRIFT realtime WebSocket gateway.
///
/// Native clients send the existing opaque bearer token in the Authorization
/// header. Browser clients should obtain a short-lived, single-use ticket in a
/// later gateway slice; bearer tokens must not be placed in URL query strings.
async fn realtime_upgrade(
    State(state): State<ApiState>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response, StatusCode> {
    let token = bearer_token(&headers).map_err(|_| StatusCode::UNAUTHORIZED)?;
    let account = state
        .identity
        .authenticate(token)
        .await
        .map_err(|_| StatusCode::UNAUTHORIZED)?;
    let connection_permit = state
        .realtime_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let session_id = Uuid::new_v4();
    state
        .realtime
        .connect(account.id, session_id)
        .await
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let hub = state.realtime.clone();
    Ok(upgrade
        .max_message_size(16 * 1024)
        .max_frame_size(16 * 1024)
        .on_upgrade(move |socket| realtime_connection(socket, hub, account.id, session_id, connection_permit)))
}

async fn realtime_connection(
    mut socket: WebSocket,
    hub: RealtimeHub,
    account_id: Uuid,
    session_id: Uuid,
    _connection_permit: tokio::sync::OwnedSemaphorePermit,
) {
    if let Some(snapshot) = hub.get(account_id).await {
        if let Ok(payload) = serde_json::to_string(&snapshot) {
            if socket.send(WsMessage::Text(payload.into())).await.is_err() {
                let _ = hub.disconnect(account_id, session_id).await;
                return;
            }
        }
    }

    let mut heartbeat = tokio::time::interval(Duration::from_secs(30));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let idle_timeout = tokio::time::sleep(Duration::from_secs(90));
    tokio::pin!(idle_timeout);
    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if socket.send(WsMessage::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            () = &mut idle_timeout => break,
            received = socket.recv() => {
                idle_timeout.as_mut().reset(tokio::time::Instant::now() + Duration::from_secs(90));
                match received {
                    Some(Ok(WsMessage::Ping(payload))) => {
                        if socket.send(WsMessage::Pong(payload)).await.is_err() {
                            break;
                        }
                        if hub.heartbeat(account_id, session_id).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(WsMessage::Pong(_))) | Some(Ok(WsMessage::Text(_))) => {
                        if hub.heartbeat(account_id, session_id).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(WsMessage::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(WsMessage::Binary(_))) => {}
                }
            }
        }
    }
    if let Err(error) = hub.disconnect(account_id, session_id).await {
        tracing::debug!(%error, %account_id, "realtime session was already removed");
    }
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
        let database = Arc::new(TestDatabase { ready: true });
        let identity = Arc::new(IdentityService::new(database.clone()));
        let profiles = Arc::new(ProfileService::new(database.clone()));
        let communities = Arc::new(CommunityService::new(database.clone()));
        let channels = Arc::new(ChannelService::new(database.clone()));
        let messages = Arc::new(MessageService::new(database));
        let app = router(
            health,
            EventBus::default(),
            identity,
            profiles,
            communities,
            channels,
            messages,
        );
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
        let database = Arc::new(TestDatabase { ready: false });
        let identity = Arc::new(IdentityService::new(database.clone()));
        let profiles = Arc::new(ProfileService::new(database.clone()));
        let communities = Arc::new(CommunityService::new(database.clone()));
        let channels = Arc::new(ChannelService::new(database.clone()));
        let messages = Arc::new(MessageService::new(database));
        let app = router(
            health,
            EventBus::default(),
            identity,
            profiles,
            communities,
            channels,
            messages,
        );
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
    async fn community_routes_require_a_bearer_session() {
        let database = Arc::new(TestDatabase { ready: false });
        let health = Arc::new(HealthService::new("test-service", database.clone()));
        let identity = Arc::new(IdentityService::new(database.clone()));
        let profiles = Arc::new(ProfileService::new(database.clone()));
        let communities = Arc::new(CommunityService::new(database.clone()));
        let channels = Arc::new(ChannelService::new(database.clone()));
        let messages = Arc::new(MessageService::new(database));
        let app = router(
            health,
            EventBus::default(),
            identity,
            profiles,
            communities,
            channels,
            messages,
        );
        let mut request = Request::new(Body::empty());
        *request.uri_mut() = axum::http::Uri::from_static("/api/v1/communities/mine");
        let response = match app.oneshot(request).await {
            Ok(response) => response,
            Err(never) => match never {},
        };
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn channel_routes_require_a_bearer_session() {
        let database = Arc::new(TestDatabase { ready: false });
        let health = Arc::new(HealthService::new("test-service", database.clone()));
        let identity = Arc::new(IdentityService::new(database.clone()));
        let profiles = Arc::new(ProfileService::new(database.clone()));
        let communities = Arc::new(CommunityService::new(database.clone()));
        let channels = Arc::new(ChannelService::new(database.clone()));
        let messages = Arc::new(MessageService::new(database));
        let app = router(
            health,
            EventBus::default(),
            identity,
            profiles,
            communities,
            channels,
            messages,
        );
        let mut request = Request::new(Body::empty());
        *request.uri_mut() = axum::http::Uri::from_static("/api/v1/communities/example/channels");
        let response = match app.oneshot(request).await {
            Ok(response) => response,
            Err(never) => match never {},
        };
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn message_routes_require_a_bearer_session() {
        let database = Arc::new(TestDatabase { ready: false });
        let health = Arc::new(HealthService::new("test-service", database.clone()));
        let identity = Arc::new(IdentityService::new(database.clone()));
        let profiles = Arc::new(ProfileService::new(database.clone()));
        let communities = Arc::new(CommunityService::new(database.clone()));
        let channels = Arc::new(ChannelService::new(database.clone()));
        let messages = Arc::new(MessageService::new(database));
        let app = router(
            health,
            EventBus::default(),
            identity,
            profiles,
            communities,
            channels,
            messages,
        );
        let mut request = Request::new(Body::empty());
        *request.uri_mut() = axum::http::Uri::from_static(
            "/api/v1/communities/example/channels/00000000-0000-0000-0000-000000000001/messages",
        );
        let response = match app.oneshot(request).await {
            Ok(response) => response,
            Err(never) => match never {},
        };
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn protected_account_route_requires_a_bearer_session() {
        let database = Arc::new(TestDatabase { ready: true });
        let health = Arc::new(HealthService::new("test-service", database.clone()));
        let identity = Arc::new(IdentityService::new(database.clone()));
        let profiles = Arc::new(ProfileService::new(database.clone()));
        let communities = Arc::new(CommunityService::new(database.clone()));
        let channels = Arc::new(ChannelService::new(database.clone()));
        let messages = Arc::new(MessageService::new(database));
        let app = router(
            health,
            EventBus::default(),
            identity,
            profiles,
            communities,
            channels,
            messages,
        );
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
        let identity = Arc::new(IdentityService::new(database.clone()));
        let profiles = Arc::new(ProfileService::new(database.clone()));
        let communities = Arc::new(CommunityService::new(database.clone()));
        let channels = Arc::new(ChannelService::new(database.clone()));
        let messages = Arc::new(MessageService::new(database));
        let app = router(
            health,
            EventBus::default(),
            identity,
            profiles,
            communities,
            channels,
            messages,
        );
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
