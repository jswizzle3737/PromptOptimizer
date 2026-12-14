// Real Chromium restart with the same isolated unpacked-extension path/profile.
// No production browser, chat data, provider key, or provider request.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const [oldArg,newArg]=process.argv.slice(2);
assert.ok(oldArg&&newArg&&process.env.BROWSER_PATH,'Usage: BROWSER_PATH=... node test_upgrade.mjs OLD.zip NEW.zip');
const oldZip=resolve(oldArg),newZip=resolve(newArg);
// A published baseline is identified by its immutable SHA-256, not its filename.
const publishedBaselines = Object.freeze({
  'd26d57d5698b3c4c7cb0adffbf1407fc21745784bf038d6a41c10eb7d7130159': '1.16.0',
  'cfd88244c752fbf9bd5162431c06f712bcf59036490012a82db68de01dbb126e': '1.7.2',
  '78c3bed31482dc37dd89d709953c34d9f18aff7db311f8a1eeb1fd508f1c2072': '1.8.0'
});
const oldDigest=createHash('sha256').update(await readFile(oldZip)).digest('hex');
assert.ok(Object.hasOwn(publishedBaselines,oldDigest),'Published upgrade baseline checksum not recognized');
const oldVersion=publishedBaselines[oldDigest];
const newVersion=JSON.parse(await readFile(new URL('./manifest.json',import.meta.url),'utf8')).version;
const semver=/^\d+\.\d+\.\d+$/;
assert.ok(semver.test(newVersion),'Candidate manifest version');
const before=oldVersion.split('.').map(Number),after=newVersion.split('.').map(Number);
const firstDifference=after.findIndex((part,i)=>part!==before[i]);
assert.ok(firstDifference!==-1&&after[firstDifference]>before[firstDifference],'Candidate version must be newer than the published baseline');
const tmp=await mkdtemp(join(tmpdir(),'promptoptimizer-upgrade-'));
const extension=join(tmp,'extension'),profile=join(tmp,'profile');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=20000){
  const end=Date.now()+ms;
  while(Date.now()<end){try{const v=await fn();if(v)return v;}catch{}await sleep(200);}
  throw Error('Timed out: '+label);
}
async function unpack(zip,version){
  await rm(extension,{recursive:true,force:true});await mkdir(extension,{recursive:true});
  execFileSync('unzip',['-q',zip,'-d',extension]);
  assert.equal(JSON.parse(await readFile(join(extension,'manifest.json'),'utf8')).version,version);
}
async function cdp(url){
  const ws=new WebSocket(url);
  await new Promise((ok,no)=>{
    const t=setTimeout(()=>{ws.close();no(Error('CDP socket timeout'));},5000);
    ws.addEventListener('open',()=>{clearTimeout(t);ok();},{once:true});
    ws.addEventListener('error',()=>{clearTimeout(t);no(Error('CDP socket error'));},{once:true});
  });
  let next=0;const pending=new Map();
  ws.addEventListener('message',e=>{
    const m=JSON.parse(e.data),p=pending.get(m.id);if(!p)return;
    pending.delete(m.id);clearTimeout(p.t);if(m.error)p.no(Error(m.error.message));else p.ok(m.result);
  });
  ws.addEventListener('close',()=>{
    for(const p of pending.values()){clearTimeout(p.t);p.no(Error('CDP disconnected'));}
    pending.clear();
  });
  return {send(method,params={}){
    return new Promise((ok,no)=>{
      const id=++next,t=setTimeout(()=>{pending.delete(id);no(Error('CDP timeout: '+method));},8000);
      pending.set(id,{ok,no,t});ws.send(JSON.stringify({id,method,params}));
    });
  },close:()=>ws.close()};
}
let child=null, browser=null, page=null, exited=null;
async function stop(){
  page?.close();page=null;
  if(!child)return;
  try{await browser?.send('Browser.close');}catch{}
  browser?.close();browser=null;
  const stopped=await Promise.race([exited.then(()=>true),sleep(8000).then(()=>false)]);
  if(!stopped){child.kill('SIGKILL');await exited;throw Error('Browser did not shut down cleanly');}
  child=null;
}
async function launch(expectedId){
  await mkdir(profile,{recursive:true});
  await rm(join(profile,'DevToolsActivePort'),{force:true});
  child=spawn(process.env.BROWSER_PATH,[
    '--user-data-dir='+profile,'--load-extension='+extension,'--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1','--headless=new','--no-first-run','--no-default-browser-check',
    '--disable-features=OptimizationGuideOnDeviceModel',
    ...(process.env.CI==='true'&&process.platform==='linux'?['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']:[]),
    'about:blank'
  ],{stdio:'ignore'});
  exited=new Promise((ok,no)=>{child.once('exit',ok);child.once('error',no);});
  // Avoid an unhandled rejection before startup polling reports failure.
  exited.catch(()=>{});
  const port=await until(async()=>Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),'debugging port');
  const http=(path,options={})=>fetch('http://127.0.0.1:'+port+path,{...options,signal:AbortSignal.timeout(4000)}).then(r=>{if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json();});
  browser=await cdp((await http('/json/version')).webSocketDebuggerUrl);
  const id=expectedId||await until(async()=>{
    const targets=await http('/json/list');
    return targets.find(t=>t.type==='service_worker'&&/^chrome-extension:\/\/[a-p]{32}\/background\/service-worker\.js$/.test(t.url))?.url.split('/')[2];
  },'extension service worker');
  const tab=await http('/json/new',{method:'PUT'});
  page=await cdp(tab.webSocketDebuggerUrl);
  await page.send('Page.enable');await page.send('Page.navigate',{url:'chrome-extension://'+id+'/popup/popup.html'});
  await until(async()=>{
    const r=await page.send('Runtime.evaluate',{expression:'Boolean(chrome?.runtime?.id && document.readyState==="complete")',returnByValue:true});
    return r.result.value===true;
  },'trusted extension page');
  return id;
}
async function evaluate(fn,arg){
  const r=await page.send('Runtime.evaluate',{expression:'('+fn.toString()+')('+JSON.stringify(arg)+')',awaitPromise:true,returnByValue:true});
  if(r.exceptionDetails)throw Error('Extension fixture evaluation failed: '+r.exceptionDetails.text);
  return r.result.value;
}
const settings={preferredEngine:'offline',openrouterModel:'openrouter/free',openrouterApiKey:'synthetic-upgrade-fixture-only',allowCloudFallback:false,modeId:'coding',quickRepairEnabled:false,includePageContext:false};
const history=[{id:'upgrade-history',original:'Synthetic original',optimized:'Synthetic optimized',engine:'offline',framework:'rtf',timestamp:1700000000000}];
const library=[{id:'upgrade-library',title:'Synthetic saved prompt',prompt:'Synthetic library content',tags:[],createdAt:1700000000000,updatedAt:1700000000000}];
try{
  await unpack(oldZip,oldVersion);
  const id=await launch();
  const old=await evaluate(async fixture=>{
    const storage=await import(chrome.runtime.getURL('shared/storage.js'));
    const fw=await import(chrome.runtime.getURL('shared/frameworks.js'));
    const defaults=await fw.getFrameworks();
    const customized=structuredClone(defaults);
    customized[0].template='My preserved {{prompt}}';
    customized.push({...customized[1],id:'upgrade-custom',name:'Upgrade custom',isDefault:false,template:'My custom {{prompt}}'});
    await storage.saveSettings(fixture.settings);
    await fw.saveFrameworks(customized);
    await chrome.storage.local.set({promptcraft_history:fixture.history,promptcraft_library:fixture.library});
    const saved=await storage.getSettings();
    return {id:chrome.runtime.id,version:chrome.runtime.getManifest().version,
      settingsMatch:Object.entries(fixture.settings).every(([k,v])=>saved[k]===v),defaults,customized};
  },{settings,history,library});
  assert.equal(old.id,id);assert.equal(old.version,oldVersion);assert.ok(old.settingsMatch);
  const originalCount=oldVersion==='1.16.0'?7:5;
  assert.equal(old.defaults.length,originalCount);
  await stop();
  await unpack(newZip,newVersion);
  await launch(id);
  const after=await evaluate(async fixture=>{
    const storage=await import(chrome.runtime.getURL('shared/storage.js'));
    const fw=await import(chrome.runtime.getURL('shared/frameworks.js'));
    const saved=await storage.getSettings();
    const frameworks=await fw.getFrameworks();
    const second=await fw.getFrameworks();
    const data=await chrome.storage.local.get(['promptcraft_history','promptcraft_library','promptcraft_frameworks']);
    return {id:chrome.runtime.id,version:chrome.runtime.getManifest().version,
      settingsMatch:Object.entries(fixture.settings).every(([k,v])=>saved[k]===v),
      frameworks,defaults:fw.DEFAULT_FRAMEWORKS,second,persisted:data.promptcraft_frameworks,
      history:data.promptcraft_history,library:data.promptcraft_library};
  },{settings});
  assert.equal(after.id,id,'Stable unpacked extension identity');
  assert.equal(after.version,newVersion);assert.ok(after.settingsMatch,'Settings and synthetic credential survived');
  assert.equal(after.frameworks.length,8);
  assert.deepEqual(after.frameworks.slice(1,originalCount),after.defaults.slice(1,originalCount),'Untouched built-ins refreshed');
  assert.deepEqual(after.frameworks[0],{...after.defaults[0],template:old.customized[0].template});
  assert.deepEqual(after.frameworks[originalCount],old.customized[originalCount],'Custom framework survived');
  assert.deepEqual(after.frameworks.slice(originalCount+1),after.defaults.slice(originalCount),'New defaults offered once to an existing install');
  assert.deepEqual(after.frameworks,after.second,'Idempotent framework migration');
  assert.deepEqual(after.frameworks,after.persisted,'Migrated frameworks persisted');
  assert.deepEqual(after.history,history);assert.deepEqual(after.library,library);
  console.log(`PASS: actual isolated Chromium v${oldVersion} -> v${newVersion} unpacked restart: stable identity, preferences, synthetic credential, refreshed defaults, edited/custom frameworks, history, library, persisted migration.`);
}finally{
  try{await stop();}finally{await rm(tmp,{recursive:true,force:true});}
}
