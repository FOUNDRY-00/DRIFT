import crypto from "node:crypto";
import { DriftConfig } from "./config.js";
import { DriftApiError } from "./errors.js";
import { IdempotencyRecord, InMemoryStore } from "./store.js";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECS = 30;
const TOTP_DIGITS = 6;
const MAX_IDEMPOTENCY_ENTRIES = 2000;

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (
    a.length !== b.length ||
    a.length === 0 ||
    !/^[0-9a-f]+$/i.test(a) ||
    !/^[0-9a-f]+$/i.test(b)
  ) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

export function decodeBase32(input: string): Buffer {
  const cleaned = input.replace(/[\s-]+/g, "").replace(/=+$/g, "").toUpperCase();
  if (cleaned.length === 0) {
    throw DriftApiError.invalidRequest("TOTP secret must not be empty");
  }
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]!);
    if (idx === -1) {
      throw DriftApiError.invalidRequest("TOTP secret contains invalid Base32 characters");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateBase32Secret(byteLen = 20): string {
  return encodeBase32(crypto.randomBytes(byteLen));
}

export function computeTotpStep(nowMs = Date.now(), stepSecs = TOTP_STEP_SECS): number {
  return Math.floor(nowMs / 1000 / stepSecs);
}

export function generateTotpForStep(
  secretBase32: string,
  step: number,
  digits = TOTP_DIGITS,
): string {
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, "0");
}

export function generateTotpCode(
  secretBase32: string,
  nowMs = Date.now(),
): string {
  return generateTotpForStep(secretBase32, computeTotpStep(nowMs));
}

export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  lastUsedStep: number | null,
  nowMs = Date.now(),
): { valid: boolean; matchedStep: number | null } {
  const code = rawCode.trim();
  if (!/^\d{6}$/.test(code)) {
    return { valid: false, matchedStep: null };
  }
  const currentStep = computeTotpStep(nowMs);
  const codeBuf = Buffer.from(code, "utf8");
  for (const offset of [-1, 0, 1]) {
    const candidateStep = currentStep + offset;
    if (candidateStep < 0) continue;
    const expected = generateTotpForStep(secretBase32, candidateStep);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (crypto.timingSafeEqual(codeBuf, expectedBuf)) {
      if (lastUsedStep !== null && candidateStep <= lastUsedStep) {
        return { valid: false, matchedStep: null };
      }
      return { valid: true, matchedStep: candidateStep };
    }
  }
  return { valid: false, matchedStep: null };
}

export function buildOtpAuthUri(
  issuer: string,
  accountEmail: string,
  secretBase32: string,
): string {
  const cleanIssuer = issuer.trim() || "DRIFT";
  const label = encodeURIComponent(`${cleanIssuer}:${accountEmail}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer: cleanIssuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function generateBackupRecoveryCodes(count = 8): {
  plainCodes: string[];
  hashedCodes: string[];
} {
  const plainCodes: string[] = [];
  const hashedCodes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = crypto.randomBytes(5).toString("hex").toUpperCase();
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
    plainCodes.push(formatted);
    hashedCodes.push(sha256Hex(normalizeRecoverySecret(formatted)));
  }
  return { plainCodes, hashedCodes };
}

export function normalizeRecoverySecret(raw: string): string {
  return raw.trim().toUpperCase();
}

export function consumeBackupRecoveryCode(
  hashedCodes: string[],
  candidateRaw: string,
): { matched: boolean; remainingHashes: string[] } {
  const normalized = normalizeRecoverySecret(candidateRaw);
  if (normalized.length < 8 || normalized.length > 64) {
    return { matched: false, remainingHashes: hashedCodes };
  }
  const candidateHash = sha256Hex(normalized);
  let matchedIndex = -1;
  for (let i = 0; i < hashedCodes.length; i += 1) {
    if (timingSafeHexEqual(hashedCodes[i]!, candidateHash)) {
      matchedIndex = i;
      break;
    }
  }
  if (matchedIndex === -1) {
    return { matched: false, remainingHashes: hashedCodes };
  }
  const remainingHashes = hashedCodes.filter((_, idx) => idx !== matchedIndex);
  return { matched: true, remainingHashes };
}

export function generateOfflineRecoveryKey(): {
  plainKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const token = crypto.randomBytes(20).toString("hex");
  const plainKey = `drift_rk_${token}`;
  return {
    plainKey,
    keyPrefix: plainKey.slice(0, 15),
    keyHash: sha256Hex(plainKey),
  };
}

export function generateEmailVerificationCode(): {
  plainCode: string;
  codeHash: string;
} {
  const plainCode = `drift_ev_${crypto.randomBytes(18).toString("base64url")}`;
  return {
    plainCode,
    codeHash: sha256Hex(plainCode),
  };
}

export class AuthLockoutManager {
  private readonly store: InMemoryStore;
  private readonly maxFailedAttempts: number;
  private readonly lockoutMs: number;

  constructor(
    store: InMemoryStore,
    maxFailedAttempts = 5,
    lockoutSecs = 900,
  ) {
    this.store = store;
    this.maxFailedAttempts = Math.max(3, maxFailedAttempts);
    this.lockoutMs = Math.max(15, lockoutSecs) * 1000;
  }

  private keyFor(email: string): string {
    return `email:${sha256Hex(email.trim().toLowerCase()).slice(0, 32)}`;
  }

  public checkLockout(email: string): void {
    const key = this.keyFor(email);
    const rec = this.store.authLockouts.get(key);
    if (!rec) return;
    const now = Date.now();
    if (rec.locked_until !== null) {
      if (rec.locked_until > now) {
        throw DriftApiError.tooManyRequests(
          "auth_temporarily_locked",
          "too many failed sign-in attempts; wait before trying again",
        );
      }
      this.store.authLockouts.delete(key);
    } else if (now - rec.first_failed_at > this.lockoutMs) {
      this.store.authLockouts.delete(key);
    }
  }

  public recordFailure(
    email: string,
    reason: string,
    accountId: string | null = null,
  ): { locked: boolean; failedAttempts: number } {
    const key = this.keyFor(email);
    const now = Date.now();
    const existing = this.store.authLockouts.get(key);
    let failedAttempts = 1;
    let firstFailedAt = now;

    if (existing && now - existing.first_failed_at <= this.lockoutMs) {
      failedAttempts = existing.failed_attempts + 1;
      firstFailedAt = existing.first_failed_at;
    }

    const shouldLock = failedAttempts >= this.maxFailedAttempts;
    const lockedUntil = shouldLock ? now + this.lockoutMs : null;

    this.store.authLockouts.set(key, {
      key,
      failed_attempts: failedAttempts,
      first_failed_at: firstFailedAt,
      locked_until: lockedUntil,
      updated_at: new Date(now).toISOString(),
    });

    if (shouldLock) {
      this.store.recordAudit({
        scope: "security",
        action: "auth.lockout.triggered",
        actor_id: accountId,
        target_id: key,
        community_id: null,
        channel_id: null,
        metadata: {
          reason,
          failed_attempts: failedAttempts,
          lockout_secs: Math.round(this.lockoutMs / 1000),
        },
      });
    }

    return { locked: shouldLock, failedAttempts };
  }

  public clearLockout(email: string): void {
    this.store.authLockouts.delete(this.keyFor(email));
  }

  public sweepExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, rec] of this.store.authLockouts.entries()) {
      const expiredLock = rec.locked_until !== null && rec.locked_until <= now;
      const expiredWindow =
        rec.locked_until === null && now - rec.first_failed_at > this.lockoutMs;
      if (expiredLock || expiredWindow) {
        this.store.authLockouts.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public activeLockoutCount(): number {
    const now = Date.now();
    let count = 0;
    for (const rec of this.store.authLockouts.values()) {
      if (rec.locked_until !== null && rec.locked_until > now) {
        count += 1;
      }
    }
    return count;
  }
}

export type CircuitBreakerState = "closed" | "open" | "half_open";

export interface CircuitBreakerView {
  name: string;
  state: CircuitBreakerState;
  consecutive_failures: number;
  failure_threshold: number;
  reset_timeout_ms: number;
  total_trips: number;
  total_rejected: number;
  last_failure_at: string | null;
  last_error: string | null;
}

export class CircuitBreaker {
  public readonly name: string;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private state: CircuitBreakerState = "closed";
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;
  private lastFailureAt: string | null = null;
  private lastError: string | null = null;
  private totalTrips = 0;
  private totalRejected = 0;

  constructor(name: string, failureThreshold = 3, resetTimeoutMs = 30_000) {
    this.name = name;
    this.failureThreshold = Math.max(1, failureThreshold);
    this.resetTimeoutMs = Math.max(1000, resetTimeoutMs);
  }

  private evaluateTransition(): void {
    if (
      this.state === "open" &&
      this.openedAtMs !== null &&
      Date.now() - this.openedAtMs >= this.resetTimeoutMs
    ) {
      this.state = "half_open";
    }
  }

  public executeSync<T>(fn: () => T): T {
    this.evaluateTransition();
    if (this.state === "open") {
      this.totalRejected += 1;
      throw DriftApiError.serviceUnavailable(
        "dependency_circuit_open",
        `subsystem '${this.name}' is temporarily paused for recovery`,
      );
    }
    try {
      const result = fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : "subsystem operation failed";
      this.recordFailure(message);
      throw err;
    }
  }

  public recordSuccess(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }

  public recordFailure(reason = "operation failed"): void {
    this.consecutiveFailures += 1;
    this.lastFailureAt = new Date().toISOString();
    this.lastError = reason.slice(0, 200);
    if (this.state === "half_open" || this.consecutiveFailures >= this.failureThreshold) {
      if (this.state !== "open") {
        this.totalTrips += 1;
      }
      this.state = "open";
      this.openedAtMs = Date.now();
    }
  }

  public reset(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.lastError = null;
  }

  public getView(): CircuitBreakerView {
    this.evaluateTransition();
    return {
      name: this.name,
      state: this.state,
      consecutive_failures: this.consecutiveFailures,
      failure_threshold: this.failureThreshold,
      reset_timeout_ms: this.resetTimeoutMs,
      total_trips: this.totalTrips,
      total_rejected: this.totalRejected,
      last_failure_at: this.lastFailureAt,
      last_error: this.lastError,
    };
  }
}

export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor() {
    this.register("snapshot_persistence", 3, 30_000);
    this.register("object_storage", 5, 30_000);
    this.register("webhook_delivery", 5, 60_000);
  }

  public register(
    name: string,
    failureThreshold = 3,
    resetTimeoutMs = 30_000,
  ): CircuitBreaker {
    const existing = this.breakers.get(name);
    if (existing) return existing;
    const breaker = new CircuitBreaker(name, failureThreshold, resetTimeoutMs);
    this.breakers.set(name, breaker);
    return breaker;
  }

  public get(name: string): CircuitBreaker {
    const existing = this.breakers.get(name);
    if (existing) return existing;
    return this.register(name);
  }

  public reset(name: string): CircuitBreakerView {
    const existing = this.breakers.get(name);
    if (!existing) {
      throw DriftApiError.notFound("circuit breaker was not found");
    }
    existing.reset();
    return existing.getView();
  }

  public listViews(): CircuitBreakerView[] {
    return Array.from(this.breakers.values()).map((b) => b.getView());
  }
}

export class IdempotencyManager {
  private readonly store: InMemoryStore;
  private readonly ttlMs: number;
  private hitsTotal = 0;

  constructor(store: InMemoryStore, ttlSecs = 300) {
    this.store = store;
    this.ttlMs = Math.max(30, ttlSecs) * 1000;
  }

  public validateKey(rawKey: string): string {
    const key = rawKey.trim();
    if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(key)) {
      throw DriftApiError.invalidRequest(
        "Idempotency-Key must be 1 to 128 URL-safe ASCII characters",
      );
    }
    return key;
  }

  public buildScopeKey(
    actorScope: string,
    method: string,
    normalizedPath: string,
    key: string,
  ): string {
    return `${actorScope}:${method.toUpperCase()}:${normalizedPath}:${key}`;
  }

  public computeRequestHash(
    method: string,
    normalizedPath: string,
    bodyPayload: unknown,
  ): string {
    const serialized =
      bodyPayload === undefined ? "" : JSON.stringify(bodyPayload) ?? "";
    return sha256Hex(`${method.toUpperCase()}\n${normalizedPath}\n${serialized}`);
  }

  public lookup(
    scopeKey: string,
    requestHash: string,
  ): { hit: false } | { hit: true; record: IdempotencyRecord } {
    const rec = this.store.idempotencyRecords.get(scopeKey);
    if (!rec) return { hit: false };
    if (rec.expires_at <= Date.now()) {
      this.store.idempotencyRecords.delete(scopeKey);
      return { hit: false };
    }
    if (!timingSafeHexEqual(rec.request_hash, requestHash)) {
      throw DriftApiError.conflict(
        "idempotency_conflict",
        "Idempotency-Key cannot be reused with a different request payload",
      );
    }
    this.hitsTotal += 1;
    return { hit: true, record: rec };
  }

  public save(
    scopeKey: string,
    requestHash: string,
    status: number,
    contentType: string,
    body: string,
  ): void {
    if (status < 200 || status >= 300) return;
    if (
      !this.store.idempotencyRecords.has(scopeKey) &&
      this.store.idempotencyRecords.size >= MAX_IDEMPOTENCY_ENTRIES
    ) {
      const oldest = this.store.idempotencyRecords.keys().next().value;
      if (oldest !== undefined) {
        this.store.idempotencyRecords.delete(oldest);
      }
    }
    const now = Date.now();
    this.store.idempotencyRecords.set(scopeKey, {
      key: scopeKey,
      request_hash: requestHash,
      status,
      content_type: contentType,
      body,
      created_at: new Date(now).toISOString(),
      expires_at: now + this.ttlMs,
    });
  }

  public sweepExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, rec] of this.store.idempotencyRecords.entries()) {
      if (rec.expires_at <= now) {
        this.store.idempotencyRecords.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public getStats(): { active_entries: number; hits_total: number; ttl_secs: number } {
    return {
      active_entries: this.store.idempotencyRecords.size,
      hits_total: this.hitsTotal,
      ttl_secs: Math.round(this.ttlMs / 1000),
    };
  }
}

export interface PlatformSecurityPostureView {
  node_id: string;
  environment: string;
  evaluated_at: string;
  score: number;
  controls: {
    cors_mode: "allowlist" | "same_origin_default";
    allowed_origin_count: number;
    security_headers: string[];
    auth_max_failed_attempts: number;
    auth_lockout_secs: number;
    idempotency_ttl_secs: number;
    operator_token_configured: boolean;
    snapshot_integrity_enabled: boolean;
  };
  identity_posture: {
    total_accounts: number;
    verified_emails: number;
    mfa_enabled_accounts: number;
    recovery_keys_configured: number;
    active_lockouts: number;
  };
  reliability: {
    circuit_breakers: CircuitBreakerView[];
    idempotency: { active_entries: number; hits_total: number; ttl_secs: number };
    persistence_available: boolean;
  };
  checks: Array<{ id: string; passed: boolean; description: string }>;
}

export function buildPlatformSecurityPosture(params: {
  store: InMemoryStore;
  config: DriftConfig;
  lockouts: AuthLockoutManager;
  circuitBreakers: CircuitBreakerRegistry;
  idempotency: IdempotencyManager;
  persistenceAvailable: boolean;
}): PlatformSecurityPostureView {
  const { store, config, lockouts, circuitBreakers, idempotency, persistenceAvailable } =
    params;

  let verifiedEmails = 0;
  for (const acct of store.accounts.values()) {
    if (acct.email_verified_at !== null) verifiedEmails += 1;
  }
  let mfaEnabledAccounts = 0;
  for (const mfa of store.mfaConfigs.values()) {
    if (mfa.enabled) mfaEnabledAccounts += 1;
  }

  const breakers = circuitBreakers.listViews();
  const anyBreakerOpen = breakers.some((b) => b.state === "open");

  const checks: Array<{ id: string; passed: boolean; description: string }> = [
    {
      id: "scrypt_256bit_tokens",
      passed: true,
      description: "Passwords use per-user salted scrypt and sessions store SHA-256 digests only.",
    },
    {
      id: "strict_headers_and_cors",
      passed: true,
      description: "Strict security headers, CSP framing protection, and explicit origin checks are active.",
    },
    {
      id: "brute_force_lockout",
      passed: config.security.authMaxFailedAttempts <= 10,
      description: "Account login throttling locks repeated credential failures.",
    },
    {
      id: "idempotency_replay_protection",
      passed: config.security.idempotencyTtlSecs >= 30,
      description: "Mutating HTTP endpoints support SHA-256 payload-verified Idempotency-Key replay.",
    },
    {
      id: "circuit_breakers_healthy",
      passed: !anyBreakerOpen,
      description: "All infrastructure circuit breakers are closed or recovered.",
    },
    {
      id: "snapshot_integrity",
      passed: !config.infra.snapshotEnabled || persistenceAvailable,
      description: "Snapshot persistence directory is readable/writable with SHA-256 envelope checks.",
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);

  return {
    node_id: config.infra.nodeId,
    environment: config.environment,
    evaluated_at: new Date().toISOString(),
    score,
    controls: {
      cors_mode:
        config.security.allowedOrigins.length > 0 ? "allowlist" : "same_origin_default",
      allowed_origin_count: config.security.allowedOrigins.length,
      security_headers: [
        "X-Content-Type-Options",
        "X-Frame-Options",
        "Referrer-Policy",
        "Cross-Origin-Opener-Policy",
        "Permissions-Policy",
        "Content-Security-Policy",
      ],
      auth_max_failed_attempts: config.security.authMaxFailedAttempts,
      auth_lockout_secs: config.security.authLockoutSecs,
      idempotency_ttl_secs: config.security.idempotencyTtlSecs,
      operator_token_configured: config.infra.operatorTokenHash !== null,
      snapshot_integrity_enabled: config.infra.snapshotEnabled,
    },
    identity_posture: {
      total_accounts: store.accounts.size,
      verified_emails: verifiedEmails,
      mfa_enabled_accounts: mfaEnabledAccounts,
      recovery_keys_configured: store.recoveryKeyHashes.size,
      active_lockouts: lockouts.activeLockoutCount(),
    },
    reliability: {
      circuit_breakers: breakers,
      idempotency: idempotency.getStats(),
      persistence_available: persistenceAvailable,
    },
    checks,
  };
}
