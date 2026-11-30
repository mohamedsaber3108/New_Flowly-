/* Landing hero intro (FLW-UI-03, matrix FUX-06). Offline like back.mjs and brand.mjs: serves the built site, no API.

   cd frontend && ./node_modules/.bin/vite build --config portable/vite.config.ts && cd .. && node e2e/hero.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST, AXE (path to axe.min.js).
   Checks: it plays once per session (reload does not replay), ends by itself after about 5 s, Skip works by keyboard and
   leaves the final frame, reduced motion shows the final frame at once with no animation, Arabic is right to left
   (lanes and the flowing line run right to left), the headline is one h1 read once (no aria-hidden words), layout shift
   stays near 0, no console errors, axe finds 0 critical or serious problems (axe-core from frontend/node_modules). */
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

const problems = [];
const results = [];
async function step(name, fn) {
  try { await fn(); results.push([name, true]); console.log('PASS ' + name); }
  catch (e) { results.push([name, false]); console.log('FAIL ' + name + '\n     ' + String(e.message).replace(/\s+/g, ' ').slice(0, 500)); }
}
async function open({lang = 'en', reduced = false, width = 1366, dark = false} = {}) {
  const ctx = await browser.newContext({viewport: {width, height: 900}, reducedMotion: reduced ? 'reduce' : 'no-preference'});
  await ctx.addInitScript(d => { try { if (d) localStorage.setItem('flowly-theme', 'dark'); } catch {} }, dark);
  // First sight of the hero: a MutationObserver callback runs right after React's first commit, before the first paint.
  // It records the intro state and the real computed opacity of the first headline word at that moment.
  await ctx.addInitScript(() => {
    window.__first = null;
    const look = () => {
      const hero = document.querySelector('.hero'), word = document.querySelector('.hero .iw');
      if (hero && word && !window.__first) window.__first = {state: hero.dataset.intro, opacity: getComputedStyle(word).opacity, skip: !!document.querySelector('.intro-skip')};
    };
    new MutationObserver(look).observe(document, {childList: true, subtree: true});
  });
  await ctx.addInitScript(l => {
    try { localStorage.setItem('flowly-language', l); } catch {}
    window.__cls = 0;
    new PerformanceObserver(list => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; })
      .observe({type: 'layout-shift', buffered: true});
  }, lang);
  const page = await ctx.newPage();
  page.on('pageerror', e => problems.push('pageerror ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource.*404/.test(m.text())) problems.push('console ' + m.text()); });
  await page.goto(BASE + '/', {waitUntil: 'domcontentloaded'});
  await page.waitForSelector('.hero h1');
  if (lang === 'ar') {
    // The app first paints English, then reads the saved language (a shift that exists without this intro). Measure from
    // after that swap, so the number is the intro's own.
    await page.waitForFunction(() => document.documentElement.dir === 'rtl');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(() => { window.__cls = 0; });
  }
  return {ctx, page};
}
const state = page => page.locator('.hero').getAttribute('data-intro');
const finalFrame = page => page.evaluate(() => {
  const o = s => getComputedStyle(document.querySelector(s));
  return {words: [...document.querySelectorAll('.hero .iw')].map(w => getComputedStyle(w).opacity + '/' + getComputedStyle(w).animationName),
    cta: o('.hero-actions').opacity + '/' + o('.hero-actions').animationName, line: o('.lane-line').animationName,
    mark: o('.hero-mark path').animationName, lanes: [...document.querySelectorAll('.intro-lanes li')].map(l => getComputedStyle(l).opacity)};
});
const isFinal = f => f.words.every(w => w === '1/none') && f.cta === '1/none' && f.line === 'none' && f.mark === 'none' && f.lanes.every(o => o === '1');

await step('plays once per session: starts, ends by itself after about 5 s, and a reload does not replay it', async () => {
  const {ctx, page} = await open();
  await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
  const started = Date.now();
  assert(await page.locator('.intro-skip').isVisible(), 'Skip button shown while it plays');
  await page.waitForSelector('.hero[data-intro="done"]', {timeout: 8000});
  const took = (Date.now() - started) / 1000;
  assert(took > 4.4 && took < 6.2, 'intro lasted ' + took.toFixed(2) + ' s');
  assert.equal(await page.locator('.intro-skip').count(), 0, 'Skip gone at the end');
  assert(isFinal(await finalFrame(page)), 'final frame at the end');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('flowly-hero-played')), '1');
  await page.reload({waitUntil: 'domcontentloaded'});
  await page.waitForSelector('.hero h1');
  await page.waitForTimeout(600); // give a wrongly started replay time to show; there is no event to wait for
  assert.equal(await state(page), 'done', 'reload must not replay');
  assert.equal(await page.locator('.intro-skip').count(), 0);
  await ctx.close();
});

await step('the headline is one h1, read once: words are spans inside it, nothing is aria-hidden or duplicated', async () => {
  const {ctx, page} = await open();
  const r = await page.evaluate(() => {
    const h = document.querySelectorAll('.hero h1');
    return {count: h.length, text: h[0].textContent.replace(/\s+/g, ' ').trim(), hidden: h[0].querySelectorAll('[aria-hidden]').length,
      words: h[0].querySelectorAll('.iw').length, copies: document.querySelectorAll('.hero [aria-hidden="true"] .iw').length};
  });
  assert.equal(r.count, 1);
  assert.equal(r.text.replace(/\s+/g, ''), 'Lessfriction.Morepossibility.'); // a line break separates the lines
  assert.equal(r.hidden, 0); assert.equal(r.copies, 0); assert.equal(r.words, 4);
  await ctx.close();
});

await step('Skip works by keyboard (Tab to it, Enter) and leaves the final frame with focus on the call to action', async () => {
  const {ctx, page} = await open();
  await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
  let reached = false;
  for (let i = 0; i < 25 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.classList.contains('intro-skip'));
  }
  assert(reached, 'Skip is reachable with Tab');
  await page.keyboard.press('Enter');
  assert.equal(await state(page), 'done');
  assert.equal(await page.locator('.intro-skip').count(), 0);
  assert(isFinal(await finalFrame(page)), JSON.stringify(await finalFrame(page)));
  assert(await page.evaluate(() => document.activeElement?.closest('.hero-actions') !== null), 'focus moves to the call to action');
  await ctx.close();
});

await step('mid-intro the line has not started before beat 3, and the page is readable (content is in the HTML)', async () => {
  const {ctx, page} = await open();
  await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
  const m = await page.evaluate(() => ({line: getComputedStyle(document.querySelector('.lane-line')).transform,
    text: document.querySelector('.hero h1').innerText.length, cta: document.querySelector('.hero-actions a').textContent.length}));
  assert(/matrix\(0,/.test(m.line), 'line not drawn yet: ' + m.line);
  assert(m.text > 20 && m.cta > 3, 'headline and call to action text exist from the start');
  await ctx.close();
});

for (const lang of ['en', 'ar']) {
  await step(`reduced motion [${lang}]: the final frame at once, no animation, no Skip, nothing stored`, async () => {
    const {ctx, page} = await open({lang, reduced: true});
    assert.equal(await state(page), 'done');
    assert.equal(await page.locator('.intro-skip').count(), 0);
    assert(isFinal(await finalFrame(page)), JSON.stringify(await finalFrame(page)));
    assert.equal(await page.evaluate(() => sessionStorage.getItem('flowly-hero-played')), null);
    await ctx.close();
  });
}

await step('Arabic is right to left: lanes run right to left and the line grows from the right', async () => {
  const {ctx, page} = await open({lang: 'ar'});
  await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
  const r = await page.evaluate(() => {
    const li = [...document.querySelectorAll('.intro-lanes li')].map(l => l.getBoundingClientRect().left);
    const line = document.querySelector('.lane-line');
    return {li, origin: getComputedStyle(line).transformOrigin, width: line.getBoundingClientRect().width, skip: document.querySelector('.intro-skip').textContent};
  });
  assert(r.li[0] > r.li[1] && r.li[1] > r.li[2], 'first lane is on the right: ' + r.li.join(','));
  assert(Math.abs(parseFloat(r.origin) - r.width) < 2 || parseFloat(r.origin) > r.width / 2, 'line origin on the right: ' + r.origin);
  assert(/[\u0600-\u06FF]/.test(r.skip), 'Skip is in Arabic: ' + r.skip);
  await ctx.close();
});

await step('English is left to right: first lane on the left, line grows from the left', async () => {
  const {ctx, page} = await open();
  await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
  const r = await page.evaluate(() => ({li: [...document.querySelectorAll('.intro-lanes li')].map(l => l.getBoundingClientRect().left),
    origin: parseFloat(getComputedStyle(document.querySelector('.lane-line')).transformOrigin)}));
  assert(r.li[0] < r.li[1] && r.li[1] < r.li[2]);
  assert(r.origin < 2, 'origin ' + r.origin);
  await ctx.close();
});

for (const [lang, width] of [['en', 1366], ['ar', 1366], ['en', 390]]) {
  await step(`layout shift stays near 0 through the whole intro and after it [${lang} ${width}px]`, async () => {
    const {ctx, page} = await open({lang, width});
    await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
    await page.waitForSelector('.hero[data-intro="done"]', {timeout: 8000});
    const cls = await page.evaluate(() => window.__cls);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(cls < 0.02, 'CLS ' + cls);
    assert(wide <= 1, 'horizontal overflow ' + wide);
    await ctx.close();
  });
}

for (const lang of ['en', 'ar']) {
  await step(`axe finds 0 critical or serious problems [${lang}], while it plays (contrast skipped: words are mid-fade) and when it is done`, async () => {
    if (!axeSource) throw new Error('axe-core not found at ' + axePath + ' (not run)');
    const {ctx, page} = await open({lang});
    await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
    await page.evaluate(axeSource);
    const bad = r => r.violations.filter(v => ['critical', 'serious'].includes(v.impact)).map(v => v.id + ' ' + v.nodes.length + ' ' + v.nodes[0].html.slice(0, 90));
    const playing = await page.evaluate(() => axe.run('.hero', {rules: {'color-contrast': {enabled: false}}}));
    assert.equal(bad(playing).join(' | '), '', 'while playing');
    await page.waitForSelector('.hero[data-intro="done"]', {timeout: 8000});
    // Scoped to the hero (the part this change owns). Whole page, not changed by this PR: color-contrast on muted text
    // (38 nodes) and the language button name (see .usam-ops/plan/ci/flw-ui-03.txt).
    const done = await page.evaluate(() => axe.run('.hero'));
    assert.equal(bad(done).join(' | '), '', 'when done');
    await ctx.close();
  });
}

// Round 1 (PR #49 Reviewer)
for (const dark of [false, true]) {
  await step(`lane badge text reaches 4.5:1 contrast in the ${dark ? 'dark' : 'light'} theme`, async () => {
    const {ctx, page} = await open({dark});
    await page.waitForSelector('.hero[data-intro="done"]', {timeout: 8000});
    const r = await page.evaluate(() => {
      const theme = document.documentElement.dataset.theme;
      const lum = c => { const [R, G, B] = c.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * R + 0.7152 * G + 0.0722 * B; };
      return [...document.querySelectorAll('.intro-lanes li b')].map(b => {
        const s = getComputedStyle(b), a = lum(s.color), c = lum(s.backgroundColor);
        return {theme, ratio: (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05)};
      });
    });
    assert.equal(r.length, 3);
    assert.equal(r[0].theme, dark ? 'dark' : 'light');
    for (const x of r) assert(x.ratio >= 4.5, 'badge contrast ' + x.ratio.toFixed(2));
    await ctx.close();
  });
}

await step('when the timer ends while Skip has focus, focus moves to the call to action (not lost)', async () => {
  const {ctx, page} = await open();
  await page.waitForSelector('.hero[data-intro="play"]', {timeout: 3000});
  let reached = false;
  for (let i = 0; i < 25 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.classList.contains('intro-skip'));
  }
  assert(reached, 'Skip focused');
  await page.waitForSelector('.hero[data-intro="done"]', {timeout: 8000}); // the timer, no key pressed
  assert.equal(await page.locator('.intro-skip').count(), 0);
  assert(await page.evaluate(() => document.activeElement?.closest('.hero-actions') !== null), 'focus is on the call to action, not on body');
  await ctx.close();
});

await step('no flash of the final frame: the very first frame is already the start frame', async () => {
  const {ctx, page} = await open();
  const first = await page.evaluate(() => window.__first);
  assert(first, 'hero was seen');
  assert.equal(first.state, 'play', 'first sight is already the playing state');
  assert(first.skip, 'Skip is there from the first frame');
  assert(parseFloat(first.opacity) < 0.5, 'headline word starts hidden, opacity ' + first.opacity);
  await ctx.close();
});

for (const reduced of [false, true]) {
  await step(`second visit and reduced motion start on the final frame at once, no hidden start [${reduced ? 'reduced motion' : 'second visit'}]`, async () => {
    const {ctx, page} = await open({reduced});
    if (!reduced) { await page.waitForSelector('.hero[data-intro="done"]', {timeout: 8000}); await page.reload({waitUntil: 'domcontentloaded'}); await page.waitForSelector('.hero h1'); }
    const first = await page.evaluate(() => window.__first);
    assert.equal(first.state, 'done');
    assert.equal(first.opacity, '1');
    assert.equal(first.skip, false);
    await ctx.close();
  });
}

await step('no console errors or page errors', async () => { assert.deepEqual([...new Set(problems)], []); });

await browser.close();
server.close();
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} hero checks passed`);
process.exit(failed.length ? 1 : 0);
