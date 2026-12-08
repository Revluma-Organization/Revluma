import { useEffect, useState } from "react";
import { CheckCircle2, Eye, Loader2, RotateCcw, ShieldCheck, Wand2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Finding } from "./types";

interface SuggestedAction {
  actionType: "product_update_description" | "url_redirect_create" | "discount_code_deactivate";
  label: string;
  description: string;
  reversible: boolean;
  requiresConfirmation: boolean;
  defaultInput: {
    storeId: string;
    productId?: string;
    description?: string;
    path?: string;
    target?: string;
    discountCodeId?: string;
  };
}

interface PreviewReceipt {
  id: string;
  status: string;
  confirm_token?: string | null;
  action_hash?: string;
  expires_at?: string;
  diff?: {
    field?: string;
    before?: unknown;
    after?: unknown;
    note?: string;
  };
  reversible?: boolean;
}

interface ExecutionReceipt {
  id: string;
  status: string;
  target_id?: string | null;
  rolled_back_at?: string | null;
  rollback_note?: string | null;
}

function defaultActionChoice(finding: Finding): SuggestedAction["actionType"] {
  const haystack = `${finding.type} ${finding.title} ${finding.recommendation?.step ?? ""}`.toLowerCase();
  if (haystack.includes("redirect") || haystack.includes("404") || haystack.includes("broken")) {
    return "url_redirect_create";
  }
  if (haystack.includes("discount") || haystack.includes("margin") || haystack.includes("coupon")) {
    return "discount_code_deactivate";
  }
  return "product_update_description";
}

function errorCopy(err: unknown): string {
  if (err instanceof ApiError) {
    const body = err.body as { code?: string; error?: string; message?: string } | undefined;
    if (body?.code === "COMMERCE_ACTIONS_DISABLED") {
      return "Preview only on this workspace: enable Shopify commerce actions to apply live edits.";
    }
    return body?.error || body?.message || err.message;
  }
  return err instanceof Error ? err.message : "Could not complete the Shopify action request.";
}

export function ActionStudioCard({ finding }: { finding: Finding }) {
  const [suggestions, setSuggestions] = useState<SuggestedAction[]>([]);
  const [activeType, setActiveType] = useState<SuggestedAction["actionType"]>(() =>
    defaultActionChoice(finding),
  );
  const [storeId, setStoreId] = useState<string>("");
  const [productId, setProductId] = useState<string>("");
  const [description, setDescription] = useState<string>(finding.recommendation?.step ?? "");
  const [pathInput, setPathInput] = useState<string>("/products/old-item");
  const [targetInput, setTargetInput] = useState<string>("/collections/featured");
  const [discountCodeId, setDiscountCodeId] = useState<string>("");
  const [openComposer, setOpenComposer] = useState(false);

  const [busy, setBusy] = useState<"preview" | "execute" | "rollback" | null>(null);
  const [preview, setPreview] = useState<PreviewReceipt | null>(null);
  const [executed, setExecuted] = useState<ExecutionReceipt | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<string | null>(null);

  useEffect(() => {
    if (!openComposer) return;
    let active = true;
    const loadSuggestions = async () => {
      try {
        const res = await api.get<{
          success: boolean;
          data?: { storeId?: string; suggestions?: SuggestedAction[] };
        }>(`/commerce/actions/suggestions?findingId=${encodeURIComponent(finding.id)}`);
        if (!active || !res.data?.data) return;
        const rows = res.data.data.suggestions ?? [];
        setSuggestions(rows);
        if (res.data.data.storeId) setStoreId(res.data.data.storeId);
        const match = rows.find((item) => item.actionType === defaultActionChoice(finding)) ?? rows[0];
        if (match) {
          setActiveType(match.actionType);
          if (match.defaultInput.storeId) setStoreId(match.defaultInput.storeId);
          if (match.defaultInput.productId) setProductId(match.defaultInput.productId);
          if (match.defaultInput.description) setDescription(match.defaultInput.description);
          if (match.defaultInput.path) setPathInput(match.defaultInput.path);
          if (match.defaultInput.target) setTargetInput(match.defaultInput.target);
          if (match.defaultInput.discountCodeId) setDiscountCodeId(match.defaultInput.discountCodeId);
        }
      } catch {
        // Silent fallback: catalog & form still work when the store isn't ready for write suggestions yet.
      }
    };
    void loadSuggestions();
    return () => {
      active = false;
    };
  }, [finding.id, openComposer]);

  const handlePreview = async () => {
    setBusy("preview");
    setErrorNote(null);
    setStatusNote(null);
    setExecuted(null);

    const idempotencyKey = `rev-${finding.id.slice(0, 8)}-${Date.now()}`;
    const payload: Record<string, unknown> = {
      actionType: activeType,
      storeId: storeId.trim(),
      idempotencyKey,
      findingId: finding.id,
    };

    if (activeType === "product_update_description") {
      payload.productId = productId.trim();
      payload.description = description;
    } else if (activeType === "url_redirect_create") {
      payload.path = pathInput.trim();
      payload.target = targetInput.trim();
    } else if (activeType === "discount_code_deactivate") {
      payload.discountCodeId = discountCodeId.trim();
    }

    try {
      const res = await api.post<{ success: boolean; data?: PreviewReceipt }>(
        "/commerce/actions/preview",
        payload,
      );
      if (res.data?.data) {
        setPreview(res.data.data);
        setStatusNote("Before/after diff verified against live Shopify state.");
      }
    } catch (err) {
      setErrorNote(errorCopy(err));
    } finally {
      setBusy(null);
    }
  };

  const handleExecute = async () => {
    if (!preview?.id || !preview.confirm_token) return;
    setBusy("execute");
    setErrorNote(null);
    setStatusNote(null);
    try {
      const res = await api.post<{ success: boolean; data?: ExecutionReceipt }>(
        "/commerce/actions/execute",
        {
          requestId: preview.id,
          confirmToken: preview.confirm_token,
        },
      );
      if (res.data?.data) {
        setExecuted(res.data.data);
        setStatusNote("Change applied to Shopify. Instant rollback snapshot stored.");
      }
    } catch (err) {
      setErrorNote(errorCopy(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async () => {
    const targetRequestId = executed?.id || preview?.id;
    if (!targetRequestId) return;
    setBusy("rollback");
    setErrorNote(null);
    try {
      const res = await api.post<{ success: boolean; data?: ExecutionReceipt }>(
        `/commerce/actions/${encodeURIComponent(targetRequestId)}/rollback`,
        {},
      );
      if (res.data?.data) {
        setExecuted(res.data.data);
        setStatusNote("Rolled back cleanly in Shopify to the prior state.");
      }
    } catch (err) {
      setErrorNote(errorCopy(err));
    } finally {
      setBusy(null);
    }
  };

  if (!openComposer) {
    return (
      <div className="mt-3 border-t border-white/15 pt-3">
        <button
          type="button"
          onClick={() => setOpenComposer(true)}
          className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg bg-white/15 px-3.5 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-white/25"
        >
          <Wand2 className="h-3.5 w-3.5 text-band-spark" aria-hidden="true" />
          <span>Preview 1-Click Fix</span>
        </button>
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-3 border-t border-white/15 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-band-accent">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          Action Studio (Preview + Rollback)
        </span>
        <button
          type="button"
          onClick={() => setOpenComposer(false)}
          className="text-[11px] font-medium text-band-faint hover:text-white"
        >
          Collapse
        </button>
      </div>

      {/* Action selector */}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
        {[
          { id: "url_redirect_create" as const, label: "Create 404 Redirect" },
          { id: "discount_code_deactivate" as const, label: "Pause Discount" },
          { id: "product_update_description" as const, label: "Update Copy" },
        ].map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => {
              setActiveType(option.id);
              setPreview(null);
              setExecuted(null);
              setErrorNote(null);
              setStatusNote(null);
            }}
            className={cn(
              "rounded-lg border px-2.5 py-1.5 text-left text-[11.5px] font-semibold transition-colors",
              activeType === option.id
                ? "border-white/50 bg-white/20 text-white"
                : "border-white/10 bg-white/5 text-band-body hover:bg-white/10",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>

      {suggestions.length > 0 && (
        <p className="text-[11px] text-band-faint">
          {suggestions.find((item) => item.actionType === activeType)?.description}
        </p>
      )}

      {/* Compact typed inputs matching backend policy */}
      <div className="space-y-2">
        {!storeId && (
          <input
            type="text"
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
            placeholder="Store ID (UUID)"
            aria-label="Store ID"
            className="w-full rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 text-[12px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
          />
        )}

        {activeType === "url_redirect_create" && (
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="/products/old-item"
              aria-label="Broken path"
              className="w-full rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 font-mono text-[12px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
            />
            <input
              type="text"
              value={targetInput}
              onChange={(e) => setTargetInput(e.target.value)}
              placeholder="/collections/featured"
              aria-label="Redirect destination"
              className="w-full rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 font-mono text-[12px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
            />
          </div>
        )}

        {activeType === "discount_code_deactivate" && (
          <input
            type="text"
            value={discountCodeId}
            onChange={(e) => setDiscountCodeId(e.target.value)}
            placeholder="gid://shopify/DiscountCodeNode/..."
            aria-label="Shopify discount code ID"
            className="w-full rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 font-mono text-[12px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
          />
        )}

        {activeType === "product_update_description" && (
          <div className="space-y-2">
            <input
              type="text"
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              placeholder="Shopify Product ID or gid://shopify/Product/..."
              aria-label="Shopify product ID"
              className="w-full rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 font-mono text-[12px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
            />
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Updated product copy..."
              aria-label="New product description"
              className="w-full rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 text-[12px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Preview Diff */}
      {preview?.diff && (
        <div className="rounded-lg border border-white/20 bg-black/30 p-3 text-[11.5px]">
          <p className="font-semibold text-white">Verified Diff Preview</p>
          <p className="mt-1 text-band-faint">
            Before:{" "}
            <span className="font-mono text-white/80">
              {JSON.stringify(preview.diff.before ?? null)}
            </span>
          </p>
          <p className="mt-0.5 text-emerald-200">
            After:{" "}
            <span className="font-mono text-emerald-100">
              {JSON.stringify(preview.diff.after ?? null)}
            </span>
          </p>
        </div>
      )}

      {statusNote && (
        <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{statusNote}</span>
        </p>
      )}
      {errorNote && (
        <p role="alert" className="rounded-lg border border-rose-400/40 bg-rose-950/50 px-2.5 py-2 text-[11.5px] text-rose-100">
          {errorNote}
        </p>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handlePreview}
          disabled={busy !== null}
          className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-white/20 disabled:opacity-50"
        >
          {busy === "preview" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{preview ? "Refresh Preview" : "Run Dry-Run Preview"}</span>
        </button>

        {preview?.confirm_token && !executed && (
          <button
            type="button"
            onClick={handleExecute}
            disabled={busy !== null}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-[12px] font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
          >
            {busy === "execute" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Approve & Apply to Shopify</span>
          </button>
        )}

        {executed && executed.status !== "rolled_back" && (
          <button
            type="button"
            onClick={handleRollback}
            disabled={busy !== null}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-amber-300/40 bg-amber-500/20 px-3 py-1.5 text-[12px] font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:opacity-50"
          >
            {busy === "rollback" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Undo / Rollback</span>
          </button>
        )}
      </div>
    </div>
  );
}
