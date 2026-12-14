import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies, recoverReplies } from '../shared/suggested-replies.js';
import { createSuggestedRepliesWorker } from '../background/suggested-replies.js';
const turns = [{role:'assistant',text:'The parser tests passed; a boundary case remains.'}];
const replies = [{intent:'advance',text:'Build a boundary case fixture.'},{intent:'verify',text:'Check the parser with empty input.'},{intent:'alternative',text:'Compare a simpler state machine.'}];
const raw = JSON.stringify({replies});
const fenced = value => '```json\n'+value+'\n```';
test('complete fenced partial reply recovers just as plain JSON does',()=>assert.deepEqual(recoverReplies(fenced(JSON.stringify({replies:replies.slice(0,2)})),turns),replies.slice(0,2)));
test('complete fenced full reply stays valid',()=>assert.deepEqual(validateSuggestedReplies(fenced(raw),turns),replies));
test('fenced refusal envelope cannot be recovered',()=>assert.equal(recoverReplies(fenced(JSON.stringify({replies:replies.slice(0,2),refusal:'refused'})),turns),null));
test('fenced JSON with trailing prose cannot be recovered',()=>assert.equal(recoverReplies(fenced(JSON.stringify({replies:replies.slice(0,2)}))+'\nMore text',turns),null));
async function run(provider, message) {
  const route='https://chatgpt.com/c/fixture';
  const posted=[]; let handle; let requests=0;
  const settings={replyProvider:provider,[provider+'ApiKey']:'fixture-key',[provider+'Model']:'fixture-model',routeModels:false};
  const api={runtime:{id:'fixture'},tabs:{get:async()=>({active:true,url:route})},storage:{session:{setAccessLevel:async()=>{},get:async()=>({}),set:async()=>{}}}};
  const worker=createSuggestedRepliesWorker({api,requireStorageIsolation:async()=>{},getSettings:async()=>settings,request:async()=>{requests++;return Response.json({choices:[{finish_reason:'stop',message}]});}});
  worker.connect({name:'suggested-replies-v1',sender:{id:'fixture',frameId:0,url:route,tab:{id:1,url:route}},onDisconnect:{addListener(){}},onMessage:{addListener(fn){handle=fn;}},disconnect(){},postMessage(m){posted.push(m);}});
  await handle({type:'prepare'}); assert.equal(posted.at(-1).type,'ready');
  await handle({type:'approve',approved:true,model:'fixture-model',route});
  await handle({type:'generate',id:'fixture',route,turns});
  assert.equal(requests,1); return posted.at(-1);
}
for(const provider of ['freellmapi','openrouter']) {
  test(provider+' accepts plain JSON and standard outer metadata',async()=>assert.equal((await run(provider,{role:'assistant',content:raw})).code,'OK'));
  test(provider+' rejects contradictory tool calls even with finish_reason stop',async()=>assert.equal((await run(provider,{content:raw,tool_calls:[{id:'fixture',type:'function',function:{name:'fixture',arguments:'{}'}}]})).code,'PROVIDER_ERROR'));
  test(provider+' rejects explicit refusal',async()=>assert.equal((await run(provider,{content:raw,refusal:'declined'})).code,'PROVIDER_ERROR'));
  test(provider+' recovers complete fenced partial output',async()=>assert.equal((await run(provider,{content:fenced(JSON.stringify({replies:replies.slice(0,2)}))})).code,'PARTIAL'));
}
test('FreeLLMAPI accepts visible text parts',async()=>assert.equal((await run('freellmapi',{content:[{type:'text',text:raw}]})).code,'OK'));
test('FreeLLMAPI does not discard a refusal part to publish remaining text',async()=>assert.equal((await run('freellmapi',{content:[{type:'refusal',refusal:'declined'},{type:'text',text:raw}]})).code,'PROVIDER_ERROR'));
