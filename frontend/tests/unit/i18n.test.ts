// Unit tests for the t() helper (matrix TST-09). t is not exported: it is one line inside FlowlyApp,
//   const t=(v:readonly string[])=>v[lang]
// so the test reads that line from the real source and builds the same function from it. If someone changes t, the
// pattern no longer matches and the first test fails, so the other tests never run against a copy that drifted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {groups, industries, insights, services, type Local} from '../../lib/catalog';

const source = fs.readFileSync(fileURLToPath(new URL('../../components/FlowlyApp.tsx', import.meta.url)), 'utf8');
const match = source.match(/const t=\(v:readonly string\[\]\)=>(v\[lang\])/);
type T = (v: readonly string[]) => string | undefined;
const body = match ? match[1] : 'undefined'; // the first test fails with a clear message when the line is gone
// eslint-disable-next-line no-new-func -- builds t() from the app's own source text, on purpose (see the header)
const makeT = (lang: number): T => new Function('lang', `return (v) => ${body};`)(lang) as T;
const EN = makeT(0), AR = makeT(1);
const ARABIC = /[\u0600-\u06FF]/;

test('t(): the definition is still one index into the pair, keyed by the language number', () => {
  assert.ok(match, 'could not find the t() line in FlowlyApp.tsx; update this test with the new helper');
  assert.equal(source.match(/const t=\(v:readonly string\[\]\)=>/g)?.length, 1, 'exactly one t() definition');
});

test('t(): language 0 is English and language 1 is Arabic', () => {
  const pair: Local = ['Find your solution', 'اكتشف الحل المناسب'];
  assert.equal(EN(pair), 'Find your solution');
  assert.equal(AR(pair), 'اكتشف الحل المناسب');
});

test('t(): gives a non-empty string in both languages for every name and description in the catalog', () => {
  const pairs: Local[] = [
    ...groups.flatMap(g => [g.name, g.desc]),
    ...services.flatMap(s => [s.name, s.desc, ...s.features]),
    ...industries.flatMap(i => [i.name, i.desc]),
    ...insights.flatMap(a => [a.category, a.title, a.desc, ...a.body]),
  ];
  assert.ok(pairs.length > 100, 'enough catalog text was checked');
  for (const p of pairs) {
    const en = EN(p), ar = AR(p);
    assert.ok(typeof en === 'string' && en.length > 0, 'English missing: ' + JSON.stringify(p));
    assert.ok(typeof ar === 'string' && ar.length > 0 && ARABIC.test(ar), 'Arabic missing: ' + JSON.stringify(p));
    assert.ok(!ARABIC.test(en), 'Arabic text on the English side: ' + en);
  }
});

test('t(): the language switch is its own value, the helper keeps no state between calls', () => {
  const pair: Local = ['A', 'ب'];
  assert.equal(AR(pair), 'ب');
  assert.equal(EN(pair), 'A');
  assert.equal(AR(pair), 'ب');
});

// Finding (reported to the lead, not a code change): there is no fallback. A pair with only one item gives `undefined` in
// Arabic, which React draws as nothing, and a language number other than 0 or 1 also gives `undefined`. All catalog
// pairs are complete (test above), so nothing breaks today; a future one-item pair would render an empty label.
test('t(): NO FALLBACK today - a missing Arabic item gives undefined, not the English text (documented limit)', () => {
  assert.equal(AR(['Only English']), undefined);
  assert.equal(makeT(2)(['A', 'ب']), undefined);
  assert.equal(EN([]), undefined);
});
