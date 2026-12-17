import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The dev server proxies /api to the backend so the app is same-origin (no CORS,
// and Server-Sent Events stream cleanly). In production, serve behind one origin.
export default defineConfig({
  plugins: [react()],
  // Read VITE_-prefixed vars from the single repo-root .env.
  envDir: '../../',
  css: {
    // Co-located styles use kebab-case class names in CSS but are referenced as
    // camelCase in TSX (e.g. `.account-profile` → `styles.accountProfile`), so the
    // module must expose camelCase keys. Without this, those refs resolve to
    // undefined and the styles silently don't apply.
    modules: { localsConvention: 'camelCaseOnly' },
  },
  server: {
    // Honor a harness/CI-assigned port (PORT env) so the dev server can run
    // alongside another instance; falls back to 5173 for a plain `npm run dev`.
    port: Number(process.env.PORT) || 5173,
    proxy: {
      '/api': { target: 'http://localhost:3001', changeOrigin: true },
    },
  },
});
