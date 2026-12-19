# Free self-hosted backend (Oracle Cloud Always Free)

> **STATUS: PREPARED — NOT EXECUTED.** No host has been provisioned and no
> traffic has moved. Live production remains **Render free tier +
> Cloudflare free DNS at $0** until every step below is deliberately run.
> Nothing here affects Render, Shopify, Supabase, or DNS until the cutover
> step (step 8), which is a single reversible DNS edit.

## Why this exists

The Dec 2026 outage (backend down since ~Dec 10-11) was the third
free-limit event in one quarter:

| Date | Event |
|---|---|
| 2026-10-16 | Render: 750 instance hours exhausted → suspended |
| 2026-11-07 | Render: 5 GB bandwidth exhausted → suspended until Dec 1 |
| 2026-12-11 ~ | Render: suspended again mid-month (hours math can't explain it; bandwidth cap pattern) |
| 2026-12-18 | Supabase: `Revluma-Database` auto-paused after 7 days with zero queries (a consequence of the backend being dead) |

Render's free tier cannot host this backend through a whole month at its
current traffic. This runbook moves it to a host with **no monthly
consumption clocks at all**: an always-on VM you own under Oracle's
Always Free allowance.

## Alternatives researched (2026-12-19) — why not the others

| Host | $0 offer | Verdict |
|---|---|---|
| **Oracle Cloud Always Free** | 2 OCPU + 12 GB RAM VMs, 200 GB storage, ~10 TB egress/mo, **no time limit** | ✅ **chosen** — card on file, but $0 charged inside Always Free limits |
| Google Cloud e2-micro | 1 × 1 GB VM always free, **but only 1 GB egress/month** | ❌ this API burned ~5 GB in 10 days on Render → GCP would silently bill overage |
| AWS (accounts after 2025-07-15) | $200 credit, free plan **ends after 6 months** (then resources erased) | ❌ cliff, not a home |
| Fly.io Free plan | $5/mo usage with a card; crossing $5 auto-moves you to billed plan for the **whole month** | ❌ overage risk violates "never pay" |
| Railway Free | ~$1/mo usage ≈ 100 MB RAM | ❌ too small |
| Koyeb Free | 512 MB but **$29 card pre-auth hold**, defaults to $29/mo Pro plan | ❌ |
| SnapDeploy Free | 100 container-h/mo, **no custom domains on free** | ❌ webhooks need `api.getrevluma.com` |
| Own computer + cloudflared | $0, no card | fallback (step 11) — power/internet outages take the site with them |
| Render (current) | 750 h + 5 GB/mo | ❌ mid-month suspension treadmill |

## The honest catches of Oracle Always Free (read before starting)

1. **A credit/debit card is required at signup** (identity verification).
   Nothing is charged while you stay inside Always Free limits — same
   "free" standard, first card on file for this project.
2. **Never click "Upgrade"** to Pay As You Go. There is no downgrade path.
3. **Capacity**: Ampere A1 VMs are often out of stock. Retry (other
   availability domains, later in the day). A1 must live in your **home
   region** — choose the home region carefully at signup (step 1).
4. **Idle reclamation**: Oracle may reclaim an Always Free VM if, over
   7 days, CPU *and* network *and* memory (A1) are all under 20%.
   - Our sizing defeats this: a **4 GB shape** with these services running
     sits at ~30% memory steady-state — the memory test alone can never
     read "idle" while the stack is up.
   - Belt-and-suspenders (optional): `crontab -e` →
     `0 */6 * * * (openssl speed rsa2048 >/dev/null 2>&1 & sleep 45; kill %1 2>/dev/null) || true`
     keeps the CPU 95th-percentile honest too.
5. **Account idle**: log into the Oracle console every few weeks
   (30-day inactivity can flag the account).
6. Stay ≤ 2 OCPU / 12 GB / 200 GB total — Oracle does **not** auto-burst
   to paid; exceeding disables instances instead of charging you.

## Runbook

### 0. Gather (10 min, no changes)

- **Supabase region**: Supabase dashboard → `Revluma-Database` →
  Project Settings → General → **Region**. You need it for step 1.
- **Render env vars**: Render dashboard → both services → Environment →
  copy all keys to a scratch file (they go into step 5).
- **GitHub PAT**: create a fine-grained PAT (this repo, Contents: Read)
  so the VM can clone the repo.

### 1. Oracle signup (home region = same continent as Supabase)

cloud.oracle.com → Start for free → verify email → phone → card.

| Supabase region | Oracle home region |
|---|---|
| us-east-1 (N. Virginia) | `us-ashburn-1` |
| us-east-2 (Ohio) | `us-chicago-1` |
| us-west-1 (S. California) | `us-phoenix-1` |
| eu-west-1 (Ireland) | `uk-london-1` |
| anything else / unsure | nearest above; `us-ashburn-1` has the best A1 capacity |

Pick the home region **once** — Always Free instances only exist there.

### 2. Create the VM

Compute → Instances → **Create Instance**:

- Name: `revluma-vm`
- Image: **Ubuntu 24.04 (or 22.04) — "Always Free eligible"**
- Shape: Change shape → **VM.Standard.A1.Flex → 1 OCPU, 4 GB RAM**
- Boot volume: **47 GB** (the minimum; within the 200 GB allowance)
- Upload your SSH public key → **Create**
- If "out of capacity": retry another availability domain / later. Never
  switch to a non–Always-Free shape.

### 3. Firewall

With the tunnel path (step 6) **no inbound ports are needed** —
cloudflared dials out. Leave the default security list as-is.

### 4. Prepare the VM

```bash
ssh ubuntu@<VM_PUBLIC_IP>
sudo apt-get update -y
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER     # re-login for group to apply

git clone https://<PAT>@github.com/Revluma-Organization/Revluma.git
cd Revluma
git remote set-url origin https://github.com/Revluma-Organization/Revluma.git  # strip token
git checkout arena/f0c2d405-revluma   # `main` once the migration branch merges
```

### 5. Environment file

```bash
cp deploy/env.vm.example Backend/.env.production
# fill every blank from the Render env export (step 0), then:
chmod 600 Backend/.env.production
```

Notes:
- `BACKEND_URL`, `SHOPIFY_REDIRECT_URI`, `PUBLIC_API_HOSTS`,
  `FRONTEND_URL` keep their **api.getrevluma.com values** — the hostname
  does not change, so Shopify needs **zero configuration changes**.
- `docker-compose.yml` overrides `PYTHON_SERVICE_URL`
  (`http://python-intel:8000`), `KEEPALIVE=off`, `PYTHON_ALWAYS_ON=true`,
  `PORT`, `NODE_ENV` — leave those out of the file.

### 6. Cloudflare tunnel (serves `api.getrevluma.com`)

1. Cloudflare Zero Trust (one.dash.cloudflare.com) → **Networks →
   Tunnels → Create a tunnel → Cloudflared** → name `revluma`.
2. Copy the install command's token → put `TUNNEL_TOKEN=<token>` into
   `Backend/.env.production`.
3. **Public hostname — stage it first** on a spare name so nothing
   production-facing changes yet:
   - Hostname: `vmtest.getrevluma.com` → Service: `http://node-api:8080`
   - Cloudflare auto-creates the DNS record.
4. `docker compose --profile tunnel up -d --build`
5. Verify: `https://vmtest.getrevluma.com/health` returns JSON with the
   release sha; `/ready` reports DB + scheduler + python.

### 7. Local checks (still zero production impact)

```bash
docker compose ps                     # all healthy
curl -s localhost:8080/health         # {"status":"ok",...,"build":<sha>}
docker compose exec node-api node -e \
  "fetch('http://python-intel:8000/health').then(r=>r.text().then(console.log))"
```

### 8. Cutover (one DNS edit, ~60 seconds, reversible)

1. In the tunnel's Public Hostnames, **change `vmtest` →
   `api.getrevluma.com`** (if Cloudflare complains the `api` CNAME
   already exists: delete the old Render CNAME in DNS first, or edit the
   existing CNAME's target to the tunnel's `<UUID>.cfargotunnel.com`
   value instead).
2. Immediately verify:
   - `https://api.getrevluma.com/health` → same release sha as before
   - `https://api.getrevluma.com/ready` → DB ok, scheduler ok, python ok
   - Sign-in works (cookie `SameSite=Lax` on the api host)
   - Shopify Admin → Settings → Notifications/Webhooks → next delivery
     succeeds (same URL as before — nothing to reconfigure)
   - `https://api.getrevluma.com/api/v1/...` through the frontend

### 9. Post-cutover (same day)

- **Edit `.github/workflows/backend-wake.yml`**: set
  `BACKEND_URL: https://api.getrevluma.com` and push — it becomes a free
  daily uptime check against the live hostname (its test only asserts
  cron timing, so `npm test` stays green).
- **Export Render logs before touching Render** (Service → Logs →
  download/paste). The recurring `Server failure: Exited with status 1`
  alerts from Dec 1-8 need a root-cause look — on the VM this becomes
  `docker compose logs node-api python-intel`, always available.
- Keep Render services alive **1-2 weeks as rollback** (they auto-resume
  Jan 1). Rollback = repoint the `api` CNAME back to
  `revluma-backend-lqve.onrender.com`.

### 10. Decommission Render (after the soak)

1. Confirm two weeks of green uptime + successful webhook deliveries.
2. Render → delete both services (stops all Render involvement).
3. Retire the scratch PAT; keep `backend-wake.yml` (now pinging the
   tunnel hostname).
4. Ops habits change — **stop watching Render's 15th-of-month billing**;
   instead: Oracle console login every few weeks, Limits page sanity
   check monthly, and the wake workflow's run history as uptime log.

### 11. Fallback if no card is possible

Same VM steps on **your own computer** + the same cloudflared tunnel
(`docker compose --profile tunnel up -d` at home), dynamic-IP-safe because
the tunnel dials out. Cost: $0, no card. Risk: power or internet outages
in Maiduguri take `api.getrevluma.com` down with them — acceptable only as
a stopgap while waiting for Render's Jan 1 auto-resume.

### Backups (monthly, regardless of host)

Supabase Free has **no backups/PITR** — take one dump yourself:

```bash
# direct connection string (pg_dump breaks via the pooler on 6543);
# password = the one in Supabase → Connect → Session pooler/direct
pg_dump "$DATABASE_URL_DIRECT" | gzip > revluma-$(date +%F).sql.gz
```

Copy the file **off the VM** (your machine). C2 notes:
`docs/c2-prior-art/…` — direct host `db.jblpgqmbgdlzitprudgt.supabase.co:5432`.

## Costs

**$0, indefinitely**, while inside Always Free limits (2 OCPU / 12 GB /
200 GB / ~10 TB egress — this stack uses ~10% of that). The only things
that can ever bill: clicking *Upgrade*, creating non–Always-Free
resources, or exceeding storage limits. Set an email budget alarm in
Oracle → Budgets as a tripwire.

## Verification checklist (after cutover)

- [ ] `/health` shows the expected release sha
- [ ] `/ready`: DB ✓ scheduler heartbeat ✓ python ✓
- [ ] Login round-trip sets `SameSite=Lax` cookie on `api.getrevluma.com`
- [ ] Shopify OAuth round-trip completes
- [ ] Next webhook delivery shows 2xx in Shopify
- [ ] `docker compose ps` all healthy after a VM reboot
      (docker + `restart: always` bring everything back)
- [ ] `backend-wake.yml` run succeeds (green check on GitHub)
- [ ] Supabase stays `ACTIVE_HEALTHY` with continuous query activity
