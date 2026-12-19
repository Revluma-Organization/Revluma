# API custom domain: api.getrevluma.com

The app lives on `getrevluma.com` (Vercel). The Node API was reached on
`revluma-backend-lqve.onrender.com`, a different site, so its cookies were
third-party. Safari (all iPhones) and other browsers that block third-party
cookies dropped them: people were signed out every 15 minutes and Shopify
connect lost its state cookies.

`api.getrevluma.com` is the same site as `getrevluma.com`, so its cookies are
first-party and are kept. Both hostnames keep working; the onrender.com name
stays for webhooks, keepalive and scripts.

> A Cloudflare Containers migration is prepared but **staged** — it requires
> the paid Workers plan, see deploy/cloudflare.md. Until it runs, the
> Render + Cloudflare-DNS setup below is the live configuration.

## Setup (one time)

1. **Render** → Revluma-backend → Settings → Custom Domains → Add
   `api.getrevluma.com`. Free: the Hobby plan includes 2 custom domains.
2. **Cloudflare** → getrevluma.com → DNS → Add record:
   `CNAME`, name `api`, target `revluma-backend-lqve.onrender.com`,
   proxy status **DNS only** (grey cloud). Do not change SSL/TLS settings.
3. **Render** → Custom Domains → Verify. Render issues the TLS certificate.
4. **Shopify Partners** → the Revluma app → Configuration → Allowed
   redirection URL(s): add
   `https://api.getrevluma.com/api/v1/shopify/callback` (keep the existing one).
5. **Vercel** → `VITE_API_URL` = `https://api.getrevluma.com/api/v1`, then
   redeploy. The static auth pages use `Frontend/assets/js/apiConfig.js`.

## How the backend uses it

- `utils/publicApiHost.js`: the first-party API hostnames
  (`PUBLIC_API_HOSTS`, default `api.getrevluma.com`).
- Cookies set through a first-party host use `SameSite=Lax`; through
  onrender.com they stay `SameSite=None`.
- Shopify connect returns to the host it started on, which holds its state
  cookies: `api.getrevluma.com` or the onrender.com name. Both callbacks must
  stay in the app's Allowed redirection URL(s):
  - `https://api.getrevluma.com/api/v1/shopify/callback`
  - `https://revluma-backend-lqve.onrender.com/api/v1/shopify/callback`
  Any other host uses `SHOPIFY_REDIRECT_URI`.
- A callback that cannot be accepted (session older than 30 minutes, finished
  in another browser, replaced by a newer attempt, replayed, Shopify response
  not verified) never shows a raw error page. It returns to
  `/dashboard/integrations?shopify=error&reason=...&reference=...`. The
  Dashboard first checks whether the store is in fact connected, then explains
  the reason in plain language with the next step.
- Retrying an abandoned reconnect in the same browser releases the previous
  attempt instead of waiting up to 10 minutes for it to expire.

## Keep the onrender.com name

Do not disable the onrender.com subdomain. Shopify webhooks are registered to
`BACKEND_URL` (onrender.com), the keepalive ping and the GitHub wake workflow
use it, and Dashboard tabs opened before the switch still call it. Both names
serve the same service, so nothing clashes.

## Notes

- Existing sessions hold their refresh cookie on the onrender.com hostname,
  so everyone signs in once after the switch.
- Safari caps cookies set by a subdomain hosted on a different provider at
  7 days. The refresh cookie lasts 7 days and is renewed on every refresh, so
  active users stay signed in.
