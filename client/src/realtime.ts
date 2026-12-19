export type RealtimeStatus = "disconnected" | "connecting" | "live" | "reconnecting";

export interface DispatchEvent {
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

type DispatchListener = (event: DispatchEvent) => void;
type StatusListener = (status: RealtimeStatus) => void;

/**
 * First-party WebSocket client for WS /api/v1/realtime.
 * Authenticates via an `identify` frame (never query-string tokens),
 * maintains heartbeats, supports resume on reconnect, and manages subscriptions.
 */
export class DriftRealtimeClient {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private status: RealtimeStatus = "disconnected";
  private sessionId: string | null = null;
  private lastSeq = 0;
  private stopped = true;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;

  private activeCommunitySlug: string | null = null;
  private activeChannelSub: { slug: string; channelId: string } | null = null;

  private readonly dispatchListeners = new Set<DispatchListener>();
  private readonly statusListeners = new Set<StatusListener>();

  public getStatus(): RealtimeStatus {
    return this.status;
  }

  public onDispatch(listener: DispatchListener): () => void {
    this.dispatchListeners.add(listener);
    return () => this.dispatchListeners.delete(listener);
  }

  public onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => this.statusListeners.delete(listener);
  }

  public connect(token: string): void {
    this.token = token;
    this.stopped = false;
    this.reconnectAttempts = 0;
    this.openSocket();
  }

  public disconnect(): void {
    this.stopped = true;
    this.token = null;
    this.sessionId = null;
    this.lastSeq = 0;
    this.activeCommunitySlug = null;
    this.activeChannelSub = null;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, "client logout");
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setStatus("disconnected");
  }

  public setCommunitySubscription(slug: string | null): void {
    this.activeCommunitySlug = slug;
    if (slug && this.isReady()) {
      this.send({ op: "community.subscribe", community_slug: slug });
    }
  }

  public setChannelSubscription(slug: string | null, channelId: string | null): void {
    const prev = this.activeChannelSub;
    if (prev && prev.channelId !== channelId && this.isReady()) {
      this.send({ op: "channel.unsubscribe", channel_id: prev.channelId });
    }
    if (slug && channelId) {
      this.activeChannelSub = { slug, channelId };
      if (this.isReady()) {
        this.send({
          op: "channel.subscribe",
          community_slug: slug,
          channel_id: channelId,
        });
      }
    } else {
      this.activeChannelSub = null;
    }
  }

  private isReady(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN && this.status === "live";
  }

  private setStatus(next: RealtimeStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }

  private clearTimers(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private wsUrl(): string {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}/api/v1/realtime`;
  }

  private openSocket(): void {
    if (this.stopped || !this.token) return;
    this.clearTimers();
    this.setStatus(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");

    const ws = new WebSocket(this.wsUrl());
    this.ws = ws;

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      const op = frame.op;

      if (op === "hello") {
        if (typeof frame.latest_seq === "number" && this.lastSeq === 0) {
          this.lastSeq = frame.latest_seq;
        }
        if (this.sessionId && this.lastSeq > 0) {
          this.send({
            op: "resume",
            token: this.token,
            session_id: this.sessionId,
            last_seq: this.lastSeq,
          });
        } else {
          this.send({ op: "identify", token: this.token });
        }
        return;
      }

      if (op === "ready") {
        this.reconnectAttempts = 0;
        if (typeof frame.session_id === "string") {
          this.sessionId = frame.session_id;
        }
        if (typeof frame.latest_seq === "number") {
          this.lastSeq = frame.latest_seq;
        }
        this.setStatus("live");
        this.startHeartbeat();
        this.reapplySubscriptions();
        return;
      }

      if (op === "resumed") {
        if (typeof frame.latest_seq === "number") {
          this.lastSeq = frame.latest_seq;
        }
        this.setStatus("live");
        this.reapplySubscriptions();
        return;
      }

      if (op === "dispatch") {
        const seq = typeof frame.seq === "number" ? frame.seq : 0;
        if (seq > this.lastSeq) {
          this.lastSeq = seq;
          this.send({ op: "ack", seq });
        }
        const dispatch = frame as unknown as DispatchEvent;
        for (const listener of this.dispatchListeners) {
          listener(dispatch);
        }
      }
    };

    ws.onclose = (ev) => {
      this.clearTimers();
      this.ws = null;
      if (this.stopped) {
        this.setStatus("disconnected");
        return;
      }
      if (ev.code === 4001) {
        this.stopped = true;
        this.setStatus("disconnected");
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles cleanup and reconnect backoff
    };
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.send({ op: "heartbeat" });
      }
    }, 25_000);
  }

  private reapplySubscriptions(): void {
    if (this.activeCommunitySlug) {
      this.send({
        op: "community.subscribe",
        community_slug: this.activeCommunitySlug,
      });
    }
    if (this.activeChannelSub) {
      this.send({
        op: "channel.subscribe",
        community_slug: this.activeChannelSub.slug,
        channel_id: this.activeChannelSub.channelId,
      });
    }
  }

  private scheduleReconnect(): void {
    this.setStatus("reconnecting");
    this.reconnectAttempts += 1;
    const delay = Math.min(15_000, 800 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectTimer = window.setTimeout(() => {
      this.openSocket();
    }, delay);
  }

  private send(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }
}

export const realtimeClient = new DriftRealtimeClient();
