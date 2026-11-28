/* Brand checks (FLW-UI-01 part 2). Offline, like back.mjs: serves the built site, no API.
   cd frontend && pnpm exec vite build --config portable/vite.config.ts && cd .. && node e2e/brand.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST.
   Checks on every main route: the USAM logo img (alt "USAM", loaded, header and footer); in Arabic: Readex Pro is the
   body family and is loaded, no other Arabic family, body line-height 1.7, no letter-spacing on headings; no Google Fonts link. */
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

const routes = ['/', '/services', '/services/ai-erp', '/industries', '/government', '/about', '/approach', '/engagement',
  '/insights', '/start', '/consultation', '/contact', '/status', '/privacy', '/team'];
const results = [];
for (const lang of ['en', 'ar']) {
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}});
  await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
  const page = await ctx.newPage();
  for (const route of routes) {
    const label = `${route} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
    try {
      await page.goto(BASE + route, {waitUntil: 'networkidle'});
      await page.waitForSelector('h1,h2');
      const logos = page.locator('img[alt="USAM"]');
      assert(await logos.count() >= 2, 'logo in header and footer');
      for (const img of await logos.all()) {
        assert(await img.evaluate(i => i.complete && i.naturalWidth > 0), 'logo image loaded');
        assert(await img.getAttribute('width') && await img.getAttribute('height'), 'logo has width and height');
      }
      assert.equal(await page.locator('link[href*="fonts.googleapis"], link[href*="fonts.gstatic"]').count(), 0, 'no Google Fonts link');
      if (lang === 'ar') {
        const info = await page.evaluate(async () => {
          await document.fonts.ready;
          const body = getComputedStyle(document.body);
          const h = document.querySelector('h1,h2');
          return {family: body.fontFamily, lh: body.lineHeight, fs: body.fontSize, ls: getComputedStyle(h).letterSpacing,
            loaded: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/"/g, ''))};
        });
        assert(info.family.startsWith('"Readex Pro"') || info.family.startsWith('Readex Pro'), 'body family: ' + info.family);
        assert(!/Noto|Tajawal|Cairo/.test(info.family), 'one Arabic family: ' + info.family);
        assert(info.loaded.includes('Readex Pro'), 'Readex Pro loaded: ' + info.loaded.join(','));
        assert(Math.abs(parseFloat(info.lh) / parseFloat(info.fs) - 1.7) < 0.02, 'body line-height 1.7, got ' + info.lh);
        assert(info.ls === 'normal' || parseFloat(info.ls) === 0, 'heading letter-spacing ' + info.ls);
      } else {
        const fam = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
        assert(fam.includes('Inter Tight'), 'English body family: ' + fam);
      }
      results.push([label, true]); console.log('PASS ' + label);
    } catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n')[0]); }
  }
  await ctx.close();
}
await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} brand checks passed`);
process.exit(failed.length ? 1 : 0);
