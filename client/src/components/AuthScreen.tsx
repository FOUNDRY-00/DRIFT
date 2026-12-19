import { useState, type FormEvent } from "react";
import { ArrowRight, KeyRound, Lock, ShieldCheck } from "lucide-react";
import { ApiError, driftApi } from "../api";
import type { AuthSessionView } from "../types";

interface AuthScreenProps {
  onAuthenticated: (session: AuthSessionView) => void;
  offline: boolean;
}

export function AuthScreen({ onAuthenticated, offline }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register" | "recover">("login");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [deviceLabel, setDeviceLabel] = useState("");

  const [mfaChallenge, setMfaChallenge] = useState(false);
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [mfaCode, setMfaCode] = useState("");

  const [recoverySecret, setRecoverySecret] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function switchMode(nextMode: "login" | "register" | "recover") {
    setMode(nextMode);
    setError(null);
    setNotice(null);
    setMfaChallenge(false);
    setMfaCode("");
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (
      (mode === "register" || mode === "recover") &&
      new TextEncoder().encode(password).length < 15
    ) {
      setError("Use a passphrase of at least 15 characters to protect your account.");
      return;
    }

    setBusy(true);
    try {
      if (mode === "recover") {
        await driftApi.recoverAccount({
          email: email.trim(),
          recovery_secret: recoverySecret.trim(),
          new_password: password,
        });
        setPassword("");
        setRecoverySecret("");
        setMode("login");
        setMfaChallenge(false);
        setNotice("Passphrase updated. All prior sessions were signed out. Sign in with your new passphrase.");
        return;
      }

      const label = deviceLabel.trim() || undefined;
      const session =
        mode === "login"
          ? await driftApi.login({
              email: email.trim(),
              password,
              device_label: label,
              ...(mfaChallenge && !useRecoveryCode && mfaCode.trim()
                ? { totp_code: mfaCode.trim() }
                : {}),
              ...(mfaChallenge && useRecoveryCode && mfaCode.trim()
                ? { recovery_code: mfaCode.trim() }
                : {}),
            })
          : await driftApi.register({
              email: email.trim(),
              display_name: displayName.trim(),
              password,
              device_label: label,
            });
      onAuthenticated(session);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "mfa_required") {
          setMfaChallenge(true);
          setError(null);
          setNotice("Enter the 6-digit code from your authenticator app to finish signing in.");
        } else {
          setError(err.message);
        }
      } else {
        setError("Unable to reach the server. Check your connection and try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-zinc-100 flex flex-col">
      {offline && (
        <div
          role="status"
          className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900/60 px-4 py-2 text-xs text-amber-800 dark:text-amber-200 text-center"
        >
          You are offline. Reconnect to sign in or create an account.
        </div>
      )}

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-[440px]">
          <div className="mb-8 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-display font-bold text-lg tracking-tight shrink-0">
              D
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
                DRIFT
              </h1>
              <p className="text-sm text-slate-500 dark:text-zinc-400">
                Independent team communication &amp; workspaces
              </p>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 sm:p-7 shadow-sm">
            <div className="flex gap-1 border-b border-slate-200 dark:border-zinc-800 mb-6 overflow-x-auto">
              <button
                type="button"
                onClick={() => switchMode("login")}
                className={`min-h-[40px] px-3 pb-2.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-t ${
                  mode === "login"
                    ? "border-indigo-600 text-indigo-600 dark:text-indigo-400"
                    : "border-transparent text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => switchMode("register")}
                className={`min-h-[40px] px-3 pb-2.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-t ${
                  mode === "register"
                    ? "border-indigo-600 text-indigo-600 dark:text-indigo-400"
                    : "border-transparent text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                }`}
              >
                Create account
              </button>
              <button
                type="button"
                onClick={() => switchMode("recover")}
                className={`min-h-[40px] px-3 pb-2.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-t ${
                  mode === "recover"
                    ? "border-indigo-600 text-indigo-600 dark:text-indigo-400"
                    : "border-transparent text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                }`}
              >
                Recover access
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === "register" && (
                <div>
                  <label
                    htmlFor="drift-display-name"
                    className="block text-sm font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                  >
                    Display name
                  </label>
                  <input
                    id="drift-display-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={64}
                    autoComplete="name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Morgan"
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="drift-email"
                  className="block text-sm font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  Email address
                </label>
                <input
                  id="drift-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@organization.com"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                />
              </div>

              {mode === "recover" && (
                <div>
                  <label
                    htmlFor="drift-recovery-secret"
                    className="block text-sm font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                  >
                    Recovery key or MFA backup code
                  </label>
                  <input
                    id="drift-recovery-secret"
                    type="text"
                    required
                    value={recoverySecret}
                    onChange={(e) => setRecoverySecret(e.target.value)}
                    placeholder="drift_rk_... or A1B2C-D3E4F"
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="drift-password"
                  className="block text-sm font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  {mode === "recover"
                    ? "New passphrase (15+ characters)"
                    : mode === "register"
                      ? "Passphrase (15+ characters)"
                      : "Passphrase"}
                </label>
                <input
                  id="drift-password"
                  type="password"
                  required
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === "login" ? "Enter your passphrase" : "At least 15 characters"
                  }
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                />
              </div>

              {mode === "login" && mfaChallenge && (
                <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="drift-mfa-code"
                      className="text-xs font-semibold text-slate-800 dark:text-zinc-200"
                    >
                      {useRecoveryCode ? "Backup recovery code" : "Authenticator code"}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setUseRecoveryCode((v) => !v);
                        setMfaCode("");
                      }}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                    >
                      {useRecoveryCode ? "Use 6-digit code" : "Use backup code"}
                    </button>
                  </div>
                  <input
                    id="drift-mfa-code"
                    type="text"
                    required
                    inputMode={useRecoveryCode ? "text" : "numeric"}
                    autoComplete="one-time-code"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder={useRecoveryCode ? "A1B2C-D3E4F" : "123456"}
                    className="w-full min-h-[40px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono tabular-nums text-slate-900 dark:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  />
                </div>
              )}

              {mode !== "recover" && (
                <div>
                  <label
                    htmlFor="drift-device-label"
                    className="block text-sm font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                  >
                    Device name <span className="font-normal text-slate-400 dark:text-zinc-500">(optional)</span>
                  </label>
                  <input
                    id="drift-device-label"
                    type="text"
                    maxLength={64}
                    value={deviceLabel}
                    onChange={(e) => setDeviceLabel(e.target.value)}
                    placeholder="Work laptop browser"
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  />
                </div>
              )}

              {notice && (
                <div
                  role="status"
                  className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-2.5 text-sm text-indigo-800 dark:text-indigo-200"
                >
                  {notice}
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3 py-2.5 text-sm text-rose-700 dark:text-rose-200"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy || offline}
                className="w-full min-h-[42px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium px-4 flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-900"
              >
                <span>
                  {busy
                    ? mode === "login"
                      ? "Signing in..."
                      : mode === "register"
                        ? "Creating account..."
                        : "Recovering account..."
                    : mode === "login"
                      ? mfaChallenge
                        ? "Verify and sign in"
                        : "Sign in to DRIFT"
                      : mode === "register"
                        ? "Create account"
                        : "Reset passphrase"}
                </span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-slate-200 dark:border-zinc-800 space-y-2 text-xs text-slate-500 dark:text-zinc-400">
              <div className="flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 shrink-0" aria-hidden="true" />
                <span>Your sign-in stays strictly in memory for this browser tab.</span>
              </div>
              <div className="flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 shrink-0" aria-hidden="true" />
                <span>Protect your account with TOTP 2FA and an offline recovery key.</span>
              </div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 shrink-0" aria-hidden="true" />
                <span>Real-time updates connect securely over the DRIFT gateway.</span>
              </div>
            </div>
          </section>

          <p className="mt-6 text-center text-xs text-slate-500 dark:text-zinc-500">
            Desktop, Android, and iOS clients are planned to share this same DRIFT API.
          </p>
        </div>
      </main>
    </div>
  );
}
