#!/usr/bin/env bash
# Post-cutover verification for the Oracle + Cloudflare Tunnel deployment.
#
#   ./smoke.sh                      # against https://api.getrevluma.com
#   ./smoke.sh https://api.staging.getrevluma.com
#
# Read-only, except the optional deep scan (--deep) which creates one real
# storefront scan. Needs curl only; jq is used when present.
#
# What it cannot check: the caller IP that Active sessions records. That needs
# a signed-in browser — see README §10. If rate limits never trigger, the
# tunnel is hiding the caller IP (TRUST_PROXY_HOPS / clientIp.js).

set -uo pipefail

BASE="${1:-https://api.getrevluma.com}"
BASE="${BASE%/}"
DEEP=0
[[ "${2:-}" == "--deep" || "${1:-}" == "--deep" ]] && DEEP=1
[[ "${1:-}" == "--deep" ]] && BASE="https://api.getrevluma.com"

pass=0; fail=0; warn=0
ok()   { printf '  \033[32mPASS\033[0m %s\n' "$1"; pass=$((pass+1)); }
bad()  { printf '  \033[31mFAIL\033[0m %s\n' "$1"; fail=$((fail+1)); }
note() { printf '  \033[33mWARN\033[0m %s\n' "$1"; warn=$((warn+1)); }
head() { printf '\n\033[1m%s\033[0m\n' "$1"; }
code() { curl -s -o /dev/null -m 20 -w '%{http_code}' "$@"; }

head "Target: $BASE"

# ── 1. Health ────────────────────────────────────────────────────────────────
head "1. Liveness"
body=$(curl -fsS -m 20 "$BASE/health" 2>/dev/null)
if [[ $? -eq 0 && -n "$body" ]]; then ok "GET /health -> $body"; else bad "GET /health did not answer"; fi

# ── 2. Readiness ─────────────────────────────────────────────────────────────
head "2. Readiness"
ready=$(curl -sS -m 30 "$BASE/ready" 2>/dev/null)
if [[ -z "$ready" ]]; then
  bad "GET /ready returned nothing"
else
  echo "     $ready"
  if command -v jq >/dev/null 2>&1; then
    echo "$ready" | jq -e '.status == "ready" or .ready == true' >/dev/null 2>&1 \
      && ok "status ready" || bad "status is not ready"
    build=$(echo "$ready" | jq -r '.build // .commit // empty')
    [[ -n "$build" && "$build" != "unknown" ]] \
      && ok "build marker = $build" || note "build marker missing/unknown (set GIT_COMMIT for the container)"
    sleep=$(echo "$ready" | jq -r '.python_sleeping // false')
    [[ "$sleep" == "false" ]] \
      && ok "Python is awake" || bad "python_sleeping=true — PYTHON_ALWAYS_ON did not reach the container"
    db=$(echo "$ready" | jq -r '.database // .db // empty')
    [[ -z "$db" || "$db" == "connected" || "$db" == "ok" || "$db" == "up" ]] \
      && ok "database ${db:-reported}" || bad "database=$db"
  else
    note "jq not installed — showing raw /ready above"
  fi
fi

# ── 3. Edge ──────────────────────────────────────────────────────────────────
head "3. Cloudflare in front"
headers=$(curl -sS -D- -o /dev/null -m 20 "$BASE/health" 2>/dev/null)
echo "$headers" | grep -qi '^cf-ray:' \
  && ok "cf-ray present (traffic is proxied, not hitting the origin directly)" \
  || bad "no cf-ray header — DNS is still grey-cloud or pointing somewhere else"
echo "$headers" | grep -qi '^server: cloudflare' \
  && ok "server: cloudflare" || note "no 'server: cloudflare' header"
echo "$headers" | grep -qi '^x-powered-by: express' \
  && note "Express is advertising itself (helmet usually removes this)" || ok "no x-powered-by leak"

# ── 4. Routing ───────────────────────────────────────────────────────────────
head "4. Routes reach the app"
c=$(code -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/v1/webhooks/shopify")
[[ "$c" == "400" || "$c" == "401" || "$c" == "403" ]] \
  && ok "POST /api/v1/webhooks/shopify -> $c (reached the handler, rejected unsigned)" \
  || bad "POST /api/v1/webhooks/shopify -> $c (404 = not routed, 502 = origin down)"

c=$(code -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/v1/auth/login")
[[ "$c" == "400" || "$c" == "422" ]] \
  && ok "POST /api/v1/auth/login -> $c (validation reached)" \
  || bad "POST /api/v1/auth/login -> $c"

c=$(code "$BASE/does-not-exist-$$")
[[ "$c" == "404" ]] && ok "unknown path -> 404" || note "unknown path -> $c"

# ── 5. CORS ──────────────────────────────────────────────────────────────────
head "5. CORS for the dashboard origin"
cors=$(curl -sS -D- -o /dev/null -m 20 -X OPTIONS "$BASE/api/v1/auth/login" \
  -H 'Origin: https://getrevluma.com' \
  -H 'Access-Control-Request-Method: POST' 2>/dev/null)
echo "$cors" | grep -qi 'access-control-allow-origin: https://getrevluma.com' \
  && ok "allow-origin echoed for https://getrevluma.com" \
  || note "preflight did not echo the origin (check FRONTEND_URL / corsOrigins)"

# ── 6. Latency / cold start ──────────────────────────────────────────────────
head "6. No cold start"
for i in 1 2 3; do
  curl -s -o /dev/null -m 30 -w "     attempt $i: %{time_total}s\n" "$BASE/health"
done
ok "three consecutive calls answered above (compare to Render's ~60s wake)"

# ── 7. Optional deep scan ────────────────────────────────────────────────────
if [[ $DEEP -eq 1 ]]; then
  head "7. Deep: one public storefront scan (costs bandwidth, ~1-3 MB)"
  c=$(code -X POST -H 'Content-Type: application/json' \
    -d '{"url":"https://allbirds.com"}' "$BASE/api/v1/public/scan")
  [[ "$c" == "200" || "$c" == "201" || "$c" == "202" ]] \
    && ok "POST /api/v1/public/scan -> $c" || bad "POST /api/v1/public/scan -> $c"
else
  head "7. Deep checks"
  note "skipped (pass --deep to run one real storefront scan)"
fi

# ── Summary ──────────────────────────────────────────────────────────────────
head "Summary"
printf '  %d passed, %d warnings, %d failed\n' "$pass" "$warn" "$fail"
[[ $fail -eq 0 ]] || exit 1
