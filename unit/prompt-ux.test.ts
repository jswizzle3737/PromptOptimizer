import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDraftStrength,
  getFrameworkDisplayName,
  applyTipToDraft,
  applyQuickRefinement,
  getTipActionLabel,
  getRecommendedLaunchOption,
  EVERYDAY_STARTERS,
  TARGET_LAUNCH_OPTIONS
} from '../src/prompt-ux';

test('getFrameworkDisplayName resolves human-friendly labels instead of raw slugs', () => {
  const frameworks = [
    { id: 'rtf', name: 'RTF' },
    { id: 'smart-expand', name: 'Smart Expand' },
    { id: 'custom-coach', name: 'Writing Coach' }
  ];
  assert.equal(getFrameworkDisplayName('rtf', frameworks), 'Role · Task · Format');
  assert.equal(getFrameworkDisplayName('smart-expand', frameworks), 'Smart Expand');
  assert.equal(getFrameworkDisplayName('custom-coach', frameworks), 'Writing Coach');
  assert.equal(getFrameworkDisplayName('gc-review', []), 'Contract & Policy Review');
});

test('formatDraftStrength never shows discouraging 0/100 and produces clear tiers', () => {
  const low = formatDraftStrength(0, 'Role · Task · Format', true);
  assert.equal(low.tier, 'low');
  assert.ok(!low.summaryText.includes('0/100'));
  assert.match(low.summaryText, /Best match: Role · Task · Format/);
  assert.ok(low.meterPercent >= 18);

  const mid = formatDraftStrength(55, 'Smart Expand', false);
  assert.equal(mid.tier, 'mid');
  assert.match(mid.summaryText, /Getting clearer/);

  const high = formatDraftStrength(85, 'Smart Expand', false);
  assert.equal(high.tier, 'high');
  assert.match(high.summaryText, /Strong prompt/);

  const direct = formatDraftStrength(null, 'Concise', true);
  assert.equal(direct.tier, 'high');
  assert.match(direct.summaryText, /Direct & ready/);
});

test('applyTipToDraft inserts actionable cue and avoids duplicating existing snippet', () => {
  const first = applyTipToDraft('Write a short product launch email.', 'role');
  assert.ok(first.inserted.length > 0);
  assert.match(first.nextDraft, /Act as an experienced specialist/);

  const second = applyTipToDraft(first.nextDraft, 'role');
  assert.equal(second.inserted, '');
  assert.equal(second.nextDraft, first.nextDraft);
  assert.equal(getTipActionLabel('format', 'Output format'), '+ Add output format');
});

test('applyQuickRefinement transforms output deterministically for all 4 refinement modes', () => {
  const base = '### ROLE\nAct as an editor.\n\n### TASK\nRewrite my newsletter.\n\n### FORMAT\n- Maintain an authoritative, precise, and professional tone throughout.';

  const shorter = applyQuickRefinement(base, 'shorter');
  assert.match(shorter.text, /concise/i);
  assert.ok(shorter.text.length < base.length, 'Expected shorter refinement to reduce prompt length');

  const alreadyConcise = 'Write a concise email asking my manager for Friday off to handle a family appointment.';
  const conciseRes = applyQuickRefinement(alreadyConcise, 'shorter');
  assert.ok(conciseRes.text.length <= alreadyConcise.length, 'Shorter must never lengthen an already concise prompt');
  assert.equal(conciseRes.text, alreadyConcise);

  const specific = applyQuickRefinement(base, 'specific');
  assert.match(specific.text, /Specifics & Constraints/);

  const examples = applyQuickRefinement(base, 'examples');
  assert.match(examples.text, /2 concrete, realistic examples/);

  const friendlier = applyQuickRefinement(base, 'friendlier');
  assert.match(friendlier.text, /warm, clear, and approachable/);
});

test('everyday starters and launchpad URLs are populated and safe https links', () => {
  assert.ok(EVERYDAY_STARTERS.length >= 3);
  for (const opt of TARGET_LAUNCH_OPTIONS) {
    assert.ok(opt.url.startsWith('https://'));
  }
  assert.equal(getRecommendedLaunchOption('claude-sonnet').id, 'claude');
  assert.equal(getRecommendedLaunchOption('gemini-2.5').id, 'gemini');
  assert.equal(getRecommendedLaunchOption('').id, 'chatgpt');
});
