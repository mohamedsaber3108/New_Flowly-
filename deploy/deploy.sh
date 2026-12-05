#!/usr/bin/env bash
# =============================================================================
# Flowly - one-command deploy. Run on the server as root (or via sudo):
#
#   sudo bash /var/www/flowly/deploy/deploy.sh
#
# Optional: BRANCH (default main), APP_USER, APP_DIR, FRONTEND_DIR, EXPECTED_SHA (the commit you mean to deploy:
# the root-owned backup copy is refused when HEAD is not that commit).
# Records the previous commit in .deploy/previous so rollback.sh can restore it.
#
# Root and the app user (SR-04): git, pip, migrate and collectstatic run as the app user. The nightly backup runs a
# root-owned copy (/usr/local/sbin/flowly-backup), taken from the deployed commit's git object (not the working tree),
# and logs to the root-owned /var/log/flowly-backup.log; never deploy/backup.sh from the app tree.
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
# FLW-ADM-11: tell the app which commit is deployed (shown by /health/). set-git-sha.sh keeps one FLOWLY_GIT_SHA line
# in backend/.env (validated sha, temp file next to .env, same mode and owner, atomic rename; a read error stops the
# deploy and leaves .env untouched). gunicorn is restarted below and reads it. No git repo (uploaded tree): skipped.
if FLOWLY_SHA="$(as_app git -C "$APP_DIR" rev-parse --short=7 HEAD 2>/dev/null)"; then
  bash "$APP_DIR/deploy/set-git-sha.sh" "$BACKEND_DIR/.env" "$FLOWLY_SHA"
else
  echo "No git commit here: FLOWLY_GIT_SHA not updated (/health/ shows unknown)."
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
# as the postgres user and writes /var/backups/flowly), so the cron runs a root-owned copy. The copy is taken from
# the git object of the commit being deployed (git show <sha>:deploy/backup.sh), not from the working tree, so an
# edited file on disk is never copied; its sha256 is printed here. The backup log is a root-owned file in /var/log
# (the app-owned /var/log/flowly is not used for it). The same block is in rollback.sh and ec2-setup.sh.
# git pull --ff-only keeps a local commit that is ahead of origin as HEAD, so the copy is taken only when HEAD is
# exactly origin/BRANCH after the fetch, and (when the person deploying sets EXPECTED_SHA) exactly that commit.
# The cron file is written to a dot-named temp file in /etc/cron.d (cron ignores names with a dot) and renamed into
# place, so cron never reads a half-written file.
install_backup_copy() {
  local bin=/usr/local/sbin/flowly-backup log=/var/log/flowly-backup.log cron=/etc/cron.d/flowly-backup
  local tmp head want expected sum crontmp
  [ -d "$APP_DIR/.git" ] || { echo "no git repository in ${APP_DIR}: the copy is only ever taken from a commit" >&2; return 1; }
  head="$(as_app git -C "$APP_DIR" rev-parse --verify "HEAD^{commit}")" || return 1
  want="$(as_app git -C "$APP_DIR" rev-parse --verify --quiet "refs/remotes/origin/${BRANCH}^{commit}")" ||
    { echo "origin/${BRANCH} is not known after the fetch: no copy taken" >&2; return 1; }
  if [ "$head" != "$want" ]; then
    echo "HEAD ${head:0:7} is not origin/${BRANCH} ${want:0:7} (a local commit?): no copy taken" >&2
    return 1
  fi
  if [ -n "${EXPECTED_SHA:-}" ]; then
    [[ "$EXPECTED_SHA" =~ ^[0-9a-f]{7,40}$ ]] || { echo "EXPECTED_SHA must be a hex commit hash" >&2; return 1; }
    expected="$(as_app git -C "$APP_DIR" rev-parse --verify --quiet "${EXPECTED_SHA}^{commit}")" ||
      { echo "EXPECTED_SHA ${EXPECTED_SHA} is not a known commit: no copy taken" >&2; return 1; }
    [ "$expected" = "$head" ] || { echo "HEAD ${head:0:7} is not EXPECTED_SHA ${EXPECTED_SHA}: no copy taken" >&2; return 1; }
  fi
  tmp="$(mktemp)" || return 1
  if ! as_app git -C "$APP_DIR" show "${head}:deploy/backup.sh" > "$tmp" || [ ! -s "$tmp" ]; then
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
  echo "backup copy installed: $bin from commit ${head:0:7}, sha256 $sum"
}
if ! install_backup_copy; then
  echo "WARNING: the root-owned backup copy and its cron file were NOT refreshed; the cron keeps its previous line." >&2
fi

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
