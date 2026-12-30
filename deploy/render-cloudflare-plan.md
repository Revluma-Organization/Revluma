# Cloudflare + Render: staying inside the free tier

Decision: instead of moving compute to Oracle, keep the two Render services and
put Cloudflare in front of them, then remove the two things that actually
suspended the workspace.

Read `deploy/hosting-migration-cloudflare.md` §0 first — the suspension was
**bandwidth**, not instance hours, and the two are governed by different limits
with different fixes.

---

## 1. The two limits, and which one each measure fixes

| Limit | Render free | What consumes it | What fixes it |
|---|---|---|---|
| **Bandwidth** | 5 GB / workspace / month, then $0.15/GB; **without a card, services are suspended for the rest of the month** | Bytes leaving Render: JSON responses, report downloads, and outbound calls to Shopify + Supabase | gzip, edge caching, smaller responses (§2) |
| **Instance hours** | 750 / workspace / month | Minutes a service is *awake*. Two always-on services need 1,488 | One always-on service at most; the other sleeps (§3) |

Bandwidth is what killed the workspace on 2026-12-09. Hours were already being
managed by `deploy/render-free-tier.md` and were not the cause.

## 2. Bandwidth: three changes, in order of value

1. **gzip (done).** `Backend/src/app.js` mounts `compression()`. JSON shrinks
   3–5×. `text/event-stream` is excluded so Rev's SSE keeps streaming per token
   instead of arriving in one blob at the end.
2. **Edge caching for public scans (done).** `GET /api/v1/public/store-scan/:id`
   now sends `s-maxage=600, stale-while-revalidate=3600`. Share-page views are
   the highest-volume public GET on the service; a Cloudflare cache hit is a
   request Render never serves.
3. **Cloudflare in front (your part, §4).** Today `api.getrevluma.com` is a
   **DNS-only (grey cloud)** CNAME in `deploy/api-custom-domain.md`. Proxying it
   puts Cloudflare's cache, WAF and Bot Fight Mode between the internet and
   Render.

4. **Scanner budget (done).** The public scanner is the biggest single reader of
   other people's servers, and every byte it downloads is this deployment's
   egress. `Backend/src/services/publicStorefrontScanService.js` now caps each
   fetch and enforces a per-scan soft budget. Worst case per scan dropped from
   ~6.5 MB to ~2 MB, and typical scans far below that:

   | Fetch | Before | Now | Env override |
   |---|---|---|---|
   | Homepage | 1.5 MB | 600 KB | `SCAN_MAX_HTML_BYTES` |
   | `products.json` | 250 products / 1.5 MB | 100 products / 900 KB | `SCAN_PRODUCTS_LIMIT`, `SCAN_MAX_JSON_BYTES` |
   | 2 × PDP document | 900 KB each | 400 KB each (skipped when over budget) | `SCAN_MAX_PDP_BYTES` |
   | 3 × policy page | 120 KB each | 60 KB each | `SCAN_MAX_POLICY_BYTES` |
   | `sitemap.xml` | 250 KB | 150 KB | `SCAN_MAX_SITEMAP_BYTES` |
   | PageSpeed Insights | 900 KB | 500 KB | `SCAN_MAX_PSI_BYTES` |
   | Soft budget per scan | — | 1.2 MB, then PDP + cart probe are skipped | `SCAN_SOFT_BYTE_BUDGET` |

   Truncating HTML is safe (the parsers tolerate a cut document); `products.json`
   keeps a cap generous enough to stay parseable, because a truncated JSON body
   is a wasted request rather than a smaller one. The soft budget skips the PDP
   fetches and the cart probe for a storefront whose homepage and catalogue
   already blew it — the audit omits the cart finding rather than paying for it.
   Covered by the ninth test in `Backend/src/tests/publicStorefrontScan.test.js`.

Still open, and separate: cap the Shopify sync window. That changes data
freshness, not just bandwidth, so it needs its own decision.

## 3. Hours: the rule that keeps you under 750

**Exactly one service may be always-on.** In this codebase that is the backend;
Python stays on demand (`PYTHON_ON_DEMAND=true`, the default when `RENDER=true`).

| Month | Backend awake | Nap | Python budget | Total |
|---|---|---|---|---|
| 30 days | 720 h | 45 min/night ≈ 22 h | ~52 h | ~750 h |
| 31 days | 744 h | 46.5 h | ~52 h | ~749 h |

That is a knife edge. Two settings keep a margin:

```bash
KEEPALIVE_NAP_MINUTES=180    # backend naps 02:30–05:30 UTC instead of 90 min
PYTHON_ALWAYS_ON=false       # never pin Python awake on the free plan
PYTHON_ON_DEMAND=true        # explicit, so a missing RENDER= does not flip it
```

Never set `PYTHON_ALWAYS_ON=true` on the free plan: two awake services exhaust
750 hours in about 15 days and suspend *everything* until the 1st.

## 4. Cloudflare settings (dashboard, ~10 minutes)

DNS → `api` record:

1. Turn the proxy **on** (orange cloud). The CNAME target stays
   `revluma-backend-lqve.onrender.com`.
2. SSL/TLS → Overview → mode **Full (strict)**.
3. Rules → **Cache Rules** → create:
   - When: `URI Path starts with /api/v1/public/store-scan`
   - Then: **Cache eligible**, Edge TTL *Use cache-control header*, Browser TTL
     *Override origin, 1 minute*
4. Security → **Bot Fight Mode: on**. This is the cheapest protection against
   crawlers hammering the public scanner, and blocked requests never reach
   Render's meter.
5. Security → WAF → the free managed ruleset, plus a **rate limiting rule**:
   `/api/v1/public/*` → 60 requests / minute / IP → Block for 10 minutes.
6. Caching → **Tiered Cache: on** (free) so hits land on the nearest edge.

Verify after applying:

```bash
curl -sI https://api.getrevluma.com/health | grep -i 'cf-ray\|cache-control'
curl -sI https://api.getrevluma.com/api/v1/public/store-scan/<any-id> | grep -i 'cf-cache-status'
```

`cf-cache-status: HIT` on the second request to the same scan is the whole point.

## 5. Guardrails so you are never surprised again

- **Check usage twice a month**, not once: Render → workspace → Billing/Usage.
  The suspension email arrives *after* the services stop.
- **Alert at 3.5 GB.** Cloudflare Analytics (free) shows how much it absorbed;
  Render's usage page shows what got through. If Render's number crosses ~70%
  before the 20th, raise `KEEPALIVE_NAP_MINUTES` and shrink the scan budget.
- **Never delete the `RENDER=true` path** in `services/pythonPresence.js` while
  you are on the free plan — it is what keeps Python asleep.
- **Same email twice a month** is cheaper than an outage; put a recurring
  calendar reminder on the 5th and the 20th.

## 6. What this plan cannot do

- It cannot make two always-on services fit in 750 hours. That is arithmetic.
- It cannot give Rev an instant first answer after 15 idle minutes — the Python
  wake is ~60 s, and that is the price of the free tier.
- It cannot survive a genuinely viral day: 100k+ share-page views will exhaust
  5 GB no matter how well the cache is tuned, because uncached API traffic is
  what costs.

If any of those become unacceptable, the Oracle path in `deploy/oracle/` is
already written, tested as far as it can be without a tenancy, and takes about
20 minutes to finish once capacity is available. Nothing was wasted.

## 7. Order of work

| # | Step | Where | Done? |
|---|---|---|---|
| 1 | gzip | `Backend/src/app.js` | ✅ committed |
| 2 | Scan cache headers | `Backend/src/route/publicScanRoute.js` | ✅ committed |
| 3 | Deploy the backend so 1–2 reach production | Render (resumes 1 Jan) | ⬜ |
| 4 | Proxy `api` through Cloudflare | Dashboard | ⬜ |
| 5 | Cache rule + Bot Fight + rate limit | Dashboard | ⬜ |
| 6 | Set `KEEPALIVE_NAP_MINUTES=180`, confirm `PYTHON_ON_DEMAND=true` | Render env | ⬜ |
| 7 | Verify `cf-cache-status: HIT` on a scan URL | `curl` | ⬜ |
