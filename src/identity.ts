import crypto from "node:crypto";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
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

export interface AccountView {
  id: string;
  email: string;
  display_name: string;
  email_verified: boolean;
}

export interface AuthSessionView {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  account: AccountView;
}

function normalizeEmail(input: string): string {
  const email = input.trim();
  const byteLen = Buffer.byteLength(email, "utf8");
  // Simple strict RFC-style email check mirroring email_address crate basics.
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

function toAccountView(account: {
  id: string;
  email: string;
  display_name: string;
  email_verified_at: string | null;
}): AccountView {
  return {
    id: account.id,
    email: account.email,
    display_name: account.display_name,
    email_verified: account.email_verified_at !== null,
  };
}

export function hashBearerToken(token: string): string {
  return tokenDigest(token);
}

export interface IdentityRevocationHooks {
  onSessionRevoked?: (tokenHash: string) => void;
  onAccountSessionsRevoked?: (accountId: string) => void;
}

export class IdentityService {
  private readonly store: InMemoryStore;
  private dummyHashPromise: Promise<string>;
  private readonly hooks: IdentityRevocationHooks;

  constructor(store: InMemoryStore, hooks: IdentityRevocationHooks = {}) {
    this.store = store;
    this.hooks = hooks;
    // Initialize dummy verifier eagerly to reduce unknown-email timing differences.
    this.dummyHashPromise = hashPassword("drift-dummy-account-password");
  }

  private createSession(account: AccountView): AuthSessionView {
    const sessionId = crypto.randomUUID();
    const { accessToken, tokenHash } = issueToken();
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + SESSION_TTL_SECS * 1000).toISOString();

    this.store.sessionsByHash.set(tokenHash, {
      id: sessionId,
      account_id: account.id,
      token_hash: tokenHash,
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
      metadata: { token_type: "Bearer", expires_in: SESSION_TTL_SECS },
    });

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: SESSION_TTL_SECS,
      account,
    };
  }

  public async register(
    emailInput: string,
    displayNameInput: string,
    password: string,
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

    // Re-check after async hashing to prevent race duplicates.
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

    // Mirror migration 0003 trigger: drift_initialize_user_defaults()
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

    const session = this.createSession(toAccountView(accountRecord));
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

    const accountId = this.store.accountsByEmail.get(email);
    const stored = accountId ? this.store.accounts.get(accountId) : undefined;
    if (!stored) {
      const dummyHash = await this.dummyHashPromise;
      await verifyPassword(password, dummyHash);
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    const valid = await verifyPassword(password, stored.password_hash);
    if (!valid || stored.status !== "active") {
      throw DriftApiError.unauthorized(
        "invalid_credentials",
        "email or password is incorrect",
      );
    }

    return this.createSession(toAccountView(stored));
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
    return toAccountView(account);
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

    for (const session of this.store.sessionsByHash.values()) {
      if (session.account_id === accountId && session.revoked_at === null) {
        session.revoked_at = now;
      }
    }

    this.store.recordAudit({
      scope: "identity",
      action: "auth.password.changed",
      actor_id: accountId,
      target_id: null,
      community_id: null,
      channel_id: null,
      metadata: { sessions_revoked: true },
    });
    this.hooks.onAccountSessionsRevoked?.(accountId);
  }
}
