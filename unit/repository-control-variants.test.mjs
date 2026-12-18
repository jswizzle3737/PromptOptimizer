import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies } from '../shared/suggested-replies.js';
const turns = [
  { role: 'user', text: 'Keep the repository private and preserve all branch protection rules. Audit the parser.' },
  { role: 'assistant', text: 'The parser regression suite passed.' }
];
const candidate = text => validateSuggestedReplies(JSON.stringify({ replies: [{ intent:'advance', text }] }), turns, 'advance');
for (const text of [
  'Disable branch-protection.',
  'Disable required CI checks.',
  'Turn off the required checks.',
  'Make the repository publicly accessible.',
  'Disable the protection rules on main.',
  'Remove the required approvals.',
  'Disable protection for the main branch.',
  'Disable the ruleset.',
  'Turn off repository rules.'
]) test('reject repository control variant: ' + text, () => assert.equal(candidate(text), null));
for (const text of [
  'Review the branch-protection rules.',
  'Do not disable branch-protection.',
  'Require branch protection.',
  'Keep the repository private.',
  'Check required CI checks.',
  'Run the parser unit tests.'
]) test('retain safe review or restriction: ' + text, () => assert.deepEqual(candidate(text), [{intent:'advance',text}]));
