# Flowly remaining work, 2026-12-05

Nothing here was built by this closeout. Live is `2de675c` (`flowly/integration`, deployed 2026-12-05 by the owner: "Deploy OK (2de675c)", health 200; before that `5defb70`). Deploy branch is `origin/flowly/integration` at `2de675c`. `origin/main` is `055985d` (`fe3db5d` plus the two closeout docs commits). "Merged" is judged against integration (see CHECKLIST.md).

Size: S under 1 hour, M a few hours, L a day or more.

## 1. Owner decisions and blockers

| Item | Kind | Priority | Size | What it needs |
|---|---|---|---|---|
| P1-1: integration and main have drifted. Main is 142 commits behind and has none of PRs 1 to 30. `deploy/deploy.sh` defaults to `BRANCH=main`, so a deploy run without `BRANCH=flowly/integration` moves the server back 119 commits. | owner decision | P1 | S | Owner chooses: (a) fast-forward `main` to the deployed line (main is an ancestor, so it is a plain fast-forward) and keep deploying from main; or (b) keep integration as the deploy branch and change the `deploy.sh` default. Recommended: (a), now that 2de675c is deployed. |
| Browser check of the new live build | owner decision | P2 | S | Owner opens `/admin` signed in (screens, Arabic RTL, light/dark), checks the Inter Tight and Readex Pro fonts, the Django admin look and the Back fix, and sends a test receipt mail. Until then these stay ❓. |
| P2: `deploy.sh` runs pnpm from outside `frontend/`, so corepack ignores `packageManager` and picks the newest pnpm (12.26.0, `ERR_PNPM_BAD_PM_VERSION` on 2026-12-05). Workaround used: `corepack prepare pnpm@11.25.0 --activate` for the `flowly` user. | not built | P2 | S | Small script fix: call pnpm with `--dir frontend` or run it with `frontend/` as the working directory, or pin it with `COREPACK` settings. Note #59 changes `deploy/*.sh`: do it there or after it. |
| Left-over by-hand items of the 5defb70 batch: `MFA_ENCRYPTION_KEY` env, `AUDIT_EXPORT_DIR` env, audit grants SQL, audit export cron | owner decision | P1 | S | No file says they were done. Owner checks on the server before the next deploy. |
| Real mail provider, then email verification | owner decision | P2 | M | Owner picks a provider (paid). Mail is `console` today, so no email is sent. |
| Payments, wallet, points, packages, prices | owner decision | P3 | L | Owner confirms quote-only (default) or payments. Needs prices for "starting from". |
| AI provider, key, budget; admin AI agent module | owner decision | P3 | L | Owner confirms no AI spend (OD-23) or sets a budget. |
| Backups: restore drill, encrypted off-server copy | blocked | P2 | M | Server access (OD-07). |
| Staging, performance and load run, browser cookie check, penetration review | blocked | P2 | L | Staging server (OD-09), a paid tester. |
| Audit of live logs and broken links | blocked | P2 | M | Read access to the server logs (OD-07). |
| Error tracker, uptime alerts | owner decision | P3 | M | Owner picks host and alert channel. |
| Extra roles, CMS, customer portal, new shared repos, hosting move | owner decision | P3 | L | Owner decisions (ADM-13, NEW-07, SHC-08, SHC-17). |
| Claim register: owner and evidence per claim (85 claims in `.usam-ops/plan/CLAIMS.md`) | owner decision | P2 | M | Owner names an owner and proof per claim. |
| Native Arabic reader review; launch gates (legal review, entity, contacts, retention) | owner decision | P2 | M | Owner names the reader and signs the gates. |
| Follow-up and campaign emails (ADM-22), WhatsApp or SMS (SHC-11), calendar and CRM providers (NEW-05, NEW-06), referral and ads (NEW-12) | owner decision | P3 | L | Paid services and consent. Added in pass 2. |
| Case studies (NEW-11), more languages (NEW-14), free-plans register (ADM-27), open owner inputs (SHC-15), design tools licence (FUX-18) | owner decision | P3 | M | Needs real clients, a person or a licence check. Added in pass 2. |
| AI model candidates and GPU (AI-09), model evals (AI-17), token credits (AI-13) | owner decision | P3 | L | Money and a model. Added in pass 2. |
| Staging and tested rollback (SEC-17), pinned deploy (SEC-21, paused by order 016), manual a11y checks and per-role journeys (TST-12, TST-13, TST-14) | blocked | P2 | L | Staging (OD-09), server access (OD-07), a person. Added in pass 2. |

## 2. Status files

| Item | Kind | Priority | Size | What it needs |
|---|---|---|---|---|
| Fix the status files that name a wrong live sha: `CHANGELOG_SINCE_START.md`, status `PRS.md`, `SUMMARY.md` | docs | P3 | S | Set live to `2de675c`. |

## 3. Not merged (34 branches, PRs 31 to 64)

None is merged into integration. None was deleted. Suggested order is the one in `.usam-ops/plan/DEPLOY_BATCH.md`. The reasons below come from the branch state and that file. Each needs a Reviewer verdict, judges where users, admin or data change, and a fresh green CI on the current base.

| Item | Kind | Priority | Size | What it needs |
|---|---|---|---|---|
| #42 `fix-engine-receivers-strong` | not merged | P1 | S | Merge first: #40, #41, #44, #46, #48 wait on it. |
| #54 `fix-audit-ws`, #63 `fix-ci-pins` | not merged | P1 | S | CI `pnpm audit` is red on open PRs until the `ws` or cross-spawn pin merges. |
| #56 `fix-google-prehijack` (migration `accounts.0002`), #57 `fix-reset-ends-sessions`, #58 `fix-email-change-verify`, #64 `fix-viewer-mfa` | not merged | P1 | M | Security fixes. #57 and #58 are stacked on #56: merge in that order. Needs a new deploy sheet (migration). |
| #59 `fix-deploy-root-scripts` | not merged | P1 | S | Changes deploy scripts. Read before the next deploy. It also fixes the `deploy.sh` default risk only if it changes the branch rule: check. |
| #60 `fix-django-csp`, #61 `fix-api-docs-private`, #62 `fix-lockout-cache` | not merged | P2 | M | Review and judges. |
| #41 `fix-customer-token-storage` | not merged | P2 | M | Waits on #42. Changes customer sign-in to cookies, so check it against the #56 revocation check. |
| #40 `fix-redact-chat-and-mail-log` | not merged | P2 | S | Waits on #42. |
| #31 `feat-health-panel`, #32 `feat-admin-leads`, #35 `feat-admin-audit`, #50 `feat-funnel-lanes` | not merged | P2 | M | Each is behind integration: merge integration in first. #32 adds two frontend packages: tell the owner before merge (runtime-bump rule). |
| #33 `feat-export-audit`, #34 `feat-stale-leads`, #36 `feat-bulk-preview` | not merged | P2 | M | Review and judges. |
| #37 `feat-booking-reminder` | not merged | P3 | M | Migration `leads.0004`. Flag stays off until real mail exists. |
| #38 `chore-nginx-admin-limit` | not merged | P2 | S | nginx change: needs a server step. |
| #39 `docs-incident-runbook`, #51 `chore-pr-template` | not merged | P3 | S | Docs only. |
| #43 `test-axe-routes`, #53 `test-frontend-unit`, #48 `test-acceptance-gaps` | not merged | P3 | S | Tests only. #48 waits on #42. |
| #44 `feat-intake-wizard`, #45 `feat-arabic-search`, #46 `feat-admin-flags`, #47 `feat-seo-tags`, #49 `feat-landing-hero`, #52 `fix-contrast-tokens`, #55 `fix-claims-copy` | not merged | P2 | M | Visible changes: need judges and a tester. #44 and #46 wait on #42. |

## 4. Not built

| Item | Kind | Priority | Size | What it needs |
|---|---|---|---|---|
| `lang` and `dir` set in the first HTML (FUX-03) | not built | P2 | S | Build and test. |
| Card reveal, pointer glow, backgrounds (FUX-05, FUX-07) | not built | P3 | M | Build with reduced-motion support. |
| Three state animations and /team tour (FUX-10, FUX-12) | not built | P3 | M | Build. |
| UI audit pass 1 and reference study (FUX-13, FUX-17) | not built | P3 | M | Audit, then fixes. |
| State kit and toast (SHC-04); consent purpose list (SHC-12) | not built | P3 | M | Build. |
| In-app notice inbox (ADM-16) | not built | P3 | M | Build. |
| AI golden set and assistant usage panel (AI-06, AI-07) | not built | P3 | M | Build with a mock provider. |
| Printable proposal brief (NEW-13) | not built | P3 | M | Build. |
| Run the 16 e2e journeys in CI (TST-07) | not built | P2 | M | Add CI job. |
| Audit trace table, API and DB review, consistency command, issue register (FLW-AUD-01, 03, 04, 05) | not built | P2 | L | Write and run. |
| Admin AI agent module (FLW-ADM-AI-01, 02) | not built | P3 | L | Needs the AI budget decision first. |
| Page fade of the motion rules (FUX-04 rest, FLW-FUX-04) | not built | P3 | S | Tokens are in #26; page fade is not started. Added in pass 2. |
| Log-based error count in the health panel (FLW-SEC-05, matrix O19-13) | not built | P3 | M | Not started. Added in pass 2. |

## Frozen work in flight (owner freeze)

Live is main at `3ebf335` (code). GitHub shows 3 open PRs. Every branch is an ancestor of `origin/main` (none is unmerged).

- Cross-spawn 7.1.1 override plus removing the scoped audit ignore (GHSA-ghv9-86vm-4v8m) in CI. Where: not a branch yet. Allowed at 23:10 UTC, the only permitted change. Left: make the override, drop the ignore flag from the CI audit step, get CI green.
- `deploy/deploy.sh` `install_backup_copy` did not install the root-owned backup copy during deploy. Where: deploy script on main. It was installed by hand; the cause is unknown. Left: find the cause (the step, the sudo rule or the path), fix, and test on the next deploy.
- PR 50 `flowly/feat-funnel-lanes`: open on GitHub, content is already in main. Left: close as merged via the batch.
- PR 57 `flowly/fix-reset-ends-sessions`: open on GitHub, content is already in main. Left: close as merged via the batch.
- PR 58 `flowly/fix-email-change-verify`: open on GitHub, content is already in main. Left: close as merged via the batch.
- Unmerged branches with real work: none found (`git branch -r --no-merged origin/main` is empty).
