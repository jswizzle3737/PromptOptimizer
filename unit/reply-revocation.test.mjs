import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSuggestedRepliesWorker} from '../background/suggested-replies.js';
import {REPLY_PORT} from '../shared/suggested-replies.js';
const url='https://chatgpt.com/c/test';
function fixture({onReserve=()=>{},onRead=()=>{},example='' }={}) {
 const settings={replyProvider:'openrouter',openrouterModel:'test/model',openrouterApiKey:'fixture-key',replyExample:example};
 const posted=[], requests=[];let listener,disconnect,closed=false,reads=0;
 const worker=createSuggestedRepliesWorker({api:{runtime:{id:'fixture'},tabs:{get:async()=>({active:true,url})},storage:{session:{setAccessLevel:async()=>{},get:async()=>({}),set:async()=>onReserve(settings)}}},requireStorageIsolation:async()=>{},getSettings:async()=>{onRead(settings,++reads);return {...settings}},request:async(u,init)=>{requests.push({u,init});return new Response('',{status:503})}});
 worker.connect({name:REPLY_PORT,sender:{id:'fixture',frameId:0,url,tab:{id:1,url}},onMessage:{addListener:f=>listener=f},onDisconnect:{addListener:f=>disconnect=f},postMessage:m=>posted.push(m),disconnect(){if(!closed){closed=true;disconnect?.()}}});
 return {settings,posted,requests,send:m=>listener(m),close:()=>worker.invalidate()};
}
async function run(f){try{await f.send({type:'prepare'});await f.send({type:'approve',approved:true,route:url,model:'test/model'});await f.send({type:'generate',id:'probe',route:url,turns:[{role:'assistant',text:'The regression checks passed.'}]});assert.equal(f.requests.length,0);assert.equal(f.posted.at(-1).code,'SETTINGS_CHANGED')}finally{f.close()}}
test('revocation during cooldown reservation prevents transmission',()=>run(fixture({onReserve:s=>{s.suggestedRepliesEnabled=false}})));
test('key rotation after approval cannot reuse consent',()=>run(fixture({onRead:(s,n)=>{if(n===2)s.openrouterApiKey='rotated-fixture-key'}})));
test('provider switch during reservation cannot send to previous destination',()=>run(fixture({onReserve:s=>{s.replyProvider='freellmapi';s.freellmapiApiKey='local-key';s.freellmapiModel='local/model'}})));
