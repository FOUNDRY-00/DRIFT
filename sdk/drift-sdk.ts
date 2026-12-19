/**
 * First-party zero-dependency TypeScript SDK for the DRIFT Platform API (/api/v1).
 * Works in Node.js 18+ and modern browsers using standard fetch and Web Crypto.
 */

export type DriftPlatformScope =
  | "profile:read"
  | "communities:read"
  | "channels:read"
  | "channels:write"
  | "messages:read"
  | "messages:write"
  | "members:read"
  | "webhooks:manage"
  | "plugins:manage";

export interface DriftClientOptions {
  baseUrl: string;
  token?: string;
}

export class DriftSdkError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DriftSdkError";
    this.status = status;
    this.code = code;
  }
}

export const DRIFT_SDK_VERSION = "1.0.0";

export class DriftClient {
  private readonly baseUrl: string;
  private token: string | null;

  constructor(options: DriftClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
  }

  public setToken(token: string | null): void {
    this.token = token;
  }

  private async request<T>(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    let body: string | undefined;
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.body);
    }

    const res = await fetch(`${this.baseUrl}/api/v1${path}`, {
      method: init.method ?? "GET",
      headers,
      body,
    });

    if (res.status === 204) {
      return undefined as T;
    }

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const errObj =
        data && typeof data === "object" && "error" in data
          ? (data as { error?: { code?: string; message?: string } }).error
          : undefined;
      throw new DriftSdkError(
        res.status,
        errObj?.code ?? "request_failed",
        errObj?.message ?? `DRIFT API request failed (${res.status})`,
      );
    }
    return data as T;
  }

  // ---- Platform introspection ----
  public getReleaseInfo(): Promise<{
    name: string;
    version: string;
    release_channel: string;
    api_version: string;
    capabilities: string[];
  }> {
    return this.request("/release");
  }

  public getOpenApiSpec(): Promise<Record<string, unknown>> {
    return this.request("/platform/openapi.json");
  }

  public listScopes(): Promise<Array<{ key: DriftPlatformScope; description: string }>> {
    return this.request("/platform/scopes");
  }

  public listWebhookEvents(): Promise<Array<{ key: string; description: string }>> {
    return this.request("/platform/events");
  }

  // ---- Bot / scoped token endpoints ----
  public botMe(): Promise<{
    app: { id: string; name: string; slug: string; kind: string };
    token: { id: string; label: string; scopes: DriftPlatformScope[]; community_id: string | null };
    owner: { id: string; display_name: string };
  }> {
    return this.request("/platform/bot/me");
  }

  public botListCommunities(): Promise<Array<{ id: string; slug: string; name: string; visibility: string }>> {
    return this.request("/platform/bot/communities");
  }

  public botListChannels(slug: string): Promise<{
    categories: Array<{ id: string; name: string }>;
    channels: Array<{ id: string; name: string; kind: string }>;
  }> {
    return this.request(`/platform/bot/communities/${encodeURIComponent(slug)}/channels`);
  }

  public botListMessages(
    slug: string,
    channelId: string,
    limit = 25,
  ): Promise<{ items: Array<{ id: string; content: string; author_username: string }>; next_before: string | null }> {
    return this.request(
      `/platform/bot/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`,
    );
  }

  public botSendMessage(
    slug: string,
    channelId: string,
    input: { content: string; client_nonce?: string; reply_to_id?: string | null },
  ): Promise<{ id: string; content: string; channel_id: string }> {
    return this.request(
      `/platform/bot/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: "POST",
        body: {
          client_nonce: input.client_nonce ?? crypto.randomUUID(),
          content: input.content,
          reply_to_id: input.reply_to_id ?? null,
        },
      },
    );
  }

  public botListMembers(slug: string): Promise<Array<{ account_id: string; username: string; role: string }>> {
    return this.request(`/platform/bot/communities/${encodeURIComponent(slug)}/members`);
  }
}

/**
 * Verifies an X-Drift-Signature header using Web Crypto HMAC-SHA256
 * with timestamp replay protection and constant-time comparison.
 */
export async function verifyDriftWebhookSignature(
  signingSecret: string,
  signatureHeader: string,
  rawBody: string,
  options: { nowUnix?: number; toleranceSecs?: number } = {},
): Promise<boolean> {
  const parts = signatureHeader.split(",").map((p) => p.trim());
  const tPart = parts.find((p) => p.startsWith("t="));
  const v1Part = parts.find((p) => p.startsWith("v1="));
  if (!tPart || !v1Part) return false;

  const timestamp = Number.parseInt(tPart.slice(2), 10);
  const nowUnix = options.nowUnix ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSecs ?? 300;
  if (!Number.isFinite(timestamp) || Math.abs(nowUnix - timestamp) > tolerance) {
    return false;
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestamp}.${rawBody}`),
  );
  const expected = Array.from(new Uint8Array(mac), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const provided = v1Part.slice(3).toLowerCase();
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return diff === 0;
}
