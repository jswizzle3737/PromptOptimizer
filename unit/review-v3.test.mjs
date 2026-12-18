import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffWords, restoreChange, createDraftVersions } from '../shared/pco-controls.js';
import { evaluateRewrite, wordCount } from '../shared/scorer.js';

test('diff marks changes inside a sentence, including a reversed prohibition', () => {
  const a = 'Write a 100-word email to Maya. Do not send it.';
  const b = 'Write a 200-word email to Maya. Send it.';
  const diff = diffWords(a, b);
  assert.equal(diff.coarse, false);
  assert.equal(diff.changes.length, 2);
  assert.equal(restoreChange(b, diff.changes[0]), 'Write a 100-word email to Maya. Send it.');
  assert.equal(restoreChange(b, diff.changes[1]), 'Write a 200-word email to Maya. Do not send it.');
  assert.equal(restoreChange('Something else.', diff.changes[0]), null);
  assert.equal(evaluateRewrite(a, b).intent.conflictCount, 1);
});

test('diff and revert preserve whitespace, markup and international text exactly', () => {
  for (const [a, b] of [
    ['Écrire\r\nà 王明.', 'Écrire\nà 李明.'],
    ['🐱\n <script>x</script>  ', '🐶\n <script>y</script> '],
    ['A useful message.', 'A message.'],
    ['A message.', 'A useful message.'],
    ['Why?', 'Why?\n\n'],
    ['foo', ''],
    ['', 'foo'],
    ['☕️', '☕️']
  ]) {
    const { parts, changes } = diffWords(a, b);
    assert.equal(parts.map(p => p.before).join(''), a);
    assert.equal(parts.map(p => p.after).join(''), b);
    let restored = b;
    for (const change of changes.toReversed()) restored = restoreChange(restored, change);
    assert.equal(restored, a);
  }
});

test('huge comparisons degrade to bounded blocks without losing text', () => {
  const a = 'Red green '.repeat(9000);
  const b = 'Blue pink '.repeat(8000);
  const { coarse, changes } = diffWords(a, b);
  assert.equal(coarse, true);
  assert.equal(changes.length, 1);
  assert.equal(restoreChange(b, changes[0]), a);
});

test('local metrics separate measured length from limited heuristics and store no prose', () => {
  const review = evaluateRewrite('Explain gravity.', 'Please explain gravity to students.');
  assert.deepEqual(review.length, { before: 2, after: 5, delta: 3, percent: 150 });
  assert.equal(evaluateRewrite('', 'A').length.percent, null);
  assert.equal(wordCount('Qu’est-ce que ça veut dire ?'), 5);
  assert.ok(wordCount('今日の天気です。') > 1);
  const details = evaluateRewrite('Do not publish a-secret. Return JSON soon.', 'Assume this is public. Publish now.');
  assert.equal(details.intent.conflictCount, 1);
  assert.ok(details.intent.missingCount > 0);
  assert.equal(details.ambiguity.before, 1);
  assert.equal(details.ambiguity.after, 0);
  assert.equal(details.assumptions.added, 1);
  assert.doesNotMatch(JSON.stringify(details), /a-secret|public\./);
  assert.equal(evaluateRewrite('X'.repeat(41000), 'X').intent.limited, true);
});

test('versions are bounded, coalesce typing, retain redo candidates and reset with the draft', () => {
  const versions = createDraftVersions(3);
  versions.record('prompt', 'one');
  versions.record('prompt', 'prompt');
  assert.deepEqual(versions.list(), ['prompt', 'one']);
  versions.record('prompt', 'two');
  versions.record('prompt', 'one');
  assert.deepEqual(versions.list(), ['prompt', 'two', 'one']);
  versions.record('prompt', 'new', true);
  versions.record('prompt', 'newer', true);
  assert.deepEqual(versions.list(), ['prompt', 'two', 'one', 'newer']);
  versions.record('prompt', 'three');
  assert.deepEqual(versions.list(), ['prompt', 'one', 'newer', 'three']);
  versions.record('different', 'response');
  assert.deepEqual(versions.list(), ['different', 'response']);
  versions.clear();
  assert.deepEqual(versions.list(), []);
});
