import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeStub } from './helpers.mjs';
import { setPendingPrompt, takePendingPrompt, getSites, SITES_KEY } from '../shared/storage.js';

test('a parked prompt is returned once and then cleared', async () => {
  installChromeStub();
  await setPendingPrompt(7, { text: 'rough draft', autoRun: true });
  const first = await takePendingPrompt(7);
  assert.equal(first.text, 'rough draft');
  assert.equal(first.autoRun, true);
  assert.equal(await takePendingPrompt(7), null);
});

test('a parked prompt older than two minutes is discarded', async () => {
  const stub = installChromeStub();
  await setPendingPrompt(7, { text: 'stale' });
  stub.__session['promptcraft_pending.7'].at = Date.now() - 3 * 60 * 1000;
  assert.equal(await takePendingPrompt(7), null);
});

test('only the originating tab can consume or auto-run a parked selection', async () => {
  installChromeStub();
  await setPendingPrompt(7, { text: 'private', autoRun: true });
  assert.equal(await takePendingPrompt(8), null);
  assert.equal(await takePendingPrompt(), null);
  await setPendingPrompt(8, { text: 'other' });
  assert.equal((await takePendingPrompt(7)).text, 'private');
  assert.equal((await takePendingPrompt(8)).text, 'other');
});

test('nothing parked yields null', async () => {
  installChromeStub();
  assert.equal(await takePendingPrompt(7), null);
});

test('the parked prompt lives in session storage, never in local', async () => {
  const stub = installChromeStub();
  await setPendingPrompt(7, { text: 'private' });
  assert.ok(!('promptcraft_pending.7' in stub), 'must not be persisted to chrome.storage.local');
  assert.ok('promptcraft_pending.7' in stub.__session);
});

test('getSites tolerates a missing or corrupt value', async () => {
  installChromeStub();
  assert.deepEqual(await getSites(), []);
  installChromeStub({ [SITES_KEY]: 'not-an-array' });
  assert.deepEqual(await getSites(), []);
  installChromeStub({ [SITES_KEY]: ['https://example.com'] });
  assert.deepEqual(await getSites(), ['https://example.com']);
});
