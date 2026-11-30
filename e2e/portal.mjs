/* Customer account portal: no token in browser storage (FLW-SEC-01, matrix SEC-11). Offline.

   node e2e/portal.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file).
   Serves the real portal page (backend/templates/account/portal.html, Django tags filled in) and the real
   backend/static/account/portal.js, plus a small fake of the auth API that behaves like the server: it signs in with
   httpOnly cookies, asks for the CSRF header on every change, rotates on refresh and clears on sign-out. The cookie
   flags of the REAL server are tested in backend/tests/integration/test_customer_cookie.py; here the fake sets the
   same names, paths, HttpOnly and SameSite, but not Secure (plain http on 127.0.0.1).
   Journeys, English and Arabic: (1) old tokens left by an earlier portal are removed on the first load and never
   sent, (2) a full journey (sign in, dashboard, requests, detail, profile save, an expired access cookie that is
   refreshed, sign out) keeps nothing token-like in localStorage or sessionStorage and never sends an Authorization
   header, (3) an old Google link with tokens in the address fragment is dropped, not stored and not sent. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium} = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const backend = path.join(here, '..', 'backend');
const executablePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/home/ec2-user/.cache/ms-playwright/chromium-1194/chrome-linux/chrome'].filter(Boolean).find(fs.existsSync);
assert(executablePath, 'No Chrome/Chromium found; set CHROME_PATH');

const page_html = fs.readFileSync(path.join(backend, 'templates', 'account', 'portal.html'), 'utf8')
  .replace('{% load static %}', '')
  .replace("{% static 'account/portal.css' %}", '/static/account/portal.css')
  .replace("{% static 'account/portal.js' %}", '/static/account/portal.js')
  .replace("{{ google_enabled|yesno:'1,0' }}", '0');
assert(!/{%|{{/.test(page_html), 'every Django tag in the portal page was filled in');

// ---- fake auth API (cookie session, CSRF double submit) ------------------------------------------------------------
const PASSWORD = 'pw-ok-123';
const USER = {email: 'customer@example.test', first_name: 'Mona', last_name: 'Ali', role: 'customer', email_verified: true, avatar: null};
const OLD = {access: 'eyJhbGciOiJIUzI1NiJ9.eyJvbGQiOjF9.OLDACCESSSIG', refresh: 'eyJhbGciOiJIUzI1NiJ9.eyJvbGQiOjJ9.OLDREFRESHSIG'};
let seq = 0, validAccess = new Set(), validRefresh = new Set(), seen = [];
const CSRF = 'csrf' + 'x'.repeat(28);
const cookieOf = (req, name) => (new RegExp('(?:^|; )' + name + '=([^;]*)').exec(req.headers.cookie || '') || [])[1] || '';
const ok = data => ({status: 200, body: {success: true, data, message: '', errors: null}});
const err = (status, message) => ({status, body: {success: false, data: null, message, errors: null}});
function issue() {
  const a = 'A' + (++seq), r = 'R' + seq;
  validAccess.add(a); validRefresh.add(r);
  return [`flowly_customer_access=${a}; HttpOnly; SameSite=Lax; Path=/api/v1/; Max-Age=900`,
    `flowly_customer_refresh=${r}; HttpOnly; SameSite=Lax; Path=/api/v1/auth/; Max-Age=604800`,
    `csrftoken=${CSRF}; SameSite=Strict; Path=/`];
}
const clear = ['flowly_customer_access=; HttpOnly; SameSite=Lax; Path=/api/v1/; Max-Age=0',
  'flowly_customer_refresh=; HttpOnly; SameSite=Lax; Path=/api/v1/auth/; Max-Age=0'];
function api(req, p, body) {
  const signedIn = validAccess.has(cookieOf(req, 'flowly_customer_access'));
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const csrfOk = req.headers['x-csrftoken'] === CSRF && cookieOf(req, 'csrftoken') === CSRF;
  if (p === '/auth/login/') return body.email === USER.email && body.password === PASSWORD ? {...ok({session: 'cookie', user: USER}), cookies: issue()} : err(401, 'Invalid email or password.');
  if (p === '/auth/token/refresh/') {
    const r = cookieOf(req, 'flowly_customer_refresh');
    if (!csrfOk) return err(403, 'CSRF check failed.');
    if (!validRefresh.has(r)) return err(401, 'Token is invalid or expired');
    validRefresh.delete(r);
    return {...ok({session: 'cookie'}), cookies: issue()};
  }
  if (p === '/auth/logout/') {
    if (!csrfOk) return err(403, 'CSRF check failed.');
    validRefresh.delete(cookieOf(req, 'flowly_customer_refresh'));
    return {...ok(null), cookies: clear};
  }
  if (!signedIn) return err(401, 'Authentication credentials were not provided.');
  if (unsafe && !csrfOk) return err(403, 'CSRF check failed.');
  if (p === '/users/me/' && req.method === 'GET') return ok(USER);
  if (p === '/users/me/' && req.method === 'PATCH') { Object.assign(USER, body); return {...ok(USER), body: {success: true, data: USER, message: 'Profile updated.', errors: null}}; }
  if (p === '/dashboard/') return ok({total_requests: 1, open_requests: 1, next_appointment: null, recent: [{reference: 'FLW-1', kind: 'discovery', status: 'in_review', created_at: '2026-11-01T09:00:00Z'}]});
  if (p.startsWith('/requests/mine/FLW-1')) return ok({reference: 'FLW-1', kind: 'discovery', status: 'in_review', organization: 'Org', appointment: null, events: [{event_type: 'submitted', status: 'pending_review', created_at: '2026-11-01T09:00:00Z'}]});
  if (p.startsWith('/requests/mine/')) return ok({count: 1, results: [{reference: 'FLW-1', organization: 'Org', kind: 'discovery', status: 'in_review', created_at: '2026-11-01T09:00:00Z'}]});
  return err(404, 'Not found.');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let raw = ''; for await (const c of req) raw += c;
  if (url.pathname === '/__expire') { validAccess = new Set(); res.writeHead(204); return res.end(); } // the 15 min ran out
  if (url.pathname.startsWith('/api/')) {
    seen.push({method: req.method, url: req.url, auth: req.headers.authorization || '', body: raw, cookie: req.headers.cookie || ''});
    let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch { /* not JSON */ }
    const r = url.pathname.startsWith('/api/v1/') ? api(req, url.pathname.slice(7), body) : err(404, 'Not found.');
    res.writeHead(r.status, {'Content-Type': 'application/json', ...(r.cookies ? {'Set-Cookie': r.cookies} : {})});
    return res.end(JSON.stringify(r.body));
  }
  if (url.pathname.startsWith('/static/account/')) {
    const file = path.join(backend, 'static', 'account', path.basename(url.pathname));
    if (fs.existsSync(file)) { res.writeHead(200, {'Content-Type': file.endsWith('.css') ? 'text/css' : 'text/javascript'}); return fs.createReadStream(file).pipe(res); }
  }
  if (url.pathname === '/account/') { res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}); return res.end(page_html); }
  res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}); res.end('<!doctype html><title>blank</title>');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});

// ---- helpers ------------------------------------------------------------------------------------------------------
// Anything that looks like a token: a JWT, our old keys, or a value that is one of the tokens the server handed out.
const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;
async function storageProblems(page) {
  const dump = await page.evaluate(() => {
    const read = s => { const o = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } return o; };
    return {local: read(localStorage), session: read(sessionStorage)};
  });
  const issued = [...validAccess, ...validRefresh, ...Array.from({length: seq}, (_, i) => ['A' + (i + 1), 'R' + (i + 1)]).flat()];
  const bad = [];
  for (const [where, store] of Object.entries(dump)) for (const [k, v] of Object.entries(store)) {
    if (/token|access|refresh|jwt|bearer|auth|session/i.test(k) || JWT.test(v || '') || issued.includes(v)) bad.push(`${where}:${k}=${String(v).slice(0, 40)}`);
  }
  return bad;
}
const noStoredToken = async (page, when) => assert.deepEqual(await storageProblems(page), [], 'token-like value in browser storage ' + when);
const noAuthHeader = () => assert.deepEqual(seen.filter(s => s.auth).map(s => s.method + ' ' + s.url), [], 'no request carries an Authorization header');
const oldTokenSent = () => seen.filter(s => [s.url, s.auth, s.body, s.cookie].some(x => x.includes(OLD.access) || x.includes(OLD.refresh) || x.includes('OLDACCESSSIG')));
async function until(check, what, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); } throw new Error('Timed out: ' + what); }

const results = [];
async function journey(name, lang, fn) {
  seq = 0; validAccess = new Set(); validRefresh = new Set(); seen = []; USER.first_name = 'Mona';
  const ctx = await browser.newContext({viewport: {width: 1280, height: 900}});
  const page = await ctx.newPage();
  const problems = []; page.on('pageerror', e => problems.push(e.message));
  page.on('dialog', d => d.accept());
  const label = `${name} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
  try {
    await page.goto(BASE + '/blank', {waitUntil: 'load'});
    await page.evaluate(l => localStorage.setItem('flowly-language', l), lang);
    await fn(page, ctx);
    assert.deepEqual(problems, [], 'page errors');
    results.push([label, true]); console.log('PASS ' + label);
  } catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n').slice(0, 3).join(' | ')); }
  await ctx.close();
}
async function signIn(page) {
  await page.locator('#email').fill(USER.email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#app form button.primary').click();
  await until(() => page.evaluate(() => location.hash === '#dashboard' && !!document.querySelector('.stats')), 'dashboard after sign-in');
}

for (const lang of ['en', 'ar']) {
  await journey('old tokens from an earlier portal are removed on the first load and never sent', lang, async page => {
    await page.evaluate(o => {
      localStorage.setItem('flowly-access', o.access); localStorage.setItem('flowly-refresh', o.refresh);
      sessionStorage.setItem('flowly-access', o.access); sessionStorage.setItem('flowly-refresh', o.refresh);
    }, OLD);
    await page.goto(BASE + '/account/', {waitUntil: 'networkidle'});
    await page.waitForSelector('#email');
    await noStoredToken(page, 'after the first load');
    assert.equal(await page.evaluate(() => localStorage.getItem('flowly-language')), lang, 'the language setting is kept');
    assert.deepEqual(oldTokenSent(), [], 'the old token went nowhere');
    noAuthHeader();
    await page.reload({waitUntil: 'networkidle'});
    await noStoredToken(page, 'after a reload');
  });

  await journey('full journey keeps no token in browser storage and sends no Authorization header', lang, async (page, ctx) => {
    // the browser of a customer who used the old portal before the deploy: tokens are still in localStorage
    await page.evaluate(o => { localStorage.setItem('flowly-access', o.access); localStorage.setItem('flowly-refresh', o.refresh); }, OLD);
    await page.goto(BASE + '/account/', {waitUntil: 'networkidle'});
    await page.waitForSelector('#email');
    await noStoredToken(page, 'after the first load, before sign-in');
    noAuthHeader();
    await signIn(page);
    await noStoredToken(page, 'after sign-in');
    const jar = await ctx.cookies(); // all paths (the session cookie lives on /api/v1/, not on /)
    const access = jar.find(c => c.name === 'flowly_customer_access');
    assert(access && access.httpOnly, 'the session is an httpOnly cookie');
    assert.equal(await page.evaluate(() => document.cookie.includes('flowly_customer')), false, 'the page script cannot read it');
    await page.goto(BASE + '/account/#requests'); await page.waitForSelector('#app table');
    await page.locator('#app a[href="#request/FLW-1"]').click(); await page.waitForSelector('.timeline li');
    await noStoredToken(page, 'after the request pages');
    await page.goto(BASE + '/account/#profile'); await page.waitForSelector('#first_name');
    await page.locator('#first_name').fill('Mariam');
    await page.locator('#app form').first().locator('button.primary').click();
    await page.waitForSelector('#app .msg.ok');
    const patch = seen.find(s => s.method === 'PATCH');
    assert(patch && patch.body.includes('Mariam'), 'the profile change reached the server with the CSRF header');
    // the 15-minute access cookie ran out: the page refreshes through the cookie (with the CSRF header) and goes on
    await page.request.get(BASE + '/__expire');
    await page.goto(BASE + '/account/#requests'); await page.waitForSelector('#app table');
    assert(seen.some(s => s.url.endsWith('/auth/token/refresh/') && s.method === 'POST'), 'the session was refreshed');
    await noStoredToken(page, 'after a refresh');
    // two calls that get a 401 at the same time share ONE refresh (a second rotation would use a blacklisted token)
    await page.request.get(BASE + '/__expire');
    const before = seen.filter(s => s.url.endsWith('/auth/token/refresh/')).length;
    await page.evaluate(() => { location.hash = '#dashboard'; setTimeout(() => { location.hash = '#request/FLW-1'; }, 0); });
    await page.waitForSelector('.timeline li');
    await until(async () => seen.filter(s => s.url.startsWith('/api/v1/') && !s.url.includes('/auth/')).length > 0, 'calls done');
    assert.equal(seen.filter(s => s.url.endsWith('/auth/token/refresh/')).length - before, 1, 'one refresh for two 401s');
    assert.equal(await page.locator('#email').count(), 0, 'still signed in after the parallel refresh');
    assert.deepEqual(oldTokenSent(), [], 'the old token went nowhere');
    await page.locator('#nav button').click();
    await page.waitForSelector('#email');
    assert(seen.some(s => s.url.endsWith('/auth/logout/')), 'sign-out called the server');
    assert.equal((await ctx.cookies()).filter(c => c.name.startsWith('flowly_customer')).length, 0, 'sign-out cleared the cookies');
    await noStoredToken(page, 'after sign-out');
    noAuthHeader();
  });

  await journey('an old Google link with tokens in the fragment is dropped, not stored and not sent', lang, async page => {
    await page.goto(BASE + `/account/#access=${OLD.access}&refresh=${OLD.refresh}`, {waitUntil: 'networkidle'});
    await page.waitForSelector('#email');
    assert.equal(await page.evaluate(() => location.hash.includes('access=')), false, 'the tokens left the address bar');
    await noStoredToken(page, 'after an old Google link');
    assert.deepEqual(oldTokenSent(), [], 'the old token went nowhere');
    noAuthHeader();
  });
}

await browser.close();
server.close();
const passed = results.filter(r => r[1]).length;
console.log(`\n${passed}/${results.length} portal journeys passed`);
process.exit(passed === results.length ? 0 : 1);
