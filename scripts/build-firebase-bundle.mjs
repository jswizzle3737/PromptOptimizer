/**
 * Bundles src/firebase-extension.ts into shared/firebase-client.js for zero-build Chrome MV3 extension pages.
 * Uses firebase/auth/web-extension so the bundle carries no remotely hosted code (MV3 policy, strict CSP),
 * while sharing the same Firebase app, Firestore and config as the web companion (src/firebase.ts).
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

await build({
  entryPoints: [join(root, 'src/firebase-extension.ts')],
  outfile: join(root, 'shared/firebase-client.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome120'],
  minify: true,
  sourcemap: false,
  legalComments: 'none'
});

// Guard: the extension bundle must never fetch scripts at runtime.
const out = readFileSync(join(root, 'shared/firebase-client.js'), 'utf8');
for (const remote of ['apis.google.com/js/api.js', 'www.google.com/recaptcha', 'recaptcha/api.js']) {
  if (out.includes(remote)) {
    throw new Error(`shared/firebase-client.js references remote code (${remote}). Import from firebase/auth/web-extension only.`);
  }
}

console.log('Built shared/firebase-client.js');
