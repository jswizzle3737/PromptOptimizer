import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalPrompt, saveLocalLibrary, loadLibrary, restoreDeletedPrompts, applyBackupImport } from '../src/local-store.ts';
import { LIMITS, validateBackupPayload } from '../shared/library.js';

test('web saves, restore and backup merges cannot displace a full local library', () => {
  const store = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value)
  } });
  try {
    const saved = saveLocalLibrary(Array.from({length: LIMITS.entries}, (_, i) => ({id: String(i), text: 'saved'})));
    assert.throws(() => createLocalPrompt({text: 'new'}), /Make room/);
    assert.throws(() => restoreDeletedPrompts([{id: 'old', text: 'old'}]), /Make room/);
    const report = applyBackupImport(validateBackupPayload([{id: 'overflow', text: 'new', pinned: true}]));
    assert.equal(report.skippedPrompts, 1);
    assert.deepEqual(loadLibrary(), saved);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
