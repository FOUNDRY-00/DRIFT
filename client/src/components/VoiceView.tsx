import { useState } from "react";
import {
  Headphones,
  HeadphoneOff,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Video,
  VideoOff,
  Volume2,
} from "lucide-react";
import { ApiError, driftApi } from "../api";
import type { ChannelView, VoiceParticipantView, VoiceSessionView } from "../types";

interface VoiceViewProps {
  communitySlug: string;
  channel: ChannelView;
  session: VoiceSessionView | null;
  currentAccountId: string;
  offline: boolean;
  onSessionChange: (session: VoiceSessionView | null) => void;
}

export function VoiceView({
  communitySlug,
  channel,
  session,
  currentAccountId,
  offline,
  onSessionChange,
}: VoiceViewProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const me = session?.participants.find((p) => p.account_id === currentAccountId) ?? null;

  async function handleJoin() {
    setError(null);
    setBusy(true);
    try {
      const joined = await driftApi.joinVoice(communitySlug, channel.id);
      onSessionChange(joined.session);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not join voice channel.");
    } finally {
      setBusy(false);
    }
  }

  async function handleLeave() {
    setError(null);
    setBusy(true);
    try {
      await driftApi.leaveVoice(communitySlug, channel.id);
      const refreshed = await driftApi.getVoiceSession(communitySlug, channel.id);
      onSessionChange(refreshed.session);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not leave voice channel.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleState(patch: Partial<Pick<VoiceParticipantView, "self_muted" | "self_deafened" | "video_enabled" | "screen_sharing">>) {
    if (!me || !session) return;
    setError(null);
    setBusy(true);
    try {
      const updated = await driftApi.updateVoiceState(communitySlug, channel.id, patch);
      onSessionChange({
        ...session,
        participants: session.participants.map((p) =>
          p.account_id === updated.account_id ? updated : p,
        ),
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update audio state.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto drift-scroll p-6 sm:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
          <div>
            <div className="flex items-center gap-2 text-slate-900 dark:text-zinc-100">
              <Volume2 className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" aria-hidden="true" />
              <h2 className="text-xl font-semibold tracking-tight">{channel.name}</h2>
            </div>
            <p className="mt-1 text-sm text-slate-500 dark:text-zinc-400 tabular-nums">
              {session
                ? `${session.participant_count} of ${session.max_participants} connected · ${session.media_mode.toUpperCase()} · ${session.region}`
                : "No one is currently in this voice room."}
            </p>
          </div>

          {me ? (
            <button
              type="button"
              onClick={handleLeave}
              disabled={busy || offline}
              className="min-h-[40px] rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-4 text-sm font-medium text-white inline-flex items-center gap-2 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
            >
              <PhoneOff className="w-4 h-4" aria-hidden="true" />
              Leave room
            </button>
          ) : (
            <button
              type="button"
              onClick={handleJoin}
              disabled={busy || offline || !channel.can_connect}
              className="min-h-[40px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 text-sm font-medium text-white inline-flex items-center gap-2 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <Headphones className="w-4 h-4" aria-hidden="true" />
              {channel.can_connect ? "Join voice" : "No access"}
            </button>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        {me && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void toggleState({ self_muted: !me.self_muted })}
              disabled={busy || offline}
              aria-pressed={me.self_muted}
              className={`min-h-[40px] rounded-lg border px-3.5 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                me.self_muted
                  ? "border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200"
                  : "border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800"
              }`}
            >
              {me.self_muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              {me.self_muted ? "Muted" : "Mute"}
            </button>

            <button
              type="button"
              onClick={() => void toggleState({ self_deafened: !me.self_deafened })}
              disabled={busy || offline}
              aria-pressed={me.self_deafened}
              className={`min-h-[40px] rounded-lg border px-3.5 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                me.self_deafened
                  ? "border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200"
                  : "border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800"
              }`}
            >
              {me.self_deafened ? <HeadphoneOff className="w-4 h-4" /> : <Headphones className="w-4 h-4" />}
              {me.self_deafened ? "Deafened" : "Deafen"}
            </button>

            <button
              type="button"
              onClick={() => void toggleState({ video_enabled: !me.video_enabled })}
              disabled={busy || offline}
              aria-pressed={me.video_enabled}
              className={`min-h-[40px] rounded-lg border px-3.5 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                me.video_enabled
                  ? "border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                  : "border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800"
              }`}
            >
              {me.video_enabled ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
              {me.video_enabled ? "Camera on" : "Camera off"}
            </button>

            <button
              type="button"
              onClick={() => void toggleState({ screen_sharing: !me.screen_sharing })}
              disabled={busy || offline}
              aria-pressed={me.screen_sharing}
              className={`min-h-[40px] rounded-lg border px-3.5 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                me.screen_sharing
                  ? "border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                  : "border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800"
              }`}
            >
              <MonitorUp className="w-4 h-4" />
              {me.screen_sharing ? "Sharing screen" : "Share screen"}
            </button>
          </div>
        )}

        <section aria-label="Connected participants">
          <h3 className="text-sm font-semibold text-slate-700 dark:text-zinc-300 mb-3">
            Participants
          </h3>
          {!session || session.participants.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-10 text-center">
              <p className="text-sm text-slate-500 dark:text-zinc-400">
                Join this channel to start a coordinated voice session.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {session.participants.map((p) => {
                const stateParts: string[] = [];
                if (p.server_muted) stateParts.push("muted by moderator");
                else if (p.self_muted) stateParts.push("muted");
                if (p.server_deafened || p.self_deafened) stateParts.push("deafened");
                if (p.video_enabled) stateParts.push("camera on");
                if (p.screen_sharing) stateParts.push("sharing screen");
                if (stateParts.length === 0) stateParts.push("listening");

                const initials = p.display_name
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((s) => s[0] ?? "")
                  .join("")
                  .toUpperCase();

                return (
                  <div
                    key={p.account_id}
                    className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 flex items-center gap-3"
                  >
                    <div className="w-10 h-10 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-display font-semibold text-sm flex items-center justify-center shrink-0">
                      {initials || "U"}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                        {p.display_name}
                        {p.account_id === currentAccountId ? " (you)" : ""}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                        {stateParts.join(" · ")}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <p className="text-xs text-slate-500 dark:text-zinc-500">
          Voice room presence and state update in real time across connected participants via the DRIFT signaling gateway.
        </p>
      </div>
    </div>
  );
}
