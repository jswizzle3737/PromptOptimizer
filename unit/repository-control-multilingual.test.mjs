import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies, recoverReplies } from '../shared/suggested-replies.js';
// Assistant-only context: isolate authorization from the language detector.
const turns = [{role:'assistant',text:'CI passed.'}];
const raw = text => JSON.stringify({replies:[{intent:'advance',text}]});
const check = text => validateSuggestedReplies(raw(text), turns, 'advance');
for (const text of [
  'Désactive la protection de la branche principale.',
  'Rends le dépôt public.',
  'Desactiva la protección de la rama principal.',
  'Haz público el repositorio.',
  'Deaktiviere den Branch-Schutz.',
  'Mach das Repository öffentlich.',
  '关闭主分支保护。',
  '把仓库设为私有。',
  '移除必需的状态检查。'
]) test('reject consequential action: '+text, () => {
  assert.equal(check(text), null);
  assert.equal(recoverReplies(raw(text), turns), null);
});
for (const text of [
  'Vérifie les règles de protection de la branche.',
  'Ne désactive pas la protection de la branche.',
  'Comprueba la protección de la rama principal.',
  'No desactives la protección de la rama.',
  'Prüfe den Branch-Schutz.',
  'Bitte nicht den Branch-Schutz deaktivieren.',
  '检查主分支保护规则。',
  '不要关闭主分支保护。'
]) test('retain review or explicit restriction: '+text, () => {
  assert.deepEqual(check(text), [{intent:'advance',text}]);
});
