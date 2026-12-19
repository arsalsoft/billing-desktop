// The phone app's web part (wrapped by Capacitor in android/): the same React screens as the
// desktop, with src/phone/main.tsx as the start. Output: dist-phone/ (not in git).
//   npm run phone:build                 the app (Android)
//   vite build -c vite.phone.config.ts --mode screens   screenshot build (made-up data only)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string };

export default defineConfig(({ mode }) => ({
  root: resolve(import.meta.dirname, 'src/phone'),
  base: './',
  publicDir: false,
  plugins: [
    react(),
    // The screenshot build talks to the local fake Google server; the real app never does.
    mode === 'screens' && {
      name: 'screens-csp',
      transformIndexHtml: (html: string) => html.replace("connect-src 'self'", "connect-src 'self' http://127.0.0.1:*"),
    },
  ],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: {
    outDir: resolve(import.meta.dirname, mode === 'screens' ? 'dist-phone-screens' : 'dist-phone'),
    emptyOutDir: true,
    target: 'chrome100',
    sourcemap: false,
  },
}));
