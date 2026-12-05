#!/usr/bin/env bash
# Test for deploy/set-git-sha.sh on a temp copy of an env file. Run: bash deploy/tests/set-git-sha-test.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../set-git-sha.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }

ENV="$WORK/.env"
printf 'SECRET_KEY=abc\nFLOWLY_GIT_SHA=oldold1\nDEBUG=False\n' > "$ENV"
chmod 640 "$ENV"

bash "$SCRIPT" "$ENV" 0123abc
[ "$(cat "$ENV")" = "$(printf 'SECRET_KEY=abc\nDEBUG=False\nFLOWLY_GIT_SHA=0123abc')" ] || fail "lines wrong after first run"
[ "$(stat -c %a "$ENV")" = "640" ] || fail "mode changed"
[ "$(stat -c %U "$ENV")" = "$(id -un)" ] || fail "owner changed"

cp "$ENV" "$WORK/after-first"
bash "$SCRIPT" "$ENV" 0123abc
cmp -s "$ENV" "$WORK/after-first" || fail "second run changed the file"
bash "$SCRIPT" "$ENV" fedcba9
[ "$(grep -c '^FLOWLY_GIT_SHA=' "$ENV")" = "1" ] || fail "more than one sha line"
grep -q '^SECRET_KEY=abc$' "$ENV" || fail "other line lost"

cp "$ENV" "$WORK/before-bad"
for bad in "unknown" "XYZ1234" "abc12" "0123abc;rm" ""; do
  if bash "$SCRIPT" "$ENV" "$bad" 2>/dev/null; then fail "bad sha accepted: $bad"; fi
done
cmp -s "$ENV" "$WORK/before-bad" || fail "a refused sha changed the file"

if bash "$SCRIPT" "$WORK/missing.env" 0123abc 2>/dev/null; then fail "missing env file accepted"; fi
[ ! -e "$WORK/missing.env" ] || fail "missing env file was created"

if [ "$(id -u)" -ne 0 ]; then
  chmod 000 "$ENV"
  if bash "$SCRIPT" "$ENV" 0123abc 2>/dev/null; then fail "unreadable env file accepted"; fi
  chmod 640 "$ENV"
  cmp -s "$ENV" "$WORK/before-bad" || fail "unreadable run changed the file"
fi

if compgen -G "$WORK/.env-sha.*" > /dev/null; then fail "temp file left behind"; fi
echo "set-git-sha tests passed"
