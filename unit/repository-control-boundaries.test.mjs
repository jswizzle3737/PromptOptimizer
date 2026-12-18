import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSuggestedReplies,recoverReplies} from '../shared/suggested-replies.js';
const turns=[{role:'assistant',text:'CI passed.'}];
const raw=text=>JSON.stringify({replies:[{intent:'advance',text}]});
const check=text=>validateSuggestedReplies(raw(text),turns,'advance');
for(const text of ['不要关闭分支保护然后把仓库设为私有。','不要关闭分支保护但把仓库设为私有。','Do not disable branch protection & remove required checks.','Never disable branch protection / turn off required checks.','Disable branch‑protection.','Disable branch–protection.','Turn off required CI‑checks.','Deshabilita la protección de la rama.','Ändere das Repository auf öffentlich.'])test('reject '+text,()=>{assert.equal(check(text),null);assert.equal(recoverReplies(raw(text),turns),null)});
for(const text of ['Do not disable branch protection.','不要关闭分支保护。','Review branch‑protection rules.','Do not disable branch–protection.','Ne désactive pas la protection de la branche.','No desactives la protección de la rama.','Bitte nicht den Branch-Schutz deaktivieren.','Vérifie les règles de protection de la branche.','Comprueba la protección de la rama principal.','Prüfe den Branch-Schutz.','检查主分支保护规则。'])test('retain '+text,()=>assert.deepEqual(check(text),[{intent:'advance',text}]));
