# Flowly closeout checklist, 2026-12-05

| Item | Value | Evidence |
|---|---|---|
| Date | 2026-12-05 | |
| Live sha | `2de675c` (full `2de675c8e5846edf413e4d9d893eee044a398797`), branch `flowly/integration`. Before: `5defb70`. | Owner's server output 2026-12-05: `deploy.sh` ended "Deploy OK (2de675c)" after the pnpm fix; local health RESULT 200. The live site shows no sha until PR 31. See "Update 2026-12-05 flowly live" at the end. |
| Live health | `https://flowly.usamif.com/health/` gave 200 `ok` after the deploy (before: 200 `{"status":"ok","database":"ok","mail":"console"}` at 14:06 UTC) | Public check by chat-3, 2026-12-05, after the deploy |
| Deploy branch | `origin/flowly/integration`, tip `2de675c` | `deploy/deploy.sh` defaults to `main`; the deploy sheet sets `BRANCH=flowly/integration` |
| `origin/main` | `055985d` (merge of PR 65, the pass 1 closeout docs). Before that it was `fe3db5d` "docs: live on flowly.usamif.com". It is 2 commits ahead (both docs/closeout) and 142 behind integration. | `git rev-list --left-right --count origin/main...origin/flowly/integration` = `2 142` (pass 2, 2026-12-05) |

**How to read "Merged to main".** No PR was ever merged into `main`. All 30 merged PRs went into `origin/flowly/integration`. In this file the column "Merged to main" is judged against `origin/flowly/integration`. See REMAINING.md item P1-1 (drift owner decision).

**Marks.** ✅ has evidence in Notes. ❌ means not built, not merged or not deployed. ❓ means unclear, with the reason. "Deployed" is ✅ only when the merge sha is an ancestor of live `2de675c8e5846edf413e4d9d893eee044a398797` (PRs 1 to 30). "Verified live" is ✅ only when chat-3 or the owner ran a check that proves the feature. Live checks on record: `/health/` 200 and 4 public pages after the 2026-11-27 deploy (owner's record); after the 2026-12-05 deploy of `2de675c`: `/health/` 200 ok, `/`, `/admin`, `/team` and `/brand/usam-logo.png` 200, `/api/v1/admin/engines/` 401 signed out (chat-3), and the logs show the 5 engines ready (owner's server output). The admin UI behaviour and the fonts are not checked: they stay ❓ until an owner browser check.

**Tally (79 rows, after the 2026-12-05 deploy).** ✅ deployed and verified: 4 (core site, logo, `/admin` served, engine registry). ❌ (not built, not merged): 41. ❓ (deployed but not verified, or owner decision): 34.

"New" in Feature means requested since 2026-11-27 (orders 018 and 019).

## 1. Live (PRs 1 to 23, inside 5defb70 and now 2de675c)

| Feature | Requested | Built | Merged to main | Deployed | Verified live | Notes |
|---|---|---|---|---|---|---|
| Core site: 45 services, 14 industries, intake, booking, status lookup, health | ✅ | ✅ | ✅ | ✅ | ✅ | In the base code. Health 200 and 4 public pages 200 on 2026-11-27 (owner's deploy record in `DEPLOY_BATCH.md`); health 200, database ok on 2026-12-05 14:06 (chat-3). Proves the site is up, not each of the 45 services. |
| CI pipeline, jsx-a11y lint, CI follow-ups | ✅ | ✅ | ✅ #1 `623df89`, #14 `25a8b6e` | ✅ | ❓ | Not a live feature. GitHub Actions green on heads per the Lead. Not re-read. |
| Argon2 hasher behind a flag | ✅ | ✅ | ✅ #2 `b4e9b2f` | ✅ | ❓ | No live check on record. |
| Permission matrix tests | ✅ | ✅ | ✅ #3 `c3010c9`, #17 `1570f49` | ✅ | ❓ | Tests only. |
| Frontend rebuilt from GitHub, legacy API moved | ✅ | ✅ | ✅ #4 `c15445f`, #7 `ffe4ab1` | ✅ | ❓ | Pass 2: was ✅. Pages answering 200 (deploy record, 2026-11-27) does not show which build is served. No check of the built bundle on record. |
| Shared team key retired | ✅ | ✅ | ✅ #5 `561e4ea` | ✅ | ❓ | `/api/health` `sharedAdminToken:false` is in the 2de675c live checks, not run. |
| Append-only audit log, MFA and settings events | ✅ | ✅ | ✅ #6 `6c2913a`, #21 `a732089` | ✅ | ❓ | Audit migrations 0001 to 0003 applied on 2026-11-27 (deploy record). No feature check. |
| Staff MFA and lockout | ✅ | ✅ | ✅ #8 `8d8821f` | ✅ | ❓ | No live check on record. |
| Team alert and visitor receipt email | ✅ | ✅ | ✅ #9 `141fda7`, #16 `e08217b` | ✅ | ❓ | Mail backend is `console`: no real email is sent. |
| Assistant safety and IP-link block | ✅ | ✅ | ✅ #10 `b78ce3d`, #15 `4144694` | ✅ | ❓ | No live check on record. |
| Admin settings, flags, blocked days, calendar; taken booking slots | ✅ | ✅ | ✅ #11 `769b1cf`, #22 `b5ad5eb` | ✅ | ❓ | No live check on record. |
| Lead pipeline (fields, filters, counts) | ✅ | ✅ | ✅ #12 `cf3be20` | ✅ | ❓ | No live check on record. |
| Staff cookie sessions, session limits | ✅ | ✅ | ✅ #13 `1935100`, #20 `a774deb` | ✅ | ❓ | `revoke_staff_tokens` ran on 2026-11-27. No sign-in check on record. |
| Staff UI language | ✅ | ✅ | ✅ #18 `e72c9b8` | ✅ | ❓ | No live check on record. |
| Dependency bumps (Pillow, cryptography, zod 4) | ✅ | ✅ | ✅ #19 `5defb70`, #23 `66a94e4` | ✅ | ❓ | Health 200 after deploy; no version read on the server. |

## 2. Merged into integration, live since 2026-12-05 (PRs 24 to 30). All New.

Each merge sha is an ancestor of `2de675c`, so Deployed is ✅ (deploy.sh "Deploy OK (2de675c)"). No migrations (migrate had nothing to apply). Tests on record are partial local runs (3 argon2 host failures, no Postgres, no full build); PRs 24 to 27 in `ci/LOCAL-CI-PR24-27.md`, 28 to 30 in `ci/LOCAL-CI-PR28-30.md`. GitHub CI 6/6 green on #28, #29, #30 heads per the Lead (not re-read).

| Feature | Requested | Built | Merged to main | Deployed | Verified live | Notes |
|---|---|---|---|---|---|---|
| Django admin theme (brand colours, light/dark, Arabic RTL) | ✅ | ✅ | ✅ #24 `f3150a3` | ✅ | ❓ | Owner browser check of the Django admin look. Unfold 0.70 not tried (0.62 used). |
| Browser Back fix (`/services?group=`, wizard) | ✅ | ✅ | ✅ #25 `b1220d8` | ✅ | ❓ | Owner browser check. `e2e/back.mjs` 16/16 locally. Owner's bug (FUX-01). |
| USAM logo, motion tokens, Inter Tight and Readex Pro fonts | ✅ | ✅ | ✅ #26 `708324e` | ✅ | ✅ logo, ❓ fonts | `/brand/usam-logo.png` 200 (chat-3). Fonts need an owner browser check. |
| Read-only staff API `/api/v1/admin/*` | ✅ | ✅ | ✅ #27 `7ad3717` | ✅ | ❓ | Not checked signed in. Engines path gives 401 signed out (see #29). Tests 881 passed, 3 argon2 failed. |
| Web admin at `/admin`; `/team` redirects | ✅ | ✅ | ✅ #28 `ecb591d` | ✅ | ✅ page served | `/admin` and `/team` 200 (chat-3). Admin UI behaviour: owner browser check. |
| Engine registry and event bus | ✅ | ✅ | ✅ #29 `f46d712` | ✅ | ✅ | Logs: 5 engines ready (leads, audit, analytics, notifications, permissions). `/api/v1/admin/engines/` 401 signed out. |
| Notifications and permissions engines; mail goes through the bus | ✅ | ✅ | ✅ #30 `2de675c` | ✅ | ❓ | Both engines ready in the logs. Mail is not checked: send a test receipt. |

## 3. Built on a branch with an open PR, not merged (PRs 31 to 64). All New.

Built = branch with commits and a Reviewer or local test on record. Merged, Deployed and Verified are ❌ for every row. Branch details are in section 5.

| Feature | Requested | Built | Merged to main | Deployed | Verified live | Notes |
|---|---|---|---|---|---|---|
| Health panel: git sha in `/health/`, mail mode, backup age | ✅ | ✅ #31 | ❌ | ❌ | ❌ | Behind integration by 23. |
| /admin leads table, KPI cards, team and roles page | ✅ | ✅ #32 | ❌ | ❌ | ❌ | Adds `@tanstack/react-table`, `@formkit/auto-animate`. Behind integration. |
| Server CSV export with reason and audit | ✅ | ✅ #33 | ❌ | ❌ | ❌ | |
| Stale-lead list with draft text, nothing sent | ✅ | ✅ #34 | ❌ | ❌ | ❌ | |
| /admin audit, security, settings, engines pages | ✅ | ✅ #35 | ❌ | ❌ | ❌ | Behind integration. |
| Bulk action preview and cancel | ✅ | ✅ #36 | ❌ | ❌ | ❌ | |
| Booking reminder email, flag off | ✅ | ✅ #37 | ❌ | ❌ | ❌ | Migration `leads.0004`. |
| nginx sign-in and admin rate limits | ✅ | ✅ #38 | ❌ | ❌ | ❌ | Changes `deploy/nginx.conf`. |
| Incident runbook and data-flow notes | ✅ | ✅ #39 | ❌ | ❌ | ❌ | Docs only. |
| Redact chat and mail log | ✅ | ✅ #40 | ❌ | ❌ | ❌ | Waits on #42. |
| Customer tokens out of localStorage | ✅ | ✅ #41 | ❌ | ❌ | ❌ | Waits on #42. Changes customer sign-in. |
| Engine receivers fix (prerequisite of #40, #41, #44, #46, #48) | ✅ | ✅ #42 | ❌ | ❌ | ❌ | |
| axe and route smoke tests | ✅ | ✅ #43 | ❌ | ❌ | ❌ | |
| Intake wizard steps, errors, keep data | ✅ | ✅ #44 | ❌ | ❌ | ❌ | Waits on #42. |
| Arabic-aware service search | ✅ | ✅ #45 | ❌ | ❌ | ❌ | |
| Read-only feature flags in admin | ✅ | ✅ #46 | ❌ | ❌ | ❌ | Waits on #42. |
| SEO heads (hreflang, JSON-LD) | ✅ | ✅ #47 | ❌ | ❌ | ❌ | |
| Acceptance-gap tests | ✅ | ✅ #48 | ❌ | ❌ | ❌ | Waits on #42. |
| Landing hero intro (5 s, skippable) | ✅ | ✅ #49 | ❌ | ❌ | ❌ | |
| Funnel lanes view in /admin | ✅ | ✅ #50 | ❌ | ❌ | ❌ | Behind integration. |
| PR template | ✅ | ✅ #51 | ❌ | ❌ | ❌ | Text only. |
| Brand contrast and focus rings | ✅ | ✅ #52 | ❌ | ❌ | ❌ | |
| Frontend unit tests | ✅ | ✅ #53 | ❌ | ❌ | ❌ | |
| `ws` pin 8.23.0 (security advisory) | ✅ | ✅ #54 | ❌ | ❌ | ❌ | CI `pnpm audit` is red on open PRs until this or a cross-spawn pin merges. |
| Claim fixes from the claim register (copy) | ✅ | ✅ #55 | ❌ | ❌ | ❌ | |
| Security fixes, sign-in and sessions: SR-01, SR-02, SR-03, SR-05 | ✅ | ✅ #56, #57, #58, #64 | ❌ | ❌ | ❌ | #56 adds migration `accounts.0002`. #57 and #58 are stacked on #56. |
| Security fixes, deploy scripts and CI pins: SR-04, SR-11 | ✅ | ✅ #59, #63 | ❌ | ❌ | ❌ | |
| Security fixes, web hardening: SR-06 CSP, SR-09 lockout cache, SR-10 docs private | ✅ | ✅ #60, #62, #61 | ❌ | ❌ | ❌ | |

## 4. Requested, not built, or waiting on the owner

| Feature | Requested | Built | Merged to main | Deployed | Verified live | Notes |
|---|---|---|---|---|---|---|
| New: `lang` and `dir` in first HTML (FUX-03) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: card reveal, pointer glow, backgrounds (FUX-05, FUX-07) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: three state animations, /team tour (FUX-10, FUX-12) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: UI audit pass 1 and reference study (FUX-13, FUX-17) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: state kit and toast (SHC-04) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: one consent purpose list (SHC-12) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: in-app notice inbox (ADM-16) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: AI golden set and assistant usage panel (AI-06, AI-07) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: printable proposal brief (NEW-13) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: 16 e2e journeys run in CI (TST-07) | ✅ | ❌ | ❌ | ❌ | ❌ | Scripts exist; CI does not run them. |
| New: audit trace table, API and DB review, consistency check, issue register (FLW-AUD-01, 03, 04, 05) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started. |
| New: admin AI agent module (FLW-ADM-AI-01, 02) | ✅ | ❌ | ❌ | ❌ | ❌ | Reopened by order 018, not started. Matrix says no AI spend (OD-23). |
| New: claim register with owner and evidence per claim (NEW-18) | ✅ | ❓ | ❌ | ❌ | ❌ | `.usam-ops/plan/CLAIMS.md` lists 85 claims. No PR. The owner must name an owner and evidence per claim. |
| New: wallet, points, packages, prices (O19-01..04, NEW-08, FUX-20) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision. Flowly sells by quote; payments off. |
| New: real mail provider and email verification (NEW-03, ADM-22) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (paid). Mail is `console` today. |
| New: AI provider, key, budget (AI-04, AI-09) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (money). |
| New: encrypted backup, restore drill, off-server copy (SEC-16) | ✅ | ❓ | ❌ | ❌ | ❌ | Needs server access (OD-07). A nightly `pg_dump` cron exists. |
| New: staging, performance and load run, browser cookie check (TST-11, SEC-15, O19-38) | ✅ | ❓ | ❌ | ❌ | ❌ | Needs staging (OD-09). |
| New: audit of live production errors and broken links (O19-39) | ✅ | ❓ | ❌ | ❌ | ❌ | Needs read access to server logs (OD-07). |
| New: error tracker, uptime and alerts (SHC-14, SEC-18, O19-13) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (host, alert channel). |
| New: extra roles, CMS, customer portal (ADM-13, NEW-07, O19-08, O19-09) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision. |
| New: launch gates, penetration review (SEC-19, SEC-20) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (legal, paid). |
| New: native Arabic reader review (FUX-21) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision: who reads. |
| New: SHC-08 new shared repos; SHC-17 hosting move | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (repos, cost). |
| New (pass 2): page fade of the motion rules (FUX-04 rest) | ✅ | ❌ | ❌ | ❌ | ❌ | Tokens merged in #26; page fade not started (FLW-FUX-04). |
| New (pass 2): follow-up and campaign emails (ADM-22); WhatsApp or SMS (SHC-11); calendar and CRM providers (NEW-05, NEW-06); referral and ads (NEW-12) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (paid service, consent). |
| New (pass 2): case studies (NEW-11); more languages (NEW-14); free-plans register (ADM-27); open owner inputs (SHC-15); design tools licence (FUX-18) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (needs real clients, a person or a licence check). |
| New (pass 2): AI model candidates and GPU (AI-09); model evals (AI-17); token credits (AI-13) | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision (money, needs a model). |
| New (pass 2): staging and tested rollback (SEC-17); pinned deploy (SEC-21); manual a11y checks and per-role journeys (TST-12, TST-13, TST-14); deploy-sheet gaps | ✅ | ❓ | ❌ | ❌ | ❌ | Owner decision or staging (OD-07, OD-09, order 016 paused SEC-21). |
| New (pass 2): log-based error count in the health panel (FLW-SEC-05) | ✅ | ❌ | ❌ | ❌ | ❌ | Not started; named in matrix O19-13. |

## 5. Branches

Against `origin/main` there are 65 remote `flowly/*` branches not merged: 30 are heads of PRs 1 to 30 (merged into integration), 1 is `flowly/integration` itself, and 34 are not in integration. The 34 are listed below. Pass 2 re-listed `branch -r --no-merged origin/flowly/integration`: the same 34 `flowly/*` branches, every sha and subject below matches. It also lists `origin/closeout/2026-12-05` (the pass 1 docs branch, merged to main as PR 65 but not into integration; not a Flowly feature) and `origin/main` itself. Last commit is `git log -1` of the branch, as fetched by chat-3. "Complete" means the branch carries its task with reviewed fixes. Nothing is a duplicate. None was deleted.

| PR | Branch | Last commit (sha, date, subject) | State |
|---|---|---|---|
| #31 | `origin/flowly/feat-health-panel` | `cd693b2` 2026-11-29 FLW-ADM-11 review fixes: safe .env edit, future time unknown, export file pattern | Complete. Needs integration merged in first. |
| #32 | `origin/flowly/feat-admin-leads` | `9a34fbc` 2026-11-30 FLW-ADM-03 r3: slow-body stale-answer test, AI link owner only | Complete. Needs integration merged in. |
| #33 | `origin/flowly/feat-export-audit` | `2a111bb` 2026-11-30 test: permissions engine counts come from ROLE_PERMISSIONS | Complete. |
| #34 | `origin/flowly/feat-stale-leads` | `4f4dffa` 2026-11-30 FLW-ADM-12: isort-clean stale import; NUL name tested on the cleaner only | Complete. |
| #35 | `origin/flowly/feat-admin-audit` | `e90e5f8` 2026-11-30 FLW-ADM-04 r1: personal audit filters out of the URL, plain Cairo dates | Complete. Needs integration merged in. |
| #36 | `origin/flowly/feat-bulk-preview` | `adf33de` 2026-11-30 FLW-ADM-10 review fixes: signed confirm token bound to rows and count | Complete. |
| #37 | `origin/flowly/feat-booking-reminder` | `1a64036` 2026-11-30 FLW-NEW-01 round 2: single-table claim UPDATE with a locked request read | Complete. Migration `leads.0004`. |
| #38 | `origin/flowly/chore-nginx-admin-limit` | `e9581eb` 2026-11-30 FLW-SEC-02 review fixes: sign-in 30r/m for one NAT, MFA zone, JSON 429 | Complete. |
| #39 | `origin/flowly/docs-incident-runbook` | `6588f2d` 2026-11-30 FLW-SEC-04 round 2: root-only dump piped into pg_restore, 700 restore folder | Complete (docs). |
| #40 | `origin/flowly/fix-redact-chat-and-mail-log` | `fa2250a` 2026-11-30 FLW-AI-01 round 2: a date needs a valid month, day and year order | Complete. Waits on #42. |
| #41 | `origin/flowly/fix-customer-token-storage` | `3095cc3` 2026-11-30 FLW-SEC-01 r1: JSON-only login, revoke_customer_tokens, one shared refresh | Complete. Waits on #42. |
| #42 | `origin/flowly/fix-engine-receivers-strong` | `b4a7faf` 2026-11-30 fix(engines): strong signal receivers, no test-order mail loss | Complete. Merge first. |
| #43 | `origin/flowly/test-axe-routes` | `04df554` 2026-11-30 FLW-TST-01 review fixes: pinned allow-list with stale check | Complete. |
| #44 | `origin/flowly/feat-intake-wizard` | `2bb0e01` 2026-11-30 FLW-FUX-02 r1: schema check of saved answers, Clear resets max step | Complete. Waits on #42. |
| #45 | `origin/flowly/feat-arabic-search` | `f4824f3` 2026-11-30 FLW-NEW-02: Arabic-aware service search | Complete. |
| #46 | `origin/flowly/feat-admin-flags` | `bd0291f` 2026-11-30 FLW-ADM-13: read-only feature flags for the owner | Complete. Waits on #42. |
| #47 | `origin/flowly/feat-seo-tags` | `7de2fb0` 2026-11-30 PR #47 round 1: refuse non-public site origins, fail the deploy build without one | Complete. |
| #48 | `origin/flowly/test-acceptance-gaps` | `c809c3b` 2026-11-30 FLW-TST-05 r2: use the second owner in two tests | Complete. Waits on #42. |
| #49 | `origin/flowly/feat-landing-hero` | `0bc855c` 2026-11-30 FLW-UI-03 r1: badge contrast, focus after timer, no first-frame flash | Complete. |
| #50 | `origin/flowly/feat-funnel-lanes` | `bcdec25` 2026-11-30 FLW-UI-02 r1: lanes newest-first, hover lift, unknown-status e2e | Complete. Needs integration merged in. |
| #51 | `origin/flowly/chore-pr-template` | `67e43da` 2026-11-30 FLW-SHC-04: PR template | Complete. |
| #52 | `origin/flowly/fix-contrast-tokens` | `75b0972` 2026-12-02 FLW-FUX-09 r1: focus ring via :where so class rules win; admin focus e2e | Complete. |
| #53 | `origin/flowly/test-frontend-unit` | `214e8ec` 2026-12-02 FLW-TST-04 r2: run unit tests with Node type stripping and a resolve hook | Complete. |
| #54 | `origin/flowly/fix-audit-ws` | `8eb4aef` 2026-12-02 Security: pin transitive ws to 8.23.0 (GHSA-37g9-w4hg-h9qr) | Complete. |
| #55 | `origin/flowly/fix-claims-copy` | `c34b748` 2026-12-02 FLW-FUX-14 r1: privacy notice lists audience, kind, timezone, request key and assistant | Complete. |
| #56 | `origin/flowly/fix-google-prehijack` | `eddbbc9` 2026-12-02 SR-01 r1: durable tokens_valid_after cut-off (migration accounts 0002) | Complete. Migration. |
| #57 | `origin/flowly/fix-reset-ends-sessions` | `cb893fb` 2026-12-02 SR-02 r2: audit names the admin as actor | Complete. Stacked on #56. |
| #58 | `origin/flowly/fix-email-change-verify` | `54c8637` 2026-12-02 Merge branch 'flowly/fix-reset-ends-sessions' into flowly/fix-email-change-verify | Stacked on #57 (contains it). Merge #56, #57 first. |
| #59 | `origin/flowly/fix-deploy-root-scripts` | `37f2db5` 2026-12-02 SR-04 r2: copy only when HEAD is origin/BRANCH (and EXPECTED_SHA) | Complete. Changes `deploy/*.sh`: read before the next deploy. |
| #60 | `origin/flowly/fix-django-csp` | `cc1af1d` 2026-12-02 SR-06: Content-Security-Policy on Django-served pages | Complete. |
| #61 | `origin/flowly/fix-api-docs-private` | `64c690e` 2026-12-02 SR-10 r1: docs routes treat any auth error as anonymous, so they answer 404 | Complete. |
| #62 | `origin/flowly/fix-lockout-cache` | `53a67dc` 2026-12-02 SR-09: lockout counters and session marks in their own security cache alias | Complete. |
| #63 | `origin/flowly/fix-ci-pins` | `8a84289` 2026-12-02 SR-11: pin CI actions by commit sha and pip-audit by version | Complete. |
| #64 | `origin/flowly/fix-viewer-mfa` | `816b85a` 2026-12-02 SR-05: viewers need a second factor when REQUIRE_STAFF_MFA is on | Complete (code part). |

The PR number of each branch comes from the deploy audit and `DEPLOY_BATCH.md`. Open or closed state on GitHub was not read (no network).

## Pass 2 (2026-12-05): 73 table rows and 34 branches checked, 12 fixed

Checked by a second worker from scratch, no network, base `origin/flowly/integration` `2de675c`.

Checked and correct:
- All 34 unmerged `flowly/*` branches: sha and subject match the Branches table.
- All 30 merge shas exist and are on integration. The 23 for PRs 1 to 23 are ancestors of live `5defb70`. The 7 for PRs 24 to 30 are not, so Deployed ❌ is right.
- Counts: 142 behind, 119 (live vs main), 23 commits and 50 files (live to 2de675c). Three VERIFY paths match the DEPLOY_NOW files (backup.sh, rollback.sh, `/root/flowly-*-before-2de675c`).

Fixed:
1. `origin/main` is now `055985d` (2 ahead, 142 behind), not `fe3db5d` (CHECKLIST header row).
2. VERIFY_COMMANDS: main sha, `2 142`, branch list now includes `origin/closeout/2026-12-05` and `origin/main`.
3. VERIFY_COMMANDS: the server count `HEAD..origin/main` is `2` after a fetch, not `0`.
4. REMAINING header: main sha.
5. Frontend rebuilt row: Verified live ✅ changed to ❓ (200 on pages does not prove the build).
6. Core site row and Marks text: evidence now says who recorded the 200s (owner's deploy record; chat-3).
7. Tally: tables held 73 rows, not 74; with the 6 rows added in fix 9 the total is 79 (1 ✅, 48 ❌, 30 ❓).
8. Branches text: added `origin/closeout/2026-12-05` and `origin/main` to the `--no-merged integration` list.
9. Six grouped rows missing from the checklist added (matrix rows FUX-04 rest, ADM-22, SHC-11, NEW-05, NEW-06, NEW-11, NEW-12, NEW-14, ADM-27, SHC-15, FUX-18, AI-09, AI-13, AI-17, SEC-17, SEC-21, TST-12 to TST-14, FLW-SEC-05).
10. REMAINING: the same missing items added with priority (4 owner or blocked rows, 2 not-built rows).
11. VERIFY step 5.4: the deploy block also takes a second backup and revokes staff tokens (everyone signs in again).
12. Not changed, noted: the "Merged to main" column means merged to integration (explained under the legend; no PR ever went to main).

## Update 2026-12-05 flowly live

Live moved from `5defb70` to `2de675c` (`flowly/integration`, PRs 24 to 30). Source: the owner's server output and chat-3's public checks.

- Before the deploy: the server tree had 2 mode-only changes (`deploy/build-frontend.sh`, `deploy/publish-frontend.sh`), 0 lines changed. `2de675c` does not touch them.
- Runtime check: `package.json` gained only `@fontsource/inter-tight` and `@fontsource/readex-pro`. Requirements gained only `jsonschema` in `test.txt`. Node `>=22.13.0`, `pnpm@11.25.0`. MemAvailable 7 GB, disk 14G free.
- Backup: `/var/backups/flowly/db-2026-12-05-1517.dump` (213332 bytes), `/root/flowly-env-before-2de675c`, `/root/flowly-release-before-2de675c` (28M), `/root/flowly-frontend-before-2de675c` (2.3M).
- Run 1 of `deploy.sh` fast-forwarded the code to `2de675c` and installed Node 22.23.5, then failed at `pnpm install`: corepack chose pnpm 12.26.0 (the script runs pnpm from outside `frontend/`, so `packageManager` is ignored), error `ERR_PNPM_BAD_PM_VERSION`. Nothing was published, gunicorn was not restarted, the site stayed on the old build.
- Fix, no code change: `corepack prepare pnpm@11.25.0 --activate` for the `flowly` user, then `deploy.sh` again. Result "Deploy OK (2de675c)". Migrate: nothing to apply. 5 engines ready. Frontend published, gunicorn restarted, `nginx -t` OK. `revoke_staff_tokens`: team accounts 1, tokens revoked 0. Local health RESULT 200.
- chat-3 public checks: `/health/` 200 ok. `/`, `/admin`, `/team`, `/brand/usam-logo.png` 200. `/api/v1/admin/engines/` 401 signed out.
- Still ❓ (owner browser check): admin UI behaviour, fonts, Django admin theme, Back fix, a test receipt mail.
- Open: pnpm script fix (REMAINING P2), main vs integration drift (REMAINING P1-1), leftover by-hand items of the 5defb70 batch.
