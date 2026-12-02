# API custom domain: api.getrevluma.com

The app lives on `getrevluma.com` (Vercel). The Node API was reached on
`revluma-backend-lqve.onrender.com`, a different site, so its cookies were
third-party. Safari (all iPhones) and other browsers that block third-party
cookies dropped them: people were signed out every 15 minutes and Shopify
connect lost its state cookies.

`api.getrevluma.com` is the same site as `getrevluma.com`, so its cookies are
first-party and are kept. Both hostnames keep working; the onrender.com name
stays for webhooks, keepalive and scripts.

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
- A Shopify connect started through `api.getrevluma.com` returns to
  `https://api.getrevluma.com/api/v1/shopify/callback`, the host that holds
  its state cookies. Anything else uses `SHOPIFY_REDIRECT_URI`.

## Notes

- Existing sessions hold their refresh cookie on the onrender.com hostname,
  so everyone signs in once after the switch.
- Safari caps cookies set by a subdomain hosted on a different provider at
  7 days. The refresh cookie lasts 7 days and is renewed on every refresh, so
  active users stay signed in.
