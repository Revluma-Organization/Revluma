import { useCallback, useEffect, useId, useRef, useState, type FC, type FormEvent, type MouseEvent } from "react";
import { AlertCircle, Check, Copy, Loader2, LogIn, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { api, ApiError } from "@/lib/api";
import { performLogout } from "@/lib/auth/logout";
import { apiErrorMessage } from "@/lib/profileSettings";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

interface SetupPayload {
  qrCode?: string;
  secret?: string;
}

interface TwoFactorSetupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEnabled: () => void;
}

type SetupState =
  | { status: "loading" }
  | { status: "password"; message: string | null }
  | { status: "sign_in"; message: string }
  | { status: "error"; message: string }
  | { status: "ready"; qrCode: string; secret: string };

/** The API's step-up answer: which proof it wants before showing a secret. */
function reauthKind(error: unknown): { kind: "password" | "sign_in"; message: string; failed: boolean } | null {
  if (!(error instanceof ApiError) || error.status !== 403) return null;
  const body = (error.body ?? {}) as { code?: unknown; reauth?: unknown; error?: unknown };
  if (body.code !== "REAUTH_REQUIRED" && body.code !== "REAUTH_FAILED") return null;
  const message = typeof body.error === "string" ? body.error : error.message;
  return { kind: body.reauth === "sign_in" ? "sign_in" : "password", message, failed: body.code === "REAUTH_FAILED" };
}

/** Groups a base32 secret in fours so it can be read aloud or typed. */
function groupSecret(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}

/**
 * Authenticator-app enrolment: fetches a fresh secret each time it opens
 * (POST /auth/2fa/setup), then confirms with a 6-digit code
 * (POST /auth/2fa/verify). Nothing is enabled until the code verifies.
 *
 * The API asks for proof first (step-up): the current password, or for
 * Google/Apple-only accounts a sign-in from the last 15 minutes. A hijacked
 * session alone therefore cannot enrol an attacker's authenticator.
 */
export const TwoFactorSetupDialog: FC<TwoFactorSetupDialogProps> = ({ open, onOpenChange, onEnabled }) => {
  const [setup, setSetup] = useState<SetupState>({ status: "loading" });
  const [code, setCode] = useState("");
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [password, setPassword] = useState("");
  const [checkingPassword, setCheckingPassword] = useState(false);
  const requestRef = useRef(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const codeId = useId();
  const errorId = useId();
  const passwordId = useId();
  const passwordErrorId = useId();

  const loadSetup = useCallback(async (currentPassword?: string) => {
    const request = ++requestRef.current;
    if (!currentPassword) setSetup({ status: "loading" });
    try {
      const res = await api.post<SetupPayload>(
        "/auth/2fa/setup",
        currentPassword ? { current_password: currentPassword } : {},
      );
      if (request !== requestRef.current) return;
      const qrCode = res.data?.qrCode ?? "";
      const secret = res.data?.secret ?? "";
      if (!qrCode || !secret) throw new Error("incomplete");
      setPassword("");
      setSetup({ status: "ready", qrCode, secret });
    } catch (error) {
      if (request !== requestRef.current) return;
      const reauth = reauthKind(error);
      if (reauth?.kind === "sign_in") {
        setSetup({ status: "sign_in", message: reauth.message });
      } else if (reauth) {
        setSetup({ status: "password", message: reauth.failed ? reauth.message : null });
      } else {
        setSetup({ status: "error", message: apiErrorMessage(error, "We couldn't start two-factor setup. Try again.") });
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      requestRef.current += 1;
      setPassword("");
      return;
    }
    setCode("");
    setVerifyError(null);
    setCopied(false);
    void loadSetup();
  }, [open, loadSetup]);

  useEffect(() => {
    if (setup.status === "ready") codeRef.current?.focus();
    if (setup.status === "password") passwordRef.current?.focus();
  }, [setup.status]);

  const handlePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || checkingPassword) return;
    setCheckingPassword(true);
    try {
      await loadSetup(password);
    } finally {
      setCheckingPassword(false);
    }
  };

  const handleCopy = async () => {
    if (setup.status !== "ready") return;
    try {
      await navigator.clipboard.writeText(setup.secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleVerify = async (event: FormEvent) => {
    event.preventDefault();
    if (code.length !== 6 || verifying) return;
    setVerifying(true);
    setVerifyError(null);
    try {
      await api.post("/auth/2fa/verify", { code }, { skipAuthRedirect: true });
      onEnabled();
      onOpenChange(false);
    } catch (error) {
      setVerifyError(apiErrorMessage(error, "That code didn't work. Check your app and try again."));
      setCode("");
      codeRef.current?.focus();
    } finally {
      setVerifying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!verifying) onOpenChange(next); }}>
      <DialogContent className={cn(ui.dialog, "max-h-[calc(100dvh-2rem)] overflow-y-auto")}>
        <div className="border-b border-line px-6 pb-4 pt-5">
          <DialogTitle className="text-[16px] font-semibold tracking-[-0.01em] text-ink">Set up two-factor authentication</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] leading-5 text-ink-muted">
            Use an authenticator app such as 1Password, Google Authenticator or Authy.
          </DialogDescription>
        </div>

        {setup.status === "password" ? (
          <form onSubmit={handlePassword} className="space-y-2 px-6 py-5" noValidate>
            <label htmlFor={passwordId} className="text-[13px] font-semibold text-ink">Confirm your password</label>
            <p className={ui.helper}>For your security, enter your current password before setting up two-factor authentication.</p>
            <input
              ref={passwordRef}
              id={passwordId}
              type="password"
              autoComplete="current-password"
              value={password}
              disabled={checkingPassword}
              aria-invalid={setup.message ? true : undefined}
              aria-describedby={setup.message ? passwordErrorId : undefined}
              onChange={(event) => { setPassword(event.target.value); if (setup.message) setSetup({ status: "password", message: null }); }}
              className={cn(ui.input, "h-11")}
            />
            {setup.message ? (
              <p id={passwordErrorId} role="alert" className={ui.fieldError}><AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{setup.message}</p>
            ) : null}
            <div className="flex flex-col-reverse gap-2 pt-3 sm:flex-row sm:justify-end">
              <button type="button" className={ui.secondaryButton} onClick={() => onOpenChange(false)} disabled={checkingPassword}>Cancel</button>
              <button type="submit" className={ui.primaryButton} disabled={!password || checkingPassword}>
                {checkingPassword ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                {checkingPassword ? "Checking" : "Continue"}
              </button>
            </div>
          </form>
        ) : setup.status === "sign_in" ? (
          <div className="space-y-3 px-6 py-5">
            <p className="text-[13px] leading-5 text-ink" role="status">{setup.message}</p>
            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <button type="button" className={ui.secondaryButton} onClick={() => onOpenChange(false)}>Cancel</button>
              <button type="button" className={ui.primaryButton} onClick={() => { void performLogout(); }}>
                <LogIn className="h-4 w-4" aria-hidden="true" /> Sign in again
              </button>
            </div>
          </div>
        ) : (
        <div className="space-y-5 px-6 py-5">
          <div>
            <p className="text-[13px] font-semibold text-ink">1. Scan this QR code</p>
            <div className="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:items-start">
              <div className="flex h-36 w-36 shrink-0 items-center justify-center rounded-xl border border-line bg-white p-2">
                {setup.status === "ready" ? (
                  <img src={setup.qrCode} alt="QR code for your authenticator app" className="h-full w-full object-contain" />
                ) : setup.status === "loading" ? (
                  <div className="h-full w-full animate-pulse rounded-lg bg-skeleton" aria-hidden="true" />
                ) : (
                  <AlertCircle className="h-6 w-6 text-ink-faint" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <p className={ui.helper}>Can't scan it? Enter this setup key in your app instead.</p>
                {setup.status === "ready" ? (
                  <div className="flex items-start gap-2 rounded-lg border border-line bg-subtle p-2.5">
                    <code className="min-w-0 flex-1 select-all break-words font-mono text-[12.5px] leading-5 tracking-[0.04em] text-ink">
                      {groupSecret(setup.secret)}
                    </code>
                    <button type="button" onClick={handleCopy} className={cn(ui.ghostButton, "h-7 px-2 text-[12px]")} aria-label={copied ? "Setup key copied" : "Copy setup key"}>
                      {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                      {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                ) : setup.status === "loading" ? (
                  <div className="h-11 animate-pulse rounded-lg bg-skeleton" aria-hidden="true" />
                ) : null}
              </div>
            </div>
            {setup.status === "loading" ? <p className="sr-only" role="status">Preparing your setup key</p> : null}
            {setup.status === "error" ? (
              <div role="alert" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-danger-line bg-danger-soft px-3 py-2.5 text-[12.5px] font-medium text-danger">
                <span className="flex items-center gap-1.5"><AlertCircle className="h-4 w-4" aria-hidden="true" />{setup.message}</span>
                <button type="button" onClick={() => void loadSetup()} className={cn(ui.ghostButton, "h-7 px-2 text-[12px] text-danger hover:text-danger")}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Retry
                </button>
              </div>
            ) : null}
          </div>

          <form onSubmit={handleVerify} className="space-y-2" noValidate>
            <label htmlFor={codeId} className="text-[13px] font-semibold text-ink">2. Enter the 6-digit code</label>
            <input
              ref={codeRef}
              id={codeId}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={code}
              disabled={setup.status !== "ready" || verifying}
              aria-invalid={verifyError ? true : undefined}
              aria-describedby={verifyError ? errorId : undefined}
              onChange={(event) => { setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setVerifyError(null); }}
              className={cn(ui.input, "h-11 text-center font-mono text-[18px] tracking-[0.4em] placeholder:tracking-[0.4em]")}
            />
            {verifyError ? (
              <p id={errorId} role="alert" className={ui.fieldError}><AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{verifyError}</p>
            ) : null}
            <div className="flex flex-col-reverse gap-2 pt-3 sm:flex-row sm:justify-end">
              <button type="button" className={ui.secondaryButton} onClick={() => onOpenChange(false)} disabled={verifying}>Cancel</button>
              <button type="submit" className={ui.primaryButton} disabled={code.length !== 6 || verifying || setup.status !== "ready"}>
                {verifying ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                {verifying ? "Verifying" : "Verify and enable"}
              </button>
            </div>
          </form>
        </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

interface TwoFactorDisableDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDisabled: () => void;
}

/**
 * Turning off the second factor needs a current code from it (step-up), so a
 * stolen or unattended session cannot weaken the account on its own.
 * POST /auth/2fa/disable { code }
 */
export const TwoFactorDisableDialog: FC<TwoFactorDisableDialogProps> = ({ open, onOpenChange, onDisabled }) => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const codeId = useId();
  const errorId = useId();
  const hintId = useId();

  useEffect(() => {
    if (open) {
      setError(null);
      setCode("");
    }
  }, [open]);

  const handleDisable = async (event: FormEvent | MouseEvent) => {
    event.preventDefault();
    if (code.length !== 6 || pending) return;
    setPending(true);
    setError(null);
    try {
      await api.post("/auth/2fa/disable", { code });
      onDisabled();
      onOpenChange(false);
    } catch (err) {
      setError(apiErrorMessage(err, "We couldn't turn off two-factor authentication. Try again."));
      setCode("");
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <AlertDialogContent className={cn(ui.dialog, "p-6")}>
        <AlertDialogTitle className="text-[16px] font-semibold tracking-[-0.01em] text-ink">Turn off two-factor authentication?</AlertDialogTitle>
        <AlertDialogDescription className="mt-2 text-[13px] leading-5 text-ink-muted">
          Signing in will only need your password, and devices you chose to remember will be asked again next time. Enter a code from your authenticator app to confirm it's you.
        </AlertDialogDescription>
        <form onSubmit={handleDisable} className="mt-4 space-y-2" noValidate>
          <label htmlFor={codeId} className="text-[13px] font-semibold text-ink">Authenticator code</label>
          <input
            id={codeId}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            autoFocus
            value={code}
            disabled={pending}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            onChange={(event) => { setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setError(null); }}
            className={cn(ui.input, "h-11 text-center font-mono text-[18px] tracking-[0.4em] placeholder:tracking-[0.4em]")}
          />
          <p id={hintId} className="text-[12px] text-ink-muted">The 6-digit code for Revluma in your authenticator app.</p>
          {error ? (
            <p id={errorId} role="alert" className={ui.fieldError}><AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{error}</p>
          ) : null}
          <div className="flex flex-col-reverse gap-2 pt-4 sm:flex-row sm:justify-end">
            <AlertDialogCancel disabled={pending} className={cn(ui.secondaryButton, "mt-0 h-9")}>Keep it on</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDisable}
              disabled={pending || code.length !== 6}
              className={cn(ui.primaryButton, "h-9 bg-red-700 text-white hover:bg-red-700 hover:brightness-110")}
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              Turn off
            </AlertDialogAction>
          </div>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
};
