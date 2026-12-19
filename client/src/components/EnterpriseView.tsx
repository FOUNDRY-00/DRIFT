import { useEffect, useState, type FormEvent } from "react";
import { Building2, CheckCircle2, Download, Plus, ShieldAlert } from "lucide-react";
import { ApiError, driftApi } from "../api";
import type {
  CommunityView,
  EnterpriseAuditExportMetaView,
  EnterpriseDeploymentMode,
  EnterpriseLegalHoldView,
  EnterpriseSecurityPostureView,
  EnterpriseWorkspaceView,
  OrganizationView,
} from "../types";

interface EnterpriseViewProps {
  myCommunities: CommunityView[];
  offline: boolean;
}

export function EnterpriseView({ myCommunities, offline }: EnterpriseViewProps) {
  const [orgs, setOrgs] = useState<OrganizationView[]>([]);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [posture, setPosture] = useState<EnterpriseSecurityPostureView | null>(null);
  const [workspaces, setWorkspaces] = useState<EnterpriseWorkspaceView[]>([]);
  const [holds, setHolds] = useState<EnterpriseLegalHoldView[]>([]);
  const [exportsList, setExportsList] = useState<EnterpriseAuditExportMetaView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [orgName, setOrgName] = useState("");
  const [orgSlug, setOrgSlug] = useState("");
  const [orgDesc, setOrgDesc] = useState("");
  const [orgMode, setOrgMode] = useState<EnterpriseDeploymentMode>("sovereign");

  const [holdName, setHoldName] = useState("");
  const [holdReason, setHoldReason] = useState("");
  const [holdWorkspaceSlug, setHoldWorkspaceSlug] = useState("");
  const [linkSlug, setLinkSlug] = useState("");

  async function loadOrgs() {
    try {
      const list = await driftApi.listOrganizations();
      setOrgs(list);
      if (list.length > 0 && !activeSlug) {
        setActiveSlug(list[0].slug);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load organizations.");
    }
  }

  async function loadOrgDetail(slug: string) {
    setError(null);
    try {
      const [p, ws, lh, ex] = await Promise.all([
        driftApi.getSecurityPosture(slug),
        driftApi.listOrgWorkspaces(slug),
        driftApi.listLegalHolds(slug).catch(() => [] as EnterpriseLegalHoldView[]),
        driftApi.listAuditExports(slug).catch(() => [] as EnterpriseAuditExportMetaView[]),
      ]);
      setPosture(p);
      setWorkspaces(ws);
      setHolds(lh);
      setExportsList(ex);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load organization details.");
    }
  }

  useEffect(() => {
    void loadOrgs();
  }, []);

  useEffect(() => {
    if (activeSlug) {
      void loadOrgDetail(activeSlug);
    }
  }, [activeSlug]);

  async function handleCreateOrg(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const created = await driftApi.createOrganization({
        name: orgName.trim(),
        slug: orgSlug.trim().toLowerCase(),
        description: orgDesc.trim(),
        deployment_mode: orgMode,
      });
      setOrgs((prev) => [...prev, created]);
      setActiveSlug(created.slug);
      setShowCreate(false);
      setOrgName("");
      setOrgSlug("");
      setOrgDesc("");
      setNotice(`Created organization ${created.name}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create organization.");
    }
  }

  async function handleLinkWorkspace(e: FormEvent) {
    e.preventDefault();
    if (!activeSlug || !linkSlug) return;
    setError(null);
    try {
      await driftApi.linkOrgWorkspace(activeSlug, linkSlug);
      setLinkSlug("");
      await loadOrgDetail(activeSlug);
      setNotice("Workspace linked to organization.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not link workspace.");
    }
  }

  async function handleCreateHold(e: FormEvent) {
    e.preventDefault();
    if (!activeSlug) return;
    setError(null);
    try {
      await driftApi.createLegalHold(activeSlug, {
        name: holdName.trim(),
        reason: holdReason.trim(),
        community_slug: holdWorkspaceSlug || null,
        channel_id: null,
      });
      setHoldName("");
      setHoldReason("");
      setHoldWorkspaceSlug("");
      await loadOrgDetail(activeSlug);
      setNotice("Legal hold placed.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not place legal hold.");
    }
  }

  async function handleReleaseHold(holdId: string) {
    if (!activeSlug) return;
    setError(null);
    try {
      await driftApi.releaseLegalHold(activeSlug, holdId);
      await loadOrgDetail(activeSlug);
      setNotice("Legal hold released.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not release legal hold.");
    }
  }

  async function handleCreateExport(format: "json" | "ndjson") {
    if (!activeSlug) return;
    setError(null);
    try {
      await driftApi.createAuditExport(activeSlug, format);
      await loadOrgDetail(activeSlug);
      setNotice(`Audit export ready (${format.toUpperCase()}).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create audit export.");
    }
  }

  const activeOrg = orgs.find((o) => o.slug === activeSlug) ?? null;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto drift-scroll p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-zinc-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
              Enterprise governance
            </h2>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
              Manage organizations, linked workspaces, legal holds, and signed audit exports.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            disabled={offline}
            className="min-h-[40px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3.5 text-sm font-medium text-white inline-flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            New organization
          </button>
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

        {showCreate && (
          <form
            onSubmit={handleCreateOrg}
            className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Create organization
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                required
                placeholder="Organization name"
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
              />
              <input
                required
                placeholder="slug (e.g. acme-corp)"
                value={orgSlug}
                onChange={(e) => setOrgSlug(e.target.value)}
                className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono"
              />
              <select
                value={orgMode}
                onChange={(e) => setOrgMode(e.target.value as EnterpriseDeploymentMode)}
                className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
              >
                <option value="sovereign">Sovereign</option>
                <option value="dedicated">Dedicated</option>
                <option value="self_hosted">Self-hosted</option>
              </select>
            </div>
            <input
              required
              placeholder="Short description"
              value={orgDesc}
              onChange={(e) => setOrgDesc(e.target.value)}
              className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                className="min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 text-sm font-medium text-white"
              >
                Create
              </button>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 px-4 text-sm"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {orgs.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-12 text-center">
            <Building2 className="w-7 h-7 mx-auto text-slate-300 dark:text-zinc-600 mb-2" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
              No organizations yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Create an organization to manage security policies, retention, legal holds, and audit exports.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2">
              {orgs.map((org) => (
                <button
                  key={org.id}
                  type="button"
                  onClick={() => setActiveSlug(org.slug)}
                  className={`min-h-[38px] rounded-lg border px-3.5 text-sm font-medium whitespace-nowrap transition-colors ${
                    org.slug === activeSlug
                      ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                      : "border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300"
                  }`}
                >
                  {org.name}
                </button>
              ))}
            </div>

            {activeOrg && posture && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                        Security posture
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        {posture.deployment_mode.replace("_", "-")} · {posture.data_residency_region} · {posture.data_classification}
                      </p>
                    </div>
                    <span className="text-2xl font-display font-bold text-slate-900 dark:text-zinc-50 tabular-nums">
                      {posture.score}/100
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                    {posture.checks.map((chk) => (
                      <div key={chk.id} className="py-2 flex items-center gap-2.5 text-sm">
                        {chk.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                        ) : (
                          <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                        )}
                        <span className={chk.passed ? "text-slate-700 dark:text-zinc-300" : "text-slate-500 dark:text-zinc-400"}>
                          {chk.description}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Linked workspaces
                  </h3>

                  {workspaces.length === 0 ? (
                    <p className="text-sm text-slate-500 dark:text-zinc-400">
                      No workspaces linked yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                      {workspaces.map((ws) => (
                        <div key={ws.community_id} className="py-2.5 flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
                              {ws.name}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-zinc-400 font-mono tabular-nums">
                              /{ws.slug} · {ws.member_count} members
                              {ws.legal_hold_active ? " · legal hold active" : ""}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {myCommunities.length > 0 && (
                    <form onSubmit={handleLinkWorkspace} className="flex gap-2 pt-2 border-t border-slate-100 dark:border-zinc-800">
                      <select
                        value={linkSlug}
                        onChange={(e) => setLinkSlug(e.target.value)}
                        className="flex-1 min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                      >
                        <option value="">Select workspace to link...</option>
                        {myCommunities.map((c) => (
                          <option key={c.id} value={c.slug}>
                            {c.name} (/{c.slug})
                          </option>
                        ))}
                      </select>
                      <button
                        type="submit"
                        disabled={!linkSlug || offline}
                        className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 px-3 text-xs font-medium hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50"
                      >
                        Link
                      </button>
                    </form>
                  )}
                </section>

                <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Legal holds
                  </h3>
                  <form onSubmit={handleCreateHold} className="space-y-2">
                    <input
                      required
                      placeholder="Hold name"
                      value={holdName}
                      onChange={(e) => setHoldName(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                    />
                    <input
                      required
                      placeholder="Reason for preservation"
                      value={holdReason}
                      onChange={(e) => setHoldReason(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                    />
                    <div className="flex gap-2">
                      <select
                        value={holdWorkspaceSlug}
                        onChange={(e) => setHoldWorkspaceSlug(e.target.value)}
                        className="flex-1 min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
                      >
                        <option value="">All linked workspaces</option>
                        {workspaces.map((ws) => (
                          <option key={ws.community_id} value={ws.slug}>
                            {ws.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="submit"
                        disabled={offline}
                        className="min-h-[38px] rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 text-xs font-medium whitespace-nowrap"
                      >
                        Place hold
                      </button>
                    </div>
                  </form>

                  <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                    {holds.map((h) => (
                      <div key={h.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 dark:text-zinc-100 truncate">
                            {h.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-zinc-400">
                            {h.status} · {h.reason}
                          </p>
                        </div>
                        {h.status === "active" && (
                          <button
                            type="button"
                            onClick={() => void handleReleaseHold(h.id)}
                            className="min-h-[32px] rounded-md border border-slate-300 dark:border-zinc-700 px-2.5 text-xs hover:bg-slate-50 dark:hover:bg-zinc-800 whitespace-nowrap"
                          >
                            Release
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </section>

                <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      Audit exports
                    </h3>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCreateExport("json")}
                        disabled={offline}
                        className="min-h-[34px] rounded-md border border-slate-300 dark:border-zinc-700 px-2.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-zinc-800"
                      >
                        Export JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateExport("ndjson")}
                        disabled={offline}
                        className="min-h-[34px] rounded-md border border-slate-300 dark:border-zinc-700 px-2.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-zinc-800"
                      >
                        Export NDJSON
                      </button>
                    </div>
                  </div>

                  {exportsList.length === 0 ? (
                    <p className="text-sm text-slate-500 dark:text-zinc-400">
                      Generate a redacted audit bundle with SHA-256 verification digest.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                      {exportsList.map((exp) => (
                        <div key={exp.id} className="py-2.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-900 dark:text-zinc-100 tabular-nums">
                              {exp.format.toUpperCase()} · {exp.record_count} events
                            </p>
                            <p className="text-xs font-mono text-slate-500 dark:text-zinc-400 truncate">
                              sha256: {exp.sha256.slice(0, 16)}...
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void driftApi.downloadAuditExport(activeOrg.slug, exp.id, exp.format)
                            }
                            className="min-h-[34px] rounded-md border border-slate-300 dark:border-zinc-700 px-2.5 text-xs inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-zinc-800 whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                            Download
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
