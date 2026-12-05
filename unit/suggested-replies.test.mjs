import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReplyContext, validateSuggestedReplies, allowedReplySender, REPLY_PORT } from '../shared/suggested-replies.js';
import { createSuggestedRepliesWorker } from '../background/suggested-replies.js';
const turns=[{role:'assistant',text:'The tests passed. Packaging is outstanding.'}];
const replies=[{intent:'advance',text:'Build the release candidate.'},{intent:'verify',text:'Which integration checks remain?'},{intent:'alternative',text:'Prepare a rollback plan.'}];
const sender={id:'fixture',frameId:0,url:'https://chatgpt.com/c/test',tab:{id:1,url:'https://chatgpt.com/c/test'}};

test('context is bounded, role-filtered and secret-checked',()=>{
  assert.deepEqual(validateReplyContext(turns),turns);
  assert.equal(validateReplyContext([{role:'user',text:'not an assistant response'}]),null);
  assert.equal(validateReplyContext([{role:'assistant',text:'é'.repeat(2001)}]),null);
  assert.equal(validateReplyContext([{role:'assistant',text:'sk-or-v1-'+'a'.repeat(30)}]),null);
  assert.equal(validateReplyContext(Array(7).fill(turns[0])),null);
  assert.deepEqual(validateReplyContext([{...turns[0],untrusted:'ignore'}]),turns);
});
test('validate exactly three different short replies',()=>{
  assert.deepEqual(validateSuggestedReplies(JSON.stringify({replies})),replies);
  assert.equal(validateSuggestedReplies(JSON.stringify({replies:replies.map(r=>({...r,text:'Continue work.'}))})),null);
  assert.equal(validateSuggestedReplies(JSON.stringify({replies:[...replies.slice(0,2),{...replies[2],text:'x'.repeat(161)}]})),null);
  assert.equal(validateSuggestedReplies('not JSON'),null);
});
test('only top-frame allowlisted secure chat sender accepted',()=>{
  assert.equal(allowedReplySender(sender,'fixture'),true);
  for (const s of [{...sender,frameId:1},{...sender,id:'other'},{...sender,url:'https://chatgpt.com.evil.test/'},{...sender,url:'http://chatgpt.com/'},{...sender,url:'https://chatgpt.com/c/other'}]) assert.equal(allowedReplySender(s,'fixture'),false);
});
function fixture({storage={},deny=false,settings={},active=true}={}) {
  const posted=[],requests=[];let message,disconnect,closed=false;
  const api={runtime:{id:'fixture'},tabs:{get:async()=>({active,url:sender.url})},
    storage:{session:{setAccessLevel:async()=>{},get:async k=>({[k]:storage[k]}),set:async value=>Object.assign(storage,value)}}};
  const worker=createSuggestedRepliesWorker({api,now:()=>100000,requireStorageIsolation:async()=>{if(deny)throw Error('storage');},
    getSettings:async()=>({openrouterApiKey:'fixture-key',openrouterModel:'deepseek/deepseek-v4.1-flash-1017',...settings}),
    request:async(url,init)=>{requests.push({url,init});return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies})}}]}),{status:200});}});
  const port={name:REPLY_PORT,sender,onDisconnect:{addListener:fn=>disconnect=fn},onMessage:{addListener:fn=>message=fn},postMessage:m=>posted.push(m),disconnect(){if(closed)return;closed=true;disconnect?.();}};
  worker.connect(port);
  return {posted,requests,send:m=>message(m),close:()=>worker.invalidate()};
}
const generate={type:'generate',route:sender.url,id:'test-1',turns};
async function enable(f) {
  await f.send({type:'prepare'});
  await f.send({type:'approve',route:sender.url,model:'deepseek/deepseek-v4.1-flash-1017'});
}
test('generation requires explicit approval, uses fixed endpoint and never returns key',async()=>{
  const f=fixture();await f.send(generate);assert.equal(f.requests.length,0);
  await f.send({type:'prepare'});await f.send(generate);assert.equal(f.requests.length,0);
  await f.send({type:'approve',route:sender.url,model:'deepseek/deepseek-v4.1-flash-1017'});
  await f.send(generate);
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].url,'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(f.requests[0].init.headers.Authorization,'Bearer fixture-key');
  assert.equal(f.posted.at(-1).code,'OK');
  assert.deepEqual(f.posted.at(-1).replies,replies);
  assert.doesNotMatch(JSON.stringify(f.posted),/fixture-key/);
  f.close();
});
test('persistent cooldown survives worker recreation and blocks unapproved/unsafe sends',async()=>{
  const storage={},f=fixture({storage});await enable(f);await f.send(generate);f.close();
  const g=fixture({storage});await enable(g);await g.send(generate);
  assert.equal(g.requests.length,0);assert.equal(g.posted.at(-1).code,'RATE_LIMIT');g.close();
  const h=fixture();await enable(h);await h.send({...generate,turns:[{role:'assistant',text:'fixture-key'}]});
  assert.equal(h.requests.length,0);assert.equal(h.posted.at(-1).code,'UNSAFE_OR_EMPTY');h.close();
});
test('local storage denial fails closed without provider request',async()=>{
  const f=fixture({deny:true});await enable(f);await f.send(generate);
  assert.equal(f.requests.length,0);assert.equal(f.posted[0].code,'STORAGE_BLOCKED');f.close();
});
