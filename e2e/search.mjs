/* Arabic-aware service search on /services (FLW-NEW-02, matrix NEW-09). Offline: serves the built site.

   cd frontend && pnpm exec vite build --config portable/vite.config.ts && cd .. && node e2e/search.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST.
   English and Arabic page: Arabic variants (tashkeel, alef forms, ta marbuta as ha, tatweel) find the same services as
   the plain spelling; an English word and an Arabic word together find a service; a word that is nowhere shows the
   empty state in the page language; the typed query never goes in the address; the group filter still pushes the
   address and Back undoes it (PR #25) while a query is typed. */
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
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf'};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) { res.writeHead(404, {'Content-Type': 'application/json'}); return res.end('{}'); }
  const file = path.join(dist, path.normalize(url.pathname));
  const target = file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(dist, 'index.html');
  res.writeHead(200, {'Content-Type': mime[path.extname(target)] || 'application/octet-stream'}); fs.createReadStream(target).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});

async function until(fn, msg, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 50)); } throw new Error('Timed out: ' + msg); }
const cards = page => page.locator('.catalog-grid a.service-card').evaluateAll(as => as.map(a => a.getAttribute('href')));
const where = page => { const u = new URL(page.url()); return u.pathname + u.search; };
async function search(page, q) {
  const box = page.locator('.search-box input');
  await box.fill(q);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  return cards(page);
}
const results = [];
async function journey(name, lang, fn) {
  const ctx = await browser.newContext({viewport: {width: 1280, height: 900}});
  await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
  const page = await ctx.newPage();
  const problems = []; page.on('pageerror', e => problems.push(e.message));
  const label = `${name} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
  try { await page.goto(BASE + '/services', {waitUntil: 'networkidle'}); await page.waitForSelector('.catalog-grid a.service-card'); await fn(page, lang); assert.deepEqual(problems, [], 'page errors'); results.push([label, true]); console.log('PASS ' + label); }
  catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n')[0].slice(0, 300)); }
  await ctx.close();
}

for (const lang of ['en', 'ar']) {
  await journey('Arabic spellings find the same services', lang, async page => {
    const plain = await search(page, 'الذكاء الاصطناعي');
    assert(plain.includes('/services/ai-customer-support') && plain.length >= 3, 'plain spelling: ' + plain);
    for (const q of ['الذَّكَاءُ الاصْطِنَاعِيّ', 'الذكاء الإصطناعي', 'الذكـــاء الأصطناعي']) assert.deepEqual(await search(page, q), plain, q);
    assert((await search(page, 'اداره المبيعات العقاريه')).includes('/services/real-estate'), 'ادارة / اداره finds إدارة');
    assert((await search(page, 'منصه تسويق')).includes('/services/wl-marketing'), 'ta marbuta as ha');
    assert((await search(page, 'حتي تبدأ')).includes('/services/bi-analytics'), 'alef maqsura as ya');
  });

  await journey('both languages at once, and the empty state in the page language', lang, async page => {
    assert((await search(page, 'erp المخزون')).includes('/services/ai-erp'), 'English + Arabic words');
    assert((await search(page, 'DEVOPS')).includes('/services/cloud-devops'), 'case does not matter');
    assert.deepEqual(await search(page, 'zzqq'), [], 'no match');
    await page.locator('.empty-state h3').waitFor();
    assert.equal(await page.locator('.empty-state h3').innerText(), lang === 'ar' ? 'نجرّب بطريقة أخرى.' : 'Let’s try another way.');
    assert.match(await page.locator('.catalog-tools > span').innerText(), /^0 /, 'the count says 0');
    await search(page, '');
    assert((await cards(page)).length >= 40, 'clearing the box shows every service again');
  });

  await journey('the query stays out of the address; the group filter still pushes it and Back works', lang, async page => {
    await search(page, 'الذكاء');
    assert.equal(where(page), '/services', 'typing changes no address');
    await page.locator('.filter-tabs button').nth(1).click(); // first group tab
    await until(() => /^\/services\?group=/.test(where(page)), 'the filter pushes the address');
    assert(!where(page).includes('الذكاء') && !decodeURIComponent(page.url()).includes('الذكاء'), 'the query is not in the address');
    const filtered = await cards(page);
    assert(filtered.length >= 1, 'group + query still shows matches');
    await page.goBack({waitUntil: 'commit'});
    await until(() => where(page) === '/services', 'Back undoes the filter');
    await until(async () => (await page.locator('.filter-tabs .selected').innerText()).length > 0 && (await page.locator('.filter-tabs button').nth(0).getAttribute('class')) === 'selected', 'All solutions is selected again');
  });
}

await browser.close();
server.close();
const passed = results.filter(r => r[1]).length;
console.log(`\n${passed}/${results.length} search journeys passed`);
process.exit(passed === results.length ? 0 : 1);
