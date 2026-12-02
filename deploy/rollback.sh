#!/usr/bin/env bash
# =============================================================================
# Flowly - one-command rollback.
#
#   sudo bash /var/www/flowly/deploy/rollback.sh            # shows the last 5 commits, restores the previous deploy
#   sudo bash /var/www/flowly/deploy/rollback.sh <commit>   # restores a specific commit
#
# NOTE: this restores code only. Database migrations are NOT reversed. If the bad release added a
# migration, restore a database backup or migrate back manually (manage.py migrate <app> <number>).
# After fixing the problem, run deploy.sh again (it checks out the branch and fast-forwards).
# =============================================================================
set -euo pipefail

APP_USER="${APP_USER:-flowly}"
APP_DIR="${APP_DIR:-/var/www/flowly}"
BACKEND_DIR="${APP_DIR}/backend"
FRONTEND_DIR="${FRONTEND_DIR:-/var/www/frontend}"
VENV="${BACKEND_DIR}/.venv"

[ "$(id -u)" -eq 0 ] || { echo "Run as root (sudo)."; exit 1; }
as_app() { sudo -u "$APP_USER" "$@"; }

echo "Recent commits:"
as_app git -C "$APP_DIR" log --oneline -5

TARGET="${1:-}"
if [ -z "$TARGET" ] && [ -f "$APP_DIR/.deploy/previous" ]; then
  TARGET="$(cat "$APP_DIR/.deploy/previous")"
fi
[ -n "$TARGET" ] || { echo "Pass a commit hash: bash rollback.sh <commit>"; exit 1; }
as_app git -C "$APP_DIR" cat-file -e "${TARGET}^{commit}" || { echo "Unknown commit: $TARGET"; exit 1; }
# The full hash of the commit the person asked for. The backup copy below is taken from this commit, not from HEAD.
TARGET_SHA="$(as_app git -C "$APP_DIR" rev-parse --verify "${TARGET}^{commit}")"

echo "==> git checkout ${TARGET}"
as_app git -C "$APP_DIR" checkout --detach "$TARGET"

echo "==> reinstall dependencies and static files for that commit"
as_app "$VENV/bin/pip" install --quiet -r "$BACKEND_DIR/requirements/production.txt"
as_app bash -c "cd '$BACKEND_DIR' && DJANGO_SETTINGS_MODULE=config.settings.production '$VENV/bin/python' manage.py collectstatic --noinput"
# Rebuild the frontend from the commit we just checked out (the ignored build folder may be from a newer commit).
# Commits from before build-frontend.sh existed have no script: keep the files that are being served.
FRONTEND_FAILED=0
if [ -f "$APP_DIR/deploy/build-frontend.sh" ]; then
  if APP_USER="$APP_USER" APP_DIR="$APP_DIR" bash "$APP_DIR/deploy/build-frontend.sh" &&
     APP_DIR="$APP_DIR" FRONTEND_DIR="$FRONTEND_DIR" bash "$APP_DIR/deploy/publish-frontend.sh"; then
    :
  else
    FRONTEND_FAILED=1
    echo "WARNING: frontend rebuild or publish failed. The frontend files currently served were NOT changed. The backend rollback continues."
  fi
else
  echo "NOTE: this commit has no build-frontend.sh. The frontend files currently served were NOT changed."
fi
chmod -R a+rX "$BACKEND_DIR/staticfiles"

echo "==> systemctl restart gunicorn"
systemctl restart gunicorn
nginx -t && systemctl reload nginx

# SR-04: the nightly backup runs a root-owned copy, never the file in the app tree. Reinstall it from the git object
# of the commit we just checked out (same block as deploy.sh), so the cron never points at an old copy or at the app
# tree after a rollback. This runs AFTER the restart, and a failure here is only a warning: a rollback always
# restarts the app first.
# The cron file is written to a dot-named temp file in /etc/cron.d (cron ignores names with a dot) and renamed into
# place, so cron never reads a half-written file.
install_backup_copy() {
  local bin=/usr/local/sbin/flowly-backup log=/var/log/flowly-backup.log cron=/etc/cron.d/flowly-backup
  local tmp sum crontmp
  [ -d "$APP_DIR/.git" ] || { echo "no git repository in ${APP_DIR}: the copy is only ever taken from a commit" >&2; return 1; }
  [[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "no full commit hash for ${TARGET}: no copy taken" >&2; return 1; }
  tmp="$(mktemp)" || return 1
  if ! as_app git -C "$APP_DIR" show "${TARGET_SHA}:deploy/backup.sh" > "$tmp" || [ ! -s "$tmp" ]; then
    rm -f -- "$tmp"
    return 1
  fi
  install -o root -g root -m 0755 "$tmp" "$bin" || { rm -f -- "$tmp"; return 1; }
  rm -f -- "$tmp"
  [ -e "$log" ] || install -o root -g root -m 0640 /dev/null "$log" || return 1
  crontmp="$(mktemp /etc/cron.d/.flowly-backup.XXXXXX)" || return 1
  if ! { echo "23 2 * * * root DB_NAME=${DB_NAME:-flowly} MEDIA_DIR=${MEDIA_DIR:-/var/www/flowly-media} $bin >> $log 2>&1" \
      > "$crontmp" && chmod 644 "$crontmp" && mv -f -- "$crontmp" "$cron"; }; then
    rm -f -- "$crontmp"
    return 1
  fi
  sum="$(sha256sum "$bin" | cut -d' ' -f1)" || return 1
  echo "backup copy installed: $bin from commit ${TARGET_SHA:0:7}, sha256 $sum"
}
echo "==> reinstall the root-owned backup copy and its cron file"
if ! install_backup_copy; then
  echo "WARNING: the root-owned backup copy and its cron file were NOT refreshed; the cron keeps its previous line." >&2
fi

for i in $(seq 1 20); do
  if curl -fsS -H "X-Forwarded-Proto: https" http://127.0.0.1:8000/health/ >/dev/null 2>&1; then
    echo "Rolled back to $(as_app git -C "$APP_DIR" log --oneline -1). Healthy."
    if [ "$FRONTEND_FAILED" -eq 1 ]; then
      echo "!!! WARNING: the BACKEND is rolled back but the FRONTEND was NOT rebuilt. The served frontend is from before the rollback. Check the build errors above. Exiting non-zero on purpose. !!!" >&2
      exit 2
    fi
    exit 0
  fi
  sleep 2
done
echo "Health check failed after rollback: journalctl -u gunicorn -n 80 --no-pager"
[ "$FRONTEND_FAILED" -eq 0 ] || echo "!!! WARNING: the frontend was also NOT rebuilt (see above). !!!" >&2
exit 1
