// Unit tests for the language text (matrix TST-09). The t() helper is one line inside FlowlyApp,
//   const t=(v:readonly string[])=>v[lang]
// It is not exported, so these tests do not call it. They check that the line is still there, and that every catalog pair
// t() is given has a real English side (index 0) and a real Arabic side (index 1).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {groups, industries, insights, services, type Local} from '../../lib/catalog';

const source = fs.readFileSync(fileURLToPath(new URL('../../components/FlowlyApp.tsx', import.meta.url)), 'utf8');
const ARABIC = /[\u0600-\u06FF]/;

test('t(): the helper line still exists in FlowlyApp.tsx, once', () => {
  const found = source.match(/const t=\(v:readonly string\[\]\)=>/g) ?? [];
  assert.equal(found.length, 1, 'could not find exactly one t() line in FlowlyApp.tsx; update this test with the new helper');
});

test('catalog pairs: every name and description has English at index 0 and Arabic at index 1', () => {
  const pairs: Local[] = [
    ...groups.flatMap(g => [g.name, g.desc]),
    ...services.flatMap(s => [s.name, s.desc, ...s.features]),
    ...industries.flatMap(i => [i.name, i.desc]),
    ...insights.flatMap(a => [a.category, a.title, a.desc, ...a.body]),
  ];
  assert.ok(pairs.length > 100, 'enough catalog text was checked');
  for (const p of pairs) {
    const [en, ar] = p;
    assert.ok(typeof en === 'string' && en.length > 0, 'English missing: ' + JSON.stringify(p));
    assert.ok(typeof ar === 'string' && ar.length > 0 && ARABIC.test(ar), 'Arabic missing: ' + JSON.stringify(p));
    assert.ok(!ARABIC.test(en), 'Arabic text on the English side: ' + en);
  }
});

// Known gap, documented (not a code change): t() has no fallback today. A pair with no Arabic item gives `undefined`,
// which React draws as an empty label. All catalog pairs are complete (test above), so nothing breaks now.
// This test does not fail when a fallback is added: it only records what happens.
test('t(): fallback for a missing Arabic item (documents the gap, passes with or without a fallback)', t => {
  const hasFallback = /const t=\(v:readonly string\[\]\)=>v\[lang\]\s*(\?\?|\|\|)/.test(source);
  if (!hasFallback) t.diagnostic('NO FALLBACK: t() returns v[lang] only; a one-item pair renders empty in Arabic.');
  const line = source.match(/const t=\(v:readonly string\[\]\)=>[^;]*/)?.[0] ?? '';
  assert.ok(line.length > 0, 't() line found');
});
