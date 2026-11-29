import { useCallback, useEffect, useId, useMemo, useState, type FC, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  Monitor,
  MonitorSmartphone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Tablet,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { BillingPageHeader, panelClass } from "@/components/billing/BillingPageHeader";
import { apiErrorMessage } from "@/lib/profileSettings";
import {
  SECURITY_ERROR,
  authMethodLabel,
  describeEvent,
  errorCodeOf,
  fetchSecurityActivity,
  fetchSessions,
  formatAbsolute,
  formatRelative,
  isActiveNow,
  maskIp,
  revokeOtherSessions,
  revokeSession,
  versionedName,
  type ActiveSession,
  type DeviceType,
  type EventTone,
  type SecurityEvent,
  type SessionPolicy,
} from "@/lib/sessionSecurity";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Settings > Active sessions.
 *
 * Every device signed in to the account, in words a merchant recognises
 * ("Chrome on Windows · Lagos, Nigeria"), with the means to end any of them
 * at once: the server revokes the session, so the device loses access on its
 * next request rather than when its token expires. Below it, the account's
 * recent security activity (sign-ins, new-device alerts, password and 2-step
 * changes, failed attempts).
 */

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; sessions: ActiveSession[]; policy: SessionPolicy };

type PendingAction =
  | { kind: "one"; session: ActiveSession }
  | { kind: "others"; count: number }
  | null;

const TONE_STYLES: Record<EventTone, { dot: string; icon: string }> = {
  neutral: { dot: "bg-wash border-line-strong", icon: "text-ink-soft" },
  positive: { dot: "bg-success-soft border-success-line", icon: "text-success" },
  warning: { dot: "bg-warning-soft border-warning-line", icon: "text-warning" },
  danger: { dot: "bg-danger-soft border-danger-line", icon: "text-danger" },
};

function DeviceIcon({ type, className }: { type: DeviceType | null | undefined; className?: string }) {
  const Icon = type === "mobile" ? Smartphone : type === "tablet" ? Tablet : type === "desktop" ? Monitor : MonitorSmartphone;
  return <Icon className={className} aria-hidden="true" />;
}

function EventIcon({ type, className }: { type: string; className?: string }) {
  const Icon =
    type === "sign_in" ? LogIn
      : type === "new_device_alert" ? Mail
        : ["password_changed", "password_reset"].includes(type) ? KeyRound
          : ["two_factor_enabled", "account_secured"].includes(type) ? ShieldCheck
            : ["sign_in_failed", "account_locked", "two_factor_failed", "two_factor_disabled", "refresh_token_reuse"].includes(type) ? ShieldAlert
              : LogOut;
  return <Icon className={className} aria-hidden="true" />;
}

/** <time> with the exact moment on hover and for assistive technology. */
function When({ iso, prefix }: { iso: string | null | undefined; prefix?: string }) {
  if (!iso) return <span>Unknown</span>;
  const exact = formatAbsolute(iso);
  return (
    <time dateTime={iso} title={exact} className="tabular-nums">
      {prefix ? `${prefix} ` : ""}{formatRelative(iso)}
    </time>
  );
}

function Meta({ children }: { children: ReactNode }) {
  return <span className="inline-flex min-w-0 items-center">{children}</span>;
}

function MetaLine({ items }: { items: ReactNode[] }) {
  const visible = items.filter(Boolean);
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12.5px] leading-5 text-ink-muted">
      {visible.map((item, index) => (
        <span key={index} className="inline-flex items-center gap-1.5">
          {index > 0 ? <span aria-hidden="true" className="text-ink-ghost">·</span> : null}
          {item}
        </span>
      ))}
    </p>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-3 py-1.5 text-[12.5px] leading-5">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ink-soft">{children}</dd>
    </div>
  );
}

function SessionDetails({ session, id }: { session: ActiveSession; id: string }) {
  return (
    <dl id={id} className="mt-3 rounded-xl border border-line bg-wash/60 px-4 py-2.5" data-testid="session-details">
      <DetailRow label="Browser">{versionedName(session.device.browser, session.device.browserVersion) ?? "Unknown"}</DetailRow>
      <DetailRow label="Operating system">{versionedName(session.device.os, session.device.osVersion) ?? "Unknown"}</DetailRow>
      <DetailRow label="IP address"><span className="font-mono tabular-nums">{session.ipAddress ?? "Unknown"}</span></DetailRow>
      {session.signInIpAddress && session.signInIpAddress !== session.ipAddress ? (
        <DetailRow label="Signed in from IP"><span className="font-mono tabular-nums">{session.signInIpAddress}</span></DetailRow>
      ) : null}
      <DetailRow label="Signed in">{formatAbsolute(session.createdAt)}</DetailRow>
      <DetailRow label="Sign-in method">
        {authMethodLabel(session.authMethod)}{session.mfaVerified ? ", 2-step verified" : ""}
      </DetailRow>
      <DetailRow label="Last active">{formatAbsolute(session.lastActiveAt)}</DetailRow>
      <DetailRow label="Signs out automatically">
        {formatAbsolute(session.idleExpiresAt && session.idleExpiresAt < session.expiresAt ? session.idleExpiresAt : session.expiresAt)}
        {session.idleExpiresAt ? " if not used before then" : ""}
      </DetailRow>
    </dl>
  );
}

function SessionRow({ session, onSignOut, busy }: { session: ActiveSession; onSignOut?: (session: ActiveSession) => void; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const location = session.location.label;
  const activeNow = session.current || isActiveNow(session.lastActiveAt);

  return (
    <li className="px-5 py-4" data-testid={session.current ? "session-current" : "session-row"}>
      <div className="flex items-start gap-3.5">
        <span className={cn(
          "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
          session.current ? "border-brand-line bg-brand-soft text-brand-deep" : "border-line bg-wash text-ink-soft",
        )}>
          <DeviceIcon type={session.device.type} className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[14px] font-semibold text-ink">{session.device.label}</h3>
            {session.current ? <span className={ui.badgeBrand}>This device</span> : null}
            {session.mfaVerified ? (
              <span className={ui.badgeNeutral} title="Signed in with 2-step verification">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />2-step
              </span>
            ) : null}
          </div>
          <MetaLine items={[
            location ? <Meta>{location}</Meta> : <Meta>Location unavailable</Meta>,
            session.ipAddress ? <Meta><span className="font-mono tabular-nums" aria-label={`IP address partly hidden: ${maskIp(session.ipAddress)}`}>{maskIp(session.ipAddress)}</span></Meta> : null,
          ]} />
          <MetaLine items={[
            activeNow
              ? <span className="inline-flex items-center gap-1.5 font-medium text-success"><span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />Active now</span>
              : <span>Last active <When iso={session.lastActiveAt} /></span>,
            <span>Signed in <When iso={session.createdAt} /> with {authMethodLabel(session.authMethod).toLowerCase().replace("email and password", "password")}</span>,
          ]} />
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            aria-controls={detailsId}
            className={cn(ui.focusRing, "mt-1.5 inline-flex min-h-[28px] cursor-pointer items-center gap-1 rounded text-[12.5px] font-semibold text-ink-soft hover:text-ink")}
          >
            {open ? "Hide details" : "Details"}
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
          </button>
          {open ? <SessionDetails session={session} id={detailsId} /> : null}
        </div>
        {onSignOut ? (
          <button
            type="button"
            onClick={() => onSignOut(session)}
            disabled={busy}
            className={cn(ui.secondaryButton, "h-9 hover:border-danger-line hover:bg-danger-soft hover:text-danger")}
            aria-label={`Sign out ${session.device.label}${location ? ` in ${location}` : ""}`}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
            <span className="hidden sm:inline">Sign out</span>
          </button>
        ) : null}
      </div>
    </li>
  );
}

function SessionsSkeleton() {
  return (
    <div className={cn(panelClass, "divide-y divide-line")} aria-busy="true" aria-label="Loading sessions">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-start gap-3.5 px-5 py-4" aria-hidden="true">
          <div className="h-10 w-10 shrink-0 animate-pulse rounded-xl bg-skeleton motion-reduce:animate-none" />
          <div className="flex-1 space-y-2 pt-0.5">
            <div className="h-3.5 w-40 animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
            <div className="h-3 w-64 max-w-full animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
            <div className="h-3 w-52 max-w-full animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
          </div>
        </div>
      ))}
      <p className="sr-only" role="status">Loading your sessions</p>
    </div>
  );
}

function Panel({ title, description, action, children, testId }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; testId?: string }) {
  const headingId = useId();
  return (
    <section className={cn(panelClass, "overflow-hidden")} aria-labelledby={headingId} data-testid={testId}>
      <div className="flex flex-col gap-3 border-b border-line px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id={headingId} className="text-[13.5px] font-semibold text-ink">{title}</h2>
          {description ? <p className="mt-0.5 text-[12.5px] leading-5 text-ink-muted">{description}</p> : null}
        </div>
        {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

function ActivityItem({ event }: { event: SecurityEvent }) {
  const { title, tone } = describeEvent(event);
  const style = TONE_STYLES[tone];
  return (
    <li className="group relative flex gap-3.5 pb-5 last:pb-0" data-testid="security-event">
      <span className="absolute left-[15px] top-8 h-[calc(100%-2rem)] w-px bg-line group-last:hidden" aria-hidden="true" />
      <span className={cn("relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border", style.dot)}>
        <EventIcon type={event.type} className={cn("h-3.5 w-3.5", style.icon)} />
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <p className="text-[13px] font-medium leading-5 text-ink">{title}</p>
        <MetaLine items={[
          <When iso={event.createdAt} />,
          event.device.label ? <Meta>{event.device.label}</Meta> : null,
          event.location ? <Meta>{event.location}</Meta> : null,
          event.ipAddress ? <Meta><span className="font-mono tabular-nums">{maskIp(event.ipAddress)}</span></Meta> : null,
        ]} />
      </div>
    </li>
  );
}

function SecurityActivity({ refreshKey }: { refreshKey: number }) {
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "more">("loading");

  const loadFirst = useCallback(async (signal?: AbortSignal) => {
    setStatus("loading");
    try {
      const page = await fetchSecurityActivity(null, signal);
      setEvents(page.events);
      setCursor(page.nextCursor);
      setStatus("ready");
    } catch {
      if (!signal?.aborted) setStatus("error");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadFirst(controller.signal);
    return () => controller.abort();
  }, [loadFirst, refreshKey]);

  const loadMore = async () => {
    if (!cursor) return;
    setStatus("more");
    try {
      const page = await fetchSecurityActivity(cursor);
      setEvents((previous) => [...previous, ...page.events]);
      setCursor(page.nextCursor);
      setStatus("ready");
    } catch {
      setStatus("ready");
      toast.error("We couldn't load older activity. Try again.");
    }
  };

  return (
    <Panel
      title="Recent security activity"
      description="Sign-ins, sign-outs and changes to how you sign in, newest first."
      testId="security-activity"
    >
      <div className="px-5 py-5">
        {status === "loading" ? (
          <div className="space-y-4" aria-busy="true" aria-label="Loading security activity">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="flex gap-3.5" aria-hidden="true">
                <div className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-skeleton motion-reduce:animate-none" />
                <div className="flex-1 space-y-2 pt-1">
                  <div className="h-3.5 w-56 max-w-full animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
                  <div className="h-3 w-40 animate-pulse rounded bg-skeleton motion-reduce:animate-none" />
                </div>
              </div>
            ))}
          </div>
        ) : status === "error" ? (
          <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-danger">
            <span className="inline-flex items-center gap-1.5"><AlertCircle className="h-4 w-4" aria-hidden="true" />We couldn't load your security activity.</span>
            <button type="button" className={cn(ui.ghostButton, "h-8 px-2.5")} onClick={() => void loadFirst()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Retry
            </button>
          </div>
        ) : events.length === 0 ? (
          <p className="text-[13px] text-ink-muted">No security activity yet. New sign-ins and changes will appear here.</p>
        ) : (
          <>
            <ol className="relative" aria-label="Security activity">
              {events.map((event) => <ActivityItem key={event.id} event={event} />)}
            </ol>
            {cursor ? (
              <div className="mt-5 border-t border-line pt-4">
                <button type="button" className={ui.secondaryButton} onClick={() => void loadMore()} disabled={status === "more"}>
                  {status === "more" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                  Show older activity
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Panel>
  );
}

export const ActiveSessions: FC = () => {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [pending, setPending] = useState<PendingAction>(null);
  const [working, setWorking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [activityKey, setActivityKey] = useState(0);
  const [announcement, setAnnouncement] = useState("");

  const load = useCallback(async ({ quiet = false, signal }: { quiet?: boolean; signal?: AbortSignal } = {}) => {
    if (!quiet) setState({ status: "loading" });
    try {
      const data = await fetchSessions(signal);
      setState({ status: "ready", sessions: data.sessions, policy: data.policy });
    } catch (error) {
      if (signal?.aborted) return;
      setState({ status: "error", message: apiErrorMessage(error, "We couldn't load your sessions. Check your connection and try again.") });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load({ signal: controller.signal });
    return () => controller.abort();
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load({ quiet: state.status === "ready" });
    setActivityKey((key) => key + 1);
    setRefreshing(false);
  };

  const { current, others } = useMemo(() => {
    if (state.status !== "ready") return { current: null as ActiveSession | null, others: [] as ActiveSession[] };
    return {
      current: state.sessions.find((session) => session.current) ?? null,
      others: state.sessions.filter((session) => !session.current),
    };
  }, [state]);

  const confirm = async () => {
    if (!pending) return;
    setWorking(true);
    try {
      if (pending.kind === "one") {
        setBusyId(pending.session.id);
        await revokeSession(pending.session.id);
        const name = pending.session.device.label;
        setState((previous) => previous.status === "ready"
          ? { ...previous, sessions: previous.sessions.filter((session) => session.id !== pending.session.id) }
          : previous);
        toast.success(`Signed out ${name}`, { description: "That device no longer has access to your account." });
        setAnnouncement(`Signed out ${name}.`);
      } else {
        const count = await revokeOtherSessions();
        setState((previous) => previous.status === "ready"
          ? { ...previous, sessions: previous.sessions.filter((session) => session.current) }
          : previous);
        const text = count === 1 ? "Signed out 1 other session" : `Signed out ${count} other sessions`;
        toast.success(count ? text : "No other sessions were signed in", { description: count ? "Only this device is signed in now." : undefined });
        setAnnouncement(count ? `${text}.` : "No other sessions were signed in.");
      }
      setPending(null);
      setActivityKey((key) => key + 1);
    } catch (error) {
      const code = errorCodeOf(error);
      if (code === SECURITY_ERROR.sessionUnknown) {
        toast.error("Refresh the page, then try again.", { description: "We couldn't tell which session is this device." });
      } else if ((error as { status?: number })?.status === 404) {
        // Already gone (signed out elsewhere, or expired): reflect reality.
        toast.message("That session had already ended.");
        setPending(null);
        void load({ quiet: true });
      } else {
        toast.error(apiErrorMessage(error, "We couldn't sign that session out. Try again."));
      }
    } finally {
      setWorking(false);
      setBusyId(null);
    }
  };

  const pendingTitle = pending?.kind === "one"
    ? `Sign out ${pending.session.device.label}?`
    : pending?.kind === "others"
      ? `Sign out ${pending.count === 1 ? "1 other session" : `all ${pending.count} other sessions`}?`
      : "";

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <BillingPageHeader
        title="Active sessions"
        description="Devices signed in to your Revluma account. If you don't recognise one, sign it out and change your password."
        actions={(
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing || state.status === "loading"}
            className={ui.secondaryButton}
            aria-label="Refresh sessions"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        )}
      />

      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>

      {state.status === "loading" ? <SessionsSkeleton /> : null}

      {state.status === "error" ? (
        <div role="alert" className={cn(panelClass, "flex flex-col gap-3 border-danger-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between")}>
          <span className="flex items-start gap-2 text-[13px] font-medium text-danger">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{state.message}
          </span>
          <button type="button" className={ui.secondaryButton} onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Try again
          </button>
        </div>
      ) : null}

      {state.status === "ready" ? (
        <>
          <Panel title="This device" testId="current-session-panel">
            {current ? (
              <ul><SessionRow session={current} /></ul>
            ) : (
              <p className="px-5 py-4 text-[13px] text-ink-muted">
                This browser's session is from before session tracking. Sign out and back in to see it here.
              </p>
            )}
          </Panel>

          <Panel
            title={others.length ? `Other sessions (${others.length})` : "Other sessions"}
            description={others.length ? "Each of these devices can use your account until it is signed out or expires." : undefined}
            testId="other-sessions-panel"
            action={others.length ? (
              <button
                type="button"
                onClick={() => setPending({ kind: "others", count: others.length })}
                className={cn(ui.secondaryButton, "hover:border-danger-line hover:bg-danger-soft hover:text-danger")}
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />Sign out all other sessions
              </button>
            ) : undefined}
          >
            {others.length ? (
              <ul className="divide-y divide-line">
                {others.map((session) => (
                  <SessionRow
                    key={session.id}
                    session={session}
                    busy={busyId === session.id}
                    onSignOut={(target) => setPending({ kind: "one", session: target })}
                  />
                ))}
              </ul>
            ) : (
              <div className="flex items-start gap-3 px-5 py-5" data-testid="no-other-sessions">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-success-line bg-success-soft text-success">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[13.5px] font-semibold text-ink">You're only signed in here</p>
                  <p className="mt-0.5 text-[12.5px] leading-5 text-ink-muted">No other device has access to your account right now.</p>
                </div>
              </div>
            )}
          </Panel>

          <aside className="flex gap-3 rounded-2xl border border-line bg-wash/60 px-5 py-4" aria-label="If you don't recognise a session">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <div className="space-y-1 text-[12.5px] leading-5 text-ink-muted">
              <p className="text-[13px] font-semibold text-ink">Don't recognise a session?</p>
              <p>
                Sign it out, then <Link to="/dashboard/settings/profile" className={ui.textLink}>change your password</Link> and
                turn on 2-step verification. We email you whenever a new device signs in, with a link to secure your account if it wasn't you.
                Locations are approximate and based on the network's IP address.
              </p>
            </div>
          </aside>

          <SecurityActivity refreshKey={activityKey} />

          <p className="px-1 text-[12px] leading-5 text-ink-muted" data-testid="session-policy">
            For your security, a session signs out automatically after {state.policy.idleTimeoutDays} days without use and{" "}
            {state.policy.absoluteLifetimeDays} days after sign-in. Up to {state.policy.maxSessions} devices can be signed in at once;
            signing in on another signs out the one used least recently.
          </p>
        </>
      ) : null}

      <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open && !working) setPending(null); }}>
        <AlertDialogContent className={cn(ui.dialog, "p-6")}>
          <AlertDialogTitle className="text-[16px] font-semibold tracking-[-0.01em] text-ink">{pendingTitle}</AlertDialogTitle>
          <AlertDialogDescription className="mt-2 text-[13px] leading-5 text-ink-muted">
            {pending?.kind === "one" ? (
              <>
                {pending.session.location.label ? `${pending.session.device.label} in ${pending.session.location.label}` : pending.session.device.label}{" "}
                will be signed out straight away and will need your password to sign in again.
              </>
            ) : (
              "Every other device will be signed out straight away. You'll stay signed in on this one."
            )}
          </AlertDialogDescription>
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel disabled={working} className={cn(ui.secondaryButton, "mt-0 h-9")}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { event.preventDefault(); void confirm(); }}
              disabled={working}
              className={cn(ui.primaryButton, "h-9 bg-red-700 text-white hover:bg-red-700 hover:brightness-110")}
            >
              {working ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              {pending?.kind === "others" ? "Sign out all" : "Sign out"}
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default ActiveSessions;
