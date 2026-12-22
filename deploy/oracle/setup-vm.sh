#!/usr/bin/env bash
# Revluma — Oracle VM bootstrap. Idempotent; safe to re-run.
#
# Target: an OCI Always Free VM running Ubuntu 22.04+ — Ampere A1
# (VM.Standard.A1.Flex, arm64, recommended 2 OCPU / 12 GB) or AMD E2.1.Micro
# (x86_64, 1 GB — works but tight; the swap below is mandatory there).
#
# Usage, on a fresh VM:
#   curl -fsSL https://raw.githubusercontent.com/Revluma-Organization/Revluma/main/deploy/oracle/setup-vm.sh | sudo bash
# or from a clone:
#   sudo deploy/oracle/setup-vm.sh
set -euo pipefail

REPO=https://github.com/Revluma-Organization/Revluma.git
APP_DIR=/opt/revluma

echo "== 1/5  packages =="
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl git ufw

echo "== 2/5  docker =="
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker
docker compose version >/dev/null 2>&1 || apt-get install -y docker-compose-plugin

echo "== 3/5  swap (2G, no-op if present) =="
if ! swapon --show | grep -q swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== 4/5  firewall =="
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null || true
echo "    NOTE: also open 80+443 in the OCI Security List — ufw alone is not enough."

echo "== 5/5  app checkout =="
if [ ! -d "$APP_DIR/.git" ]; then
  git clone --depth 50 "$REPO" "$APP_DIR"
else
  git -C "$APP_DIR" pull --ff-only
fi

cat <<EOF

VM is ready. Next steps:

  cd $APP_DIR/deploy/oracle
  cp .env.example .env      # then fill in the secrets (Supabase, Shopify, ...)
  docker compose up -d --build
  docker compose ps          # wait for all three services = healthy
  curl -fsS http://localhost:8080/health   # backend direct
  curl -fsS http://localhost:8000/health   # python direct

Then point api.getrevluma.com at this VM's public IP (see deploy/cloudflare/).
EOF
