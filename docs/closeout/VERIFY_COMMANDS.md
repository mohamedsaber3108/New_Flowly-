# Flowly verify commands, 2026-12-05

Run each block and compare with "Expect". No secret values appear here; only env var names. Server paths and the deploy user come from `DEPLOY_NOW-2de675c-1..3.md` (status folder `usam-ops-status/outputs/flowly/`).

**Update 2026-12-05: live is now `2de675c`** (owner's deploy, "Deploy OK (2de675c)"). Sections 2, 3 and 5 below were written for live `5defb70`: read "live" as `2de675c` and expect the "after 2de675c" lines. Section 5 is history, not a to-do. Before a future deploy, run `corepack prepare pnpm@11.25.0 --activate` as the `flowly` user (deploy.sh runs pnpm outside `frontend/`; see REMAINING.md P2).

Key shas: previous live `5defb709a431ff4155af69b919a3c1b1b8bc5d83`. Live and deploy branch tip `2de675c8e5846edf413e4d9d893eee044a398797`. `origin/main` `055985d` (was `fe3db5d` before the closeout docs PR 65).

## 1. On a laptop

```bash
git fetch --all --prune
git rev-parse --short origin/main
git rev-parse --short origin/flowly/integration
git rev-list --left-right --count origin/main...origin/flowly/integration
git branch -r --no-merged origin/flowly/integration
git merge-base --is-ancestor 5defb70 origin/flowly/integration && echo LIVE_IS_INSIDE_INTEGRATION
```

Expect: `055985d`; `2de675c`; `2	142`; a list of 34 `flowly/*` branches (`flowly/chore-nginx-admin-limit` ... `flowly/test-frontend-unit`, PRs 31 to 64), plus `origin/closeout/2026-12-05` and `origin/main`; `LIVE_IS_INSIDE_INTEGRATION`. If a number differs, someone pushed after 2026-12-05: re-read before you deploy.

## 2. On the server (the deployed sha)

```bash
sudo -u flowly git -C /var/www/flowly rev-parse HEAD
sudo -u flowly git -C /var/www/flowly fetch origin flowly/integration
sudo -u flowly git -C /var/www/flowly rev-list --count HEAD..origin/flowly/integration
sudo -u flowly git -C /var/www/flowly rev-list --count HEAD..origin/main
```

Expect now: `2de675c8e5846edf413e4d9d893eee044a398797`; the count to integration is `0` (unless someone pushed after 2026-12-05); the count to main is `2` or more after a fetch (main is not an ancestor of live in the sense of content: it lacks PRs 1 to 30). If the first line is not 2de675c, tell chat-3. (Before the 2026-12-05 deploy the expected values were `5defb70`, `23`, `2`.)

## 3. Public checks

```bash
curl -s -o /dev/null -w "health %{http_code}\n" https://flowly.usamif.com/health/
curl -s https://flowly.usamif.com/health/
curl -s -o /dev/null -w "home %{http_code}\n" https://flowly.usamif.com/
curl -s -o /dev/null -w "services %{http_code}\n" https://flowly.usamif.com/services
curl -s -o /dev/null -w "arabic %{http_code}\n" https://flowly.usamif.com/ar
curl -s https://flowly.usamif.com/api/health
curl -s -o /dev/null -w "team %{http_code}\n" https://flowly.usamif.com/team
```

Checked after the 2de675c deploy (chat-3, 2026-12-05): `/health/` 200 ok; `/`, `/admin`, `/team`, `/brand/usam-logo.png` 200; `/api/v1/admin/engines/` 401 signed out. Not checked: `/api/health` `sharedAdminToken`, the admin UI, fonts.

Expect on the old live (5defb70): `health 200` and body `{"status":"ok","database":"ok","mail":"console"}` (chat-3 read this at 2026-12-05 14:06 UTC); `home 200`; `services 200`; `arabic 200`. `/health/` has no git sha until PR 31 merges.

Expect after 2de675c is deployed: also `/api/health` shows `"sharedAdminToken": false`; `https://flowly.usamif.com/admin` gives 200 with a title that contains `Flowly`; `/team` redirects to `/admin`; signed out, `https://flowly.usamif.com/api/v1/admin/engines/` and `/api/v1/admin/leads/` both give 401.

## 4. Build and test (run on the deploy branch, not on main)

`origin/main` has no CI file and no tests for PRs 1 to 30. Use `origin/flowly/integration`. The commands are the steps in `.github/workflows/ci.yml` on that branch. The backend needs Postgres 16 and Python 3.12. The frontend needs Node 22 and pnpm 11.25.0.

```bash
git worktree add /tmp/flowly-check origin/flowly/integration
cd /tmp/flowly-check/backend
pip install -r requirements/test.txt "psycopg[binary]==3.2.12"
export DJANGO_SETTINGS_MODULE=config.settings.test
export DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/flowly
flake8 .
black --check .
isort --check-only .
python manage.py makemigrations --check --dry-run
python manage.py migrate --noinput
pytest
cd ../frontend
pnpm install --frozen-lockfile
pnpm exec tsc --noEmit -p tsconfig.json
pnpm lint --quiet
pnpm exec vite build --config portable/vite.config.ts
```

Expect: every step exits 0, except 3 argon2 tests that fail when `argon2-cffi` is missing on the host (known). Replace USER and PASSWORD with your own scratch database login. The build writes `frontend/ec2-dist/public`. Not run by the closeout writer (no network, one command per call).

## 5. Redeploy: live 5defb70 to 2de675c

The newest sheet is `DEPLOY_NOW-2de675c-1.md`, `-2.md`, `-3.md`. It covers live `5defb70` to `2de675c` (integration). **No sheet covers `main`.** Do not deploy `main` or run `deploy.sh` without `BRANCH=flowly/integration`: it would move the server back 119 commits. The sheet was written on 2026-12-02. Read `DEPLOY_AUDIT_2026-12-04.md` section 5 (8 weak points) first.

Steps, in this order (full text and "Expect" lines are in the sheets):

1. Part 1 section 1: runtime-bump check. Expect only the two `@fontsource` lines and `jsonschema==4.26.0` in `test.txt`.
2. Part 1 section 2: gates. `ADMIN_URL` in `backend/.env` must be custom, not `admin/`, not empty. About 2 GB free memory.
3. Part 1 section 3: backup first. EBS snapshot (write the id down), then:

```bash
sudo bash /var/www/flowly/deploy/backup.sh
sudo bash -c 'f=$(ls -t /var/backups/flowly/db-*.dump | head -n1); test -s "$f" && echo "DUMP OK $f $(stat -c %s "$f") bytes"'
sudo install -o root -g root -m 600 /var/www/flowly/backend/.env /root/flowly-env-before-2de675c
sudo rsync -a --exclude '.venv' /var/www/flowly/ /root/flowly-release-before-2de675c/
sudo cp -a /var/www/frontend /root/flowly-frontend-before-2de675c
sudo -u flowly git -C /var/www/flowly rev-parse HEAD | tee ~/flowly-rollback.txt
```

Expect: `DUMP OK` with a size above 0; the last line `5defb709a431ff4155af69b919a3c1b1b8bc5d83`. Anything else: stop.

4. Part 2 section 5: the deploy block (one long line in the sheet; copy it from `DEPLOY_NOW-2de675c-2.md`). It sets `BRANCH=flowly/integration`, refuses to run if the branch head is not `2de675c` or live is not an ancestor, also takes a second backup and a frontend copy, runs `revoke_staff_tokens` (every staff member signs in again), and ends with `RESULT 200`.
5. Part 2 sections 6 and 7: logs (count of `Traceback|ERROR` is `0`) and migrations (`0` unapplied; this batch has none).
6. Part 3 sections 9 and 10: live checks. Section 3 above lists the curl ones.

Undo (part 3 section 11):

```bash
sudo bash /var/www/flowly/deploy/rollback.sh "$(cat ~/flowly-rollback.txt)" && sleep 20 && curl -s -o /dev/null -w "RESULT %{http_code}\n" -H "X-Forwarded-Proto: https" http://127.0.0.1:8000/health/
sudo -u flowly git -C /var/www/flowly rev-parse HEAD
```

Expect `RESULT 200` and `5defb709a431ff4155af69b919a3c1b1b8bc5d83`. No migration is in this batch, so no database undo is needed. Last resort: the EBS snapshot from step 3.

Env var names the sheets mention (values stay on the server): `ADMIN_URL`, `NEXT_PUBLIC_FLOWLY_ENV` (leave unset), `MFA_ENCRYPTION_KEY`, `AUDIT_EXPORT_DIR`, `DJANGO_SETTINGS_MODULE`, `DATABASE_URL`, `BRANCH`.
