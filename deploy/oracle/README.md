# Revluma on Oracle Cloud Always Free + Cloudflare Tunnel

The zero-cost replacement for Render: the same `Backend/` and `python/` code,
running on a VM you control, reachable only through Cloudflare. No metered
bandwidth, no 750-hour budget, no spin-down, no nightly nap.

```
                    ┌──────────────────────────────┐
Browser ── HTTPS ──►│ Cloudflare (free)            │
                    │ DNS · WAF · cache · TLS      │
                    └──────────────┬───────────────┘
                                   │ outbound-only tunnel
                    ┌──────────────▼───────────────┐
                    │ Oracle A1 VM (Always Free)   │
                    │  cloudflared                 │
                    │  backend  :8080  (Express)   │
                    │  python   :8000  (FastAPI)   │
                    │  redis    :6379  (locks)     │
                    └──────────────┬───────────────┘
                                   │ TLS to the pooler
                    ┌──────────────▼───────────────┐
                    │ Supabase (free)              │
                    │ Postgres · Auth · Storage    │
                    └──────────────────────────────┘
```

**Prerequisite, and the one hard blocker:** Oracle verifies identity with a
payment card at signup (a ~$1 authorisation, refunded; Always Free resources
are never charged). Without a card this option is unavailable and the fallback
is §0a of `deploy/hosting-migration-cloudflare.md` — cut Render's bandwidth and
stay put.

---

## 1. Create the VM

1. **Sign up** at <https://cloud.oracle.com> and pick a **home region** close to
   your users (for Nigeria: `eu-frankfurt-1`, `uk-london-1`, or
   `me-jeddah-1`). The home region is permanent for Always Free resources.

   > Two different accounts get confused here. `profile.oracle.com` is the
   > Oracle.com *profile* — name, address, subscriptions. It cannot create
   > servers. The **OCI Console** at `cloud.oracle.com` is where compute lives,
   > and it needs a **tenancy**, created by completing the Free Tier signup
   > (country, card verification, home region). If `cloud.oracle.com` greets you
   > with a signup form rather than a dashboard, that tenancy does not exist
   > yet.
   >
   > The OCI sign-in page asks for a **"Cloud Account Name"** — that is the
   > *tenancy* name chosen during signup (write it down), **not** your name and
   > not your email. Before signup there is nothing to type there; use the
   > **"Not an Oracle Cloud customer yet? Sign Up"** link at the bottom of that
   > page, or <https://signup.cloud.oracle.com/>.
   > Always Free compute is offered in the **home region only**. If the tenancy
   > was created in a different region than you intended, you cannot move it —
   > you either build there or create a new tenancy. Check the region selector
   > (top right of the Console) *before* creating anything.

2. **Compute → Instances → Create.**
   - **Image:** Canonical Ubuntu 24.04 (aarch64).
   - **Shape:** `VM.Standard.A1.Flex` — **4 OCPU / 24 GB** is inside Always
     Free (the allowance is 4 OCPU + 24 GB total).
   - **Boot volume:** 100 GB (the free allowance is 200 GB of block storage).
   - **SSH key:** upload yours, or let Oracle generate one and download it.
3. **If you get "Out of host capacity"** — normal for A1 in busy regions. Retry
   across availability domains, try a smaller shape (2 OCPU / 12 GB), or try
   again later. As a last resort the Always Free AMD micro shapes (2 × 1 GB)
   exist, but 1 GB will not hold the Python image comfortably; you would put
   Node on one and Python on the other and expect friction.
4. Note the public IP. It is only used for SSH — the app never accepts inbound
   traffic on the internet interface.

### If more than one person needs access

Do **not** share the tenancy owner's login. That account is tied to one person's
email and one person's MFA factor (FIDO key / passkey), so the second person hits
a hardware prompt they cannot satisfy — and a lost key locks everyone out of the
whole tenancy. Oracle expects separate IAM users:

1. Owner signs in to the Console → **Identity & Security → Domains → Default →
   Users → Create user**.
2. Give the user their own email; they receive
   an activation link and set their own password and MFA.
3. Put the new user in the **Administrators** group, or, for least privilege,
   attach a narrower policy for the compartment you use.

Both people then sign in at `cloud.oracle.com` with **their own** identity,
same tenancy name, same "Default" identity domain.

If the owner has lost their FIDO key, nobody can administer the tenancy until
Oracle Support recovers it. That is the strongest argument for getting the
second user created *before* building anything.

## 2. Harden the box (10 minutes, do not skip)

```bash
ssh ubuntu@<public-ip>
sudo timedatectl set-timezone UTC          # schedules assume UTC

# Only SSH should ever be open. Everything else arrives through the tunnel.
sudo ufw allow OpenSSH
sudo ufw --force enable

# 24 GB is enough; add a small swap file anyway for the Python build step.
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get -y install unattended-upgrades && sudo dpkg-reconfigure -plow unattended-upgrades
```

## 3. Install Docker (arm64)

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker
docker compose version
```

## 4. Get the code and the secrets

```bash
git clone https://github.com/Revluma-Organization/Revluma.git
cd Revluma/deploy/oracle

cp .env.example .env
chmod 600 .env
nano .env          # fill in every blank; TUNNEL_TOKEN comes in step 7
```

`DATABASE_URL` / `DIRECT_URL` are copied from Supabase → Project Settings →
Database. Keep the explicit `connection_limit` — `Backend/src/configs/database.js`
budgets Node + Python against Supabase Free's 60-connection ceiling.

## 5. Build on the VM, not elsewhere

```bash
cd ~/Revluma/deploy/oracle
docker compose build 2>&1 | tee /tmp/build.log
```

Two reasons this must happen here:

- **Prisma.** `prisma/schema.prisma` has no `binaryTargets`, so the query engine
  is resolved for the machine that runs `prisma generate` (inside `npm ci`).
  Building on the ARM VM produces the arm64 engine. Building an x86 image
  locally and copying it over produces an image that crashes at boot with
  "cannot find query engine".
- **`bcrypt`.** Native module; prebuilt arm64 binaries normally match, and the
  builder stage has `python3 make g++` if not.

First build takes 10–20 minutes (the Python image pulls pandas, xgboost,
lightgbm and mlflow — expect ~2.5 GB).

## 6. Migrate the database (once)

```bash
docker compose run --rm backend npm run migrate:deploy
```

This is the same `prisma migrate deploy` that Render's `prestart` runs. It is
idempotent, but run it deliberately rather than on every container start so a
broken migration can't take the API down in a restart loop.

## 7. Bring it up, before touching DNS

```bash
docker compose up -d
docker compose ps
docker compose logs -f backend | tail -40

# From the VM itself:
curl -fsS http://127.0.0.1:8080/health   # no published ports; use the container
docker compose exec backend node -e "fetch('http://127.0.0.1:8080/health').then(r=>r.text()).then(console.log)"
docker compose exec backend node -e "fetch('http://127.0.0.1:8080/ready').then(r=>r.text()).then(console.log)"
docker compose exec python python -c "import urllib.request as u;print(u.urlopen('http://127.0.0.1:8000/health').read()[:200])"
```

`/ready` should report the database as reachable and Python as awake. If it
reports `python_sleeping: true`, `PYTHON_ALWAYS_ON=true` did not reach the
container.

## 8. Cloudflare Tunnel

1. Zero Trust dashboard → **Networks → Tunnels → Create a tunnel** → Cloudflared
   → name it `revluma-oracle`.
2. Copy the **connector token** into `TUNNEL_TOKEN=` in `deploy/oracle/.env`.
3. **Public Hostnames → Add:**
   - Subdomain `api`, domain `getrevluma.com`
   - Service: **HTTP** → `backend:8080`
4. Restart the connector:

```bash
docker compose up -d cloudflared
docker compose logs -f cloudflared     # expect "Registered tunnel connection"
```

The tunnel is outbound-only: no inbound ports, no certificate to renew, and the
origin is not reachable by IP.

## 9. DNS cutover

`deploy/api-custom-domain.md` currently says to point `api` at
`revluma-backend-lqve.onrender.com` with the **proxy off (grey cloud)**.

- Delete that CNAME and the Render custom-domain entry — step 8's public
  hostname created the `api` record for you, proxied (orange cloud).
- Keep the record **proxied**. That is what puts Cloudflare's WAF, caching and
  bot filtering in front of the API.

## 10. Verify — in this order

Automated first, then the human checks:

```bash
chmod +x smoke.sh
./smoke.sh                          # health, /ready, cf-ray, routing, CORS, cold start
./smoke.sh --deep                   # adds one real storefront scan
```

Expect `0 failed`. A `no cf-ray header` failure means DNS is still grey-cloud or
pointing at the old origin — fix that before any of the manual checks below.


| Check | How | Expected |
|---|---|---|
| Health | `curl -s https://api.getrevluma.com/health` | `ok` |
| Build marker | `curl -s https://api.getrevluma.com/ready \| jq .build` | the commit you deployed, not `unknown` |
| Auth cookie | Sign in on `getrevluma.com` | `HttpOnly; Secure; SameSite` set, refresh works |
| **Client IP** | Sign in, open **Active sessions** | **Your real public IP**, not `172.x`/`127.0.0.1` |
| Rate limiting | Hammer a limited endpoint | 429 after the documented limit |
| Shopify webhook | Partner Dashboard → send a test webhook | 200, event rows in Supabase |
| Public scan | `POST /api/v1/public/scan` | report renders, no cold start |
| Rev | Send a question in the dashboard | answers (Python is warm) |
| CORS | Load the dashboard from `getrevluma.com` | no CORS errors |

**The client-IP row is the one that bites**, and it is already handled:
`Backend/src/utils/clientIp.js` now reads `CF-Connecting-IP` **only when the
direct peer is a private address** — which, with no published ports, can only be
our own cloudflared container. It never reads the left-most `X-Forwarded-For`
(the caller writes that one, and it feeds sign-in alerts, session records and
rate limits).

The hop count is `TRUST_PROXY_HOPS`, default `1`. Raise it to `2` only if you put
another proxy in front of the tunnel. If Active sessions still shows `172.x`, or
rate limits never fire, run `./smoke.sh` first, then check that the backend is
actually being reached through cloudflared and not over a published port.

## 11. Keep Render alive as a fallback

Leave the Render services in place (they resume on the 1st) but **do not point
DNS at them**. If Oracle falls over, switch the `api` record back to a
grey-cloud CNAME on the Render hostname and you are on the old stack in
minutes. Delete Render after two clean weeks.

## 12. Then remove the Render-only machinery

Only once the cutover holds. In one PR:

- `Backend/src/utils/keepAlive.js` (and its tests), `KEEPALIVE_*` settings
- `.github/workflows/backend-wake.yml` (repoint it at `/health` instead, if you
  want the uptime signal)
- `PYTHON_ON_DEMAND` / `pythonPresence` gating — set `PYTHON_ALWAYS_ON=true`
  everywhere and delete the on-demand branch
- `RENDER_GIT_COMMIT` / `RENDER` reads in `app.js`, `configs/sentry.js`,
  `middlewares/globalHandler.js`, `controller/waitlistApplicationController.js`,
  `services/leakProgram/replayHarness.js`, plus the tests that simulate Render
- `deploy/render-free-tier.md`: keep as history, prefix with "superseded"

## 13. Backups — Supabase Free has none

```bash
# /home/ubuntu/backup.sh — run nightly by cron, keep 7 days
set -euo pipefail
STAMP=$(date -u +%F)
PGPASSWORD='<db password>' pg_dump \
  -h <host> -U postgres.<ref> -d postgres -Fc \
  -f /home/ubuntu/backups/revluma-$STAMP.dump
find /home/ubuntu/backups -name 'revluma-*.dump' -mtime +7 -delete
```

`sudo apt-get install -y postgresql-client` first. Add
`0 2 * * * /home/ubuntu/backup.sh` to `crontab -e`. Copy the dumps off the VM
occasionally (they are worthless if the VM dies with them).

## 14. Cost and the fine print

| Item | Cost | Catch |
|---|---|---|
| Oracle A1 4 OCPU / 24 GB + 100 GB disk | $0 | Home region fixed; capacity can be unavailable at creation; Oracle may reclaim instances that sit idle for long periods |
| Cloudflare Tunnel, DNS, WAF, cache | $0 | Free plan caps request body at 100 MB, which is fine for this API |
| Supabase Free | $0 | 500 MB database, pauses after 7 days without DB activity, **no backups** |
| Egress from the VM | $0 | Always Free includes 10 TB/month outbound |
| Your time | — | You now own patching, certificates-in-the-tunnel, disk, and restarts |

Two operational notes:

- **Oracle idle reclamation** targets instances with no CPU/network activity for
  seven days. A live API is not idle. Still, keep the GitHub Actions workflow
  that pings `/health` — repoint it from the Render hostname to
  `api.getrevluma.com`.
- **Outbound SMTP ports 25/465/587 are blocked** by Oracle for new tenants.
  This does not matter here: `@sendgrid/mail` uses the HTTPS API, not SMTP.

## 15. And Vercel?

You asked for Vercel + Cloudflare + Oracle + Supabase, and that works — Vercel
keeps serving the static frontend and the two `api/*` functions, which proxy to
`api.getrevluma.com`. Nothing in this runbook requires changing it.

But note what it now buys you: nothing that Oracle and Cloudflare can't do.
Once the VM is live:

- `api/scan/page.js` and `api/waitlist/application.js` are thin proxies
  (293 lines total) — they could live in the backend or as a Pages Function.
- The static build is `Frontend/` — Cloudflare Pages serves it free, with no
  commercial-use restriction.

So the end state is **Cloudflare Pages + Cloudflare Tunnel + Oracle + Supabase**,
with no Vercel and no Render. Until then, leaving Vercel in place is fine — just
remember its Hobby plan is contractually non-commercial (§6 of the migration
review) and that risk lives there, not on Oracle.
