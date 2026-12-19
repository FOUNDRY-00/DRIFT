import {
  ADMINISTRATOR,
  CHANNEL_OVERRIDE_PERMISSIONS,
  CONNECT,
  CommunityRoleView,
  INVITE_MEMBERS,
  KNOWN_PERMISSIONS,
  LEGACY_ADMIN_PERMISSIONS,
  MANAGE_CHANNELS,
  MANAGE_COMMUNITY,
  MANAGE_MEMBERS,
  MANAGE_MESSAGES,
  MANAGE_ROLES,
  SEND_MESSAGES,
  SPEAK,
  VIEW_AUDIT_LOG,
  VIEW_CHANNEL,
  applyPermissionOverrides,
  evaluateChannelPermissionInStore,
  toRoleView,
  validatePermissions,
} from "./channels.js";
import { DriftApiError } from "./errors.js";
import {
  AuditEventRecord,
  CategoryRoleOverrideRecord,
  ChannelMemberOverrideRecord,
  ChannelRoleOverrideRecord,
  CommunityRecord,
  CommunityRoleRecord,
  InMemoryStore,
  MemberRole,
} from "./store.js";

export type PermissionKey =
  | "VIEW_CHANNEL"
  | "SEND_MESSAGES"
  | "MANAGE_MESSAGES"
  | "CONNECT"
  | "SPEAK"
  | "MANAGE_CHANNELS"
  | "MANAGE_ROLES"
  | "MANAGE_MEMBERS"
  | "MANAGE_COMMUNITY"
  | "INVITE_MEMBERS"
  | "VIEW_AUDIT_LOG"
  | "ADMINISTRATOR";

export interface PermissionCatalogEntry {
  key: PermissionKey;
  bit: number;
  value: number;
  scope: "channel" | "workspace";
  owner_only_grant: boolean;
  description: string;
}

export const PERMISSION_CATALOG: readonly PermissionCatalogEntry[] = [
  {
    key: "VIEW_CHANNEL",
    bit: 0,
    value: VIEW_CHANNEL,
    scope: "channel",
    owner_only_grant: false,
    description: "View channels, read message history, and subscribe to channel events",
  },
  {
    key: "SEND_MESSAGES",
    bit: 1,
    value: SEND_MESSAGES,
    scope: "channel",
    owner_only_grant: false,
    description: "Send messages and reply in text and writable channels",
  },
  {
    key: "MANAGE_MESSAGES",
    bit: 2,
    value: MANAGE_MESSAGES,
    scope: "channel",
    owner_only_grant: false,
    description: "Edit or delete other members' messages and post in announcement channels",
  },
  {
    key: "CONNECT",
    bit: 3,
    value: CONNECT,
    scope: "channel",
    owner_only_grant: false,
    description: "Join voice channels and receive voice session signaling",
  },
  {
    key: "SPEAK",
    bit: 4,
    value: SPEAK,
    scope: "channel",
    owner_only_grant: false,
    description: "Transmit audio, video, or screen share inside voice channels",
  },
  {
    key: "MANAGE_CHANNELS",
    bit: 5,
    value: MANAGE_CHANNELS,
    scope: "workspace",
    owner_only_grant: false,
    description: "Create, update, archive, restore, and organize categories and channels",
  },
  {
    key: "MANAGE_ROLES",
    bit: 6,
    value: MANAGE_ROLES,
    scope: "workspace",
    owner_only_grant: false,
    description: "Create, update, reorder, assign roles, and configure permission overrides",
  },
  {
    key: "MANAGE_MEMBERS",
    bit: 7,
    value: MANAGE_MEMBERS,
    scope: "workspace",
    owner_only_grant: false,
    description: "Moderate workspace members and manage voice server mute/deafen states",
  },
  {
    key: "MANAGE_COMMUNITY",
    bit: 8,
    value: MANAGE_COMMUNITY,
    scope: "workspace",
    owner_only_grant: false,
    description: "Update workspace metadata, visibility, and community lifecycle settings",
  },
  {
    key: "INVITE_MEMBERS",
    bit: 9,
    value: INVITE_MEMBERS,
    scope: "workspace",
    owner_only_grant: false,
    description: "Create and manage workspace invitations for other accounts",
  },
  {
    key: "VIEW_AUDIT_LOG",
    bit: 10,
    value: VIEW_AUDIT_LOG,
    scope: "workspace",
    owner_only_grant: false,
    description: "Inspect workspace role and permission audit trail records",
  },
  {
    key: "ADMINISTRATOR",
    bit: 11,
    value: ADMINISTRATOR,
    scope: "workspace",
    owner_only_grant: true,
    description: "Full administrative bypass across workspace and channel permissions",
  },
] as const;

const PERMISSION_BY_KEY = new Map<PermissionKey, number>(
  PERMISSION_CATALOG.map((entry) => [entry.key, entry.value]),
);

export interface RoleOverrideView {
  role_id: string;
  role_name: string;
  is_default: boolean;
  allow: number;
  deny: number;
  allow_permissions: PermissionKey[];
  deny_permissions: PermissionKey[];
  updated_at: string;
}

export interface MemberOverrideView {
  account_id: string;
  username: string;
  display_name: string;
  allow: number;
  deny: number;
  allow_permissions: PermissionKey[];
  deny_permissions: PermissionKey[];
  updated_at: string;
}

export interface WorkspacePermissionEvaluationView {
  community_id: string;
  community_slug: string;
  account_id: string;
  username: string;
  membership_role: MemberRole;
  is_owner: boolean;
  is_administrator: boolean;
  legacy_admin_applied: boolean;
  highest_role_position: number;
  roles: CommunityRoleView[];
  effective_bitset: number;
  effective_permissions: PermissionKey[];
  flags: Record<PermissionKey, boolean>;
}

export interface ChannelPermissionEvaluationView {
  community_id: string;
  community_slug: string;
  channel_id: string;
  channel_name: string;
  category_id: string | null;
  account_id: string;
  username: string;
  is_owner: boolean;
  is_administrator: boolean;
  bypass_reason: "owner" | "administrator" | "manage_channels_view" | null;
  workspace_base_bitset: number;
  workspace_base_permissions: PermissionKey[];
  category_allow_bitset: number;
  category_deny_bitset: number;
  after_category_bitset: number;
  channel_allow_bitset: number;
  channel_deny_bitset: number;
  after_channel_roles_bitset: number;
  member_allow_bitset: number;
  member_deny_bitset: number;
  effective_bitset: number;
  effective_permissions: PermissionKey[];
  flags: Record<PermissionKey, boolean>;
  applied_category_role_overrides: RoleOverrideView[];
  applied_channel_role_overrides: RoleOverrideView[];
  applied_member_override: MemberOverrideView | null;
}

export interface PermissionCheckResultView {
  community_slug: string;
  channel_id: string | null;
  subject_username: string;
  allowed: boolean;
  requested_permissions: PermissionKey[];
  missing_permissions: PermissionKey[];
  effective_bitset: number;
  effective_permissions: PermissionKey[];
}

export interface RoleMemberView {
  account_id: string;
  username: string;
  display_name: string;
  membership_role: MemberRole;
  joined_at: string;
  assigned_at: string;
}

export interface ChannelOverridesListView {
  community_id: string;
  channel_id: string;
  category_id: string | null;
  role_overrides: RoleOverrideView[];
  category_role_overrides: RoleOverrideView[];
  member_overrides: MemberOverrideView[];
}

export interface CategoryOverridesListView {
  community_id: string;
  category_id: string;
  role_overrides: RoleOverrideView[];
}

export interface PermissionAuditPageView {
  community_id: string;
  items: AuditEventRecord[];
  has_more: boolean;
  next_before: string | null;
}

export function decodePermissions(bitset: number): PermissionKey[] {
  const out: PermissionKey[] = [];
  for (const entry of PERMISSION_CATALOG) {
    if ((bitset & entry.value) === entry.value) {
      out.push(entry.key);
    }
  }
  return out;
}

export function permissionsToFlagMap(
  bitset: number,
): Record<PermissionKey, boolean> {
  const map = {} as Record<PermissionKey, boolean>;
  for (const entry of PERMISSION_CATALOG) {
    map[entry.key] = (bitset & entry.value) === entry.value;
  }
  return map;
}

export function parsePermissionKeys(keys: unknown): PermissionKey[] {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 32) {
    throw DriftApiError.invalidRequest(
      "field 'permissions' must contain 1 to 32 permission names",
    );
  }
  const seen = new Set<PermissionKey>();
  const parsed: PermissionKey[] = [];
  for (const item of keys) {
    if (typeof item !== "string") {
      throw DriftApiError.invalidRequest(
        "field 'permissions' must contain only permission key strings",
      );
    }
    const normalized = item.trim().toUpperCase() as PermissionKey;
    if (!PERMISSION_BY_KEY.has(normalized)) {
      throw DriftApiError.invalidRequest(
        `unknown permission key '${item}'`,
      );
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      parsed.push(normalized);
    }
  }
  return parsed;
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

const PERMISSION_AUDIT_ACTIONS = new Set([
  "role.created",
  "role.updated",
  "role.default.updated",
  "role.reordered",
  "role.deleted",
  "role.assigned",
  "role.unassigned",
  "channel.permissions.updated",
  "channel.permissions.reset",
  "channel.member_permissions.updated",
  "channel.member_permissions.reset",
  "category.permissions.updated",
  "category.permissions.reset",
  "community.ownership.transferred",
]);

export class PermissionEvaluationService {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("permission resource was not found");
  }

  private forbidden(): DriftApiError {
    return DriftApiError.forbidden("permission operation is not permitted");
  }

  private conflict(): DriftApiError {
    return DriftApiError.conflict(
      "permission_conflict",
      "permission state conflicts with the requested operation",
    );
  }

  private activeCommunityBySlug(slugInput: string): CommunityRecord {
    const slug = validateSlug(slugInput);
    const id = this.store.communityIdBySlug.get(slug);
    if (!id) throw this.notFound();
    const community = this.store.communities.get(id);
    if (!community || community.status !== "active") {
      throw this.notFound();
    }
    return community;
  }

  private requireMember(
    communityId: string,
    accountId: string,
  ): { role: MemberRole } {
    const cm = this.store.communityMembers.get(
      this.store.memberKey(communityId, accountId),
    );
    if (!cm) throw this.notFound();
    return { role: cm.role };
  }

  private computeWorkspaceGrantState(community: CommunityRecord, accountId: string) {
    const cm = this.store.communityMembers.get(
      this.store.memberKey(community.id, accountId),
    );
    if (!cm) throw this.notFound();

    const assignedRoles: CommunityRoleRecord[] = [];
    let base = 0;
    let maxPosition = 0;

    for (const role of this.store.roles.values()) {
      if (role.community_id !== community.id) continue;
      const isAssigned =
        role.is_default ||
        this.store.memberRoles.has(
          this.store.memberRoleKey(community.id, accountId, role.id),
        );
      if (!isAssigned) continue;
      assignedRoles.push(role);
      base |= role.permissions;
      if (role.position > maxPosition) {
        maxPosition = role.position;
      }
    }

    assignedRoles.sort((a, b) => {
      if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
      if (b.position !== a.position) return b.position - a.position;
      return a.id.localeCompare(b.id);
    });

    const legacyAdmin = cm.role === "admin";
    if (legacyAdmin) {
      base |= LEGACY_ADMIN_PERMISSIONS;
    }

    const isOwner = community.owner_id === accountId;
    const isAdmin = isOwner || (base & ADMINISTRATOR) !== 0;

    return {
      membershipRole: cm.role,
      isOwner,
      isAdmin,
      legacyAdmin,
      maxPosition,
      assignedRoles,
      baseBitset: base,
      effectiveBitset: isAdmin ? KNOWN_PERMISSIONS : base,
    };
  }

  private resolveTargetMember(
    community: CommunityRecord,
    actorId: string,
    targetUsername: string | null,
    requireManagerForOthers: boolean,
  ): { accountId: string; username: string } {
    const actorProfile = this.store.profiles.get(actorId);
    if (!actorProfile) throw this.notFound();

    if (!targetUsername || targetUsername.trim() === "") {
      return { accountId: actorId, username: actorProfile.username };
    }
    const norm = validateUsername(targetUsername);
    const targetId = this.store.accountIdByUsername.get(norm);
    const targetAccount = targetId ? this.store.accounts.get(targetId) : undefined;
    if (
      !targetId ||
      !targetAccount ||
      targetAccount.status !== "active" ||
      !this.store.communityMembers.has(
        this.store.memberKey(community.id, targetId),
      )
    ) {
      throw this.notFound();
    }

    if (targetId !== actorId && requireManagerForOthers) {
      const actorState = this.computeWorkspaceGrantState(community, actorId);
      if (
        !actorState.isAdmin &&
        (actorState.baseBitset & MANAGE_ROLES) === 0
      ) {
        throw this.forbidden();
      }
    }

    const targetProfile = this.store.profiles.get(targetId);
    if (!targetProfile) throw this.notFound();
    return { accountId: targetId, username: targetProfile.username };
  }

  private requireRoleManagerAuthority(
    community: CommunityRecord,
    actorId: string,
  ): { owner: boolean; maxPosition: number; permissions: number } {
    const state = this.computeWorkspaceGrantState(community, actorId);
    if (!state.isAdmin && (state.baseBitset & MANAGE_ROLES) === 0) {
      throw this.forbidden();
    }
    return {
      owner: state.isOwner,
      maxPosition: state.maxPosition,
      permissions: state.isAdmin ? KNOWN_PERMISSIONS : state.baseBitset,
    };
  }

  private toRoleOverrideView(
    role: CommunityRoleRecord,
    ov: ChannelRoleOverrideRecord | CategoryRoleOverrideRecord,
  ): RoleOverrideView {
    return {
      role_id: role.id,
      role_name: role.name,
      is_default: role.is_default,
      allow: ov.allow_permissions,
      deny: ov.deny_permissions,
      allow_permissions: decodePermissions(ov.allow_permissions),
      deny_permissions: decodePermissions(ov.deny_permissions),
      updated_at: ov.updated_at,
    };
  }

  private toMemberOverrideView(
    ov: ChannelMemberOverrideRecord,
  ): MemberOverrideView | null {
    const account = this.store.accounts.get(ov.account_id);
    const profile = this.store.profiles.get(ov.account_id);
    if (!account || account.status !== "active" || !profile) return null;
    return {
      account_id: ov.account_id,
      username: profile.username,
      display_name: account.display_name,
      allow: ov.allow_permissions,
      deny: ov.deny_permissions,
      allow_permissions: decodePermissions(ov.allow_permissions),
      deny_permissions: decodePermissions(ov.deny_permissions),
      updated_at: ov.updated_at,
    };
  }

  public getCatalog(): PermissionCatalogEntry[] {
    return [...PERMISSION_CATALOG];
  }

  public evaluateWorkspacePermissions(
    actorId: string,
    slug: string,
    targetUsername: string | null = null,
  ): WorkspacePermissionEvaluationView {
    const community = this.activeCommunityBySlug(slug);
    this.requireMember(community.id, actorId);
    const subject = this.resolveTargetMember(
      community,
      actorId,
      targetUsername,
      true,
    );
    const state = this.computeWorkspaceGrantState(community, subject.accountId);

    return {
      community_id: community.id,
      community_slug: community.slug,
      account_id: subject.accountId,
      username: subject.username,
      membership_role: state.membershipRole,
      is_owner: state.isOwner,
      is_administrator: state.isAdmin,
      legacy_admin_applied: state.legacyAdmin,
      highest_role_position: state.maxPosition,
      roles: state.assignedRoles.map(toRoleView),
      effective_bitset: state.effectiveBitset,
      effective_permissions: decodePermissions(state.effectiveBitset),
      flags: permissionsToFlagMap(state.effectiveBitset),
    };
  }

  public evaluateChannelPermissions(
    actorId: string,
    slug: string,
    channelId: string,
    targetUsername: string | null = null,
  ): ChannelPermissionEvaluationView {
    const community = this.activeCommunityBySlug(slug);
    this.requireMember(community.id, actorId);

    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }

    const actorState = this.computeWorkspaceGrantState(community, actorId);
    if (
      !actorState.isAdmin &&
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

    const subject = this.resolveTargetMember(
      community,
      actorId,
      targetUsername,
      true,
    );
    const state = this.computeWorkspaceGrantState(community, subject.accountId);

    let catAllow = 0;
    let catDeny = 0;
    let chAllow = 0;
    let chDeny = 0;
    const appliedCat: RoleOverrideView[] = [];
    const appliedCh: RoleOverrideView[] = [];

    for (const role of state.assignedRoles) {
      if (channel.category_id !== null) {
        const catOv = this.store.categoryOverrides.get(
          this.store.categoryOverrideKey(channel.category_id, role.id),
        );
        if (catOv) {
          catAllow |= catOv.allow_permissions;
          catDeny |= catOv.deny_permissions;
          appliedCat.push(this.toRoleOverrideView(role, catOv));
        }
      }
      const chOv = this.store.channelOverrides.get(
        this.store.overrideKey(channel.id, role.id),
      );
      if (chOv) {
        chAllow |= chOv.allow_permissions;
        chDeny |= chOv.deny_permissions;
        appliedCh.push(this.toRoleOverrideView(role, chOv));
      }
    }

    const baseChannelSlice = state.baseBitset & CHANNEL_OVERRIDE_PERMISSIONS;
    const baseWorkspaceSlice = state.baseBitset & ~CHANNEL_OVERRIDE_PERMISSIONS;

    const afterCategoryChannel = applyPermissionOverrides(
      baseChannelSlice,
      catAllow,
      catDeny,
    );
    const afterChannelRolesChannel = applyPermissionOverrides(
      afterCategoryChannel,
      chAllow,
      chDeny,
    );

    const memberOv = this.store.channelMemberOverrides.get(
      this.store.channelMemberOverrideKey(channel.id, subject.accountId),
    );
    const memberAllow = memberOv ? memberOv.allow_permissions : 0;
    const memberDeny = memberOv ? memberOv.deny_permissions : 0;
    const afterMemberChannel = memberOv
      ? applyPermissionOverrides(
          afterChannelRolesChannel,
          memberAllow,
          memberDeny,
        )
      : afterChannelRolesChannel;

    let finalEffective: number;
    let bypassReason: "owner" | "administrator" | "manage_channels_view" | null =
      null;

    if (state.isOwner) {
      finalEffective = KNOWN_PERMISSIONS;
      bypassReason = "owner";
    } else if ((state.baseBitset & ADMINISTRATOR) !== 0) {
      finalEffective = KNOWN_PERMISSIONS;
      bypassReason = "administrator";
    } else {
      finalEffective = baseWorkspaceSlice | afterMemberChannel;
      if ((state.baseBitset & MANAGE_CHANNELS) !== 0) {
        if ((finalEffective & VIEW_CHANNEL) === 0) {
          bypassReason = "manage_channels_view";
        }
        finalEffective |= VIEW_CHANNEL;
      }
    }

    return {
      community_id: community.id,
      community_slug: community.slug,
      channel_id: channel.id,
      channel_name: channel.name,
      category_id: channel.category_id,
      account_id: subject.accountId,
      username: subject.username,
      is_owner: state.isOwner,
      is_administrator: state.isAdmin,
      bypass_reason: bypassReason,
      workspace_base_bitset: state.baseBitset,
      workspace_base_permissions: decodePermissions(state.baseBitset),
      category_allow_bitset: catAllow,
      category_deny_bitset: catDeny,
      after_category_bitset: baseWorkspaceSlice | afterCategoryChannel,
      channel_allow_bitset: chAllow,
      channel_deny_bitset: chDeny,
      after_channel_roles_bitset: baseWorkspaceSlice | afterChannelRolesChannel,
      member_allow_bitset: memberAllow,
      member_deny_bitset: memberDeny,
      effective_bitset: finalEffective,
      effective_permissions: decodePermissions(finalEffective),
      flags: permissionsToFlagMap(finalEffective),
      applied_category_role_overrides: appliedCat,
      applied_channel_role_overrides: appliedCh,
      applied_member_override: memberOv
        ? this.toMemberOverrideView(memberOv)
        : null,
    };
  }

  public checkPermissions(
    actorId: string,
    slug: string,
    input: {
      permissions: unknown;
      channelId?: string | null;
      username?: string | null;
    },
  ): PermissionCheckResultView {
    const requested = parsePermissionKeys(input.permissions);
    if (input.channelId) {
      const ev = this.evaluateChannelPermissions(
        actorId,
        slug,
        input.channelId,
        input.username ?? null,
      );
      const missing = requested.filter((k) => !ev.flags[k]);
      return {
        community_slug: ev.community_slug,
        channel_id: ev.channel_id,
        subject_username: ev.username,
        allowed: missing.length === 0,
        requested_permissions: requested,
        missing_permissions: missing,
        effective_bitset: ev.effective_bitset,
        effective_permissions: ev.effective_permissions,
      };
    }

    const ev = this.evaluateWorkspacePermissions(
      actorId,
      slug,
      input.username ?? null,
    );
    const missing = requested.filter((k) => !ev.flags[k]);
    return {
      community_slug: ev.community_slug,
      channel_id: null,
      subject_username: ev.username,
      allowed: missing.length === 0,
      requested_permissions: requested,
      missing_permissions: missing,
      effective_bitset: ev.effective_bitset,
      effective_permissions: ev.effective_permissions,
    };
  }

  public updateDefaultRolePermissions(
    actorId: string,
    slug: string,
    permissions: number,
  ): { role: CommunityRoleView; community_id: string } {
    validatePermissions(permissions);
    if ((permissions & ADMINISTRATOR) !== 0) {
      throw this.forbidden();
    }
    const community = this.activeCommunityBySlug(slug);
    const authority = this.requireRoleManagerAuthority(community, actorId);
    if (
      !authority.owner &&
      (authority.maxPosition <= 0 || (permissions & ~authority.permissions) !== 0)
    ) {
      throw this.forbidden();
    }

    let defaultRole: CommunityRoleRecord | null = null;
    for (const role of this.store.roles.values()) {
      if (role.community_id === community.id && role.is_default) {
        defaultRole = role;
        break;
      }
    }
    if (!defaultRole) throw this.notFound();

    defaultRole.permissions = permissions;
    this.store.recordAudit({
      scope: "channel",
      action: "role.default.updated",
      actor_id: actorId,
      target_id: defaultRole.id,
      community_id: community.id,
      channel_id: null,
      metadata: { role_id: defaultRole.id, permissions },
    });
    return { role: toRoleView(defaultRole), community_id: community.id };
  }

  public reorderRoles(
    actorId: string,
    slug: string,
    entries: Array<{ role_id: string; position: number }>,
  ): { community_id: string; roles: CommunityRoleView[] } {
    if (entries.length === 0 || entries.length > 50) {
      throw DriftApiError.invalidRequest(
        "roles reorder payload must include 1 to 50 role entries",
      );
    }

    const community = this.activeCommunityBySlug(slug);
    const authority = this.requireRoleManagerAuthority(community, actorId);

    const seenIds = new Set<string>();
    const seenPositions = new Set<number>();
    const resolved: Array<{ role: CommunityRoleRecord; position: number }> = [];

    for (const item of entries) {
      if (!Number.isInteger(item.position) || item.position < 1) {
        throw DriftApiError.invalidRequest(
          "custom role positions must be integers >= 1",
        );
      }
      if (seenIds.has(item.role_id)) {
        throw DriftApiError.invalidRequest(
          "duplicate role_id in reorder payload",
        );
      }
      if (seenPositions.has(item.position)) {
        throw DriftApiError.invalidRequest(
          "duplicate position in reorder payload",
        );
      }
      seenIds.add(item.role_id);
      seenPositions.add(item.position);

      const role = this.store.roles.get(item.role_id);
      if (!role || role.community_id !== community.id || role.is_default) {
        throw this.notFound();
      }
      if (
        !authority.owner &&
        (role.position >= authority.maxPosition ||
          item.position >= authority.maxPosition ||
          (role.permissions & ~authority.permissions) !== 0 ||
          (role.permissions & ADMINISTRATOR) !== 0)
      ) {
        throw this.forbidden();
      }
      resolved.push({ role, position: item.position });
    }

    for (const item of resolved) {
      item.role.position = item.position;
    }

    this.store.recordAudit({
      scope: "channel",
      action: "role.reordered",
      actor_id: actorId,
      target_id: community.id,
      community_id: community.id,
      channel_id: null,
      metadata: {
        order: resolved.map((r) => ({
          role_id: r.role.id,
          position: r.position,
        })),
      },
    });

    const roles: CommunityRoleView[] = [];
    for (const role of this.store.roles.values()) {
      if (role.community_id === community.id) roles.push(toRoleView(role));
    }
    roles.sort((a, b) => {
      if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
      if (b.position !== a.position) return b.position - a.position;
      return a.id.localeCompare(b.id);
    });
    return { community_id: community.id, roles };
  }

  public listRoleMembers(
    actorId: string,
    slug: string,
    roleId: string,
  ): RoleMemberView[] {
    const community = this.activeCommunityBySlug(slug);
    this.requireMember(community.id, actorId);

    const role = this.store.roles.get(roleId);
    if (!role || role.community_id !== community.id) {
      throw this.notFound();
    }

    const list: RoleMemberView[] = [];
    for (const cm of this.store.communityMembers.values()) {
      if (cm.community_id !== community.id) continue;
      let assignedAt = cm.joined_at;
      if (!role.is_default) {
        const mr = this.store.memberRoles.get(
          this.store.memberRoleKey(community.id, cm.account_id, role.id),
        );
        if (!mr) continue;
        assignedAt = mr.assigned_at;
      }
      const account = this.store.accounts.get(cm.account_id);
      const profile = this.store.profiles.get(cm.account_id);
      if (!account || account.status !== "active" || !profile) continue;
      list.push({
        account_id: account.id,
        username: profile.username,
        display_name: account.display_name,
        membership_role: cm.role,
        joined_at: cm.joined_at,
        assigned_at: assignedAt,
      });
    }

    list.sort((a, b) => {
      if (a.assigned_at !== b.assigned_at) {
        return a.assigned_at.localeCompare(b.assigned_at);
      }
      return a.account_id.localeCompare(b.account_id);
    });
    return list;
  }

  public listCategoryOverrides(
    actorId: string,
    slug: string,
    categoryId: string,
  ): CategoryOverridesListView {
    const community = this.activeCommunityBySlug(slug);
    const state = this.computeWorkspaceGrantState(community, actorId);
    if (
      !state.isAdmin &&
      (state.baseBitset & (MANAGE_ROLES | MANAGE_CHANNELS)) === 0
    ) {
      throw this.forbidden();
    }
    const category = this.store.categories.get(categoryId);
    if (!category || category.community_id !== community.id) {
      throw this.notFound();
    }

    const roleOverrides: RoleOverrideView[] = [];
    for (const ov of this.store.categoryOverrides.values()) {
      if (ov.category_id !== category.id) continue;
      const role = this.store.roles.get(ov.role_id);
      if (!role || role.community_id !== community.id) continue;
      roleOverrides.push(this.toRoleOverrideView(role, ov));
    }
    roleOverrides.sort((a, b) => a.role_id.localeCompare(b.role_id));

    return {
      community_id: community.id,
      category_id: category.id,
      role_overrides: roleOverrides,
    };
  }

  public setCategoryOverride(
    actorId: string,
    slug: string,
    categoryId: string,
    roleId: string,
    allow: number,
    deny: number,
  ): { community_id: string; override: RoleOverrideView } {
    validatePermissions(allow);
    validatePermissions(deny);
    if (((allow | deny) & ~CHANNEL_OVERRIDE_PERMISSIONS) !== 0) {
      throw DriftApiError.invalidRequest(
        "category overrides may only change channel-scoped permissions",
      );
    }
    if ((allow & deny) !== 0) {
      throw DriftApiError.invalidRequest(
        "a permission cannot be both allowed and denied",
      );
    }

    const community = this.activeCommunityBySlug(slug);
    const authority = this.requireRoleManagerAuthority(community, actorId);

    const category = this.store.categories.get(categoryId);
    const role = this.store.roles.get(roleId);
    if (
      !category ||
      category.community_id !== community.id ||
      !role ||
      role.community_id !== community.id
    ) {
      throw this.notFound();
    }
    if (role.is_default) {
      if (!authority.owner && authority.maxPosition <= 0) {
        throw this.forbidden();
      }
    } else if (
      !authority.owner &&
      (role.position >= authority.maxPosition ||
        (role.permissions & ~authority.permissions) !== 0 ||
        (role.permissions & ADMINISTRATOR) !== 0)
    ) {
      throw this.forbidden();
    }
    if (!authority.owner && (allow & ~authority.permissions) !== 0) {
      throw this.forbidden();
    }

    const record: CategoryRoleOverrideRecord = {
      category_id: category.id,
      role_id: role.id,
      allow_permissions: allow,
      deny_permissions: deny,
      updated_at: new Date().toISOString(),
    };
    this.store.categoryOverrides.set(
      this.store.categoryOverrideKey(category.id, role.id),
      record,
    );
    this.store.recordAudit({
      scope: "channel",
      action: "category.permissions.updated",
      actor_id: actorId,
      target_id: role.id,
      community_id: community.id,
      channel_id: null,
      metadata: { category_id: category.id, role_id: role.id, allow, deny },
    });
    return {
      community_id: community.id,
      override: this.toRoleOverrideView(role, record),
    };
  }

  public deleteCategoryOverride(
    actorId: string,
    slug: string,
    categoryId: string,
    roleId: string,
  ): { community_id: string } {
    const community = this.activeCommunityBySlug(slug);
    const authority = this.requireRoleManagerAuthority(community, actorId);

    const category = this.store.categories.get(categoryId);
    const role = this.store.roles.get(roleId);
    if (
      !category ||
      category.community_id !== community.id ||
      !role ||
      role.community_id !== community.id
    ) {
      throw this.notFound();
    }
    if (role.is_default) {
      if (!authority.owner && authority.maxPosition <= 0) {
        throw this.forbidden();
      }
    } else if (
      !authority.owner &&
      (role.position >= authority.maxPosition ||
        (role.permissions & ~authority.permissions) !== 0 ||
        (role.permissions & ADMINISTRATOR) !== 0)
    ) {
      throw this.forbidden();
    }

    if (
      !this.store.categoryOverrides.delete(
        this.store.categoryOverrideKey(category.id, role.id),
      )
    ) {
      throw this.notFound();
    }
    this.store.recordAudit({
      scope: "channel",
      action: "category.permissions.reset",
      actor_id: actorId,
      target_id: role.id,
      community_id: community.id,
      channel_id: null,
      metadata: { category_id: category.id, role_id: role.id },
    });
    return { community_id: community.id };
  }

  public listChannelOverrides(
    actorId: string,
    slug: string,
    channelId: string,
  ): ChannelOverridesListView {
    const community = this.activeCommunityBySlug(slug);
    const state = this.computeWorkspaceGrantState(community, actorId);
    if (
      !state.isAdmin &&
      (state.baseBitset & (MANAGE_ROLES | MANAGE_CHANNELS)) === 0
    ) {
      throw this.forbidden();
    }
    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }

    const roleOverrides: RoleOverrideView[] = [];
    for (const ov of this.store.channelOverrides.values()) {
      if (ov.channel_id !== channel.id) continue;
      const role = this.store.roles.get(ov.role_id);
      if (!role || role.community_id !== community.id) continue;
      roleOverrides.push(this.toRoleOverrideView(role, ov));
    }
    roleOverrides.sort((a, b) => a.role_id.localeCompare(b.role_id));

    const categoryRoleOverrides: RoleOverrideView[] = [];
    if (channel.category_id !== null) {
      for (const ov of this.store.categoryOverrides.values()) {
        if (ov.category_id !== channel.category_id) continue;
        const role = this.store.roles.get(ov.role_id);
        if (!role || role.community_id !== community.id) continue;
        categoryRoleOverrides.push(this.toRoleOverrideView(role, ov));
      }
      categoryRoleOverrides.sort((a, b) => a.role_id.localeCompare(b.role_id));
    }

    const memberOverrides: MemberOverrideView[] = [];
    for (const ov of this.store.channelMemberOverrides.values()) {
      if (ov.channel_id !== channel.id) continue;
      const view = this.toMemberOverrideView(ov);
      if (view) memberOverrides.push(view);
    }
    memberOverrides.sort((a, b) => a.username.localeCompare(b.username));

    return {
      community_id: community.id,
      channel_id: channel.id,
      category_id: channel.category_id,
      role_overrides: roleOverrides,
      category_role_overrides: categoryRoleOverrides,
      member_overrides: memberOverrides,
    };
  }

  public setChannelMemberOverride(
    actorId: string,
    slug: string,
    channelId: string,
    usernameInput: string,
    allow: number,
    deny: number,
  ): { community_id: string; override: MemberOverrideView } {
    validatePermissions(allow);
    validatePermissions(deny);
    if (((allow | deny) & ~CHANNEL_OVERRIDE_PERMISSIONS) !== 0) {
      throw DriftApiError.invalidRequest(
        "member channel overrides may only change channel-scoped permissions",
      );
    }
    if ((allow & deny) !== 0) {
      throw DriftApiError.invalidRequest(
        "a permission cannot be both allowed and denied",
      );
    }

    const community = this.activeCommunityBySlug(slug);
    const authority = this.requireRoleManagerAuthority(community, actorId);

    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }

    const normUsername = validateUsername(usernameInput);
    const targetId = this.store.accountIdByUsername.get(normUsername);
    const targetAccount = targetId ? this.store.accounts.get(targetId) : undefined;
    if (
      !targetId ||
      !targetAccount ||
      targetAccount.status !== "active" ||
      !this.store.communityMembers.has(
        this.store.memberKey(community.id, targetId),
      )
    ) {
      throw this.notFound();
    }
    if (targetId === community.owner_id) {
      throw this.conflict();
    }

    if (!authority.owner) {
      const targetState = this.computeWorkspaceGrantState(community, targetId);
      if (targetState.maxPosition >= authority.maxPosition) {
        throw this.forbidden();
      }
      if ((allow & ~authority.permissions) !== 0) {
        throw this.forbidden();
      }
    }

    const record: ChannelMemberOverrideRecord = {
      community_id: community.id,
      channel_id: channel.id,
      account_id: targetId,
      allow_permissions: allow,
      deny_permissions: deny,
      updated_at: new Date().toISOString(),
    };
    this.store.channelMemberOverrides.set(
      this.store.channelMemberOverrideKey(channel.id, targetId),
      record,
    );
    this.store.recordAudit({
      scope: "channel",
      action: "channel.member_permissions.updated",
      actor_id: actorId,
      target_id: targetId,
      community_id: community.id,
      channel_id: channel.id,
      metadata: { channel_id: channel.id, account_id: targetId, allow, deny },
    });
    const view = this.toMemberOverrideView(record);
    if (!view) throw this.notFound();
    return { community_id: community.id, override: view };
  }

  public deleteChannelMemberOverride(
    actorId: string,
    slug: string,
    channelId: string,
    usernameInput: string,
  ): { community_id: string; account_id: string } {
    const community = this.activeCommunityBySlug(slug);
    const authority = this.requireRoleManagerAuthority(community, actorId);

    const channel = this.store.channels.get(channelId);
    if (!channel || channel.community_id !== community.id) {
      throw this.notFound();
    }

    const normUsername = validateUsername(usernameInput);
    const targetId = this.store.accountIdByUsername.get(normUsername);
    const targetAccount = targetId ? this.store.accounts.get(targetId) : undefined;
    if (!targetId || !targetAccount || targetAccount.status !== "active") {
      throw this.notFound();
    }

    if (!authority.owner) {
      const targetState = this.computeWorkspaceGrantState(community, targetId);
      if (targetState.maxPosition >= authority.maxPosition) {
        throw this.forbidden();
      }
    }

    if (
      !this.store.channelMemberOverrides.delete(
        this.store.channelMemberOverrideKey(channel.id, targetId),
      )
    ) {
      throw this.notFound();
    }
    this.store.recordAudit({
      scope: "channel",
      action: "channel.member_permissions.reset",
      actor_id: actorId,
      target_id: targetId,
      community_id: community.id,
      channel_id: channel.id,
      metadata: { channel_id: channel.id, account_id: targetId },
    });
    return { community_id: community.id, account_id: targetId };
  }

  public getPermissionAuditLog(
    actorId: string,
    slug: string,
    options: { before?: string | null; limit?: number | null } = {},
  ): PermissionAuditPageView {
    const community = this.activeCommunityBySlug(slug);
    const state = this.computeWorkspaceGrantState(community, actorId);
    if (!state.isAdmin && (state.baseBitset & VIEW_AUDIT_LOG) === 0) {
      throw this.forbidden();
    }

    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw DriftApiError.invalidRequest(
        "audit log limit must be between 1 and 100",
      );
    }

    const matching: AuditEventRecord[] = [];
    for (let i = this.store.auditEvents.length - 1; i >= 0; i -= 1) {
      const ev = this.store.auditEvents[i];
      if (
        ev.community_id === community.id &&
        PERMISSION_AUDIT_ACTIONS.has(ev.action)
      ) {
        matching.push(ev);
      }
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
