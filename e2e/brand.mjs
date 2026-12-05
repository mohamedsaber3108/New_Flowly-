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
  '/insights', '/start', '/consultation', '/contact', '/status', '/privacy', '/admin/classic'];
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
        // The width/height we set must have the shape of the real PNG, and so must the box on screen.
        const m = await img.evaluate(i => ({nw: i.naturalWidth, nh: i.naturalHeight, w: +i.getAttribute('width'), h: +i.getAttribute('height'),
          rw: i.getBoundingClientRect().width, rh: i.getBoundingClientRect().height}));
        const png = m.nw / m.nh;
        assert(Math.abs(m.w / m.h - png) / png < 0.01, `attribute ratio ${(m.w / m.h).toFixed(3)} vs PNG ${png.toFixed(3)}`);
        assert(Math.abs(m.rw / m.rh - png) / png < 0.005, `rendered ratio ${(m.rw / m.rh).toFixed(3)} vs PNG ${png.toFixed(3)}`);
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
// Header on a 360 px wide phone: the logo must not push the page wider or the controls off screen.
for (const lang of ['en', 'ar']) {
  for (const route of ['/', '/services', '/admin/classic']) {
    const label = `360px header ${route} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
    const ctx = await browser.newContext({viewport: {width: 360, height: 740}});
    await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
    const page = await ctx.newPage();
    try {
      await page.goto(BASE + route, {waitUntil: 'networkidle'});
      await page.waitForSelector('h1,h2');
      const r = await page.evaluate(() => {
        const box = el => { const b = el.getBoundingClientRect(); return {l: b.left, r: b.right, w: b.width}; };
        const logo = document.querySelector('.site-header img[alt="USAM"]');
        const menu = document.querySelector('.site-header .menu-button');
        return {scroll: document.documentElement.scrollWidth, logo: logo && box(logo), menu: menu && box(menu),
          menuShown: !!menu && getComputedStyle(menu).display !== 'none'};
      });
      assert(r.scroll <= 360, 'page is wider than the screen: ' + r.scroll);
      assert(r.logo && r.logo.l >= 0 && r.logo.r <= 360, 'logo is on screen');
      assert(r.menuShown && r.menu.l >= 0 && r.menu.r <= 360, 'menu button is on screen');
      results.push([label, true]); console.log('PASS ' + label);
    } catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n')[0]); }
    await ctx.close();
  }
}

// Motion tokens (kit file) are in the built CSS and really drive the transitions; reduced motion zeroes them.
for (const reduced of [false, true]) {
  const label = `motion tokens [${reduced ? 'reduced motion' : 'normal'}]`;
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}, reducedMotion: reduced ? 'reduce' : 'no-preference'});
  const page = await ctx.newPage();
  try {
    await page.goto(BASE + '/', {waitUntil: 'networkidle'});
    const r = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const button = document.querySelector('.button');
      return {hover: root.getPropertyValue('--usam-motion-duration-hover').trim(), drawer: root.getPropertyValue('--usam-motion-easing-drawer').trim(),
        buttonDuration: getComputedStyle(button).transitionDuration};
    });
    assert(/^cubic-bezier\((0)?\.32, (0)?\.72, 0, 1\)$/.test(r.drawer), 'drawer easing: ' + r.drawer);
    if (reduced) { assert(['0.01ms', '.01ms'].includes(r.hover), 'hover token: ' + r.hover); assert(/^0s(, 0s)*$/.test(r.buttonDuration), 'no transition: ' + r.buttonDuration); }
    else { assert(['160ms', '.16s', '0.16s'].includes(r.hover), 'hover token: ' + r.hover); assert(r.buttonDuration.startsWith('0.16s'), 'button uses the hover token: ' + r.buttonDuration); }
    results.push([label, true]); console.log('PASS ' + label);
  } catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n')[0]); }
  await ctx.close();
}
for (const [name, token] of [['built CSS holds the duration token', '--usam-motion-duration-hover:.16s'], ['built CSS holds the drawer easing', '--usam-motion-easing-drawer:cubic-bezier(.32, .72, 0, 1)'], ['built CSS keeps the reduced-motion block', '--usam-motion-duration-hover:.01ms']]) {
  const css = fs.readdirSync(path.join(dist, 'assets')).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(dist, 'assets', f), 'utf8')).join('');
  const ok = css.includes(token) || css.includes(token.replace(/: /g, ':'));
  results.push([name, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n     missing ' + token));
}

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} brand checks passed`);
process.exit(failed.length ? 1 : 0);
