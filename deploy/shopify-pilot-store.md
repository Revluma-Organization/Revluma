# Run Revluma on a real Shopify store before App Store approval

Our main Shopify app is a public app. Until Shopify approves it in App Store
review, it can only be installed on development stores. To connect a real,
live merchant store today, we use a **separate app per merchant with custom
distribution**. Shopify lets a custom app skip review and install on one
specific store through a private link.

The backend supports this through one environment variable,
`SHOPIFY_PILOT_APPS` (see `Backend/src/utils/shopifyApps.js`). When it is
unset, nothing changes.

> **Never choose a distribution method on the main Revluma app here.**
> The choice is permanent. Custom distribution on the main app would lock it
> out of the App Store forever. Always create a new app for each pilot store.

## Pilot stores

| Merchant | Store domain | myshopify domain |
| --- | --- | --- |
| Casa Carlini | casacarlini.com | `1nhnek-mr.myshopify.com` |
| Eskilstuna Matsilver | matsilver.se | `matsilver-se.myshopify.com` |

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
   - **Access scopes:** the main app's **read** scopes only (open the main
     app's active version and copy every scope that starts with `read_`).
     Leave out `write_discounts`: the backend requests read scopes only for
     pilot stores, so a pilot connection is strictly read-only.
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

## 2. Tell the backend about it (Render)

In Render, open the backend service → **Environment** → add or edit
`SHOPIFY_PILOT_APPS`. It is one JSON array with one entry per pilot store:

```json
[{"shop":"1nhnek-mr.myshopify.com","apiKey":"<client id>","apiSecret":"<client secret>"},
 {"shop":"matsilver-se.myshopify.com","apiKey":"<client id>","apiSecret":"<client secret>"}]
```

Save, then deploy. The backend logs one of these lines at the first Shopify
request:

- `shopify_pilot_apps_loaded` with the shop list: configured correctly.
- `shopify_pilot_apps_config_ignored` with an error code: the value is
  malformed. All pilot entries are ignored and the main app keeps working.
  The error codes are:
  - `SHOPIFY_PILOT_APPS_INVALID_JSON`
  - `SHOPIFY_PILOT_APPS_NOT_ARRAY`
  - `SHOPIFY_PILOT_APPS_ENTRY_INVALID` (bad domain or credential)
  - `SHOPIFY_PILOT_APPS_DUPLICATE_SHOP`
  - `SHOPIFY_PILOT_APPS_REUSES_MAIN_APP`

Only add a store once its app exists. A listed store whose app does not exist
will fail to connect.

## 3. The merchant connects (about 3 minutes)

Send the merchant:

1. A link to create their Revluma account: `https://getrevluma.com/signup`
   (use the same email as on the waitlist).
2. The install link from step 1.5. They approve the install in Shopify, which
   brings them to Revluma's Integrations page.
3. On that page they click **Connect Shopify** and enter their store. Shopify
   returns them to Revluma, and the first sync starts.

## 4. Check it worked

In Supabase, run:

```sql
select shop_domain, status, initial_sync_status, integration_state, last_synced_at
from stores where shop_domain in ('1nhnek-mr.myshopify.com', 'matsilver-se.myshopify.com');
```

`initial_sync_status` should move from `queued` to `initial_completed` (or
`initial_completed_with_limitations`), and `last_synced_at` should fill in.

## Removing a pilot

- The merchant uninstalls the app in Shopify (we receive `app/uninstalled`
  and `shop/redact` as usual).
- Remove their entry from `SHOPIFY_PILOT_APPS`.
- When the main app is approved, the merchant can install it from the App
  Store. Remove the pilot entry first, then reconnect with the main app.

## Limits of custom apps

- **No Shopify Billing.** Charge pilot merchants outside Shopify, for example
  by invoice.
- **One store per app,** unless the stores share a Shopify Plus organization.
- Custom apps that need Level 2 protected customer data require the
  merchant to be on the Grow plan or higher.
