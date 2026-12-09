import { defineConfig } from 'astro/config';

// The download dashboard for Tarjei (LAUNCH.md section 13). Never indexed, never linked.
export default defineConfig({
  vite: {
    build: {
      // The CSP has `script-src 'self'` with no 'unsafe-inline' (firebase.json), so a small <script> must still be
      // emitted as a file instead of inlined into the page.
      assetsInlineLimit: (path) => (/\.[cm]?[jt]s$/.test(path) ? false : undefined),
    },
  },
});
