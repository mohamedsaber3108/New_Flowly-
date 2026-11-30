// Unit tests for lib/search.ts (FLW-NEW-02). Run from frontend/: node --test tests/search.test.mjs
// Node 22.18+ runs the .ts files directly (type stripping); catalog.ts and search.ts have no other imports.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalise, matches, searchServices} from '../lib/search.ts';
import {services, groups} from '../lib/catalog.ts';

const groupNames = Object.fromEntries(groups.map(g => [g.id, g.name]));
const ids = q => searchServices(services, groupNames, q).map(s => s.id);

// ---- normalise(), one rule at a time ----------------------------------------------------------------------------------
test('lower-case and spaces', () => {
  assert.equal(normalise('  AI   ERP\tand\nCRM  '), 'ai erp and crm');
});
test('tashkeel (fatha, damma, kasra, tanween, shadda, sukun, superscript alef) is removed', () => {
  assert.equal(normalise('الذَّكَاءُ'), 'الذكاء');
  assert.equal(normalise('كِتَابٌ مُفِيدٌ'), 'كتاب مفيد');
  assert.equal(normalise('مَخْصُوص'), 'مخصوص');
  assert.equal(normalise('هٰذا'), 'هذا');
});
test('tatweel is removed', () => {
  assert.equal(normalise('المـــبيعات'), 'المبيعات');
});
test('alef forms أ إ آ ٱ become ا', () => {
  assert.equal(normalise('أإآٱا'), 'ااااا');
  assert.equal(normalise('إدارة'), normalise('ادارة'));
  assert.equal(normalise('آلة'), 'اله');
});
test('alef maqsura ى becomes ي', () => {
  assert.equal(normalise('حتى'), 'حتي');
});
test('ta marbuta ة becomes ه', () => {
  assert.equal(normalise('منصة'), 'منصه');
});
test('hamza on waw and ya: ؤ to و, ئ to ي', () => {
  assert.equal(normalise('مسؤول'), 'مسوول');
  assert.equal(normalise('هيئة'), 'هييه');
});
test('Arabic-Indic and Eastern Arabic-Indic digits become 0-9', () => {
  assert.equal(normalise('٠١٢٣٤٥٦٧٨٩'), '0123456789');
  assert.equal(normalise('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
  assert.equal(normalise('خلال ٣ شهور'), 'خلال 3 شهور');
});
test('presentation forms (the lam-alef ligature) become plain letters', () => {
  assert.equal(normalise('\uFEFB'), 'لا');
});
test('mixed Arabic and English text', () => {
  assert.equal(normalise('AI ERP وإدارةُ العمليّات'), 'ai erp واداره العمليات');
});
test('empty, null and undefined', () => {
  assert.equal(normalise(''), '');
  assert.equal(normalise('   '), '');
  assert.equal(normalise(null), '');
  assert.equal(normalise(undefined), '');
  assert.equal(matches('anything', ''), true, 'an empty query matches everything');
  assert.equal(ids('').length, services.length);
  assert.equal(ids('   ').length, services.length);
});
test('long input is handled quickly and correctly', () => {
  const long = 'الذَّكَاءُ ـ أإآ '.repeat(20000); // 340k characters
  const t0 = Date.now();
  const out = normalise(long);
  assert(Date.now() - t0 < 1000, 'under a second');
  assert.equal(out, 'الذكاء ااا '.repeat(20000).trim().replace(/\s+/g, ' '));
  assert.deepEqual(ids('x'.repeat(5000)), [], 'a very long query finds nothing and does not throw');
});
test('every word of the query must be found (in any order)', () => {
  assert.equal(matches(normalise('AI ERP وإدارة عمليات الأعمال'), 'عمليات erp'), true);
  assert.equal(matches(normalise('AI ERP وإدارة عمليات الأعمال'), 'عمليات crm'), false);
});

// ---- real catalog services found by Arabic variants ------------------------------------------------------------------
test('with and without tashkeel: "الذَّكَاءُ الاصْطِنَاعِيّ" finds the AI support service', () => {
  assert(ids('الذَّكَاءُ الاصْطِنَاعِيّ').includes('ai-customer-support'));
  assert.deepEqual(ids('الذَّكَاءُ الاصْطِنَاعِيّ'), ids('الذكاء الاصطناعي'));
});
test('different alef forms: "الإصطناعي" (hamza below) finds the same services as "الاصطناعي"', () => {
  const plain = ids('الاصطناعي');
  assert(plain.length >= 3);
  assert.deepEqual(ids('الإصطناعي'), plain);
  assert.deepEqual(ids('الأصطناعي'), plain);
});
test('"ادارة" and "اداره" (no hamza, ha for ta marbuta) find the real estate sales service (text: إدارة)', () => {
  for (const q of ['إدارة المبيعات العقارية', 'ادارة المبيعات العقارية', 'اداره المبيعات العقاريه', 'آدارة المبيعات']) assert(ids(q).includes('real-estate'), q);
});
test('shadda in the text: "مخصص" finds the custom AI service (text: مخصّص)', () => {
  assert(ids('مخصص').includes('custom-ai'));
  assert(ids('ذكاء مخصص').includes('custom-ai') || ids('مخصص النماذج').includes('custom-ai'));
});
test('alef maqsura: "حتي" (ya) finds the BI service (text: حتى)', () => {
  assert(ids('حتي تبدأ').includes('bi-analytics'));
});
test('ta marbuta: "منصه تسويق" finds the white-label marketing platform (text: منصة)', () => {
  assert(ids('منصه تسويق').includes('wl-marketing'));
});
test('tatweel in the query: "المـــبيعات" finds the sales services', () => {
  assert(ids('المـــبيعات').includes('ai-sales'));
  assert.deepEqual(ids('المـــبيعات'), ids('المبيعات'));
});
test('both languages at once: English and Arabic words in one query', () => {
  assert(ids('erp المخزون').includes('ai-erp'), 'English name word + Arabic description word');
  assert(ids('Devops').includes('cloud-devops'));
  assert(ids('ديفوبس').length === 0, 'a word that is nowhere finds nothing');
});
test('the group name is searched in both languages', () => {
  const gov = groups.find(g => g.id === 'government');
  const byEn = ids(gov.name[0]), byAr = ids(gov.name[1]);
  for (const id of ['citizen-services', 'government-workflows', 'sovereign-knowledge', 'public-data']) {
    assert(byEn.includes(id), 'English group name finds ' + id);
    assert(byAr.includes(id), 'Arabic group name finds ' + id);
  }
});
