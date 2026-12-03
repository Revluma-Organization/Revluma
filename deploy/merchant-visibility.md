# Merchant visibility: is Revluma really working for each store?

Everything here uses the **root** admin key (`ADMIN_API_KEY` on Render). Scoped
admin keys are refused. Responses are `no-store` and never include tokens,
password hashes, 2-step secrets or IP addresses.

```bash
export API=https://api.getrevluma.com/api/v1
export ADMIN_API_KEY=...   # from Render > revluma-backend > Environment
```

## 1. Every workspace at a glance

```bash
curl -s "$API/admin/merchants" -H "x-admin-key: $ADMIN_API_KEY" | jq '.data.merchants[] | {id, company_name, owner_email, stores: [.stores[].shop_domain], findings_open, findings_resolved, last_seen_at, errors_7d}'
# search by name, email or shop:  "$API/admin/merchants?q=matsilver"
```

## 2. One merchant, everything

```bash
curl -s "$API/admin/merchants/<organization_id>" -H "x-admin-key: $ADMIN_API_KEY" | jq '.data | {verdict, checks}'
```

The snapshot has: workspace and members (last seen, sign-ins in 30 days), each
store's Shopify connection and token expiry, sync per data type, findings (what
was acknowledged, resolved, dismissed), recent sessions, dashboard activity (pages
viewed, active days, top pages), errors the merchant hit, failed webhooks and
background jobs, plan, and support views opened.

`verdict` is `healthy`, `setting_up`, `needs_attention` or `broken`, from
`checks` (one line per area: connection, token, first sync, data types, errors
in 24 h, webhooks, background jobs, merchant active).

Activity and errors only, newest first (`kind` = `page_view`, `action`,
`client_error`, `api_error`, `server_error`):

```bash
curl -s "$API/admin/merchants/<organization_id>/activity?kind=api_error&limit=50" -H "x-admin-key: $ADMIN_API_KEY" | jq '.data.events'
```

## 3. Before and after a release

```bash
cd Backend
ADMIN_API_KEY=... node scripts/merchant-health.js --save /tmp/before.json
# deploy, use the feature, wait a few minutes
ADMIN_API_KEY=... node scripts/merchant-health.js --compare /tmp/before.json
```

`--compare` lists every check that got worse for any live store and exits 1.
`node scripts/merchant-health.js matsilver` checks one merchant.

## 4. See their dashboard (support view)

Opens the merchant's dashboard exactly as they see it, for up to 4 hours. It
can't change anything: every write is refused by the browser and by the API,
and it cannot start a Shopify install, verify a payment, refresh, or reach the
admin API. It never touches your own Revluma sign-in in the same browser.

```bash
curl -s -X POST "$API/admin/support-sessions" -H "x-admin-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
  -d '{"organization_id":"<organization_id>","actor":"Splendor","reason":"Check first sync after connect","minutes":60}' | jq -r '.data.url'
```

Open the URL in a **private window** (or any tab). A yellow bar shows whose
dashboard it is, who opened it and when it ends. `user_id` (optional) views a
specific member; the default is the workspace owner.

```bash
curl -s "$API/admin/support-sessions?organization_id=<organization_id>" -H "x-admin-key: $ADMIN_API_KEY"   # list
curl -s -X DELETE "$API/admin/support-sessions/<id>" -H "x-admin-key: $ADMIN_API_KEY"                      # end now
```

Rules:

- Always a real name in `actor` and a real reason: both are shown to the merchant
  under **Settings > Support access** and written to `audit_logs`
  (`support_view_opened`, `support_view_request`, `support_view_revoked`).
- The merchant can switch support access off there. That ends any open view at
  once, and opening a new one returns `403 SUPPORT_ACCESS_OFF`. Respect it: ask
  them by email instead.
- Never ask a merchant for their password or log in as them.

## What is recorded automatically

- **Dashboard** (`source=dashboard`): page views (route only, ids replaced by
  `:id`, no query strings), every successful change as `post:/route/:id`, failed
  API calls (route, status, request id), and browser errors (message, file, line,
  first stack frames). Batched every 15 s, capped per user and per page load,
  never from support views. Stored by `POST /api/v1/activity`.
- **API** (`source=api`): every 5xx answered to a signed-in merchant, with the
  route and request id (match it to the Render log line `request_id`).
- Rows are deleted after 180 days. Privacy policy sections 3.4, 7 and 8 describe
  this.

## Tables

`support_access_grants`, `merchant_activity_events` and
`organizations.support_access_enabled` (migration
`20261210000000_merchant_visibility`, applied by `prestart` on deploy).
