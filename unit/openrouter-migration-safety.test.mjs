import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, migrateSettings, PROVIDER_DEFAULTS, OPENROUTER_MODEL_PRESETS } from '../shared/storage.js';

const retired = ['nex-agi/nex-n2.5-pro:free', 'inclusionai/ling-3.0-flash-vl:free', 'google/gemini-flash-1.5'];
const paidPreset = 'deepseek/deepseek-v4.1-flash-1017';
const fixtureKey = 'synthetic-fixture-only';
const migrate = settings => migrateSettings(settings, new Set());
test('automatic OpenRouter default stays free; paid preset remains explicitly selectable', async () => {
  assert.equal(PROVIDER_DEFAULTS.openrouter.model, 'openrouter/free');
  assert.ok(OPENROUTER_MODEL_PRESETS.some(m => m.id === paidPreset && /may incur charges/i.test(m.name)));
  assert.equal(DEFAULT_SETTINGS.preferredEngine, 'freellmapi');
  assert.equal(DEFAULT_SETTINGS.openrouterApiKey, '');
  assert.equal(DEFAULT_SETTINGS.allowCloudFallback, false);
  const implicit = await migrate({ schemaVersion: 6, preferredEngine: 'openrouter', openrouterApiKey: fixtureKey });
  assert.equal(implicit.openrouterModel, 'openrouter/free');
  assert.equal(implicit.openrouterApiKey, fixtureKey);
});

for (const id of retired) {
  test(`retired OpenRouter model ${id} migrates to free in primary and inherited/explicit fallback slots`, async () => {
    for (const schemaVersion of [2, 5, 6]) {
      for (const allowCloudFallback of [false, true]) {
        const saved = { schemaVersion, preferredEngine: 'openrouter', openrouterModel: id,
          openrouterApiKey: fixtureKey, allowCloudFallback,
          fallback1Engine: 'openrouter', fallback1Model: id,
          fallback2Engine: 'openrouter', fallback2Model: '' };
        const migrated = await migrate(saved);
        assert.equal(migrated.openrouterModel, 'openrouter/free');
        assert.equal(migrated.fallback1Model, 'openrouter/free');
        assert.equal(migrated.fallback2Model, '');
        assert.equal(migrated.preferredEngine, 'openrouter');
        assert.equal(migrated.openrouterApiKey, fixtureKey);
        assert.equal(migrated.allowCloudFallback, allowCloudFallback);
        assert.deepEqual(await migrate(migrated), migrated);
      }
    }
  });
}

test('retired fallback override stays free even when the primary is an explicit paid model', async () => {
  const saved = { schemaVersion: 6, preferredEngine: 'openrouter', openrouterApiKey: fixtureKey,
    openrouterModel: paidPreset, allowCloudFallback: true,
    fallback1Engine: 'openrouter', fallback1Model: retired[0],
    fallback2Engine: 'openrouter', fallback2Model: retired[1] };
  const result = await migrate(saved);
  assert.equal(result.openrouterModel, paidPreset);
  assert.equal(result.fallback1Model, 'openrouter/free');
  assert.equal(result.fallback2Model, 'openrouter/free');
  assert.equal(result.openrouterApiKey, fixtureKey);
  assert.deepEqual(await migrate(result), result);
});

test('explicit current free/custom/paid choices and unrelated fallback providers survive migration', async () => {
  for (const model of ['openrouter/free', 'custom/example:free', 'custom/paid', paidPreset]) {
    const saved = { schemaVersion: 6, preferredEngine: 'freellmapi', openrouterModel: model,
      openrouterApiKey: fixtureKey, allowCloudFallback: false,
      fallback1Engine: 'openrouter', fallback1Model: model,
      fallback2Engine: 'freellmapi', fallback2Model: retired[0] };
    const result = await migrate(saved);
    for (const [key, value] of Object.entries(saved)) assert.equal(result[key], value, key);
    assert.deepEqual(await migrate(result), result);
  }
});
