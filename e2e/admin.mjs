/* Web admin journey (FLW-ADM-02 / matrix ADM-06, ADM-08, ADM-09). Offline: serves the built site and a small fake of the
   staff API (the real routes are in PR #27), so nothing here needs Django or a database.

   cd frontend && pnpm exec vite build --config portable/vite.config.ts && cd .. && node e2e/admin.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST.
   Each journey runs in English and Arabic: sign in, every section loads its state, Cmd/Ctrl-K by keyboard, Back between
   sections and filters, viewer sees fewer sections, RTL mirror, error state with request id, /team redirect, phone sheet (focus, inert), environment badge
   (PRODUCTION by default, STAGING with EXPECT_ENV=STAGING, visible at 360 px), settings error states, stale rows,
   reduced motion, and a card that recovers after a retry. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium} = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.env.DIST || path.join(here, '..', 'frontend', 'ec2-dist', 'public'));
const executablePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/home/ec2-user/.cache/ms-playwright/chromium-1194/chrome-linux/chrome'].filter(Boolean).find(fs.existsSync);
assert(executablePath, 'No Chrome/Chromium found; set CHROME_PATH');
assert(fs.existsSync(path.join(dist, 'index.html')), 'Build first: ' + dist);

// ---- fake staff API ------------------------------------------------------------------------------------------------
const USERS = {'owner@example.test': 'owner', 'staff@example.test': 'staff', 'viewer@example.test': 'viewer'};
const fail = new Set();
let lastLeads = '', lastAudit = '';
const STATUSES = ['pending_review', 'in_review', 'confirmed'];
const LEADS = Array.from({length: 25}, (_, i) => ({reference: `FLW-20261104-${(i + 1).toString(16).toUpperCase().padStart(8, '0')}`,
  name: `Person ${i + 1}`, organization: `Org ${i + 1}`, email: `p${i + 1}@example.test`, status: STATUSES[i % 3], created_at: new Date(Date.UTC(2026, 10, 1 + (i % 20), 9, 0)).toISOString(),
  quote_status: 'none', source: 'direct', next_follow_up: null, first_reply_at: null}));
const ACTIONS = ['request.status_change', 'auth.login', 'auth.login_failed', 'settings.change'];
const AUDIT = Array.from({length: 24}, (_, i) => ({id: i + 1, time: new Date(Date.UTC(2026, 10, 1 + i, 8, 0)).toISOString(), actor_label: i % 2 ? 'staff@example.test' : 'owner@example.test', actor_role: i % 2 ? 'staff' : 'owner',
  action: ACTIONS[i % 4], action_label: ['Request status changed / تغيير حالة الطلب', 'Signed in / تسجيل دخول', 'Sign-in failed / فشل الدخول', 'Settings changed / تغيير الإعدادات'][i % 4],
  target_type: i % 4 === 0 ? 'request' : 'user', target_id: i % 4 === 0 ? LEADS[i].reference : 'u' + (i % 3), result: i % 4 === 2 ? 'failed' : 'success', reason: i % 4 === 2 ? 'bad password' : '', request_id: 'req-audit-' + (i + 1)}));
// Around Egypt's DST change on Friday 24 April 2026 (clocks 00:00 -> 01:00, UTC+2 -> UTC+3)
const DST_AUDIT = [['dst-before', '2026-04-23T21:59:00Z'], ['dst-first', '2026-04-23T22:00:00Z'], ['dst-last', '2026-04-24T20:59:00Z'], ['dst-after', '2026-04-24T21:00:00Z']]
  .map(([target_id, time], i) => ({id: 900 + i, time, actor_label: 'owner@example.test', actor_role: 'owner', action: 'settings.change', action_label: 'Settings changed / تغيير الإعدادات', target_type: 'user', target_id, result: 'success', reason: '', request_id: 'req-dst-' + i}));
const ok = (data, extra = {}) => ({status: 200, body: {success: true, data, message: '', errors: null}, ...extra});
const section = (extra) => ({error: false, definition: 'Definition text.', period: 'all time', as_of: new Date().toISOString(), ...extra});
function api(req, url, role) {
  const p = url.pathname, q = url.searchParams;
  const guard = name => fail.has(name) ? {status: 500, body: {success: false, data: null, message: 'Server error.', errors: null}} : null;
  if (p === '/api/v1/admin/kpis/') return guard('kpis') || ok({error: fail.has('kpi-section'), requests_per_stage: section({total: 25, stages: [['pending_review', 'Pending review', 9], ['in_review', 'In review', 8], ['confirmed', 'Confirmed', 8]].map(([value, label, count]) => ({value, label, count})), quote_stages: []}),
    time_to_first_reply: fail.has('kpi-section') ? {error: true, message: 'x'} : fail.has('kpi-decimal') ? section({median_hours: 2.5, replied: 5, waiting: 20}) : section({median_hours: null, replied: 0, waiting: 25}),
    win_rate_by_source: section({sources: fail.has('kpi-shape') ? [null] : fail.has('kpi-decimal') ? [{source: 'direct', total: 10, won: 4, lost: 6, rate: 40}] : [{source: 'direct', total: 25, won: 0, lost: 0, rate: null}]}), stale: section({count: 4, days: 7})});
  if (p === '/api/v1/admin/leads/') {
    let rows = LEADS.filter(r => (!q.get('status') || r.status === q.get('status')) && (!q.get('search') || (r.organization + r.reference).toLowerCase().includes(q.get('search').toLowerCase())));
    const ord = q.get('ordering') || '';
    const field = ord.replace(/^-/, '');
    if (['created_at', 'status', 'quote_status', 'next_follow_up'].includes(field)) rows = [...rows].sort((a, b) => String(a[field]).localeCompare(String(b[field])) * (ord.startsWith('-') ? -1 : 1) || a.reference.localeCompare(b.reference));
    const page = Number(q.get('page') || 1), size = 20;
    return guard('leads') || ok({count: rows.length, page, total_pages: Math.max(1, Math.ceil(rows.length / size)), results: rows.slice((page - 1) * size, page * size)});
  }
  let m = p.match(/^\/api\/v1\/admin\/requests\/(FLW-[A-Z0-9-]+)\/$/);
  if (m) { const r = LEADS.find(x => x.reference === m[1]); return r ? ok({...r, kind: 'discovery', audience: 'business', details: {requirements: 'Connect inventory.'}, internal_note: '', assigned_to: null, appointment: null, events: [{event_type: 'submitted', status: 'pending_review', actor: null, created_at: r.created_at}]}) : {status: 404, body: {success: false, data: null, message: 'Not found.', errors: null}}; }
  if (p === '/api/v1/admin/team/') return guard('team') || ok({count: 3, page: 1, total_pages: 1, results: Object.entries(USERS).map(([email, r], i) => ({uuid: 'u' + i, email, full_name: 'Name ' + i, role: r, status: 'active', is_active: true, last_login: null, mfa_enabled: r !== 'viewer'}))});
  if (p === '/api/v1/admin/audit/') {
    const ref = q.get('request');
    // like the server's DateFilter (time__date in Africa/Cairo): plain YYYY-MM-DD only, anything else is a 400
    for (const k of ['time_from', 'time_to']) if (q.get(k) && !/^\d{4}-\d{2}-\d{2}$/.test(q.get(k))) return {status: 400, body: {success: false, data: null, message: 'Enter a valid date.', errors: {[k]: ['Enter a valid date.']}}};
    const cairoDay = iso => new Intl.DateTimeFormat('en-CA', {timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(iso));
    let rows = [...AUDIT, ...DST_AUDIT].filter(r => (!q.get('time_from') || cairoDay(r.time) >= q.get('time_from')) && (!q.get('time_to') || cairoDay(r.time) <= q.get('time_to'))).map(r => ref ? {...r, target_type: 'request', target_id: ref} : r)
      .filter(r => (!q.get('action') || r.action === q.get('action')) && (!q.get('result') || r.result === q.get('result')) && (!q.get('actor') || r.actor_label.includes(q.get('actor'))) && (!q.get('request_id') || r.request_id === q.get('request_id')) && (!q.get('search') || JSON.stringify(r).toLowerCase().includes(q.get('search').toLowerCase())));
    rows = [...rows].sort((a, b) => q.get('ordering') === 'time' ? a.time.localeCompare(b.time) : b.time.localeCompare(a.time));
    const page = Number(q.get('page') || 1), size = 20;
    return guard('audit') || ok({count: rows.length, page, total_pages: Math.max(1, Math.ceil(rows.length / size)), results: rows.slice((page - 1) * size, page * size)});
  }
  if (p === '/api/v1/admin/security/' && fail.has('security-bad-numbers')) return ok({error: false, rules: section({require_staff_mfa: false, shared_admin_token_allowed: false, lockout_attempts: 'five', lockout_seconds: null, session_seconds: 'x'}), mfa: section({team_total: null, enrolled: 'NaN', not_enrolled: undefined}), last_24_hours: section({failed_sign_ins: 'oops', sign_in_locks: null, access_denied: 1, mfa_resets: 0})});
  if (p === '/api/v1/admin/security/') return guard('security') || ok({error: false, rules: section({require_staff_mfa: false, shared_admin_token_allowed: false, lockout_attempts: 5, lockout_seconds: 900}), mfa: section({team_total: 2, enrolled: 1, not_enrolled: 1}), last_24_hours: section({failed_sign_ins: 2, sign_in_locks: 0, access_denied: 1, mfa_resets: 0})});
  if (p === '/api/v1/admin/settings/' && fail.has('settings-error')) return ok({error: true, settings: {error: true, message: 'x'}});
  if (p === '/api/v1/admin/settings/' && fail.has('settings-partial')) return ok({error: false, settings: section({assistant_enabled: true})});
  if (p === '/api/v1/admin/settings/' && fail.has('settings-missing')) return ok({error: false});
  if (p === '/api/v1/admin/settings/') return guard('settings') || ok({error: false, settings: section({assistant_enabled: true, intake_enabled: true, booking_weekdays: [0, 1, 2, 3, 6], slot_times: ['10:00', '11:00'], booking_horizon_days: 90, blocked_days: [], mail: 'console', updated_at: null, updated_by: null, admin_link: role === 'owner' ? '/secret-adm-7f3/leads/sitesettings/' : null})});
  if (p === '/api/v1/admin/engines/' && fail.has('engines-error')) return ok({error: true, engines: null, message: 'Engine registry failed.'});
  if (p === '/api/v1/admin/engines/') return guard('engines') || ok({error: false, generated_at: new Date().toISOString(), engines: ['intake', 'booking', 'assistant', 'mail', 'pipeline'].map((name, i) => ({name, description: 'Engine ' + name, version: '1.' + i, enabled: i !== 2, health: fail.has('engine-down') && name === 'mail' ? {last_ok_at: null, last_error: 'SMTP timeout'} : {last_ok_at: new Date().toISOString(), last_error: null}, subscribed_events: []}))});
  if (p === '/api/v1/admin/stats/') return ok({total: 25});
  if (p === '/api/admin/requests') return {status: 200, body: {requests: LEADS.map(r => ({...r, details: '{}', kind: 'discovery', audience: 'business', internal_note: '', date: null, time: null}))}};
  return null;
}
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json'};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const cookie = /sid=(\w+)/.exec(req.headers.cookie || '')?.[1] || '';
  const send = (status, body, headers = {}) => { res.writeHead(status, {'Content-Type': 'application/json', 'X-Request-ID': 'req-' + Math.random().toString(16).slice(2, 10), ...headers}); res.end(JSON.stringify(body)); };
  if (url.pathname === '/__fail') { url.searchParams.get('clear') ? fail.clear() : fail.add(url.searchParams.get('name')); return send(200, {fail: [...fail]}); }
  if (url.pathname === '/__last') return send(200, {leads: lastLeads, audit: lastAudit});
  if (url.pathname === '/api/v1/admin/leads/') lastLeads = url.search;
  if (url.pathname === '/api/v1/admin/audit/') lastAudit = url.search;
  if (url.pathname === '/api/health') return send(200, {sharedAdminToken: false});
  if (url.pathname === '/api/v1/auth/login/') {
    let raw = ''; for await (const c of req) raw += c; const b = JSON.parse(raw || '{}');
    const role = USERS[b.email];
    if (!role || b.password !== 'pw-ok-123') return send(401, {success: false, data: null, message: 'Invalid email or password.', errors: {code: 'invalid_credentials'}});
    return send(200, {success: true, data: {session_seconds: 1800, user: {email: b.email, role}}, message: '', errors: null}, {'Set-Cookie': `sid=${role}; Path=/`});
  }
  if (url.pathname === '/api/v1/auth/logout/') return send(200, {success: true, data: null}, {'Set-Cookie': 'sid=; Path=/; Max-Age=0'});
  if (url.pathname === '/api/v1/auth/token/refresh/') return cookie ? send(200, {success: true, data: {session_seconds: 1800}}) : send(401, {success: false, message: 'No session.', errors: {code: 'session_expired'}});
  if (url.pathname === '/api/v1/users/me/') return cookie ? send(200, {success: true, data: {email: cookie + '@example.test', role: cookie}}) : send(401, {success: false, message: 'Sign in.', errors: null});
  if (url.pathname.startsWith('/api/')) {
    if (!cookie) return send(401, {success: false, message: 'Sign in.', errors: null});
    if (url.pathname === '/api/v1/admin/leads/' && fail.has('delay-leads')) await new Promise(r => setTimeout(r, 900));
    const r = api(req, url, cookie);
    // Slow BODY for the unfiltered list only: the headers go out at once and the JSON body is held back 1.5 s, so the
    // older request finishes (r.json() resolves) after the newer one. A guard that only checks before r.json() fails here.
    if (r && url.pathname === '/api/v1/admin/leads/' && fail.has('slow-unfiltered-leads') && !url.searchParams.get('status')) {
      const text = JSON.stringify(r.body), cut = Math.floor(text.length / 2);
      res.writeHead(r.status, {'Content-Type': 'application/json', 'X-Request-ID': 'req-slow-body'});
      res.flushHeaders(); res.write(text.slice(0, cut));
      await new Promise(done => setTimeout(done, 1500));
      return res.end(text.slice(cut));
    }
    return r ? send(r.status, r.body) : send(404, {success: false, message: 'Not found.', errors: null});
  }
  const file = path.join(dist, path.normalize(url.pathname));
  const target = file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(dist, 'index.html');
  res.writeHead(200, {'Content-Type': mime[path.extname(target)] || 'application/octet-stream'}); fs.createReadStream(target).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});

// ---- journeys ------------------------------------------------------------------------------------------------------
const results = [];
async function journey(name, lang, fn, viewport = {width: 1366, height: 900}, opts = {}) {
  const ctx = await browser.newContext({viewport, ...opts});
  await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
  const page = await ctx.newPage();
  await page.request.get(BASE + '/__fail?clear=1');
  const label = `${name} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  try { await fn(page, lang); assert.deepEqual(problems, [], 'page errors'); results.push([label, true]); console.log('PASS ' + label); }
  catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n').slice(0, 4).join(' | ') + (process.env.E2E_STACK ? '\n' + e.stack : '')); }
  await ctx.close();
}
const here_ = page => { const u = new URL(page.url()); return u.pathname + u.search; };
async function signIn(page, who = 'owner@example.test') {
  await page.goto(BASE + '/admin', {waitUntil: 'networkidle'});
  await page.locator('input[type="email"]').fill(who);
  await page.locator('input[type="password"]').fill('pw-ok-123');
  await page.locator('form button.adm-btn.primary').click();
  await page.waitForSelector('.adm-side');
}
const navLinks = page => page.locator('.adm-side nav a');
async function until(check, what, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return; await new Promise(r => setTimeout(r, 100)); } throw new Error('Timed out: ' + what); }

for (const lang of ['en', 'ar']) {
  const ar = lang === 'ar';
  await journey('sign-in: wrong password is refused, then owner enters with the logo and 8 sections', lang, async page => {
    await page.goto(BASE + '/admin', {waitUntil: 'networkidle'});
    assert.equal(await page.locator('img[alt="USAM"]').count() >= 1, true, 'logo on the sign-in page');
    await page.locator('input[type="email"]').fill('owner@example.test');
    await page.locator('input[type="password"]').fill('wrong');
    await page.locator('form button.adm-btn.primary').click();
    await page.waitForSelector('.adm-fail');
    await page.locator('input[type="password"]').fill('pw-ok-123');
    await page.locator('form button.adm-btn.primary').click();
    await page.waitForSelector('.adm-side');
    assert.equal(await navLinks(page).count(), 8);
    assert.equal(await page.locator('.adm-top img[alt="USAM"]').count(), 1, 'logo in the top bar');
    assert((await page.locator('.adm-env').innerText()).length > 2, 'environment badge');
    assert.equal(await page.locator('html').getAttribute('dir'), ar ? 'rtl' : 'ltr');
  });

  await journey('every section loads its state', lang, async page => {
    await signIn(page);
    const sections = [['/admin', '.adm-card'], ['/admin/leads', '.adm-leads'], ['/admin/team', '.adm-table'], ['/admin/audit', '.adm-table'], ['/admin/security', '.adm-card'], ['/admin/settings', '.adm-card'], ['/admin/engines', '.adm-table'], ['/admin/ai', '.adm-empty']];
    for (const [href, marker] of sections) {
      await navLinks(page).evaluateAll((as, h) => as.find(a => a.getAttribute('href') === h)?.click(), href);
      await page.waitForSelector(marker, {timeout: 8000});
      assert.equal(new URL(page.url()).pathname, href);
      assert((await page.locator('h1').first().innerText()).length > 2);
    }
    // a failed number shows no number: the KPI card for a failed section has an alert and no digits
    await page.request.get(BASE + '/__fail?name=kpi-section');
    await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin')?.click());
    await page.reload({waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-card');
    const failed = page.locator('.adm-card', {has: page.locator('.adm-fail')});
    assert.equal(await failed.count(), 1, 'one card failed');
    assert.equal(/[0-9٠-٩]/.test(await failed.innerText()), false, 'a failed card shows no number');
  });

  await journey('error state shows request id and retry; retry recovers', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=audit');
    await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/audit')?.click());
    await page.waitForSelector('.adm-notice.error');
    assert.match(await page.locator('.adm-notice.error').innerText(), /req-[0-9a-f]+/);
    await page.request.get(BASE + '/__fail?clear=1');
    await page.locator('.adm-notice.error button').click();
    await page.waitForSelector('.adm-table');
  });

  await journey('Cmd/Ctrl-K: keyboard only, section and request reference', lang, async page => {
    await signIn(page);
    await page.keyboard.press('Control+K');
    await page.waitForSelector('.adm-palette');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'combobox', 'focus is in the box');
    await page.keyboard.type(ar ? 'التدقيق' : 'aud');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/admin\/audit$/);
    assert.equal(await page.locator('.adm-palette').count(), 0, 'palette closed');
    await page.keyboard.press('Control+K');
    await page.keyboard.type('flw-20261104-00000003');
    assert.match(await page.locator('.adm-palette li.on').innerText(), /FLW-20261104-00000003/);
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/admin\/leads\?ref=FLW-20261104-00000003/);
    await page.waitForSelector('.adm-detail h2');
    await page.keyboard.press('Control+K');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.adm-palette').count(), 0, 'Escape closes it');
  });

  await journey('Back between sections and filters', lang, async page => {
    await signIn(page);
    await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/leads')?.click());
    await page.waitForSelector('.adm-leads');
    await page.locator('.adm-filters select').first().selectOption('confirmed');
    await page.waitForFunction(() => location.search.includes('status=confirmed'));
    // wait for the filtered answer (the list shows a skeleton while it loads), then check it
    await page.waitForFunction(() => { const n = document.querySelectorAll('.adm-leads tbody tr').length; return n > 0 && n < 20; }, null, {timeout: 5000});
    const rows = await page.locator('.adm-leads tbody tr').count();
    assert(rows > 0 && rows < 25, 'filtered list');
    await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/team')?.click());
    await page.waitForSelector('.adm-table');
    await page.goBack(); await page.waitForSelector('.adm-leads');
    assert.equal(here_(page), '/admin/leads?status=confirmed');
    await page.goBack(); await page.waitForFunction(() => location.search === '');
    assert.equal(here_(page), '/admin/leads');
    await page.waitForFunction(() => document.querySelectorAll('.adm-leads tbody tr').length === 20, null, {timeout: 5000});
    assert.equal(await page.locator('.adm-leads tbody tr').count(), 20, 'unfiltered list is back, 20 per page');
    await page.goForward(); await page.waitForFunction(() => location.search.includes('status=confirmed'));
    await page.goBack(); await page.goBack(); await page.waitForURL(/\/admin$/);
  });

  await journey('viewer sees fewer sections and cannot open a hidden one', lang, async page => {
    await signIn(page, 'viewer@example.test');
    assert.deepEqual(await navLinks(page).evaluateAll(as => as.map(a => a.getAttribute('href'))), ['/admin', '/admin/leads', '/admin/team', '/admin/settings', '/admin/engines'], 'viewer: the same reads as the server gives (permissions.py): no audit, no security');
    for (const hidden of ['/admin/audit', '/admin/security']) {
      await page.goto(BASE + hidden, {waitUntil: 'networkidle'});
      await page.waitForSelector('.adm-notice');
      assert.equal(await page.locator('.adm-table, .adm-card').count(), 0, 'no data at ' + hidden + ' for a viewer');
    }
    await page.goto(BASE + '/admin/team', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-matrix table');
    assert.equal(await page.locator('.adm-table').first().locator('tbody tr').count(), 3, 'team list is readable by a viewer');
    await page.goto(BASE + '/admin/leads?ref=FLW-20261104-00000001', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-detail select');
    assert.equal(await page.locator('.adm-detail select').isDisabled(), true, 'viewer cannot change the status');
    assert.equal(await page.locator('.adm-detail button.primary').count(), 0, 'no save button');
  });

  await journey('staff: no Audit, Security; has Team, Settings and Engines', lang, async page => {
    await signIn(page, 'staff@example.test');
    assert.deepEqual(await navLinks(page).evaluateAll(as => as.map(a => a.getAttribute('href'))), ['/admin', '/admin/leads', '/admin/team', '/admin/settings', '/admin/engines']); // no AI link: no server rule for it yet, owner only
    await page.goto(BASE + '/admin/security', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-notice');
    assert.equal(await page.locator('.adm-card').count(), 0, 'no security data for staff');
  });

  await journey('sign-in has no shared-token form; it points to the classic console', lang, async page => {
    await page.goto(BASE + '/admin', {waitUntil: 'networkidle'});
    assert.equal(await page.locator('input[type="password"]').count(), 1, 'only the named-account password box');
    assert.equal(await page.locator('a[href="/admin/classic"]').count(), 1);
  });

  if (process.env.EXPECT_ENV !== 'STAGING') await journey('environment badge: unknown build value means PRODUCTION (red), from a build value not the host name', lang, async page => {
    await signIn(page);
    assert.equal((await page.locator('.adm-env').innerText()).trim(), 'PRODUCTION');
    assert.equal(await page.locator('.adm-env.production').count(), 1);
    assert.equal(await page.locator('.adm-env').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(180, 35, 24)');
  });

  // Run against a build made with NEXT_PUBLIC_FLOWLY_ENV=STAGING: EXPECT_ENV=STAGING DIST=<that build> node e2e/admin.mjs
  if (process.env.EXPECT_ENV === 'STAGING') await journey('environment badge: build value STAGING shows STAGING (amber)', lang, async page => {
    await signIn(page);
    assert.equal((await page.locator('.adm-env').innerText()).trim(), 'STAGING');
    assert.equal(await page.locator('.adm-env.staging').count(), 1);
    assert.equal(await page.locator('.adm-env').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(254, 240, 199)');
  });

  await journey('phone 360 px: the environment badge stays visible inside the screen', lang, async page => {
    await signIn(page);
    const b = await page.locator('.adm-env').evaluate(el => { const r = el.getBoundingClientRect(); return {l: r.left, r: r.right, w: r.width, shown: getComputedStyle(el).display !== 'none'}; });
    assert(b.shown && b.w > 10, 'badge is shown: ' + JSON.stringify(b));
    assert(b.l >= 0 && b.r <= 360, 'badge is inside 360 px: ' + JSON.stringify(b));
  }, {width: 360, height: 740});

  await journey('a card that failed to draw shows the data again after a retry with good data', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=kpi-shape');
    await page.reload({waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-card');
    const card = page.locator('.adm-card', {has: page.locator('.adm-fail')});
    assert.equal(await card.count(), 1, 'one card shows its error');
    assert.equal(await page.locator('.adm-side').count(), 1, 'the shell is still there');
    await page.request.get(BASE + '/__fail?clear=1');
    await page.locator('#adm-main .adm-btn', {hasText: ar ? 'تحديث' : 'Refresh'}).click();
    await page.waitForFunction(() => !document.querySelector('.adm-fail') && document.querySelectorAll('.adm-kpi').length === 6, null, {timeout: 8000});
    assert.equal(await page.locator('.adm-fail').count(), 0, 'no error left');
    const win = page.locator('.adm-kpi').nth(4);
    await win.locator('button[aria-pressed]').click();
    assert.match(await win.locator('table').innerText(), /direct/);
  });

  for (const variant of ['settings-error', 'settings-partial', 'settings-missing']) {
    await journey(`settings answer "${variant}" shows an error state and the shell survives`, lang, async page => {
      await signIn(page);
      await page.request.get(BASE + '/__fail?name=' + variant);
      await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/settings')?.click());
      await page.waitForSelector('.adm-fail, .adm-notice.error');
      assert.equal(await page.locator('.adm-side').count(), 1, 'the shell is still there');
      await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/leads')?.click());
      await page.waitForSelector('.adm-leads');
    });
  }

  await journey('a new filter never shows the old rows', lang, async page => {
    await signIn(page);
    await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/leads')?.click());
    await page.waitForSelector('.adm-leads tbody tr');
    assert.equal(await page.locator('.adm-leads tbody tr').count(), 20);
    await page.request.get(BASE + '/__fail?name=delay-leads');
    await page.locator('.adm-filters select').first().selectOption('confirmed');
    await page.waitForFunction(() => location.search.includes('status=confirmed'));
    await page.waitForTimeout(250);
    assert.equal(await page.locator('.adm-leads tbody tr').count(), 0, 'old rows are gone while the new list loads');
    assert.equal(await page.locator('.adm-skel').count(), 1, 'skeleton shown');
    await page.waitForSelector('.adm-leads tbody tr');
    const statuses = await page.locator('.adm-leads tbody tr .adm-pill').allInnerTexts();
    assert(statuses.length > 0 && statuses.length < 20, 'only the new list: ' + statuses.length);
  });

  await journey('skeleton shimmer stops under reduced motion', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=delay-leads');
    await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/leads')?.click());
    await page.waitForSelector('.adm-skel i');
    assert.equal(await page.locator('.adm-skel i').first().evaluate(el => getComputedStyle(el).animationName), 'none');
  }, {width: 1366, height: 900}, {reducedMotion: 'reduce'});

  await journey('skeleton shimmer runs when motion is allowed (control)', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=delay-leads');
    await navLinks(page).evaluateAll(as => as.find(a => a.getAttribute('href') === '/admin/leads')?.click());
    await page.waitForSelector('.adm-skel i');
    assert.notEqual(await page.locator('.adm-skel i').first().evaluate(el => getComputedStyle(el).animationName), 'none');
  }, {width: 1366, height: 900}, {reducedMotion: 'no-preference'});

  await journey('phone: the closed sheet is not reachable by keyboard; the open one is', lang, async page => {
    await signIn(page);
    assert.equal(await page.locator('.adm-side').getAttribute('inert') !== null, true, 'closed sheet is inert');
    await page.locator('body').click({position: {x: 5, y: 5}});
    const inSide = () => page.evaluate(() => !!document.activeElement?.closest('.adm-side'));
    for (let i = 0; i < 14; i++) { await page.keyboard.press('Tab'); assert.equal(await inSide(), false, 'Tab reached the closed sheet at step ' + i); }
    await page.locator('.adm-top .adm-only-narrow').focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.adm-side').getAttribute('inert'), null, 'open sheet is not inert');
    assert.equal(await inSide(), true, 'focus moved into the open sheet');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.adm-side').getAttribute('inert') !== null, true, 'closed again');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'adm-menu-btn', 'focus is back on the menu button');
  }, {width: 800, height: 900});

  // ---- FLW-ADM-03: leads table, KPI cards, team and roles -------------------------------------------------------------
  await journey('leads table: sort, filter and page live in the URL and Back undoes each one; unknown sort field is dropped', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads tbody tr');
    const sortBtns = page.locator('.adm-leads thead th button');
    await page.waitForSelector('.adm-leads thead th[aria-sort="descending"]', {timeout: 5000});
    assert.equal(await page.locator('.adm-leads thead th[aria-sort="descending"]').count(), 1, 'default: newest first');
    await sortBtns.nth(0).click();
    await page.waitForFunction(() => location.search === '?ordering=created_at');
    await page.waitForSelector('.adm-leads thead th[aria-sort="ascending"]', {timeout: 5000}); // the URL changes a moment before the header
    assert.equal(await page.locator('.adm-leads thead th[aria-sort="ascending"]').count(), 1);
    await sortBtns.nth(1).click();
    await page.waitForFunction(() => location.search === '?ordering=status');
    await page.locator('.adm-filters select').first().selectOption('confirmed');
    await page.waitForFunction(() => location.search.includes('status=confirmed'));
    await page.goBack(); await page.waitForFunction(() => location.search === '?ordering=status');
    await page.goBack(); await page.waitForFunction(() => location.search === '?ordering=created_at');
    await page.goBack(); await page.waitForFunction(() => location.search === '');
    // page 2 is a history entry too
    await page.locator('.adm-pager button').last().click();
    await page.waitForFunction(() => location.search === '?page=2');
    await page.waitForFunction(() => document.querySelectorAll('.adm-leads tbody tr').length === 5, null, {timeout: 5000});
    await page.goBack(); await page.waitForFunction(() => location.search === '');
    await page.waitForFunction(() => document.querySelectorAll('.adm-leads tbody tr').length === 20);
    // a field that is not on the whitelist never reaches the server
    await page.goto(BASE + '/admin/leads?ordering=-internal_note', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads tbody tr');
    const last = await (await page.request.get(BASE + '/__last')).json();
    assert.match(last.leads, /ordering=-created_at/);
    assert.doesNotMatch(last.leads, /internal_note/);
  });

  await journey('leads table: sticky header, column visibility, row menu opens the detail, empty row', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads tbody tr');
    assert.equal(await page.locator('.adm-leads thead th').first().evaluate(el => getComputedStyle(el).position), 'sticky');
    const headers = () => page.locator('.adm-leads thead th').count();
    const before = await headers();
    await page.locator('.adm-toolbar .adm-btn').click();
    await page.locator('.adm-pop input:not(:checked)').first().check();
    assert.equal(await headers(), before + 1, 'a column was added');
    await page.locator('.adm-pop input:checked').first().uncheck();
    assert.equal(await headers(), before, 'and removed again');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.adm-pop').count(), 0, 'Escape closes the column list');
    await page.locator('.adm-actcell button').first().click();
    assert.equal(await page.locator('[role="menu"] [role="menuitem"]').count(), 2);
    await page.locator('[role="menu"] [role="menuitem"]').first().click();
    await page.waitForFunction(() => location.search.includes('ref=FLW-'));
    await page.waitForSelector('.adm-detail h2');
    await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads tbody tr');
    // The free-text search can hold an email or a phone: it filters the list but never goes in the URL or the history.
    await page.locator('.adm-filters input[type="search"]').fill('zzzz-no-match@example.test');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.adm-emptyrow');
    assert.equal(await page.locator('.adm-emptyrow').count(), 1, 'one empty row, not a blank table');
    assert.equal(here_(page), '/admin/leads', 'the search text is not in the URL: ' + here_(page));
    const last = await (await page.request.get(BASE + '/__last')).json();
    assert.match(last.leads, /search=zzzz/, 'but it reaches the list request');
    // an old link with ?q= does not search and does not echo the text
    await page.goto(BASE + '/admin/leads?q=zzzz-no-match', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads tbody tr:not(.adm-emptyrow)');
  });

  await journey('row menu: keyboard, focus return, not clipped by the scroll box (bottom row)', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads tbody tr');
    const btns = page.locator('.adm-actcell button');
    const last = btns.nth(await btns.count() - 1);
    await last.scrollIntoViewIfNeeded();
    await last.focus();
    await page.keyboard.press('Enter');
    const items = page.locator('[role="menu"] [role="menuitem"]');
    await items.first().waitFor();
    const focusedText = () => page.evaluate(() => document.activeElement?.textContent || '');
    const t0 = await items.nth(0).innerText(), t1 = await items.nth(1).innerText();
    assert.equal(await focusedText(), t0, 'focus moves to the first item on open');
    await page.keyboard.press('ArrowDown'); assert.equal(await focusedText(), t1, 'ArrowDown');
    await page.keyboard.press('ArrowDown'); assert.equal(await focusedText(), t0, 'ArrowDown wraps');
    await page.keyboard.press('ArrowUp'); assert.equal(await focusedText(), t1, 'ArrowUp wraps');
    await page.keyboard.press('Home'); assert.equal(await focusedText(), t0, 'Home');
    await page.keyboard.press('End'); assert.equal(await focusedText(), t1, 'End');
    // the menu is in a portal on the body and fully inside the screen, not cut by the table scroll box
    assert.equal(await page.locator('.adm-tablewrap [role="menu"]').count(), 0, 'menu is not inside the scroll box');
    const box = await page.locator('[role="menu"]').boundingBox(), vp = page.viewportSize();
    assert(box.y >= 0 && box.y + box.height <= vp.height && box.x >= 0 && box.x + box.width <= vp.width, 'menu is inside the viewport: ' + JSON.stringify(box));
    const hit = await page.evaluate(b => { const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height - 4); return !!el?.closest('[role="menu"]'); }, box);
    assert.equal(hit, true, 'the lowest part of the menu is on top, not hidden behind the table');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[role="menu"]').count(), 0, 'Escape closes');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-haspopup')), 'menu', 'focus returns to the row button');
    // Tab closes the menu and focus continues from the row button, never into the portal at the end of the page
    const first = btns.first();
    await first.focus();
    await page.keyboard.press('Enter');
    await items.first().waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('[role="menu"]').count(), 0, 'Tab closes the menu');
    const where2 = await page.evaluate(() => { const a = document.activeElement; return {inTable: !!a?.closest('.adm-leads'), isRowButton: a?.getAttribute('aria-haspopup') === 'menu', tag: a?.tagName}; });
    assert.deepEqual([where2.inTable, where2.isRowButton], [true, false], 'focus moved on to the next control in the table: ' + JSON.stringify(where2));
    // Shift+Tab goes the other way and also closes it
    await first.focus();
    await page.keyboard.press('Enter');
    await items.first().waitFor();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.locator('[role="menu"]').count(), 0, 'Shift+Tab closes the menu');
    assert.equal(await page.evaluate(() => !document.activeElement?.closest('[role="menu"]') && document.activeElement !== document.body), true, 'focus is on the page, not lost');
  }, {width: 1366, height: 700});

  await journey('an older, slower answer never replaces the newer one (stale response guard)', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=slow-unfiltered-leads');
    await page.goto(BASE + '/admin/leads', {waitUntil: 'domcontentloaded'});
    await page.waitForSelector('.adm-filters select');
    await page.locator('.adm-filters select').first().selectOption('confirmed');
    await page.waitForFunction(() => document.querySelectorAll('.adm-leads tbody tr').length === 8, null, {timeout: 5000});
    await page.waitForTimeout(2200); // the slow, unfiltered answer (25 rows) arrives now and must be ignored
    assert.equal(await page.locator('.adm-leads tbody tr').count(), 8, 'still the 8 confirmed rows');
    assert.match(here_(page), /status=confirmed/);
  });

  await journey('leads table: failed list shows the error with request id and no rows', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=leads');
    await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-notice.error');
    assert.match(await page.locator('.adm-notice.error').innerText(), /req-[0-9a-f]+/);
    assert.equal(await page.locator('.adm-leads tbody tr').count(), 0);
  });

  await journey('leads table is mirrored in Arabic: the first column starts on the right', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads tbody tr');
    const x = await page.locator('.adm-leads thead th').evaluateAll(ths => ths.map(t => t.getBoundingClientRect().left));
    if (ar) assert(x[0] > x[x.length - 1], 'first column is the right-most in Arabic: ' + x); else assert(x[0] < x[x.length - 1], 'first column is the left-most in English: ' + x);
    assert.equal(await page.locator('.adm-leads').evaluate(el => getComputedStyle(el).direction), ar ? 'rtl' : 'ltr');
  });

  // The browser export was removed: a server-side export with permission, reason and audit is a later task (ADM-17).
  await journey('no export button for any role on /admin', lang, async page => {
    const exportBtn = () => page.locator('main button, main a', {hasText: ar ? /تصدير|CSV/ : /Export|CSV/});
    for (const who of ['owner@example.test', 'staff@example.test', 'viewer@example.test']) {
      await signIn(page, who);
      await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
      await page.waitForSelector('.adm-leads');
      assert.equal(await exportBtn().count(), 0, who + ' has no export');
      await page.locator('.adm-user > button').click();
      await page.locator('[role="menuitem"]').click();
    }
  });

  await journey('KPI cards: six cards with definition, source and time; chart has a table alternative', lang, async page => {
    await signIn(page);
    await page.waitForSelector('.adm-kpi .adm-def');
    assert.equal(await page.locator('.adm-kpi').count(), 6);
    assert.equal(await page.locator('.adm-kpi .adm-def time').count(), 6, 'each card shows when it was updated');
    assert.match(await page.locator('.adm-kpi .adm-def').first().innerText(), /Definition text\./);
    const card = page.locator('.adm-kpi').nth(1);
    await card.locator('.recharts-wrapper').waitFor({timeout: 8000});
    assert.equal(await card.locator('table').count(), 0, 'chart first');
    const toggle = card.locator('button[aria-pressed]');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await card.locator('table tbody tr').count(), 3, 'the table has the same 3 stages');
    assert.equal(await card.locator('.recharts-wrapper').count(), 0);
    await toggle.click();
    await card.locator('.recharts-wrapper').waitFor();
  });

  await journey('KPI: a failed card shows an error and never 0; the others keep their numbers', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=kpi-section');
    await page.reload({waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-kpi');
    const failed = page.locator('.adm-kpi', {has: page.locator('.adm-fail[role="alert"]')});
    assert.equal(await failed.count(), 1);
    assert.equal(await failed.locator('.adm-big').count(), 0, 'no number element in a failed card');
    assert.equal(await failed.locator('button[aria-pressed]').count(), 0);
    assert.equal(await page.locator('.adm-kpi .adm-big').count() >= 2, true, 'other cards still show numbers');
  });

  await journey('KPI numbers and charts do not animate under reduced motion', lang, async page => {
    await signIn(page);
    await page.waitForSelector('.adm-kpi .adm-big');
    assert.match((await page.locator('.adm-kpi .adm-big').first().innerText()).trim(), /^(25|٢٥)$/, 'final number at once');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--usam-motion-duration-chart-draw').trim()), '.01ms', 'token');
    await page.locator('.adm-kpi').nth(1).locator('.recharts-wrapper').waitFor();
    assert.equal(await page.locator('.adm-kpi').nth(1).locator('.recharts-bar-rectangle').count() > 0, true, 'bars are drawn at once');
  }, {width: 1366, height: 900}, {reducedMotion: 'reduce'});

  await journey('KPI number counts up from the motion token when motion is allowed (control)', lang, async page => {
    await signIn(page);
    await page.waitForSelector('.adm-kpi .adm-big');
    // The build minifies 600ms to .6s; both are the same token.
    assert.match(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--usam-motion-duration-chart-draw').trim()), /^(600ms|\.6s|0\.6s)$/, 'token');
    await page.waitForFunction(() => /^(25|٢٥)$/.test(document.querySelector('.adm-kpi .adm-big')?.textContent.trim() || ''), null, {timeout: 4000});
  }, {width: 1366, height: 900}, {reducedMotion: 'no-preference'});

  await journey('KPI tick: whole numbers tick as whole numbers, one decimal only where the API has one, % in the win-rate tooltip', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=kpi-decimal');
    // The sampler is installed before the page loads and runs on every frame from the first one, so it sees the
    // numbers while they count up (mid animation) and after (the end), not only the end.
    await page.addInitScript(() => {
      window.__seen = {0: [], 1: [], 2: []};
      const lead = s => (s.trim().match(/^[\d٠-٩.٫,]+/) || [''])[0];
      const tick = () => { document.querySelectorAll('.adm-kpi .adm-big').forEach((el, i) => { const v = lead(el.textContent); const a = window.__seen[i]; if (a && v && a[a.length - 1] !== v) a.push(v); }); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await page.goto(BASE + '/admin', {waitUntil: 'commit'});
    await page.waitForSelector('.adm-kpi .adm-big');
    await page.waitForTimeout(1800);
    const seen = await page.evaluate(() => window.__seen);
    const num = s => parseFloat(s.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.').replace(/,|٬/g, ''));
    for (const i of [0, 2]) { // all requests (25) and stale (4): whole numbers
      const vals = seen[i];
      const final = num(vals[vals.length - 1]);
      assert.equal(final, i === 0 ? 25 : 4, 'card ' + i + ' ends on its final value');
      assert(vals.length >= 3, 'card ' + i + ' was seen mid animation, not only at the end: ' + vals.join(' > '));
      assert(vals.slice(0, -1).some(v => num(v) < final), 'an intermediate value below the final one was seen: ' + vals.join(' > '));
      for (const v of vals) assert.doesNotMatch(v, /[.٫]/, 'whole number card never shows a decimal: ' + vals.join(' > '));
    }
    const rv = seen[1]; // time to first reply: 2.5, one decimal allowed
    assert.equal(num(rv[rv.length - 1]), 2.5, 'ends on 2.5: ' + rv.join(' > '));
    assert(rv.length >= 3, 'seen mid animation: ' + rv.join(' > '));
    for (const v of rv) assert(Math.abs(num(v) * 10 - Math.round(num(v) * 10)) < 1e-9, 'at most one decimal: ' + v);
    const reply = page.locator('.adm-kpi', {hasText: ar ? 'زمن أول رد' : 'Time to first reply'}).locator('.adm-big');
    assert.match((await reply.innerText()).trim(), /^(2\.5|٢٫٥)/, 'final value keeps its one decimal');
    const win = page.locator('.adm-kpi', {hasText: ar ? 'نسبة الفوز' : 'Win rate'});
    await win.locator('.recharts-bar-rectangle').first().waitFor();
    await win.locator('.recharts-bar-rectangle').first().hover();
    await win.locator('.recharts-tooltip-item').waitFor();
    assert.match(await win.locator('.recharts-tooltip-wrapper').innerText(), /40\s*%/, 'tooltip shows the unit');
  }, {width: 1366, height: 900}, {reducedMotion: 'no-preference'});

  await journey('KPI tick under reduced motion: only the final values are ever shown', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=kpi-decimal');
    await page.addInitScript(() => {
      window.__seen = {0: [], 1: [], 2: []};
      const lead = s => (s.trim().match(/^[\d٠-٩.٫,]+/) || [''])[0];
      const tick = () => { document.querySelectorAll('.adm-kpi .adm-big').forEach((el, i) => { const v = lead(el.textContent); const a = window.__seen[i]; if (a && v && a[a.length - 1] !== v) a.push(v); }); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await page.goto(BASE + '/admin', {waitUntil: 'commit'});
    await page.waitForSelector('.adm-kpi .adm-big');
    await page.waitForTimeout(1200);
    const seen = await page.evaluate(() => window.__seen);
    const num = s => parseFloat(s.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
    assert.deepEqual([seen[0].map(num), seen[1].map(num), seen[2].map(num)], [[25], [2.5], [4]], 'one value per card, the final one: ' + JSON.stringify(seen));
  }, {width: 1366, height: 900}, {reducedMotion: 'reduce'});

  await journey('team page: list from the API, read-only, with the role matrix (owner, staff, viewer)', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/team', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-matrix table');
    assert.equal(await page.locator('.adm-table').first().locator('tbody tr').count(), 3, 'three people');
    assert.equal(await page.locator('main button:not(.adm-btn)').count(), 0, 'no write controls');
    assert.equal(await page.locator('.adm-matrix thead th').count(), 4, 'action + 3 roles');
    const rows = await page.locator('.adm-matrix tbody tr').evaluateAll(trs => trs.map(tr => [...tr.querySelectorAll('td')].map(td => td.querySelector('.adm-yes') ? 1 : 0)));
    assert.deepEqual(rows, [[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 0], [1, 1, 1], [1, 1, 1], [1, 0, 0], [1, 0, 0]], 'matrix: owner, staff, viewer (server: all three read leads, overview, team, settings, engines; audit and security owner only)');
    // the matrix is tied to the server file: if the server rule changes, this fails until the matrix is updated
    const perms = fs.readFileSync(path.join(here, '..', 'backend', 'apps', 'core', 'permissions.py'), 'utf8');
    assert.match(perms, /_SHARED_READS = STAFF_READ_PERMISSIONS - \{"audit:read", "security:read"\}/, 'server: audit and security are the only owner-only reads');
    assert.match(perms, /"staff": _SHARED_READS, "viewer": _SHARED_READS/, 'server: staff and viewer hold the same reads');
    // the matrix agrees with the sections each role really gets in the sidebar
    const names = await page.locator('.adm-matrix tbody th').allInnerTexts();
    assert.equal(names.length, 8);
    for (const [who, col] of [['staff@example.test', 1], ['viewer@example.test', 2]]) {
      await page.locator('.adm-user > button').click();
      await page.locator('[role="menuitem"]').click();
      await signIn(page, who);
      const hrefs = await navLinks(page).evaluateAll(as => as.map(a => a.getAttribute('href')));
      const want = rows.map(r => r[col]);
      const has = p => hrefs.includes(p);
      assert.deepEqual([has('/admin'), has('/admin/leads'), has('/admin/settings'), has('/admin/engines'), has('/admin/team'), has('/admin/audit'), has('/admin/security')].map(Number), [want[0], want[1], want[2], want[4], want[5], want[6], want[7]], who + ' sidebar equals the matrix');
    }
  });

  // ---- FLW-ADM-04: audit, security, settings, engines -----------------------------------------------------------------
  await journey('audit and security: owner sees both; staff and viewer get no link and no data', lang, async page => {
    await signIn(page);
    let hrefs = await navLinks(page).evaluateAll(as => as.map(a => a.getAttribute('href')));
    assert(hrefs.includes('/admin/audit') && hrefs.includes('/admin/security'), 'owner has both links');
    for (const who of ['staff@example.test', 'viewer@example.test']) {
      await page.locator('.adm-user > button').click();
      await page.locator('[role="menuitem"]').click();
      await signIn(page, who);
      hrefs = await navLinks(page).evaluateAll(as => as.map(a => a.getAttribute('href')));
      assert(!hrefs.includes('/admin/audit') && !hrefs.includes('/admin/security'), who + ' has neither link');
      for (const p of ['/admin/audit', '/admin/security']) {
        await page.goto(BASE + p, {waitUntil: 'networkidle'});
        await page.waitForSelector('.adm-notice');
        assert.equal(await page.locator('.adm-audit, .adm-timeline, .adm-mfa, .adm-card').count(), 0, who + ': no data at ' + p);
      }
    }
  });

  await journey('audit: filters live in the URL and Back undoes each; free text never goes in the URL', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/audit', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit tbody tr');
    assert.equal(await page.locator('.adm-audit tbody tr').count(), 20, 'first page of 24');
    await page.locator('.adm-filters select').first().selectOption('auth.login_failed');
    await page.waitForFunction(() => location.search === '?action=auth.login_failed');
    await page.waitForFunction(() => document.querySelectorAll('.adm-audit tbody tr').length === 6, null, {timeout: 5000});
    await page.locator('.adm-filters input[type="date"]').first().fill('2026-11-05');
    await page.waitForFunction(() => location.search.includes('from=2026-11-05'));
    const lastAuditMatches = async re => { await until(async () => re.test((await (await page.request.get(BASE + '/__last')).json()).audit), 'audit request matches ' + re); };
    await lastAuditMatches(/time_from=2026-11-05(&|$)/); // the date range reaches the server as a plain Cairo date
    const search = page.locator('.adm-filters input[type="search"]').first();
    await search.fill('bad password');
    await page.keyboard.press('Enter');
    await lastAuditMatches(/search=bad/); // the free text reaches the server ...
    assert.doesNotMatch(here_(page), /bad|search|q=/, '... but it is not in the URL: ' + here_(page));
    await page.goBack(); await page.waitForFunction(() => location.search === '?action=auth.login_failed');
    await page.goBack(); await page.waitForFunction(() => location.search === '');
    await page.waitForFunction(() => document.querySelectorAll('.adm-audit tbody tr').length >= 6);
  });

  await journey('audit: actor email, request id and request reference stay out of the URL but reach the server', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/audit?actor=leak%40example.test&request_id=req-leak', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit tbody tr');
    let last = await (await page.request.get(BASE + '/__last')).json();
    assert.doesNotMatch(last.audit, /leak/, 'old links with actor or request_id in the URL are not used');
    const box = name => page.locator('.adm-filters label', {hasText: name}).locator('input');
    await page.goto(BASE + '/admin/audit', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit tbody tr');
    await box(ar ? 'بريد المنفّذ' : 'Actor email').fill('staff@example'); await box(ar ? 'بريد المنفّذ' : 'Actor email').press('Enter');
    await until(async () => /actor=staff%40example|actor=staff@example/.test((await (await page.request.get(BASE + '/__last')).json()).audit), 'actor reaches the server');
    await box(ar ? 'معرّف الطلب' : 'Request id').fill('req-audit-4'); await box(ar ? 'معرّف الطلب' : 'Request id').press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.adm-audit tbody tr').length === 1, null, {timeout: 5000});
    await box(ar ? 'رقم الطلب' : 'Request reference').fill(LEADS[3].reference); await box(ar ? 'رقم الطلب' : 'Request reference').press('Enter');
    await until(async () => (await (await page.request.get(BASE + '/__last')).json()).audit.includes('request=' + LEADS[3].reference), 'reference reaches the server');
    last = await (await page.request.get(BASE + '/__last')).json();
    assert.match(last.audit, /request_id=req-audit-4/);
    assert.equal(here_(page), '/admin/audit', 'the URL holds none of them: ' + here_(page));
  });

  await journey('audit date range on the DST change day (Cairo, 24 April 2026) is one whole Cairo day', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/audit?from=2026-04-24&to=2026-04-24', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit tbody tr');
    const last = await (await page.request.get(BASE + '/__last')).json();
    assert.match(last.audit, /time_from=2026-04-24&/, 'plain date, no time or offset');
    assert.match(last.audit, /time_to=2026-04-24&/);
    const targets = await page.locator('.adm-audit tbody tr td:nth-child(4)').allInnerTexts();
    assert.deepEqual(targets.map(s => s.trim().split(/\s+/).pop()).sort(), ['dst-first', 'dst-last'], 'first minute after the jump and last minute of the day: ' + targets);
    // a broken date in the URL is not sent
    await page.goto(BASE + '/admin/audit?from=2026-13-45', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit tbody tr');
    assert.doesNotMatch((await (await page.request.get(BASE + '/__last')).json()).audit, /time_from/);
  });

  await journey('audit drawer: opens by keyboard, keeps focus inside, Escape closes and returns focus', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/audit', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit tbody tr');
    const opener = page.locator('.adm-audit .adm-rowbtn').nth(1);
    await opener.focus();
    await page.keyboard.press('Enter');
    const dlg = page.locator('[role="dialog"][aria-modal="true"]');
    await dlg.waitFor();
    assert.match(await dlg.innerText(), /req-audit-/, 'drawer shows the request id');
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, 'focus moved into the drawer');
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, 'Tab stays inside (' + i + ')'); }
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, 'Shift+Tab stays inside');
    await page.keyboard.press('Escape');
    assert.equal(await dlg.count(), 0, 'Escape closes');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('adm-rowbtn')), true, 'focus is back on the row');
    // the drawer is mirrored: it sits on the end side
    await opener.click(); await dlg.waitFor();
    const box = await page.locator('.adm-drawer').boundingBox(), vw = page.viewportSize().width;
    if (ar) assert(box.x < 5, 'Arabic: drawer on the left (end side): ' + box.x); else assert(box.x + box.width > vw - 5, 'English: drawer on the right: ' + box.x);
    await page.locator('.adm-drawer-head .adm-btn').click();
    assert.equal(await dlg.count(), 0, 'Close button closes');
  });

  await journey('audit timeline of one request is reachable from the lead detail (ADM-15)', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/leads?ref=' + LEADS[0].reference, {waitUntil: 'networkidle'});
    await page.locator('.adm-detail a[href^="/admin/audit?request="]').click();
    await page.waitForFunction(r => location.pathname === '/admin/audit' && location.search === '?request=' + r, LEADS[0].reference);
    await page.waitForSelector('.adm-timeline li');
    assert.equal(await page.locator('.adm-timeline li').count(), 20);
    const last = await (await page.request.get(BASE + '/__last')).json();
    assert.match(last.audit, /ordering=time/, 'oldest first');
    await page.goBack(); await page.waitForSelector('.adm-detail h2');
  });

  await journey('security: two-step per person, lockout and session limit, enrol link', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/security', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-mfa tbody tr');
    assert.equal(await page.locator('.adm-mfa tbody tr').count(), 3);
    assert.equal(await page.locator('.adm-mfa tbody td.adm-err').count(), 1, 'one person without two-step');
    assert.match(await page.locator('.adm-card', {hasText: ar ? 'القفل' : 'Lockout'}).innerText(), ar ? /(15|١٥)/ : /15 minutes/);
    assert.equal(await page.locator('a[href="/account/mfa/enroll/"]').count() >= 1, true, 'link to the existing enrol flow');
    assert.equal(await page.locator('main input, main select:not(.adm-filters select), main textarea').count(), 0, 'read only');
  });

  await journey('security: broken numbers show a dash, never NaN and never 0', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=security-bad-numbers');
    await page.goto(BASE + '/admin/security', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-card .adm-dl');
    const text = await page.locator('main').innerText();
    assert.doesNotMatch(text, /NaN|undefined|null|Infinity|oops|five/, 'no raw bad value on the page');
    const lock = await page.locator('.adm-card', {hasText: ar ? 'القفل' : 'Lockout'}).innerText();
    assert.match(lock, /—/, 'a dash for the missing numbers');
    assert.doesNotMatch(lock.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)), /\b0\b/, 'never a made-up 0');
    assert.match(await page.locator('.adm-card', {hasText: ar ? 'تغطية' : 'coverage'}).innerText(), /—\s*\/\s*—/);
  });

  await journey('engines: five engines with last check; a broken one shows its error; a failed list shows an error, never empty', lang, async page => {
    await signIn(page);
    await page.request.get(BASE + '/__fail?name=engine-down');
    await page.goto(BASE + '/admin/engines', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-engines tbody tr');
    assert.equal(await page.locator('.adm-engines tbody tr').count(), 5);
    assert.equal(await page.locator('.adm-engines tr.adm-bad').count(), 1);
    assert.match(await page.locator('.adm-engines tr.adm-bad').innerText(), /SMTP timeout/);
    // a switched-off engine has its own state: Disabled, not "Working" and not "Never"
    const off = page.locator('.adm-engines tr[data-state="disabled"]');
    assert.equal(await off.count(), 1);
    const offText = await off.innerText();
    assert.match(offText, ar ? /متوقف/ : /Disabled/);
    assert.doesNotMatch(offText, ar ? /يعمل|أبدًا/ : /Working|Never/);
    await page.request.get(BASE + '/__fail?name=engines-error');
    await page.locator('.adm-head .adm-btn').click();
    await page.waitForSelector('.adm-notice.error');
    assert.match(await page.locator('.adm-notice.error').innerText(), /req-[0-9a-f]+/, 'request id');
    assert.equal(await page.locator('.adm-engines').count(), 0);
    assert.equal(await page.locator('.adm-empty').count(), 0, 'an error is not shown as empty');
  });

  await journey('settings: read only for every role, no save; the owner is told where to change them', lang, async page => {
    for (const who of ['owner@example.test', 'staff@example.test', 'viewer@example.test']) {
      await signIn(page, who);
      await page.goto(BASE + '/admin/settings', {waitUntil: 'networkidle'});
      await page.waitForSelector('.adm-card .adm-dl');
      assert.equal(await page.locator('main input, main select, main textarea, main button[type="submit"]').count(), 0, who + ': nothing to edit');
      const note = page.locator('.adm-notice.info');
      if (who.startsWith('owner')) {
        // the link path comes from the server (ADMIN_URL), never a hard-coded admin/
        assert.equal(await note.locator('a').getAttribute('href'), '/secret-adm-7f3/leads/sitesettings/');
      } else {
        assert.equal(await note.locator('a').count(), 0, who + ': no Django admin link');
        assert.doesNotMatch(await note.innerText(), /Django/);
      }
      assert.equal(await page.locator('main a[href^="/admin/"][href*="sitesettings"]').count(), 0, 'no hard-coded admin/ path');
      await page.locator('.adm-user > button').click();
      await page.locator('[role="menuitem"]').click();
    }
  });

  await journey('drawer and page fade use the kit tokens when motion is allowed (control)', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/audit', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit .adm-rowbtn');
    assert.equal(await page.locator('#adm-main').evaluate(el => getComputedStyle(el).animationDuration), '0.15s', 'admin page fade token');
    await page.locator('.adm-audit .adm-rowbtn').first().click();
    const d = await page.locator('.adm-drawer').evaluate(el => [getComputedStyle(el).animationName, getComputedStyle(el).animationTimingFunction]);
    assert.match(d[0], /adm-slide/);
    assert.equal(d[1], 'cubic-bezier(0.32, 0.72, 0, 1)', 'drawer curve token');
  }, {width: 1366, height: 900}, {reducedMotion: 'no-preference'});

  await journey('drawer and page fade are off under reduced motion', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/audit', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-audit .adm-rowbtn');
    assert.equal(await page.locator('#adm-main').evaluate(el => getComputedStyle(el).animationName), 'none');
    await page.locator('.adm-audit .adm-rowbtn').first().click();
    assert.equal(await page.locator('.adm-drawer').evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await page.locator('.adm-drawer-backdrop').evaluate(el => getComputedStyle(el).animationName), 'none');
  }, {width: 1366, height: 900}, {reducedMotion: 'reduce'});

  await journey('end session returns to sign-in', lang, async page => {
    await signIn(page);
    await page.locator('.adm-user > button').click();
    await page.locator('[role="menuitem"]').click();
    await page.waitForSelector('input[type="password"]');
    assert.equal(await page.locator('.adm-side').count(), 0);
  });

  await journey('/team redirects to /admin with replace', lang, async page => {
    await page.goto(BASE + '/about', {waitUntil: 'networkidle'});
    await page.goto(BASE + '/team', {waitUntil: 'commit'});
    await page.waitForURL(/\/admin$/);
    await page.goBack();
    assert.equal(new URL(page.url()).pathname, '/about', 'Back skips the redirecting address');
  });

  await journey('phone: sidebar is a sheet and opens with the menu button', lang, async page => {
    await signIn(page);
    const box = () => page.locator('.adm-side').evaluate(el => { const b = el.getBoundingClientRect(); return {l: b.left, r: b.right}; });
    let b = await box();
    assert(b.r <= 1 || b.l >= 799, 'closed sheet is off screen: ' + JSON.stringify(b));
    await page.locator('.adm-top .adm-only-narrow').click();
    await page.waitForTimeout(500);
    b = await box();
    assert(b.l >= -1 && b.r <= 801, 'open sheet is on screen: ' + JSON.stringify(b));
    if (ar) assert(b.l > 400, 'the sheet opens from the right in Arabic'); else assert(b.l < 100, 'the sheet opens from the left in English');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }, {width: 800, height: 900});

  await journey('RTL mirror: sidebar is on the start side', lang, async page => {
    await signIn(page);
    const b = await page.locator('.adm-side').evaluate(el => { const r = el.getBoundingClientRect(); return {l: r.left, r: r.right}; });
    if (ar) assert(b.r > 1300, 'sidebar on the right in Arabic: ' + JSON.stringify(b)); else assert(b.l < 5, 'sidebar on the left in English: ' + JSON.stringify(b));
    await page.locator('.adm-side-head .adm-only-wide').click();
    await page.waitForTimeout(400);
    const w = await page.locator('.adm-side').evaluate(el => el.getBoundingClientRect().width);
    assert(w < 80, 'sidebar collapses to icons: ' + w);
  });
}

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} admin journeys passed`);
process.exit(failed.length ? 1 : 0);
