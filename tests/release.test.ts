import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ChannelService } from "../src/channels.js";
import { CommunityService } from "../src/communities.js";
import {
  API_VERSION,
  PLATFORM_VERSION,
  RELEASE_CHANNEL,
  loadConfig,
} from "../src/config.js";
import { EnterpriseService } from "../src/enterprise.js";
import { IdentityService } from "../src/identity.js";
import {
  FileSnapshotPersistenceDriver,
  InProcessCacheStore,
  TieredRateLimiter,
} from "../src/infrastructure.js";
import { MediaService } from "../src/media.js";
import { MessageService } from "../src/messaging.js";
import { PlatformService } from "../src/platform.js";
import {
  AuthLockoutManager,
  CircuitBreaker,
  CircuitBreakerRegistry,
  IdempotencyManager,
  buildPlatformSecurityPosture,
  generateTotpCode,
  verifyTotpCode,
} from "../src/security.js";
import { InMemoryStore } from "../src/store.js";
import {
  DRIFT_SDK_VERSION,
  verifyDriftWebhookSignature,
} from "../sdk/drift-sdk.js";

test("release metadata aligns package.json, runtime config, and SDK", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"),
  ) as { version: string };
  assert.equal(pkg.version, PLATFORM_VERSION);
  assert.equal(DRIFT_SDK_VERSION, PLATFORM_VERSION);
  assert.equal(PLATFORM_VERSION, "1.0.0");
  assert.equal(RELEASE_CHANNEL, "ga");
  assert.equal(API_VERSION, "v1");

  const config = loadConfig();
  assert.ok(config.security.authMaxFailedAttempts >= 3);
  assert.ok(config.infra.maxInflightRequests >= 20);
});

test("identity, RFC 6238 TOTP MFA, recovery key, email verify, and lockouts", async () => {
  const store = new InMemoryStore();
  const lockouts = new AuthLockoutManager(store, 3, 60);
  const identity = new IdentityService(store, { lockoutManager: lockouts });

  const reg = await identity.register(
    "founder@drift-release.example",
    "Founder",
    "sovereign-drift-passphrase-1",
  );
  assert.equal(reg.account.email_verified, false);
  assert.equal(reg.account.mfa_enabled, false);

  const ev = identity.requestEmailVerification(reg.account.id);
  assert.ok(ev.verification_code);
  const verified = identity.verifyEmail(reg.account.id, ev.verification_code);
  assert.equal(verified.email_verified, true);

  const enrolled = identity.enrollMfa(reg.account.id);
  const totpNow = generateTotpCode(enrolled.secret_base32);
  const enabled = identity.enableMfa(reg.account.id, totpNow);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.recovery_codes.length, 8);

  // Same step TOTP replay is rejected both in verifier and on login
  assert.equal(
    verifyTotpCode(enrolled.secret_base32, totpNow, null).valid,
    true,
  );
  await assert.rejects(
    () =>
      identity.login(
        "founder@drift-release.example",
        "sovereign-drift-passphrase-1",
      ),
    (err: { code?: string }) => err.code === "mfa_required",
  );
  await assert.rejects(
    () =>
      identity.login(
        "founder@drift-release.example",
        "sovereign-drift-passphrase-1",
        { totpCode: totpNow },
      ),
    (err: { code?: string }) => err.code === "invalid_mfa_code",
  );

  // Backup recovery code logs in once
  const backupSession = await identity.login(
    "founder@drift-release.example",
    "sovereign-drift-passphrase-1",
    { recoveryCode: enabled.recovery_codes[0] },
  );
  assert.equal(backupSession.account.mfa_enabled, true);

  // Offline recovery key resets passphrase and revokes prior sessions
  const rk = await identity.generateRecoveryKey(
    reg.account.id,
    "sovereign-drift-passphrase-1",
  );
  const rec = await identity.confirmAccountRecovery(
    "founder@drift-release.example",
    rk.recovery_key,
    "rotated-drift-passphrase-2",
  );
  assert.equal(rec.recovered, true);
  assert.ok(rec.sessions_revoked >= 2);
  assert.throws(() => identity.authenticate(reg.access_token));

  // Lockout after 3 consecutive failures
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(() =>
      identity.login("founder@drift-release.example", "wrong-passphrase-123"),
    );
  }
  await assert.rejects(
    () =>
      identity.login(
        "founder@drift-release.example",
        "rotated-drift-passphrase-2",
        { recoveryCode: enabled.recovery_codes[1] },
      ),
    (err: { code?: string }) => err.code === "auth_temporarily_locked",
  );
});

test("workspaces, channels, messages, enterprise governance, and platform SDK webhooks", async () => {
  const store = new InMemoryStore();
  const config = loadConfig();
  const identity = new IdentityService(store);
  const communities = new CommunityService(store);
  const channels = new ChannelService(store);
  const media = new MediaService(store, config.media);
  const messages = new MessageService(store, media);
  const enterprise = new EnterpriseService(store);
  const platform = new PlatformService(store);

  const owner = await identity.register(
    "admin@drift-release.example",
    "Admin User",
    "enterprise-passphrase-1234",
  );
  const ws = communities.create(
    owner.account.id,
    "Release Engineering",
    "release-eng",
    "Core release workspace",
    "public",
  );
  const ch = channels.createChannel(owner.account.id, ws.slug, {
    name: "announcements",
    topic: "Release ship log",
    kind: "text",
    category_id: null,
    position: 0,
  });

  const nonce = crypto.randomUUID();
  const m1 = messages.send(
    owner.account.id,
    ws.slug,
    ch.id,
    nonce,
    "DRIFT v1.0.0 ready for launch",
    null,
  );
  const m2 = messages.send(
    owner.account.id,
    ws.slug,
    ch.id,
    nonce,
    "DRIFT v1.0.0 ready for launch",
    null,
  );
  assert.equal(m1.id, m2.id);

  const org = enterprise.createOrganization(owner.account.id, {
    name: "Foundry Corp",
    slug: "foundry-corp",
    description: "Sovereign tenant",
    deployment_mode: "sovereign",
  });
  enterprise.linkWorkspace(owner.account.id, org.slug, ws.slug);
  const orgPosture = enterprise.getSecurityPosture(owner.account.id, org.slug);
  assert.equal(orgPosture.linked_workspaces, 1);

  const openApi = platform.buildOpenApiSpec() as {
    openapi: string;
    info: { version: string };
    paths: Record<string, unknown>;
  };
  assert.equal(openApi.openapi, "3.1.0");
  assert.ok(openApi.info.version.includes(PLATFORM_VERSION));
  assert.ok(openApi.paths["/release"]);

  // Webhook signature verification using SDK Web Crypto helper
  const bodyStr = JSON.stringify({ event: "release.published", version: "1.0.0" });
  const secret = "whsec_test_release_secret";
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${ts}.${bodyStr}`)
    .digest("hex");
  const validSig = await verifyDriftWebhookSignature(
    secret,
    `t=${ts},v1=${sig}`,
    bodyStr,
    { nowUnix: ts },
  );
  assert.equal(validSig, true);
});

test("atomic snapshots, idempotency replay, circuit breakers, cache, and posture checks", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-rel-"));
  try {
    const store = new InMemoryStore();
    const config = loadConfig();
    const lockouts = new AuthLockoutManager(store);
    const breakers = new CircuitBreakerRegistry();
    const idem = new IdempotencyManager(store, 300);
    const cache = new InProcessCacheStore(50);
    const limiter = new TieredRateLimiter(config.infra);

    const driver = new FileSnapshotPersistenceDriver(tmpDir, 2);
    store.nextMessageSeq();
    const summary = driver.saveNow(store, "test-node");
    assert.ok(summary.sha256.length === 64);

    const restored = driver.loadLatest();
    assert.ok(restored);
    const freshStore = new InMemoryStore();
    freshStore.importSnapshot(restored);
    assert.equal(freshStore.nextMessageSeq(), 2);

    cache.set("k", { ok: true }, 5000);
    assert.deepEqual(cache.get("k"), { ok: true });
    assert.equal(limiter.check("auth", "127.0.0.1").allowed, true);

    const scopeKey = idem.buildScopeKey("actor1", "POST", "/api/v1/communities", "key-1");
    const reqHash = idem.computeRequestHash("POST", "/api/v1/communities", { name: "A" });
    idem.save(scopeKey, reqHash, 201, "application/json", '{"id":"1"}');
    assert.equal(idem.lookup(scopeKey, reqHash).hit, true);
    assert.throws(
      () =>
        idem.lookup(
          scopeKey,
          idem.computeRequestHash("POST", "/api/v1/communities", { name: "B" }),
        ),
      (err: { code?: string }) => err.code === "idempotency_conflict",
    );

    const cb = new CircuitBreaker("dep", 2, 1000);
    assert.throws(() => cb.executeSync(() => { throw new Error("fail-1"); }));
    assert.throws(() => cb.executeSync(() => { throw new Error("fail-2"); }));
    assert.equal(cb.getView().state, "open");
    cb.reset();
    assert.equal(cb.executeSync(() => 42), 42);

    const posture = buildPlatformSecurityPosture({
      store,
      config,
      lockouts,
      circuitBreakers: breakers,
      idempotency: idem,
      persistenceAvailable: true,
    });
    assert.equal(posture.score, 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
