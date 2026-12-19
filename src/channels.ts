import crypto from "node:crypto";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import {
  ChannelCategoryRecord,
  ChannelKind,
  ChannelRecord,
  CommunityRecord,
  CommunityRoleRecord,
  InMemoryStore,
} from "./store.js";

export const VIEW_CHANNEL = 1 << 0;
export const SEND_MESSAGES = 1 << 1;
export const MANAGE_MESSAGES = 1 << 2;
export const CONNECT = 1 << 3;
export const SPEAK = 1 << 4;
export const MANAGE_CHANNELS = 1 << 5;
export const MANAGE_ROLES = 1 << 6;
export const MANAGE_MEMBERS = 1 << 7;
export const MANAGE_COMMUNITY = 1 << 8;
export const INVITE_MEMBERS = 1 << 9;
export const VIEW_AUDIT_LOG = 1 << 10;
export const ADMINISTRATOR = 1 << 11;

export const CHANNEL_OVERRIDE_PERMISSIONS =
  VIEW_CHANNEL | SEND_MESSAGES | MANAGE_MESSAGES | CONNECT | SPEAK;

export const DEFAULT_MEMBER_PERMISSIONS =
  VIEW_CHANNEL | SEND_MESSAGES | CONNECT | SPEAK;

export const KNOWN_PERMISSIONS =
  VIEW_CHANNEL |
  SEND_MESSAGES |
  MANAGE_MESSAGES |
  CONNECT |
  SPEAK |
  MANAGE_CHANNELS |
  MANAGE_ROLES |
  MANAGE_MEMBERS |
  MANAGE_COMMUNITY |
  INVITE_MEMBERS |
  VIEW_AUDIT_LOG |
  ADMINISTRATOR;

export const LEGACY_ADMIN_PERMISSIONS =
  DEFAULT_MEMBER_PERMISSIONS |
  MANAGE_MESSAGES |
  MANAGE_CHANNELS |
  MANAGE_ROLES |
  MANAGE_MEMBERS |
  MANAGE_COMMUNITY |
  INVITE_MEMBERS |
  VIEW_AUDIT_LOG;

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

export interface CommunityRoleView {
  id: string;
  community_id: string;
  name: string;
  color: string | null;
  position: number;
  permissions: number;
  is_default: boolean;
  created_at: string;
}

interface RoleAuthority {
  owner: boolean;
  maxPosition: number;
  permissions: number;
}

export function validateChannelKind(value: string): ChannelKind {
  if (value === "text" || value === "announcement" || value === "voice") {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "channel kind must be text, announcement, or voice",
  );
}

function validateSlug(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length < 3 ||
    trimmed.length > 48 ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(trimmed)
  ) {
    throw DriftApiError.invalidRequest("workspace slug is invalid");
  }
  return trimmed;
}

function validateName(value: string): string {
  const trimmed = value.trim();
  const len = charCount(trimmed);
  if (len < 2 || len > 80 || hasControlChars(trimmed)) {
    throw DriftApiError.invalidRequest(
      "name must contain 2-80 visible characters",
    );
  }
  return trimmed;
}

function validateChannelName(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (
    trimmed.length < 2 ||
    trimmed.length > 64 ||
    !/^[a-z0-9]([a-z0-9_-]*[a-z0-9])?$/.test(trimmed)
  ) {
    throw DriftApiError.invalidRequest(
      "channel name must be 2-64 lowercase letters, digits, hyphens, or underscores",
    );
  }
  return trimmed;
}

function validateTopic(value: string): string {
  const trimmed = value.trim();
  if (charCount(trimmed) > 1024 || hasControlChars(trimmed)) {
    throw DriftApiError.invalidRequest(
      "topic must be at most 1024 visible characters",
    );
  }
  return trimmed;
}

function validateColor(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!/^#[0-9A-Fa-f]{6}$/.test(trimmed)) {
    throw DriftApiError.invalidRequest("role color must be #RRGGBB");
  }
  return trimmed.toUpperCase();
}

function validatePosition(value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw DriftApiError.invalidRequest("position cannot be negative");
  }
}

export function validatePermissions(value: number): void {
  if (!Number.isInteger(value) || value < 0 || (value & ~KNOWN_PERMISSIONS) !== 0) {
    throw DriftApiError.invalidRequest(
      "permission bitset contains unknown or negative bits",
    );
  }
}

export function applyPermissionOverrides(
  base: number,
  allow: number,
  deny: number,
): number {
  return (base & ~deny) | allow;
}

/**
 * Shared single-source-of-truth check returning the effective workspace-level
 * permission bitset for an active member inside an active community.
 */
export function evaluateWorkspacePermissionInStore(
  store: InMemoryStore,
  communityId: string,
  accountId: string,
): number {
  const community = store.communities.get(communityId);
  if (!community || community.status !== "active") return 0;
  const cm = store.communityMembers.get(
    store.memberKey(communityId, accountId),
  );
  if (!cm) return 0;
  if (community.owner_id === accountId) return KNOWN_PERMISSIONS;

  let base = 0;
  for (const role of store.roles.values()) {
    if (role.community_id !== communityId) continue;
    const assigned =
      role.is_default ||
      store.memberRoles.has(store.memberRoleKey(communityId, accountId, role.id));
    if (!assigned) continue;
    base |= role.permissions;
  }
  if (cm.role === "admin") {
    base |= LEGACY_ADMIN_PERMISSIONS;
  }
  if ((base & ADMINISTRATOR) !== 0) {
    return KNOWN_PERMISSIONS;
  }
  return base;
}

/**
 * Shared single-source-of-truth check for whether an account currently holds a
 * channel-scoped (or workspace-scoped) permission on an active channel inside an
 * active workspace. Used by HTTP, realtime, and voice orchestration.
 */
export function evaluateChannelPermissionInStore(
  store: InMemoryStore,
  communityId: string,
  channelId: string,
  accountId: string,
  permission: number,
): boolean {
  const community = store.communities.get(communityId);
  if (!community || community.status !== "active") return false;
  const channel = store.channels.get(channelId);
  if (!channel || channel.community_id !== communityId || channel.archived) {
    return false;
  }
  const cm = store.communityMembers.get(
    store.memberKey(communityId, accountId),
  );
  if (!cm) return false;
  if (community.owner_id === accountId) return true;

  let base = 0;
  let catAllow = 0;
  let catDeny = 0;
  let chAllow = 0;
  let chDeny = 0;
  for (const role of store.roles.values()) {
    if (role.community_id !== communityId) continue;
    const assigned =
      role.is_default ||
      store.memberRoles.has(store.memberRoleKey(communityId, accountId, role.id));
    if (!assigned) continue;
    base |= role.permissions;
    if (channel.category_id !== null) {
      const catOv = store.categoryOverrides.get(
        store.categoryOverrideKey(channel.category_id, role.id),
      );
      if (catOv) {
        catAllow |= catOv.allow_permissions;
        catDeny |= catOv.deny_permissions;
      }
    }
    const chOv = store.channelOverrides.get(
      store.overrideKey(channelId, role.id),
    );
    if (chOv) {
      chAllow |= chOv.allow_permissions;
      chDeny |= chOv.deny_permissions;
    }
  }
  if (cm.role === "admin") {
    base |= LEGACY_ADMIN_PERMISSIONS;
  }
  if ((base & ADMINISTRATOR) !== 0) {
    return true;
  }
  if (permission === VIEW_CHANNEL && (base & MANAGE_CHANNELS) !== 0) {
    return true;
  }
  if ((permission & ~CHANNEL_OVERRIDE_PERMISSIONS) !== 0) {
    return (base & permission) === permission;
  }
  const afterCategory = applyPermissionOverrides(base, catAllow, catDeny);
  const afterChannelRoles = applyPermissionOverrides(
    afterCategory,
    chAllow,
    chDeny,
  );
  const memberOv = store.channelMemberOverrides.get(
    store.channelMemberOverrideKey(channelId, accountId),
  );
  const effective = memberOv
    ? applyPermissionOverrides(
        afterChannelRoles,
        memberOv.allow_permissions,
        memberOv.deny_permissions,
      )
    : afterChannelRoles;
  return (effective & permission) === permission;
}

/**
 * Shared single-source-of-truth check for whether an account can currently view
 * an active channel in an active workspace (used by both HTTP and realtime gateway).
 */
export function canViewChannelInStore(
  store: InMemoryStore,
  communityId: string,
  channelId: string,
  accountId: string,
): boolean {
  return evaluateChannelPermissionInStore(
    store,
    communityId,
    channelId,
    accountId,
    VIEW_CHANNEL,
  );
}

function toCategoryView(record: ChannelCategoryRecord): ChannelCategoryView {
  return {
    id: record.id,
    community_id: record.community_id,
    name: record.name,
    position: record.position,
    created_at: record.created_at,
  };
}

export function toRoleView(record: CommunityRoleRecord): CommunityRoleView {
  return {
    id: record.id,
    community_id: record.community_id,
    name: record.name,
    color: record.color,
    position: record.position,
    permissions: record.permissions,
    is_default: record.is_default,
    created_at: record.created_at,
  };
}

export class ChannelService {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("channel resource was not found");
  }

  private forbidden(): DriftApiError {
    return DriftApiError.forbidden("channel operation is not permitted");
  }

  private conflict(): DriftApiError {
    return DriftApiError.conflict(
      "channel_conflict",
      "channel state conflicts with the requested operation",
    );
  }

  private communityBySlug(slugInput: string): CommunityRecord {
    const slug = validateSlug(slugInput);
    const id = this.store.communityIdBySlug.get(slug);
    if (!id) throw this.notFound();
    const community = this.store.communities.get(id);
    if (!community || community.status === "deleted") throw this.notFound();
    return community;
  }

  private requireActive(community: CommunityRecord): void {
    if (community.status !== "active") throw this.conflict();
  }

  private requireMember(communityId: string, accountId: string): void {
    if (
      !this.store.communityMembers.has(
        this.store.memberKey(communityId, accountId),
      )
    ) {
      throw this.notFound();
    }
  }

  private getMemberPermissionBits(
    communityId: string,
    accountId: string,
  ): { base: number; maxPosition: number; owner: boolean; member: boolean } {
    const community = this.store.communities.get(communityId);
    if (!community) throw this.notFound();
    const cm = this.store.communityMembers.get(
      this.store.memberKey(communityId, accountId),
    );
    let base = 0;
    let maxPosition = -1;
    for (const role of this.store.roles.values()) {
      if (role.community_id !== communityId) continue;
      const assigned =
        role.is_default ||
        this.store.memberRoles.has(
          this.store.memberRoleKey(communityId, accountId, role.id),
        );
      if (assigned) {
        base |= role.permissions;
        if (role.position > maxPosition) {
          maxPosition = role.position;
        }
      }
    }
    if (cm?.role === "admin") {
      base |= LEGACY_ADMIN_PERMISSIONS;
    }
    return {
      base,
      maxPosition,
      owner: community.owner_id === accountId,
      member: Boolean(cm),
    };
  }

  private hasChannelPermission(
    communityId: string,
    channelId: string,
    accountId: string,
    permission: number,
  ): boolean {
    return evaluateChannelPermissionInStore(
      this.store,
      communityId,
      channelId,
      accountId,
      permission,
    );
  }

  private requireWorkspacePermission(
    communityId: string,
    actorId: string,
    permission: number,
  ): void {
    const { base, owner, member } = this.getMemberPermissionBits(
      communityId,
      actorId,
    );
    if (owner) return;
    if (!member) throw this.notFound();
    if ((base & ADMINISTRATOR) !== 0 || (base & permission) === permission) {
      return;
    }
    throw this.forbidden();
  }

  private roleAuthority(communityId: string, actorId: string): RoleAuthority {
    const { base, maxPosition, owner } = this.getMemberPermissionBits(
      communityId,
      actorId,
    );
    const permissions = (base & ADMINISTRATOR) !== 0 ? KNOWN_PERMISSIONS : base;
    if (!owner && (permissions & MANAGE_ROLES) === 0) {
      throw this.forbidden();
    }
    return { owner, maxPosition, permissions };
  }

  private requireMemberHierarchy(
    communityId: string,
    actorId: string,
    targetId: string,
  ): void {
    const authority = this.roleAuthority(communityId, actorId);
    if (authority.owner) return;
    const cm = this.store.communityMembers.get(
      this.store.memberKey(communityId, targetId),
    );
    if (!cm) throw this.notFound();
    const { maxPosition } = this.getMemberPermissionBits(communityId, targetId);
    if (Math.max(maxPosition, 0) >= authority.maxPosition) {
      throw this.forbidden();
    }
  }

  private requireRoleAuthority(
    communityId: string,
    actorId: string,
    roleId: string,
  ): CommunityRoleRecord {
    const role = this.store.roles.get(roleId);
    if (!role || role.community_id !== communityId) throw this.notFound();
    const authority = this.roleAuthority(communityId, actorId);
    if (role.is_default) {
      if (!authority.owner && authority.maxPosition <= 0) {
        throw this.forbidden();
      }
      return role;
    }
    if (
      !authority.owner &&
      (role.position >= authority.maxPosition ||
        (role.permissions & ~authority.permissions) !== 0 ||
        (role.permissions & ADMINISTRATOR) !== 0)
    ) {
      throw this.forbidden();
    }
    return role;
  }

  private validateRoleGrant(
    communityId: string,
    actorId: string,
    position: number,
    permissions: number,
  ): void {
    const authority = this.roleAuthority(communityId, actorId);
    if (
      !authority.owner &&
      (position >= authority.maxPosition ||
        (permissions & ~authority.permissions) !== 0 ||
        (permissions & ADMINISTRATOR) !== 0)
    ) {
      throw this.forbidden();
    }
  }

  private buildChannelView(
    record: ChannelRecord,
    accountId: string,
    canView: boolean,
  ): ChannelView {
    const canSend =
      record.kind !== "voice" &&
      this.hasChannelPermission(
        record.community_id,
        record.id,
        accountId,
        SEND_MESSAGES,
      ) &&
      (record.kind !== "announcement" ||
        this.hasChannelPermission(
          record.community_id,
          record.id,
          accountId,
          MANAGE_MESSAGES,
        ));
    const canConnect =
      record.kind === "voice" &&
      this.hasChannelPermission(
        record.community_id,
        record.id,
        accountId,
        CONNECT,
      );
    const canSpeak =
      record.kind === "voice" &&
      this.hasChannelPermission(
        record.community_id,
        record.id,
        accountId,
        SPEAK,
      );

    return {
      id: record.id,
      community_id: record.community_id,
      category_id: record.category_id,
      name: record.name,
      topic: record.topic,
      kind: record.kind,
      position: record.position,
      slowmode_seconds: record.slowmode_seconds,
      archived: record.archived,
      can_view: canView,
      can_send: canSend,
      can_connect: canConnect,
      can_speak: canSpeak,
      created_at: record.created_at,
      updated_at: record.updated_at,
    };
  }

  public listChannels(
    accountId: string,
    slug: string,
  ): { categories: ChannelCategoryView[]; channels: ChannelView[] } {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireMember(community.id, accountId);

    const channelRecords: ChannelRecord[] = [];
    for (const ch of this.store.channels.values()) {
      if (ch.community_id === community.id && !ch.archived) {
        channelRecords.push(ch);
      }
    }
    channelRecords.sort((a, b) => {
      if (a.category_id === null && b.category_id !== null) return -1;
      if (a.category_id !== null && b.category_id === null) return 1;
      if (a.category_id !== b.category_id) {
        return (a.category_id ?? "").localeCompare(b.category_id ?? "");
      }
      if (a.position !== b.position) return a.position - b.position;
      return a.id.localeCompare(b.id);
    });

    const visibleChannels: ChannelView[] = [];
    const visibleCategoryIds = new Set<string>();
    for (const ch of channelRecords) {
      if (
        this.hasChannelPermission(community.id, ch.id, accountId, VIEW_CHANNEL)
      ) {
        visibleChannels.push(this.buildChannelView(ch, accountId, true));
        if (ch.category_id) visibleCategoryIds.add(ch.category_id);
      }
    }

    let canManageChannels = false;
    try {
      this.requireWorkspacePermission(community.id, accountId, MANAGE_CHANNELS);
      canManageChannels = true;
    } catch (err) {
      if (err instanceof DriftApiError && err.status === 403) {
        canManageChannels = false;
      } else {
        throw err;
      }
    }

    const categories: ChannelCategoryView[] = [];
    for (const cat of this.store.categories.values()) {
      if (cat.community_id !== community.id) continue;
      if (canManageChannels || visibleCategoryIds.has(cat.id)) {
        categories.push(toCategoryView(cat));
      }
    }
    categories.sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.id.localeCompare(b.id);
    });

    return { categories, channels: visibleChannels };
  }

  public getChannel(
    accountId: string,
    slug: string,
    channelId: string,
  ): ChannelView {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }
    this.requireMember(community.id, accountId);
    if (
      !this.hasChannelPermission(
        community.id,
        channel.id,
        accountId,
        VIEW_CHANNEL,
      )
    ) {
      throw this.notFound();
    }
    return this.buildChannelView(channel, accountId, true);
  }

  public createCategory(
    actorId: string,
    slug: string,
    nameInput: string,
    position: number,
  ): ChannelCategoryView {
    const name = validateName(nameInput);
    validatePosition(position);
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_CHANNELS);

    let count = 0;
    for (const cat of this.store.categories.values()) {
      if (cat.community_id !== community.id) continue;
      count += 1;
      if (cat.name.toLowerCase() === name.toLowerCase()) throw this.conflict();
    }
    if (count >= 100) throw this.conflict();

    const record: ChannelCategoryRecord = {
      id: crypto.randomUUID(),
      community_id: community.id,
      name,
      position,
      created_at: new Date().toISOString(),
    };
    this.store.categories.set(record.id, record);
    this.store.recordAudit({
      scope: "channel",
      action: "category.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: community.id,
      channel_id: null,
      metadata: { category_id: record.id, name: record.name },
    });
    return toCategoryView(record);
  }

  public updateCategory(
    actorId: string,
    slug: string,
    categoryId: string,
    nameInput: string,
    position: number,
  ): ChannelCategoryView {
    const name = validateName(nameInput);
    validatePosition(position);
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_CHANNELS);

    const cat = this.store.categories.get(categoryId);
    if (!cat || cat.community_id !== community.id) throw this.notFound();

    for (const other of this.store.categories.values()) {
      if (
        other.community_id === community.id &&
        other.id !== categoryId &&
        other.name.toLowerCase() === name.toLowerCase()
      ) {
        throw this.conflict();
      }
    }
    cat.name = name;
    cat.position = position;
    this.store.recordAudit({
      scope: "channel",
      action: "category.updated",
      actor_id: actorId,
      target_id: categoryId,
      community_id: community.id,
      channel_id: null,
      metadata: { category_id: categoryId },
    });
    return toCategoryView(cat);
  }

  public deleteCategory(
    actorId: string,
    slug: string,
    categoryId: string,
  ): void {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_CHANNELS);

    const cat = this.store.categories.get(categoryId);
    if (!cat || cat.community_id !== community.id) throw this.notFound();
    this.store.categories.delete(categoryId);
    for (const [k, ov] of this.store.categoryOverrides.entries()) {
      if (ov.category_id === categoryId) this.store.categoryOverrides.delete(k);
    }
    for (const ch of this.store.channels.values()) {
      if (ch.community_id === community.id && ch.category_id === categoryId) {
        ch.category_id = null;
      }
    }
    this.store.recordAudit({
      scope: "channel",
      action: "category.deleted",
      actor_id: actorId,
      target_id: categoryId,
      community_id: community.id,
      channel_id: null,
      metadata: { category_id: categoryId },
    });
  }

  public createChannel(
    actorId: string,
    slug: string,
    input: {
      name: string;
      topic: string;
      kind: ChannelKind;
      category_id: string | null;
      position: number;
    },
  ): ChannelView {
    const name = validateChannelName(input.name);
    const topic = validateTopic(input.topic);
    validatePosition(input.position);
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_CHANNELS);

    let activeCount = 0;
    for (const ch of this.store.channels.values()) {
      if (ch.community_id !== community.id || ch.archived) continue;
      activeCount += 1;
      if (ch.name.toLowerCase() === name.toLowerCase()) throw this.conflict();
    }
    if (activeCount >= 500) throw this.conflict();

    if (input.category_id !== null) {
      const cat = this.store.categories.get(input.category_id);
      if (!cat || cat.community_id !== community.id) {
        throw DriftApiError.invalidRequest(
          "category must belong to the same workspace",
        );
      }
    }

    const now = new Date().toISOString();
    const record: ChannelRecord = {
      id: crypto.randomUUID(),
      community_id: community.id,
      category_id: input.category_id,
      name,
      topic,
      kind: input.kind,
      position: input.position,
      slowmode_seconds: 0,
      archived: false,
      created_at: now,
      updated_at: now,
    };
    this.store.channels.set(record.id, record);
    this.store.recordAudit({
      scope: "channel",
      action: "channel.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: community.id,
      channel_id: record.id,
      metadata: { channel_id: record.id, kind: record.kind },
    });
    return this.buildChannelView(record, actorId, true);
  }

  public updateChannel(
    actorId: string,
    slug: string,
    channelId: string,
    input: {
      name: string;
      topic: string;
      category_id: string | null;
      position: number;
    },
  ): ChannelView {
    const name = validateChannelName(input.name);
    const topic = validateTopic(input.topic);
    validatePosition(input.position);
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_CHANNELS);

    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }
    if (input.category_id !== null) {
      const cat = this.store.categories.get(input.category_id);
      if (!cat || cat.community_id !== community.id) {
        throw DriftApiError.invalidRequest(
          "category must belong to the same workspace",
        );
      }
    }
    for (const other of this.store.channels.values()) {
      if (
        other.community_id === community.id &&
        !other.archived &&
        other.id !== channelId &&
        other.name.toLowerCase() === name.toLowerCase()
      ) {
        throw this.conflict();
      }
    }
    channel.name = name;
    channel.topic = topic;
    channel.category_id = input.category_id;
    channel.position = input.position;
    channel.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "channel",
      action: "channel.updated",
      actor_id: actorId,
      target_id: channelId,
      community_id: community.id,
      channel_id: channelId,
      metadata: { channel_id: channelId },
    });
    return {
      id: channel.id,
      community_id: channel.community_id,
      category_id: channel.category_id,
      name: channel.name,
      topic: channel.topic,
      kind: channel.kind,
      position: channel.position,
      archived: channel.archived,
      slowmode_seconds: channel.slowmode_seconds,
      can_view: false,
      can_send: false,
      can_connect: false,
      can_speak: false,
      created_at: channel.created_at,
      updated_at: channel.updated_at,
    };
  }

  public archiveChannel(
    actorId: string,
    slug: string,
    channelId: string,
  ): void {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_CHANNELS);

    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }
    channel.archived = true;
    channel.updated_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "channel",
      action: "channel.archived",
      actor_id: actorId,
      target_id: channelId,
      community_id: community.id,
      channel_id: channelId,
      metadata: { channel_id: channelId },
    });
  }

  public restoreChannel(
    actorId: string,
    slug: string,
    channelId: string,
  ): void {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_CHANNELS);

    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      !channel.archived
    ) {
      throw this.notFound();
    }
    for (const other of this.store.channels.values()) {
      if (
        other.community_id === community.id &&
        !other.archived &&
        other.name.toLowerCase() === channel.name.toLowerCase()
      ) {
        throw this.conflict();
      }
    }
    channel.archived = false;
    channel.updated_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "channel",
      action: "channel.restored",
      actor_id: actorId,
      target_id: channelId,
      community_id: community.id,
      channel_id: channelId,
      metadata: { channel_id: channelId },
    });
  }

  public listRoles(accountId: string, slug: string): CommunityRoleView[] {
    const community = this.communityBySlug(slug);
    this.requireMember(community.id, accountId);

    const list: CommunityRoleView[] = [];
    for (const role of this.store.roles.values()) {
      if (role.community_id === community.id) list.push(toRoleView(role));
    }
    list.sort((a, b) => {
      if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
      if (b.position !== a.position) return b.position - a.position;
      return a.id.localeCompare(b.id);
    });
    return list;
  }

  public memberRoles(
    accountId: string,
    slug: string,
    username: string,
  ): CommunityRoleView[] {
    const community = this.communityBySlug(slug);
    this.requireMember(community.id, accountId);

    const targetId = this.store.accountIdByUsername.get(username.toLowerCase());
    const targetAccount = targetId
      ? this.store.accounts.get(targetId)
      : undefined;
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

    const list: CommunityRoleView[] = [];
    for (const mr of this.store.memberRoles.values()) {
      if (mr.community_id === community.id && mr.account_id === targetId) {
        const role = this.store.roles.get(mr.role_id);
        if (role && role.community_id === community.id) {
          list.push(toRoleView(role));
        }
      }
    }
    list.sort((a, b) => {
      if (b.position !== a.position) return b.position - a.position;
      return a.id.localeCompare(b.id);
    });
    return list;
  }

  public createRole(
    actorId: string,
    slug: string,
    nameInput: string,
    colorInput: string | null,
    position: number,
    permissions: number,
  ): CommunityRoleView {
    const name = validateName(nameInput);
    const color = validateColor(colorInput);
    validatePosition(position);
    validatePermissions(permissions);

    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_ROLES);

    let count = 0;
    for (const r of this.store.roles.values()) {
      if (r.community_id !== community.id) continue;
      count += 1;
      if (r.name.toLowerCase() === name.toLowerCase()) throw this.conflict();
    }
    if (count >= 50) throw this.conflict();

    this.validateRoleGrant(community.id, actorId, position, permissions);

    const record: CommunityRoleRecord = {
      id: crypto.randomUUID(),
      community_id: community.id,
      name,
      color,
      position,
      permissions,
      is_default: false,
      created_at: new Date().toISOString(),
    };
    this.store.roles.set(record.id, record);
    this.store.recordAudit({
      scope: "channel",
      action: "role.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: community.id,
      channel_id: null,
      metadata: { role_id: record.id, permissions },
    });
    return toRoleView(record);
  }

  public updateRole(
    actorId: string,
    slug: string,
    roleId: string,
    input: {
      name: string;
      color: string | null;
      position: number;
      permissions: number;
    },
  ): CommunityRoleView {
    const name = validateName(input.name);
    const color = validateColor(input.color);
    validatePosition(input.position);
    validatePermissions(input.permissions);

    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_ROLES);
    this.validateRoleGrant(
      community.id,
      actorId,
      input.position,
      input.permissions,
    );
    const role = this.requireRoleAuthority(community.id, actorId, roleId);
    if (role.is_default) throw this.notFound();

    for (const other of this.store.roles.values()) {
      if (
        other.community_id === community.id &&
        other.id !== roleId &&
        other.name.toLowerCase() === name.toLowerCase()
      ) {
        throw this.conflict();
      }
    }
    role.name = name;
    role.color = color;
    role.position = input.position;
    role.permissions = input.permissions;

    this.store.recordAudit({
      scope: "channel",
      action: "role.updated",
      actor_id: actorId,
      target_id: roleId,
      community_id: community.id,
      channel_id: null,
      metadata: { role_id: roleId, permissions: input.permissions },
    });
    return toRoleView(role);
  }

  public deleteRole(actorId: string, slug: string, roleId: string): void {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_ROLES);
    const role = this.requireRoleAuthority(community.id, actorId, roleId);
    if (role.is_default) throw this.notFound();

    this.store.roles.delete(roleId);
    for (const [k, mr] of this.store.memberRoles.entries()) {
      if (mr.role_id === roleId) this.store.memberRoles.delete(k);
    }
    for (const [k, ov] of this.store.channelOverrides.entries()) {
      if (ov.role_id === roleId) this.store.channelOverrides.delete(k);
    }
    for (const [k, ov] of this.store.categoryOverrides.entries()) {
      if (ov.role_id === roleId) this.store.categoryOverrides.delete(k);
    }
    this.store.recordAudit({
      scope: "channel",
      action: "role.deleted",
      actor_id: actorId,
      target_id: roleId,
      community_id: community.id,
      channel_id: null,
      metadata: { role_id: roleId },
    });
  }

  public assignRole(
    actorId: string,
    slug: string,
    username: string,
    roleId: string,
  ): void {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_ROLES);

    const targetId = this.store.accountIdByUsername.get(username.toLowerCase());
    const targetAccount = targetId
      ? this.store.accounts.get(targetId)
      : undefined;
    if (!targetId || !targetAccount || targetAccount.status !== "active") {
      throw this.notFound();
    }
    if (targetId === community.owner_id) throw this.conflict();

    this.requireMemberHierarchy(community.id, actorId, targetId);
    const role = this.store.roles.get(roleId);
    if (!role || role.community_id !== community.id) throw this.notFound();
    if (role.is_default) {
      throw DriftApiError.invalidRequest(
        "the @everyone role is implicit and cannot be assigned",
      );
    }
    this.requireRoleAuthority(community.id, actorId, roleId);

    const authority = this.roleAuthority(community.id, actorId);
    if (
      !authority.owner &&
      ((role.permissions & ~authority.permissions) !== 0 ||
        (role.permissions & ADMINISTRATOR) !== 0)
    ) {
      throw this.forbidden();
    }

    if (
      !this.store.communityMembers.has(
        this.store.memberKey(community.id, targetId),
      )
    ) {
      throw this.notFound();
    }

    const key = this.store.memberRoleKey(community.id, targetId, roleId);
    if (this.store.memberRoles.has(key)) throw this.conflict();
    this.store.memberRoles.set(key, {
      community_id: community.id,
      account_id: targetId,
      role_id: roleId,
      assigned_at: new Date().toISOString(),
    });
    this.store.recordAudit({
      scope: "channel",
      action: "role.assigned",
      actor_id: actorId,
      target_id: targetId,
      community_id: community.id,
      channel_id: null,
      metadata: { role_id: roleId, account_id: targetId },
    });
  }

  public unassignRole(
    actorId: string,
    slug: string,
    username: string,
    roleId: string,
  ): void {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_ROLES);

    const targetId = this.store.accountIdByUsername.get(username.toLowerCase());
    const targetAccount = targetId
      ? this.store.accounts.get(targetId)
      : undefined;
    if (!targetId || !targetAccount || targetAccount.status !== "active") {
      throw this.notFound();
    }
    this.requireMemberHierarchy(community.id, actorId, targetId);
    this.requireRoleAuthority(community.id, actorId, roleId);

    const key = this.store.memberRoleKey(community.id, targetId, roleId);
    if (!this.store.memberRoles.delete(key)) throw this.notFound();
    this.store.recordAudit({
      scope: "channel",
      action: "role.unassigned",
      actor_id: actorId,
      target_id: targetId,
      community_id: community.id,
      channel_id: null,
      metadata: { role_id: roleId, account_id: targetId },
    });
  }

  public setChannelOverride(
    actorId: string,
    slug: string,
    channelId: string,
    roleId: string,
    allow: number,
    deny: number,
  ): void {
    validatePermissions(allow);
    validatePermissions(deny);
    if (((allow | deny) & ~CHANNEL_OVERRIDE_PERMISSIONS) !== 0) {
      throw DriftApiError.invalidRequest(
        "channel overrides may only change channel-scoped permissions",
      );
    }
    if ((allow & deny) !== 0) {
      throw DriftApiError.invalidRequest(
        "a permission cannot be both allowed and denied",
      );
    }

    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_ROLES);
    this.requireRoleAuthority(community.id, actorId, roleId);
    const authority = this.roleAuthority(community.id, actorId);
    if (!authority.owner && (allow & ~authority.permissions) !== 0) {
      throw this.forbidden();
    }

    const channel = this.store.channels.get(channelId);
    const role = this.store.roles.get(roleId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived ||
      !role ||
      role.community_id !== community.id
    ) {
      throw this.notFound();
    }

    this.store.channelOverrides.set(this.store.overrideKey(channelId, roleId), {
      channel_id: channelId,
      role_id: roleId,
      allow_permissions: allow,
      deny_permissions: deny,
      updated_at: new Date().toISOString(),
    });
    this.store.recordAudit({
      scope: "channel",
      action: "channel.permissions.updated",
      actor_id: actorId,
      target_id: roleId,
      community_id: community.id,
      channel_id: channelId,
      metadata: { channel_id: channelId, role_id: roleId, allow, deny },
    });
  }

  public deleteChannelOverride(
    actorId: string,
    slug: string,
    channelId: string,
    roleId: string,
  ): void {
    const community = this.communityBySlug(slug);
    this.requireActive(community);
    this.requireWorkspacePermission(community.id, actorId, MANAGE_ROLES);
    this.requireRoleAuthority(community.id, actorId, roleId);

    const channel = this.store.channels.get(channelId);
    if (!channel || channel.community_id !== community.id) {
      throw this.notFound();
    }
    if (
      !this.store.channelOverrides.delete(
        this.store.overrideKey(channelId, roleId),
      )
    ) {
      throw this.notFound();
    }
    this.store.recordAudit({
      scope: "channel",
      action: "channel.permissions.reset",
      actor_id: actorId,
      target_id: roleId,
      community_id: community.id,
      channel_id: channelId,
      metadata: { channel_id: channelId, role_id: roleId },
    });
  }
}
