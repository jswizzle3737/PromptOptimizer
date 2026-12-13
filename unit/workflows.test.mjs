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
