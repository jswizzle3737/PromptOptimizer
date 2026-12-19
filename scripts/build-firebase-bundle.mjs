/**
 * Bundles src/firebase.ts into shared/firebase-client.js for zero-build Chrome MV3 extension pages.
 * Keeps MV3 CSP strict (no remote CDN scripts) while using the exact same Firebase SDK & config.
 * Supports env-var overrides (FIREBASE_API_KEY, FIREBASE_APP_ID, FIREBASE_MESSAGING_SENDER_ID,
 * FIREBASE_OAUTH_CLIENT_ID) so production credentials do not need to be committed to source.
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const fileConfig = JSON.parse(readFileSync(join(root, 'firebase-applet-config.json'), 'utf8'));
const config = {
  ...fileConfig,
  apiKey: process.env.FIREBASE_API_KEY || fileConfig.apiKey,
  appId: process.env.FIREBASE_APP_ID || fileConfig.appId,
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || fileConfig.messagingSenderId,
  oAuthClientId: process.env.FIREBASE_OAUTH_CLIENT_ID || fileConfig.oAuthClientId
};
const missing = ['projectId', 'appId', 'apiKey', 'authDomain', 'messagingSenderId', 'firestoreDatabaseId'].filter(k => !config[k]);
if (missing.length) {
  throw new Error(
    `Missing Firebase config field(s): ${missing.join(', ')}. ` +
    'Provide them via FIREBASE_* environment variables or firebase-applet-config.json.'
  );
}

const configOverridePlugin = {
  name: 'firebase-config-env-override',
  setup(b) {
    b.onLoad({ filter: /firebase-applet-config\.json$/ }, () => ({
      contents: JSON.stringify(config),
      loader: 'json'
    }));
  }
};

await build({
  entryPoints: [join(root, 'src/firebase.ts')],
  outfile: join(root, 'shared/firebase-client.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome120'],
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  plugins: [configOverridePlugin]
});

console.log('Built shared/firebase-client.js');
