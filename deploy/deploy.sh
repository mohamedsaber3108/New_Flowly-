#!/usr/bin/env bash
# =============================================================================
# Flowly - one-command deploy. Run on the server as root (or via sudo):
#
#   sudo bash /var/www/flowly/deploy/deploy.sh
#
# Optional: BRANCH (default main), APP_USER, APP_DIR, FRONTEND_DIR.
# Records the previous commit in .deploy/previous so rollback.sh can restore it.
#
# Root and the app user (SR-04): git, pip, migrate and collectstatic run as the app user. The nightly backup runs a
# root-owned copy (/usr/local/sbin/flowly-backup) made by this script, never deploy/backup.sh from the app tree.
# Still open: build-frontend.sh and publish-frontend.sh check that they run as root and are run from the app tree
# (they install Node, enable Corepack and swap the root-owned web folder); see SECURITY_REVIEW.md SR-04.
# =============================================================================
set -euo pipefail

BRANCH="${BRANCH:-main}"
APP_USER="${APP_USER:-flowly}"
APP_DIR="${APP_DIR:-/var/www/flowly}"
BACKEND_DIR="${APP_DIR}/backend"
FRONTEND_DIR="${FRONTEND_DIR:-/var/www/frontend}"
VENV="${BACKEND_DIR}/.venv"

[ "$(id -u)" -eq 0 ] || { echo "Run as root (sudo)."; exit 1; }
as_app() { sudo -u "$APP_USER" "$@"; }
manage() { as_app bash -c "cd '$BACKEND_DIR' && DJANGO_SETTINGS_MODULE=config.settings.production '$VENV/bin/python' manage.py $*"; }

mkdir -p "$APP_DIR/.deploy"
chown "$APP_USER":"$APP_USER" "$APP_DIR/.deploy"
if [ -d "$APP_DIR/.git" ]; then
  BEFORE="$(as_app git -C "$APP_DIR" rev-parse HEAD)"
  echo "==> git pull origin ${BRANCH}"
  as_app git -C "$APP_DIR" fetch origin "$BRANCH"
  as_app git -C "$APP_DIR" checkout "$BRANCH"   # leaves a detached HEAD left by rollback.sh
  as_app git -C "$APP_DIR" pull --ff-only origin "$BRANCH"
  AFTER="$(as_app git -C "$APP_DIR" rev-parse HEAD)"
  # Move the rollback target only when this deploy brings a new commit; re-running a deploy of the
  # same commit must keep pointing at the release before it.
  if [ "$BEFORE" != "$AFTER" ] || [ ! -s "$APP_DIR/.deploy/previous" ]; then
    echo "$BEFORE" > "$APP_DIR/.deploy/previous"
  fi
  PREVIOUS="$(cat "$APP_DIR/.deploy/previous")"
  echo "Deploying $(as_app git -C "$APP_DIR" log --oneline -1)"
else
  PREVIOUS="uploaded-tree"
  echo "No git repository in ${APP_DIR}: deploying the files already on disk (uploaded copy)."
fi
# Build the frontend from this commit first. At this point only the code on disk has changed (git checkout/pull).
# The venv, the database, static files, the served frontend and the services are untouched, so a failed build
# stops the deploy here. Prints the build log line (commit + sha256 of index.html) and appends it to .deploy/deploy.log.
echo "==> build frontend from this commit"
APP_USER="$APP_USER" APP_DIR="$APP_DIR" bash "$APP_DIR/deploy/build-frontend.sh"

echo "==> pip install -r requirements/production.txt"
as_app "$VENV/bin/pip" install --quiet -r "$BACKEND_DIR/requirements/production.txt"

echo "==> migrate / cache table / collectstatic"
manage migrate --noinput
manage createcachetable
manage collectstatic --noinput

echo "==> publish React build -> ${FRONTEND_DIR}"
APP_DIR="$APP_DIR" FRONTEND_DIR="$FRONTEND_DIR" bash "$APP_DIR/deploy/publish-frontend.sh"
chmod -R a+rX "$BACKEND_DIR/staticfiles"

echo "==> ensure nightly backup cron"
chmod +x "$APP_DIR"/deploy/*.sh
# SR-04: the nightly job must not run a file the app user can change. backup.sh needs root (it reads the database
# as the postgres user and writes /var/backups/flowly), so this deploy, run by a person, copies it into a root-owned
# place and the cron runs that copy. Both the copy and the cron file are written again on every deploy (and by
# rollback.sh), so a change to deploy/backup.sh takes effect at the next deploy or rollback.
BACKUP_BIN=/usr/local/sbin/flowly-backup
install -o root -g root -m 0755 "$APP_DIR/deploy/backup.sh" "$BACKUP_BIN"
echo "23 2 * * * root MEDIA_DIR=${MEDIA_DIR:-/var/www/flowly-media} $BACKUP_BIN >> /var/log/flowly/backup.log 2>&1" > /etc/cron.d/flowly-backup
chmod 644 /etc/cron.d/flowly-backup

echo "==> refresh systemd unit, restart gunicorn"
sed "s#__APP_USER__#${APP_USER}#g; s#__BACKEND_DIR__#${BACKEND_DIR}#g" "$APP_DIR/deploy/gunicorn.service" \
  > /etc/systemd/system/gunicorn.service
systemctl daemon-reload
systemctl restart gunicorn

echo "==> render nginx config, reload"
DOMAIN="${DOMAIN:-$(grep -E '^FRONTEND_URL=' "$BACKEND_DIR/.env" | head -n1 | sed 's#.*://##; s#/.*##')}" APP_DIR="$APP_DIR" FRONTEND_DIR="$FRONTEND_DIR" bash "$APP_DIR/deploy/render-nginx.sh"

echo "==> health check"
for i in $(seq 1 20); do
  if curl -fsS -H "X-Forwarded-Proto: https" http://127.0.0.1:8000/health/ >/dev/null 2>&1; then
    echo "Deploy OK ($(as_app git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo files)). Roll back to ${PREVIOUS:0:7} with: sudo bash ${APP_DIR}/deploy/rollback.sh"
    exit 0
  fi
  sleep 2
done
echo "Health check FAILED. Logs: journalctl -u gunicorn -n 80 --no-pager"
echo "Rollback with: sudo bash ${APP_DIR}/deploy/rollback.sh ${PREVIOUS:0:7}"
exit 1
