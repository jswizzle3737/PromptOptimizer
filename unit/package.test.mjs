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
  for (const dev of ['.research', 'design-preview', 'unit', 'docs', 'test_extension.js']) {
    assert.ok(!files.includes(dev), `${dev} must not ship`);
  }
});

test('minimum Chrome version covers trusted local storage and the Nano bridge', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.minimum_chrome_version, '140');
  assert.match(read('background/service-worker.js'), /accessLevel: 'TRUSTED_CONTEXTS'/);
  assert.match(read('background/nano-bridge.js'), /chrome\.runtime\.getContexts/);
});

test('release publishes only the same workflow validated artifact', () => {
  const ci = read('.github/workflows/ci.yml');
  const publish = ci.slice(ci.indexOf('\n  release:'));
  const testJob = ci.slice(0, ci.indexOf('\n  chrome-minimum:'));
  assert.ok(testJob.indexOf('Validate manifest and zip') < testJob.indexOf('Upload validated ZIP'));
  assert.match(testJob, /actions\/upload-artifact@v4/);
  assert.match(testJob, /sha256sum/);
  assert.match(publish, /actions\/download-artifact@v4/);
  assert.match(publish, /needs\.test\.outputs\.artifact_name/);
  assert.match(publish, /needs\.test\.outputs\.zip_sha256/);
  assert.match(publish, /sha256sum --check --strict/);
  assert.ok(publish.indexOf('sha256sum --check --strict') < publish.indexOf('gh release create'));
  assert.doesNotMatch(publish, /node package\.mjs/);
  assert.match(publish, /needs: \[test, chrome-minimum\]/);
});
