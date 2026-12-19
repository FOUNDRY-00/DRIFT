import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Bell,
  Building2,
  Code2,
  Compass,
  Hash,
  Megaphone,
  Menu,
  Moon,
  Plus,
  Settings,
  Sun,
  Users,
  Volume2,
  WifiOff,
  X,
} from "lucide-react";
import {
  ApiError,
  driftApi,
  onUnauthorized,
  setAccessToken,
} from "./api";
import { AuthScreen } from "./components/AuthScreen";
import { ChatView } from "./components/ChatView";
import { DeveloperView } from "./components/DeveloperView";
import { EnterpriseView } from "./components/EnterpriseView";
import { NotificationsView } from "./components/NotificationsView";
import { SearchDiscoverView } from "./components/SearchDiscoverView";
import { SettingsView } from "./components/SettingsView";
import { VoiceView } from "./components/VoiceView";
import { realtimeClient, type DispatchEvent, type RealtimeStatus } from "./realtime";
import type {
  AccountView,
  AuthSessionView,
  ChannelCategoryView,
  ChannelKind,
  ChannelView,
  CommunityMemberView,
  CommunityView,
  CommunityVisibility,
  MessageView,
  NotificationView,
  PresenceView,
  PrivacySettingsView,
  QueuedMessage,
  UnreadSummaryView,
  UserPreferencesView,
  UserProfileView,
  VoiceParticipantView,
  VoiceSessionView,
} from "./types";

type ActiveTab =
  | "workspace"
  | "notifications"
  | "discover"
  | "enterprise"
  | "developer"
  | "settings";

const DEFAULT_PREFS: UserPreferencesView = {
  locale: "en",
  theme: "system",
  reduce_motion: false,
  compact_mode: false,
};

function applyDocumentTheme(prefs: UserPreferencesView): void {
  const root = document.documentElement;
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark =
    prefs.theme === "dark" || (prefs.theme === "system" && prefersDark);
  root.classList.toggle("dark", isDark);
  root.classList.toggle("reduce-motion", prefs.reduce_motion);
}

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function wsLabel(status: RealtimeStatus, offline: boolean): string {
  if (offline) return "Offline";
  if (status === "live") return "Live";
  if (status === "reconnecting") return "Reconnecting";
  if (status === "connecting") return "Connecting";
  return "Disconnected";
}

function ChannelIcon({ kind }: { kind: ChannelKind }) {
  if (kind === "voice") return <Volume2 className="w-4 h-4 shrink-0 opacity-75" aria-hidden="true" />;
  if (kind === "announcement") return <Megaphone className="w-4 h-4 shrink-0 opacity-75" aria-hidden="true" />;
  return <Hash className="w-4 h-4 shrink-0 opacity-75" aria-hidden="true" />;
}

export function App() {
  const [account, setAccount] = useState<AccountView | null>(null);
  const [profile, setProfile] = useState<UserProfileView | null>(null);
  const [preferences, setPreferences] = useState<UserPreferencesView>(DEFAULT_PREFS);
  const [privacy, setPrivacy] = useState<PrivacySettingsView | null>(null);
  const [presence, setPresence] = useState<PresenceView | null>(null);

  const [tab, setTab] = useState<ActiveTab>("workspace");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [offline, setOffline] = useState(
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );
  const [rtStatus, setRtStatus] = useState<RealtimeStatus>("disconnected");

  const [communities, setCommunities] = useState<CommunityView[]>([]);
  const [activeCommunitySlug, setActiveCommunitySlug] = useState<string | null>(null);
  const [categories, setCategories] = useState<ChannelCategoryView[]>([]);
  const [channels, setChannels] = useState<ChannelView[]>([]);
  const [members, setMembers] = useState<CommunityMemberView[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);

  const [messages, setMessages] = useState<MessageView[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [queued, setQueued] = useState<QueuedMessage[]>([]);
  const [voiceSession, setVoiceSession] = useState<VoiceSessionView | null>(null);

  const [notifications, setNotifications] = useState<NotificationView[]>([]);
  const [unreadSummary, setUnreadSummary] = useState<UnreadSummaryView | null>(null);

  const [createCommunityOpen, setCreateCommunityOpen] = useState(false);
  const [newCommName, setNewCommName] = useState("");
  const [newCommSlug, setNewCommSlug] = useState("");
  const [newCommDesc, setNewCommDesc] = useState("");
  const [newCommVis, setNewCommVis] = useState<CommunityVisibility>("public");
  const [modalError, setModalError] = useState<string | null>(null);

  const [createChannelOpen, setCreateChannelOpen] = useState(false);
  const [newChanName, setNewChanName] = useState("");
  const [newChanTopic, setNewChanTopic] = useState("");
  const [newChanKind, setNewChanKind] = useState<ChannelKind>("text");

  const activeChannelIdRef = useRef<string | null>(null);
  const activeCommunitySlugRef = useRef<string | null>(null);
  activeChannelIdRef.current = activeChannelId;
  activeCommunitySlugRef.current = activeCommunitySlug;

  const activeCommunity = useMemo(
    () => communities.find((c) => c.slug === activeCommunitySlug) ?? null,
    [communities, activeCommunitySlug],
  );
  const activeChannel = useMemo(
    () => channels.find((c) => c.id === activeChannelId) ?? null,
    [channels, activeChannelId],
  );
  const memberSlugs = useMemo(
    () => new Set(communities.map((c) => c.slug)),
    [communities],
  );
  const unreadByChannel = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of unreadSummary?.channels ?? []) {
      map.set(entry.channel_id, entry.unread_count);
    }
    return map;
  }, [unreadSummary]);

  const resetSignedOutState = useCallback(() => {
    realtimeClient.disconnect();
    setAccessToken(null);
    setAccount(null);
    setProfile(null);
    setPrivacy(null);
    setPresence(null);
    setCommunities([]);
    setActiveCommunitySlug(null);
    setCategories([]);
    setChannels([]);
    setMembers([]);
    setActiveChannelId(null);
    setMessages([]);
    setNextBefore(null);
    setQueued([]);
    setVoiceSession(null);
    setNotifications([]);
    setUnreadSummary(null);
    setTab("workspace");
  }, []);

  useEffect(() => {
    applyDocumentTheme(preferences);
    if (preferences.theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => applyDocumentTheme(preferences);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [preferences]);

  useEffect(() => {
    onUnauthorized(() => resetSignedOutState());
    return () => onUnauthorized(null);
  }, [resetSignedOutState]);

  useEffect(() => {
    const handleOnline = () => setOffline(false);
    const handleOffline = () => setOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    const unsubStatus = realtimeClient.onStatus(setRtStatus);
    return () => unsubStatus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawerOpen(false);
        setCreateCommunityOpen(false);
        setCreateChannelOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const [page, summary] = await Promise.all([
        driftApi.listNotifications(false),
        driftApi.getUnreadSummary(),
      ]);
      setNotifications(page.items);
      setUnreadSummary(summary);
    } catch {
      // ignore transient offline errors
    }
  }, []);

  const loadChannelData = useCallback(
    async (slug: string, ch: ChannelView) => {
      if (ch.kind === "voice") {
        setMessages([]);
        setNextBefore(null);
        setMessagesLoading(false);
        try {
          const res = await driftApi.getVoiceSession(slug, ch.id);
          setVoiceSession(res.session);
        } catch {
          setVoiceSession(null);
        }
        return;
      }
      setVoiceSession(null);
      setMessagesLoading(true);
      try {
        const page = await driftApi.listMessages(slug, ch.id, null, 40);
        if (activeChannelIdRef.current !== ch.id) return;
        setMessages(page.items);
        setNextBefore(page.next_before);
        const latest = page.items[page.items.length - 1] ?? null;
        if (latest) {
          void driftApi.markChannelRead(slug, ch.id, latest.id).catch(() => {});
        }
      } catch {
        if (activeChannelIdRef.current === ch.id) {
          setMessages([]);
          setNextBefore(null);
        }
      } finally {
        if (activeChannelIdRef.current === ch.id) {
          setMessagesLoading(false);
        }
      }
    },
    [],
  );

  const loadCommunityData = useCallback(
    async (slug: string, preferredChannelId?: string | null) => {
      try {
        const [chRes, memRes] = await Promise.all([
          driftApi.listChannels(slug),
          driftApi.listMembers(slug).catch(() => [] as CommunityMemberView[]),
        ]);
        if (activeCommunitySlugRef.current !== slug) return;
        setCategories(chRes.categories);
        setChannels(chRes.channels);
        setMembers(memRes);
        const target =
          (preferredChannelId
            ? chRes.channels.find((c) => c.id === preferredChannelId)
            : undefined) ?? chRes.channels[0];
        if (target) {
          setActiveChannelId(target.id);
          realtimeClient.setChannelSubscription(slug, target.id);
          await loadChannelData(slug, target);
        } else {
          setActiveChannelId(null);
          realtimeClient.setChannelSubscription(slug, null);
          setMessages([]);
          setVoiceSession(null);
        }
      } catch {
        // leave current state
      }
    },
    [loadChannelData],
  );

  // Realtime event dispatch wiring
  useEffect(() => {
    const unsub = realtimeClient.onDispatch((event: DispatchEvent) => {
      const topic = event.topic;
      const data = event.data;

      if (topic === "message.created") {
        const incoming = data as unknown as MessageView;
        if (incoming.channel_id === activeChannelIdRef.current) {
          setMessages((prev) =>
            prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming],
          );
          const slug = activeCommunitySlugRef.current;
          if (slug) {
            void driftApi.markChannelRead(slug, incoming.channel_id, incoming.id).catch(() => {});
          }
        } else {
          void refreshNotifications();
        }
        return;
      }

      if (topic === "message.updated") {
        const updated = data as unknown as MessageView;
        if (updated.channel_id === activeChannelIdRef.current) {
          setMessages((prev) =>
            prev.map((m) => (m.id === updated.id ? updated : m)),
          );
        }
        return;
      }

      if (topic === "message.deleted") {
        const deletedId = typeof data.id === "string" ? data.id : null;
        if (deletedId && event.channel_id === activeChannelIdRef.current) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === deletedId ? { ...m, deleted: true, content: "" } : m,
            ),
          );
        }
        return;
      }

      if (
        topic === "voice.participant.joined" ||
        topic === "voice.participant.updated" ||
        topic === "voice.participant.left"
      ) {
        const slug = activeCommunitySlugRef.current;
        const chId = activeChannelIdRef.current;
        if (slug && chId && data.channel_id === chId) {
          void driftApi
            .getVoiceSession(slug, chId)
            .then((r) => setVoiceSession(r.session))
            .catch(() => {});
        } else if (topic === "voice.participant.updated" && data.participant) {
          const p = data.participant as VoiceParticipantView;
          setVoiceSession((prev) =>
            prev && prev.channel_id === p.channel_id
              ? {
                  ...prev,
                  participants: prev.participants.map((x) =>
                    x.account_id === p.account_id ? p : x,
                  ),
                }
              : prev,
          );
        }
        return;
      }

      if (
        topic === "notification.created" ||
        topic === "notification.read" ||
        topic === "notification.read_all" ||
        topic === "notification.deleted" ||
        topic === "channel.read.updated"
      ) {
        void refreshNotifications();
      }
    });
    return () => unsub();
  }, [refreshNotifications]);

  // Flush queued messages when back online
  const flushQueueItem = useCallback(async (item: QueuedMessage) => {
    try {
      const sent = await driftApi.sendMessage(item.community_slug, item.channel_id, {
        client_nonce: item.client_nonce,
        content: item.content,
        reply_to_id: item.reply_to_id,
        attachment_ids: item.attachment_ids,
      });
      setQueued((prev) => prev.filter((q) => q.client_nonce !== item.client_nonce));
      if (item.channel_id === activeChannelIdRef.current) {
        setMessages((prev) =>
          prev.some((m) => m.id === sent.id) ? prev : [...prev, sent],
        );
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Still waiting for network";
      setQueued((prev) =>
        prev.map((q) =>
          q.client_nonce === item.client_nonce ? { ...q, last_error: msg } : q,
        ),
      );
    }
  }, []);

  useEffect(() => {
    if (offline || !account || queued.length === 0) return;
    for (const item of queued) {
      void flushQueueItem(item);
    }
  }, [offline, account, queued.length, flushQueueItem]);

  async function handleAuthenticated(session: AuthSessionView) {
    setAccessToken(session.access_token);
    setAccount(session.account);
    realtimeClient.connect(session.access_token);

    const [prof, prefs, priv, comms] = await Promise.all([
      driftApi.getProfile().catch(() => null),
      driftApi.getPreferences().catch(() => DEFAULT_PREFS),
      driftApi.getPrivacy().catch(() => null),
      driftApi.myCommunities().catch(() => [] as CommunityView[]),
    ]);
    setProfile(prof);
    setPreferences(prefs);
    setPrivacy(priv);
    setCommunities(comms);
    void refreshNotifications();

    if (comms.length > 0) {
      const first = comms[0];
      setActiveCommunitySlug(first.slug);
      realtimeClient.setCommunitySubscription(first.slug);
      await loadCommunityData(first.slug);
    }
  }

  async function handleSignOut() {
    try {
      await driftApi.logout();
    } catch {
      // ignore
    }
    resetSignedOutState();
  }

  async function handleSelectCommunity(slug: string, channelId?: string | null) {
    setActiveCommunitySlug(slug);
    setTab("workspace");
    setDrawerOpen(false);
    realtimeClient.setCommunitySubscription(slug);
    await loadCommunityData(slug, channelId);
  }

  async function handleSelectChannel(ch: ChannelView) {
    if (!activeCommunitySlug) return;
    setActiveChannelId(ch.id);
    setTab("workspace");
    setDrawerOpen(false);
    realtimeClient.setChannelSubscription(activeCommunitySlug, ch.id);
    await loadChannelData(activeCommunitySlug, ch);
  }

  async function handleLoadOlder() {
    if (!activeCommunitySlug || !activeChannel || !nextBefore) return;
    const page = await driftApi.listMessages(
      activeCommunitySlug,
      activeChannel.id,
      nextBefore,
      40,
    );
    setMessages((prev) => {
      const existing = new Set(prev.map((m) => m.id));
      const older = page.items.filter((m) => !existing.has(m.id));
      return [...older, ...prev];
    });
    setNextBefore(page.next_before);
  }

  async function handleSendMessage(
    content: string,
    replyToId: string | null,
    attachmentIds: string[],
  ) {
    if (!activeCommunitySlug || !activeChannel) return;
    const nonce = generateUuid();
    if (offline) {
      setQueued((prev) => [
        ...prev,
        {
          client_nonce: nonce,
          community_slug: activeCommunitySlug,
          channel_id: activeChannel.id,
          content,
          reply_to_id: replyToId,
          attachment_ids: attachmentIds,
          queued_at: new Date().toISOString(),
          last_error: "Offline",
        },
      ]);
      return;
    }

    try {
      const sent = await driftApi.sendMessage(activeCommunitySlug, activeChannel.id, {
        client_nonce: nonce,
        content,
        reply_to_id: replyToId,
        attachment_ids: attachmentIds,
      });
      setMessages((prev) =>
        prev.some((m) => m.id === sent.id) ? prev : [...prev, sent],
      );
    } catch (err) {
      if (!(err instanceof ApiError)) {
        setQueued((prev) => [
          ...prev,
          {
            client_nonce: nonce,
            community_slug: activeCommunitySlug,
            channel_id: activeChannel.id,
            content,
            reply_to_id: replyToId,
            attachment_ids: attachmentIds,
            queued_at: new Date().toISOString(),
            last_error: "Network interruption",
          },
        ]);
        return;
      }
      throw err;
    }
  }

  async function handleEditMessage(messageId: string, content: string) {
    if (!activeCommunitySlug || !activeChannel) return;
    const updated = await driftApi.editMessage(
      activeCommunitySlug,
      activeChannel.id,
      messageId,
      content,
    );
    setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
  }

  async function handleDeleteMessage(messageId: string) {
    if (!activeCommunitySlug || !activeChannel) return;
    await driftApi.deleteMessage(activeCommunitySlug, activeChannel.id, messageId);
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, deleted: true, content: "" } : m)),
    );
  }

  async function handleCreateCommunity(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    try {
      const created = await driftApi.createCommunity({
        name: newCommName.trim(),
        slug: newCommSlug.trim().toLowerCase(),
        description: newCommDesc.trim(),
        visibility: newCommVis,
      });
      setCommunities((prev) => [...prev, created]);
      setCreateCommunityOpen(false);
      setNewCommName("");
      setNewCommSlug("");
      setNewCommDesc("");
      await handleSelectCommunity(created.slug);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : "Could not create workspace.");
    }
  }

  async function handleCreateChannel(e: FormEvent) {
    e.preventDefault();
    if (!activeCommunitySlug) return;
    setModalError(null);
    try {
      const created = await driftApi.createChannel(activeCommunitySlug, {
        name: newChanName.trim().toLowerCase().replace(/\s+/g, "-"),
        topic: newChanTopic.trim(),
        kind: newChanKind,
        category_id: null,
        position: channels.length,
      });
      setChannels((prev) => [...prev, created]);
      setCreateChannelOpen(false);
      setNewChanName("");
      setNewChanTopic("");
      await handleSelectChannel(created);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : "Could not create channel.");
    }
  }

  async function handleJoinCommunity(slug: string) {
    await driftApi.joinCommunity(slug);
    const updated = await driftApi.myCommunities();
    setCommunities(updated);
    await handleSelectCommunity(slug);
  }

  async function toggleQuickTheme() {
    const isCurrentlyDark = document.documentElement.classList.contains("dark");
    const nextTheme = isCurrentlyDark ? "light" : "dark";
    const nextPrefs = { ...preferences, theme: nextTheme } as UserPreferencesView;
    setPreferences(nextPrefs);
    try {
      const saved = await driftApi.updatePreferences(nextPrefs);
      setPreferences(saved);
    } catch {
      // keep visual toggle locally
    }
  }

  if (!account) {
    return <AuthScreen onAuthenticated={(s) => void handleAuthenticated(s)} offline={offline} />;
  }

  const totalUnread = unreadSummary?.unread_notifications ?? 0;
  const currentChannelQueued = queued.filter(
    (q) => q.channel_id === activeChannelId,
  );
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));

  const sidebarContent = (
    <div className="flex h-full min-h-0">
      {/* Workspace Icon Rail */}
      <nav
        aria-label="Workspaces and sections"
        className="w-[60px] shrink-0 bg-slate-100 dark:bg-zinc-950 border-r border-slate-200 dark:border-zinc-800/90 flex flex-col items-center py-3 gap-2 overflow-y-auto drift-scroll"
      >
        <div
          className="w-10 h-10 rounded-lg bg-indigo-600 text-white font-display font-bold text-sm flex items-center justify-center shrink-0 mb-1"
          title="DRIFT"
        >
          D
        </div>

        <div className="w-6 h-px bg-slate-300 dark:bg-zinc-800 my-0.5" />

        {communities.map((comm) => {
          const active = tab === "workspace" && activeCommunitySlug === comm.slug;
          const initials = comm.name
            .split(/\s+/)
            .slice(0, 2)
            .map((p) => p[0] ?? "")
            .join("")
            .toUpperCase();
          return (
            <button
              key={comm.id}
              type="button"
              onClick={() => void handleSelectCommunity(comm.slug)}
              title={comm.name}
              aria-label={comm.name}
              aria-current={active ? "true" : undefined}
              className={`w-10 h-10 rounded-lg font-display font-semibold text-xs flex items-center justify-center shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                active
                  ? "bg-indigo-600 text-white"
                  : "bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:border-indigo-400"
              }`}
            >
              {initials || "W"}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => {
            setModalError(null);
            setCreateCommunityOpen(true);
          }}
          title="Create workspace"
          aria-label="Create workspace"
          className="w-10 h-10 rounded-lg border border-dashed border-slate-300 dark:border-zinc-700 text-slate-500 dark:text-zinc-400 hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="mt-auto flex flex-col items-center gap-1.5 pt-3">
          <button
            type="button"
            onClick={() => {
              setTab("notifications");
              setDrawerOpen(false);
              void refreshNotifications();
            }}
            title="Notifications"
            aria-label={`Notifications (${totalUnread} unread)`}
            className={`relative w-10 h-10 rounded-lg flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              tab === "notifications"
                ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300"
                : "text-slate-500 dark:text-zinc-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800"
            }`}
          >
            <Bell className="w-4 h-4" aria-hidden="true" />
            {totalUnread > 0 && (
              <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-indigo-600 dark:bg-indigo-400" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("discover");
              setDrawerOpen(false);
            }}
            title="Search & Discover"
            aria-label="Search and discover"
            className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              tab === "discover"
                ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300"
                : "text-slate-500 dark:text-zinc-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800"
            }`}
          >
            <Compass className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("enterprise");
              setDrawerOpen(false);
            }}
            title="Enterprise governance"
            aria-label="Enterprise governance"
            className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              tab === "enterprise"
                ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300"
                : "text-slate-500 dark:text-zinc-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800"
            }`}
          >
            <Building2 className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("developer");
              setDrawerOpen(false);
            }}
            title="Developer APIs"
            aria-label="Platform and developer APIs"
            className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              tab === "developer"
                ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300"
                : "text-slate-500 dark:text-zinc-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800"
            }`}
          >
            <Code2 className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("settings");
              setDrawerOpen(false);
            }}
            title="Settings & devices"
            aria-label="Account settings and devices"
            className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              tab === "settings"
                ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300"
                : "text-slate-500 dark:text-zinc-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800"
            }`}
          >
            <Settings className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </nav>

      {/* Contextual Channel Sidebar */}
      <aside
        aria-label="Channel navigation"
        className="w-[228px] shrink-0 bg-slate-50 dark:bg-zinc-900 border-r border-slate-200 dark:border-zinc-800/90 flex flex-col min-h-0"
      >
        <div className="h-14 px-4 border-b border-slate-200 dark:border-zinc-800/90 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
              {activeCommunity ? activeCommunity.name : "DRIFT"}
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400 font-mono truncate">
              {activeCommunity ? `/${activeCommunity.slug}` : "No workspace selected"}
            </p>
          </div>
          {activeCommunity && (
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setCreateChannelOpen(true);
              }}
              aria-label="Create channel"
              title="Create channel"
              className="p-1.5 rounded-md text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto drift-scroll p-2 space-y-1">
          {!activeCommunity ? (
            <div className="p-3 space-y-2.5 text-xs text-slate-500 dark:text-zinc-400">
              <p>Create a workspace or explore public communities to begin chatting.</p>
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setCreateCommunityOpen(true);
                }}
                className="w-full min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-3"
              >
                Create workspace
              </button>
              <button
                type="button"
                onClick={() => setTab("discover")}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 font-medium px-3"
              >
                Discover public
              </button>
            </div>
          ) : channels.length === 0 ? (
            <p className="px-2 py-4 text-xs text-slate-500 dark:text-zinc-400">
              No channels yet. Use + above to create one.
            </p>
          ) : (
            channels.map((ch) => {
              const selected = tab === "workspace" && ch.id === activeChannelId;
              const unread = unreadByChannel.get(ch.id) ?? 0;
              const categoryName = ch.category_id ? categoryNameById.get(ch.category_id) : null;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => void handleSelectChannel(ch)}
                  title={categoryName ? `${categoryName} · ${ch.name}` : ch.name}
                  className={`w-full min-h-[38px] rounded-lg px-2.5 flex items-center justify-between gap-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                    selected
                      ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 font-medium"
                      : "text-slate-600 dark:text-zinc-400 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70 hover:text-slate-900 dark:hover:text-zinc-100"
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <ChannelIcon kind={ch.kind} />
                    <span className="truncate">{ch.name}</span>
                  </span>
                  {unread > 0 && (
                    <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums shrink-0">
                      {unread}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        {/* Account Footer */}
        <div className="border-t border-slate-200 dark:border-zinc-800/90 px-3 py-2.5 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
              {profile?.display_name || account.display_name}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono truncate">
              {profile ? `@${profile.username}` : account.email}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void toggleQuickTheme()}
            aria-label="Toggle light or dark theme"
            title="Toggle theme"
            className="p-2 rounded-lg text-slate-500 dark:text-zinc-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 shrink-0"
          >
            <Sun className="w-4 h-4 hidden dark:block" aria-hidden="true" />
            <Moon className="w-4 h-4 block dark:hidden" aria-hidden="true" />
          </button>
        </div>
      </aside>
    </div>
  );

  return (
    <div className="h-screen w-full overflow-hidden flex bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100">
      <a
        href="#drift-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-indigo-600 focus:px-3 focus:py-2 focus:text-sm focus:text-white"
      >
        Skip to content
      </a>

      {/* Desktop Sidebar */}
      <div className="hidden md:flex shrink-0 h-full">{sidebarContent}</div>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40 dark:bg-black/60"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-50 h-full flex shadow-xl">{sidebarContent}</div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col h-full">
        <header className="h-14 border-b border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 sm:px-5 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation"
              className="md:hidden min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>

            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-semibold tracking-tight text-slate-900 dark:text-zinc-100 truncate">
                {tab === "workspace"
                  ? activeChannel
                    ? activeChannel.kind === "voice"
                      ? activeChannel.name
                      : `#${activeChannel.name}`
                    : activeCommunity
                      ? activeCommunity.name
                      : "Welcome to DRIFT"
                  : tab === "notifications"
                    ? "Notifications"
                    : tab === "discover"
                      ? "Search & Discover"
                      : tab === "enterprise"
                        ? "Enterprise"
                        : tab === "developer"
                          ? "Developer APIs"
                          : "Settings"}
              </h1>
              {tab === "workspace" && activeChannel?.topic && (
                <p className="hidden sm:block text-xs text-slate-500 dark:text-zinc-400 truncate max-w-md">
                  {activeChannel.topic}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 whitespace-nowrap">
              <span
                className={`w-2 h-2 rounded-full ${
                  offline
                    ? "bg-amber-500"
                    : rtStatus === "live"
                      ? "bg-emerald-500"
                      : "bg-slate-400 dark:bg-zinc-600"
                }`}
                aria-hidden="true"
              />
              {wsLabel(rtStatus, offline)}
            </span>

            {tab === "workspace" && activeCommunity && (
              <button
                type="button"
                onClick={() => setShowMembers((v) => !v)}
                aria-pressed={showMembers}
                aria-label="Toggle members list"
                className={`min-h-[36px] rounded-lg border px-2.5 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  showMembers
                    ? "border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                    : "border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900"
                }`}
              >
                <Users className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline tabular-nums">{members.length}</span>
              </button>
            )}
          </div>
        </header>

        {offline && (
          <div
            role="status"
            className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900/60 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-center gap-2 shrink-0"
          >
            <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>You are offline. New messages will queue and retry automatically when you reconnect.</span>
          </div>
        )}

        <main id="drift-main" className="flex-1 min-h-0 flex">
          <div className="flex-1 min-w-0 flex flex-col min-h-0">
            {tab === "workspace" && activeCommunity && activeChannel ? (
              activeChannel.kind === "voice" ? (
                <VoiceView
                  communitySlug={activeCommunity.slug}
                  channel={activeChannel}
                  session={voiceSession}
                  currentAccountId={account.id}
                  offline={offline}
                  onSessionChange={setVoiceSession}
                />
              ) : (
                <ChatView
                  communitySlug={activeCommunity.slug}
                  channel={activeChannel}
                  messages={messages}
                  loading={messagesLoading}
                  nextBefore={nextBefore}
                  currentAccountId={account.id}
                  offline={offline}
                  compactMode={preferences.compact_mode}
                  queuedMessages={currentChannelQueued}
                  onLoadOlder={handleLoadOlder}
                  onSendMessage={handleSendMessage}
                  onEditMessage={handleEditMessage}
                  onDeleteMessage={handleDeleteMessage}
                  onRetryQueued={async (nonce) => {
                    const item = queued.find((q) => q.client_nonce === nonce);
                    if (item) await flushQueueItem(item);
                  }}
                  onRemoveQueued={(nonce) =>
                    setQueued((prev) => prev.filter((q) => q.client_nonce !== nonce))
                  }
                />
              )
            ) : tab === "workspace" ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 font-display font-bold text-lg flex items-center justify-center mb-3">
                  D
                </div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-zinc-100">
                  Start collaborating in DRIFT
                </h2>
                <p className="mt-1 max-w-sm text-sm text-slate-500 dark:text-zinc-400">
                  Create your own workspace or discover public communities to open text and voice channels.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setCreateCommunityOpen(true);
                    }}
                    className="min-h-[40px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium px-4 whitespace-nowrap"
                  >
                    Create workspace
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("discover")}
                    className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 text-sm font-medium px-4 whitespace-nowrap"
                  >
                    Discover workspaces
                  </button>
                </div>
              </div>
            ) : tab === "notifications" ? (
              <NotificationsView
                items={notifications}
                unreadCount={totalUnread}
                offline={offline}
                onRefresh={refreshNotifications}
                onMarkRead={async (id) => {
                  await driftApi.markNotificationRead(id);
                  await refreshNotifications();
                }}
                onMarkAllRead={async () => {
                  await driftApi.markAllNotificationsRead();
                  await refreshNotifications();
                }}
                onDelete={async (id) => {
                  await driftApi.deleteNotification(id);
                  await refreshNotifications();
                }}
              />
            ) : tab === "discover" ? (
              <SearchDiscoverView
                memberSlugs={memberSlugs}
                offline={offline}
                onJoinCommunity={handleJoinCommunity}
                onOpenChannel={async (slug, chId) => {
                  await handleSelectCommunity(slug, chId);
                }}
              />
            ) : tab === "enterprise" ? (
              <EnterpriseView myCommunities={communities} offline={offline} />
            ) : tab === "developer" ? (
              <DeveloperView
                communities={communities}
                activeCommunitySlug={activeCommunitySlug}
                offline={offline}
              />
            ) : (
              <SettingsView
                account={account}
                profile={profile}
                preferences={preferences}
                privacy={privacy}
                presence={presence}
                offline={offline}
                onAccountUpdated={setAccount}
                onProfileSaved={setProfile}
                onPreferencesSaved={setPreferences}
                onPrivacySaved={setPrivacy}
                onPresenceSaved={setPresence}
                onSignOut={handleSignOut}
              />
            )}
          </div>

          {tab === "workspace" && showMembers && activeCommunity && (
            <aside
              aria-label="Workspace members"
              className="hidden lg:flex w-[220px] shrink-0 border-l border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/50 flex-col min-h-0"
            >
              <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800 text-xs font-semibold text-slate-600 dark:text-zinc-400 tabular-nums">
                Members · {members.length}
              </div>
              <div className="flex-1 overflow-y-auto drift-scroll p-3 space-y-2.5">
                {members.map((m) => (
                  <div key={m.account_id} className="min-w-0">
                    <p className="text-sm font-medium text-slate-800 dark:text-zinc-200 truncate">
                      {m.display_name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                      @{m.username} · {m.role}
                    </p>
                  </div>
                ))}
              </div>
            </aside>
          )}
        </main>
      </div>

      {/* Create Workspace Modal */}
      {createCommunityOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/65 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-ws-title"
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 id="create-ws-title" className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                Create workspace
              </h2>
              <button
                type="button"
                onClick={() => setCreateCommunityOpen(false)}
                aria-label="Close"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCommunity} className="space-y-3">
              <input
                required
                placeholder="Workspace name"
                value={newCommName}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewCommName(val);
                  if (!newCommSlug) {
                    setNewCommSlug(
                      val
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, "-")
                        .replace(/^-|-$/g, ""),
                    );
                  }
                }}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
              />
              <input
                required
                placeholder="slug (e.g. engineering)"
                value={newCommSlug}
                onChange={(e) => setNewCommSlug(e.target.value)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono"
              />
              <textarea
                rows={2}
                required
                placeholder="What is this workspace for?"
                value={newCommDesc}
                onChange={(e) => setNewCommDesc(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm"
              />
              <select
                value={newCommVis}
                onChange={(e) => setNewCommVis(e.target.value as CommunityVisibility)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
              >
                <option value="public">Public (discoverable)</option>
                <option value="private">Private (invite only)</option>
              </select>
              {modalError && (
                <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
                  {modalError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateCommunityOpen(false)}
                  className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 px-3.5 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-4 text-sm font-medium"
                >
                  Create workspace
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Channel Modal */}
      {createChannelOpen && activeCommunity && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/65 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-ch-title"
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 id="create-ch-title" className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                Create channel in {activeCommunity.name}
              </h2>
              <button
                type="button"
                onClick={() => setCreateChannelOpen(false)}
                aria-label="Close"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateChannel} className="space-y-3">
              <input
                required
                placeholder="channel-name"
                value={newChanName}
                onChange={(e) => setNewChanName(e.target.value)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono"
              />
              <input
                placeholder="Topic (optional)"
                value={newChanTopic}
                onChange={(e) => setNewChanTopic(e.target.value)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
              />
              <select
                value={newChanKind}
                onChange={(e) => setNewChanKind(e.target.value as ChannelKind)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
              >
                <option value="text">Text channel</option>
                <option value="announcement">Announcement channel</option>
                <option value="voice">Voice room</option>
              </select>
              {modalError && (
                <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
                  {modalError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateChannelOpen(false)}
                  className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 px-3.5 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-4 text-sm font-medium"
                >
                  Create channel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
