import { useEffect, useState } from "react";
import { Bell, Check, CheckCheck, Trash2 } from "lucide-react";
import { ApiError, driftApi } from "../api";
import type { NotificationSettingsView, NotificationView } from "../types";

interface NotificationsViewProps {
  items: NotificationView[];
  unreadCount: number;
  offline: boolean;
  onRefresh: () => Promise<void>;
  onMarkRead: (id: string) => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function NotificationsView({
  items,
  unreadCount,
  offline,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onDelete,
}: NotificationsViewProps) {
  const [filterUnread, setFilterUnread] = useState(false);
  const [settings, setSettings] = useState<NotificationSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    void driftApi
      .getNotificationSettings()
      .then(setSettings)
      .catch(() => {});
  }, []);

  async function toggleSetting(
    key: keyof Pick<
      NotificationSettingsView,
      | "mentions_enabled"
      | "replies_enabled"
      | "relationships_enabled"
      | "invitations_enabled"
      | "role_updates_enabled"
    >,
  ) {
    if (!settings) return;
    setError(null);
    setSavingSettings(true);
    try {
      const next = await driftApi.updateNotificationSettings({
        mentions_enabled: settings.mentions_enabled,
        replies_enabled: settings.replies_enabled,
        relationships_enabled: settings.relationships_enabled,
        invitations_enabled: settings.invitations_enabled,
        role_updates_enabled: settings.role_updates_enabled,
        [key]: !settings[key],
      });
      setSettings(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update notification preferences.");
    } finally {
      setSavingSettings(false);
    }
  }

  const visible = filterUnread ? items.filter((n) => !n.read) : items;

  const settingRows: Array<{
    key: keyof Pick<
      NotificationSettingsView,
      | "mentions_enabled"
      | "replies_enabled"
      | "relationships_enabled"
      | "invitations_enabled"
      | "role_updates_enabled"
    >;
    label: string;
    detail: string;
  }> = [
    { key: "mentions_enabled", label: "Mentions", detail: "When someone tags your username" },
    { key: "replies_enabled", label: "Replies", detail: "When someone replies to your message" },
    { key: "relationships_enabled", label: "Contact requests", detail: "Incoming requests and acceptances" },
    { key: "invitations_enabled", label: "Workspace invites", detail: "Invitations to join communities" },
    { key: "role_updates_enabled", label: "Role updates", detail: "Changes to your community roles" },
  ];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto drift-scroll p-4 sm:p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-zinc-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
              Notifications
            </h2>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400 tabular-nums">
              {unreadCount} unread · {items.length} recent
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFilterUnread((v) => !v)}
              aria-pressed={filterUnread}
              className={`min-h-[38px] rounded-lg border px-3 text-xs font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                filterUnread
                  ? "border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                  : "border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300"
              }`}
            >
              Unread only
            </button>
            <button
              type="button"
              onClick={() => void onMarkAllRead()}
              disabled={unreadCount === 0 || offline}
              className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
              Mark all read
            </button>
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={offline}
              className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              Refresh
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 divide-y divide-slate-200 dark:divide-zinc-800">
          {visible.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <Bell className="w-7 h-7 mx-auto text-slate-300 dark:text-zinc-600 mb-2" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
                {filterUnread ? "No unread notifications" : "Your inbox is clear"}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                Mentions, replies, contact requests, and workspace invites appear here.
              </p>
            </div>
          ) : (
            visible.map((n) => (
              <div
                key={n.id}
                className={`px-4 py-3.5 flex items-start justify-between gap-4 ${
                  !n.read ? "bg-indigo-50/40 dark:bg-indigo-950/20" : ""
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
                    {!n.read && <span className="text-indigo-600 dark:text-indigo-400 mr-1.5">•</span>}
                    {n.title}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-600 dark:text-zinc-300 break-words">
                    {n.preview}
                  </p>
                  <p className="mt-1 text-xs text-slate-400 dark:text-zinc-500 tabular-nums">
                    {n.kind.replace(/_/g, " ")} · {formatDate(n.created_at)}
                    {n.actor_username ? ` · @${n.actor_username}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {!n.read && (
                    <button
                      type="button"
                      onClick={() => void onMarkRead(n.id)}
                      aria-label="Mark as read"
                      className="p-2 rounded-md text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      <Check className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void onDelete(n.id)}
                    aria-label="Dismiss notification"
                    className="p-2 rounded-md text-slate-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {settings && (
          <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 mb-4">
              Alert preferences
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {settingRows.map((row) => (
                <div
                  key={row.key}
                  className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-4"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-800 dark:text-zinc-200">
                      {row.label}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-zinc-400">{row.detail}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings[row.key]}
                    disabled={savingSettings || offline}
                    onClick={() => void toggleSetting(row.key)}
                    className={`w-11 h-6 rounded-full transition-colors relative shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                      settings[row.key]
                        ? "bg-indigo-600"
                        : "bg-slate-300 dark:bg-zinc-700"
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${
                        settings[row.key] ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
