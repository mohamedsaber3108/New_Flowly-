# Frontend unit tests

Plain `node:test` and `node:assert`, run through `tsx` so the `.ts` files load without a build.

Run from `frontend/`:

    npm run test:unit

The script is `tsx --test tests/unit/*.test.ts` in `frontend/package.json`. CI runs the same command in the frontend job, after install.

`tsx` is not a direct dependency. It comes from the existing dependency tree (it is already in `frontend/node_modules/.bin`). No package was added for these tests. Add `tsx` as a dev dependency only with owner approval, because that changes the lockfile.

Tests use the real catalog and source files only (`lib/catalog.ts`, `lib/api.ts`, `lib/seo.ts`, `lib/utils.ts`, `components/FlowlyApp.tsx`). Do not add invented data.
