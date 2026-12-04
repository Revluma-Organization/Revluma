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

## Deploying the extension (once per Shopify app)

Each app (the main Revluma app and each pilot app) needs the extension deployed under its own Client ID:

```bash
cd shopify-app
npm install
npx shopify app config link   # choose the app; writes shopify.app.<name>.toml
npx shopify app deploy        # uploads extensions/revluma-pixel as a new app version
```

## Allowing the pixel on a store

1. Add `write_pixels` and `read_customer_events` to the app's scopes:
   - For the main app, add them to `SHOPIFY_SCOPES` on Render and to the app's Partner Dashboard configuration.
   - For a pilot app, add them to the custom app's configuration.

   `write_pixels` is the only write scope Revluma will request (see `OBSERVATION_WRITE_SCOPES` in `Backend/src/utils/shopify.js`).
2. The merchant reconnects Shopify from **Integrations** so they can approve the new access.
3. The merchant clicks **Add the Revluma pixel** on the Integrations page. This calls `webPixelCreate` with the store's signed tracking key and the collect endpoint. The backend sets those settings; nobody types them in.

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
