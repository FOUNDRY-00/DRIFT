import crypto from "node:crypto";
import {
  ADMINISTRATOR,
  CONNECT,
  MANAGE_MEMBERS,
  SPEAK,
  VIEW_CHANNEL,
  evaluateChannelPermissionInStore,
} from "./channels.js";
import type { VoiceConfig } from "./config.js";
import { DriftApiError, isRecord, isValidUuid } from "./errors.js";
import {
  ChannelRecord,
  CommunityRecord,
  InMemoryStore,
  VoiceMediaMode,
  VoiceParticipantRecord,
  VoiceSessionRecord,
} from "./store.js";

export const VOICE_LEASE_MS = 90_000;
export const TURN_CREDENTIAL_TTL_SECS = 600;
export const MAX_SDP_BYTES = 12 * 1024;
export const MAX_ICE_CANDIDATE_BYTES = 2 * 1024;
export const MAX_SDP_MID_BYTES = 64;

export type VoiceSignalType =
  | "offer"
  | "answer"
  | "ice_candidate"
  | "renegotiate";

export interface IceServerView {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceConfigView {
  ice_servers: IceServerView[];
  media_relay_configured: boolean;
  ttl_secs: number;
}

export interface VoiceParticipantView {
  session_id: string;
  community_id: string;
  channel_id: string;
  account_id: string;
  username: string | null;
  display_name: string;
  self_muted: boolean;
  self_deafened: boolean;
  video_enabled: boolean;
  screen_sharing: boolean;
  server_muted: boolean;
  server_deafened: boolean;
  can_speak: boolean;
  joined_at: string;
  updated_at: string;
  lease_expires_at: string;
}

export interface VoiceSessionView {
  id: string;
  community_id: string;
  channel_id: string;
  region: string;
  media_mode: VoiceMediaMode;
  max_participants: number;
  participant_count: number;
  participants: VoiceParticipantView[];
  created_at: string;
  updated_at: string;
}

export interface VoiceJoinResult {
  session: VoiceSessionView;
  participant: VoiceParticipantView;
  left_previous: VoiceLeaveResult | null;
  ice_config: IceConfigView;
  self_permissions: {
    can_connect: boolean;
    can_speak: boolean;
    can_moderate: boolean;
  };
}

export interface VoiceLeaveResult {
  session_id: string;
  community_id: string;
  channel_id: string;
  account_id: string;
  session_ended: boolean;
}

export interface ValidatedVoiceSignal {
  session_id: string;
  community_id: string;
  channel_id: string;
  sender_account_id: string;
  target_account_id: string;
  signal_type: VoiceSignalType;
  payload: Record<string, unknown>;
}

export interface VoiceStateInput {
  self_muted?: boolean;
  self_deafened?: boolean;
  video_enabled?: boolean;
  screen_sharing?: boolean;
}

export interface VoiceModerationInput {
  server_muted?: boolean;
  server_deafened?: boolean;
  kick?: boolean;
}

function validateSlug(slugInput: string): string {
  const slug = slugInput.trim().toLowerCase();
  if (
    slug.length < 3 ||
    slug.length > 48 ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)
  ) {
    throw DriftApiError.invalidRequest("workspace slug is invalid");
  }
  return slug;
}

export function validateVoiceSignalType(value: string): VoiceSignalType {
  if (
    value === "offer" ||
    value === "answer" ||
    value === "ice_candidate" ||
    value === "renegotiate"
  ) {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "signal_type must be offer, answer, ice_candidate, or renegotiate",
  );
}

function sanitizeSignalPayload(
  signalType: VoiceSignalType,
  raw: unknown,
): Record<string, unknown> {
  if (!isRecord(raw)) {
    throw DriftApiError.invalidRequest("signal payload must be a JSON object");
  }

  if (
    signalType === "offer" ||
    signalType === "answer" ||
    signalType === "renegotiate"
  ) {
    if (typeof raw.sdp !== "string" || raw.sdp.trim().length === 0) {
      throw DriftApiError.invalidRequest(
        "signal payload must include non-empty string 'sdp'",
      );
    }
    if (Buffer.byteLength(raw.sdp, "utf8") > MAX_SDP_BYTES) {
      throw DriftApiError.invalidRequest(
        "SDP payload exceeds maximum allowed size",
      );
    }
    const typeValue =
      typeof raw.type === "string" ? raw.type.trim().toLowerCase() : signalType;
    if (
      typeValue !== "offer" &&
      typeValue !== "answer" &&
      typeValue !== "pranswer" &&
      typeValue !== "rollback" &&
      typeValue !== "renegotiate"
    ) {
      throw DriftApiError.invalidRequest("SDP 'type' field is invalid");
    }
    return { type: typeValue, sdp: raw.sdp };
  }

  // ice_candidate
  if (typeof raw.candidate !== "string") {
    throw DriftApiError.invalidRequest(
      "ice_candidate payload must include string 'candidate'",
    );
  }
  if (Buffer.byteLength(raw.candidate, "utf8") > MAX_ICE_CANDIDATE_BYTES) {
    throw DriftApiError.invalidRequest(
      "ICE candidate payload exceeds maximum allowed size",
    );
  }
  let sdpMid: string | null = null;
  if (raw.sdp_mid !== undefined && raw.sdp_mid !== null) {
    if (
      typeof raw.sdp_mid !== "string" ||
      Buffer.byteLength(raw.sdp_mid, "utf8") > MAX_SDP_MID_BYTES
    ) {
      throw DriftApiError.invalidRequest("sdp_mid must be a short string or null");
    }
    sdpMid = raw.sdp_mid;
  }
  let sdpMLineIndex: number | null = null;
  if (raw.sdp_m_line_index !== undefined && raw.sdp_m_line_index !== null) {
    if (
      typeof raw.sdp_m_line_index !== "number" ||
      !Number.isInteger(raw.sdp_m_line_index) ||
      raw.sdp_m_line_index < 0 ||
      raw.sdp_m_line_index > 1024
    ) {
      throw DriftApiError.invalidRequest(
        "sdp_m_line_index must be a non-negative integer or null",
      );
    }
    sdpMLineIndex = raw.sdp_m_line_index;
  }
  return {
    candidate: raw.candidate,
    sdp_mid: sdpMid,
    sdp_m_line_index: sdpMLineIndex,
  };
}

export class VoiceService {
  private readonly store: InMemoryStore;
  private readonly config: VoiceConfig;

  constructor(store: InMemoryStore, config: VoiceConfig) {
    this.store = store;
    this.config = config;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("voice channel resource was not found");
  }

  private forbidden(message = "voice operation is not permitted"): DriftApiError {
    return DriftApiError.forbidden(message);
  }

  private resolveVoiceChannel(
    actorId: string,
    slugInput: string,
    channelId: string,
  ): { community: CommunityRecord; channel: ChannelRecord } {
    const slug = validateSlug(slugInput);
    const communityId = this.store.communityIdBySlug.get(slug);
    if (!communityId) throw this.notFound();
    const community = this.store.communities.get(communityId);
    if (!community || community.status !== "active") throw this.notFound();

    const channel = this.store.channels.get(channelId);
    if (
      !channel ||
      channel.community_id !== community.id ||
      channel.archived
    ) {
      throw this.notFound();
    }
    if (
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
    if (channel.kind !== "voice") {
      throw DriftApiError.invalidRequest(
        "voice sessions are only available on voice channels",
      );
    }
    return { community, channel };
  }

  private isParticipantActive(record: VoiceParticipantRecord): boolean {
    if (Date.parse(record.lease_expires_at) <= Date.now()) return false;
    if (this.store.getActiveTimeout(record.community_id, record.account_id)) {
      return false;
    }
    const account = this.store.accounts.get(record.account_id);
    if (!account || account.status !== "active") return false;
    return (
      evaluateChannelPermissionInStore(
        this.store,
        record.community_id,
        record.channel_id,
        record.account_id,
        VIEW_CHANNEL,
      ) &&
      evaluateChannelPermissionInStore(
        this.store,
        record.community_id,
        record.channel_id,
        record.account_id,
        CONNECT,
      )
    );
  }

  private toParticipantView(
    record: VoiceParticipantRecord,
  ): VoiceParticipantView {
    const account = this.store.accounts.get(record.account_id);
    const profile = this.store.profiles.get(record.account_id);
    const hasSpeak = evaluateChannelPermissionInStore(
      this.store,
      record.community_id,
      record.channel_id,
      record.account_id,
      SPEAK,
    );
    return {
      session_id: record.session_id,
      community_id: record.community_id,
      channel_id: record.channel_id,
      account_id: record.account_id,
      username: profile?.username ?? null,
      display_name: account?.display_name ?? "Unknown",
      self_muted: record.self_muted,
      self_deafened: record.self_deafened,
      video_enabled: record.video_enabled,
      screen_sharing: record.screen_sharing,
      server_muted: record.server_muted,
      server_deafened: record.server_deafened,
      can_speak: hasSpeak && !record.server_muted,
      joined_at: record.joined_at,
      updated_at: record.updated_at,
      lease_expires_at: record.lease_expires_at,
    };
  }

  private buildSessionView(session: VoiceSessionRecord): VoiceSessionView {
    const participants: VoiceParticipantView[] = [];
    for (const p of this.store.voiceParticipants.values()) {
      if (p.channel_id === session.channel_id) {
        participants.push(this.toParticipantView(p));
      }
    }
    participants.sort((a, b) => a.joined_at.localeCompare(b.joined_at));
    return {
      id: session.id,
      community_id: session.community_id,
      channel_id: session.channel_id,
      region: session.region,
      media_mode: session.media_mode,
      max_participants: session.max_participants,
      participant_count: participants.length,
      participants,
      created_at: session.created_at,
      updated_at: session.updated_at,
    };
  }

  private removeParticipant(
    channelId: string,
    accountId: string,
    actorId: string | null,
    action: string,
  ): VoiceLeaveResult | null {
    const key = this.store.voiceParticipantKey(channelId, accountId);
    const participant = this.store.voiceParticipants.get(key);
    if (!participant) return null;

    this.store.voiceParticipants.delete(key);
    if (this.store.voiceChannelByAccount.get(accountId) === channelId) {
      this.store.voiceChannelByAccount.delete(accountId);
    }

    let remaining = 0;
    for (const p of this.store.voiceParticipants.values()) {
      if (p.channel_id === channelId) remaining += 1;
    }

    const session = this.store.voiceSessions.get(channelId);
    let sessionEnded = false;
    if (remaining === 0 && session) {
      this.store.voiceSessions.delete(channelId);
      sessionEnded = true;
    } else if (session) {
      session.updated_at = new Date().toISOString();
    }

    this.store.recordAudit({
      scope: "voice",
      action,
      actor_id: actorId,
      target_id: accountId,
      community_id: participant.community_id,
      channel_id: channelId,
      metadata: {
        session_id: participant.session_id,
        session_ended: sessionEnded,
      },
    });

    return {
      session_id: participant.session_id,
      community_id: participant.community_id,
      channel_id: channelId,
      account_id: accountId,
      session_ended: sessionEnded,
    };
  }

  public getIceConfig(accountId: string): IceConfigView {
    const iceServers: IceServerView[] = [];
    if (this.config.stunUrls.length > 0) {
      iceServers.push({ urls: [...this.config.stunUrls] });
    }
    let mediaRelayConfigured = false;
    if (
      this.config.turnUrls.length > 0 &&
      this.config.turnSharedSecret.length > 0
    ) {
      const expiry = Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SECS;
      const username = `${expiry}:${accountId}`;
      const credential = crypto
        .createHmac("sha1", this.config.turnSharedSecret)
        .update(username)
        .digest("base64");
      iceServers.push({
        urls: [...this.config.turnUrls],
        username,
        credential,
      });
      mediaRelayConfigured = true;
    }
    return {
      ice_servers: iceServers,
      media_relay_configured: mediaRelayConfigured,
      ttl_secs: TURN_CREDENTIAL_TTL_SECS,
    };
  }

  public listActiveSessions(
    actorId: string,
    slugInput: string,
  ): VoiceSessionView[] {
    const slug = validateSlug(slugInput);
    const communityId = this.store.communityIdBySlug.get(slug);
    if (!communityId) throw this.notFound();
    const community = this.store.communities.get(communityId);
    if (!community || community.status !== "active") throw this.notFound();
    if (
      !this.store.communityMembers.has(
        this.store.memberKey(community.id, actorId),
      )
    ) {
      throw this.notFound();
    }

    const sessions: VoiceSessionView[] = [];
    for (const session of this.store.voiceSessions.values()) {
      if (session.community_id !== community.id) continue;
      if (
        !evaluateChannelPermissionInStore(
          this.store,
          community.id,
          session.channel_id,
          actorId,
          VIEW_CHANNEL,
        )
      ) {
        continue;
      }
      sessions.push(this.buildSessionView(session));
    }
    sessions.sort((a, b) => a.created_at.localeCompare(b.created_at));
    return sessions;
  }

  public getSession(
    actorId: string,
    slugInput: string,
    channelId: string,
  ): VoiceSessionView | null {
    const { channel } = this.resolveVoiceChannel(actorId, slugInput, channelId);
    const session = this.store.voiceSessions.get(channel.id);
    if (!session) return null;
    return this.buildSessionView(session);
  }

  public join(
    actorId: string,
    slugInput: string,
    channelId: string,
    connectionId: string | null,
    initialState: VoiceStateInput = {},
  ): VoiceJoinResult {
    const { community, channel } = this.resolveVoiceChannel(
      actorId,
      slugInput,
      channelId,
    );
    if (
      !evaluateChannelPermissionInStore(
        this.store,
        community.id,
        channel.id,
        actorId,
        CONNECT,
      )
    ) {
      throw this.forbidden("missing CONNECT permission for voice channel");
    }
    if (this.store.getActiveTimeout(community.id, actorId)) {
      throw this.forbidden("member is currently timed out in this workspace");
    }

    const canSpeak = evaluateChannelPermissionInStore(
      this.store,
      community.id,
      channel.id,
      actorId,
      SPEAK,
    );
    const canModerate = evaluateChannelPermissionInStore(
      this.store,
      community.id,
      channel.id,
      actorId,
      MANAGE_MEMBERS,
    );

    const existingKey = this.store.voiceParticipantKey(channel.id, actorId);
    const existingSelf = this.store.voiceParticipants.get(existingKey);

    // Count active participants excluding caller.
    let activeCount = 0;
    for (const p of this.store.voiceParticipants.values()) {
      if (p.channel_id === channel.id && p.account_id !== actorId) {
        activeCount += 1;
      }
    }
    if (activeCount >= this.config.maxParticipantsPerChannel) {
      throw DriftApiError.conflict(
        "voice_channel_full",
        "voice channel has reached maximum participant capacity",
      );
    }

    const selfDeafened = initialState.self_deafened ?? existingSelf?.self_deafened ?? false;
    const requestedMuted =
      selfDeafened || (initialState.self_muted ?? existingSelf?.self_muted ?? !canSpeak);
    const requestedVideo =
      initialState.video_enabled ?? existingSelf?.video_enabled ?? false;
    const requestedScreen =
      initialState.screen_sharing ?? existingSelf?.screen_sharing ?? false;

    if (!canSpeak && (!requestedMuted || requestedVideo || requestedScreen)) {
      throw this.forbidden("missing SPEAK permission for voice transmission");
    }
    if (
      existingSelf?.server_muted &&
      (!requestedMuted || requestedVideo || requestedScreen)
    ) {
      throw this.forbidden("participant is server-muted in this voice channel");
    }

    let leftPrevious: VoiceLeaveResult | null = null;
    const prevChannelId = this.store.voiceChannelByAccount.get(actorId);
    if (prevChannelId && prevChannelId !== channel.id) {
      leftPrevious = this.removeParticipant(
        prevChannelId,
        actorId,
        actorId,
        "voice.participant.left",
      );
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const leaseExpiresAt = new Date(nowMs + VOICE_LEASE_MS).toISOString();

    let session = this.store.voiceSessions.get(channel.id);
    if (!session) {
      session = {
        id: crypto.randomUUID(),
        community_id: community.id,
        channel_id: channel.id,
        region: this.config.region,
        media_mode: "mesh",
        max_participants: this.config.maxParticipantsPerChannel,
        created_at: now,
        updated_at: now,
      };
      this.store.voiceSessions.set(channel.id, session);
      this.store.recordAudit({
        scope: "voice",
        action: "voice.session.started",
        actor_id: actorId,
        target_id: session.id,
        community_id: community.id,
        channel_id: channel.id,
        metadata: { session_id: session.id, region: session.region },
      });
    } else {
      session.updated_at = now;
    }

    const participant: VoiceParticipantRecord = existingSelf
      ? {
          ...existingSelf,
          connection_id: connectionId ?? existingSelf.connection_id,
          self_muted: requestedMuted,
          self_deafened: selfDeafened,
          video_enabled: requestedVideo,
          screen_sharing: requestedScreen,
          updated_at: now,
          lease_expires_at: leaseExpiresAt,
        }
      : {
          session_id: session.id,
          community_id: community.id,
          channel_id: channel.id,
          account_id: actorId,
          connection_id: connectionId,
          self_muted: requestedMuted,
          self_deafened: selfDeafened,
          video_enabled: requestedVideo,
          screen_sharing: requestedScreen,
          server_muted: false,
          server_deafened: false,
          joined_at: now,
          updated_at: now,
          lease_expires_at: leaseExpiresAt,
        };

    this.store.voiceParticipants.set(existingKey, participant);
    this.store.voiceChannelByAccount.set(actorId, channel.id);

    if (!existingSelf) {
      this.store.recordAudit({
        scope: "voice",
        action: "voice.participant.joined",
        actor_id: actorId,
        target_id: actorId,
        community_id: community.id,
        channel_id: channel.id,
        metadata: { session_id: session.id },
      });
    }

    return {
      session: this.buildSessionView(session),
      participant: this.toParticipantView(participant),
      left_previous: leftPrevious,
      ice_config: this.getIceConfig(actorId),
      self_permissions: {
        can_connect: true,
        can_speak: canSpeak && !participant.server_muted,
        can_moderate: canModerate,
      },
    };
  }

  public leave(
    actorId: string,
    slugInput: string,
    channelId: string,
  ): VoiceLeaveResult {
    const { channel } = this.resolveVoiceChannel(actorId, slugInput, channelId);
    const result = this.removeParticipant(
      channel.id,
      actorId,
      actorId,
      "voice.participant.left",
    );
    if (!result) throw this.notFound();
    return result;
  }

  public leaveByChannelId(
    actorId: string,
    channelId: string,
    reasonAction = "voice.participant.left",
  ): VoiceLeaveResult | null {
    return this.removeParticipant(channelId, actorId, actorId, reasonAction);
  }

  public leaveByConnectionId(connectionId: string): VoiceLeaveResult[] {
    const matches: Array<{ channelId: string; accountId: string }> = [];
    for (const p of this.store.voiceParticipants.values()) {
      if (p.connection_id === connectionId) {
        matches.push({ channelId: p.channel_id, accountId: p.account_id });
      }
    }
    const results: VoiceLeaveResult[] = [];
    for (const m of matches) {
      const removed = this.removeParticipant(
        m.channelId,
        m.accountId,
        m.accountId,
        "voice.participant.disconnected",
      );
      if (removed) results.push(removed);
    }
    return results;
  }

  public updateState(
    actorId: string,
    channelId: string,
    input: VoiceStateInput,
    slugInput?: string,
  ): VoiceParticipantView {
    if (slugInput !== undefined) {
      this.resolveVoiceChannel(actorId, slugInput, channelId);
    }
    const key = this.store.voiceParticipantKey(channelId, actorId);
    const participant = this.store.voiceParticipants.get(key);
    if (!participant || !this.isParticipantActive(participant)) {
      throw this.notFound();
    }

    const canSpeak = evaluateChannelPermissionInStore(
      this.store,
      participant.community_id,
      participant.channel_id,
      actorId,
      SPEAK,
    );

    const selfDeafened = input.self_deafened ?? participant.self_deafened;
    const selfMuted =
      selfDeafened || (input.self_muted ?? participant.self_muted);
    const videoEnabled = input.video_enabled ?? participant.video_enabled;
    const screenSharing = input.screen_sharing ?? participant.screen_sharing;

    if (!canSpeak && (!selfMuted || videoEnabled || screenSharing)) {
      throw this.forbidden("missing SPEAK permission for voice transmission");
    }
    if (
      participant.server_muted &&
      (!selfMuted || videoEnabled || screenSharing)
    ) {
      throw this.forbidden("participant is server-muted in this voice channel");
    }

    const nowMs = Date.now();
    participant.self_muted = selfMuted;
    participant.self_deafened = selfDeafened;
    participant.video_enabled = videoEnabled;
    participant.screen_sharing = screenSharing;
    participant.updated_at = new Date(nowMs).toISOString();
    participant.lease_expires_at = new Date(nowMs + VOICE_LEASE_MS).toISOString();

    return this.toParticipantView(participant);
  }

  public refreshLease(actorId: string, channelId: string): VoiceParticipantView {
    const key = this.store.voiceParticipantKey(channelId, actorId);
    const participant = this.store.voiceParticipants.get(key);
    if (!participant || !this.isParticipantActive(participant)) {
      throw this.notFound();
    }
    const nowMs = Date.now();
    participant.updated_at = new Date(nowMs).toISOString();
    participant.lease_expires_at = new Date(nowMs + VOICE_LEASE_MS).toISOString();
    return this.toParticipantView(participant);
  }

  public moderateParticipant(
    actorId: string,
    slugInput: string,
    channelId: string,
    usernameInput: string,
    input: VoiceModerationInput,
  ): {
    updated: VoiceParticipantView | null;
    kicked: VoiceLeaveResult | null;
  } {
    const { community, channel } = this.resolveVoiceChannel(
      actorId,
      slugInput,
      channelId,
    );
    const canModerate =
      evaluateChannelPermissionInStore(
        this.store,
        community.id,
        channel.id,
        actorId,
        MANAGE_MEMBERS,
      ) ||
      evaluateChannelPermissionInStore(
        this.store,
        community.id,
        channel.id,
        actorId,
        ADMINISTRATOR,
      );
    if (!canModerate) {
      throw this.forbidden("missing MANAGE_MEMBERS permission to moderate voice");
    }

    const targetId = this.store.accountIdByUsername.get(
      usernameInput.trim().toLowerCase(),
    );
    if (!targetId) throw this.notFound();
    if (targetId === community.owner_id && actorId !== community.owner_id) {
      throw this.forbidden("cannot moderate the community owner");
    }

    const key = this.store.voiceParticipantKey(channel.id, targetId);
    const participant = this.store.voiceParticipants.get(key);
    if (!participant) throw this.notFound();

    if (input.kick) {
      const kicked = this.removeParticipant(
        channel.id,
        targetId,
        actorId,
        "voice.participant.kicked",
      );
      return { updated: null, kicked };
    }

    const nowMs = Date.now();
    if (input.server_muted !== undefined) {
      participant.server_muted = input.server_muted;
      if (input.server_muted) {
        participant.video_enabled = false;
        participant.screen_sharing = false;
      }
    }
    if (input.server_deafened !== undefined) {
      participant.server_deafened = input.server_deafened;
      if (input.server_deafened) {
        participant.server_muted = true;
        participant.video_enabled = false;
        participant.screen_sharing = false;
      }
    }
    participant.updated_at = new Date(nowMs).toISOString();

    this.store.recordAudit({
      scope: "voice",
      action: "voice.participant.moderated",
      actor_id: actorId,
      target_id: targetId,
      community_id: community.id,
      channel_id: channel.id,
      metadata: {
        session_id: participant.session_id,
        server_muted: participant.server_muted,
        server_deafened: participant.server_deafened,
      },
    });

    return { updated: this.toParticipantView(participant), kicked: null };
  }

  public validateSignal(
    senderAccountId: string,
    channelId: string,
    targetAccountId: string,
    signalTypeRaw: string,
    payloadRaw: unknown,
  ): ValidatedVoiceSignal {
    if (!isValidUuid(channelId) || !isValidUuid(targetAccountId)) {
      throw DriftApiError.invalidRequest(
        "channel_id and target_account_id must be valid UUIDs",
      );
    }
    const normalizedChannelId = channelId.toLowerCase();
    const normalizedTargetId = targetAccountId.toLowerCase();
    if (normalizedTargetId === senderAccountId) {
      throw DriftApiError.invalidRequest("cannot signal yourself");
    }

    const signalType = validateVoiceSignalType(signalTypeRaw);
    const payload = sanitizeSignalPayload(signalType, payloadRaw);

    const sender = this.store.voiceParticipants.get(
      this.store.voiceParticipantKey(normalizedChannelId, senderAccountId),
    );
    const target = this.store.voiceParticipants.get(
      this.store.voiceParticipantKey(normalizedChannelId, normalizedTargetId),
    );
    if (
      !sender ||
      !target ||
      sender.session_id !== target.session_id ||
      !this.isParticipantActive(sender) ||
      !this.isParticipantActive(target)
    ) {
      throw this.notFound();
    }

    return {
      session_id: sender.session_id,
      community_id: sender.community_id,
      channel_id: normalizedChannelId,
      sender_account_id: senderAccountId,
      target_account_id: normalizedTargetId,
      signal_type: signalType,
      payload,
    };
  }

  public getParticipantChannelIdsForCommunity(communityId: string): string[] {
    const ids = new Set<string>();
    for (const s of this.store.voiceSessions.values()) {
      if (s.community_id === communityId) ids.add(s.channel_id);
    }
    return [...ids];
  }

  public listChannelParticipantIds(channelId: string): string[] {
    const ids: string[] = [];
    for (const p of this.store.voiceParticipants.values()) {
      if (p.channel_id === channelId) ids.push(p.account_id);
    }
    return ids;
  }

  public revalidateChannel(channelId: string): VoiceLeaveResult[] {
    const removed: VoiceLeaveResult[] = [];
    for (const p of [...this.store.voiceParticipants.values()]) {
      if (p.channel_id !== channelId) continue;
      if (!this.isParticipantActive(p)) {
        const res = this.removeParticipant(
          channelId,
          p.account_id,
          null,
          "voice.participant.revoked",
        );
        if (res) removed.push(res);
      }
    }
    return removed;
  }

  public evictMember(communityId: string, accountId: string): VoiceLeaveResult[] {
    const removed: VoiceLeaveResult[] = [];
    for (const p of [...this.store.voiceParticipants.values()]) {
      if (p.community_id === communityId && p.account_id === accountId) {
        const res = this.removeParticipant(
          p.channel_id,
          p.account_id,
          null,
          "voice.participant.evicted",
        );
        if (res) removed.push(res);
      }
    }
    return removed;
  }

  public evictCommunity(communityId: string): VoiceLeaveResult[] {
    const removed: VoiceLeaveResult[] = [];
    for (const p of [...this.store.voiceParticipants.values()]) {
      if (p.community_id === communityId) {
        const res = this.removeParticipant(
          p.channel_id,
          p.account_id,
          null,
          "voice.participant.evicted",
        );
        if (res) removed.push(res);
      }
    }
    return removed;
  }

  public sweepExpiredLeases(): VoiceLeaveResult[] {
    const now = Date.now();
    const removed: VoiceLeaveResult[] = [];
    for (const p of [...this.store.voiceParticipants.values()]) {
      if (Date.parse(p.lease_expires_at) <= now || !this.isParticipantActive(p)) {
        const res = this.removeParticipant(
          p.channel_id,
          p.account_id,
          null,
          "voice.participant.lease_expired",
        );
        if (res) removed.push(res);
      }
    }
    return removed;
  }
}
