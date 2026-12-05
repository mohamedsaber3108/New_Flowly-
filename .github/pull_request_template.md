## Summary

<!-- One or two plain sentences: what a visitor or admin sees or can do after this PR. -->

Matrix row id(s) (for example ADM-03, FUX-06, SHC-18):
Plan task id(s) (for example FLW-ADM-02):

## Definition of Done

- [ ] Opened as non-draft, one small change
- [ ] Reviewer APPROVE (a Reviewer who did not write it)
- [ ] CI green (all checks: backend, frontend, security)
- [ ] Tests added or changed for the new behaviour (say which, or why none)
- [ ] No fake or invented data; every number comes from real data
- [ ] `PAYMENTS_ENABLED` stays off
- [ ] No secrets, keys or personal data in code, tests, logs or this text
- [ ] No runtime version bump (Python, Node, Django, Next, pnpm); if one is needed, I told the conductor first
- [ ] Not aimed at `main`; base is `flowly/integration`
- [ ] Branch updated by merging the base in (merge, not rebase; no force-push)

## New package or service?

Skip this block if the PR adds none. For each new package, library, font, image set or outside service:

- [ ] Name and version:
- [ ] Licence (and that it allows our use):
- [ ] Data or telemetry it sends out (none, or what and where to):
- [ ] Size added (kB, from the build):
- [ ] Rollback path (how to remove it):
- [ ] Why the code already in the repo or the platform was not enough:

## Deploy notes

- Environment variable names added or changed (names only, never values):
- Migrations (file names, or "none"):
- Commands to run on the server, in order (or "none"):
- Admin routes changed? If yes, the `ADMIN_URL` gate still applies and nginx is rendered again (`deploy/render-nginx.sh`): [ ] checked

## Rollback

<!-- How to undo this after deploy. Example: deploy the previous commit with `deploy/rollback.sh`; say if a migration needs a reverse step. -->

## Owner decision

- [ ] This needs an owner decision (money, a paid service, a live server step, or a choice only the owner can make)
- Which decision, and the default taken (the owner may change it):
