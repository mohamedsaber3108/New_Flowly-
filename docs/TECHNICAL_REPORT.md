# Flowly: Technical Report

Flowly is a bilingual (English and Arabic) services website with a lead pipeline behind it and an admin console for the team. This report describes what is built and running in production today. Anything not yet built is listed only under Roadmap. Every number below was counted from the code, the git history or the merged pull requests on the production branch.

## Executive Summary

Flowly turns website visitors into tracked sales leads. A visitor browses a catalog of 45 services and 14 industry pages, talks to a built-in assistant, requests a consultation or sends a contact message, and later checks the status of the request with a reference code. The team works those requests in a web admin console with a lead table, funnel lanes, key figures, an audit trail and a health panel.

What stands out for a technical reviewer:

- **Complete product loop.** Intake, booking, status tracking, team follow-up, email notices and reporting all exist and are in production.
- **Security built in, not added later.** Named accounts, two-step verification, sign-in lockout, cookie-based sessions with idle and absolute limits, an append-only audit log, a Content Security Policy and rate limits at the web server.
- **Bilingual and right-to-left by design.** The public site, the admin console and the Django admin all work in English and Arabic.
- **Disciplined delivery.** 36 merged pull requests, 282 commits, 746 backend test functions, 65 frontend unit tests, 16 browser journey scripts and a three-job CI pipeline (backend, frontend, security scans).
- **Safe operations.** One-command deploy and rollback scripts, a pre-deploy memory check, nightly backups, a health endpoint that reports the deployed commit, and an incident runbook.

Honest limits: payments are not part of this product (it sells by quote). Email is in log-only mode until a mail provider is connected. The AI model for the assistant, booking reminders and enforced two-step verification are built and switched off by default. Hosting is a single virtual machine, with no staging environment yet.

## System Inventory

Counts below were taken from the code on the production branch (files, routes, model classes, migration folders, CI workflow and test files). Where a figure is an approximate line count it is marked "about".

| Item | Count | How counted |
|---|---|---|
| Apps | 3 deployable parts: the React site, the Django application, the server-rendered account and two-step pages | Top-level code folders and the deploy files |
| Screens and pages | 19 fixed public pages, 45 service pages, 14 industry pages, 3 journal articles, 8 admin console sections, 4 server-rendered pages (account portal, password reset confirm, reset complete, two-step enrolment) | Page and route folders, the catalog data file, the admin section list, the template folder |
| API endpoints | 44 API routes, 6 system routes (health, robots, sitemap, schema, docs, redoc) | `path(...)` entries in the route files (config, accounts, leads, security, staff API) |
| Backend apps | 6 (core, accounts, leads, security, audit, engines) | Folders under the backend apps folder |
| Internal engines | 5 (leads, audit, notifications, permissions, analytics) | Engine registry |
| Data entities | 10 (user, request, appointment, request event, assistant message, site settings, blocked day, two-step device, recovery code, audit entry) | Model files |
| Migrations | 10 (accounts 2, audit 3, leads 4, security 1) | Migration folders |
| Integrations | 6 (mail, AI model provider, Google sign-in, TLS certificates, GitHub, package registries) | Settings, requirement files, deploy scripts |
| Background jobs | 0 queue workers. Request events run through an in-process event bus | Engine code; no job queue package in the requirement files |
| Scheduled tasks | 1 in the repo (nightly backup). The audit-log export is a management command meant to run on a schedule that the operator sets up. Booking reminders are built, not switched on | Deploy scripts and management commands |
| Management commands | 8 | Command folders of the apps |
| Automated CI checks | 3 jobs (backend, frontend, security) | CI workflow file |
| Test files | 41 backend, 8 frontend unit, 16 browser scripts, 2 deploy script tests = 67 | Test folders |
| Test cases | 746 backend test functions, 65 frontend unit tests | Test function counts |

## Frontend Inventory

- **Public site.** One React single-page application with route-per-page, prebuilt to static files. Areas: home, services (8 groups), industries, government, about, approach, engagement and pricing, status lookup, three intake forms (discovery, consultation, contact), journal, and policy pages (privacy, terms, security, accessibility, responsible AI, procurement, support).
- **Assistant widget** on every page.
- **Account portal.** Server-rendered pages with light JavaScript: register, sign in, forgot and reset password, dashboard, my requests with timeline, profile and avatar, change password, delete account.
- **Admin console** (React): overview, leads (table and lanes), team and roles, audit, security, settings, engines, AI placeholder; command palette; session warning.
- **Roles.** Visitor (no account), customer, viewer (read-only), staff, owner. What each can do is in Product Overview and Security.
- **Design system.** A bundled UI kit built on Radix primitives and shadcn components styled with Tailwind, brand tokens for colour, focus and motion, two bundled font families with open licences, light and dark themes, a brand logo set.
- **State management.** Local component state and React context; server data fetched through one typed API client; form validation with shared schemas. No global state library.
- **Responsiveness.** Mobile-first layouts; the admin collapses to a menu on narrow screens.
- **Localization.** English and Arabic, with right-to-left layout, Arabic-aware search, and a language switch that persists per visitor; the account portal, Django admin and emails are also bilingual.

## Backend Inventory

| Module | Role |
|---|---|
| core | Health, staff API (11 read-only routes), lead export, feature flags, module registry, stale-lead rule, throttles, security headers |
| accounts | Users, roles, cookie sessions, session limits, customer and staff token revocation, account portal API |
| leads | Requests, appointments, booking rules, site settings, catalog, assistant, intake, reminders, pipeline |
| security | Two-step verification, recovery codes, lockout, security events, admin login gate |
| audit | Append-only audit log, audit export |
| engines | Registry and in-process event bus with five engines |

API groups: accounts (sign-in, sessions, profile, password and email flows), leads (requests, availability, status lookup, assistant, catalog), security (two-step), staff API (11 read-only routes), and system routes. The unique total is 44 API routes plus 6 system routes, as counted in the earlier release of this report. Media handling: customer avatars and uploaded images are served as images only, under a restrictive policy. Notifications: seven email types; in-app and push notifications are not built.

## Infrastructure Inventory

Reverse proxy with TLS and rate limits; supervised application service; PostgreSQL database; frontend published as static files; 18 deploy-folder files (deploy, rollback, backup, build with a memory guard, publish, header check, status report, proxy render, setup, certificate setup, database grants and tests); environments local, CI and production; nightly backups; one-step rollback to the previous commit; health endpoint with deployed commit; secret scanning and dependency audits in CI. No containers in production, no staging, no external monitoring.

## Product Overview

**Problem.** A services company needs to turn website interest into organised sales conversations. Without a system, requests arrive by email and chat, bookings clash, nothing is tracked, and the team cannot see which requests are stale or where leads come from.

**Solution.** One website and one back office. Visitors get a clear catalog, a guided way to ask for help, and a status page. The team gets a single list of all requests with owners, quote status, follow-up dates and source tracking, and the owner gets an audit trail of every sensitive action.

**Target users.**

| User | What they need |
|---|---|
| Visitor (business, government body, agency or individual) | Understand the services, ask a question, book a consultation, track the request |
| Customer with an account | See their own requests in one place, manage their profile |
| Team member (staff) | Work the request pipeline, change status, assign, add private notes |
| Viewer | Read-only access for reporting or oversight |
| Owner | Everything above, plus audit, security overview, feature flags and data export |

**Main user journeys.**

1. *Discover and ask.* A visitor browses services or industries, uses the assistant or a step-by-step guided wizard, and submits a request. The visitor gets a receipt with a reference code. The team gets an alert.
2. *Book a consultation.* The visitor picks a free slot. A taken slot cannot be double-booked, because the database enforces one active booking per slot.
3. *Track.* The visitor looks up the request with the reference and the email used. Private team notes are never shown.
4. *Work the pipeline.* The team signs in with a named account (and a second factor), filters leads, moves them between funnel stages, records quote status and value band, and sets a next follow-up date.
5. *Review and audit.* The owner reviews the audit log, security overview, engine status and health panel.

## Feature Catalog

### Public website

| Feature | What it does | Value |
|---|---|---|
| Service catalog | 45 services in 8 groups, each with its own page, features and technology stack | Visitors see exactly what is offered, in both languages |
| Industry pages | 14 sector pages that link to the relevant services | Visitors from a sector find a relevant starting point |
| Journal | 3 articles | Search visibility and credibility |
| Fixed pages | 19 pages: home, services, industries, government, about, approach, engagement and pricing, status, three intake forms, journal, privacy, terms, security, accessibility, responsible AI, procurement, support | A full trust and policy surface for business and public-sector buyers |
| Arabic-aware search | Search ignores diacritics, letter variants (for example the different forms of alef), digits in both numeral systems and decorative stretching | Arabic readers find services however they type |
| Bilingual with right-to-left | Language and light or dark theme persist per visitor | One site for both audiences |
| Search engine tags | Per-page title, description, canonical link and structured data in the first HTML, plus a generated sitemap and robots file | Crawlers and link previews see correct content without running the app |
| Landing hero intro | A short skippable intro that respects reduced-motion settings | Brand impact without blocking anyone |
| Accessibility work | Colour contrast tokens, focus rings, skip links, accessibility lint rules, automated axe checks across routes | Usable with keyboard and screen readers |

### Intake and booking

| Feature | What it does | Value |
|---|---|---|
| Three request types | Discovery, consultation and contact, each with audience type (business, government, agency, individual) | Routes each enquiry correctly |
| Guided wizard | Step-by-step form that validates answers, keeps data when going back and can be cleared | Higher completion, fewer bad submissions |
| Idempotent submit | The browser sends a unique key, so a retry never creates a duplicate | Safe on poor connections |
| Booking slots | Configurable working days, time slots, blocked days and booking horizon; a taken slot is shown as taken to others | Fewer scheduling errors |
| Spam and abuse limits | Per-visitor rate limits on submit, lookup and assistant calls | Protects the team from floods |
| Source tracking | Page of origin and campaign parameters are stored with each request (team-only) | Shows which channels bring leads |
| Status lookup | Reference plus email, wrong email rejected, notes hidden | Visitors self-serve instead of emailing |

### Assistant

| Feature | What it does | Value |
|---|---|---|
| Catalog guide | Deterministic assistant that recommends services from the catalog in both languages | Always-available help with no model cost |
| Optional AI model | Can use one of three provider types when the owner configures one, with a daily cap and a kill switch; **built, not switched on** | Upgrade path without code changes |
| Safety checks | Replies that leak the system prompt or contain outside links or email addresses are blocked; links to addresses are refused; earlier turns have emails and phone-like numbers masked before they leave | Reduces data leakage and misuse |

### Customer accounts

| Feature | What it does | Value |
|---|---|---|
| Account portal | Register, sign in, forgot and reset password, dashboard, my requests with timeline, profile, avatar, change password, self-service soft delete | Returning customers see everything in one place |
| Google sign-in | Optional, enabled only when credentials are configured | Lower sign-up friction |
| Email verification | Available, enforced only when a mail server exists | Protects accounts once mail is live |
| Verified-email linking | Anonymous requests are linked to an account only through a verified email | Prevents account takeover through unverified addresses |

### Team admin console (web admin)

The console has 8 sections and a command palette (Ctrl or Cmd plus K), works in English and Arabic with right-to-left layout and light or dark theme, and collapses to a menu on narrow screens.

| Section | What it does | Visible to |
|---|---|---|
| Overview | Key figures, charts, quote stages, win rate by source, stale-lead counter | Owner, staff, viewer |
| Leads | Filterable table, funnel lanes view, request detail and history, stale-lead list with draft follow-up text (nothing is sent) | Owner, staff, viewer |
| Team and roles | Team members and their roles | Owner, staff, viewer |
| Audit | Searchable audit log | Owner |
| Security | Sign-in lock state, two-step verification coverage, recent security events | Owner |
| Settings | Site switches, booking days and slots, blocked days, read-only module registry and feature flags, health panel (deployed commit, mail mode, backup age, export age) | Owner, staff, viewer (flags: owner) |
| Engines | Live status of the five internal engines | Owner, staff, viewer |
| AI | Placeholder page that states the admin AI is not available yet | Owner |

Supporting features: server-side CSV export of leads (owner only, requires a written reason, writes an audit entry); bulk status actions with a preview and a signed confirmation step; session expiry warning with a "stay signed in" action; an environment badge so production is never mistaken for a test system; and a classic console kept for token-based use.

### Django admin (back office)

A branded, bilingual admin with a light and dark theme for requests, appointments, users, site settings and blocked days. A viewer is read-only at the server, whatever permissions they are given. Bulk actions ask for confirmation. Sign-in uses the same lockout and two-step rules as every other entrance.

### Notifications

Seven email message types: request receipt, team alert, status change, booking reminder, email verification, password reset and welcome. All are bilingual templates. The team alert deliberately carries no personal data. Booking reminders are **built, not switched on**.

### Operations tools

Eight management commands: export the audit log to daily files with checksums, revoke staff sessions, revoke customer sessions, reset a staff member's two-step setup, send a test email, send booking reminders, seed demo data and purge test data.

## Development Journey

The work ran in five phases. Each phase ended with merged, reviewed pull requests.

| Phase | What it delivered |
|---|---|
| **Foundation** | A Django and DRF backend that reproduces the original website contract exactly; a React frontend; a bilingual account portal; PostgreSQL schema with idempotent intake and a database rule against double booking; one-command server setup, deploy, rollback and nightly backup scripts; browser end-to-end tests. |
| **Core Product** | Lead pipeline fields (quote status, value band, follow-up, source), team admin settings and booking calendar, staff status logic that frees slots and emails customers, email receipts and alerts, assistant safety rules, a CI pipeline with lint, migrations check and tests, the permission matrix tests. |
| **Expansion** | A web admin console (8 sections), a read-only staff API, an engine registry with an event bus, a UI kit with the brand logo, motion tokens and fonts, a Django admin theme, a fix for browser Back behaviour, funnel lanes, stale-lead follow-ups, CSV export with audit, bulk preview, booking reminders, an Arabic-aware search, a guided intake wizard, SEO tags and a landing hero. |
| **Hardening** | Append-only audit log enforced in the application and the database, two-step verification with recovery codes, sign-in lockout, cookie sessions instead of script-readable tokens, retirement of the shared team key, session idle and absolute limits, Content Security Policy for server pages, private API docs, a separate cache for lockout counters, redaction of chat and mail logs, viewer two-step rule, pinned CI actions, secret scanning and dependency audits. |
| **Production** | Frontend rebuilt from source on every deploy with a build memory guard, deployed commit shown on the health endpoint, nginx rate limits for sign-in and admin, a root-owned backup copy so the app user cannot change the nightly job, an incident runbook, a data-flow document, and a merge-and-verify pass that combined 33 feature branches into the production branch with cross-branch fixes. |

## Enhancements & Changes

### UX

- Brand logo and official navigation logo, Inter Tight and Readex Pro fonts bundled with their open licences, motion tokens with reduced-motion support.
- Browser Back now returns to the previous filter or wizard step.
- Guided wizard that keeps answers, shows clear errors and can be cleared.
- Landing hero intro that is skippable and does not flash on first paint.
- Brand contrast tokens and focus rings; claim and privacy copy corrected to match what the forms actually send.
- Arabic-aware service search.
- Admin: command palette, collapsible sidebar, skeleton loading states, empty and error states with a request id, animated tables that respect reduced motion.

### Performance

- Content-hashed frontend assets cached for a long time; the HTML shell always revalidates so a deploy is visible at once.
- Gzip compression, static files served directly by nginx.
- Threaded Gunicorn workers with periodic recycling and a jitter so workers never restart together.
- Database cache shared by all workers for throttling.
- Per-page prerendered heads for crawlers.

### Security

- Shared team key retired; named accounts only (the old key is accepted only if a switch is turned on, default off).
- Two-step verification (TOTP plus 10 single-use recovery codes, secrets encrypted in the database).
- Sign-in lockout per account and address, per address, and per account, shared by every entrance.
- Cookie sessions (httpOnly, Secure, SameSite strict) for team and customers; idle and absolute limits for team sessions.
- Token cut-off after password reset and email change, so old sessions end.
- Google sign-in hijack protection; viewer two-step rule; last-owner protection.
- Append-only audit log; Content Security Policy on server pages; API documentation visible only to signed-in team members.
- Pinned CI actions, secret scan of the full history, dependency audits for Python and JavaScript.

### Data

- 10 Django migrations across four apps (accounts, audit, leads, security).
- Partial unique index for active booking slots; request events as an append-only history.
- Lead pipeline columns (quote status, value band, next follow-up, first reply, source fields).
- Single-row site settings with a 60-second cache, cleared on save.
- Audit table made insert-only for the application database role through a grants script that CI tests on every run.

### Integrations

- Mail (SMTP) with a log-only console mode that hides reset and verification links.
- Optional AI model providers (three types) and optional Google sign-in.
- Event bus connecting request events to the notifications engine.

### Ops

- Deploy script that fetches, builds the frontend first, migrates, collects static files, publishes and restarts, then checks health and prints the rollback target.
- Rollback script that restores the previous commit and rebuilds the frontend.
- Deployed commit written into the app settings on each deploy and returned by the health endpoint.
- Status report script, security header check script, incident runbook.

## Architecture

Flowly is a classic three-tier web application on one server: a reverse proxy in front, a Python application server in the middle and a relational database behind it. The React site is built to static files, so the proxy serves it directly.

```mermaid
flowchart LR
    V[Visitor or team member browser] -->|HTTPS| N[Reverse proxy: TLS, security headers, rate limits]
    N -->|static files| F[React single-page site, prebuilt]
    N -->|API, health, account pages, admin| G[Gunicorn application server]
    G --> D[Django and DRF]
    D --> P[(PostgreSQL)]
    D --> M[Mail server, optional]
    D --> A[AI model provider, optional]
    D --> O[Google sign-in, optional]
    D --> E[Engine registry and event bus]
    E --> NT[Notifications engine]
    E --> AU[Audit engine]
    E --> LE[Leads engine]
    E --> AN[Analytics engine]
    E --> PE[Permissions engine]
    D --> L[Append-only audit log]
```

**Components.**

| Component | Role |
|---|---|
| React site | Public pages, intake forms, status page, web admin console (built to static files) |
| Django application | Six apps: core (shared code, health, staff API, export), accounts (users, sessions), leads (requests, bookings, assistant, settings), security (two-step, lockout), audit (append-only log), engines (registry and event bus) |
| Staff API | 11 read-only routes under one admin prefix, each guarded by a named permission checked on the server |
| Engines | Five modules (leads, audit, notifications, permissions, analytics) with a health check each; request events flow through an in-process event bus; the notification engine sends the receipts and alerts |
| Account portal | Server-rendered pages with light vanilla JavaScript, sharing language and theme with the main site |

**Request contract.** The original website API (7 routes) is kept exactly as the frontend expects. A newer versioned API (envelope format with success flag, data, message and errors) sits beside it. In total the application exposes 44 API routes, 6 system routes (health, robots, sitemap, schema, docs, redoc) and 4 server-rendered pages.

## Technology Stack

| Technology | Why it fits |
|---|---|
| Python 3.12, Django 5.2, Django REST Framework 3.18 | Mature, secure defaults, strong admin, fast to build complex data rules |
| PostgreSQL 16 | Partial unique indexes (booking), row locks (last-owner rule), reliable backups |
| SimpleJWT, django-allauth, dj-rest-auth | Proven token and social sign-in building blocks |
| Django Unfold | Modern admin theme that supports right-to-left |
| drf-spectacular | Generated API schema and docs |
| Gunicorn with threaded workers | Simple, stable application server; threads keep the site responsive while an AI call waits |
| WhiteNoise | Serves collected static files safely behind the proxy |
| Argon2 (argon2-cffi) | Modern password hashing, upgraded at next sign-in behind a flag |
| cryptography | Encrypts two-step secrets at rest |
| React 19 with Vite | Fast static build with no server at runtime |
| TypeScript 5.9 | Type checking in CI |
| Tailwind CSS 4, shadcn components, Radix | Consistent UI kit and accessible primitives |
| TanStack Table, auto-animate, Recharts | Admin tables, subtle motion and charts |
| Zod | Shared validation of request data |
| nginx | TLS, headers, rate limits, static file delivery |
| systemd | Process supervision with automatic restart and sandbox options |
| Let's Encrypt (certbot) | Free automatic TLS certificates |
| pytest, flake8, black, isort, ESLint with accessibility rules, axe-core, playwright | Backend tests and style, frontend lint and accessibility checks, real-browser journeys |
| GitHub Actions, gitleaks, pip-audit, pnpm audit | CI, secret scan and dependency audit |

## Infrastructure & Deployment

**Hosting model.** One Linux virtual machine at a major cloud provider runs the reverse proxy, the application server, the database and the media folder. A firewall allows only web and administrative access. Swap space is added on small machines.

**Containers.** Production does not use containers. The application runs as a supervised system service. A small container recipe exists for portability but is not part of the production path.

**Environments.** Local development (SQLite allowed, debug on), CI (PostgreSQL service) and production (PostgreSQL required; debug is forced off in code). There is no staging environment yet (see Roadmap). The admin console shows an environment badge, and an unknown value is shown as production.

**CI/CD.**

- Three CI jobs run on every pull request and on pushes to the production branch and feature branches:
  1. *Backend:* flake8, black, isort, a check that migrations are up to date, a migration run on a scratch PostgreSQL database, the audit-table permission test, then pytest.
  2. *Frontend:* unit tests, type check, ESLint (errors fail the build), production build, build artifact upload.
  3. *Security:* full-history secret scan, Python dependency audit, JavaScript dependency audit.
- Deployment is one script run on the server: it fetches the branch, records the previous commit for rollback, writes the deployed commit into the app settings, builds the frontend (after refusing to start if memory is too low), installs pinned dependencies, migrates, creates the cache tables, collects static files, publishes the frontend, refreshes the backup job, restarts the service, re-renders and reloads the proxy and polls the health endpoint.
- Rollback is one script: it checks out the previous (or a named) commit, reinstalls, rebuilds the frontend, restarts and checks health. Database migrations are not reversed automatically; the script says so and points to the database backup.

**Backups.** A nightly job dumps the database and archives uploaded media, keeping two weeks. The job runs from a root-owned copy installed from the deployed commit, so the application user cannot alter it. A pre-deploy database dump is taken by the operator before each release. The health panel shows backup age. An off-server copy is not in place yet.

**Monitoring.** The health endpoint reports database status, mail mode and the deployed commit. A staff-only health endpoint adds backup age and audit-export age. A status-report script prints service state, HTTP codes, recent errors, disk, memory, backups and certificate end. The app logs to rotating files and the system journal. There is no external uptime service or error tracker yet.

## Data Model Overview

Ten main entities:

| Entity | Purpose |
|---|---|
| User | Account with role (owner, staff, viewer, customer), status, soft-delete flag and a token cut-off time |
| Request | A visitor submission: kind, audience, contact details, status (9 stages), quote status, value band, next follow-up, source fields, assignee |
| Appointment | A booked consultation slot linked to a request; one active booking per slot |
| RequestEvent | Append-only history of what happened to a request, with the actor |
| AssistantMessage | Optional log of assistant exchanges (off by default) |
| SiteSettings | The single row of owner-editable switches and booking rules |
| BlockedDay | A date on which no consultation can be booked |
| MfaDevice | A user's authenticator secret, stored encrypted |
| RecoveryCode | Single-use backup codes for two-step verification |
| AuditEntry | Append-only record of sensitive actions (22 action types) |

Relationships: a User can own many Requests (customer link) and be assigned many Requests (team link). A Request has many Appointments and many RequestEvents. A User has one MfaDevice and many RecoveryCodes. AuditEntry deliberately has no foreign key to User, so the log survives any change to user records. Token-blacklist tables from the JWT library and standard Django tables complete the schema.

## Integrations & Third-party Services

| Service | Use | State |
|---|---|---|
| SMTP mail provider | Receipts, alerts, status mail, reset and verification links | Built. Mail currently runs in log-only mode until a provider is connected |
| AI model provider (OpenAI-compatible, Dify or AWS Bedrock) | Assistant replies | Built, not switched on |
| Google sign-in | Customer sign-in | Built, active only when credentials are set |
| Let's Encrypt | TLS certificates | In use |
| GitHub | Source hosting and CI | In use |
| Python and JavaScript package registries | Dependencies at build time only | In use |

The public site loads no third-party script, font or API. The Content Security Policy allows only the site's own origin. No analytics or tracker is in the code. A data-flow document records what each outside party would see.

## Security & Data Protection

**Authentication.** Named accounts with email and password. Staff sessions use httpOnly cookies; access tokens last 15 minutes and refresh tokens rotate. Idle sessions end after 30 minutes and every team session ends after 8 hours. Passwords can use Argon2, upgraded on next sign-in once the switch is on.

**Two-step verification.** Authenticator codes (a standard time-based method, implemented without extra packages and tested against the standard's vectors) and 10 single-use recovery codes. Secrets are encrypted at rest. Anyone who enrolled is always asked for a code. A switch makes it mandatory for all team accounts; it is off by default so a deploy cannot lock the team out.

**Roles and permissions.** Four roles. Nine named permissions guard the staff API on the server. Viewers and staff hold five of them; the owner holds all nine, including audit, security overview, feature flags and lead export. A permission matrix test covers each route and role. Hiding a menu item is cosmetic only; the server checks every call.

**Lockout and rate limits.** Five failed sign-ins for one account from one address lock that pair; wider caps apply per address and per account. Locks apply on every entrance, including the Django admin. nginx adds rate limits for sign-in, two-step, token refresh, admin and API calls.

**Audit.** 22 action types (sign-ins, failures, role changes, status changes, exports, settings, two-step events, locks, token revocations, denied access). Entries cannot be changed or deleted through the application, and the database role used by the application has update and delete removed. CI proves this on every run.

**Data handling.** Team alerts carry no personal data. Failed mail sends log only masked recipients. Chat and mail logs hide reset and verification secrets. Private team notes are never returned to visitors. Soft delete keeps request history while disabling sign-in. Uploaded media is served as images only with a restrictive policy.

**Transport and headers.** HTTPS only with HSTS, a Content Security Policy for both the static site and server pages, no framing, no MIME sniffing, strict referrer policy. Unknown hostnames are dropped before reaching the application.

**Scanning.** Secret scan of the full history, Python and JavaScript dependency audits and pinned CI actions, all on every pull request. One dependency advisory is handled by a documented, scoped exception (see Technical Risks & Debt).

## Performance & Scalability

- **Current design.** One server, three threaded worker processes, a database-backed cache shared by all workers. This suits the expected load of a services website.
- **Static delivery.** The React site and collected static files are served by nginx without touching Python. Hashed assets are cached for a long time.
- **Worker health.** Workers recycle after a set number of requests, with jitter, to bound memory on small machines. nginx does not reuse upstream connections, which avoids resets during recycling.
- **Controlled build cost.** The deploy refuses to build the frontend unless enough memory is free, and caps the build's memory use, so a release cannot starve the live service.
- **Indexes.** Requests are indexed by status, creation time, email, source, follow-up and quote fields; appointments by date and slot.
- **Load test script.** A load script exists in the browser test folder. A formal performance and load run on a separate environment has not been done.
- **Scaling path.** Move the database to a managed service, run more application servers behind the proxy, and move the cache to a dedicated store. None of this is needed yet; the code keeps state in the database and cache, not in process memory.

## Quality & Engineering Practices

**Tests.**

| Layer | Count |
|---|---|
| Backend test files (pytest, unit and integration) | 41 |
| Backend test functions | 746 |
| Frontend unit test files (node:test) | 8 |
| Frontend unit tests | 65 |
| Browser journey and check scripts (playwright) | 16 |
| Deploy script tests | 2 |

Coverage areas include the permission matrix, sign-in and sessions, two-step verification (the largest file), audit, lead export, bulk actions, booking reminders, engines, CSP, API docs privacy, assistant safety, Arabic search and route and sitemap consistency. Browser scripts cover intake, back navigation, admin, accessibility contrast, SEO tags, funnel lanes and the account portal.

**Automated checks on every pull request.** Style (flake8, black, isort), migration drift, migrations on PostgreSQL, audit-table permissions, type checking, ESLint with accessibility rules, a production frontend build, secret scanning and dependency audits.

**The gate.** A change merges only with green CI plus a review. Anything that touches users, the admin, money or data also needs three independent judges (security, engineering, product). Feature flags stay off and payments stay off unless explicitly decided. Branches are updated with the main line by merge, never by rewriting history, and each merge is checked again on the fresh head.

**Conventions.** Every pull request uses a template that asks what was run, what was not run, the risks and the rollback. Every staff-facing rule (such as the definition of a stale lead) lives in one place so screens and numbers always agree.

## Scale of the Work

| Measure | Value |
|---|---|
| Merged pull requests | 36 |
| Commits on the production branch | 282 |
| Application Python code (backend apps and config) | about 10,350 lines |
| Backend test code | about 10,900 lines |
| Frontend application code (site, admin, library) | about 2,680 lines (long, dense lines) |
| Browser tests, frontend tests and deploy scripts | about 5,630 lines |
| Backend apps | 6 |
| Django migrations | 10 |
| API routes | 44 (plus 6 system routes and 4 server-rendered pages) |
| Admin console sections | 8 |
| Catalog pages (services, industries, articles) | 62 |
| Fixed public pages | 19 |

Line counts exclude lock files, generated schema files and the bundled UI component kit, and are net of deletions.

This is a substantial build. It is not a brochure site: it has a secured multi-role back office, a real audit design enforced at the database, a two-step sign-in system, an event-driven set of engines, bilingual right-to-left interfaces, a repeatable deploy and rollback path, and a test suite whose code is about the same size as the application code it protects.

## Key Facts at a Glance

| Fact | Value |
|---|---|
| Merged pull requests | 36 |
| Commits | 282 |
| Backend apps | 6 |
| Engines | 5 |
| Data entities | 10 |
| Django migrations | 10 |
| API routes | 44 |
| Admin sections | 8 |
| Roles | 4 (owner, staff, viewer, customer) |
| Named permissions | 9 |
| Request stages | 9 |
| Audit action types | 22 |
| Read-only feature flags shown to the owner | 24 |
| Services / industries / articles | 45 / 14 / 3 |
| Email message types | 7 |
| Management commands | 8 |
| Backend test files / functions | 41 / 746 |
| Frontend unit tests | 65 |
| Browser journey scripts | 16 |
| CI jobs | 3 |
| Deploy folder files | 18 |
| Languages | 2 (English, Arabic with right-to-left) |
| Payments | Not part of this product |

## Current Status

**Production.** The production branch is deployed. After the latest release the team verified that the health endpoint answers healthy, the reported commit matches the one deployed, staff API routes reject unauthenticated calls and the Content Security Policy is active.

Honest line: the product is live and complete for its quote-based sales flow, but several capabilities are built and deliberately off (AI model replies, booking reminder emails, mandatory two-step sign-in, real email delivery), and the platform runs on a single server with no staging environment.

## Roadmap

These are next steps, not current features. They come from the closeout list of remaining work and are grouped by kind.

**Needs an owner decision.**

- Connect a real mail provider, then enable email verification and booking reminders.
- Decide on payments, prices and packages, or confirm the quote-only model.
- Set an AI provider, key and budget; then build the admin AI assistant, with read tools first and confirmed changes later.
- Pick an error tracker and uptime alerts.
- Extra roles, a content management area, a customer portal extension, follow-up and campaign emails, messaging channels, calendar and CRM integrations.
- Named reader for the Arabic copy; legal review and launch gates.

**Needs access or a new environment.**

- A staging environment, a performance and load run, and a tested rollback rehearsal.
- An encrypted off-server backup copy and a restore drill.
- A penetration review.
- Audit of production logs and broken links.

**Engineering work, not started.**

- Run the browser journeys in CI.
- Language and direction attributes in the very first HTML.
- Card reveal, pointer glow and page transitions with reduced-motion support.
- State animations and a guided tour of the team area.
- A shared state kit and toast, one consent purpose list.
- In-app notice inbox for the team.
- Printable proposal brief.
- Assistant quality set and usage panel.
- Log-based error count in the health panel.
- A deploy-time pinned release and a consistency check command.

## Technical Risks & Debt

- **One dependency advisory under a scoped exception.** A development-only tool pulls in a package with a known advisory. The patched version is held back by the project's minimum-release-age rule. The CI audit ignores only that advisory, with a written reason, and the exception is removed once the patched package passes the rule. It is not shipped to users.
- **Single server.** Application, database, media and backups share one machine. A disk or machine loss would affect all of them until an off-server backup exists.
- **No staging and no formal load test.** Releases are verified on the live system after deploy, with a backup taken first.
- **Rollback does not reverse migrations.** Code rolls back in one step; data changes need the database backup.
- **Mail is log-only.** Until a provider is connected, emails are written to the application log instead of being sent. The logs therefore hold personal data and live links and must be protected.
- **Assistant input.** When an AI model is switched on, the visitor's current message is sent as typed. Masking of the current message before the call is planned.
- **Optional protections default to off.** Mandatory two-step sign-in, AI replies and booking reminders are off by default so a deploy cannot lock people out or incur cost. They need a deliberate switch.
- **Documentation lag.** The closeout status files were written before the final merge pass and still describe some merged work as pending. The code and git history are the source of truth.
- **Lint backlog.** The frontend has a list of non-blocking lint warnings, mostly from dense code, that is tracked for cleanup.
- **Legacy code kept.** The original server-route and database files of the first frontend are retained in a legacy folder for reference and are not used at runtime.
- **Manual follow-ups.** A signed-in browser walkthrough of every admin screen in both languages is not recorded as complete.
