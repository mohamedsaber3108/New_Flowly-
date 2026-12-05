/* Intake wizard (FLW-FUX-02, matrix FUX-02): step text, named errors linked to their fields, nothing lost. Offline.

   cd frontend && pnpm exec vite build --config portable/vite.config.ts && cd .. && node e2e/intake.mjs
   Optional: CHROME_PATH, PLAYWRIGHT_CORE (path to a playwright-core entry file), DIST, AXE (path to axe.min.js).
   Serves the built site with a fake POST /api/requests. English and Arabic:
   (1) every step shows "Step N of 5: <name>" in a polite live region and marks its side item aria-current="step";
   (2) Continue or Send with missing answers shows an error summary that gets focus, names each field and links to it
       (the link moves focus to the field); each field has aria-invalid and aria-describedby to its own message;
   (3) Back, Forward and a reload keep every answer (sessionStorage); consent is never kept; a reload starts at step 1;
   (4) a successful send and "Clear my answers" both empty the stored answers;
   axe-core (MPL-2.0) on every step and every error state: 0 critical and 0 serious, except the brand orange #ed541d,
   which is the owner's decision (same rule as e2e/routes.mjs in PR #43). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium} = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.env.DIST || path.join(here, '..', 'frontend', 'ec2-dist', 'public'));
const axePath = path.resolve(process.env.AXE || path.join(here, '..', 'frontend', 'node_modules', 'axe-core', 'axe.min.js'));
const executablePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/home/ec2-user/.cache/ms-playwright/chromium-1194/chrome-linux/chrome'].filter(Boolean).find(fs.existsSync);
assert(executablePath, 'No Chrome/Chromium found; set CHROME_PATH');
assert(fs.existsSync(path.join(dist, 'index.html')), 'Build first: ' + dist);
assert(fs.existsSync(axePath), 'axe-core not found at ' + axePath + ' (it is a dev dependency since PR #43; or set AXE)');

const STORE = 'flowly-intake-v1';
let posted = [];
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json'};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/api/requests') {
    let raw = ''; for await (const c of req) raw += c; posted.push(JSON.parse(raw || '{}'));
    res.writeHead(200, {'Content-Type': 'application/json'}); return res.end('{"reference":"FL-TEST-0001"}');
  }
  if (url.pathname.startsWith('/api/')) { res.writeHead(404, {'Content-Type': 'application/json'}); return res.end('{"error":"offline"}'); }
  const file = path.join(dist, path.normalize(url.pathname));
  const target = file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(dist, 'index.html');
  res.writeHead(200, {'Content-Type': mime[path.extname(target)] || 'application/octet-stream'}); fs.createReadStream(target).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});

// ---- helpers ------------------------------------------------------------------------------------------------------
const NAMES = {en: ['About you', 'Your goals', 'The challenge', 'Your starting point', 'Let’s connect'], ar: ['عنك', 'أهدافك', 'التحدّي', 'نقطة البداية', 'نتواصل']};
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const stepText = (lang, i) => lang === 'ar' ? `الخطوة ${AR_DIGITS[i + 1]} من ${AR_DIGITS[5]}: ${NAMES.ar[i]}` : `Step ${i + 1} of 5: ${NAMES.en[i]}`;
async function until(fn, msg, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 50)); } throw new Error('Timed out: ' + msg); }
const counter = page => page.locator('.wizard-counter');
async function atStep(page, lang, i) {
  await until(async () => (await counter(page).innerText()).trim() === stepText(lang, i), `step text "${stepText(lang, i)}"`);
  const current = await page.locator('.wizard-steps li').evaluateAll(lis => lis.map(li => li.getAttribute('aria-current')));
  assert.deepEqual(current, current.map((_, k) => k === i ? 'step' : null), 'aria-current="step" on step ' + (i + 1) + ' only');
  assert.equal(await counter(page).getAttribute('aria-live'), 'polite', 'the step text is a polite live region');
}
const cont = page => page.locator('.wizard-controls button.button.primary');
const stored = page => page.evaluate(k => sessionStorage.getItem(k), STORE);
// Allowed colours: the brand orange (owner decision), and the old --muted grey #6b6d62, which PR #43 (FLW-TST-01)
// changes to #62645a. shortcut: remove the #6b6d62 entry once PR #43 is merged into this branch's base.
const BRAND = /(foreground|background) color: (#ed541d|#6b6d62)/;
// axe runs on <main> (the wizard). The site header and footer are checked on every page by e2e/routes.mjs (PR #43).
async function axe(page, where) {
  await page.addScriptTag({path: axePath});
  const bad = await page.evaluate(async brand => {
    const r = await window.axe.run({include: [['main']]}, {resultTypes: ['violations']});
    const re = new RegExp(brand);
    return r.violations.filter(v => v.impact === 'critical' || v.impact === 'serious').map(v => ({rule: v.id, impact: v.impact,
      nodes: v.nodes.filter(n => !(v.id === 'color-contrast' && re.test(n.any[0]?.message || ''))).map(n => n.target.join(' ') + ' :: ' + (n.any[0]?.message || n.failureSummary || '').slice(0, 160))}))
      .filter(v => v.nodes.length);
  }, BRAND.source);
  assert.deepEqual(bad, [], 'axe on ' + where + ': ' + bad.map(b => `${b.rule} (${b.impact}) ${b.nodes[0]}`).join('; '));
  axeRuns++;
}
// The error summary: focused, names each field, each link moves focus to the field, the field points to its message.
async function checkSummary(page, expected) {
  const box = page.locator('.error-summary');
  await box.waitFor();
  await until(() => page.evaluate(() => document.activeElement?.classList.contains('error-summary')), 'focus on the error summary');
  const links = box.locator('a');
  assert.equal(await links.count(), expected.length, 'one link per error');
  for (let k = 0; k < expected.length; k++) {
    const {id, name, label} = expected[k]; // label: the field's visible label when it differs from the summary name
    assert.equal(await links.nth(k).getAttribute('href'), '#' + id);
    assert((await links.nth(k).innerText()).startsWith(name), `link names the field "${name}": ` + await links.nth(k).innerText());
    await links.nth(k).click();
    const focus = await page.evaluate(i => { const a = document.activeElement; return {inside: !!a && (a.id === i || !!a.closest('#' + i))}; }, id);
    assert(focus.inside, 'the link moved focus to ' + id);
    const field = page.locator('#' + id);
    const control = (await field.evaluate(el => el.matches('input,select,textarea'))) ? field : null;
    const describedBy = await field.getAttribute('aria-describedby');
    assert.equal(describedBy, id + '-err', id + ' points to its own message');
    const message = (await page.locator('#' + describedBy).innerText()).trim();
    assert(message.length > 3, 'the message has text');
    if (control) {
      assert.equal(await control.getAttribute('aria-invalid'), 'true', id + ' is aria-invalid');
      // the accessible name is the label only: the error message is not part of it (it is the description)
      if (name !== 'Consent' && name !== 'الموافقة') {
        const byName = page.getByRole('textbox', {name: label || name, exact: true});
        assert.equal(await byName.count(), 1, `exactly one textbox is named "${label || name}" (no error text in the name)`);
        assert.equal(await byName.getAttribute('id'), id);
      }
      const snap = await control.ariaSnapshot();
      assert(!snap.includes(message.slice(0, 15)), id + ': the accessible name does not contain the message: ' + snap);
    }
  }
}

let axeRuns = 0;
const results = [];
async function journey(name, lang, fn) {
  posted = [];
  const ctx = await browser.newContext({viewport: {width: 1280, height: 900}, reducedMotion: 'reduce'});
  await ctx.addInitScript(l => { try { localStorage.setItem('flowly-language', l); } catch {} }, lang);
  const page = await ctx.newPage();
  const problems = []; page.on('pageerror', e => problems.push(e.message));
  const label = `${name} [${lang === 'ar' ? 'Arabic' : 'English'}]`;
  try { await fn(page, lang); assert.deepEqual(problems, [], 'page errors'); results.push([label, true]); console.log('PASS ' + label); }
  catch (e) { results.push([label, false]); console.log('FAIL ' + label + '\n     ' + String(e.message).split('\n').slice(0, 2).join(' | ').slice(0, 400)); }
  await ctx.close();
}

for (const lang of ['en', 'ar']) {
  const ar = lang === 'ar';
  await journey('wizard: step text and aria-current, named errors with links, nothing lost on Back and reload, send clears', lang, async page => {
    await page.goto(BASE + '/start', {waitUntil: 'networkidle'});
    await atStep(page, lang, 0); await axe(page, 'step 1');
    await cont(page).click(); await atStep(page, lang, 1); await axe(page, 'step 2');
    // Continue without a goal
    await cont(page).click();
    await checkSummary(page, [{id: 'intake-goals', name: ar ? 'أهدافك' : 'Your goals'}]);
    await axe(page, 'step 2 with an error');
    await page.locator('.goal-choice').nth(1).click();
    await cont(page).click(); await atStep(page, lang, 2);
    assert.equal(await page.locator('.error-summary').count(), 0, 'the summary goes away on the next step');
    await axe(page, 'step 3');
    await page.locator('#intake-requirements').fill('too short');
    await cont(page).click();
    await checkSummary(page, [{id: 'intake-requirements', name: ar ? 'التحدّي' : 'The challenge',
      label: ar ? 'ما الوضع الحالي وما الذي تريد تغييره؟' : 'What is happening today, and what would you like to change?'}]);
    await axe(page, 'step 3 with an error');
    const brief = 'We track orders in spreadsheets and prepare weekly reports by hand.';
    await page.locator('#intake-requirements').fill(brief);
    await page.locator('#intake-tools').fill('Excel and email');
    await cont(page).click(); await atStep(page, lang, 3); await axe(page, 'step 4');
    // Back, Back, Forward: everything is still there
    await page.goBack({waitUntil: 'commit'}); await atStep(page, lang, 2);
    assert.equal(await page.locator('#intake-requirements').inputValue(), brief, 'Back keeps the challenge text');
    assert.equal(await page.locator('#intake-tools').inputValue(), 'Excel and email');
    await page.goBack({waitUntil: 'commit'}); await atStep(page, lang, 1);
    assert.equal(await page.locator('.goal-choice').nth(1).getAttribute('aria-pressed'), 'true', 'Back keeps the chosen goal');
    // A reload starts at step 1 (the #25 rule) and keeps every answer
    await page.reload({waitUntil: 'networkidle'});
    await atStep(page, lang, 0);
    const kept = JSON.parse(await stored(page));
    assert.equal(kept.form.requirements, brief, 'stored: the typed text');
    assert.deepEqual(kept.goals.length, 1);
    await cont(page).click(); await atStep(page, lang, 1);
    assert.equal(await page.locator('.goal-choice').nth(1).getAttribute('aria-pressed'), 'true', 'reload keeps the goal');
    await cont(page).click(); await atStep(page, lang, 2);
    assert.equal(await page.locator('#intake-requirements').inputValue(), brief, 'reload keeps the challenge text');
    await cont(page).click(); await atStep(page, lang, 3);
    await cont(page).click(); await atStep(page, lang, 4); await axe(page, 'step 5');
    // Send with nothing filled: four named errors, each linked
    await page.locator('form button[type="submit"]').click();
    await checkSummary(page, [
      {id: 'intake-name', name: ar ? 'الاسم بالكامل' : 'Full name'},
      {id: 'intake-email', name: ar ? 'بريد العمل' : 'Work email'},
      {id: 'intake-organization', name: ar ? 'الشركة / المؤسسة' : 'Company / organization'},
      {id: 'intake-consent', name: ar ? 'الموافقة' : 'Consent'},
    ]);
    // number agreement in the title: 4 answers (Arabic: plural form with the number)
    assert.equal(await page.locator('.error-summary h2').innerText(), ar ? 'توجد مشكلات في ٤ إجابات' : 'There are problems with 4 answers');
    // two left: the Arabic dual form
    await page.locator('#intake-name').fill('Test User');
    await page.locator('#intake-email').fill('test@example.com');
    await page.locator('form button[type="submit"]').click();
    await until(async () => (await page.locator('.error-summary a').count()) === 2, 'two errors left');
    assert.equal(await page.locator('.error-summary h2').innerText(), ar ? 'توجد مشكلتان في إجابتين' : 'There are problems with 2 answers');
    await axe(page, 'step 5 with four errors');
    assert.equal(posted.length, 0, 'nothing was sent');
    // A wrong email gets its own message
    await page.locator('#intake-name').fill('Test User');
    await page.locator('#intake-email').fill('not-an-email');
    await page.locator('#intake-organization').fill('Test Co');
    await page.locator('#intake-consent').check();
    // consent is never stored
    assert.equal('consent' in JSON.parse(await stored(page)), false, 'consent is not kept');
    await page.locator('form button[type="submit"]').click();
    await checkSummary(page, [{id: 'intake-email', name: ar ? 'بريد العمل' : 'Work email'}]);
    assert.match(await page.locator('#intake-email-err').innerText(), /name@company\.com/);
    // the email inside the sentence keeps its left-to-right order (it sits in <bdi dir="ltr">)
    assert.equal(await page.locator('#intake-email-err bdi[dir="ltr"]').innerText(), 'name@company.com');
    assert.equal(await page.locator('.error-summary h2').innerText(), ar ? 'توجد مشكلة في إجابة واحدة' : 'There is a problem with 1 answer');
    await page.locator('#intake-email').fill('test@example.com');
    // the typed contact details survive a reload too; consent has to be given again
    await page.reload({waitUntil: 'networkidle'});
    for (let s = 0; s < 4; s++) await cont(page).click();
    await atStep(page, lang, 4);
    assert.equal(await page.locator('#intake-email').inputValue(), 'test@example.com');
    assert.equal(await page.locator('#intake-consent').isChecked(), false, 'consent is asked again after a reload');
    await page.locator('#intake-consent').check();
    await page.locator('form button[type="submit"]').click();
    await page.locator('.success-page').waitFor();
    assert.equal(posted.length, 1, 'sent once');
    assert.equal(posted[0].email, 'test@example.com');
    assert.equal(await stored(page), null, 'a successful send clears the stored answers');
  });

  await journey('wizard: a broken or tampered stored value is dropped whole, never crashes, never reaches the send', lang, async page => {
    const good = {v: 1, audience: 'business', goals: ['ai'], selectedService: '', wantsMeeting: false, date: '', time: '',
      form: {name: 'Kept Name', email: 'kept@example.com', organization: 'Kept Co', requirements: 'Kept text that is long enough here.'}};
    const cases = [
      ['not JSON', '{"v":1,'],
      ['goals is a string', JSON.stringify({...good, goals: 'ai'})],
      ['unknown goal', JSON.stringify({...good, goals: ['<img src=x>']})],
      ['form value is an object', JSON.stringify({...good, form: {...good.form, name: {toString: 1}}})],
      ['extra form key', JSON.stringify({...good, form: {...good.form, isAdmin: 'true'}})],
      ['extra top key', JSON.stringify({...good, step: 4})],
      ['select value not in its list', JSON.stringify({...good, form: {...good.form, budget: 'Free'}})],
      ['too long', JSON.stringify({...good, form: {...good.form, name: 'x'.repeat(301)}})],
      ['bad date', JSON.stringify({...good, date: 'tomorrow'})],
    ];
    await page.goto(BASE + '/blank-start', {waitUntil: 'networkidle'});
    for (const [what, raw] of cases) {
      await page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [STORE, raw]);
      await page.goto(BASE + '/start', {waitUntil: 'networkidle'});
      await atStep(page, lang, 0);
      // dropped whole: nothing of it is shown, and the bad value is gone from storage (an empty fresh one may follow)
      const now = JSON.parse(await stored(page) || 'null');
      assert(!now || (now.form.name === '' && !now.goals.length && !('isAdmin' in now.form) && !('step' in now)), what + ': dropped, now ' + JSON.stringify(now).slice(0, 120));
      for (let s = 0; s < 1; s++) await cont(page).click();
      await atStep(page, lang, 1);
      assert.equal(await page.locator('.goal-choice[aria-pressed="true"]').count(), 0, what + ': no goal restored');
    }
    // the good value is used, and a send carries only the form's own keys
    await page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [STORE, JSON.stringify(good)]);
    await page.goto(BASE + '/start', {waitUntil: 'networkidle'});
    for (let s = 0; s < 4; s++) await cont(page).click();
    await atStep(page, lang, 4);
    assert.equal(await page.locator('#intake-name').inputValue(), 'Kept Name', 'a valid stored value is restored');
    await page.locator('#intake-consent').check();
    await page.locator('form button[type="submit"]').click();
    await page.locator('.success-page').waitFor();
    assert.equal(posted.length, 1);
    assert.equal('isAdmin' in posted[0], false);
  });

  await journey('wizard: after "Clear my answers", Back and Forward cannot skip the step checks', lang, async page => {
    await page.goto(BASE + '/start', {waitUntil: 'networkidle'});
    await cont(page).click(); await atStep(page, lang, 1);
    await page.locator('.goal-choice').first().click();
    await cont(page).click(); await atStep(page, lang, 2);
    await page.locator('#intake-requirements').fill('Something long enough to pass the step check.');
    await cont(page).click(); await atStep(page, lang, 3);
    await page.locator('.wizard-reset').click();
    await atStep(page, lang, 0);
    // the old entries (steps 1 to 3) are still in the history; none of them may show a later step now
    await page.evaluate(() => { setTimeout(() => history.back(), 0); });
    await atStep(page, lang, 0);
    await page.evaluate(() => { setTimeout(() => history.back(), 0); });
    await atStep(page, lang, 0);
    await page.evaluate(() => { setTimeout(() => history.forward(), 0); });
    await atStep(page, lang, 0);
    await page.evaluate(() => { setTimeout(() => history.forward(), 0); });
    await atStep(page, lang, 0);
    assert.equal(await page.locator('textarea').count(), 0, 'the challenge step is not reachable without its check');
    // and the normal path still checks: no goal any more
    await cont(page).click(); await atStep(page, lang, 1);
    await cont(page).click();
    await page.locator('.error-summary').waitFor();
    await atStep(page, lang, 1);
  });

  await journey('wizard: "Clear my answers" empties the form and the stored answers', lang, async page => {
    await page.goto(BASE + '/start', {waitUntil: 'networkidle'});
    await cont(page).click(); await atStep(page, lang, 1);
    await page.locator('.goal-choice').first().click();
    await cont(page).click(); await atStep(page, lang, 2);
    await page.locator('#intake-requirements').fill('Something long enough to be kept for later.');
    await until(async () => (await stored(page) || '').includes('long enough'), 'the answer is stored');
    await page.locator('.wizard-reset').click();
    await atStep(page, lang, 0);
    const after = JSON.parse(await stored(page) || 'null');
    assert(!after || (!after.goals.length && !after.form.requirements), 'stored answers are empty: ' + JSON.stringify(after));
    await page.reload({waitUntil: 'networkidle'});
    await cont(page).click(); await atStep(page, lang, 1);
    assert.equal(await page.locator('.goal-choice[aria-pressed="true"]').count(), 0, 'no goal after the reset and a reload');
  });
}

await browser.close();
server.close();
const passed = results.filter(r => r[1]).length;
console.log(`\n${passed}/${results.length} intake journeys passed (${axeRuns} axe runs)`);
process.exit(passed === results.length ? 0 : 1);
