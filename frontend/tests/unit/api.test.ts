// Unit tests for the pure parts of lib/api.ts (matrix TST-09): the request schema, validDate, checkOrigin and the status list.
// No database, no network: handleRequest and the other handlers need a D1 database and are covered by tests/api-integration.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {checkOrigin, requestSchema, requestStatuses, validDate} from '../../lib/api';

// ---- dates (Africa/Cairo, working days Sunday to Thursday, tomorrow to 90 days ahead) ------------------------------------
const cairoToday = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
const plusDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekend = (iso: string) => [5, 6].includes(new Date(iso + 'T12:00:00Z').getUTCDay()); // Friday, Saturday

test('validDate: today and the past are refused', () => {
  const today = cairoToday();
  for (const n of [0, -1, -7, -400]) assert.equal(validDate(plusDays(today, n)), false, 'offset ' + n);
});

test('validDate: from tomorrow to day 90 only Sunday to Thursday are accepted, Friday and Saturday are refused', () => {
  const today = cairoToday();
  let accepted = 0, refusedWeekend = 0;
  for (let n = 1; n <= 90; n++) {
    const d = plusDays(today, n);
    const expected = !weekend(d);
    assert.equal(validDate(d), expected, `${d} (day +${n})`);
    if (expected) accepted++; else refusedWeekend++;
  }
  assert.ok(accepted > 60 && refusedWeekend > 20, `checked ${accepted} working days and ${refusedWeekend} weekend days`);
});

test('validDate: day 91 and later are refused', () => {
  const today = cairoToday();
  for (const n of [91, 92, 120, 365]) assert.equal(validDate(plusDays(today, n)), false, 'offset ' + n);
});

test('validDate: text that is not a real calendar date is refused', () => {
  for (const bad of ['', 'tomorrow', '2026-13-01', '2026-02-30', '2026-00-10', '26-1-1', '2026/11/05', '2026-11-5']) assert.equal(validDate(bad), false, JSON.stringify(bad));
});

// ---- origin check ----------------------------------------------------------------------------------------------------
test('checkOrigin: same origin and no Origin header pass; another origin fails', () => {
  const at = (origin?: string) => new Request('https://flowly.example/api/requests', {method: 'POST', headers: origin ? {origin} : {}});
  assert.equal(checkOrigin(at()), true);
  assert.equal(checkOrigin(at('https://flowly.example')), true);
  assert.equal(checkOrigin(at('https://evil.example')), false);
  assert.equal(checkOrigin(at('http://flowly.example')), false, 'another scheme is another origin');
  assert.equal(checkOrigin(at('https://flowly.example:8443')), false, 'another port is another origin');
});

// ---- statuses --------------------------------------------------------------------------------------------------------
test('requestStatuses: nine unique statuses, the first is the one a new request gets', () => {
  assert.equal(requestStatuses.length, 9);
  assert.equal(new Set(requestStatuses).size, 9);
  assert.equal(requestStatuses[0], 'pending_review');
});

test('requestStatuses: the admin screens list the same statuses in the same order', t => {
  const file = fileURLToPath(new URL('../../components/admin/labels.ts', import.meta.url));
  if (!fs.existsSync(file)) return t.skip('components/admin/labels.ts is not in this branch');
  const text = fs.readFileSync(file, 'utf8');
  const listed = [...(text.match(/export const statuses[^=]*=\[([\s\S]*?)\];/)?.[1] ?? '').matchAll(/\['([a-z_]+)'/g)].map(m => m[1]);
  assert.deepEqual(listed, [...requestStatuses]);
});

// ---- request schema ---------------------------------------------------------------------------------------------------
// Test inputs only; the shape and limits are the ones in requestSchema.
const valid = () => ({requestKey: crypto.randomUUID(), name: 'Test Person', email: 'person@example.test', organization: 'Example Org', kind: 'contact', audience: 'business',
  requirements: 'We need to connect our inventory spreadsheets to a weekly report.', consent: true, timezone: 'Africa/Cairo', language: 'en'});
const parse = (patch: Record<string, unknown> = {}) => requestSchema.safeParse({...valid(), ...patch});
const messages = (r: ReturnType<typeof parse>) => (r.success ? [] : r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`));

test('requestSchema: a complete contact request passes and optional fields get their defaults', () => {
  const r = parse();
  assert.ok(r.success, messages(r).join('; '));
  if (!r.success) return;
  assert.deepEqual(r.data.goals, []);
  assert.deepEqual(r.data.recommended, []);
  assert.equal(r.data.date, null);
  assert.equal(r.data.time, null);
  assert.equal(r.data.phone, '');
});

test('requestSchema: text is trimmed before it is checked', () => {
  const r = parse({name: '   Test Person   ', email: '  person@example.test ', requirements: '   ' + valid().requirements + '   '});
  assert.ok(r.success, messages(r).join('; '));
  if (r.success) { assert.equal(r.data.name, 'Test Person'); assert.equal(r.data.email, 'person@example.test'); }
  assert.equal(parse({name: ' a '}).success, false, 'one letter after trimming is too short');
});

test('requestSchema: consent must be exactly true', () => {
  for (const v of [false, 'true', 1, undefined]) assert.equal(parse({consent: v}).success, false, String(v));
});

test('requestSchema: limits on name, email, organization and requirements', () => {
  assert.equal(parse({name: 'x'}).success, false);
  assert.equal(parse({name: 'x'.repeat(151)}).success, false);
  assert.equal(parse({email: 'not-an-email'}).success, false);
  assert.equal(parse({organization: 'x'}).success, false);
  assert.equal(parse({requirements: 'x'.repeat(19)}).success, false, '19 characters is too short');
  assert.equal(parse({requirements: 'x'.repeat(20)}).success, true, '20 characters is enough');
  assert.equal(parse({requirements: 'x'.repeat(5001)}).success, false);
});

test('requestSchema: kind, audience, language, time zone and time slot only accept the listed values', () => {
  assert.equal(parse({kind: 'sales'}).success, false);
  assert.equal(parse({audience: 'partner'}).success, false);
  assert.equal(parse({language: 'fr'}).success, false);
  assert.equal(parse({timezone: 'UTC'}).success, false);
  assert.equal(parse({requestKey: 'not-a-uuid'}).success, false);
  assert.equal(parse({date: '2026-11-05', time: '13:00'}).success, false, '13:00 is not a slot');
  for (const time of ['10:00', '11:00', '12:00', '14:00', '15:00']) assert.equal(parse({date: '2026-11-05', time}).success, true, time);
});

test('requestSchema: a government request needs a department', () => {
  const r = parse({audience: 'government'});
  assert.equal(r.success, false);
  assert.ok(messages(r).some(m => m.startsWith('department')), messages(r).join('; '));
  assert.equal(parse({audience: 'government', department: 'Ministry'}).success, true);
});

test('requestSchema: date and time come together, and a consultation needs a date', () => {
  const onlyDate = parse({date: '2026-11-05'});
  assert.equal(onlyDate.success, false);
  assert.ok(messages(onlyDate).some(m => m.startsWith('date')));
  assert.equal(parse({time: '10:00'}).success, false);
  const consult = parse({kind: 'consultation'});
  assert.equal(consult.success, false);
  assert.ok(messages(consult).some(m => /Consultation date is required/.test(m)), messages(consult).join('; '));
  assert.equal(parse({kind: 'consultation', date: '2026-11-05', time: '10:00'}).success, true);
  assert.equal(parse({date: '2026-11-5', time: '10:00'}).success, false, 'date shape is YYYY-MM-DD');
});

test('requestSchema: list fields are capped', () => {
  assert.equal(parse({goals: Array.from({length: 10}, () => 'goal')}).success, true);
  assert.equal(parse({goals: Array.from({length: 11}, () => 'goal')}).success, false);
  assert.equal(parse({recommended: Array.from({length: 5}, () => 'ai-erp')}).success, false);
  assert.equal(parse({goals: ['x'.repeat(31)]}).success, false);
});
