import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

// Single root Vitest project so `npm test` runs the whole correctness core with
// one install. Workspace packages resolve to their TS source (no pre-build), so
// the engine and its dependencies are tested directly.
export default defineConfig({
  resolve: {
    alias: {
      '@trading-journal/shared': r('./packages/shared/src/index.ts'),
      '@trading-journal/reconstruction': r('./packages/reconstruction/src/index.ts'),
    },
  },
  test: {
    include: [
      'packages/**/test/**/*.test.ts',
      'packages/**/src/**/*.test.ts',
      'apps/api/test/**/*.test.ts',
      'apps/web/test/**/*.test.ts',
    ],
    environment: 'node',
  },
});
