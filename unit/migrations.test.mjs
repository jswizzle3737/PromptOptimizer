import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeStub, sha256Hex } from './helpers.mjs';
import {
  DEFAULT_SETTINGS, SCHEMA_VERSION, PROVIDER_DEFAULTS, PROVIDER_MODEL_PRESETS, MAX_HISTORY_MIN, MAX_HISTORY_MAX,
  clampMaxHistory, normalizeBaseUrl, migrateSettings, getSettings, saveSettings,
  getHistory, addHistoryEntry, removeHistoryEntry, clearHistory
} from '../shared/storage.js';
import { escapeHtml } from '../shared/select.js';

/* A stand-in credential. The real retired key is never written into a test:
   migrateSettings takes the retired hashes as a parameter for this reason. */
const RETIRED = 'sk-or-v1-test-retired-credential';
let RETIRED_HASHES;

beforeEach(async () => {
  RETIRED_HASHES = new Set([await sha256Hex(RETIRED)]);
});

test('defaults ship with no credential and FreeLLMAPI selected', () => {
  assert.equal(DEFAULT_SETTINGS.openrouterApiKey, '');
  assert.equal(DEFAULT_SETTINGS.freellmapiApiKey, '');
  assert.equal(DEFAULT_SETTINGS.freellmapiBaseUrl, 'http://127.0.0.1:31415/v1');
  assert.equal(DEFAULT_SETTINGS.freellmapiModel, 'auto');
  assert.equal(DEFAULT_SETTINGS.allowCloudFallback, false);
  assert.equal(DEFAULT_SETTINGS.fallback1Engine, '');
  assert.equal(DEFAULT_SETTINGS.fallback1Model, '');
  assert.equal(DEFAULT_SETTINGS.fallback2Engine, '');
  assert.equal(DEFAULT_SETTINGS.fallback2Model, '');
  assert.equal(DEFAULT_SETTINGS.quickRepairEnabled, true);
  assert.equal(DEFAULT_SETTINGS.preferredEngine, 'freellmapi');
  assert.equal(SCHEMA_VERSION, 6);
});

test('a fresh install resolves to the new defaults', async () => {
  const s = await migrateSettings(undefined, RETIRED_HASHES);
  assert.equal(s.openrouterApiKey, '');
  assert.equal(s.preferredEngine, 'freellmapi');
  assert.equal(s.allowCloudFallback, false);
  assert.equal(s.quickRepairEnabled, true);
  assert.equal(s.fallback1Engine, '');
  assert.equal(s.fallback1Model, '');
  assert.equal(s.fallback2Engine, '');
  assert.equal(s.fallback2Model, '');
  assert.equal(s.schemaVersion, SCHEMA_VERSION);

  const disabled = await migrateSettings({ schemaVersion: 5, quickRepairEnabled: false }, RETIRED_HASHES);
  assert.equal(disabled.quickRepairEnabled, false);
  const restored = await migrateSettings({ schemaVersion: 5, quickRepairEnabled: undefined }, RETIRED_HASHES);
  assert.equal(restored.quickRepairEnabled, true);
});

test('the retired embedded key is blanked and the engine moves off OpenRouter', async () => {
  const s = await migrateSettings(
    { schemaVersion: 2, preferredEngine: 'openrouter', openrouterApiKey: RETIRED },
    RETIRED_HASHES
  );
  assert.equal(s.openrouterApiKey, '');
  assert.equal(s.preferredEngine, 'freellmapi');
});

test('a retired key under another engine is blanked but the engine is kept', async () => {
  const s = await migrateSettings(
    { schemaVersion: 2, preferredEngine: 'gemini', openrouterApiKey: RETIRED },
    RETIRED_HASHES
  );
  assert.equal(s.openrouterApiKey, '');
  assert.equal(s.preferredEngine, 'gemini');
});

test("the user's own OpenRouter key and engine are never touched", async () => {
  const s = await migrateSettings(
    { schemaVersion: 2, preferredEngine: 'openrouter', openrouterApiKey: 'sk-or-v1-mine' },
    RETIRED_HASHES
  );
  assert.equal(s.openrouterApiKey, 'sk-or-v1-mine');
  assert.equal(s.preferredEngine, 'openrouter');
});

test('retired model defaults are remapped, custom model choices are not', async () => {
  const old = await migrateSettings({
    schemaVersion: 2,
    geminiModel: 'gemini-1.5-flash',
    anthropicModel: 'claude-3-5-haiku-latest',
    openrouterModel: 'nex-agi/nex-n2.5-pro:free'
  }, RETIRED_HASHES);
  assert.equal(old.geminiModel, PROVIDER_DEFAULTS.gemini.model);
  assert.equal(old.anthropicModel, PROVIDER_DEFAULTS.anthropic.model);
  assert.equal(old.openrouterModel, PROVIDER_DEFAULTS.openrouter.model);

  const custom = await migrateSettings({
    schemaVersion: 2,
    geminiModel: 'my-tuned-model',
    anthropicModel: 'claude-custom',
    openrouterModel: 'meta/some-model:free'
  }, RETIRED_HASHES);
  assert.equal(custom.geminiModel, 'my-tuned-model');
  assert.equal(custom.anthropicModel, 'claude-custom');
  assert.equal(custom.openrouterModel, 'meta/some-model:free');
});

test('themes retired earlier still resolve', async () => {
  const s = await migrateSettings({ schemaVersion: 1, theme: 'cyberpunk' }, RETIRED_HASHES);
  assert.equal(s.theme, 'dark');
});

test('getSettings migrates on read and a worker write persists it', async () => {
  const data = installChromeStub({
    promptcraft_settings: { schemaVersion: 2, preferredEngine: 'openrouter', geminiModel: 'gemini-1.5-flash' }
  });
  const s = await getSettings();
  assert.equal(s.schemaVersion, SCHEMA_VERSION);
  assert.equal(data.promptcraft_settings.schemaVersion, 2);
  await saveSettings({});
  assert.equal(data.promptcraft_settings.schemaVersion, SCHEMA_VERSION);
  assert.equal(data.promptcraft_settings.geminiModel, PROVIDER_DEFAULTS.gemini.model);
});

test('no provider default is a retired model id', () => {
  const retired = ['gemini-1.5-flash', 'claude-3-5-haiku-latest', 'google/gemini-flash-1.5'];
  for (const p of Object.values(PROVIDER_DEFAULTS)) assert.ok(!retired.includes(p.model));
});

/* saveSettings is read-modify-write, so two surfaces writing at once could each
   read the same base and the second clobber the first. The write chain must make
   each write see the previous one, so concurrent writes to different fields both
   survive. */
test('concurrent saveSettings calls do not lose each other’s fields', async () => {
  const data = installChromeStub({
    promptcraft_settings: { schemaVersion: 4, preferredEngine: 'nano', theme: 'dark' }
  });
  await Promise.all([
    saveSettings({ preferredEngine: 'openrouter' }),
    saveSettings({ theme: 'ember' })
  ]);
  assert.equal(data.promptcraft_settings.preferredEngine, 'openrouter', 'first write survived');
  assert.equal(data.promptcraft_settings.theme, 'ember', 'second write survived');
});

test('a rejected saveSettings does not wedge later writes', async () => {
  installChromeStub({ promptcraft_settings: { schemaVersion: 4, theme: 'dark' } });
  // Force the first write to fail mid-flight, then confirm a later write still lands.
  const originalSet = chrome.storage.local.set;
  chrome.storage.local.set = async () => { throw new Error('disk full'); };
  await assert.rejects(saveSettings({ theme: 'ember' }), /disk full/);
  chrome.storage.local.set = originalSet;
  const saved = await saveSettings({ preferredEngine: 'gemini' });
  assert.equal(saved.preferredEngine, 'gemini');
  assert.equal(saved.theme, 'dark', 'base fields are still present after recovery');
});

/* escapeHtml feeds double-quoted attributes, so an unescaped apostrophe would
   let a value break out of an attribute the day one is single-quoted. */
test('escapeHtml neutralises single quotes as well as the double-quote set', () => {
  assert.equal(escapeHtml("O'Brien"), 'O&#39;Brien');
  assert.equal(escapeHtml("'"), '&#39;');
  assert.equal(escapeHtml(`<a href="x" onmouseover='y'>&`), '&lt;a href=&quot;x&quot; onmouseover=&#39;y&#39;&gt;&amp;');
  assert.equal(escapeHtml(undefined), '');
});

/* ----------------------------------------------------------- v4/v5 migrations */

test('v3 to v6 migration normalizes freellmapi, allowCloudFallback, and maxHistoryItems', async () => {
  const strict = await migrateSettings({
    schemaVersion: 3,
    allowCloudFallback: false,
    freellmapiApiKey: 'or-local-key',
    freellmapiBaseUrl: 'http://127.0.0.1:31415/',
    maxHistoryItems: 500
  }, RETIRED_HASHES);
  assert.equal(strict.schemaVersion, SCHEMA_VERSION);
  assert.equal(strict.allowCloudFallback, false);
  assert.equal(strict.freellmapiBaseUrl, 'http://127.0.0.1:31415/v1');
  assert.equal(strict.maxHistoryItems, MAX_HISTORY_MAX);

  const selected = await migrateSettings({
    schemaVersion: 3,
    preferredEngine: 'freellmapi',
    freellmapiBaseUrl: 'ftp://invalid',
    maxHistoryItems: 1
  }, RETIRED_HASHES);
  assert.equal(selected.freellmapiBaseUrl, PROVIDER_DEFAULTS.freellmapi.baseUrl);
  assert.equal(selected.maxHistoryItems, MAX_HISTORY_MIN);
  assert.equal(selected.allowCloudFallback, false);
});

test('v4 to v6 migration normalizes ordered fallback slots', async () => {
  const normalized = await migrateSettings({
    schemaVersion: 4,
    fallback1Engine: ' openai ',
    fallback1Model: ' gpt-4.1 ',
    fallback2Engine: 'freellmapi',
    fallback2Model: 'auto/coding:free',
  }, RETIRED_HASHES);
  assert.equal(normalized.schemaVersion, SCHEMA_VERSION);
  assert.equal(normalized.fallback1Engine, 'openai');
  assert.equal(normalized.fallback1Model, 'gpt-4.1');
  assert.equal(normalized.fallback2Engine, 'freellmapi');
  assert.equal(normalized.fallback2Model, 'auto/coding:free');

  const sanitized = await migrateSettings({
    schemaVersion: 4,
    fallback1Engine: 'unknown-engine',
    fallback1Model: 'orphan-model',
    fallback2Engine: 'offline',
    fallback2Model: 'should-clear'
  }, RETIRED_HASHES);
  assert.equal(sanitized.fallback1Engine, '');
  assert.equal(sanitized.fallback1Model, '');
  assert.equal(sanitized.fallback2Engine, 'offline');
  assert.equal(sanitized.fallback2Model, '');

  const nanoSlot = await migrateSettings({
    schemaVersion: 4,
    fallback1Engine: 'nano',
    fallback1Model: 'unused-nano-model'
  }, RETIRED_HASHES);
  assert.equal(nanoSlot.fallback1Engine, '');
  assert.equal(nanoSlot.fallback1Model, '');
});

test('normalizeBaseUrl strips slashes, adds /v1 only when path is empty, and rejects non-HTTP(S)', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:31415'), 'http://127.0.0.1:31415/v1');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:31415/'), 'http://127.0.0.1:31415/v1');
  assert.equal(normalizeBaseUrl('https://gw.example.com/custom///'), 'https://gw.example.com/custom');
  assert.equal(normalizeBaseUrl('https://gw.example.com/api/v2'), 'https://gw.example.com/api/v2');
  assert.equal(normalizeBaseUrl(''), '');
  assert.equal(normalizeBaseUrl('ftp://127.0.0.1:31415'), '');
  assert.equal(normalizeBaseUrl('javascript:alert(1)'), '');
  assert.equal(normalizeBaseUrl('not-a-url'), '');
});

test('clampMaxHistory bounds integers to [5, 100]', () => {
  assert.equal(clampMaxHistory(0), MAX_HISTORY_MIN);
  assert.equal(clampMaxHistory(5), 5);
  assert.equal(clampMaxHistory(42), 42);
  assert.equal(clampMaxHistory(100), 100);
  assert.equal(clampMaxHistory(999), MAX_HISTORY_MAX);
  assert.equal(clampMaxHistory('abc', 25), 25);
});

/* ----------------------------------------------------------- history CRUD */

test('history caps stored text and still de-duplicates long drafts', async () => {
  installChromeStub({ promptcraft_settings: { schemaVersion: 5 } });
  const long = 'x'.repeat(50000);
  await addHistoryEntry({ original: long, optimized: long, engine: 'offline', framework: 'rtf' });
  await addHistoryEntry({ original: long, optimized: 'short', engine: 'offline', framework: 'rtf' });
  const list = await getHistory();
  assert.equal(list.length, 1, 'same long draft replaces the earlier entry');
  assert.equal(list[0].original.length, 20000);
  assert.equal(list[0].optimized, 'short');
});

test('addHistoryEntry deduplicates (original, framework), enforces clamped max, and serializes writes', async () => {
  installChromeStub({ promptcraft_settings: { schemaVersion: 5, maxHistoryItems: 5 } });

  const first = await addHistoryEntry({ original: 'draft A', optimized: 'opt A1', engine: 'offline', framework: 'rtf' });
  await addHistoryEntry({ original: 'draft A', optimized: 'opt A2', engine: 'openai', framework: 'smart-expand' });
  const dedup = await addHistoryEntry({ original: 'draft A', optimized: 'opt A3', engine: 'openai', framework: 'rtf' });

  let list = await getHistory();
  assert.equal(list.length, 2, 'same (original, framework) replaces previous entry');
  assert.equal(list[0].id, dedup.id);
  assert.equal(list[0].optimized, 'opt A3');
  assert.ok(!list.some(e => e.id === first.id));

  await Promise.all([
    addHistoryEntry({ original: 'd1', optimized: 'o1', engine: 'offline', framework: 'rtf' }),
    addHistoryEntry({ original: 'd2', optimized: 'o2', engine: 'offline', framework: 'rtf' }),
    addHistoryEntry({ original: 'd3', optimized: 'o3', engine: 'offline', framework: 'rtf' }),
    addHistoryEntry({ original: 'd4', optimized: 'o4', engine: 'offline', framework: 'rtf' }),
    addHistoryEntry({ original: 'd5', optimized: 'o5', engine: 'offline', framework: 'rtf' })
  ]);
  list = await getHistory();
  assert.equal(list.length, 5, 'capped at clamped maxHistoryItems = 5');

  const removed = await removeHistoryEntry(list[0].id);
  assert.equal(removed, true);
  assert.equal((await getHistory()).length, 4);
  assert.equal(await removeHistoryEntry('nonexistent'), false);

  await clearHistory();
  assert.deepEqual(await getHistory(), []);
});


test('optimization settings are additive, validated and preserve provider credentials', async () => {
  const legacy = await migrateSettings({ schemaVersion: 6, openaiApiKey: 'fixture' });
  assert.equal(legacy.modeId, 'general');
  assert.equal(legacy.preferredTarget, '');
  assert.equal(legacy.optimizationIntensity, 'balanced');
  assert.equal(legacy.openaiApiKey, 'fixture');
  const selected = await migrateSettings({ ...legacy, modeId: 'agentic', preferredTarget: 'claude', optimizationIntensity: 'aggressive' });
  assert.equal(selected.modeId, 'agentic');
  assert.equal(selected.preferredTarget, 'claude');
  assert.equal(selected.optimizationIntensity, 'aggressive');
  const invalid = await migrateSettings({ ...selected, modeId: {}, preferredTarget: 'https://unknown.invalid', optimizationIntensity: false });
  assert.equal(invalid.modeId, 'general');
  assert.equal(invalid.preferredTarget, '');
  assert.equal(invalid.optimizationIntensity, 'balanced');
});

test('December model audit removes obsolete presets without rewriting saved choices', async () => {
  assert.ok(PROVIDER_MODEL_PRESETS.openai.some(p => p.id === 'gpt-6-luna'));
  assert.ok(!PROVIDER_MODEL_PRESETS.openai.some(p => p.id === 'o4-mini'));
  assert.ok(PROVIDER_MODEL_PRESETS.anthropic.some(p => p.id === 'claude-haiku-5-5'));
  assert.ok(PROVIDER_MODEL_PRESETS.anthropic.some(p => p.id === 'claude-haiku-4-5'));
  assert.ok(!PROVIDER_MODEL_PRESETS.anthropic.some(p => p.id === 'claude-sonnet-4-5'));
  assert.ok(!PROVIDER_MODEL_PRESETS.gemini.some(p => p.id === 'gemini-2.5-pro' || p.id === 'gemini-2.5-flash'));
  const chosen = { geminiModel: 'gemini-2.5-pro', anthropicModel: 'claude-haiku-4-5', openaiModel: 'o4-mini', fallback1Engine: 'anthropic', fallback1Model: 'claude-sonnet-4-5' };
  const saved = await migrateSettings({ schemaVersion: SCHEMA_VERSION, ...chosen }, RETIRED_HASHES);
  for (const key of Object.keys(chosen)) assert.equal(saved[key], chosen[key]);
});

test('retired engines reset without transferring credentials or enabling new fallback destinations', async () => {
  for (const preferredEngine of ['nano', 'omniroute']) {
    const result = await migrateSettings({
      preferredEngine, omnirouteApiKey: 'old-token', omnirouteBaseUrl: 'https://example.org',
      fallback1Engine: 'omniroute', fallback1Model: 'legacy', suggestedRepliesEnabled: false
    });
    assert.equal(result.preferredEngine, 'freellmapi');
    assert.equal(result.freellmapiApiKey, '');
    assert.equal(result.freellmapiBaseUrl, 'http://127.0.0.1:31415/v1');
    assert.equal(result.fallback1Engine, '');
    assert.equal(result.fallback1Model, '');
    assert.equal(result.suggestedRepliesEnabled, false);
    assert.ok(!JSON.stringify(result).includes('old-token'));
  }
});

test('pausing history protects existing entries and stops new records until resumed', async () => {
  installChromeStub({});
  assert.equal((await getSettings()).recordHistory, true);
  await addHistoryEntry({ original: 'keep', optimized: 'one' });
  const before = await getHistory();
  await saveSettings({ recordHistory: false });
  await addHistoryEntry({ original: 'private', optimized: 'two' });
  assert.deepEqual(await getHistory(), before);
  await saveSettings({ recordHistory: true });
  await addHistoryEntry({ original: 'new', optimized: 'three' });
  assert.deepEqual((await getHistory()).map(item => item.original), ['new', 'keep']);
});

test('malformed preferences never enable page sharing or extra rewrites', async () => {
  const malformed = await migrateSettings({ includePageContext: 'false', variantCount: 4 });
  assert.equal(malformed.includePageContext, false);
  assert.equal(malformed.variantCount, 1);
  const valid = await migrateSettings({ includePageContext: true, variantCount: 3 });
  assert.equal(valid.includePageContext, true);
  assert.equal(valid.variantCount, 3);
});

test('malformed stored provider values recover without discarding valid preferences', async () => {
  const settings = await migrateSettings({
    preferredEngine: 'missing', preferredFramework: {}, customSystemPrompt: [],
    geminiApiKey: 42, openaiModel: '   ', anthropicModel: {}, freellmapiModel: ' model/local ',
    openrouterModel: 'provider/explicit', openaiApiKey: 'user-key'
  });
  assert.equal(settings.preferredEngine, DEFAULT_SETTINGS.preferredEngine);
  assert.equal(settings.preferredFramework, DEFAULT_SETTINGS.preferredFramework);
  assert.equal(settings.customSystemPrompt, '');
  assert.equal(settings.geminiApiKey, '');
  assert.equal(settings.openaiModel, DEFAULT_SETTINGS.openaiModel);
  assert.equal(settings.anthropicModel, DEFAULT_SETTINGS.anthropicModel);
  assert.equal(settings.freellmapiModel, 'model/local');
  assert.equal(settings.openrouterModel, 'provider/explicit');
  assert.equal(settings.openaiApiKey, 'user-key');
});

test('timeout preferences keep supported values and recover invalid choices', async () => {
  const {migrateSettings}=await import('../shared/storage.js');
  const valid = await migrateSettings({freellmapiTimeout:120, replyTimeout:60});
  assert.equal(valid.freellmapiTimeout,120);
  assert.equal(valid.replyTimeout,60);
  const invalid = await migrateSettings({freellmapiTimeout:0, replyTimeout:999});
  assert.equal(invalid.freellmapiTimeout,45);
  assert.equal(invalid.replyTimeout,30);
});
