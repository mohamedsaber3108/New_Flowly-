/* Canonical origin rules of the build (PR #47 round 1). Runs the real vite build into a temp folder per case.

   node e2e/seo-origin.mjs        (needs frontend/node_modules; TMPDIR for the output, default /tmp)

   Dev build (no FLOWLY_DEPLOY_BUILD): no origin or a non-public one -> builds, links are path-only, warning printed.
   Deploy build (FLOWLY_DEPLOY_BUILD=1, as deploy/build-frontend.sh runs it): no public origin -> the build fails with
   a clear message; localhost, 127.x, private-range, link-local, .local and ::1 origins are refused; a public https
   origin -> builds with absolute canonical links. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, '..', 'frontend');
const vite = path.join(frontend, 'node_modules', '.bin', 'vite');
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'flw-seo-origin-'));

// The build also reads backend/.env. If this checkout has a public origin there, the "no origin" deploy case cannot
// fail, so it is skipped (and said so) instead of giving a false failure.
const envText = (() => { try { return fs.readFileSync(path.resolve(frontend, '..', 'backend', '.env'), 'utf8'); } catch { return ''; } })();
const envHasOrigin = /^(PUBLIC_ORIGIN|FRONTEND_URL)=\S/m.test(envText);

let n = 0;
function build(extra) {
  const out = path.join(tmp, String(++n));
  const env = {...process.env, ...extra};
  delete env.PUBLIC_ORIGIN;
  if (!('SITE_ORIGIN' in extra)) delete env.SITE_ORIGIN;
  if (!('FLOWLY_DEPLOY_BUILD' in extra)) delete env.FLOWLY_DEPLOY_BUILD;
  const r = spawnSync(vite, ['build', '--config', 'portable/vite.config.ts', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'],
    {cwd: frontend, env, encoding: 'utf8'});
  const page = path.join(out, 'services', 'index.html');
  const html = fs.existsSync(page) ? fs.readFileSync(page, 'utf8') : '';
  return {code: r.status, log: (r.stdout || '') + (r.stderr || ''), canonical: /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1]};
}

const results = [];
function check(name, fn) {
  try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, e.message]); }
}
const ok = (c, msg) => { if (!c) throw new Error(msg); };

if (envHasOrigin) results.push(['SKIP', 'no-origin cases: backend/.env has PUBLIC_ORIGIN or FRONTEND_URL']);
else {
  const r = build({});
  check('dev build, no origin: builds, path-only, warns', () => {
    ok(r.code === 0, 'exit ' + r.code); ok(r.canonical === '/services', 'canonical ' + r.canonical); ok(/path-only/.test(r.log), 'no warning');
  });
  const d = build({FLOWLY_DEPLOY_BUILD: '1'});
  check('deploy build, no origin: fails with a clear message', () => {
    ok(d.code !== 0, 'exit 0'); ok(/deploy build without a public site origin/.test(d.log), 'message missing');
  });
}
const dev = build({SITE_ORIGIN: 'http://localhost:5173'});
check('dev build, SITE_ORIGIN=http://localhost:5173: refused, path-only', () => {
  ok(dev.code === 0, 'exit ' + dev.code); ok(/refused non-public origin\(s\): http:\/\/localhost:5173/.test(dev.log), 'no refusal');
  ok(dev.canonical === '/services', 'canonical ' + dev.canonical);
});
for (const bad of ['http://localhost:3000', 'http://127.0.0.1:8000', 'http://10.0.0.5', 'http://172.20.1.1', 'http://192.168.1.10',
  'http://169.254.169.254', 'http://flowly.local', 'http://[::1]:8000', 'http://devbox']) {
  if (envHasOrigin) break;
  const r = build({FLOWLY_DEPLOY_BUILD: '1', SITE_ORIGIN: bad});
  check(`deploy build, SITE_ORIGIN=${bad}: refused, build fails`, () => {
    ok(r.code !== 0, 'exit 0'); ok(/refused non-public origin/.test(r.log), 'no refusal'); ok(/deploy build without a public site origin/.test(r.log), 'message missing');
  });
}
const good = build({FLOWLY_DEPLOY_BUILD: '1', SITE_ORIGIN: 'https://flowly.example.test/'});
check('deploy build, public SITE_ORIGIN: builds with absolute canonical links', () => {
  ok(good.code === 0, 'exit ' + good.code + ' ' + good.log.slice(0, 300)); ok(good.canonical === 'https://flowly.example.test/services', 'canonical ' + good.canonical);
});

fs.rmSync(tmp, {recursive: true, force: true});
const failed = results.filter(r => r[0] === 'FAIL');
for (const r of results.filter(r => r[0] !== 'PASS')) console.log(r.join('  '));
console.log(`seo-origin: ${results.filter(r => r[0] === 'PASS').length}/${results.filter(r => r[0] !== 'SKIP').length} passed`);
process.exit(failed.length ? 1 : 0);
