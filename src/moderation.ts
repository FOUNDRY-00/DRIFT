import crypto from "node:crypto";
import {
  ADMINISTRATOR,
  LEGACY_ADMIN_PERMISSIONS,
  MANAGE_CHANNELS,
  MANAGE_COMMUNITY,
  MANAGE_MEMBERS,
  MANAGE_MESSAGES,
  VIEW_AUDIT_LOG,
  VIEW_CHANNEL,
  evaluateChannelPermissionInStore,
} from "./channels.js";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import {
  AuditEventRecord,
  CommunityBanRecord,
  CommunityRecord,
  InMemoryStore,
  MemberTimeoutRecord,
  ModerationWarningRecord,
  SafetyReportCategory,
  SafetyReportRecord,
  SafetyReportStatus,
  SafetyReportTargetType,
  WorkspaceSafetyPolicyRecord,
} from "./store.js";

export const MAX_BAN_DELETE_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const MIN_TIMEOUT_SECONDS = 60;
export const MAX_TIMEOUT_SECONDS = 28 * 24 * 60 * 60; // 28 days
export const MAX_SLOWMODE_SECONDS = 6 * 60 * 60; // 6 hours
export const MAX_BULK_DELETE_COUNT = 100;
export const MIN_BULK_DELETE_COUNT = 2;
export const MAX_BLOCKED_TERMS = 50;

export interface CommunityBanView {
  community_id: string;
  account_id: string;
  username: string;
  display_name: string;
  moderator_id: string;
  moderator_username: string;
  reason: string;
  created_at: string;
}

export interface MemberTimeoutView {
  community_id: string;
  account_id: string;
  username: string;
  display_name: string;
  moderator_id: string;
  moderator_username: string;
  reason: string;
  created_at: string;
  expires_at: string;
}

export interface ModerationWarningView {
  id: string;
  community_id: string;
  account_id: string;
  username: string;
  moderator_id: string | null;
  moderator_username: string | null;
  source: "moderator" | "safety_rule";
  reason: string;
  created_at: string;
}

export interface WorkspaceSafetyPolicyView {
  community_id: string;
  blocked_terms: string[];
  block_action: "reject" | "reject_and_warn";
  max_mentions_per_message: number | null;
  updated_by: string | null;
  updated_at: string | null;
}

export interface SafetyReportView {
  id: string;
  reporter_id: string;
  reporter_username: string;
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

export interface ModerationLogPageView {
  community_id: string;
  items: AuditEventRecord[];
  has_more: boolean;
  next_before: string | null;
}

function validateSlug(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (
    trimmed.length < 3 ||
    trimmed.length > 48 ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(trimmed)
  ) {
    throw DriftApiError.invalidRequest("workspace slug is invalid");
  }
  return trimmed;
}

function validateUsername(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_]{2,31}$/.test(trimmed)) {
    throw DriftApiError.invalidRequest("username must be a valid DRIFT username");
  }
  return trimmed;
}

function validateReason(value: string | null | undefined, maxLen = 500): string {
  if (value === undefined || value === null) return "";
  const trimmed = value.trim();
  if (charCount(trimmed) > maxLen || hasControlChars(trimmed)) {
    throw DriftApiError.invalidRequest(
      `reason must be at most ${maxLen} visible characters`,
    );
  }
  return trimmed;
}

export function validateReportTargetType(value: string): SafetyReportTargetType {
  if (value === "message" || value === "user" || value === "community") {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "target_type must be message, user, or community",
  );
}

export function validateReportCategory(value: string): SafetyReportCategory {
  if (
    value === "spam" ||
    value === "harassment" ||
    value === "abuse" ||
    value === "illegal" ||
    value === "other"
  ) {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "category must be spam, harassment, abuse, illegal, or other",
  );
}

export function validateReportReviewStatus(
  value: string,
): "reviewing" | "resolved" | "dismissed" {
  if (value === "reviewing" || value === "resolved" || value === "dismissed") {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "status must be reviewing, resolved, or dismissed",
  );
}

export function validateSafetyReportFilterStatus(
  value: string,
): SafetyReportStatus {
  if (
    value === "open" ||
    value === "reviewing" ||
    value === "resolved" ||
    value === "dismissed"
  ) {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "status must be open, reviewing, resolved, or dismissed",
  );
}

export function validateBlockAction(
  value: string,
): "reject" | "reject_and_warn" {
  if (value === "reject" || value === "reject_and_warn") {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "block_action must be reject or reject_and_warn",
  );
}

export class ModerationService {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("moderation resource was not found");
  }

  private forbidden(message = "moderation operation is not permitted"): DriftApiError {
    return DriftApiError.forbidden(message);
  }

  private conflict(message = "moderation state conflicts with request"): DriftApiError {
    return DriftApiError.conflict("moderation_conflict", message);
  }

  private activeCommunityBySlug(slugInput: string): CommunityRecord {
    const slug = validateSlug(slugInput);
    const id = this.store.communityIdBySlug.get(slug);
    if (!id) throw this.notFound();
    const comm = this.store.communities.get(id);
    if (!comm || comm.status !== "active") throw this.notFound();
    return comm;
  }

  private memberPermissionSummary(community: CommunityRecord, accountId: string) {
    const cm = this.store.communityMembers.get(
      this.store.memberKey(community.id, accountId),
    );
    if (!cm) throw this.notFound();
    let base = 0;
    let maxPos = 0;
    for (const role of this.store.roles.values()) {
      if (role.community_id !== community.id) continue;
      const assigned =
        role.is_default ||
        this.store.memberRoles.has(
          this.store.memberRoleKey(community.id, accountId, role.id),
        );
      if (!assigned) continue;
      base |= role.permissions;
      if (role.position > maxPos) maxPos = role.position;
    }
    if (cm.role === "admin") base |= LEGACY_ADMIN_PERMISSIONS;
    const isOwner = community.owner_id === accountId;
    const isAdmin = isOwner || (base & ADMINISTRATOR) !== 0;
    return { isOwner, isAdmin, base, maxPos };
  }

  private requireWorkspacePerm(
    community: CommunityRecord,
    accountId: string,
    mask: number,
  ) {
    const summary = this.memberPermissionSummary(community, accountId);
    if (!summary.isAdmin && (summary.base & mask) === 0) {
      throw this.forbidden();
    }
    return summary;
  }

  private requireHierarchyOverTarget(
    community: CommunityRecord,
    actorId: string,
    targetId: string,
    actorSummary: { isOwner: boolean; maxPos: number },
  ): void {
    if (targetId === actorId) {
      throw this.forbidden("cannot target your own account with moderation actions");
    }
    if (targetId === community.owner_id) {
      throw this.forbidden("cannot moderate the workspace owner");
    }
    const targetMember = this.store.communityMembers.get(
      this.store.memberKey(community.id, targetId),
    );
    if (!targetMember) return;
    if (!actorSummary.isOwner) {
      const targetSummary = this.memberPermissionSummary(community, targetId);
      if (targetSummary.isAdmin || targetSummary.maxPos >= actorSummary.maxPos) {
        throw this.forbidden(
          "cannot moderate a member with equal or higher role rank",
        );
      }
    }
  }

  private resolveAccountByUsername(usernameInput: string) {
    const username = validateUsername(usernameInput);
    const id = this.store.accountIdByUsername.get(username);
    const account = id ? this.store.accounts.get(id) : undefined;
    const profile = id ? this.store.profiles.get(id) : undefined;
    if (!id || !account || account.status !== "active" || !profile) {
      throw this.notFound();
    }
    return { account, profile };
  }

  private toBanView(rec: CommunityBanRecord): CommunityBanView | null {
    const targetAccount = this.store.accounts.get(rec.account_id);
    const targetProfile = this.store.profiles.get(rec.account_id);
    const modProfile = this.store.profiles.get(rec.moderator_id);
    if (!targetAccount || !targetProfile || !modProfile) return null;
    return {
      community_id: rec.community_id,
      account_id: rec.account_id,
      username: targetProfile.username,
      display_name: targetAccount.display_name,
      moderator_id: rec.moderator_id,
      moderator_username: modProfile.username,
      reason: rec.reason,
      created_at: rec.created_at,
    };
  }

  private toTimeoutView(rec: MemberTimeoutRecord): MemberTimeoutView | null {
    const targetAccount = this.store.accounts.get(rec.account_id);
    const targetProfile = this.store.profiles.get(rec.account_id);
    const modProfile = this.store.profiles.get(rec.moderator_id);
    if (!targetAccount || !targetProfile || !modProfile) return null;
    return {
      community_id: rec.community_id,
      account_id: rec.account_id,
      username: targetProfile.username,
      display_name: targetAccount.display_name,
      moderator_id: rec.moderator_id,
      moderator_username: modProfile.username,
      reason: rec.reason,
      created_at: rec.created_at,
      expires_at: rec.expires_at,
    };
  }

  private toWarningView(
    rec: ModerationWarningRecord,
  ): ModerationWarningView | null {
    const targetProfile = this.store.profiles.get(rec.account_id);
    if (!targetProfile) return null;
    const modProfile = rec.moderator_id
      ? this.store.profiles.get(rec.moderator_id)
      : undefined;
    return {
      id: rec.id,
      community_id: rec.community_id,
      account_id: rec.account_id,
      username: targetProfile.username,
      moderator_id: rec.moderator_id,
      moderator_username: modProfile ? modProfile.username : null,
      source: rec.source,
      reason: rec.reason,
      created_at: rec.created_at,
    };
  }

  private toReportView(rec: SafetyReportRecord): SafetyReportView | null {
    const reporter = this.store.profiles.get(rec.reporter_id);
    if (!reporter) return null;
    return {
      id: rec.id,
      reporter_id: rec.reporter_id,
      reporter_username: reporter.username,
      target_type: rec.target_type,
      target_id: rec.target_id,
      target_account_id: rec.target_account_id,
      community_id: rec.community_id,
      channel_id: rec.channel_id,
      category: rec.category,
      details: rec.details,
      status: rec.status,
      reviewed_by: rec.reviewed_by,
      resolution_note: rec.resolution_note,
      created_at: rec.created_at,
      updated_at: rec.updated_at,
    };
  }

  public listBans(actorId: string, slug: string): CommunityBanView[] {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(community, actorId, MANAGE_MEMBERS);
    const list: CommunityBanView[] = [];
    for (const ban of this.store.communityBans.values()) {
      if (ban.community_id !== community.id) continue;
      const view = this.toBanView(ban);
      if (view) list.push(view);
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }

  public banMember(
    actorId: string,
    slug: string,
    usernameInput: string,
    options: { reason?: string | null; deleteMessageSeconds?: number | null } = {},
  ): {
    community_id: string;
    target_id: string;
    deleted_messages: Array<{ channel_id: string; message_id: string }>;
    ban: CommunityBanView;
  } {
    const community = this.activeCommunityBySlug(slug);
    const actorSummary = this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_MEMBERS,
    );
    const { account: target } = this.resolveAccountByUsername(usernameInput);
    const reason = validateReason(options.reason);
    const deleteSeconds = options.deleteMessageSeconds ?? 0;
    if (
      !Number.isInteger(deleteSeconds) ||
      deleteSeconds < 0 ||
      deleteSeconds > MAX_BAN_DELETE_SECONDS
    ) {
      throw DriftApiError.invalidRequest(
        `delete_message_seconds must be between 0 and ${MAX_BAN_DELETE_SECONDS}`,
      );
    }

    this.requireHierarchyOverTarget(community, actorId, target.id, actorSummary);

    const banKey = this.store.memberKey(community.id, target.id);
    if (this.store.communityBans.has(banKey)) {
      throw this.conflict("account is already banned from this workspace");
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const rec: CommunityBanRecord = {
      community_id: community.id,
      account_id: target.id,
      moderator_id: actorId,
      reason,
      created_at: nowIso,
    };
    this.store.communityBans.set(banKey, rec);

    // End membership, roles, member overrides, timeouts, and pending invitations.
    this.store.communityMembers.delete(banKey);
    this.store.memberTimeouts.delete(banKey);
    for (const [k, mr] of this.store.memberRoles.entries()) {
      if (mr.community_id === community.id && mr.account_id === target.id) {
        this.store.memberRoles.delete(k);
      }
    }
    for (const [k, mo] of this.store.channelMemberOverrides.entries()) {
      if (mo.community_id === community.id && mo.account_id === target.id) {
        this.store.channelMemberOverrides.delete(k);
      }
    }
    for (const inv of this.store.communityInvitations.values()) {
      if (
        inv.community_id === community.id &&
        inv.invitee_id === target.id &&
        inv.status === "pending"
      ) {
        inv.status = "revoked";
        inv.responded_at = nowIso;
      }
    }

    const deletedMessages: Array<{ channel_id: string; message_id: string }> = [];
    if (deleteSeconds > 0) {
      const cutoff = nowMs - deleteSeconds * 1000;
      for (const msg of this.store.messages.values()) {
        if (
          msg.community_id === community.id &&
          msg.author_id === target.id &&
          msg.deleted_at === null &&
          Date.parse(msg.created_at) >= cutoff &&
          !this.store.getActiveLegalHoldForTarget(community.id, msg.channel_id)
        ) {
          msg.content = "";
          msg.attachment_ids = [];
          msg.deleted_at = nowIso;
          deletedMessages.push({
            channel_id: msg.channel_id,
            message_id: msg.id,
          });
        }
      }
    }

    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.member.banned",
      actor_id: actorId,
      target_id: target.id,
      community_id: community.id,
      channel_id: null,
      metadata: {
        reason,
        deleted_message_count: deletedMessages.length,
      },
    });

    const view = this.toBanView(rec);
    if (!view) throw this.notFound();
    return {
      community_id: community.id,
      target_id: target.id,
      deleted_messages: deletedMessages,
      ban: view,
    };
  }

  public unbanMember(
    actorId: string,
    slug: string,
    usernameInput: string,
  ): { community_id: string; target_id: string } {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(community, actorId, MANAGE_MEMBERS);
    const { account: target } = this.resolveAccountByUsername(usernameInput);
    const key = this.store.memberKey(community.id, target.id);
    if (!this.store.communityBans.delete(key)) {
      throw this.notFound();
    }
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.member.unbanned",
      actor_id: actorId,
      target_id: target.id,
      community_id: community.id,
      channel_id: null,
      metadata: {},
    });
    return { community_id: community.id, target_id: target.id };
  }

  public listTimeouts(actorId: string, slug: string): MemberTimeoutView[] {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(community, actorId, MANAGE_MEMBERS);
    const nowMs = Date.now();
    const list: MemberTimeoutView[] = [];
    for (const [k, rec] of this.store.memberTimeouts.entries()) {
      if (rec.community_id !== community.id) continue;
      if (Date.parse(rec.expires_at) <= nowMs) {
        this.store.memberTimeouts.delete(k);
        continue;
      }
      const view = this.toTimeoutView(rec);
      if (view) list.push(view);
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }

  public timeoutMember(
    actorId: string,
    slug: string,
    usernameInput: string,
    durationSeconds: number,
    reasonInput?: string | null,
  ): { community_id: string; target_id: string; timeout: MemberTimeoutView } {
    const community = this.activeCommunityBySlug(slug);
    const actorSummary = this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_MEMBERS,
    );
    if (
      !Number.isInteger(durationSeconds) ||
      durationSeconds < MIN_TIMEOUT_SECONDS ||
      durationSeconds > MAX_TIMEOUT_SECONDS
    ) {
      throw DriftApiError.invalidRequest(
        `duration_seconds must be between ${MIN_TIMEOUT_SECONDS} and ${MAX_TIMEOUT_SECONDS}`,
      );
    }
    const reason = validateReason(reasonInput);
    const { account: target } = this.resolveAccountByUsername(usernameInput);
    const key = this.store.memberKey(community.id, target.id);
    if (!this.store.communityMembers.has(key)) {
      throw this.notFound();
    }
    this.requireHierarchyOverTarget(community, actorId, target.id, actorSummary);

    const nowMs = Date.now();
    const rec: MemberTimeoutRecord = {
      community_id: community.id,
      account_id: target.id,
      moderator_id: actorId,
      reason,
      created_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + durationSeconds * 1000).toISOString(),
    };
    this.store.memberTimeouts.set(key, rec);
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.member.timed_out",
      actor_id: actorId,
      target_id: target.id,
      community_id: community.id,
      channel_id: null,
      metadata: {
        duration_seconds: durationSeconds,
        expires_at: rec.expires_at,
        reason,
      },
    });
    const view = this.toTimeoutView(rec);
    if (!view) throw this.notFound();
    return { community_id: community.id, target_id: target.id, timeout: view };
  }

  public clearTimeout(
    actorId: string,
    slug: string,
    usernameInput: string,
  ): { community_id: string; target_id: string } {
    const community = this.activeCommunityBySlug(slug);
    const actorSummary = this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_MEMBERS,
    );
    const { account: target } = this.resolveAccountByUsername(usernameInput);
    this.requireHierarchyOverTarget(community, actorId, target.id, actorSummary);
    const key = this.store.memberKey(community.id, target.id);
    if (!this.store.memberTimeouts.delete(key)) {
      throw this.notFound();
    }
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.member.timeout_cleared",
      actor_id: actorId,
      target_id: target.id,
      community_id: community.id,
      channel_id: null,
      metadata: {},
    });
    return { community_id: community.id, target_id: target.id };
  }

  public listWarnings(
    actorId: string,
    slug: string,
    usernameFilter?: string | null,
  ): ModerationWarningView[] {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(community, actorId, MANAGE_MEMBERS);
    let filterId: string | null = null;
    if (usernameFilter && usernameFilter.trim() !== "") {
      filterId = this.resolveAccountByUsername(usernameFilter).account.id;
    }
    const list: ModerationWarningView[] = [];
    for (const w of this.store.moderationWarnings.values()) {
      if (w.community_id !== community.id) continue;
      if (filterId && w.account_id !== filterId) continue;
      const view = this.toWarningView(w);
      if (view) list.push(view);
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }

  public issueWarning(
    actorId: string,
    slug: string,
    usernameInput: string,
    reasonInput: string,
  ): { community_id: string; warning: ModerationWarningView } {
    const community = this.activeCommunityBySlug(slug);
    const actorSummary = this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_MEMBERS,
    );
    const reason = validateReason(reasonInput);
    if (charCount(reason) < 2) {
      throw DriftApiError.invalidRequest(
        "warning reason must contain 2-500 visible characters",
      );
    }
    const { account: target } = this.resolveAccountByUsername(usernameInput);
    if (
      !this.store.communityMembers.has(
        this.store.memberKey(community.id, target.id),
      )
    ) {
      throw this.notFound();
    }
    this.requireHierarchyOverTarget(community, actorId, target.id, actorSummary);

    const rec: ModerationWarningRecord = {
      id: crypto.randomUUID(),
      community_id: community.id,
      account_id: target.id,
      moderator_id: actorId,
      source: "moderator",
      reason,
      created_at: new Date().toISOString(),
    };
    this.store.moderationWarnings.set(rec.id, rec);
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.member.warned",
      actor_id: actorId,
      target_id: target.id,
      community_id: community.id,
      channel_id: null,
      metadata: { warning_id: rec.id, reason },
    });
    const view = this.toWarningView(rec);
    if (!view) throw this.notFound();
    return { community_id: community.id, warning: view };
  }

  public deleteWarning(
    actorId: string,
    slug: string,
    warningId: string,
  ): { community_id: string } {
    const community = this.activeCommunityBySlug(slug);
    const actorSummary = this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_MEMBERS,
    );
    const rec = this.store.moderationWarnings.get(warningId);
    if (!rec || rec.community_id !== community.id) {
      throw this.notFound();
    }
    this.requireHierarchyOverTarget(
      community,
      actorId,
      rec.account_id,
      actorSummary,
    );
    this.store.moderationWarnings.delete(warningId);
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.warning.removed",
      actor_id: actorId,
      target_id: rec.account_id,
      community_id: community.id,
      channel_id: null,
      metadata: { warning_id: warningId },
    });
    return { community_id: community.id };
  }

  public setChannelSlowmode(
    actorId: string,
    slug: string,
    channelId: string,
    slowmodeSeconds: number,
  ): { community_id: string; channel_id: string; slowmode_seconds: number } {
    if (
      !Number.isInteger(slowmodeSeconds) ||
      slowmodeSeconds < 0 ||
      slowmodeSeconds > MAX_SLOWMODE_SECONDS
    ) {
      throw DriftApiError.invalidRequest(
        `slowmode_seconds must be between 0 and ${MAX_SLOWMODE_SECONDS}`,
      );
    }
    const community = this.activeCommunityBySlug(slug);
    const summary = this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_CHANNELS | MANAGE_MESSAGES,
    );
    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }
    if (
      !summary.isAdmin &&
      !evaluateChannelPermissionInStore(
        this.store,
        community.id,
        channel.id,
        actorId,
        VIEW_CHANNEL,
      )
    ) {
      throw this.notFound();
    }

    channel.slowmode_seconds = slowmodeSeconds;
    channel.updated_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.channel.slowmode_updated",
      actor_id: actorId,
      target_id: channel.id,
      community_id: community.id,
      channel_id: channel.id,
      metadata: { slowmode_seconds: slowmodeSeconds },
    });
    return {
      community_id: community.id,
      channel_id: channel.id,
      slowmode_seconds: slowmodeSeconds,
    };
  }

  public bulkDeleteMessages(
    actorId: string,
    slug: string,
    channelId: string,
    messageIds: string[],
    reasonInput?: string | null,
  ): { community_id: string; channel_id: string; deleted_ids: string[] } {
    const uniqueIds = [...new Set(messageIds.map((id) => id.toLowerCase()))];
    if (
      uniqueIds.length < MIN_BULK_DELETE_COUNT ||
      uniqueIds.length > MAX_BULK_DELETE_COUNT
    ) {
      throw DriftApiError.invalidRequest(
        `message_ids must contain ${MIN_BULK_DELETE_COUNT} to ${MAX_BULK_DELETE_COUNT} unique message IDs`,
      );
    }
    const reason = validateReason(reasonInput);
    const community = this.activeCommunityBySlug(slug);
    this.memberPermissionSummary(community, actorId);
    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived ||
      !evaluateChannelPermissionInStore(
        this.store,
        community.id,
        channel.id,
        actorId,
        VIEW_CHANNEL,
      )
    ) {
      throw this.notFound();
    }
    if (
      !evaluateChannelPermissionInStore(
        this.store,
        community.id,
        channel.id,
        actorId,
        MANAGE_MESSAGES,
      )
    ) {
      throw this.forbidden("MANAGE_MESSAGES is required for bulk message purge");
    }
    if (this.store.getActiveLegalHoldForTarget(community.id, channel.id)) {
      throw DriftApiError.conflict(
        "legal_hold_active",
        "cannot bulk-delete messages while an active legal hold covers this channel",
      );
    }

    const targets = uniqueIds.map((id) => {
      const msg = this.store.messages.get(id);
      if (
        !msg ||
        msg.community_id !== community.id ||
        msg.channel_id !== channel.id ||
        msg.deleted_at !== null
      ) {
        throw this.notFound();
      }
      return msg;
    });

    const nowIso = new Date().toISOString();
    const deletedIds: string[] = [];
    for (const msg of targets) {
      msg.content = "";
      msg.attachment_ids = [];
      msg.deleted_at = nowIso;
      deletedIds.push(msg.id);
    }

    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.messages.bulk_deleted",
      actor_id: actorId,
      target_id: channel.id,
      community_id: community.id,
      channel_id: channel.id,
      metadata: {
        deleted_count: deletedIds.length,
        message_ids: deletedIds,
        reason,
      },
    });
    return {
      community_id: community.id,
      channel_id: channel.id,
      deleted_ids: deletedIds,
    };
  }

  public getSafetyPolicy(
    actorId: string,
    slug: string,
  ): WorkspaceSafetyPolicyView {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_COMMUNITY | MANAGE_MESSAGES,
    );
    const rec = this.store.safetyPolicies.get(community.id);
    if (!rec) {
      return {
        community_id: community.id,
        blocked_terms: [],
        block_action: "reject",
        max_mentions_per_message: null,
        updated_by: null,
        updated_at: null,
      };
    }
    return {
      community_id: rec.community_id,
      blocked_terms: [...rec.blocked_terms],
      block_action: rec.block_action,
      max_mentions_per_message: rec.max_mentions_per_message,
      updated_by: rec.updated_by,
      updated_at: rec.updated_at,
    };
  }

  public updateSafetyPolicy(
    actorId: string,
    slug: string,
    input: {
      blockedTerms: unknown;
      blockAction: "reject" | "reject_and_warn";
      maxMentionsPerMessage: number | null;
    },
  ): WorkspaceSafetyPolicyView {
    if (!Array.isArray(input.blockedTerms)) {
      throw DriftApiError.invalidRequest("field 'blocked_terms' must be an array");
    }
    const normalizedTerms: string[] = [];
    const seen = new Set<string>();
    for (const raw of input.blockedTerms) {
      if (typeof raw !== "string") {
        throw DriftApiError.invalidRequest(
          "field 'blocked_terms' must contain only strings",
        );
      }
      const term = raw.trim().toLowerCase();
      const len = charCount(term);
      if (len < 2 || len > 64 || hasControlChars(term)) {
        throw DriftApiError.invalidRequest(
          "each blocked term must contain 2-64 visible characters",
        );
      }
      if (!seen.has(term)) {
        seen.add(term);
        normalizedTerms.push(term);
      }
    }
    if (normalizedTerms.length > MAX_BLOCKED_TERMS) {
      throw DriftApiError.invalidRequest(
        `at most ${MAX_BLOCKED_TERMS} blocked terms are supported`,
      );
    }
    if (
      input.maxMentionsPerMessage !== null &&
      (!Number.isInteger(input.maxMentionsPerMessage) ||
        input.maxMentionsPerMessage < 1 ||
        input.maxMentionsPerMessage > 20)
    ) {
      throw DriftApiError.invalidRequest(
        "max_mentions_per_message must be null or an integer between 1 and 20",
      );
    }

    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(community, actorId, MANAGE_COMMUNITY);

    const rec: WorkspaceSafetyPolicyRecord = {
      community_id: community.id,
      blocked_terms: normalizedTerms,
      block_action: input.blockAction,
      max_mentions_per_message: input.maxMentionsPerMessage,
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    };
    this.store.safetyPolicies.set(community.id, rec);
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.safety_policy.updated",
      actor_id: actorId,
      target_id: community.id,
      community_id: community.id,
      channel_id: null,
      metadata: {
        blocked_term_count: normalizedTerms.length,
        block_action: rec.block_action,
        max_mentions_per_message: rec.max_mentions_per_message,
      },
    });
    return {
      community_id: rec.community_id,
      blocked_terms: [...rec.blocked_terms],
      block_action: rec.block_action,
      max_mentions_per_message: rec.max_mentions_per_message,
      updated_by: rec.updated_by,
      updated_at: rec.updated_at,
    };
  }

  public submitReport(
    reporterId: string,
    input: {
      targetType: SafetyReportTargetType;
      targetId: string;
      communitySlug?: string | null;
      category: SafetyReportCategory;
      details: string;
    },
  ): SafetyReportView {
    const details = validateReason(input.details, 2000);
    if (charCount(details) < 5) {
      throw DriftApiError.invalidRequest(
        "report details must contain 5-2000 visible characters",
      );
    }

    let communityId: string | null = null;
    let channelId: string | null = null;
    let targetAccountId: string | null = null;

    if (input.targetType === "message") {
      const msg = this.store.messages.get(input.targetId);
      if (!msg || msg.deleted_at !== null) throw this.notFound();
      const comm = this.store.communities.get(msg.community_id);
      if (!comm || comm.status !== "active") throw this.notFound();
      if (input.communitySlug) {
        const slug = validateSlug(input.communitySlug);
        if (comm.slug !== slug) throw this.notFound();
      }
      if (
        !evaluateChannelPermissionInStore(
          this.store,
          comm.id,
          msg.channel_id,
          reporterId,
          VIEW_CHANNEL,
        )
      ) {
        throw this.notFound();
      }
      if (msg.author_id === reporterId) {
        throw this.conflict("cannot report your own message");
      }
      communityId = comm.id;
      channelId = msg.channel_id;
      targetAccountId = msg.author_id;
    } else if (input.targetType === "user") {
      const target = this.store.accounts.get(input.targetId);
      if (!target || target.status !== "active") throw this.notFound();
      if (target.id === reporterId) {
        throw this.conflict("cannot report your own account");
      }
      targetAccountId = target.id;
      if (input.communitySlug) {
        const comm = this.activeCommunityBySlug(input.communitySlug);
        if (
          !this.store.communityMembers.has(
            this.store.memberKey(comm.id, reporterId),
          ) ||
          !this.store.communityMembers.has(
            this.store.memberKey(comm.id, target.id),
          )
        ) {
          throw this.notFound();
        }
        communityId = comm.id;
      }
    } else {
      const comm = this.store.communities.get(input.targetId);
      if (!comm || comm.status !== "active") throw this.notFound();
      const isMember = this.store.communityMembers.has(
        this.store.memberKey(comm.id, reporterId),
      );
      if (comm.visibility === "private" && !isMember) throw this.notFound();
      communityId = comm.id;
    }

    for (const existing of this.store.safetyReports.values()) {
      if (
        existing.reporter_id === reporterId &&
        existing.target_type === input.targetType &&
        existing.target_id === input.targetId &&
        (existing.status === "open" || existing.status === "reviewing")
      ) {
        throw this.conflict("an active report for this target already exists");
      }
    }

    const nowIso = new Date().toISOString();
    const rec: SafetyReportRecord = {
      id: crypto.randomUUID(),
      reporter_id: reporterId,
      target_type: input.targetType,
      target_id: input.targetId,
      target_account_id: targetAccountId,
      community_id: communityId,
      channel_id: channelId,
      category: input.category,
      details,
      status: "open",
      reviewed_by: null,
      resolution_note: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    this.store.safetyReports.set(rec.id, rec);
    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.report.submitted",
      actor_id: reporterId,
      target_id: rec.id,
      community_id: communityId,
      channel_id: channelId,
      metadata: {
        target_type: rec.target_type,
        category: rec.category,
      },
    });
    const view = this.toReportView(rec);
    if (!view) throw this.notFound();
    return view;
  }

  public listMyReports(reporterId: string): SafetyReportView[] {
    const list: SafetyReportView[] = [];
    for (const rec of this.store.safetyReports.values()) {
      if (rec.reporter_id !== reporterId) continue;
      const view = this.toReportView(rec);
      if (view) list.push(view);
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }

  public listCommunityReports(
    actorId: string,
    slug: string,
    options: {
      status?: SafetyReportStatus | null;
      before?: string | null;
      limit?: number | null;
    } = {},
  ): { items: SafetyReportView[]; has_more: boolean; next_before: string | null } {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_MEMBERS | MANAGE_MESSAGES,
    );
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw DriftApiError.invalidRequest(
        "reports limit must be between 1 and 100",
      );
    }

    const rows: SafetyReportView[] = [];
    for (const rec of this.store.safetyReports.values()) {
      if (rec.community_id !== community.id) continue;
      if (options.status && rec.status !== options.status) continue;
      const view = this.toReportView(rec);
      if (view) rows.push(view);
    }
    rows.sort((a, b) => {
      if (b.created_at !== a.created_at) {
        return b.created_at.localeCompare(a.created_at);
      }
      return b.id.localeCompare(a.id);
    });

    let startIndex = 0;
    if (options.before) {
      const idx = rows.findIndex((r) => r.id === options.before);
      if (idx === -1) throw this.notFound();
      startIndex = idx + 1;
    }

    const items = rows.slice(startIndex, startIndex + limit);
    const hasMore = startIndex + items.length < rows.length;
    return {
      items,
      has_more: hasMore,
      next_before:
        hasMore && items.length > 0 ? items[items.length - 1].id : null,
    };
  }

  public updateReportStatus(
    actorId: string,
    slug: string,
    reportId: string,
    status: "reviewing" | "resolved" | "dismissed",
    resolutionNoteInput?: string | null,
  ): SafetyReportView {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(
      community,
      actorId,
      MANAGE_MEMBERS | MANAGE_MESSAGES,
    );
    const rec = this.store.safetyReports.get(reportId);
    if (!rec || rec.community_id !== community.id) {
      throw this.notFound();
    }
    const note = validateReason(resolutionNoteInput, 1000);
    rec.status = status;
    rec.reviewed_by = actorId;
    rec.resolution_note = note === "" ? null : note;
    rec.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "moderation",
      action: "moderation.report.updated",
      actor_id: actorId,
      target_id: rec.id,
      community_id: community.id,
      channel_id: rec.channel_id,
      metadata: { status: rec.status },
    });
    const view = this.toReportView(rec);
    if (!view) throw this.notFound();
    return view;
  }

  public getModerationLog(
    actorId: string,
    slug: string,
    options: {
      action?: string | null;
      before?: string | null;
      limit?: number | null;
    } = {},
  ): ModerationLogPageView {
    const community = this.activeCommunityBySlug(slug);
    this.requireWorkspacePerm(
      community,
      actorId,
      VIEW_AUDIT_LOG | MANAGE_MEMBERS,
    );
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw DriftApiError.invalidRequest(
        "moderation log limit must be between 1 and 100",
      );
    }

    const matching: AuditEventRecord[] = [];
    for (let i = this.store.auditEvents.length - 1; i >= 0; i -= 1) {
      const ev = this.store.auditEvents[i];
      if (ev.community_id !== community.id || ev.scope !== "moderation") {
        continue;
      }
      if (options.action && ev.action !== options.action) continue;
      matching.push(ev);
    }

    let startIndex = 0;
    if (options.before) {
      const idx = matching.findIndex((ev) => ev.id === options.before);
      if (idx === -1) throw this.notFound();
      startIndex = idx + 1;
    }

    const items = matching.slice(startIndex, startIndex + limit);
    const hasMore = startIndex + items.length < matching.length;
    return {
      community_id: community.id,
      items,
      has_more: hasMore,
      next_before:
        hasMore && items.length > 0 ? items[items.length - 1].id : null,
    };
  }
}
