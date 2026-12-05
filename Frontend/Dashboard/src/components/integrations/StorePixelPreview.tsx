import { StorePixelCard } from "@/components/integrations/StorePixelCard";

/**
 * DEV-only harness for the Storefront insight card.
 *
 * The card lives behind auth on Integrations, so this renders one instance per
 * backend state. It exists because the card was previously only reachable inside
 * the "Shopify setup" diagnostics modal, and the way to keep a control
 * discoverable is to look at it directly.
 *
 * Each card asks `/funnel/pixel?store_id=preview-<state>`; the dev harness that
 * drives this page answers per store id.
 */

const STATES = ["not_installed", "awaiting_events", "active", "silent", "missing_scope"] as const;

export function StorePixelPreview() {
  return (
    <div className="min-h-screen bg-slate-100 p-6">
      <div className="mx-auto flex max-w-2xl flex-col gap-4">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
          Storefront insight — every state the backend can return
        </p>
        {STATES.map((state) => (
          <StorePixelCard
            key={state}
            storeId={`preview-${state}`}
            onReconnect={() => undefined}
          />
        ))}
      </div>
    </div>
  );
}

export default StorePixelPreview;
