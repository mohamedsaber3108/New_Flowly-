# Flowly incident runbook

Internal. FLW-SEC-04 (matrix SEC-14). Every switch, env name, command and script named here exists in this repository
(checked by `.usam-ops/plan/ci/flw-sec-04.txt` in the ops plan). No secrets, hostnames or addresses are written here.
Steps marked **[owner on the server]** need a person with sudo on the production server; nobody else can do them.

Server layout (from `deploy/ec2-setup.sh` and `deploy/deploy.sh`): one Ubuntu server runs nginx, gunicorn (systemd
unit `gunicorn`), PostgreSQL and the media folder. The app lives in `/var/www/flowly` (`APP_DIR`), its settings in
`/var/www/flowly/backend/.env`. Management commands run as the app user from the backend folder:

```
cd /var/www/flowly/backend && sudo -u flowly DJANGO_SETTINGS_MODULE=config.settings.production .venv/bin/python manage.py <command>
```

Below, `manage.py <command>` means that line. After any `.env` change: `sudo systemctl restart gunicorn`.

## 1. Who does what

| Role | Who | Does |
|---|---|---|
| Incident lead | the owner | decides severity, approves rollback or restore, talks to customers |
| Server operator | the owner, or the person the owner gives sudo to | runs every **[owner on the server]** step |
| Team (owner, staff) | named accounts | uses the switches in the Django admin (Settings), reads the audit log |
| Viewer | named accounts | reads only; reports what they see |

There is one operator today. If the owner is not reachable, a staff member uses only the admin switches (section 4.1)
and writes down what they did and when.

## 2. Severity levels

| Level | Examples | Target |
|---|---|---|
| SEV-1 | Site down; data exposed; someone signed in who should not; a secret leaked | start within 15 minutes; stop first, investigate after |
| SEV-2 | One feature broken (intake, booking, mail, assistant); a bad deploy that still serves pages | same day |
| SEV-3 | Cosmetic or one user affected; a wrong text | next working day |

## 3. First 15 minutes

1. Write down the time and what was seen (screenshot, the request reference, never a password or a code).
2. Pick the level (section 2). For SEV-1 tell the owner now (section 9).
3. Stop the bleeding with a switch (section 4) before looking for the cause.
4. **[owner on the server]** Look: `sudo bash /var/www/flowly/deploy/status-report.sh` (services, HTTP codes, recent
   5xx, application errors in the last 24 h, disk and memory, latest backups, TLS end date) and
   `journalctl -u gunicorn -n 80 --no-pager`.
5. If the last deploy is the cause: roll back (section 6). If data is wrong or lost: restore (section 7).
6. Keep the audit log (section 8): never delete rows; export the day if it matters.

## 4. Stop the bleeding: existing switches only

### 4.1 In the Django admin (owner or staff; wait 60 seconds, then check)

Checked in the code: saving the settings clears the cached copy (`apps/leads/site_settings.py`, `clear_cache()`, run by
`post_save`) in the shared database cache (`django.core.cache.backends.db.DatabaseCache` in `config/settings/base.py`).
That clear runs before the save is committed, so a request that reads the settings in between can put the old value
back in the cache for up to `CACHE_SECONDS` (60). So after switching: wait 60 seconds, then check the public page (the
form shows its "switched off" message, or the assistant does).

Admin > Settings (`SiteSettings`, `apps/leads/models.py`):

| Switch | Off means |
|---|---|
| `intake_enabled` ("New requests on") | the public forms show a clear message and save nothing; requests already received are kept |
| `assistant_enabled` ("Assistant on") | the chat assistant answers with a short "switched off" message |

Changes to these are written to the audit log (`settings.change`).

### 4.2 In `backend/.env` **[owner on the server]** (then `sudo systemctl restart gunicorn`)

| Env name | Safe value in an incident | Effect |
|---|---|---|
| `ASSISTANT_AI_ENABLED` | `False` | no AI model call at all; the catalog guide answers (kill switch) |
| `ASSISTANT_DAILY_LIMIT` | a lower number | fewer model calls per Cairo day; at the limit the guide answers |
| `AI_PROVIDER`, `AI_API_KEY`, `DIFY_API_KEY`, `BEDROCK_MODEL_ID` | empty | no provider configured; the guide answers |
| `ALLOW_SHARED_ADMIN_TOKEN` | `False` (default) | the shared `ADMIN_TOKEN` is refused (401) everywhere |
| `ALLOW_STAFF_BEARER` | `False` (default) | team bearer tokens are refused; team signs in with the cookie session only |
| `REQUIRE_STAFF_MFA` | `True` once every team account is enrolled | owner and staff must give a second factor at every sign-in |
| `LOGIN_LOCKOUT_ATTEMPTS`, `LOGIN_LOCKOUT_SECONDS`, `LOGIN_LOCKOUT_IP_ATTEMPTS`, `LOGIN_LOCKOUT_EMAIL_ATTEMPTS` | lower attempts, longer seconds | stricter sign-in lockout |
| `STAFF_SESSION_IDLE_SECONDS`, `ADMIN_SESSION_IDLE_SECONDS`, `ADMIN_SESSION_MAX_SECONDS` | lower | shorter team and Django-admin sessions |
| `ASSISTANT_LOG_ENABLED` | `False` | stop storing assistant messages in the database |
| `EMAIL_BACKEND` | `django.core.mail.backends.dummy.EmailBackend` | stop all outgoing mail (receipts, alerts, status, password reset) |
| `TEAM_NOTIFY_EMAIL` | empty | stop the team alert mail only |
| `THROTTLE_LOGIN`, `THROTTLE_ANON`, `THROTTLE_REQUEST`, `THROTTLE_ASSISTANT` | lower rates | stricter API throttles |

nginx also limits the admin URL and the API by address (`deploy/nginx.conf`); changing those needs a deploy.

### 4.3 Sign everyone on the team out

- **[owner on the server]** All team refresh tokens: `manage.py revoke_staff_tokens` (optional `--before <ISO time>`).
  Writes one `tokens.revoked` audit entry with counts only. Every team member signs in again.
- **[owner on the server]** One account's authenticator (lost phone, suspected copy):
  `manage.py reset_staff_mfa --email <address>`; that person enrols again at `/account/mfa/enroll/`. Writes an
  `mfa.reset` audit entry.
- In the Django admin (owner): a team account that should not have access: in Users, untick Active or change its
  status (audited as `user.suspend`), or tick Deleted (soft delete, audited as `user.delete`). Hard delete is switched
  off on purpose.

## 5. Rotate a secret **[owner on the server]**

Names only. Generate the new value on the server, never paste it into chat, a ticket or a document. Edit
`backend/.env`, then `sudo systemctl restart gunicorn`.

| Env name | Where else to change it | Side effect |
|---|---|---|
| `SECRET_KEY` | - | all sessions, sign-in tokens (they are signed with it) and open password-reset links stop working; everyone signs in again |
| `MFA_ENCRYPTION_KEY` | - | stored authenticator secrets can no longer be read, so every code fails: the owner is locked out of the admin until `reset_staff_mfa` runs for the owner's account. Follow the order below |
| `ADMIN_TOKEN` | - | the shared key (only used when `ALLOW_SHARED_ADMIN_TOKEN=True`) |
| `EMAIL_HOST_PASSWORD` | the mail provider's account | then `manage.py send_test_email --to <address>` |
| `AI_API_KEY` or `DIFY_API_KEY` | the AI provider's console | revoke the old key there first |
| `GOOGLE_CLIENT_SECRET` | the Google Cloud console (OAuth client) | Google sign-in for customers |
| `DATABASE_URL` (its password) | PostgreSQL: see below (never put the password on a command line) | change both, then restart |

Database password, without it landing in shell history: open `sudo -u postgres psql`, type `\password flowly` (the
role is `DB_USER`, default `flowly`), enter the new value twice at the prompt, `\q`. Then put the same value in
`DATABASE_URL` in `backend/.env` with an editor and restart gunicorn.

Order for `MFA_ENCRYPTION_KEY` (the owner must have a shell on the server the whole time):

1. Keep the old value in a safe place until step 6.
2. Set the new value in `backend/.env`, then `sudo systemctl restart gunicorn`. From now on every authenticator code
   fails, including the owner's.
3. `manage.py reset_staff_mfa --email <owner address>` first.
4. The owner signs in with email and password and enrols again at `/account/mfa/enroll/`.
5. `manage.py reset_staff_mfa --email <address>` for every other enrolled team member; each one enrols again.
6. When everyone works, throw the old value away.

Bedrock credentials are not in the settings: boto3 reads its usual credential chain (not in code). Rotate them in AWS.
After a leak: also check the audit log (section 8) and the git history for the leaked value.

## 6. Roll back a bad deploy **[owner on the server]**

```
sudo bash /var/www/flowly/deploy/rollback.sh            # back to the commit before the last deploy (.deploy/previous)
sudo bash /var/www/flowly/deploy/rollback.sh <commit>   # back to a given commit
```

It checks out the commit, reinstalls packages, collects static files, rebuilds the frontend, restarts gunicorn,
reloads nginx and waits for `/health/`. It does NOT reverse database migrations: if the bad release added one, restore
the pre-deploy dump (section 7) or migrate back by hand. Before migrating back, take a dump of the current state
(`sudo bash /var/www/flowly/deploy/backup.sh`, then copy that file aside as in section 7 step 2), because a reverse
migration can drop columns and their data; then `manage.py migrate <app> <number>`. Exit code 2 means the
backend is back but the frontend was not rebuilt (read the messages). Fix forward later with `deploy/deploy.sh`.

## 7. Restore the database **[owner on the server]**

Dumps: nightly from `deploy/backup.sh` (cron `/etc/cron.d/flowly-backup`, kept 14 days in `/var/backups/flowly`), and
the one taken by hand before each deploy (see the deploy batch notes). Both are `pg_dump -Fc` files.

`deploy/backup.sh` deletes files older than 14 days in `/var/backups/flowly` every night, so never restore straight from
there: copy the dump aside first.

1. Turn intake off (section 4.1) so nothing new is written.
2. Copy the dump you will restore out of the pruned folder into a folder only root can open (dumps hold all customer
   data, so the folder is mode 700):
   `sudo install -d -m 700 /root/flowly-restore`, then
   `sudo cp -p /var/backups/flowly/db-<stamp>.dump /root/flowly-restore/`.
3. Stop the app: `sudo systemctl stop gunicorn` (so nothing writes while you dump and restore). **From now until
   step 8 visitors get a 502 error page** from nginx: do this at a quiet time and keep the gap short.
4. Safety dump of the current state, then copy it aside too:
   `sudo bash /var/www/flowly/deploy/backup.sh`, then
   `sudo cp -p /var/backups/flowly/db-<new stamp>.dump /root/flowly-restore/`.
5. Restore in one transaction (all or nothing), dropping only objects that exist. The dump stays root-only
   (`/root` is mode 700 and `deploy/backup.sh` writes its files with `umask 077`), so the postgres user cannot open the
   file itself; root reads it and pipes it in, and `pg_restore` reads a `pg_dump -Fc` archive from standard input:
   `sudo cat /root/flowly-restore/db-<stamp>.dump | sudo -u postgres pg_restore --clean --if-exists --single-transaction -d flowly`
   (the database name is `DB_NAME`, default `flowly`). Chosen over copying the file into a postgres-owned folder
   because no second copy of the customer data is left outside root's private folder. If it fails, nothing was
   changed; the database is as before.
6. Uploaded files (avatars) are not in the database dump. `deploy/backup.sh` also writes `media-<stamp>.tgz`. To
   restore them as well: copy that file aside
   (`sudo cp -p /var/backups/flowly/media-<stamp>.tgz /root/flowly-restore/`), keep the current folder
   (`sudo mv /var/www/flowly-media /var/www/flowly-media.before-restore`), then
   `sudo tar xzf /root/flowly-restore/media-<stamp>.tgz -C /var/www` (media folder `MEDIA_DIR`, default
   `/var/www/flowly-media`).
7. If the restored dump is from before a code release, roll the code back too (section 6).
8. Start: `sudo systemctl start gunicorn`, check `/health/`, turn intake on again.
9. Requests received between the dump and the restore are lost from the database: the team alert mails and
   receipts of that time (if mail was on) are the only record. The safety dump from step 4 still holds them.

A restore drill and an off-server copy of the dumps are not set up yet (matrix SEC-16, needs the owner).

## 8. Read the audit log

- Django admin > Audit log (`AuditEntry`): read only, filter by action, actor, result, date. Nobody can edit or
  delete rows from the admin.
- Staff API (owner only): `GET /api/v1/admin/audit/` with filters, for the web admin.
- One day to a file with a checksum **[owner on the server]**: `manage.py export_audit_log --date YYYY-MM-DD`
  (default yesterday; folder `AUDIT_EXPORT_DIR`). Writes `audit-YYYY-MM-DD.jsonl` and its `.sha256`.
- Useful actions: `auth.login`, `auth.login_failed`, `signin.locked`, `access.denied`, `mfa.reset`, `tokens.revoked`,
  `user.role_change`, `export.requests_csv`, `settings.change`, `request.status_change`.
- Audit entries never hold passwords, codes or tokens (keys that look like secrets are redacted on write).

## 9. Tell the owner

For SEV-1 and SEV-2, as soon as the bleeding is stopped, send the owner: level, time first seen, what users saw,
which switches were changed (section 4) and when, whether a rollback or restore ran, the audit entries that matter
(action names and times), what is still open. No passwords, codes, tokens or customer personal data in the message.
Customer notification and any legal report are the owner's decision.

## 10. After the incident

Turn the switches back one at a time and check after each. Write a short note: cause, fix, what to change so it does
not happen again. Add the fix as a normal PR (tests, review, judges) before the next deploy.
