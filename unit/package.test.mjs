import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const exists = p => existsSync(new URL(`../${p}`, import.meta.url));

/* ship-files.json decides what reaches users (package.mjs) and what the
   browser test loads (test_extension.js). A folder missing from it once
   made the offscreen Nano host fail only in the packaged build. */
test('every file the manifest or the Nano bridge needs is in the ship list', () => {
  const { files } = JSON.parse(read('ship-files.json'));
  const manifest = JSON.parse(read('manifest.json'));
  const bridge = read('background/nano-bridge.js');
  const offscreenUrl = bridge.match(/OFFSCREEN_URL = '([^']+)'/)[1];
  const needed = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_ui.page,
    offscreenUrl,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap(c => [...c.js, ...(c.css || [])]),
    ...manifest.web_accessible_resources.flatMap(w => w.resources)
  ];
  for (const p of needed) {
    assert.ok(files.some(f => p === f || p.startsWith(`${f}/`)), `${p} is not shipped`);
    assert.ok(exists(p), `${p} does not exist`);
  }
  for (const dev of ['.research', 'design-preview', 'unit', 'docs', 'release-tools', 'test_extension.js']) {
    assert.ok(!files.includes(dev), `${dev} must not ship`);
  }
});

test('minimum Chrome version covers trusted local storage and the Nano bridge', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.minimum_chrome_version, '140');
  assert.match(read('background/service-worker.js'), /accessLevel: 'TRUSTED_CONTEXTS'/);
  assert.match(read('background/nano-bridge.js'), /chrome\.runtime\.getContexts/);
});

test('CI preserves validated artifact identity without a publication path', () => {
  const ci = read('.github/workflows/ci.yml');
  const testJob = ci.slice(0, ci.indexOf('\n  chrome-minimum:'));
  const ordered = ['Package the extension', 'Validate manifest and zip', 'Verify installed unpacked-extension upgrade', 'Record validated package identity', 'Upload validated ZIP'].map(name => testJob.indexOf('- name: ' + name));
  assert.ok(ordered.every((index, i) => index >= 0 && (i === 0 || index > ordered[i - 1])));
  assert.match(testJob, /actions\/upload-artifact@v4/);
  assert.match(testJob, /sha256sum "dist\/\$zip_name"/);
  assert.match(testJob, /validated-promptoptimizer-\$GITHUB_RUN_ID-\$GITHUB_RUN_ATTEMPT/);
  assert.match(testJob, /zip_sha256:.*steps\.package_identity\.outputs\.zip_sha256/);
  assert.match(testJob, /artifact_name:.*steps\.package_identity\.outputs\.artifact_name/);
  assert.match(testJob, /path: dist\/.*steps\.package_identity\.outputs\.zip_name/);
  assert.match(testJob, /if-no-files-found: error/);
  assert.doesNotMatch(ci, /(?:^  release:|gh\s+release|contents:\s*write|workflow_dispatch)/m);
  assert.ok(exists('release-tools/release-gate.mjs'));
});
