import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeStub } from './helpers.mjs';
import {
  scorePrompt, contractTraitIds, rankVariants, SCORING_TRAITS
} from '../shared/scorer.js';
import { generateOfflineOptimization, DEFAULT_FRAMEWORKS } from '../shared/frameworks.js';
import { optimizePrompt } from '../shared/optimizer-engine.js';

const originalChrome = globalThis.chrome;
const originalLanguageModel = globalThis.LanguageModel;

beforeEach(() => {
  globalThis.chrome = originalChrome;
  globalThis.LanguageModel = originalLanguageModel;
});
afterEach(() => {
  globalThis.chrome = originalChrome;
  globalThis.LanguageModel = originalLanguageModel;
});

/* Fixed corpus: the raw prompts every offline output must beat. This is the
   prompt-quality contract — extend the corpus, and a regression here means a
   template or rubric change broke the promise, not just a unit. */
const CORPUS = [
  'write a python script to parse csv files',
  'draft an email to my landlord about the heater',
  'analyze last quarter churn metrics',
  'plan a team offsite',
  'explain goroutines to me'
];

function offlineSettings() {
  installChromeStub({ promptcraft_settings: { schemaVersion: 4, preferredEngine: 'offline' } });
}

/* ------------------------------------------------------------ rubric */

test('the rubric is bounded and deterministic', () => {
  const text = 'Act as a Principal Engineer. Context: the csv export needs cleaning. Output format: markdown. Requirements:\n1. Address edge cases. Verify assumptions. Success criteria: immediately actionable.';
  const a = scorePrompt(text);
  const b = scorePrompt(text);
  assert.deepEqual(a, b, 'same input must score identically');
  assert.ok(a.score >= 0 && a.score <= 100);
  assert.equal(a.score, 100, 'a text containing every trait scores 100');
  assert.equal(a.missed.length, 0);
});

test('a raw one-liner scores low; a structured rewrite scores high', () => {
  const raw = scorePrompt('write a python script to parse csv files');
  const optimized = scorePrompt(
    'Context: parse the csv export the finance team uploads.\n\n' +
    'Act as a Principal Software Engineer.\n\nRequirements & Constraints:\n1. Provide an in-depth solution.\n2. Address edge cases.\n\nDeliverable Format:\n- Markdown headings.\n- Verify assumptions before concluding.\n- Success criteria: immediately actionable.'
  );
  assert.ok(raw.score <= 30, `raw scored ${raw.score}`);
  assert.equal(optimized.score, 100);
  assert.ok(raw.score < optimized.score);
});

test('hit and missed report the weighted traits', () => {
  const r = scorePrompt('Act as a data analyst.', { traitIds: ['role', 'format'] });
  assert.equal(r.score, 50);
  assert.deepEqual(r.hit.map(t => t.id), ['role']);
  assert.deepEqual(r.missed.map(t => t.id), ['format']);
});

test('an empty contract yields no score rather than a fake 100', () => {
  const r = scorePrompt('anything', { traitIds: [] });
  assert.equal(r.score, null);
});

/* --------------------------------------------- framework contracts */

test('contractTraitIds maps framework techniques to rubric traits', () => {
  assert.deepEqual(contractTraitIds('smart-expand'), ['constraints', 'verification', 'format']);
  assert.deepEqual(contractTraitIds('concise'), [], 'measure length separately from structural traits');
  assert.equal(contractTraitIds('not-a-framework'), null, 'custom frameworks get the full rubric');
});

test('CONTRACT: offline templates honor their structural or brevity contract', () => {
  for (const raw of CORPUS) {
    for (const fw of DEFAULT_FRAMEWORKS) {
      const out = generateOfflineOptimization(raw, fw.id, DEFAULT_FRAMEWORKS);
      const s = scorePrompt(out, { traitIds: contractTraitIds(fw.id) });
      if (fw.id === 'concise') {
        assert.equal(s.score, null);
        assert.equal(out, raw, 'no extra instructions when the draft is already direct');
        continue;
      }
      assert.equal(
        s.score, 100,
        `${fw.id} missed [${s.missed.map(t => t.label).join(', ')}] for: "${raw}"`
      );
    }
  }
});

test('CONTRACT: structural templates improve coverage, Concise cannot grow the draft', () => {
  for (const raw of CORPUS) {
    const before = scorePrompt(raw).score;
    for (const fw of DEFAULT_FRAMEWORKS) {
      const out = generateOfflineOptimization(raw, fw.id, DEFAULT_FRAMEWORKS);
      const after = scorePrompt(out, { traitIds: contractTraitIds(fw.id) }).score;
      if (fw.id === 'concise') {
        assert.equal(after, null);
        assert.ok(out.length <= raw.length);
        continue;
      }
      assert.ok(before < after, `${fw.id}: before ${before} !< after ${after}`);
    }
  }
});


test('rankVariants sorts best-first and breaks ties deterministically', () => {
  const ranked = rankVariants([
    { label: 'B', text: 'b', score: 70 },
    { label: 'A', text: 'a', score: 90 },
    { label: 'C', text: 'c', score: 70 }
  ]);
  assert.deepEqual(ranked.map(v => v.label), ['A', 'B', 'C']);
  assert.deepEqual(rankVariants([]), []);
});

/* ------------------------------------------------ offline integration */

test('optimizePrompt offline attaches a before/after score and no variants by default', async () => {
  offlineSettings();
  const r = await optimizePrompt(CORPUS[0], { engine: 'offline' });
  assert.equal(r.engine, 'offline');
  assert.deepEqual(r.variants, []);
  assert.equal(r.score.method, 'rules');
  assert.equal(r.score.after, 100);
  assert.ok(r.score.before < r.score.after);
});

test('offline variants keep the requested framework primary and rank the rest', async () => {
  offlineSettings();
  const r = await optimizePrompt(CORPUS[3], { engine: 'offline', frameworkId: 'rtf', variantCount: 3 });
  assert.equal(r.variants.length, 3, 'three variants requested');
  assert.equal(r.variants[0].framework, 'rtf', 'the picked framework stays primary');
  assert.equal(r.optimized, r.variants[0].text);
  for (const v of r.variants) {
    assert.ok(typeof v.score === 'number' && v.score >= 90, `variant "${v.label}" scored ${v.score}`);
    assert.ok(v.text.includes(CORPUS[3]), 'variants address the draft');
  }
  const rest = r.variants.slice(1).map(v => v.score);
  assert.deepEqual(rest, [...rest].sort((a, b) => b - a), 'alternatives are ranked best-first');
});

test('variantCount is clamped to 1-3', async () => {
  offlineSettings();
  const high = await optimizePrompt(CORPUS[0], { engine: 'offline', variantCount: 9 });
  assert.equal(high.variants.length, 3);
  const zero = await optimizePrompt(CORPUS[0], { engine: 'offline', variantCount: 0 });
  assert.deepEqual(zero.variants, []);
  const junk = await optimizePrompt(CORPUS[0], { engine: 'offline', variantCount: 'two' });
  assert.deepEqual(junk.variants, []);
});

test('a cloud rewrite is scored by rules and never retried by default', async () => {
  installChromeStub({ promptcraft_settings: { schemaVersion: 3, preferredEngine: 'openai', openaiApiKey: 'K', openaiModel: 'm' } });
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Short reply' } }] }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  };
  const r = await optimizePrompt('fix the bug', { engine: 'openai', frameworkId: 'smart-expand' });
  assert.equal(calls, 1, 'no surprise second cloud call');
  assert.equal(r.score.method, 'rules', 'rules for cloud results');
  assert.equal(r.degraded, false);
});
