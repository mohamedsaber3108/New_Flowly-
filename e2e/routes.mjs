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
   so that entrance animations (opacity) do not give false contrast results. */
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
// {rule: axe rule id, page: RegExp on the path, node: RegExp on the node (target + axe message, optional), reason}
// A violation is allowed only when EVERY failing node of it matches; one other node still fails the page.
const BRAND = 'brand orange #ed541d (--accent) as text or background: changing it is a brand decision for the owner (listed in .usam-ops/plan/ci/flw-tst-01.txt)';
const ALLOW = [
  {rule: 'color-contrast', page: /.*/, node: /(foreground|background) color: #ed541d/, reason: BRAND},
  {rule: 'color-contrast', page: /.*/, node: /^\.ia\d|insight-art|\.ia\d > /, reason: 'text inside the article card illustrations (brand art palette); owner decision, listed'},
];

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
const PUBLIC = [...FIXED, ...DYNAMIC].filter(p => p.includes(only));
const ADMINS = ADMIN.filter(p => p.includes(only));

// ---- checks -------------------------------------------------------------------------------------------------------
const results = [], findings = [], allowed = [];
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
  for (const v of out) {
    const rules = ALLOW.filter(a => a.rule === v.rule && a.page.test(route));
    const left = v.detail.filter(d => !rules.some(a => !a.node || a.node.test(d)));
    if (rules.length && !left.length) allowed.push({...v, route, reason: rules.map(a => a.reason).join(' / ')});
    else bad.push({...v, route, detail: left.length ? left : v.detail, count: left.length || v.count, nodes: (left.length ? left : v.detail).slice(0, 3)});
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
  for (const route of PUBLIC) await run(route, false);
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

for (const lang of ['en', 'ar']) for (const vp of VIEWPORTS) await combo(lang, vp);
await browser.close();
server.close();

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
