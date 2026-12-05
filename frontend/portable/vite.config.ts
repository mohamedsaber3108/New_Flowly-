import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';
import {prerenderHead} from './prerender';

// In development every path that production serves from Django (behind nginx) is proxied to the
// Django dev server, so the site behaves the same on http://127.0.0.1:5173 as on the live domain.
const backend = process.env.FLOWLY_BACKEND || 'http://127.0.0.1:3000';
// '/admin' is the web admin (FLW-ADM-02), served by this app. The Django admin lives at the secret ADMIN_URL in
// backend/.env; for local dev set ADMIN_URL to something other than admin/ and add that path here if you need it.
const djangoPaths = ['/api', '/health', '/account', '/accounts', '/static', '/media', '/robots.txt', '/sitemap.xml'];

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  publicDir: '../public',
  plugins: [react(), prerenderHead()],
  // The admin's environment badge (LOCAL, STAGING, PRODUCTION). Unset or unknown means PRODUCTION, never hidden.
  define: {'process.env.NEXT_PUBLIC_FLOWLY_ENV': JSON.stringify(process.env.NEXT_PUBLIC_FLOWLY_ENV || '')},
  server: {proxy: Object.fromEntries(djangoPaths.map(p => [p, {target: backend, changeOrigin: false}]))},
  build: {outDir: '../ec2-dist/public', emptyOutDir: true, sourcemap: false},
});
