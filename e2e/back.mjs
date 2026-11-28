/* Browser Back journeys (matrix TST-07 / FUX-01). Offline: serves the built site itself (no API, no database).

   cd frontend && pnpm exec vite build --config portable/vite.config.ts   (writes frontend/ec2-dist/public)
   node e2e/back.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core folder if e2e/node_modules is not installed),
   DIST (built folder).
   Cases: (1) Back from a service page, (2) Back after changing the /services?group= filter, (3) Back inside the
   intake wizard, (4) Back on /team. English and Arabic (language is a browser setting, so each case runs twice). */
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

const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.json': 'application/json'};
// Same shape as production: files from the build, any other page path gets index.html. /api answers 404 (offline).
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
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
async function journey(name, lang, fn) {
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}});
  await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
  const page = await ctx.newPage();
  const label = `${name} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
  try { await fn(page); results.push([label, true]); console.log('PASS ' + label); }
  catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n')[0]); }
  await ctx.close();
}
const where = page => { const u = new URL(page.url()); return u.pathname + u.search; };
const settle = page => page.waitForTimeout(400);
async function back(page) { await page.goBack({waitUntil: 'commit'}).catch(() => {}); await settle(page); }

for (const lang of ['en', 'ar']) {
  const html = page => page.locator('html');
  await journey('1 Back from a service page returns to the list', lang, async page => {
    await page.goto(BASE + '/services?group=ai', {waitUntil: 'networkidle'});
    await page.locator('a.service-card').first().click();
    await page.waitForURL(/\/services\/[a-z-]+$/);
    await back(page);
    assert.equal(where(page), '/services?group=ai');
    assert.equal(await page.locator('.filter-tabs .selected').count(), 1);
    assert.equal(await html(page).getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
  });

  await journey('2 Back after changing the service filter goes to the previous filter', lang, async page => {
    await page.goto(BASE + '/services', {waitUntil: 'networkidle'});
    const tabs = page.locator('.filter-tabs button');
    await tabs.nth(1).click(); // first group
    await tabs.nth(2).click(); // second group
    const second = where(page);
    assert.match(second, /\?group=/);
    await back(page);
    assert.match(where(page), /^\/services\?group=/);
    assert.notEqual(where(page), second, 'URL did not change on Back');
    assert.equal(await tabs.nth(1).getAttribute('class'), 'selected', 'first group tab is selected again');
    await back(page);
    assert.equal(where(page), '/services', 'second Back reaches the unfiltered list');
    assert.equal(await tabs.nth(0).getAttribute('class'), 'selected', 'All solutions is selected');
    await page.goForward({waitUntil: 'commit'}).catch(() => {}); await settle(page);
    assert.match(where(page), /^\/services\?group=/);
  });

  await journey('2b Back after choosing All solutions again', lang, async page => {
    await page.goto(BASE + '/services?group=ai', {waitUntil: 'networkidle'});
    await page.locator('.filter-tabs button').nth(0).click();
    assert.equal(where(page), '/services', 'All solutions shows in the address');
    await back(page);
    assert.equal(where(page), '/services?group=ai');
    assert.equal(await page.locator('.filter-tabs button').nth(1).getAttribute('class'), 'selected');
  });

  await journey('3 Back inside the intake wizard goes one step back, then leaves', lang, async page => {
    await page.goto(BASE + '/services', {waitUntil: 'networkidle'});
    await page.goto(BASE + '/start', {waitUntil: 'networkidle'});
    const stepOf = () => page.locator('.wizard-steps li.active, li.active').first().innerText();
    const first = await stepOf();
    const cont = page.locator('button.button.primary').first();
    await cont.click(); // step 1
    await page.locator('.goal-choice').first().click();
    await cont.click(); // step 2
    assert.notEqual(await stepOf(), first);
    await back(page);
    assert.equal(where(page), '/start', 'still on the wizard after one Back');
    assert.equal(await page.locator('.goal-choice').count() > 0, true, 'step 1 (goals) is shown');
    await back(page);
    assert.equal(where(page), '/start');
    assert.equal(await page.locator('.goal-choice').count(), 0, 'step 0 shown');
    await back(page);
    assert.equal(where(page), '/services', 'third Back leaves the wizard');
  });

  await journey('4 Back on /team returns to the page before, Forward returns', lang, async page => {
    await page.goto(BASE + '/about', {waitUntil: 'networkidle'});
    await page.goto(BASE + '/team', {waitUntil: 'networkidle'});
    await page.waitForSelector('h1,h2');
    await back(page);
    assert.equal(where(page), '/about');
    assert((await page.locator('h1').first().innerText()).length > 3);
    await page.goForward({waitUntil: 'commit'}).catch(() => {}); await settle(page);
    assert.equal(where(page), '/team');
    assert(await page.locator('input[type="password"], input[type="email"], input').count() > 0, 'sign-in form is back');
  });
}

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} Back journeys passed`);
process.exit(failed.length ? 1 : 0);
