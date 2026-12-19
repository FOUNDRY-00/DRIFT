export type ThemePreference = "system" | "light" | "dark";
export type ProfileVisibility = "public" | "friends" | "private";
export type ContactRequestPolicy = "everyone" | "none";
export type PresenceState = "online" | "idle" | "dnd";
export type ChannelKind = "text" | "announcement" | "voice";
export type CommunityVisibility = "public" | "private";
export type EnterpriseDeploymentMode = "self_hosted" | "dedicated" | "sovereign";
export type EnterpriseAuditExportFormat = "json" | "ndjson";

export interface AccountView {
  id: string;
  email: string;
  display_name: string;
  email_verified: boolean;
  mfa_enabled: boolean;
}

export interface MfaStatusView {
  enabled: boolean;
  enrolled_pending: boolean;
  recovery_codes_remaining: number;
  recovery_key_configured: boolean;
  recovery_key_prefix: string | null;
  updated_at: string | null;
}

export interface MfaEnrollmentView {
  secret_base32: string;
  otpauth_uri: string;
  issuer: string;
}

export interface AuthSessionView {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  session_id: string;
  account: AccountView;
}

export interface SessionDeviceView {
  id: string;
  device_label: string;
  user_agent: string | null;
  is_current: boolean;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface UserProfileView {
  account_id: string;
  username: string;
  display_name: string;
  bio: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface PrivacySettingsView {
  profile_visibility: ProfileVisibility;
  contact_request_policy: ContactRequestPolicy;
  show_online_status: boolean;
  show_activity_status: boolean;
}

export interface UserPreferencesView {
  locale: string;
  theme: ThemePreference;
  reduce_motion: boolean;
  compact_mode: boolean;
}

export interface PresenceView {
  state: PresenceState | "offline";
  activity: string | null;
  expires_at: string | null;
}

export interface RelationshipUserView {
  account_id: string;
  username: string;
  display_name: string;
  created_at: string;
}

export interface RelationshipListsView {
  friends: RelationshipUserView[];
  incoming_requests: RelationshipUserView[];
  outgoing_requests: RelationshipUserView[];
}

export interface CommunityView {
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: CommunityVisibility;
  owner_id: string;
  status: "active" | "archived" | "deleted";
  member_count: number;
  created_at: string;
  updated_at: string;
}

export interface CommunityMemberView {
  account_id: string;
  username: string;
  display_name: string;
  role: "owner" | "admin" | "member";
  joined_at: string;
}

export interface CommunityInvitationView {
  id: string;
  community_id: string;
  community_slug: string;
  community_name: string;
  inviter_username: string;
  invitee_username: string;
  status: string;
  expires_at: string;
  created_at: string;
}

export interface ChannelCategoryView {
  id: string;
  community_id: string;
  name: string;
  position: number;
  created_at: string;
}

export interface ChannelView {
  id: string;
  community_id: string;
  category_id: string | null;
  name: string;
  topic: string;
  kind: ChannelKind;
  position: number;
  slowmode_seconds: number;
  archived: boolean;
  can_view: boolean;
  can_send: boolean;
  can_connect: boolean;
  can_speak: boolean;
  created_at: string;
  updated_at: string;
}

export interface ChannelListResponse {
  categories: ChannelCategoryView[];
  channels: ChannelView[];
}

export interface MediaView {
  id: string;
  scope: "avatar" | "channel_attachment" | "community_asset";
  uploader_id: string;
  community_id: string | null;
  channel_id: string | null;
  message_id: string | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  download_url: string;
  url_expires_at: string;
  created_at: string;
}

export interface SignedUrlView {
  media_id: string;
  download_url: string;
  expires_at: string;
  ttl_secs: number;
}

export interface MessageView {
  id: string;
  community_id: string;
  channel_id: string;
  author_id: string;
  author_username: string;
  author_display_name: string;
  content: string;
  reply_to_id: string | null;
  attachments: MediaView[];
  deleted: boolean;
  created_at: string;
  edited_at: string | null;
}

export interface MessagePageView {
  items: MessageView[];
  next_before: string | null;
}

export interface QueuedMessage {
  client_nonce: string;
  community_slug: string;
  channel_id: string;
  content: string;
  reply_to_id: string | null;
  attachment_ids: string[];
  queued_at: string;
  last_error: string | null;
}

export interface VoiceParticipantView {
  session_id: string;
  community_id: string;
  channel_id: string;
  account_id: string;
  username: string | null;
  display_name: string;
  self_muted: boolean;
  self_deafened: boolean;
  video_enabled: boolean;
  screen_sharing: boolean;
  server_muted: boolean;
  server_deafened: boolean;
  can_speak: boolean;
  joined_at: string;
  updated_at: string;
  lease_expires_at: string;
}

export interface VoiceSessionView {
  id: string;
  community_id: string;
  channel_id: string;
  region: string;
  media_mode: "mesh" | "sfu";
  max_participants: number;
  participant_count: number;
  participants: VoiceParticipantView[];
  created_at: string;
  updated_at: string;
}

export interface VoiceJoinResult {
  session: VoiceSessionView;
  participant: VoiceParticipantView;
  self_permissions: {
    can_connect: boolean;
    can_speak: boolean;
    can_moderate: boolean;
  };
}

export interface NotificationView {
  id: string;
  recipient_id: string;
  actor_id: string | null;
  actor_username: string | null;
  actor_display_name: string | null;
  kind: string;
  community_id: string | null;
  channel_id: string | null;
  message_id: string | null;
  title: string;
  preview: string;
  data: Record<string, unknown>;
  read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface NotificationPageView {
  items: NotificationView[];
  unread_count: number;
  next_before: string | null;
}

export interface NotificationSettingsView {
  mentions_enabled: boolean;
  replies_enabled: boolean;
  relationships_enabled: boolean;
  invitations_enabled: boolean;
  role_updates_enabled: boolean;
  muted_community_ids: string[];
  muted_channel_ids: string[];
  updated_at: string;
}

export interface ChannelUnreadSummaryView {
  community_id: string;
  community_slug: string;
  channel_id: string;
  channel_name: string;
  last_read_message_id: string | null;
  unread_count: number;
  unread_mentions: number;
  muted: boolean;
}

export interface UnreadSummaryView {
  unread_notifications: number;
  unread_mentions: number;
  total_unread_messages: number;
  channels: ChannelUnreadSummaryView[];
}

export interface SearchPage<T> {
  items: T[];
  total: number;
  has_more: boolean;
  next_offset: number | null;
}

export interface MessageSearchHit {
  message: MessageView;
  community_slug: string;
  community_name: string;
  channel_name: string;
  snippet: string;
  score: number;
}

export interface ChannelSearchHit {
  id: string;
  community_id: string;
  community_slug: string;
  community_name: string;
  name: string;
  topic: string;
  kind: ChannelKind;
  score: number;
}

export interface CommunityDiscoveryView {
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: CommunityVisibility;
  owner_id: string;
  status: "active" | "archived" | "deleted";
  member_count: number;
  active_channel_count: number;
  recent_message_count: number;
  score: number;
  created_at: string;
  updated_at: string;
}

export interface UserSearchHit {
  profile: UserProfileView;
  score: number;
}

export interface UnifiedSearchResult {
  query: string;
  messages?: SearchPage<MessageSearchHit>;
  channels?: SearchPage<ChannelSearchHit>;
  communities?: SearchPage<CommunityDiscoveryView>;
  users?: SearchPage<UserSearchHit>;
}

export interface OrganizationView {
  id: string;
  slug: string;
  name: string;
  description: string;
  owner_id: string;
  deployment_mode: EnterpriseDeploymentMode;
  status: "active" | "suspended";
  member_count: number;
  workspace_count: number;
  created_at: string;
  updated_at: string;
}

export interface EnterpriseWorkspaceView {
  community_id: string;
  slug: string;
  name: string;
  visibility: CommunityVisibility;
  status: "active" | "archived" | "deleted";
  member_count: number;
  linked_by: string;
  linked_at: string;
  legal_hold_active: boolean;
}

export interface EnterpriseLegalHoldView {
  id: string;
  organization_id: string;
  community_id: string | null;
  channel_id: string | null;
  name: string;
  reason: string;
  status: "active" | "released";
  created_by: string;
  created_at: string;
  released_by: string | null;
  released_at: string | null;
}

export interface EnterpriseAuditExportMetaView {
  id: string;
  organization_id: string;
  format: EnterpriseAuditExportFormat;
  scope: string | null;
  from_iso: string | null;
  to_iso: string | null;
  record_count: number;
  sha256: string;
  size_bytes: number;
  requested_by: string;
  created_at: string;
}

export interface EnterpriseSecurityPostureView {
  organization_id: string;
  slug: string;
  deployment_mode: EnterpriseDeploymentMode;
  require_mfa: boolean;
  enforce_sso: boolean;
  restrict_public_workspaces: boolean;
  restrict_external_invites: boolean;
  enforce_domain_allowlist: boolean;
  allowed_email_domain_count: number;
  min_password_length: number;
  session_max_ttl_hours: number;
  active_sso_providers: number;
  active_provisioning_tokens: number;
  active_legal_holds: number;
  linked_workspaces: number;
  compliance_frameworks: string[];
  dpa_accepted: boolean;
  data_residency_region: string;
  data_classification: string;
  message_retention_days: number | null;
  audit_retention_days: number | null;
  score: number;
  checks: Array<{ id: string; passed: boolean; description: string }>;
}

export type PlatformScope =
  | "profile:read"
  | "communities:read"
  | "channels:read"
  | "channels:write"
  | "messages:read"
  | "messages:write"
  | "members:read"
  | "webhooks:manage"
  | "plugins:manage";

export type PlatformAppKind = "bot" | "integration" | "extension";

export interface PlatformAppView {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string;
  kind: PlatformAppKind;
  status: "active" | "disabled";
  redirect_uris: string[];
  requested_scopes: PlatformScope[];
  token_count: number;
  created_at: string;
  updated_at: string;
}

export interface PlatformApiTokenView {
  id: string;
  app_id: string;
  community_id: string | null;
  label: string;
  token_prefix: string;
  scopes: PlatformScope[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface CreatedPlatformApiTokenView {
  token: string;
  metadata: PlatformApiTokenView;
}

export interface PlatformWebhookView {
  id: string;
  community_id: string;
  app_id: string | null;
  created_by: string;
  name: string;
  target_url: string;
  events: string[];
  enabled: boolean;
  secret_prefix: string;
  created_at: string;
  updated_at: string;
}

export interface CreatedPlatformWebhookView {
  webhook: PlatformWebhookView;
  signing_secret: string;
}

export interface PlatformWebhookDeliveryView {
  id: string;
  webhook_id: string;
  community_id: string;
  event: string;
  status: "signed" | "delivered" | "failed";
  http_status: number | null;
  payload_sha256: string;
  signature_header: string;
  timestamp_unix: number;
  last_error: string | null;
  created_at: string;
}

export interface PlatformPluginView {
  id: string;
  app_id: string;
  community_id: string;
  installed_by: string;
  name: string;
  version: string;
  description: string;
  capabilities: PlatformScope[];
  slash_commands: Array<{ name: string; description: string }>;
  webhook_url: string | null;
  status: "enabled" | "disabled";
  created_at: string;
  updated_at: string;
}
