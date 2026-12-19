import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

export type DriftEnvironment = "development" | "test" | "production";

export interface VoiceConfig {
  region: string;
  maxParticipantsPerChannel: number;
  stunUrls: string[];
  turnUrls: string[];
  turnSharedSecret: string;
}

export interface MediaConfig {
  storageDir: string;
  maxFileBytes: number;
  userQuotaBytes: number;
  signedUrlTtlSecs: number;
  signingSecret: string;
}

export interface InfraConfig {
  nodeId: string;
  trustProxy: boolean;
  maxInflightRequests: number;
  eventLoopLagThresholdMs: number;
  rateLimitAuthPerMin: number;
  rateLimitApiPerMin: number;
  persistenceDir: string;
  snapshotEnabled: boolean;
  snapshotIntervalSecs: number;
  snapshotMaxRetained: number;
  cacheMaxEntries: number;
  operatorTokenHash: string | null;
}

export interface SecurityConfig {
  allowedOrigins: string[];
  authMaxFailedAttempts: number;
  authLockoutSecs: number;
  idempotencyTtlSecs: number;
}

export interface DriftConfig {
  serviceName: string;
  environment: DriftEnvironment;
  host: string;
  port: number;
  logFilter: string;
  shutdownGraceSecs: number;
  voice: VoiceConfig;
  media: MediaConfig;
  infra: InfraConfig;
  security: SecurityConfig;
}

export const API_VERSION = "v1";
export const PLATFORM_VERSION = "1.0.0";
export const RELEASE_CHANNEL = "ga";

function parseEnvironment(value: string | undefined): DriftEnvironment {
  if (!value) return "development";
  const normalized = value.trim().toLowerCase();
  if (normalized === "development" || normalized === "dev") return "development";
  if (normalized === "test") return "test";
  if (normalized === "production" || normalized === "prod") return "production";
  throw new Error(
    "invalid configuration for DRIFT_ENVIRONMENT: expected development, test, or production",
  );
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

function parseBoundedInt(
  raw: string | undefined,
  envName: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw || raw.trim().length === 0) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `invalid configuration for ${envName}: must be between ${min} and ${max}`,
    );
  }
  return parsed;
}

function parseBooleanFlag(
  raw: string | undefined,
  envName: string,
  fallback: boolean,
): boolean {
  if (!raw || raw.trim().length === 0) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  throw new Error(
    `invalid configuration for ${envName}: expected true or false`,
  );
}

function parseIceUrls(
  raw: string | undefined,
  envName: string,
  allowedSchemes: readonly string[],
): string[] {
  if (!raw || raw.trim().length === 0) return [];
  const urls = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const url of urls) {
    const colonIdx = url.indexOf(":");
    const scheme = colonIdx > 0 ? url.slice(0, colonIdx).toLowerCase() : "";
    if (!allowedSchemes.includes(scheme) || /\s/.test(url) || url.length > 256) {
      throw new Error(
        `invalid configuration for ${envName}: entries must use ${allowedSchemes.join("/")}: scheme`,
      );
    }
  }
  return urls;
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw || raw.trim().length === 0) return [];
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const normalized: string[] = [];
  for (const entry of entries) {
    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new Error(
        "invalid configuration for DRIFT_ALLOWED_ORIGINS: entries must be valid http:// or https:// origins",
      );
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.pathname !== "/" ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0 ||
      parsed.username.length > 0 ||
      parsed.password.length > 0
    ) {
      throw new Error(
        "invalid configuration for DRIFT_ALLOWED_ORIGINS: entries must be bare http:// or https:// origins without paths or credentials",
      );
    }
    normalized.push(parsed.origin);
  }
  return Array.from(new Set(normalized));
}

function buildDefaultNodeId(): string {
  const sanitizedHost = os
    .hostname()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const base = sanitizedHost || "node";
  return `drift-${base}-${process.pid}`.slice(0, 64);
}

export function loadConfig(): DriftConfig {
  const serviceName = (process.env.DRIFT_SERVICE_NAME ?? "drift").trim();
  if (serviceName.length < 1 || serviceName.length > 64) {
    throw new Error(
      "invalid configuration for DRIFT_SERVICE_NAME: must contain between 1 and 64 characters",
    );
  }

  const environment = parseEnvironment(process.env.DRIFT_ENVIRONMENT);
  const logFilter = (process.env.DRIFT_LOG_FILTER ?? "info").trim() || "info";

  const shutdownGraceSecs = parseBoundedInt(
    process.env.DRIFT_SHUTDOWN_GRACE_SECS,
    "DRIFT_SHUTDOWN_GRACE_SECS",
    30,
    1,
    300,
  );

  const voiceRegion = (process.env.DRIFT_VOICE_REGION ?? "default").trim();
  if (
    voiceRegion.length < 1 ||
    voiceRegion.length > 32 ||
    !/^[a-z0-9-]+$/i.test(voiceRegion)
  ) {
    throw new Error(
      "invalid configuration for DRIFT_VOICE_REGION: must be 1-32 alphanumeric or hyphen characters",
    );
  }

  const maxParticipantsPerChannel = parseBoundedInt(
    process.env.DRIFT_VOICE_MAX_PARTICIPANTS,
    "DRIFT_VOICE_MAX_PARTICIPANTS",
    25,
    2,
    100,
  );

  const stunUrls = parseIceUrls(process.env.DRIFT_STUN_URLS, "DRIFT_STUN_URLS", [
    "stun",
    "stuns",
  ]);
  const turnUrls = parseIceUrls(process.env.DRIFT_TURN_URLS, "DRIFT_TURN_URLS", [
    "turn",
    "turns",
  ]);
  const turnSharedSecret = (process.env.DRIFT_TURN_SHARED_SECRET ?? "").trim();

  // AI Studio exposes port 3000 on 0.0.0.0 as the accessible entrypoint.
  let host = process.env.HOST ?? "0.0.0.0";
  let port = parsePort(process.env.PORT, 3000);

  if (process.env.DRIFT_BIND_ADDRESS && !process.env.PORT) {
    const raw = process.env.DRIFT_BIND_ADDRESS.trim();
    const lastColon = raw.lastIndexOf(":");
    if (lastColon > 0) {
      const bindHost = raw.slice(0, lastColon).replace(/^\[|\]$/g, "");
      const bindPort = parsePort(raw.slice(lastColon + 1), port);
      if (bindHost) host = bindHost;
      port = bindPort;
    }
  }

  const rawMediaDir = (process.env.DRIFT_MEDIA_STORAGE_DIR ?? ".drift-media").trim();
  const storageDir = path.resolve(process.cwd(), rawMediaDir || ".drift-media");

  const maxFileBytes = parseBoundedInt(
    process.env.DRIFT_MEDIA_MAX_FILE_BYTES,
    "DRIFT_MEDIA_MAX_FILE_BYTES",
    5 * 1024 * 1024,
    1024,
    25 * 1024 * 1024,
  );

  const userQuotaBytes = parseBoundedInt(
    process.env.DRIFT_MEDIA_USER_QUOTA_BYTES,
    "DRIFT_MEDIA_USER_QUOTA_BYTES",
    50 * 1024 * 1024,
    maxFileBytes,
    2 * 1024 * 1024 * 1024,
  );

  const signedUrlTtlSecs = parseBoundedInt(
    process.env.DRIFT_MEDIA_SIGNED_URL_TTL_SECS,
    "DRIFT_MEDIA_SIGNED_URL_TTL_SECS",
    300,
    30,
    3600,
  );

  const envSigningSecret = (process.env.DRIFT_MEDIA_SIGNING_SECRET ?? "").trim();
  const signingSecret =
    envSigningSecret.length > 0
      ? envSigningSecret
      : crypto.randomBytes(32).toString("hex");

  const nodeId = (process.env.DRIFT_NODE_ID ?? "").trim() || buildDefaultNodeId();
  if (nodeId.length < 2 || nodeId.length > 64 || !/^[a-z0-9._-]+$/i.test(nodeId)) {
    throw new Error(
      "invalid configuration for DRIFT_NODE_ID: must be 2-64 alphanumeric, dot, underscore, or hyphen characters",
    );
  }

  const trustProxy = parseBooleanFlag(
    process.env.DRIFT_TRUST_PROXY,
    "DRIFT_TRUST_PROXY",
    false,
  );
  const maxInflightRequests = parseBoundedInt(
    process.env.DRIFT_MAX_INFLIGHT_REQUESTS,
    "DRIFT_MAX_INFLIGHT_REQUESTS",
    500,
    20,
    10000,
  );
  const eventLoopLagThresholdMs = parseBoundedInt(
    process.env.DRIFT_EVENT_LOOP_LAG_MAX_MS,
    "DRIFT_EVENT_LOOP_LAG_MAX_MS",
    500,
    25,
    10000,
  );
  const rateLimitAuthPerMin = parseBoundedInt(
    process.env.DRIFT_RATE_LIMIT_AUTH_PER_MIN,
    "DRIFT_RATE_LIMIT_AUTH_PER_MIN",
    30,
    5,
    5000,
  );
  const rateLimitApiPerMin = parseBoundedInt(
    process.env.DRIFT_RATE_LIMIT_API_PER_MIN,
    "DRIFT_RATE_LIMIT_API_PER_MIN",
    300,
    20,
    50000,
  );

  const rawPersistDir = (process.env.DRIFT_PERSISTENCE_DIR ?? ".drift-data").trim();
  const persistenceDir = path.resolve(process.cwd(), rawPersistDir || ".drift-data");
  const snapshotEnabled = parseBooleanFlag(
    process.env.DRIFT_SNAPSHOT_ENABLED,
    "DRIFT_SNAPSHOT_ENABLED",
    environment !== "test",
  );
  const snapshotIntervalSecs = parseBoundedInt(
    process.env.DRIFT_SNAPSHOT_INTERVAL_SECS,
    "DRIFT_SNAPSHOT_INTERVAL_SECS",
    60,
    5,
    3600,
  );
  const snapshotMaxRetained = parseBoundedInt(
    process.env.DRIFT_SNAPSHOT_MAX_RETAINED,
    "DRIFT_SNAPSHOT_MAX_RETAINED",
    5,
    1,
    25,
  );
  const cacheMaxEntries = parseBoundedInt(
    process.env.DRIFT_CACHE_MAX_ENTRIES,
    "DRIFT_CACHE_MAX_ENTRIES",
    2000,
    100,
    50000,
  );

  const rawOperatorToken = (process.env.DRIFT_OPERATOR_TOKEN ?? "").trim();
  const operatorTokenHash =
    rawOperatorToken.length > 0
      ? crypto.createHash("sha256").update(rawOperatorToken).digest("hex")
      : null;

  const allowedOrigins = parseAllowedOrigins(process.env.DRIFT_ALLOWED_ORIGINS);
  const authMaxFailedAttempts = parseBoundedInt(
    process.env.DRIFT_AUTH_MAX_ATTEMPTS,
    "DRIFT_AUTH_MAX_ATTEMPTS",
    5,
    3,
    20,
  );
  const authLockoutSecs = parseBoundedInt(
    process.env.DRIFT_AUTH_LOCKOUT_SECS,
    "DRIFT_AUTH_LOCKOUT_SECS",
    900,
    15,
    86400,
  );
  const idempotencyTtlSecs = parseBoundedInt(
    process.env.DRIFT_IDEMPOTENCY_TTL_SECS,
    "DRIFT_IDEMPOTENCY_TTL_SECS",
    300,
    30,
    86400,
  );

  return {
    serviceName,
    environment,
    host,
    port,
    logFilter,
    shutdownGraceSecs,
    voice: {
      region: voiceRegion.toLowerCase(),
      maxParticipantsPerChannel,
      stunUrls,
      turnUrls,
      turnSharedSecret,
    },
    media: {
      storageDir,
      maxFileBytes,
      userQuotaBytes,
      signedUrlTtlSecs,
      signingSecret,
    },
    infra: {
      nodeId,
      trustProxy,
      maxInflightRequests,
      eventLoopLagThresholdMs,
      rateLimitAuthPerMin,
      rateLimitApiPerMin,
      persistenceDir,
      snapshotEnabled,
      snapshotIntervalSecs,
      snapshotMaxRetained,
      cacheMaxEntries,
      operatorTokenHash,
    },
    security: {
      allowedOrigins,
      authMaxFailedAttempts,
      authLockoutSecs,
      idempotencyTtlSecs,
    },
  };
}
