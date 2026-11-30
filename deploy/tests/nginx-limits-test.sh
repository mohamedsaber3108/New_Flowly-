#!/usr/bin/env bash
# FLW-SEC-02: render deploy/nginx.conf like render-nginx.sh does (sed on the placeholders) into a temp file, then
# check the HTTPS server block: each protected location has limit_req, the 429 status and the right 429 answer (JSON
# for the API, plain text for the Django admin), static files and the public site have no limit_req, the zones have
# the agreed rates, and both 429 answers carry Retry-After.
# Run: bash deploy/tests/nginx-limits-test.sh   (no nginx needed; nothing outside a temp folder is written)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
TEMPLATE="$HERE/../nginx.conf"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
RENDERED="$WORK/flowly.conf"
HTTPS="$WORK/https-server.conf"
fail() { echo "FAIL: $1" >&2; exit 1; }

sed "s#__DOMAIN__#flowly.example.test#g; s#__BACKEND_DIR__#/srv/b#g; s#__MEDIA_DIR__#/srv/m#g; s#__FRONTEND_DIR__#/srv/f#g; s#__ADMIN_URL__#secret-door/#g" \
  "$TEMPLATE" > "$RENDERED"
if grep -q "__" "$RENDERED"; then fail "a placeholder is left after rendering"; fi

# The HTTPS site block: the "server {" whose own "listen 443 ssl;" line is not the default_server catch-all.
awk '
  /^server \{/ { buf = ""; inside = 1; depth = 0 }
  inside {
    buf = buf $0 "\n"
    n = gsub(/\{/, "{"); m = gsub(/\}/, "}"); depth += n - m
    if (depth == 0) {
      if (buf ~ /listen 443 ssl;/ && buf !~ /default_server/) printf "%s", buf
      inside = 0
    }
  }
' "$RENDERED" > "$HTTPS"
[ -s "$HTTPS" ] || fail "no HTTPS server block found"
grep -q "server_name flowly.example.test" "$HTTPS" || fail "the HTTPS block is not the site block"

# Body of the location block whose opening line is exactly "location <spec> {" inside the HTTPS block.
body() {
  awk -v want="location $1 {" '
    !inside && $0 ~ "^[[:space:]]*location " { line = $0; sub(/^[[:space:]]*/, "", line); if (line == want) { inside = 1; depth = 0 } }
    inside {
      print
      n = gsub(/\{/, "{"); m = gsub(/\}/, "}"); depth += n - m
      if (depth == 0) exit
    }
  ' "$HTTPS"
}

check_limited() {  # spec zone answer
  local block
  block="$(body "$1")"
  [ -n "$block" ] || fail "no location $1 in the HTTPS block"
  grep -q "limit_req zone=$2 " <<< "$block" || fail "location $1 is not in zone $2"
  grep -q "limit_req_status 429;" <<< "$block" || fail "no 429 status in location $1"
  grep -q "error_page 429 = @$3;" <<< "$block" || fail "location $1 does not answer with @$3"
}

check_limited "= /api/v1/auth/login/" flowly_signin flowly_rate_limited_json
check_limited "^~ /api/v1/auth/mfa/" flowly_mfa flowly_rate_limited_json
check_limited "= /api/v1/auth/token/refresh/" flowly_refresh flowly_rate_limited_json
check_limited "/api/v1/auth/" flowly_auth flowly_rate_limited_json
check_limited "/api/" flowly_api flowly_rate_limited_json
check_limited "/secret-door/" flowly_admin flowly_rate_limited_text
check_limited "= /secret-door/login/" flowly_signin flowly_rate_limited_text
grep -q "limit_req zone=flowly_admin " <<< "$(body "= /secret-door/login/")" || fail "admin login lost the admin zone"

for spec in "/static/" "/media/" "/assets/" "/fonts/" "/"; do
  block="$(body "$spec")"
  [ -n "$block" ] || fail "no location $spec in the HTTPS block"
  if grep -q "limit_req" <<< "$block"; then fail "static or public location $spec is rate limited"; fi
done
grep -q "try_files \$uri \$uri/ /index.html;" <<< "$(body "/")" || fail "the / checked is not the HTTPS site root"

json="$(body "@flowly_rate_limited_json")"
grep -q "default_type application/json;" <<< "$json" || fail "JSON 429 has no JSON content type"
grep -q "return 429 '{\"error\": \"rate_limited\"}" <<< "$json" || fail "JSON 429 body"
text="$(body "@flowly_rate_limited_text")"
grep -q "default_type text/plain;" <<< "$text" || fail "text 429 content type"
grep -q 'return 429 "Too many attempts' <<< "$text" || fail "text 429 body"
for answer in "$json" "$text"; do
  grep -q "add_header Retry-After 60 always;" <<< "$answer" || fail "a 429 answer has no Retry-After"
  grep -q "include /etc/nginx/snippets/flowly-security-headers.conf;" <<< "$answer" || fail "a 429 answer lost the security headers"
done

zone_rate() {  # zone rate
  grep -Eq "^limit_req_zone \\\$binary_remote_addr zone=$1:10m rate=$2;" "$RENDERED" || fail "zone $1 is not rate=$2"
}
zone_rate flowly_signin 30r/m
zone_rate flowly_mfa 10r/m
zone_rate flowly_refresh 30r/m
zone_rate flowly_admin 30r/m
zone_rate flowly_auth 5r/s
zone_rate flowly_api 20r/s
grep -q "limit_req zone=flowly_signin burst=20 nodelay;" <<< "$(body "= /api/v1/auth/login/")" || fail "sign-in burst"
grep -q "limit_req zone=flowly_mfa burst=10 nodelay;" <<< "$(body "^~ /api/v1/auth/mfa/")" || fail "MFA burst"
echo "nginx limit tests passed"
