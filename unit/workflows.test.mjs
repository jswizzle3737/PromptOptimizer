import test from 'node:test';
import assert from 'node:assert/strict';
import { maskSensitive } from '../shared/secrets.js';
import { reviewPromptIntent } from '../shared/scorer.js';

test('masks are request-local, stable for repetitions and never restore passwords', () => {
  const input = 'Send a@example.com to a@example.com at 212-555-0199. password=unsafe123';
  const a = maskSensitive(input);
  const b = maskSensitive(input);
  assert.ok(!/example|555|unsafe/.test(a.text));
  assert.equal(a.text.split(' ')[1], a.text.split(' ')[3]);
  assert.equal(a.restore(a.text), input.split('password')[0] + '[REDACTED]');
  assert.equal(b.restore(a.text), a.text);
  assert.equal(maskSensitive('-----BEGIN RSA PRIVATE KEY-----\nbody').text, '[REDACTED]');
});
test('scope and reference checks detect a changed ticket and excluded scope', () => {
  const report = reviewPromptIntent('Review APP-126 excluding archived clients.', 'Review APP-127.');
  assert.ok(['scope','references'].every(k => report.groups.find(g => g.kind === k)?.missing));
});

import { chooseFramework } from '../shared/frameworks.js';
import { routeModel } from '../shared/local-tools.js';
import { replyDirection, continuationText } from '../shared/suggested-replies.js';

test('Auto respects removed frameworks and falls back to the user choice', () => {
  const list = ['concise','gc-review','rtf'].map(id => ({id}));
  assert.equal(chooseFramework('Review a contract',list,'rtf'),'gc-review');
  assert.equal(chooseFramework('Shorten this email',list,'rtf'),'concise');
  assert.equal(chooseFramework('Review a contract',list.slice(2),'rtf'),'rtf');
});
test('model routing stays on the selected gateway and refuses key-like model names', () => {
  const s = {freellmapiApiKey:'invalid-secret',routeModels:true,fastModel:'tiny',reasoningModel:'large'};
  assert.equal(routeModel(s,'openai','fast'),s);
  assert.equal(routeModel(s,'freellmapi','fast').freellmapiModel,'tiny');
  assert.equal(routeModel(s,'freellmapi','reasoning').freellmapiModel,'large');
  assert.equal(routeModel({...s,fastModel:'invalid-secret'},'freellmapi','fast').freellmapiModel,undefined);
  assert.equal(routeModel({...s,routeModels:false},'freellmapi','fast').freellmapiModel,undefined);
});
test('directions change with answer state and explicit follow-up language', () => {
  for (const [text,label] of [['Implementation plan','Implement'],['Tests failed','Fix'],['Done, all tests passed','Verify'],['What format?','Decide'],['And then…','Continue'],['Dear Alex,','Check draft'],['function foo()','Test']])
    assert.equal(replyDirection([{text}]).label,label);
  assert.equal(continuationText([{role:'user',text:'Responde en español'}]),'Continúa.');
});

import { checkEmail, styleFromEdit } from '../shared/email-draft.js';
test('email review flags open questions, timing and commitments without requiring a provider', () => {
  const hints = checkEmail('What is the invoice number? Can we meet Tuesday?', 'I will send [document] on Friday. Attached.');
  for (const clue of ['invoice','tuesday','promise','attachment','missing details','new date']) assert.ok(hints.join(' ').includes(clue), clue);
  assert.deepEqual(checkEmail('Can you confirm the invoice?', 'Invoice confirmed.'), []);
});
test('style learning emits only generic changes', () => {
  const changes = styleFromEdit('Dear Chris,\nThis is a very long and verbose response!', 'OK, Robin.');
  assert.ok(changes.length >= 2);
  assert.doesNotMatch(changes.join(' '), /Chris|Robin/);
  assert.deepEqual(styleFromEdit('OK','OK'),[]);
});

import { privateHistoryText } from '../shared/secrets.js';
test('personal details and pasted credentials stay out of saved history', () => {
  for (const value of ['+44 20 7946 0958','2125550199','212-555-0199','alex@example.org','4111 1111 1111 1111']) {
    const masked = maskSensitive(value);
    assert.equal(masked.restore(masked.text),value);
    assert.equal(privateHistoryText(value),'[PRIVATE]');
  }
  assert.equal(privateHistoryText('password=exampleOnly123 api_key=example123'),'[REDACTED] [REDACTED]');
  assert.equal(privateHistoryText('Finish on 2026-05-17.'),'Finish on 2026-05-17.');
});

import { relevantExcerpt } from '../shared/suggested-replies-ui.js';
import { reviewSuggestedReplyContext } from '../shared/suggested-replies.js';
test('resolved regressions ask for verification, and mixed results still require fixes',()=>{
  for (const text of ['All tests passed. No error was found.', 'I fixed the regression. All tests passed.'])
    assert.equal(replyDirection([{text}]).label,'Verify');
  assert.equal(replyDirection([{text:'I fixed the regression but login still fails.'}]).label,'Fix');
  assert.ok(reviewSuggestedReplyContext([{intent:'advance',text:'Fix the parser.'}],[{role:'assistant',text:'I fixed the parser.'}]).includes('already-done'));
});
test('check both invoice details and keep pending work under a byte budget',()=>{
  const question='Can you send the invoice number and total?';
  assert.ok(checkEmail(question,'I received the invoice.').length);
  assert.ok(checkEmail(question,'Invoice INV-123.').length);
  assert.deepEqual(checkEmail(question,'Invoice INV-123 totals $50.'),[]);
  assert.match(relevantExcerpt('A long opening sentence with extra filler. Must keep CSV. Already done.',28),/Must keep CSV/);
});

import { mergeStyleTraits } from '../shared/email-draft.js';
import { recoverReplies } from '../shared/suggested-replies.js';
test('approved style changes replace contradictory learned lines only',()=>{
  assert.equal(mergeStyleTraits('Custom tone.\nStart with a greeting.', ['Get straight to the point without a greeting.']), 'Custom tone.\nGet straight to the point without a greeting.');
});
test('keep valid suggestions and reject unsafe partial sets',()=>{
  const context=[{role:'assistant',text:'Plan ready.'}];
  const first={intent:'advance',text:'Implement the first step.'};
  const pack=text=>JSON.stringify({replies:[first,{intent:'verify',text}]});
  assert.deepEqual(recoverReplies(pack('Continue.'),context),[first]);
  assert.equal(recoverReplies(pack('password=exampleOnly123'),context),null);
});

import { replyToneFor } from '../shared/suggested-replies.js';
import { verifyRoute } from '../shared/local-tools.js';
test('language and tone override automatic choices without changing defaults',()=>{
  const s={toneChatGPT:'Friendly',toneCode:'Direct',replyTone:'Casual'};
  assert.equal(replyToneFor(s,'chatgpt.com',[{text:'Help with a function'}]),'Direct');
  assert.equal(replyToneFor(s,'chatgpt.com',[{text:'Help me with dinner'}]),'Friendly');
  assert.equal(replyToneFor(s,'claude.ai',[]),'Casual');
  assert.equal(continuationText([{role:'user',text:'Hello'}],'Spanish'),'Continúa.');
});
test('verify an explicit model against the local list before a routed request',async()=>{
  const original=globalThis.fetch;
  const s={routeModels:true,freellmapiApiKey:'sample-only',fastModel:'fast',reasoningModel:'offline-id'};
  try {
    globalThis.fetch=async()=>Response.json({data:[{id:'fast'}]});
    await verifyRoute(s,'freellmapi','fast');
    await assert.rejects(verifyRoute(s,'freellmapi','offline-id'),/unavailable/);
  } finally { globalThis.fetch=original; }
});
