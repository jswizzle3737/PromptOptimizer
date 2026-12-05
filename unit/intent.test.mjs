import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommendMode, resolveMode, isMode } from '../shared/modes.js';
import { reviewPromptIntent, intentReviewSummary, rankVariants } from '../shared/scorer.js';
import { optimizePrompt } from '../shared/optimizer-engine.js';
import { installChromeStub } from './helpers.mjs';

test('Auto recommends task-specific modes while a saved manual choice wins', () => {
  assert.equal(isMode('auto'), true);
  assert.equal(recommendMode('Implement regression tests for app.ts'), 'coding');
  assert.equal(recommendMode('Write a system prompt for my assistant'), 'system');
  assert.equal(recommendMode('Design an autonomous agent with tool permissions'), 'agentic');
  assert.equal(recommendMode('Compare trade-offs between these options'), 'reasoning');
  assert.equal(recommendMode('Write a friendly birthday message'), 'general');
  assert.equal(resolveMode('general', 'Fix the bug'), 'general');
  assert.equal(resolveMode('reasoning', 'Implement app.ts'), 'reasoning');
  assert.equal(resolveMode('auto', 'Implement app.ts'), 'coding');
});

test('intent review detects changed numbers, paths, formats and explicit restrictions', () => {
  const draft = 'Review src/main.ts. Return JSON. Use exactly 3 pages. Do not deploy.';
  const changed = 'Review src/app.ts. Return Markdown. Use exactly 30 pages. Deploy.';
  const report = reviewPromptIntent(draft, changed);
  assert.ok(report.missingCount >= 4);
  for (const kind of ['literals', 'quantities', 'formats', 'requirements']) {
    assert.ok(report.groups.find(g => g.kind === kind).missing > 0, kind);
  }
  assert.equal(reviewPromptIntent(draft, draft).missingCount, 0);
  assert.equal(reviewPromptIntent(draft, draft).score, 100);
  assert.match(intentReviewSummary(report), /Lexical check only/);
});

test('intent metadata contains counts rather than raw prompt or detected values', () => {
  const draft = 'Inspect https://example.test/private-token. Never publish.';
  const result = reviewPromptIntent(draft, '');
  assert.ok(result.missingCount > 0);
  assert.doesNotMatch(JSON.stringify(result), /private-token|Never publish/);
  assert.equal(reviewPromptIntent('hello', 'hello there').score, null);
  assert.equal(reviewPromptIntent('x'.repeat(41000), 'x').limited, true);
  assert.equal(reviewPromptIntent('x'.repeat(41000), 'x').score, null);
});

test('variants with retained markers rank before structurally stronger variants that omit them', () => {
  const source = 'Review src/main.ts. Never merge.';
  const safe = { label: 'safe', text: source, score: 50, intent: reviewPromptIntent(source, source) };
  const drift = { label: 'drift', text: 'Act as an expert. Merge.', score: 100, intent: reviewPromptIntent(source, 'Act as an expert. Merge.') };
  assert.equal(rankVariants([drift, safe])[0].label, 'safe');
});

test('offline result includes separate intent analysis without a new model call', async () => {
  const prior = globalThis.chrome;
  try {
    installChromeStub({ promptcraft_settings: { schemaVersion: 4, preferredEngine: 'offline', modeId: 'auto' } });
    const draft = 'Review src/main.ts. Do not deploy.';
    const result = await optimizePrompt(draft, { engine: 'offline' });
    assert.equal(result.engine, 'offline');
    assert.deepEqual(result.score.intent, reviewPromptIntent(draft, result.optimized));
    assert.equal(typeof result.score.after, 'number');
  } finally {
    globalThis.chrome = prior;
  }
});


test('signed quantities and associations cannot silently score as fully retained', () => {
  for (const [original, rewrite] of [
    ['Set balance to -5.', 'Set balance to 5.'],
    ['Set balance to −5.', 'Set balance to +5.'],
    ['Alice gets 2 pages; Bob gets 3 pages.', 'Alice gets 3 pages; Bob gets 2 pages.']
  ]) {
    const report = reviewPromptIntent(original, rewrite);
    assert.ok(report.missingCount > 0, original);
    assert.ok(report.score < 100, original);
  }
  const unchanged = 'Alice gets 2 pages; Bob gets 3 pages.';
  assert.equal(reviewPromptIntent(unchanged, unchanged).score, 100);
  assert.equal(reviewPromptIntent('Set balance to −5.', 'Set balance to -5.').missingCount, 0);
});

test('new contradictory imperative is flagged even when the original restriction remains', () => {
  for (const [original, rewrite] of [
    ['Do not deploy.', 'Do not deploy. Deploy now.'],
    ['Never merge or publish.', 'Never merge or publish.\n- Then publish.'],
    ['Publish the report.', 'Publish the report. Do not publish.']
  ]) {
    const report = reviewPromptIntent(original, rewrite);
    assert.ok(report.conflictCount > 0, original);
    assert.equal(report.score, null);
    assert.match(intentReviewSummary(report), /potential action conflicts/);
  }
  assert.equal(reviewPromptIntent('Do not deploy.', 'Do not deploy. Document the deployment.').conflictCount, 0);
  const raw = 'Never publish.';
  const safe = { label: 'safe', score: 50, intent: reviewPromptIntent(raw, raw) };
  const unsafe = { label: 'unsafe', score: 100, intent: reviewPromptIntent(raw, raw + ' Publish now.') };
  assert.equal(rankVariants([unsafe, safe])[0].label, 'safe');
});
