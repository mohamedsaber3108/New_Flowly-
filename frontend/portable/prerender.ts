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
// (PUBLIC_ORIGIN or FRONTEND_URL, the values Django already uses). Non-public hosts are refused. The deploy build
// (FLOWLY_DEPLOY_BUILD=1) fails without a public origin; a dev or CI build stays path-only with a warning.
import fs from 'node:fs';
import path from 'node:path';
import type {Plugin} from 'vite';
import {pageMeta, sitePaths, organizationLd, type PageMeta} from '../lib/seo';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// JSON inside <script>: "<" is escaped so no text can close the script element early.
const jsonLd = (blocks: Record<string, unknown>[]) => blocks.map(b => `<script type="application/ld+json">${JSON.stringify(b).replace(/</g, '\\u003c')}</script>`).join('');

// A canonical must point at the public site: localhost, loopback, private-range, link-local and .local hosts are
// refused (a dev FRONTEND_URL such as http://localhost:5173 must never reach the live pages).
export function isPublicHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h.includes('.') && !h.includes(':')) return false; // "localhost", bare machine names
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  }
  if (h.includes(':')) return !(h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:'));
  return true;
}

export type OriginResult = {origin: string; refused: string[]};
/** The public origin for canonical links, from SITE_ORIGIN, PUBLIC_ORIGIN, then backend/.env (PUBLIC_ORIGIN,
 * FRONTEND_URL). The first public http(s) value wins; non-public values are listed in "refused". */
export function siteOrigin(root: string): OriginResult {
  const refused: string[] = [];
  const pick = (v?: string) => {
    if (!v || !v.trim()) return '';
    try {
      const u = new URL(v.trim());
      if (/^https?:$/.test(u.protocol) && isPublicHost(u.hostname)) return u.origin;
      refused.push(u.origin);
    } catch { refused.push('(not a URL)'); }
    return '';
  };
  const fromEnv = pick(process.env.SITE_ORIGIN) || pick(process.env.PUBLIC_ORIGIN);
  if (fromEnv) return {origin: fromEnv, refused};
  const envFile = path.resolve(root, '..', '..', 'backend', '.env');
  let text = '';
  try { text = fs.readFileSync(envFile, 'utf8'); } catch { /* missing or unreadable: no origin from it */ }
  for (const key of ['PUBLIC_ORIGIN', 'FRONTEND_URL']) { // two keys only; nothing else of this file is used or logged
    const m = new RegExp('^' + key + '=(.*)$', 'm').exec(text);
    const o = pick(m?.[1]?.replace(/^["']|["']$/g, ''));
    if (o) return {origin: o, refused};
  }
  return {origin: '', refused};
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
      const {origin, refused} = siteOrigin(root);
      if (refused.length) console.warn('[prerender] refused non-public origin(s): ' + refused.join(', '));
      if (!origin) {
        // The deploy build (deploy/build-frontend.sh sets FLOWLY_DEPLOY_BUILD=1) must not ship path-only canonicals.
        if (process.env.FLOWLY_DEPLOY_BUILD === '1') {
          throw new Error('[prerender] deploy build without a public site origin. Set SITE_ORIGIN (or PUBLIC_ORIGIN in ' +
            'backend/.env) to the public https address, for example SITE_ORIGIN=https://flowly.example. ' +
            'localhost, 127.x, private-range and .local addresses are refused.');
        }
        console.warn('[prerender] no public SITE_ORIGIN / PUBLIC_ORIGIN: canonical and og:url links are path-only (dev build)');
      }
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
