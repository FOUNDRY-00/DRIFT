import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, Laptop, LogOut, MailCheck, Monitor, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { ApiError, driftApi } from "../api";
import type {
  AccountView,
  MfaEnrollmentView,
  MfaStatusView,
  PresenceState,
  PresenceView,
  PrivacySettingsView,
  SessionDeviceView,
  ThemePreference,
  UserPreferencesView,
  UserProfileView,
} from "../types";

interface SettingsViewProps {
  account: AccountView;
  profile: UserProfileView | null;
  preferences: UserPreferencesView;
  privacy: PrivacySettingsView | null;
  presence: PresenceView | null;
  offline: boolean;
  onAccountUpdated: (account: AccountView) => void;
  onProfileSaved: (profile: UserProfileView) => void;
  onPreferencesSaved: (prefs: UserPreferencesView) => void;
  onPrivacySaved: (privacy: PrivacySettingsView) => void;
  onPresenceSaved: (presence: PresenceView) => void;
  onSignOut: () => Promise<void>;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function DeviceIcon({ label }: { label: string }) {
  const lower = label.toLowerCase();
  if (lower.includes("ios") || lower.includes("android") || lower.includes("phone")) {
    return <Smartphone className="w-4 h-4 text-slate-500 dark:text-zinc-400 shrink-0" aria-hidden="true" />;
  }
  if (lower.includes("mac") || lower.includes("windows") || lower.includes("linux") || lower.includes("laptop")) {
    return <Laptop className="w-4 h-4 text-slate-500 dark:text-zinc-400 shrink-0" aria-hidden="true" />;
  }
  return <Monitor className="w-4 h-4 text-slate-500 dark:text-zinc-400 shrink-0" aria-hidden="true" />;
}

export function SettingsView({
  account,
  profile,
  preferences,
  privacy,
  presence,
  offline,
  onAccountUpdated,
  onProfileSaved,
  onPreferencesSaved,
  onPrivacySaved,
  onPresenceSaved,
  onSignOut,
}: SettingsViewProps) {
  const [username, setUsername] = useState(profile?.username ?? "");
  const [displayName, setDisplayName] = useState(profile?.display_name ?? "");
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatar_url ?? "");

  const [presenceState, setPresenceState] = useState<PresenceState>(
    presence?.state && presence.state !== "offline" ? presence.state : "online",
  );
  const [activity, setActivity] = useState(presence?.activity ?? "");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const [mfaStatus, setMfaStatus] = useState<MfaStatusView | null>(null);
  const [mfaEnrollment, setMfaEnrollment] = useState<MfaEnrollmentView | null>(null);
  const [mfaConfirmCode, setMfaConfirmCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [disableMfaPassword, setDisableMfaPassword] = useState("");
  const [disableMfaCode, setDisableMfaCode] = useState("");
  const [recoveryKeyPassword, setRecoveryKeyPassword] = useState("");
  const [revealedRecoveryKey, setRevealedRecoveryKey] = useState<string | null>(null);
  const [emailVerifyCode, setEmailVerifyCode] = useState("");
  const [emailVerifyIssued, setEmailVerifyIssued] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [sessions, setSessions] = useState<SessionDeviceView[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUsername(profile?.username ?? "");
    setDisplayName(profile?.display_name ?? "");
    setBio(profile?.bio ?? "");
    setAvatarUrl(profile?.avatar_url ?? "");
  }, [profile]);

  async function loadSessions() {
    setSessionsLoading(true);
    try {
      const [list, mfa] = await Promise.all([
        driftApi.listSessions(),
        driftApi.getMfaStatus(),
      ]);
      setSessions(list);
      setMfaStatus(mfa);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load account security details.");
    } finally {
      setSessionsLoading(false);
    }
  }

  useEffect(() => {
    void loadSessions();
  }, []);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const updated = await driftApi.updateProfile({
        username: username.trim().toLowerCase(),
        display_name: displayName.trim(),
        bio: bio.trim(),
        avatar_url: avatarUrl.trim() || null,
      });
      onProfileSaved(updated);
      setMessage("Profile saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update profile.");
    }
  }

  async function updatePrefs(patch: Partial<UserPreferencesView>) {
    setError(null);
    setMessage(null);
    try {
      const next = await driftApi.updatePreferences({ ...preferences, ...patch });
      onPreferencesSaved(next);
      setMessage("Appearance preferences updated.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update preferences.");
    }
  }

  async function updatePrivacyField(patch: Partial<PrivacySettingsView>) {
    if (!privacy) return;
    setError(null);
    setMessage(null);
    try {
      const next = await driftApi.updatePrivacy({ ...privacy, ...patch });
      onPrivacySaved(next);
      setMessage("Privacy settings updated.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update privacy settings.");
    }
  }

  async function savePresence(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const next = await driftApi.setPresence(presenceState, activity.trim() || null);
      onPresenceSaved(next);
      setMessage("Presence updated.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update presence.");
    }
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await driftApi.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setMessage("Passphrase updated. Other devices have been signed out.");
      await loadSessions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update passphrase.");
    }
  }

  async function revokeOne(sessionId: string) {
    setError(null);
    setMessage(null);
    try {
      await driftApi.revokeSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setMessage("Device signed out.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not revoke device.");
    }
  }

  async function revokeOthers() {
    setError(null);
    setMessage(null);
    try {
      const res = await driftApi.revokeOtherSessions();
      await loadSessions();
      setMessage(
        res.revoked_count === 0
          ? "No other active devices to sign out."
          : `Signed out ${res.revoked_count} other ${res.revoked_count === 1 ? "device" : "devices"}.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not revoke other devices.");
    }
  }

  async function copyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  }

  async function startMfaEnrollment() {
    setError(null);
    setMessage(null);
    try {
      const enrolled = await driftApi.enrollMfa();
      setMfaEnrollment(enrolled);
      setMfaConfirmCode("");
      setBackupCodes(null);
      const mfa = await driftApi.getMfaStatus();
      setMfaStatus(mfa);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not start 2FA setup.");
    }
  }

  async function confirmMfaEnrollment(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await driftApi.enableMfa(mfaConfirmCode.trim());
      setBackupCodes(res.recovery_codes);
      setMfaEnrollment(null);
      setMfaConfirmCode("");
      const [mfa, me] = await Promise.all([driftApi.getMfaStatus(), driftApi.me()]);
      setMfaStatus(mfa);
      onAccountUpdated(me);
      setMessage("Two-factor authentication is now enabled. Store your backup codes somewhere safe.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not verify authenticator code.");
    }
  }

  async function handleDisableMfa(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await driftApi.disableMfa(disableMfaPassword, disableMfaCode.trim());
      setDisableMfaPassword("");
      setDisableMfaCode("");
      setBackupCodes(null);
      const [mfa, me] = await Promise.all([driftApi.getMfaStatus(), driftApi.me()]);
      setMfaStatus(mfa);
      onAccountUpdated(me);
      setMessage("Two-factor authentication has been turned off.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not disable two-factor authentication.");
    }
  }

  async function handleGenerateRecoveryKey(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await driftApi.generateRecoveryKey(recoveryKeyPassword);
      setRecoveryKeyPassword("");
      setRevealedRecoveryKey(res.recovery_key);
      const mfa = await driftApi.getMfaStatus();
      setMfaStatus(mfa);
      setMessage("New offline recovery key generated. Save it now—it will not be shown again.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not generate recovery key.");
    }
  }

  async function handleRequestEmailVerification() {
    setError(null);
    setMessage(null);
    try {
      const res = await driftApi.requestEmailVerification();
      setEmailVerifyIssued(true);
      if (res.verification_code) {
        setEmailVerifyCode(res.verification_code);
        setMessage("Verification code issued. Confirm below to verify your email address.");
      } else {
        setMessage("Verification instructions sent.");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not request verification.");
    }
  }

  async function handleConfirmEmailVerification(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const updated = await driftApi.verifyEmail(emailVerifyCode.trim());
      onAccountUpdated(updated);
      setEmailVerifyCode("");
      setEmailVerifyIssued(false);
      setMessage("Email address verified.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not verify email address.");
    }
  }

  const otherSessionCount = sessions.filter((s) => !s.is_current).length;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto drift-scroll p-4 sm:p-6">
      <div className="max-w-3xl mx-auto space-y-6 pb-10">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-zinc-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
              Account &amp; settings
            </h2>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
              Manage your profile, appearance, privacy, and active devices.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 text-sm font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 inline-flex items-center gap-2 whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            Sign out
          </button>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}
        {message && (
          <div role="status" className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
            {message}
          </div>
        )}

        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Active devices &amp; sessions
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Every signed-in browser or app with live access to your account.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void revokeOthers()}
              disabled={otherSessionCount === 0 || offline}
              className="min-h-[36px] rounded-lg border border-rose-300 dark:border-rose-900/70 px-3 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-40 whitespace-nowrap"
            >
              Sign out other devices
            </button>
          </div>

          {sessionsLoading ? (
            <p className="text-sm text-slate-500 dark:text-zinc-400">Loading active devices...</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {sessions.map((s) => (
                <div key={s.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="mt-0.5">
                      <DeviceIcon label={s.device_label} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-zinc-100 truncate">
                        {s.device_label}
                        {s.is_current && (
                          <span className="ml-2 text-xs font-normal text-emerald-700 dark:text-emerald-400">
                            This device
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                        Last active {formatDateTime(s.last_seen_at)} · Signed in {formatDateTime(s.created_at)}
                      </p>
                    </div>
                  </div>
                  {!s.is_current && (
                    <button
                      type="button"
                      onClick={() => void revokeOne(s.id)}
                      disabled={offline}
                      aria-label={`Sign out ${s.device_label}`}
                      className="min-h-[36px] rounded-lg border border-slate-300 dark:border-zinc-700 px-2.5 text-xs text-slate-700 dark:text-zinc-200 hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-300 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Two-factor authentication &amp; account recovery
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Require a 6-digit authenticator code at sign-in and keep an offline recovery key.
                </p>
              </div>
            </div>
            <span className="text-xs font-medium text-slate-600 dark:text-zinc-300 tabular-nums">
              {mfaStatus?.enabled
                ? `2FA enabled · ${mfaStatus.recovery_codes_remaining} backup codes left`
                : "2FA not enabled"}
            </span>
          </div>

          {/* Email verification */}
          <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <MailCheck className="w-4 h-4 text-slate-500 dark:text-zinc-400 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-800 dark:text-zinc-200 truncate">
                  {account.email}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  {account.email_verified ? "Email verified" : "Email not verified yet"}
                </p>
              </div>
            </div>
            {!account.email_verified && !emailVerifyIssued && (
              <button
                type="button"
                disabled={offline}
                onClick={() => void handleRequestEmailVerification()}
                className="min-h-[34px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 whitespace-nowrap"
              >
                Verify email
              </button>
            )}
          </div>

          {!account.email_verified && emailVerifyIssued && (
            <form onSubmit={handleConfirmEmailVerification} className="flex flex-wrap gap-2">
              <input
                type="text"
                required
                value={emailVerifyCode}
                onChange={(e) => setEmailVerifyCode(e.target.value)}
                placeholder="Paste verification code"
                className="flex-1 min-w-[200px] min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={offline}
                className="min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-3.5 text-xs font-medium whitespace-nowrap"
              >
                Confirm email
              </button>
            </form>
          )}

          {/* TOTP Setup / Disable */}
          {!mfaStatus?.enabled ? (
            <div className="space-y-3">
              {!mfaEnrollment ? (
                <button
                  type="button"
                  disabled={offline}
                  onClick={() => void startMfaEnrollment()}
                  className="min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3.5 text-xs font-medium text-white whitespace-nowrap"
                >
                  Set up authenticator app
                </button>
              ) : (
                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                  <p className="text-xs text-slate-600 dark:text-zinc-300">
                    Add this secret key to your authenticator app, then enter the generated 6-digit code to activate.
                  </p>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-100 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 px-3 py-2">
                    <code className="text-xs font-mono text-slate-900 dark:text-zinc-100 break-all select-all">
                      {mfaEnrollment.secret_base32}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText("mfa-secret", mfaEnrollment.secret_base32)}
                      className="p-1.5 rounded text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-100 shrink-0"
                      aria-label="Copy authenticator secret"
                    >
                      {copiedId === "mfa-secret" ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <form onSubmit={confirmMfaEnrollment} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      value={mfaConfirmCode}
                      onChange={(e) => setMfaConfirmCode(e.target.value)}
                      placeholder="6-digit code"
                      className="w-40 min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono tabular-nums"
                    />
                    <button
                      type="submit"
                      disabled={offline}
                      className="min-h-[38px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-3.5 text-xs font-medium whitespace-nowrap"
                    >
                      Verify &amp; enable 2FA
                    </button>
                  </form>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleDisableMfa} className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
              <input
                type="password"
                required
                value={disableMfaPassword}
                onChange={(e) => setDisableMfaPassword(e.target.value)}
                placeholder="Current passphrase"
                className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
              />
              <input
                type="text"
                required
                value={disableMfaCode}
                onChange={(e) => setDisableMfaCode(e.target.value)}
                placeholder="6-digit or backup code"
                className="min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={offline}
                className="min-h-[38px] rounded-lg border border-rose-300 dark:border-rose-900/70 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 px-3 text-xs font-medium whitespace-nowrap"
              >
                Disable 2FA
              </button>
            </form>
          )}

          {backupCodes && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  One-time backup codes (shown once)
                </p>
                <button
                  type="button"
                  onClick={() => void copyText("backup-codes", backupCodes.join("\n"))}
                  className="text-xs font-medium text-amber-800 dark:text-amber-300 inline-flex items-center gap-1"
                >
                  {copiedId === "backup-codes" ? (
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  Copy all
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {backupCodes.map((c) => (
                  <code
                    key={c}
                    className="rounded border border-amber-200/80 dark:border-amber-900/50 bg-white dark:bg-zinc-950 px-2 py-1 text-xs font-mono tabular-nums text-center select-all"
                  >
                    {c}
                  </code>
                ))}
              </div>
            </div>
          )}

          {/* Offline Recovery Key */}
          <div className="border-t border-slate-100 dark:border-zinc-800/80 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" aria-hidden="true" />
                <span className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                  Offline recovery key
                </span>
              </div>
              <span className="text-xs text-slate-500 dark:text-zinc-400 font-mono">
                {mfaStatus?.recovery_key_configured && mfaStatus.recovery_key_prefix
                  ? `Active (${mfaStatus.recovery_key_prefix}...)`
                  : "Not generated"}
              </span>
            </div>

            {revealedRecoveryKey && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2">
                <code className="text-xs font-mono text-emerald-900 dark:text-emerald-200 break-all select-all">
                  {revealedRecoveryKey}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText("recovery-key", revealedRecoveryKey)}
                  className="p-1.5 text-emerald-700 dark:text-emerald-300 shrink-0"
                  aria-label="Copy offline recovery key"
                >
                  {copiedId === "recovery-key" ? (
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            )}

            <form onSubmit={handleGenerateRecoveryKey} className="flex flex-wrap gap-2">
              <input
                type="password"
                required
                value={recoveryKeyPassword}
                onChange={(e) => setRecoveryKeyPassword(e.target.value)}
                placeholder="Confirm current passphrase to issue key"
                className="flex-1 min-w-[200px] min-h-[38px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs"
              />
              <button
                type="submit"
                disabled={offline}
                className="min-h-[38px] rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3.5 text-xs font-medium whitespace-nowrap"
              >
                {mfaStatus?.recovery_key_configured ? "Rotate recovery key" : "Generate recovery key"}
              </button>
            </form>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            Appearance &amp; accessibility
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(["system", "light", "dark"] as ThemePreference[]).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => void updatePrefs({ theme: opt })}
                disabled={offline}
                aria-pressed={preferences.theme === opt}
                className={`min-h-[40px] rounded-lg border px-3 text-sm font-medium capitalize transition-colors ${
                  preferences.theme === opt
                    ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200"
                    : "border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800"
                }`}
              >
                {opt} theme
              </button>
            ))}
          </div>

          <div className="divide-y divide-slate-100 dark:divide-zinc-800/80 pt-1">
            <div className="py-3 flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-800 dark:text-zinc-200">Compact messages</p>
                <p className="text-xs text-slate-500 dark:text-zinc-400">Hide avatars and tighten line spacing in channels.</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={preferences.compact_mode}
                disabled={offline}
                onClick={() => void updatePrefs({ compact_mode: !preferences.compact_mode })}
                className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${
                  preferences.compact_mode ? "bg-indigo-600" : "bg-slate-300 dark:bg-zinc-700"
                }`}
              >
                <span className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${preferences.compact_mode ? "translate-x-6" : "translate-x-1"}`} />
              </button>
            </div>

            <div className="py-3 flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-800 dark:text-zinc-200">Reduce motion</p>
                <p className="text-xs text-slate-500 dark:text-zinc-400">Minimize animations and transitions across the interface.</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={preferences.reduce_motion}
                disabled={offline}
                onClick={() => void updatePrefs({ reduce_motion: !preferences.reduce_motion })}
                className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${
                  preferences.reduce_motion ? "bg-indigo-600" : "bg-slate-300 dark:bg-zinc-700"
                }`}
              >
                <span className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${preferences.reduce_motion ? "translate-x-6" : "translate-x-1"}`} />
              </button>
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 mb-4">
            Profile
          </h3>
          <form onSubmit={saveProfile} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">Username</label>
                <input
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">Display name</label>
                <input
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">Bio</label>
              <textarea
                rows={2}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">Avatar URL (optional HTTPS)</label>
              <input
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                placeholder="https://example.com/avatar.png"
                className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={offline}
              className="min-h-[40px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 text-sm font-medium text-white"
            >
              Save profile
            </button>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 mb-4">
            Presence status
          </h3>
          <form onSubmit={savePresence} className="flex flex-wrap gap-2">
            <select
              value={presenceState}
              onChange={(e) => setPresenceState(e.target.value as PresenceState)}
              className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
            >
              <option value="online">Online</option>
              <option value="idle">Idle</option>
              <option value="dnd">Do not disturb</option>
            </select>
            <input
              placeholder="Activity note (optional)"
              value={activity}
              onChange={(e) => setActivity(e.target.value)}
              className="flex-1 min-w-[180px] min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
            />
            <button
              type="submit"
              disabled={offline}
              className="min-h-[40px] rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-4 text-sm font-medium"
            >
              Update status
            </button>
          </form>
        </section>

        {privacy && (
          <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Privacy
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">Profile visibility</label>
                <select
                  value={privacy.profile_visibility}
                  disabled={offline}
                  onChange={(e) =>
                    void updatePrivacyField({
                      profile_visibility: e.target.value as PrivacySettingsView["profile_visibility"],
                    })
                  }
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
                >
                  <option value="public">Public</option>
                  <option value="friends">Friends only</option>
                  <option value="private">Private</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">Contact requests</label>
                <select
                  value={privacy.contact_request_policy}
                  disabled={offline}
                  onChange={(e) =>
                    void updatePrivacyField({
                      contact_request_policy: e.target.value as PrivacySettingsView["contact_request_policy"],
                    })
                  }
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
                >
                  <option value="everyone">Everyone</option>
                  <option value="none">No one</option>
                </select>
              </div>
            </div>
          </section>
        )}

        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 mb-4">
            Change passphrase
          </h3>
          <form onSubmit={savePassword} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="password"
              required
              placeholder="Current passphrase"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
            />
            <input
              type="password"
              required
              placeholder="New passphrase (15+ chars)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
            />
            <button
              type="submit"
              disabled={offline}
              className="min-h-[40px] rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-4 text-sm font-medium"
            >
              Update passphrase
            </button>
          </form>
        </section>

        <p className="text-xs text-slate-500 dark:text-zinc-500">
          DRIFT Web Client · Native desktop (Tauri), Android, and iOS clients are documented targets sharing this same HTTP and realtime protocol.
        </p>
      </div>
    </div>
  );
}
