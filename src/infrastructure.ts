import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Request } from "express";
import { InfraConfig } from "./config.js";
import { DriftApiError } from "./errors.js";
import { InMemoryStore, StoreSnapshot } from "./store.js";

export interface SnapshotEnvelope {
  schema_version: 1;
  node_id: string;
  created_at: string;
  sha256: string;
  state: StoreSnapshot;
}

export interface SnapshotSummary {
  checkpoint_id: string;
  node_id: string;
  created_at: string;
  size_bytes: number;
  sha256: string;
}

export interface PersistenceDriver {
  readonly driverName: string;
  isAvailable(): boolean;
  loadLatest(): StoreSnapshot | null;
  saveNow(store: InMemoryStore, nodeId: string): SnapshotSummary;
  saveIfChanged(store: InMemoryStore, nodeId: string): SnapshotSummary | null;
  listCheckpoints(): SnapshotSummary[];
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

function canonicalStateDigest(snapshot: StoreSnapshot): string {
  const payload = JSON.stringify({
    schema_version: snapshot.schema_version,
    message_seq: snapshot.message_seq,
    notification_seq: snapshot.notification_seq,
    maps: snapshot.maps,
    audit_events: snapshot.audit_events,
  });
  return sha256Hex(payload);
}

export class FileSnapshotPersistenceDriver implements PersistenceDriver {
  public readonly driverName = "file-snapshot-v1";
  private readonly dir: string;
  private readonly maxRetained: number;
  private lastSavedDigest: string | null = null;
  private lastSavedAt: string | null = null;

  constructor(dir: string, maxRetained = 5) {
    this.dir = path.resolve(dir);
    this.maxRetained = Math.max(1, maxRetained);
  }

  public isAvailable(): boolean {
    try {
      this.ensureDir();
      fs.accessSync(this.dir, fs.constants.R_OK | fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  public getLastSavedAt(): string | null {
    return this.lastSavedAt;
  }

  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.dir, 0o700);
    } catch {
      // Ignore chmod failures on filesystems that do not support POSIX modes.
    }
  }

  private resolveSafeFile(filename: string): string {
    const clean = path.basename(filename);
    const resolved = path.resolve(this.dir, clean);
    const prefix = this.dir.endsWith(path.sep) ? this.dir : this.dir + path.sep;
    if (!resolved.startsWith(prefix)) {
      throw new Error("snapshot path escapes persistence directory");
    }
    return resolved;
  }

  public loadLatest(): StoreSnapshot | null {
    const latestPath = this.resolveSafeFile("latest.json");
    if (!fs.existsSync(latestPath)) return null;
    const raw = fs.readFileSync(latestPath, "utf8");
    const parsed = JSON.parse(raw) as SnapshotEnvelope;
    if (
      !parsed ||
      parsed.schema_version !== 1 ||
      typeof parsed.sha256 !== "string" ||
      !parsed.state
    ) {
      throw new Error("corrupt DRIFT snapshot envelope");
    }
    const computed = canonicalStateDigest(parsed.state);
    if (!timingSafeHexEqual(parsed.sha256, computed)) {
      throw new Error("DRIFT snapshot integrity checksum mismatch");
    }
    this.lastSavedDigest = computed;
    this.lastSavedAt = parsed.created_at;
    return parsed.state;
  }

  public saveNow(store: InMemoryStore, nodeId: string): SnapshotSummary {
    const snapshot = store.exportSnapshot();
    const digest = canonicalStateDigest(snapshot);
    return this.writeEnvelope(snapshot, digest, nodeId);
  }

  public saveIfChanged(store: InMemoryStore, nodeId: string): SnapshotSummary | null {
    const snapshot = store.exportSnapshot();
    const digest = canonicalStateDigest(snapshot);
    if (this.lastSavedDigest && timingSafeHexEqual(this.lastSavedDigest, digest)) {
      return null;
    }
    return this.writeEnvelope(snapshot, digest, nodeId);
  }

  private writeEnvelope(
    snapshot: StoreSnapshot,
    digest: string,
    nodeId: string,
  ): SnapshotSummary {
    this.ensureDir();
    const createdAt = snapshot.exported_at;
    const envelope: SnapshotEnvelope = {
      schema_version: 1,
      node_id: nodeId,
      created_at: createdAt,
      sha256: digest,
      state: snapshot,
    };
    const serialized = JSON.stringify(envelope);
    const bytes = Buffer.byteLength(serialized, "utf8");

    const stamp = createdAt.replace(/[:.]/g, "-");
    const checkpointId = `snapshot-${stamp}-${digest.slice(0, 8)}.json`;
    const checkpointPath = this.resolveSafeFile(checkpointId);
    const latestPath = this.resolveSafeFile("latest.json");

    this.atomicWrite(checkpointPath, serialized);
    this.atomicWrite(latestPath, serialized);
    this.pruneOldCheckpoints();

    this.lastSavedDigest = digest;
    this.lastSavedAt = createdAt;

    return {
      checkpoint_id: checkpointId,
      node_id: nodeId,
      created_at: createdAt,
      size_bytes: bytes,
      sha256: digest,
    };
  }

  private atomicWrite(targetPath: string, content: string): void {
    const tmpPath = `${targetPath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const fd = fs.openSync(tmpPath, "w", 0o600);
    try {
      fs.writeSync(fd, content, 0, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, targetPath);
  }

  private pruneOldCheckpoints(): void {
    const files = fs
      .readdirSync(this.dir)
      .filter((name) => name.startsWith("snapshot-") && name.endsWith(".json"))
      .sort()
      .reverse();
    for (const stale of files.slice(this.maxRetained)) {
      try {
        fs.unlinkSync(this.resolveSafeFile(stale));
      } catch {
        // Best-effort pruning
      }
    }
  }

  public listCheckpoints(): SnapshotSummary[] {
    if (!fs.existsSync(this.dir)) return [];
    const files = fs
      .readdirSync(this.dir)
      .filter((name) => name.startsWith("snapshot-") && name.endsWith(".json"))
      .sort()
      .reverse();
    const summaries: SnapshotSummary[] = [];
    for (const file of files) {
      try {
        const full = this.resolveSafeFile(file);
        const stat = fs.statSync(full);
        const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as SnapshotEnvelope;
        if (parsed && parsed.schema_version === 1) {
          summaries.push({
            checkpoint_id: file,
            node_id: parsed.node_id,
            created_at: parsed.created_at,
            size_bytes: stat.size,
            sha256: parsed.sha256,
          });
        }
      } catch {
        // Skip unreadable/corrupt historical files
      }
    }
    return summaries;
  }
}

export interface CacheStats {
  entries: number;
  max_entries: number;
  hits: number;
  misses: number;
  sets: number;
  evictions: number;
  expirations: number;
}

export interface CacheAdapter {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T, ttlMs: number): void;
  del(key: string): boolean;
  invalidatePrefix(prefix: string): number;
  sweepExpired(): number;
  clear(): number;
  getStats(): CacheStats;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Bounded in-process LRU + TTL cache behind CacheAdapter.
 * Multi-node deployments can substitute a Redis cache adapter behind the same contract.
 */
export class InProcessCacheStore implements CacheAdapter {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private hits = 0;
  private misses = 0;
  private sets = 0;
  private evictions = 0;
  private expirations = 0;

  constructor(maxEntries = 2000) {
    this.maxEntries = Math.max(10, maxEntries);
  }

  public get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      this.expirations += 1;
      this.misses += 1;
      return undefined;
    }
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value as T;
  }

  public set<T>(key: string, value: T, ttlMs: number): void {
    const safeTtl = Math.max(100, ttlMs);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.entries.set(key, {
      value,
      expiresAt: Date.now() + safeTtl,
    });
    this.sets += 1;
  }

  public del(key: string): boolean {
    return this.entries.delete(key);
  }

  public invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public sweepExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
        this.expirations += 1;
        removed += 1;
      }
    }
    return removed;
  }

  public clear(): number {
    const count = this.entries.size;
    this.entries.clear();
    return count;
  }

  public getStats(): CacheStats {
    return {
      entries: this.entries.size,
      max_entries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      sets: this.sets,
      evictions: this.evictions,
      expirations: this.expirations,
    };
  }
}

export type RateLimitTier = "auth" | "media_upload" | "scim" | "api";

export interface RateLimitDecision {
  tier: RateLimitTier;
  allowed: boolean;
  limit: number;
  remaining: number;
  resetUnixSecs: number;
  retryAfterSecs: number;
}

interface RateLimitBucket {
  windowStartMs: number;
  count: number;
}

const MAX_RATE_LIMIT_BUCKETS = 20_000;
const RATE_WINDOW_MS = 60_000;

export function resolveClientIp(req: Request, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.header("x-forwarded-for");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim();
      if (first && first.length <= 64) {
        return first;
      }
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

export class TieredRateLimiter {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly limits: Record<RateLimitTier, number>;
  private totalThrottled = 0;

  constructor(config: Pick<InfraConfig, "rateLimitAuthPerMin" | "rateLimitApiPerMin">) {
    this.limits = {
      auth: config.rateLimitAuthPerMin,
      media_upload: Math.min(60, Math.max(10, Math.floor(config.rateLimitApiPerMin / 4))),
      scim: 120,
      api: config.rateLimitApiPerMin,
    };
  }

  public classifyRoute(method: string, normalizedPath: string): RateLimitTier | null {
    if (normalizedPath.startsWith("/api/v1/health/")) {
      return null;
    }
    if (
      method === "POST" &&
      (normalizedPath === "/api/v1/auth/register" ||
        normalizedPath === "/api/v1/auth/login" ||
        normalizedPath === "/api/v1/auth/recovery/confirm")
    ) {
      return "auth";
    }
    if (normalizedPath === "/api/v1/media/upload") {
      return "media_upload";
    }
    if (normalizedPath.startsWith("/api/v1/scim/v2")) {
      return "scim";
    }
    if (normalizedPath.startsWith("/api/v1")) {
      return "api";
    }
    return null;
  }

  public check(tier: RateLimitTier, clientKey: string): RateLimitDecision {
    const limit = this.limits[tier];
    const now = Date.now();
    const bucketKey = `${tier}:${clientKey}`;
    let bucket = this.buckets.get(bucketKey);

    if (!bucket || now - bucket.windowStartMs >= RATE_WINDOW_MS) {
      if (!bucket && this.buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
        const oldest = this.buckets.keys().next().value;
        if (oldest !== undefined) this.buckets.delete(oldest);
      }
      bucket = { windowStartMs: now, count: 0 };
      this.buckets.set(bucketKey, bucket);
    }

    const resetMs = bucket.windowStartMs + RATE_WINDOW_MS;
    const resetUnixSecs = Math.ceil(resetMs / 1000);

    if (bucket.count >= limit) {
      this.totalThrottled += 1;
      const retryAfterSecs = Math.max(1, Math.ceil((resetMs - now) / 1000));
      return {
        tier,
        allowed: false,
        limit,
        remaining: 0,
        resetUnixSecs,
        retryAfterSecs,
      };
    }

    bucket.count += 1;
    return {
      tier,
      allowed: true,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      resetUnixSecs,
      retryAfterSecs: 0,
    };
  }

  public sweepExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, bucket] of this.buckets.entries()) {
      if (now - bucket.windowStartMs >= RATE_WINDOW_MS) {
        this.buckets.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public getStats(): {
    active_buckets: number;
    total_throttled: number;
    limits_per_min: Record<RateLimitTier, number>;
  } {
    return {
      active_buckets: this.buckets.size,
      total_throttled: this.totalThrottled,
      limits_per_min: { ...this.limits },
    };
  }
}

export class LoadShedder {
  private readonly maxInflight: number;
  private readonly lagThresholdMs: number;
  private readonly histogram: ReturnType<typeof monitorEventLoopDelay>;
  private inflight = 0;
  private peakInflight = 0;
  private totalAccepted = 0;
  private totalShed = 0;
  private draining = false;
  private startupComplete = false;

  constructor(maxInflight: number, lagThresholdMs: number) {
    this.maxInflight = maxInflight;
    this.lagThresholdMs = lagThresholdMs;
    this.histogram = monitorEventLoopDelay({ resolution: 20 });
    this.histogram.enable();
  }

  public markStartupComplete(): void {
    this.startupComplete = true;
  }

  public isStartupComplete(): boolean {
    return this.startupComplete;
  }

  public beginDrain(): void {
    this.draining = true;
  }

  public isDraining(): boolean {
    return this.draining;
  }

  public getEventLoopLagMs(): { p50: number; p99: number; max: number } {
    if (this.histogram.count === 0) {
      return { p50: 0, p99: 0, max: 0 };
    }
    const toMs = (ns: number) => Math.max(0, Math.round((ns / 1e6) * 100) / 100);
    return {
      p50: toMs(this.histogram.percentile(50)),
      p99: toMs(this.histogram.percentile(99)),
      max: toMs(this.histogram.max),
    };
  }

  public tryEnter():
    | { ok: true; release: () => void }
    | { ok: false; reason: "draining" | "concurrency_limit" | "event_loop_lag" } {
    if (this.draining) {
      this.totalShed += 1;
      return { ok: false, reason: "draining" };
    }
    if (this.inflight >= this.maxInflight) {
      this.totalShed += 1;
      return { ok: false, reason: "concurrency_limit" };
    }
    const lag = this.getEventLoopLagMs();
    if (lag.p99 > this.lagThresholdMs) {
      this.totalShed += 1;
      return { ok: false, reason: "event_loop_lag" };
    }

    this.inflight += 1;
    this.totalAccepted += 1;
    if (this.inflight > this.peakInflight) {
      this.peakInflight = this.inflight;
    }

    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.inflight = Math.max(0, this.inflight - 1);
      },
    };
  }

  public getStats(): {
    draining: boolean;
    startup_complete: boolean;
    inflight: number;
    peak_inflight: number;
    max_inflight: number;
    total_accepted: number;
    total_shed: number;
    event_loop_lag_ms: { p50: number; p99: number; max: number };
    lag_threshold_ms: number;
  } {
    return {
      draining: this.draining,
      startup_complete: this.startupComplete,
      inflight: this.inflight,
      peak_inflight: this.peakInflight,
      max_inflight: this.maxInflight,
      total_accepted: this.totalAccepted,
      total_shed: this.totalShed,
      event_loop_lag_ms: this.getEventLoopLagMs(),
      lag_threshold_ms: this.lagThresholdMs,
    };
  }

  public shutdown(): void {
    this.histogram.disable();
  }
}

export interface BackgroundTaskView {
  name: string;
  interval_ms: number;
  running: boolean;
  runs_total: number;
  errors_total: number;
  last_run_at: string | null;
  last_duration_ms: number | null;
  last_result: string | null;
}

interface RegisteredTask {
  name: string;
  intervalMs: number;
  handler: (signal: AbortSignal) => Promise<string> | string;
  timer: NodeJS.Timeout | null;
  running: boolean;
  runsTotal: number;
  errorsTotal: number;
  lastRunAt: string | null;
  lastDurationMs: number | null;
  lastResult: string | null;
  activePromise: Promise<void> | null;
}

export class TaskSupervisor {
  private readonly controller = new AbortController();
  private readonly tasks = new Map<string, RegisteredTask>();
  private stopped = false;

  public register(
    name: string,
    intervalMs: number,
    handler: (signal: AbortSignal) => Promise<string> | string,
  ): void {
    if (this.stopped) return;
    if (this.tasks.has(name)) {
      throw new Error(`duplicate supervised task: ${name}`);
    }
    const entry: RegisteredTask = {
      name,
      intervalMs: Math.max(1000, intervalMs),
      handler,
      timer: null,
      running: false,
      runsTotal: 0,
      errorsTotal: 0,
      lastRunAt: null,
      lastDurationMs: null,
      lastResult: null,
      activePromise: null,
    };
    entry.timer = setInterval(() => {
      void this.executeTask(entry);
    }, entry.intervalMs);
    entry.timer.unref();
    this.tasks.set(name, entry);
  }

  private async executeTask(entry: RegisteredTask): Promise<void> {
    if (this.stopped || this.controller.signal.aborted || entry.running) {
      return;
    }
    entry.running = true;
    const started = Date.now();
    const runPromise = (async () => {
      try {
        const result = await entry.handler(this.controller.signal);
        entry.runsTotal += 1;
        entry.lastRunAt = new Date().toISOString();
        entry.lastDurationMs = Date.now() - started;
        entry.lastResult = result;
      } catch (err) {
        entry.errorsTotal += 1;
        entry.lastRunAt = new Date().toISOString();
        entry.lastDurationMs = Date.now() - started;
        entry.lastResult =
          err instanceof Error ? `error: ${err.message}` : "error: task failed";
      } finally {
        entry.running = false;
        entry.activePromise = null;
      }
    })();
    entry.activePromise = runPromise;
    await runPromise;
  }

  public async runNow(name: string): Promise<BackgroundTaskView> {
    const entry = this.tasks.get(name);
    if (!entry) {
      throw DriftApiError.notFound("background task was not found");
    }
    if (entry.activePromise) {
      await entry.activePromise;
    } else {
      await this.executeTask(entry);
    }
    return this.toView(entry);
  }

  private toView(entry: RegisteredTask): BackgroundTaskView {
    return {
      name: entry.name,
      interval_ms: entry.intervalMs,
      running: entry.running,
      runs_total: entry.runsTotal,
      errors_total: entry.errorsTotal,
      last_run_at: entry.lastRunAt,
      last_duration_ms: entry.lastDurationMs,
      last_result: entry.lastResult,
    };
  }

  public listTasks(): BackgroundTaskView[] {
    return Array.from(this.tasks.values()).map((t) => this.toView(t));
  }

  public async drain(timeoutMs = 5000): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.controller.abort();
    for (const entry of this.tasks.values()) {
      if (entry.timer) {
        clearInterval(entry.timer);
        entry.timer = null;
      }
    }
    const inflight = Array.from(this.tasks.values())
      .map((t) => t.activePromise)
      .filter((p): p is Promise<void> => p !== null);
    if (inflight.length === 0) return;

    await Promise.race([
      Promise.allSettled(inflight),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      }),
    ]);
  }
}

export class HttpMetricsCollector {
  private readonly statusTotals = new Map<string, number>();
  private requestCount = 0;
  private durationMsSum = 0;

  public recordRequest(method: string, statusCode: number, durationMs: number): void {
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const key = `${method.toUpperCase()}:${statusClass}`;
    this.statusTotals.set(key, (this.statusTotals.get(key) ?? 0) + 1);
    this.requestCount += 1;
    this.durationMsSum += Math.max(0, durationMs);
  }

  public renderPrometheus(params: {
    nodeId: string;
    loadShedder: LoadShedder;
    rateLimiter: TieredRateLimiter;
    cache: CacheAdapter;
    store: InMemoryStore;
    tasks: TaskSupervisor;
    realtimeConnections: number;
    voiceSessions: number;
  }): string {
    const lines: string[] = [];
    const shedStats = params.loadShedder.getStats();
    const rateStats = params.rateLimiter.getStats();
    const cacheStats = params.cache.getStats();
    const counts = params.store.getEntityCounts();
    const mem = process.memoryUsage();
    const nodeLabel = params.nodeId.replace(/"/g, "");

    lines.push("# HELP drift_http_requests_total Total HTTP requests processed by method and status class.");
    lines.push("# TYPE drift_http_requests_total counter");
    for (const [key, value] of this.statusTotals.entries()) {
      const [method, statusClass] = key.split(":");
      lines.push(
        `drift_http_requests_total{node="${nodeLabel}",method="${method}",status_class="${statusClass}"} ${value}`,
      );
    }

    lines.push("# HELP drift_http_request_duration_ms_sum Cumulative HTTP request duration in milliseconds.");
    lines.push("# TYPE drift_http_request_duration_ms_sum counter");
    lines.push(`drift_http_request_duration_ms_sum{node="${nodeLabel}"} ${this.durationMsSum}`);

    lines.push("# HELP drift_http_request_duration_ms_count Total measured HTTP requests.");
    lines.push("# TYPE drift_http_request_duration_ms_count counter");
    lines.push(`drift_http_request_duration_ms_count{node="${nodeLabel}"} ${this.requestCount}`);

    lines.push("# HELP drift_http_inflight_requests Current number of in-flight HTTP requests.");
    lines.push("# TYPE drift_http_inflight_requests gauge");
    lines.push(`drift_http_inflight_requests{node="${nodeLabel}"} ${shedStats.inflight}`);

    lines.push("# HELP drift_http_load_shed_total Total HTTP requests rejected by concurrency or lag load shedding.");
    lines.push("# TYPE drift_http_load_shed_total counter");
    lines.push(`drift_http_load_shed_total{node="${nodeLabel}"} ${shedStats.total_shed}`);

    lines.push("# HELP drift_http_rate_limited_total Total HTTP requests rejected by tiered rate limiting.");
    lines.push("# TYPE drift_http_rate_limited_total counter");
    lines.push(`drift_http_rate_limited_total{node="${nodeLabel}"} ${rateStats.total_throttled}`);

    lines.push("# HELP drift_event_loop_lag_p99_ms Event loop delay 99th percentile in milliseconds.");
    lines.push("# TYPE drift_event_loop_lag_p99_ms gauge");
    lines.push(`drift_event_loop_lag_p99_ms{node="${nodeLabel}"} ${shedStats.event_loop_lag_ms.p99}`);

    lines.push("# HELP drift_process_resident_memory_bytes Process resident set size in bytes.");
    lines.push("# TYPE drift_process_resident_memory_bytes gauge");
    lines.push(`drift_process_resident_memory_bytes{node="${nodeLabel}"} ${mem.rss}`);

    lines.push("# HELP drift_process_heap_used_bytes V8 heap used in bytes.");
    lines.push("# TYPE drift_process_heap_used_bytes gauge");
    lines.push(`drift_process_heap_used_bytes{node="${nodeLabel}"} ${mem.heapUsed}`);

    lines.push("# HELP drift_realtime_connections_active Active authenticated/pending WebSocket connections.");
    lines.push("# TYPE drift_realtime_connections_active gauge");
    lines.push(`drift_realtime_connections_active{node="${nodeLabel}"} ${params.realtimeConnections}`);

    lines.push("# HELP drift_voice_sessions_active Active voice/video orchestration sessions.");
    lines.push("# TYPE drift_voice_sessions_active gauge");
    lines.push(`drift_voice_sessions_active{node="${nodeLabel}"} ${params.voiceSessions}`);

    lines.push("# HELP drift_cache_hits_total Cache hit count.");
    lines.push("# TYPE drift_cache_hits_total counter");
    lines.push(`drift_cache_hits_total{node="${nodeLabel}"} ${cacheStats.hits}`);

    lines.push("# HELP drift_cache_misses_total Cache miss count.");
    lines.push("# TYPE drift_cache_misses_total counter");
    lines.push(`drift_cache_misses_total{node="${nodeLabel}"} ${cacheStats.misses}`);

    lines.push("# HELP drift_store_entities Current entity counts held by the active store.");
    lines.push("# TYPE drift_store_entities gauge");
    for (const [entity, count] of Object.entries(counts)) {
      lines.push(`drift_store_entities{node="${nodeLabel}",entity="${entity}"} ${count}`);
    }

    lines.push("# HELP drift_background_task_runs_total Total executions per supervised maintenance task.");
    lines.push("# TYPE drift_background_task_runs_total counter");
    for (const task of params.tasks.listTasks()) {
      lines.push(
        `drift_background_task_runs_total{node="${nodeLabel}",task="${task.name}"} ${task.runs_total}`,
      );
    }

    return `${lines.join("\n")}\n`;
  }
}

export function verifyOperatorToken(
  rawBearer: string,
  expectedSha256Hex: string | null,
): boolean {
  if (!expectedSha256Hex) return false;
  const actualHash = sha256Hex(rawBearer);
  return timingSafeHexEqual(actualHash, expectedSha256Hex);
}

export function isAccountPlatformOperator(
  store: InMemoryStore,
  accountId: string,
): boolean {
  for (const orgMember of store.organizationMembers.values()) {
    if (
      orgMember.account_id === accountId &&
      orgMember.status === "active" &&
      (orgMember.base_role === "owner" || orgMember.base_role === "admin")
    ) {
      return true;
    }
  }
  for (const commMember of store.communityMembers.values()) {
    if (
      commMember.account_id === accountId &&
      (commMember.role === "owner" || commMember.role === "admin")
    ) {
      return true;
    }
  }
  return false;
}

export function sweepExpiredStoreLeases(store: InMemoryStore): {
  expiredSessions: number;
  expiredPresence: number;
  expiredTimeouts: number;
  expiredVerifications: number;
} {
  const now = Date.now();
  let expiredSessions = 0;
  let expiredPresence = 0;
  let expiredTimeouts = 0;
  let expiredVerifications = 0;

  for (const [hash, session] of store.sessionsByHash.entries()) {
    if (session.revoked_at !== null || Date.parse(session.expires_at) <= now) {
      if (Date.parse(session.expires_at) <= now) {
        store.sessionsByHash.delete(hash);
        expiredSessions += 1;
      }
    }
  }

  for (const [accountId, pres] of store.presence.entries()) {
    if (Date.parse(pres.expires_at) <= now) {
      store.presence.delete(accountId);
      expiredPresence += 1;
    }
  }

  for (const [key, timeout] of store.memberTimeouts.entries()) {
    if (Date.parse(timeout.expires_at) <= now) {
      store.memberTimeouts.delete(key);
      expiredTimeouts += 1;
    }
  }

  for (const [id, rec] of store.emailVerifications.entries()) {
    if (Date.parse(rec.expires_at) <= now) {
      store.emailVerifications.delete(id);
      expiredVerifications += 1;
    }
  }

  return {
    expiredSessions,
    expiredPresence,
    expiredTimeouts,
    expiredVerifications,
  };
}
