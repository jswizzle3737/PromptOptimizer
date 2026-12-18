/**
 * Bundles src/firebase.ts into shared/firebase-client.js for zero-build Chrome MV3 extension pages.
 * Keeps MV3 CSP strict (no remote CDN scripts) while using the exact same Firebase SDK & config.
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

await build({
  entryPoints: [join(root, 'src/firebase.ts')],
  outfile: join(root, 'shared/firebase-client.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome120'],
  minify: true,
  sourcemap: false,
  legalComments: 'none'
});

console.log('Built shared/firebase-client.js');
