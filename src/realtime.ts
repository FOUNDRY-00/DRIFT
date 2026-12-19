import crypto from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { canViewChannelInStore } from "./channels.js";
import { API_VERSION } from "./config.js";
import { DriftApiError, isRecord, isValidUuid } from "./errors.js";
import { IdentityService, hashBearerToken } from "./identity.js";
import type { NotificationService, NotificationView } from "./notifications.js";
import {
  PresenceView,
  ProfileService,
  filterPresenceForViewer,
} from "./profiles.js";
import { InMemoryStore } from "./store.js";
import {
  ValidatedVoiceSignal,
  VoiceLeaveResult,
  VoiceParticipantView,
  VoiceService,
  VoiceStateInput,
} from "./voice.js";

export const REALTIME_PATH = "/api/v1/realtime";
export const REALTIME_PROTOCOL_VERSION = "v1";
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const HANDSHAKE_TIMEOUT_MS = 10_000;
export const MAX_FRAME_BYTES = 16 * 1024;
export const MAX_GLOBAL_CONNECTIONS = 1000;
export const MAX_CONNECTIONS_PER_ACCOUNT = 8;
export const MAX_BUFFERED_BYTES = 256 * 1024;
export const MAX_SUBSCRIPTIONS_PER_CONNECTION = 200;
export const RATE_LIMIT_WINDOW_MS = 10_000;
export const RATE_LIMIT_MAX_FRAMES = 30;
export const REPLAY_BUFFER_SIZE = 1024;
export const RESUME_SESSION_TTL_MS = 5 * 60 * 1000;

export const WS_CLOSE = {
  INVALID_PAYLOAD: 4000,
  UNAUTHORIZED: 4001,
  HANDSHAKE_TIMEOUT: 4002,
  FORBIDDEN: 4003,
  CONNECTION_LIMIT: 4004,
  RATE_LIMITED: 4008,
  SLOW_CONSUMER: 4009,
  SERVER_SHUTDOWN: 4010,
} as const;

export interface RealtimeEnvelope {
  op: "dispatch";
  v: "v1";
  event_id: string;
  seq: number;
  origin_node: string;
  topic: string;
  timestamp: string;
  correlation_id: string | null;
  community_id: string | null;
  channel_id: string | null;
  /** Internal routing hint — stripped before transmitting to clients. */
  target_account_ids: string[] | null;
  data: Record<string, unknown>;
}

export interface ClientDispatchEnvelope {
  op: "dispatch";
  v: "v1";
  event_id: string;
  seq: number;
  topic: string;
  timestamp: string;
  correlation_id: string | null;
  community_id: string | null;
  channel_id: string | null;
  data: Record<string, unknown>;
}

/**
 * Multi-node coordination contract. Phase 08 ships InProcessRealtimeBroker;
 * multi-node deployments can substitute a Redis/NATS/Postgres LISTEN-NOTIFY
 * adapter behind this interface without changing gateway logic.
 */
export interface RealtimeBroker {
  readonly nodeId: string;
  publish(envelope: RealtimeEnvelope): void;
  subscribe(handler: (envelope: RealtimeEnvelope) => void): () => void;
}

export class InProcessRealtimeBroker implements RealtimeBroker {
  public readonly nodeId: string;
  private readonly listeners = new Set<(envelope: RealtimeEnvelope) => void>();
  private publishedTotal = 0;

  constructor(nodeId = `drift-node-${crypto.randomUUID().slice(0, 8)}`) {
    this.nodeId = nodeId;
  }

  public publish(envelope: RealtimeEnvelope): void {
    this.publishedTotal += 1;
    for (const listener of this.listeners) {
      listener(envelope);
    }
  }

  public getPublishedTotal(): number {
    return this.publishedTotal;
  }

  public subscribe(handler: (envelope: RealtimeEnvelope) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
}

interface ConnectionState {
  id: string;
  ws: WebSocket;
  authenticated: boolean;
  accountId: string | null;
  username: string | null;
  sessionHash: string | null;
  resumeId: string | null;
  lastAckSeq: number;
  isAlive: boolean;
  connectedAt: number;
  handshakeTimer: NodeJS.Timeout | null;
  frameTimestamps: number[];
  channelSubscriptions: Set<string>;
  communitySubscriptions: Set<string>;
}

interface ResumeSessionRecord {
  accountId: string;
  sessionHash: string;
  channelSubscriptions: Set<string>;
  communitySubscriptions: Set<string>;
  expiresAt: number;
}

export interface RealtimeStatusView {
  protocol_version: string;
  node_id: string;
  path: string;
  heartbeat_interval_ms: number;
  max_frame_bytes: number;
  max_connections_per_account: number;
  max_global_connections: number;
  replay_buffer_size: number;
  active_sequence: number;
  caller_connections: number;
  global_connections: number;
}

function stripInternal(envelope: RealtimeEnvelope): ClientDispatchEnvelope {
  return {
    op: envelope.op,
    v: envelope.v,
    event_id: envelope.event_id,
    seq: envelope.seq,
    topic: envelope.topic,
    timestamp: envelope.timestamp,
    correlation_id: envelope.correlation_id,
    community_id: envelope.community_id,
    channel_id: envelope.channel_id,
    data: envelope.data,
  };
}

function extractHeaderBearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") return null;
  const idx = header.indexOf(" ");
  if (idx === -1) return null;
  const scheme = header.slice(0, idx);
  const token = header.slice(idx + 1);
  if (
    scheme.toLowerCase() !== "bearer" ||
    token.length === 0 ||
    token.includes(" ")
  ) {
    return null;
  }
  return token;
}

export class RealtimeGateway {
  private readonly store: InMemoryStore;
  private readonly identity: IdentityService;
  private readonly profiles: ProfileService;
  private readonly voice: VoiceService | null;
  private readonly notifications: NotificationService | null;
  private readonly broker: RealtimeBroker;
  private readonly wss: WebSocketServer;
  private readonly unsubscribeBroker: () => void;

  private readonly connections = new Map<string, ConnectionState>();
  private readonly connectionsByAccount = new Map<string, Set<string>>();
  private readonly channelSubscribers = new Map<string, Set<string>>();
  private readonly communitySubscribers = new Map<string, Set<string>>();
  private readonly resumeSessions = new Map<string, ResumeSessionRecord>();

  private sequence = 0;
  private readonly replayBuffer: RealtimeEnvelope[] = [];
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private attachedServer: Server | null = null;
  private upgradeHandler:
    | ((req: IncomingMessage, socket: Duplex, head: Buffer) => void)
    | null = null;

  constructor(options: {
    store: InMemoryStore;
    identity: IdentityService;
    profiles: ProfileService;
    voice?: VoiceService;
    notifications?: NotificationService;
    broker?: RealtimeBroker;
  }) {
    this.store = options.store;
    this.identity = options.identity;
    this.profiles = options.profiles;
    this.voice = options.voice ?? null;
    this.notifications = options.notifications ?? null;
    this.broker = options.broker ?? new InProcessRealtimeBroker();

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_FRAME_BYTES,
      perMessageDeflate: false,
    });

    this.wss.on("connection", (ws, req) => {
      this.handleConnection(ws, req);
    });

    this.unsubscribeBroker = this.broker.subscribe((envelope) => {
      this.onBrokerEnvelope(envelope);
    });

    this.heartbeatTimer = setInterval(() => {
      this.sweepConnections();
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref();
  }

  public attach(server: Server): void {
    if (this.attachedServer) return;
    this.attachedServer = server;

    this.upgradeHandler = (req, socket, head) => {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      } catch {
        socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      if (url.pathname !== REALTIME_PATH) {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      // Reject bearer tokens passed in query strings to prevent access-log leakage.
      if (url.searchParams.has("token") || url.searchParams.has("access_token")) {
        socket.write(
          "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n" +
            JSON.stringify({
              error: {
                code: "invalid_request",
                message:
                  "bearer tokens must not be sent in query parameters; use Authorization header or identify frame",
              },
            }),
        );
        socket.destroy();
        return;
      }

      if (this.connections.size >= MAX_GLOBAL_CONNECTIONS) {
        socket.write(
          "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n",
        );
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit("connection", ws, req);
      });
    };

    server.on("upgrade", this.upgradeHandler);
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const conn: ConnectionState = {
      id: crypto.randomUUID(),
      ws,
      authenticated: false,
      accountId: null,
      username: null,
      sessionHash: null,
      resumeId: null,
      lastAckSeq: this.sequence,
      isAlive: true,
      connectedAt: Date.now(),
      handshakeTimer: null,
      frameTimestamps: [],
      channelSubscriptions: new Set(),
      communitySubscriptions: new Set(),
    };

    this.connections.set(conn.id, conn);

    ws.on("pong", () => {
      conn.isAlive = true;
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        this.sendError(conn, "invalid_frame", "binary frames are not supported");
        ws.close(WS_CLOSE.INVALID_PAYLOAD, "binary frames not supported");
        return;
      }
      this.handleInboundFrame(conn, data.toString("utf8"));
    });

    ws.on("close", () => {
      this.cleanupConnection(conn);
    });

    ws.on("error", () => {
      this.cleanupConnection(conn);
    });

    // Send protocol hello frame immediately.
    this.sendRaw(conn, {
      op: "hello",
      v: REALTIME_PROTOCOL_VERSION,
      node_id: this.broker.nodeId,
      connection_id: conn.id,
      heartbeat_interval_ms: HEARTBEAT_INTERVAL_MS,
      max_frame_bytes: MAX_FRAME_BYTES,
      latest_seq: this.sequence,
    });

    // Allow header-based authentication during upgrade if provided.
    const headerToken = extractHeaderBearer(req);
    if (headerToken !== null) {
      this.authenticateConnection(conn, headerToken, null);
      return;
    }

    conn.handshakeTimer = setTimeout(() => {
      if (!conn.authenticated) {
        this.sendError(
          conn,
          "handshake_timeout",
          "authentication required within handshake timeout",
        );
        conn.ws.close(WS_CLOSE.HANDSHAKE_TIMEOUT, "handshake timeout");
      }
    }, HANDSHAKE_TIMEOUT_MS);
    conn.handshakeTimer.unref();
  }

  private checkRateLimit(conn: ConnectionState): boolean {
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    while (
      conn.frameTimestamps.length > 0 &&
      conn.frameTimestamps[0] < cutoff
    ) {
      conn.frameTimestamps.shift();
    }
    if (conn.frameTimestamps.length >= RATE_LIMIT_MAX_FRAMES) {
      return false;
    }
    conn.frameTimestamps.push(now);
    return true;
  }

  private handleInboundFrame(conn: ConnectionState, raw: string): void {
    if (!this.checkRateLimit(conn)) {
      this.sendError(
        conn,
        "rate_limited",
        "inbound frame rate limit exceeded",
      );
      conn.ws.close(WS_CLOSE.RATE_LIMITED, "rate limit exceeded");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.sendError(conn, "invalid_json", "frame must be valid JSON");
      return;
    }

    if (!isRecord(parsed) || typeof parsed.op !== "string") {
      this.sendError(conn, "invalid_frame", "frame must include string 'op'");
      return;
    }

    const requestId =
      typeof parsed.request_id === "string" ? parsed.request_id : undefined;

    switch (parsed.op) {
      case "heartbeat": {
        conn.isAlive = true;
        this.sendRaw(conn, {
          op: "heartbeat_ack",
          v: REALTIME_PROTOCOL_VERSION,
          request_id: requestId ?? null,
          seq: this.sequence,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      case "identify": {
        if (conn.authenticated) {
          this.sendError(
            conn,
            "already_authenticated",
            "connection is already authenticated",
            requestId,
          );
          return;
        }
        if (typeof parsed.token !== "string" || parsed.token.length === 0) {
          this.sendError(
            conn,
            "invalid_session",
            "identify requires a valid bearer token",
            requestId,
          );
          conn.ws.close(WS_CLOSE.UNAUTHORIZED, "invalid session");
          return;
        }
        this.authenticateConnection(conn, parsed.token, requestId ?? null);
        return;
      }

      case "resume": {
        if (conn.authenticated) {
          this.sendError(
            conn,
            "already_authenticated",
            "connection is already authenticated",
            requestId,
          );
          return;
        }
        if (
          typeof parsed.token !== "string" ||
          typeof parsed.session_id !== "string" ||
          typeof parsed.last_seq !== "number" ||
          !Number.isInteger(parsed.last_seq) ||
          parsed.last_seq < 0
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "resume requires token, session_id, and non-negative integer last_seq",
            requestId,
          );
          return;
        }
        this.handleResume(
          conn,
          parsed.token,
          parsed.session_id,
          parsed.last_seq,
          requestId ?? null,
        );
        return;
      }

      default:
        break;
    }

    if (!conn.authenticated || !conn.accountId || !conn.sessionHash) {
      this.sendError(
        conn,
        "invalid_session",
        "authenticate with identify before sending commands",
        requestId,
      );
      return;
    }

    // Re-validate session liveness on every command frame.
    if (!this.isSessionHashActive(conn.sessionHash)) {
      this.sendError(
        conn,
        "invalid_session",
        "session is invalid or expired",
        requestId,
      );
      conn.ws.close(WS_CLOSE.UNAUTHORIZED, "session revoked");
      return;
    }

    switch (parsed.op) {
      case "ack": {
        if (
          typeof parsed.seq !== "number" ||
          !Number.isInteger(parsed.seq) ||
          parsed.seq < 0
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "ack requires non-negative integer seq",
            requestId,
          );
          return;
        }
        if (parsed.seq > conn.lastAckSeq && parsed.seq <= this.sequence) {
          conn.lastAckSeq = parsed.seq;
        }
        return;
      }

      case "channel.subscribe": {
        if (
          typeof parsed.community_slug !== "string" ||
          typeof parsed.channel_id !== "string" ||
          !isValidUuid(parsed.channel_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "channel.subscribe requires community_slug and channel_id UUID",
            requestId,
          );
          return;
        }
        this.subscribeChannel(
          conn,
          parsed.community_slug,
          parsed.channel_id.toLowerCase(),
          requestId ?? null,
        );
        return;
      }

      case "channel.unsubscribe": {
        if (
          typeof parsed.channel_id !== "string" ||
          !isValidUuid(parsed.channel_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "channel.unsubscribe requires channel_id UUID",
            requestId,
          );
          return;
        }
        this.unsubscribeChannel(conn, parsed.channel_id.toLowerCase());
        this.sendRaw(conn, {
          op: "channel.unsubscribed",
          v: REALTIME_PROTOCOL_VERSION,
          request_id: requestId ?? null,
          channel_id: parsed.channel_id.toLowerCase(),
        });
        return;
      }

      case "community.subscribe": {
        if (typeof parsed.community_slug !== "string") {
          this.sendError(
            conn,
            "invalid_request",
            "community.subscribe requires community_slug",
            requestId,
          );
          return;
        }
        this.subscribeCommunity(conn, parsed.community_slug, requestId ?? null);
        return;
      }

      case "community.unsubscribe": {
        if (
          typeof parsed.community_id !== "string" ||
          !isValidUuid(parsed.community_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "community.unsubscribe requires community_id UUID",
            requestId,
          );
          return;
        }
        this.unsubscribeCommunity(conn, parsed.community_id.toLowerCase());
        this.sendRaw(conn, {
          op: "community.unsubscribed",
          v: REALTIME_PROTOCOL_VERSION,
          request_id: requestId ?? null,
          community_id: parsed.community_id.toLowerCase(),
        });
        return;
      }

      case "presence.update": {
        if (typeof parsed.state !== "string") {
          this.sendError(
            conn,
            "invalid_request",
            "presence.update requires string state",
            requestId,
          );
          return;
        }
        const activity =
          parsed.activity === undefined || parsed.activity === null
            ? null
            : typeof parsed.activity === "string"
              ? parsed.activity
              : undefined;
        if (activity === undefined) {
          this.sendError(
            conn,
            "invalid_request",
            "activity must be a string or null",
            requestId,
          );
          return;
        }
        try {
          const updated = this.profiles.setPresence(
            conn.accountId,
            parsed.state,
            activity,
          );
          this.publishPresenceUpdate(conn.accountId, updated);
          this.sendRaw(conn, {
            op: "presence.ack",
            v: REALTIME_PROTOCOL_VERSION,
            request_id: requestId ?? null,
            presence: updated,
          });
        } catch (err) {
          this.sendError(
            conn,
            "invalid_request",
            err instanceof Error ? err.message : "presence update failed",
            requestId,
          );
        }
        return;
      }

      case "voice.join": {
        if (!this.voice) {
          this.sendError(conn, "unavailable", "voice gateway is unavailable", requestId);
          return;
        }
        if (
          typeof parsed.community_slug !== "string" ||
          typeof parsed.channel_id !== "string" ||
          !isValidUuid(parsed.channel_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "voice.join requires community_slug and channel_id UUID",
            requestId,
          );
          return;
        }
        const initial: VoiceStateInput = {};
        if (parsed.self_muted !== undefined) {
          if (typeof parsed.self_muted !== "boolean") {
            this.sendError(conn, "invalid_request", "self_muted must be boolean", requestId);
            return;
          }
          initial.self_muted = parsed.self_muted;
        }
        if (parsed.self_deafened !== undefined) {
          if (typeof parsed.self_deafened !== "boolean") {
            this.sendError(conn, "invalid_request", "self_deafened must be boolean", requestId);
            return;
          }
          initial.self_deafened = parsed.self_deafened;
        }
        if (parsed.video_enabled !== undefined) {
          if (typeof parsed.video_enabled !== "boolean") {
            this.sendError(conn, "invalid_request", "video_enabled must be boolean", requestId);
            return;
          }
          initial.video_enabled = parsed.video_enabled;
        }
        if (parsed.screen_sharing !== undefined) {
          if (typeof parsed.screen_sharing !== "boolean") {
            this.sendError(conn, "invalid_request", "screen_sharing must be boolean", requestId);
            return;
          }
          initial.screen_sharing = parsed.screen_sharing;
        }
        try {
          const joined = this.voice.join(
            conn.accountId,
            parsed.community_slug,
            parsed.channel_id.toLowerCase(),
            conn.id,
            initial,
          );
          if (joined.left_previous) {
            this.publishVoiceLeave(joined.left_previous);
          }
          this.publishVoiceJoin(joined.participant, joined.session.id);
          this.sendRaw(conn, {
            op: "voice.joined",
            v: REALTIME_PROTOCOL_VERSION,
            request_id: requestId ?? null,
            session: joined.session,
            participant: joined.participant,
            ice_config: joined.ice_config,
            self_permissions: joined.self_permissions,
          });
        } catch (err) {
          this.sendVoiceError(conn, err, requestId);
        }
        return;
      }

      case "voice.leave": {
        if (!this.voice) {
          this.sendError(conn, "unavailable", "voice gateway is unavailable", requestId);
          return;
        }
        if (
          typeof parsed.channel_id !== "string" ||
          !isValidUuid(parsed.channel_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "voice.leave requires channel_id UUID",
            requestId,
          );
          return;
        }
        const channelId = parsed.channel_id.toLowerCase();
        const left = this.voice.leaveByChannelId(conn.accountId, channelId);
        if (!left) {
          this.sendError(conn, "not_found", "voice session was not found", requestId);
          return;
        }
        this.publishVoiceLeave(left);
        this.sendRaw(conn, {
          op: "voice.left",
          v: REALTIME_PROTOCOL_VERSION,
          request_id: requestId ?? null,
          channel_id: channelId,
          session_id: left.session_id,
          session_ended: left.session_ended,
        });
        return;
      }

      case "voice.heartbeat": {
        if (!this.voice) {
          this.sendError(conn, "unavailable", "voice gateway is unavailable", requestId);
          return;
        }
        if (
          typeof parsed.channel_id !== "string" ||
          !isValidUuid(parsed.channel_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "voice.heartbeat requires channel_id UUID",
            requestId,
          );
          return;
        }
        try {
          const updated = this.voice.refreshLease(
            conn.accountId,
            parsed.channel_id.toLowerCase(),
          );
          this.sendRaw(conn, {
            op: "voice.heartbeat_ack",
            v: REALTIME_PROTOCOL_VERSION,
            request_id: requestId ?? null,
            channel_id: updated.channel_id,
            lease_expires_at: updated.lease_expires_at,
          });
        } catch (err) {
          this.sendVoiceError(conn, err, requestId);
        }
        return;
      }

      case "voice.state.update": {
        if (!this.voice) {
          this.sendError(conn, "unavailable", "voice gateway is unavailable", requestId);
          return;
        }
        if (
          typeof parsed.channel_id !== "string" ||
          !isValidUuid(parsed.channel_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "voice.state.update requires channel_id UUID",
            requestId,
          );
          return;
        }
        const update: VoiceStateInput = {};
        for (const field of [
          "self_muted",
          "self_deafened",
          "video_enabled",
          "screen_sharing",
        ] as const) {
          if (parsed[field] !== undefined) {
            if (typeof parsed[field] !== "boolean") {
              this.sendError(
                conn,
                "invalid_request",
                `${field} must be a boolean`,
                requestId,
              );
              return;
            }
            update[field] = parsed[field];
          }
        }
        try {
          const updated = this.voice.updateState(
            conn.accountId,
            parsed.channel_id.toLowerCase(),
            update,
          );
          this.publishVoiceParticipantUpdated(updated);
          this.sendRaw(conn, {
            op: "voice.state.ack",
            v: REALTIME_PROTOCOL_VERSION,
            request_id: requestId ?? null,
            participant: updated,
          });
        } catch (err) {
          this.sendVoiceError(conn, err, requestId);
        }
        return;
      }

      case "voice.signal": {
        if (!this.voice) {
          this.sendError(conn, "unavailable", "voice gateway is unavailable", requestId);
          return;
        }
        if (
          typeof parsed.channel_id !== "string" ||
          typeof parsed.target_account_id !== "string" ||
          typeof parsed.signal_type !== "string"
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "voice.signal requires channel_id, target_account_id, signal_type, and payload",
            requestId,
          );
          return;
        }
        try {
          const signal = this.voice.validateSignal(
            conn.accountId,
            parsed.channel_id,
            parsed.target_account_id,
            parsed.signal_type,
            parsed.payload,
          );
          const delivered = this.sendEphemeralVoiceSignal(signal);
          this.sendRaw(conn, {
            op: "voice.signal.ack",
            v: REALTIME_PROTOCOL_VERSION,
            request_id: requestId ?? null,
            delivered,
          });
        } catch (err) {
          this.sendVoiceError(conn, err, requestId);
        }
        return;
      }

      case "notification.read": {
        if (!this.notifications) {
          this.sendError(conn, "unavailable", "notification service is unavailable", requestId);
          return;
        }
        if (
          typeof parsed.notification_id !== "string" ||
          !isValidUuid(parsed.notification_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "notification.read requires notification_id UUID",
            requestId,
          );
          return;
        }
        try {
          const updated = this.notifications.markRead(
            conn.accountId,
            parsed.notification_id.toLowerCase(),
          );
          this.publishUserEvent("notification.read", [conn.accountId], {
            notification_id: updated.id,
            read_at: updated.read_at,
          });
          this.sendRaw(conn, {
            op: "notification.read.ack",
            v: REALTIME_PROTOCOL_VERSION,
            request_id: requestId ?? null,
            notification: updated,
          });
        } catch (err) {
          this.sendVoiceError(conn, err, requestId);
        }
        return;
      }

      case "channel.read": {
        if (!this.notifications) {
          this.sendError(conn, "unavailable", "notification service is unavailable", requestId);
          return;
        }
        if (
          typeof parsed.community_slug !== "string" ||
          typeof parsed.channel_id !== "string" ||
          !isValidUuid(parsed.channel_id)
        ) {
          this.sendError(
            conn,
            "invalid_request",
            "channel.read requires community_slug and channel_id UUID",
            requestId,
          );
          return;
        }
        let lastReadMessageId: string | null | undefined = undefined;
        if (
          parsed.last_read_message_id !== undefined &&
          parsed.last_read_message_id !== null
        ) {
          if (
            typeof parsed.last_read_message_id !== "string" ||
            !isValidUuid(parsed.last_read_message_id)
          ) {
            this.sendError(
              conn,
              "invalid_request",
              "last_read_message_id must be a valid UUID or null",
              requestId,
            );
            return;
          }
          lastReadMessageId = parsed.last_read_message_id.toLowerCase();
        }
        try {
          const state = this.notifications.markChannelRead(
            conn.accountId,
            parsed.community_slug,
            parsed.channel_id.toLowerCase(),
            lastReadMessageId,
          );
          this.publishUserEvent("channel.read.updated", [conn.accountId], {
            ...state,
          });
          this.sendRaw(conn, {
            op: "channel.read.ack",
            v: REALTIME_PROTOCOL_VERSION,
            request_id: requestId ?? null,
            read_state: state,
          });
        } catch (err) {
          this.sendVoiceError(conn, err, requestId);
        }
        return;
      }

      default:
        this.sendError(
          conn,
          "unknown_op",
          `unsupported operation '${parsed.op}'`,
          requestId,
        );
    }
  }

  private authenticateConnection(
    conn: ConnectionState,
    token: string,
    requestId: string | null,
  ): boolean {
    let account;
    let sessionHash: string;
    try {
      account = this.identity.authenticate(token);
      sessionHash = hashBearerToken(token);
    } catch {
      this.sendError(
        conn,
        "invalid_session",
        "session is invalid or expired",
        requestId ?? undefined,
      );
      conn.ws.close(WS_CLOSE.UNAUTHORIZED, "invalid session");
      return false;
    }

    const existing = this.connectionsByAccount.get(account.id);
    if (existing && existing.size >= MAX_CONNECTIONS_PER_ACCOUNT) {
      this.sendError(
        conn,
        "connection_limit_exceeded",
        "maximum concurrent connections reached for this account",
        requestId ?? undefined,
      );
      conn.ws.close(WS_CLOSE.CONNECTION_LIMIT, "account connection limit");
      return false;
    }

    if (conn.handshakeTimer) {
      clearTimeout(conn.handshakeTimer);
      conn.handshakeTimer = null;
    }

    const profile = this.store.profiles.get(account.id);
    const resumeId = crypto.randomUUID();

    conn.authenticated = true;
    conn.accountId = account.id;
    conn.username = profile?.username ?? null;
    conn.sessionHash = sessionHash;
    conn.resumeId = resumeId;
    conn.lastAckSeq = this.sequence;

    let set = this.connectionsByAccount.get(account.id);
    if (!set) {
      set = new Set();
      this.connectionsByAccount.set(account.id, set);
    }
    set.add(conn.id);

    this.resumeSessions.set(resumeId, {
      accountId: account.id,
      sessionHash,
      channelSubscriptions: new Set(),
      communitySubscriptions: new Set(),
      expiresAt: Date.now() + RESUME_SESSION_TTL_MS,
    });

    this.sendRaw(conn, {
      op: "ready",
      v: REALTIME_PROTOCOL_VERSION,
      request_id: requestId,
      session_id: resumeId,
      account: {
        id: account.id,
        display_name: account.display_name,
        username: conn.username,
      },
      latest_seq: this.sequence,
      node_id: this.broker.nodeId,
    });

    return true;
  }

  private handleResume(
    conn: ConnectionState,
    token: string,
    sessionId: string,
    lastSeq: number,
    requestId: string | null,
  ): void {
    const resumeRecord = this.resumeSessions.get(sessionId);
    if (!this.authenticateConnection(conn, token, requestId)) {
      return;
    }
    if (
      !resumeRecord ||
      resumeRecord.expiresAt < Date.now() ||
      resumeRecord.accountId !== conn.accountId ||
      resumeRecord.sessionHash !== conn.sessionHash
    ) {
      this.sendRaw(conn, {
        op: "resume_expired",
        v: REALTIME_PROTOCOL_VERSION,
        request_id: requestId,
        reason: "session_not_resumable",
        latest_seq: this.sequence,
      });
      return;
    }

    const oldestSeq =
      this.replayBuffer.length > 0 ? this.replayBuffer[0].seq : this.sequence + 1;
    if (lastSeq < oldestSeq - 1 || lastSeq > this.sequence) {
      this.sendRaw(conn, {
        op: "resume_expired",
        v: REALTIME_PROTOCOL_VERSION,
        request_id: requestId,
        reason: "sequence_out_of_window",
        oldest_seq: oldestSeq,
        latest_seq: this.sequence,
      });
      return;
    }

    // Re-attach previously authorized subscriptions if still permitted today.
    for (const channelId of resumeRecord.channelSubscriptions) {
      const ch = this.store.channels.get(channelId);
      if (
        ch &&
        conn.accountId &&
        canViewChannelInStore(
          this.store,
          ch.community_id,
          channelId,
          conn.accountId,
        )
      ) {
        this.addChannelSubscription(conn, channelId);
      }
    }
    for (const communityId of resumeRecord.communitySubscriptions) {
      const community = this.store.communities.get(communityId);
      if (
        community &&
        community.status !== "deleted" &&
        conn.accountId &&
        this.store.communityMembers.has(
          this.store.memberKey(communityId, conn.accountId),
        )
      ) {
        this.addCommunitySubscription(conn, communityId);
      }
    }

    // Replay missed envelopes strictly re-checked against current authorization.
    let replayed = 0;
    for (const envelope of this.replayBuffer) {
      if (envelope.seq <= lastSeq) continue;
      if (this.shouldDeliverToConnection(conn, envelope)) {
        this.sendRaw(conn, stripInternal(envelope));
        replayed += 1;
      }
    }

    this.resumeSessions.delete(sessionId);
    this.sendRaw(conn, {
      op: "resumed",
      v: REALTIME_PROTOCOL_VERSION,
      request_id: requestId,
      replayed_count: replayed,
      latest_seq: this.sequence,
    });
  }

  private subscribeChannel(
    conn: ConnectionState,
    slug: string,
    channelId: string,
    requestId: string | null,
  ): void {
    if (!conn.accountId) return;
    const communityId = this.store.communityIdBySlug.get(
      slug.trim().toLowerCase(),
    );
    if (!communityId) {
      this.sendError(
        conn,
        "not_found",
        "channel resource was not found",
        requestId ?? undefined,
      );
      return;
    }
    if (
      !canViewChannelInStore(this.store, communityId, channelId, conn.accountId)
    ) {
      // Non-disclosing not_found mirrors REST channel privacy rules.
      this.sendError(
        conn,
        "not_found",
        "channel resource was not found",
        requestId ?? undefined,
      );
      return;
    }
    if (
      !conn.channelSubscriptions.has(channelId) &&
      conn.channelSubscriptions.size + conn.communitySubscriptions.size >=
        MAX_SUBSCRIPTIONS_PER_CONNECTION
    ) {
      this.sendError(
        conn,
        "subscription_limit",
        "maximum subscriptions reached for this connection",
        requestId ?? undefined,
      );
      return;
    }
    this.addChannelSubscription(conn, channelId);
    this.sendRaw(conn, {
      op: "channel.subscribed",
      v: REALTIME_PROTOCOL_VERSION,
      request_id: requestId,
      community_id: communityId,
      channel_id: channelId,
    });
  }

  private addChannelSubscription(conn: ConnectionState, channelId: string): void {
    conn.channelSubscriptions.add(channelId);
    let set = this.channelSubscribers.get(channelId);
    if (!set) {
      set = new Set();
      this.channelSubscribers.set(channelId, set);
    }
    set.add(conn.id);
    if (conn.resumeId) {
      this.resumeSessions.get(conn.resumeId)?.channelSubscriptions.add(channelId);
    }
  }

  private unsubscribeChannel(conn: ConnectionState, channelId: string): void {
    conn.channelSubscriptions.delete(channelId);
    const set = this.channelSubscribers.get(channelId);
    if (set) {
      set.delete(conn.id);
      if (set.size === 0) this.channelSubscribers.delete(channelId);
    }
    if (conn.resumeId) {
      this.resumeSessions
        .get(conn.resumeId)
        ?.channelSubscriptions.delete(channelId);
    }
  }

  private subscribeCommunity(
    conn: ConnectionState,
    slug: string,
    requestId: string | null,
  ): void {
    if (!conn.accountId) return;
    const communityId = this.store.communityIdBySlug.get(
      slug.trim().toLowerCase(),
    );
    const community = communityId
      ? this.store.communities.get(communityId)
      : undefined;
    if (
      !community ||
      community.status === "deleted" ||
      !this.store.communityMembers.has(
        this.store.memberKey(community.id, conn.accountId),
      )
    ) {
      this.sendError(
        conn,
        "not_found",
        "community resource was not found",
        requestId ?? undefined,
      );
      return;
    }
    if (
      !conn.communitySubscriptions.has(community.id) &&
      conn.channelSubscriptions.size + conn.communitySubscriptions.size >=
        MAX_SUBSCRIPTIONS_PER_CONNECTION
    ) {
      this.sendError(
        conn,
        "subscription_limit",
        "maximum subscriptions reached for this connection",
        requestId ?? undefined,
      );
      return;
    }
    this.addCommunitySubscription(conn, community.id);
    this.sendRaw(conn, {
      op: "community.subscribed",
      v: REALTIME_PROTOCOL_VERSION,
      request_id: requestId,
      community_id: community.id,
      slug: community.slug,
    });
  }

  private addCommunitySubscription(
    conn: ConnectionState,
    communityId: string,
  ): void {
    conn.communitySubscriptions.add(communityId);
    let set = this.communitySubscribers.get(communityId);
    if (!set) {
      set = new Set();
      this.communitySubscribers.set(communityId, set);
    }
    set.add(conn.id);
    if (conn.resumeId) {
      this.resumeSessions
        .get(conn.resumeId)
        ?.communitySubscriptions.add(communityId);
    }
  }

  private unsubscribeCommunity(
    conn: ConnectionState,
    communityId: string,
  ): void {
    conn.communitySubscriptions.delete(communityId);
    const set = this.communitySubscribers.get(communityId);
    if (set) {
      set.delete(conn.id);
      if (set.size === 0) this.communitySubscribers.delete(communityId);
    }
    if (conn.resumeId) {
      this.resumeSessions
        .get(conn.resumeId)
        ?.communitySubscriptions.delete(communityId);
    }
  }

  private isSessionHashActive(tokenHash: string): boolean {
    const session = this.store.sessionsByHash.get(tokenHash);
    if (!session || session.revoked_at !== null) return false;
    if (Date.parse(session.expires_at) <= Date.now()) return false;
    const account = this.store.accounts.get(session.account_id);
    return Boolean(account && account.status === "active");
  }

  private shouldDeliverToConnection(
    conn: ConnectionState,
    envelope: RealtimeEnvelope,
  ): boolean {
    if (!conn.authenticated || !conn.accountId || !conn.sessionHash) {
      return false;
    }
    if (!this.isSessionHashActive(conn.sessionHash)) {
      return false;
    }
    if (envelope.target_account_ids !== null) {
      if (!envelope.target_account_ids.includes(conn.accountId)) return false;
    }
    if (
      envelope.topic === "presence.updated" &&
      typeof envelope.data.account_id === "string" &&
      this.store.isBlockedEitherWay(conn.accountId, envelope.data.account_id)
    ) {
      return false;
    }
    if (
      envelope.topic.startsWith("voice.") &&
      typeof envelope.data.community_id === "string" &&
      typeof envelope.data.channel_id === "string" &&
      !canViewChannelInStore(
        this.store,
        envelope.data.community_id,
        envelope.data.channel_id,
        conn.accountId,
      )
    ) {
      return false;
    }
    if (
      envelope.topic === "notification.created" &&
      isRecord(envelope.data.notification) &&
      typeof envelope.data.notification.id === "string"
    ) {
      const rec = this.store.notifications.get(envelope.data.notification.id);
      if (!rec || rec.deleted_at !== null || rec.recipient_id !== conn.accountId) {
        return false;
      }
      if (rec.actor_id && this.store.isBlockedEitherWay(conn.accountId, rec.actor_id)) {
        return false;
      }
      if (rec.community_id && rec.channel_id) {
        return canViewChannelInStore(
          this.store,
          rec.community_id,
          rec.channel_id,
          conn.accountId,
        );
      }
    }
    if (envelope.channel_id !== null && envelope.community_id !== null) {
      if (!conn.channelSubscriptions.has(envelope.channel_id)) return false;
      return canViewChannelInStore(
        this.store,
        envelope.community_id,
        envelope.channel_id,
        conn.accountId,
      );
    }
    if (envelope.community_id !== null) {
      if (!conn.communitySubscriptions.has(envelope.community_id)) return false;
      return this.store.communityMembers.has(
        this.store.memberKey(envelope.community_id, conn.accountId),
      );
    }
    return envelope.target_account_ids !== null;
  }

  private emitEnvelope(
    topic: string,
    options: {
      communityId?: string | null;
      channelId?: string | null;
      targetAccountIds?: string[] | null;
      correlationId?: string | null;
      data: Record<string, unknown>;
    },
  ): RealtimeEnvelope {
    this.sequence += 1;
    const envelope: RealtimeEnvelope = {
      op: "dispatch",
      v: REALTIME_PROTOCOL_VERSION,
      event_id: crypto.randomUUID(),
      seq: this.sequence,
      origin_node: this.broker.nodeId,
      topic,
      timestamp: new Date().toISOString(),
      correlation_id: options.correlationId ?? null,
      community_id: options.communityId ?? null,
      channel_id: options.channelId ?? null,
      target_account_ids: options.targetAccountIds ?? null,
      data: options.data,
    };

    this.replayBuffer.push(envelope);
    if (this.replayBuffer.length > REPLAY_BUFFER_SIZE) {
      this.replayBuffer.shift();
    }

    this.broker.publish(envelope);
    return envelope;
  }

  private onBrokerEnvelope(envelope: RealtimeEnvelope): void {
    const clientPayload = stripInternal(envelope);

    if (envelope.channel_id !== null && envelope.community_id !== null) {
      const subs = this.channelSubscribers.get(envelope.channel_id);
      if (!subs) return;
      for (const connId of [...subs]) {
        const conn = this.connections.get(connId);
        if (!conn || !conn.accountId) continue;
        if (
          !canViewChannelInStore(
            this.store,
            envelope.community_id,
            envelope.channel_id,
            conn.accountId,
          )
        ) {
          this.unsubscribeChannel(conn, envelope.channel_id);
          continue;
        }
        if (
          envelope.target_account_ids !== null &&
          !envelope.target_account_ids.includes(conn.accountId)
        ) {
          continue;
        }
        this.sendRaw(conn, clientPayload);
      }
      return;
    }

    if (envelope.community_id !== null && envelope.target_account_ids === null) {
      const subs = this.communitySubscribers.get(envelope.community_id);
      if (!subs) return;
      for (const connId of [...subs]) {
        const conn = this.connections.get(connId);
        if (!conn || !conn.accountId) continue;
        if (
          !this.store.communityMembers.has(
            this.store.memberKey(envelope.community_id, conn.accountId),
          )
        ) {
          this.unsubscribeCommunity(conn, envelope.community_id);
          continue;
        }
        this.sendRaw(conn, clientPayload);
      }
      return;
    }

    if (envelope.target_account_ids !== null) {
      for (const accountId of envelope.target_account_ids) {
        const connIds = this.connectionsByAccount.get(accountId);
        if (!connIds) continue;
        for (const connId of [...connIds]) {
          const conn = this.connections.get(connId);
          if (!conn || !conn.sessionHash) continue;
          if (!this.isSessionHashActive(conn.sessionHash)) continue;
          this.sendRaw(conn, clientPayload);
        }
      }
    }
  }

  public publishMessageEvent(
    topic: "message.created" | "message.updated" | "message.deleted",
    communityId: string,
    channelId: string,
    data: Record<string, unknown>,
    correlationId?: string | null,
  ): void {
    this.emitEnvelope(topic, {
      communityId,
      channelId,
      correlationId: correlationId ?? null,
      data,
    });
  }

  public publishChannelMediaEvent(
    topic: "media.uploaded" | "media.deleted",
    communityId: string,
    channelId: string,
    data: Record<string, unknown>,
    correlationId?: string | null,
  ): void {
    this.emitEnvelope(topic, {
      communityId,
      channelId,
      correlationId: correlationId ?? null,
      data,
    });
  }

  public publishChannelEvent(
    topic: string,
    communityId: string,
    channelId: string | null,
    data: Record<string, unknown>,
  ): void {
    this.emitEnvelope(topic, {
      communityId,
      data: { channel_id: channelId, ...data },
    });
  }

  public publishCommunityEvent(
    topic: string,
    communityId: string,
    data: Record<string, unknown>,
    targetAccountIds?: string[] | null,
  ): void {
    this.emitEnvelope(topic, {
      communityId: targetAccountIds ? null : communityId,
      targetAccountIds: targetAccountIds ?? null,
      data: { community_id: communityId, ...data },
    });
  }

  public publishUserEvent(
    topic: string,
    targetAccountIds: string[],
    data: Record<string, unknown>,
  ): void {
    if (targetAccountIds.length === 0) return;
    this.emitEnvelope(topic, { targetAccountIds, data });
  }

  public publishNotificationCreated(
    notification: NotificationView,
    correlationId?: string | null,
  ): void {
    this.emitEnvelope("notification.created", {
      targetAccountIds: [notification.recipient_id],
      correlationId: correlationId ?? null,
      data: { notification },
    });
  }

  public publishPresenceUpdate(
    accountId: string,
    presence: PresenceView,
  ): void {
    const profile = this.store.profiles.get(accountId);
    if (!profile) return;

    // Fan out personalized privacy-filtered presence frames per connected account.
    for (const [viewerId, connIds] of this.connectionsByAccount.entries()) {
      if (connIds.size === 0) continue;
      const filtered = filterPresenceForViewer(
        this.store,
        viewerId,
        accountId,
        presence,
      );
      if (!filtered) continue;
      this.emitEnvelope("presence.updated", {
        targetAccountIds: [viewerId],
        data: {
          account_id: accountId,
          username: profile.username,
          state: filtered.state,
          activity: filtered.activity,
          expires_at: filtered.expires_at,
        },
      });
    }
  }

  private emitVoiceLifecycle(
    topic: string,
    communityId: string,
    channelId: string,
    data: Record<string, unknown>,
  ): void {
    const eligibleAccounts: string[] = [];
    for (const [accountId, connIds] of this.connectionsByAccount.entries()) {
      if (connIds.size === 0) continue;
      if (canViewChannelInStore(this.store, communityId, channelId, accountId)) {
        eligibleAccounts.push(accountId);
      }
    }
    if (eligibleAccounts.length === 0) return;
    this.emitEnvelope(topic, {
      targetAccountIds: eligibleAccounts,
      data: {
        community_id: communityId,
        channel_id: channelId,
        ...data,
      },
    });
  }

  public publishVoiceJoin(
    participant: VoiceParticipantView,
    sessionId: string,
  ): void {
    this.emitVoiceLifecycle(
      "voice.participant.joined",
      participant.community_id,
      participant.channel_id,
      {
        session_id: sessionId,
        participant,
      },
    );
  }

  public publishVoiceParticipantUpdated(
    participant: VoiceParticipantView,
  ): void {
    this.emitVoiceLifecycle(
      "voice.participant.updated",
      participant.community_id,
      participant.channel_id,
      {
        session_id: participant.session_id,
        participant,
      },
    );
  }

  public publishVoiceLeave(result: VoiceLeaveResult): void {
    this.emitVoiceLifecycle(
      "voice.participant.left",
      result.community_id,
      result.channel_id,
      {
        session_id: result.session_id,
        account_id: result.account_id,
        session_ended: result.session_ended,
      },
    );
    if (result.session_ended) {
      this.emitVoiceLifecycle(
        "voice.session.ended",
        result.community_id,
        result.channel_id,
        {
          session_id: result.session_id,
        },
      );
    }
  }

  public notifyVoiceRevoked(
    accountId: string,
    communityId: string,
    channelId: string,
    reason: string,
  ): void {
    const connIds = this.connectionsByAccount.get(accountId);
    if (!connIds) return;
    for (const connId of [...connIds]) {
      const conn = this.connections.get(connId);
      if (!conn) continue;
      this.sendRaw(conn, {
        op: "voice.revoked",
        v: REALTIME_PROTOCOL_VERSION,
        community_id: communityId,
        channel_id: channelId,
        reason,
      });
    }
  }

  private sendEphemeralVoiceSignal(signal: ValidatedVoiceSignal): boolean {
    const targetKey = this.store.voiceParticipantKey(
      signal.channel_id,
      signal.target_account_id,
    );
    const targetRecord = this.store.voiceParticipants.get(targetKey);
    if (!targetRecord) return false;

    const frame = {
      op: "voice.signal",
      v: REALTIME_PROTOCOL_VERSION,
      session_id: signal.session_id,
      community_id: signal.community_id,
      channel_id: signal.channel_id,
      sender_account_id: signal.sender_account_id,
      signal_type: signal.signal_type,
      payload: signal.payload,
      timestamp: new Date().toISOString(),
    };

    // Ephemeral SDP/ICE is delivered directly and NEVER placed in replayBuffer or logs.
    if (targetRecord.connection_id) {
      const targetConn = this.connections.get(targetRecord.connection_id);
      if (
        targetConn &&
        targetConn.sessionHash &&
        this.isSessionHashActive(targetConn.sessionHash) &&
        targetConn.ws.readyState === WebSocket.OPEN
      ) {
        this.sendRaw(targetConn, frame);
        return true;
      }
    }

    const connIds = this.connectionsByAccount.get(signal.target_account_id);
    if (!connIds) return false;
    let delivered = false;
    for (const connId of [...connIds]) {
      const targetConn = this.connections.get(connId);
      if (
        !targetConn ||
        !targetConn.sessionHash ||
        !this.isSessionHashActive(targetConn.sessionHash) ||
        targetConn.ws.readyState !== WebSocket.OPEN
      ) {
        continue;
      }
      this.sendRaw(targetConn, frame);
      delivered = true;
    }
    return delivered;
  }

  private sendVoiceError(
    conn: ConnectionState,
    err: unknown,
    requestId?: string,
  ): void {
    if (err instanceof DriftApiError) {
      this.sendError(conn, err.code, err.message, requestId);
      return;
    }
    this.sendError(
      conn,
      "invalid_request",
      err instanceof Error ? err.message : "voice operation failed",
      requestId,
    );
  }

  public revalidateChannelSubscribers(
    communityId: string,
    channelId: string,
  ): void {
    const subs = this.channelSubscribers.get(channelId);
    if (subs) {
      for (const connId of [...subs]) {
        const conn = this.connections.get(connId);
        if (!conn || !conn.accountId) continue;
        if (
          !canViewChannelInStore(
            this.store,
            communityId,
            channelId,
            conn.accountId,
          )
        ) {
          this.unsubscribeChannel(conn, channelId);
          this.sendRaw(conn, {
            op: "channel.revoked",
            v: REALTIME_PROTOCOL_VERSION,
            channel_id: channelId,
            community_id: communityId,
          });
        }
      }
    }
    if (this.voice) {
      const evicted = this.voice.revalidateChannel(channelId);
      for (const res of evicted) {
        this.notifyVoiceRevoked(
          res.account_id,
          res.community_id,
          res.channel_id,
          "permissions_changed",
        );
        this.publishVoiceLeave(res);
      }
    }
  }

  public revalidateCommunityChannelSubscribers(communityId: string): void {
    for (const ch of this.store.channels.values()) {
      if (ch.community_id === communityId) {
        this.revalidateChannelSubscribers(communityId, ch.id);
      }
    }
  }

  public evictCommunityMember(communityId: string, accountId: string): void {
    const connIds = this.connectionsByAccount.get(accountId);
    if (connIds) {
      for (const connId of [...connIds]) {
        const conn = this.connections.get(connId);
        if (!conn) continue;
        let evicted = false;
        if (conn.communitySubscriptions.has(communityId)) {
          this.unsubscribeCommunity(conn, communityId);
          evicted = true;
        }
        for (const chId of [...conn.channelSubscriptions]) {
          const ch = this.store.channels.get(chId);
          if (ch && ch.community_id === communityId) {
            this.unsubscribeChannel(conn, chId);
            evicted = true;
          }
        }
        if (evicted) {
          this.sendRaw(conn, {
            op: "community.revoked",
            v: REALTIME_PROTOCOL_VERSION,
            community_id: communityId,
          });
        }
      }
    }
    if (this.voice) {
      const removed = this.voice.evictMember(communityId, accountId);
      for (const res of removed) {
        this.notifyVoiceRevoked(
          res.account_id,
          res.community_id,
          res.channel_id,
          "membership_ended",
        );
        this.publishVoiceLeave(res);
      }
    }
  }

  public evictVoiceMember(
    communityId: string,
    accountId: string,
    reason = "timed_out",
  ): void {
    if (!this.voice) return;
    const removed = this.voice.evictMember(communityId, accountId);
    for (const res of removed) {
      this.notifyVoiceRevoked(
        res.account_id,
        res.community_id,
        res.channel_id,
        reason,
      );
      this.publishVoiceLeave(res);
    }
  }

  public evictAllCommunitySubscribers(communityId: string): void {
    const notified = new Set<string>();
    const subs = this.communitySubscribers.get(communityId);
    if (subs) {
      for (const connId of [...subs]) {
        const conn = this.connections.get(connId);
        if (conn) {
          this.unsubscribeCommunity(conn, communityId);
          notified.add(conn.id);
        }
      }
    }
    for (const ch of this.store.channels.values()) {
      if (ch.community_id !== communityId) continue;
      const chSubs = this.channelSubscribers.get(ch.id);
      if (!chSubs) continue;
      for (const connId of [...chSubs]) {
        const conn = this.connections.get(connId);
        if (conn) {
          this.unsubscribeChannel(conn, ch.id);
          notified.add(conn.id);
        }
      }
    }
    for (const connId of notified) {
      const conn = this.connections.get(connId);
      if (conn) {
        this.sendRaw(conn, {
          op: "community.revoked",
          v: REALTIME_PROTOCOL_VERSION,
          community_id: communityId,
        });
      }
    }
    if (this.voice) {
      const removed = this.voice.evictCommunity(communityId);
      for (const res of removed) {
        this.notifyVoiceRevoked(
          res.account_id,
          res.community_id,
          res.channel_id,
          "community_unavailable",
        );
        this.publishVoiceLeave(res);
      }
    }
  }

  public revokeSessionByHash(tokenHash: string): void {
    for (const [resumeId, rec] of this.resumeSessions.entries()) {
      if (rec.sessionHash === tokenHash) this.resumeSessions.delete(resumeId);
    }
    for (const conn of [...this.connections.values()]) {
      if (conn.sessionHash === tokenHash) {
        this.sendError(conn, "session_revoked", "session has been revoked");
        conn.ws.close(WS_CLOSE.UNAUTHORIZED, "session revoked");
      }
    }
  }

  public revokeAccountSessions(accountId: string): void {
    for (const [resumeId, rec] of this.resumeSessions.entries()) {
      if (rec.accountId === accountId) this.resumeSessions.delete(resumeId);
    }
    const connIds = this.connectionsByAccount.get(accountId);
    if (!connIds) return;
    for (const connId of [...connIds]) {
      const conn = this.connections.get(connId);
      if (!conn) continue;
      this.sendError(conn, "session_revoked", "all sessions have been revoked");
      conn.ws.close(WS_CLOSE.UNAUTHORIZED, "sessions revoked");
    }
  }

  public getStatusForAccount(accountId: string): RealtimeStatusView {
    return {
      protocol_version: REALTIME_PROTOCOL_VERSION,
      node_id: this.broker.nodeId,
      path: REALTIME_PATH,
      heartbeat_interval_ms: HEARTBEAT_INTERVAL_MS,
      max_frame_bytes: MAX_FRAME_BYTES,
      max_connections_per_account: MAX_CONNECTIONS_PER_ACCOUNT,
      max_global_connections: MAX_GLOBAL_CONNECTIONS,
      replay_buffer_size: REPLAY_BUFFER_SIZE,
      active_sequence: this.sequence,
      caller_connections: this.connectionsByAccount.get(accountId)?.size ?? 0,
      global_connections: this.connections.size,
    };
  }

  public getInfraStats(): {
    node_id: string;
    broker_type: string;
    global_connections: number;
    authenticated_connections: number;
    channel_subscriptions: number;
    community_subscriptions: number;
    resume_sessions: number;
    replay_buffer_len: number;
    sequence: number;
    broker_published_total: number;
  } {
    let authenticated = 0;
    for (const conn of this.connections.values()) {
      if (conn.authenticated) authenticated += 1;
    }
    return {
      node_id: this.broker.nodeId,
      broker_type:
        this.broker instanceof InProcessRealtimeBroker
          ? "in-process"
          : "custom",
      global_connections: this.connections.size,
      authenticated_connections: authenticated,
      channel_subscriptions: this.channelSubscribers.size,
      community_subscriptions: this.communitySubscribers.size,
      resume_sessions: this.resumeSessions.size,
      replay_buffer_len: this.replayBuffer.length,
      sequence: this.sequence,
      broker_published_total:
        this.broker instanceof InProcessRealtimeBroker
          ? this.broker.getPublishedTotal()
          : 0,
    };
  }

  private sendError(
    conn: ConnectionState,
    code: string,
    message: string,
    requestId?: string,
  ): void {
    this.sendRaw(conn, {
      op: "error",
      v: API_VERSION,
      request_id: requestId ?? null,
      error: { code, message },
    });
  }

  private sendRaw(conn: ConnectionState, payload: unknown): void {
    if (conn.ws.readyState !== WebSocket.OPEN) return;
    if (conn.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      conn.ws.close(WS_CLOSE.SLOW_CONSUMER, "slow consumer");
      this.cleanupConnection(conn);
      return;
    }
    try {
      conn.ws.send(JSON.stringify(payload));
    } catch {
      this.cleanupConnection(conn);
    }
  }

  private sweepConnections(): void {
    const now = Date.now();
    for (const [resumeId, rec] of this.resumeSessions.entries()) {
      if (rec.expiresAt <= now) {
        this.resumeSessions.delete(resumeId);
      }
    }
    if (this.voice) {
      const expired = this.voice.sweepExpiredLeases();
      for (const res of expired) {
        this.publishVoiceLeave(res);
      }
    }
    for (const conn of [...this.connections.values()]) {
      if (!conn.isAlive) {
        conn.ws.terminate();
        this.cleanupConnection(conn);
        continue;
      }
      if (conn.authenticated && conn.sessionHash) {
        if (!this.isSessionHashActive(conn.sessionHash)) {
          conn.ws.close(WS_CLOSE.UNAUTHORIZED, "session expired");
          this.cleanupConnection(conn);
          continue;
        }
      }
      conn.isAlive = false;
      try {
        conn.ws.ping();
      } catch {
        this.cleanupConnection(conn);
      }
    }
  }

  private cleanupConnection(conn: ConnectionState): void {
    if (!this.connections.delete(conn.id)) return;
    if (conn.handshakeTimer) {
      clearTimeout(conn.handshakeTimer);
      conn.handshakeTimer = null;
    }
    if (this.voice) {
      const left = this.voice.leaveByConnectionId(conn.id);
      for (const res of left) {
        this.publishVoiceLeave(res);
      }
    }
    if (conn.accountId) {
      const set = this.connectionsByAccount.get(conn.accountId);
      if (set) {
        set.delete(conn.id);
        if (set.size === 0) {
          this.connectionsByAccount.delete(conn.accountId);
        }
      }
    }
    for (const chId of conn.channelSubscriptions) {
      const subs = this.channelSubscribers.get(chId);
      if (subs) {
        subs.delete(conn.id);
        if (subs.size === 0) this.channelSubscribers.delete(chId);
      }
    }
    for (const commId of conn.communitySubscriptions) {
      const subs = this.communitySubscribers.get(commId);
      if (subs) {
        subs.delete(conn.id);
        if (subs.size === 0) this.communitySubscribers.delete(commId);
      }
    }
    conn.channelSubscriptions.clear();
    conn.communitySubscriptions.clear();
  }

  public shutdown(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.unsubscribeBroker();
    if (this.attachedServer && this.upgradeHandler) {
      this.attachedServer.off("upgrade", this.upgradeHandler);
      this.upgradeHandler = null;
      this.attachedServer = null;
    }
    for (const conn of [...this.connections.values()]) {
      try {
        conn.ws.close(WS_CLOSE.SERVER_SHUTDOWN, "server shutting down");
      } catch {
        conn.ws.terminate();
      }
      this.cleanupConnection(conn);
    }
    this.wss.close();
  }
}
