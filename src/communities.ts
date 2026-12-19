import crypto from "node:crypto";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import {
  CommunityInvitationRecord,
  CommunityRecord,
  CommunityStatus,
  CommunityVisibility,
  InMemoryStore,
  MemberRole,
} from "./store.js";

export const COMMUNITY_NAME_MAX = 80;
export const COMMUNITY_DESCRIPTION_MAX = 2000;
export const INVITATION_TTL_DAYS = 7;

const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "discover",
  "drift",
  "help",
  "system",
]);

export interface CommunityView {
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: CommunityVisibility;
  owner_id: string;
  status: CommunityStatus;
  member_count: number;
  created_at: string;
  updated_at: string;
}

export interface CommunityMemberView {
  account_id: string;
  username: string;
  display_name: string;
  role: MemberRole;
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

function validateName(input: string): string {
  const value = input.trim();
  const len = charCount(value);
  if (len < 2 || len > COMMUNITY_NAME_MAX || hasControlChars(value)) {
    throw DriftApiError.invalidRequest(
      "community name must contain 2-80 visible characters",
    );
  }
  return value;
}

export function validateCommunitySlug(input: string): string {
  const value = input.trim().toLowerCase();
  if (
    value.length < 3 ||
    value.length > 48 ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value)
  ) {
    throw DriftApiError.invalidRequest(
      "community slug must be 3-48 lowercase letters, digits, or single hyphens",
    );
  }
  if (RESERVED_SLUGS.has(value)) {
    throw DriftApiError.invalidRequest("community slug is reserved");
  }
  return value;
}

function validateDescription(input: string): string {
  const value = input.trim();
  if (
    charCount(value) > COMMUNITY_DESCRIPTION_MAX ||
    hasControlChars(value, true)
  ) {
    throw DriftApiError.invalidRequest(
      "community description must be at most 2000 characters",
    );
  }
  return value;
}

function validateUsernameLookup(input: string): string {
  const value = input.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_]{2,31}$/.test(value)) {
    throw DriftApiError.invalidRequest("username must be a valid DRIFT username");
  }
  return value;
}

export function validateCommunityVisibility(
  value: string,
): CommunityVisibility {
  if (value === "public" || value === "private") {
    return value;
  }
  throw DriftApiError.invalidRequest("visibility must be public or private");
}

export class CommunityService {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("community resource was not found");
  }

  private forbidden(): DriftApiError {
    return DriftApiError.forbidden("community operation is not permitted");
  }

  private conflict(): DriftApiError {
    return DriftApiError.conflict(
      "community_conflict",
      "community state conflicts with the requested operation",
    );
  }

  private memberCount(communityId: string): number {
    let count = 0;
    for (const member of this.store.communityMembers.values()) {
      if (member.community_id === communityId) count += 1;
    }
    return count;
  }

  private toView(record: CommunityRecord): CommunityView {
    return {
      id: record.id,
      slug: record.slug,
      name: record.name,
      description: record.description,
      visibility: record.visibility,
      owner_id: record.owner_id,
      status: record.status,
      member_count: this.memberCount(record.id),
      created_at: record.created_at,
      updated_at: record.updated_at,
    };
  }

  private fetchBySlug(slug: string): CommunityRecord {
    const id = this.store.communityIdBySlug.get(slug);
    if (!id) throw this.notFound();
    const record = this.store.communities.get(id);
    if (!record || record.status === "deleted") throw this.notFound();
    return record;
  }

  private isMember(communityId: string, accountId: string): boolean {
    return this.store.communityMembers.has(
      this.store.memberKey(communityId, accountId),
    );
  }

  private memberRole(communityId: string, accountId: string): MemberRole {
    const member = this.store.communityMembers.get(
      this.store.memberKey(communityId, accountId),
    );
    if (!member) throw this.notFound();
    return member.role;
  }

  private requireManager(communityId: string, accountId: string): void {
    const role = this.memberRole(communityId, accountId);
    if (role !== "owner" && role !== "admin") throw this.forbidden();
  }

  private syncLegacyAdminRole(
    communityId: string,
    accountId: string,
    role: MemberRole,
  ): void {
    // Mirror migration 0005 trigger: drift_assign_legacy_admin_role()
    let adminRoleId: string | null = null;
    for (const r of this.store.roles.values()) {
      if (
        r.community_id === communityId &&
        r.name.toLowerCase() === "administrators"
      ) {
        adminRoleId = r.id;
        break;
      }
    }
    if (!adminRoleId) return;
    const key = this.store.memberRoleKey(communityId, accountId, adminRoleId);
    if (role === "admin") {
      if (!this.store.memberRoles.has(key)) {
        this.store.memberRoles.set(key, {
          community_id: communityId,
          account_id: accountId,
          role_id: adminRoleId,
          assigned_at: new Date().toISOString(),
        });
      }
    } else {
      this.store.memberRoles.delete(key);
    }
  }

  private expirePendingInvitations(
    communityId: string,
    actorId: string,
    inviteeId?: string,
  ): void {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    for (const inv of this.store.communityInvitations.values()) {
      if (
        inv.community_id === communityId &&
        inv.status === "pending" &&
        Date.parse(inv.expires_at) <= nowMs &&
        (inviteeId === undefined || inv.invitee_id === inviteeId)
      ) {
        inv.status = "expired";
        inv.responded_at = nowIso;
        this.store.recordAudit({
          scope: "community",
          action: "community.invitation.expired",
          actor_id: actorId,
          target_id: inv.id,
          community_id: communityId,
          channel_id: null,
          metadata: { invitation_id: inv.id },
        });
      }
    }
  }

  private revokePendingInvitations(
    communityId: string,
    actorId: string,
    reason: string,
    inviteeId?: string,
  ): void {
    const nowIso = new Date().toISOString();
    for (const inv of this.store.communityInvitations.values()) {
      if (
        inv.community_id === communityId &&
        inv.status === "pending" &&
        (inviteeId === undefined || inv.invitee_id === inviteeId)
      ) {
        inv.status = "revoked";
        inv.responded_at = nowIso;
        this.store.recordAudit({
          scope: "community",
          action: "community.invitation.revoked",
          actor_id: actorId,
          target_id: inv.id,
          community_id: communityId,
          channel_id: null,
          metadata: { invitation_id: inv.id, reason },
        });
      }
    }
  }

  private toInvitationView(
    inv: CommunityInvitationRecord,
  ): CommunityInvitationView {
    const community = this.store.communities.get(inv.community_id);
    const inviter = this.store.profiles.get(inv.inviter_id);
    const invitee = this.store.profiles.get(inv.invitee_id);
    if (!community || !inviter || !invitee) throw this.notFound();
    return {
      id: inv.id,
      community_id: community.id,
      community_slug: community.slug,
      community_name: community.name,
      inviter_username: inviter.username,
      invitee_username: invitee.username,
      status: inv.status,
      expires_at: inv.expires_at,
      created_at: inv.created_at,
    };
  }

  public create(
    ownerId: string,
    nameInput: string,
    slugInput: string,
    descriptionInput: string,
    visibility: CommunityVisibility,
  ): CommunityView {
    const name = validateName(nameInput);
    const slug = validateCommunitySlug(slugInput);
    const description = validateDescription(descriptionInput);
    const owner = this.store.accounts.get(ownerId);
    if (!owner || owner.status !== "active") throw this.notFound();
    if (this.store.communityIdBySlug.has(slug)) throw this.conflict();

    const now = new Date().toISOString();
    const communityId = crypto.randomUUID();
    const community: CommunityRecord = {
      id: communityId,
      slug,
      name,
      description,
      visibility,
      owner_id: ownerId,
      status: "active",
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    this.store.communities.set(communityId, community);
    this.store.communityIdBySlug.set(slug, communityId);

    // Seed @everyone (perms=27) and Administrators (perms=2047) mirroring migration 0005.
    const everyoneId = crypto.randomUUID();
    this.store.roles.set(everyoneId, {
      id: everyoneId,
      community_id: communityId,
      name: "@everyone",
      color: null,
      position: 0,
      permissions: 27,
      is_default: true,
      created_at: now,
    });
    const adminsId = crypto.randomUUID();
    this.store.roles.set(adminsId, {
      id: adminsId,
      community_id: communityId,
      name: "Administrators",
      color: null,
      position: 100,
      permissions: 2047,
      is_default: false,
      created_at: now,
    });

    this.store.communityMembers.set(this.store.memberKey(communityId, ownerId), {
      community_id: communityId,
      account_id: ownerId,
      role: "owner",
      joined_at: now,
    });

    this.store.recordAudit({
      scope: "community",
      action: "community.created",
      actor_id: ownerId,
      target_id: communityId,
      community_id: communityId,
      channel_id: null,
      metadata: { slug },
    });

    return this.toView(community);
  }

  public get(accountId: string, slugInput: string): CommunityView {
    const slug = validateCommunitySlug(slugInput);
    const community = this.fetchBySlug(slug);
    if (
      community.visibility === "private" &&
      !this.isMember(community.id, accountId)
    ) {
      throw this.notFound();
    }
    return this.toView(community);
  }

  public discover(
    queryInput: string | undefined,
    limit: number,
    offset: number,
  ): CommunityView[] {
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 100000
    ) {
      throw DriftApiError.invalidRequest(
        "discovery limit must be 1-50 and offset must be 0-100000",
      );
    }
    const query = (queryInput ?? "").trim();
    if (charCount(query) > 80 || hasControlChars(query)) {
      throw DriftApiError.invalidRequest(
        "discovery query must be at most 80 visible characters",
      );
    }
    const qLower = query.toLowerCase();
    const matches: CommunityView[] = [];
    for (const c of this.store.communities.values()) {
      if (c.visibility !== "public" || c.status !== "active") continue;
      if (
        qLower.length === 0 ||
        c.name.toLowerCase().includes(qLower) ||
        c.slug.toLowerCase().includes(qLower) ||
        c.description.toLowerCase().includes(qLower)
      ) {
        matches.push(this.toView(c));
      }
    }
    matches.sort((a, b) => {
      if (b.member_count !== a.member_count) {
        return b.member_count - a.member_count;
      }
      if (b.created_at !== a.created_at) {
        return b.created_at.localeCompare(a.created_at);
      }
      return a.id.localeCompare(b.id);
    });
    return matches.slice(offset, offset + limit);
  }

  public myCommunities(accountId: string): CommunityView[] {
    const result: CommunityView[] = [];
    for (const member of this.store.communityMembers.values()) {
      if (member.account_id !== accountId) continue;
      const community = this.store.communities.get(member.community_id);
      if (
        community &&
        (community.status === "active" || community.status === "archived")
      ) {
        result.push(this.toView(community));
      }
    }
    result.sort((a, b) => {
      if (b.updated_at !== a.updated_at) {
        return b.updated_at.localeCompare(a.updated_at);
      }
      return a.id.localeCompare(b.id);
    });
    return result;
  }

  public updateSettings(
    actorId: string,
    slugInput: string,
    nameInput: string,
    descriptionInput: string,
    visibility: CommunityVisibility,
  ): CommunityView {
    const slug = validateCommunitySlug(slugInput);
    const name = validateName(nameInput);
    const description = validateDescription(descriptionInput);
    const community = this.fetchBySlug(slug);
    this.requireManager(community.id, actorId);
    if (community.status !== "active") throw this.conflict();

    const linkedOrg = this.store.getOrganizationForCommunity(community.id);
    if (linkedOrg && visibility === "public") {
      const policy = this.store.enterpriseSecurityPolicies.get(linkedOrg.id);
      if (policy?.restrict_public_workspaces) {
        throw DriftApiError.forbidden(
          "organization policy restricts linked workspaces to private visibility",
        );
      }
    }

    community.name = name;
    community.description = description;
    community.visibility = visibility;
    community.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "community",
      action: "community.settings.updated",
      actor_id: actorId,
      target_id: community.id,
      community_id: community.id,
      channel_id: null,
      metadata: { visibility },
    });
    return this.toView(community);
  }

  public join(accountId: string, slugInput: string): CommunityView {
    const slug = validateCommunitySlug(slugInput);
    const community = this.fetchBySlug(slug);
    if (community.status !== "active" || community.visibility !== "public") {
      throw this.notFound();
    }
    if (this.store.isCommunityBanned(community.id, accountId)) {
      throw DriftApiError.forbidden("account is banned from this workspace");
    }
    const joinOrg = this.store.getOrganizationForCommunity(community.id);
    if (joinOrg) {
      const policy = this.store.enterpriseSecurityPolicies.get(joinOrg.id);
      if (
        policy?.restrict_external_invites &&
        !this.store.isOrganizationActiveMember(joinOrg.id, accountId)
      ) {
        throw DriftApiError.forbidden(
          "organization policy restricts this workspace to organization members",
        );
      }
    }
    const key = this.store.memberKey(community.id, accountId);
    if (this.store.communityMembers.has(key)) throw this.conflict();

    const account = this.store.accounts.get(accountId);
    if (!account || account.status !== "active") throw this.notFound();

    this.store.communityMembers.set(key, {
      community_id: community.id,
      account_id: accountId,
      role: "member",
      joined_at: new Date().toISOString(),
    });
    this.store.recordAudit({
      scope: "community",
      action: "community.member.joined",
      actor_id: accountId,
      target_id: accountId,
      community_id: community.id,
      channel_id: null,
      metadata: { source: "public_join" },
    });
    return this.toView(community);
  }

  public leave(accountId: string, slugInput: string): void {
    const slug = validateCommunitySlug(slugInput);
    const community = this.fetchBySlug(slug);
    const role = this.memberRole(community.id, accountId);
    if (role === "owner") throw this.conflict();

    this.store.communityMembers.delete(
      this.store.memberKey(community.id, accountId),
    );
    this.syncLegacyAdminRole(community.id, accountId, "member");
    for (const [k, mr] of this.store.memberRoles.entries()) {
      if (mr.community_id === community.id && mr.account_id === accountId) {
        this.store.memberRoles.delete(k);
      }
    }
    for (const [k, mo] of this.store.channelMemberOverrides.entries()) {
      if (mo.community_id === community.id && mo.account_id === accountId) {
        this.store.channelMemberOverrides.delete(k);
      }
    }
    this.store.recordAudit({
      scope: "community",
      action: "community.member.left",
      actor_id: accountId,
      target_id: accountId,
      community_id: community.id,
      channel_id: null,
      metadata: {},
    });
  }

  public members(
    accountId: string,
    slugInput: string,
  ): CommunityMemberView[] {
    const slug = validateCommunitySlug(slugInput);
    const community = this.fetchBySlug(slug);
    if (
      community.visibility === "private" &&
      !this.isMember(community.id, accountId)
    ) {
      throw this.notFound();
    }
    const list: CommunityMemberView[] = [];
    for (const m of this.store.communityMembers.values()) {
      if (m.community_id !== community.id) continue;
      const account = this.store.accounts.get(m.account_id);
      const profile = this.store.profiles.get(m.account_id);
      if (!account || account.status !== "active" || !profile) continue;
      list.push({
        account_id: account.id,
        username: profile.username,
        display_name: account.display_name,
        role: m.role,
        joined_at: m.joined_at,
      });
    }
    const rank = (role: MemberRole) =>
      role === "owner" ? 0 : role === "admin" ? 1 : 2;
    list.sort((a, b) => {
      const r = rank(a.role) - rank(b.role);
      if (r !== 0) return r;
      if (a.joined_at !== b.joined_at) {
        return a.joined_at.localeCompare(b.joined_at);
      }
      return a.account_id.localeCompare(b.account_id);
    });
    return list;
  }

  public invite(
    actorId: string,
    slugInput: string,
    usernameInput: string,
  ): CommunityInvitationView {
    const slug = validateCommunitySlug(slugInput);
    const username = validateUsernameLookup(usernameInput);
    const community = this.fetchBySlug(slug);
    if (community.status !== "active") throw this.conflict();
    this.requireManager(community.id, actorId);

    const targetId = this.store.accountIdByUsername.get(username);
    const targetAccount = targetId
      ? this.store.accounts.get(targetId)
      : undefined;
    if (!targetId || !targetAccount || targetAccount.status !== "active") {
      throw this.notFound();
    }
    if (targetId === actorId || this.isMember(community.id, targetId)) {
      throw this.conflict();
    }
    if (this.store.isBlockedEitherWay(actorId, targetId)) {
      throw this.notFound();
    }
    if (this.store.isCommunityBanned(community.id, targetId)) {
      throw DriftApiError.forbidden(
        "target account is banned from this workspace",
      );
    }
    const inviteOrg = this.store.getOrganizationForCommunity(community.id);
    if (inviteOrg) {
      const policy = this.store.enterpriseSecurityPolicies.get(inviteOrg.id);
      if (
        policy?.restrict_external_invites &&
        !this.store.isOrganizationActiveMember(inviteOrg.id, targetId)
      ) {
        throw DriftApiError.forbidden(
          "organization policy prohibits inviting accounts outside the organization",
        );
      }
    }
    this.expirePendingInvitations(community.id, actorId, targetId);

    for (const inv of this.store.communityInvitations.values()) {
      if (
        inv.community_id === community.id &&
        inv.invitee_id === targetId &&
        inv.status === "pending"
      ) {
        throw this.conflict();
      }
    }

    const id = crypto.randomUUID();
    const nowMs = Date.now();
    const inv: CommunityInvitationRecord = {
      id,
      community_id: community.id,
      inviter_id: actorId,
      invitee_id: targetId,
      status: "pending",
      created_at: new Date(nowMs).toISOString(),
      expires_at: new Date(
        nowMs + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString(),
      responded_at: null,
    };
    this.store.communityInvitations.set(id, inv);
    this.store.recordAudit({
      scope: "community",
      action: "community.invitation.created",
      actor_id: actorId,
      target_id: id,
      community_id: community.id,
      channel_id: null,
      metadata: { invitee_id: targetId },
    });
    return this.toInvitationView(inv);
  }

  public invitations(accountId: string): CommunityInvitationView[] {
    const nowMs = Date.now();
    const list: CommunityInvitationView[] = [];
    for (const inv of this.store.communityInvitations.values()) {
      if (inv.invitee_id !== accountId || inv.status !== "pending") continue;
      if (Date.parse(inv.expires_at) <= nowMs) continue;
      const community = this.store.communities.get(inv.community_id);
      if (!community || community.status !== "active") continue;
      list.push(this.toInvitationView(inv));
    }
    list.sort((a, b) => {
      if (b.created_at !== a.created_at) {
        return b.created_at.localeCompare(a.created_at);
      }
      return a.id.localeCompare(b.id);
    });
    return list;
  }

  public respondInvitation(
    accountId: string,
    invitationId: string,
    accept: boolean,
  ): void {
    const inv = this.store.communityInvitations.get(invitationId);
    if (!inv || inv.invitee_id !== accountId) throw this.notFound();
    const community = this.store.communities.get(inv.community_id);
    if (!community) throw this.notFound();
    if (this.store.isCommunityBanned(community.id, accountId)) {
      throw DriftApiError.forbidden("account is banned from this workspace");
    }
    if (inv.status !== "pending") throw this.conflict();

    const nowIso = new Date().toISOString();
    if (Date.parse(inv.expires_at) <= Date.now()) {
      inv.status = "expired";
      inv.responded_at = nowIso;
      this.store.recordAudit({
        scope: "community",
        action: "community.invitation.expired",
        actor_id: accountId,
        target_id: inv.id,
        community_id: community.id,
        channel_id: null,
        metadata: { invitation_id: inv.id },
      });
      throw this.conflict();
    }
    if (community.status !== "active") throw this.conflict();

    if (accept) {
      if (this.store.isBlockedEitherWay(inv.inviter_id, accountId)) {
        inv.status = "revoked";
        inv.responded_at = nowIso;
        this.store.recordAudit({
          scope: "community",
          action: "community.invitation.revoked",
          actor_id: accountId,
          target_id: inv.id,
          community_id: community.id,
          channel_id: null,
          metadata: { invitation_id: inv.id },
        });
        throw this.conflict();
      }
      const key = this.store.memberKey(community.id, accountId);
      if (this.store.communityMembers.has(key)) throw this.conflict();
      const account = this.store.accounts.get(accountId);
      if (!account || account.status !== "active") throw this.notFound();
      this.store.communityMembers.set(key, {
        community_id: community.id,
        account_id: accountId,
        role: "member",
        joined_at: nowIso,
      });
    }

    inv.status = accept ? "accepted" : "declined";
    inv.responded_at = nowIso;
    this.store.recordAudit({
      scope: "community",
      action: accept
        ? "community.invitation.accepted"
        : "community.invitation.declined",
      actor_id: accountId,
      target_id: inv.id,
      community_id: community.id,
      channel_id: null,
      metadata: { invitation_id: inv.id },
    });
  }

  public transferOwnership(
    actorId: string,
    slugInput: string,
    newOwnerUsernameInput: string,
  ): CommunityView {
    const slug = validateCommunitySlug(slugInput);
    const username = validateUsernameLookup(newOwnerUsernameInput);
    const community = this.fetchBySlug(slug);
    if (community.owner_id !== actorId || community.status !== "active") {
      throw this.forbidden();
    }
    const targetId = this.store.accountIdByUsername.get(username);
    const targetAccount = targetId
      ? this.store.accounts.get(targetId)
      : undefined;
    if (!targetId || !targetAccount || targetAccount.status !== "active") {
      throw this.notFound();
    }
    const targetMember = this.store.communityMembers.get(
      this.store.memberKey(community.id, targetId),
    );
    if (!targetMember || targetMember.role === "owner") throw this.notFound();

    const oldOwnerMember = this.store.communityMembers.get(
      this.store.memberKey(community.id, actorId),
    );
    if (!oldOwnerMember) throw this.notFound();

    oldOwnerMember.role = "admin";
    this.syncLegacyAdminRole(community.id, actorId, "admin");
    targetMember.role = "owner";
    this.syncLegacyAdminRole(community.id, targetId, "owner");
    community.owner_id = targetId;
    community.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "community",
      action: "community.ownership.transferred",
      actor_id: actorId,
      target_id: targetId,
      community_id: community.id,
      channel_id: null,
      metadata: { new_owner_id: targetId },
    });
    return this.toView(community);
  }

  public removeMember(
    actorId: string,
    slugInput: string,
    usernameInput: string,
  ): void {
    const slug = validateCommunitySlug(slugInput);
    const username = validateUsernameLookup(usernameInput);
    const community = this.fetchBySlug(slug);
    const actorRole = this.memberRole(community.id, actorId);
    const targetId = this.store.accountIdByUsername.get(username);
    if (!targetId) throw this.notFound();
    const targetMember = this.store.communityMembers.get(
      this.store.memberKey(community.id, targetId),
    );
    if (!targetMember) throw this.notFound();

    if (
      targetId === actorId ||
      targetMember.role === "owner" ||
      actorRole === "member" ||
      (actorRole === "admin" && targetMember.role !== "member")
    ) {
      throw this.forbidden();
    }

    this.store.communityMembers.delete(
      this.store.memberKey(community.id, targetId),
    );
    for (const [k, mr] of this.store.memberRoles.entries()) {
      if (mr.community_id === community.id && mr.account_id === targetId) {
        this.store.memberRoles.delete(k);
      }
    }
    for (const [k, mo] of this.store.channelMemberOverrides.entries()) {
      if (mo.community_id === community.id && mo.account_id === targetId) {
        this.store.channelMemberOverrides.delete(k);
      }
    }
    this.revokePendingInvitations(
      community.id,
      actorId,
      "member_removed",
      targetId,
    );
    this.store.recordAudit({
      scope: "community",
      action: "community.member.removed",
      actor_id: actorId,
      target_id: targetId,
      community_id: community.id,
      channel_id: null,
      metadata: { member_id: targetId },
    });
  }

  public archive(actorId: string, slugInput: string): CommunityView {
    return this.changeLifecycle(
      actorId,
      slugInput,
      "active",
      "archived",
      "community.archived",
    );
  }

  public restore(actorId: string, slugInput: string): CommunityView {
    return this.changeLifecycle(
      actorId,
      slugInput,
      "archived",
      "active",
      "community.restored",
    );
  }

  public delete(actorId: string, slugInput: string): void {
    const slug = validateCommunitySlug(slugInput);
    const community = this.fetchBySlug(slug);
    if (community.owner_id !== actorId) throw this.forbidden();
    if (community.status !== "archived") throw this.conflict();
    if (this.store.hasAnyActiveLegalHoldInCommunity(community.id)) {
      throw DriftApiError.conflict(
        "legal_hold_active",
        "cannot delete workspace while an active legal hold covers it",
      );
    }

    const now = new Date().toISOString();
    community.status = "deleted";
    community.deleted_at = now;
    community.updated_at = now;
    this.revokePendingInvitations(community.id, actorId, "community_deleted");

    this.store.recordAudit({
      scope: "community",
      action: "community.deleted",
      actor_id: actorId,
      target_id: community.id,
      community_id: community.id,
      channel_id: null,
      metadata: {},
    });
  }

  private changeLifecycle(
    actorId: string,
    slugInput: string,
    from: CommunityStatus,
    to: CommunityStatus,
    action: string,
  ): CommunityView {
    const slug = validateCommunitySlug(slugInput);
    const community = this.fetchBySlug(slug);
    if (community.owner_id !== actorId) throw this.forbidden();
    if (community.status !== from) throw this.conflict();

    community.status = to;
    community.updated_at = new Date().toISOString();
    if (to === "archived") {
      this.revokePendingInvitations(
        community.id,
        actorId,
        "community_archived",
      );
    }
    this.store.recordAudit({
      scope: "community",
      action,
      actor_id: actorId,
      target_id: community.id,
      community_id: community.id,
      channel_id: null,
      metadata: {},
    });
    return this.toView(community);
  }
}
