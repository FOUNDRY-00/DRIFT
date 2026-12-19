import crypto from "node:crypto";

export type AccountStatus = "active" | "disabled";
export type ProfileVisibility = "public" | "friends" | "private";
export type ContactRequestPolicy = "everyone" | "none";
export type ThemePreference = "system" | "light" | "dark";
export type PresenceState = "online" | "idle" | "dnd";
export type RelationshipStatus = "pending" | "accepted" | "declined";
export type CommunityVisibility = "public" | "private";
export type CommunityStatus = "active" | "archived" | "deleted";
export type MemberRole = "owner" | "admin" | "member";
export type InvitationStatus =
  | "pending"
  | "accepted"
  | "declined"
  | "revoked"
  | "expired";
export type ChannelKind = "text" | "announcement" | "voice";
export type VoiceMediaMode = "mesh" | "sfu";
export type MediaScope = "avatar" | "channel_attachment" | "community_asset";
export type NotificationKind =
  | "mention"
  | "reply"
  | "contact_request"
  | "contact_accepted"
  | "community_invitation"
  | "role_assigned"
  | "ownership_transferred";

export interface AccountRecord {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  email_verified_at: string | null;
  status: AccountStatus;
  created_at: string;
  updated_at: string;
}

export interface SessionRecord {
  id: string;
  account_id: string;
  token_hash: string;
  device_label: string;
  user_agent: string | null;
  last_seen_at: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface AccountMfaRecord {
  account_id: string;
  secret_base32: string;
  enabled: boolean;
  last_used_step: number | null;
  recovery_code_hashes: string[];
  created_at: string;
  updated_at: string;
}

export interface AccountRecoveryKeyRecord {
  account_id: string;
  key_prefix: string;
  key_hash: string;
  created_at: string;
}

export interface EmailVerificationRecord {
  id: string;
  account_id: string;
  email: string;
  code_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface AuthLockoutRecord {
  key: string;
  failed_attempts: number;
  first_failed_at: number;
  locked_until: number | null;
  updated_at: string;
}

export interface IdempotencyRecord {
  key: string;
  request_hash: string;
  status: number;
  content_type: string;
  body: string;
  created_at: string;
  expires_at: number;
}

export interface UserProfileRecord {
  account_id: string;
  username: string;
  bio: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface PrivacyRecord {
  account_id: string;
  profile_visibility: ProfileVisibility;
  contact_request_policy: ContactRequestPolicy;
  show_online_status: boolean;
  show_activity_status: boolean;
  updated_at: string;
}

export interface PreferencesRecord {
  account_id: string;
  locale: string;
  theme: ThemePreference;
  reduce_motion: boolean;
  compact_mode: boolean;
  updated_at: string;
}

export interface RelationshipRecord {
  requester_id: string;
  recipient_id: string;
  status: RelationshipStatus;
  created_at: string;
  updated_at: string;
}

export interface BlockRecord {
  blocker_id: string;
  blocked_id: string;
  created_at: string;
}

export interface PresenceRecord {
  account_id: string;
  state: PresenceState;
  activity: string | null;
  expires_at: string;
  updated_at: string;
}

export interface CommunityRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: CommunityVisibility;
  owner_id: string;
  status: CommunityStatus;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CommunityMemberRecord {
  community_id: string;
  account_id: string;
  role: MemberRole;
  joined_at: string;
}

export interface CommunityInvitationRecord {
  id: string;
  community_id: string;
  inviter_id: string;
  invitee_id: string;
  status: InvitationStatus;
  created_at: string;
  expires_at: string;
  responded_at: string | null;
}

export interface ChannelCategoryRecord {
  id: string;
  community_id: string;
  name: string;
  position: number;
  created_at: string;
}

export interface ChannelRecord {
  id: string;
  community_id: string;
  category_id: string | null;
  name: string;
  topic: string;
  kind: ChannelKind;
  position: number;
  slowmode_seconds: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface CommunityRoleRecord {
  id: string;
  community_id: string;
  name: string;
  color: string | null;
  position: number;
  permissions: number;
  is_default: boolean;
  created_at: string;
}

export interface MemberRoleAssignment {
  community_id: string;
  account_id: string;
  role_id: string;
  assigned_at: string;
}

export interface ChannelRoleOverrideRecord {
  channel_id: string;
  role_id: string;
  allow_permissions: number;
  deny_permissions: number;
  updated_at: string;
}

export interface CategoryRoleOverrideRecord {
  category_id: string;
  role_id: string;
  allow_permissions: number;
  deny_permissions: number;
  updated_at: string;
}

export interface ChannelMemberOverrideRecord {
  community_id: string;
  channel_id: string;
  account_id: string;
  allow_permissions: number;
  deny_permissions: number;
  updated_at: string;
}

export interface MessageRecord {
  id: string;
  community_id: string;
  channel_id: string;
  author_id: string;
  client_nonce: string;
  reply_to_id: string | null;
  content: string;
  idempotency_fingerprint: string;
  created_at: string;
  created_seq: number;
  edited_at: string | null;
  deleted_at: string | null;
  attachment_ids: string[];
}

export interface VoiceSessionRecord {
  id: string;
  community_id: string;
  channel_id: string;
  region: string;
  media_mode: VoiceMediaMode;
  max_participants: number;
  created_at: string;
  updated_at: string;
}

export interface VoiceParticipantRecord {
  session_id: string;
  community_id: string;
  channel_id: string;
  account_id: string;
  connection_id: string | null;
  self_muted: boolean;
  self_deafened: boolean;
  video_enabled: boolean;
  screen_sharing: boolean;
  server_muted: boolean;
  server_deafened: boolean;
  joined_at: string;
  updated_at: string;
  lease_expires_at: string;
}

export interface MediaObjectRecord {
  id: string;
  object_key: string;
  scope: MediaScope;
  uploader_id: string;
  community_id: string | null;
  channel_id: string | null;
  message_id: string | null;
  original_filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  created_at: string;
  deleted_at: string | null;
}

export interface NotificationRecord {
  id: string;
  recipient_id: string;
  actor_id: string | null;
  kind: NotificationKind;
  community_id: string | null;
  channel_id: string | null;
  message_id: string | null;
  title: string;
  preview: string;
  data: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
  created_seq: number;
  deleted_at: string | null;
}

export interface NotificationSettingsRecord {
  account_id: string;
  mentions_enabled: boolean;
  replies_enabled: boolean;
  relationships_enabled: boolean;
  invitations_enabled: boolean;
  role_updates_enabled: boolean;
  muted_communities: Set<string>;
  muted_channels: Set<string>;
  updated_at: string;
}

export interface ChannelReadStateRecord {
  account_id: string;
  community_id: string;
  channel_id: string;
  last_read_message_id: string | null;
  last_read_seq: number;
  updated_at: string;
}

export interface CommunityBanRecord {
  community_id: string;
  account_id: string;
  moderator_id: string;
  reason: string;
  created_at: string;
}

export interface MemberTimeoutRecord {
  community_id: string;
  account_id: string;
  moderator_id: string;
  reason: string;
  created_at: string;
  expires_at: string;
}

export interface ModerationWarningRecord {
  id: string;
  community_id: string;
  account_id: string;
  moderator_id: string | null;
  source: "moderator" | "safety_rule";
  reason: string;
  created_at: string;
}

export interface WorkspaceSafetyPolicyRecord {
  community_id: string;
  blocked_terms: string[];
  block_action: "reject" | "reject_and_warn";
  max_mentions_per_message: number | null;
  updated_by: string;
  updated_at: string;
}

export type SafetyReportTargetType = "message" | "user" | "community";
export type SafetyReportCategory =
  | "spam"
  | "harassment"
  | "abuse"
  | "illegal"
  | "other";
export type SafetyReportStatus =
  | "open"
  | "reviewing"
  | "resolved"
  | "dismissed";

export interface SafetyReportRecord {
  id: string;
  reporter_id: string;
  target_type: SafetyReportTargetType;
  target_id: string;
  target_account_id: string | null;
  community_id: string | null;
  channel_id: string | null;
  category: SafetyReportCategory;
  details: string;
  status: SafetyReportStatus;
  reviewed_by: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
}

export type EnterpriseDeploymentMode = "self_hosted" | "dedicated" | "sovereign";
export type EnterpriseMemberBaseRole = "owner" | "admin" | "member";
export type EnterpriseSsoProtocol = "oidc" | "saml";
export type EnterpriseComplianceFramework =
  | "soc2"
  | "iso27001"
  | "gdpr"
  | "hipaa"
  | "fedramp";
export type EnterpriseDataClassification =
  | "public"
  | "internal"
  | "confidential"
  | "restricted";
export type EnterpriseAuditExportFormat = "json" | "ndjson";

export interface OrganizationRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  owner_id: string;
  deployment_mode: EnterpriseDeploymentMode;
  status: "active" | "suspended";
  created_at: string;
  updated_at: string;
}

export interface OrganizationMemberRecord {
  organization_id: string;
  account_id: string;
  base_role: EnterpriseMemberBaseRole;
  external_id: string | null;
  status: "active" | "suspended";
  joined_at: string;
  updated_at: string;
}

export interface OrganizationRoleRecord {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  permissions: number;
  is_system: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrganizationMemberRoleRecord {
  organization_id: string;
  account_id: string;
  role_id: string;
  assigned_at: string;
}

export interface OrganizationWorkspaceLinkRecord {
  community_id: string;
  organization_id: string;
  linked_by: string;
  linked_at: string;
}

export interface EnterpriseSecurityPolicyRecord {
  organization_id: string;
  require_mfa: boolean;
  enforce_sso: boolean;
  restrict_public_workspaces: boolean;
  restrict_external_invites: boolean;
  enforce_domain_allowlist: boolean;
  allowed_email_domains: string[];
  min_password_length: number;
  session_max_ttl_hours: number;
  updated_by: string;
  updated_at: string;
}

export interface EnterpriseComplianceConfigRecord {
  organization_id: string;
  data_residency_region: string;
  data_classification: EnterpriseDataClassification;
  frameworks: EnterpriseComplianceFramework[];
  dpa_accepted: boolean;
  dpa_accepted_at: string | null;
  dpa_accepted_by: string | null;
  security_contact_email: string | null;
  updated_by: string;
  updated_at: string;
}

export interface EnterpriseRetentionPolicyRecord {
  organization_id: string;
  message_retention_days: number | null;
  audit_retention_days: number | null;
  media_retention_days: number | null;
  updated_by: string;
  updated_at: string;
}

export interface EnterpriseLegalHoldRecord {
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

export interface EnterpriseSsoProviderRecord {
  id: string;
  organization_id: string;
  protocol: EnterpriseSsoProtocol;
  display_name: string;
  enabled: boolean;
  issuer_url: string;
  client_id: string | null;
  authorization_url: string | null;
  token_url: string | null;
  jwks_url: string | null;
  sso_url: string | null;
  entity_id: string | null;
  certificate_fingerprint: string | null;
  secret_fingerprint: string | null;
  secret_rotated_at: string | null;
  default_domains: string[];
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface EnterpriseProvisioningTokenRecord {
  id: string;
  organization_id: string;
  label: string;
  token_hash: string;
  token_prefix: string;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface EnterpriseAuditExportRecord {
  id: string;
  organization_id: string;
  format: EnterpriseAuditExportFormat;
  scope: string | null;
  from_iso: string | null;
  to_iso: string | null;
  record_count: number;
  sha256: string;
  size_bytes: number;
  payload: string;
  requested_by: string;
  created_at: string;
}

export type PlatformAppKind = "bot" | "integration" | "extension";
export type PlatformAppStatus = "active" | "disabled";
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
export type PlatformWebhookEvent =
  | "message.created"
  | "message.updated"
  | "message.deleted"
  | "channel.created"
  | "channel.updated"
  | "channel.archived"
  | "community.member.joined"
  | "community.member.left"
  | "community.member.removed"
  | "voice.participant.joined"
  | "voice.participant.left";

export interface PlatformAppRecord {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string;
  kind: PlatformAppKind;
  status: PlatformAppStatus;
  redirect_uris: string[];
  requested_scopes: PlatformScope[];
  created_at: string;
  updated_at: string;
}

export interface PlatformApiTokenRecord {
  id: string;
  app_id: string;
  owner_id: string;
  community_id: string | null;
  label: string;
  token_prefix: string;
  token_hash: string;
  scopes: PlatformScope[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface PlatformWebhookRecord {
  id: string;
  community_id: string;
  app_id: string | null;
  created_by: string;
  name: string;
  target_url: string;
  events: PlatformWebhookEvent[];
  enabled: boolean;
  signing_secret: string;
  secret_prefix: string;
  created_at: string;
  updated_at: string;
}

export interface PlatformWebhookDeliveryRecord {
  id: string;
  webhook_id: string;
  community_id: string;
  event: PlatformWebhookEvent | "webhook.ping";
  status: "signed" | "delivered" | "failed";
  http_status: number | null;
  payload_sha256: string;
  signature_header: string;
  timestamp_unix: number;
  last_error: string | null;
  created_at: string;
}

export interface PlatformSlashCommand {
  name: string;
  description: string;
}

export interface PlatformPluginRecord {
  id: string;
  app_id: string;
  community_id: string;
  installed_by: string;
  name: string;
  version: string;
  description: string;
  capabilities: PlatformScope[];
  slash_commands: PlatformSlashCommand[];
  webhook_url: string | null;
  status: "enabled" | "disabled";
  created_at: string;
  updated_at: string;
}

export interface AuditEventRecord {
  id: string;
  scope:
    | "identity"
    | "user"
    | "community"
    | "channel"
    | "message"
    | "voice"
    | "media"
    | "notification"
    | "moderation"
    | "enterprise"
    | "platform"
    | "infrastructure"
    | "security";
  action: string;
  actor_id: string | null;
  target_id: string | null;
  community_id: string | null;
  channel_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface StoreSnapshot {
  schema_version: 1;
  exported_at: string;
  message_seq: number;
  notification_seq: number;
  maps: Record<string, Array<[string, unknown]>>;
  audit_events: AuditEventRecord[];
}

/**
 * In-memory database backing DRIFT in AI Studio (PostgreSQL TCP is unavailable).
 * Preserves all schema invariants, uniqueness rules, triggers, and audit records.
 */
export class InMemoryStore {
  public readonly accounts = new Map<string, AccountRecord>();
  public readonly accountsByEmail = new Map<string, string>();
  public readonly sessionsByHash = new Map<string, SessionRecord>();

  public readonly profiles = new Map<string, UserProfileRecord>();
  public readonly accountIdByUsername = new Map<string, string>();
  public readonly privacy = new Map<string, PrivacyRecord>();
  public readonly preferences = new Map<string, PreferencesRecord>();
  public readonly relationships = new Map<string, RelationshipRecord>();
  public readonly blocks = new Map<string, BlockRecord>();
  public readonly presence = new Map<string, PresenceRecord>();

  public readonly communities = new Map<string, CommunityRecord>();
  public readonly communityIdBySlug = new Map<string, string>();
  public readonly communityMembers = new Map<string, CommunityMemberRecord>();
  public readonly communityInvitations = new Map<string, CommunityInvitationRecord>();

  public readonly categories = new Map<string, ChannelCategoryRecord>();
  public readonly channels = new Map<string, ChannelRecord>();
  public readonly roles = new Map<string, CommunityRoleRecord>();
  public readonly memberRoles = new Map<string, MemberRoleAssignment>();
  public readonly channelOverrides = new Map<string, ChannelRoleOverrideRecord>();
  public readonly categoryOverrides = new Map<
    string,
    CategoryRoleOverrideRecord
  >();
  public readonly channelMemberOverrides = new Map<
    string,
    ChannelMemberOverrideRecord
  >();

  public readonly messages = new Map<string, MessageRecord>();
  public readonly messagesByNonce = new Map<string, string>();
  public readonly voiceSessions = new Map<string, VoiceSessionRecord>();
  public readonly voiceParticipants = new Map<string, VoiceParticipantRecord>();
  public readonly voiceChannelByAccount = new Map<string, string>();
  public readonly mediaObjects = new Map<string, MediaObjectRecord>();
  public readonly notifications = new Map<string, NotificationRecord>();
  public readonly notificationSettings = new Map<
    string,
    NotificationSettingsRecord
  >();
  public readonly channelReadStates = new Map<string, ChannelReadStateRecord>();
  public readonly communityBans = new Map<string, CommunityBanRecord>();
  public readonly memberTimeouts = new Map<string, MemberTimeoutRecord>();
  public readonly moderationWarnings = new Map<string, ModerationWarningRecord>();
  public readonly safetyPolicies = new Map<string, WorkspaceSafetyPolicyRecord>();
  public readonly safetyReports = new Map<string, SafetyReportRecord>();
  public readonly lastMessageSentAt = new Map<string, number>();
  public readonly organizations = new Map<string, OrganizationRecord>();
  public readonly organizationIdBySlug = new Map<string, string>();
  public readonly organizationMembers = new Map<
    string,
    OrganizationMemberRecord
  >();
  public readonly organizationRoles = new Map<string, OrganizationRoleRecord>();
  public readonly organizationMemberRoles = new Map<
    string,
    OrganizationMemberRoleRecord
  >();
  public readonly workspaceOrgLinks = new Map<
    string,
    OrganizationWorkspaceLinkRecord
  >();
  public readonly enterpriseSecurityPolicies = new Map<
    string,
    EnterpriseSecurityPolicyRecord
  >();
  public readonly enterpriseComplianceConfigs = new Map<
    string,
    EnterpriseComplianceConfigRecord
  >();
  public readonly enterpriseRetentionPolicies = new Map<
    string,
    EnterpriseRetentionPolicyRecord
  >();
  public readonly enterpriseLegalHolds = new Map<
    string,
    EnterpriseLegalHoldRecord
  >();
  public readonly enterpriseSsoProviders = new Map<
    string,
    EnterpriseSsoProviderRecord
  >();
  public readonly enterpriseProvisioningTokens = new Map<
    string,
    EnterpriseProvisioningTokenRecord
  >();
  public readonly enterpriseAuditExports = new Map<
    string,
    EnterpriseAuditExportRecord
  >();
  public readonly platformApps = new Map<string, PlatformAppRecord>();
  public readonly platformAppIdBySlug = new Map<string, string>();
  public readonly platformApiTokens = new Map<string, PlatformApiTokenRecord>();
  public readonly platformTokenIdByHash = new Map<string, string>();
  public readonly platformWebhooks = new Map<string, PlatformWebhookRecord>();
  public readonly platformWebhookDeliveries = new Map<
    string,
    PlatformWebhookDeliveryRecord[]
  >();
  public readonly platformPlugins = new Map<string, PlatformPluginRecord>();
  public readonly mfaConfigs = new Map<string, AccountMfaRecord>();
  public readonly recoveryKeyHashes = new Map<string, AccountRecoveryKeyRecord>();
  public readonly emailVerifications = new Map<string, EmailVerificationRecord>();
  public readonly authLockouts = new Map<string, AuthLockoutRecord>();
  public readonly idempotencyRecords = new Map<string, IdempotencyRecord>();
  public readonly auditEvents: AuditEventRecord[] = [];

  private messageSeq = 0;
  private notificationSeq = 0;

  public nextMessageSeq(): number {
    this.messageSeq += 1;
    return this.messageSeq;
  }

  public nextNotificationSeq(): number {
    this.notificationSeq += 1;
    return this.notificationSeq;
  }

  private ready = true;

  public isReady(): boolean {
    return this.ready;
  }

  public setReady(ready: boolean): void {
    this.ready = ready;
  }

  private allSnapshotMaps(): Array<[string, Map<string, unknown>]> {
    return [
      ["accounts", this.accounts as Map<string, unknown>],
      ["accountsByEmail", this.accountsByEmail as Map<string, unknown>],
      ["sessionsByHash", this.sessionsByHash as Map<string, unknown>],
      ["profiles", this.profiles as Map<string, unknown>],
      ["accountIdByUsername", this.accountIdByUsername as Map<string, unknown>],
      ["privacy", this.privacy as Map<string, unknown>],
      ["preferences", this.preferences as Map<string, unknown>],
      ["relationships", this.relationships as Map<string, unknown>],
      ["blocks", this.blocks as Map<string, unknown>],
      ["presence", this.presence as Map<string, unknown>],
      ["communities", this.communities as Map<string, unknown>],
      ["communityIdBySlug", this.communityIdBySlug as Map<string, unknown>],
      ["communityMembers", this.communityMembers as Map<string, unknown>],
      ["communityInvitations", this.communityInvitations as Map<string, unknown>],
      ["categories", this.categories as Map<string, unknown>],
      ["channels", this.channels as Map<string, unknown>],
      ["roles", this.roles as Map<string, unknown>],
      ["memberRoles", this.memberRoles as Map<string, unknown>],
      ["channelOverrides", this.channelOverrides as Map<string, unknown>],
      ["categoryOverrides", this.categoryOverrides as Map<string, unknown>],
      ["channelMemberOverrides", this.channelMemberOverrides as Map<string, unknown>],
      ["messages", this.messages as Map<string, unknown>],
      ["messagesByNonce", this.messagesByNonce as Map<string, unknown>],
      ["voiceSessions", this.voiceSessions as Map<string, unknown>],
      ["voiceParticipants", this.voiceParticipants as Map<string, unknown>],
      ["voiceChannelByAccount", this.voiceChannelByAccount as Map<string, unknown>],
      ["mediaObjects", this.mediaObjects as Map<string, unknown>],
      ["notifications", this.notifications as Map<string, unknown>],
      ["notificationSettings", this.notificationSettings as Map<string, unknown>],
      ["channelReadStates", this.channelReadStates as Map<string, unknown>],
      ["communityBans", this.communityBans as Map<string, unknown>],
      ["memberTimeouts", this.memberTimeouts as Map<string, unknown>],
      ["moderationWarnings", this.moderationWarnings as Map<string, unknown>],
      ["safetyPolicies", this.safetyPolicies as Map<string, unknown>],
      ["safetyReports", this.safetyReports as Map<string, unknown>],
      ["lastMessageSentAt", this.lastMessageSentAt as Map<string, unknown>],
      ["organizations", this.organizations as Map<string, unknown>],
      ["organizationIdBySlug", this.organizationIdBySlug as Map<string, unknown>],
      ["organizationMembers", this.organizationMembers as Map<string, unknown>],
      ["organizationRoles", this.organizationRoles as Map<string, unknown>],
      ["organizationMemberRoles", this.organizationMemberRoles as Map<string, unknown>],
      ["workspaceOrgLinks", this.workspaceOrgLinks as Map<string, unknown>],
      ["enterpriseSecurityPolicies", this.enterpriseSecurityPolicies as Map<string, unknown>],
      ["enterpriseComplianceConfigs", this.enterpriseComplianceConfigs as Map<string, unknown>],
      ["enterpriseRetentionPolicies", this.enterpriseRetentionPolicies as Map<string, unknown>],
      ["enterpriseLegalHolds", this.enterpriseLegalHolds as Map<string, unknown>],
      ["enterpriseSsoProviders", this.enterpriseSsoProviders as Map<string, unknown>],
      ["enterpriseProvisioningTokens", this.enterpriseProvisioningTokens as Map<string, unknown>],
      ["enterpriseAuditExports", this.enterpriseAuditExports as Map<string, unknown>],
      ["platformApps", this.platformApps as Map<string, unknown>],
      ["platformAppIdBySlug", this.platformAppIdBySlug as Map<string, unknown>],
      ["platformApiTokens", this.platformApiTokens as Map<string, unknown>],
      ["platformTokenIdByHash", this.platformTokenIdByHash as Map<string, unknown>],
      ["platformWebhooks", this.platformWebhooks as Map<string, unknown>],
      ["platformWebhookDeliveries", this.platformWebhookDeliveries as Map<string, unknown>],
      ["platformPlugins", this.platformPlugins as Map<string, unknown>],
      ["mfaConfigs", this.mfaConfigs as Map<string, unknown>],
      ["recoveryKeyHashes", this.recoveryKeyHashes as Map<string, unknown>],
      ["emailVerifications", this.emailVerifications as Map<string, unknown>],
      ["authLockouts", this.authLockouts as Map<string, unknown>],
      ["idempotencyRecords", this.idempotencyRecords as Map<string, unknown>],
    ];
  }

  public exportSnapshot(): StoreSnapshot {
    const maps: Record<string, Array<[string, unknown]>> = {};
    for (const [name, map] of this.allSnapshotMaps()) {
      maps[name] = Array.from(map.entries());
    }
    return {
      schema_version: 1,
      exported_at: new Date().toISOString(),
      message_seq: this.messageSeq,
      notification_seq: this.notificationSeq,
      maps,
      audit_events: [...this.auditEvents],
    };
  }

  public importSnapshot(snapshot: StoreSnapshot): void {
    if (
      !snapshot ||
      snapshot.schema_version !== 1 ||
      typeof snapshot.message_seq !== "number" ||
      typeof snapshot.notification_seq !== "number" ||
      typeof snapshot.maps !== "object" ||
      snapshot.maps === null ||
      !Array.isArray(snapshot.audit_events)
    ) {
      throw new Error("invalid DRIFT store snapshot format");
    }

    for (const [name, map] of this.allSnapshotMaps()) {
      map.clear();
      const entries = snapshot.maps[name];
      if (!Array.isArray(entries)) continue;
      for (const pair of entries) {
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string") {
          map.set(pair[0], pair[1]);
        }
      }
    }

    this.auditEvents.length = 0;
    for (const evt of snapshot.audit_events) {
      this.auditEvents.push(evt);
    }
    this.messageSeq = snapshot.message_seq;
    this.notificationSeq = snapshot.notification_seq;
  }

  public getEntityCounts(): Record<string, number> {
    let mfaEnabledAccounts = 0;
    for (const cfg of this.mfaConfigs.values()) {
      if (cfg.enabled) mfaEnabledAccounts += 1;
    }
    return {
      accounts: this.accounts.size,
      active_sessions: this.sessionsByHash.size,
      mfa_enabled_accounts: mfaEnabledAccounts,
      auth_lockouts: this.authLockouts.size,
      communities: this.communities.size,
      channels: this.channels.size,
      messages: this.messages.size,
      media_objects: this.mediaObjects.size,
      notifications: this.notifications.size,
      organizations: this.organizations.size,
      platform_apps: this.platformApps.size,
      platform_webhooks: this.platformWebhooks.size,
      audit_events: this.auditEvents.length,
    };
  }

  public relationshipKey(requesterId: string, recipientId: string): string {
    return `${requesterId}:${recipientId}`;
  }

  public blockKey(blockerId: string, blockedId: string): string {
    return `${blockerId}:${blockedId}`;
  }

  public memberKey(communityId: string, accountId: string): string {
    return `${communityId}:${accountId}`;
  }

  public memberRoleKey(
    communityId: string,
    accountId: string,
    roleId: string,
  ): string {
    return `${communityId}:${accountId}:${roleId}`;
  }

  public overrideKey(channelId: string, roleId: string): string {
    return `${channelId}:${roleId}`;
  }

  public categoryOverrideKey(categoryId: string, roleId: string): string {
    return `${categoryId}:${roleId}`;
  }

  public channelMemberOverrideKey(
    channelId: string,
    accountId: string,
  ): string {
    return `${channelId}:${accountId}`;
  }

  public nonceKey(channelId: string, authorId: string, nonce: string): string {
    return `${channelId}:${authorId}:${nonce.toLowerCase()}`;
  }

  public voiceParticipantKey(channelId: string, accountId: string): string {
    return `${channelId}:${accountId}`;
  }

  public channelReadKey(accountId: string, channelId: string): string {
    return `${accountId}:${channelId}`;
  }

  public slowmodeKey(channelId: string, accountId: string): string {
    return `${channelId}:${accountId}`;
  }

  public orgMemberKey(organizationId: string, accountId: string): string {
    return `${organizationId}:${accountId}`;
  }

  public orgMemberRoleKey(
    organizationId: string,
    accountId: string,
    roleId: string,
  ): string {
    return `${organizationId}:${accountId}:${roleId}`;
  }

  public getOrganizationForCommunity(
    communityId: string,
  ): OrganizationRecord | null {
    const link = this.workspaceOrgLinks.get(communityId);
    if (!link) return null;
    const org = this.organizations.get(link.organization_id);
    return org ?? null;
  }

  public isOrganizationActiveMember(
    organizationId: string,
    accountId: string,
  ): boolean {
    const member = this.organizationMembers.get(
      this.orgMemberKey(organizationId, accountId),
    );
    return Boolean(member && member.status === "active");
  }

  public getActiveLegalHoldForTarget(
    communityId: string,
    channelId: string | null = null,
  ): EnterpriseLegalHoldRecord | null {
    const link = this.workspaceOrgLinks.get(communityId);
    if (!link) return null;
    for (const hold of this.enterpriseLegalHolds.values()) {
      if (hold.status !== "active") continue;
      if (hold.organization_id !== link.organization_id) continue;
      if (hold.community_id !== null && hold.community_id !== communityId) {
        continue;
      }
      if (
        hold.channel_id !== null &&
        (channelId === null || hold.channel_id !== channelId)
      ) {
        continue;
      }
      return hold;
    }
    return null;
  }

  public hasAnyActiveLegalHoldInCommunity(communityId: string): boolean {
    const link = this.workspaceOrgLinks.get(communityId);
    if (!link) return false;
    for (const hold of this.enterpriseLegalHolds.values()) {
      if (hold.status !== "active") continue;
      if (hold.organization_id !== link.organization_id) continue;
      if (hold.community_id === null || hold.community_id === communityId) {
        return true;
      }
    }
    return false;
  }

  public isCommunityBanned(communityId: string, accountId: string): boolean {
    return this.communityBans.has(this.memberKey(communityId, accountId));
  }

  public getActiveTimeout(
    communityId: string,
    accountId: string,
  ): MemberTimeoutRecord | null {
    const key = this.memberKey(communityId, accountId);
    const rec = this.memberTimeouts.get(key);
    if (!rec) return null;
    if (Date.parse(rec.expires_at) <= Date.now()) {
      this.memberTimeouts.delete(key);
      return null;
    }
    return rec;
  }

  public isBlockedEitherWay(firstId: string, secondId: string): boolean {
    return (
      this.blocks.has(this.blockKey(firstId, secondId)) ||
      this.blocks.has(this.blockKey(secondId, firstId))
    );
  }

  public isFriend(firstId: string, secondId: string): boolean {
    const a = this.relationships.get(this.relationshipKey(firstId, secondId));
    if (a && a.status === "accepted") return true;
    const b = this.relationships.get(this.relationshipKey(secondId, firstId));
    return Boolean(b && b.status === "accepted");
  }

  public recordAudit(event: Omit<AuditEventRecord, "id" | "created_at">): void {
    this.auditEvents.push({
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
      ...event,
    });
  }
}
