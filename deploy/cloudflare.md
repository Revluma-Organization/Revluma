# Backend on Cloudflare Containers (was Render)

> **Status: staged, not active — do not deploy yet.** Cloudflare Containers
> requires the Workers Paid plan (~$5/month). Until paying for that is an
> option, the backend runs on **Render free** (deploy/render-free-tier.md)
> behind **Cloudflare free DNS** (deploy/api-custom-domain.md) — $0 for both.
> Everything below is prepared and dry-run validated, so the cutover later is
> a checklist, not a project. Nothing here runs unless you deploy it.

Revluma's backend is prepared to move from Render to Cloudflare Containers.
The stack after the migration:

| Piece | Before (live today) | After (staged) |
|---|---|---|
| Code | GitHub | GitHub (unchanged) |
| Frontend | Vercel | Vercel (unchanged) |
| Database | Supabase Postgres | Supabase (unchanged) |
| Redis | existing Redis URL | unchanged |
| Node API | Render free (Revluma-backend) | Cloudflare Container `RevlumaNodeContainer` |
| Python intel | Render free (Revluma-Python) | Cloudflare Container `RevlumaPythonContainer` |
| Public API | `api.getrevluma.com` → CNAME → onrender | `api.getrevluma.com` → Workers custom domain (same Cloudflare zone) |

Nothing about the app's public contract changes: the hostname, cookies,
Shopify OAuth callback, webhook URLs, and `VITE_API_URL` all stay exactly as
they are.

## Why Containers (not Workers)

The backend is a long-lived Express process: Prisma/Postgres connections,
ioredis, `setInterval` scheduler jobs, session housekeeping, graceful
shutdown, and a separate Python/FastAPI service. Cloudflare Containers runs
the existing `Backend/Dockerfile` and `python/Dockerfile` images essentially
as-is behind a thin routing Worker (`cloudflare/worker.js`). A Workers-only
rewrite (Cron Triggers, Durable Objects, Hyperdrive) was rejected as far more
risk for the same behaviour.

## Prerequisites

1. **Cloudflare account that manages the `getrevluma.com` zone** — the zone
   is already on Cloudflare (see deploy/api-custom-domain.md).
2. **Workers Paid plan** — Containers are a paid-plan feature (~$5/month;
   confirm current pricing on Cloudflare's pricing page). Container runtime
   additionally bills while a container is running (see "Costs" below).
3. **Docker** locally if you deploy from a machine (`wrangler deploy` builds
   the images); GitHub Actions has it for the CI workflow.
4. `npx wrangler login` (or `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`
   in CI).

## How it runs

```
browser / Shopify
      │  https://api.getrevluma.com  (Workers custom domain, TLS at Cloudflare)
      ▼
cloudflare/worker.js  ── proxy headers normalised (x-forwarded-host,
      │                   x-forwarded-for from CF-Connecting-IP)
      ├── /_py/*  ──► RevlumaPythonContainer :8000  (FastAPI, sleeps after 15m idle)
      └── everything else ──► RevlumaNodeContainer :8080 (Express, kept warm)
                                    │
                                    ├── PYTHON_SERVICE_URL=https://api.getrevluma.com/_py
                                    │     (Worker strips /_py and proxies to Python)
                                    ├── Supabase Postgres via Prisma (DATABASE_URL)
                                    ├── Redis (REDIS_URL, optional — in-memory fallback)
                                    └── keep-alive: pings its own /health every 10 min
```

- **Scheduler**: unchanged — it still runs inside the Node process. The
  keep-alive ping keeps that process warm 24/7, exactly like Render.
- **Python on demand**: `PYTHON_ON_DEMAND=true` reproduces the Render policy
  (deploy/render-free-tier.md): background jobs that call Python only run
  while Rev is in use, and a Rev request wakes Python with one `/health` call.
- **Sleep**: if you set `KEEPALIVE=off` in `wrangler.toml`, the Node container
  sleeps after 15 idle minutes and the scheduler pauses until the next
  request (safe — job work waits in Postgres — but delayed).
- **Migrations**: `npm start` still runs `prisma migrate deploy` before the
  server boots (Backend/package.json `prestart`), so schema changes ship with
  the image.

## One-time setup

### 1. Secrets (from the Render dashboards)

Copy **every** environment variable from Render → Revluma-backend → Settings
→ Environment, and from Render → Revluma-Python. Non-secret values belong in
`wrangler.toml` `[vars]` (most are already there); secrets are uploaded one
by one — they are passed into both containers at start and never baked into
an image:

```bash
cd <repo>
npx wrangler login          # the account that manages getrevluma.com

# Core — same values Render has today
npx wrangler secret put DATABASE_URL        # Supabase Postgres (pooler URL)
npx wrangler secret put REDIS_URL           # if you use one; optional
npx wrangler secret put COOKIE_SECRET
npx wrangler secret put JWT_SECRET
npx wrangler secret put JWT_REFRESH_SECRET
npx wrangler secret put SHOPIFY_API_KEY
npx wrangler secret put SHOPIFY_API_SECRET
npx wrangler secret put SHOPIFY_TOKEN_ENCRYPTION_KEY
npx wrangler secret put ML_INTERNAL_KEY     # Node ↔ Python internal auth

# Email / error reporting (whichever the Render services had set)
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put SENDGRID_API_KEY
npx wrangler secret put SENTRY_DSN

# Python AI providers (from Revluma-Python's env)
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY

# Webhook signature secrets — without these, inbound webhooks fail verification
npx wrangler secret put MESSAGE_WEBHOOK_SECRET
npx wrangler secret put WOOCOMMERCE_WEBHOOK_SECRET
npx wrangler secret put RESEND_WEBHOOK_SECRET
npx wrangler secret put SENDGRID_WEBHOOK_VERIFICATION_KEY
npx wrangler secret put EVENT_TRACKING_SECRET

# …plus anything else either Render service had set (Cloudinary, Google,
# Apple, admin keys, feature flags). The rule: if Render had it, Cloudflare
# gets it. Extra vars are harmless — containers ignore what they don't use.
```

`DIRECT_URL` is optional: `Backend/scripts/run-prisma.js` derives it from
`DATABASE_URL` when unset.

### 2. Deploy

**From CI (recommended):** add repository secrets `CLOUDFLARE_API_TOKEN`
(create with the *Edit Cloudflare Workers* template, plus **Zone → DNS →
Edit** for `getrevluma.com` so the custom domain can be attached) and
`CLOUDFLARE_ACCOUNT_ID`, then merge to `main`. `.github/workflows/deploy-backend.yml`
builds both images and runs `wrangler deploy`.

**Locally:**

```bash
npm ci
npx wrangler deploy
```

**DNS cutover order (first deploy only):** wrangler attaches the Workers
custom domain `api.getrevluma.com`, which conflicts with the existing grey
`CNAME api → revluma-backend-lqve.onrender.com`. Either delete that CNAME in
Cloudflare DNS immediately before deploying (a few minutes of API downtime on
the first cut — Shopify webhooks retry and the waitlist page retries for ~90s),
or pre-build by deploying once with the `routes` block commented out (verify
on the `workers.dev` URL), then delete the CNAME and deploy again with routes
enabled — the second deploy is fast because the images are cached.

The `onrender.com` hostname keeps working until you decommission Render, so
keep both Shopify callback URLs allowed during the transition.

### 3. Verify

```bash
curl -s https://api.getrevluma.com/health
# → {"status":"ok", ..., "release":"<commit sha>"}   (sha comes from CI --var GIT_COMMIT)

curl -s https://api.getrevluma.com/ready
# → database_ready: true, scheduler.available: true, python_* fields present,
#   beta_automation_ready: true when configured
```

Then walk the behaviour that matters:

1. **Sign-in cookies**: log in through `https://getrevluma.com` — the
   refresh cookie on `api.getrevluma.com` must be `SameSite=Lax; Secure`
   (DevTools → Network → Set-Cookie). Existing sessions survive: the hostname
   never changed.
2. **Shopify OAuth**: connect a store end-to-end; the callback must land on
   `https://api.getrevluma.com/api/v1/shopify/callback`.
3. **Webhooks**: edit a product in the store and confirm Shopify reports the
   webhook delivered to `https://api.getrevluma.com/api/v1/webhooks/...`.
   The webhook drift reconciler rewrites any stale onrender URIs to
   `BACKEND_URL` (= `api.getrevluma.com`) on the next store sync.
4. **Python**: open Rev and send a message (first call may wait through a
   cold start); `/ready` should show `python_ready: true` afterwards.
5. **Scheduler**: `/ready` → `scheduler.business_state.last_completed_at`
   should be recent (the keep-alive keeps the container awake).
6. **Build marker**: `/health` `release` equals the commit CI deployed —
   this is how "is the fix live?" stays answerable.

## Environment reference

| Where | Holds | Examples |
|---|---|---|
| `wrangler.toml` `[vars]` | non-secret, committed | `NODE_ENV`, `BACKEND_URL`, `FRONTEND_URL`, `PYTHON_SERVICE_URL`, `PUBLIC_API_HOSTS`, `SHOPIFY_REDIRECT_URI`, `PYTHON_ON_DEMAND`, `KEEPALIVE_NAP`, `KEEPALIVE` |
| `wrangler secret put` | secrets | `DATABASE_URL`, `REDIS_URL`, cookie/JWT secrets, Shopify keys, `ML_INTERNAL_KEY`, email/API keys, webhook secrets |
| `--var GIT_COMMIT:<sha>` | per-deploy marker (CI passes it) | `/health` + `/ready` `release` |
| Dockerfile `ENV` | image-fixed defaults only | `PORT=8080` (Node), `PORT` default 8000 (Python) |

Anything set on Render that is not listed above still needs to be carried
over — treat the Render environment pages as the checklist.

## Costs

- **Workers Paid** (required for Containers) — flat monthly fee.
- **Container runtime** — billed while containers run, by instance size
  (set per service in `cloudflare/worker.js`: both `basic` = 1/4 vCPU,
  1 GiB). With the defaults, Node runs ~24/7 (keep-alive) and Python is
  on-demand (~15 minutes past the last Rev use). Check Cloudflare's current
  pricing for exact rates.
- To cut cost: set `KEEPALIVE = "off"` in `wrangler.toml` (Node sleeps when
  idle; background jobs pause and resume later — by design), and/or drop the
  `instance` values in `cloudflare/worker.js` to `lite` (256 MiB — tight for
  Node with Prisma).

## After you're confident: decommission Render

1. Soak for a few days on `/health`, `/ready`, sign-in, Shopify, and webhooks.
2. In Shopify Partners → the app → Configuration → Allowed redirection
   URL(s): remove `https://revluma-backend-lqve.onrender.com/api/v1/shopify/callback`
   (only after Render is off — until then it is the rollback path).
3. In Cloudflare DNS nothing else to do — the `api` record now belongs to the
   Workers custom domain.
4. Render → delete (or stop) Revluma-backend and Revluma-Python, and remove
   the `api.getrevluma.com` custom domain from the backend service.
5. Delete `.github/workflows/backend-wake.yml` (it only exists to wake the
   nightly Render nap). Keep `deploy/render-free-tier.md` as the operating
   policy **if you ever roll back**.

## Rollback (Render back up in minutes)

Render services and their environment are untouched until you delete them.

1. In Cloudflare DNS: delete/detach the Workers custom domain for `api`
   (`npx wrangler delete` removes the Worker entirely, or remove the route),
   then re-create `CNAME api → revluma-backend-lqve.onrender.com` (DNS only).
2. Render serves `api.getrevluma.com` again — same hostname, cookies intact.
3. If rolling back to the free tier: the nap settings and
   `.github/workflows/backend-wake.yml` stay in the repository the whole
   time — just re-check them against `deploy/render-free-tier.md`.
4. Frontend and Shopify config need no changes either way — the hostname
   never moves.

## Local development

Unchanged: `cd Backend && npm run dev` runs against your local `.env` with no
Cloudflare involvement. `npx wrangler dev` runs the Worker + containers
locally but requires a Docker daemon; it is optional and only useful for
touching `cloudflare/worker.js` itself.
