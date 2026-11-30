/* SEO first-HTML check (FLW-NEW-03, matrix NEW-10). Offline: serves the built site itself, like nginx does.

   cd frontend && pnpm exec vite build --config portable/vite.config.ts   (writes frontend/ec2-dist/public)
   node e2e/seo.mjs
   For absolute links build AND test with the same SITE_ORIGIN, e.g. SITE_ORIGIN=https://example.test for both.
   Optional: CHROME_PATH, PLAYWRIGHT_CORE, DIST (as in back.mjs), PYTHON (default python3; stdlib only).

   (1) Sitemap: the Django sitemap list (backend catalog.site_paths(), read straight from catalog.py) equals the
       pages the build prerendered (frontend lib/seo.ts sitePaths()), so both cover every catalog route.
   (2) First HTML of every listed page, fetched raw (no JavaScript): lang="en", its own title and description (unique
       across pages), canonical and og:url equal to the page address, JSON-LD that JSON.parse reads with a schema.org
       @type, an Organization on every page, a Service on every service page, and no offers / prices / ratings /
       reviews anywhere (the site sells by quote). The root (also the fallback for every other address) has the
       Organization and no canonical.
   (3) The server answers like nginx "try_files $uri $uri/ /index.html" and sends nginx's own Content-Security-Policy
       (read from deploy/nginx.conf), and the app still boots on a prerendered page in a browser, in English and in
       Arabic (language is a browser setting: the Arabic first HTML stays English, see the PR body). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const dist = path.resolve(process.env.DIST || path.join(repo, 'frontend', 'ec2-dist', 'public'));
const origin = (process.env.SITE_ORIGIN || '').replace(/\/$/, '');
const executablePath = process.env.CHROME_PATH || '/home/ec2-user/.cache/ms-playwright/chromium-1194/chrome-linux/chrome';
assert(fs.existsSync(path.join(dist, 'index.html')), 'Build first: ' + dist);
assert(fs.existsSync(executablePath), 'Chrome/Chromium not found at ' + executablePath + '; set CHROME_PATH');

const results = [];
function check(name, fn) {
  try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, e.message.split('\n')[0]]); }
}

// --- (1) sitemap -----------------------------------------------------------------------------------------------
const leads = path.join(repo, 'backend', 'apps', 'leads');
const djangoPaths = JSON.parse(execFileSync(process.env.PYTHON || 'python3',
  ['-c', 'import json,sys; sys.path.insert(0, sys.argv[1]); import catalog; print(json.dumps(catalog.site_paths()))', leads],
  {encoding: 'utf8'}));
const prerendered = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    if (!e.isDirectory()) continue;
    const sub = path.join(dir, e.name);
    if (fs.existsSync(path.join(sub, 'index.html'))) prerendered.push('/' + path.relative(dist, sub).split(path.sep).join('/'));
    walk(sub);
  }
})(dist);
const catalog = JSON.parse(fs.readFileSync(path.join(leads, 'data', 'catalog.json'), 'utf8'));
check('sitemap: Django site_paths() covers every catalog route', () => {
  const want = [...catalog.services.map(s => '/services/' + s.id), ...catalog.industries.map(s => '/industries/' + s),
    ...catalog.insights.map(s => '/insights/' + s)];
  const missing = want.filter(p => !djangoPaths.includes(p));
  assert.deepEqual(missing, [], 'missing: ' + missing.join(' '));
  assert.equal(new Set(djangoPaths).size, djangoPaths.length, 'duplicate paths');
});
check('sitemap: the Django sitemap view uses site_paths()', () => {
  const views = fs.readFileSync(path.join(leads, 'legacy_views.py'), 'utf8');
  assert.match(views, /def sitemap_xml[\s\S]*?catalog\.site_paths\(\)/);
});
check(`sitemap: frontend sitePaths() (${prerendered.length} prerendered) equals Django site_paths() (${djangoPaths.length - 1} + /)`, () => {
  const a = djangoPaths.filter(p => p !== '/').sort(), b = [...prerendered].sort();
  assert.deepEqual(b.filter(p => !a.includes(p)), [], 'prerendered but not in the Django sitemap');
  assert.deepEqual(a.filter(p => !b.includes(p)), [], 'in the Django sitemap but not prerendered');
});

// --- server like nginx ---------------------------------------------------------------------------------------------
const nginx = fs.readFileSync(path.join(repo, 'deploy', 'nginx.conf'), 'utf8');
const siteBlock = nginx.slice(nginx.lastIndexOf('location / {'));
const csp = /add_header Content-Security-Policy "([^"]+)"/.exec(siteBlock)?.[1];
assert(csp && /try_files \$uri \$uri\/ \/index\.html;/.test(siteBlock), 'deploy/nginx.conf location / changed; update this test');
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json'};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) { res.writeHead(404, {'Content-Type': 'application/json'}); return res.end('{"error":"offline"}'); }
  const file = path.join(dist, path.normalize(decodeURIComponent(url.pathname)));
  const inside = file === dist || file.startsWith(dist + path.sep);
  // try_files $uri $uri/ /index.html  (nginx "index index.html" serves <dir>/index.html for $uri/)
  let target = path.join(dist, 'index.html');
  if (inside && fs.existsSync(file) && fs.statSync(file).isFile()) target = file;
  else if (inside && fs.existsSync(path.join(file, 'index.html'))) target = path.join(file, 'index.html');
  res.writeHead(200, {'Content-Type': mime[path.extname(target)] || 'application/octet-stream', 'Content-Security-Policy': csp});
  fs.createReadStream(target).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// --- (2) first HTML -------------------------------------------------------------------------------------------
const attr = (html, re) => re.exec(html)?.[1]?.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const BANNED = ['offers', 'price', 'priceRange', 'aggregateRating', 'review', 'reviewRating', 'ratingValue'];
function bannedKeys(v, found = []) {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (BANNED.includes(k)) found.push(k); bannedKeys(x, found); }
  return found;
}
async function first(p) {
  const r = await fetch(BASE + p);
  assert.equal(r.status, 200, p + ' status');
  const html = await r.text();
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
  return {html, ld, title: attr(html, /<title>([^<]*)<\/title>/), description: attr(html, /<meta name="description" content="([^"]*)"/),
    canonical: attr(html, /<link rel="canonical" href="([^"]*)"/), ogUrl: attr(html, /<meta property="og:url" content="([^"]*)"/),
    ogTitle: attr(html, /<meta property="og:title" content="([^"]*)"/), lang: attr(html, /<html lang="([^"]*)"/)};
}
const pages = {};
for (const p of djangoPaths) pages[p] = await first(p);
for (const [p, m] of Object.entries(pages)) {
  check(`first HTML ${p}`, () => {
    assert.equal(m.lang, 'en', 'lang');
    assert(m.title && m.title.length > 5, 'title');
    assert(m.description && m.description.length > 20, 'description');
    assert.equal(m.ogTitle, m.title, 'og:title');
    assert(m.ld.length >= 1, 'JSON-LD');
    for (const b of m.ld) { assert.equal(b['@context'], 'https://schema.org'); assert.match(String(b['@type']), /^[A-Z][A-Za-z]+$/); }
    assert.deepEqual(bannedKeys(m.ld), [], 'no offers, prices, ratings or reviews');
    const org = m.ld.find(b => b['@type'] === 'Organization');
    assert(org && org.name === 'Flowly' && org.url === origin + '/', 'Organization');
    assert.equal(org.logo, origin + '/favicon.svg', "Organization logo is Flowly's own symbol");
    assert.doesNotMatch(JSON.stringify(m.ld), /usam/i, 'no USAM logo in the Flowly Organization');
    if (p === '/') {
      assert.equal(m.canonical, undefined, 'the root is also the fallback page: no canonical');
      assert.equal(m.ld.length, 1, 'root: Organization only');
    } else {
      assert.equal(m.canonical, origin + p, 'canonical');
      assert.equal(m.ogUrl, origin + p, 'og:url');
    }
    const svc = m.ld.find(b => b['@type'] === 'Service');
    if (/^\/services\/[^/]+$/.test(p)) {
      const s = catalog.services.find(x => '/services/' + x.id === p);
      assert(svc, 'Service block');
      assert.equal(svc.url, origin + p, 'Service url');
      assert.equal(svc.name, s.name[0], 'Service name is the catalog name');
      assert.equal(m.description, s.desc[0], 'description is the catalog description');
      assert.equal(svc.provider?.['@id'], org['@id'], 'Service provider is the Organization');
    } else assert.equal(svc, undefined, 'Service only on service pages');
  });
}
check('titles and descriptions differ per page', () => {
  const list = Object.values(pages);
  const dup = (k) => list.map(m => m[k]).filter((v, i, a) => a.indexOf(v) !== i);
  assert.deepEqual(dup('title'), [], 'duplicate titles');
  assert.deepEqual(dup('description'), [], 'duplicate descriptions');
});
const unlisted = await first('/contact'), missing = await first('/services/no-such-service');
check('an unlisted address and a missing page get the root head (no canonical)', () => {
  for (const m of [unlisted, missing]) { assert.equal(m.canonical, undefined); assert.equal(m.title, pages['/'].title); }
});
const slash = await first('/services/');
check('trailing slash serves the same prerendered page (nginx $uri/)', () => assert.equal(slash.canonical, origin + '/services'));

// --- (3) the app boots on a prerendered page, under nginx's CSP --------------------------------------------------
const {chromium} = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});
const service = djangoPaths.find(p => p.startsWith('/services/'));
for (const lang of ['en', 'ar']) {
  for (const p of [service, '/industries', '/insights/' + catalog.insights[0]]) {
    const ctx = await browser.newContext();
    await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    try {
      await page.goto(BASE + p);
      await page.locator('main#main h1').first().waitFor({timeout: 5000});
      const dir = await page.evaluate(() => document.documentElement.dir || getComputedStyle(document.documentElement).direction);
      const h1 = await page.locator('main#main h1').first().innerText();
      check(`app boots on ${p} [${lang === 'ar' ? 'Arabic' : 'English'}]`, () => {
        assert.deepEqual(errors.filter(e => !/404|Failed to load resource/.test(e)), [], 'console / CSP errors');
        assert.equal(dir, lang === 'ar' ? 'rtl' : 'ltr', 'direction');
        if (lang === 'ar') assert.match(h1, /[\u0600-\u06FF]/, 'Arabic heading after the app runs');
        assert.equal(new URL(page.url()).pathname, p, 'no redirect');
      });
    } catch (e) {
      results.push(['FAIL', `app boots on ${p} [${lang}]`, e.message.split('\n')[0]]);
    }
    await ctx.close();
  }
}
await browser.close();
server.close();

const failed = results.filter(r => r[0] === 'FAIL');
for (const r of failed) console.log(r.join('  '));
console.log(`seo: ${results.length - failed.length}/${results.length} passed` + (origin ? ` (origin ${origin})` : ' (path-only links)'));
process.exit(failed.length ? 1 : 0);
