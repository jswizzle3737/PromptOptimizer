import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html=read('integrations/picker.html');
const extension='chrome-extension://'+'a'.repeat(32);

test('web picker stays outside the extension, restricted keys receive only the origin',()=>{
  assert.match(html,/name="referrer" content="strict-origin"/);
  const shipped=JSON.parse(read('ship-files.json')).files;
  assert.ok(!shipped.some(p=>p.startsWith('integrations/')));
  for (const path of shipped.filter(p=>p.endsWith('.html'))) {
    assert.doesNotMatch(read(path),/<script[^>]*src=["']https?:/i);
  }
});

test('companion requests only drive.file and returns selected text to the configured extension',async()=>{
  const nonce=crypto.randomUUID(), messages=[], calls=[];
  const button={}, status={};
  let oauth, choose, granted=false, content='Budget notes';
  const scope='https://www.googleapis.com/auth/drive.file';
  const google={accounts:{oauth2:{
    initTokenClient(options) {
      oauth=options;
      return {requestAccessToken:()=>options.callback({access_token:'test-token'})};
    },
    hasGrantedAllScopes:(_,value)=>granted && value===scope
  }},picker:{
    DocsView:class {setMimeTypes(types){assert.match(types,/text\/markdown/);return this;}},
    PickerBuilder:class {
      setAppId(){return this;}
      setDeveloperKey(){return this;}
      setOAuthToken(token){assert.equal(token,'test-token');return this;}
      addView(){return this;}
      setCallback(fn){choose=fn;return this;}
      build(){return {setVisible(){}};}
    }
  }};
  const code=html.match(/<script>([\s\S]*?)<\/script>/i)[1].replace('chrome-extension://REPLACE_WITH_EXTENSION_ID',extension);
  const context={
    document:{querySelector:s=>s==='button'?button:status},
    location:{hash:'#'+nonce,pathname:'/picker.html'}, history:{replaceState(){}},
    google,gapi:{load:(_,fn)=>fn()},TextDecoder,AbortSignal,
    opener:{postMessage:(data,origin)=>messages.push({data,origin})},
    fetch:async (url,options)=>{calls.push({url,options});return new Response(content);}
  };
  context.window=context;
  runInNewContext(code,context);
  assert.equal(oauth.scope,scope);
  assert.equal(oauth.include_granted_scopes,false);
  button.onclick();
  assert.equal(choose,undefined);
  assert.equal(calls.length,0);
  granted=true;
  button.onclick();
  async function pick(mimeType,id='doc_123') {
    choose({action:'picked',docs:[{id,mimeType,name:'File'}]});
    await new Promise(resolve=>setImmediate(resolve));
  }
  await pick('application/pdf');
  await pick('text/plain','../other');
  assert.equal(calls.length,0);
  await pick('application/vnd.google-apps.document');
  assert.equal(calls[0].url,'https://www.googleapis.com/drive/v3/files/doc_123/export?mimeType=text%2Fplain');
  assert.equal(calls[0].options.redirect,'error');
  assert.equal(calls[0].options.credentials,'omit');
  assert.equal(calls[0].options.headers.Authorization,'Bearer test-token');
  assert.deepEqual(structuredClone(messages),[{data:{type:'po-drive-selection',nonce,name:'File',text:content},origin:extension}]);
  content='x'.repeat(100001);
  await pick('text/markdown');
  assert.equal(calls[1].url,'https://www.googleapis.com/drive/v3/files/doc_123?alt=media');
  assert.equal(messages.length,1);
});
