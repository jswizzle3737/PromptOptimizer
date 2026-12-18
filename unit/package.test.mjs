import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, lstatSync } from 'node:fs';
import { posix } from 'node:path';
import { assertIdenticalManifest } from '../release-tools/manifest-integrity.mjs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const exists = p => existsSync(new URL(`../${p}`, import.meta.url));

/* ship-files.json decides what reaches users (package.mjs) and what the
   browser test loads (test_extension.js). A folder missing from it once
   made the offscreen email style host fail only in the packaged build. */
test('every file the manifest or the email style bridge needs is in the ship list', () => {
  const { files } = JSON.parse(read('ship-files.json'));
  const manifest = JSON.parse(read('manifest.json'));
  const bridge = read('background/email-style-bridge.js');
  const offscreenUrl = bridge.match(/OFFSCREEN_URL = '([^']+)'/)[1];
  const needed = [
    manifest.background.service_worker,
    manifest.side_panel.default_path,
    manifest.options_ui.page,
    offscreenUrl,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap(c => [...c.js, ...(c.css || [])]),
    ...manifest.web_accessible_resources.flatMap(w => w.resources)
  ];
  for (const p of needed) {
    assert.ok(files.includes(p), `${p} is not shipped`);
    assert.ok(exists(p), `${p} does not exist`);
  }
});

test('ship list contains only runtime files and covers relative module and HTML references', () => {
  const { files } = JSON.parse(read('ship-files.json'));
  assert.equal(files.length, new Set(files).size);
  for (const file of files) {
    assert.ok(lstatSync(new URL('../' + file, import.meta.url)).isFile(), file);
    assert.match(file, /^(?:manifest\.json|assets\/(?:logo\.png|potion-q4\.bin|potion-LICENSE\.txt)|icons\/icon-\d+\.png|(?:background|content|offscreen|options|popup|shared)\/[\w-]+\.(?:css|html|js))$/);
    if (!/\.(js|html)$/.test(file)) continue;
    const references = file.endsWith('.html')
      ? /\b(?:src|href)=["']([^"']+\.(?:js|css|png))["']/g
      : /\b(?:from\s*|import\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+)["']/g;
    for (const [, relative] of read(file).matchAll(references)) {
      const dependency = posix.join(posix.dirname(file), relative);
      assert.ok(files.includes(dependency), file + ' needs ' + dependency);
    }
  }
});

test('minimum Chrome version covers trusted local storage and the email style bridge', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.minimum_chrome_version, '140');
  assert.match(read('background/service-worker.js'), /accessLevel: 'TRUSTED_CONTEXTS'/);
  assert.match(read('background/email-style-bridge.js'), /chrome\.runtime\.getContexts/);
});

test('CI preserves validated artifact identity without a publication path', () => {
  const ci = read('.github/workflows/ci.yml');
  const testJob = ci.slice(0, ci.indexOf('\n  chrome-minimum:'));
  const ordered = ['Package the extension', 'Validate manifest and zip', 'Verify installed unpacked-extension upgrade', 'Record validated package identity', 'Upload validated ZIP'].map(name => testJob.indexOf('- name: ' + name));
  assert.ok(ordered.every((index, i) => index >= 0 && (i === 0 || index > ordered[i - 1])));
  assert.match(testJob, /actions\/upload-artifact@[a-f0-9]{40} # v7\./);
  assert.match(testJob, /sha256sum "dist\/\$zip_name"/);
  assert.match(testJob, /validated-promptoptimizer-\$GITHUB_RUN_ID-\$GITHUB_RUN_ATTEMPT/);
  assert.match(testJob, /zip_sha256:.*steps\.package_identity\.outputs\.zip_sha256/);
  assert.match(testJob, /artifact_name:.*steps\.package_identity\.outputs\.artifact_name/);
  assert.match(testJob, /path: dist\/.*steps\.package_identity\.outputs\.zip_name/);
  assert.match(testJob, /if-no-files-found: error/);
  assert.doesNotMatch(ci, /(?:^  release:|gh\s+release|contents:\s*write|workflow_dispatch)/m);
  assert.ok(exists('release-tools/release-gate.mjs'));
});


test('patch release validates both pinned published upgrade baselines', () => {
  const workflow = read('.github/workflows/ci.yml');
  const upgrade = read('test_upgrade.mjs');
  for (const [version, digest] of [
    ['1.7.2', 'cfd88244c752fbf9bd5162431c06f712bcf59036490012a82db68de01dbb126e'],
    ['1.8.0', '78c3bed31482dc37dd89d709953c34d9f18aff7db311f8a1eeb1fd508f1c2072']
  ]) {
    assert.ok(workflow.includes('/releases/download/v' + version + '/promptoptimizer-' + version + '.zip'));
    assert.ok(workflow.includes(digest));
    assert.ok(upgrade.includes(digest));
    assert.ok(workflow.includes('node test_upgrade.mjs "$RUNNER_TEMP/promptoptimizer-' + version + '.zip" "dist/promptoptimizer-$version.zip"'));
  }
  assert.ok(upgrade.includes('Object.hasOwn(publishedBaselines,oldDigest)'));
  assert.ok(upgrade.includes('Candidate version must be newer than the published baseline'));
  assert.ok(upgrade.includes('assert.equal(after.version,newVersion)'));
});


test('both validation jobs discard checkout credentials before executing candidate code', () => {
  const workflow = read('.github/workflows/ci.yml');
  const checkouts = [...workflow.matchAll(/uses: actions\/checkout@v7\n\s+with:\n\s+persist-credentials: false/g)];
  assert.equal(checkouts.length, 2);
});

test('package manifest validation requires identical bytes, not just name and version', () => {
  const source = Buffer.from(read('manifest.json'), 'utf8');
  const original = JSON.parse(source.toString('utf8'));
  assert.doesNotThrow(() => assertIdenticalManifest(source, Buffer.from(source)));
  for (const changed of [
    { ...original, permissions: [...original.permissions, 'tabs'] },
    { ...original, host_permissions: ['<all_urls>'] },
    { ...original, content_scripts: [] },
    { ...original, background: { service_worker: 'different.js' } }
  ]) {
    assert.equal(changed.version, original.version);
    assert.throws(() => assertIdenticalManifest(source, Buffer.from(JSON.stringify(changed))), /bytes do not match/);
  }
  assert.throws(() => assertIdenticalManifest(source, Buffer.concat([source, Buffer.from(' ')])), /bytes do not match/);
  assert.throws(() => assertIdenticalManifest(source, Buffer.alloc(0)), /bytes do not match/);
  assert.throws(() => assertIdenticalManifest(source, source.toString('utf8')), /bytes do not match/);
  assert.throws(() => assertIdenticalManifest(Buffer.alloc(0), Buffer.alloc(0)), /bytes do not match/);
  const workflow = read('.github/workflows/ci.yml');
  assert.ok(workflow.includes("const raw = readFileSync('manifest.json');"));
  assert.ok(workflow.includes("const packed = spawnSync('unzip', ['-p', zip, 'manifest.json']);"));
  assert.ok(workflow.includes('assertIdenticalManifest(raw, packed.stdout);'));
});
