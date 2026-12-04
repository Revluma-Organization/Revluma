# Revluma Shopify app extensions

This folder holds only the **Revluma analytics Web Pixel** (`extensions/revluma-pixel`).
The Revluma backend handles OAuth, scopes, webhooks and data sync. This folder does not change any of them.

## What the pixel does

The pixel subscribes to Shopify's standard customer events:

- **Browsing:** page, product and collection views, and searches.
- **Cart:** items added, items removed, and cart views.
- **Checkout:** each checkout step, payment submitted, checkout completed, checkout alerts and checkout UI extension errors.

It sends these events to `POST /api/v1/pixel/collect` in batches.

The pixel is built to be safe:

- **Consent:** it runs only for shoppers who allow analytics (`[customer_privacy] analytics = true`).
- **No personal data:** it never reads names, emails, phone numbers or street addresses. It sends only the country code, commerce amounts and IDs. The backend stores only a salted hash of the checkout token.
- **No store changes:** it does not modify products, prices, orders, themes or settings.
- **Shopper experience:** network failures are dropped silently and never affect the shopper.

The backend uses these events to measure:

- where shoppers stop between product page and order;
- whether high shipping cost, checkout alerts or payment warnings line up with lower completion;
- which searches return nothing.

## Releasing the pixel: one new app version per Shopify app

A version that includes an extension **must be created with Shopify CLI**. The Dev Dashboard's
"Create a version" button only carries over extensions the app already has, so it cannot add the pixel.

`shopify app deploy` builds the version from a local config file **plus** `extensions/`. Every setting
in that file replaces the live app's settings: scopes, redirect URLs, compliance webhooks and app URL.
Always start from the app's current settings:

```bash
cd shopify-app
npm install
npx shopify app config link          # sign in, pick the app (e.g. casa-carlini-pilot-1)
                                     # -> writes shopify.app.<name>.toml from the LIVE settings
# Edit that file: append ",write_pixels" to [access_scopes] scopes. Change nothing else.
npx shopify app deploy --config <name> --no-release   # creates the version without releasing it
```

Then open the version in the Dev Dashboard and check scopes, redirect URLs and compliance webhooks
against the previous version. If they match, release it (Versions > Release, or
`npx shopify app release --config <name> --version <version>`). To roll back, release the previous version.

Repeat for each app: each pilot app and the main app.

`shopify.app.toml` in this folder is a reference copy of the pilot settings. Do not deploy it directly.

## Allowing the pixel on a store

1. On Render, add `write_pixels` to `SHOPIFY_SCOPES` (the backend asks Shopify for these scopes when a merchant
   connects or reconnects). `write_pixels` is the only write scope Revluma will request
   (`OBSERVATION_WRITE_SCOPES` in `Backend/src/utils/shopify.js`).
2. The merchant reconnects Shopify from **Integrations** and approves the new access.
3. The merchant clicks **Add the Revluma pixel** on Integrations. The backend calls `webPixelCreate` with the
   store's signed tracking key and the collect endpoint. Nobody types settings in.

## Shopify session analytics (ShopifyQL)

The funnel detectors that compare segments and stages read `FROM sessions` with ShopifyQL. These need:

- the `read_reports` scope, and
- **Level 2 protected customer data** access for the app. Request this in the Partner Dashboard under API access > Protected customer data.

Without them, the analytics ledger shows `blocked` and those detectors stay silent. Revluma does not estimate sessions when this data is missing.

## Tests

```bash
npm test   # runs the pure collector tests with node --test
```

The backend test `Backend/src/tests/funnelIntelligence.test.js` imports the same collector. It checks that the backend accepts every event the pixel sends and that no personal data is stored.
