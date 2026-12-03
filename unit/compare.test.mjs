import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines } from '../shared/pco-controls.js';
test('line comparison preserves both original and result, including blank lines', () => {
  const original = 'Keep\nRemove\n\nTail';
  const result = 'Keep\nAdd\n\nTail';
  const hunks = diffLines(original, result);
  assert.equal(hunks.filter(h => h.type !== 'add').map(h => h.text).join('\n'), original);
  assert.equal(hunks.filter(h => h.type !== 'del').map(h => h.text).join('\n'), result);
  assert.ok(hunks.some(h => h.type === 'del' && h.text === 'Remove'));
  assert.ok(hunks.some(h => h.type === 'add' && h.text === 'Add'));
});
test('large line comparisons are bounded and preserve all changed text', () => {
  const original = Array.from({ length: 2000 }, (_, i) => 'old ' + i).join('\n');
  const result = Array.from({ length: 2000 }, (_, i) => 'new ' + i).join('\n');
  const hunks = diffLines(original, result);
  assert.deepEqual(hunks, [{ type: 'del', text: original }, { type: 'add', text: result }]);
});
