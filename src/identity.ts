import crypto from "node:crypto";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import {
  AuthLockoutManager,
  buildOtpAuthUri,
  consumeBackupRecoveryCode,
  generateBackupRecoveryCodes,
  generateBase32Secret,
  generateEmailVerificationCode,
  generateOfflineRecoveryKey,
  sha256Hex,
  timingSafeHexEqual,
  verifyTotpCode,
} from "./security.js";
import { InMemoryStore } from "./store.js";

function scryptAsync(
  password: string,
  salt: string,
  keylen: number,
  options: crypto.ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export const SESSION_TTL_SECS = 7 * 24 * 60 * 60;
const MIN_PASSWORD_BYTES = 15;
const MAX_PASSWORD_BYTES = 128;
const MAX_EMAIL_BYTES = 254;
const SCRYPT_KEY_BYTES = 32;
const SCRYPT_PARAMS: crypto.ScryptOptions = { N: 16384, r: 8, p: 1 };
const EMAIL_VERIFICATION_TTL_MS = 15 * 60 * 1000;

export interface AccountView {
  id: string;
  email: string;
  display_name: string;
  email_verified: boolean;
  mfa_enabled: boolean;
}

export interface SessionDeviceView {
  id: string;
  device_label: string;
  user_agent: string | null;
  is_current: boolean;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface SessionClientMeta {
  userAgent?: string | null;
  deviceLabel?: string | null;
  totpCode?: string | null;
  recoveryCode?: string | null;
}

export interface AuthSessionView {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  session_id: string;
  account: AccountView;
}

export interface MfaStatusView {
  enabled: boolean;
  enrolled_pending: boolean;
  recovery_codes_remaining: number;
  recovery_key_configured: boolean;
  recovery_key_prefix: string | null;
  updated_at: string | null;
}

export interface MfaEnrollmentView {
  secret_base32: string;
  otpauth_uri: string;
  issuer: string;
}

function sanitizeUserAgent(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().slice(0, 200);
  if (trimmed.length === 0 || hasControlChars(trimmed)) return null;
  return trimmed;
}

function deriveDeviceLabel(
  explicit: string | null | undefined,
  userAgent: string | null,
): string {
  if (explicit) {
    const clean = explicit.trim().slice(0, 64);
    if (clean.length >= 2 && !hasControlChars(clean)) return clean;
  }
  if (!userAgent) return "API Client";
  const ua = userAgent.toLowerCase();
  let browser = "Browser";
  if (ua.includes("edg/")) browser = "Edge";
  else if (ua.includes("chrome/") && !ua.includes("chromium")) browser = "Chrome";
  else if (ua.includes("firefox/")) browser = "Firefox";
  else if (ua.includes("safari/") && !ua.includes("chrome/")) browser = "Safari";
  else if (ua.includes("curl/")) return "curl CLI";
  else if (ua.includes("node") || ua.includes("undici")) return "Node.js Client";

  let os = "";
  if (ua.includes("mac os") || ua.includes("macintosh")) os = "macOS";
  else if (ua.includes("windows")) os = "Windows";
  else if (ua.includes("android")) os = "Android";
  else if (ua.includes("iphone") || ua.includes("ipad")) os = "iOS";
  else if (ua.includes("linux")) os = "Linux";
  return os ? `${browser} on ${os}` : browser;
}

function normalizeEmail(input: string): string {
  const email = input.trim();
  const byteLen = Buffer.byteLength(email, "utf8");
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (byteLen === 0 || byteLen > MAX_EMAIL_BYTES || !emailRegex.test(email)) {
    throw DriftApiError.invalidRequest("email address is invalid");
  }
  return email.toLowerCase();
}

export function validateDisplayName(input: string): string {
  const trimmed = input.trim();
  const len = charCount(trimmed);
  if (len < 1 || len > 80 || hasControlChars(trimmed)) {
    throw DriftApiError.invalidRequest(
      "display name must contain 1 to 80 visible characters",
    );
  }
  return trimmed;
}

function validatePassword(password: string): void {
  const byteLen = Buffer.byteLength(password, "utf8");
  if (byteLen < MIN_PASSWORD_BYTES || byteLen > MAX_PASSWORD_BYTES) {
    throw DriftApiError.invalidRequest(
      "password must contain 15 to 128 UTF-8 bytes",
    );
  }
}

function validatePasswordLengthForLogin(password: string): void {
  const byteLen = Buffer.byteLength(password, "utf8");
  if (byteLen === 0 || byteLen > MAX_PASSWORD_BYTES) {
    throw DriftApiError.unauthorized(
      "invalid_credentials",
      "email or password is incorrect",
    );
  }
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("base64url");
  const derived = (await scryptAsync(
    password,
    salt,
    SCRYPT_KEY_BYTES,
    SCRYPT_PARAMS,
  )) as Buffer;
  return `$scrypt$N=16384,r=8,p=1$${salt}$${derived.toString("base64url")}`;
}

async function verifyPassword(
  password: string,
  encodedHash: string,
): Promise<boolean> {
  const parts = encodedHash.split("$");
  if (parts.length !== 5 || parts[1] !== "scrypt") {
    return false;
  }
  const salt = parts[3];
  const expectedBase64 = parts[4];
  const expected = Buffer.from(expectedBase64, "base64url");
  const derived = (await scryptAsync(
    password,
    salt,
    expected.length,
    SCRYPT_PARAMS,
  )) as Buffer;
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function issueToken(): { accessToken: string; tokenHash: string } {
  const bytes = crypto.randomBytes(32);
  const accessToken = bytes.toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(bytes).digest("hex");
  return { accessToken, tokenHash };
}

function tokenDigest(token: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw DriftApiError.unauthorized();
  }
  const decoded = Buffer.from(token, "base64url");
  if (decoded.length !== 32) {
    throw DriftApiError.unauthorized();
  }
  return crypto.createHash("sha256").update(decoded).digest("hex");
}

export function hashBearerToken(token: string): string {
  return tokenDigest(token);
}

export interface IdentityRevocationHooks {
  onSessionRevoked?: (tokenHash: string) => void;
  onAccountSessionsRevoked?: (accountId: string) => void;
  lockoutManager?: AuthLockoutManager;
  issuerName?: string;
}

export class IdentityService {
  private readonly store: InMemoryStore;
  private dummyHashPromise: Promise<string>;
  private readonly hooks: IdentityRevocationHooks;
  private readonly lockouts: AuthLockoutManager;
  private readonly issuerName: string;

  constructor(store: InMemoryStore, hooks: IdentityRevocationHooks = {}) {
    this.store = store;
    this.hooks = hooks;
    this.lockouts = hooks.lockoutManager ?? new AuthLockoutManager(store);
    this.issuerName = (hooks.issuerName ?? "DRIFT").trim() || "DRIFT";
    // Initialize dummy verifier eagerly to reduce unknown-email timing differences.
    this.dummyHashPromise = hashPassword("drift-dummy-account-password");
  }

  private toAccountView(account: {
    id: string;
    email: string;
    display_name: string;
    email_verified_at: string | null;
  }): AccountView {
    const mfa = this.store.mfaConfigs.get(account.id);
    return {
      id: account.id,
      email: account.email,
      display_name: account.display_name,
      email_verified: account.email_verified_at !== null,
      mfa_enabled: Boolean(mfa && mfa.enabled),
    };
  }

  private revokeAllAccountSessions(accountId: string, nowIso: string): number {
    let revoked = 0;
    for (const session of this.store.sessionsByHash.values()) {
      if (session.account_id === accountId && session.revoked_at === null) {
        session.revoked_at = nowIso;
        revoked += 1;
      }
    }
    this.hooks.onAccountSessionsRevoked?.(accountId);
    return revoked;
  }

  private createSession(
    account: AccountView,
    meta: SessionClientMeta = {},
  ): AuthSessionView {
    const sessionId = crypto.randomUUID();
    const { accessToken, tokenHash } = issueToken();
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + SESSION_TTL_SECS * 1000).toISOString();
    const userAgent = sanitizeUserAgent(meta.userAgent);
    const deviceLabel = deriveDeviceLabel(meta.deviceLabel, userAgent);

    this.store.sessionsByHash.set(tokenHash, {
      id: sessionId,
      account_id: account.id,
      token_hash: tokenHash,
      device_label: deviceLabel,
      user_agent: userAgent,
      last_seen_at: createdAt,
      created_at: createdAt,
      expires_at: expiresAt,
      revoked_at: null,
    });

    this.store.recordAudit({
      scope: "identity",
      action: "auth.session.created",
      actor_id: account.id,
      target_id: sessionId,
      community_id: null,
      channel_id: null,
      metadata: {
        token_type: "Bearer",
        expires_in: SESSION_TTL_SECS,
        device_label: deviceLabel,
      },
    });

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: SESSION_TTL_SECS,
      session_id: sessionId,
      account,
    };
  }

  public async register(
    emailInput: string,
    displayNameInput: string,
    password: string,
    meta: SessionClientMeta = {},
  ): Promise<AuthSessionView> {
    const email = normalizeEmail(emailInput);
    const displayName = validateDisplayName(displayNameInput);
    validatePassword(password);

    if (this.store.accountsByEmail.has(email)) {
      throw DriftApiError.conflict(
        "account_exists",
        "an account with this email address already exists",
      );
    }

    const passwordHash = await hashPassword(password);

    if (this.store.accountsByEmail.has(email)) {
      throw DriftApiError.conflict(
        "account_exists",
        "an account with this email address already exists",
      );
    }

    const accountId = crypto.randomUUID();
    const now = new Date().toISOString();
    const accountRecord = {
      id: accountId,
      email,
      display_name: displayName,
      password_hash: passwordHash,
      email_verified_at: null,
      status: "active" as const,
      created_at: now,
      updated_at: now,
    };

    this.store.accounts.set(accountId, accountRecord);
    this.store.accountsByEmail.set(email, accountId);

    const defaultUsername = crypto
      .createHash("md5")
      .update(accountId)
      .digest("hex");
    this.store.profiles.set(accountId, {
      account_id: accountId,
      username: defaultUsername,
      bio: "",
      avatar_url: null,
      created_at: now,
      updated_at: now,
    });
    this.store.accountIdByUsername.set(defaultUsername, accountId);
    this.store.privacy.set(accountId, {
      account_id: accountId,
      profile_visibility: "friends",
      contact_request_policy: "everyone",
      show_online_status: false,
      show_activity_status: false,
      updated_at: now,
    });
    this.store.preferences.set(accountId, {
      account_id: accountId,
      locale: "en",
      theme: "system",
      reduce_motion: false,
      compact_mode: false,
      updated_at: now,
    });

    const session = this.createSession(this.toAccountView(accountRecord), meta);
    this.store.recordAudit({
      scope: "identity",
      action: "account.created",
      actor_id: accountId,
      target_id: null,
      community_id: null,
      channel_id: null,
      metadata: { email_verified: false },
    });

    return session;
  }

  public async login(
    emailInput: string,
    password: string,
    meta: SessionClientMeta = {},
  ): Promise<AuthSessionView> {
    validatePasswordLengthForLogin(password);
    let email: string;
    try {
      email = normalizeEmail(emailInput);
    } catch {
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    this.lockouts.checkLockout(email);

    const accountId = this.store.accountsByEmail.get(email);
    const stored = accountId ? this.store.accounts.get(accountId) : undefined;
    if (!stored) {
      const dummyHash = await this.dummyHashPromise;
      await verifyPassword(password, dummyHash);
      this.lockouts.recordFailure(email, "unknown_email");
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const valid = await verifyPassword(password, stored.password_hash);
    if (!valid || stored.status !== "active") {
      this.lockouts.recordFailure(email, "invalid_password", stored.id);
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const mfa = this.store.mfaConfigs.get(stored.id);
    if (mfa && mfa.enabled) {
      const totpCode = meta.totpCode?.trim() ?? "";
      const recoveryCode = meta.recoveryCode?.trim() ?? "";
      if (!totpCode && !recoveryCode) {
        throw DriftApiError.unauthorized(
          "mfa_required",
          "two-factor authentication code is required",
        );
      }

      if (totpCode.length > 0) {
        const result = verifyTotpCode(
          mfa.secret_base32,
          totpCode,
          mfa.last_used_step,
        );
        if (!result.valid || result.matchedStep === null) {
          this.lockouts.recordFailure(email, "invalid_mfa_code", stored.id);
          throw DriftApiError.unauthorized(
            "invalid_mfa_code",
            "two-factor authentication code is invalid or already used",
          );
        }
        mfa.last_used_step = result.matchedStep;
        mfa.updated_at = new Date().toISOString();
      } else {
        const consumed = consumeBackupRecoveryCode(
          mfa.recovery_code_hashes,
          recoveryCode,
        );
        if (!consumed.matched) {
          this.lockouts.recordFailure(email, "invalid_mfa_recovery_code", stored.id);
          throw DriftApiError.unauthorized(
            "invalid_mfa_code",
            "two-factor recovery code is invalid or already used",
          );
        }
        mfa.recovery_code_hashes = consumed.remainingHashes;
        mfa.updated_at = new Date().toISOString();
        this.store.recordAudit({
          scope: "security",
          action: "auth.mfa.recovery_code_used",
          actor_id: stored.id,
          target_id: null,
          community_id: null,
          channel_id: null,
          metadata: { remaining_codes: mfa.recovery_code_hashes.length },
        });
      }
    }

    this.lockouts.clearLockout(email);
    return this.createSession(this.toAccountView(stored), meta);
  }

  public authenticate(token: string): AccountView {
    const hash = tokenDigest(token);
    const session = this.store.sessionsByHash.get(hash);
    if (!session || session.revoked_at !== null) {
      throw DriftApiError.unauthorized();
    }
    if (Date.parse(session.expires_at) <= Date.now()) {
      throw DriftApiError.unauthorized();
    }
    const account = this.store.accounts.get(session.account_id);
    if (!account || account.status !== "active") {
      throw DriftApiError.unauthorized();
    }
    session.last_seen_at = new Date().toISOString();
    return this.toAccountView(account);
  }

  public listSessions(
    accountId: string,
    currentToken: string,
  ): SessionDeviceView[] {
    const currentHash = tokenDigest(currentToken);
    const nowMs = Date.now();
    const out: SessionDeviceView[] = [];
    for (const session of this.store.sessionsByHash.values()) {
      if (session.account_id !== accountId) continue;
      if (session.revoked_at !== null) continue;
      if (Date.parse(session.expires_at) <= nowMs) continue;
      out.push({
        id: session.id,
        device_label: session.device_label,
        user_agent: session.user_agent,
        is_current: session.token_hash === currentHash,
        created_at: session.created_at,
        last_seen_at: session.last_seen_at,
        expires_at: session.expires_at,
      });
    }
    out.sort((a, b) => {
      if (a.is_current !== b.is_current) return a.is_current ? -1 : 1;
      return b.last_seen_at.localeCompare(a.last_seen_at);
    });
    return out;
  }

  public revokeSessionById(accountId: string, sessionId: string): void {
    const nowIso = new Date().toISOString();
    for (const session of this.store.sessionsByHash.values()) {
      if (session.account_id !== accountId || session.id !== sessionId) continue;
      if (session.revoked_at !== null) {
        throw DriftApiError.notFound("session was not found");
      }
      session.revoked_at = nowIso;
      this.store.recordAudit({
        scope: "identity",
        action: "auth.session.revoked",
        actor_id: accountId,
        target_id: session.id,
        community_id: null,
        channel_id: null,
        metadata: { reason: "device_revoked" },
      });
      this.hooks.onSessionRevoked?.(session.token_hash);
      return;
    }
    throw DriftApiError.notFound("session was not found");
  }

  public revokeOtherSessions(
    accountId: string,
    currentToken: string,
  ): { revoked_count: number } {
    const currentHash = tokenDigest(currentToken);
    const nowIso = new Date().toISOString();
    let revokedCount = 0;
    for (const session of this.store.sessionsByHash.values()) {
      if (session.account_id !== accountId) continue;
      if (session.token_hash === currentHash) continue;
      if (session.revoked_at !== null) continue;
      session.revoked_at = nowIso;
      revokedCount += 1;
      this.store.recordAudit({
        scope: "identity",
        action: "auth.session.revoked",
        actor_id: accountId,
        target_id: session.id,
        community_id: null,
        channel_id: null,
        metadata: { reason: "revoke_other_devices" },
      });
      this.hooks.onSessionRevoked?.(session.token_hash);
    }
    return { revoked_count: revokedCount };
  }

  public logout(token: string): void {
    const hash = tokenDigest(token);
    const session = this.store.sessionsByHash.get(hash);
    if (
      !session ||
      session.revoked_at !== null ||
      Date.parse(session.expires_at) <= Date.now()
    ) {
      throw DriftApiError.unauthorized();
    }
    session.revoked_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "identity",
      action: "auth.session.revoked",
      actor_id: session.account_id,
      target_id: session.id,
      community_id: null,
      channel_id: null,
      metadata: { reason: "user_logout" },
    });
    this.hooks.onSessionRevoked?.(hash);
  }

  public async changePassword(
    accountId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    validatePasswordLengthForLogin(currentPassword);
    validatePassword(newPassword);

    const account = this.store.accounts.get(accountId);
    if (!account || account.status !== "active") {
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const valid = await verifyPassword(currentPassword, account.password_hash);
    if (!valid) {
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const previousHash = account.password_hash;
    const newHash = await hashPassword(newPassword);
    if (account.password_hash !== previousHash || account.status !== "active") {
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const now = new Date().toISOString();
    account.password_hash = newHash;
    account.updated_at = now;
    this.revokeAllAccountSessions(accountId, now);

    this.store.recordAudit({
      scope: "identity",
      action: "auth.password.changed",
      actor_id: accountId,
      target_id: null,
      community_id: null,
      channel_id: null,
      metadata: { sessions_revoked: true },
    });
  }

  public getMfaStatus(accountId: string): MfaStatusView {
    const mfa = this.store.mfaConfigs.get(accountId);
    const recoveryKey = this.store.recoveryKeyHashes.get(accountId);
    return {
      enabled: Boolean(mfa && mfa.enabled),
      enrolled_pending: Boolean(mfa && !mfa.enabled),
      recovery_codes_remaining: mfa ? mfa.recovery_code_hashes.length : 0,
      recovery_key_configured: Boolean(recoveryKey),
      recovery_key_prefix: recoveryKey ? recoveryKey.key_prefix : null,
      updated_at: mfa ? mfa.updated_at : null,
    };
  }

  public enrollMfa(accountId: string): MfaEnrollmentView {
    const account = this.store.accounts.get(accountId);
    if (!account || account.status !== "active") {
      throw DriftApiError.unauthorized();
    }
    const existing = this.store.mfaConfigs.get(accountId);
    if (existing && existing.enabled) {
      throw DriftApiError.conflict(
        "mfa_already_enabled",
        "two-factor authentication is already enabled on this account",
      );
    }

    const secretBase32 = generateBase32Secret(20);
    const now = new Date().toISOString();
    this.store.mfaConfigs.set(accountId, {
      account_id: accountId,
      secret_base32: secretBase32,
      enabled: false,
      last_used_step: null,
      recovery_code_hashes: [],
      created_at: existing?.created_at ?? now,
      updated_at: now,
    });

    this.store.recordAudit({
      scope: "security",
      action: "auth.mfa.enrollment_started",
      actor_id: accountId,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });

    return {
      secret_base32: secretBase32,
      otpauth_uri: buildOtpAuthUri(this.issuerName, account.email, secretBase32),
      issuer: this.issuerName,
    };
  }

  public enableMfa(
    accountId: string,
    totpCode: string,
  ): { enabled: true; recovery_codes: string[] } {
    const mfa = this.store.mfaConfigs.get(accountId);
    if (!mfa) {
      throw DriftApiError.invalidRequest(
        "start two-factor enrollment before verifying a code",
      );
    }
    if (mfa.enabled) {
      throw DriftApiError.conflict(
        "mfa_already_enabled",
        "two-factor authentication is already enabled on this account",
      );
    }

    const check = verifyTotpCode(mfa.secret_base32, totpCode, mfa.last_used_step);
    if (!check.valid || check.matchedStep === null) {
      throw DriftApiError.unauthorized(
        "invalid_mfa_code",
        "two-factor verification code is invalid",
      );
    }

    const { plainCodes, hashedCodes } = generateBackupRecoveryCodes(8);
    mfa.enabled = true;
    mfa.last_used_step = check.matchedStep;
    mfa.recovery_code_hashes = hashedCodes;
    mfa.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "security",
      action: "auth.mfa.enabled",
      actor_id: accountId,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: { recovery_codes_issued: plainCodes.length },
    });

    return { enabled: true, recovery_codes: plainCodes };
  }

  public async disableMfa(
    accountId: string,
    currentPassword: string,
    code: string,
  ): Promise<{ enabled: false }> {
    validatePasswordLengthForLogin(currentPassword);
    const account = this.store.accounts.get(accountId);
    if (!account || account.status !== "active") {
      throw DriftApiError.unauthorized();
    }
    const validPassword = await verifyPassword(currentPassword, account.password_hash);
    if (!validPassword) {
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const mfa = this.store.mfaConfigs.get(accountId);
    if (!mfa || !mfa.enabled) {
      throw DriftApiError.invalidRequest("two-factor authentication is not enabled");
    }

    const totpCheck = verifyTotpCode(mfa.secret_base32, code, mfa.last_used_step);
    const recoveryCheck = totpCheck.valid
      ? { matched: false, remainingHashes: mfa.recovery_code_hashes }
      : consumeBackupRecoveryCode(mfa.recovery_code_hashes, code);
    if (!totpCheck.valid && !recoveryCheck.matched) {
      throw DriftApiError.unauthorized(
        "invalid_mfa_code",
        "two-factor code or recovery code is invalid",
      );
    }

    this.store.mfaConfigs.delete(accountId);
    this.store.recordAudit({
      scope: "security",
      action: "auth.mfa.disabled",
      actor_id: accountId,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });

    return { enabled: false };
  }

  public async generateRecoveryKey(
    accountId: string,
    currentPassword: string,
  ): Promise<{ recovery_key: string; key_prefix: string; created_at: string }> {
    validatePasswordLengthForLogin(currentPassword);
    const account = this.store.accounts.get(accountId);
    if (!account || account.status !== "active") {
      throw DriftApiError.unauthorized();
    }
    const valid = await verifyPassword(currentPassword, account.password_hash);
    if (!valid) {
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const generated = generateOfflineRecoveryKey();
    const now = new Date().toISOString();
    this.store.recoveryKeyHashes.set(accountId, {
      account_id: accountId,
      key_prefix: generated.keyPrefix,
      key_hash: generated.keyHash,
      created_at: now,
    });

    this.store.recordAudit({
      scope: "security",
      action: "auth.recovery_key.issued",
      actor_id: accountId,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: { key_prefix: generated.keyPrefix },
    });

    return {
      recovery_key: generated.plainKey,
      key_prefix: generated.keyPrefix,
      created_at: now,
    };
  }

  public async confirmAccountRecovery(
    emailInput: string,
    recoverySecretInput: string,
    newPassword: string,
  ): Promise<{ recovered: true; sessions_revoked: number }> {
    let email: string;
    try {
      email = normalizeEmail(emailInput);
    } catch {
      throw DriftApiError.unauthorized(
        "invalid_recovery_credential",
        "recovery verification failed",
      );
    }

    this.lockouts.checkLockout(email);
    validatePassword(newPassword);

    const recoverySecret = recoverySecretInput.trim();
    if (recoverySecret.length < 8 || recoverySecret.length > 128) {
      this.lockouts.recordFailure(email, "invalid_recovery_format");
      throw DriftApiError.unauthorized(
        "invalid_recovery_credential",
        "recovery verification failed",
      );
    }

    const accountId = this.store.accountsByEmail.get(email);
    const account = accountId ? this.store.accounts.get(accountId) : undefined;
    if (!account || account.status !== "active") {
      this.lockouts.recordFailure(email, "unknown_recovery_email");
      throw DriftApiError.unauthorized(
        "invalid_recovery_credential",
        "recovery verification failed",
      );
    }

    let verified = false;
    const storedKey = this.store.recoveryKeyHashes.get(account.id);
    if (storedKey) {
      const candidateHash = sha256Hex(recoverySecret);
      if (timingSafeHexEqual(storedKey.key_hash, candidateHash)) {
        verified = true;
        // Rotate away single-use recovery key upon successful recovery.
        this.store.recoveryKeyHashes.delete(account.id);
      }
    }

    if (!verified) {
      const mfa = this.store.mfaConfigs.get(account.id);
      if (mfa && mfa.enabled) {
        const consumed = consumeBackupRecoveryCode(
          mfa.recovery_code_hashes,
          recoverySecret,
        );
        if (consumed.matched) {
          verified = true;
          mfa.recovery_code_hashes = consumed.remainingHashes;
          mfa.updated_at = new Date().toISOString();
        }
      }
    }

    if (!verified) {
      this.lockouts.recordFailure(email, "invalid_recovery_secret", account.id);
      throw DriftApiError.unauthorized(
        "invalid_recovery_credential",
        "recovery verification failed",
      );
    }

    const newHash = await hashPassword(newPassword);
    const now = new Date().toISOString();
    account.password_hash = newHash;
    account.updated_at = now;
    const revoked = this.revokeAllAccountSessions(account.id, now);
    this.lockouts.clearLockout(email);

    this.store.recordAudit({
      scope: "security",
      action: "auth.recovery.completed",
      actor_id: account.id,
      target_id: account.id,
      community_id: null,
      channel_id: null,
      metadata: { sessions_revoked: revoked },
    });

    return { recovered: true, sessions_revoked: revoked };
  }

  public requestEmailVerification(accountId: string): {
    verification_id: string;
    expires_at: string;
    verification_code?: string;
  } {
    const account = this.store.accounts.get(accountId);
    if (!account || account.status !== "active") {
      throw DriftApiError.unauthorized();
    }
    if (account.email_verified_at !== null) {
      throw DriftApiError.conflict(
        "already_verified",
        "email address is already verified",
      );
    }

    const nowMs = Date.now();
    const { plainCode, codeHash } = generateEmailVerificationCode();
    const verificationId = crypto.randomUUID();
    const expiresAt = new Date(nowMs + EMAIL_VERIFICATION_TTL_MS).toISOString();

    for (const [id, rec] of this.store.emailVerifications.entries()) {
      if (rec.account_id === accountId && rec.used_at === null) {
        this.store.emailVerifications.delete(id);
      }
    }

    this.store.emailVerifications.set(verificationId, {
      id: verificationId,
      account_id: accountId,
      email: account.email,
      code_hash: codeHash,
      expires_at: expiresAt,
      used_at: null,
      created_at: new Date(nowMs).toISOString(),
    });

    this.store.recordAudit({
      scope: "security",
      action: "account.email_verification.requested",
      actor_id: accountId,
      target_id: verificationId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });

    return {
      verification_id: verificationId,
      expires_at: expiresAt,
      verification_code: plainCode,
    };
  }

  public verifyEmail(accountId: string, codeInput: string): AccountView {
    const account = this.store.accounts.get(accountId);
    if (!account || account.status !== "active") {
      throw DriftApiError.unauthorized();
    }
    const code = codeInput.trim();
    if (code.length < 10 || code.length > 128) {
      throw DriftApiError.invalidRequest("verification code is invalid");
    }
    const candidateHash = sha256Hex(code);
    const nowMs = Date.now();

    for (const rec of this.store.emailVerifications.values()) {
      if (
        rec.account_id !== accountId ||
        rec.used_at !== null ||
        Date.parse(rec.expires_at) <= nowMs
      ) {
        continue;
      }
      if (timingSafeHexEqual(rec.code_hash, candidateHash)) {
        const nowIso = new Date(nowMs).toISOString();
        rec.used_at = nowIso;
        account.email_verified_at = nowIso;
        account.updated_at = nowIso;
        this.store.recordAudit({
          scope: "security",
          action: "account.email.verified",
          actor_id: accountId,
          target_id: rec.id,
          community_id: null,
          channel_id: null,
          metadata: {},
        });
        return this.toAccountView(account);
      }
    }

    throw DriftApiError.unauthorized(
      "invalid_verification_code",
      "email verification code is invalid or expired",
    );
  }
}

