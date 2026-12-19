import crypto from "node:crypto";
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

export interface DriftConfig {
  serviceName: string;
  environment: DriftEnvironment;
  host: string;
  port: number;
  logFilter: string;
  shutdownGraceSecs: number;
  voice: VoiceConfig;
  media: MediaConfig;
}

export const API_VERSION = "v1";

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

export function loadConfig(): DriftConfig {
  const serviceName = (process.env.DRIFT_SERVICE_NAME ?? "drift").trim();
  if (serviceName.length < 1 || serviceName.length > 64) {
    throw new Error(
      "invalid configuration for DRIFT_SERVICE_NAME: must contain between 1 and 64 characters",
    );
  }

  const environment = parseEnvironment(process.env.DRIFT_ENVIRONMENT);
  const logFilter = (process.env.DRIFT_LOG_FILTER ?? "info").trim() || "info";

  const rawGrace = process.env.DRIFT_SHUTDOWN_GRACE_SECS;
  const shutdownGraceSecs = rawGrace ? Number.parseInt(rawGrace, 10) : 30;
  if (
    !Number.isFinite(shutdownGraceSecs) ||
    shutdownGraceSecs < 1 ||
    shutdownGraceSecs > 300
  ) {
    throw new Error(
      "invalid configuration for DRIFT_SHUTDOWN_GRACE_SECS: must be between 1 and 300 seconds",
    );
  }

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

  const rawMaxParticipants = process.env.DRIFT_VOICE_MAX_PARTICIPANTS;
  const maxParticipantsPerChannel = rawMaxParticipants
    ? Number.parseInt(rawMaxParticipants, 10)
    : 25;
  if (
    !Number.isFinite(maxParticipantsPerChannel) ||
    maxParticipantsPerChannel < 2 ||
    maxParticipantsPerChannel > 100
  ) {
    throw new Error(
      "invalid configuration for DRIFT_VOICE_MAX_PARTICIPANTS: must be between 2 and 100",
    );
  }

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

  const rawMaxFile = process.env.DRIFT_MEDIA_MAX_FILE_BYTES;
  const maxFileBytes = rawMaxFile
    ? Number.parseInt(rawMaxFile, 10)
    : 5 * 1024 * 1024;
  if (
    !Number.isFinite(maxFileBytes) ||
    maxFileBytes < 1024 ||
    maxFileBytes > 25 * 1024 * 1024
  ) {
    throw new Error(
      "invalid configuration for DRIFT_MEDIA_MAX_FILE_BYTES: must be between 1024 and 26214400 bytes",
    );
  }

  const rawQuota = process.env.DRIFT_MEDIA_USER_QUOTA_BYTES;
  const userQuotaBytes = rawQuota
    ? Number.parseInt(rawQuota, 10)
    : 50 * 1024 * 1024;
  if (
    !Number.isFinite(userQuotaBytes) ||
    userQuotaBytes < maxFileBytes ||
    userQuotaBytes > 2 * 1024 * 1024 * 1024
  ) {
    throw new Error(
      "invalid configuration for DRIFT_MEDIA_USER_QUOTA_BYTES: must be at least DRIFT_MEDIA_MAX_FILE_BYTES",
    );
  }

  const rawSignedTtl = process.env.DRIFT_MEDIA_SIGNED_URL_TTL_SECS;
  const signedUrlTtlSecs = rawSignedTtl
    ? Number.parseInt(rawSignedTtl, 10)
    : 300;
  if (
    !Number.isFinite(signedUrlTtlSecs) ||
    signedUrlTtlSecs < 30 ||
    signedUrlTtlSecs > 3600
  ) {
    throw new Error(
      "invalid configuration for DRIFT_MEDIA_SIGNED_URL_TTL_SECS: must be between 30 and 3600 seconds",
    );
  }

  const envSigningSecret = (process.env.DRIFT_MEDIA_SIGNING_SECRET ?? "").trim();
  const signingSecret =
    envSigningSecret.length > 0
      ? envSigningSecret
      : crypto.randomBytes(32).toString("hex");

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
  };
}
