import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  Lock,
  MailCheck,
  PackageX,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Finding } from "./types";

type CommerceActionType =
  | "url_redirect_create"
  | "discount_code_deactivate"
  | "discount_code_harden"
  | "product_update_description"
  | "checkout_recovery_trigger"
  | "product_visibility_update"
  | "shop_policy_publish";

type RecoveryDeliveryMode = "revluma_sequence" | "shopify_flow" | "klaviyo_webhook";
type VisibilityMode = "add_stockout_tag" | "set_draft";
type ShopPolicyType =
  | "REFUND_POLICY"
  | "PRIVACY_POLICY"
  | "TERMS_OF_SERVICE"
  | "SHIPPING_POLICY";

interface CombinesWithInput {
  orderDiscounts: boolean;
  productDiscounts: boolean;
  shippingDiscounts: boolean;
}

interface RedirectCandidate {
  path?: string;
  target?: string;
  label?: string;
  title?: string;
  kind?: string;
  reason?: string;
  score?: number;
}

interface PreviewPayload {
  action_type?: CommerceActionType;
  store_id?: string;
  product_id?: string;
  description?: string;
  path?: string;
  target?: string;
  match_reason?: string;
  target_candidates?: RedirectCandidate[];
  discount_id?: string;
  combines_with?: CombinesWithInput;
  ends_at?: string | null;
  usage_limit?: number | null;
  applies_once_per_customer?: boolean;
  cart_ids?: string[];
  delivery_mode?: RecoveryDeliveryMode;
  destination_url?: string | null;
  flow_event_name?: string | null;
  discount_pct?: number;
  mode?: VisibilityMode;
  tag?: string;
  policy_type?: ShopPolicyType;
  body?: string;
}

interface BackendSuggestion {
  finding_id?: string;
  finding_type?: string;
  action_type: CommerceActionType;
  label: string;
  rationale?: string;
  scope_required?: string;
  has_write_scope?: boolean;
  target_candidates?: RedirectCandidate[];
  match_reason?: string;
  preview_payload: PreviewPayload;
  alternatives?: BackendSuggestion[];
}

interface BackendActionRecord {
  id: string;
  action_type?: string;
  status: string;
  resource_id?: string | null;
  target_id?: string | null;
  confirmation_hash?: string | null;
  confirmation_expires_at?: string | null;
  error_code?: string | null;
  preview?: {
    title?: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    read_at?: string;
  } | null;
  provider_result?: Record<string, unknown> | null;
  rolled_back_at?: string | null;
}

function defaultActionChoice(finding: Finding): CommerceActionType {
  const fType = String(finding.type || "").toLowerCase();
  if (fType === "traffic_to_unavailable_products" || fType === "broken_internal_links") {
    return "url_redirect_create";
  }
  if (fType === "abandoned_checkout_recovery_gap" || fType === "abandoned_checkouts_open") {
    return "checkout_recovery_trigger";
  }
  if (fType === "inventory_stockouts" || fType === "demand_weighted_stockouts") {
    return "product_visibility_update";
  }
  if (fType === "store_policies_missing" || fType === "policy_catalogue_mismatch") {
    return "shop_policy_publish";
  }
  if (fType === "product_page_content_gap") {
    return "product_update_description";
  }

  const haystack = `${finding.type} ${finding.title} ${finding.recommendation?.step ?? ""}`.toLowerCase();
  if (haystack.includes("redirect") || haystack.includes("404") || haystack.includes("broken")) {
    return "url_redirect_create";
  }
  if (haystack.includes("abandoned") || haystack.includes("checkout") || haystack.includes("recovery")) {
    return "checkout_recovery_trigger";
  }
  if (haystack.includes("stockout") || haystack.includes("out-of-stock") || haystack.includes("out of stock")) {
    return "product_visibility_update";
  }
  if (haystack.includes("policy") || haystack.includes("policies") || haystack.includes("refund")) {
    return "shop_policy_publish";
  }
  if (haystack.includes("stack") || haystack.includes("combines")) {
    return "discount_code_harden";
  }
  if (haystack.includes("discount") || haystack.includes("margin") || haystack.includes("coupon")) {
    return "discount_code_deactivate";
  }
  return "product_update_description";
}

function defaultExpiryIso(hoursAhead = 24): string {
  const date = new Date(Date.now() + hoursAhead * 60 * 60 * 1000);
  return date.toISOString().slice(0, 16);
}

function errorCopy(err: unknown): string {
  if (err instanceof ApiError) {
    const body = err.body as { error_code?: string; code?: string; error?: string; message?: string } | undefined;
    const code = body?.error_code || body?.code;
    if (code === "COMMERCE_ACTIONS_DISABLED") {
      return "Preview only on this workspace: enable Shopify commerce actions to apply live edits.";
    }
    if (code === "REQUIRED_SCOPE_NOT_GRANTED") {
      return body?.error || "Re-authorize Shopify permissions so Revluma can apply this guardrail.";
    }
    if (
      code === "DISCOUNT_CHANGED_SINCE_PREVIEW" ||
      code === "PRODUCT_CHANGED_SINCE_PREVIEW" ||
      code === "POLICY_CHANGED_SINCE_PREVIEW"
    ) {
      return "Shopify state changed after preview was generated. Refresh the dry-run preview before applying.";
    }
    return body?.error || body?.message || err.message;
  }
  return err instanceof Error ? err.message : "Could not complete the Shopify action request.";
}

const ACTION_OPTIONS: ReadonlyArray<{ id: CommerceActionType; label: string }> = [
  { id: "discount_code_harden", label: "Harden Code Guardrails" },
  { id: "discount_code_deactivate", label: "Pause Discount Code" },
  { id: "url_redirect_create", label: "Create 404 Redirect" },
  { id: "product_update_description", label: "Update Product Copy" },
  { id: "checkout_recovery_trigger", label: "Trigger Checkout Recovery" },
  { id: "product_visibility_update", label: "Hide / Tag Stockout" },
  { id: "shop_policy_publish", label: "Publish Store Policy" },
];

export function ActionStudioCard({ finding }: { finding: Finding }) {
  const [suggestions, setSuggestions] = useState<BackendSuggestion[]>([]);
  const [actionsEnabled, setActionsEnabled] = useState<boolean>(true);
  const [activeType, setActiveType] = useState<CommerceActionType>(() => defaultActionChoice(finding));
  const [storeId, setStoreId] = useState<string>(() => finding.store_id || "");
  const [productId, setProductId] = useState<string>("");
  const [description, setDescription] = useState<string>(finding.recommendation?.step ?? "");
  const [pathInput, setPathInput] = useState<string>("/products/old-item");
  const [targetInput, setTargetInput] = useState<string>("/collections/featured");
  const [redirectCandidates, setRedirectCandidates] = useState<RedirectCandidate[]>([]);
  const [matchReason, setMatchReason] = useState<string | null>(null);
  const [discountCodeId, setDiscountCodeId] = useState<string>("");

  // Harden guardrails inputs
  const [combinesOrder, setCombinesOrder] = useState(false);
  const [combinesProduct, setCombinesProduct] = useState(false);
  const [combinesShipping, setCombinesShipping] = useState(false);
  const [endsAtLocal, setEndsAtLocal] = useState<string>(() => defaultExpiryIso(24));
  const [usageLimitInput, setUsageLimitInput] = useState<string>("25");
  const [oncePerCustomer, setOncePerCustomer] = useState(true);

  // Checkout recovery inputs
  const [cartIdsText, setCartIdsText] = useState<string>("");
  const [deliveryMode, setDeliveryMode] = useState<RecoveryDeliveryMode>("revluma_sequence");
  const [destinationUrl, setDestinationUrl] = useState<string>("");
  const [flowEventName, setFlowEventName] = useState<string>("revluma.checkout_recovery");
  const [discountPct, setDiscountPct] = useState<string>("0");

  // Product visibility inputs
  const [visibilityMode, setVisibilityMode] = useState<VisibilityMode>("add_stockout_tag");
  const [stockoutTag, setStockoutTag] = useState<string>("revluma-stockout");

  // Store policy inputs
  const [policyType, setPolicyType] = useState<ShopPolicyType>("REFUND_POLICY");
  const [policyBody, setPolicyBody] = useState<string>("");

  const [openComposer, setOpenComposer] = useState(false);
  const [busy, setBusy] = useState<"preview" | "execute" | "rollback" | "reconcile" | null>(null);
  const [actionRecord, setActionRecord] = useState<BackendActionRecord | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<string | null>(null);

  const hydrateFromSuggestion = (s: BackendSuggestion) => {
    setActiveType(s.action_type);
    const p = s.preview_payload || {};
    if (p.store_id) setStoreId(p.store_id);
    if (p.product_id) setProductId(p.product_id);
    if (p.description) setDescription(p.description);
    if (p.path) setPathInput(p.path);
    if (p.target) setTargetInput(p.target);
    const candidates = Array.isArray(s.target_candidates)
      ? s.target_candidates
      : Array.isArray(p.target_candidates)
        ? p.target_candidates
        : null;
    if (candidates) setRedirectCandidates(candidates);
    const reasonText = s.match_reason || p.match_reason;
    if (reasonText) setMatchReason(reasonText);
    if (p.discount_id) setDiscountCodeId(p.discount_id);
    if (p.combines_with) {
      setCombinesOrder(Boolean(p.combines_with.orderDiscounts));
      setCombinesProduct(Boolean(p.combines_with.productDiscounts));
      setCombinesShipping(Boolean(p.combines_with.shippingDiscounts));
    }
    if (p.ends_at) setEndsAtLocal(new Date(p.ends_at).toISOString().slice(0, 16));
    if (p.usage_limit != null) setUsageLimitInput(String(p.usage_limit));
    if (typeof p.applies_once_per_customer === "boolean") setOncePerCustomer(p.applies_once_per_customer);
    if (Array.isArray(p.cart_ids)) setCartIdsText(p.cart_ids.join(", "));
    if (p.delivery_mode) setDeliveryMode(p.delivery_mode);
    if (p.destination_url) setDestinationUrl(p.destination_url);
    if (p.flow_event_name) setFlowEventName(p.flow_event_name);
    if (p.discount_pct != null) setDiscountPct(String(p.discount_pct));
    if (p.mode) setVisibilityMode(p.mode);
    if (p.tag) setStockoutTag(p.tag);
    if (p.policy_type) setPolicyType(p.policy_type);
    if (p.body) setPolicyBody(p.body);
  };

  useEffect(() => {
    if (!openComposer) return;
    let active = true;
    const loadSuggestions = async () => {
      try {
        const res = await api.get<{
          success: boolean;
          actions_enabled?: boolean;
          store_id?: string | null;
          suggestions?: BackendSuggestion[];
        }>(`/commerce/actions/suggestions?finding_id=${encodeURIComponent(finding.id)}`);
        if (!active) return;
        const payload = res.data;
        if (typeof payload?.actions_enabled === "boolean") {
          setActionsEnabled(payload.actions_enabled);
        }
        if (payload?.store_id) setStoreId((prev) => prev || payload.store_id || "");

        const rawRows = Array.isArray(payload?.suggestions) ? payload.suggestions : [];
        const flattened: BackendSuggestion[] = [];
        for (const item of rawRows) {
          flattened.push(item);
          if (Array.isArray(item.alternatives)) {
            for (const alt of item.alternatives) flattened.push(alt);
          }
        }
        setSuggestions(flattened);

        const preferred =
          flattened.find((item) => item.action_type === defaultActionChoice(finding)) ?? flattened[0];
        if (preferred) {
          const p = preferred.preview_payload || {};
          setActiveType(preferred.action_type);
          if (p.store_id) setStoreId(p.store_id);
          if (p.product_id) setProductId(p.product_id);
          if (p.description) setDescription(p.description);
          if (p.path) setPathInput(p.path);
          if (p.target) setTargetInput(p.target);
          const candidates = Array.isArray(preferred.target_candidates)
            ? preferred.target_candidates
            : Array.isArray(p.target_candidates)
              ? p.target_candidates
              : null;
          if (candidates) setRedirectCandidates(candidates);
          const reasonText = preferred.match_reason || p.match_reason;
          if (reasonText) setMatchReason(reasonText);
          if (p.discount_id) setDiscountCodeId(p.discount_id);
          if (p.combines_with) {
            setCombinesOrder(Boolean(p.combines_with.orderDiscounts));
            setCombinesProduct(Boolean(p.combines_with.productDiscounts));
            setCombinesShipping(Boolean(p.combines_with.shippingDiscounts));
          }
          if (p.ends_at) setEndsAtLocal(new Date(p.ends_at).toISOString().slice(0, 16));
          if (p.usage_limit != null) setUsageLimitInput(String(p.usage_limit));
          if (typeof p.applies_once_per_customer === "boolean") setOncePerCustomer(p.applies_once_per_customer);
          if (Array.isArray(p.cart_ids)) setCartIdsText(p.cart_ids.join(", "));
          if (p.delivery_mode) setDeliveryMode(p.delivery_mode);
          if (p.destination_url) setDestinationUrl(p.destination_url);
          if (p.flow_event_name) setFlowEventName(p.flow_event_name);
          if (p.discount_pct != null) setDiscountPct(String(p.discount_pct));
          if (p.mode) setVisibilityMode(p.mode);
          if (p.tag) setStockoutTag(p.tag);
          if (p.policy_type) setPolicyType(p.policy_type);
          if (p.body) setPolicyBody(p.body);
        }
      } catch {
        // Silent fallback: manual inputs stay editable when store hasn't synced suggestions yet
      }
    };
    void loadSuggestions();
    return () => {
      active = false;
    };
  }, [finding, openComposer]);

  const handlePreview = async () => {
    setBusy("preview");
    setErrorNote(null);
    setStatusNote(null);
    setActionRecord(null);

    const idempotencyKey = `rev-${finding.id.slice(0, 8)}-${Date.now()}`;
    const payload: Record<string, unknown> = {
      action_type: activeType,
      store_id: storeId.trim(),
      idempotency_key: idempotencyKey,
    };

    if (activeType === "product_update_description") {
      const pid = productId.trim();
      payload.product_id = /^\d+$/.test(pid) ? `gid://shopify/Product/${pid}` : pid;
      payload.description = description;
    } else if (activeType === "url_redirect_create") {
      payload.path = pathInput.trim();
      payload.target = targetInput.trim();
    } else if (activeType === "discount_code_deactivate") {
      payload.discount_id = discountCodeId.trim();
    } else if (activeType === "discount_code_harden") {
      payload.discount_id = discountCodeId.trim();
      payload.combines_with = {
        orderDiscounts: combinesOrder,
        productDiscounts: combinesProduct,
        shippingDiscounts: combinesShipping,
      };
      payload.ends_at = endsAtLocal.trim() ? new Date(endsAtLocal).toISOString() : null;
      payload.usage_limit = usageLimitInput.trim() ? Number(usageLimitInput.trim()) : null;
      payload.applies_once_per_customer = oncePerCustomer;
    } else if (activeType === "checkout_recovery_trigger") {
      payload.cart_ids = cartIdsText
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      payload.delivery_mode = deliveryMode;
      payload.discount_pct = Number(discountPct || 0);
      if (deliveryMode !== "revluma_sequence") {
        payload.destination_url = destinationUrl.trim();
        payload.flow_event_name = flowEventName.trim() || "revluma.checkout_recovery";
      }
    } else if (activeType === "product_visibility_update") {
      const pid = productId.trim();
      payload.product_id = /^\d+$/.test(pid) ? `gid://shopify/Product/${pid}` : pid;
      payload.mode = visibilityMode;
      if (visibilityMode === "add_stockout_tag") {
        payload.tag = stockoutTag.trim() || "revluma-stockout";
      }
    } else if (activeType === "shop_policy_publish") {
      payload.policy_type = policyType;
      payload.body = policyBody;
    }

    try {
      const res = await api.post<{ success: boolean; action?: BackendActionRecord }>(
        "/commerce/actions/preview",
        payload,
      );
      if (res.data?.action) {
        setActionRecord(res.data.action);
        setStatusNote("Before/after diff verified against live Shopify state.");
      }
    } catch (err) {
      setErrorNote(errorCopy(err));
    } finally {
      setBusy(null);
    }
  };

  const handleConfirm = async () => {
    if (!actionRecord?.id || !actionRecord.confirmation_hash) return;
    setBusy("execute");
    setErrorNote(null);
    setStatusNote(null);
    try {
      const res = await api.post<{ success: boolean; action?: BackendActionRecord }>(
        `/commerce/actions/${encodeURIComponent(actionRecord.id)}/confirm`,
        {
          confirmation_hash: actionRecord.confirmation_hash,
        },
      );
      if (res.data?.action) {
        setActionRecord(res.data.action);
        if (res.data.action.status === "executed") {
          setStatusNote("Guardrail applied to Shopify. Full prior snapshot saved for 1-click rollback.");
        } else if (res.data.action.status === "execution_uncertain") {
          setErrorNote("Shopify response was ambiguous. Click Reconcile Live State to check safely without double-writing.");
        } else if (res.data.action.status === "failed") {
          setErrorNote(`Shopify rejected this change (${res.data.action.error_code || "userErrors"}).`);
        }
      }
    } catch (err) {
      setErrorNote(errorCopy(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async () => {
    if (!actionRecord?.id || !actionRecord.confirmation_hash) return;
    setBusy("rollback");
    setErrorNote(null);
    try {
      const res = await api.post<{ success: boolean; action?: BackendActionRecord }>(
        `/commerce/actions/${encodeURIComponent(actionRecord.id)}/rollback`,
        { confirmation_hash: actionRecord.confirmation_hash },
      );
      if (res.data?.action) {
        setActionRecord(res.data.action);
        if (res.data.action.status === "rolled_back") {
          setStatusNote("Rolled back cleanly in Shopify to the prior snapshot.");
        }
      }
    } catch (err) {
      setErrorNote(errorCopy(err));
    } finally {
      setBusy(null);
    }
  };

  const handleReconcile = async () => {
    if (!actionRecord?.id) return;
    setBusy("reconcile");
    setErrorNote(null);
    try {
      const res = await api.post<{ success: boolean; action?: BackendActionRecord }>(
        `/commerce/actions/${encodeURIComponent(actionRecord.id)}/reconcile`,
        {},
      );
      if (res.data?.action) {
        setActionRecord(res.data.action);
        setStatusNote(`Reconciled live Shopify state: ${res.data.action.status}.`);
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

  const matchedSuggestion = suggestions.find((item) => item.action_type === activeType);
  const canConfirm =
    actionRecord?.status === "awaiting_confirmation" && Boolean(actionRecord.confirmation_hash);
  const canRollback =
    (actionRecord?.status === "executed" || actionRecord?.status === "rollback_failed") &&
    Boolean(actionRecord.confirmation_hash);
  const isUncertain =
    actionRecord?.status === "execution_uncertain" || actionRecord?.status === "rollback_uncertain";

  return (
    <div className="mt-3 space-y-3 border-t border-white/15 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-band-accent">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          Action Studio (Preview + 1-Click Rollback)
        </span>
        <button
          type="button"
          onClick={() => setOpenComposer(false)}
          className="text-[11px] font-medium text-band-faint hover:text-white"
        >
          Collapse
        </button>
      </div>

      {!actionsEnabled && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-300/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-100">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Safe Preview Mode active: dry-run diff runs against live Shopify data; mutations require commerce actions enabled.</span>
        </div>
      )}

      {/* Action selector covering all 7 deterministic Move 4 fixes */}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {ACTION_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => {
              const s = suggestions.find((item) => item.action_type === option.id);
              if (s) hydrateFromSuggestion(s);
              else setActiveType(option.id);
              setActionRecord(null);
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

      {matchedSuggestion?.rationale && (
        <p className="text-[11px] text-band-faint">{matchedSuggestion.rationale}</p>
      )}

      {matchedSuggestion?.has_write_scope === false && matchedSuggestion?.scope_required && (
        <p className="rounded-md border border-amber-300/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-100">
          Requires Shopify scope <span className="font-mono">{matchedSuggestion.scope_required}</span> to apply live; dry-run diff works immediately.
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
          <div className="space-y-2">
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

            {redirectCandidates.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-white/15 bg-black/20 p-2.5">
                <p className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-band-accent">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  Smart Redirect Engine Matches
                </p>
                {matchReason && <p className="text-[11px] text-band-faint">{matchReason}</p>}
                <div className="flex flex-wrap gap-1.5">
                  {redirectCandidates.map((cand) => {
                    const dest = cand.path || cand.target || "";
                    const label = cand.label || cand.title || dest;
                    if (!dest) return null;
                    return (
                      <button
                        key={dest}
                        type="button"
                        onClick={() => {
                          setTargetInput(dest);
                          if (cand.reason) setMatchReason(cand.reason);
                        }}
                        className={cn(
                          "rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
                          targetInput === dest
                            ? "border-emerald-300/60 bg-emerald-500/20 text-emerald-100"
                            : "border-white/15 bg-white/5 text-white/80 hover:bg-white/10",
                        )}
                      >
                        {label} ({dest})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {(activeType === "discount_code_deactivate" || activeType === "discount_code_harden") && (
          <input
            type="text"
            value={discountCodeId}
            onChange={(e) => setDiscountCodeId(e.target.value)}
            placeholder="gid://shopify/DiscountCodeNode/..."
            aria-label="Shopify discount code ID"
            className="w-full rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 font-mono text-[12px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
          />
        )}

        {activeType === "discount_code_harden" && (
          <div className="space-y-2 rounded-lg border border-white/15 bg-black/20 p-2.5 text-[11px] text-white/90">
            <p className="flex items-center gap-1.5 font-semibold text-white">
              <Lock className="h-3 w-3 text-band-spark" aria-hidden="true" />
              Stacking & Expiry Guardrails
            </p>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={combinesOrder}
                  onChange={(e) => setCombinesOrder(e.target.checked)}
                />
                <span>Stack order discounts</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={combinesProduct}
                  onChange={(e) => setCombinesProduct(e.target.checked)}
                />
                <span>Stack product discounts</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={combinesShipping}
                  onChange={(e) => setCombinesShipping(e.target.checked)}
                />
                <span>Stack free shipping</span>
              </label>
            </div>
            <div className="grid gap-2 pt-1 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-[10.5px] text-band-faint">End date (ISO/local)</span>
                <input
                  type="datetime-local"
                  value={endsAtLocal}
                  onChange={(e) => setEndsAtLocal(e.target.value)}
                  aria-label="Discount end date"
                  className="w-full rounded-md border border-white/20 bg-black/30 px-2 py-1 font-mono text-[11px] text-white focus:border-white/50 focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[10.5px] text-band-faint">Usage limit cap</span>
                <input
                  type="number"
                  min={1}
                  max={1000000}
                  value={usageLimitInput}
                  onChange={(e) => setUsageLimitInput(e.target.value)}
                  placeholder="25"
                  aria-label="Discount usage limit"
                  className="w-full rounded-md border border-white/20 bg-black/30 px-2 py-1 font-mono text-[11px] text-white focus:border-white/50 focus:outline-none"
                />
              </label>
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 pt-0.5">
              <input
                type="checkbox"
                checked={oncePerCustomer}
                onChange={(e) => setOncePerCustomer(e.target.checked)}
              />
              <span>Limit to 1 use per customer</span>
            </label>
          </div>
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

        {activeType === "checkout_recovery_trigger" && (
          <div className="space-y-2 rounded-lg border border-white/15 bg-black/20 p-2.5 text-[11px] text-white/90">
            <p className="flex items-center gap-1.5 font-semibold text-white">
              <MailCheck className="h-3.5 w-3.5 text-band-spark" aria-hidden="true" />
              Checkout Recovery Orchestration
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-[10.5px] text-band-faint">Delivery channel</span>
                <select
                  value={deliveryMode}
                  onChange={(e) => setDeliveryMode(e.target.value as RecoveryDeliveryMode)}
                  aria-label="Recovery delivery mode"
                  className="w-full rounded-md border border-white/20 bg-black/40 px-2 py-1.5 text-[11.5px] text-white focus:border-white/50 focus:outline-none"
                >
                  <option value="revluma_sequence">Revluma Sequence (consent-checked)</option>
                  <option value="shopify_flow">Shopify Flow HTTPS Trigger</option>
                  <option value="klaviyo_webhook">Klaviyo Flow HTTPS Webhook</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[10.5px] text-band-faint">Optional incentive % (0–20)</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={discountPct}
                  onChange={(e) => setDiscountPct(e.target.value)}
                  aria-label="Recovery discount percent"
                  className="w-full rounded-md border border-white/20 bg-black/30 px-2 py-1 font-mono text-[11.5px] text-white focus:border-white/50 focus:outline-none"
                />
              </label>
            </div>

            {deliveryMode !== "revluma_sequence" && (
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="url"
                  value={destinationUrl}
                  onChange={(e) => setDestinationUrl(e.target.value)}
                  placeholder="https://..."
                  aria-label="Webhook HTTPS URL"
                  className="w-full rounded-md border border-white/20 bg-black/30 px-2.5 py-1.5 font-mono text-[11.5px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
                />
                <input
                  type="text"
                  value={flowEventName}
                  onChange={(e) => setFlowEventName(e.target.value)}
                  placeholder="revluma.checkout_recovery"
                  aria-label="Flow event name"
                  className="w-full rounded-md border border-white/20 bg-black/30 px-2.5 py-1.5 font-mono text-[11.5px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
                />
              </div>
            )}

            <label className="block space-y-1">
              <span className="text-[10.5px] text-band-faint">Abandoned cart IDs (comma-separated UUIDs)</span>
              <input
                type="text"
                value={cartIdsText}
                onChange={(e) => setCartIdsText(e.target.value)}
                placeholder="uuid-1, uuid-2..."
                aria-label="Abandoned cart IDs"
                className="w-full rounded-md border border-white/20 bg-black/30 px-2.5 py-1.5 font-mono text-[11px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
              />
            </label>
          </div>
        )}

        {activeType === "product_visibility_update" && (
          <div className="space-y-2 rounded-lg border border-white/15 bg-black/20 p-2.5 text-[11px] text-white/90">
            <p className="flex items-center gap-1.5 font-semibold text-white">
              <PackageX className="h-3.5 w-3.5 text-band-spark" aria-hidden="true" />
              Stockout Visibility Control
            </p>
            <input
              type="text"
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              placeholder="Shopify Product ID or gid://shopify/Product/..."
              aria-label="Stockout product ID"
              className="w-full rounded-md border border-white/20 bg-black/30 px-2.5 py-1.5 font-mono text-[11.5px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                value={visibilityMode}
                onChange={(e) => setVisibilityMode(e.target.value as VisibilityMode)}
                aria-label="Visibility update mode"
                className="w-full rounded-md border border-white/20 bg-black/40 px-2 py-1.5 text-[11.5px] text-white focus:border-white/50 focus:outline-none"
              >
                <option value="add_stockout_tag">Tag out-of-stock (exclude smart collections)</option>
                <option value="set_draft">Set product status to DRAFT</option>
              </select>
              {visibilityMode === "add_stockout_tag" && (
                <input
                  type="text"
                  value={stockoutTag}
                  onChange={(e) => setStockoutTag(e.target.value)}
                  placeholder="revluma-stockout"
                  aria-label="Stockout tag"
                  className="w-full rounded-md border border-white/20 bg-black/30 px-2.5 py-1.5 font-mono text-[11.5px] text-white focus:border-white/50 focus:outline-none"
                />
              )}
            </div>
          </div>
        )}

        {activeType === "shop_policy_publish" && (
          <div className="space-y-2 rounded-lg border border-white/15 bg-black/20 p-2.5 text-[11px] text-white/90">
            <p className="flex items-center gap-1.5 font-semibold text-white">
              <FileText className="h-3.5 w-3.5 text-band-spark" aria-hidden="true" />
              Store Legal Policy Draft
            </p>
            <select
              value={policyType}
              onChange={(e) => setPolicyType(e.target.value as ShopPolicyType)}
              aria-label="Shop policy type"
              className="w-full rounded-md border border-white/20 bg-black/40 px-2 py-1.5 text-[11.5px] text-white focus:border-white/50 focus:outline-none"
            >
              <option value="REFUND_POLICY">Refund &amp; Returns Policy</option>
              <option value="SHIPPING_POLICY">Shipping Policy</option>
              <option value="PRIVACY_POLICY">Privacy Policy</option>
              <option value="TERMS_OF_SERVICE">Terms of Service</option>
            </select>
            <textarea
              rows={4}
              value={policyBody}
              onChange={(e) => setPolicyBody(e.target.value)}
              placeholder="Policy text to publish to Shopify..."
              aria-label="Policy body text"
              className="w-full rounded-md border border-white/20 bg-black/30 px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Preview Diff */}
      {actionRecord?.preview && (
        <div className="rounded-lg border border-white/20 bg-black/30 p-3 text-[11.5px]">
          <p className="font-semibold text-white">
            Verified Diff Preview{actionRecord.preview.title ? ` — ${actionRecord.preview.title}` : ""}
          </p>
          <p className="mt-1 text-band-faint">
            Before:{" "}
            <span className="font-mono text-white/80">
              {JSON.stringify(actionRecord.preview.before ?? null)}
            </span>
          </p>
          <p className="mt-0.5 text-emerald-200">
            After:{" "}
            <span className="font-mono text-emerald-100">
              {JSON.stringify(actionRecord.preview.after ?? null)}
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
          onClick={() => void handlePreview()}
          disabled={busy !== null}
          className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-white/20 disabled:opacity-50"
        >
          {busy === "preview" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{actionRecord ? "Refresh Preview" : "Run Dry-Run Preview"}</span>
        </button>

        {canConfirm && (
          <button
            type="button"
            onClick={() => void handleConfirm()}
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

        {canRollback && (
          <button
            type="button"
            onClick={() => void handleRollback()}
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

        {isUncertain && (
          <button
            type="button"
            onClick={() => void handleReconcile()}
            disabled={busy !== null}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-sky-300/40 bg-sky-500/20 px-3 py-1.5 text-[12px] font-semibold text-sky-100 transition-colors hover:bg-sky-500/30 disabled:opacity-50"
          >
            {busy === "reconcile" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Reconcile Live State</span>
          </button>
        )}
      </div>
    </div>
  );
}
