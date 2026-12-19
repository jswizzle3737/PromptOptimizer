import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAFT_TTL_MS,
  DRAFT_MAX_BYTES,
  buildDraftKey,
  saveDraftSnapshot,
  loadDraftSnapshot,
  clearDraftSnapshot,
  isRecoverableDraft,
  formatDraftAge
} from '../shared/draft-recovery.js';

function createMemoryStorage({ throwOnSet = null } = {}) {
  const store = new Map();
  return {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, val) => {
      if (throwOnSet) throw throwOnSet;
      store.set(key, String(val));
    },
    removeItem: key => { store.delete(key); },
    size: () => store.size
  };
}

test('buildDraftKey scopes to origin and pathname without query or hash', () => {
  assert.equal(
    buildDraftKey('https://chatgpt.com/', '/c/abc123?model=gpt-4o#bottom'),
    'pc_draft_v1:https://chatgpt.com/c/abc123'
  );
  assert.equal(buildDraftKey('', '/'), null);
});

test('saveDraftSnapshot and loadDraftSnapshot round-trip valid drafts', () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey('https://gemini.google.com', '/app');
  const now = 1_700_000_000_000;

  const saved = saveDraftSnapshot(storage, key, 'Draft prompt for review', now);
  assert.equal(saved.ok, true);

  const loaded = loadDraftSnapshot(storage, key, now + 5_000);
  assert.deepEqual(loaded, { text: 'Draft prompt for review', savedAt: now });
});

test('blank draft clears existing snapshot instead of storing whitespace', () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey('https://claude.ai', '/new');
  saveDraftSnapshot(storage, key, 'Non-empty draft', 1000);
  assert.equal(storage.size(), 1);

  const res = saveDraftSnapshot(storage, key, '   \n\t  ', 2000);
  assert.equal(res.ok, true);
  assert.equal(res.cleared, true);
  assert.equal(storage.size(), 0);
});

test('expired snapshots beyond 24h TTL return null and purge stale entry', () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey('https://chatgpt.com', '/');
  const t0 = 1_700_000_000_000;
  saveDraftSnapshot(storage, key, 'Yesterday draft', t0);

  const loaded = loadDraftSnapshot(storage, key, t0 + DRAFT_TTL_MS + 1);
  assert.equal(loaded, null);
  assert.equal(storage.size(), 0);
});

test('oversized drafts above 20 KB cap fail explicitly without overwriting', () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey('https://chatgpt.com', '/');
  const oversized = 'a'.repeat(DRAFT_MAX_BYTES + 1);

  const res = saveDraftSnapshot(storage, key, oversized, 1000);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'too-large');
  assert.equal(storage.size(), 0);
});

test('isRecoverableDraft suppresses identical drafts and accepts distinct ones', () => {
  const snap = { text: '  Write a legal memo  ', savedAt: 1000 };
  assert.equal(isRecoverableDraft(snap, 'Write a legal memo'), false);
  assert.equal(isRecoverableDraft(snap, ''), true);
  assert.equal(isRecoverableDraft(snap, 'Different prompt'), true);
  assert.equal(isRecoverableDraft(null, ''), false);
});

test('QuotaExceededError degrades explicitly with reason quota', () => {
  const err = new Error('Storage full');
  err.name = 'QuotaExceededError';
  const storage = createMemoryStorage({ throwOnSet: err });
  const key = buildDraftKey('https://chatgpt.com', '/');

  const res = saveDraftSnapshot(storage, key, 'Some draft', 1000);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'quota');
});

test('malformed JSON in storage returns null and cleans up corrupted key', () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey('https://chatgpt.com', '/');
  storage.setItem(key, '{bad-json');

  assert.equal(loadDraftSnapshot(storage, key, 1000), null);
  assert.equal(storage.size(), 0);
});

test('clearDraftSnapshot removes stored entry cleanly', () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey('https://chatgpt.com', '/');
  saveDraftSnapshot(storage, key, 'Keep me', 1000);
  const res = clearDraftSnapshot(storage, key);
  assert.equal(res.ok, true);
  assert.equal(storage.size(), 0);
});

test('formatDraftAge returns neutral relative labels', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatDraftAge(now - 10_000, now), 'just now');
  assert.equal(formatDraftAge(now - 5 * 60_000, now), '5m ago');
  assert.equal(formatDraftAge(now - 3 * 3_600_000, now), '3h ago');
});
