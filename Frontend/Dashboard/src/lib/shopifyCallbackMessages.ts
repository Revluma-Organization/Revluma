/**
 * Plain-language guidance for a Shopify connection the backend could not
 * complete. The callback returns `?shopify=error&reason=<code>&reference=<id>`;
 * the Integrations page shows this only after confirming the store is not in
 * fact connected (a reloaded success page lands here too and shows success).
 */
export type ShopifyCallbackReason =
  | "session_expired"
  | "session_replaced"
  | "shop_mismatch"
  | "already_processed"
  | "verification_unavailable"
  | "workspace_not_found"
  | "invalid_callback"
  | "connection_failed";

const MESSAGES: Record<ShopifyCallbackReason, { title: string; message: string }> = {
  session_expired: {
    title: "Shopify Connection Timed Out",
    message: "The approval took longer than 30 minutes or was finished in a different browser, so it could not be matched to your session. Nothing was changed. Click Connect Shopify to try again.",
  },
  session_replaced: {
    title: "A Newer Connection Was Started",
    message: "A newer Shopify connection was started in another tab, so this one was closed. Nothing was changed. Finish the newest one, or click Connect Shopify to start again.",
  },
  shop_mismatch: {
    title: "A Different Store Was Approved",
    message: "Shopify returned a different store from the one you started with. Nothing was changed. Check the store address and click Connect Shopify again.",
  },
  already_processed: {
    title: "This Approval Was Already Used",
    message: "This Shopify approval has already been processed. If your store is not shown as connected below, click Connect Shopify to try again.",
  },
  verification_unavailable: {
    title: "Could Not Verify Just Now",
    message: "Revluma could not verify the Shopify approval for a moment. Nothing was changed. Please try again in a minute.",
  },
  workspace_not_found: {
    title: "Workspace Not Found",
    message: "Your Revluma workspace could not be found for this account. Sign in again, then click Connect Shopify.",
  },
  invalid_callback: {
    title: "Shopify Response Not Verified",
    message: "The response from Shopify could not be verified, so nothing was saved. Start the connection again from Revluma.",
  },
  connection_failed: {
    title: "Connection Not Completed",
    message: "The Shopify connection could not be completed. Please try again. If it keeps happening, contact support with the reference below.",
  },
};

const REFERENCE = /^[0-9a-f-]{36}$/i;

export function shopifyCallbackFailure(reason: string | null, reference: string | null): { title: string; message: string } {
  const known = reason && Object.prototype.hasOwnProperty.call(MESSAGES, reason)
    ? MESSAGES[reason as ShopifyCallbackReason]
    : MESSAGES.connection_failed;
  const safeReference = reference && REFERENCE.test(reference) ? reference : null;
  return {
    title: known.title,
    message: safeReference ? `${known.message} Reference: ${safeReference}.` : known.message,
  };
}
