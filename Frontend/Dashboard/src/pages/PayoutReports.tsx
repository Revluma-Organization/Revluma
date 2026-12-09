import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  AlertCircle, CheckCircle2, ChevronDown, Clock, Download, FileSpreadsheet, FileText, FileType2, Loader2, Mail, RefreshCw, Save, ShieldCheck, XCircle,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api";
import { listAutomationStores, type AutomationStore } from "@/lib/betaAutomation";
import {
  EMPTY_PROFILE, PAYOUT_REPORT_FORMATS, downloadPayoutReport, emailPayoutReport, generatePayoutReport, getPayoutProfile, listPayoutReports,
  monthLabel, netSummary, savePayoutProfile,
  type PayoutReportFormat, type PayoutReportMonth, type PayoutReportProfile, type PayoutReportProblem,
} from "@/lib/payoutReports";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const body = error.body as { error?: string } | null;
    return body?.error || fallback;
  }
  return error instanceof Error ? error.message : fallback;
}

function Problems({ problems }: { problems: PayoutReportProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1 text-xs text-t2">
      {problems.slice(0, 6).map((p, i) => <li key={`${p.code}-${i}`}>• {p.message}</li>)}
      {problems.length > 6 && <li>…and {problems.length - 6} more.</li>}
    </ul>
  );
}

function StatusLine({ month }: { month: PayoutReportMonth }) {
  const run = month.last_run;
  if (month.report) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-500">
        <ShieldCheck className="h-3.5 w-3.5" /> Verified to the cent
      </span>
    );
  }
  if (!run) return <span className="text-xs text-t3">Not prepared yet</span>;
  if (run.status === "pending") return <span className="inline-flex items-center gap-1.5 text-xs text-amber-500"><Clock className="h-3.5 w-3.5" /> Waiting for Shopify</span>;
  return <span className="inline-flex items-center gap-1.5 text-xs text-red-500"><XCircle className="h-3.5 w-3.5" /> Not issued</span>;
}

function ProfileForm({ storeId, canManage, initial, onSaved }: {
  storeId: string; canManage: boolean; initial: PayoutReportProfile | null; onSaved: (profile: PayoutReportProfile) => void;
}) {
  const [form, setForm] = useState<PayoutReportProfile>(initial ?? EMPTY_PROFILE);
  const [address, setAddress] = useState((initial?.address_lines ?? []).join("\n"));
  const [recipients, setRecipients] = useState((initial?.recipients ?? []).join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof PayoutReportProfile>(key: K, value: PayoutReportProfile[K]) => setForm((f) => ({ ...f, [key]: value }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const saved = await savePayoutProfile(storeId, {
        ...form,
        address_lines: address.split("\n").map((l) => l.trim()).filter(Boolean),
        recipients: recipients.split(/[,;\s]+/).map((r) => r.trim()).filter(Boolean),
      });
      onSaved(saved);
      toast.success("Company details saved");
    } catch (e) {
      setError(errorMessage(e, "Could not save the company details."));
    } finally {
      setSaving(false);
    }
  }

  const disabled = !canManage || saving;
  return (
    <section className="rounded-2xl border border-border bg-bg-2 p-6 shadow-sm">
      <h2 className="text-base font-semibold text-t1">Company details on every page</h2>
      <p className="mt-1 text-sm text-t3">Your accountant needs these to accept the report as a bookkeeping record.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor="pr-legal">Legal company name</Label>
          <Input id="pr-legal" className="mt-1.5" value={form.legal_name} disabled={disabled} onChange={(e) => set("legal_name", e.target.value)} placeholder="Acme Trading Ltd" />
        </div>
        <div>
          <Label htmlFor="pr-org">Company registration number</Label>
          <Input id="pr-org" className="mt-1.5" value={form.org_number ?? ""} disabled={disabled} onChange={(e) => set("org_number", e.target.value || null)} placeholder="Optional" />
        </div>
        <div>
          <Label htmlFor="pr-vat">VAT / tax number</Label>
          <Input id="pr-vat" className="mt-1.5" value={form.vat_number ?? ""} disabled={disabled} onChange={(e) => set("vat_number", e.target.value || null)} placeholder="Optional" />
        </div>
        <div>
          <Label htmlFor="pr-address">Address (one line per row)</Label>
          <textarea id="pr-address" rows={3} className="mt-1.5 w-full rounded-md border border-border bg-bg-3 px-3 py-2 text-sm text-t1" value={address} disabled={disabled} onChange={(e) => setAddress(e.target.value)} />
        </div>
        <div className="space-y-4">
          <div>
            <Label htmlFor="pr-country">Country</Label>
            <Input id="pr-country" className="mt-1.5" value={form.country ?? ""} disabled={disabled} onChange={(e) => set("country", e.target.value || null)} />
          </div>
          <div>
            <Label htmlFor="pr-prefix">Report number prefix</Label>
            <Input id="pr-prefix" className="mt-1.5" value={form.report_prefix ?? ""} disabled={disabled} maxLength={10} onChange={(e) => set("report_prefix", e.target.value.toUpperCase() || null)} placeholder="PR" />
          </div>
        </div>
        <div>
          <Label>Report language</Label>
          <Select value={form.report_language} onValueChange={(v) => set("report_language", v as "en" | "sv")} disabled={disabled}>
            <SelectTrigger className="mt-1.5"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="sv">Swedish (Svenska)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Last month of the fiscal year</Label>
          <Select value={String(form.fiscal_year_end_month)} onValueChange={(v) => set("fiscal_year_end_month", Number(v))} disabled={disabled}>
            <SelectTrigger className="mt-1.5"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MONTH_NAMES.map((name, i) => <SelectItem key={name} value={String(i + 1)}>{name}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="mt-1 text-xs text-t3">That month's report adds the year-end list of sales paid out after the year closed.</p>
        </div>
        <div className="sm:col-span-2 rounded-xl border border-border bg-bg-3 p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-t1">E-mail the report every month</p>
              <p className="text-xs text-t3">Sent from the 2nd of each month, once every payout of the month is paid and verified.</p>
            </div>
            <Switch checked={form.auto_email} disabled={disabled} onCheckedChange={(v) => set("auto_email", v)} aria-label="E-mail the report every month" />
          </div>
          <Label htmlFor="pr-recipients" className="mt-4 block">Recipients (you and your accountant, up to 5)</Label>
          <Input id="pr-recipients" className="mt-1.5" value={recipients} disabled={disabled} onChange={(e) => setRecipients(e.target.value)} placeholder="you@company.com, accountant@firm.com" />
        </div>
      </div>
      {error && <p role="alert" className="mt-4 text-sm text-red-500">{error}</p>}
      {canManage ? (
        <Button className="mt-5" onClick={save} disabled={saving}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />} Save details
        </Button>
      ) : (
        <p className="mt-5 text-sm text-t3">Only the workspace owner or an admin can change these details.</p>
      )}
    </section>
  );
}

export default function PayoutReports() {
  const [stores, setStores] = useState<AutomationStore[]>([]);
  const [storeId, setStoreId] = useState("");
  const [loadingStores, setLoadingStores] = useState(true);
  const [profile, setProfile] = useState<PayoutReportProfile | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [months, setMonths] = useState<PayoutReportMonth[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    listAutomationStores()
      .then((list) => { setStores(list); setStoreId(list[0]?.id ?? ""); })
      .catch(() => setLoadError("Connected stores could not be loaded."))
      .finally(() => setLoadingStores(false));
  }, []);

  const load = useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [p, list] = await Promise.all([getPayoutProfile(id), listPayoutReports(id)]);
      setProfile(p.profile);
      setCanManage(p.can_manage);
      setMonths(list.months);
      setEditing(!p.profile);
    } catch (e) {
      setLoadError(errorMessage(e, "Payout reports could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(storeId); }, [storeId, load]);

  async function prepare(period: string) {
    setBusy(`gen-${period}`);
    try {
      const result = await generatePayoutReport(storeId, period);
      if (result.status === "ready") toast.success(`${monthLabel(period)} is verified and ready`);
      else if (result.status === "unchanged") toast.success(`${monthLabel(period)} is up to date`);
      else if (result.status === "pending") toast.message(`${monthLabel(period)} is waiting for Shopify`, { description: result.problems[0]?.message });
      else toast.error(`${monthLabel(period)} was not issued`, { description: result.problems[0]?.message });
      await load(storeId);
    } catch (e) {
      toast.error(errorMessage(e, "The report could not be prepared."));
    } finally {
      setBusy(null);
    }
  }

  async function download(month: PayoutReportMonth, format: PayoutReportFormat) {
    if (!month.report) return;
    setBusy(`dl-${month.period}`);
    try { await downloadPayoutReport(storeId, month.report, format); } catch (e) { toast.error(errorMessage(e, "The report could not be downloaded.")); } finally { setBusy(null); }
  }

  async function email(month: PayoutReportMonth) {
    if (!month.report) return;
    setBusy(`em-${month.period}`);
    try {
      const to = await emailPayoutReport(storeId, month.report.id);
      toast.success(`Sent to ${to.join(", ")}`);
      await load(storeId);
    } catch (e) { toast.error(errorMessage(e, "The report could not be e-mailed.")); } finally { setBusy(null); }
  }

  return (
    <div className="w-full max-w-5xl space-y-6 pb-12">
      <header className="border-b border-border pb-6">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[hsl(var(--accent)/0.25)] bg-[hsl(var(--accent)/0.1)]">
            <FileText className="h-5 w-5 text-[hsl(var(--accent))]" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-t1">Payout reports</h1>
            <p className="mt-1 text-sm text-t3">A monthly report for your accountant in PDF, Word or Excel: every Shopify Payments payout, with the sales, refunds and fees behind it.</p>
          </div>
        </div>
      </header>

      {loadingStores ? (
        <div className="flex min-h-48 items-center justify-center rounded-2xl border border-border bg-bg-2"><Loader2 className="h-5 w-5 animate-spin text-t3" aria-label="Loading" /></div>
      ) : stores.length === 0 ? (
        <div className="rounded-2xl border border-amber-500/20 bg-amber-500/10 p-6">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
            <div>
              <h2 className="font-semibold text-t1">Connect a Shopify store first</h2>
              <Link className="mt-3 inline-flex font-semibold text-t1 underline" to="/dashboard/integrations">Open Integrations</Link>
            </div>
          </div>
        </div>
      ) : (
        <>
          {stores.length > 1 && (
            <Select value={storeId} onValueChange={setStoreId}>
              <SelectTrigger className="h-11 max-w-md border-border bg-bg-3 text-t1"><SelectValue placeholder="Select a store" /></SelectTrigger>
              <SelectContent>{stores.map((s) => <SelectItem key={s.id} value={s.id}>{s.shop_domain || s.id}</SelectItem>)}</SelectContent>
            </Select>
          )}

          {loadError && (
            <div role="alert" className="rounded-xl border border-red-500/30 bg-bg-2 p-4 text-sm text-t1">
              {loadError} <Button variant="outline" size="sm" className="ml-3" onClick={() => void load(storeId)}>Retry</Button>
            </div>
          )}

          {loading ? (
            <div className="flex min-h-48 items-center justify-center rounded-2xl border border-border bg-bg-2"><Loader2 className="h-5 w-5 animate-spin text-t3" aria-label="Loading reports" /></div>
          ) : !loadError && (
            <>
              {editing || !profile ? (
                <ProfileForm key={storeId} storeId={storeId} canManage={canManage} initial={profile}
                  onSaved={(p) => { setProfile(p); setEditing(false); void load(storeId); }} />
              ) : (
                <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-bg-2 px-6 py-4">
                  <div className="text-sm">
                    <p className="font-semibold text-t1">{profile.legal_name}</p>
                    <p className="text-t3">
                      {[profile.org_number && `Reg. no. ${profile.org_number}`, profile.vat_number && `VAT ${profile.vat_number}`].filter(Boolean).join(" · ") || "No registration or VAT number"}
                      {profile.auto_email ? ` · E-mailed monthly to ${profile.recipients.join(", ")}` : " · Monthly e-mail off"}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => setEditing(true)}>Edit details</Button>
                </section>
              )}

              {profile && (
                <section className="overflow-hidden rounded-2xl border border-border bg-bg-2 shadow-sm">
                  <div className="border-b border-border px-6 py-4">
                    <h2 className="text-base font-semibold text-t1">Months</h2>
                    <p className="text-xs text-t3">A report is issued only when every payout's transactions add up exactly to what Shopify paid to the bank.</p>
                  </div>
                  <ul className="divide-y divide-border">
                    {months.map((month) => {
                      const r = month.report;
                      const problems = !r && month.last_run && month.last_run.status !== "ready" && month.last_run.status !== "unchanged" ? month.last_run.problems : [];
                      return (
                        <li key={month.period} className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
                          <div className="min-w-0">
                            <p className="font-medium text-t1">{monthLabel(month.period)}</p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                              <StatusLine month={month} />
                              {r && <span className="text-xs text-t3">{r.report_number} · {r.payout_count} payout{r.payout_count === 1 ? "" : "s"} · net {netSummary(r)}</span>}
                              {r?.emailed_at && <span className="inline-flex items-center gap-1 text-xs text-t3"><CheckCircle2 className="h-3 w-3" /> e-mailed {new Date(r.emailed_at).toLocaleDateString()}</span>}
                            </div>
                            <Problems problems={problems} />
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {r && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button size="sm" disabled={busy !== null} aria-label={`Download ${monthLabel(month.period)}`}>
                                    {busy === `dl-${month.period}` ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />} Download
                                    <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-70" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-60">
                                  <DropdownMenuLabel className="text-xs font-normal text-t3">{r.report_number} · same figures in every format</DropdownMenuLabel>
                                  <DropdownMenuSeparator />
                                  {PAYOUT_REPORT_FORMATS.map((f) => {
                                    const Icon = f.format === "xlsx" ? FileSpreadsheet : f.format === "docx" ? FileType2 : FileText;
                                    return (
                                      <DropdownMenuItem key={f.format} onSelect={() => void download(month, f.format)} className="cursor-pointer gap-2.5 py-2">
                                        <Icon className="h-4 w-4 shrink-0 text-t3" />
                                        <span className="flex flex-col">
                                          <span className="text-sm font-medium text-t1">{f.label}</span>
                                          <span className="text-xs text-t3">{f.description}</span>
                                        </span>
                                      </DropdownMenuItem>
                                    );
                                  })}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                            {r && canManage && profile.recipients.length > 0 && (
                              <Button size="sm" variant="outline" onClick={() => void email(month)} disabled={busy !== null} aria-label={`E-mail ${monthLabel(month.period)}`}>
                                {busy === `em-${month.period}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                              </Button>
                            )}
                            <Button size="sm" variant="outline" onClick={() => void prepare(month.period)} disabled={busy !== null} aria-label={r ? `Check ${monthLabel(month.period)} again` : `Prepare ${monthLabel(month.period)}`}>
                              {busy === `gen-${month.period}` ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}
                              {r ? "Recheck" : "Prepare"}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              <p className="text-xs text-t3">Shopify Payments only. Payments through PayPal, Klarna or other providers are not part of Shopify payouts.</p>
            </>
          )}
        </>
      )}
    </div>
  );
}
