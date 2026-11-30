/* Contrast and focus rings (FLW-FUX-09, matrix FUX-09). Offline, like brand.mjs: serves the built site, no API.
   cd frontend && ./node_modules/.bin/vite build --config portable/vite.config.ts && cd .. && node e2e/contrast.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST.
   For light and dark it reads the real token values from the page (getComputedStyle on the root), prints every pair that
   FLW-FUX-09 changed or relies on with its ratio, and asserts: text pairs at least 4.5, the focus ring at least 3 on every
   page surface. It also checks that the brand colours did not move, that the placeholder and the small meta text use full
   opacity, and that a keyboard-focused control really draws the one ring (colour and width). The table is also in
   docs/CONTRAST_NOTES.md (hand-checked there; the numbers printed here are the exact ones). */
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

// --- colour maths (WCAG 2.x relative luminance) ------------------------------------------------------------------
const rgb = hex => { const h = hex.trim().replace('#', ''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };
const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = hex => { const [r, g, b] = rgb(hex).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// Pairs: [text token, surface token, minimum]. Text is 4.5, the focus ring (non-text) is 3.
const SURFACES = ['--bg', '--surface', '--soft', '--peach', '--sage'];
const PAIRS = [
  ...SURFACES.map(s => ['--muted', s, 4.5]),
  ...SURFACES.map(s => ['--ink', s, 4.5]),
  ...SURFACES.map(s => ['--accent-text', s, 4.5]),
  ['--sage-ink', '--sage', 4.5],
  ...SURFACES.map(s => ['--focus', s, 3]),
];
// Brand colours must not move (PR #43 allow-lists them; the owner decides). Same values as before this change.
const BRAND = {light: {'--accent': '#ed541d', '--action': '#ce4816', '--sage': '#e9ede4'}, dark: {'--accent': '#ff8753', '--action': '#ce4816', '--sage': '#293326'}};

const results = [];
const note = (label, ok, why = '') => { results.push([label, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok || !why ? '' : '\n     ' + why)); };
const tokens = page => page.evaluate(() => {
  const s = getComputedStyle(document.documentElement), out = {};
  for (const n of ['--bg', '--surface', '--soft', '--peach', '--sage', '--ink', '--muted', '--accent', '--accent-text', '--sage-ink', '--action', '--focus', '--focus-ring', '--focus-ring-offset']) out[n] = s.getPropertyValue(n).trim();
  return out;
});

for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}});
  await ctx.addInitScript(t => { try { localStorage.setItem('flowly-theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  await page.goto(BASE + '/', {waitUntil: 'networkidle'});
  await page.waitForSelector('h1');
  await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
  const tk = await tokens(page);

  console.log(`\n${theme} theme: token pairs`);
  for (const [fg, bg, min] of PAIRS) {
    const r = ratio(tk[fg], tk[bg]);
    console.log(`  ${fg} ${tk[fg]} on ${bg} ${tk[bg]}: ${r.toFixed(2)} (min ${min})`);
    note(`${theme}: ${fg} on ${bg} is at least ${min}`, r >= min, r.toFixed(2));
  }
  for (const [name, want] of Object.entries(BRAND[theme])) note(`${theme}: brand colour ${name} is still ${want}`, tk[name].toLowerCase() === want, tk[name]);
  note(`${theme}: one focus ring token`, /^2px solid/.test(tk['--focus-ring']) && tk['--focus-ring-offset'] === '5px', JSON.stringify([tk['--focus-ring'], tk['--focus-ring-offset']]));

  // The things that used a faded colour: full opacity now, so the token ratio is the real ratio.
  const live = await page.evaluate(() => {
    const op = sel => { const e = document.querySelector(sel); return e ? getComputedStyle(e).opacity : null; };
    const ph = document.createElement('input'); ph.placeholder = 'x'; document.body.appendChild(ph);
    const phs = getComputedStyle(ph, '::placeholder'); const out = {placeholder: phs.color, placeholderOpacity: phs.opacity}; ph.remove();
    return {...out, meta: op('.insight-meta > span'), ia0: (() => { const e = document.querySelector('.ia0'); return e ? getComputedStyle(e).color : null; })()};
  });
  note(`${theme}: small meta text is at full opacity`, live.meta === null || live.meta === '1', String(live.meta));
  note(`${theme}: placeholders use the muted token at full opacity`, live.placeholderOpacity === '1', JSON.stringify(live));
  const toHex = c => '#' + c.match(/\d+/g).slice(0, 3).map(n => Number(n).toString(16).padStart(2, '0')).join('');
  if (live.ia0) note(`${theme}: text on the sage card uses --sage-ink`, toHex(live.ia0) === tk['--sage-ink'].toLowerCase(), live.ia0);

  // The ring is really drawn for keyboard focus: Tab to a few kinds of control and read the outline.
  const seen = [];
  for (let i = 0; i < 40 && seen.length < 12; i++) {
    await page.keyboard.press('Tab');
    seen.push(await page.evaluate(() => { const e = document.activeElement, s = getComputedStyle(e); return {tag: e.tagName, w: s.outlineWidth, st: s.outlineStyle, c: s.outlineColor, o: s.outlineOffset, vis: e.matches(':focus-visible')}; }));
  }
  const focusColour = toHex('rgb(' + (rgb(tk['--focus']).join(',')) + ')');
  const bad = seen.filter(s => s.vis && !(s.w === '2px' && s.st === 'solid' && toHex(s.c) === focusColour));
  note(`${theme}: every keyboard-focused control (${seen.length} tried) draws the same 2px ring in --focus`, seen.length >= 6 && bad.length === 0, JSON.stringify(bad.slice(0, 2)));
  await ctx.close();
}

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} contrast checks passed`);
process.exit(failed.length ? 1 : 0);
