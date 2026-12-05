// Unit tests for the service catalog (matrix TST-09, FLW-TST-04). Real data from lib/catalog.ts, nothing invented.
// Run: cd frontend && pnpm run test:unit   (node:test through tsx; no extra package)
import test from 'node:test';
import assert from 'node:assert/strict';
import {groups, industries, insights, services, type Local} from '../../lib/catalog';

const ARABIC = /[\u0600-\u06FF]/;
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const isLocal = (v: Local) => Array.isArray(v) && v.length === 2 && v.every(s => typeof s === 'string' && s.trim().length > 0);
// A Local is [English, Arabic]. The Arabic side must hold Arabic letters (it may also hold Latin names such as "AI ERP");
// the English side must not hold any Arabic letter.
const bothLanguages = (v: Local) => isLocal(v) && ARABIC.test(v[1]) && !ARABIC.test(v[0]);

test('groups: unique ids, both languages, every group has at least one service', () => {
  assert.ok(groups.length > 0);
  assert.equal(new Set(groups.map(g => g.id)).size, groups.length, 'unique group ids');
  for (const g of groups) {
    assert.match(g.id, KEBAB);
    assert.ok(bothLanguages(g.name), 'group name ' + g.id);
    assert.ok(bothLanguages(g.desc), 'group description ' + g.id);
    assert.ok(services.some(s => s.group === g.id), 'no service in group ' + g.id);
  }
});

test('services: ids are unique, lower-case kebab-case, and become URL parts safely', () => {
  assert.ok(services.length > 0);
  assert.equal(new Set(services.map(s => s.id)).size, services.length, 'unique service ids');
  for (const s of services) {
    assert.match(s.id, KEBAB, s.id);
    assert.equal(encodeURIComponent(s.id), s.id, 'id needs no URL escaping: ' + s.id);
  }
});

test('services: every item has a name and a description in both languages', () => {
  for (const s of services) {
    assert.ok(bothLanguages(s.name), 'name ' + s.id);
    assert.ok(bothLanguages(s.desc), 'description ' + s.id);
  }
});

test('services: every item belongs to a real group', () => {
  const ids = new Set(groups.map(g => g.id));
  for (const s of services) assert.ok(ids.has(s.group), `${s.id} has unknown group ${s.group}`);
});

test('services: every feature has both languages (the two lists were the same length when built)', () => {
  for (const s of services) {
    assert.ok(s.features.length >= 1, 'features ' + s.id);
    for (const f of s.features) assert.ok(bothLanguages(f), `feature of ${s.id}: ${JSON.stringify(f)}`);
  }
});

test('services: stack lists are not empty and have no blank or padded names', () => {
  for (const s of services) {
    assert.ok(s.stack.length >= 1, 'stack ' + s.id);
    for (const x of s.stack) {
      assert.ok(x.length > 0, 'blank stack name in ' + s.id);
      assert.equal(x, x.trim(), `padded stack name in ${s.id}: "${x}"`);
    }
  }
});

test('services: the 18 blueprint services keep numbers 1 to 18, each once', () => {
  const numbers = services.map(s => s.original).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b);
  assert.deepEqual(numbers, Array.from({length: 18}, (_, i) => i + 1));
});

test('industries: unique slugs, both languages, and every service id they list exists once', () => {
  assert.equal(new Set(industries.map(i => i.slug)).size, industries.length, 'unique industry slugs');
  const ids = new Set(services.map(s => s.id));
  for (const i of industries) {
    assert.match(i.slug, KEBAB);
    assert.ok(bothLanguages(i.name), 'name ' + i.slug);
    assert.ok(bothLanguages(i.desc), 'description ' + i.slug);
    assert.ok(i.services.length >= 1, 'services ' + i.slug);
    assert.equal(new Set(i.services).size, i.services.length, 'no repeated service in ' + i.slug);
    for (const id of i.services) assert.ok(ids.has(id), `${i.slug} lists unknown service ${id}`);
  }
});

test('insights: unique slugs, both languages, body is heading and paragraph pairs (the page shows even items as h2)', () => {
  assert.equal(new Set(insights.map(a => a.slug)).size, insights.length, 'unique insight slugs');
  for (const a of insights) {
    assert.match(a.slug, KEBAB);
    assert.ok(isLocal(a.category), 'category ' + a.slug);
    assert.ok(bothLanguages(a.title), 'title ' + a.slug);
    assert.ok(bothLanguages(a.desc), 'description ' + a.slug);
    assert.ok(a.body.length >= 2 && a.body.length % 2 === 0, 'body of ' + a.slug);
    for (const p of a.body) assert.ok(bothLanguages(p), 'body item of ' + a.slug);
  }
});
