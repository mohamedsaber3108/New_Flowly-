# Frontend unit tests

Plain `node:test` and `node:assert`, run by Node's own type stripping (`--experimental-strip-types`, Node 22.6 or later), so the `.ts` files load without a build or a package.

Run from `frontend/`:

    npm run test:unit

The script is `test:unit` in `frontend/package.json`. `register.mjs` loads `hooks.mjs`, a small resolve hook that adds `.ts` to extensionless relative imports. CI runs the same command in the frontend job, after install.

No package is needed. `tsx` is not used: under pnpm it is not on the path in CI. Tests can only import plain TypeScript (no enums, no JSX); test `.tsx` source by reading it as text.

Tests use the real catalog and source files only (`lib/catalog.ts`, `lib/api.ts`, `lib/seo.ts`, `lib/utils.ts`, `components/FlowlyApp.tsx`). Do not add invented data.
