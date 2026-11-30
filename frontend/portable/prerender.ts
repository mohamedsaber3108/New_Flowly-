// FLW-NEW-03: build-time head prerender. After the build, every listed public page (lib/seo.ts sitePaths(), the same
// list as the Django sitemap) gets its own <route>/index.html: the same app shell, with that page's title,
// description, canonical link, og:url and JSON-LD in the FIRST HTML (crawlers and link previews see them without
// running the app). nginx already serves these files: its "try_files $uri $uri/ /index.html" finds <route>/index.html
// through "$uri/", in the same location (same security headers), and the SPA boots on them as before (same assets).
//
// The root index.html is also the fallback for every other address, so it gets the Organization block but NO
// canonical (a canonical there would point every unlisted page, and every 404, at the home page).
//
// English only: the site has one URL per page and the language is a browser setting; hreflang needs language URLs
// first (owner decision). The canonical origin comes from SITE_ORIGIN, else PUBLIC_ORIGIN, else backend/.env
// (PUBLIC_ORIGIN or FRONTEND_URL, the values Django already uses). Without one (CI) the links are path-only and a
// warning is printed. shortcut: path-only canonical in that case; set SITE_ORIGIN in CI if previews need absolute URLs.
import fs from 'node:fs';
import path from 'node:path';
import type {Plugin} from 'vite';
import {pageMeta, sitePaths, organizationLd, type PageMeta} from '../lib/seo';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// JSON inside <script>: "<" is escaped so no text can close the script element early.
const jsonLd = (blocks: Record<string, unknown>[]) => blocks.map(b => `<script type="application/ld+json">${JSON.stringify(b).replace(/</g, '\\u003c')}</script>`).join('');

export function siteOrigin(root: string): string {
  const pick = (v?: string) => {
    if (!v) return '';
    try { const u = new URL(v.trim()); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; }
  };
  const fromEnv = pick(process.env.SITE_ORIGIN) || pick(process.env.PUBLIC_ORIGIN);
  if (fromEnv) return fromEnv;
  const envFile = path.resolve(root, '..', '..', 'backend', '.env');
  if (fs.existsSync(envFile)) {
    const text = fs.readFileSync(envFile, 'utf8'); // read two keys only; nothing else of this file is used or logged
    for (const key of ['PUBLIC_ORIGIN', 'FRONTEND_URL']) {
      const m = new RegExp('^' + key + '=(.*)$', 'm').exec(text);
      const o = pick(m?.[1]?.replace(/^["']|["']$/g, ''));
      if (o) return o;
    }
  }
  return '';
}

export function headFor(shell: string, meta: PageMeta | null, origin: string): string {
  let html = shell;
  const set = (re: RegExp, value: string) => { if (!re.test(html)) throw new Error('prerender: the app shell has no ' + re); html = html.replace(re, value); };
  if (meta) {
    set(/<title>[^<]*<\/title>/, `<title>${esc(meta.title)}</title>`);
    set(/<meta name="description" content="[^"]*"\/>/, `<meta name="description" content="${esc(meta.description)}"/>`);
    set(/<meta property="og:title" content="[^"]*"\/>/, `<meta property="og:title" content="${esc(meta.title)}"/>`);
    set(/<meta property="og:description" content="[^"]*"\/>/, `<meta property="og:description" content="${esc(meta.description)}"/>`);
  }
  const url = (origin || '') + (meta?.path || '');
  const extra = (meta ? `<link rel="canonical" href="${esc(url)}"/><meta property="og:url" content="${esc(url)}"/>` : '') +
    jsonLd(meta ? meta.jsonLd : [organizationLd(origin)]);
  set(/<link rel="icon" href="\/favicon.svg"\/>/, `<link rel="icon" href="/favicon.svg"/>${extra}`);
  return html;
}

export function prerenderHead(): Plugin {
  let outDir = '', root = '';
  return {
    name: 'flowly-prerender-head',
    apply: 'build',
    configResolved(c) { root = c.root; outDir = path.resolve(c.root, c.build.outDir); },
    closeBundle() {
      const shellFile = path.join(outDir, 'index.html');
      if (!fs.existsSync(shellFile)) return; // not the client build
      const shell = fs.readFileSync(shellFile, 'utf8');
      const origin = siteOrigin(root);
      if (!origin) console.warn('[prerender] no SITE_ORIGIN / PUBLIC_ORIGIN: canonical and og:url links are path-only');
      let count = 0;
      for (const p of sitePaths()) {
        if (p === '/') continue; // the shell itself, below
        const meta = pageMeta(p, origin);
        if (!meta) throw new Error('prerender: no meta for listed page ' + p);
        const dir = path.join(outDir, ...p.split('/').filter(Boolean));
        fs.mkdirSync(dir, {recursive: true});
        fs.writeFileSync(path.join(dir, 'index.html'), headFor(shell, meta, origin));
        count++;
      }
      fs.writeFileSync(shellFile, headFor(shell, null, origin)); // root: Organization only, no canonical (fallback page)
      console.log(`[prerender] ${count} pages with their own head` + (origin ? ` (${origin})` : ''));
    },
  };
}
