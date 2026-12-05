// Unit tests: the links in the app resolve to real routes (matrix TST-09). The routes are read from the real router in
// components/FlowlyApp.tsx (the if/else chain on `path`), the links from the same file and from the assistant guide in
// lib/api.ts. Nothing is invented: if a page is added or a link is mistyped, these tests say which.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {groups, industries, insights, services} from '../../lib/catalog';

const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const app = read('../../components/FlowlyApp.tsx');
const api = read('../../lib/api.ts');

// The router chain: from `if(path==='/')content=Home()` to the line before `if(isAdmin)return`.
const start = app.indexOf("if(path==='/')content=Home()");
const end = app.indexOf('if(isAdmin)return', start);
const chain = app.slice(start, end);

function staticRoutes(): Set<string> {
  const routes = new Set<string>(['/admin', '/admin/classic']); // the admin is decided before the chain (isAdmin)
  for (const m of chain.matchAll(/path==='(\/[a-z0-9/-]*)'/g)) routes.add(m[1]);
  for (const m of chain.matchAll(/\[((?:'\/[a-z0-9/-]+',?)+)\]\.includes\(path\)/g)) for (const r of m[1].matchAll(/'(\/[a-z0-9/-]+)'/g)) routes.add(r[1]);
  return routes;
}

test('router: the route list was found in FlowlyApp.tsx (guards the other tests against a refactor)', () => {
  assert.ok(start > 0 && end > start, 'router chain located');
  const routes = staticRoutes();
  for (const r of ['/', '/services', '/industries', '/government', '/about', '/approach', '/engagement', '/insights', '/start', '/consultation', '/contact', '/status', '/privacy', '/terms', '/security']) {
    assert.ok(routes.has(r), 'route missing from the router: ' + r);
  }
});

test('sitemap pages: every fixed page in lib/seo.ts has a route', async () => {
  const {sitePaths} = await import('../../lib/seo');
  const routes = staticRoutes();
  const dynamic = /^\/(services|industries|insights)\/(.+)$/;
  for (const p of sitePaths()) {
    if (dynamic.test(p)) continue;
    assert.ok(routes.has(p), 'sitemap page without a route: ' + p);
  }
});

test('sitemap pages: every service, industry and article page matches a catalog item the router can show', async () => {
  const {sitePaths} = await import('../../lib/seo');
  const ids = new Set(services.map(s => s.id)), slugs = new Set(industries.map(i => i.slug)), arts = new Set(insights.map(a => a.slug));
  for (const p of sitePaths()) {
    const m = p.match(/^\/(services|industries|insights)\/(.+)$/);
    if (!m) continue;
    const ok = m[1] === 'services' ? ids.has(m[2]) : m[1] === 'industries' ? slugs.has(m[2]) : arts.has(m[2]);
    assert.ok(ok, 'no catalog item for ' + p);
  }
  // and the router really has the three detail branches
  for (const prefix of ["startsWith('/services/')", "startsWith('/industries/')", "startsWith('/insights/')"]) assert.ok(app.includes(prefix), 'router branch ' + prefix);
});

test('links in FlowlyApp.tsx: every fixed link goes to a real route or a real catalog page', () => {
  const routes = staticRoutes();
  const ids = new Set(services.map(s => s.id)), slugs = new Set(industries.map(i => i.slug)), arts = new Set(insights.map(a => a.slug));
  const targets = new Set<string>();
  for (const m of app.matchAll(/href="(\/[^"#?]*)/g)) targets.add(m[1]);
  for (const m of app.matchAll(/\],'(\/[a-z0-9/-]*)(?:\?[^']*)?'/g)) targets.add(m[1]); // cta([en, ar], '/path')
  assert.ok(targets.size > 10, 'found the links');
  const bad: string[] = [];
  for (const t of targets) {
    const clean = t.replace(/\/$/, '') || '/';
    if (routes.has(clean) || t === '/account/') continue; // /account/ is the Django account portal, served by nginx
    const m = clean.match(/^\/(services|industries|insights)\/(.+)$/);
    if (m && (m[1] === 'services' ? ids : m[1] === 'industries' ? slugs : arts).has(m[2])) continue;
    bad.push(t);
  }
  assert.deepEqual(bad, [], 'links that do not resolve');
});

test('links in FlowlyApp.tsx: every fixed /services?group= value is a real group', () => {
  const known = new Set(groups.map(g => g.id));
  const used = [...app.matchAll(/\/services\?group=([a-z]+)/g)].map(m => m[1]);
  assert.ok(used.length > 0);
  for (const g of used) assert.ok(known.has(g), 'unknown group in a link: ' + g);
});

test('assistant guide in lib/api.ts: every service it can recommend exists', () => {
  const ids = new Set(services.map(s => s.id));
  const lists = [...api.matchAll(/ids=\[([^\]]*)\]/g)].map(m => [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]));
  assert.ok(lists.length >= 5, 'found the recommendation lists');
  for (const list of lists) for (const id of list) assert.ok(ids.has(id), 'the guide recommends an unknown service: ' + id);
});

test('assistant guide in lib/api.ts: the fixed links it adds are real routes', () => {
  const routes = staticRoutes();
  const targets = [...api.matchAll(/url:[^'"]*'(\/[a-z0-9/-]*)(?:\?[^']*)?'/g)].map(m => m[1]);
  assert.ok(targets.length >= 2);
  // '/services/' + id is built from a catalog id (checked in the test above), so the fixed part is the /services list route.
  for (const t of targets) assert.ok(routes.has(t.replace(/\/$/, '') || '/'), 'guide link without a route: ' + t);
});
