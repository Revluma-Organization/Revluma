# Cloudflare — DNS, proxy, WAF (replaces Render's edge role)

Cloudflare joins the stack as the front door: DNS for getrevluma.com, and
(optionally) proxy + WAF + DDoS protection in front of both Vercel (frontend)
and the Oracle VM (API). Free plan is enough.

```
Before:  DNS at registrar ──► Vercel (site)   +   api.getrevluma.com ──► Render
After:   Cloudflare DNS ────► Vercel (site)   +   api.getrevluma.com ──► Oracle VM (Caddy)
```

## 1. Move DNS to Cloudflare

1. Cloudflare dashboard → **Add site** → `getrevluma.com` → Free plan.
2. Cloudflare shows two nameservers → set them at the registrar.
3. Wait for "Active" (minutes to a few hours).

## 2. Records

| Type | Name | Target | Proxy | Why |
|---|---|---|---|---|
| CNAME | `@` | `cname.vercel-dns.com` | DNS-only first | apex on Vercel |
| CNAME | `www` | `cname.vercel-dns.com` | DNS-only first | Vercel www |
| A | `api` | `<Oracle VM public IP>` | DNS-only during cutover | API on Oracle |

Keep everything **DNS-only (grey cloud)** until the cutover is verified —
see `deploy/migration-render-to-oracle.md`. Then optionally orange-cloud:

- **`@` / `www` proxied**: works with Vercel if SSL/TLS mode is **Full
  (strict)**. Benefit: Cloudflare WAF/DDoS in front of the marketing site.
  Verify Vercel still issues its cert (it will; HTTP-01 passes through).
- **`api` proxied**: same requirement (Full strict). Caddy holds the origin
  cert; Cloudflare holds the edge cert. Benefit: WAF + rate limiting on the
  API, real client IPs via `CF-Connecting-IP` (Express `trust proxy` already
  on; Caddy passes `X-Forwarded-For`).

## 3. SSL/TLS settings (zone-wide)

- Mode: **Full (strict)** — both Vercel and Caddy present valid certs.
- Always Use HTTPS: **On**. Minimum TLS: **1.2**.
- HSTS is already set by Vercel headers (`vercel.json`); leave Cloudflare's off.

## 4. Security rules worth adding (Security → WAF)

1. **Rate limit** `/api/auth/*` and `/api/waitlist/*`: e.g. 20 req / 1 min / IP
   → challenge. (Backend has its own rate limiters; this is the cheap outer wall.)
2. **Bot Fight Mode**: on for the apex/www; leave the API on "allow verified"
   so Shopify's webhook user-agent is never challenged.
3. **Country/bot managed ruleset**: optional.

## 5. Cache rules (Rules → Page Rules / Cache Rules)

- `api.getrevluma.com/*` → **Bypass cache**. (Correct default, but make it
  explicit so a future wildcard rule can't accidentally cache API responses.)
- `getrevluma.com/assets/*` → **Cache everything**, long edge TTL — the landing
  page videos/images get global CDN for free.

## 6. Later options (not part of this migration)

- **R2** for large marketing assets (the landing videos) to cut Vercel bandwidth.
- **Workers** for edge redirects/experiments instead of `vercel.json` redirects.
- **Cloudflare Tunnel (cloudflared)**: if we ever want the VM to have *no* open
  inbound ports, run `cloudflared` on it and publish `api.getrevluma.com`
  through the tunnel instead of the A record + Caddy. Not needed for launch.
