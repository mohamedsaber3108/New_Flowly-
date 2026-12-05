/* Browser Back journeys (matrix TST-07 / FUX-01). Offline: serves the built site itself (no API, no database).

   cd frontend && pnpm exec vite build --config portable/vite.config.ts   (writes frontend/ec2-dist/public)
   node e2e/back.mjs
   Optional: CHROME_PATH (Chrome/Chromium binary; default is the Playwright Chromium in ~/.cache/ms-playwright),
   PLAYWRIGHT_CORE (path to a playwright-core folder if e2e/node_modules is not installed), DIST (built folder).
   Cases: (1) Back from a service page, (2) Back after changing the /services?group= filter, (2b) All solutions,
   (3) browser Back through every wizard step (0-4) and out, (3b) the in-page Back buttons, (4) Back on /team,
   (5) one Back after a successful submit leaves the wizard, (6) reload mid-wizard then Forward does not skip steps.
   English and Arabic (language is a browser setting, so each case runs twice).
   No fixed sleeps: every wait is on a real address, element or page event, with a 5 s limit. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium} = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.env.DIST || path.join(here, '..', 'frontend', 'ec2-dist', 'public'));
const executablePath = process.env.CHROME_PATH || '/home/ec2-user/.cache/ms-playwright/chromium-1194/chrome-linux/chrome';
assert(fs.existsSync(executablePath), 'Chrome/Chromium not found at ' + executablePath + '; set CHROME_PATH');
assert(fs.existsSync(path.join(dist, 'index.html')), 'Build first: ' + dist);

const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.json': 'application/json'};
// Same shape as production: files from the build, any other page path gets index.html. /api answers 404 (offline),
// except POST /api/requests, which answers like a saved request so the success view can be tested.
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/api/requests') {
    req.resume();
    res.writeHead(200, {'Content-Type': 'application/json'});
    return res.end('{"reference":"FL-TEST-0001"}');
  }
  if (url.pathname.startsWith('/api/')) { res.writeHead(404, {'Content-Type': 'application/json'}); return res.end('{"error":"offline"}'); }
  const file = path.join(dist, path.normalize(url.pathname));
  const target = file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(dist, 'index.html');
  res.writeHead(200, {'Content-Type': mime[path.extname(target)] || 'application/octet-stream'});
  fs.createReadStream(target).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});

const results = [];
// ONLY=<part of a journey name> runs just the matching journeys; REPEAT=<n> runs the whole set n times (flake hunting).
async function journey(name, lang, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}});
  await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
  const page = await ctx.newPage();
  const label = `${name} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
  try { await fn(page, lang); results.push([label, true]); console.log('PASS ' + label); }
  catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n')[0]); }
  await ctx.close();
}
const where = page => { const u = new URL(page.url()); return u.pathname + u.search; };
// Poll a real condition (address, element, text) until it holds; fail with the message after 5 s.
async function until(fn, msg, ms = 5000) {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end) {
    try { if (await fn()) return; last = ''; } catch (e) { last = ' (' + String(e.message).split('\n')[0] + ')'; }
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('Timed out: ' + msg + last);
}
const isAt = (page, p, msg) => until(() => where(page) === p, msg || ('address is ' + p + ', now ' + where(page)));
const classOf = (loc) => loc.getAttribute('class');
// goBack/goForward throw on a real error; they return null when the move stays inside the page (that is not an error).
const back = page => page.goBack({waitUntil: 'commit'});
const forward = page => page.goForward({waitUntil: 'commit'});
// Wizard helpers. FLW-FUX-02: the current step is the side list item with aria-current="step" (language neutral; the
// counter is now text such as "Step 2 of 5: Your goals"), and the counter must name the same number.
const currentStep = page => page.locator('.wizard-steps li').evaluateAll(lis => lis.findIndex(li => li.getAttribute('aria-current') === 'step'));
const stepIs = (page, n) => until(async () => (await currentStep(page)) === n &&
  (await page.locator('.wizard-counter').innerText()).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).includes(String(n + 1)),
  'wizard shows step ' + n);
const cont = page => page.locator('.wizard-controls button.button.primary');
const inPageBack = page => page.locator('.wizard-controls button.text-button');
async function openWizard(page) {
  await page.goto(BASE + '/services', {waitUntil: 'networkidle'});
  await page.goto(BASE + '/start', {waitUntil: 'networkidle'});
  await stepIs(page, 0);
}
// Drive the wizard forward with Continue until it shows step n (0-4). Fills what steps 1 and 2 require.
async function toStep(page, n) {
  for (let s = await currentStep(page); s < n; s++) {
    // goals are kept after a reload now (FLW-FUX-02): click one only when none is chosen, so a kept one is not undone
    if (s === 1 && !(await page.locator('.goal-choice[aria-pressed="true"]').count())) await page.locator('.goal-choice').first().click();
    if (s === 2) await page.locator('textarea[name="requirements"]').fill('We track orders in spreadsheets and prepare reports by hand.');
    await cont(page).click();
    await stepIs(page, s + 1);
  }
}

for (let round = 0; round < Math.max(1, Number(process.env.REPEAT) || 1); round++)
for (const lang of ['en', 'ar']) {
  await journey('1 Back from a service page returns to the list', lang, async page => {
    await page.goto(BASE + '/services?group=ai', {waitUntil: 'networkidle'});
    await page.locator('a.service-card').first().click();
    await page.waitForURL(/\/services\/[a-z-]+$/);
    await back(page);
    await isAt(page, '/services?group=ai');
    assert.equal(await page.locator('.filter-tabs .selected').count(), 1);
    assert.equal(await page.locator('html').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
  });

  await journey('2 Back after changing the service filter goes to the previous filter', lang, async page => {
    await page.goto(BASE + '/services', {waitUntil: 'networkidle'});
    const tabs = page.locator('.filter-tabs button');
    await tabs.nth(1).click(); // first group
    await until(() => where(page).startsWith('/services?group='), 'first group in address');
    const first = where(page);
    await tabs.nth(2).click(); // second group
    await until(() => where(page) !== first, 'second group in address');
    await back(page);
    await isAt(page, first, 'first Back shows the first group');
    await until(async () => (await classOf(tabs.nth(1))) === 'selected', 'first group tab is selected again');
    await back(page);
    await isAt(page, '/services', 'second Back reaches the unfiltered list');
    await until(async () => (await classOf(tabs.nth(0))) === 'selected', 'All solutions is selected');
    await forward(page);
    await isAt(page, first, 'Forward returns to the first group');
  });

  await journey('2b Back after choosing All solutions again', lang, async page => {
    await page.goto(BASE + '/services?group=ai', {waitUntil: 'networkidle'});
    await page.locator('.filter-tabs button').nth(0).click();
    await isAt(page, '/services', 'All solutions shows in the address');
    await back(page);
    await isAt(page, '/services?group=ai');
    await until(async () => (await classOf(page.locator('.filter-tabs button').nth(1))) === 'selected', 'group tab selected');
  });

  await journey('3 Browser Back goes through wizard steps 4, 3, 2, 1, 0 and then leaves', lang, async page => {
    await openWizard(page);
    await toStep(page, 4);
    for (const s of [3, 2, 1, 0]) { await back(page); await stepIs(page, s); assert.equal(where(page), '/start'); }
    await back(page);
    await isAt(page, '/services', 'Back from step 0 leaves the wizard');
    // Forward into another document can be served from the back-forward cache, and then goForward() sometimes waits
    // for a navigation event that never comes (the old 30 s timeout). Start the move from the page and wait for the
    // state it must produce instead: the address and the wizard at step 0 (aria-current set by the popstate handler).
    await page.evaluate(() => { setTimeout(() => history.forward(), 0); });
    await isAt(page, '/start', 'Forward returns to the wizard');
    await stepIs(page, 0);
  });

  await journey('3b In-page Back buttons move one step like the browser Back', lang, async page => {
    await openWizard(page);
    await toStep(page, 4);
    await inPageBack(page).click(); await stepIs(page, 3); // the step 4 form has its own Back button
    await inPageBack(page).click(); await stepIs(page, 2);
    await back(page); await stepIs(page, 1); // browser Back after in-page Back stays in step
    await forward(page); await stepIs(page, 2);
    assert.equal(where(page), '/start');
  });

  // PR #28 moved the old /team address to /admin and replaces the history entry (so Back never lands on a page that
  // only redirects). The check keeps the same promise: one Back returns to the page before, Forward returns.
  await journey('4 Back on /team returns to the page before, Forward returns', lang, async page => {
    await page.goto(BASE + '/about', {waitUntil: 'networkidle'});
    await page.goto(BASE + '/team', {waitUntil: 'networkidle'});
    await isAt(page, '/admin');
    await page.waitForSelector('h1,h2');
    await back(page);
    await isAt(page, '/about');
    await page.locator('h1').first().waitFor();
    await forward(page);
    await isAt(page, '/admin');
    await until(async () => (await page.locator('input').count()) > 0, 'sign-in form is back');
  });

  await journey('5 One Back after a successful submit leaves the wizard', lang, async page => {
    await openWizard(page);
    await toStep(page, 4);
    await page.locator('input[name="name"]').fill('Test User');
    await page.locator('input[name="email"]').fill('test@example.com');
    await page.locator('input[name="organization"]').fill('Test Co');
    await page.locator('.consent input').check();
    await page.locator('form button[type="submit"]').click();
    await page.locator('.success-page').waitFor();
    assert.equal(await page.locator('.wizard-main').count(), 0, 'success view replaces the wizard');
    assert.equal(where(page), '/start');
    await back(page);
    await isAt(page, '/services', 'ONE Back after success leaves the wizard');
  });

  await journey('6 Reload mid-wizard then Forward does not skip to a later step', lang, async page => {
    await openWizard(page);
    await toStep(page, 3);
    await back(page); await stepIs(page, 2);
    await back(page); await stepIs(page, 1);
    await page.reload({waitUntil: 'networkidle'});
    await stepIs(page, 0); // a reload restarts the wizard at step 0
    // Mark the next popstate so the test waits for the Forward move instead of sleeping.
    await page.evaluate(() => { window.__popped = false; window.addEventListener('popstate', () => { window.__popped = true; }); });
    await forward(page);
    await until(() => page.evaluate(() => window.__popped), 'Forward reached the page');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); // let React draw
    await stepIs(page, 0); // still step 0: the unchecked later steps are not shown
    assert.equal(await page.locator('textarea[name="requirements"]').count(), 0);
    await toStep(page, 2); // the normal path still works, and its checks still run
    // FLW-FUX-02 keeps the typed text across the reload, so make it too short to prove the step check still runs
    await page.locator('textarea[name="requirements"]').fill('too short');
    await cont(page).click();
    await page.locator('.error-summary').waitFor();
    await stepIs(page, 2);
  });
}

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} Back journeys passed`);
process.exit(failed.length ? 1 : 0);
