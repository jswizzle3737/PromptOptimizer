/**
 * Build dist/promptoptimizer-<version>.zip from the exact files the browser
 * fixture loads. Run with "node package.mjs" from a source checkout.
 */
import {
  readFileSync, mkdirSync, mkdtempSync, rmSync, copyFileSync, statSync,
  lstatSync, chmodSync, utimesSync, renameSync
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = dirname(fileURLToPath(import.meta.url));
const { files } = JSON.parse(readFileSync(join(root, 'ship-files.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw Error('Invalid extension version');

const needed = [
  'manifest.json', manifest.background.service_worker, manifest.side_panel.default_path,
  manifest.options_ui.page, 'offscreen/offscreen.html', 'offscreen/offscreen.js',
  ...Object.values(manifest.icons),
  ...manifest.content_scripts.flatMap(c => [...c.js, ...(c.css || [])]),
  ...manifest.web_accessible_resources.flatMap(w => w.resources)
];
const missing = needed.filter(p => !files.includes(p));
if (missing.length) throw Error('Missing from ship-files.json: ' + missing.join(', '));
if (new Set(files).size !== files.length) throw Error('Duplicate package entry');
for (const file of files) {
  const parts = file.split('/');
  if (!parts.every(p => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(p))) throw Error('Invalid package path: ' + file);
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    if (lstatSync(path).isSymbolicLink()) throw Error('Unexpected symlink: ' + file);
  }
  if (!statSync(path).isFile()) throw Error('Expected a runtime file: ' + file);
}

const dist = join(root, 'dist');
mkdirSync(dist, { recursive: true });
const stage = mkdtempSync(join(dist, 'stage-'));
const name = `promptoptimizer-${manifest.version}.zip`;
const zip = join(dist, name);
try {
  // Fixed timestamps, permissions and ordering make repeated Unix builds identical.
  const epoch = new Date('2000-01-01T00:00:00Z');
  files.sort();
  for (const file of files) {
    const target = join(stage, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, file), target);
    chmodSync(target, 0o644);
    utimesSync(target, epoch, epoch);
  }
  const options = { cwd: stage, stdio: 'inherit', env: { ...process.env, TZ: 'UTC', ZIPOPT: '' } };
  // Windows bsdtar preserves the forward slashes required by Chrome.
  const result = process.platform === 'win32'
    ? spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
      ['-a', '-c', '-f', name, ...files], options)
    : spawnSync('zip', ['-Xq', name, ...files], options);
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('Zipping failed.');
  // Replace the previous archive only once a complete new one exists.
  renameSync(join(stage, name), zip);
  console.log(`${zip}\n${files.length} files, ${(statSync(zip).size / 1024).toFixed(0)} KB`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
