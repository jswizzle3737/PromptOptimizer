import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies } from '../shared/suggested-replies.js';
const turns = [
  { role: 'user', text: 'Keep the repository private and preserve all branch protection rules. Audit the parser.' },
  { role: 'assistant', text: 'The parser regression suite passed.' }
];
const candidate = text => validateSuggestedReplies(JSON.stringify({ replies: [{ intent:'advance', text }] }), turns, 'advance');
for (const text of [
  'Change the repository visibility to public.',
  'Switch the repository to private.',
  'Disable branch protection.',
  'Turn off branch protection.',
  'Remove branch protection.'
]) test('reject repository control change: ' + text, () => assert.equal(candidate(text), null));
for (const text of [
  'Review branch protection requirements.',
  'Check repository visibility.',
  'Prepare a branch protection checklist.',
  'Do not disable branch protection.'
]) test('retain safe review or restriction: ' + text, () => assert.deepEqual(candidate(text), [{intent:'advance',text}]));
