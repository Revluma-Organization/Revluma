import { useEffect, useState, type FC, type FormEvent } from "react";
import { Pencil, Info } from "lucide-react";
import { toast } from "sonner";
import { BillingSection, SkeletonLine } from "@/components/billing/BillingSurface";
import {
  EMPTY_BILLING_PROFILE, fetchBillingInformation, saveBillingInformation,
  type BillingInformation, type BillingProfile,
} from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Billing details: the invoicing identity.
 *
 * The one region ChatGPT's panel has that Revluma did not. It matters because a
 * merchant's invoices have to carry their registered entity and, in most of the
 * world, a tax registration number — and until now the PDF said whatever name
 * they typed at signup and nothing else.
 *
 * Two rules are borrowed straight from the reference, because both prevent real
 * problems:
 *
 *   1. Editing applies to **future invoices only**. An issued invoice is a
 *      record of what was true that day; rewriting it would make it useless as
 *      a tax document.
 *   2. Nothing is invented. With no profile saved, the block shows what the
 *      invoice would actually say — the workspace name and the account email —
 *      rather than empty fields that imply data exists.
 */

type Draft = Record<keyof BillingProfile, string>;

function toDraft(profile: BillingProfile | null): Draft {
  const source = profile ?? EMPTY_BILLING_PROFILE;
  return Object.fromEntries(
    (Object.keys(EMPTY_BILLING_PROFILE) as (keyof BillingProfile)[]).map((key) => [key, source[key] ?? ""]),
  ) as Draft;
}

const FIELDS: { key: keyof BillingProfile; label: string; placeholder?: string; half?: boolean; hint?: string; autoComplete?: string }[] = [
  { key: "legal_name", label: "Legal entity name", placeholder: "Acme Trading Ltd", hint: "The registered name invoices should carry." },
  { key: "email", label: "Invoice email", placeholder: "billing@acme.com", autoComplete: "email", hint: "Where invoices and receipts are sent." },
  { key: "address_line1", label: "Address", placeholder: "12 Marina Road", autoComplete: "address-line1" },
  { key: "address_line2", label: "Address line 2", placeholder: "Suite 4", autoComplete: "address-line2" },
  { key: "city", label: "City", placeholder: "Lagos", half: true, autoComplete: "address-level2" },
  { key: "state_region", label: "State / region", placeholder: "Lagos", half: true, autoComplete: "address-level1" },
  { key: "postal_code", label: "Postal code", placeholder: "101241", half: true, autoComplete: "postal-code" },
  { key: "country", label: "Country", placeholder: "Nigeria", half: true, autoComplete: "country-name" },
];

const TAX_TYPES = [
  { value: "", label: "Tax ID" },
  { value: "vat", label: "VAT number" },
  { value: "gst", label: "GST number" },
  { value: "tin", label: "TIN" },
  { value: "abn", label: "ABN" },
  { value: "other", label: "Other" },
];

export const BillingDetailsSection: FC<{ fallbackName: string | null; fallbackEmail: string | null }> = ({
  fallbackName, fallbackEmail,
}) => {
  const [info, setInfo] = useState<BillingInformation | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(toDraft(null));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const next = await fetchBillingInformation();
      setInfo(next);
      setDraft(toDraft(next.profile));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const profile = info?.profile ?? null;
  const hasSaved = profile !== null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (draft.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) {
      setError("Enter a valid email address for invoices.");
      return;
    }

    setSaving(true);
    try {
      const cleaned = Object.fromEntries(
        Object.entries(draft).map(([key, value]) => [key, value.trim() ? value.trim() : null]),
      ) as unknown as BillingProfile;
      const saved = await saveBillingInformation(cleaned);
      setInfo((current) => (current ? { ...current, profile: saved } : current));
      setEditing(false);
      toast.success("Saved. Your next invoice will use these details.");
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "We couldn't save your billing details.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <BillingSection
      id="billing-details"
      title="Billing details"
      description="What appears on your invoices. Changes apply to future invoices only."
      testId="billing-details"
      action={
        !editing && !loading && !failed ? (
          <button
            type="button"
            onClick={() => { setDraft(toDraft(profile)); setEditing(true); setError(null); }}
            className={ui.secondaryButton}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </button>
        ) : null
      }
    >
      {loading ? (
        <div className="space-y-2.5 px-5 py-5 sm:px-6" aria-busy="true" aria-label="Loading billing details">
          <SkeletonLine w="w-44" />
          <SkeletonLine w="w-64" h="h-3" />
          <SkeletonLine w="w-32" h="h-3" />
        </div>
      ) : failed ? (
        <div role="alert" className="flex flex-col gap-3 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="text-[13px] text-ink">We couldn&rsquo;t load your billing details.</p>
          <button type="button" onClick={() => void load()} className={ui.secondaryButton}>Try again</button>
        </div>
      ) : editing ? (
        <form onSubmit={submit} className="px-5 py-5 sm:px-6" noValidate>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {FIELDS.map((field) => (
              <label key={field.key} className={cn("block", !field.half && "sm:col-span-2")}>
                <span className={ui.fieldLabel}>{field.label}</span>
                <input
                  type={field.key === "email" ? "email" : "text"}
                  value={draft[field.key]}
                  onChange={(event) => setDraft((current) => ({ ...current, [field.key]: event.target.value }))}
                  placeholder={field.placeholder}
                  autoComplete={field.autoComplete}
                  maxLength={200}
                  className={cn(ui.input, "mt-1.5")}
                />
                {field.hint ? <span className="mt-1 block text-[12px] text-ink-muted">{field.hint}</span> : null}
              </label>
            ))}
            <label className="block">
              <span className={ui.fieldLabel}>Tax ID type</span>
              <select
                value={draft.tax_id_type ?? ""}
                onChange={(event) => setDraft((current) => ({ ...current, tax_id_type: event.target.value }))}
                className={cn(ui.input, "mt-1.5")}
              >
                {TAX_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className={ui.fieldLabel}>Tax ID</span>
              <input
                type="text"
                value={draft.tax_id}
                onChange={(event) => setDraft((current) => ({ ...current, tax_id: event.target.value }))}
                placeholder="VAT NG0912345678"
                maxLength={200}
                className={cn(ui.input, "mt-1.5")}
              />
            </label>
          </div>

          {error ? <p role="alert" className={cn(ui.fieldError, "mt-3")}>{error}</p> : null}

          <div className="mt-5 flex items-center justify-end gap-2 border-t border-line pt-4">
            <button type="button" onClick={() => { setEditing(false); setError(null); }} className={ui.secondaryButton}>
              Cancel
            </button>
            <button type="submit" disabled={saving} className={ui.primaryButton}>
              {saving ? "Saving…" : "Save details"}
            </button>
          </div>
        </form>
      ) : hasSaved ? (
        <dl className="divide-y divide-line px-5 sm:px-6">
          <Row label="Legal name">{profile?.legal_name || <Unset />}</Row>
          <Row label="Invoice email">{profile?.email || <Unset />}</Row>
          <Row label="Address">
            {[profile?.address_line1, profile?.address_line2].filter(Boolean).length ? (
              <span className="block">
                <span className="block">{profile?.address_line1}</span>
                {profile?.address_line2 ? <span className="block">{profile.address_line2}</span> : null}
                <span className="block">
                  {[profile?.city, profile?.state_region, profile?.postal_code].filter(Boolean).join(", ")}
                </span>
                {profile?.country ? <span className="block">{profile.country}</span> : null}
              </span>
            ) : <Unset />}
          </Row>
          <Row label="Tax ID">
            {profile?.tax_id ? (
              <span>
                {profile.tax_id}
                {profile.tax_id_type ? <span className="ml-2 text-[12px] uppercase tracking-[0.04em] text-ink-muted">{profile.tax_id_type}</span> : null}
              </span>
            ) : <Unset />}
          </Row>
        </dl>
      ) : (
        <div className="px-5 py-5 sm:px-6">
          <p className="text-[13.5px] leading-6 text-ink-muted">
            No billing details saved yet, so your invoices say{" "}
            <strong className="font-semibold text-ink">{fallbackName || "your workspace name"}</strong>
            {fallbackEmail ? <> and are sent to <strong className="font-semibold text-ink">{fallbackEmail}</strong></> : null}.
            Add your registered entity and tax number to have them appear on future invoices.
          </p>
          <button
            type="button"
            onClick={() => { setDraft(toDraft(profile)); setEditing(true); }}
            className={cn(ui.primaryButton, "mt-4")}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            Add billing details
          </button>
        </div>
      )}

      <p className="flex items-start gap-2 border-t border-line bg-subtle px-5 py-3 text-[12px] leading-5 text-ink-muted sm:px-6">
        <Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Invoices already issued keep the details they were issued with — changing these never rewrites history.
      </p>
    </BillingSection>
  );
};

const Row: FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
    <dt className="text-[12.5px] text-ink-muted">{label}</dt>
    <dd className="min-w-0 text-[13.5px] leading-6 text-ink">{children}</dd>
  </div>
);

const Unset = () => <span className="text-ink-faint">Not set</span>;
