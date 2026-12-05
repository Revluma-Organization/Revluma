# Runbook: grant `write_pixels` and get the first pixel event

Why: the Revluma Web Pixel is the only source of checkout-step, cart-removal
and product-view evidence. Without it, eight funnel detectors sit
`unavailable` and R3 ("we know why carts are abandoned") cannot be claimed.
As of 2026-12-05 no store carries `write_pixels` and `store_pixel_connections`
is empty, so the pixel has never run anywhere.

**Effort:** about 30 minutes of clicking plus a deploy. No code changes.

---

## Which app is this store on?

This decides which Dev Dashboard app you have to edit. Getting it wrong is the
most likely way to waste an hour.

```sql
select shop_domain, api_key, note, revoked_at
from shopify_pilot_apps order by shop_domain;
```

| Store has a `shopify_pilot_apps` row? | It runs on | Scopes are declared in |
|---|---|---|
| **No row** | the **main** Revluma app | Dev Dashboard → Revluma → Versions → Access scopes |
| **Has a row** | **its own pilot app** (`api_key` is that app's client id) | Dev Dashboard → that app → Versions → Access scopes |

As recorded: only `1nhnek-mr.myshopify.com` (Casa Carlini) has a pilot app.
`revluma-test-store-v1.myshopify.com` has none, so it runs on the main app.

**Start with `revluma-test-store-v1`.** You control it, it is on the main app,
and it does not risk a live merchant's install.

---

## Why both halves are required

Shopify grants the **intersection** of two independent lists:

1. **What the app version declares** (Dev Dashboard → Access scopes).
2. **What the OAuth request asks for** — `buildInstallUrl` in
   `Backend/src/utils/shopify.js` asks for `SHOPIFY_SCOPES` plus seven
   hardcoded baseline scopes. It never reads the app's declared list.

Declaring `write_pixels` in the Dev Dashboard without setting `SHOPIFY_SCOPES`
is **silent**: the app looks correct, the merchant reconnects, and the grant
still arrives without `write_pixels`. That is the state the repo has been in
until now — and the pilot-store doc was also missing the scope, so pilot apps
could never have granted it either.

---

## Step 1 — Declare the scope on the app

1. Dev Dashboard → the app (main app for the test store) → **Versions**.
2. Open the **current version**, or create a new one from it.
3. **Access scopes** → confirm `write_pixels` is in the list.
4. **Release the version.** Editing scopes without releasing changes nothing.

Note the version name and timestamp — you will diff against it later.

## Step 2 — Ask for it in the OAuth request

On Render → `revluma-backend` → **Environment** → `SHOPIFY_SCOPES`.

Take the current value and append `write_pixels`. It must contain, at minimum,
the scopes the backend already requests plus the pixel:

```
read_orders,read_customers,read_products,read_inventory,read_locations,read_legal_policies,read_online_store_navigation,read_checkouts,read_content,read_discounts,read_fulfillments,read_analytics,read_reports,read_returns,read_shipping,read_themes,read_customer_events,read_price_rules,read_marketing_events,read_draft_orders,read_assigned_fulfillment_orders,read_merchant_managed_fulfillment_orders,read_payment_terms,read_shopify_payments_accounts,read_shopify_payments_disputes,read_shopify_payments_payouts,write_pixels
```

> **Do not paste that over the existing value blindly.** Read the current
> value first and union it. Anything you drop is dropped from the grant on the
> next reconnect, and a dropped `read_*` scope silently blinds a detector.

> **`write_discounts` must not be added.** `buildInstallUrl` filters
> non-pilot scopes only for *reauthorization* additions, not for
> `SHOPIFY_SCOPES`. If `write_discounts` is in that variable it will be
> requested on every install, which breaks the read-only guarantee Revluma
> sells. If it is there today, remove it in the same edit.

Save, then let the service redeploy.

## Step 3 — Reconnect the store

1. Sign in to Revluma as the store's owner.
2. **Integrations** → the Shopify connection → **Reconnect**.
3. The Shopify consent screen must list the pixel permission. **If it does
   not, stop** — step 1 or step 2 did not take, and continuing will burn the
   reconnect without changing the grant.

Reconnect is the only path to a new grant. Nothing else re-requests scopes.

## Step 4 — Verify the grant, not the app

```sql
select shop_domain,
       granted_scopes like '%write_pixels%' as has_write_pixels,
       access_token_expires_at
from stores order by shop_domain;
```

`has_write_pixels` must be `true`. If it is `false`, the intersection is still
missing a side: re-check that the version was **released** (step 1) and that
`SHOPIFY_SCOPES` contains it (step 2) — in that order.

## Step 5 — Install the pixel

Integrations → **Store pixel** card → **Install**.
Backend: `POST /api/v1/funnel/pixel/connect` → `webPixelCreate`.

```sql
select store_id, status, installed_at from store_pixel_connections;
```

One row, status not `failed`. A `missing_scope` result means step 4 is not
true yet — the card already renders that state with its own message.

> **The extension must be in the released app version.** `webPixelCreate`
> can succeed while the pixel never runs, if the built version contains no
> Web Pixel extension. Release `shopify-app/extensions/revluma-pixel` with
> `shopify app deploy` before installing. A pixel that installs and then
> emits nothing looks exactly like a broken integration and costs a day to
> diagnose.

## Step 6 — Prove an event arrives

Browse the test store's storefront and complete a checkout, or load any page.

```sql
select source, event_type, count(*)
from events
where store_id = '<store id>'
group by source, event_type
order by count(*) desc;
```

Expect rows where `source = 'web_pixel'`. Nothing else counts — the five rows
dated 2026-08-25 have `source = 'pixel'` and are not from this extension.

```sql
select status, last_event_at, checkouts_observed
from store_pixel_connections where store_id = '<store id>';
```

`status` should move `awaiting_events` → `active`. If it stays `silent`
after real traffic, the extension is not in the released version — go back to
the warning in step 5.

## Step 7 — Prove a detector wakes up

The pixel-fed detectors run inside `funnelEvidenceService` and are skipped
while `pixel.status !== 'ok'`. Once it is `ok`, confirm the evidence actually
populates rather than assuming it:

```bash
curl -s "$API/funnel/overview?store_id=<id>" -H "authorization: Bearer <token>" \
  | jq '.data.pixel'
```

Then look for a finding from `detectPaymentFailures`,
`detectOutOfStockInAbandonedCheckouts` or `detectCheckoutErrors`. A finding is
the gate.

---

## Exit criteria

| # | Check | Where |
|---|---|---|
| 1 | App version declares `write_pixels` and is **released** | Dev Dashboard |
| 2 | `SHOPIFY_SCOPES` contains `write_pixels`, not `write_discounts` | Render |
| 3 | Consent screen listed the pixel permission | Shopify |
| 4 | `granted_scopes like '%write_pixels%'` is true | `stores` |
| 5 | `store_pixel_connections` has one non-failed row | DB |
| 6 | `events` has `source = 'web_pixel'` rows | DB |
| 7 | A pixel-fed detector produced a finding | API / Command Center |

All seven, or the pixel is not live. Steps 4 and 6 cannot be inferred from
steps 1–3, which is exactly how this was missed before.

---

## Doing Casa Carlini (second store)

Same steps, with two differences:

- The scopes are declared on **its own pilot app** (client id
  `59881c22…`), not the main app. Per
  `deploy/shopify-pilot-store.md`, the pilot app's scope list must also
  include `write_pixels`, and that app must be **released** as a new version.
- IP allowlisting and protected-customer-data access already apply to that
  app; do not remove them while editing scopes.

Do not attempt this on a live merchant store until the test store passes all
seven exit criteria.
