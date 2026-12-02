/* Public claims (FLW-FUX-14, matrix FUX-22; register .usam-ops/plan/CLAIMS.md, findings F1-F6, F8).
   Offline, like brand.mjs: serves the built site, no API.
   cd frontend && ./node_modules/.bin/vite build --config portable/vite.config.ts && cd .. && node e2e/claims.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST.
   English and Arabic: the accessibility page names a contact path that exists in the form; the privacy notice names
   every field the form sends (including the referrer page and the UTM tags); FAQ 4 says "no unverified savings or fixed
   delivery promises" in both languages; the home bars are even (decorative, no rising result); the strip heading is
   "Tools we work with". Plus a source check that app/layout.tsx no longer points at the prototype host. */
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
  '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json'};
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
async function check(label, fn) {
  try { await fn(); results.push([label, true]); console.log('PASS ' + label); }
  catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).replace(/\s+/g, ' ').slice(0, 400)); }
}
const text = page => page.locator('main').innerText();

for (const lang of ['en', 'ar']) {
  const ar = lang === 'ar';
  const L = ar ? 'Arabic' : 'English';
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}});
  await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
  const page = await ctx.newPage();

  await check(`F1 accessibility page names a request type the contact form really has [${L}]`, async () => {
    await page.goto(BASE + '/accessibility', {waitUntil: 'networkidle'});
    const body = await text(page);
    const type = ar ? 'استفسار عن مشروع' : 'Project enquiry';
    assert(body.includes(type), 'names ' + type);
    assert(!body.includes(ar ? 'دعم الإتاحة' : 'Accessibility support'), 'no longer names an option that does not exist');
    const href = await page.locator('.trust-actions a').first().getAttribute('href');
    assert.equal(href, '/contact');
    await page.goto(BASE + href, {waitUntil: 'networkidle'});
    const options = await page.locator('select[name="subject"] option').allInnerTexts();
    assert(options.includes(type), 'the contact form offers ' + type + ': ' + options.join(', '));
  });

  await check(`F2 privacy notice names every field the forms send, including referrer and UTM tags [${L}]`, async () => {
    await page.goto(BASE + '/privacy', {waitUntil: 'networkidle'});
    const body = await text(page);
    const words = ar
      ? ['الاسم', 'البريد', 'الجهة', 'المنصب', 'الهاتف', 'الموقع', 'أدواتك الحالية', 'التوقيت', 'الميزانية', 'الاستضافة', 'قطاعك', 'حجم جهتك', 'الإدارة', 'تصنيف البيانات', 'رقم الطرح', 'نوع الطلب', 'الأهداف', 'الخدمات المقترحة', 'موعد الاستشارة', 'لغتك', 'موافقتك', 'جئت منها', 'utm_source', 'utm_medium', 'utm_campaign',
        'صفتك عند التواصل', 'نوع النموذج', 'المنطقة الزمنية', 'مفتاح الطلب', 'رقم عشوائي', 'لمنع حفظ الطلب نفسه مرتين', 'رسالتك وآخر رسائل المحادثة', 'رقم الطلب والبريد']
      : ['name', 'email', 'organization', 'role', 'phone', 'website', 'current tools', 'timeline', 'budget', 'hosting', 'industry', 'organization size', 'department', 'data classification', 'procurement reference', 'request type', 'goals', 'recommended services', 'consultation date', 'language', 'consent', 'page on this site you came from', 'utm_source', 'utm_medium', 'utm_campaign',
        'who you are reaching out as', 'which form you used', 'time zone', 'request key', 'random id', 'stop the same request being saved twice', 'last few messages of the chat', 'request reference and email'];
    const missing = words.filter(w => !body.includes(w));
    assert.deepEqual(missing, [], 'missing in the notice');
  });

  await check(`F3 FAQ 4 says there are no unverified savings or fixed delivery promises [${L}]`, async () => {
    await page.goto(BASE + '/', {waitUntil: 'networkidle'});
    const button = page.locator('.faq > button').nth(3);
    await button.click();
    const answer = await page.locator('.faq.open > p').innerText();
    if (ar) { assert(answer.includes('توفير غير مُثبت'), answer); assert(answer.includes('مواعيد تسليم ثابتة'), answer); }
    else assert(answer.includes('No unverified savings or fixed delivery promises.'), answer);
  });

  await check(`F5 home bars are even: decorative, no rising result [${L}]`, async () => {
    await page.goto(BASE + '/', {waitUntil: 'networkidle'});
    const heights = await page.locator('.growth-bars i').evaluateAll(bars => bars.map(b => b.style.height));
    assert.equal(heights.length, 8);
    assert.equal(new Set(heights).size, 1, 'all the same height: ' + heights.join(','));
    assert.equal(await page.locator('.growth-bars').getAttribute('aria-hidden'), 'true');
  });

  await check(`F8 strip heading is "Tools we work with" [${L}]`, async () => {
    await page.goto(BASE + '/', {waitUntil: 'networkidle'});
    const heading = (await page.locator('.tech-strip > span').innerText()).trim();
    assert.equal(heading.toUpperCase(), ar ? 'أدوات نعمل بها' : 'TOOLS WE WORK WITH');
  });

  await ctx.close();
}

await check('F6 app/layout.tsx uses the real site origin, not the prototype host', async () => {
  const layout = fs.readFileSync(path.join(here, '..', 'frontend', 'app', 'layout.tsx'), 'utf8');
  assert(layout.includes("metadataBase:new URL('https://flowly.usamif.com')"), 'metadataBase');
  assert(!layout.includes('chatgpt.site'), 'no prototype host');
});

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} claim checks passed`);
process.exit(failed.length ? 1 : 0);
