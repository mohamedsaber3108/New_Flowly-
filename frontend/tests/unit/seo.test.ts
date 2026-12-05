// Unit tests for lib/seo.ts (matrix TST-09): the page list, the sitemap and robots.txt text. Built from the real catalog.
import test from 'node:test';
import assert from 'node:assert/strict';
import {industries, insights, services} from '../../lib/catalog';
import {robotsText, sitemapXml, sitePaths} from '../../lib/seo';

test('sitePaths: 8 fixed pages plus one page per service, industry and insight, all unique and absolute', () => {
  const paths = sitePaths();
  assert.equal(paths.length, 8 + services.length + industries.length + insights.length);
  assert.equal(new Set(paths).size, paths.length, 'no page listed twice');
  for (const p of paths) assert.match(p, /^\/[a-z0-9\-/]*$/, 'plain lower-case path: ' + p);
  assert.equal(paths[0], '/');
});

test('sitePaths: private and form pages are not in the sitemap', () => {
  const paths = new Set(sitePaths());
  for (const hidden of ['/team', '/admin', '/status', '/contact', '/consultation', '/start', '/privacy', '/terms', '/account']) assert.equal(paths.has(hidden), false, hidden);
});

test('sitemapXml: valid shell, one <url><loc> per page, and no double slash when the origin ends with /', () => {
  const xml = sitemapXml('https://flowly.example/');
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'));
  assert.ok(xml.endsWith('\n</urlset>'));
  const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => m[1]);
  assert.deepEqual(locs, sitePaths().map(p => 'https://flowly.example' + p));
  assert.equal(xml.includes('example//'), false);
  assert.equal(xml.includes('&'), false, 'nothing here needs XML escaping');
});

test('sitemapXml: the same text for an origin with and without the trailing slash', () => {
  assert.equal(sitemapXml('https://flowly.example'), sitemapXml('https://flowly.example/'));
});

test('robotsText: allows the site, blocks the API and the private pages, and names the sitemap', () => {
  const text = robotsText('https://flowly.example/');
  const lines = text.trim().split('\n');
  assert.equal(lines[0], 'User-agent: *');
  assert.ok(lines.includes('Allow: /'));
  for (const blocked of ['/api/', '/team', '/status', '/contact', '/consultation', '/start', '/privacy', '/terms']) assert.ok(lines.includes('Disallow: ' + blocked), blocked);
  assert.equal(lines.at(-1), 'Sitemap: https://flowly.example/sitemap.xml');
  assert.ok(text.endsWith('\n'));
});

test('robotsText: nothing it blocks is listed in the sitemap (the two files do not contradict each other)', () => {
  const blocked = robotsText('https://x.example').split('\n').filter(l => l.startsWith('Disallow: ')).map(l => l.slice('Disallow: '.length));
  for (const p of sitePaths()) for (const b of blocked) assert.equal(p.startsWith(b), false, `${p} is in the sitemap but blocked by Disallow: ${b}`);
});
