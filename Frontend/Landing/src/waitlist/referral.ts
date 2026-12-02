/**
 * Referral attribution. Existing share links (?ref=RV-XXXXXX, also ?referral=)
 * keep working on the homepage and on /waitlist. The code is remembered for
 * the browser session (first touch wins), sent with the first save, and from
 * then on lives on the application record itself, so it survives every step,
 * refresh and return visit through to the submitted application.
 */
import { normaliseShopifyUrl } from "./schema";

const KEY = "rv_wl_ref";
export const REFERRAL_FORMAT = /^[A-Z0-9-]{4,20}$/;
const FORMAT = /^[A-Za-z0-9-]{4,20}$/;

export function referralFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const code = (params.get("ref") ?? params.get("referral") ?? "").trim().toUpperCase();
  return FORMAT.test(code) ? code : null;
}

/** The code to attribute this application to, remembering one from the URL. */
export function captureReferral(search: string = typeof window === "undefined" ? "" : window.location.search): string | null {
  const fromUrl = referralFromSearch(search);
  try {
    const stored = window.sessionStorage.getItem(KEY);
    if (stored && FORMAT.test(stored)) return stored;
    if (fromUrl) window.sessionStorage.setItem(KEY, fromUrl);
  } catch {
    // Storage disabled: fall back to the URL alone.
  }
  return fromUrl;
}

/**
 * Link tags: ?src=email, ?src=x and so on say which channel a visitor came
 * from. Same rules as the server (lower case letters, digits, "-", "_", ".",
 * up to 40 characters); anything else is ignored. Remembered for the browser
 * session (first touch wins) and stored with the application.
 */
const SOURCE_KEY = "rv_wl_src";
const SOURCE_FORMAT = /^[a-z0-9][a-z0-9_.-]{0,39}$/;

export function sourceFromSearch(search: string): string | null {
  const tag = (new URLSearchParams(search).get("src") ?? "").trim().toLowerCase();
  return SOURCE_FORMAT.test(tag) ? tag : null;
}

/** The channel to credit this application to, remembering one from the URL. */
export function captureSource(search: string = typeof window === "undefined" ? "" : window.location.search): string | null {
  const fromUrl = sourceFromSearch(search);
  try {
    const stored = window.sessionStorage.getItem(SOURCE_KEY);
    if (stored && SOURCE_FORMAT.test(stored)) return stored;
    if (fromUrl) window.sessionStorage.setItem(SOURCE_KEY, fromUrl);
  } catch {
    // Storage disabled: fall back to the URL alone.
  }
  return fromUrl;
}

/**
 * Store prefill: ?store=acme.com (or acme.myshopify.com) fills in the quick
 * join's store field for a new visitor, so a personal invite link leaves only
 * the email to type. Validated with the same rules as the field itself;
 * anything that is not a store address is ignored. Never an email address.
 */
export function storeFromSearch(search: string): string | null {
  const raw = (new URLSearchParams(search).get("store") ?? "").trim();
  if (!raw || raw.length > 300) return null;
  const normalised = normaliseShopifyUrl(raw);
  return normalised ? normalised.replace("https://", "") : null;
}

/** /waitlist, carrying the referral code and ?src= tag from the current page's URL. */
export function waitlistHref(search: string = typeof window === "undefined" ? "" : window.location.search): string {
  const params = new URLSearchParams();
  const code = referralFromSearch(search);
  const source = sourceFromSearch(search);
  if (code) params.set("ref", code);
  if (source) params.set("src", source);
  const query = params.toString();
  return query ? `/waitlist?${query}` : "/waitlist";
}

/** Remember a code typed on the page (or forget it when cleared). */
export function rememberReferral(code: string | null) {
  try {
    if (code && REFERRAL_FORMAT.test(code)) window.sessionStorage.setItem(KEY, code);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage disabled: the code still goes with the first save.
  }
}
