import {
  VIEW_CHANNEL,
  evaluateChannelPermissionInStore,
} from "./channels.js";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import type { MediaService } from "./media.js";
import type { MessageView } from "./messaging.js";
import type { UserProfileView } from "./profiles.js";
import { ChannelKind, CommunityRecord, InMemoryStore, MessageRecord } from "./store.js";

export const MAX_SEARCH_QUERY_CHARS = 128;
export const MAX_QUERY_TOKENS = 10;
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 50;
export const MAX_SEARCH_OFFSET = 10_000;
export const DEFAULT_UNIFIED_LIMIT = 10;
export const MAX_UNIFIED_LIMIT = 25;

export type SearchType = "messages" | "channels" | "communities" | "users";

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
  visibility: "public" | "private";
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

/**
 * Normalizes and validates search queries without constructing dynamic RegExps.
 */
function parseSearchQuery(raw: string): { normalized: string; tokens: string[] } {
  const trimmed = raw.trim();
  const len = charCount(trimmed);
  if (len === 0 || len > MAX_SEARCH_QUERY_CHARS || hasControlChars(trimmed)) {
    throw DriftApiError.invalidRequest(
      "search query 'q' must contain 1-128 visible characters",
    );
  }
  const normalized = trimmed.toLowerCase();
  const tokens = [
    ...new Set(
      normalized
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    ),
  ].slice(0, MAX_QUERY_TOKENS);
  if (tokens.length === 0) {
    throw DriftApiError.invalidRequest(
      "search query 'q' must contain at least one search term",
    );
  }
  return { normalized, tokens };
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

function validatePagination(
  limitInput: number | null,
  offsetInput: number | null,
  defaultLimit = DEFAULT_SEARCH_LIMIT,
  maxLimit = MAX_SEARCH_LIMIT,
): { limit: number; offset: number } {
  const limit = limitInput ?? defaultLimit;
  const offset = offsetInput ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw DriftApiError.invalidRequest(
      `search limit must be between 1 and ${maxLimit}`,
    );
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_SEARCH_OFFSET) {
    throw DriftApiError.invalidRequest(
      `search offset must be between 0 and ${MAX_SEARCH_OFFSET}`,
    );
  }
  return { limit, offset };
}

function scoreField(
  text: string,
  normalizedQuery: string,
  tokens: string[],
  weight: number,
): number {
  if (!text) return 0;
  const lower = text.toLowerCase();
  let score = 0;

  if (lower === normalizedQuery) {
    score += 120 * weight;
  } else if (lower.startsWith(normalizedQuery)) {
    score += 65 * weight;
  } else if (lower.includes(normalizedQuery)) {
    score += 35 * weight;
  }

  const words = lower.split(/[^a-z0-9_]+/).filter((w) => w.length > 0);
  let matchedTokens = 0;
  for (const token of tokens) {
    if (words.some((w) => w === token)) {
      score += 24 * weight;
      matchedTokens += 1;
    } else if (words.some((w) => w.startsWith(token))) {
      score += 14 * weight;
      matchedTokens += 1;
    } else if (lower.includes(token)) {
      score += 6 * weight;
      matchedTokens += 1;
    }
  }

  // All-token match bonus
  if (tokens.length > 1 && matchedTokens === tokens.length) {
    score += 20 * weight;
  }
  return score;
}

function buildSnippet(content: string, tokens: string[], maxLen = 160): string {
  const compact = content.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  const lower = compact.toLowerCase();
  let firstIdx = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }
  if (firstIdx === -1 || firstIdx < 40) {
    return `${compact.slice(0, maxLen - 1)}\u2026`;
  }
  const start = Math.max(0, firstIdx - 32);
  const end = Math.min(compact.length, start + maxLen - 2);
  const prefix = start > 0 ? "\u2026" : "";
  const suffix = end < compact.length ? "\u2026" : "";
  return `${prefix}${compact.slice(start, end)}${suffix}`;
}

function paginate<T>(items: T[], limit: number, offset: number): SearchPage<T> {
  const total = items.length;
  const slice = items.slice(offset, offset + limit);
  const hasMore = offset + slice.length < total;
  return {
    items: slice,
    total,
    has_more: hasMore,
    next_offset: hasMore ? offset + slice.length : null,
  };
}

export class SearchService {
  private readonly store: InMemoryStore;
  private readonly media: MediaService | null;

  constructor(store: InMemoryStore, media?: MediaService) {
    this.store = store;
    this.media = media ?? null;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("search scope was not found");
  }

  private resolveCommunityScope(
    accountId: string,
    slugInput: string,
  ): CommunityRecord {
    const slug = validateSlug(slugInput);
    const id = this.store.communityIdBySlug.get(slug);
    if (!id) throw this.notFound();
    const community = this.store.communities.get(id);
    if (
      !community ||
      community.status !== "active" ||
      !this.store.communityMembers.has(this.store.memberKey(community.id, accountId))
    ) {
      throw this.notFound();
    }
    return community;
  }

  private memberCount(communityId: string): number {
    let count = 0;
    for (const cm of this.store.communityMembers.values()) {
      if (cm.community_id === communityId) count += 1;
    }
    return count;
  }

  private activeChannelCount(communityId: string): number {
    let count = 0;
    for (const ch of this.store.channels.values()) {
      if (ch.community_id === communityId && !ch.archived) count += 1;
    }
    return count;
  }

  private recentMessageCount(communityId: string): number {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    let count = 0;
    for (const msg of this.store.messages.values()) {
      if (
        msg.community_id === communityId &&
        msg.deleted_at === null &&
        Date.parse(msg.created_at) >= cutoff
      ) {
        count += 1;
      }
    }
    return count;
  }

  private toMessageView(record: MessageRecord): MessageView | null {
    const author = this.store.accounts.get(record.author_id);
    const profile = this.store.profiles.get(record.author_id);
    if (!author || !profile) return null;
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
        this.media && record.attachment_ids.length > 0
          ? this.media.viewsForMessage(record.attachment_ids)
          : [],
      deleted: false,
      created_at: record.created_at,
      edited_at: record.edited_at,
    };
  }

  public searchMessages(
    accountId: string,
    queryRaw: string,
    options: {
      communitySlug?: string | null;
      channelId?: string | null;
      authorUsername?: string | null;
      hasAttachments?: boolean | null;
      limit?: number | null;
      offset?: number | null;
    } = {},
  ): SearchPage<MessageSearchHit> {
    const { normalized, tokens } = parseSearchQuery(queryRaw);
    const { limit, offset } = validatePagination(
      options.limit ?? null,
      options.offset ?? null,
    );

    let scopedCommunity: CommunityRecord | null = null;
    if (options.communitySlug) {
      scopedCommunity = this.resolveCommunityScope(
        accountId,
        options.communitySlug,
      );
    }

    if (options.channelId) {
      const ch = this.store.channels.get(options.channelId);
      if (
        !ch ||
        (scopedCommunity && ch.community_id !== scopedCommunity.id) ||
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
    }

    let authorFilterId: string | null = null;
    let emptyDueToMissingAuthor = false;
    if (options.authorUsername) {
      const normAuthor = options.authorUsername.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_]{2,31}$/.test(normAuthor)) {
        throw DriftApiError.invalidRequest("author_username filter is invalid");
      }
      authorFilterId = this.store.accountIdByUsername.get(normAuthor) ?? null;
      if (!authorFilterId) {
        emptyDueToMissingAuthor = true;
      }
    }

    if (emptyDueToMissingAuthor) {
      return { items: [], total: 0, has_more: false, next_offset: null };
    }

    // Cache VIEW_CHANNEL checks per channelId for this request.
    const visibleChannelCache = new Map<string, boolean>();
    const hits: MessageSearchHit[] = [];

    for (const msg of this.store.messages.values()) {
      if (msg.deleted_at !== null) continue;
      if (scopedCommunity && msg.community_id !== scopedCommunity.id) continue;
      if (options.channelId && msg.channel_id !== options.channelId) continue;
      if (authorFilterId && msg.author_id !== authorFilterId) continue;
      if (
        options.hasAttachments === true &&
        msg.attachment_ids.length === 0
      ) {
        continue;
      }
      if (
        options.hasAttachments === false &&
        msg.attachment_ids.length > 0
      ) {
        continue;
      }

      let canView = visibleChannelCache.get(msg.channel_id);
      if (canView === undefined) {
        canView = evaluateChannelPermissionInStore(
          this.store,
          msg.community_id,
          msg.channel_id,
          accountId,
          VIEW_CHANNEL,
        );
        visibleChannelCache.set(msg.channel_id, canView);
      }
      if (!canView) continue;

      const score = scoreField(msg.content, normalized, tokens, 1);
      if (score <= 0) continue;

      const community = this.store.communities.get(msg.community_id);
      const channel = this.store.channels.get(msg.channel_id);
      const view = this.toMessageView(msg);
      if (!community || !channel || !view) continue;

      hits.push({
        message: view,
        community_slug: community.slug,
        community_name: community.name,
        channel_name: channel.name,
        snippet: buildSnippet(msg.content, tokens),
        score,
      });
    }

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.message.created_at.localeCompare(a.message.created_at);
    });

    return paginate(hits, limit, offset);
  }

  public searchChannels(
    accountId: string,
    queryRaw: string,
    options: {
      communitySlug?: string | null;
      kind?: ChannelKind | null;
      limit?: number | null;
      offset?: number | null;
    } = {},
  ): SearchPage<ChannelSearchHit> {
    const { normalized, tokens } = parseSearchQuery(queryRaw);
    const { limit, offset } = validatePagination(
      options.limit ?? null,
      options.offset ?? null,
    );

    let scopedCommunity: CommunityRecord | null = null;
    if (options.communitySlug) {
      scopedCommunity = this.resolveCommunityScope(
        accountId,
        options.communitySlug,
      );
    }

    const hits: ChannelSearchHit[] = [];
    for (const ch of this.store.channels.values()) {
      if (ch.archived) continue;
      if (scopedCommunity && ch.community_id !== scopedCommunity.id) continue;
      if (options.kind && ch.kind !== options.kind) continue;
      if (
        !evaluateChannelPermissionInStore(
          this.store,
          ch.community_id,
          ch.id,
          accountId,
          VIEW_CHANNEL,
        )
      ) {
        continue;
      }

      const nameScore = scoreField(ch.name, normalized, tokens, 2);
      const topicScore = scoreField(ch.topic, normalized, tokens, 1);
      const score = nameScore + topicScore;
      if (score <= 0) continue;

      const community = this.store.communities.get(ch.community_id);
      if (!community) continue;

      hits.push({
        id: ch.id,
        community_id: community.id,
        community_slug: community.slug,
        community_name: community.name,
        name: ch.name,
        topic: ch.topic,
        kind: ch.kind,
        score,
      });
    }

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.name.localeCompare(b.name);
    });

    return paginate(hits, limit, offset);
  }

  public searchCommunities(
    queryRaw: string | null,
    options: {
      sort?: "relevance" | "members" | "newest";
      limit?: number | null;
      offset?: number | null;
    } = {},
  ): SearchPage<CommunityDiscoveryView> {
    const { limit, offset } = validatePagination(
      options.limit ?? null,
      options.offset ?? null,
    );
    const parsed =
      queryRaw !== null && queryRaw.trim().length > 0
        ? parseSearchQuery(queryRaw)
        : null;

    const hits: CommunityDiscoveryView[] = [];
    for (const comm of this.store.communities.values()) {
      if (comm.visibility !== "public" || comm.status !== "active") continue;

      let score = 0;
      if (parsed) {
        score += scoreField(comm.name, parsed.normalized, parsed.tokens, 2.5);
        score += scoreField(comm.slug, parsed.normalized, parsed.tokens, 2);
        score += scoreField(
          comm.description,
          parsed.normalized,
          parsed.tokens,
          1,
        );
        if (score <= 0) continue;
      }

      const memberCount = this.memberCount(comm.id);
      const activeChannelCount = this.activeChannelCount(comm.id);
      const recentMessageCount = this.recentMessageCount(comm.id);
      if (!parsed) {
        score = memberCount * 10 + recentMessageCount * 2 + activeChannelCount;
      }

      hits.push({
        id: comm.id,
        slug: comm.slug,
        name: comm.name,
        description: comm.description,
        visibility: comm.visibility,
        owner_id: comm.owner_id,
        status: comm.status,
        member_count: memberCount,
        active_channel_count: activeChannelCount,
        recent_message_count: recentMessageCount,
        score,
        created_at: comm.created_at,
        updated_at: comm.updated_at,
      });
    }

    const sortMode = options.sort ?? (parsed ? "relevance" : "members");
    hits.sort((a, b) => {
      if (sortMode === "newest") {
        return b.created_at.localeCompare(a.created_at);
      }
      if (sortMode === "members") {
        if (b.member_count !== a.member_count) {
          return b.member_count - a.member_count;
        }
        return b.recent_message_count - a.recent_message_count;
      }
      if (b.score !== a.score) return b.score - a.score;
      if (b.member_count !== a.member_count) {
        return b.member_count - a.member_count;
      }
      return b.created_at.localeCompare(a.created_at);
    });

    return paginate(hits, limit, offset);
  }

  public searchUsers(
    viewerId: string,
    queryRaw: string,
    options: {
      limit?: number | null;
      offset?: number | null;
    } = {},
  ): SearchPage<UserSearchHit> {
    const { normalized, tokens } = parseSearchQuery(queryRaw);
    const { limit, offset } = validatePagination(
      options.limit ?? null,
      options.offset ?? null,
    );

    const hits: UserSearchHit[] = [];
    for (const account of this.store.accounts.values()) {
      if (account.status !== "active") continue;
      if (this.store.isBlockedEitherWay(viewerId, account.id)) continue;

      const profile = this.store.profiles.get(account.id);
      if (!profile) continue;

      const isSelf = account.id === viewerId;
      const privacy = this.store.privacy.get(account.id);
      const visibility = privacy?.profile_visibility ?? "private";
      const isFriend = this.store.isFriend(viewerId, account.id);
      if (
        !isSelf &&
        visibility !== "public" &&
        !(visibility === "friends" && isFriend)
      ) {
        continue;
      }

      const usernameScore = scoreField(profile.username, normalized, tokens, 2.5);
      const displayScore = scoreField(
        account.display_name,
        normalized,
        tokens,
        1.5,
      );
      const score = usernameScore + displayScore;
      if (score <= 0) continue;

      hits.push({
        profile: {
          account_id: profile.account_id,
          username: profile.username,
          display_name: account.display_name,
          bio: profile.bio,
          avatar_url: profile.avatar_url,
          created_at: profile.created_at,
          updated_at: profile.updated_at,
        },
        score,
      });
    }

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.profile.username.localeCompare(b.profile.username);
    });

    return paginate(hits, limit, offset);
  }

  public unifiedSearch(
    viewerId: string,
    queryRaw: string,
    options: {
      types?: SearchType[] | null;
      communitySlug?: string | null;
      limit?: number | null;
    } = {},
  ): UnifiedSearchResult {
    const trimmed = queryRaw.trim();
    parseSearchQuery(trimmed);
    const { limit } = validatePagination(
      options.limit ?? null,
      0,
      DEFAULT_UNIFIED_LIMIT,
      MAX_UNIFIED_LIMIT,
    );

    const activeTypes = new Set<SearchType>(
      options.types && options.types.length > 0
        ? options.types
        : ["messages", "channels", "communities", "users"],
    );

    const result: UnifiedSearchResult = { query: trimmed };
    if (activeTypes.has("messages")) {
      result.messages = this.searchMessages(viewerId, trimmed, {
        communitySlug: options.communitySlug ?? null,
        limit,
        offset: 0,
      });
    }
    if (activeTypes.has("channels")) {
      result.channels = this.searchChannels(viewerId, trimmed, {
        communitySlug: options.communitySlug ?? null,
        limit,
        offset: 0,
      });
    }
    if (activeTypes.has("communities")) {
      result.communities = this.searchCommunities(trimmed, {
        limit,
        offset: 0,
      });
    }
    if (activeTypes.has("users")) {
      result.users = this.searchUsers(viewerId, trimmed, {
        limit,
        offset: 0,
      });
    }
    return result;
  }
}
