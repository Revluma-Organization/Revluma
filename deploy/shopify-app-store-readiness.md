# Shopify App Store readiness

Where the main Revluma app stands against Shopify's App Store requirements,
checked against the code on 3 December 2026. Use it to plan the submission
alongside the pilot apps (`deploy/shopify-pilot-store.md`).

Source: shopify.dev → Apps → Launch → App Store requirements, the access
token docs and the 19 Nov 2026 changelog.

## Deadlines that matter

| Date | What happens |
| --- | --- |
| 1 Dec 2026 | Every new app, custom apps included, must use expiring offline tokens. **Done in code.** |
| 1 Jan 2027 | Public apps still on non-expiring tokens are delisted and blocked from new installs. |
| 1 Apr 2027 | Their Admin API requests start returning 403. |

The main app is a public app, so it has to move to expiring tokens before
1 January 2027 whether or not we submit it.

## Status

**Done** means the code meets the requirement; **Gap** means work is needed
before submission.

| # | Requirement | Status | Notes |
| --- | --- | --- | --- |
| 2.2.x | GraphQL Admin API only (new public apps) | Done | Every Admin call goes through `Backend/src/services/shopifyGraphql.js`. No REST Admin calls. |
| 3.1.1 | TLS everywhere | Done | `api.getrevluma.com` and `getrevluma.com` are HTTPS only. |
| 3.1.2 | Expiring offline access tokens | Done in code, off for the main app | `Backend/src/services/shopifyTokens.js`. Pilot apps always use them. The main app switches on with `SHOPIFY_EXPIRING_OFFLINE_TOKENS=true`. With the flag on, existing installs are migrated automatically by the hourly `shopify-token-migration` job (Shopify token exchange, `shopifyTokenMigration.js`). |
| Compliance | `customers/data_request`, `customers/redact`, `shop/redact` | Done | `privacyWebhookService.js`, route `/api/v1/webhooks/shopify/*`. |
| Scopes | Request only what is needed | Review | We request 25+ read scopes. Shopify reviewers ask for a reason for each one. Consider making the rarely used ones optional scopes. |
| 2.3.1 | Install only from Shopify surfaces, with no typing of a myshopify domain | Gap | The merchant has to be logged in to Revluma and type the store in Connect Shopify. Since this change the page fills in the store Shopify sends (`?shop=`), which helps pilots, but review needs installs to start from Shopify. |
| 2.3.2–2.3.4 | OAuth straight after install and reinstall, then land in the app | Gap | Same root cause: OAuth starts from our Integrations page, not from Shopify's install request. |
| 1.1.1 | Session tokens; works without third-party cookies, including incognito | Gap | We use our own cookie login. Embedded apps must authenticate with App Bridge session tokens. |
| 2.2.x | App Bridge and an embedded admin experience | Gap | The app is standalone (embedded off). No App Bridge, no `frame-ancestors` header. |
| 1.2.x | Shopify Billing API or Managed Pricing only | Gap | No `appSubscriptionCreate`. Our billing route is off-platform invoices. App Store apps must charge through Shopify, including accept, decline, re-approval on reinstall, and plan changes without contacting support. |
| 4.3.8 | Listing: geographic requirements, screenshots, demo store, privacy policy | Gap | Listing content is not written yet. |

## Recommended order

1. **Expiring tokens on the main app.** After the next deploy, set
   `SHOPIFY_EXPIRING_OFFLINE_TOKENS=true` on Render. Within an hour the
   `shopify-token-migration` job exchanges each stored permanent token; check
   `refresh_token is not null` in Supabase and the job's `last_result` in
   `automation_job_state`. Needed for 1 January 2027 regardless.
2. **Shopify-initiated install.** Accept Shopify's signed install request
   (`?shop=&hmac=&timestamp=`) on the backend, verify the HMAC, start OAuth
   straight away, and after the callback link the store to the merchant's
   Revluma account (sign up or log in once, with the store already attached).
3. **Managed Pricing.** The simplest compliant billing: define the plans in
   the Partner Dashboard (Founding Merchant $19/month, 30-day free trial) and
   Shopify hosts the plan page and charges the merchant. Read the active plan
   with the `currentAppInstallation.activeSubscriptions` query. Much less
   code than the Billing API.
4. **Embedded app.** App Bridge, session tokens and a
   `Content-Security-Policy: frame-ancestors https://<shop>.myshopify.com https://admin.shopify.com`
   header on the dashboard. This is the largest piece; it can follow the
   first three.
5. **Scope review and listing.** Trim or make optional the scopes we do not
   use yet, write the listing, and record the review screencast.

## Submission rules to remember

- One app in review at a time.
- The distribution choice is permanent. Choose **Public** on the main app
  only when submitting. Never choose custom distribution on it.
- The App Store registration fee is a one-time $19.
- Level 2 protected customer data (name, email, phone, address) needs the
  protected customer data request approved in the Partner Dashboard.
