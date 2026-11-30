#!/usr/bin/env bash
# FLW-SEC-02: render deploy/nginx.conf like render-nginx.sh does (sed on the placeholders) into a temp file, then
# check that each protected location has limit_req and that static files and the public site do not.
# Run: bash deploy/tests/nginx-limits-test.sh   (no nginx needed; nothing outside a temp folder is written)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
TEMPLATE="$HERE/../nginx.conf"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
RENDERED="$WORK/flowly.conf"
fail() { echo "FAIL: $1" >&2; exit 1; }

sed "s#__DOMAIN__#flowly.example.test#g; s#__BACKEND_DIR__#/srv/b#g; s#__MEDIA_DIR__#/srv/m#g; s#__FRONTEND_DIR__#/srv/f#g; s#__ADMIN_URL__#secret-door/#g" \
  "$TEMPLATE" > "$RENDERED"
grep -q "__" "$RENDERED" && fail "a placeholder is left after rendering"

# Print the body of the location block whose opening line is exactly "location <spec> {" (nested blocks included).
body() {
  awk -v want="location $1 {" '
    !inside && index($0, want) && $0 ~ "^[[:space:]]*location " { inside = 1; depth = 0 }
    inside {
      print
      n = gsub(/\{/, "{"); m = gsub(/\}/, "}"); depth += n - m
      if (depth == 0) exit
    }
  ' "$RENDERED"
}

protected=("/secret-door/" "= /secret-door/login/" "= /api/v1/auth/login/" "^~ /api/v1/auth/mfa/" "= /api/v1/auth/token/refresh/")
for spec in "${protected[@]}"; do
  block="$(body "$spec")"
  [ -n "$block" ] || fail "no location $spec"
  grep -q "limit_req zone=" <<< "$block" || fail "no limit_req in location $spec"
  grep -q "limit_req_status 429;" <<< "$block" || fail "no 429 status in location $spec"
  grep -q "error_page 429 = @flowly_too_many;" <<< "$block" || fail "no short 429 body in location $spec"
done
grep -q "limit_req zone=flowly_signin" <<< "$(body "= /api/v1/auth/login/")" || fail "sign-in not in the signin zone"
grep -q "limit_req zone=flowly_signin" <<< "$(body "^~ /api/v1/auth/mfa/")" || fail "MFA not in the signin zone"
grep -q "limit_req zone=flowly_signin" <<< "$(body "= /secret-door/login/")" || fail "admin sign-in not in the signin zone"

for spec in "/static/" "/media/" "/assets/" "/fonts/" "/"; do
  block="$(body "$spec")"
  [ -n "$block" ] || fail "no location $spec"
  if grep -q "limit_req" <<< "$block"; then fail "static or public location $spec is rate limited"; fi
done

for zone in flowly_admin flowly_signin flowly_refresh; do
  grep -Eq "^limit_req_zone \\\$binary_remote_addr zone=${zone}:10m rate=[0-9]+r/m;" "$RENDERED" || fail "zone $zone"
done
grep -q 'return 429 "Too many attempts' <<< "$(body "@flowly_too_many")" || fail "no short 429 body"
echo "nginx limit tests passed"
