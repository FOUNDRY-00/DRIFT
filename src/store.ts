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
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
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
    | "moderation";
  action: string;
  actor_id: string | null;
  target_id: string | null;
  community_id: string | null;
  channel_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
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

  public isReady(): boolean {
    return true;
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
