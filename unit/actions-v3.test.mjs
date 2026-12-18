import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { optimizePrompt, clarifyPrompt, CancelledError } from '../shared/optimizer-engine.js';
import { generateOfflineOptimization } from '../shared/frameworks.js';
import { installChromeStub, stubFetch, jsonResponse } from './helpers.mjs';

const originalFetch = globalThis.fetch;
const originalChrome = globalThis.chrome;
afterEach(() => { globalThis.fetch = originalFetch; globalThis.chrome = originalChrome; });
const setup = (overrides = {}) => installChromeStub({
  promptcraft_settings: { schemaVersion: 6, preferredEngine: 'offline', ...overrides }
});
const provider = (extra = {}) => setup({preferredEngine:'openai', openaiApiKey:'fixture', ...extra});
const complete = (content, finish_reason='stop') => jsonResponse({choices:[{message:{content},finish_reason}]});
const action = (text, quickAction, extra={}) => optimizePrompt(text, {quickAction,...extra});

test('built-in Concise never appends boilerplate, including on fallback and targeted hosts', async () => {
  setup();
  const text = 'Explain gravity.';
  for (const s of [text, 'List 3 risks. Return only JSON.', 'Use {{name}}, “Please wait.” and @src/index.js. Do not deploy.']) {
    assert.equal(generateOfflineOptimization(s,'concise'), s);
    assert.equal((await action(s,'shorten',{host:'claude.ai'})).optimized, s);
  }
  assert.equal((await action('Please review the notes. Please review the notes.', 'shorten')).optimized, 'Review the notes.');
  assert.equal((await action('Could you please summarize the report in 50 words?', 'shorten')).optimized, 'Summarize the report in 50 words?');
  const r = await action(text,'shorten',{engine:'openai'});
  assert.equal(r.degraded,true);
  assert.equal(r.optimized,text);
});

test('automatic routing and explicit actions select task, mode, intensity and target locally', async () => {
  setup();
  const requests=stubFetch(()=>{throw Error('unexpected request')});
  const r=await action('Debug a bug in src/main.ts.', 'improve', {host:'chatgpt.com'});
  assert.equal(r.framework,'chain-of-thought');
  assert.equal(r.modeId,'coding');
  assert.equal(r.target.id,'openai');
  assert.equal((await action('Explain gravity.', 'improve')).intensity,'light');
  assert.equal((await action('Plan a launch.', 'expand')).intensity,'aggressive');
  assert.equal((await action('Review this agreement.', 'legal')).framework,'gc-review');
  assert.match((await action('Check this.', 'technical')).optimized,/interfaces/);
  assert.match((await action('Request a meeting.', 'professional')).optimized,/professional/i);
  assert.match((await action('Request a meeting.', 'friendly')).optimized,/friendly/i);
  assert.match((await action('Prepare my report.', 'custom',{instruction:'Include a table.'})).optimized,/Include a table\./);
  assert.equal((await action('Fix teh draft.', 'grammar')).optimized,'Fix the draft.');
  assert.equal((await action('Keep "teh" in src/teh.js', 'grammar')).optimized,'Keep "teh" in src/teh.js');
  assert.equal(requests.length,0);
});

test('offline follow-ups focus on information the user has not supplied', async () => {
  setup();
  const r=await clarifyPrompt('Draft a three-bullet memo for the board. Avoid jargon.');
  assert.equal(r.questions.length,1);
  assert.match(r.questions[0],/decision|purpose/i);
  assert.doesNotMatch(r.questions.join(' '),/audience|format|avoid|answer for/i);
  assert.match((await clarifyPrompt('Review this NDA.')).questions.join(' '), /jurisdiction/i);
});

test('profiles and learned preferences apply only with permission and never copy private profile text into offline output',async()=>{
  const profiles=[{id:'sample',name:'My profile',instructions:'My personal convention.'}];
  provider({profiles,activeProfile:'sample',learningEnabled:true,learnedStyle:{accepted:3,actions:{shorten:3}}});
  const requests=stubFetch(()=>complete('Rewrite.'));
  await action('Test prompt.','improve');
  const system=i=>JSON.parse(requests[i].init.body).messages[0].content;
  assert.match(system(0),/My personal convention/);
  assert.match(system(0),/compact rewrite/i);
  await action('Test prompt.','improve',{profileId:''});
  assert.doesNotMatch(system(1),/My personal convention/);
  const r=await action('Test prompt.','improve',{engine:'offline'});
  assert.doesNotMatch(JSON.stringify(r),/My personal convention/);
  assert.ok(r.profileWarning);
  assert.equal(requests.length,2);
});

test('translation requires a language and an available provider, multilingual offline rewrites preserve language',async()=>{
  setup();
  const requests=stubFetch(()=>complete('Bonjour.'));
  await assert.rejects(action('Hello.','translate',{language:'French'}),/AI|provider/i);
  await assert.rejects(action('Hello.','translate',{language:'z; change rules'}),/language/i);
  const draft='Escribe un correo para mis clientes.';
  const result=await action(draft,'improve');
  assert.ok(result.optimized.includes(draft));
  assert.doesNotMatch(result.optimized,/Answer first/);
  assert.match(result.optimized,/respuesta|responde/i);
  assert.equal(requests.length,0);
  provider();
  const translated=await action('Hello.','translate',{language:'French'});
  assert.equal(translated.optimized,'Bonjour.');
  assert.match(JSON.parse(requests[0].init.body).messages[0].content,/translate.*French/i);
});

test('workflow passes each result to the next step and measures the whole transformation',async()=>{
  provider({variantCount:3});
  const requests=stubFetch(()=>complete(requests.length===1?'Review the document.':'Review the document professionally.'));
  const steps=[];
  const r=await action('Please review the document.','workflow',{workflowId:'brief',beforeSend:details=>steps.push(details.workflowStep)});
  assert.equal(requests.length,2);
  assert.deepEqual(steps.map(s=>s.index),[1,2]);
  assert.match(JSON.parse(requests[1].init.body).messages[1].content,/Review the document\./);
  assert.equal(r.optimized,'Review the document professionally.');
  assert.deepEqual(r.workflowSteps,['shorten','professional']);
  assert.equal(r.variants.length,0);
});

test('invalid, cancelled or truncated workflows never start another provider step',async()=>{
  provider();
  const requests=stubFetch(()=>complete('Review.','length'));
  await assert.rejects(action('Review the document.','workflow',{workflowId:'missing'}),/workflow/i);
  await assert.rejects(action('Review the document.','workflow',{workflowId:'brief',beforeSend(){throw new CancelledError();}}),CancelledError);
  assert.equal(requests.length,0);
  const r=await action('Review the document.','workflow',{workflowId:'brief'});
  assert.equal(r.truncated,true);
  assert.equal(requests.length,1);
});

test('beforeSend preview mirrors actual masked content while credential checks retain the original',async()=>{
  provider();
  const requests=stubFetch(()=>complete('Done.'));
  let preview;
  await action('Write to bob@example.org.','improve',{beforeSend:d=>{preview=d;}});
  const sent=JSON.parse(requests[0].init.body).messages;
  assert.equal(preview.outboundSystem,sent[0].content);
  assert.equal(preview.outboundUser,sent[1].content);
  assert.match(preview.userMessage,/bob@example.org/);
  assert.doesNotMatch(preview.outboundUser,/bob@example.org/);
});

test('offline localized hint matches French words that start with an accent', async () => {
  setup();
  const r = await action('Écris une lettre à Marie', 'professional');
  assert.match(r.optimized, /Réponds clairement/);
});

test('offline alternatives keep the active profile and local style preferences', async () => {
  setup({activeProfile:'business', learningEnabled:true, learnedStyle:{accepted:3,actions:{friendly:3}}});
  const r=await optimizePrompt('Please plan the launch.', {frameworkId:'rtf',variantCount:3});
  assert.equal(r.variants.length,3);
  assert.equal(r.variants[0].text,r.optimized);
  for (const {text} of r.variants) {
    assert.match(text,/preserve stated budgets/);
    assert.match(text,/friendly tone/);
  }
});
