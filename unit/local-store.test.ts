import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearLocalStoreCache,
  ensureSeeded,
  saveLocalSettings,
  saveLocalHistory,
  loadHistory,
  createLocalPrompt,
  loadLibrary,
  upsertLocalFramework,
  deleteLocalFramework,
  restoreDeletedFramework,
  loadFrameworks,
  restoreDeletedHistory,
  saveChainRunSnapshot,
  deleteSavedChainRun,
  restoreSavedChainRun,
  loadSavedChainRuns
} from '../src/local-store';

function installMockStorage() {
  const map = new Map<string, string>();
  let failKeyOnce: string | null = null;
  const prev = globalThis.localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      if (failKeyOnce && k === failKeyOnce) {
        failKeyOnce = null;
        const err = new Error('Storage full');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem: (k: string) => map.delete(k),
    clear: () => map.clear()
  };
  clearLocalStoreCache();
  return {
    armQuotaErrorOnce: (key: string) => { failKeyOnce = key; },
    restore: () => {
      clearLocalStoreCache();
      (globalThis as any).localStorage = prev;
    }
  };
}

test('local-store recovers gracefully from QuotaExceededError by pruning oldest history entries', () => {
  const mock = installMockStorage();
  try {
    ensureSeeded();
    saveLocalSettings({ maxHistoryItems: 50 });
    const bigHistory = Array.from({ length: 45 }, (_, i) => ({
      id: `h_${i}`,
      timestamp: 1000 + i,
      original: `orig ${i}`,
      optimized: `opt ${i}`,
      framework: 'smart-expand',
      engine: 'offline',
      degraded: false
    }));
    saveLocalHistory(bigHistory);
    assert.equal(loadHistory().length, 45);

    // First library write throws QuotaExceededError; writeJson trims history to 20 and retries cleanly
    mock.armQuotaErrorOnce('po_companion_library');
    const created = createLocalPrompt({ title: 'After quota', text: 'Write a crisp executive summary.' });
    assert.ok(loadLibrary().some(item => item.id === created.id));
    assert.equal(loadHistory().length, 20);
  } finally {
    mock.restore();
  }
});

test('local-store Undo helpers restore deleted frameworks, history entries, and saved chain runs', () => {
  const mock = installMockStorage();
  try {
    ensureSeeded();

    // Framework delete + Undo restore
    const fw = upsertLocalFramework({
      name: 'Launch Brief',
      tagline: 'Crisp launch checklist',
      systemPrompt: 'Rewrite into a launch brief.'
    });
    deleteLocalFramework(fw.id);
    assert.ok(!loadFrameworks().some(item => item.id === fw.id));
    restoreDeletedFramework(fw);
    assert.ok(loadFrameworks().some(item => item.id === fw.id));

    // History clear + Undo restore
    const histEntry = {
      id: 'hist_undo_1',
      timestamp: Date.now(),
      original: 'rough draft',
      optimized: 'sharpened draft',
      framework: 'concise',
      engine: 'offline',
      degraded: false
    };
    saveLocalHistory([histEntry]);
    saveLocalHistory([]);
    assert.equal(loadHistory().length, 0);
    restoreDeletedHistory([histEntry]);
    assert.equal(loadHistory().length, 1);
    assert.equal(loadHistory()[0].id, histEntry.id);

    // Chain run snapshot delete + Undo restore
    const run = saveChainRunSnapshot({
      chainId: 'chain_1',
      chainTitle: 'Spec to Launch',
      engine: 'offline',
      inputValues: { topic: 'Draft spec' },
      outputs: ['Final launch plan']
    });
    deleteSavedChainRun(run.id);
    assert.equal(loadSavedChainRuns().length, 0);
    restoreSavedChainRun(run);
    assert.equal(loadSavedChainRuns().length, 1);
    assert.equal(loadSavedChainRuns()[0].id, run.id);
  } finally {
    mock.restore();
  }
});

test('saveLocalHistory sorts descending by timestamp before applying cap', () => {
  const mock = installMockStorage();
  try {
    ensureSeeded();
    saveLocalSettings({ maxHistoryItems: 5 });
    const unsorted = [
      { id: 'old_1', timestamp: 100, original: 'a', optimized: 'b', framework: 'concise', engine: 'offline', degraded: false },
      { id: 'old_2', timestamp: 200, original: 'a', optimized: 'b', framework: 'concise', engine: 'offline', degraded: false },
      { id: 'old_3', timestamp: 300, original: 'a', optimized: 'b', framework: 'concise', engine: 'offline', degraded: false },
      { id: 'old_4', timestamp: 400, original: 'a', optimized: 'b', framework: 'concise', engine: 'offline', degraded: false },
      { id: 'old_5', timestamp: 500, original: 'a', optimized: 'b', framework: 'concise', engine: 'offline', degraded: false },
      { id: 'newest', timestamp: 9999, original: 'a', optimized: 'b', framework: 'concise', engine: 'offline', degraded: false }
    ];
    const saved = saveLocalHistory(unsorted);
    assert.equal(saved.length, 5);
    assert.equal(saved[0].id, 'newest');
    assert.ok(!saved.some(item => item.id === 'old_1'));
  } finally {
    mock.restore();
  }
});
