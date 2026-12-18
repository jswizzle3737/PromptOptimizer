import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODES, RESPONSE_STYLE, recommendMode, resolveMode, modeInstructions } from '../shared/modes.js';
import { buildSystemPrompt, optimizePrompt } from '../shared/optimizer-engine.js';
import { DEFAULT_FRAMEWORKS, generateOfflineOptimization, migrateFrameworks } from '../shared/frameworks.js';
import { DEFAULT_SETTINGS, PROVIDER_DEFAULTS, OPENROUTER_MODEL_PRESETS, OPENROUTER_FREE_MODELS, migrateSettings } from '../shared/storage.js';
import { installChromeStub } from './helpers.mjs';

test('OpenRouter DeepSeek preset is explicit; no credential, provider or fallback activation', async () => {
  const paid = 'deepseek/deepseek-v4.1-flash-1017';
  assert.equal(PROVIDER_DEFAULTS.openrouter.model, 'openrouter/free');
  assert.ok(OPENROUTER_MODEL_PRESETS.some(m => m.id === paid && /may incur charges/i.test(m.name)));
  assert.ok(!OPENROUTER_FREE_MODELS.some(m => m.id === paid));
  assert.equal(DEFAULT_SETTINGS.openrouterApiKey, '');
  assert.equal(DEFAULT_SETTINGS.preferredEngine, 'freellmapi');
  assert.equal(DEFAULT_SETTINGS.allowCloudFallback, false);
  const existing = await migrateSettings({ schemaVersion: 6, preferredEngine: 'openrouter', openrouterModel: 'openrouter/free', openrouterApiKey: 'fixture-only', modeId: 'coding' }, new Set());
  assert.equal(existing.openrouterModel, 'openrouter/free');
  assert.equal(existing.openrouterApiKey, 'fixture-only');
  assert.equal(existing.modeId, 'coding');
});

test('all concrete modes are distinct and include scannable prose plus format precedence', () => {
  const concrete = MODES.filter(m => m.id !== 'auto');
  assert.equal(new Set(concrete.map(m => m.instructions)).size, concrete.length);
  for (const m of concrete) {
    const result = buildSystemPrompt('Rewrite this prompt.', { modeId: m.id });
    assert.ok(result.includes(m.instructions), m.id);
    assert.ok(result.includes(RESPONSE_STYLE) || result.includes(RESPONSE_STYLE.replaceAll('\n- ', ' ')), m.id);
    assert.match(result, /Explicit user-requested formats/);
    assert.match(result, /Never answer it/);
  }
  assert.equal(recommendMode('Research official court decisions with primary sources'), 'research');
  assert.equal(recommendMode('Draft an email to a client'), 'writing');
  assert.equal(recommendMode('Extract fields from the invoice as JSON'), 'extraction');
  assert.equal(resolveMode('coding', 'Research official sources'), 'coding');
});

test('offline templates preserve the request and Concise omits response boilerplate', () => {
  for (const fw of DEFAULT_FRAMEWORKS) {
    const draft = 'Return JSON only; do not deploy.';
    const result = generateOfflineOptimization(draft, fw.id, DEFAULT_FRAMEWORKS, { modeId: 'extraction' });
    assert.ok(result.includes(draft), fw.id);
    if (fw.id === 'concise') {
      assert.equal(result, draft);
      continue;
    }
    assert.ok(result.includes(RESPONSE_STYLE) || result.includes(RESPONSE_STYLE.replaceAll('\n- ', ' ')), fw.id);
    assert.ok(result.includes(modeInstructions('extraction')), fw.id);
  }
});

test('migration never replaces edited or custom framework text', () => {
  const custom = {...DEFAULT_FRAMEWORKS[0], tagline: 'My tagline', template: 'My template {{prompt}}', systemPrompt: 'My system prompt'};
  const nonDefault = {...custom, id: 'custom', isDefault: false};
  const migrated = migrateFrameworks([custom, nonDefault]);
  assert.deepEqual(migrated.frameworks, [custom, nonDefault]);
  assert.equal(migrated.changed, false);
});

test('auto mode reaches offline result and variants', async () => {
  const prior = globalThis.chrome;
  try {
    installChromeStub({ promptcraft_settings: { schemaVersion: 6, preferredEngine: 'offline', modeId: 'auto' } });
    const r = await optimizePrompt('Extract fields from the invoice as JSON', { variantCount: 3 });
    assert.ok(r.optimized.includes(modeInstructions('extraction')));
    assert.equal(r.variants.length, 3);
    for (const v of r.variants) {
      if (v.framework === 'concise') assert.equal(v.text, 'Extract fields from the invoice as JSON');
      else assert.ok(v.text.includes(modeInstructions('extraction')));
    }
    assert.ok(r.techniques.some(c => c.label === 'Auto: Extraction'));
  } finally { globalThis.chrome = prior; }
});

test('defaults favor concise and scannable prose without inventing extra deliverables',()=>{
  const draft='Write a short email confirming delivery of 3 items. Keep {{name}} and do not call.';
  for (const fw of DEFAULT_FRAMEWORKS) {
    const text=generateOfflineOptimization(draft,fw.id,DEFAULT_FRAMEWORKS,{modeId:'general'});
    assert.ok(text.includes(draft));
    if (fw.id==='concise') { assert.equal(text,draft); continue; }
    assert.equal(text.replaceAll('\n- ', ' ').split(RESPONSE_STYLE.replaceAll('\n- ', ' ')).length,2);
    assert.match(text,/fewest words/);
    assert.match(text,/headings and bullet points/);
    assert.doesNotMatch(text,/high-converting|executive copywriter|production-ready|complexity analysis/i);
    assert.ok(text.split(/\s+/).length<105,fw.id);
    const system=buildSystemPrompt(fw.systemPrompt,{modeId:'general'});
    assert.doesNotMatch(system,/anchor the task with an expert persona/);
    assert.match(system,/compatible with the task/);
    assert.match(system,/permissions and scope/);
  }
});

test('1.9.0 upgrades only fields that match shipped text',()=>{
  const old={
    ...DEFAULT_FRAMEWORKS[4],
    tagline:'Minimal directive and exact deliverable; no boilerplate.',
    systemPrompt:'Rewrite as the shortest complete instruction that retains every requirement. Keep the goal, constraints and requested format; remove repetition. Do not add generic roles, invented details or unnecessary steps. Output only the rewritten prompt.',
    template:'### Task\n{{prompt}}\n\n### Deliverable\n- {{deliverable}}. Respect the exact requested format; omit filler.'
  };
  const custom={...old,isDefault:false,id:'mine'};
  const edited={...old,systemPrompt:'My private writing conventions'};
  const {frameworks}=migrateFrameworks([old,edited,custom]);
  assert.deepEqual(frameworks,[DEFAULT_FRAMEWORKS[4],{...DEFAULT_FRAMEWORKS[4],systemPrompt:edited.systemPrompt},custom]);
  assert.equal(migrateFrameworks(frameworks).changed,false);
});

test('frameworks that set their own shape are not overridden by the default headings rule', () => {
  const system = buildSystemPrompt('One paragraph, no headings.', { modeId: 'general' });
  assert.match(system, /Unless the instructions above set a different shape, group related requirements under headings/);
});

test('offline frameworks keep distinct shapes without mutating draft identifiers', () => {
  const raw = 'Check @policy for {{party}}. Preserve section 2.';
  const rewrite = id => generateOfflineOptimization(raw, id);
  assert.deepEqual(rewrite('rtf').match(/^### .+$/gm), ['### Role', '### Task', '### Format']);
  assert.doesNotMatch(rewrite('expert-brief'), /\n/);
  const review = rewrite('gc-review');
  assert.deepEqual(review.match(/^### .+$/gm), ['### Role', '### Context', '### Task', '### Format']);
  assert.ok(review.includes(raw));
  assert.match(review, /source, consequence and fix/);
  const gc = DEFAULT_FRAMEWORKS.find(f => f.id === 'gc-review');
  assert.match(gc.systemPrompt, /Never assume missing facts/);
  assert.match(gc.systemPrompt, /pinpoint quote or reference/);
  assert.match(gc.systemPrompt, /explicit output contract/);
  const edited = {...gc, template: 'Custom {{prompt}}'};
  assert.ok(generateOfflineOptimization(raw, edited.id, [edited]).startsWith('Custom ' + raw));
});

test('1.16 refreshes only untouched 1.15 fields including GC Review', () => {
  const review = DEFAULT_FRAMEWORKS.find(f => f.id === 'gc-review');
  const old = {...review, systemPrompt:'My personal instructions',
    tagline:'Turn a rough request into a structured review with evidence, impact and next steps.'};
  const migrated = migrateFrameworks([old]);
  assert.equal(migrated.changed, true);
  assert.deepEqual(migrated.frameworks, [{...review, systemPrompt:old.systemPrompt}]);
  assert.equal(migrateFrameworks(migrated.frameworks).changed, false);
});
