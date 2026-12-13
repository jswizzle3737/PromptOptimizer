import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendProviderRequest } from '../shared/optimizer-engine.js';
const chat=(content,finish_reason)=>({choices:[{delta:{content},finish_reason}]});
const gem=(text,finishReason)=>({candidates:[{content:{parts:[{text}]},finishReason}]});
const anth=(stop_reason)=>({type:'message_delta',delta:{stop_reason}});
async function request(engine,events){
 const previous=globalThis.fetch;
 globalThis.fetch=async()=>new Response(events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
 try{return (await sendProviderRequest(engine,{apiKey:'synthetic-key',model:'fixture',rawPrompt:'test'},1000,{onToken(){}})).streamed;}finally{globalThis.fetch=previous;}
}
for(const engine of ['openai','openrouter','freellmapi']){
 test(`${engine}: rejects Gemini MAX_TOKENS as chat completion`,async()=>{await assert.rejects(request(engine,[chat('partial','MAX_TOKENS')]),/usable completion/);});
 test(`${engine}: accepts native length as truncated`,async()=>{const r=await request(engine,[chat('partial','length')]);assert.equal(r.truncated,true);assert.equal(r.text,'partial');});
 test(`${engine}: accepts native stop`,async()=>{const r=await request(engine,[chat('ready','stop')]);assert.equal(r.truncated,false);assert.equal(r.text,'ready');});
}
test('Gemini rejects OpenAI length',async()=>{await assert.rejects(request('gemini',[gem('partial','length')]),/usable completion/);});
test('Gemini MAX_TOKENS preserves truncation',async()=>{const r=await request('gemini',[gem('partial','MAX_TOKENS')]);assert.equal(r.truncated,true);});
test('Gemini STOP completes',async()=>{const r=await request('gemini',[gem('ready','STOP')]);assert.equal(r.text,'ready');assert.equal(r.truncated,false);});
test('Anthropic rejects foreign length before message_stop',async()=>{await assert.rejects(request('anthropic',[{type:'content_block_delta',delta:{text:'partial'}},anth('length'),{type:'message_stop'}]),/usable completion/);});
test('Anthropic max_tokens preserves truncation',async()=>{const r=await request('anthropic',[{type:'content_block_delta',delta:{text:'partial'}},anth('max_tokens'),{type:'message_stop'}]);assert.equal(r.truncated,true);});
test('Anthropic end_turn completes',async()=>{const r=await request('anthropic',[{type:'content_block_delta',delta:{text:'ready'}},anth('end_turn'),{type:'message_stop'}]);assert.equal(r.text,'ready');assert.equal(r.truncated,false);});
