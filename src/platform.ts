import crypto from "node:crypto";
import net from "node:net";
import {
  ADMINISTRATOR,
  MANAGE_COMMUNITY,
  evaluateWorkspacePermissionInStore,
} from "./channels.js";
import { API_VERSION, PLATFORM_VERSION } from "./config.js";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import {
  InMemoryStore,
  PlatformApiTokenRecord,
  PlatformAppKind,
  PlatformAppRecord,
  PlatformAppStatus,
  PlatformPluginRecord,
  PlatformScope,
  PlatformSlashCommand,
  PlatformWebhookDeliveryRecord,
  PlatformWebhookEvent,
  PlatformWebhookRecord,
} from "./store.js";

export const MAX_APPS_PER_ACCOUNT = 20;
export const MAX_TOKENS_PER_APP = 10;
export const MAX_WEBHOOKS_PER_COMMUNITY = 25;
export const MAX_PLUGINS_PER_COMMUNITY = 25;
export const MAX_DELIVERIES_PER_WEBHOOK = 50;
export const TOKEN_RATE_LIMIT_WINDOW_MS = 60_000;
export const TOKEN_RATE_LIMIT_MAX_REQUESTS = 120;
export const WEBHOOK_SIGNATURE_TOLERANCE_SECS = 300;

export interface PlatformScopeEntry {
  key: PlatformScope;
  description: string;
}

export const PLATFORM_SCOPE_CATALOG: readonly PlatformScopeEntry[] = [
  { key: "profile:read", description: "Read the token owner's account projection." },
  { key: "communities:read", description: "List communities accessible to the app." },
  { key: "channels:read", description: "List and inspect visible workspace channels." },
  { key: "channels:write", description: "Create and update workspace channels." },
  { key: "messages:read", description: "Read messages in accessible channels." },
  { key: "messages:write", description: "Send messages in accessible channels." },
  { key: "members:read", description: "List active members in accessible workspaces." },
  { key: "webhooks:manage", description: "Manage workspace webhooks and delivery logs." },
  { key: "plugins:manage", description: "Manage installed workspace extensions." },
] as const;

const VALID_SCOPE_SET = new Set<string>(PLATFORM_SCOPE_CATALOG.map((s) => s.key));

export interface PlatformWebhookEventEntry {
  key: PlatformWebhookEvent;
  description: string;
}

export const PLATFORM_WEBHOOK_EVENTS: readonly PlatformWebhookEventEntry[] = [
  { key: "message.created", description: "A new message was posted in a channel." },
  { key: "message.updated", description: "An existing channel message was edited." },
  { key: "message.deleted", description: "A channel message was soft-deleted." },
  { key: "channel.created", description: "A channel was created in the workspace." },
  { key: "channel.updated", description: "A channel's metadata was updated." },
  { key: "channel.archived", description: "A channel was archived." },
  { key: "community.member.joined", description: "A user joined the workspace." },
  { key: "community.member.left", description: "A member left the workspace." },
  { key: "community.member.removed", description: "A member was removed or banned." },
  { key: "voice.participant.joined", description: "A participant joined a voice room." },
  { key: "voice.participant.left", description: "A participant left a voice room." },
] as const;

const VALID_WEBHOOK_EVENT_SET = new Set<string>(
  PLATFORM_WEBHOOK_EVENTS.map((e) => e.key),
);

export interface PlatformAppView {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string;
  kind: PlatformAppKind;
  status: PlatformAppStatus;
  redirect_uris: string[];
  requested_scopes: PlatformScope[];
  token_count: number;
  created_at: string;
  updated_at: string;
}

export interface PlatformApiTokenView {
  id: string;
  app_id: string;
  community_id: string | null;
  label: string;
  token_prefix: string;
  scopes: PlatformScope[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface CreatedPlatformApiTokenView {
  token: string;
  metadata: PlatformApiTokenView;
}

export interface PlatformWebhookView {
  id: string;
  community_id: string;
  app_id: string | null;
  created_by: string;
  name: string;
  target_url: string;
  events: PlatformWebhookEvent[];
  enabled: boolean;
  secret_prefix: string;
  created_at: string;
  updated_at: string;
}

export interface CreatedPlatformWebhookView {
  webhook: PlatformWebhookView;
  signing_secret: string;
}

export interface PlatformWebhookDeliveryView {
  id: string;
  webhook_id: string;
  community_id: string;
  event: PlatformWebhookEvent | "webhook.ping";
  status: "signed" | "delivered" | "failed";
  http_status: number | null;
  payload_sha256: string;
  signature_header: string;
  timestamp_unix: number;
  last_error: string | null;
  created_at: string;
}

export interface PlatformPluginView {
  id: string;
  app_id: string;
  community_id: string;
  installed_by: string;
  name: string;
  version: string;
  description: string;
  capabilities: PlatformScope[];
  slash_commands: PlatformSlashCommand[];
  webhook_url: string | null;
  status: "enabled" | "disabled";
  created_at: string;
  updated_at: string;
}

export interface AuthenticatedPlatformToken {
  token: PlatformApiTokenRecord;
  app: PlatformAppRecord;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb")
  ) {
    return true;
  }
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIpv4(mapped);
  }
  return false;
}

export function validatePublicHttpsUrl(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512 || hasControlChars(trimmed)) {
    throw DriftApiError.invalidRequest(`${fieldName} must be a valid HTTPS URL`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw DriftApiError.invalidRequest(`${fieldName} must be a valid HTTPS URL`);
  }
  if (parsed.protocol !== "https:") {
    throw DriftApiError.invalidRequest(`${fieldName} must use https://`);
  }
  if (parsed.username || parsed.password) {
    throw DriftApiError.invalidRequest(`${fieldName} must not contain credentials`);
  }
  if (parsed.hash) {
    throw DriftApiError.invalidRequest(`${fieldName} must not contain a fragment`);
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    hostname.length === 0 ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa")
  ) {
    throw DriftApiError.invalidRequest(`${fieldName} cannot target local or internal hosts`);
  }
  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 && isPrivateOrReservedIpv4(hostname)) {
    throw DriftApiError.invalidRequest(`${fieldName} cannot target private or reserved IP addresses`);
  }
  if (ipVersion === 6 && isPrivateOrReservedIpv6(hostname)) {
    throw DriftApiError.invalidRequest(`${fieldName} cannot target private or reserved IP addresses`);
  }
  return parsed.toString();
}

export function validateAppKind(raw: string): PlatformAppKind {
  if (raw === "bot" || raw === "integration" || raw === "extension") {
    return raw;
  }
  throw DriftApiError.invalidRequest("app kind must be bot, integration, or extension");
}

function validateSlug(raw: string, field = "slug"): string {
  const slug = raw.trim().toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length < 3 || slug.length > 48) {
    throw DriftApiError.invalidRequest(
      `${field} must be 3-48 lowercase letters, digits, or single hyphens`,
    );
  }
  return slug;
}

function validateText(
  raw: string,
  field: string,
  minLen: number,
  maxLen: number,
  allowNewlines = false,
): string {
  const trimmed = raw.trim();
  const len = charCount(trimmed);
  if (len < minLen || len > maxLen || hasControlChars(trimmed, allowNewlines)) {
    throw DriftApiError.invalidRequest(
      `${field} must contain ${minLen}-${maxLen} visible characters`,
    );
  }
  return trimmed;
}

function validateScopes(raw: unknown, field = "scopes"): PlatformScope[] {
  if (!Array.isArray(raw)) {
    throw DriftApiError.invalidRequest(`${field} must be an array of scope strings`);
  }
  const unique: PlatformScope[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !VALID_SCOPE_SET.has(item)) {
      throw DriftApiError.invalidRequest(`unsupported platform scope in '${field}'`);
    }
    if (!unique.includes(item as PlatformScope)) {
      unique.push(item as PlatformScope);
    }
  }
  return unique;
}

function validateWebhookEvents(raw: unknown): PlatformWebhookEvent[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw DriftApiError.invalidRequest("events must be a non-empty array of event names");
  }
  const unique: PlatformWebhookEvent[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !VALID_WEBHOOK_EVENT_SET.has(item)) {
      throw DriftApiError.invalidRequest("unsupported webhook event name");
    }
    if (!unique.includes(item as PlatformWebhookEvent)) {
      unique.push(item as PlatformWebhookEvent);
    }
  }
  return unique;
}

function validateSlashCommands(raw: unknown): PlatformSlashCommand[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw DriftApiError.invalidRequest("slash_commands must be an array of at most 20 commands");
  }
  const seen = new Set<string>();
  const out: PlatformSlashCommand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw DriftApiError.invalidRequest("each slash command must be an object");
    }
    const obj = item as Record<string, unknown>;
    if (typeof obj.name !== "string" || typeof obj.description !== "string") {
      throw DriftApiError.invalidRequest("slash command requires string name and description");
    }
    const name = obj.name.trim().toLowerCase();
    if (!/^[a-z][a-z0-9-]{1,23}$/.test(name)) {
      throw DriftApiError.invalidRequest(
        "slash command name must be 2-24 lowercase letters, digits, or hyphens",
      );
    }
    if (seen.has(name)) {
      throw DriftApiError.invalidRequest(`duplicate slash command '${name}'`);
    }
    seen.add(name);
    out.push({
      name,
      description: validateText(obj.description, "slash command description", 2, 120),
    });
  }
  return out;
}

export function signWebhookPayload(
  signingSecret: string,
  timestampUnix: number,
  body: string,
): string {
  const signedPayload = `${timestampUnix}.${body}`;
  const sig = crypto
    .createHmac("sha256", signingSecret)
    .update(signedPayload, "utf8")
    .digest("hex");
  return `t=${timestampUnix},v1=${sig}`;
}

export function verifyWebhookSignature(
  signingSecret: string,
  signatureHeader: string,
  body: string,
  nowUnix = Math.floor(Date.now() / 1000),
  toleranceSecs = WEBHOOK_SIGNATURE_TOLERANCE_SECS,
): boolean {
  const parts = signatureHeader.split(",").map((p) => p.trim());
  const tPart = parts.find((p) => p.startsWith("t="));
  const v1Part = parts.find((p) => p.startsWith("v1="));
  if (!tPart || !v1Part) return false;
  const ts = Number.parseInt(tPart.slice(2), 10);
  if (!Number.isFinite(ts) || Math.abs(nowUnix - ts) > toleranceSecs) {
    return false;
  }
  const provided = v1Part.slice(3).toLowerCase();
  const expected = crypto
    .createHmac("sha256", signingSecret)
    .update(`${ts}.${body}`, "utf8")
    .digest("hex");
  return safeHexEqual(provided, expected);
}

export class PlatformService {
  private readonly store: InMemoryStore;
  private readonly tokenHits = new Map<string, number[]>();

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  public getScopes(): readonly PlatformScopeEntry[] {
    return PLATFORM_SCOPE_CATALOG;
  }

  public getWebhookEvents(): readonly PlatformWebhookEventEntry[] {
    return PLATFORM_WEBHOOK_EVENTS;
  }

  // ---- Developer Applications ----

  private toAppView(app: PlatformAppRecord): PlatformAppView {
    let tokenCount = 0;
    for (const token of this.store.platformApiTokens.values()) {
      if (token.app_id === app.id && token.revoked_at === null) {
        tokenCount += 1;
      }
    }
    return {
      id: app.id,
      owner_id: app.owner_id,
      name: app.name,
      slug: app.slug,
      description: app.description,
      kind: app.kind,
      status: app.status,
      redirect_uris: [...app.redirect_uris],
      requested_scopes: [...app.requested_scopes],
      token_count: tokenCount,
      created_at: app.created_at,
      updated_at: app.updated_at,
    };
  }

  private ownedApp(actorId: string, appId: string): PlatformAppRecord {
    const app = this.store.platformApps.get(appId);
    if (!app || app.owner_id !== actorId) {
      throw DriftApiError.notFound("developer application was not found");
    }
    return app;
  }

  public createApp(
    actorId: string,
    input: {
      name: string;
      slug: string;
      description: string;
      kind?: PlatformAppKind;
      redirect_uris?: unknown;
      requested_scopes?: unknown;
    },
  ): PlatformAppView {
    let ownedCount = 0;
    for (const app of this.store.platformApps.values()) {
      if (app.owner_id === actorId) ownedCount += 1;
    }
    if (ownedCount >= MAX_APPS_PER_ACCOUNT) {
      throw DriftApiError.conflict(
        "app_limit_reached",
        `maximum of ${MAX_APPS_PER_ACCOUNT} developer applications reached`,
      );
    }

    const name = validateText(input.name, "name", 2, 64);
    const slug = validateSlug(input.slug);
    if (this.store.platformAppIdBySlug.has(slug)) {
      throw DriftApiError.conflict("slug_taken", "application slug is already taken");
    }
    const description = validateText(input.description, "description", 2, 500, true);
    const kind = input.kind ?? "integration";

    let redirectUris: string[] = [];
    if (input.redirect_uris !== undefined && input.redirect_uris !== null) {
      if (!Array.isArray(input.redirect_uris) || input.redirect_uris.length > 10) {
        throw DriftApiError.invalidRequest("redirect_uris must be an array of at most 10 HTTPS URLs");
      }
      redirectUris = input.redirect_uris.map((u) => {
        if (typeof u !== "string") {
          throw DriftApiError.invalidRequest("redirect_uris must contain only strings");
        }
        return validatePublicHttpsUrl(u, "redirect_uri");
      });
    }

    const requestedScopes =
      input.requested_scopes !== undefined
        ? validateScopes(input.requested_scopes, "requested_scopes")
        : (["communities:read", "channels:read", "messages:read"] as PlatformScope[]);

    const now = new Date().toISOString();
    const record: PlatformAppRecord = {
      id: crypto.randomUUID(),
      owner_id: actorId,
      name,
      slug,
      description,
      kind,
      status: "active",
      redirect_uris: redirectUris,
      requested_scopes: requestedScopes,
      created_at: now,
      updated_at: now,
    };
    this.store.platformApps.set(record.id, record);
    this.store.platformAppIdBySlug.set(record.slug, record.id);
    this.store.recordAudit({
      scope: "platform",
      action: "app.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: null,
      channel_id: null,
      metadata: { slug: record.slug, kind: record.kind },
    });
    return this.toAppView(record);
  }

  public listMyApps(actorId: string): PlatformAppView[] {
    const out: PlatformAppView[] = [];
    for (const app of this.store.platformApps.values()) {
      if (app.owner_id === actorId) {
        out.push(this.toAppView(app));
      }
    }
    out.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return out;
  }

  public getMyApp(actorId: string, appId: string): PlatformAppView {
    return this.toAppView(this.ownedApp(actorId, appId));
  }

  public updateMyApp(
    actorId: string,
    appId: string,
    input: {
      name?: string;
      description?: string;
      status?: PlatformAppStatus;
      requested_scopes?: unknown;
    },
  ): PlatformAppView {
    const app = this.ownedApp(actorId, appId);
    if (input.name !== undefined) {
      app.name = validateText(input.name, "name", 2, 64);
    }
    if (input.description !== undefined) {
      app.description = validateText(input.description, "description", 2, 500, true);
    }
    if (input.status !== undefined) {
      if (input.status !== "active" && input.status !== "disabled") {
        throw DriftApiError.invalidRequest("status must be active or disabled");
      }
      app.status = input.status;
    }
    if (input.requested_scopes !== undefined) {
      app.requested_scopes = validateScopes(input.requested_scopes, "requested_scopes");
    }
    app.updated_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "platform",
      action: "app.updated",
      actor_id: actorId,
      target_id: app.id,
      community_id: null,
      channel_id: null,
      metadata: { status: app.status },
    });
    return this.toAppView(app);
  }

  public deleteMyApp(actorId: string, appId: string): void {
    const app = this.ownedApp(actorId, appId);
    const now = new Date().toISOString();
    for (const token of this.store.platformApiTokens.values()) {
      if (token.app_id === app.id && token.revoked_at === null) {
        token.revoked_at = now;
        this.store.platformTokenIdByHash.delete(token.token_hash);
      }
    }
    for (const [id, plugin] of this.store.platformPlugins.entries()) {
      if (plugin.app_id === app.id) {
        this.store.platformPlugins.delete(id);
      }
    }
    this.store.platformAppIdBySlug.delete(app.slug);
    this.store.platformApps.delete(app.id);
    this.store.recordAudit({
      scope: "platform",
      action: "app.deleted",
      actor_id: actorId,
      target_id: app.id,
      community_id: null,
      channel_id: null,
      metadata: { slug: app.slug },
    });
  }

  // ---- Scoped API Tokens (drift_pat_*) ----

  private toTokenView(rec: PlatformApiTokenRecord): PlatformApiTokenView {
    return {
      id: rec.id,
      app_id: rec.app_id,
      community_id: rec.community_id,
      label: rec.label,
      token_prefix: rec.token_prefix,
      scopes: [...rec.scopes],
      created_at: rec.created_at,
      last_used_at: rec.last_used_at,
      expires_at: rec.expires_at,
      revoked_at: rec.revoked_at,
    };
  }

  public issueToken(
    actorId: string,
    appId: string,
    input: {
      label: string;
      scopes: unknown;
      community_slug?: string | null;
      expires_in_days?: number | null;
    },
  ): CreatedPlatformApiTokenView {
    const app = this.ownedApp(actorId, appId);
    if (app.status !== "active") {
      throw DriftApiError.conflict("app_disabled", "cannot issue tokens for a disabled app");
    }
    let activeCount = 0;
    for (const t of this.store.platformApiTokens.values()) {
      if (t.app_id === app.id && t.revoked_at === null) activeCount += 1;
    }
    if (activeCount >= MAX_TOKENS_PER_APP) {
      throw DriftApiError.conflict(
        "token_limit_reached",
        `maximum of ${MAX_TOKENS_PER_APP} active tokens per app`,
      );
    }

    const label = validateText(input.label, "label", 2, 64);
    const scopes = validateScopes(input.scopes);
    if (scopes.length === 0) {
      throw DriftApiError.invalidRequest("at least one scope must be selected");
    }

    let communityId: string | null = null;
    if (input.community_slug) {
      const slug = input.community_slug.trim().toLowerCase();
      const cid = this.store.communityIdBySlug.get(slug);
      const comm = cid ? this.store.communities.get(cid) : undefined;
      if (
        !comm ||
        comm.status === "deleted" ||
        !this.store.communityMembers.has(this.store.memberKey(comm.id, actorId))
      ) {
        throw DriftApiError.notFound("community was not found");
      }
      communityId = comm.id;
    }

    let expiresAt: string | null = null;
    if (input.expires_in_days !== undefined && input.expires_in_days !== null) {
      if (
        !Number.isInteger(input.expires_in_days) ||
        input.expires_in_days < 1 ||
        input.expires_in_days > 365
      ) {
        throw DriftApiError.invalidRequest("expires_in_days must be between 1 and 365");
      }
      expiresAt = new Date(
        Date.now() + input.expires_in_days * 24 * 60 * 60 * 1000,
      ).toISOString();
    }

    const rawSecret = crypto.randomBytes(32).toString("base64url");
    const plaintext = `drift_pat_${rawSecret}`;
    const tokenHash = sha256Hex(plaintext);
    const now = new Date().toISOString();

    const record: PlatformApiTokenRecord = {
      id: crypto.randomUUID(),
      app_id: app.id,
      owner_id: actorId,
      community_id: communityId,
      label,
      token_prefix: plaintext.slice(0, 16),
      token_hash: tokenHash,
      scopes,
      created_at: now,
      last_used_at: null,
      expires_at: expiresAt,
      revoked_at: null,
    };

    this.store.platformApiTokens.set(record.id, record);
    this.store.platformTokenIdByHash.set(tokenHash, record.id);
    this.store.recordAudit({
      scope: "platform",
      action: "token.issued",
      actor_id: actorId,
      target_id: record.id,
      community_id: communityId,
      channel_id: null,
      metadata: { app_id: app.id, scopes },
    });
    return {
      token: plaintext,
      metadata: this.toTokenView(record),
    };
  }

  public listTokens(actorId: string, appId: string): PlatformApiTokenView[] {
    const app = this.ownedApp(actorId, appId);
    const out: PlatformApiTokenView[] = [];
    for (const token of this.store.platformApiTokens.values()) {
      if (token.app_id === app.id) {
        out.push(this.toTokenView(token));
      }
    }
    out.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return out;
  }

  public revokeToken(actorId: string, appId: string, tokenId: string): void {
    const app = this.ownedApp(actorId, appId);
    const token = this.store.platformApiTokens.get(tokenId);
    if (!token || token.app_id !== app.id || token.revoked_at !== null) {
      throw DriftApiError.notFound("API token was not found");
    }
    token.revoked_at = new Date().toISOString();
    this.store.platformTokenIdByHash.delete(token.token_hash);
    this.tokenHits.delete(token.id);
    this.store.recordAudit({
      scope: "platform",
      action: "token.revoked",
      actor_id: actorId,
      target_id: token.id,
      community_id: token.community_id,
      channel_id: null,
      metadata: { app_id: app.id },
    });
  }

  public authenticatePlatformToken(rawToken: string): AuthenticatedPlatformToken {
    if (!rawToken.startsWith("drift_pat_") || rawToken.length < 24) {
      throw DriftApiError.unauthorized("invalid_token", "invalid platform API token");
    }
    const candidateHash = sha256Hex(rawToken);
    const tokenId = this.store.platformTokenIdByHash.get(candidateHash);
    const rec = tokenId ? this.store.platformApiTokens.get(tokenId) : undefined;
    if (!rec || !safeHexEqual(rec.token_hash, candidateHash)) {
      throw DriftApiError.unauthorized("invalid_token", "invalid platform API token");
    }
    if (rec.revoked_at !== null) {
      throw DriftApiError.unauthorized("invalid_token", "platform API token has been revoked");
    }
    if (rec.expires_at && Date.parse(rec.expires_at) <= Date.now()) {
      throw DriftApiError.unauthorized("invalid_token", "platform API token has expired");
    }
    const app = this.store.platformApps.get(rec.app_id);
    if (!app || app.status !== "active") {
      throw DriftApiError.unauthorized("invalid_token", "developer application is disabled");
    }
    const owner = this.store.accounts.get(rec.owner_id);
    if (!owner || owner.status !== "active") {
      throw DriftApiError.unauthorized("invalid_token", "token owner account is inactive");
    }

    // Sliding window rate limit per API token
    const nowMs = Date.now();
    const cutoff = nowMs - TOKEN_RATE_LIMIT_WINDOW_MS;
    const hits = (this.tokenHits.get(rec.id) ?? []).filter((t) => t >= cutoff);
    if (hits.length >= TOKEN_RATE_LIMIT_MAX_REQUESTS) {
      throw DriftApiError.tooManyRequests(
        "rate_limited",
        "API token rate limit exceeded; retry shortly",
      );
    }
    hits.push(nowMs);
    this.tokenHits.set(rec.id, hits);

    rec.last_used_at = new Date(nowMs).toISOString();
    return { token: rec, app };
  }

  public requireScope(
    auth: AuthenticatedPlatformToken,
    scope: PlatformScope,
    communityId?: string | null,
  ): void {
    if (!auth.token.scopes.includes(scope)) {
      throw DriftApiError.forbidden(`token is missing required scope '${scope}'`);
    }
    if (
      communityId &&
      auth.token.community_id !== null &&
      auth.token.community_id !== communityId
    ) {
      throw DriftApiError.notFound("community was not found");
    }
  }

  // ---- Workspace Webhooks ----

  private requireCommunityManager(actorId: string, slug: string): { id: string; slug: string } {
    const normalized = slug.trim().toLowerCase();
    const communityId = this.store.communityIdBySlug.get(normalized);
    const comm = communityId ? this.store.communities.get(communityId) : undefined;
    if (
      !comm ||
      comm.status !== "active" ||
      !this.store.communityMembers.has(this.store.memberKey(comm.id, actorId))
    ) {
      throw DriftApiError.notFound("community was not found");
    }
    const perms = evaluateWorkspacePermissionInStore(this.store, comm.id, actorId);
    if ((perms & (MANAGE_COMMUNITY | ADMINISTRATOR)) === 0) {
      throw DriftApiError.forbidden("MANAGE_COMMUNITY permission is required");
    }
    return { id: comm.id, slug: comm.slug };
  }

  private toWebhookView(wh: PlatformWebhookRecord): PlatformWebhookView {
    return {
      id: wh.id,
      community_id: wh.community_id,
      app_id: wh.app_id,
      created_by: wh.created_by,
      name: wh.name,
      target_url: wh.target_url,
      events: [...wh.events],
      enabled: wh.enabled,
      secret_prefix: wh.secret_prefix,
      created_at: wh.created_at,
      updated_at: wh.updated_at,
    };
  }

  public createWebhook(
    actorId: string,
    communitySlug: string,
    input: {
      name: string;
      target_url: string;
      events: unknown;
      app_id?: string | null;
    },
  ): CreatedPlatformWebhookView {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    let count = 0;
    for (const wh of this.store.platformWebhooks.values()) {
      if (wh.community_id === comm.id) count += 1;
    }
    if (count >= MAX_WEBHOOKS_PER_COMMUNITY) {
      throw DriftApiError.conflict(
        "webhook_limit_reached",
        `maximum of ${MAX_WEBHOOKS_PER_COMMUNITY} webhooks per workspace`,
      );
    }

    const name = validateText(input.name, "name", 2, 64);
    const targetUrl = validatePublicHttpsUrl(input.target_url, "target_url");
    const events = validateWebhookEvents(input.events);

    let appId: string | null = null;
    if (input.app_id) {
      const app = this.ownedApp(actorId, input.app_id);
      appId = app.id;
    }

    const signingSecret = `whsec_${crypto.randomBytes(24).toString("base64url")}`;
    const now = new Date().toISOString();
    const record: PlatformWebhookRecord = {
      id: crypto.randomUUID(),
      community_id: comm.id,
      app_id: appId,
      created_by: actorId,
      name,
      target_url: targetUrl,
      events,
      enabled: true,
      signing_secret: signingSecret,
      secret_prefix: signingSecret.slice(0, 12),
      created_at: now,
      updated_at: now,
    };

    this.store.platformWebhooks.set(record.id, record);
    this.store.platformWebhookDeliveries.set(record.id, []);
    this.store.recordAudit({
      scope: "platform",
      action: "webhook.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: comm.id,
      channel_id: null,
      metadata: { events },
    });
    return {
      webhook: this.toWebhookView(record),
      signing_secret: signingSecret,
    };
  }

  public listWebhooks(actorId: string, communitySlug: string): PlatformWebhookView[] {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const out: PlatformWebhookView[] = [];
    for (const wh of this.store.platformWebhooks.values()) {
      if (wh.community_id === comm.id) out.push(this.toWebhookView(wh));
    }
    out.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return out;
  }

  public updateWebhook(
    actorId: string,
    communitySlug: string,
    webhookId: string,
    input: {
      name?: string;
      target_url?: string;
      events?: unknown;
      enabled?: boolean;
    },
  ): PlatformWebhookView {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const wh = this.store.platformWebhooks.get(webhookId);
    if (!wh || wh.community_id !== comm.id) {
      throw DriftApiError.notFound("webhook was not found");
    }
    if (input.name !== undefined) wh.name = validateText(input.name, "name", 2, 64);
    if (input.target_url !== undefined) {
      wh.target_url = validatePublicHttpsUrl(input.target_url, "target_url");
    }
    if (input.events !== undefined) wh.events = validateWebhookEvents(input.events);
    if (input.enabled !== undefined) wh.enabled = input.enabled;
    wh.updated_at = new Date().toISOString();
    return this.toWebhookView(wh);
  }

  public rotateWebhookSecret(
    actorId: string,
    communitySlug: string,
    webhookId: string,
  ): CreatedPlatformWebhookView {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const wh = this.store.platformWebhooks.get(webhookId);
    if (!wh || wh.community_id !== comm.id) {
      throw DriftApiError.notFound("webhook was not found");
    }
    const nextSecret = `whsec_${crypto.randomBytes(24).toString("base64url")}`;
    wh.signing_secret = nextSecret;
    wh.secret_prefix = nextSecret.slice(0, 12);
    wh.updated_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "platform",
      action: "webhook.secret_rotated",
      actor_id: actorId,
      target_id: wh.id,
      community_id: comm.id,
      channel_id: null,
      metadata: {},
    });
    return {
      webhook: this.toWebhookView(wh),
      signing_secret: nextSecret,
    };
  }

  public deleteWebhook(actorId: string, communitySlug: string, webhookId: string): void {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const wh = this.store.platformWebhooks.get(webhookId);
    if (!wh || wh.community_id !== comm.id) {
      throw DriftApiError.notFound("webhook was not found");
    }
    this.store.platformWebhooks.delete(webhookId);
    this.store.platformWebhookDeliveries.delete(webhookId);
    this.store.recordAudit({
      scope: "platform",
      action: "webhook.deleted",
      actor_id: actorId,
      target_id: webhookId,
      community_id: comm.id,
      channel_id: null,
      metadata: {},
    });
  }

  public listWebhookDeliveries(
    actorId: string,
    communitySlug: string,
    webhookId: string,
  ): PlatformWebhookDeliveryView[] {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const wh = this.store.platformWebhooks.get(webhookId);
    if (!wh || wh.community_id !== comm.id) {
      throw DriftApiError.notFound("webhook was not found");
    }
    return [...(this.store.platformWebhookDeliveries.get(webhookId) ?? [])];
  }

  public recordSignedDelivery(
    webhook: PlatformWebhookRecord,
    event: PlatformWebhookEvent | "webhook.ping",
    data: Record<string, unknown>,
  ): PlatformWebhookDeliveryRecord {
    const ts = Math.floor(Date.now() / 1000);
    const envelope = JSON.stringify({
      id: crypto.randomUUID(),
      event,
      community_id: webhook.community_id,
      timestamp: new Date(ts * 1000).toISOString(),
      data,
    });
    const delivery: PlatformWebhookDeliveryRecord = {
      id: crypto.randomUUID(),
      webhook_id: webhook.id,
      community_id: webhook.community_id,
      event,
      status: "signed",
      http_status: null,
      payload_sha256: sha256Hex(envelope),
      signature_header: signWebhookPayload(webhook.signing_secret, ts, envelope),
      timestamp_unix: ts,
      last_error: null,
      created_at: new Date().toISOString(),
    };
    const list = this.store.platformWebhookDeliveries.get(webhook.id) ?? [];
    list.unshift(delivery);
    if (list.length > MAX_DELIVERIES_PER_WEBHOOK) {
      list.length = MAX_DELIVERIES_PER_WEBHOOK;
    }
    this.store.platformWebhookDeliveries.set(webhook.id, list);
    return delivery;
  }

  public pingWebhook(
    actorId: string,
    communitySlug: string,
    webhookId: string,
  ): PlatformWebhookDeliveryView {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const wh = this.store.platformWebhooks.get(webhookId);
    if (!wh || wh.community_id !== comm.id) {
      throw DriftApiError.notFound("webhook was not found");
    }
    return this.recordSignedDelivery(wh, "webhook.ping", {
      message: "DRIFT signed webhook ping verification",
      webhook_id: wh.id,
    });
  }

  public emitWorkspaceEvent(
    event: PlatformWebhookEvent,
    communityId: string,
    data: Record<string, unknown>,
  ): number {
    let signedCount = 0;
    for (const wh of this.store.platformWebhooks.values()) {
      if (!wh.enabled || wh.community_id !== communityId) continue;
      if (!wh.events.includes(event)) continue;
      this.recordSignedDelivery(wh, event, data);
      signedCount += 1;
    }
    return signedCount;
  }

  // ---- Workspace Plugins & Extensions ----

  private toPluginView(plugin: PlatformPluginRecord): PlatformPluginView {
    return {
      id: plugin.id,
      app_id: plugin.app_id,
      community_id: plugin.community_id,
      installed_by: plugin.installed_by,
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      capabilities: [...plugin.capabilities],
      slash_commands: plugin.slash_commands.map((c) => ({ ...c })),
      webhook_url: plugin.webhook_url,
      status: plugin.status,
      created_at: plugin.created_at,
      updated_at: plugin.updated_at,
    };
  }

  public installPlugin(
    actorId: string,
    communitySlug: string,
    input: {
      app_id: string;
      name: string;
      version: string;
      description: string;
      capabilities: unknown;
      slash_commands?: unknown;
      webhook_url?: string | null;
    },
  ): PlatformPluginView {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const app = this.store.platformApps.get(input.app_id);
    if (!app || app.status !== "active") {
      throw DriftApiError.notFound("developer application was not found");
    }
    if (app.owner_id !== actorId) {
      throw DriftApiError.forbidden("only the application owner can install this plugin");
    }

    let count = 0;
    const takenCommands = new Set<string>();
    for (const existing of this.store.platformPlugins.values()) {
      if (existing.community_id !== comm.id) continue;
      count += 1;
      for (const cmd of existing.slash_commands) takenCommands.add(cmd.name);
      if (existing.app_id === app.id) {
        throw DriftApiError.conflict("plugin_exists", "this application is already installed in this workspace");
      }
    }
    if (count >= MAX_PLUGINS_PER_COMMUNITY) {
      throw DriftApiError.conflict(
        "plugin_limit_reached",
        `maximum of ${MAX_PLUGINS_PER_COMMUNITY} plugins per workspace`,
      );
    }

    const name = validateText(input.name, "name", 2, 64);
    const version = input.version.trim();
    if (!/^\d+\.\d+\.\d+(-[a-z0-9.-]+)?$/i.test(version)) {
      throw DriftApiError.invalidRequest("version must follow semver (e.g. 1.0.0)");
    }
    const description = validateText(input.description, "description", 2, 400, true);
    const capabilities = validateScopes(input.capabilities, "capabilities");
    const slashCommands = validateSlashCommands(input.slash_commands);
    for (const cmd of slashCommands) {
      if (takenCommands.has(cmd.name)) {
        throw DriftApiError.conflict(
          "command_conflict",
          `slash command '/${cmd.name}' is already registered in this workspace`,
        );
      }
    }
    const webhookUrl = input.webhook_url
      ? validatePublicHttpsUrl(input.webhook_url, "webhook_url")
      : null;

    const now = new Date().toISOString();
    const record: PlatformPluginRecord = {
      id: crypto.randomUUID(),
      app_id: app.id,
      community_id: comm.id,
      installed_by: actorId,
      name,
      version,
      description,
      capabilities,
      slash_commands: slashCommands,
      webhook_url: webhookUrl,
      status: "enabled",
      created_at: now,
      updated_at: now,
    };
    this.store.platformPlugins.set(record.id, record);
    this.store.recordAudit({
      scope: "platform",
      action: "plugin.installed",
      actor_id: actorId,
      target_id: record.id,
      community_id: comm.id,
      channel_id: null,
      metadata: { app_id: app.id, version, command_count: slashCommands.length },
    });
    return this.toPluginView(record);
  }

  public listPlugins(actorId: string, communitySlug: string): PlatformPluginView[] {
    const normalized = communitySlug.trim().toLowerCase();
    const communityId = this.store.communityIdBySlug.get(normalized);
    const comm = communityId ? this.store.communities.get(communityId) : undefined;
    if (
      !comm ||
      comm.status === "deleted" ||
      !this.store.communityMembers.has(this.store.memberKey(comm.id, actorId))
    ) {
      throw DriftApiError.notFound("community was not found");
    }
    const out: PlatformPluginView[] = [];
    for (const p of this.store.platformPlugins.values()) {
      if (p.community_id === comm.id) out.push(this.toPluginView(p));
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  public setPluginStatus(
    actorId: string,
    communitySlug: string,
    pluginId: string,
    status: "enabled" | "disabled",
  ): PlatformPluginView {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const plugin = this.store.platformPlugins.get(pluginId);
    if (!plugin || plugin.community_id !== comm.id) {
      throw DriftApiError.notFound("plugin was not found");
    }
    plugin.status = status;
    plugin.updated_at = new Date().toISOString();
    return this.toPluginView(plugin);
  }

  public uninstallPlugin(actorId: string, communitySlug: string, pluginId: string): void {
    const comm = this.requireCommunityManager(actorId, communitySlug);
    const plugin = this.store.platformPlugins.get(pluginId);
    if (!plugin || plugin.community_id !== comm.id) {
      throw DriftApiError.notFound("plugin was not found");
    }
    this.store.platformPlugins.delete(pluginId);
    this.store.recordAudit({
      scope: "platform",
      action: "plugin.uninstalled",
      actor_id: actorId,
      target_id: pluginId,
      community_id: comm.id,
      channel_id: null,
      metadata: { app_id: plugin.app_id },
    });
  }

  // ---- OpenAPI 3.1 Specification ----

  public buildOpenApiSpec(): Record<string, unknown> {
    return {
      openapi: "3.1.0",
      info: {
        title: "DRIFT Platform API",
        version: `${PLATFORM_VERSION} (${API_VERSION})`,
        description:
          "First-party HTTP and realtime integration API for DRIFT workspaces, messaging, voice signaling, enterprise governance, webhooks, and plugins.",
      },
      servers: [{ url: "/api/v1", description: "DRIFT v1 API" }],
      components: {
        securitySchemes: {
          sessionBearer: {
            type: "http",
            scheme: "bearer",
            description: "User session bearer token from /auth/login or /auth/register.",
          },
          platformToken: {
            type: "http",
            scheme: "bearer",
            description: "Scoped developer API token prefixed with drift_pat_.",
          },
        },
      },
      paths: {
        "/release": { get: { summary: "DRIFT release manifest and capabilities", tags: ["Platform"] } },
        "/health/live": { get: { summary: "Liveness probe", tags: ["Platform"] } },
        "/health/ready": { get: { summary: "Readiness probe", tags: ["Platform"] } },
        "/auth/register": { post: { summary: "Register account", tags: ["Identity"] } },
        "/auth/login": { post: { summary: "Create device session", tags: ["Identity"] } },
        "/accounts/me/sessions": {
          get: {
            summary: "List active devices and sessions",
            tags: ["Identity"],
            security: [{ sessionBearer: [] }],
          },
        },
        "/platform/scopes": {
          get: { summary: "List canonical API token scopes", tags: ["Platform APIs"] },
        },
        "/platform/events": {
          get: { summary: "List webhook event types", tags: ["Platform APIs"] },
        },
        "/platform/openapi.json": {
          get: { summary: "Download OpenAPI 3.1 specification", tags: ["Platform APIs"] },
        },
        "/platform/apps": {
          get: {
            summary: "List caller's developer applications",
            tags: ["Platform APIs"],
            security: [{ sessionBearer: [] }],
          },
          post: {
            summary: "Create developer application",
            tags: ["Platform APIs"],
            security: [{ sessionBearer: [] }],
          },
        },
        "/platform/apps/{app_id}/tokens": {
          get: {
            summary: "List API tokens for an app",
            tags: ["Platform APIs"],
            security: [{ sessionBearer: [] }],
          },
          post: {
            summary: "Issue scoped drift_pat_* token (returned once)",
            tags: ["Platform APIs"],
            security: [{ sessionBearer: [] }],
          },
        },
        "/communities/{slug}/webhooks": {
          get: {
            summary: "List workspace webhooks",
            tags: ["Webhooks"],
            security: [{ sessionBearer: [] }],
          },
          post: {
            summary: "Create signed HTTPS workspace webhook",
            tags: ["Webhooks"],
            security: [{ sessionBearer: [] }],
          },
        },
        "/communities/{slug}/plugins": {
          get: {
            summary: "List installed workspace plugins",
            tags: ["Plugins"],
            security: [{ sessionBearer: [] }],
          },
          post: {
            summary: "Install a workspace extension manifest",
            tags: ["Plugins"],
            security: [{ sessionBearer: [] }],
          },
        },
        "/platform/bot/me": {
          get: {
            summary: "Inspect app and token identity",
            tags: ["Bot SDK"],
            security: [{ platformToken: [] }],
          },
        },
        "/platform/bot/communities": {
          get: {
            summary: "List communities visible to token",
            tags: ["Bot SDK"],
            security: [{ platformToken: [] }],
          },
        },
        "/platform/bot/communities/{slug}/channels": {
          get: {
            summary: "List visible channels in a workspace",
            tags: ["Bot SDK"],
            security: [{ platformToken: [] }],
          },
        },
        "/platform/bot/communities/{slug}/channels/{channel_id}/messages": {
          get: {
            summary: "Read messages using scoped API token",
            tags: ["Bot SDK"],
            security: [{ platformToken: [] }],
          },
          post: {
            summary: "Post message using scoped API token",
            tags: ["Bot SDK"],
            security: [{ platformToken: [] }],
          },
        },
        "/platform/bot/communities/{slug}/members": {
          get: {
            summary: "List workspace members using scoped API token",
            tags: ["Bot SDK"],
            security: [{ platformToken: [] }],
          },
        },
      },
    };
  }
}
