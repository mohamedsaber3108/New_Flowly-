/* Route smoke and accessibility on every page (FLW-TST-01 / FLW-TST-03, matrix TST-06, TST-08). Offline.

   cd frontend && pnpm exec vite build --config portable/vite.config.ts && cd .. && node e2e/routes.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST, AXE (path to axe.min.js),
   ROUTES_FILTER (a substring: only routes that contain it), NO_AXE=1 (smoke only).
   Every public route (the fixed ones from FlowlyApp.tsx plus every service, industry and article link found on the
   index pages, so a new catalogue entry is covered without editing this file) and every /admin section (signed in as
   the owner against a small fake of the staff API, like e2e/admin.mjs) is opened in English and Arabic at 390 px and
   1280 px. Each page must show a real element (its h1 inside the main landmark, plus the site header and footer or the
   admin sidebar), not just answer 200. Arabic pages must have dir="rtl" on <html> before the body is parsed (the first
   HTML, set by /lang-boot.js), not only after the app has run. axe-core (MPL-2.0) then runs on the page: 0 critical
   and 0 serious violations, except the ALLOW list below (rule id, page, reason). Reduced motion is on for the axe pass
   so that entrance animations (opacity) do not give false contrast results.
   Round 1 (PR #43 review): the ALLOW entries are pinned to page, element and colour and fail when stale; an Arabic
   load may never show a left-to-right frame and its h1 must hold Arabic; no route may render the not-found heading;
   the linked services, industries and articles must equal lib/catalog.ts; and axe also runs on open states at 1280 px
   (assistant open, solutions menu open, each of the 5 wizard steps, booking date picker open), English and Arabic. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium} = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.env.DIST || path.join(here, '..', 'frontend', 'ec2-dist', 'public'));
const axePath = path.resolve(process.env.AXE || path.join(here, '..', 'frontend', 'node_modules', 'axe-core', 'axe.min.js'));
const executablePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/home/ec2-user/.cache/ms-playwright/chromium-1194/chrome-linux/chrome'].filter(Boolean).find(fs.existsSync);
assert(executablePath, 'No Chrome/Chromium found; set CHROME_PATH');
assert(fs.existsSync(path.join(dist, 'index.html')), 'Build first: ' + dist);
const withAxe = process.env.NO_AXE !== '1';
if (withAxe) assert(fs.existsSync(axePath), 'axe-core not found at ' + axePath + ' (pnpm install in frontend/)');
const only = process.env.ROUTES_FILTER || '';

// Findings that are known and accepted, each with a reason. Keep this short; fix instead when the fix is small.
// Each entry is pinned: one rule, the pages it was seen on, the exact element (axe target, nth-child ignored) and the
// exact colour pair. A node is allowed only if one entry matches it; a violation passes only if ALL its nodes are
// allowed. Every entry must match at least once in a full run, or the run FAILS (a stale entry would hide new
// problems later). Seen list: .usam-ops/plan/ci/flw-tst-01.txt and flw-tst-01-r1.txt.
const BRAND = 'brand orange #ed541d (--accent) on peach #f5e4d7, or light text on orange: a brand decision for the owner';
const ORANGE_ON_PEACH = 'foreground color: #ed541d, background color: #f5e4d7';
const CTA_PAGES = /^\/(services|solutions|industries|government|about|approach|engagement|pricing|insights|accessibility|responsible-ai|procurement|support)?$|^\/(services|industries|insights)\/[\w-]+$/;
const HERO_EM_PAGES = /^\/(accessibility|responsible-ai|procurement|support)$|^\/(services|industries|insights)\/[\w-]+$/;
const INDEX_PAGES = /^\/(services|solutions|industries|government|about|approach|engagement|pricing|insights)$/;
const pin = (selector, colours) => new RegExp('^' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' :: .*' + colours.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const ALLOW = [
  {id: 'cta-mark', rule: 'color-contrast', page: CTA_PAGES, node: pin('.cta-mark > span', ORANGE_ON_PEACH), reason: BRAND + ' ("make it flow." in the closing section)'},
  {id: 'hero-em', rule: 'color-contrast', page: HERO_EM_PAGES, node: pin('em', ORANGE_ON_PEACH), reason: BRAND + ' (accent word in the page headline)'},
  {id: 'section-em', rule: 'color-contrast', page: INDEX_PAGES, node: pin('h2 > em', ORANGE_ON_PEACH), reason: BRAND + ' (accent word in a section heading)'},
  {id: 'home-cta-em', rule: 'color-contrast', page: /^\/$/, node: pin('.cta-inner > div > h2 > em', ORANGE_ON_PEACH), reason: BRAND + ' (home closing heading)'},
  {id: 'home-brackets', rule: 'color-contrast', page: /^\/$/, node: pin('.brackets', ORANGE_ON_PEACH), reason: BRAND + ' (article card art)'},
  {id: 'home-ia1-small', rule: 'color-contrast', page: /^\/$/, node: pin('.ia1 > small', ORANGE_ON_PEACH), reason: BRAND + ' (article card art)'},
  {id: 'home-sl0', rule: 'color-contrast', page: /^\/$/, node: pin('.sl0', 'foreground color: #ffffff, background color: #ed541d'), reason: BRAND + ' (first stack layer, white on orange)'},
  {id: 'home-sl0-span', rule: 'color-contrast', page: /^\/$/, node: pin('.sl0 > span', 'foreground color: #ffe4ce, background color: #ed541d'), reason: BRAND + ' (first stack layer number)'},
  {id: 'home-ia0-span', rule: 'color-contrast', page: /^\/$/, node: pin('.ia0 > span', 'foreground color: #6f7e61, background color: #e9ede4'), reason: 'sage label in the first article illustration (brand art palette); owner decision'},
];
const allowHits = new Map(ALLOW.map(a => [a.id, 0]));

// ---- fake staff API (same shapes as e2e/admin.mjs) ------------------------------------------------------------------
const LEADS = Array.from({length: 5}, (_, i) => ({reference: `FLW-20261104-0000000${i + 1}`, name: `Person ${i + 1}`, organization: `Org ${i + 1}`,
  email: `p${i + 1}@example.test`, status: 'in_review', created_at: '2026-11-0' + (i + 1) + 'T09:00:00Z', quote_status: 'none', source: 'direct', next_follow_up: null, first_reply_at: null}));
const ok = data => ({status: 200, body: {success: true, data, message: '', errors: null}});
const section = extra => ({error: false, definition: 'Definition text.', period: 'all time', as_of: new Date().toISOString(), ...extra});
function api(url) {
  const p = url.pathname;
  if (p === '/api/v1/admin/kpis/') return ok({error: false, requests_per_stage: section({total: 5, stages: [{value: 'in_review', label: 'In review', count: 5}], quote_stages: []}),
    time_to_first_reply: section({median_hours: null, replied: 0, waiting: 5}), win_rate_by_source: section({sources: [{source: 'direct', total: 5, won: 0, lost: 0, rate: null}]}), stale: section({count: 1, days: 7})});
  if (p === '/api/v1/admin/leads/') return ok({count: LEADS.length, page: 1, total_pages: 1, results: LEADS});
  if (p === '/api/v1/admin/team/') return ok({count: 1, page: 1, total_pages: 1, results: [{uuid: 'u1', email: 'owner@example.test', full_name: 'Owner', role: 'owner', status: 'active', is_active: true, last_login: null, mfa_enabled: true}]});
  if (p === '/api/v1/admin/audit/') return ok({count: 1, page: 1, total_pages: 1, results: [{id: 1, time: new Date().toISOString(), actor_label: 'owner@example.test', actor_role: 'owner', action: 'auth.login', action_label: 'Signed in / تسجيل دخول', target_type: 'user', target_id: 'u1', result: 'success', reason: ''}]});
  if (p === '/api/v1/admin/security/') return ok({error: false, rules: section({require_staff_mfa: true, shared_admin_token_allowed: false, lockout_attempts: 5, lockout_seconds: 900}), mfa: section({team_total: 1, enrolled: 1, not_enrolled: 0}), last_24_hours: section({failed_sign_ins: 0, sign_in_locks: 0, access_denied: 0, mfa_resets: 0})});
  if (p === '/api/v1/admin/settings/') return ok({error: false, settings: section({assistant_enabled: true, intake_enabled: true, booking_weekdays: [0, 1, 2, 3, 6], slot_times: ['10:00', '11:00'], booking_horizon_days: 90, blocked_days: [], mail: 'console', updated_at: null, updated_by: null})});
  if (p === '/api/v1/admin/engines/') return ok({error: false, generated_at: new Date().toISOString(), engines: [{name: 'intake', description: 'Request intake', version: '1', enabled: true, health: {last_ok_at: new Date().toISOString(), last_error: null}, subscribed_events: []}]});
  if (p === '/api/v1/admin/stats/') return ok({total: 5});
  if (p === '/api/admin/requests') return {status: 200, body: {requests: LEADS.map(r => ({...r, details: '{}', kind: 'discovery', audience: 'business', internal_note: '', date: null, time: null}))}};
  return null;
}
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json', '.webp': 'image/webp', '.ico': 'image/x-icon'};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const cookie = /sid=(\w+)/.exec(req.headers.cookie || '')?.[1] || '';
  const send = (status, body, headers = {}) => { res.writeHead(status, {'Content-Type': 'application/json', 'X-Request-ID': 'req-' + Math.random().toString(16).slice(2, 10), ...headers}); res.end(JSON.stringify(body)); };
  if (url.pathname === '/api/health') return send(200, {sharedAdminToken: false});
  // public booking data for the date-picker state (shapes as Intake.tsx reads them); the calendar call is left to
  // fail so the app uses its built-in default calendar
  if (url.pathname === '/api/availability' && url.searchParams.get('date')) return send(200, {busy: ['11:00'],
    slots: [{time: '10:00', available: true}, {time: '11:00', available: false}, {time: '12:00', available: true}], closed: false});
  if (url.pathname === '/api/v1/auth/login/') {
    let raw = ''; for await (const c of req) raw += c; const b = JSON.parse(raw || '{}');
    if (b.email !== 'owner@example.test' || b.password !== 'pw-ok-123') return send(401, {success: false, data: null, message: 'Invalid email or password.', errors: {code: 'invalid_credentials'}});
    return send(200, {success: true, data: {session_seconds: 1800, user: {email: b.email, role: 'owner'}}, message: '', errors: null}, {'Set-Cookie': 'sid=owner; Path=/'});
  }
  if (url.pathname === '/api/v1/auth/token/refresh/') return cookie ? send(200, {success: true, data: {session_seconds: 1800}}) : send(401, {success: false, message: 'No session.', errors: {code: 'session_expired'}});
  if (url.pathname === '/api/v1/users/me/') return cookie ? send(200, {success: true, data: {email: 'owner@example.test', role: 'owner'}}) : send(401, {success: false, message: 'Sign in.', errors: null});
  if (url.pathname.startsWith('/api/')) {
    if (!cookie) return send(401, {success: false, message: 'Sign in.', errors: null});
    const r = api(url);
    return r ? send(r.status, r.body) : send(404, {success: false, message: 'Not found.', errors: null});
  }
  const file = path.join(dist, path.normalize(url.pathname));
  const target = file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(dist, 'index.html');
  res.writeHead(200, {'Content-Type': mime[path.extname(target)] || 'application/octet-stream'}); fs.createReadStream(target).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});

// ---- routes -------------------------------------------------------------------------------------------------------
// The fixed routes of FlowlyApp.tsx (keep in step with its router). /team only redirects to /admin (covered there).
const FIXED = ['/', '/services', '/solutions', '/industries', '/government', '/about', '/approach', '/engagement', '/pricing',
  '/status', '/start', '/consultation', '/contact', '/insights', '/privacy', '/terms', '/security', '/accessibility',
  '/responsible-ai', '/procurement', '/support', '/admin/classic', '/no-such-page'];
const ADMIN = ['/admin', '/admin/leads', '/admin/team', '/admin/audit', '/admin/security', '/admin/settings', '/admin/engines', '/admin/ai'];
async function discover() {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  const found = new Set();
  for (const [index, prefix] of [['/services', '/services/'], ['/industries', '/industries/'], ['/insights', '/insights/']]) {
    await page.goto(BASE + index, {waitUntil: 'networkidle'});
    await page.waitForSelector('main#main h1');
    for (const href of await page.locator(`a[href^="${prefix}"]`).evaluateAll(as => as.map(a => a.getAttribute('href').split(/[?#]/)[0]))) found.add(href);
  }
  await ctx.close();
  return [...found].sort();
}
const DYNAMIC = await discover();
assert(DYNAMIC.some(p => p.startsWith('/services/')) && DYNAMIC.some(p => p.startsWith('/industries/')) && DYNAMIC.some(p => p.startsWith('/insights/')), 'found detail pages: ' + DYNAMIC);

// The counts come from the catalogue itself (frontend/lib/catalog.ts), so a page that stops linking a service,
// industry or article fails here instead of quietly testing fewer routes.
const catalogText = fs.readFileSync(path.join(here, '..', 'frontend', 'lib', 'catalog.ts'), 'utf8');
const block = name => { const s = catalogText.indexOf(name); assert(s >= 0, 'catalog block ' + name); return catalogText.slice(s, catalogText.indexOf('\n];', s)); };
const CAT_SERVICES = [...block('const rows').matchAll(/^\['([\w-]+)'/gm)].map(m => m[1]);
const CAT_INDUSTRIES = [...block('export const industries').matchAll(/^\{slug:'([\w-]+)'/gm)].map(m => m[1]);
const CAT_INSIGHTS = [...block('export const insights').matchAll(/^\{slug:'([\w-]+)'/gm)].map(m => m[1]);
assert.equal(CAT_SERVICES.length, 45, 'the catalogue holds 45 services');
assert(CAT_INDUSTRIES.length >= 13 && CAT_INSIGHTS.length >= 3, 'catalogue industries and insights');
const only_ = prefix => DYNAMIC.filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length)).sort();
assert.deepEqual(only_('/services/'), [...CAT_SERVICES].sort(), 'every catalogue service is linked from /services');
// "government" has its own page (/government) instead of /industries/government
assert.deepEqual(only_('/industries/'), CAT_INDUSTRIES.filter(s => s !== 'government').sort(), 'every industry is linked from /industries');
assert.deepEqual(only_('/insights/'), [...CAT_INSIGHTS].sort(), 'every article is linked from /insights');
// Trust and policy pages: each must render its own page (checked below against the not-found page's heading).
const TRUST = ['/privacy', '/terms', '/security', '/accessibility', '/responsible-ai', '/procurement', '/support'];
for (const p of TRUST) assert(FIXED.includes(p), 'trust page in the route list: ' + p);
console.log(`catalogue: ${CAT_SERVICES.length} services, ${CAT_INDUSTRIES.length} industries (${CAT_INDUSTRIES.length - 1} with an /industries page), ${CAT_INSIGHTS.length} articles, ${TRUST.length} trust pages`);
const PUBLIC = [...FIXED, ...DYNAMIC].filter(p => p.includes(only));
const ADMINS = ADMIN.filter(p => p.includes(only));

// ---- checks -------------------------------------------------------------------------------------------------------
const results = [], findings = [], allowed = [];
const notFoundH1 = {};
const VIEWPORTS = [['390', {width: 390, height: 844}], ['1280', {width: 1280, height: 900}]];
async function runAxe(page, route) {
  await page.addScriptTag({path: axePath});
  const out = await page.evaluate(async () => {
    const r = await window.axe.run(document, {resultTypes: ['violations']});
    return r.violations.filter(v => v.impact === 'critical' || v.impact === 'serious')
      .map(v => ({rule: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map(n => n.target.join(' ')), count: v.nodes.length,
        detail: v.nodes.map(n => n.target.join(' ') + ' :: ' + (n.any[0]?.message || n.failureSummary || '').replace(/\s+/g, ' ').slice(0, 220))}));
  });
  if (process.env.AXE_DETAIL) for (const v of out) for (const d of v.detail) console.log(`     [${v.rule}] ${route} ${d}`);
  const bad = [];
  const page_ = route.split(' ')[0]; // "/start (wizard step 2)" -> "/start"
  for (const v of out) {
    const rules = ALLOW.filter(a => a.rule === v.rule && a.page.test(page_));
    const matchOf = d => rules.find(a => a.node.test(d.replace(/:nth-child\(\d+\)/g, '')));
    const left = v.detail.filter(d => !matchOf(d));
    if (!left.length) {
      for (const d of v.detail) { const a = matchOf(d); allowHits.set(a.id, allowHits.get(a.id) + 1); }
      allowed.push({...v, route, reason: [...new Set(v.detail.map(d => matchOf(d).reason))].join(' / ')});
    } else bad.push({...v, route, detail: left, count: left.length, nodes: left.slice(0, 3)});
  }
  return bad;
}
async function check(page, route, lang, admin) {
  const first = await page.evaluate(() => window.__firstHtml);
  if (lang === 'ar') assert.equal(first?.dir, 'rtl', 'dir="rtl" in the first HTML (before the body): ' + JSON.stringify(first));
  else assert.notEqual(first?.dir, 'rtl', 'English starts left to right');
  if (admin) {
    await page.waitForSelector('#adm-main h1', {timeout: 8000});
    await page.waitForSelector('.adm-side nav a');
    await page.waitForFunction(() => !document.querySelector('#adm-main .adm-skel'), null, {timeout: 8000});
  } else {
    await page.waitForSelector('main#main h1', {timeout: 8000});
    assert.equal(await page.locator('header.site-header nav[aria-label]').count() >= 1, true, 'site header with a named nav');
    assert.equal(await page.locator('footer').count() >= 1, true, 'footer');
  }
  const h1 = (await page.locator(admin ? '#adm-main h1' : 'main#main h1').first().innerText()).trim();
  assert(h1.length > 1, 'the page heading has text');
  assert.equal(await page.locator('html').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
  if (lang === 'ar') {
    assert(/[\u0600-\u06FF]/.test(h1), 'Arabic text in the h1 on an Arabic page: ' + JSON.stringify(h1));
    if (!admin) {
      const dirs = await page.evaluate(() => window.__dirLog);
      assert(!dirs.includes('ltr'), 'no left-to-right frame on an Arabic load: ' + JSON.stringify(dirs));
    }
  }
  // A lost route falls through to the not-found page, which also has an h1: no real route may show that heading.
  if (!admin && route !== '/no-such-page' && notFoundH1[lang]) assert.notEqual(h1, notFoundH1[lang], 'renders its own page, not the not-found page');
  return h1;
}
async function combo(lang, [vpName, viewport]) {
  const ctx = await browser.newContext({viewport, reducedMotion: 'reduce'});
  await ctx.addInitScript(l => {
    try { localStorage.setItem('flowly-language', l); } catch {}
    // What <html> says at the moment the body starts: only head scripts (the first HTML) can have set it by then.
    window.__firstHtml = null;
    const take = () => { if (!window.__firstHtml && document.body) window.__firstHtml = {dir: document.documentElement.getAttribute('dir'), lang: document.documentElement.getAttribute('lang')}; };
    // the init script can run before <html> exists, so watch the document itself
    const watch = new MutationObserver(() => { take(); if (window.__firstHtml) watch.disconnect(); });
    watch.observe(document, {childList: true, subtree: true});
    // Every value <html dir> takes while the page loads and renders: an Arabic page must never pass through "ltr"
    // (an English first frame), not even for one render.
    window.__dirLog = [];
    const log = () => { const d = document.documentElement && document.documentElement.getAttribute('dir'); if (d && window.__dirLog[window.__dirLog.length - 1] !== d) window.__dirLog.push(d); };
    const dirWatch = new MutationObserver(log);
    const hook = () => { if (document.documentElement) { log(); dirWatch.observe(document.documentElement, {attributes: true, attributeFilter: ['dir']}); } else requestAnimationFrame(hook); };
    hook();
  }, lang);
  const page = await ctx.newPage();
  const problems = []; page.on('pageerror', e => problems.push(e.message));
  const tag = `${lang === 'ar' ? 'Arabic' : 'English'} ${vpName}px`;
  const run = async (route, admin) => {
    problems.length = 0;
    const label = `${route} [${tag}]`;
    try {
      await page.goto(BASE + route, {waitUntil: 'networkidle'});
      const h1 = await check(page, route, lang, admin);
      const bad = withAxe ? await runAxe(page, route) : [];
      assert.deepEqual(problems, [], 'page errors: ' + problems.join(' / ').slice(0, 300));
      if (bad.length) { findings.push(...bad.map(b => ({...b, lang, vp: vpName}))); throw new Error('axe: ' + bad.map(b => `${b.rule} (${b.impact}, ${b.count}) ${b.nodes[0]}`).join('; ')); }
      results.push([label, true]); console.log(`PASS ${label} h1="${h1.slice(0, 40)}"`);
    } catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n').slice(0, 3).join(' | ').slice(0, 400)); }
  };
  if (!notFoundH1[lang]) {
    await page.goto(BASE + '/no-such-page', {waitUntil: 'networkidle'});
    notFoundH1[lang] = (await page.locator('main#main h1').first().innerText()).trim();
  }
  for (const route of PUBLIC) await run(route, false);
  if (vpName === '1280' && !only) await states(page, lang, tag, problems);
  if (ADMINS.length) {
    // the sign-in screen is a page too
    problems.length = 0;
    try {
      await page.goto(BASE + '/admin', {waitUntil: 'networkidle'});
      await page.waitForSelector('input[type="email"]');
      const first = await page.evaluate(() => window.__firstHtml);
      if (lang === 'ar') assert.equal(first?.dir, 'rtl', 'dir="rtl" in the first HTML: ' + JSON.stringify(first));
      assert(await page.locator('main h1, main h2').count() >= 1, 'sign-in heading in a main landmark');
      const bad = withAxe ? await runAxe(page, '/admin (sign-in)') : [];
      if (bad.length) { findings.push(...bad.map(b => ({...b, lang, vp: vpName}))); throw new Error('axe: ' + bad.map(b => `${b.rule} (${b.impact}) ${b.nodes[0]}`).join('; ')); }
      results.push([`/admin sign-in [${tag}]`, true]); console.log(`PASS /admin sign-in [${tag}]`);
    } catch (e) { results.push([`/admin sign-in [${tag}]`, false]); console.log(`FAIL /admin sign-in [${tag}]\n     ` + String(e.message).split('\n')[0]); }
    await page.locator('input[type="email"]').fill('owner@example.test');
    await page.locator('input[type="password"]').fill('pw-ok-123');
    await page.locator('form button.adm-btn.primary').click();
    await page.waitForSelector('.adm-side');
    for (const route of ADMINS) await run(route, true);
  }
  await ctx.close();
}

// ---- open states: axe on what only shows after a click (1280 px, English and Arabic) --------------------------------
async function states(page, lang, tag, problems) {
  const step = async (label, route, act) => {
    problems.length = 0;
    const name = `${route} (${label}) [${tag}]`;
    try {
      await act();
      assert.equal(await page.locator('html').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
      const bad = withAxe ? await runAxe(page, `${route} (${label})`) : [];
      assert.deepEqual(problems, [], 'page errors: ' + problems.join(' / ').slice(0, 300));
      if (bad.length) { findings.push(...bad.map(b => ({...b, lang, vp: '1280'}))); throw new Error('axe: ' + bad.map(b => `${b.rule} (${b.impact}, ${b.count}) ${b.nodes[0]}`).join('; ')); }
      results.push([name, true]); console.log('PASS ' + name);
    } catch (e) { results.push([name, false]); console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 3).join(' | ').slice(0, 400)); }
  };
  const open = async route => { await page.goto(BASE + route, {waitUntil: 'networkidle'}); await page.waitForSelector('main#main h1'); };
  await step('assistant open', '/', async () => {
    await open('/');
    await page.locator('button:has(.chat-trigger-dot)').click();
    await page.waitForSelector('.assistant-panel');
    await page.locator('.assistant-panel textarea, .assistant-panel input').first().waitFor();
  });
  await step('solutions menu open', '/', async () => {
    await open('/');
    await page.locator('header.site-header nav button.nav-item[aria-expanded]').click();
    await page.waitForSelector('.mega-menu');
    assert.equal(await page.locator('header.site-header nav button.nav-item[aria-expanded]').getAttribute('aria-expanded'), 'true');
  });
  await open('/start');
  const counter = async () => Number((await page.locator('.wizard-counter').innerText()).match(/0(\d) \/ 05/)[1]) - 1;
  for (let s = 0; s <= 4; s++) {
    await step(`wizard step ${s + 1} of 5`, '/start', async () => {
      if (s > 0) {
        if (s === 2) await page.locator('.goal-choice').first().click();
        if (s === 3) await page.locator('textarea[name="requirements"]').fill('We track orders in spreadsheets and prepare reports by hand.');
        await page.locator('.wizard-controls button.button.primary').click();
      }
      await page.waitForFunction(n => (document.querySelector('.wizard-counter')?.textContent || '').includes('0' + n + ' / 05'), s + 1, {timeout: 5000});
      assert.equal(await counter(), s);
    });
  }
  await step('booking date picker open', '/consultation', async () => {
    await open('/consultation');
    await page.waitForSelector('.booking-picker .calendar-grid');
    await page.locator('.calendar-grid button:not([disabled])').first().click();
    await page.waitForSelector('.time-slots button');
  });
}

for (const lang of ['en', 'ar']) for (const vp of VIEWPORTS) await combo(lang, vp);
await browser.close();
server.close();

// A pinned allow entry that matched nothing in a full run is stale: fail, so it is removed or narrowed on purpose.
if (withAxe && !only) for (const [id, n] of allowHits) {
  const ok_ = n > 0;
  results.push([`ALLOW entry "${id}" still matches something`, ok_]);
  console.log(`${ok_ ? 'PASS' : 'FAIL'} ALLOW entry "${id}" matched ${n} node(s)${ok_ ? '' : ': stale, remove or fix it'}`);
}
const passed = results.filter(r => r[1]).length;
if (allowed.length) {
  const pages = new Set(allowed.map(a => a.route));
  const kinds = new Map();
  for (const a of allowed) for (const d of a.detail) {
    const m = /^(.*?) :: .*?foreground color: (#\w+), background color: (#\w+)/.exec(d);
    const key = m ? `${m[1].replace(/:nth-child\(\d+\)|\[[^\]]*\]/g, '').replace(/\s+/g, ' ')} ${m[2]} on ${m[3]}` : d.slice(0, 120);
    kinds.set(key, (kinds.get(key) || 0) + 1);
  }
  console.log(`\nAllowed by the ALLOW list on ${pages.size} pages (${allowed.length} page checks); distinct elements:`);
  for (const [k, n] of [...kinds].sort((a, b) => b[1] - a[1])) console.log(`  ${n}x  ${k}`);
}
if (findings.length) {
  const byRule = {};
  for (const f of findings) (byRule[f.rule + ' (' + f.impact + ')'] ||= new Set()).add(f.route);
  console.log('\naxe findings by rule:');
  for (const [rule, routes] of Object.entries(byRule)) console.log(`  ${rule}: ${[...routes].join(', ')}`);
  // one line per distinct problem (selector shape and message), so the list stays readable
  const distinct = new Map();
  for (const f of findings) for (const d of f.detail) { const key = f.rule + ' ' + d.replace(/:nth-child\(\d+\)/g, '').replace(/\d+(\.\d+)?pt \(\d+(\.\d+)?px\)/, 'Npx'); if (!distinct.has(key)) distinct.set(key, f.route); }
  console.log('\ndistinct problems (first page seen):');
  for (const [k, r] of distinct) console.log(`  ${r}  ${k.slice(0, 260)}`);
}
console.log(`\n${passed}/${results.length} route checks passed (${PUBLIC.length} public routes, ${ADMINS.length} admin sections, sign-in; English and Arabic; 390 and 1280 px${withAxe ? '; axe' : ''})`);
process.exit(passed === results.length ? 0 : 1);
