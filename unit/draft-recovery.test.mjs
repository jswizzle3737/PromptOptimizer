import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAFT_TTL_MS,
  DRAFT_MAX_BYTES,
  buildDraftKey,
  draftPage,
  senderDraftKey,
  clearTabDraftSnapshots,
  saveDraftSnapshot,
  loadDraftSnapshot,
  clearDraftSnapshot,
  isRecoverableDraft,
  isFreshDraft,
  formatDraftAge
} from '../shared/draft-recovery.js';

function createMemoryStorage({ throwOnSet = null } = {}) {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? { [key]: structuredClone(store.get(key)) } : {}; },
    async set(values) {
      if (throwOnSet) throw throwOnSet;
      for (const [key, value] of Object.entries(values)) store.set(key, structuredClone(value));
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
    },
    async getKeys() { return [...store.keys()]; },
    size: () => store.size
  };
}

test('buildDraftKey scopes to origin and pathname without query or hash', async () => {
  assert.equal(
    buildDraftKey(7, 'https://chatgpt.com/c/abc123?model=gpt-4o#bottom'),
    'pc_private_draft_v1:7:https://chatgpt.com/c/abc123'
  );
  assert.equal(buildDraftKey(7, ''), null);
});

test('saveDraftSnapshot and loadDraftSnapshot round-trip valid drafts', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://gemini.google.com/app');
  const now = 1_700_000_000_000;

  const saved = await saveDraftSnapshot(storage, key, 'Draft prompt for review', now);
  assert.equal(saved.ok, true);

  const loaded = await loadDraftSnapshot(storage, key, now + 5_000);
  assert.deepEqual(loaded, { text: 'Draft prompt for review', savedAt: now });
});

test('blank draft clears existing snapshot instead of storing whitespace', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://claude.ai/new');
  await saveDraftSnapshot(storage, key, 'Non-empty draft', 1000);
  assert.equal(storage.size(), 1);

  const res = await saveDraftSnapshot(storage, key, '   \n\t  ', 2000);
  assert.equal(res.ok, true);
  assert.equal(res.cleared, true);
  assert.equal(storage.size(), 0);
});

test('expired snapshots beyond 24h TTL return null and purge stale entry', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://chatgpt.com/');
  const t0 = 1_700_000_000_000;
  await saveDraftSnapshot(storage, key, 'Yesterday draft', t0);

  const loaded = await loadDraftSnapshot(storage, key, t0 + DRAFT_TTL_MS + 1);
  assert.equal(loaded, null);
  assert.equal(storage.size(), 0);
});

test('oversized drafts above 20 KB cap fail explicitly without overwriting', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://chatgpt.com/');
  const oversized = 'a'.repeat(DRAFT_MAX_BYTES + 1);

  const res = await saveDraftSnapshot(storage, key, oversized, 1000);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'too-large');
  assert.equal(storage.size(), 0);
});

test('isRecoverableDraft suppresses identical drafts and accepts distinct ones', async () => {
  const snap = { text: '  Write a legal memo  ', savedAt: 1000 };
  assert.equal(isRecoverableDraft(snap, 'Write a legal memo'), false);
  assert.equal(isRecoverableDraft(snap, ''), true);
  assert.equal(isRecoverableDraft(snap, 'Different prompt'), true);
  assert.equal(isRecoverableDraft(null, ''), false);
});

test('QuotaExceededError degrades explicitly with reason quota', async () => {
  const err = new Error('Storage full');
  err.name = 'QuotaExceededError';
  const storage = createMemoryStorage({ throwOnSet: err });
  const key = buildDraftKey(7, 'https://chatgpt.com/');

  const res = await saveDraftSnapshot(storage, key, 'Some draft', 1000);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'quota');
});

test('malformed JSON in storage returns null and cleans up corrupted key', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://chatgpt.com/');
  await storage.set({ [key]: '{bad-json' });

  assert.equal(await loadDraftSnapshot(storage, key, 1000), null);
  assert.equal(storage.size(), 0);
});

test('clearDraftSnapshot removes stored entry cleanly', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://chatgpt.com/');
  await saveDraftSnapshot(storage, key, 'Keep me', 1000);
  const res = await clearDraftSnapshot(storage, key);
  assert.equal(res.ok, true);
  assert.equal(storage.size(), 0);
});

test('formatDraftAge returns neutral relative labels', async () => {
  const now = 1_700_000_000_000;
  assert.equal(formatDraftAge(now - 10_000, now), 'just now');
  assert.equal(formatDraftAge(now - 5 * 60_000, now), '5m ago');
  assert.equal(formatDraftAge(now - 3 * 3_600_000, now), '3h ago');
});

// Deterministic properties across multiple tabs, hosts, routes and URL decoration.
test('draft key isolation and canonicalization across the whole tab/route matrix', () => {
  const routes = ['https://chatgpt.com/c/one', 'https://chatgpt.com/c/two',
    'https://claude.ai/c/one', 'https://example.com/%E2%98%83'];
  const tabs = [0, 1, 7, 70, Number.MAX_SAFE_INTEGER];
  const keys = new Set();
  for (const tab of tabs) for (const page of routes) {
    const canonical = buildDraftKey(tab, page);
    assert.equal(buildDraftKey(tab, page + '?noise=1#hash'), canonical);
    assert.equal(keys.has(canonical), false, 'different tab or page must have a different key');
    keys.add(canonical);
  }
  assert.equal(draftPage('chrome-extension://fixture/popup.html'), null);
  assert.equal(buildDraftKey(-1, routes[0]), null);
  assert.equal(buildDraftKey(0.5, routes[0]), null);
  assert.equal(keys.size, tabs.length * routes.length);
});

test('UTF-8 byte limit holds for multibyte text and does not overwrite prior valid draft', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://chatgpt.com/c/one');
  for (const ch of ['a', 'é', '雪', '🙂']) {
    const size = new TextEncoder().encode(ch).byteLength;
    const valid = ch.repeat(Math.floor(DRAFT_MAX_BYTES / size));
    assert.equal((await saveDraftSnapshot(storage, key, valid, 1000)).ok, true);
    assert.equal((await saveDraftSnapshot(storage, key, valid + ch, 2000)).reason, 'too-large');
    assert.equal((await loadDraftSnapshot(storage, key, 2000)).text, valid);
  }
});

test('corrupt large and future snapshots are not restored', async () => {
  const storage = createMemoryStorage();
  const key = buildDraftKey(7, 'https://chatgpt.com/c/one');
  for (const data of [
    { v: 1, text: 'x'.repeat(DRAFT_MAX_BYTES + 1), savedAt: 1000 },
    { v: 1, text: 'future', savedAt: 70_000 },
    { v: 1, text: 'bad', savedAt: Infinity }
  ]) {
    await storage.set({ [key]: data });
    assert.equal(await loadDraftSnapshot(storage, key, 1000), null);
    assert.equal(storage.size(), 0);
  }
});

test('tab cleanup never removes similarly prefixed tabs or other session keys', async () => {
  const storage = createMemoryStorage();
  const a = buildDraftKey(7, 'https://chatgpt.com/c/one');
  const b = buildDraftKey(70, 'https://chatgpt.com/c/one');
  const c = buildDraftKey(7, 'https://claude.ai/new');
  await storage.set({ [a]: 1, [b]: 2, [c]: 3, unrelated: 4 });
  await clearTabDraftSnapshots(storage, 7);
  assert.deepEqual(await storage.getKeys(), [b, 'unrelated']);
});

test('an already displayed recovery offer cannot be restored after its TTL', () => {
  const snapshot = { text: 'synthetic', savedAt: 1000 };
  assert.equal(isFreshDraft(snapshot, 1000 + DRAFT_TTL_MS), true);
  assert.equal(isFreshDraft(snapshot, 1000 + DRAFT_TTL_MS + 1), false);
  assert.equal(isFreshDraft({ savedAt: Infinity }, 1000), false);
  assert.equal(isFreshDraft(null, 1000), false);
});
