# Migration runbook: Render → Oracle (+ Cloudflare)

Target architecture: **Cloudflare** (DNS/proxy/WAF) · **Oracle** (backend +
python compute) · **Vercel** (frontend) · **Supabase** (Postgres/Auth) ·
**GitHub** (source/CI). Render is retired.

Work in phases. Each phase has a checkpoint — do not proceed until it passes.
Everything before Phase 4 is reversible in minutes.

---

## Phase 0 — Prerequisites (no production impact)

- [ ] OCI account; Always Free Ampere A1 VM created per `deploy/oracle/README.md`
      (note its public IP).
- [ ] Cloudflare account; `getrevluma.com` added as a site (Free plan).
- [ ] Supabase: allow connections from the VM — if "allowed IPs" / network
      restrictions are configured, add the VM's IP. (Default Supabase allows all;
      check Project Settings → Database → Network restrictions.)
- [ ] Redis (Upstash): add the VM's IP to the allowlist if one is set.
- [ ] Secrets inventory: everything in `deploy/oracle/.env.example` filled from
      the current Render env groups.

**Checkpoint:** accounts exist, VM reachable over SSH.

## Phase 1 — Stack live on the VM (no production impact)

- [ ] `setup-vm.sh` run; `deploy/oracle/.env` filled; `docker compose up -d --build`.
- [ ] `docker compose ps` → backend, python, caddy all `healthy`.
- [ ] Direct checks on the VM:
      `curl -fsS http://localhost:8080/health` and `...:8000/health`.
- [ ] Edge check by IP: `curl -fsS -H "Host: api.getrevluma.com" http://<VM-IP>/health`
      (or `--resolve api.getrevluma.com:443:<VM-IP> https://api.getrevluma.com/health`
      once Caddy has its cert — needs DNS pointing first, see below).

**Checkpoint:** all three containers healthy; backend answers on the VM IP.

## Phase 2 — DNS: registrar → Cloudflare, api → Oracle

Order matters; each step is independently safe.

1. Move nameservers to Cloudflare (dashboard guides you). Existing records are
   imported — **verify** the Vercel records (`@`, `www` CNAMEs) match
   `deploy/cloudflare/README.md` before going active. Site keeps working
   through the switch.
2. Change `api` record: `CNAME → revluma-backend-lqve.onrender.com` **becomes**
   `A → <VM public IP>`, **DNS-only (grey cloud)**, TTL 60s for the cutover day.
3. Wait ~1–2 min (TTL), then Caddy auto-issues the cert.
   `curl -fsS https://api.getrevluma.com/health` from your laptop must answer
   **from the VM** (response header `Server` is absent — Caddy strips it;
   Render responses carry `server: render` — an easy tell).

**Checkpoint:** `api.getrevluma.com` serves from Oracle. Render services still
running (idle). Frontend unchanged and working.

> Note: Prisma `migrate deploy` runs at backend boot — the VM backend already
> migrated Supabase in Phase 1. Supabase schema is shared; no DB move happens
> in this migration at all.

## Phase 3 — Verify real traffic (24–48h soak)

- [ ] Sign-in / session flow on getrevluma.com (cookies: `api.getrevluma.com`
      is unchanged, so first-party cookie logic in `cookieOptions.js` /
      `publicApiHost.js` needs no change).
- [ ] Shopify: OAuth install round-trip on a dev store; webhook delivery
      (Partner Dashboard webhooks point at `api.getrevluma.com` — hostname
      unchanged, so no Shopify-side change is needed).
- [ ] Rev (Python) answers instantly — no cold start, no wake minute.
- [ ] Scheduler jobs run on schedule (Sentry/logs: business state, briefings).
- [ ] `keepalive_skipped` / no keepalive logs on the VM (Render-only feature).
- [ ] Sentry quiet; `docker compose logs` clean.

**Checkpoint:** 48h with no regression. Only then retire Render.

## Phase 4 — Retire Render

1. Suspend both Render services (keep them, suspended, for a week as rollback).
2. Delete `.github/workflows/backend-wake.yml` (its only job was waking Render
   after the nightly nap).
3. Mark `deploy/render-free-tier.md` and `deploy/api-custom-domain.md` as
   superseded by `deploy/oracle/` + `deploy/cloudflare/`.
4. Optionally orange-cloud `api` (proxy on) after a week — see
   `deploy/cloudflare/README.md` §2.
5. Delete the Render services + env groups when the rollback window closes.

## Rollback (any point before Phase 4 step 5)

`api` DNS back to `CNAME revluma-backend-lqve.onrender.com` (DNS-only, TTL 60),
unsuspend the Render services if suspended. Under two minutes. Database and
Redis never moved, so there is no data rollback to plan.

## Code changes already made for this migration

- `Backend/src/utils/keepAlive.js` — keep-alive loop is a no-op unless
  `RENDER=true` (or `KEEPALIVE=on`). `pythonPresence.isOnDemand()` already
  behaves the same way, so the Render sleep-era machinery simply never engages
  on the VM.
- `Backend/Dockerfile` (new), `deploy/oracle/` (new), `deploy/cloudflare/`
  (new), `.github/workflows/deploy-oracle.yml` (new).
