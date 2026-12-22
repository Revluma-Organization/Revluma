# Revluma on Oracle Cloud (replaces Render)

This folder runs the two services that Render hosts today — the Node API and
the Python intelligence service — on a single Oracle Cloud Infrastructure
(OCI) **Always Free** VM, behind a Caddy HTTPS edge. Supabase (Postgres),
Vercel (frontend) and GitHub (source/CI) are untouched. Cloudflare takes over
DNS/proxy/WAF (see `deploy/cloudflare/`).

```
merchant browser
      │
      ▼
Vercel (getrevluma.com) ──► api.getrevluma.com ──► Cloudflare ──► OCI VM
                                                              ├─ caddy :443
                                                              ├─ backend :8080 (Node)
                                                              └─ python  :8000 (internal only)
Supabase Postgres ◄── both services          Redis (Upstash) ◄── backend
```

## Why this replaces Render well

| Pain on Render free | On this VM |
|---|---|
| 750 instance-hours/month for the whole workspace | Always Free: 4 OCPU + 24 GB RAM (Ampere A1), no hour cap |
| Services sleep; cold starts | Nothing ever sleeps |
| keepAlive self-pings + nightly nap + `backend-wake.yml` cron | All disabled (`KEEPALIVE=off`, auto-off off-Render) |
| Python on-demand wake hacks (`pythonPresence`) | Auto-disabled off-Render — Python is always on |
| Two public services to pay for when scaling | Python is internal-only; one public endpoint |

## 1. Create the VM (OCI console, ~5 min)

1. OCI → Compute → Instances → **Create instance**.
2. Image: **Ubuntu 22.04 (aarch64)**. Shape: **VM.Standard.A1.Flex** —
   2 OCPU / 12 GB is comfortable (backend ~0.5 GB, python with models ~2 GB);
   4/24 is the free maximum. (AMD E2.1.Micro x86_64 also works but is tight.)
3. Networking: default VCN, **assign a public IPv4**. Note the IP.
4. Add your SSH key → Create.

**Security List** (VCN → Subnet → Default Security List) — add ingress rules:
`0.0.0.0/0` TCP **80** and **443** (22 is already there). OCI blocks these by
default even when the VM firewall allows them.

## 2. Bootstrap + launch

```bash
ssh ubuntu@<VM-public-IP>
curl -fsSL https://raw.githubusercontent.com/Revluma-Organization/Revluma/main/deploy/oracle/setup-vm.sh | sudo bash

cd /opt/revluma/deploy/oracle
cp .env.example .env      # fill in: Supabase, REDIS_URL, Shopify, AI keys, ML_INTERNAL_KEY, ...
docker compose up -d --build          # first build: ~10-15 min on A1
docker compose ps                     # wait for backend+python+caddy healthy
curl -fsS https://api.getrevluma.com/health   # after DNS (next step)
```

`docker compose build` compiles natively for arm64 — Prisma ships
`linux-arm64` engines and lightgbm/xgboost publish aarch64 wheels, so no
cross-compile gymnastics.

## 3. DNS

Point `api.getrevluma.com` → the VM's public IP. If DNS lives on Cloudflare
(recommended), follow `deploy/cloudflare/README.md`. Keep the record
**DNS-only** until health checks pass, then optionally enable the proxy.

## 4. Day two

- **Deploys**: automatic via `.github/workflows/deploy-oracle.yml`
  (needs repo secrets `ORACLE_SSH_HOST`, `ORACLE_SSH_USER`, `ORACLE_SSH_KEY`),
  or by hand: `cd /opt/revluma && git pull --ff-only && cd deploy/oracle && docker compose up -d --build`.
- **Logs**: `docker compose logs -f backend` / `python` / `caddy`.
- **Migrations**: run automatically on backend start (`prestart` →
  `prisma migrate deploy`).
- **Backups**: OCI boot-volume backup policy; Postgres stays on Supabase.

## Cost

$0/month on Always Free shapes. The only paid-by-usage piece is egress beyond
the free 10 TB/month.
