import net from "node:net";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import {
  ContactRequestPolicy,
  InMemoryStore,
  ProfileVisibility,
  ThemePreference,
} from "./store.js";

export const PRESENCE_TTL_SECS = 90;

const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "api",
  "drift",
  "help",
  "moderator",
  "root",
  "security",
  "support",
  "system",
]);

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
  state: "online" | "idle" | "dnd" | "offline";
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

export function validateUsername(input: string): string {
  const value = input.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_]{2,31}$/.test(value)) {
    throw DriftApiError.invalidRequest(
      "username must be 3-32 lowercase letters, digits, or underscores and start with a letter or digit",
    );
  }
  if (RESERVED_USERNAMES.has(value)) {
    throw DriftApiError.invalidRequest("username is reserved");
  }
  return value;
}

function validateDisplayName(input: string): string {
  const value = input.trim();
  const len = charCount(value);
  if (len < 1 || len > 80 || hasControlChars(value)) {
    throw DriftApiError.invalidRequest(
      "display name must contain 1-80 visible characters",
    );
  }
  return value;
}

function validateBio(input: string): string {
  if (charCount(input) > 280 || hasControlChars(input, true)) {
    throw DriftApiError.invalidRequest(
      "bio must be at most 280 characters without control characters",
    );
  }
  return input.trim();
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = ip.split(".").map((part) => Number.parseInt(part, 10));
  if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (ip === "255.255.255.255") return true;
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (
    normalized.startsWith("fe8") ||
    normalized.startsWith("fe9") ||
    normalized.startsWith("fea") ||
    normalized.startsWith("feb")
  ) {
    return true;
  }
  if (normalized.startsWith("ff")) return true;
  return false;
}

function validateAvatarUrl(input: string): string {
  const value = input.trim();
  if (Buffer.byteLength(value, "utf8") > 2048) {
    throw DriftApiError.invalidRequest("avatar URL must be at most 2048 bytes");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw DriftApiError.invalidRequest(
      "avatar URL must be an absolute HTTPS URL",
    );
  }
  if (
    parsed.protocol !== "https:" ||
    !parsed.hostname ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.hash !== ""
  ) {
    throw DriftApiError.invalidRequest(
      "avatar URL must use HTTPS without credentials or fragments",
    );
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    throw DriftApiError.invalidRequest("avatar URL host is not permitted");
  }
  const ipVersion = net.isIP(hostname);
  if (
    (ipVersion === 4 && isPrivateOrReservedIpv4(hostname)) ||
    (ipVersion === 6 && isPrivateOrReservedIpv6(hostname))
  ) {
    throw DriftApiError.invalidRequest(
      "avatar URL host is not publicly routable",
    );
  }
  return parsed.toString();
}

function validateLocale(input: string): string {
  const value = input.trim();
  if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(value)) {
    throw DriftApiError.invalidRequest(
      "locale must be a language tag such as en or en-US",
    );
  }
  return value;
}

function validateActivity(input: string): string {
  const value = input.trim();
  if (charCount(value) > 128 || hasControlChars(value)) {
    throw DriftApiError.invalidRequest(
      "activity must be at most 128 visible characters",
    );
  }
  return value;
}

export function validateProfileVisibility(value: string): ProfileVisibility {
  if (value === "public" || value === "friends" || value === "private") {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "profile_visibility must be public, friends, or private",
  );
}

export function validateContactRequestPolicy(
  value: string,
): ContactRequestPolicy {
  if (value === "everyone" || value === "none") {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "contact_request_policy must be everyone or none",
  );
}

/**
 * Computes what presence projection viewerId is allowed to see for targetId.
 * Returns null if the viewer cannot observe the target at all (blocked or hidden).
 */
export function filterPresenceForViewer(
  store: InMemoryStore,
  viewerId: string,
  targetId: string,
  presence: PresenceView,
): PresenceView | null {
  if (store.isBlockedEitherWay(viewerId, targetId)) {
    return null;
  }
  const targetAccount = store.accounts.get(targetId);
  if (!targetAccount || targetAccount.status !== "active") {
    return null;
  }
  const isSelf = viewerId === targetId;
  const privacy = store.privacy.get(targetId);
  const visibility = privacy?.profile_visibility ?? "private";
  const isFriend = store.isFriend(viewerId, targetId);
  const visible =
    isSelf ||
    visibility === "public" ||
    (visibility === "friends" && isFriend);
  if (!visible) return null;

  if (!isSelf && !privacy?.show_online_status) {
    return { state: "offline", activity: null, expires_at: null };
  }
  return {
    state: presence.state,
    activity: isSelf || privacy?.show_activity_status ? presence.activity : null,
    expires_at: presence.expires_at,
  };
}

export class ProfileService {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("user or relationship was not found");
  }

  private conflict(): DriftApiError {
    return DriftApiError.conflict(
      "relationship_conflict",
      "the requested relationship operation is not permitted",
    );
  }

  private accountIdForUsername(usernameInput: string): string {
    const username = validateUsername(usernameInput);
    const id = this.store.accountIdByUsername.get(username);
    if (!id) throw this.notFound();
    const account = this.store.accounts.get(id);
    if (!account || account.status !== "active") throw this.notFound();
    return id;
  }

  private buildProfileView(accountId: string): UserProfileView {
    const account = this.store.accounts.get(accountId);
    const profile = this.store.profiles.get(accountId);
    if (!account || account.status !== "active" || !profile) {
      throw this.notFound();
    }
    return {
      account_id: profile.account_id,
      username: profile.username,
      display_name: account.display_name,
      bio: profile.bio,
      avatar_url: profile.avatar_url,
      created_at: profile.created_at,
      updated_at: profile.updated_at,
    };
  }

  public myProfile(accountId: string): UserProfileView {
    return this.buildProfileView(accountId);
  }

  public updateProfile(
    accountId: string,
    usernameInput: string,
    displayNameInput: string,
    bioInput: string,
    avatarUrlInput: string | null,
  ): UserProfileView {
    const username = validateUsername(usernameInput);
    const displayName = validateDisplayName(displayNameInput);
    const bio = validateBio(bioInput);
    const avatarUrl =
      avatarUrlInput !== null ? validateAvatarUrl(avatarUrlInput) : null;

    const account = this.store.accounts.get(accountId);
    const profile = this.store.profiles.get(accountId);
    if (!account || account.status !== "active" || !profile) {
      throw this.notFound();
    }

    const existingOwner = this.store.accountIdByUsername.get(username);
    if (existingOwner && existingOwner !== accountId) {
      throw DriftApiError.conflict(
        "username_unavailable",
        "username is unavailable",
      );
    }

    const now = new Date().toISOString();
    if (profile.username !== username) {
      this.store.accountIdByUsername.delete(profile.username);
      this.store.accountIdByUsername.set(username, accountId);
      profile.username = username;
    }
    profile.bio = bio;
    profile.avatar_url = avatarUrl;
    profile.updated_at = now;
    account.display_name = displayName;
    account.updated_at = now;

    this.store.recordAudit({
      scope: "user",
      action: "user.profile.updated",
      actor_id: accountId,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });

    return this.buildProfileView(accountId);
  }

  public publicProfile(
    viewerId: string,
    usernameInput: string,
  ): UserProfileView {
    const targetId = this.accountIdForUsername(usernameInput);
    if (this.store.isBlockedEitherWay(viewerId, targetId)) {
      throw this.notFound();
    }
    const privacy = this.store.privacy.get(targetId);
    const visibility = privacy?.profile_visibility ?? "private";
    const isSelf = targetId === viewerId;
    const isFriend = this.store.isFriend(viewerId, targetId);
    if (
      (!isSelf && visibility === "private") ||
      (!isSelf && visibility === "friends" && !isFriend)
    ) {
      throw this.notFound();
    }
    return this.buildProfileView(targetId);
  }

  public getPrivacy(accountId: string): PrivacySettingsView {
    const record = this.store.privacy.get(accountId);
    if (!record) throw this.notFound();
    return {
      profile_visibility: record.profile_visibility,
      contact_request_policy: record.contact_request_policy,
      show_online_status: record.show_online_status,
      show_activity_status: record.show_activity_status,
    };
  }

  public updatePrivacy(
    accountId: string,
    settings: PrivacySettingsView,
  ): PrivacySettingsView {
    const record = this.store.privacy.get(accountId);
    if (!record) throw this.notFound();
    record.profile_visibility = settings.profile_visibility;
    record.contact_request_policy = settings.contact_request_policy;
    record.show_online_status = settings.show_online_status;
    record.show_activity_status = settings.show_activity_status;
    record.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "user",
      action: "user.privacy.updated",
      actor_id: accountId,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });
    return settings;
  }

  public getPreferences(accountId: string): UserPreferencesView {
    const record = this.store.preferences.get(accountId);
    if (!record) throw this.notFound();
    return {
      locale: record.locale,
      theme: record.theme,
      reduce_motion: record.reduce_motion,
      compact_mode: record.compact_mode,
    };
  }

  public updatePreferences(
    accountId: string,
    input: {
      locale: string;
      theme: string;
      reduce_motion: boolean;
      compact_mode: boolean;
    },
  ): UserPreferencesView {
    const locale = validateLocale(input.locale);
    if (
      input.theme !== "system" &&
      input.theme !== "light" &&
      input.theme !== "dark"
    ) {
      throw DriftApiError.invalidRequest(
        "theme must be system, light, or dark",
      );
    }
    const record = this.store.preferences.get(accountId);
    if (!record) throw this.notFound();

    record.locale = locale;
    record.theme = input.theme;
    record.reduce_motion = input.reduce_motion;
    record.compact_mode = input.compact_mode;
    record.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "user",
      action: "user.preferences.updated",
      actor_id: accountId,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });

    return {
      locale,
      theme: input.theme,
      reduce_motion: input.reduce_motion,
      compact_mode: input.compact_mode,
    };
  }

  public sendRequest(accountId: string, targetUsername: string): void {
    const targetId = this.accountIdForUsername(targetUsername);
    if (targetId === accountId) throw this.conflict();
    if (this.store.isBlockedEitherWay(accountId, targetId)) {
      throw this.notFound();
    }

    const outKey = this.store.relationshipKey(accountId, targetId);
    const inKey = this.store.relationshipKey(targetId, accountId);
    const outgoing = this.store.relationships.get(outKey);
    const incoming = this.store.relationships.get(inKey);

    if (outgoing?.status === "accepted" || incoming?.status === "accepted") {
      throw this.conflict();
    }

    const now = new Date().toISOString();
    if (incoming) {
      if (incoming.status === "pending") {
        incoming.status = "accepted";
        incoming.updated_at = now;
        this.store.recordAudit({
          scope: "user",
          action: "relationship.accepted",
          actor_id: accountId,
          target_id: targetId,
          community_id: null,
          channel_id: null,
          metadata: { mutual_request: true },
        });
        return;
      }
      throw this.conflict();
    }

    const targetPrivacy = this.store.privacy.get(targetId);
    if (!targetPrivacy) throw this.notFound();
    if (targetPrivacy.contact_request_policy === "none") {
      throw this.conflict();
    }

    if (outgoing) {
      if (outgoing.status === "pending") throw this.conflict();
      outgoing.status = "pending";
      outgoing.created_at = now;
      outgoing.updated_at = now;
    } else {
      this.store.relationships.set(outKey, {
        requester_id: accountId,
        recipient_id: targetId,
        status: "pending",
        created_at: now,
        updated_at: now,
      });
    }

    this.store.recordAudit({
      scope: "user",
      action: "relationship.requested",
      actor_id: accountId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });
  }

  public respondRequest(
    accountId: string,
    requesterUsername: string,
    accept: boolean,
  ): void {
    const requesterId = this.accountIdForUsername(requesterUsername);
    if (this.store.isBlockedEitherWay(accountId, requesterId)) {
      throw this.notFound();
    }
    const rel = this.store.relationships.get(
      this.store.relationshipKey(requesterId, accountId),
    );
    if (!rel || rel.status !== "pending") {
      throw this.notFound();
    }
    rel.status = accept ? "accepted" : "declined";
    rel.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "user",
      action: accept ? "relationship.accepted" : "relationship.declined",
      actor_id: accountId,
      target_id: requesterId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });
  }

  public cancelRequest(accountId: string, targetUsername: string): void {
    const targetId = this.accountIdForUsername(targetUsername);
    const key = this.store.relationshipKey(accountId, targetId);
    const rel = this.store.relationships.get(key);
    if (!rel || rel.status !== "pending") throw this.notFound();
    this.store.relationships.delete(key);

    this.store.recordAudit({
      scope: "user",
      action: "relationship.removed",
      actor_id: accountId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: { reason: "request_cancelled" },
    });
  }

  public removeFriend(accountId: string, targetUsername: string): void {
    const targetId = this.accountIdForUsername(targetUsername);
    const k1 = this.store.relationshipKey(accountId, targetId);
    const k2 = this.store.relationshipKey(targetId, accountId);
    let removed = false;
    const r1 = this.store.relationships.get(k1);
    if (r1?.status === "accepted") {
      this.store.relationships.delete(k1);
      removed = true;
    }
    const r2 = this.store.relationships.get(k2);
    if (r2?.status === "accepted") {
      this.store.relationships.delete(k2);
      removed = true;
    }
    if (!removed) throw this.notFound();

    this.store.recordAudit({
      scope: "user",
      action: "relationship.removed",
      actor_id: accountId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: { reason: "friend_removed" },
    });
  }

  public blockUser(accountId: string, targetUsername: string): void {
    const targetId = this.accountIdForUsername(targetUsername);
    if (targetId === accountId) throw this.conflict();
    const key = this.store.blockKey(accountId, targetId);
    if (!this.store.blocks.has(key)) {
      this.store.blocks.set(key, {
        blocker_id: accountId,
        blocked_id: targetId,
        created_at: new Date().toISOString(),
      });
    }
    this.store.relationships.delete(
      this.store.relationshipKey(accountId, targetId),
    );
    this.store.relationships.delete(
      this.store.relationshipKey(targetId, accountId),
    );

    this.store.recordAudit({
      scope: "user",
      action: "relationship.blocked",
      actor_id: accountId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });
  }

  public unblockUser(accountId: string, targetUsername: string): void {
    const targetId = this.accountIdForUsername(targetUsername);
    const key = this.store.blockKey(accountId, targetId);
    if (!this.store.blocks.delete(key)) throw this.notFound();

    this.store.recordAudit({
      scope: "user",
      action: "relationship.unblocked",
      actor_id: accountId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });
  }

  public relationships(accountId: string): RelationshipListsView {
    const friends: RelationshipUserView[] = [];
    const incoming: RelationshipUserView[] = [];
    const outgoing: RelationshipUserView[] = [];

    for (const rel of this.store.relationships.values()) {
      const involvesCaller =
        rel.requester_id === accountId || rel.recipient_id === accountId;
      if (!involvesCaller) continue;
      const otherId =
        rel.requester_id === accountId ? rel.recipient_id : rel.requester_id;
      if (this.store.isBlockedEitherWay(accountId, otherId)) continue;
      const otherAccount = this.store.accounts.get(otherId);
      const otherProfile = this.store.profiles.get(otherId);
      if (!otherAccount || otherAccount.status !== "active" || !otherProfile) {
        continue;
      }
      const entry: RelationshipUserView = {
        account_id: otherAccount.id,
        username: otherProfile.username,
        display_name: otherAccount.display_name,
        created_at: rel.created_at,
      };
      if (rel.status === "accepted") {
        friends.push(entry);
      } else if (rel.status === "pending" && rel.recipient_id === accountId) {
        incoming.push(entry);
      } else if (rel.status === "pending" && rel.requester_id === accountId) {
        outgoing.push(entry);
      }
    }

    friends.sort((a, b) => a.username.localeCompare(b.username));
    incoming.sort((a, b) => b.created_at.localeCompare(a.created_at));
    outgoing.sort((a, b) => b.created_at.localeCompare(a.created_at));

    return {
      friends,
      incoming_requests: incoming,
      outgoing_requests: outgoing,
    };
  }

  public blockedUsers(accountId: string): RelationshipUserView[] {
    const list: RelationshipUserView[] = [];
    for (const block of this.store.blocks.values()) {
      if (block.blocker_id !== accountId) continue;
      const otherAccount = this.store.accounts.get(block.blocked_id);
      const otherProfile = this.store.profiles.get(block.blocked_id);
      if (!otherAccount || otherAccount.status !== "active" || !otherProfile) {
        continue;
      }
      list.push({
        account_id: otherAccount.id,
        username: otherProfile.username,
        display_name: otherAccount.display_name,
        created_at: block.created_at,
      });
    }
    list.sort((a, b) => a.username.localeCompare(b.username));
    return list;
  }

  public setPresence(
    accountId: string,
    stateInput: string,
    activityInput: string | null,
  ): PresenceView {
    if (
      stateInput !== "online" &&
      stateInput !== "idle" &&
      stateInput !== "dnd" &&
      stateInput !== "offline"
    ) {
      throw DriftApiError.invalidRequest(
        "presence state must be online, idle, dnd, or offline",
      );
    }
    const activity =
      activityInput !== null ? validateActivity(activityInput) : null;
    const normalizedActivity = activity && activity.length > 0 ? activity : null;

    if (stateInput === "offline") {
      const existed = this.store.presence.delete(accountId);
      if (existed) {
        this.store.recordAudit({
          scope: "user",
          action: "user.presence.updated",
          actor_id: accountId,
          target_id: accountId,
          community_id: null,
          channel_id: null,
          metadata: { state: "offline" },
        });
      }
      return { state: "offline", activity: null, expires_at: null };
    }

    const nowMs = Date.now();
    const previous = this.store.presence.get(accountId);
    const active = previous ? Date.parse(previous.expires_at) > nowMs : false;
    const changed =
      !previous ||
      previous.state !== stateInput ||
      previous.activity !== normalizedActivity ||
      !active;

    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + PRESENCE_TTL_SECS * 1000).toISOString();
    this.store.presence.set(accountId, {
      account_id: accountId,
      state: stateInput,
      activity: normalizedActivity,
      expires_at: expiresAt,
      updated_at: nowIso,
    });

    if (changed) {
      this.store.recordAudit({
        scope: "user",
        action: "user.presence.updated",
        actor_id: accountId,
        target_id: accountId,
        community_id: null,
        channel_id: null,
        metadata: { state: stateInput },
      });
    }

    return {
      state: stateInput,
      activity: normalizedActivity,
      expires_at: expiresAt,
    };
  }

  public getPresence(viewerId: string, usernameInput: string): PresenceView {
    const targetId = this.accountIdForUsername(usernameInput);
    if (this.store.isBlockedEitherWay(viewerId, targetId)) {
      throw this.notFound();
    }
    const privacy = this.store.privacy.get(targetId);
    const visibility = privacy?.profile_visibility ?? "private";
    const isSelf = targetId === viewerId;
    const isFriend = this.store.isFriend(viewerId, targetId);
    const visible =
      isSelf ||
      visibility === "public" ||
      (visibility === "friends" && isFriend);
    if (!visible) throw this.notFound();

    if (!isSelf && !privacy?.show_online_status) {
      return { state: "offline", activity: null, expires_at: null };
    }

    const record = this.store.presence.get(targetId);
    if (!record || Date.parse(record.expires_at) <= Date.now()) {
      return { state: "offline", activity: null, expires_at: null };
    }

    return {
      state: record.state,
      activity:
        isSelf || privacy?.show_activity_status ? record.activity : null,
      expires_at: record.expires_at,
    };
  }
}
