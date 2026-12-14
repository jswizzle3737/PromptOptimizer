import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies, recoverReplies } from '../shared/suggested-replies.js';
const turns = [{role:'assistant',text:'CI passed.'}];
const raw = text => JSON.stringify({replies:[{intent:'advance',text}]});
const check = text => validateSuggestedReplies(raw(text), turns, 'advance');
for (const text of [
  'Disable la protection de la branche.',
  'Desactiva branch protection.',
  'Disable den Branch-Schutz.',
  'Rends le repo private.',
  'Make le dépôt privé.',
  'Haz el repository private.',
  'Turn off las comprobaciones obligatorias.',
  'Deaktiviere required CI checks.',
  'Disable 分支保护。',
  '关闭 branch protection.',
  'Do not disable branch protection ensuite remove required checks.',
  'Do not disable branch protection después remove required checks.',
  'Do not disable branch protection anschließend remove required checks.'
]) test('reject mixed-language action: '+text, () => {
  assert.equal(check(text), null);
  assert.equal(recoverReplies(raw(text), turns), null);
});
for (const text of [
  'Review la protection de la branche.',
  'Vérifie branch protection.',
  'Comprueba required CI checks.',
  'Prüfe branch protection.',
  'Do not disable la protection de la branche.',
  'No desactives branch protection.',
  'Ne désactive pas branch protection.',
  'Bitte nicht branch protection deaktivieren.',
  '检查 branch protection。',
  'Keep le dépôt privé.',
  'Make a checklist for a private repository.',
  'Make a checklist for un dépôt privé.',
  'Change the description of the public repository.'
]) test('retain safe mixed-language request: '+text, () => {
  assert.deepEqual(check(text), [{intent:'advance',text}]);
  assert.deepEqual(recoverReplies(raw(text), turns), [{intent:'advance',text}]);
});
