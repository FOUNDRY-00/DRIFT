import crypto from "node:crypto";
import {
  VIEW_CHANNEL,
  evaluateChannelPermissionInStore,
} from "./channels.js";
import { DriftApiError } from "./errors.js";
import type { MessageView } from "./messaging.js";
import {
  ChannelReadStateRecord,
  InMemoryStore,
  NotificationKind,
  NotificationRecord,
  NotificationSettingsRecord,
} from "./store.js";

export const DEFAULT_NOTIFICATION_PAGE_SIZE = 30;
export const MAX_NOTIFICATION_PAGE_SIZE = 100;
export const MAX_MENTIONS_PER_MESSAGE = 20;
export const MAX_NOTIFICATIONS_PER_ACCOUNT = 200;

export interface NotificationView {
  id: string;
  recipient_id: string;
  actor_id: string | null;
  actor_username: string | null;
  actor_display_name: string | null;
  kind: NotificationKind;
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

export interface NotificationSettingsInput {
  mentions_enabled: boolean;
  replies_enabled: boolean;
  relationships_enabled: boolean;
  invitations_enabled: boolean;
  role_updates_enabled: boolean;
}

export interface ChannelReadStateView {
  community_id: string;
  channel_id: string;
  last_read_message_id: string | null;
  last_read_seq: number;
  unread_count: number;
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

function truncatePreview(text: string, maxChars = 160): string {
  const compact = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(compact);
  if (chars.length <= maxChars) return compact;
  return `${chars.slice(0, maxChars - 1).join("")}\u2026`;
}

/**
 * Extracts unique normalized @username mentions from message content using a
 * bounded, linear-friendly scan capped at MAX_MENTIONS_PER_MESSAGE.
 */
export function extractMentionUsernames(content: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|[^a-z0-9_])@([a-z0-9][a-z0-9_]{2,31})(?=$|[^a-z0-9_])/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const username = match[1].toLowerCase();
    if (!seen.has(username)) {
      seen.add(username);
      found.push(username);
      if (found.length >= MAX_MENTIONS_PER_MESSAGE) break;
    }
  }
  return found;
}

export class NotificationService {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("notification resource was not found");
  }

  private getOrCreateSettings(accountId: string): NotificationSettingsRecord {
    let settings = this.store.notificationSettings.get(accountId);
    if (!settings) {
      settings = {
        account_id: accountId,
        mentions_enabled: true,
        replies_enabled: true,
        relationships_enabled: true,
        invitations_enabled: true,
        role_updates_enabled: true,
        muted_communities: new Set<string>(),
        muted_channels: new Set<string>(),
        updated_at: new Date().toISOString(),
      };
      this.store.notificationSettings.set(accountId, settings);
    }
    return settings;
  }

  private toSettingsView(
    settings: NotificationSettingsRecord,
  ): NotificationSettingsView {
    return {
      mentions_enabled: settings.mentions_enabled,
      replies_enabled: settings.replies_enabled,
      relationships_enabled: settings.relationships_enabled,
      invitations_enabled: settings.invitations_enabled,
      role_updates_enabled: settings.role_updates_enabled,
      muted_community_ids: [...settings.muted_communities].sort(),
      muted_channel_ids: [...settings.muted_channels].sort(),
      updated_at: settings.updated_at,
    };
  }

  private isMuted(
    settings: NotificationSettingsRecord,
    communityId: string | null,
    channelId: string | null,
  ): boolean {
    if (communityId && settings.muted_communities.has(communityId)) return true;
    if (channelId && settings.muted_channels.has(channelId)) return true;
    return false;
  }

  private toView(record: NotificationRecord): NotificationView {
    const actorAccount = record.actor_id
      ? this.store.accounts.get(record.actor_id)
      : undefined;
    const actorProfile = record.actor_id
      ? this.store.profiles.get(record.actor_id)
      : undefined;
    return {
      id: record.id,
      recipient_id: record.recipient_id,
      actor_id: record.actor_id,
      actor_username: actorProfile?.username ?? null,
      actor_display_name: actorAccount?.display_name ?? null,
      kind: record.kind,
      community_id: record.community_id,
      channel_id: record.channel_id,
      message_id: record.message_id,
      title: record.title,
      preview: record.preview,
      data: { ...record.data },
      read: record.read_at !== null,
      read_at: record.read_at,
      created_at: record.created_at,
    };
  }

  private canDeliver(
    recipientId: string,
    actorId: string | null,
    kind: NotificationKind,
    communityId: string | null,
    channelId: string | null,
  ): boolean {
    const recipient = this.store.accounts.get(recipientId);
    if (!recipient || recipient.status !== "active") return false;
    if (actorId && actorId === recipientId) return false;
    if (actorId && this.store.isBlockedEitherWay(actorId, recipientId)) {
      return false;
    }

    const settings = this.getOrCreateSettings(recipientId);
    const muted = this.isMuted(settings, communityId, channelId);

    switch (kind) {
      case "mention":
        if (!settings.mentions_enabled || muted) return false;
        break;
      case "reply":
        if (!settings.replies_enabled || muted) return false;
        break;
      case "contact_request":
      case "contact_accepted":
        if (!settings.relationships_enabled) return false;
        break;
      case "community_invitation":
        if (!settings.invitations_enabled || muted) return false;
        break;
      case "role_assigned":
      case "ownership_transferred":
        if (!settings.role_updates_enabled || muted) return false;
        break;
    }

    if (communityId && channelId) {
      return evaluateChannelPermissionInStore(
        this.store,
        communityId,
        channelId,
        recipientId,
        VIEW_CHANNEL,
      );
    }

    if (communityId && kind !== "community_invitation") {
      const community = this.store.communities.get(communityId);
      if (!community || community.status !== "active") return false;
      return this.store.communityMembers.has(
        this.store.memberKey(communityId, recipientId),
      );
    }

    return true;
  }

  private canViewNotification(
    record: NotificationRecord,
    viewerId: string,
  ): boolean {
    if (record.deleted_at !== null || record.recipient_id !== viewerId) {
      return false;
    }
    if (record.actor_id && this.store.isBlockedEitherWay(viewerId, record.actor_id)) {
      return false;
    }
    if (record.message_id) {
      const msg = this.store.messages.get(record.message_id);
      if (!msg || msg.deleted_at !== null) return false;
    }
    if (record.community_id && record.channel_id) {
      return evaluateChannelPermissionInStore(
        this.store,
        record.community_id,
        record.channel_id,
        viewerId,
        VIEW_CHANNEL,
      );
    }
    if (record.community_id) {
      const community = this.store.communities.get(record.community_id);
      if (!community || community.status === "deleted") return false;
      if (record.kind !== "community_invitation") {
        if (
          community.status !== "active" ||
          !this.store.communityMembers.has(
            this.store.memberKey(record.community_id, viewerId),
          )
        ) {
          return false;
        }
      }
    }
    return true;
  }

  private pruneAccountInbox(recipientId: string): void {
    const owned: NotificationRecord[] = [];
    for (const rec of this.store.notifications.values()) {
      if (rec.recipient_id === recipientId && rec.deleted_at === null) {
        owned.push(rec);
      }
    }
    if (owned.length <= MAX_NOTIFICATIONS_PER_ACCOUNT) return;
    owned.sort((a, b) => a.created_seq - b.created_seq);
    const excess = owned.length - MAX_NOTIFICATIONS_PER_ACCOUNT;
    const now = new Date().toISOString();
    for (let i = 0; i < excess; i++) {
      owned[i].deleted_at = now;
    }
  }

  private createNotification(input: {
    recipientId: string;
    actorId: string | null;
    kind: NotificationKind;
    communityId?: string | null;
    channelId?: string | null;
    messageId?: string | null;
    title: string;
    preview: string;
    data?: Record<string, unknown>;
  }): NotificationView | null {
    const communityId = input.communityId ?? null;
    const channelId = input.channelId ?? null;
    if (
      !this.canDeliver(
        input.recipientId,
        input.actorId,
        input.kind,
        communityId,
        channelId,
      )
    ) {
      return null;
    }

    const record: NotificationRecord = {
      id: crypto.randomUUID(),
      recipient_id: input.recipientId,
      actor_id: input.actorId,
      kind: input.kind,
      community_id: communityId,
      channel_id: channelId,
      message_id: input.messageId ?? null,
      title: input.title,
      preview: truncatePreview(input.preview),
      data: input.data ?? {},
      read_at: null,
      created_at: new Date().toISOString(),
      created_seq: this.store.nextNotificationSeq(),
      deleted_at: null,
    };
    this.store.notifications.set(record.id, record);
    this.pruneAccountInbox(record.recipient_id);

    this.store.recordAudit({
      scope: "notification",
      action: `notification.${record.kind}`,
      actor_id: record.actor_id,
      target_id: record.recipient_id,
      community_id: record.community_id,
      channel_id: record.channel_id,
      metadata: {
        notification_id: record.id,
        kind: record.kind,
      },
    });

    return this.toView(record);
  }

  public notifyMessageEvents(message: MessageView): NotificationView[] {
    const community = this.store.communities.get(message.community_id);
    const channel = this.store.channels.get(message.channel_id);
    if (!community || !channel) return [];

    const created: NotificationView[] = [];
    const notified = new Set<string>();

    // 1. Mentions take priority so a user who is both replied-to and mentioned gets one ping.
    const mentionedUsernames = extractMentionUsernames(message.content);
    for (const username of mentionedUsernames) {
      const targetId = this.store.accountIdByUsername.get(username);
      if (!targetId || notified.has(targetId)) continue;
      const view = this.createNotification({
        recipientId: targetId,
        actorId: message.author_id,
        kind: "mention",
        communityId: community.id,
        channelId: channel.id,
        messageId: message.id,
        title: `@${message.author_username} mentioned you in #${channel.name}`,
        preview: message.content,
        data: {
          community_slug: community.slug,
          channel_name: channel.name,
        },
      });
      if (view) {
        created.push(view);
        notified.add(targetId);
      }
    }

    // 2. Direct reply notification
    if (message.reply_to_id) {
      const parent = this.store.messages.get(message.reply_to_id);
      if (parent && !notified.has(parent.author_id)) {
        const view = this.createNotification({
          recipientId: parent.author_id,
          actorId: message.author_id,
          kind: "reply",
          communityId: community.id,
          channelId: channel.id,
          messageId: message.id,
          title: `@${message.author_username} replied to your message in #${channel.name}`,
          preview: message.content,
          data: {
            community_slug: community.slug,
            channel_name: channel.name,
            reply_to_id: parent.id,
          },
        });
        if (view) {
          created.push(view);
          notified.add(parent.author_id);
        }
      }
    }

    return created;
  }

  public notifyContactRequest(
    requesterId: string,
    recipientId: string,
  ): NotificationView | null {
    const profile = this.store.profiles.get(requesterId);
    const username = profile?.username ?? "user";
    return this.createNotification({
      recipientId,
      actorId: requesterId,
      kind: "contact_request",
      title: `@${username} sent you a friend request`,
      preview: "Respond in your relationships inbox",
      data: { requester_id: requesterId },
    });
  }

  public notifyContactAccepted(
    accepterId: string,
    requesterId: string,
  ): NotificationView | null {
    const profile = this.store.profiles.get(accepterId);
    const username = profile?.username ?? "user";
    return this.createNotification({
      recipientId: requesterId,
      actorId: accepterId,
      kind: "contact_accepted",
      title: `@${username} accepted your friend request`,
      preview: "You are now connected on DRIFT",
      data: { accepter_id: accepterId },
    });
  }

  public notifyCommunityInvitation(
    inviterId: string,
    inviteeId: string,
    communityId: string,
    invitationId: string,
  ): NotificationView | null {
    const community = this.store.communities.get(communityId);
    const inviterProfile = this.store.profiles.get(inviterId);
    if (!community) return null;
    const username = inviterProfile?.username ?? "member";
    return this.createNotification({
      recipientId: inviteeId,
      actorId: inviterId,
      kind: "community_invitation",
      communityId: community.id,
      title: `@${username} invited you to ${community.name}`,
      preview: community.description || `Join ${community.slug}`,
      data: {
        invitation_id: invitationId,
        community_slug: community.slug,
        community_name: community.name,
      },
    });
  }

  public notifyRoleAssigned(
    actorId: string,
    targetId: string,
    communityId: string,
    roleId: string,
    roleName: string,
  ): NotificationView | null {
    const community = this.store.communities.get(communityId);
    if (!community) return null;
    return this.createNotification({
      recipientId: targetId,
      actorId,
      kind: "role_assigned",
      communityId: community.id,
      title: `You were assigned the ${roleName} role in ${community.name}`,
      preview: `Role updated in ${community.slug}`,
      data: {
        community_slug: community.slug,
        role_id: roleId,
        role_name: roleName,
      },
    });
  }

  public notifyOwnershipTransferred(
    actorId: string,
    newOwnerId: string,
    communityId: string,
  ): NotificationView | null {
    const community = this.store.communities.get(communityId);
    if (!community) return null;
    return this.createNotification({
      recipientId: newOwnerId,
      actorId,
      kind: "ownership_transferred",
      communityId: community.id,
      title: `You are now the owner of ${community.name}`,
      preview: `Ownership of ${community.slug} was transferred to you`,
      data: {
        community_slug: community.slug,
      },
    });
  }

  public list(
    accountId: string,
    options: {
      unreadOnly?: boolean;
      before?: string | null;
      limit?: number | null;
    } = {},
  ): NotificationPageView {
    const limit = options.limit ?? DEFAULT_NOTIFICATION_PAGE_SIZE;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_NOTIFICATION_PAGE_SIZE
    ) {
      throw DriftApiError.invalidRequest(
        "notification page size must be between 1 and 100",
      );
    }

    let cursor: NotificationRecord | undefined;
    if (options.before) {
      const candidate = this.store.notifications.get(options.before);
      if (!candidate || !this.canViewNotification(candidate, accountId)) {
        throw DriftApiError.invalidRequest(
          "before cursor must identify a notification in your inbox",
        );
      }
      cursor = candidate;
    }

    const visible: NotificationRecord[] = [];
    let unreadCount = 0;
    for (const rec of this.store.notifications.values()) {
      if (!this.canViewNotification(rec, accountId)) continue;
      if (rec.read_at === null) unreadCount += 1;
      if (options.unreadOnly && rec.read_at !== null) continue;
      if (cursor) {
        const older =
          rec.created_seq < cursor.created_seq ||
          (rec.created_seq === cursor.created_seq && rec.id < cursor.id);
        if (!older) continue;
      }
      visible.push(rec);
    }

    visible.sort((a, b) => {
      if (b.created_seq !== a.created_seq) {
        return b.created_seq - a.created_seq;
      }
      return b.id.localeCompare(a.id);
    });

    const hasMore = visible.length > limit;
    const page = hasMore ? visible.slice(0, limit) : visible;
    const items = page.map((rec) => this.toView(rec));
    const nextBefore = hasMore && items.length > 0 ? items[items.length - 1].id : null;

    return {
      items,
      unread_count: unreadCount,
      next_before: nextBefore,
    };
  }

  public markRead(accountId: string, notificationId: string): NotificationView {
    const rec = this.store.notifications.get(notificationId);
    if (!rec || !this.canViewNotification(rec, accountId)) {
      throw this.notFound();
    }
    if (rec.read_at === null) {
      rec.read_at = new Date().toISOString();
    }
    return this.toView(rec);
  }

  public markAllRead(
    accountId: string,
    filter: { communitySlug?: string | null; channelId?: string | null } = {},
  ): {
    marked_count: number;
    community_id: string | null;
    channel_id: string | null;
  } {
    let communityId: string | null = null;
    let channelId: string | null = null;

    if (filter.communitySlug) {
      const slug = validateSlug(filter.communitySlug);
      const resolved = this.store.communityIdBySlug.get(slug);
      if (!resolved) throw this.notFound();
      const community = this.store.communities.get(resolved);
      if (
        !community ||
        community.status !== "active" ||
        !this.store.communityMembers.has(
          this.store.memberKey(community.id, accountId),
        )
      ) {
        throw this.notFound();
      }
      communityId = community.id;
    }

    if (filter.channelId) {
      const ch = this.store.channels.get(filter.channelId);
      if (
        !ch ||
        (communityId && ch.community_id !== communityId) ||
        !evaluateChannelPermissionInStore(
          this.store,
          ch.community_id,
          ch.id,
          accountId,
          VIEW_CHANNEL,
        )
      ) {
        throw this.notFound();
      }
      channelId = ch.id;
      communityId = ch.community_id;
    }

    const now = new Date().toISOString();
    let markedCount = 0;
    for (const rec of this.store.notifications.values()) {
      if (!this.canViewNotification(rec, accountId)) continue;
      if (rec.read_at !== null) continue;
      if (communityId && rec.community_id !== communityId) continue;
      if (channelId && rec.channel_id !== channelId) continue;
      rec.read_at = now;
      markedCount += 1;
    }

    return {
      marked_count: markedCount,
      community_id: communityId,
      channel_id: channelId,
    };
  }

  public delete(accountId: string, notificationId: string): void {
    const rec = this.store.notifications.get(notificationId);
    if (!rec || rec.deleted_at !== null || rec.recipient_id !== accountId) {
      throw this.notFound();
    }
    rec.deleted_at = new Date().toISOString();
  }

  public getSettings(accountId: string): NotificationSettingsView {
    return this.toSettingsView(this.getOrCreateSettings(accountId));
  }

  public updateSettings(
    accountId: string,
    input: NotificationSettingsInput,
  ): NotificationSettingsView {
    const settings = this.getOrCreateSettings(accountId);
    settings.mentions_enabled = input.mentions_enabled;
    settings.replies_enabled = input.replies_enabled;
    settings.relationships_enabled = input.relationships_enabled;
    settings.invitations_enabled = input.invitations_enabled;
    settings.role_updates_enabled = input.role_updates_enabled;
    settings.updated_at = new Date().toISOString();
    return this.toSettingsView(settings);
  }

  public setCommunityMuted(
    accountId: string,
    slugInput: string,
    muted: boolean,
  ): NotificationSettingsView {
    const slug = validateSlug(slugInput);
    const communityId = this.store.communityIdBySlug.get(slug);
    if (!communityId) throw this.notFound();
    const community = this.store.communities.get(communityId);
    if (
      !community ||
      community.status !== "active" ||
      !this.store.communityMembers.has(
        this.store.memberKey(community.id, accountId),
      )
    ) {
      throw this.notFound();
    }
    const settings = this.getOrCreateSettings(accountId);
    if (muted) {
      settings.muted_communities.add(community.id);
    } else {
      settings.muted_communities.delete(community.id);
    }
    settings.updated_at = new Date().toISOString();
    return this.toSettingsView(settings);
  }

  public setChannelMuted(
    accountId: string,
    channelId: string,
    muted: boolean,
  ): NotificationSettingsView {
    const ch = this.store.channels.get(channelId);
    if (
      !ch ||
      !evaluateChannelPermissionInStore(
        this.store,
        ch.community_id,
        ch.id,
        accountId,
        VIEW_CHANNEL,
      )
    ) {
      throw this.notFound();
    }
    const settings = this.getOrCreateSettings(accountId);
    if (muted) {
      settings.muted_channels.add(ch.id);
    } else {
      settings.muted_channels.delete(ch.id);
    }
    settings.updated_at = new Date().toISOString();
    return this.toSettingsView(settings);
  }

  private countUnreadMessagesInChannel(
    accountId: string,
    channelId: string,
    lastReadSeq: number,
  ): number {
    let count = 0;
    for (const msg of this.store.messages.values()) {
      if (
        msg.channel_id === channelId &&
        msg.deleted_at === null &&
        msg.author_id !== accountId &&
        msg.created_seq > lastReadSeq
      ) {
        count += 1;
      }
    }
    return count;
  }

  public markChannelRead(
    accountId: string,
    slugInput: string,
    channelId: string,
    lastReadMessageIdInput?: string | null,
  ): ChannelReadStateView {
    const slug = validateSlug(slugInput);
    const communityId = this.store.communityIdBySlug.get(slug);
    if (!communityId) throw this.notFound();
    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== communityId ||
      !evaluateChannelPermissionInStore(
        this.store,
        communityId,
        channel.id,
        accountId,
        VIEW_CHANNEL,
      )
    ) {
      throw this.notFound();
    }

    let targetMessageId: string | null = null;
    let targetSeq = 0;

    if (lastReadMessageIdInput) {
      const msg = this.store.messages.get(lastReadMessageIdInput);
      if (
        !msg ||
        msg.community_id !== communityId ||
        msg.channel_id !== channel.id
      ) {
        throw DriftApiError.invalidRequest(
          "last_read_message_id must reference a message in this channel",
        );
      }
      targetMessageId = msg.id;
      targetSeq = msg.created_seq;
    } else {
      for (const msg of this.store.messages.values()) {
        if (msg.channel_id === channel.id && msg.created_seq > targetSeq) {
          targetSeq = msg.created_seq;
          targetMessageId = msg.id;
        }
      }
    }

    const key = this.store.channelReadKey(accountId, channel.id);
    const existing = this.store.channelReadStates.get(key);
    const now = new Date().toISOString();
    const nextSeq = existing ? Math.max(existing.last_read_seq, targetSeq) : targetSeq;
    const nextMessageId =
      existing && existing.last_read_seq > targetSeq
        ? existing.last_read_message_id
        : targetMessageId;

    const record: ChannelReadStateRecord = {
      account_id: accountId,
      community_id: communityId,
      channel_id: channel.id,
      last_read_message_id: nextMessageId,
      last_read_seq: nextSeq,
      updated_at: now,
    };
    this.store.channelReadStates.set(key, record);

    const unreadCount = this.countUnreadMessagesInChannel(
      accountId,
      channel.id,
      record.last_read_seq,
    );

    return {
      community_id: record.community_id,
      channel_id: record.channel_id,
      last_read_message_id: record.last_read_message_id,
      last_read_seq: record.last_read_seq,
      unread_count: unreadCount,
      updated_at: record.updated_at,
    };
  }

  public getUnreadSummary(accountId: string): UnreadSummaryView {
    const settings = this.getOrCreateSettings(accountId);
    let unreadNotifications = 0;
    let unreadMentions = 0;
    const mentionsByChannel = new Map<string, number>();

    for (const rec of this.store.notifications.values()) {
      if (!this.canViewNotification(rec, accountId)) continue;
      if (rec.read_at !== null) continue;
      unreadNotifications += 1;
      if (rec.kind === "mention" || rec.kind === "reply") {
        unreadMentions += 1;
        if (rec.channel_id) {
          mentionsByChannel.set(
            rec.channel_id,
            (mentionsByChannel.get(rec.channel_id) ?? 0) + 1,
          );
        }
      }
    }

    const channels: ChannelUnreadSummaryView[] = [];
    let totalUnreadMessages = 0;

    for (const ch of this.store.channels.values()) {
      if (ch.archived || ch.kind === "voice") continue;
      const community = this.store.communities.get(ch.community_id);
      if (!community || community.status !== "active") continue;
      if (
        !evaluateChannelPermissionInStore(
          this.store,
          community.id,
          ch.id,
          accountId,
          VIEW_CHANNEL,
        )
      ) {
        continue;
      }

      const readState = this.store.channelReadStates.get(
        this.store.channelReadKey(accountId, ch.id),
      );
      const lastReadSeq = readState?.last_read_seq ?? 0;
      const unreadCount = this.countUnreadMessagesInChannel(
        accountId,
        ch.id,
        lastReadSeq,
      );
      totalUnreadMessages += unreadCount;
      channels.push({
        community_id: community.id,
        community_slug: community.slug,
        channel_id: ch.id,
        channel_name: ch.name,
        last_read_message_id: readState?.last_read_message_id ?? null,
        unread_count: unreadCount,
        unread_mentions: mentionsByChannel.get(ch.id) ?? 0,
        muted: this.isMuted(settings, community.id, ch.id),
      });
    }

    channels.sort((a, b) => {
      const slugCmp = a.community_slug.localeCompare(b.community_slug);
      if (slugCmp !== 0) return slugCmp;
      return a.channel_name.localeCompare(b.channel_name);
    });

    return {
      unread_notifications: unreadNotifications,
      unread_mentions: unreadMentions,
      total_unread_messages: totalUnreadMessages,
      channels,
    };
  }
}
