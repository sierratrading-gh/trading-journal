// Mark the ESM output directory so Node treats its .js files as ES modules.
// (The CJS output is the package default; Vite/rollup consume the ESM build,
// where real `export *` is statically analyzable.)
import { writeFileSync, mkdirSync } from 'node:fs';

mkdirSync(new URL('../dist/esm/', import.meta.url), { recursive: true });
writeFileSync(new URL('../dist/esm/package.json', import.meta.url), JSON.stringify({ type: 'module' }, null, 2));
