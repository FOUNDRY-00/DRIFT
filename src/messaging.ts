import crypto from "node:crypto";
import {
  MANAGE_CHANNELS,
  MANAGE_MESSAGES,
  SEND_MESSAGES,
  VIEW_CHANNEL,
  evaluateChannelPermissionInStore,
} from "./channels.js";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import type { MediaService, MediaView } from "./media.js";
import {
  InMemoryStore,
  MessageRecord,
  ModerationWarningRecord,
} from "./store.js";

export const MESSAGE_CONTENT_MAX = 4000;
export const DEFAULT_MESSAGE_PAGE_SIZE = 50;
export const MAX_MESSAGE_PAGE_SIZE = 100;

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

interface ChannelContext {
  communityId: string;
  channelId: string;
  accountId: string;
  kind: "text" | "announcement" | "voice";
  archived: boolean;
  communityActive: boolean;
  member: boolean;
}

function validateContent(value: string): string {
  const trimmed = value.trim();
  const len = charCount(trimmed);
  if (
    len === 0 ||
    len > MESSAGE_CONTENT_MAX ||
    hasControlChars(trimmed, true)
  ) {
    throw DriftApiError.invalidRequest(
      "message content must contain 1-4000 visible characters",
    );
  }
  return trimmed;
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

function requestFingerprint(
  content: string,
  replyToId: string | null,
  attachmentIds: string[],
): string {
  const hash = crypto.createHash("sha256");
  hash.update(Buffer.from(content, "utf8"));
  hash.update(Buffer.from([0]));
  if (replyToId) {
    hash.update(Buffer.from(replyToId.replace(/-/g, ""), "hex"));
  } else {
    hash.update(Buffer.alloc(16, 0));
  }
  if (attachmentIds.length > 0) {
    const sorted = [...attachmentIds].map((id) => id.toLowerCase()).sort();
    hash.update(Buffer.from([1]));
    hash.update(Buffer.from(sorted.join(","), "utf8"));
  }
  return hash.digest("hex");
}

function hasPermission(
  store: InMemoryStore,
  ctx: ChannelContext,
  permission: number,
): boolean {
  return evaluateChannelPermissionInStore(
    store,
    ctx.communityId,
    ctx.channelId,
    ctx.accountId,
    permission,
  );
}

function canSend(store: InMemoryStore, ctx: ChannelContext): boolean {
  if (ctx.kind === "voice") return false;
  return (
    hasPermission(store, ctx, SEND_MESSAGES) &&
    (ctx.kind !== "announcement" || hasPermission(store, ctx, MANAGE_MESSAGES))
  );
}

function countUniqueMentions(content: string, stopAfter: number): number {
  const seen = new Set<string>();
  const regex = /(?:^|[^a-z0-9_])@([a-z0-9][a-z0-9_]{2,31})(?=$|[^a-z0-9_])/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    seen.add(match[1].toLowerCase());
    if (seen.size > stopAfter) {
      return seen.size;
    }
  }
  return seen.size;
}

export class MessageService {
  private readonly store: InMemoryStore;
  private readonly media: MediaService | null;

  constructor(store: InMemoryStore, media?: MediaService) {
    this.store = store;
    this.media = media ?? null;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("message resource was not found");
  }

  private forbidden(): DriftApiError {
    return DriftApiError.forbidden("message operation is not permitted");
  }

  private conflict(): DriftApiError {
    return DriftApiError.conflict(
      "message_conflict",
      "message state conflicts with the request",
    );
  }

  private channelContext(
    slug: string,
    channelId: string,
    accountId: string,
  ): ChannelContext {
    const communityId = this.store.communityIdBySlug.get(slug);
    if (!communityId) throw this.notFound();
    const community = this.store.communities.get(communityId);
    const channel = this.store.channels.get(channelId);
    if (!community || !channel || channel.community_id !== community.id) {
      throw this.notFound();
    }
    const cm = this.store.communityMembers.get(
      this.store.memberKey(community.id, accountId),
    );

    return {
      communityId: community.id,
      channelId: channel.id,
      accountId,
      kind: channel.kind,
      archived: channel.archived,
      communityActive: community.status === "active",
      member: Boolean(cm),
    };
  }

  private requireReadable(ctx: ChannelContext): void {
    if (!ctx.communityActive || ctx.archived || !ctx.member) {
      throw this.notFound();
    }
    if (!hasPermission(this.store, ctx, VIEW_CHANNEL)) {
      throw this.notFound();
    }
  }

  private enforceSafetyPolicy(
    ctx: ChannelContext,
    accountId: string,
    content: string,
  ): void {
    if (hasPermission(this.store, ctx, MANAGE_MESSAGES)) return;
    const policy = this.store.safetyPolicies.get(ctx.communityId);
    if (!policy) return;

    let violatedReason: string | null = null;
    if (policy.blocked_terms.length > 0) {
      const lower = content.toLowerCase();
      for (const term of policy.blocked_terms) {
        if (lower.includes(term)) {
          violatedReason = "blocked_term";
          break;
        }
      }
    }

    if (
      violatedReason === null &&
      policy.max_mentions_per_message !== null &&
      countUniqueMentions(content, policy.max_mentions_per_message) >
        policy.max_mentions_per_message
    ) {
      violatedReason = "mention_limit";
    }

    if (violatedReason === null) return;

    if (policy.block_action === "reject_and_warn") {
      const warning: ModerationWarningRecord = {
        id: crypto.randomUUID(),
        community_id: ctx.communityId,
        account_id: accountId,
        moderator_id: null,
        source: "safety_rule",
        reason:
          violatedReason === "mention_limit"
            ? "Automatic safety policy match: mention limit exceeded"
            : "Automatic safety policy match: blocked term detected",
        created_at: new Date().toISOString(),
      };
      this.store.moderationWarnings.set(warning.id, warning);
      this.store.recordAudit({
        scope: "moderation",
        action: "moderation.member.warned",
        actor_id: null,
        target_id: accountId,
        community_id: ctx.communityId,
        channel_id: ctx.channelId,
        metadata: {
          warning_id: warning.id,
          source: "safety_rule",
          rule: violatedReason,
        },
      });
    }

    throw DriftApiError.forbidden("message violates workspace safety policy");
  }

  private toView(record: MessageRecord): MessageView {
    const author = this.store.accounts.get(record.author_id);
    const profile = this.store.profiles.get(record.author_id);
    if (!author || !profile) throw this.notFound();
    return {
      id: record.id,
      community_id: record.community_id,
      channel_id: record.channel_id,
      author_id: record.author_id,
      author_username: profile.username,
      author_display_name: author.display_name,
      content: record.content,
      reply_to_id: record.reply_to_id,
      attachments:
        this.media && record.deleted_at === null && record.attachment_ids.length > 0
          ? this.media.viewsForMessage(record.attachment_ids)
          : [],
      deleted: record.deleted_at !== null,
      created_at: record.created_at,
      edited_at: record.edited_at,
    };
  }

  public send(
    accountId: string,
    slugInput: string,
    channelId: string,
    clientNonce: string,
    contentInput: string,
    replyToId: string | null,
    attachmentIdsInput: string[] = [],
  ): MessageView {
    const content = validateContent(contentInput);
    const slug = validateSlug(slugInput);
    const ctx = this.channelContext(slug, channelId, accountId);
    this.requireReadable(ctx);
    if (!canSend(this.store, ctx)) throw this.forbidden();

    if (replyToId !== null) {
      const parent = this.store.messages.get(replyToId);
      if (
        !parent ||
        parent.community_id !== ctx.communityId ||
        parent.channel_id !== channelId
      ) {
        throw DriftApiError.invalidRequest(
          "reply target must be a message in this channel",
        );
      }
    }

    const normalizedAttachments = [
      ...new Set(attachmentIdsInput.map((id) => id.toLowerCase())),
    ];
    const fingerprint = requestFingerprint(
      content,
      replyToId,
      normalizedAttachments,
    );
    const nonceKey = this.store.nonceKey(channelId, accountId, clientNonce);
    const existingId = this.store.messagesByNonce.get(nonceKey);
    if (existingId) {
      const existing = this.store.messages.get(existingId);
      if (!existing) throw this.conflict();
      if (existing.idempotency_fingerprint !== fingerprint) {
        throw this.conflict();
      }
      return this.toView(existing);
    }

    if (this.store.getActiveTimeout(ctx.communityId, accountId)) {
      throw DriftApiError.forbidden(
        "member is currently timed out in this workspace",
      );
    }

    this.enforceSafetyPolicy(ctx, accountId, content);

    const channel = this.store.channels.get(channelId);
    if (
      channel &&
      channel.slowmode_seconds > 0 &&
      !hasPermission(this.store, ctx, MANAGE_MESSAGES) &&
      !hasPermission(this.store, ctx, MANAGE_CHANNELS)
    ) {
      const slowKey = this.store.slowmodeKey(channelId, accountId);
      const lastSentAt = this.store.lastMessageSentAt.get(slowKey);
      const nowMs = Date.now();
      const cooldownMs = channel.slowmode_seconds * 1000;
      if (lastSentAt !== undefined && nowMs - lastSentAt < cooldownMs) {
        const retrySecs = Math.max(
          1,
          Math.ceil((cooldownMs - (nowMs - lastSentAt)) / 1000),
        );
        throw DriftApiError.tooManyRequests(
          "slowmode_active",
          `channel slowmode active; retry in ${retrySecs}s`,
        );
      }
    }

    let validatedAttachments: string[] = [];
    if (normalizedAttachments.length > 0) {
      if (!this.media) {
        throw DriftApiError.invalidRequest("media attachments are unavailable");
      }
      validatedAttachments = this.media.validateMessageAttachments(
        accountId,
        ctx.communityId,
        channelId,
        normalizedAttachments,
      );
    }

    const record: MessageRecord = {
      id: crypto.randomUUID(),
      community_id: ctx.communityId,
      channel_id: channelId,
      author_id: accountId,
      client_nonce: clientNonce.toLowerCase(),
      reply_to_id: replyToId,
      content,
      idempotency_fingerprint: fingerprint,
      created_at: new Date().toISOString(),
      created_seq: this.store.nextMessageSeq(),
      edited_at: null,
      deleted_at: null,
      attachment_ids: validatedAttachments,
    };
    this.store.messages.set(record.id, record);
    this.store.messagesByNonce.set(nonceKey, record.id);
    this.store.lastMessageSentAt.set(
      this.store.slowmodeKey(channelId, accountId),
      Date.now(),
    );
    if (this.media && validatedAttachments.length > 0) {
      this.media.linkAttachmentsToMessage(validatedAttachments, record.id);
    }

    this.store.recordAudit({
      scope: "message",
      action: "message.created",
      actor_id: accountId,
      target_id: record.id,
      community_id: ctx.communityId,
      channel_id: channelId,
      metadata: { attachment_count: validatedAttachments.length },
    });

    return this.toView(record);
  }

  public list(
    accountId: string,
    slugInput: string,
    channelId: string,
    before: string | null,
    limitInput: number | null,
  ): MessagePageView {
    const limit = limitInput ?? DEFAULT_MESSAGE_PAGE_SIZE;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_MESSAGE_PAGE_SIZE) {
      throw DriftApiError.invalidRequest(
        "message page size must be between 1 and 100",
      );
    }
    const slug = validateSlug(slugInput);
    const ctx = this.channelContext(slug, channelId, accountId);
    this.requireReadable(ctx);

    let cursor: MessageRecord | undefined;
    if (before !== null) {
      cursor = this.store.messages.get(before);
      if (!cursor || cursor.channel_id !== channelId) {
        throw DriftApiError.invalidRequest(
          "before cursor must identify a message in this channel",
        );
      }
    }

    const rows: MessageRecord[] = [];
    for (const msg of this.store.messages.values()) {
      if (msg.channel_id !== channelId) continue;
      if (cursor) {
        const older =
          msg.created_seq < cursor.created_seq ||
          (msg.created_seq === cursor.created_seq && msg.id < cursor.id);
        if (!older) continue;
      }
      rows.push(msg);
    }

    rows.sort((a, b) => {
      if (b.created_seq !== a.created_seq) {
        return b.created_seq - a.created_seq;
      }
      return b.id.localeCompare(a.id);
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    page.reverse();
    const items = page.map((msg) => this.toView(msg));
    const nextBefore = hasMore && items.length > 0 ? items[0].id : null;

    return { items, next_before: nextBefore };
  }

  public edit(
    accountId: string,
    slugInput: string,
    channelId: string,
    messageId: string,
    contentInput: string,
  ): MessageView {
    const content = validateContent(contentInput);
    const slug = validateSlug(slugInput);
    const ctx = this.channelContext(slug, channelId, accountId);
    this.requireReadable(ctx);

    const msg = this.store.messages.get(messageId);
    if (
      !msg ||
      msg.community_id !== ctx.communityId ||
      msg.channel_id !== channelId
    ) {
      throw this.notFound();
    }
    if (msg.deleted_at !== null) throw this.conflict();
    if (
      msg.author_id !== accountId &&
      !hasPermission(this.store, ctx, MANAGE_MESSAGES)
    ) {
      throw this.forbidden();
    }
    if (this.store.getActiveTimeout(ctx.communityId, accountId)) {
      throw DriftApiError.forbidden(
        "member is currently timed out in this workspace",
      );
    }
    this.enforceSafetyPolicy(ctx, accountId, content);

    msg.content = content;
    msg.edited_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "message",
      action: "message.edited",
      actor_id: accountId,
      target_id: messageId,
      community_id: ctx.communityId,
      channel_id: channelId,
      metadata: {},
    });

    return this.toView(msg);
  }

  public delete(
    accountId: string,
    slugInput: string,
    channelId: string,
    messageId: string,
  ): void {
    const slug = validateSlug(slugInput);
    const ctx = this.channelContext(slug, channelId, accountId);
    this.requireReadable(ctx);

    const msg = this.store.messages.get(messageId);
    if (
      !msg ||
      msg.community_id !== ctx.communityId ||
      msg.channel_id !== channelId ||
      msg.deleted_at !== null
    ) {
      throw this.notFound();
    }
    if (
      msg.author_id !== accountId &&
      !hasPermission(this.store, ctx, MANAGE_MESSAGES)
    ) {
      throw this.forbidden();
    }
    if (this.store.getActiveLegalHoldForTarget(ctx.communityId, channelId)) {
      throw DriftApiError.conflict(
        "legal_hold_active",
        "cannot delete message while an active legal hold covers this channel",
      );
    }

    msg.content = "";
    msg.attachment_ids = [];
    msg.deleted_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "message",
      action: "message.deleted",
      actor_id: accountId,
      target_id: messageId,
      community_id: ctx.communityId,
      channel_id: channelId,
      metadata: {},
    });
  }
}
