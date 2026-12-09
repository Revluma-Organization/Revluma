import { useCallback, useEffect, useState } from "react";
import {
  BellRing,
  CheckCircle2,
  Loader2,
  Mail,
  MessageSquare,
  Send,
  Shield,
  Webhook,
  AlertCircle,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export interface WatchdogChannelSummary {
  severity_threshold: "all" | "critical";
  cooldown_minutes: number;
  slack: {
    enabled: boolean;
    configured: boolean;
    webhook_preview: string | null;
    channel_label: string | null;
  };
  email: {
    enabled: boolean;
    configured: boolean;
    recipients: string[];
    provider_configured: boolean;
  };
  webhook: {
    enabled: boolean;
    configured: boolean;
    url_preview: string | null;
    url: string | null;
    has_secret: boolean;
  };
  whatsapp: {
    enabled: boolean;
    configured: boolean;
    provider: "meta" | "twilio";
    to_masked: string | null;
    to_number: string | null;
    from_masked: string | null;
    has_custom_credentials: boolean;
    uses_platform_credentials: boolean;
  };
}

interface WatchdogChannelsCardProps {
  initialChannels?: WatchdogChannelSummary | null;
  onUpdated?: (channels: WatchdogChannelSummary) => void;
  focusChannel?: "all" | "slack" | "email" | "whatsapp" | "webhook";
}

export function WatchdogChannelsCard({
  initialChannels = null,
  onUpdated,
  focusChannel = "all",
}: WatchdogChannelsCardProps) {
  const [channels, setChannels] = useState<WatchdogChannelSummary | null>(initialChannels);
  const [loading, setLoading] = useState(!initialChannels);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Record<string, { status?: string; error?: string; reason?: string; provider?: string }> | null>(null);

  // Editable form state
  const [severityThreshold, setSeverityThreshold] = useState<"all" | "critical">("all");
  const [cooldownMinutes, setCooldownMinutes] = useState<number>(120);

  const [slackEnabled, setSlackEnabled] = useState(false);
  const [slackWebhookInput, setSlackWebhookInput] = useState("");
  const [slackChannelLabel, setSlackChannelLabel] = useState("");

  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailRecipientsText, setEmailRecipientsText] = useState("");

  const [webhookEnabled, setWebhookEnabled] = useState(false);
  const [webhookUrlInput, setWebhookUrlInput] = useState("");
  const [webhookSecretInput, setWebhookSecretInput] = useState("");

  const [whatsappEnabled, setWhatsappEnabled] = useState(false);
  const [whatsappProvider, setWhatsappProvider] = useState<"meta" | "twilio">("meta");
  const [whatsappToNumber, setWhatsappToNumber] = useState("");
  const [whatsappPhoneId, setWhatsappPhoneId] = useState("");
  const [whatsappAccessToken, setWhatsappAccessToken] = useState("");
  const [twilioAccountSid, setTwilioAccountSid] = useState("");
  const [twilioAuthToken, setTwilioAuthToken] = useState("");
  const [twilioFromNumber, setTwilioFromNumber] = useState("");

  const hydrate = useCallback((cfg: WatchdogChannelSummary) => {
    setChannels(cfg);
    setSeverityThreshold(cfg.severity_threshold === "critical" ? "critical" : "all");
    setCooldownMinutes(cfg.cooldown_minutes || 120);
    setSlackEnabled(Boolean(cfg.slack.enabled));
    setSlackChannelLabel(cfg.slack.channel_label || "");
    setEmailEnabled(Boolean(cfg.email.enabled));
    setEmailRecipientsText((cfg.email.recipients || []).join(", "));
    setWebhookEnabled(Boolean(cfg.webhook.enabled));
    setWebhookUrlInput(cfg.webhook.url || "");
    setWhatsappEnabled(Boolean(cfg.whatsapp.enabled));
    setWhatsappProvider(cfg.whatsapp.provider === "twilio" ? "twilio" : "meta");
    setWhatsappToNumber(cfg.whatsapp.to_number || "");
  }, []);

  useEffect(() => {
    if (initialChannels) {
      hydrate(initialChannels);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    api
      .get<{ success: boolean; data: WatchdogChannelSummary }>("/dashboard/watchdog/channels")
      .then((res) => {
        if (active && res.data?.data) hydrate(res.data.data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load alert channels.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialChannels, hydrate]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setStatusMsg(null);
    setReceipts(null);
    try {
      const recipients = emailRecipientsText
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const payload = {
        severity_threshold: severityThreshold,
        cooldown_minutes: Number(cooldownMinutes) || 120,
        slack: {
          enabled: slackEnabled,
          ...(slackWebhookInput.trim() ? { webhook_url: slackWebhookInput.trim() } : {}),
          channel_label: slackChannelLabel.trim(),
        },
        email: {
          enabled: emailEnabled,
          recipients,
        },
        webhook: {
          enabled: webhookEnabled,
          ...(webhookUrlInput.trim() ? { url: webhookUrlInput.trim() } : {}),
          ...(webhookSecretInput.trim() ? { secret: webhookSecretInput.trim() } : {}),
        },
        whatsapp: {
          enabled: whatsappEnabled,
          provider: whatsappProvider,
          to_number: whatsappToNumber.trim(),
          ...(whatsappProvider === "meta"
            ? {
                ...(whatsappPhoneId.trim() ? { phone_number_id: whatsappPhoneId.trim() } : {}),
                ...(whatsappAccessToken.trim() ? { access_token: whatsappAccessToken.trim() } : {}),
              }
            : {
                ...(twilioAccountSid.trim() ? { account_sid: twilioAccountSid.trim() } : {}),
                ...(twilioAuthToken.trim() ? { auth_token: twilioAuthToken.trim() } : {}),
                ...(twilioFromNumber.trim() ? { from_number: twilioFromNumber.trim() } : {}),
              }),
        },
      };

      const res = await api.put<{ success: boolean; data: WatchdogChannelSummary }>(
        "/dashboard/watchdog/channels",
        payload,
      );
      if (res.data?.data) {
        hydrate(res.data.data);
        onUpdated?.(res.data.data);
        setSlackWebhookInput("");
        setWebhookSecretInput("");
        setWhatsappAccessToken("");
        setTwilioAuthToken("");
        setStatusMsg("Watchdog alert routing saved securely.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save alert channel settings.");
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    setTesting(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await api.post<{
        success: boolean;
        data: { selected_channels: string[]; receipts: Record<string, { status?: string; error?: string; reason?: string }> };
      }>("/dashboard/watchdog/test-alert", {});
      if (res.data?.data) {
        setReceipts(res.data.data.receipts || {});
        setStatusMsg("Test Watchdog alert dispatched.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send test alert.");
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="glass-card flex items-center justify-center p-8 text-xs text-t3">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
        Loading alert delivery channels...
      </div>
    );
  }

  const showBlock = (key: "slack" | "email" | "whatsapp" | "webhook") =>
    focusChannel === "all" || focusChannel === key;

  return (
    <section className="glass-card space-y-5 p-5" aria-label="Watchdog Alert Routing & Channels">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <BellRing className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="text-base font-bold text-t1">Real-Time Alert Channels</h2>
          </div>
          <p className="mt-0.5 text-xs text-t3">
            Route broken-checkout, theme-publish, payment crash, and paid ad-burn alerts straight to your team.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-t2">
            <span>Notify on:</span>
            <select
              value={severityThreshold}
              onChange={(e) => setSeverityThreshold(e.target.value === "critical" ? "critical" : "all")}
              className="rounded-lg border border-border bg-bg-2 px-2.5 py-1 text-xs font-medium text-t1"
            >
              <option value="all">High &amp; Critical</option>
              <option value="critical">Critical only</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-t2">
            <span>Cooldown:</span>
            <select
              value={cooldownMinutes}
              onChange={(e) => setCooldownMinutes(Number(e.target.value))}
              className="rounded-lg border border-border bg-bg-2 px-2.5 py-1 text-xs font-medium text-t1"
            >
              <option value={30}>30m</option>
              <option value={60}>1h</option>
              <option value={120}>2h</option>
              <option value={360}>6h</option>
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{statusMsg}</span>
        </div>
      )}

      {receipts && (
        <div className="flex flex-wrap gap-2">
          {Object.entries(receipts).map(([ch, rec]) => (
            <span
              key={ch}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold",
                rec?.status === "delivered"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : rec?.status === "failed"
                    ? "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
                    : "border-border bg-bg-2 text-t3",
              )}
            >
              <span>{ch}:</span>
              <span>{rec?.status || "unknown"}</span>
              {rec?.error ? ` (${rec.error})` : rec?.reason ? ` (${rec.reason})` : ""}
            </span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Slack */}
        {showBlock("slack") && (
          <div className="space-y-3 rounded-xl border border-border bg-bg-2/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-purple-500" aria-hidden="true" />
                <div>
                  <p className="text-xs font-bold text-t1">Slack Incoming Webhook</p>
                  <p className="text-[11px] text-t3">
                    {channels?.slack.configured
                      ? `Connected (${channels.slack.webhook_preview})`
                      : "Instant incident cards with 1-click Watchdog links"}
                  </p>
                </div>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-t1">
                <input
                  type="checkbox"
                  aria-label="Enable Slack alerts"
                  checked={slackEnabled}
                  onChange={(e) => setSlackEnabled(e.target.checked)}
                  className="h-4 w-4 accent-accent"
                />
                <span>{slackEnabled ? "On" : "Off"}</span>
              </label>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="password"
                aria-label="Slack Webhook URL"
                value={slackWebhookInput}
                onChange={(e) => setSlackWebhookInput(e.target.value)}
                placeholder={channels?.slack.configured ? "Paste new webhook URL to replace" : "https://hooks.slack.com/services/..."}
                className="sm:col-span-2 rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
              />
              <input
                type="text"
                aria-label="Slack channel label"
                value={slackChannelLabel}
                onChange={(e) => setSlackChannelLabel(e.target.value)}
                placeholder="#store-alerts"
                className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
              />
            </div>
          </div>
        )}

        {/* Email */}
        {showBlock("email") && (
          <div className="space-y-3 rounded-xl border border-border bg-bg-2/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-sky-500" aria-hidden="true" />
                <div>
                  <p className="text-xs font-bold text-t1">Founder &amp; Ops Email</p>
                  <p className="text-[11px] text-t3">
                    Leave recipients blank to automatically alert workspace owners &amp; admins
                  </p>
                </div>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-t1">
                <input
                  type="checkbox"
                  aria-label="Enable Email alerts"
                  checked={emailEnabled}
                  onChange={(e) => setEmailEnabled(e.target.checked)}
                  className="h-4 w-4 accent-accent"
                />
                <span>{emailEnabled ? "On" : "Off"}</span>
              </label>
            </div>
            <input
              type="text"
              aria-label="Email alert recipients"
              value={emailRecipientsText}
              onChange={(e) => setEmailRecipientsText(e.target.value)}
              placeholder="founder@brand.com, ops@brand.com"
              className="w-full rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
            />
          </div>
        )}

        {/* WhatsApp */}
        {showBlock("whatsapp") && (
          <div className="space-y-3 rounded-xl border border-border bg-bg-2/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                <div>
                  <p className="text-xs font-bold text-t1">WhatsApp Instant Alerts</p>
                  <p className="text-[11px] text-t3">
                    {channels?.whatsapp.uses_platform_credentials
                      ? "Platform WhatsApp sender ready — enter your E.164 mobile number"
                      : "Connect Meta WhatsApp Cloud API or Twilio credentials"}
                  </p>
                </div>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-t1">
                <input
                  type="checkbox"
                  aria-label="Enable WhatsApp alerts"
                  checked={whatsappEnabled}
                  onChange={(e) => setWhatsappEnabled(e.target.checked)}
                  className="h-4 w-4 accent-accent"
                />
                <span>{whatsappEnabled ? "On" : "Off"}</span>
              </label>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                aria-label="WhatsApp Provider"
                value={whatsappProvider}
                onChange={(e) => setWhatsappProvider(e.target.value === "twilio" ? "twilio" : "meta")}
                className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1"
              >
                <option value="meta">Meta Cloud API</option>
                <option value="twilio">Twilio WhatsApp</option>
              </select>
              <input
                type="tel"
                aria-label="WhatsApp recipient number"
                value={whatsappToNumber}
                onChange={(e) => setWhatsappToNumber(e.target.value)}
                placeholder="+14155551234"
                className="sm:col-span-2 rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
              />
            </div>
            {whatsappProvider === "meta" ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  aria-label="Meta Phone Number ID"
                  value={whatsappPhoneId}
                  onChange={(e) => setWhatsappPhoneId(e.target.value)}
                  placeholder={channels?.whatsapp.uses_platform_credentials ? "Optional Phone Number ID override" : "Meta Phone Number ID"}
                  className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
                />
                <input
                  type="password"
                  aria-label="Meta Access Token"
                  value={whatsappAccessToken}
                  onChange={(e) => setWhatsappAccessToken(e.target.value)}
                  placeholder={channels?.whatsapp.has_custom_credentials ? "Replace stored access token" : "Optional Meta Access Token"}
                  className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  aria-label="Twilio Account SID"
                  value={twilioAccountSid}
                  onChange={(e) => setTwilioAccountSid(e.target.value)}
                  placeholder="Account SID (AC...)"
                  className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
                />
                <input
                  type="password"
                  aria-label="Twilio Auth Token"
                  value={twilioAuthToken}
                  onChange={(e) => setTwilioAuthToken(e.target.value)}
                  placeholder="Auth Token"
                  className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
                />
                <input
                  type="tel"
                  aria-label="Twilio From Number"
                  value={twilioFromNumber}
                  onChange={(e) => setTwilioFromNumber(e.target.value)}
                  placeholder="From (+14155238886)"
                  className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
                />
              </div>
            )}
          </div>
        )}

        {/* Signed HTTPS Webhook */}
        {showBlock("webhook") && (
          <div className="space-y-3 rounded-xl border border-border bg-bg-2/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Webhook className="h-4 w-4 text-amber-500" aria-hidden="true" />
                <div>
                  <p className="text-xs font-bold text-t1">Signed HTTPS Webhook</p>
                  <p className="text-[11px] text-t3">
                    JSON payload signed with X-Revluma-Signature (HMAC-SHA256)
                  </p>
                </div>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-t1">
                <input
                  type="checkbox"
                  aria-label="Enable custom webhook alerts"
                  checked={webhookEnabled}
                  onChange={(e) => setWebhookEnabled(e.target.checked)}
                  className="h-4 w-4 accent-accent"
                />
                <span>{webhookEnabled ? "On" : "Off"}</span>
              </label>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="url"
                aria-label="Custom Webhook URL"
                value={webhookUrlInput}
                onChange={(e) => setWebhookUrlInput(e.target.value)}
                placeholder="https://ops.brand.com/hooks/revluma"
                className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
              />
              <input
                type="password"
                aria-label="Webhook Signing Secret"
                value={webhookSecretInput}
                onChange={(e) => setWebhookSecretInput(e.target.value)}
                placeholder={channels?.webhook.has_secret ? "Signing secret stored (replace)" : "Optional HMAC signing secret"}
                className="rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1 placeholder:text-t4"
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <p className="flex items-center gap-1.5 text-[11px] text-t3">
          <Shield className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span>Secrets are AES-256-GCM encrypted at rest and never returned in plaintext.</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSendTest()}
            disabled={testing || saving}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-bg-2 px-3 py-1.5 text-xs font-semibold text-t1 transition-colors hover:bg-bg-3 disabled:opacity-50"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Send Test Alert</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || testing}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            <span>Save Alert Channels</span>
          </button>
        </div>
      </div>
    </section>
  );
}
