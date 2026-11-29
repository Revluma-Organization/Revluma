import { useCallback, useEffect, useState, type FC, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, KeyRound, Loader2, LogOut, Mail, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { broadcastLogout, clearAuthStorage } from "@/lib/auth/session";
import { FORGOT_PASSWORD_PATH, LOGIN_PATH } from "@/lib/auth/constants";
import { SECURITY_ERROR, authMethodLabel, errorCodeOf, formatAbsolute, type DeviceType } from "@/lib/sessionSecurity";
import { brandSurface, panelClass } from "@/components/billing/BillingPageHeader";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * "This wasn't me": the page behind the link in a new sign-in email.
 *
 * Works signed out. The single-use token arrives in the URL fragment (never
 * sent to any server, so it stays out of logs and Referer headers), is moved
 * to this tab's sessionStorage and stripped from the address bar at once.
 * Opening the page only describes the sign-in (mail scanners open links);
 * nothing changes until the account holder presses the button. Securing the
 * account signs out every device, never signs anyone in, locks or deletes.
 */

const TOKEN_KEY = "revluma_secure_account_token";

interface SignInSummary {
  device: string;
  deviceType: DeviceType;
  location: string | null;
  ipAddress: string | null;
  authMethod: string;
  at: string;
  stillSignedIn: boolean;
}

type PageState =
  | { status: "checking" }
  | { status: "ready"; email: string; signIn: SignInSummary | null }
  | { status: "securing"; email: string; signIn: SignInSummary | null }
  | { status: "secured"; email: string; revokedSessions: number; resetUrl: string }
  | { status: "confirmed" }
  | { status: "failed"; kind: "invalid" | "used" | "expired" | "missing" | "error"; message?: string };

/** Read the token once: from the fragment (then strip it), else this tab's storage. */
function takeTokenFromLocation(): string | null {
  try {
    const hash = window.location.hash.replace(/^#/, "");
    const fromHash = new URLSearchParams(hash).get("token");
    if (fromHash) {
      sessionStorage.setItem(TOKEN_KEY, fromHash);
      window.history.replaceState(window.history.state, "", window.location.pathname);
      return fromHash;
    }
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function forgetToken() {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

/** Only follow reset links on this site. */
function safeResetUrl(candidate: unknown): string {
  if (typeof candidate === "string") {
    try {
      const url = new URL(candidate, window.location.origin);
      if (url.origin === window.location.origin) return url.pathname + url.search;
    } catch {
      // fall through
    }
  }
  return FORGOT_PASSWORD_PATH;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center bg-workspace px-4 py-10 text-ink sm:py-16">
      <div className="w-full max-w-[480px]">
        <a href="/" className={cn(ui.focusRing, "mb-6 inline-flex items-center gap-2 rounded-md")} aria-label="Revluma home">
          <span className={cn(brandSurface, "flex h-8 w-8 items-center justify-center rounded-lg text-[15px] font-bold text-white")} aria-hidden="true">R</span>
          <span className="font-display text-[17px] font-semibold tracking-[-0.02em] text-ink">Revluma</span>
        </a>
        {children}
        <p className="mt-6 px-1 text-[12px] leading-5 text-ink-muted">
          Revluma will never ask for your password, a 2-step code or payment details by email. When in doubt, type
          revluma.vercel.app into your browser yourself instead of following a link.
        </p>
      </div>
    </main>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 py-2 text-[13px] leading-5">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-words font-medium text-ink">{children}</dd>
    </div>
  );
}

const FAILURES: Record<Extract<PageState, { status: "failed" }>["kind"], { title: string; body: string }> = {
  invalid: { title: "This link isn't valid", body: "It may be incomplete or from an old email. Open the most recent sign-in email from Revluma, or sign in and review your sessions." },
  used: { title: "This link was already used", body: "Your account was already secured with it. If you still have concerns, reset your password." },
  expired: { title: "This link has expired", body: "Security links work for 7 days. Sign in and review your active sessions, or reset your password to sign out every device." },
  missing: { title: "Open the link from your email", body: "This page needs the link from a Revluma sign-in email. If you copied it, make sure you copied all of it." },
  error: { title: "Something went wrong", body: "We couldn't reach Revluma. Check your connection and try again." },
};

export const SecureAccount: FC = () => {
  const [token] = useState<string | null>(() => takeTokenFromLocation());
  const [state, setState] = useState<PageState>(() => (token ? { status: "checking" } : { status: "failed", kind: "missing" }));
  const [inlineError, setInlineError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Secure your account · Revluma";
    // Belt and braces with the server header: never leak this URL onward.
    const meta = document.createElement("meta");
    meta.name = "referrer";
    meta.content = "no-referrer";
    document.head.appendChild(meta);
    return () => { meta.remove(); };
  }, []);

  const inspect = useCallback(async () => {
    if (!token) return;
    setState({ status: "checking" });
    try {
      const res = await api.post<{ data?: { email?: string; signIn?: SignInSummary | null } }>(
        "/auth/security/secure-account/inspect",
        { token },
        { skipAuthRedirect: true },
      );
      setState({ status: "ready", email: res.data?.data?.email ?? "your account", signIn: res.data?.data?.signIn ?? null });
    } catch (error) {
      const code = errorCodeOf(error);
      const kind = code === SECURITY_ERROR.linkUsed ? "used" : code === SECURITY_ERROR.linkExpired ? "expired" : code === SECURITY_ERROR.linkInvalid ? "invalid" : "error";
      if (kind !== "error") forgetToken();
      setState({ status: "failed", kind });
    }
  }, [token]);

  useEffect(() => { void inspect(); }, [inspect]);

  const secure = async () => {
    if (!token || state.status !== "ready") return;
    setState({ status: "securing", email: state.email, signIn: state.signIn });
    try {
      const res = await api.post<{ data?: { email?: string; revokedSessions?: number; resetUrl?: string } }>(
        "/auth/security/secure-account",
        { token },
        { skipAuthRedirect: true },
      );
      forgetToken();
      // This browser was signed out with every other device.
      clearAuthStorage();
      broadcastLogout();
      setState({
        status: "secured",
        email: res.data?.data?.email ?? state.email,
        revokedSessions: Number(res.data?.data?.revokedSessions ?? 0),
        resetUrl: safeResetUrl(res.data?.data?.resetUrl),
      });
    } catch (error) {
      const code = errorCodeOf(error);
      if (code === SECURITY_ERROR.linkUsed || code === SECURITY_ERROR.linkExpired || code === SECURITY_ERROR.linkInvalid) {
        forgetToken();
        setState({ status: "failed", kind: code === SECURITY_ERROR.linkUsed ? "used" : code === SECURITY_ERROR.linkExpired ? "expired" : "invalid" });
      } else {
        setState({ status: "ready", email: state.email, signIn: state.signIn });
        setInlineError("We couldn't secure your account just now. Try again in a moment.");
      }
    }
  };

  if (state.status === "checking") {
    return (
      <Shell>
        <div className={cn(panelClass, "p-6")} aria-busy="true" aria-label="Checking your link">
          <div className="h-5 w-48 animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
          <div className="mt-3 h-3.5 w-full animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
          <div className="mt-2 h-3.5 w-4/5 animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
          <div className="mt-6 h-24 animate-pulse rounded-xl bg-skeleton motion-reduce:animate-none" />
          <p className="sr-only" role="status">Checking your link</p>
        </div>
      </Shell>
    );
  }

  if (state.status === "failed") {
    const copy = FAILURES[state.kind];
    return (
      <Shell>
        <section className={cn(panelClass, "p-6")} aria-labelledby="secure-title">
          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-warning-line bg-warning-soft text-warning">
            <AlertCircle className="h-5 w-5" aria-hidden="true" />
          </span>
          <h1 id="secure-title" className="mt-4 font-display text-[20px] font-semibold tracking-[-0.02em] text-ink">{copy.title}</h1>
          <p className="mt-2 text-[13.5px] leading-6 text-ink-muted">{copy.body}</p>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row">
            {state.kind === "error" ? (
              <button type="button" className={ui.primaryButton} onClick={() => void inspect()}>Try again</button>
            ) : (
              <a href={LOGIN_PATH} className={ui.primaryButton}>Sign in</a>
            )}
            <a href={FORGOT_PASSWORD_PATH} className={ui.secondaryButton}>Reset password</a>
          </div>
        </section>
      </Shell>
    );
  }

  if (state.status === "secured") {
    return (
      <Shell>
        <section className={cn(panelClass, "p-6")} aria-labelledby="secure-title" data-testid="secure-account-done">
          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-success-line bg-success-soft text-success">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <h1 id="secure-title" className="mt-4 font-display text-[20px] font-semibold tracking-[-0.02em] text-ink" tabIndex={-1} ref={(node) => node?.focus()}>
            Your account is secured
          </h1>
          <p className="mt-2 text-[13.5px] leading-6 text-ink-muted" role="status">
            We signed out {state.revokedSessions === 1 ? "1 session" : `${state.revokedSessions} sessions`} on every device, including
            this one, and turned off "remember this device" for 2-step verification.
          </p>
          <div className="mt-5 rounded-xl border border-brand-line bg-brand-soft px-4 py-3.5">
            <p className="flex items-center gap-2 text-[13.5px] font-semibold text-brand-deep">
              <KeyRound className="h-4 w-4" aria-hidden="true" />Next: choose a new password
            </p>
            <p className="mt-1 text-[12.5px] leading-5 text-ink-soft">
              Whoever signed in may know your current password. Reset it now; we'll email a code to {state.email}.
            </p>
          </div>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            <a href={state.resetUrl} className={ui.primaryButton} data-testid="secure-account-reset">Reset my password</a>
            <a href={LOGIN_PATH} className={ui.secondaryButton}>Sign in</a>
          </div>
          <p className="mt-5 text-[12.5px] leading-5 text-ink-muted">
            After you sign in, turn on 2-step verification in Settings › Profile and check Settings › Active sessions.
            If you signed in with Google or Apple, review the security of that account too.
          </p>
        </section>
      </Shell>
    );
  }

  if (state.status === "confirmed") {
    return (
      <Shell>
        <section className={cn(panelClass, "p-6")} aria-labelledby="secure-title">
          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-success-line bg-success-soft text-success">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </span>
          <h1 id="secure-title" className="mt-4 font-display text-[20px] font-semibold tracking-[-0.02em] text-ink">Thanks for confirming</h1>
          <p className="mt-2 text-[13.5px] leading-6 text-ink-muted">
            Nothing was changed. You can review every signed-in device in Settings › Active sessions at any time.
          </p>
          <div className="mt-6">
            <a href="/dashboard/settings/active-sessions" className={ui.primaryButton}>Review active sessions</a>
          </div>
        </section>
      </Shell>
    );
  }

  const { email, signIn } = state;
  const securing = state.status === "securing";

  return (
    <Shell>
      <section className={cn(panelClass, "p-6")} aria-labelledby="secure-title" data-testid="secure-account-review">
        <span className="flex h-10 w-10 items-center justify-center rounded-full border border-warning-line bg-warning-soft text-warning">
          <ShieldAlert className="h-5 w-5" aria-hidden="true" />
        </span>
        <h1 id="secure-title" className="mt-4 font-display text-[20px] font-semibold tracking-[-0.02em] text-ink">Was this you?</h1>
        <p className="mt-2 text-[13.5px] leading-6 text-ink-muted">
          A new device signed in to the Revluma account <span className="font-semibold text-ink">{email}</span>.
        </p>

        {signIn ? (
          <dl className="mt-5 rounded-xl border border-line bg-wash/60 px-4 py-1.5">
            <Row label="Device">{signIn.device}</Row>
            <Row label="Location">{signIn.location ?? "Unavailable"}</Row>
            <Row label="IP address"><span className="font-mono tabular-nums">{signIn.ipAddress ?? "Unavailable"}</span></Row>
            <Row label="When">{formatAbsolute(signIn.at)}</Row>
            <Row label="Signed in with">{authMethodLabel(signIn.authMethod)}</Row>
            <Row label="Status">{signIn.stillSignedIn ? "Still signed in" : "Already signed out"}</Row>
          </dl>
        ) : null}

        <div className="mt-5 space-y-2 text-[12.5px] leading-5 text-ink-soft">
          <p className="font-semibold text-ink">If it wasn't you, securing your account will:</p>
          <ul className="space-y-1.5">
            <li className="flex gap-2"><LogOut className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />Sign out every device straight away, including this one</li>
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />Forget devices remembered for 2-step verification</li>
            <li className="flex gap-2"><Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />Cancel any pending password-reset codes, then help you set a new password</li>
          </ul>
          <p className="text-ink-muted">Your data, workspace and integrations are not touched.</p>
        </div>

        {inlineError ? (
          <p role="alert" className={cn(ui.fieldError, "mt-4")}><AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{inlineError}</p>
        ) : null}

        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            onClick={() => { setInlineError(null); void secure(); }}
            disabled={securing}
            className={cn(ui.primaryButton, "h-10 bg-red-700 text-white hover:bg-red-700 hover:brightness-110")}
            data-testid="secure-account-confirm"
          >
            {securing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldAlert className="h-4 w-4" aria-hidden="true" />}
            {securing ? "Securing your account" : "It wasn't me, secure my account"}
          </button>
          <button
            type="button"
            onClick={() => { forgetToken(); setState({ status: "confirmed" }); }}
            disabled={securing}
            className={cn(ui.secondaryButton, "h-10")}
          >
            Yes, it was me
          </button>
        </div>
      </section>
    </Shell>
  );
};

export default SecureAccount;
