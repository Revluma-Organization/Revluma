/**
 * Shopify App Bridge v4 integration helpers.
 *
 * Keeps embedded Shopify Admin launches, ID token exchange, third-party-cookie
 * refresh fallback, and top-level billing confirmation redirects working both
 * inside Shopify Admin iframes and on standalone Revluma tabs.
 */

const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
const SESSION_KEYS = {
  embedded: "rv_shopify_embedded",
  shop: "rv_shopify_shop",
  host: "rv_shopify_host",
} as const;

export interface ShopifyEmbeddedContext {
  embedded: boolean;
  shop: string | null;
  host: string | null;
  idToken: string | null;
  chargeId: string | null;
}

interface ShopifyGlobal {
  idToken?: () => Promise<string>;
}

function getShopifyGlobal(): ShopifyGlobal | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { shopify?: ShopifyGlobal }).shopify;
}

export function isInIframe(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function validShopDomain(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().toLowerCase();
  return SHOP_DOMAIN_RE.test(cleaned) ? cleaned : null;
}

export function readShopifyContext(search?: string): ShopifyEmbeddedContext {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  const params = new URLSearchParams(rawSearch);

  const queryShop = validShopDomain(params.get("shop"));
  const queryHost = params.get("host")?.trim() || null;
  const queryEmbedded = params.get("embedded") === "1";
  const idToken = params.get("id_token")?.trim() || null;
  const chargeId = params.get("charge_id")?.trim() || null;

  let storedEmbedded = false;
  let storedShop: string | null = null;
  let storedHost: string | null = null;
  try {
    storedEmbedded = sessionStorage.getItem(SESSION_KEYS.embedded) === "1";
    storedShop = validShopDomain(sessionStorage.getItem(SESSION_KEYS.shop));
    storedHost = sessionStorage.getItem(SESSION_KEYS.host) || null;
  } catch {
    // Storage unavailable in restricted private browsing modes.
  }

  const shop = queryShop || storedShop;
  const host = queryHost || storedHost;
  const hasAppBridge = Boolean(getShopifyGlobal()?.idToken);
  const embeddedPath = typeof window !== "undefined" && window.location.pathname.startsWith("/embedded");
  const embedded = Boolean(
    queryEmbedded ||
      embeddedPath ||
      (queryShop && (queryHost || idToken)) ||
      (hasAppBridge && isInIframe()) ||
      (storedEmbedded && isInIframe()),
  );

  return { embedded, shop, host, idToken, chargeId };
}

export function persistShopifyContext(ctx: Pick<ShopifyEmbeddedContext, "embedded" | "shop" | "host">): void {
  if (typeof window === "undefined") return;
  const apiKey = (import.meta.env.VITE_SHOPIFY_API_KEY as string | undefined)?.trim();
  if (apiKey) {
    const meta = document.querySelector('meta[name="shopify-api-key"]');
    if (meta && !meta.getAttribute("content")) {
      meta.setAttribute("content", apiKey);
    }
  }
  try {
    if (ctx.embedded) sessionStorage.setItem(SESSION_KEYS.embedded, "1");
    if (ctx.shop) sessionStorage.setItem(SESSION_KEYS.shop, ctx.shop);
    if (ctx.host) sessionStorage.setItem(SESSION_KEYS.host, ctx.host);
  } catch {
    // ignore storage failures
  }
}

export function isShopifyEmbedded(search?: string): boolean {
  return readShopifyContext(search).embedded;
}

export async function obtainShopifyIdToken(search?: string): Promise<string | null> {
  const ctx = readShopifyContext(search);
  const shopify = getShopifyGlobal();
  if (shopify?.idToken) {
    try {
      const token = await shopify.idToken();
      if (typeof token === "string" && token.split(".").length === 3) {
        return token;
      }
    } catch {
      // Fall back to query id_token if present.
    }
  }
  if (ctx.idToken && ctx.idToken.split(".").length === 3) {
    return ctx.idToken;
  }
  return null;
}

export function stripTransientShopifyLaunchParams(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of ["id_token", "hmac", "signature", "timestamp", "session", "locale"]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (changed) {
    const nextSearch = url.searchParams.toString();
    const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    window.history.replaceState(null, "", nextUrl);
  }
}

export interface ShopifySessionExchangeResult {
  access_token: string;
  active_organization_id: string;
  role: string;
  auto_provisioned?: boolean;
  user: {
    id: string;
    email: string;
    full_name: string;
    active_organization_id?: string | null;
    email_verified?: boolean;
    onboarding_completed?: boolean;
    profile_picture_url?: string | null;
  };
  store?: {
    id: string;
    shop_domain: string;
    sync_status?: string | null;
  };
}

export async function requestShopifySessionExchange(
  apiBaseUrl: string,
  search?: string,
): Promise<ShopifySessionExchangeResult | null> {
  const ctx = readShopifyContext(search);
  persistShopifyContext(ctx);
  const idToken = await obtainShopifyIdToken(search);
  if (!idToken) return null;

  const response = await fetch(`${apiBaseUrl}/shopify/session-exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({
      id_token: idToken,
      ...(ctx.shop ? { shop: ctx.shop } : {}),
      ...(ctx.host ? { host: ctx.host } : {}),
    }),
  });
  if (!response.ok) return null;
  const payload = (await response.json()) as {
    success?: boolean;
    data?: ShopifySessionExchangeResult;
  };
  if (!payload?.success || !payload?.data?.access_token || !payload?.data?.user) {
    return null;
  }
  stripTransientShopifyLaunchParams();
  return payload.data;
}

/**
 * Safely navigate to Shopify Admin / Shopify Billing confirmation URLs.
 * Inside an embedded Shopify Admin iframe, App Bridge v4 intercepts
 * `window.open(url, '_top')` to exit the iframe cleanly.
 */
export function navigateTopOrAppBridge(url: string): void {
  if (typeof window === "undefined") return;
  let parsed: URL;
  try {
    parsed = new URL(url, window.location.origin);
  } catch {
    return;
  }
  const allowHttp =
    !import.meta.env.PROD &&
    ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    return;
  }

  const target = parsed.toString();
  if (isShopifyEmbedded()) {
    try {
      const opened = window.open(target, "_top");
      if (opened) return;
    } catch {
      // Fall through to location assignment fallback.
    }
    try {
      if (window.top && window.top !== window.self) {
        window.top.location.assign(target);
        return;
      }
    } catch {
      // Cross-origin frame access denied; assign self as last resort.
    }
  }
  window.location.assign(target);
}
