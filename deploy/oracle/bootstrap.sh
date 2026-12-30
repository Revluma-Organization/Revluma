#!/usr/bin/env bash
# One-shot, idempotent setup for the Oracle Always Free VM.
#
# Run on the VM as the default user (ubuntu), after the instance is Running:
#   curl -fsSL https://raw.githubusercontent.com/Revluma-Organization/Revluma/main/deploy/oracle/bootstrap.sh | bash
#
# or, if the repo is already cloned:
#   bash ~/Revluma/deploy/oracle/bootstrap.sh
#
# It does NOT install secrets, build images or start anything. It ends by
# printing the four commands you run next.

set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/Revluma-Organization/Revluma.git}"
TARGET="${TARGET:-$HOME/Revluma}"

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this as the normal user (e.g. ubuntu), not root — it uses sudo." >&2
  exit 1
fi

log "Package lists and upgrades"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
  -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold

log "Base tools"
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg git ufw postgresql-client unattended-upgrades

log "Swap (4 GB, only if none exists)"
if ! swapon --show | grep -q .; then
  sudo fallocate -l 4G /swapfile 2>/dev/null || sudo dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  echo "4 GB swap active"
else
  echo "swap already configured"
fi

log "Firewall — SSH only (everything else arrives through the tunnel)"
sudo ufw allow OpenSSH
sudo ufw --force enable
sudo ufw status verbose

log "Docker"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
else
  echo "docker already installed: $(docker --version)"
fi
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"

log "Repository"
if [ ! -d "$TARGET/.git" ]; then
  git clone "$REPO_URL" "$TARGET"
else
  git -C "$TARGET" pull --ff-only || echo "left the existing checkout as-is"
fi

log "Secrets file"
ENV_FILE="$TARGET/deploy/oracle/.env"
if [ ! -f "$ENV_FILE" ]; then
  cp "$TARGET/deploy/oracle/.env.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "created $ENV_FILE (empty — fill it in next)"
else
  echo "$ENV_FILE already exists, left untouched"
  chmod 600 "$ENV_FILE" || true
fi

log "Next"
cat <<EOF
  1) Log out and back in once, so 'docker' works without sudo:
       exit   # then ssh back in

  2) Fill in the secrets:
       nano $ENV_FILE

  3) Build (10-20 min; must happen on this machine — see README §5):
       cd $TARGET/deploy/oracle && docker compose build

  4) Apply migrations once:
       docker compose run --rm backend npm run migrate:deploy

  5) Start everything:
       docker compose up -d && docker compose ps
EOF
