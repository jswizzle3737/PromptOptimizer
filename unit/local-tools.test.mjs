import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverModels, portableSettings, tokenCount, recordUsage, STATS } from '../shared/local-tools.js';
import { installChromeStub, stubFetch } from './helpers.mjs';
import { DEFAULT_SETTINGS } from '../shared/storage.js';
import { repliesAllowed } from '../shared/suggested-replies.js';

test('discovery groups duplicate calls, checks authentication and rejects unsafe IDs', async()=>{
  const calls=stubFetch(()=>Response.json({data:[{id:'example'},{id:'example'},{id:'foo-secret'},{id:'bad id'}]}));
  const [ids]=await Promise.all([discoverModels('secret'),discoverModels('secret')]);
  assert.deepEqual(ids,['example']);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'http://127.0.0.1:31415/v1/models');
  assert.equal(calls[0].init.redirect,'error');
  assert.equal(calls[0].init.headers.Authorization,'Bearer secret');
  await assert.rejects(discoverModels(''),/key/);
  stubFetch(()=>new Response(null,{status:401}));
  await assert.rejects(discoverModels('secret'),/key/);
});

test('backup and import whitelist preferences without credentials, personal text, destinations or permissions',()=>{
  const backup=portableSettings({...DEFAULT_SETTINGS,freellmapiApiKey:'secret',replyExample:'personal',
    customSystemPrompt:'private',replyTone:'hostile',allowCloudFallback:true,preferredEngine:'openai'});
  assert.deepEqual(backup,portableSettings(backup));
  assert.equal(backup.quickRepairEnabled,true);
  assert.equal(backup.replyLength,'Medium');
  for(const field of ['replyTone','replyExample','freellmapiApiKey','preferredEngine','allowCloudFallback','customSystemPrompt','includePageContext'])
    assert.equal(Object.hasOwn(backup,field),false);
});

test('concurrent usage records count only reported tokens and retain last working local model',async()=>{
  const data=installChromeStub();
  await Promise.all([recordUsage('freellmapi','working',Date.now(),tokenCount({usage:{total_tokens:42}})),
    recordUsage('openai','other',Date.now(),tokenCount({}))]);
  assert.equal(data[STATS].lastLocalModel,'working');
  assert.equal(data[STATS].tokens,42);
  assert.equal(data[STATS].count,2);
  assert.equal(data[STATS].reported,1);
  assert.equal(tokenCount({usageMetadata:{totalTokenCount:9}}),9);
});

test('site switches cover both ChatGPT hosts and independently control Gemini and Claude',()=>{
  for(const [host,flag] of Object.entries({'chatgpt.com':'repliesChatGPT','chat.openai.com':'repliesChatGPT',
    'gemini.google.com':'repliesGemini','claude.ai':'repliesClaude'})){
    assert.equal(repliesAllowed(DEFAULT_SETTINGS,host),true);
    assert.equal(repliesAllowed({...DEFAULT_SETTINGS,enableFloatingWidget:false},host),true);
    assert.equal(repliesAllowed({[flag]:false},host),false);
    assert.equal(repliesAllowed({suggestedRepliesEnabled:false},host),false);
  }
});
