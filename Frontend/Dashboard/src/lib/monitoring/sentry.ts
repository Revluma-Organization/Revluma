/**
 * Frontend error reporting.
 *
 * Every production crash so far has happened in the browser, and the only
 * witness was the merchant staring at the ErrorBoundary's stack trace. This
 * sends the same information to Sentry instead.
 *
 * Inert until `VITE_SENTRY_DSN` is set, exactly like the backend: a build with
 * no DSN must behave as if this file did not exist, because CI, previews and
 * local runs all build without one.
 *
 * The SDK is imported dynamically and only when a DSN is present. That keeps
 * the ~30kB of Sentry out of the initial bundle for anyone who has not
 * configured it, and means a misconfigured DSN degrades to "no reporting"
 * rather than a broken page.
 */

import type { BrowserOptions } from "@sentry/react";

const DSN = (import.meta.env.VITE_SENTRY_DSN as string | undefined)?.trim();

export const sentryConfigured = Boolean(DSN);

/** Route paths carry no secrets; query strings and hashes sometimes do. */
function cleanUrl(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  // A support link and the finding deep-link are both capability-ish: keep the
  // route, drop the values.
  return params.toString() ? `${pathname}?${[...params.keys()].map((k) => `${k}=`).join("&")}` : pathname;
}

let ready: Promise<typeof import("@sentry/react") | null> | null = null;

/**
 * Load and initialise Sentry. Safe to call more than once; the promise is
 * reused. Resolves to null when reporting is not configured.
 */
export function initSentry(): Promise<typeof import("@sentry/react") | null> {
  if (ready) return ready;

  ready = (async () => {
    if (!DSN) return null;

    const Sentry = await import("@sentry/react");

    const options: BrowserOptions = {
      dsn: DSN,
      environment: import.meta.env.MODE,
      /**
       * Tag events with the build they came from, so "this started on Tuesday"
       * becomes "this started in deploy 8e10279". `VITE_RELEASE` is already
       * derived from the commit SHA in vite.config.ts; `VITE_SENTRY_RELEASE`
       * overrides it when a build wants a different label.
       */
      release:
        (import.meta.env.VITE_SENTRY_RELEASE as string | undefined)?.trim() ||
        (import.meta.env.VITE_RELEASE as string | undefined)?.trim() ||
        undefined,
      // Errors only. Tracing every navigation would spend the free quota on a
      // pre-revenue product; opt in deliberately if that changes.
      tracesSampleRate: Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE || 0),
      /**
       * The dashboard renders merchant revenue and customer data, so nothing
       * identifying leaves the browser. v11 replaced the old `sendDefaultPii`
       * boolean with this per-category control: no user info is inferred, no
       * cookies, no request bodies, and query-string values are stripped (their
       * keys are kept, since `?finding=` explains a crash without revealing
       * which finding a merchant was reading).
       */
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpBodies: [],
        httpHeaders: { request: false, response: false },
        urlQueryParams: true,
      },
      // Breadcrumbs explain the sequence that led to the crash. Console and
      // navigation are kept; typing into a form is not. `beforeBreadcrumb` is a
      // top-level option in v11, not an integration option.
      beforeBreadcrumb(breadcrumb) {
        if (breadcrumb.category === "ui.input") return null;
        // Navigation and fetch breadcrumbs carry the full URL, and a dashboard
        // URL can carry a support token or a finding id. Strip the query the
        // same way `beforeSend` does, so the two agree: `?finding=` survives as
        // a bare key, its value does not.
        const data = breadcrumb.data;
        if (data) {
          for (const key of ["url", "from"] as const) {
            const value = data[key];
            if (typeof value !== "string") continue;
            try {
              const parsed = new URL(value, window.location.origin);
              data[key] = cleanUrl(parsed.pathname, parsed.search);
            } catch {
              /* not a parseable URL; leave it alone */
            }
          }
        }
        return breadcrumb;
      },
      beforeSend(event) {
        // An expired session redirecting to login is expected traffic.
        const status = event.contexts?.response?.status_code;
        if (status === 401 || status === 403) return null;
        if (event.request?.url) {
          try {
            const url = new URL(event.request.url);
            event.request.url = cleanUrl(url.pathname, url.search);
          } catch {
            /* leave as-is */
          }
        }
        return event;
      },
    };

    Sentry.init(options);
    return Sentry;
  })();

  return ready;
}

/**
 * Capture an error caught by the React ErrorBoundary, with the component stack
 * that makes it actionable. No-ops when reporting is not configured.
 */
export async function captureBoundaryError(
  error: Error,
  componentStack: string,
  route: string,
): Promise<void> {
  const Sentry = await initSentry();
  if (!Sentry) return;
  Sentry.withScope((scope) => {
    scope.setTag("source", "error_boundary");
    scope.setTag("route", route);
    scope.setContext("react", { componentStack });
    Sentry.captureException(error);
  });
}
