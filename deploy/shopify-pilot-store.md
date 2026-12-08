# Run Revluma on a real Shopify store before App Store approval

Our main Shopify app is a public app. Until Shopify approves it in App Store
review, it can only be installed on development stores. To connect a real,
live merchant store today, we use a **separate app per merchant with custom
distribution**. Shopify lets a custom app skip review and install on one
specific store through a private link.

The backend keeps the list of pilot apps in the `shopify_pilot_apps` table,
managed through a root-only admin API (step 2). The older environment
variable `SHOPIFY_PILOT_APPS` still works as a fallback. See
`Backend/src/utils/shopifyApps.js`. With no pilot apps, nothing changes.

> **Expiring tokens.** Shopify requires every app created on or after
> 1 December 2026, custom apps included, to use expiring offline access
> tokens. The backend always asks pilot apps for one (`expiring=1`), stores
> the encrypted refresh token, and refreshes the access token automatically
> before it expires (every hour). Nothing to configure. A pilot store that
> stays disconnected for more than 90 days has to reconnect.

> **Never choose a distribution method on the main Revluma app here.**
> The choice is permanent. Custom distribution on the main app would lock it
> out of the App Store forever. Always create a new app for each pilot store.

## Pilot stores

| Merchant | Store domain | myshopify domain |
| --- | --- | --- |
| Casa Carlini | casacarlini.com | `1nhnek-mr.myshopify.com` |
| Eskilstuna Matsilver (Sveto AB) | matsilver.se | `matsilver-se.myshopify.com` |
| Pot Paws (Sveto AB) | potpaws.se | `pot-paws.myshopify.com` |

(Read from each store's public `/meta.json`.)

## 1. Create the pilot app (Splendor, about 10 minutes per store)

In the Shopify Dev Dashboard, in the same Partner organization as the main
app:

1. **Create app** → name it `Revluma` (merchants see this name). Create it
   in the Dev Dashboard, not with the CLI.
2. **Configuration / versions**, copied from the main app:
   - **App URL:** `https://getrevluma.com/dashboard/integrations`
   - **Embedded in Shopify admin:** off
   - **Allowed redirection URLs:**
     - `https://api.getrevluma.com/api/v1/shopify/callback`
     - `https://revluma-backend-lqve.onrender.com/api/v1/shopify/callback`
   - **Access scopes:** paste exactly this list (read scopes plus
     `write_pixels`; leave out `write_discounts`, the backend never requests
     commerce write scopes for pilot stores):

     ```
     read_analytics,read_assigned_fulfillment_orders,read_checkouts,read_content,read_customer_events,read_customers,read_discounts,read_draft_orders,read_fulfillments,read_inventory,read_legal_policies,read_locations,read_marketing_events,read_merchant_managed_fulfillment_orders,read_online_store_navigation,read_orders,read_payment_terms,read_price_rules,read_products,read_reports,read_returns,read_shipping,read_shopify_payments_accounts,read_shopify_payments_disputes,read_shopify_payments_payouts,read_themes,write_pixels
     ```

     This is the main app's read scopes plus `read_legal_policies` (store
     policies) and `read_online_store_navigation` (menus), which the backend
     always asks for. Add those two to the main app as well.

     > **`write_pixels` is not optional.** It is the only write scope
     > Revluma requests, and it only lets Revluma add its own analytics Web
     > Pixel (`webPixelCreate`). Without it the merchant's consent screen
     > cannot offer the pixel, `webPixelCreate` refuses with
     > `missing_scope`, and every pixel-fed detector and every checkout-step
     > reason stays `unavailable` on that store.
     >
     > **The app version must declare a scope before any install can grant
     > it.** Shopify grants the *intersection* of the app's declared scopes
     > and the scopes the OAuth request asks for. Declaring `write_pixels`
     > in the Dev Dashboard is permission, not grant. Both halves are
     > required:
     >
     > 1. `write_pixels` in this app's Access scopes, then **release the
     >    version**.
     > 2. `write_pixels` in the backend's `SHOPIFY_SCOPES` environment
     >    variable, so `buildInstallUrl` actually asks for it.
     > 3. A fresh connect from Integrations, so the merchant is shown the
     >    new consent screen.
     >
     > Skipping (2) is silent: the app looks correctly configured, the
     > merchant reconnects, and the grant still arrives without
     > `write_pixels`. Verify with the query in §Verifying the grant below,
     > never by looking at the Dev Dashboard alone.

     <a id="verifying-the-grant"></a>
     **Verifying the grant.** After the reconnect, check the store's real
     grant rather than the app's declaration:

     ```sql
     select shop_domain,
            granted_scopes like '%write_pixels%' as has_write_pixels,
            access_token_expires_at
     from stores order by shop_domain;
     ```

     `has_write_pixels` must be `true` before the pixel can be installed.
     Then install it from Integrations, which calls
     `POST /api/v1/funnel/pixel/connect`, and confirm the first row appears:

     ```sql
     select store_id, status, installed_at from store_pixel_connections;
     ```
   - **Compliance webhooks:**
     - Customer data request: `https://api.getrevluma.com/api/v1/webhooks/shopify/customers/data_request`
     - Customer data erasure: `https://api.getrevluma.com/api/v1/webhooks/shopify/customers/redact`
     - Shop data erasure: `https://api.getrevluma.com/api/v1/webhooks/shopify/shop/redact`
   - Release the version.
3. **API access → Protected customer data access:** request the same access
   as the main app, with the same reasons and fields (name, email, phone,
   address only if the main app has them). Without this, orders arrive with
   customer fields removed.
4. **IP allowlist** (required since 20 Nov 2026 for custom apps installed on
   stores outside our organization):
   - In Render, open the backend service → **Connect** → **Outbound**, and
     copy every IP range listed there.
   - Paste them into the pilot app's IP allowlist. Only the Node backend calls
     Shopify's Admin API, so the backend's outbound IPs are all that is
     needed.
5. **Home → Distribution → Select distribution method → Custom distribution**
   → confirm → enter the merchant's myshopify domain (table above) →
   **Generate link**. Copy the install link. Clear "Allow multi-store
   installs".
6. **Settings → Credentials:** copy the **Client ID** and **Client secret**.

## 2. Tell the backend about it

### Preferred: the admin API (no redeploy)

Uses the root `ADMIN_API_KEY` set on Render. The backend picks up a change
within 60 seconds.

```bash
# Add or update a pilot app
curl -X PUT https://api.getrevluma.com/api/v1/admin/shopify-pilot-apps/1nhnek-mr.myshopify.com \
  -H "x-admin-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
  -d '{"apiKey":"<client id>","apiSecret":"<client secret>","note":"Casa Carlini"}'

# List pilot apps (credentials masked)
curl https://api.getrevluma.com/api/v1/admin/shopify-pilot-apps -H "x-admin-key: $ADMIN_API_KEY"

# Remove one (kept for audit, no longer used)
curl -X DELETE https://api.getrevluma.com/api/v1/admin/shopify-pilot-apps/1nhnek-mr.myshopify.com \
  -H "x-admin-key: $ADMIN_API_KEY"
```

Responses: `201` created, `200` updated, `400` invalid domain or credential,
`409` the credential is already used by another store or is the main app's,
`503` the table is missing (run the migration).

### Fallback: environment variable

In Render, open the backend service → **Environment** → add or edit
`SHOPIFY_PILOT_APPS`. It is one JSON array with one entry per pilot store.
An entry here wins over the database entry for the same store.

```json
[{"shop":"1nhnek-mr.myshopify.com","apiKey":"<client id>","apiSecret":"<client secret>"},
 {"shop":"matsilver-se.myshopify.com","apiKey":"<client id>","apiSecret":"<client secret>"}]
```

Save, then deploy. The backend logs one of these lines at the first Shopify
request:

- `shopify_pilot_apps_loaded` with the shop list: configured correctly.
- `shopify_pilot_apps_config_ignored` with an error code: the value is
  malformed. All pilot entries in the variable are ignored and the main app
  keeps working. The error codes are:
  - `SHOPIFY_PILOT_APPS_INVALID_JSON`
  - `SHOPIFY_PILOT_APPS_NOT_ARRAY`
  - `SHOPIFY_PILOT_APPS_ENTRY_INVALID` (bad domain or credential)
  - `SHOPIFY_PILOT_APPS_DUPLICATE_SHOP`
  - `SHOPIFY_PILOT_APPS_REUSES_MAIN_APP`

Only add a store once its app exists. A listed store whose app does not exist
will fail to connect.

### Early access alerts

Every early access request emails the team (to `EARLY_ACCESS_ALERT_EMAIL`,
or hello@getrevluma.com when unset) with the store and the next steps. Aim
to send the merchant their connect link within 24 hours.

## 3. The merchant connects (about 3 minutes)

Send the merchant only the install link from step 1.5. What they see:

1. They approve the install in Shopify, which opens Revluma.
2. No account yet: Revluma asks them to create one (one click with
   **Continue with Google**), then two short onboarding screens. The plan page
   is skipped and no trial clock starts (founding merchants are handled by
   hand).
3. They land back on Integrations with **Connect Shopify** already open and
   their store filled in. One click, approve in Shopify, and the first sync
   starts.

## 4. Check it worked

In Supabase, run:

```sql
select shop_domain, status, initial_sync_status, integration_state, last_synced_at,
       refresh_token is not null as expiring_token, access_token_expires_at
from stores where shop_domain in ('1nhnek-mr.myshopify.com', 'matsilver-se.myshopify.com', 'pot-paws.myshopify.com');
```

`initial_sync_status` should move from `queued` to `initial_completed` (or
`initial_completed_with_limitations`), and `last_synced_at` should fill in.
For a pilot store, `expiring_token` should be `true`; Render logs show
`shopify_token_refreshed` about once an hour while the store syncs.

Then check it from Revluma itself (connection, first sync, data types, errors
the merchant hit, whether they came back), and open their dashboard read-only if
needed, without asking for screenshots: see
[merchant-visibility.md](merchant-visibility.md).

```bash
cd Backend && ADMIN_API_KEY=... node scripts/merchant-health.js matsilver
```

## Removing a pilot

- The merchant uninstalls the app in Shopify (we receive `app/uninstalled`
  and `shop/redact` as usual).
- Remove their pilot app (admin API `DELETE`, or their entry in
  `SHOPIFY_PILOT_APPS`).
- When the main app is approved, the merchant can install it from the App
  Store. Remove the pilot entry first, then reconnect with the main app.

## Limits of custom apps

- **No Shopify Billing.** Charge pilot merchants outside Shopify, for example
  by invoice.
- **One store per app,** unless the stores share a Shopify Plus organization.
- Custom apps that need Level 2 protected customer data require the
  merchant to be on the Grow plan or higher.
