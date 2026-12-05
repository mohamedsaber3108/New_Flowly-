/* Pipeline lanes on /admin/leads (FLW-UI-02). Offline: serves the built site and a small fake of the staff API
   (only the routes the leads page uses), so nothing here needs Django or a database.

   cd frontend && ./node_modules/.bin/vite build --config portable/vite.config.ts && cd .. && node e2e/lanes.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST, AXE (path to axe.min.js).
   Checks (English and Arabic): a Table/Lanes toggle (keyboard, URL, Back); one lane per real status; every lane number is
   the count of the cards in it and every card is a real row; empty lanes say so; a card opens the same detail by keyboard;
   the page says so when the list holds more rows than were loaded; Arabic lanes run right to left; reduced motion turns
   the card animation and transition off; axe finds 0 critical or serious problems in light and dark. */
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
const axePath = process.env.AXE || path.join(here, '..', 'frontend', 'node_modules', 'axe-core', 'axe.min.js');
const axeSource = fs.existsSync(axePath) ? fs.readFileSync(axePath, 'utf8') : '';

// ---- fake staff API (only what the leads page reads) ------------------------------------------------------------------
const STATUSES = ['pending_review', 'in_review', 'confirmed'];
const make = n => Array.from({length: n}, (_, i) => ({reference: `FLW-20261104-${(i + 1).toString(16).toUpperCase().padStart(8, '0')}`,
  name: `Person ${i + 1}`, organization: `Org ${i + 1}`, email: `p${i + 1}@example.test`, status: STATUSES[i % 3],
  created_at: new Date(Date.UTC(2026, 10, 1 + (i % 20), 9, 0)).toISOString(), quote_status: i % 5 === 0 ? 'sent' : 'none', source: 'direct',
  next_follow_up: null, first_reply_at: null}));
const SMALL = make(25), BIG = make(130);
let big = false, unknown = false, lastLeads = '';
const ok = data => ({status: 200, body: {success: true, data, message: '', errors: null}});
function api(url) {
  const p = url.pathname, q = url.searchParams, all = big ? BIG : SMALL;
  if (p === '/api/v1/admin/leads/') {
    lastLeads = url.search;
    const size = Math.min(100, Number(q.get('page_size') || 20)), page = Number(q.get('page') || 1);
    // Newest first unless another key is asked for (like the real API). With "unknown" on, the first row carries a status
    // the page has never heard of (a newer server): e2e only, the app itself shows whatever the API sends.
    const ord = q.get('ordering') || '-created_at', key = ord.replace(/^-/, ''), sign = ord.startsWith('-') ? -1 : 1;
    const rows = all.map(r => unknown && r.reference.endsWith('01') ? {...r, status: 'on_hold'} : r)
      .sort((a, b) => String(a[key]).localeCompare(String(b[key])) * sign || a.reference.localeCompare(b.reference));
    return ok({count: rows.length, page, total_pages: Math.max(1, Math.ceil(rows.length / size)), results: rows.slice((page - 1) * size, page * size)});
  }
  const m = p.match(/^\/api\/v1\/admin\/requests\/(FLW-[A-Z0-9-]+)\/$/);
  if (m) {
    const r = all.find(x => x.reference === m[1]);
    return r ? ok({...r, kind: 'discovery', audience: 'business', details: {requirements: 'Connect inventory.'}, internal_note: '', assigned_to: null, appointment: null,
      events: [{event_type: 'submitted', status: r.status, actor: null, created_at: r.created_at}]}) : {status: 404, body: {success: false, data: null, message: 'Not found.', errors: null}};
  }
  return null;
}
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json'};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const cookie = /sid=(\w+)/.exec(req.headers.cookie || '')?.[1] || '';
  const send = (status, body, headers = {}) => { res.writeHead(status, {'Content-Type': 'application/json', 'X-Request-ID': 'req-lanes', ...headers}); res.end(JSON.stringify(body)); };
  if (url.pathname === '/__big') { big = url.searchParams.get('on') === '1'; return send(200, {big}); }
  if (url.pathname === '/__unknown') { unknown = url.searchParams.get('on') === '1'; return send(200, {unknown}); }
  if (url.pathname === '/__last') return send(200, {leads: lastLeads});
  if (url.pathname === '/api/health') return send(200, {sharedAdminToken: false});
  if (url.pathname === '/api/v1/auth/login/') {
    let raw = ''; for await (const c of req) raw += c; const b = JSON.parse(raw || '{}');
    if (b.email !== 'owner@example.test' || b.password !== 'pw-ok-123') return send(401, {success: false, data: null, message: 'Invalid email or password.', errors: {code: 'invalid_credentials'}});
    return send(200, {success: true, data: {session_seconds: 1800, user: {email: b.email, role: 'owner'}}, message: '', errors: null}, {'Set-Cookie': 'sid=owner; Path=/'});
  }
  if (url.pathname === '/api/v1/auth/logout/') return send(200, {success: true, data: null}, {'Set-Cookie': 'sid=; Path=/; Max-Age=0'});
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

// ---- journeys ---------------------------------------------------------------------------------------------------------
const results = [];
async function journey(name, lang, fn, {dark = false, reduced = false, bigList = false, unknownStatus = false} = {}) {
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}, reducedMotion: reduced ? 'reduce' : 'no-preference'});
  await ctx.addInitScript(([l, d]) => { try { localStorage.setItem('flowly-language', l); if (d) localStorage.setItem('flowly-theme', 'dark'); } catch {} }, [lang, dark]);
  const page = await ctx.newPage();
  await page.request.get(BASE + '/__big?on=' + (bigList ? 1 : 0));
  await page.request.get(BASE + '/__unknown?on=' + (unknownStatus ? 1 : 0));
  const label = `${name} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  try { await fn(page, lang); assert.deepEqual(problems, [], 'page errors'); results.push([label, true]); console.log('PASS ' + label); }
  catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).replace(/\s+/g, ' ').slice(0, 500)); }
  await ctx.close();
}
async function signIn(page) {
  await page.goto(BASE + '/admin', {waitUntil: 'networkidle'});
  await page.locator('input[type="email"]').fill('owner@example.test');
  await page.locator('input[type="password"]').fill('pw-ok-123');
  await page.locator('form button.adm-btn.primary').click();
  await page.waitForSelector('.adm-side');
}
async function openLanes(page) {
  await signIn(page);
  await page.goto(BASE + '/admin/leads?view=lanes', {waitUntil: 'networkidle'});
  await page.waitForSelector('.adm-lane');
}
const url = page => { const u = new URL(page.url()); return u.pathname + u.search; };

for (const lang of ['en', 'ar']) {
  const ar = lang === 'ar';

  await journey('toggle: Table is the default, Lanes by keyboard, Back returns to the table', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/leads', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads');
    const buttons = page.locator('.adm-viewtoggle button');
    assert.equal(await buttons.count(), 2);
    assert.equal(await buttons.nth(0).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.adm-lane').count(), 0, 'no lanes in the table view');
    await buttons.nth(1).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.adm-lane');
    assert.match(url(page), /view=lanes/);
    assert.equal(await buttons.nth(1).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.adm-leads').count(), 0, 'no table in the lanes view');
    await page.goBack();
    await page.waitForSelector('.adm-leads');
    assert.doesNotMatch(url(page), /view=/);
  });

  await journey('lanes: one lane per real status, numbers and cards are the real rows', lang, async page => {
    await openLanes(page);
    assert.match((await page.request.get(BASE + '/__last').then(r => r.json())).leads, /page_size=100/);
    const lanes = await page.evaluate(() => [...document.querySelectorAll('.adm-lane')].map(l => ({
      count: l.querySelector('h3 b').textContent.trim(), cards: l.querySelectorAll('.adm-card-lead').length,
      empty: !!l.querySelector('.adm-lane-empty'), refs: [...l.querySelectorAll('.adm-card-lead bdi')].map(b => b.textContent.trim())})));
    assert.equal(lanes.length, 9, 'nine statuses, nine lanes');
    const filled = lanes.filter(l => l.cards > 0);
    assert.deepEqual(filled.map(l => l.cards), [9, 8, 8], 'real counts of the 25 rows (i mod 3)');
    for (const l of lanes) assert.equal(l.count.replace(/[^0-9٠-٩]/g, '').length > 0, true, 'lane has a number');
    assert.equal(lanes.filter(l => l.empty).length, 6, 'six empty lanes say so');
    const refs = lanes.flatMap(l => l.refs);
    assert.equal(refs.length, 25);
    assert.equal(new Set(refs).size, 25, 'every row once');
    const real = new Set(Array.from({length: 25}, (_, i) => `FLW-20261104-${(i + 1).toString(16).toUpperCase().padStart(8, '0')}`));
    for (const r of refs) assert(real.has(r), 'card is a real row: ' + r);
    assert.equal(await page.locator('.adm-note[role=status]').count(), 0, 'no truncation note for 25 of 25');
  });

  await journey('a card opens the detail by keyboard, and the lanes stay', lang, async page => {
    await openLanes(page);
    const region = page.locator('.adm-lanes');
    await region.focus();
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('adm-lanes')), true, 'lane region is focusable');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('adm-card-lead')), true, 'Tab reaches a card');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.adm-detail');
    assert.match(url(page), /ref=FLW-/);
    assert.match(url(page), /view=lanes/);
    assert.equal(await page.locator('.adm-card-lead.active').count(), 1);
    assert.equal(await page.locator('.adm-lane').count(), 9);
  });

  await journey('more rows than loaded: the page says how many are shown', lang, async page => {
    await openLanes(page);
    const note = await page.locator('.adm-note[role=status]').innerText();
    assert(/100/.test(note.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))) && /130/.test(note.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))), 'note: ' + note);
    const cards = await page.locator('.adm-card-lead').count();
    assert.equal(cards, 100);
  }, {bigList: true});

  await journey('direction: ' + (ar ? 'Arabic lanes run right to left' : 'English lanes run left to right'), lang, async page => {
    await openLanes(page);
    assert.equal(await page.locator('html').getAttribute('dir'), ar ? 'rtl' : 'ltr');
    const x = await page.evaluate(() => [...document.querySelectorAll('.adm-lane')].slice(0, 3).map(l => l.getBoundingClientRect().left));
    if (ar) assert(x[0] > x[1] && x[1] > x[2], 'first lane on the right: ' + x.join(','));
    else assert(x[0] < x[1] && x[1] < x[2], 'first lane on the left: ' + x.join(','));
  });

  await journey('motion: cards animate in and lift on hover; reduced motion turns both off', lang, async page => {
    await openLanes(page);
    const m = await page.evaluate(() => { const s = getComputedStyle(document.querySelector('.adm-card-lead')); return {a: s.animationName, t: s.transitionProperty}; });
    assert.equal(m.a, 'adm-lane-in');
    assert.match(m.t, /transform/);
    // The entry animation uses fill-mode backwards, so once it ends it no longer holds the transform and hover can lift.
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'));
    const card = page.locator('.adm-card-lead').first();
    assert.equal(await card.evaluate(e => getComputedStyle(e).transform), 'none', 'at rest');
    await card.hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.adm-card-lead:hover')).transform === 'matrix(1, 0, 0, 1, 0, -2)', null, {timeout: 3000});
    assert.equal(await card.evaluate(e => getComputedStyle(e).transform), 'matrix(1, 0, 0, 1, 0, -2)', 'lifted 2px on hover');
  });

  await journey('lanes always ask for newest first, whatever the table is sorted by', lang, async page => {
    await signIn(page);
    await page.goto(BASE + '/admin/leads?ordering=status', {waitUntil: 'networkidle'});
    await page.waitForSelector('.adm-leads');
    assert.match((await page.request.get(BASE + '/__last').then(r => r.json())).leads, /ordering=status/, 'the table keeps its sort');
    await page.locator('.adm-viewtoggle button').nth(1).click();
    await page.waitForSelector('.adm-lane');
    const last = (await page.request.get(BASE + '/__last').then(r => r.json())).leads;
    assert.match(last, /ordering=-created_at/, 'lanes: ' + last);
    assert.doesNotMatch(last, /ordering=status/);
    assert.match(url(page), /ordering=status/, 'the table sort is kept in the address for when you go back');
  });

  await journey('a status the page does not know gets its own lane, and no request disappears', lang, async page => {
    await openLanes(page);
    const lanes = await page.evaluate(() => [...document.querySelectorAll('.adm-lane')].map(l => ({title: l.querySelector('h3 span').textContent.trim(), cards: l.querySelectorAll('.adm-card-lead').length})));
    assert.equal(lanes.length, 10, 'nine known lanes and one more');
    assert.deepEqual(lanes[9], {title: 'on_hold', cards: 1});
    assert.equal(lanes.reduce((n, l) => n + l.cards, 0), 25, 'every row is in a lane');
  }, {unknownStatus: true});
  await journey('reduced motion: no animation, no transition on the cards', lang, async page => {
    await openLanes(page);
    const m = await page.evaluate(() => { const s = getComputedStyle(document.querySelector('.adm-card-lead')); return {a: s.animationName, t: s.transitionDuration}; });
    assert.equal(m.a, 'none');
    assert.match(m.t, /^0s(, 0s)*$/);
  }, {reduced: true});

  for (const dark of [false, true]) {
    await journey(`axe: 0 critical or serious problems in the lanes, ${dark ? 'dark' : 'light'} theme`, lang, async page => {
      if (!axeSource) throw new Error('axe-core not found at ' + axePath + ' (not run)');
      await openLanes(page);
      assert.equal(await page.locator('html').getAttribute('data-theme') === 'dark', dark, 'theme applied');
      await page.waitForTimeout(400); // the card entrance animation is about 250 ms; axe reads settled colours
      await page.evaluate(axeSource);
      const r = await page.evaluate(() => axe.run('#adm-main'));
      const bad = r.violations.filter(v => ['critical', 'serious'].includes(v.impact)).map(v => v.id + ' ' + v.nodes.length + ' ' + v.nodes[0].html.slice(0, 90));
      assert.equal(bad.join(' | '), '');
    }, {dark});
  }
}

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} lanes checks passed`);
process.exit(failed.length ? 1 : 0);
