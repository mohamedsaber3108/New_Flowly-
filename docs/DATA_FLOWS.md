# Flowly data flows to third parties

Internal. FLW-SEC-04 (matrix SEC-14). One section per outside party that the code in this repository actually
talks to, read from the code on `flowly/integration` (2de675c). "Not in code" means the repository does not decide it.
No secrets, hostnames or addresses are written here.

Summary:

| Party | Used for | Off switch |
|---|---|---|
| Mail provider (SMTP) | receipts, team alerts, status mails, password reset, email verification, welcome | `EMAIL_BACKEND` |
| AI model provider (OpenAI-compatible, Dify or AWS Bedrock) | assistant replies, only when configured and on | `ASSISTANT_AI_ENABLED=False` |
| Google (OAuth) | customer "Sign in with Google" | leave `GOOGLE_CLIENT_ID` empty |
| Hosting (one Ubuntu server) | the app, database, media, logs, backups | - |
| Let's Encrypt | TLS certificate | - |
| GitHub and package registries | code and packages at deploy time | - |

The public site loads no third-party script, font or API: the frontend Content-Security-Policy allows only the site
itself (`deploy/nginx.conf`). No analytics or tracker is in the code.

## 1. Mail provider (SMTP)

- **Path:** `apps/core/utils.py` `send_template_email()` (Django `EmailMultiAlternatives`), used by
  `apps/leads/services.py` (`notify_new_request`, `send_status_email`), `apps/accounts/services.py` (verification,
  password reset), `apps/accounts/signals.py` (welcome) and `manage.py send_test_email`.
- **Env names:** `EMAIL_BACKEND`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USE_TLS`, `EMAIL_HOST_USER`,
  `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL`, `EMAIL_TIMEOUT` (10 s in production), `TEAM_NOTIFY_EMAIL`,
  `REQUIRE_EMAIL_VERIFICATION`. In production the SMTP backend is used only when `EMAIL_HOST_USER` is set; otherwise the
  console backend.
- **What goes out:**
  - Visitor receipt (to the visitor): name, request reference, requested consultation date and time, the status-page
    link.
  - Status mail (to the visitor): name, reference, new status.
  - Team alert (to `TEAM_NOTIFY_EMAIL`): reference, kind, audience, created time, admin and team links. No name, email,
    phone, organisation or message text (by design, `notify_new_request`).
  - Verification, password reset, welcome (to the account holder): first name or email, and a one-time link.
  - The provider (not in code: chosen by the owner, OD-06) sees the recipient address, subject and body.
- **Redacted:** a failed send logs one line on logger `flowly.mail` with the template, masked recipients
  (`s***@domain`) and the error class; no full address, no body.
- **Logged:** **while the console backend is active (no SMTP set), every mail, including password-reset and
  verification links, is written to the application log** (gunicorn journal, and `LOG_DIR/flowly.log` when
  `LOG_TO_FILE` is on). Treat those logs as holding personal data and live links until SMTP is set. `/health/` shows
  `mail: console` or `mail: configured`.
- **Turn off:** `EMAIL_BACKEND=django.core.mail.backends.dummy.EmailBackend` (all mail), or `TEAM_NOTIFY_EMAIL` empty
  (team alert only). Then restart gunicorn.
- **Retention at the provider:** not in code.

## 2. AI model provider

- **Path:** `apps/leads/assistant.py` `answer()`. One provider is picked by `provider()`: `bedrock`
  (`AI_PROVIDER=bedrock` and `BEDROCK_MODEL_ID`), `dify` (`DIFY_API_URL` and `DIFY_API_KEY`) or `compatible`
  (`AI_API_URL`, `AI_API_KEY`, `AI_MODEL`). No provider set, or `ASSISTANT_AI_ENABLED` off, or the daily cap
  (`ASSISTANT_DAILY_LIMIT`, per Cairo day) reached: no call is made and the catalog guide answers.
- **Env names:** `ASSISTANT_AI_ENABLED`, `ASSISTANT_DAILY_LIMIT`, `AI_PROVIDER`, `AI_API_URL`, `AI_API_KEY`,
  `AI_MODEL`, `DIFY_API_URL`, `DIFY_API_KEY`, `BEDROCK_MODEL_ID`, `AWS_REGION`, `ASSISTANT_LOG_ENABLED`. Bedrock
  credentials come from boto3's own credential chain (not in code).
- **What goes out:**
  - A system prompt built from the public service catalog (names, descriptions, links). No customer data.
  - The visitor's current message, **as typed (not redacted)**.
  - OpenAI-compatible and Bedrock: also the last few earlier turns (role and text), with email addresses replaced by
    `[email]` and phone-like numbers by `[number]` (`_redact`, `_history`). Dify: only the current message and the
    fixed user id `website-visitor`.
  - Never sent: name, email, request data, IP address, account id.
- **Redacted:** earlier turns only (see above). Masking the current message before any provider call is planned
  (matrix AI-05), not in code yet.
- **Checked on the way back:** `unsafe_reason()` blocks replies that leak the system prompt, contain an email address
  or link outside the site; the guide answers instead.
- **Logged:** provider failures and blocked replies log a warning (logger `apps.leads.assistant`) with the provider
  name and the reason, not the message text. With `ASSISTANT_LOG_ENABLED=True` each exchange (language, message, reply,
  mode, the signed-in user if any) is stored in the database (`AssistantMessage`); default off.
- **Turn off:** `ASSISTANT_AI_ENABLED=False` (kill switch, restart), or the admin switch `assistant_enabled` (the
  assistant answers "switched off"). Both are in the incident runbook.
- **Retention and training use at the provider:** not in code (depends on the provider and account the owner picks;
  AI-04, owner decision).

## 3. Google (customer sign-in)

- **Path:** `apps/accounts/services.py` (`google_authorization_url`, `google_sign_in`), views
  `GoogleStartView` / `GoogleCallbackView` at `/api/v1/auth/social/google/` and `.../callback/`.
- **Env names:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- **What goes out:** the browser is sent to Google with the client id, scope `openid email profile`, a signed state
  and the callback address; the server sends the code (or id token) to Google's token and tokeninfo endpoints and gets
  back the Google account email and profile. Team accounts that need a second factor cannot finish a Google sign-in
  (they must use email, password and code).
- **Logged:** errors only, as the error message; not in code beyond that.
- **Turn off:** leave `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` empty (the start route answers 503).

## 4. Hosting

- **What:** one Ubuntu server set up by `deploy/ec2-setup.sh` (AWS EC2 by its name and notes) runs nginx, gunicorn,
  PostgreSQL, the media folder (`MEDIA_ROOT`), the logs and the backups. So all stored data (requests, accounts,
  appointments, audit log, assistant log if on, uploaded avatars) is on that one machine and its disk.
- **Env names:** `DATABASE_URL`, `MEDIA_ROOT`, `LOG_DIR`, `LOG_TO_FILE`, `AUDIT_EXPORT_DIR`, `ALLOWED_HOSTS`,
  `NUM_PROXIES`.
- **Logs:** nginx access and error logs (`/var/log/nginx/`: client address, path, status, user agent), the gunicorn
  journal and `LOG_DIR/flowly.log` (rotated, 5 files of 5 MB). Audit entries hold IP address and user agent.
- **Backups:** `deploy/backup.sh` nightly, on the same server, 14 days. No off-server copy in code (SEC-16).
- **Provider retention, region, disk encryption:** not in code.

## 5. Let's Encrypt

`deploy/ssl-setup.sh` and certbot (installed by `deploy/ec2-setup.sh`) request the TLS certificate: Let's Encrypt
receives the domain name and the contact email given as `LE_EMAIL` when the script is run. No customer data.

## 6. GitHub and package registries (deploy time only)

`deploy/deploy.sh` fetches the code from the GitHub repository and installs Python packages (pip) and frontend packages
(pnpm, lockfile) from their public registries. No customer data leaves; only the server's address is seen.
