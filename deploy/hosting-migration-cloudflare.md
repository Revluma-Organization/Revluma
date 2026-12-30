# Migration review: Vercel + Cloudflare + Supabase (zero budget)

Status: **assessment only — nothing has been deployed or changed yet.**
Written 2026-12-25 against commit `ba9936c`. Every quota below was read from
the vendor's own docs on the date shown; re-check before you rely on it.

---

## 0. Incident first: the workspace is suspended for **bandwidth**, not hours

Screenshot from the Render dashboard, 2026-12-25:

> **Workspace suspended** — You've used the 5 GB of free bandwidth in your
> Hobby workspace. Both services **Suspended by Render**, last updated 16d ago
> (≈ 2026-12-09).

This is a different failure from the one `deploy/render-free-tier.md` plans
for. Render replaced its workspace plans in 2026 (new workspaces 2026-04-23,
existing ones 2026-08-01): Hobby now includes **5 GB of bandwidth per month
across every service and static site**, and the documented behaviour is:

> "5 GB bandwidth/month included then $0.15/GB; **without a payment method on
> file, Render suspends Free services for the rest of the month** instead."

Consequences, in order:

1. **Nothing you do in the repo brings the services back before 1 January.**
   The suspension is account-level and lifts when the allowance resets. Check
   the workspace's billing/usage page for the reset date, and confirm the two
   services are not also out of 750 instance hours (they won't be — spinning
   down doesn't consume hours, and the services were suspended, not idle).
2. **On 1 January the same wall is waiting** unless bandwidth drops below
   5 GB. The migration is therefore not about saving $7 — it is about a
   metered resource you cannot buy your way out of without a card.
3. **Adding a card does not fix it either** — at $0.15/GB, 20 GB of traffic is
   $3, but the card is the thing you said you don't have.

### Where the 5 GB is going (measured from the code, not guessed)

| Source | Evidence | Rough cost |
|---|---|---|
| **No gzip anywhere.** `compression` is not in `Backend/package.json` and not mounted in `Backend/src/app.js` | Dependency list is 40 packages, none compress; no `gzip` in `python/src/serving/api.py` either | Every JSON response ships at 3–5× its necessary size. A 40 KB dashboard payload costs 120–200 KB. |
| **Public storefront scanner** | `Backend/src/services/publicStorefrontScanService.js`: `MAX_HTML_BYTES = 1_500_000`, `MAX_JSON_BYTES = 1_500_000`, plus a cart probe — **~3 MB of outbound fetch per scan** | 1,700 scans ≈ 5 GB. `POST /api/v1/public/scan` is unauthenticated and limited to 18 per 15 min *per IP*, so rotating IPs or a crawler is enough. |
| **Image payloads to Python** | `Backend/src/services/mlService.js`: `MAX_IMAGE_BYTES = 8 MB`, base64 inline in the request body | 8 MB × 625 requests = 5 GB. Base64 adds 33% on top. |
| **Shopify sync + Supabase traffic** | Outbound GraphQL paging in `services/shopifySync.js`, Prisma over TCP | Counts as egress. Unknown without the Render metrics graph. |

**Action before anything else:** open Render → workspace usage, and read the
per-service network egress for the 1–9 December window. If the scanner and the
pixel endpoint dominate, §0a fixes it without touching compute; if Shopify
sync dominates, the fix is a smaller sync window (code), not a host change.

### 0a. The surgical fix that needs no migration and no card

Three changes, all small, together worth a large multiple of 5 GB:

1. **gzip everything.** `compression()` on the Express app, `GZipMiddleware`
   on FastAPI. One line each, roughly 3–5× on JSON.
2. **Cut the scanner's byte budget.** 1.5 MB HTML is a whole page including
   images-as-markup; the detector only needs the `<head>`, JSON-LD and the
   announcement bar. Cap at ~300 KB, keep `products.json` at 250 KB, and cache
   scan results by domain for 24 h instead of re-fetching.
3. **Put Cloudflare in front of Render.** `deploy/api-custom-domain.md` says
   the `api` CNAME is **DNS only (grey cloud)**. Proxying it (orange cloud)
   lets Cloudflare free absorb bot traffic, block junk with WAF/Bot Fight
   Mode, and cache `/scan/:id` HTML — every request Cloudflare answers never
   touches Render's meter.

That is the difference between "suspended every month" and "fits in 5 GB"
while you decide about compute.

---

## 1. The short answer

**Partly possible, and not in the shape you're picturing.**

Today the stack is:

| Layer | Where it runs | Free tier reality |
|---|---|---|
| Landing + Dashboard (static SPA) | Vercel Hobby | $0, but **Hobby is non-commercial only** (see §6) |
| `api/scan/page.js`, `api/waitlist/application.js` | Vercel Functions | $0 |
| Node API (Express 5, Prisma, 226 endpoints, ~120k LOC) | Render free | $0, ~697 h of the 750 h budget, nightly nap |
| Python ML service (FastAPI, pandas / sklearn / xgboost / lightgbm / mlflow) | Render free | $0, wake-on-demand |
| Postgres + Auth + Storage | Supabase free | $0, 500 MB DB, pauses after 7 days idle |
| DNS + Email Routing | Cloudflare | $0 — already Cloudflare |

What can move to Cloudflare **for $0**:

- ✅ The static frontend → **Cloudflare Pages** (free, commercial use allowed,
  unlimited static requests). This is the single easiest win and it also fixes
  a real ToS risk on Vercel Hobby.
- ✅ DNS, CDN, WAF, bot protection (already there).
- ✅ A thin **Worker** edge layer: Shopify webhook ingress, web-pixel `POST
  /collect`, `/health`, redirects, and **Cron Triggers** to replace
  `Backend/src/utils/keepAlive.js` and the nightly wake workflow.
- ✅ Redis → **Upstash** free (HTTP-based, works from Workers and from Node).

What **cannot** move to Cloudflare Free, at any effort level:

- ❌ **The Python ML service.** Workers Free is JavaScript/Wasm with 128 MB of
  memory and **10 ms of CPU per invocation**. `xgboost`, `lightgbm`, `pandas`,
  `mlflow` and `psycopg2` need a real container. Cloudflare Containers is the
  only container product and it **requires Workers Paid ($5/mo)**.
- ❌ **The Express backend as-is.** Its report generation
  (`pdfkit`, `exceljs`, `docx` in `Backend/src/services/payoutReports/`),
  `bcrypt` (native), `multer`, `child_process` (`Backend/src/app.js:49`),
  `net` (`Backend/src/utils/clientIp.js`, `publicStorefrontScanService.js`) and
  the ~20 `setInterval` loops in `schedulerService.js` all sit outside the
  Workers runtime, and the CPU-heavy paths blow the 10 ms ceiling.

So "Vercel + Cloudflare + Supabase" is reachable **if the Node backend and the
Python service go somewhere that isn't Cloudflare**. On a strictly $0 budget
that "somewhere" is either Render (status quo) or a free VM (§5, Option B).

---

## 2. Cloudflare Free, in numbers (checked 2026-12-25)

Source: <https://developers.cloudflare.com/workers/platform/limits/> and
<https://developers.cloudflare.com/workers/platform/pricing/>

| Limit | Workers Free | What it means for Revluma |
|---|---|---|
| Requests | 100,000/day, **account-wide**, resets 00:00 UTC | Shared by every Worker you run. Shopify webhooks + pixel events + scans all draw from it. |
| CPU time | **10 ms** per request *and* per cron run | A Prisma query waiting on the network doesn't count. Password hashing, PDF/XLSX building, big JSON transforms do. |
| Memory | 128 MB per isolate | pandas/xgboost: impossible. |
| Subrequests | 50 per invocation | One request fanning out to Shopify GraphQL + Supabase + Upstash can approach this. |
| Cron Triggers | **5 per account**, 10 ms CPU each | There are ~20 scheduled jobs in `schedulerService.js`. They will not fit. |
| Hyperdrive | Included on Free (100k queries/day) | Usable, but only from inside a Worker. |
| Static assets | Free and unlimited | This is why Pages is the right home for `Frontend/`. |
| Containers | **Not available on Free** | Workers Paid, $5/mo minimum. |

Two independent measurements ([DEV, 2026-12](https://dev.to/devopsdaily/cloudflare-workers-free-plan-limits-measured-1phj))
confirm occasional CPU overruns are tolerated but **steady** overruns are killed
with Error 1102. Anything that is CPU-heavy on *every* call (bcrypt, report
building) is a paid-plan workload by design.

---

## 3. Fit check against this repo

| Component | Today | Cloudflare Free? | Blocker / work needed |
|---|---|---|---|
| `Frontend/Landing` + `Frontend/Dashboard` build | Vercel (`outputDirectory: Frontend`) | **Yes** | Translate `vercel.json` `redirects`/`headers` → `_redirects` + `_headers`. ~5 h. |
| `api/scan/page.js`, `api/waitlist/application.js` | Vercel Functions | **Yes** | Port to Hono routes on a Worker (Node compat). ~1 day. |
| `Backend/src/app.js` + 26 route files / 226 endpoints | Render | **No (as-is)** | Would be a rewrite, not a port. Weeks. See §4. |
| `schedulerService.js` (~20 intervals, DB locks, heartbeats) | Render | **No** | Cron Triggers cap at 5 and 10 ms CPU. Business-state/churn sweeps take minutes (your own `REV_CAPACITY_AND_PERFORMANCE.md` measured 92 min and 14 h passes at 500 merchants). |
| `payoutReports` (PDF/XLSX/DOCX) | Render | **No** | Native-ish CPU-heavy generation. Needs a container, or an external renderer. |
| `authController` (`bcrypt`, JWT, cookies) | Render | Partly | `bcrypt` → `bcryptjs`/WebCrypto; cookies fine; sessions in Postgres fine. |
| `configs/redis.js`, `schedulerLocks.js` (`ioredis`) | Render + Redis | **No** | Workers can't hold a Redis TCP pool. Swap to Upstash REST (`@upstash/redis`, `@upstash/ratelimit`) — free 500k cmds/mo. |
| `middlewares/uploadProfilePicture.js` (`multer`) | Render | **No** | No writable FS. Upload straight to Cloudinary/Supabase Storage from the browser. |
| `publicStorefrontScanService.js` (`net`, SSRF guard) | Render | Partly | `node:net` compat is partial; SSRF checks would need DNS-over-HTTPS. |
| `utils/keepAlive.js` + `.github/workflows/backend-wake.yml` | Render | **N/A** | Not needed on Workers — no sleeping. Delete, don't port. |
| `python/` fastapi + ML | Render | **No** | Container only; Cloudflare Containers is paid. |
| Prisma client | Render | Partly | Requires `@prisma/adapter-pg` + Hyperdrive; 2,646-line schema, 60-connection budget in `configs/database.js` has to be re-tuned. |

Also note the code has **Render-specific behaviour** that has to be unwound
whichever route you pick: `RENDER=true` drives Python on-demand mode
(`services/pythonPresence.js`), cookie `secure`/`sameSite` decisions
(`controller/cookieOptions.js` behaviour in tests), Sentry environment
(`configs/sentry.js`), and `RENDER_GIT_COMMIT` in the `/ready` build marker
(`app.js:57`, `services/leakProgram/replayHarness.js:501`).

---

## 4. Option A — "all Cloudflare" (the literal request)

Rewrite the Node API as Workers + Hono, Prisma via Hyperdrive, Upstash for
locks/rate limits, Cron Triggers for the job runner, reports moved out.

- Effort: **3–6 weeks** of focused work for the 226 endpoints, with the
  scheduler and the payout-report pipeline re-architected, not translated.
- Python still has nowhere free to go → Render keeps ~40–60 h/month, which
  *does* fit the 750 h budget once the Node service is gone.
- Hard blockers that survive the rewrite: PDF/XLSX/DOCX generation, background
  sweeps measured in minutes, `child_process`, file uploads.
- Verdict: **possible for the edge, not for the product.** Don't start here
  while you're pre-revenue and alone on the codebase.

## 5. Option B — Cloudflare + Oracle Always Free (the architecture you picked)

**This is now the chosen target, and the deployment assets exist:**
`deploy/oracle/README.md` (runbook), `docker-compose.yml` (backend, python,
redis, cloudflared), `Dockerfile.backend`, `.env.example`.

Keep every line of `Backend/` and `python/` as they are, run them with Docker
Compose on **Oracle Cloud Always Free** (4 ARM cores / 24 GB, no time limit),
put **Cloudflare Tunnel** in front so the VM needs no open ports and no public
IP, keep Supabase and the frontend where they are.

```
Browser ──► Cloudflare Pages (static)      ← Vercel replaced, commercial-safe
        └─► Cloudflare DNS/WAF/Tunnel
              ├─► VM :8080  Node API  (unchanged, 24/7, no nap)
              ├─► VM :8000  Python ML (unchanged, always warm)
              └─► Supabase Postgres + Auth + Storage
```

Egress from the VM is your own ISP bill, not a metered platform allowance, so
the 5 GB problem disappears rather than moving.

- Effort: **1–2 days** (compose file, tunnel, secret migration, DNS cutover).
- $0 forever, and it deletes the whole 750-hour arithmetic, the nightly nap,
  the wake workflow, the Python cold-start dance and the bandwidth meter.
- Costs/risks: Oracle signup wants a card for identity verification (a ~$1
  hold, refunded) — that is the one thing that may not be available to you.
  ARM64 wheels for `xgboost`/`lightgbm` exist, but the Python image must be
  rebuilt for `linux/arm64` and re-tested. Oracle reclaims idle always-free
  instances, so a light heartbeat is still wise. And you now own the OS:
  patching, disk, backups.

### Vercel becomes optional, and that is the point

With Oracle running the API, Vercel is left holding only the static build plus
two thin proxies (`api/scan/page.js` renders an OG shell, 145 lines;
`api/waitlist/application.js` forwards to the backend, 148 lines). Both could
live in the backend or in a Pages Function, and `Frontend/` is a plain static
output that Cloudflare Pages serves for free with no commercial-use clause.

So the full end state is **Cloudflare Pages + Cloudflare Tunnel + Oracle +
Supabase** — four vendors, $0, no non-commercial ToS anywhere. Keeping Vercel in
the short term costs nothing except the §6 risk, which is a business decision,
not a technical one.

### What is left if you truly have no card

Checked December 2026 — the card-free options for a 24/7 Node **and** Python
process have largely closed:

| Host | Card-free? | Verdict |
|---|---|---|
| Render free | Yes | Where you are. 5 GB/workspace → suspended, no card, no appeal. |
| Cloudflare Workers/Pages | **Yes** | No bandwidth meter at all — but cannot run Python, and 10 ms CPU (§2). |
| Railway Free | Yes | $5 of usage/month, 1 vCPU / 0.5 GB, **sleeps 5–10 min**, no custom domains on Free. Could hold *one* small service badly. |
| Koyeb free | No | New accounts must take Pro ($29/mo) first. |
| Hugging Face Docker Spaces | No | Docker/Gradio Spaces now need PRO ($9/mo); Static Spaces stay free. |
| Northflank Sandbox | No | Always-on, but a payment method is required to create resources. |
| Fly.io | No | $1 one-time without a card; ongoing needs a card. |
| Google Cloud Run | No | Card required at signup. |

So: with no card and no money, **there is no free 24/7 home for this
codebase** other than Render-with-reduced-bandwidth. That is the honest answer
to "is this possible" — possible to *reduce* Render to a sliver, not to
*replace* it for free.

## 5a. Option C — the surgical Cloudflare split (card-free, recommended now)

Move only what Cloudflare is genuinely good at, and leave the Express app where
it is:

| Workload | Move to | Why it works |
|---|---|---|
| `Frontend/` (Landing + Dashboard static build) | **Cloudflare Pages** | Unlimited static requests, commercial use allowed, no card. Removes Vercel Hobby's ToS risk *and* the 100 GB transfer ceiling. |
| `POST /api/v1/pixel/collect` | **Worker** + Upstash | Tiny payloads, needs to be fast and always-on, no Prisma. |
| `POST /api/v1/public/scan` and `GET /scan/:id` | **Worker** + Cache API, origin fallback | Public, cacheable, bot-exposed — the worst bandwidth offender (§0). Edge cache means repeat views never reach Render. |
| `GET /health`, `/ready` | **Worker** (proxied) | Kubernetes-style probes shouldn't cost origin egress. |
| Shopify webhooks | **Worker** ingress → queue → Render | ACK in milliseconds; survives a sleeping origin. |
| Everything else (226 endpoints, Prisma, reports, scheduler) | **Render**, unchanged | Not portable, not worth porting. |
| Python ML | **Render**, wake-on-demand | No free alternative exists. |

This is the only path that is card-free, shrinks Render's bandwidth to near
zero, and costs days rather than weeks. It also happens to be the incremental
version of the rewrite in §4: every endpoint you move to a Worker later is one
you don't have to port under pressure.

---

## 6. The thing that actually costs you money right now

**Vercel Hobby is non-commercial only.** Terms §4 and the Fair Use Guidelines
(last updated 2026-09-14): *"Hobby teams are restricted to non-commercial
personal use only. All commercial usage of the platform requires either a Pro
or Enterprise plan."* "Commercial" explicitly includes *advertising the sale of
a product or service* and *requesting or processing payment*. Revluma is a paid
Shopify product with billing routes in `Backend/src/route/billingRoute.js`.
Vercel does pause accounts over this, without notice.

Cloudflare Pages has no such clause and no static-request billing. Moving the
frontend there is **half a day of work and removes the single largest
account-death risk in your current stack** — and it happens to be exactly the
"put Cloudflare in the architecture" step you asked for.

Also worth knowing about the rest of the free tiers, since they're already
loaded: Supabase Free pauses a project after ~7 days without database activity
and has **no backups**, and your own capacity doc says the free tier holds
about 10 merchants, with ~$39/mo (Supabase Pro + 2× Render Starter) needed at
500. None of the options below changes that ceiling.

---

## 7. Recommended order

| # | Step | Value | Effort | Cost | Card? |
|---|---|---|---|---|---|
| 0 | **gzip** (`compression()` / `GZipMiddleware`) + scanner byte caps + Cloudflare orange-cloud proxy | Likely the difference between suspended and not | ~4 h | $0 | no |
| 1 | Frontend Vercel → **Cloudflare Pages** (`_redirects`/`_headers`, two Pages Functions) | Removes ToS pause risk, unlimited static, no bandwidth meter | ~5–8 h | $0 | no |
| 2 | Move `/pixel/collect`, `/public/scan`, `/scan/:id`, `/health` to a **Worker** with edge cache | Kills the bandwidth hogs at origin | 2–3 days | $0 | no |
| 3 | Redis → **Upstash** REST (keep `ioredis` as fallback) | Portable locks/limits | ~1 day | $0 (500k cmds) | no |
| 4 | Trim `vercel.json`; keep a `*.vercel.app` redirect | One source of truth | ~1 h | $0 | no |
| 5 | **Oracle Always Free VM** + Docker Compose + Cloudflare Tunnel; cut Render over → `deploy/oracle/README.md` | Removes the bandwidth meter and the nap entirely | 1–2 days | $0 | **yes** |
| 6 | Workers + Hono rewrite of the remaining API | Strategic, not urgent | weeks | $0 | no |

**Start at 0.** It needs no new host, no card, and it is the only step that
prevents the same suspension on 1 February. Steps 1 and 2 are next; they are
also the ones that stay valuable whichever compute you end up on.

---

## 8. What must be rewritten in code, whichever option wins

- `utils/keepAlive.js`, `KEEPALIVE_NAP*`, `.github/workflows/backend-wake.yml`
  → deleted if compute is always-on (Option B), replaced by Cron Triggers if
  Workers carry the scheduler (Option A).
- `services/pythonPresence.js` on-demand gating (`PYTHON_ON_DEMAND`,
  `PYTHON_BACKGROUND_WINDOW_MS`) → force `PYTHON_ALWAYS_ON=true` once Python is
  warm, or keep it for Render.
- `app.js:57` / `replayHarness.js:501` build marker → `RENDER_GIT_COMMIT`
  becomes `CF_PAGES_COMMIT_SHA` / `GIT_COMMIT`.
- `deploy/render-free-tier.md` stops being the source of truth; this file
  replaces it.
- `deploy/api-custom-domain.md` step 2 (the grey-cloud CNAME to
  `revluma-backend-lqve.onrender.com`) becomes a Tunnel hostname.
