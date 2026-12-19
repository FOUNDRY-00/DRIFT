import { useEffect, useState, type FormEvent } from "react";
import { Code2, Copy, KeyRound, Plus, Send, Trash2, Webhook } from "lucide-react";
import { ApiError, driftApi } from "../api";
import type {
  CommunityView,
  PlatformApiTokenView,
  PlatformAppKind,
  PlatformAppView,
  PlatformPluginView,
  PlatformScope,
  PlatformWebhookDeliveryView,
  PlatformWebhookView,
} from "../types";

interface DeveloperViewProps {
  communities: CommunityView[];
  activeCommunitySlug: string | null;
  offline: boolean;
}

const DEFAULT_SCOPES: PlatformScope[] = [
  "profile:read",
  "communities:read",
  "channels:read",
  "messages:read",
  "messages:write",
];

const ALL_SCOPES: PlatformScope[] = [
  "profile:read",
  "communities:read",
  "channels:read",
  "channels:write",
  "messages:read",
  "messages:write",
  "members:read",
  "webhooks:manage",
  "plugins:manage",
];

const DEFAULT_EVENTS = ["message.created", "channel.created", "community.member.joined"];

export function DeveloperView({
  communities,
  activeCommunitySlug,
  offline,
}: DeveloperViewProps) {
  const [apps, setApps] = useState<PlatformAppView[]>([]);
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);
  const [tokens, setTokens] = useState<PlatformApiTokenView[]>([]);
  const [oneTimeToken, setOneTimeToken] = useState<string | null>(null);

  const [wsSlug, setWsSlug] = useState<string>(
    activeCommunitySlug ?? communities[0]?.slug ?? "",
  );
  const [webhooks, setWebhooks] = useState<PlatformWebhookView[]>([]);
  const [oneTimeSecret, setOneTimeSecret] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Record<string, PlatformWebhookDeliveryView[]>>({});
  const [plugins, setPlugins] = useState<PlatformPluginView[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create app form
  const [appName, setAppName] = useState("");
  const [appSlug, setAppSlug] = useState("");
  const [appDesc, setAppDesc] = useState("");
  const [appKind, setAppKind] = useState<PlatformAppKind>("bot");

  // Issue token form
  const [tokenLabel, setTokenLabel] = useState("");
  const [tokenScopes, setTokenScopes] = useState<PlatformScope[]>(DEFAULT_SCOPES);

  // Webhook form
  const [hookName, setHookName] = useState("");
  const [hookUrl, setHookUrl] = useState("");

  useEffect(() => {
    if (!wsSlug && (activeCommunitySlug || communities[0]?.slug)) {
      setWsSlug(activeCommunitySlug ?? communities[0]?.slug ?? "");
    }
  }, [activeCommunitySlug, communities, wsSlug]);

  async function loadApps() {
    try {
      const list = await driftApi.listApps();
      setApps(list);
      if (list.length > 0 && !selectedAppId) {
        setSelectedAppId(list[0].id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load developer apps.");
    }
  }

  async function loadTokens(appId: string) {
    try {
      const list = await driftApi.listAppTokens(appId);
      setTokens(list);
    } catch {
      setTokens([]);
    }
  }

  async function loadWorkspaceIntegrations(slug: string) {
    if (!slug) return;
    try {
      const [hooks, exts] = await Promise.all([
        driftApi.listWebhooks(slug).catch(() => [] as PlatformWebhookView[]),
        driftApi.listPlugins(slug).catch(() => [] as PlatformPluginView[]),
      ]);
      setWebhooks(hooks);
      setPlugins(exts);
    } catch {
      // ignore permission errors if user isn't workspace manager
    }
  }

  useEffect(() => {
    void loadApps();
  }, []);

  useEffect(() => {
    if (selectedAppId) {
      void loadTokens(selectedAppId);
    } else {
      setTokens([]);
    }
  }, [selectedAppId]);

  useEffect(() => {
    if (wsSlug) {
      void loadWorkspaceIntegrations(wsSlug);
    }
  }, [wsSlug]);

  async function handleCreateApp(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const created = await driftApi.createApp({
        name: appName.trim(),
        slug: appSlug.trim().toLowerCase(),
        description: appDesc.trim(),
        kind: appKind,
        requested_scopes: DEFAULT_SCOPES,
      });
      setApps((prev) => [created, ...prev]);
      setSelectedAppId(created.id);
      setAppName("");
      setAppSlug("");
      setAppDesc("");
      setNotice(`Created ${created.name}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create app.");
    }
  }

  async function handleDeleteApp(appId: string) {
    setError(null);
    try {
      await driftApi.deleteApp(appId);
      const next = apps.filter((a) => a.id !== appId);
      setApps(next);
      setSelectedAppId(next[0]?.id ?? null);
      setOneTimeToken(null);
      setNotice("Application removed and its tokens revoked.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not remove app.");
    }
  }

  async function handleIssueToken(e: FormEvent) {
    e.preventDefault();
    if (!selectedAppId) return;
    setError(null);
    setNotice(null);
    try {
      const created = await driftApi.issueAppToken(selectedAppId, {
        label: tokenLabel.trim(),
        scopes: tokenScopes,
        community_slug: wsSlug || null,
        expires_in_days: 90,
      });
      setOneTimeToken(created.token);
      setTokenLabel("");
      await loadTokens(selectedAppId);
      await loadApps();
      setNotice("API token created. Copy it now — it will not be shown again.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create token.");
    }
  }

  async function handleRevokeToken(tokenId: string) {
    if (!selectedAppId) return;
    setError(null);
    try {
      await driftApi.revokeAppToken(selectedAppId, tokenId);
      await loadTokens(selectedAppId);
      await loadApps();
      setNotice("API token revoked.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not revoke token.");
    }
  }

  async function handleCreateWebhook(e: FormEvent) {
    e.preventDefault();
    if (!wsSlug) return;
    setError(null);
    setNotice(null);
    try {
      const created = await driftApi.createWebhook(wsSlug, {
        name: hookName.trim(),
        target_url: hookUrl.trim(),
        events: DEFAULT_EVENTS,
        app_id: selectedAppId,
      });
      setOneTimeSecret(created.signing_secret);
      setHookName("");
      setHookUrl("");
      await loadWorkspaceIntegrations(wsSlug);
      setNotice("Webhook registered. Save the signing secret — it is only shown once.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not register webhook.");
    }
  }

  async function handlePingWebhook(webhookId: string) {
    if (!wsSlug) return;
    setError(null);
    try {
      const delivery = await driftApi.pingWebhook(wsSlug, webhookId);
      const list = await driftApi.listWebhookDeliveries(wsSlug, webhookId);
      setDeliveries((prev) => ({ ...prev, [webhookId]: list }));
      setNotice(`Signed ping recorded (${delivery.payload_sha256.slice(0, 12)}…).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not ping webhook.");
    }
  }

  async function handleDeleteWebhook(webhookId: string) {
    if (!wsSlug) return;
    setError(null);
    try {
      await driftApi.deleteWebhook(wsSlug, webhookId);
      await loadWorkspaceIntegrations(wsSlug);
      setNotice("Webhook removed.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not delete webhook.");
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Copied to clipboard.");
    } catch {
      setNotice("Select the text to copy it.");
    }
  }

  function toggleScope(scope: PlatformScope) {
    setTokenScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  const activeApp = apps.find((a) => a.id === selectedAppId) ?? null;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto drift-scroll p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-6 pb-10">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-zinc-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
              Platform &amp; developer APIs
            </h2>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
              Build bots, integrations, signed webhooks, and workspace extensions on the DRIFT API.
            </p>
          </div>
          <a
            href="/api/v1/platform/openapi.json"
            target="_blank"
            rel="noreferrer"
            className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
            OpenAPI 3.1 JSON
          </a>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
            {notice}
          </div>
        )}

        {oneTimeToken && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-2">
            <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
              Copy your new API token now — it will not be shown again
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded bg-white dark:bg-zinc-950 border border-amber-200 dark:border-amber-900 px-3 py-2 text-xs font-mono break-all">
                {oneTimeToken}
              </code>
              <button
                type="button"
                onClick={() => void copyText(oneTimeToken)}
                className="min-h-[36px] rounded-lg border border-amber-300 dark:border-amber-800 px-3 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy
              </button>
            </div>
          </div>
        )}

        {oneTimeSecret && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-2">
            <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
              Copy your webhook signing secret now — used to verify X-Drift-Signature
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded bg-white dark:bg-zinc-950 border border-amber-200 dark:border-amber-900 px-3 py-2 text-xs font-mono break-all">
                {oneTimeSecret}
              </code>
              <button
                type="button"
                onClick={() => void copyText(oneTimeSecret)}
                className="min-h-[36px] rounded-lg border border-amber-300 dark:border-amber-800 px-3 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Developer Applications */}
          <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 flex items-center gap-2">
              <Plus className="w-4 h-4 text-slate-400" aria-hidden="true" />
              Developer applications
            </h3>

            <form onSubmit={handleCreateApp} className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  required
                  placeholder="App name"
                  value={appName}
                  onChange={(e) => {
                    setAppName(e.target.value);
                    if (!appSlug) {
                      setAppSlug(
                        e.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, "-")
                          .replace(/^-|-$/g, ""),
                      );
                    }
                  }}
                  className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                />
                <input
                  required
                  placeholder="app-slug"
                  value={appSlug}
                  onChange={(e) => setAppSlug(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs font-mono"
                />
              </div>
              <div className="flex gap-2">
                <input
                  required
                  placeholder="What does this app do?"
                  value={appDesc}
                  onChange={(e) => setAppDesc(e.target.value)}
                  className="flex-1 min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                />
                <select
                  value={appKind}
                  onChange={(e) => setAppKind(e.target.value as PlatformAppKind)}
                  className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 text-xs"
                >
                  <option value="bot">Bot</option>
                  <option value="integration">Integration</option>
                  <option value="extension">Extension</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={offline}
                className="min-h-[36px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3.5 text-xs font-medium text-white"
              >
                Create app
              </button>
            </form>

            {apps.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                No developer applications created yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-zinc-800/80 pt-1">
                {apps.map((app) => (
                  <div
                    key={app.id}
                    className={`py-2.5 flex items-center justify-between gap-2 ${
                      app.id === selectedAppId ? "font-medium" : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedAppId(app.id)}
                      className="text-left min-w-0 flex-1"
                    >
                      <p className="text-sm text-slate-900 dark:text-zinc-100 truncate">
                        {app.name}
                      </p>
                      <p className="text-xs font-mono text-slate-500 dark:text-zinc-400 tabular-nums">
                        {app.slug} · {app.kind} · {app.token_count} active tokens
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteApp(app.id)}
                      aria-label={`Delete ${app.name}`}
                      className="p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Scoped API Tokens */}
          <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-slate-400" aria-hidden="true" />
              Scoped API tokens {activeApp ? `· ${activeApp.name}` : ""}
            </h3>

            {!activeApp ? (
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Create or select a developer app to issue scoped API tokens.
              </p>
            ) : (
              <>
                <form onSubmit={handleIssueToken} className="space-y-3">
                  <input
                    required
                    placeholder="Token label (e.g. CI release bot)"
                    value={tokenLabel}
                    onChange={(e) => setTokenLabel(e.target.value)}
                    className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {ALL_SCOPES.map((sc) => {
                      const active = tokenScopes.includes(sc);
                      return (
                        <button
                          key={sc}
                          type="button"
                          onClick={() => toggleScope(sc)}
                          aria-pressed={active}
                          className={`rounded-md border px-2 py-1 text-[11px] font-mono transition-colors ${
                            active
                              ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200"
                              : "border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-400"
                          }`}
                        >
                          {sc}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="submit"
                    disabled={offline || tokenScopes.length === 0}
                    className="min-h-[36px] rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3.5 text-xs font-medium disabled:opacity-50"
                  >
                    Issue token
                  </button>
                </form>

                <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                  {tokens.map((t) => (
                    <div key={t.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-zinc-100 truncate">
                          {t.label}
                          {t.revoked_at ? " (revoked)" : ""}
                        </p>
                        <p className="text-xs font-mono text-slate-500 dark:text-zinc-400 truncate">
                          {t.token_prefix}… · {t.scopes.join(", ")}
                        </p>
                      </div>
                      {!t.revoked_at && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeToken(t.id)}
                          className="min-h-[32px] rounded-md border border-slate-300 dark:border-zinc-700 px-2.5 text-xs hover:text-rose-600"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>

        {/* Workspace Webhooks & Plugins */}
        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 flex items-center gap-2">
              <Webhook className="w-4 h-4 text-slate-400" aria-hidden="true" />
              Workspace webhooks
            </h3>
            {communities.length > 0 && (
              <select
                value={wsSlug}
                onChange={(e) => setWsSlug(e.target.value)}
                aria-label="Select workspace"
                className="min-h-[36px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 text-xs"
              >
                {communities.map((c) => (
                  <option key={c.id} value={c.slug}>
                    {c.name} (/{c.slug})
                  </option>
                ))}
              </select>
            )}
          </div>

          {!wsSlug ? (
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Create or join a workspace to configure signed outgoing webhooks.
            </p>
          ) : (
            <>
              <form onSubmit={handleCreateWebhook} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  required
                  placeholder="Webhook name"
                  value={hookName}
                  onChange={(e) => setHookName(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                />
                <input
                  required
                  type="url"
                  placeholder="https://hooks.example.com/drift"
                  value={hookUrl}
                  onChange={(e) => setHookUrl(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                />
                <button
                  type="submit"
                  disabled={offline}
                  className="min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium px-3"
                >
                  Add webhook
                </button>
              </form>

              <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {webhooks.map((wh) => (
                  <div key={wh.id} className="py-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-zinc-100 truncate">
                          {wh.name}
                        </p>
                        <p className="text-xs font-mono text-slate-500 dark:text-zinc-400 truncate">
                          {wh.target_url} · {wh.events.join(", ")}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handlePingWebhook(wh.id)}
                          className="min-h-[32px] rounded-md border border-slate-300 dark:border-zinc-700 px-2.5 text-xs inline-flex items-center gap-1"
                        >
                          <Send className="w-3 h-3" aria-hidden="true" />
                          Test ping
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteWebhook(wh.id)}
                          aria-label={`Delete webhook ${wh.name}`}
                          className="p-1.5 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    {(deliveries[wh.id] ?? []).slice(0, 3).map((d) => (
                      <div
                        key={d.id}
                        className="rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 px-3 py-1.5 text-[11px] font-mono text-slate-600 dark:text-zinc-400 flex flex-wrap gap-x-3"
                      >
                        <span>{d.event}</span>
                        <span>{d.status}</span>
                        <span>sha256:{d.payload_sha256.slice(0, 14)}…</span>
                      </div>
                    ))}
                  </div>
                ))}
                {webhooks.length === 0 && (
                  <p className="py-2 text-xs text-slate-500 dark:text-zinc-400">
                    No webhooks registered for /{wsSlug}.
                  </p>
                )}
              </div>

              {plugins.length > 0 && (
                <div className="pt-3 border-t border-slate-200 dark:border-zinc-800 space-y-2">
                  <h4 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                    Installed workspace extensions
                  </h4>
                  {plugins.map((p) => (
                    <div key={p.id} className="text-xs text-slate-600 dark:text-zinc-400">
                      <span className="font-semibold text-slate-900 dark:text-zinc-100">{p.name}</span>{" "}
                      v{p.version} · {p.status} · {p.slash_commands.length} commands
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
