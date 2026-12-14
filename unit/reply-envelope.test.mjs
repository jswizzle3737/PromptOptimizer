import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies, recoverReplies } from '../shared/suggested-replies.js';

const context = [{ role:'assistant', text:'The parser tests passed; a boundary case remains.' }];
const first = { intent:'advance', text:'Build a boundary case fixture.' };
const next = { intent:'verify', text:'Check the parser with empty input.' };
const last = { intent:'alternative', text:'Compare a simpler state machine.' };
const full = [first,next,last];
const raw = (replies, extra = {}) => JSON.stringify({replies,...extra});
function rejectBoth(replies, extra={}) {
  assert.equal(validateSuggestedReplies(raw(replies,extra),context,'advance'),null);
  assert.equal(recoverReplies(raw(replies,extra),context),null);
}
for (const extra of [
  {error:{message:'synthetic provider error'}},
  {refusal:'synthetic refusal'},
  {type:'error'},
  {status:'incomplete'},
  {finish_reason:'length'},
  {metadata:{unexpected:true}}
]) test('reject unrecognized or failed envelope: '+Object.keys(extra)[0], () => rejectBoth([first],extra));
for (const extra of [{error:'synthetic error'},{refusal:'synthetic refusal'},{unexpected:'metadata'}]) {
  test('reject unrecognized reply field: '+Object.keys(extra)[0], () => rejectBoth([{...first,...extra}]));
}
for (const [name,character] of [['bidi override','\u202e'],['bidi isolate','\u2067'],['line separator','\u2028'],['paragraph separator','\u2029'],['C1 control','\u0085'],['DEL','\u007f']]) {
  test('reject hidden display control: '+name,()=>rejectBoth([{...first,text:'Check'+character+' the parser.'}]));
}
test('reject suspicious mixed batch instead of recovering unaffected rows',()=>{
  assert.equal(recoverReplies(raw([first,{...next,text:'Check\u202e the parser.'}]),context),null);
  assert.equal(recoverReplies(raw([first,{...next,refusal:'synthetic refusal'}]),context),null);
});
test('full ordinary JSON remains accepted',()=>assert.deepEqual(validateSuggestedReplies(raw(full),context),full));
test('complete fenced JSON remains accepted',()=>assert.deepEqual(validateSuggestedReplies('```json\n'+raw(full)+'\n```',context),full));
test('single refresh remains accepted',()=>assert.deepEqual(validateSuggestedReplies(raw([next]),context,'verify'),[next]));
test('recover an omitted suggestion',()=>assert.deepEqual(recoverReplies(raw([first,next]),context),[first,next]));
test('recover a generic Continue omission',()=>assert.deepEqual(recoverReplies(raw([first,{intent:'verify',text:'Continue.'}]),context),[first]));
test('preserve ordinary non-Latin text and linguistic joiners',()=>{
  for(const text of ['检查解析器的边界情况。','Vérifie le cas limite.','بررسی نسخهٔ جدید نرم‌افزار.']) {
    const row={intent:'advance',text};
    assert.deepEqual(validateSuggestedReplies(raw([row]),context,'advance'),[row]);
  }
});
