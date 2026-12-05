#!/usr/bin/env bash
# FLW-ADM-11: set the one line FLOWLY_GIT_SHA=<sha> in an env file (called by deploy.sh with backend/.env).
#
#   bash set-git-sha.sh /path/to/.env 06128bb
#
# Safe by design: the sha must be 7 to 40 hex characters; an unreadable env file stops with an error and is left
# untouched; the new file is built next to the old one (same folder, never /tmp), gets the same mode and owner, then
# replaces it with one atomic rename. No line of the env file is ever printed. Running it again gives the same file.
set -euo pipefail

ENV_FILE="${1:?usage: set-git-sha.sh ENV_FILE SHA}"
SHA="${2:?usage: set-git-sha.sh ENV_FILE SHA}"

[[ "$SHA" =~ ^[0-9a-f]{7,40}$ ]] || { echo "set-git-sha: refusing a sha that is not 7-40 hex characters." >&2; exit 1; }
[ -f "$ENV_FILE" ] && [ -r "$ENV_FILE" ] || { echo "set-git-sha: cannot read the env file; left untouched." >&2; exit 1; }

TMP="$(mktemp "$(dirname "$ENV_FILE")/.env-sha.XXXXXX")"
trap 'rm -f "$TMP"' EXIT

# grep exits 1 when no line is left (fine) and 2 on a read error (stop, never rewrite).
status=0
grep -v '^FLOWLY_GIT_SHA=' "$ENV_FILE" > "$TMP" || status=$?
[ "$status" -le 1 ] || { echo "set-git-sha: read error on the env file; left untouched." >&2; exit 1; }
printf 'FLOWLY_GIT_SHA=%s\n' "$SHA" >> "$TMP"

chmod --reference="$ENV_FILE" "$TMP"
chown --reference="$ENV_FILE" "$TMP"
mv -f "$TMP" "$ENV_FILE"
