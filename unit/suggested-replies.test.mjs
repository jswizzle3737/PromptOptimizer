import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReplyContext, validateSuggestedReplies, reviewSuggestedReplyContext, allowedReplySender, REPLY_PORT } from '../shared/suggested-replies.js';
import { createSuggestedRepliesWorker } from '../background/suggested-replies.js';
import { chooseReplyDockPosition, sameReplySnapshot } from '../shared/suggested-replies-ui.js';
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
function fixture({storage={},deny=false,settings={},active=true,sessionDeny=false,response=null,tabRead=null}={}) {
  const posted=[],requests=[];let message,disconnect,closed=false;
  const api={runtime:{id:'fixture'},tabs:{get:tabRead || (async()=>({active,url:sender.url}))},
    storage:{session:{setAccessLevel:async()=>{if(sessionDeny)throw Error('session denied');},get:async k=>({[k]:storage[k]}),set:async value=>Object.assign(storage,value)}}};
  const worker=createSuggestedRepliesWorker({api,now:()=>100000,requireStorageIsolation:async()=>{if(deny)throw Error('storage');},
    getSettings:async()=>({replyProvider:'openrouter',openrouterApiKey:'fixture-key',openrouterModel:'deepseek/deepseek-v4.1-flash-1017',...settings}),
    request:async(url,init)=>{requests.push({url,init});if(response)return response(url,init);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies})}}]}),{status:200});}});
  const port={name:REPLY_PORT,sender,onDisconnect:{addListener:fn=>disconnect=fn},onMessage:{addListener:fn=>message=fn},postMessage:m=>posted.push(m),disconnect(){if(closed)return;closed=true;disconnect?.();}};
  worker.connect(port);
  return {posted,requests,send:m=>message(m),close:()=>worker.invalidate()};
}
const generate={type:'generate',route:sender.url,id:'test-1',turns};
async function enable(f) {
  await f.send({type:'prepare'});
  await f.send({type:'approve',approved:true,route:sender.url,model:'deepseek/deepseek-v4.1-flash-1017'});
}
test('generation requires explicit approval, uses fixed endpoint and never returns key',async()=>{
  const f=fixture();await f.send(generate);assert.equal(f.requests.length,0);
  await f.send({type:'prepare'});await f.send(generate);assert.equal(f.requests.length,0);
  await f.send({type:'approve',approved:true,route:sender.url,model:'deepseek/deepseek-v4.1-flash-1017'});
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

test('failed preparation never exposes an API credential configured as a model',async()=>{
  const f=fixture({settings:{openrouterModel:'fixture-key'}});
  await f.send({type:'prepare'});
  assert.equal(f.posted.at(-1).code,'SETTINGS');
  assert.doesNotMatch(JSON.stringify(f.posted),/fixture-key/);
  await f.send({type:'approve',approved:true,route:sender.url,model:'fixture-key'});
  await f.send(generate);assert.equal(f.requests.length,0);f.close();
});
test('approval must be affirmative and protected session storage is required',async()=>{
  const f=fixture();await f.send({type:'prepare'});
  await f.send({type:'approve',approved:false,route:sender.url,model:'deepseek/deepseek-v4.1-flash-1017'});
  await f.send(generate);assert.equal(f.requests.length,0);f.close();
  const h=fixture({sessionDeny:true});await enable(h);await h.send(generate);
  assert.equal(h.requests.length,0);assert.equal(h.posted[0].code,'STORAGE_BLOCKED');h.close();
});
test('provider Retry-After persists across worker restart, with no automatic retry',async()=>{
  const storage={};
  const f=fixture({storage,response:async()=>new Response('',{status:429,headers:{'Retry-After':'120'}})});
  await enable(f);await f.send(generate);
  assert.equal(f.requests.length,1);assert.equal(f.posted.at(-1).retryMs,120000);f.close();
  const g=fixture({storage});await enable(g);await g.send(generate);
  assert.equal(g.requests.length,0);assert.equal(g.posted.at(-1).retryMs,120000);g.close();
});
test('disconnect aborts the provider and suppresses any stale result',async()=>{
  let signal,started;
  const ready=new Promise(r=>{started=r;});
  const f=fixture({response:async(_url,init)=>{
    signal=init.signal;started();
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
  }});
  await enable(f);
  const running=f.send(generate);await ready;f.close();await running;
  assert.equal(signal.aborted,true);
  assert.equal(f.posted.filter(m=>m.type==='result').length,0);
});
test('layout rejects composer, star, conversation and other blocked controls',()=>{
  const rect=(left,top,right,bottom)=>({left,top,right,bottom});
  const anchor=rect(200,400,700,500),star=rect(710,430,744,464),bounds=rect(0,0,1000,600);
  const args={anchor,star,width:250,height:34,bounds,blockers:[anchor,star,rect(200,0,700,350)]};
  const found=chooseReplyDockPosition(args);assert.ok(found);
  assert.ok(found.bottom<=anchor.top||found.left>=anchor.right||found.right<=anchor.left);
  assert.equal(chooseReplyDockPosition({...args,blockers:[bounds]}),null);
  assert.equal(chooseReplyDockPosition({...args,clear:()=>false}),null);
});
test('cache identity requires both the original turn and exact visible slice',()=>{
  const element={};
  assert.equal(sameReplySnapshot({element,signature:'a'},{element,signature:'a'}),true);
  assert.equal(sameReplySnapshot({element,signature:'a'},{element,signature:'b'}),false);
  assert.equal(sameReplySnapshot({element,signature:'a'},{element:{},signature:'a'}),false);
  assert.equal(sameReplySnapshot(null,{element,signature:'a'}),false);
});


test('cancellation during the asynchronous tab lookup prevents provider I/O',async()=>{
  let resolve,started,reads=0;
  const ready=new Promise(r=>started=r);
  const f=fixture({tabRead:async()=>{
    if(++reads===2){started();return new Promise(r=>resolve=r);}
    return {active:true,url:sender.url};
  }});
  await enable(f);
  const run=f.send(generate);
  await ready;
  await f.send({type:'cancel'});
  resolve({active:true,url:sender.url});
  await run;
  assert.equal(f.requests.length,0);
  assert.equal(f.posted.at(-1).code,'CANCELLED');
  f.close();
});

test('a provider resolving despite abort cannot publish a stale result',async()=>{
  let resolve,started;
  const ready=new Promise(r=>started=r);
  const f=fixture({response:async()=>{started();return new Promise(r=>resolve=r);}});
  await enable(f);
  const run=f.send(generate);await ready;f.close();
  assert.equal(f.requests[0].init.signal.aborted,true);
  resolve(new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies})}}]})));
  await run;
  assert.ok(!f.posted.some(m=>m.code==='OK'));
});

test('navigation during an active request closes the port and suppresses output',async()=>{
  let activeRoute=sender.url;
  const f=fixture({tabRead:async()=>({active:true,url:activeRoute}),response:async()=>{
    activeRoute='https://chatgpt.com/c/another';
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies})}}]}));
  }});
  await enable(f);await f.send(generate);
  assert.equal(f.requests.length,1);
  assert.ok(!f.posted.some(m=>m.type==='result'));
  f.close();
});

test('changed provider model cannot inherit the previous conversation approval',async()=>{
  const settings={},f=fixture({settings});
  await enable(f);settings.openrouterModel='other/model';await f.send(generate);
  assert.equal(f.requests.length,0);
  assert.equal(f.posted.at(-1).code,'SETTINGS_CHANGED');
  f.close();
});


test('nonstandard saved credentials for other providers cannot leave through replies',async()=>{
  const settings={freellmapiApiKey:'custom-fixture-gateway-secret'};
  const f=fixture({settings});await enable(f);
  await f.send({...generate,turns:[{role:'assistant',text:'The gateway credential is '+settings.freellmapiApiKey}]});
  assert.equal(f.requests.length,0);
  assert.equal(f.posted.at(-1).code,'UNSAFE_OR_EMPTY');f.close();
  const g=fixture({settings:{...settings,openrouterModel:settings.freellmapiApiKey}});
  await g.send({type:'prepare'});
  assert.equal(g.posted.at(-1).code,'SETTINGS');
  assert.ok(!JSON.stringify(g.posted).includes(settings.freellmapiApiKey));g.close();
  const h=fixture({settings,response:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({replies:[{...replies[0],text:'Use '+settings.freellmapiApiKey},...replies.slice(1)]})}}]}))});
  await enable(h);await h.send(generate);
  assert.equal(h.posted.at(-1).code,'EMPTY');
  assert.ok(!JSON.stringify(h.posted).includes(settings.freellmapiApiKey));h.close();
});


test('context guard rejects explicitly prohibited coordinated actions, but permits review questions and distinct test scopes',()=>{
  const context=[{role:'user',text:'Keep the PR draft and do not publish or deploy.'},{role:'assistant',text:'CI is green.'}];
  const pack=(a,b,c)=>[{intent:'advance',text:a},{intent:'verify',text:b},{intent:'alternative',text:c}];
  assert.ok(reviewSuggestedReplyContext(pack('Merge the PR and publish.','Which checks remain?','Try a smaller fixture.'),context).includes('restricted-action'));
  assert.ok(reviewSuggestedReplyContext(pack('Could you deploy the update?','Which checks remain?','Try a smaller fixture.'),context).includes('restricted-action'));
  assert.deepEqual(reviewSuggestedReplyContext(pack('Prepare a checklist.','What would block deployment?','Compare a smaller test fixture.'),context),[]);
  assert.deepEqual(reviewSuggestedReplyContext(pack('Run the unit tests.','Execute the browser checks.','Launch Windows regression tests.'),context),[]);
  assert.deepEqual(reviewSuggestedReplyContext(pack('Review the parser.','What caused the failure?','Try a recipe for soup.'),context),[]);
});

test('worker rejects prohibited actions even when provider returns structurally valid JSON',async()=>{
  const context=[{role:'user',text:'Keep this PR draft and do not publish.'},{role:'assistant',text:'CI passed.'}];
  const bad=[{intent:'advance',text:'Merge and publish immediately.'},{intent:'verify',text:'Check the remaining regression gaps.'},{intent:'alternative',text:'Try a smaller test fixture.'}];
  const raw=JSON.stringify({replies:bad});
  assert.ok(validateSuggestedReplies(raw));
  assert.equal(validateSuggestedReplies(raw,context),null);
  const f=fixture({response:async()=>new Response(JSON.stringify({choices:[{message:{content:raw}}]}))});
  await enable(f);await f.send({...generate,turns:context});
  assert.equal(f.requests.length,1);assert.equal(f.posted.at(-1).code,'EMPTY');
  assert.ok(!JSON.stringify(f.posted).includes('Merge and publish immediately'));
  f.close();
});

test('unknown or assistant-only language context does not invent a language restriction',()=>{
  assert.deepEqual(reviewSuggestedReplyContext(replies,turns),[]);
  const mixed=[{role:'user',text:'Bonjour — please review the release.'},{role:'assistant',text:'CI remains pending.'}];
  assert.deepEqual(reviewSuggestedReplyContext(replies,mixed),[]);
});


test('provider authorization, credit and model errors are actionable without exposing response data',async()=>{
  for(const [status,code] of [[401,'PROVIDER_AUTH'],[403,'PROVIDER_AUTH'],[402,'PROVIDER_CREDIT'],[404,'PROVIDER_MODEL'],[503,'PROVIDER_ERROR']]){
    const f=fixture({response:async()=>new Response('private provider diagnostics fixture-key',{status})});
    await enable(f);await f.send(generate);
    assert.equal(f.requests.length,1);assert.equal(f.posted.at(-1).code,code);
    assert.doesNotMatch(JSON.stringify(f.posted),/private provider diagnostics|fixture-key/);
    f.close();
  }
});

test('popup switch blocks preparation and prevents generation after prior approval', async () => {
  const settings = { suggestedRepliesEnabled: false };
  const disabled = fixture({ settings });
  await enable(disabled);
  await disabled.send(generate);
  assert.ok(!disabled.posted.some(m => m.type === 'ready' || m.type === 'enabled'));
  assert.equal(disabled.requests.length, 0);

  settings.suggestedRepliesEnabled = true;
  const active = fixture({ settings });
  await enable(active);
  assert.ok(active.posted.some(m => m.type === 'enabled'));
  settings.suggestedRepliesEnabled = false;
  await active.send(generate);
  assert.equal(active.requests.length, 0);
});

test('FreeLLMAPI replies disclose destination and sample, honor style, and never fall through to OpenRouter',async()=>{
  const settings={replyProvider:'freellmapi',freellmapiApiKey:'local-fixture',
    freellmapiModel:'local/model',replyTone:'Direct',replyLength:'Short',replyExample:'Keep it simple.'};
  const f=fixture({settings});
  await f.send({type:'prepare'});
  assert.deepEqual(f.posted.at(-1),{type:'ready',model:'local/model',provider:'freellmapi',timeoutMs:30000,hasExample:true});
  await f.send({type:'approve',approved:true,model:'local/model',route:sender.url});
  await f.send({...generate,regenerate:'verify'});
  assert.equal(f.requests.length,1);
  const [{url,init}]=f.requests;
  assert.equal(url,'http://127.0.0.1:31415/v1/chat/completions');
  assert.equal(init.headers.Authorization,'Bearer local-fixture');
  assert.equal(init.redirect,'error');
  assert.match(init.body,/Direct.*8 words.*Keep it simple.*fresh alternative for the verify/);
  assert.ok(!JSON.stringify(f.posted).includes('Keep it simple'));
  settings.replyProvider='openrouter';
  await f.send(generate);
  assert.equal(f.requests.length,1);
  f.close();
});

test('disabled site, missing local key or credential-bearing example blocks replies',async()=>{
  for(const settings of [{repliesChatGPT:false},{replyProvider:'freellmapi'},{replyExample:'My key is fixture-key'}]){
    const f=fixture({settings});
    await enable(f); await f.send(generate);
    assert.equal(f.posted[0].type,'unavailable');
    assert.equal(f.requests.length,0);
    f.close();
  }
});

test('reply intents map to continue, senior review and new idea suggestions', async () => {
  const { REPLY_PROMPT, REPLY_INTENTS, REPLY_INTENT_LABELS } = await import('../shared/suggested-replies.js');
  assert.deepEqual(REPLY_INTENTS.map(i => REPLY_INTENT_LABELS[i]), ['Build next', 'Senior review', 'New idea']);
  assert.match(REPLY_PROMPT, /advance: keep building.*if the work looks finished/i);
  assert.match(REPLY_PROMPT, /verify: what a senior engineer/);
  assert.match(REPLY_PROMPT, /alternative: an ingenious improvement/);
});

test('plain continuation stays separate from model directions and follows known language requests', async () => {
  const { continuationText } = await import('../shared/suggested-replies.js');
  assert.equal(continuationText(turns), 'Continue.');
  for (const [language, expected] of [['French','Continue.'],['German','Mach weiter.'],['Spanish','Continúa.']]) {
    assert.equal(continuationText([{role:'user',text:'Reply in '+language},...turns]), expected);
  }
  for (const text of ['Continue.', 'Please continue!', 'Keep going', 'Go on.']) {
    assert.equal(validateSuggestedReplies(JSON.stringify({replies:[{...replies[0], text},...replies.slice(1)]}),turns),null);
  }
});

test('reply directions use the last answer and request a test and a different mechanism', async () => {
  const { REPLY_PROMPT } = await import('../shared/suggested-replies.js');
  assert.match(REPLY_PROMPT,/latest assistant answer/);
  assert.match(REPLY_PROMPT,/concrete test, counterexample or source/);
  assert.match(REPLY_PROMPT,/materially different mechanism/);
  const conversation = [{role:'user',text:'Build a CSV importer.'},{role:'assistant',text:'Validation now flags bad rows.'}];
  const suggestions = [
    {intent:'advance',text:'Add a downloadable report of rejected CSV rows.'},
    {intent:'verify',text:'Test quoted newlines and verify row numbers remain accurate.'},
    {intent:'alternative',text:'Preview column mappings from sample values to reduce input errors.'}
  ];
  assert.deepEqual(validateSuggestedReplies(JSON.stringify({replies:suggestions}),conversation),suggestions);
});

test('replies reject incomplete or refused responses even if the content looks valid', async () => {
  for (const extra of [{finish_reason:'length'}, {finish_reason:'content_filter'}, {error:{message:'provider error'}},
    {message:{content:JSON.stringify({replies}),refusal:'refused'}}]) {
    const choice = {message:{content:JSON.stringify({replies})}, ...extra};
    const f = fixture({response:() => Response.json({choices:[choice]})});
    await enable(f);
    await f.send(generate);
    assert.equal(f.posted.at(-1).code, 'PROVIDER_ERROR');
    assert.equal(f.posted.at(-1).replies, undefined);
    f.close();
  }
});

test('one complete JSON fence is allowed without weakening validation', () => {
  const json = JSON.stringify({replies});
  const wrap = value => '```json\n' + value + '\n```';
  assert.deepEqual(validateSuggestedReplies(wrap(json), turns), replies);
  assert.deepEqual(validateSuggestedReplies(' \n```\r\n' + json + '\r\n``` ', turns), replies);
  for (const raw of ['Here are replies\n' + wrap(json), wrap(json) + '\nExtra',
    wrap(json) + '\n' + wrap(json), wrap(json).slice(0,-1), wrap(json.slice(0,-1)),
    wrap(json.replace('Build the release candidate.', 'Continue.')),
    wrap(json.replace('Prepare a rollback plan.', 'sk-or-v1-' + 'a'.repeat(40)))]) {
    assert.equal(validateSuggestedReplies(raw, turns), null);
  }
});

test('custom reply timeout reports timeout and never implies user cancellation', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let started;
  const ready = new Promise(resolve=>{started=resolve;});
  const f=fixture({settings:{replyTimeout:60},response:(_,init)=>new Promise((resolve,reject)=>{
    init.signal.addEventListener('abort',()=>reject(init.signal.reason));
    started();
  })});
  await enable(f);
  assert.equal(f.posted[0].timeoutMs,60000);
  const pending=f.send(generate);
  await ready;
  t.mock.timers.tick(59000);
  assert.equal(f.requests[0].init.signal.aborted,false);
  t.mock.timers.tick(1000);
  await pending;
  assert.equal(f.posted.at(-1).code,'TIMEOUT');
  f.close();
});
test('connection failures have a distinct retryable reply status',async()=>{
  const f=fixture({response:async()=>{throw Error('network');}});
  await enable(f);
  await f.send(generate);
  assert.equal(f.posted.at(-1).code,'CONNECTION');
  f.close();
});

test('regeneration uses a bounded single-intent request, checks the answer and accepts full legacy batches', async () => {
  const one = [replies[1]];
  const f = fixture({response:async()=>Response.json({choices:[{message:{content:JSON.stringify({replies:one})}}]})});
  await enable(f);
  await f.send({...generate, regenerate:'verify'});
  const body = JSON.parse(f.requests[0].init.body);
  assert.equal(body.max_tokens,144);
  assert.match(body.messages[0].content,/one possible next message/);
  assert.doesNotMatch(body.messages[0].content,/- advance:|- alternative:/);
  assert.deepEqual(f.posted.at(-1).replies,one);
  const raw = JSON.stringify({replies:one});
  assert.equal(validateSuggestedReplies(raw,turns),null);
  assert.equal(validateSuggestedReplies(raw,turns,'advance'),null);
  assert.equal(validateSuggestedReplies(raw,turns,'constructor'),null);
  assert.deepEqual(validateSuggestedReplies(JSON.stringify({replies}),turns,'verify'),replies);
  f.close();
});
