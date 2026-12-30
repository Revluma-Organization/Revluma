#!/usr/bin/env bash
# Create the Revluma VM with the correct image, shape and disk — no console clicking.
#
# Run this INSIDE Oracle Cloud Shell (the `>_` icon, top right of the Console).
# Cloud Shell already has the `oci` CLI authenticated to your tenancy.
#
#   curl -fsSL https://raw.githubusercontent.com/Revluma-Organization/Revluma/arena/c253e267-revluma/deploy/oracle/create-instance.sh | bash
#
# Override anything with env vars, e.g.:
#   NAME=revluma-api OCPUS=2 MEM_GB=12 bash create-instance.sh
#
# It is safe to re-run: if an instance with that name is already running, it
# prints that instance's IP and SSH command instead of creating a second one.

set -euo pipefail

NAME="${NAME:-revluma-prod}"
OCPUS="${OCPUS:-4}"
MEM_GB="${MEM_GB:-24}"
BOOT_GB="${BOOT_GB:-100}"
SHAPE="${SHAPE:-VM.Standard.A1.Flex}"
KEY="${KEY:-$HOME/revluma_ssh_key}"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

command -v oci >/dev/null 2>&1 || die "the 'oci' CLI is not here. Run this in Oracle Cloud Shell (top-right >_ icon)."

say "Tenancy"
TENANCY=$(oci iam user list --all --query 'data[0]."compartment-id"' --raw-output 2>/dev/null || true)
[ -n "$TENANCY" ] || die "could not read the tenancy OCID. Are you signed in to the OCI Console?"
printf 'tenancy: %s\n' "$TENANCY"

say "Existing instance check"
EXISTING=$(oci compute instance list --compartment-id "$TENANCY" --display-name "$NAME" \
  --lifecycle-state RUNNING --query 'data[0].id' --raw-output 2>/dev/null || true)
if [ -n "$EXISTING" ] && [ "$EXISTING" != "null" ]; then
  IP=$(oci compute instance list-vnics --instance-id "$EXISTING" --query 'data[0]."public-ip"' --raw-output)
  say "Instance '$NAME' already exists — nothing created"
  printf 'instance: %s\npublic IP: %s\n\n' "$EXISTING" "$IP"
  printf 'SSH:  ssh -i %s ubuntu@%s\n' "$KEY" "$IP"
  exit 0
fi

say "Availability domains"
# A1 capacity comes and goes per availability domain, so the launch step below
# walks every AD. DEPLOY_ADS can pin one: DEPLOY_ADS=KvCs:US-CHICAGO-1-AD-2
# `--raw-output` on an array expression returns JSON ([ "a", "b" ]), not one
# name per line, so strip the brackets/quotes and split on the commas. Without
# this the first launch attempt targets an AD literally called "[".
ADS="${DEPLOY_ADS:-$(oci iam availability-domain list --query 'data[].name' --raw-output \
  | tr -d '[]"' \
  | tr ',' '\n' \
  | tr -s ' \t' '\n' \
  | sed '/^[[:space:]]*$/d')}"
printf 'ADs:\n'
printf '  %s\n' $ADS

say "Ubuntu image compatible with $SHAPE"
IMAGE=""
for VERSION in 24.04 26.04 22.04; do
  IMAGE=$(oci compute image list --compartment-id "$TENANCY" \
    --operating-system "Canonical Ubuntu" \
    --operating-system-version "$VERSION" \
    --shape "$SHAPE" \
    --sort-by TIMECREATED --sort-order DESC \
    --query 'data[0].id' --raw-output 2>/dev/null || true)
  if [ -n "$IMAGE" ] && [ "$IMAGE" != "null" ]; then
    printf 'image: Ubuntu %s -> %s\n' "$VERSION" "$IMAGE"
    break
  fi
  IMAGE=""
done
[ -n "$IMAGE" ] || die "no Canonical Ubuntu image found for $SHAPE in this region."

say "Network"
# Re-runnable: reuse anything this script (or the console wizard) already made.
SUBNET=$(oci network subnet list --compartment-id "$TENANCY" --query 'data[0].id' --raw-output 2>/dev/null || true)

if [ -z "$SUBNET" ] || [ "$SUBNET" = "null" ]; then
  VCN=$(oci network vcn list --compartment-id "$TENANCY" --display-name revluma-vcn \
    --query 'data[0].id' --raw-output 2>/dev/null || true)

  if [ -z "$VCN" ] || [ "$VCN" = "null" ]; then
    say "Creating VCN 10.0.0.0/16"
    VCN=$(oci network vcn create --compartment-id "$TENANCY" --cidr-block 10.0.0.0/16 \
      --display-name revluma-vcn --wait-for-state AVAILABLE --query 'data.id' --raw-output)
  else
    printf 'reusing existing VCN: %s\n' "$VCN"
  fi

  say "Internet gateway and route"
  IGW=$(oci network internet-gateway list --compartment-id "$TENANCY" --vcn-id "$VCN" \
    --query 'data[0].id' --raw-output 2>/dev/null || true)
  if [ -z "$IGW" ] || [ "$IGW" = "null" ]; then
    IGW=$(oci network internet-gateway create --compartment-id "$TENANCY" --vcn-id "$VCN" \
      --is-enabled true --display-name revluma-igw --wait-for-state AVAILABLE --query 'data.id' --raw-output)
  fi
  RT=$(oci network route-table list --compartment-id "$TENANCY" --vcn-id "$VCN" --query 'data[0].id' --raw-output)
  ROUTES=$(printf '[{"destination":"0.0.0.0/0","destinationType":"CIDR_BLOCK","networkEntityId":"%s"}]' "$IGW")
  oci network route-table update --rt-id "$RT" --route-rules "$ROUTES" --force >/dev/null

  say "Security list — inbound SSH only"
  SL=$(oci network security-list list --compartment-id "$TENANCY" --vcn-id "$VCN" --query 'data[0].id' --raw-output)
  EGRESS='[{"destination":"0.0.0.0/0","protocol":"all","isStateless":false}]'
  INGRESS='[{"source":"0.0.0.0/0","protocol":"6","isStateless":false,"tcpOptions":{"destinationPortRange":{"min":22,"max":22}}}]'
  oci network security-list update --security-list-id "$SL" \
    --egress-security-rules "$EGRESS" --ingress-security-rules "$INGRESS" --force >/dev/null

  say "Creating subnet 10.0.0.0/24"
  SUBNET=$(oci network subnet create --compartment-id "$TENANCY" --vcn-id "$VCN" \
    --cidr-block 10.0.0.0/24 --display-name revluma-subnet \
    --wait-for-state AVAILABLE --query 'data.id' --raw-output)
else
  printf 'reusing existing subnet: %s\n' "$SUBNET"
fi
printf 'subnet: %s (SSH only is exposed; the API arrives through the tunnel)\n' "$SUBNET"

say "SSH key"
# Cloud Shell runs in FIPS mode, where ED25519 is rejected outright
# ("ED25519 keys are not allowed in FIPS mode"), so RSA it is. An existing
# key is reused only if it is RSA and readable; anything else is replaced.
if [ -f "$KEY" ]; then
  if ssh-keygen -l -f "$KEY" 2>/dev/null | grep -qi 'ED25519'; then
    printf 'replacing an ED25519 key (not allowed in FIPS mode)\n'
    rm -f "$KEY" "$KEY.pub"
  fi
fi
if [ ! -f "$KEY" ]; then
  rm -f "$KEY" "$KEY.pub" 2>/dev/null || true
  ssh-keygen -t rsa -b 4096 -N '' -f "$KEY" -C 'revluma-oracle' >/dev/null
  printf 'generated %s (RSA 4096, keep it private)\n' "$KEY"
else
  printf 'reusing existing %s\n' "$KEY"
fi
printf 'public key: %s\n' "$(cat "$KEY.pub")"

say "Launching $NAME"
SOURCE=$(printf '{"sourceType":"image","imageId":"%s","bootVolumeSizeInGBs":%s}' "$IMAGE" "$BOOT_GB")

# "Out of host capacity" is a 500 with that message and creates nothing, so
# retrying is free. Walk the sizes from best to smallest, and every AD, before
# giving up. SIZES can pin one combination: SIZES="2:12"
SIZE_LIST="${SIZES:-4:24 2:12 1:6}"
INSTANCE=""
LAUNCHED=0
: > /tmp/launch.err

for AD_TRY in $ADS; do
  for SIZE in $SIZE_LIST; do
    OCPUS_TRY="${SIZE%%:*}"
    MEM_TRY="${SIZE##*:}"
    CONFIG=$(printf '{"ocpus":%s,"memoryInGBs":%s}' "$OCPUS_TRY" "$MEM_TRY")
    printf '  trying %s  %s OCPU / %s GB ... ' "$AD_TRY" "$OCPUS_TRY" "$MEM_TRY"
    if INSTANCE=$(oci compute instance launch \
          --compartment-id "$TENANCY" \
          --availability-domain "$AD_TRY" \
          --display-name "$NAME" \
          --shape "$SHAPE" \
          --shape-config "$CONFIG" \
          --source-details "$SOURCE" \
          --subnet-id "$SUBNET" \
          --assign-public-ip true \
          --ssh-authorized-keys-file "$KEY.pub" \
          --wait-for-state RUNNING \
          --wait-interval-seconds 10 \
          --query 'data.id' --raw-output 2>/tmp/launch.err); then
      LAUNCHED=1
      AD="$AD_TRY"
      OCPUS="$OCPUS_TRY"
      MEM_GB="$MEM_TRY"
      printf 'created\n'
      break 2
    fi
    if grep -qi 'out of host capacity' /tmp/launch.err; then
      printf 'no capacity\n'
    else
      printf 'failed\n'
      cat /tmp/launch.err >&2
      die "launch failed for a reason other than capacity — see the error above"
    fi
    sleep 5
  done
done

if [ "$LAUNCHED" -ne 1 ]; then
  die "no A1 capacity in any availability domain right now. Nothing was created.
       Capacity frees up constantly — re-run this script in 15-30 minutes.
       To pin a smaller size: SIZES='2:12' bash $0"
fi
printf 'launched in %s at %s OCPU / %s GB\n' "$AD" "$OCPUS" "$MEM_GB"

say "Waiting for a public IP"
IP=""
for _ in $(seq 1 30); do
  IP=$(oci compute instance list-vnics --instance-id "$INSTANCE" --query 'data[0]."public-ip"' --raw-output 2>/dev/null || true)
  [ -n "$IP" ] && [ "$IP" != "null" ] && break
  sleep 5
done

cat <<EOF

────────────────────────────────────────────────────────────
 Instance : $NAME
 Created  : $INSTANCE
 Public IP: ${IP:-<pending — refresh Compute → Instances in a minute>}
 SSH key  : $KEY   (inside this Cloud Shell)

 Next, from THIS Cloud Shell:

   ssh -i $KEY ubuntu@${IP:-<PUBLIC-IP>}

 Then on the VM:

   curl -fsSL https://raw.githubusercontent.com/Revluma-Organization/Revluma/arena/c253e267-revluma/deploy/oracle/bootstrap.sh | bash

 Tip: run the long docker build inside 'tmux' so a dropped Cloud Shell
 session does not kill it:  sudo apt-get install -y tmux && tmux
────────────────────────────────────────────────────────────
EOF
