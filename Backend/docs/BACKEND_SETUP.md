# Backend Setup

## Install and validate

From `Backend/`:

```powershell
npm install
npm run prisma -- validate
npm run prisma -- generate
npm test
```

Use `.env` locally and the deployment host's secret environment settings in
production. Never commit either file or print its values.

## Required environment

Core runtime:

- `DATABASE_URL`: Prisma runtime PostgreSQL connection.
- `DIRECT_URL`: direct PostgreSQL connection used by Prisma migrations. If it
  is omitted, the Prisma wrapper falls back to `DATABASE_URL`.
- `DATABASE_USER`, `DATABASE_HOST`, `DATABASE_PASSWORD`, `DATABASE_PORT`, and
  `DATABASE_NAME`: retained for existing application configuration checks.
- `PORT`, `NODE_ENV`, `FRONTEND_URL`, and `BACKEND_URL`.
- `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_EXPIRES_IN`,
  `REFRESH_TOKEN_EXPIRES_IN`, `COOKIE_SECRET`, and `GOOGLE_CLIENT_ID`.

Python integration:

- `PYTHON_SERVICE_URL` and `ML_INTERNAL_KEY`.
- `PYTHON_ALLOWED_MODEL_STATUSES` is optional; the default accepts both
  `ready` and `beta_ready`. Narrow it only for a production-only deployment.

Shopify and messaging:

- `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_REDIRECT_URI`, and
  `SHOPIFY_TOKEN_ENCRYPTION_KEY`.
- Use the same Shopify app API key/secret and 32-byte hex encryption key on
  every backend instance. Changing the encryption key without re-encrypting
  stored tokens makes existing Shopify connections unusable.
- Register the exact `SHOPIFY_REDIRECT_URI` value in the Shopify app's allowed
  redirection URLs. It must point to
  `https://<backend-host>/api/v1/shopify/callback` in production.
- `BACKEND_URL` must be the backend's HTTPS origin (no path) so webhook
  subscriptions are created at the correct public URLs.
- `SHOPIFY_API_VERSION` is optional; the service defaults to the current
  quarterly version and rejects versions outside Shopify's supported window.
- `SHOPIFY_SCOPES` is optional. The OAuth request always includes
  `read_orders`, `read_customers`, and `write_discounts` in addition to any
  configured comma-separated scopes.
- `SHOPIFY_EXPIRING_OFFLINE_TOKENS=true` makes the main app request expiring
  offline access tokens (`expiring=1`). The backend stores the encrypted
  refresh token and refreshes the hourly access token automatically
  (`src/services/shopifyTokens.js`). Pilot apps always use expiring tokens.
  Public apps must use them by 1 January 2027. With the flag on, an hourly
  scheduler job (`shopify-token-migration`, `src/services/shopifyTokenMigration.js`)
  also exchanges every stored non-expiring token for an expiring pair through
  Shopify's token exchange, so existing installs move over without
  reconnecting. Shops shared by two store rows are skipped and reported in the
  job's `last_result`; disconnect the duplicate row first. The exchange retires
  the old token, so it cannot be undone per shop.
- Pilot apps (custom distribution, one live store each) are managed through
  the root-only `/api/v1/admin/shopify-pilot-apps` API or the
  `SHOPIFY_PILOT_APPS` variable. See `deploy/shopify-pilot-store.md`.
- Configure those requested scopes and Shopify protected-customer-data access
  in the Shopify app dashboard. Confirm the production app URL and callback
  URL match the deployed Revluma backend; the current flow is standalone
  browser OAuth (not Shopify embedded-app session-token authentication).
- After OAuth, Revluma persists the encrypted token and redirects to
  `/dashboard/integrations?shopify=connected`. The dashboard only confirms
  success after `GET /api/v1/stores` verifies the persisted store. Webhook and
  initial-sync status are reported separately. An authenticated merchant can
  retry setup with `POST /api/v1/shopify/retry-setup` and a `{ "store_id": "..." }`
  body; webhook registration and synchronization are safe to retry.

The Shopify connect endpoints require a current access JWT. If
`POST /api/v1/shopify/start` logs `TokenExpiredError` / `jwt expired`, the
request was rejected before OAuth began; refresh the user's session or sign in
again before retrying. Callback failures now return a stage and reference ID.
Use that reference to correlate `shopify_callback_stage`,
`shopify_callback_failed`, and token-exchange events in the backend logs. These
events intentionally omit the authorization code, HMAC, state cookie, and
access token.
- Email (see "Email delivery" below): `RESEND_API_KEY` and `EMAIL_FROM`, plus
  `RESEND_WEBHOOK_SECRET` for cart-recovery delivery tracking. The SendGrid
  variables (`SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL`,
  `SENDGRID_WEBHOOK_VERIFICATION_KEY`) are only needed as a fallback.
- `BETA_AUTOMATION_KILL_SWITCH=true` for the initial deployment.
- `REDIS_URL`, or the existing `REDIS_HOST` configuration, is required before
  the global beta action switch is deliberately set to `false`.

Sign in with Apple (optional; the Apple button stays hidden until it is set):

- `APPLE_CLIENT_ID`: the **Services ID** identifier from Apple Developer
  (for example `com.revluma.web`). Comma-separate it with an app bundle ID if a
  native app is added later; the first value is the one the website uses.
- `APPLE_REDIRECT_URI` is optional and defaults to `${FRONTEND_URL}/auth/login`.
- Apple Developer setup (Certificates, Identifiers & Profiles):
  1. Create or reuse an App ID with the "Sign in with Apple" capability.
  2. Create a Services ID, enable "Sign in with Apple", and set it up with
     that App ID as the primary.
  3. Under the Services ID's website URLs, add the domain `getrevluma.com`
     and the return URL `https://getrevluma.com/auth/login` (or the
     `APPLE_REDIRECT_URI` value). Apple does not accept `localhost`.
  4. For emails to reach Hide My Email addresses, register the SendGrid
     sending domain (`getrevluma.com`, the domain in `EMAIL_FROM`) under
     "Sign in with Apple for Email Communication" and pass SPF/DKIM.
- No private key is required: the site uses Apple JS in popup mode and the
  backend verifies the identity token against Apple's public keys
  (`https://appleid.apple.com/auth/keys`, cached for an hour, nonce-bound).
- `GET /api/v1/auth/apple/config` reports whether Apple is enabled;
  `POST /api/v1/auth/apple` signs in or creates the account;
  `POST /api/v1/auth/apple/link` links an Apple ID to the signed-in account.

Billing is in US dollars only. Paystack amounts are sent in cents (the legacy
`amount_kobo` column name is kept) and every charge is checked against the
amount and currency the server initiated before a plan is activated.

Optional services retain their existing Paystack, Cloudinary, WooCommerce,
logging, and scheduler interval variables. Redis remains optional only while
real beta actions are globally disabled or for a single-process local setup.

## Email delivery

Every email (sign-up codes, password resets, security alerts, waitlist mail and
cart recovery) goes through `src/utils/mailer.js`.

| Variable | Example | Purpose |
|---|---|---|
| `RESEND_API_KEY` | `re_...` | Resend API key with sending access to `getrevluma.com`. |
| `EMAIL_FROM` | `Revluma <hello@getrevluma.com>` | Sender for Resend. The domain must be verified in Resend. |
| `EMAIL_REPLY_TO` | (leave unset) | Optional reply-to address. Leave it unset so replies go to `EMAIL_FROM` (hello@, the primary contact). |
| `RESEND_WEBHOOK_SECRET` | `whsec_...` | Signing secret of the Resend webhook pointed at `/api/v1/message-webhooks/resend`. Needed only for cart-recovery delivery tracking. |

- When `RESEND_API_KEY` and `EMAIL_FROM` are both set, Resend sends first.
  If a Resend call fails and `SENDGRID_API_KEY` plus `SENDGRID_FROM_EMAIL` are
  set, the same message is retried through SendGrid from `SENDGRID_FROM_EMAIL`
  and an `email_provider_fallback` warning is logged.
- Until the Resend variables are set, SendGrid is used exactly as before.
- Resend's open and click tracking stay off for the domain: security links are
  single-use and must not be rewritten.
- Cart-recovery sends carry `sequence_send_id` and `action_key` tags so webhook
  events find their send, and an `Idempotency-Key` of
  `recovery-<sequence_send_id>` so a retry never reaches a shopper twice.
- Official contact addresses: `hello@getrevluma.com` is the primary contact
  (general, privacy, legal and sales) and `support@getrevluma.com` is the
  secondary one for account help, billing, payments and security. Receiving
  mail for both is
  handled by Cloudflare Email Routing, not by this backend. Resend's DNS
  records live on `resend._domainkey`, `send` and `rsend`, so they do not
  touch the routing MX records.

## Database migrations

Create migrations only during development after reviewing the generated SQL.
Apply committed migrations in deployment with:

```powershell
npm run migrate:deploy
```

`npm start` runs this command automatically through the `prestart` hook. Prisma
records applied migrations in `_prisma_migrations`, so a successful migration
is not replayed on later starts. A migration failure stops the Backend before it
accepts traffic.

The cart-recovery migration adds nullable
`abandoned_carts.recovery_url` and the non-unique
`idx_abandoned_carts_store_external` lookup index. It does not delete or rename
existing data.

The zero-touch automation migration enables pgvector and adds merchant-memory
embeddings, a durable embedding queue, model lifecycle runs, version-specific
live metrics, and durable automation job state. Its trigger backfills active
memories and keeps later changes synchronized. Backend startup applies both
migrations before workers start.

For local schema inspection after configuration:

```powershell
npm run prisma -- studio
```

## Start and verify

```powershell
npm run dev
```

- `GET /health` verifies process liveness.
- `GET /ready` returns `200` only when PostgreSQL and the allowed Python model
  release are ready. If the global beta action switch is open, it also requires
  all Shopify/SendGrid action configuration and a connected shared Redis.
- `/ready` reports only missing environment-variable names, never their values.
- Before enabling real recovery actions, configure one approved store through
  `PUT /api/v1/settings/beta-automation/:storeId`, verify consent and caps, and
  deliberately set `BETA_AUTOMATION_KILL_SWITCH=false`. Any other value,
  including an unset value, keeps provider actions disabled.

## Dependency audit status

`npm audit --omit=dev` currently reports three high findings from the Prisma
deployment CLI's `@prisma/config` dependency on `deepmerge-ts`. npm proposes a
breaking Prisma downgrade as its automatic fix. Do not run `npm audit fix
--force`; review a compatible Prisma release or a tested CLI-only mitigation
before changing this pinned migration toolchain.
