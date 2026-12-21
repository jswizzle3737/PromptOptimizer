/**
 * Automated End-to-End Verification Script for PromptOptimizer Extension
 * Uses Chrome DevTools Protocol (CDP) and native Node 24 WebSocket to test:
 * 1. Extension Manifest & Loading in Chrome
 * 2. Background Service Worker initialization & status
 * 3. Popup UI rendering, framework tabs, and end-to-end prompt optimization
 * 4. Options UI rendering & settings persistence
 */

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function findBrowserExecutable() {
  if (process.env.BROWSER_PATH && fs.existsSync(process.env.BROWSER_PATH)) {
    return process.env.BROWSER_PATH;
  }
  const candidatesByPlatform = {
    linux: [
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/google-chrome'
    ],
    darwin: [
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    ],
    win32: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ]
  };
  for (const p of candidatesByPlatform[process.platform] || []) {
    if (fs.existsSync(p)) return p;
  }
  if (process.platform !== 'win32') {
    for (const cmd of ['chromium', 'chromium-browser', 'google-chrome']) {
      try {
        const resolved = execFileSync('which', [cmd], { encoding: 'utf8' }).trim();
        if (resolved && fs.existsSync(resolved)) return resolved;
      } catch {}
    }
  }
  throw new Error(`No supported browser binary found for "${process.platform}". Set BROWSER_PATH.`);
}

const BROWSER_PATH = findBrowserExecutable();
const EXT_PATH = path.resolve(__dirname);
/* Design count comes from the THEMES list, so adding a design never breaks this test. */
const DESIGN_COUNT = (fs.readFileSync(path.join(__dirname, 'shared/theme-picker.js'), 'utf8').match(/^    id: '/gm) || []).length;
/* Opens the engine picker under `rootExpr` and counts options that are fully
   visible: inside the menu's own clip and inside the viewport. A menu that
   squeezes into a short side shows three options and hides the rest. */
const engineMenuVisibility = (rootExpr, slotSel) => `(async () => {
  const root = ${rootExpr};
  const slot = root.querySelector('${slotSel} .pc-select');
  if (!slot) return { error: 'engine select not mounted' };
  const trigger = slot.querySelector('.pc-select__trigger');
  trigger.scrollIntoView({ block: 'nearest' });
  trigger.click();
  await new Promise(r => setTimeout(r, 350));
  const menu = slot.querySelector('.pc-select__menu');
  const m = menu.getBoundingClientRect();
  const opts = [...slot.querySelectorAll('.pc-select__option')];
  const visible = opts.filter(o => {
    const r = o.getBoundingClientRect();
    return r.top >= m.top - 1 && r.bottom <= m.bottom + 1 && r.top >= -1 && r.bottom <= innerHeight + 1;
  }).map(o => o.dataset.value);
  trigger.click();
  await new Promise(r => setTimeout(r, 200));
  return { total: opts.length, visible };
})()`;
const TEMP_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'promptoptimizer-browser-')));
const TEMP_USER_DATA = path.join(TEMP_ROOT, 'profile');

let debugPort = Number(process.env.PROMPTOPTIMIZER_CDP_PORT || 0);
let fixturePort = Number(process.env.PROMPTOPTIMIZER_FIXTURE_PORT || 31415);
const fixtureUrl = (host, route) => `http://${host}:${fixturePort}${route}`;

/* Chromium's DevTools endpoint does not reliably bind IPv4 on Windows — it
   often lands on [::1] only, which makes a hardcoded 127.0.0.1 fetch fail
   intermittently and look like "the browser failed to launch". Probe every
   loopback form and latch onto whichever answers, then route all later CDP
   HTTP calls through it.

   Every request carries a timeout. Without one, a socket that connects but never
   responds hangs the whole suite indefinitely — the endpoint is reachable
   enough to accept the connection, so no error is raised and the surrounding
   retry loop never gets a turn. */
let cdpBase = null;
const CDP_HOSTS = ['127.0.0.1', '[::1]', 'localhost'];
const CDP_TIMEOUT_MS = 8000;

async function cdpFetch(pathname, options = {}) {
  if (cdpBase) {
    const res = await fetch(cdpBase + pathname, { ...options, signal: AbortSignal.timeout(CDP_TIMEOUT_MS) });
    return res;
  }

  let lastErr;
  for (const host of CDP_HOSTS) {
    try {
      const res = await fetch(`http://${host}:${debugPort}${pathname}`, {
        ...options,
        signal: AbortSignal.timeout(CDP_TIMEOUT_MS)
      });
      cdpBase = `http://${host}:${debugPort}`;
      return res;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`CDP unreachable on port ${debugPort}`);
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Simple CDP helper over native WebSocket
function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let idCounter = 1;
    const pending = new Map();
    const eventListeners = [];

    ws.onopen = () => {
      resolve({
        send: (method, params = {}) => {
          return new Promise((res, rej) => {
            const id = idCounter++;
            pending.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        onEvent: (fn) => eventListeners.push(fn),
        close: () => ws.close()
      });
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(msg.error);
        else resolve(msg.result);
      } else if (msg.method) {
        eventListeners.forEach(fn => fn(msg));
      }
    };

    ws.onerror = (err) => reject(err);
  });
}

/**
 * Copy the shipped extension into a temp directory and add the mock chat/AI host to
 * the manifest permissions. The shipped manifest only lists real AI sites and cloud
 * APIs, and the mock server runs on 127.0.0.1. Nothing else differs from what ships.
 */
function prepareTestExtension() {
  const dest = path.join(TEMP_ROOT, 'extension');
  fs.mkdirSync(dest, { recursive: true });
  // The same list the store package ships (ship-files.json).
  const { files } = JSON.parse(fs.readFileSync(path.join(EXT_PATH, 'ship-files.json'), 'utf8'));
  for (const entry of files) {
    const target = path.join(dest, entry);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(EXT_PATH, entry), target);
  }
  const manifestPath = path.join(dest, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.content_scripts[0].matches.push('http://127.0.0.1/*');
  // Fixture-only resource scope. The packaged manifest remains restricted to chat hosts.
  for (const group of manifest.web_accessible_resources) {
    if (group.resources.includes('shared/suggested-replies-ui.js')) group.matches.push('http://127.0.0.1/*');
  }
  manifest.host_permissions = [...(manifest.host_permissions || []), 'http://127.0.0.1/*', 'http://localhost/*', 'https://mail.google.com/*'];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  // Only the temporary copy points at the test server when a custom port is requested.
  if (fixturePort !== 31415) {
    const storage = path.join(dest, 'shared/storage.js');
    fs.writeFileSync(storage, fs.readFileSync(storage, 'utf8').replace('http://127.0.0.1:31415/v1', fixtureUrl('127.0.0.1', '/v1')));
  }
  return dest;
}

// Exercise the production content script, consent port, service worker and HTTP
// request together. Chrome intercepts each host document before any network I/O.
// Only the loopback fixture receives synthetic conversation text.
// Exercise the packaged extension's own origin, IndexedDB transactions and worker.
// All text here is synthetic. The offline run must bypass normal history.
async function verifyProjectMemory(extensionId) {
  const tab=await (await cdpFetch('/json/new',{method:'PUT'})).json();
  const client=await createCdpClient(tab.webSocketDebuggerUrl);
  try {
    await client.send('Page.navigate',{url:'chrome-extension://'+extensionId+'/options/memory.html'});
    await client.send('Page.bringToFront');
    for (let i=0;i<80;i++) {
      const ready=await client.send('Runtime.evaluate',{expression:"!!document.querySelector('#project option')"});
      if (ready.result.value) break;
      await sleep(100);
    }
    const result=await client.send('Runtime.evaluate',{awaitPromise:true,returnByValue:true,
      expression:'('+ (async()=>{
        const memory=await import(new URL('../shared/memory.js', location.href).href);
        const $=id=>document.getElementById(id);
        const wait=async (check,name)=>{
          for(let i=0;i<80;i++) {
            if(check()) return;
            await new Promise(r=>setTimeout(r,60));
          }
          throw Error('Memory timeout '+name+' '+$('feedback').textContent);
        };
        const ensure=(value,label)=>{if(!value) throw Error(label);};
        const denies=async fn=>{try{await fn();return false;}catch{return true;}};
        const history=async()=>JSON.stringify(await chrome.storage.local.get('promptcraft_history'));
        // Inspect the actual object stores, not the snapshot API that hides expired rows.
        const rawRows=()=>new Promise((resolve,reject)=>{
          const open=indexedDB.open('promptoptimizer-memory',1);
          open.onerror=()=>reject(open.error);
          open.onsuccess=()=>{
            const db=open.result;
            const tx=db.transaction('memories','readonly');
            const req=tx.objectStore('memories').getAll();
            let records;
            req.onsuccess=()=>{records=req.result;};
            tx.oncomplete=()=>{db.close();resolve(records);};
            tx.onabort=()=>{db.close();reject(tx.error);};
          };
        });
        const before=await history();
        await wait(()=>$('match').options[0].textContent.includes('local vectors'),'verified packaged embeddings');
        const one=await memory.newProject('One',{}), two=await memory.newProject('Two',{});
        const entry={type:'Instruction',text:'Check Chromium extension compatibility.',title:'Protocol',private:false};
        const original=await memory.changeProject(one,{entries:[entry,entry,{...entry,text:'Private sentinel',private:true}]},{});
        ensure(original.skipped===1,'missing dedupe');
        const state=await memory.snapshot(one.id);
        ensure(state.rows.length===2,'transaction failed');
        const item=state.rows.find(r=>!r.private), other=state.rows.find(r=>r.private);
        ensure(await denies(()=>memory.selectedRecords(two,[item.id])),'cross-project read');
        ensure(await denies(()=>memory.selectedRecords(state.project,[other.id])),'private read');
        ensure(await denies(()=>memory.changeProject(one,{remove:item.id},{})),'stale edit');
        const policy={days:0,limit:1,blocked:[],auto:[]};
        const capped=await memory.changeProject(two,{policy},{});
        ensure(await denies(()=>memory.changeProject(capped.project,{entries:Array.from({length:12},(_,i)=>({...entry,text:'w'.repeat(95000)+i}))},{})),'quota bypass');
        ensure(!(await memory.snapshot(two.id)).rows.length,'partial writes after quota failure');
        const race=await Promise.allSettled([1,2].map(i=>memory.changeProject(capped.project,{entries:[{...entry,text:'Decision '+i}]},{})));
        ensure(race.filter(r=>r.status==='fulfilled').length===1,'concurrent overwrite');
        window.prompt=()=>'UI test';
        $('create').click();
        await wait(()=>$('project').selectedOptions[0]?.textContent==='UI test','project list');
        $('project').value=one.id;
        $('project').dispatchEvent(new Event('change'));
        await wait(()=>$('results').querySelector('input:not(:disabled)'),'eligible entry');
        $('engine').value='offline';
        $('draft').value='Fix browser integration failures';
        $('draft').dispatchEvent(new Event('input'));
        await wait(()=>$('results').textContent.includes('Concept match'),'retrieval');
        $('results').querySelector('input:not(:disabled)').click();
        ensure($('preview').textContent.includes('Chromium'),'missing preview');
        $('run').click();
        await wait(()=>!$('response').hidden,'private optimization');
        ensure($('output').value.includes('Chromium') && !$('output').value.includes('sentinel'),'incorrect context output');
        ensure(await history()===before,'memory leaked into history');
        $('preview').querySelector('button').click();
        ensure($('response').hidden && !$('output').value,'excluded output remained');
        // Export approval belongs to the original project and dialog session.
        const originalConfirm=window.confirm, originalClick=HTMLAnchorElement.prototype.click;
        const originalCreate=URL.createObjectURL;
        let exported=[], downloads=0;
        window.confirm=()=>true;
        HTMLAnchorElement.prototype.click=function(){if(this.download==='project-memory.json') downloads++;else originalClick.call(this);};
        URL.createObjectURL=function(blob){exported.push(blob);return originalCreate.call(URL,blob);};
        try {
          $('policy').click();
          await $('export').onclick();
          ensure(downloads===1 && exported.length===1,'approved export missing');
          const backup=JSON.parse(await exported[0].text());
          ensure(backup.name==='One' && backup.entries.length===2 && backup.entries.some(r=>r.text==='Private sentinel' && r.private),'approved export lost project identity or private entry');
          const closed=$('export').onclick();
          $('permissions').close();
          await closed;
          ensure(downloads===1 && exported.length===1,'closed dialog allowed stale export');
          $('policy').click();
          const reopened=$('export').onclick();
          $('permissions').close();
          $('policy').click();
          await reopened;
          ensure(downloads===1 && exported.length===1,'reopened dialog allowed stale export');
          const switched=$('export').onclick();
          $('project').value=two.id;
          await $('project').onchange();
          await switched;
          ensure(downloads===1 && exported.length===1,'switched project allowed stale export');
          $('project').value=one.id;
          await $('project').onchange();
          await wait(()=>$('results').querySelector('input:not(:disabled)'),'return to original project');
        } finally {
          window.confirm=originalConfirm;
          HTMLAnchorElement.prototype.click=originalClick;
          URL.createObjectURL=originalCreate;
          if ($('permissions').open) $('permissions').close();
        }
        // A cancelled read must not populate a reopened import dialog.
        $('import').click();
        const read=File.prototype.arrayBuffer;
        let release;
        File.prototype.arrayBuffer=function(){return new Promise(resolve=>{release=resolve;});};
        try {
          const transfer=new DataTransfer();
          transfer.items.add(new File(['stale import marker'],'stale.txt',{type:'text/plain'}));
          $('file').files=transfer.files;
          $('file').dispatchEvent(new Event('change'));
          await wait(()=>!!release,'pending file read');
          $('imports').close();
          $('import').click();
          release(new TextEncoder().encode('stale import marker').buffer);
          await new Promise(r=>setTimeout(r,150));
          ensure($('imports').open && !$('editor').open,'stale import populated reopened dialog');
        } finally {
          File.prototype.arrayBuffer=read;
          if ($('imports').open) $('imports').close();
          if ($('editor').open) $('editor').close();
        }
        // A separate module instance simulates another extension window.
        $('draft').value='deleted project draft marker';
        $('draft').dispatchEvent(new Event('input'));
        const remote=await import(new URL('../shared/memory.js?external-delete', location.href).href);
        const latest=await memory.snapshot(one.id);
        // Use the local fixture gateway only. No real credentials or cloud fallback.
        const settingsKey='promptcraft_settings';
        const prior=(await chrome.storage.local.get(settingsKey))[settingsKey];
        await chrome.storage.local.set({[settingsKey]:{...prior,freellmapiApiKey:'synthetic-memory-fixture',freellmapiModel:'auto',routeModels:false,allowCloudFallback:false,fallback1Engine:'',fallback2Engine:''}});
        try {
          $('engine').value='freellmapi';
          $('engine').dispatchEvent(new Event('input'));
          await wait(()=>$('results').querySelector('input:not(:disabled)'),'consent context');
          $('results').querySelector('input:not(:disabled)').click();
          $('run').click();
          await wait(()=>$('approve').open,'provider approval');
          ensure($('outgoing').textContent.includes('Chromium'),'approval omitted selected memory');
          // Synthetic clicks must not authorize transmission.
          $('send').click();
          ensure($('approve').open,'untrusted click authorized request');
          $('decline').click();
          await wait(()=>$('response').hidden && !$('approve').open && !$('run').disabled,'declined approval');
          ensure(!$('outgoing').textContent && !$('output').value,'declined consent retained private text');
          $('run').click();
          await wait(()=>$('approve').open,'second provider approval');
          $('draft').value='changed draft while approval pending';
          $('draft').dispatchEvent(new Event('input'));
          await wait(()=>$('response').hidden && !$('approve').open && !$('run').disabled,'changed draft cancelled approval');
          ensure(!$('outgoing').textContent && !$('output').value,'changed draft retained obsolete approval');
          $('send').click();
          $('run').click();
          await wait(()=>$('approve').open,'third provider approval');
          ensure($('outgoing').textContent.includes('changed draft while approval pending'),'stale approval preview');
          await remote.changeProject(latest.project,{forget:true},{});
          await wait(()=>$('mode').textContent==='Temporary' && $('project').value==='','external project deletion');
          ensure(!$('approve').open && !$('outgoing').textContent,'deleted project retained approval');
          $('send').click();
          ensure(!$('draft').value && !$('output').value && $('response').hidden,'deleted project left draft or result in temporary mode');
          ensure(await denies(()=>memory.snapshot(one.id)),'delete failed');
          ensure(await denies(()=>memory.selectedRecords(latest.project,[item.id])),'deleted memory selectable');
          ensure(await denies(()=>memory.changeProject(latest.project,{entries:[entry]},{})),'stale write recreated deleted project');
          const persisted=await rawRows();
          ensure(!persisted.some(r=>r.project===one.id),'deleted project records remain in IndexedDB');
          ensure(persisted.some(r=>r.project===two.id),'deletion removed another project’s records');
          ensure(await history()===before,'cancelled private run leaked into history');
        } finally {
          if(prior===undefined) await chrome.storage.local.remove(settingsKey);
          else await chrome.storage.local.set({[settingsKey]:prior});
        }
        const beforeExpiry=await memory.snapshot(two.id);
        const expiring=await memory.changeProject(beforeExpiry.project,{entries:[{...entry,text:'Expiry fixture',expires:Date.now()+600}]},{});
        await new Promise(r=>setTimeout(r,700));
        ensure(!(await memory.snapshot(two.id)).rows.some(r=>r.text==='Expiry fixture'),'expired record visible');
        await memory.purgeExpired();
        const afterExpiry=await memory.snapshot(two.id);
        ensure(afterExpiry.project.count===beforeExpiry.project.count && afterExpiry.project.bytes===beforeExpiry.project.bytes,'expired record not physically removed or quota not reclaimed');
        ensure(afterExpiry.project.revision>expiring.project.revision,'purge did not invalidate revisions');
        const persistedAfterExpiry=await rawRows();
        ensure(!persistedAfterExpiry.some(r=>r.project===two.id && r.text==='Expiry fixture'),'expired record remains in IndexedDB');
        ensure(persistedAfterExpiry.some(r=>r.project===two.id && r.text.startsWith('Decision ')),'purge removed an active record');
        await memory.purgeExpired();
        const repeated=await memory.snapshot(two.id);
        ensure(repeated.project.revision===afterExpiry.project.revision && repeated.project.bytes===afterExpiry.project.bytes,'repeated purge changed counters or revision');
        for (const p of await memory.listProjects()) {
          if (['One','Two','UI test'].includes(p.name)) await memory.changeProject(p,{forget:true},{});
        }
        return 'ok';
      }).toString()+')()'
    });
    if (result.result.value!=='ok') throw Error('Memory checks failed '+result.exceptionDetails?.exception?.description);
    console.log('✓ Memory isolation, quota rollback, concurrent edits, offline context, exclusion and deletion');
  } finally {
    client.close();
    await cdpFetch('/json/close/'+tab.id).catch(()=>{});
  }
}


async function testReplyIntegration({ optionsClient, saveSiteSettings, requests, expected, memoryRequests }) {
  await saveSiteSettings({
    preferredEngine: 'freellmapi', freellmapiApiKey: 'fixture-only', freellmapiModel: 'reply-fixture',
    replyProvider: 'freellmapi', replyExample: '', enableFloatingWidget: false, suggestedRepliesEnabled: true,
    repliesChatGPT: true, repliesGemini: true, repliesClaude: true
  });
  const hosts = [
    ['chatgpt.com', 'main', 'data-message-author-role="user"', 'data-message-author-role="assistant"',
      '<textarea id="prompt-textarea"></textarea>'],
    ['claude.ai', 'main', 'data-testid="user-message"', 'class="font-claude-message"',
      '<div class="ProseMirror" contenteditable="true"><p><br></p></div>'],
    ['gemini.google.com', 'chat-window', '', '',
      '<rich-textarea><div class="ql-editor textarea" contenteditable="true"><p><br></p></div></rich-textarea>']
  ];
  for (const [host, root, user, assistant, composer] of hosts) {
    // Isolate the three cases in a shared test profile. Each request still goes
    // through the production rate limiter, including a deliberate second click.
    await optionsClient.send('Runtime.evaluate', {
      expression: "chrome.storage.session.remove('promptcraft_suggested_replies_next_at')", awaitPromise: true
    });
    const url = 'https://' + host + '/c/promptoptimizer-fixture';
    const userTag = user ? 'div' : 'user-query';
    const answerTag = assistant ? 'div' : 'model-response';
    const html = `<!doctype html><style>
      main,chat-window,user-query,model-response {display:block}
      #composer {position:fixed;left:12%;bottom:56px;width:64%}
      textarea,[contenteditable] {display:block;width:100%;height:60px;border:1px solid gray}
    </style><${root}><${userTag} ${user}>Synthetic release request.</${userTag}>
    <${answerTag} ${assistant}>Synthetic release answer.<span hidden>PRIVATE</span></${answerTag}></${root}>
    <div id="composer">${composer}</div><script>window.enters=0;document.onkeydown=e=>{if(e.key==='Enter')enters++}</script>`;
    const tab = await (await cdpFetch('/json/new', {method:'PUT'})).json();
    const chat = await createCdpClient(tab.webSocketDebuggerUrl);
    const before = requests.length;
    chat.onEvent(({method,params}) => {
      if (method !== 'Fetch.requestPaused') return;
      const {request,requestId} = params;
      const action = request.url === url
        ? chat.send('Fetch.fulfillRequest', {requestId, responseCode:200,
            responseHeaders:[{name:'Content-Type',value:'text/html'}], body:Buffer.from(html).toString('base64')})
        : chat.send('Fetch.failRequest', {requestId, errorReason:'BlockedByClient'});
      action.catch(() => {});
    });
    const evaluate = async expression => {
      const result = await chat.send('Runtime.evaluate', {expression, returnByValue:true});
      if (result.exceptionDetails) throw Error(host + ' fixture evaluation failed: ' + result.exceptionDetails.text);
      return result.result.value;
    };
    const shadow = "document.getElementById('promptcraft-root-host')?.shadowRoot";
    const toggle = '.pc-suggested-replies > button:first-child';
    const waitFor = async (expr, label) => {
      for (let i=0;i<75;i++) {
        const value = await evaluate(expr);
        if (value) return value;
        await sleep(80);
      }
      const status = await evaluate(shadow + "?.querySelector('.pc-sr-status')?.textContent");
      throw Error(host + ' ' + label + ' timed out. Status: ' + status + ', requests: ' + (requests.length-before));
    };
    const click = async selector => {
      const point = await waitFor(`(() => {
        const sh = ${shadow};
        const b = sh?.querySelector(${JSON.stringify(selector)});
        const r = b?.getBoundingClientRect();
        if (!r?.width || !r.height || b.disabled) return false;
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const hit = sh.elementFromPoint?.(x, y);
        if (hit && !b.contains(hit)) return false;
        return { x, y };
      })()`,selector);
      await sleep(50);
      const settled = await evaluate(`(() => {
        const sh = ${shadow};
        const b = sh?.querySelector(${JSON.stringify(selector)});
        const r = b?.getBoundingClientRect();
        if (!r?.width || !r.height || b.disabled) return null;
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`) || point;
      for(const type of ['mousePressed','mouseReleased']) {
        await chat.send('Input.dispatchMouseEvent',{type,...settled,button:'left',clickCount:1});
      }
    };
    try {
      await chat.send('Fetch.enable',{patterns:[{urlPattern:'https://' + host + '/*'}]});
      await chat.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
      await chat.send('Page.navigate',{url});
      await chat.send('Page.bringToFront');
      await waitFor('location.href === ' + JSON.stringify(url) + ' && document.hasFocus()', 'active conversation');
      if (host === 'chatgpt.com') {
        await click('.pc-sr-local:not(.pc-sr-smart-context)');
        await waitFor("document.querySelector('textarea').value === 'Continue.'", 'local continuation');
        await evaluate("(() => {const e=document.querySelector('textarea');e.focus();e.value='/continue';e.dispatchEvent(new Event('input',{bubbles:true}));})()");
        await chat.send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',modifiers:2,windowsVirtualKeyCode:32});
        await chat.send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
        await waitFor("document.querySelector('textarea').value === 'Continue.'", 'local /continue command');
        if (requests.length !== before) throw Error('Local continuation used the provider');
        await evaluate("(() => {const e=document.querySelector('textarea');e.focus();e.value='/reply';e.dispatchEvent(new Event('input',{bubbles:true}));})()");
        await chat.send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',modifiers:2,windowsVirtualKeyCode:32});
        await chat.send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
        await waitFor("document.querySelector('textarea').value === ''", 'local /reply command');
      } else await click(toggle);
      await waitFor(shadow + "?.querySelector('#pc-sr-consent-description')?.textContent.includes('FreeLLMAPI')", 'recipient disclosure');
      if (requests.length !== before) throw Error('Reply request before approval');
      await click('.pc-sr-allow');
      await waitFor(shadow + "?.querySelectorAll('.pc-sr-items [data-direction]').length === 3", 'reply delivery');
      const request = requests[before];
      if (!request?.authorized || JSON.stringify(request.turns) !== JSON.stringify([
        {role:'user',text:'Synthetic release request.'}, {role:'assistant',text:'Synthetic release answer.'}
      ])) throw Error('Incorrect authentication or visible conversation in ' + host);
      if (host === 'chatgpt.com') {
        await click('.pc-sr-view');
        await waitFor(shadow + "?.querySelector('.pc-sr-preview:not([hidden])')?.textContent.includes('Prepare the release checklist.')", 'full reply preview');
        for (const [key,code] of [['ArrowDown',40],['Escape',27]]) {
          for (const type of ['keyDown','keyUp']) await chat.send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code});
          if (key==='ArrowDown') await waitFor(shadow + "?.activeElement?.dataset.direction === 'Senior review'", 'reply keyboard navigation');
        }
        await click('.pc-sr-refresh');
        await waitFor(shadow + "?.querySelector('.pc-sr-status')?.textContent.includes('Cooldown')", 'refresh cooldown');
        await waitFor(shadow + "?.querySelectorAll('.pc-sr-items [data-direction]').length === 3", 'preserved originals');
      }
      const choice = expected[before].text;
      await click('.pc-sr-items [data-direction="' + ['Build next','Senior review','New idea'][before] + '"]');
      await waitFor(`(() => { const e=document.querySelector('textarea,[contenteditable]'); return (e.value ?? e.innerText).trim()===${JSON.stringify(choice)}; })()`, 'manual insertion');
      if (requests.length !== before+1 || await evaluate('window.enters !== 0')) throw Error('Duplicate request or automatic send');
      await saveSiteSettings({suggestedRepliesEnabled:false});
      await evaluate(`(() => {const e=document.querySelector('textarea,[contenteditable]'); if('value' in e)e.value='';else e.textContent=''; e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await waitFor(shadow + "?.querySelector('.pc-suggested-replies')?.hidden && " + shadow + "?.querySelector('.pc-sr-items')?.childElementCount===0", 'disable and clear');
      await saveSiteSettings({suggestedRepliesEnabled:true});
      await waitFor(shadow + "?.querySelector('.pc-suggested-replies:not([hidden]) > [aria-pressed=false]') != null", 'restore without approval');
      // Exercise the actual trusted capture -> private approval -> reply -> insert
      // round trip. Keep these requests separate from the normal reply counter.
      await optionsClient.send('Runtime.evaluate',{awaitPromise:true,expression:`(async()=>{
        await chrome.storage.session.remove('promptcraft_suggested_replies_next_at');
        const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        return chrome.tabs.sendMessage(tab.id,{type:'OPEN_OPTIMIZER_MODAL',payload:{text:''}});
      })()`});
      await waitFor(shadow+"?.querySelector('#pc-memory-chat')?.getBoundingClientRect().width","visible chat capture");
      await sleep(300);
      await click('#pc-memory-chat');
      let target;
      for(let i=0;i<60&&!target;i++){
        const tabs=await (await cdpFetch('/json/list')).json();
        target=tabs.find(t=>t.url.includes('/options/memory.html#'));
        if (!target) await sleep(100);
      }
      if (!target) throw Error(host+' did not open the private review page');
      const review=await createCdpClient(target.webSocketDebuggerUrl);
      try {
        const read=async expression=>{
          const r=await review.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
          if(r.exceptionDetails) throw Error(host+' memory '+r.exceptionDetails.exception?.description);
          return r.result.value;
        };
        const until=async (expr,label)=>{
          for(let i=0;i<60;i++) {
            if(await read(expr))return;
            await sleep(100);
          }
          throw Error(host+' memory '+label+' '+await read("document.querySelector('#notice')?.textContent+' '+document.querySelector('#feedback')?.textContent"));
        };
        const realClick=async id=>{
          await read("document.getElementById('"+id+"').scrollIntoView({block:'center'})");
          await sleep(120);
          const point=await read("(()=>{const r=document.getElementById('"+id+"').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
          for (const type of ['mousePressed','mouseReleased']) await review.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
        };
        await until("document.querySelector('#capture')?.textContent.includes('Synthetic release answer.')",'capture');
        if(await read("document.querySelector('#capture').textContent.includes('PRIVATE')")) throw Error('Captured hidden content');
        await read("window.prompt=()=>'Project '+location.hash; document.querySelector('#create').click()");
        await until("document.getElementById('project').value",'create');
        await read(`(()=>{
          const el=id=>document.getElementById(id);
          el('add').click(); el('name').value='Checklist rule'; el('kind').value='Requirement';
          el('body').value='Verify the offline build.'; el('private').checked=false;
          el('edit').requestSubmit();
        })()`);
        await until("document.querySelector('#results input:not(:disabled)')!==null",'save');
        await read("document.querySelector('#results input').click();document.querySelector('#replies').click()");
        await until("document.querySelector('#approve').open",'consent');
        const preview=await read("Array.from(document.querySelectorAll('#outgoing article'),a=>[a.firstChild.textContent,a.lastChild.textContent])");
        if (preview.at(-1)?.[1]!=='Verify the offline build.' || !preview.at(-1)[0].includes('M1 · Requirement · Checklist rule') ||
            request.turns.some((t,i)=>preview[i]?.[0]!== (t.role==='user'?'You':'Assistant') || preview[i]?.[1]!==t.text))
          throw Error('Consent must show the original chat roles, exact text and the selected memory');
        const count=memoryRequests.length;
        await realClick('send');
        await until("!document.querySelector('#response').hidden",'suggestions');
        const received=memoryRequests[count];
        if (memoryRequests.length!==count+1 || !received?.authorized || received.context?.length!==1 ||
            received.context[0].text!=='Verify the offline build.' || JSON.stringify(received.turns)!==JSON.stringify(request.turns))
          throw Error(host+' incorrect private reply request');
        await read("window.confirm=()=>true");
        await realClick('insert');
        await waitFor("(()=>{const e=document.querySelector('textarea,[contenteditable]');return (e.value??e.innerText).trim()==='Prepare the release checklist.'})()",'memory insertion');
        if(await evaluate('window.enters!==0')) throw Error(host+' memory auto-submitted a message');
        console.log('✓ '+host+' memory capture, selected context, explicit consent and insertion');
      } finally {
        review.close();
        await cdpFetch('/json/close/'+target.id).catch(()=>{});
      }
      console.log('✓ ' + host + ' Replies through extension port and local HTTP, including approval, insertion and toggle');
    } finally {
      chat.close();
      await cdpFetch('/json/close/' + tab.id).catch(() => {});
    }
  }
}

async function runTests() {
  console.log('=== Starting PromptOptimizer Automated Verification ===');
  console.log(`Extension Directory: ${EXT_PATH}`);
  console.log(`Chromium Executable: ${BROWSER_PATH}`);
  console.log(`Temp Profile: ${TEMP_USER_DATA}`);

  fs.mkdirSync(TEMP_USER_DATA, { recursive: true });
  const extUnderTest = prepareTestExtension();

  const browserArgs = [
    `--user-data-dir=${TEMP_USER_DATA}`,
    `--load-extension=${extUnderTest}`,
    `--remote-debugging-port=${debugPort}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--headless=new',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] : []),
    'about:blank'
  ];

  console.log('\n[1/5] Launching Chromium in test mode...');
  const browserProcess = spawn(BROWSER_PATH, browserArgs, {
    stdio: 'ignore',
    windowsHide: true,
    detached: process.platform !== 'win32'
  });

  let browserSocket;
  try {
    // A random debugging port avoids attaching to another browser.
    for (let i = 0; i < 40; i++) {
      try {
        if (!debugPort) {
          const activePort = fs.readFileSync(path.join(TEMP_USER_DATA, 'DevToolsActivePort'), 'utf8');
          debugPort = Number(activePort.split('\n')[0]);
        }
        const res = await cdpFetch('/json/version');
        if (res.ok) {
          const ver = await res.json();
          browserSocket = ver.webSocketDebuggerUrl;
          console.log(`✓ Connected to Chromium CDP: ${ver.Browser} (via ${cdpBase})`);
          break;
        }
      } catch {
        // Port not up yet.
      }
      await sleep(300);
    }
    if (!browserSocket) throw new Error('Failed to connect to the test browser DevTools port.');

    // 2. Discover Targets
    console.log('\n[2/5] Detecting loaded extension targets...');
    let extensionId = null;
    let swTarget = null;

    for (let retry = 0; retry < 20; retry++) {
      const targetsRes = await cdpFetch('/json/list');
      const targets = await targetsRes.json();
      
      for (const t of targets) {
        if (t.type === 'service_worker' && t.url.includes('background/service-worker.js')) {
          swTarget = t;
          const match = t.url.match(/chrome-extension:\/\/([a-z0-9_-]+)/i);
          if (match) {
            extensionId = match[1];
            break;
          }
        }
      }

      if (extensionId) break;
      await sleep(400);
    }

    if (!extensionId) {
      throw new Error('Could not find PromptOptimizer service worker. Check whether the browser allows unpacked extensions or set BROWSER_PATH to Chrome for Testing.');
    }

    console.log(`✓ Service Worker Active!`);
    console.log(`✓ Extension ID: ${extensionId}`);

    let swClient = null;
    if (swTarget?.webSocketDebuggerUrl) {
      swClient = await createCdpClient(swTarget.webSocketDebuggerUrl);
      await swClient.send('Runtime.enable');
      await swClient.send('Console.enable');
      swClient.onEvent((evt) => {
        if (evt.method === 'Runtime.consoleAPICalled') {
          console.log('  [ServiceWorker Console]:', evt.params.type, evt.params.args.map(a => a.value || a.description || JSON.stringify(a)).join(' '));
        } else if (evt.method === 'Runtime.exceptionThrown') {
          console.error('✗ ServiceWorker Exception:', evt.params.exceptionDetails);
        }
      });
    }

    // Test Service Worker direct communication or navigate to popup
    console.log('\n[3/5] Testing Popup UI & Optimization Flow...');
    const popupUrl = `chrome-extension://${extensionId}/popup/popup.html`;
    const popupTabRes = await cdpFetch('/json/new', { method: 'PUT' });
    const popupTab = await popupTabRes.json();

    const popupClient = await createCdpClient(popupTab.webSocketDebuggerUrl);
    const popupLoadErrors = [];
    popupClient.onEvent((evt) => {
      if (evt.method === 'Runtime.exceptionThrown') {
        console.error('✗ Popup Exception:', evt.params.exceptionDetails);
        popupLoadErrors.push(`Exception: ${evt.params.exceptionDetails?.text || JSON.stringify(evt.params.exceptionDetails)}`);
      } else if (evt.method === 'Log.entryAdded' && (evt.params.entry?.level === 'error' || evt.params.entry?.level === 'warning')) {
        popupLoadErrors.push(`Log[${evt.params.entry.level}]: ${evt.params.entry.text}`);
      } else if (evt.method === 'Console.messageAdded') {
        console.log('  [Popup Console]:', evt.params.message.text);
        if (evt.params.message?.level === 'error' || evt.params.message?.level === 'warning') {
          popupLoadErrors.push(`Console[${evt.params.message.level}]: ${evt.params.message.text}`);
        }
      }
    });
    await popupClient.send('Runtime.enable');
    await popupClient.send('Page.enable');
    await popupClient.send('Console.enable');
    await popupClient.send('Log.enable');

    console.log(`Navigating tab to: ${popupUrl}`);
    await popupClient.send('Page.navigate', { url: popupUrl });

    // Wait until document is ready
    for (let r = 0; r < 20; r++) {
      const state = await popupClient.send('Runtime.evaluate', {
        expression: 'window.location.href + " | " + document.readyState'
      });
      console.log('Tab state:', state.result.value);
      if (state.result.value.includes('popup.html') && state.result.value.includes('complete')) break;
      await sleep(250);
    }
    await sleep(400);
    if (popupLoadErrors.length > 0) {
      throw new Error(`Popup emitted console/runtime errors on load: ${JSON.stringify(popupLoadErrors)}`);
    }

    // Evaluate DOM elements in Popup
    const titleCheck = await popupClient.send('Runtime.evaluate', {
      expression: 'document.querySelector(".pc-brand__name")?.textContent'
    });
    console.log(`✓ Popup Header Title: "${titleCheck.result.value}"`);
    // Top of the page: the logo and the yourlegalaid wordmark, at the same size.
    const lockupPopup = await popupClient.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const box = document.querySelector('.pc-lockup');
        const logo = document.querySelector('.pc-lockup__logo');
        const word = document.querySelector('.pc-lockup__word');
        if (!box || !logo || !word) return { error: 'lockup missing' };
        const lr = logo.getBoundingClientRect();
        const wr = word.getBoundingClientRect();
        const ws = getComputedStyle(word);
        return {
          first: document.body.firstElementChild === box || box.getBoundingClientRect().top <= 1,
          loaded: logo.complete && logo.naturalWidth > 0,
          transparent: true,
          logoHeight: Math.round(lr.height),
          wordFontSize: parseFloat(ws.fontSize),
          wordLineHeight: parseFloat(ws.lineHeight),
          wordText: word.textContent.trim(),
          appName: document.querySelector('.pc-brand__name')?.textContent.trim(),
          docTitle: document.title
        };
      })()`
    });
    const lkPopup = lockupPopup.result.value;
    console.log('✓ Popup lockup:', lkPopup);
    if (lkPopup.error) throw new Error('Popup: ' + lkPopup.error);
    if (!lkPopup.first) throw new Error('Popup: the lockup must be at the very top of the page');
    if (!lkPopup.loaded) throw new Error('Popup: the logo image did not load');
    if (lkPopup.wordText !== 'yourlegalaid') throw new Error('Popup: wordmark text is "' + lkPopup.wordText + '"');
    if (lkPopup.logoHeight !== lkPopup.wordFontSize || lkPopup.wordFontSize !== lkPopup.wordLineHeight) {
      throw new Error('Popup: logo and wordmark differ in size: ' + JSON.stringify(lkPopup));
    }
    if (lkPopup.appName !== 'PromptOptimizer') throw new Error('Popup: app name is "' + lkPopup.appName + '"');


    // Design-system assets must be linked and applied
    const tokenCheck = await popupClient.send('Runtime.evaluate', {
      expression: `(() => {
        const cs = getComputedStyle(document.documentElement);
        return {
          theme: document.documentElement.getAttribute('data-theme'),
          accent: cs.getPropertyValue('--accent').trim(),
          surface: cs.getPropertyValue('--bg-surface').trim(),
          sheets: document.styleSheets.length
        };
      })()`,
      returnByValue: true
    });
    console.log('✓ Design tokens resolved:', tokenCheck.result.value);
    if (!tokenCheck.result.value.accent) {
      throw new Error('Design tokens did not load — shared/theme.css is missing from the popup.');
    }

    // A new profile opens directly on the editor.
    const direct = await popupClient.send('Runtime.evaluate', {
      expression: '!!document.querySelector("#main-view:not([hidden])") && !document.querySelector("#onboarding-view, #setup-card:not([hidden])")'
    });
    if (!direct.result.value) throw Error('Editor did not open directly');
    await popupClient.send('Runtime.evaluate', {expression:'document.getElementById("view-advanced").click()'});
    await sleep(300);
    const dismissedCheck = await popupClient.send('Runtime.evaluate', {
      expression: 'document.getElementById("main-view")?.hidden === false'
    });
    console.log('✓ Advanced editor visible:', dismissedCheck.result.value);
    if (dismissedCheck.result.value !== true) {
      throw new Error('Advanced editor hidden.');
    }

    // Verify Default Selected Engine is FreeLLMAPI (custom listbox)
    // The popup builds its controls asynchronously, after settings resolve. Poll
    // for the listbox instead of assuming it exists the moment readyState is
    // "complete" — reading once here is a race that passes or fails on timing.
    let defaultEngine = null;
    for (let r = 0; r < 40; r++) {
      const probe = await popupClient.send('Runtime.evaluate', {
        expression: 'document.getElementById("engine-slot")?.querySelector(".pc-select")?.dataset.value'
      });
      defaultEngine = probe.result.value;
      if (defaultEngine) break;
      await sleep(150);
    }
    console.log(`✓ Default Selected Engine in Popup: "${defaultEngine}"`);
    if (defaultEngine !== 'freellmapi') {
      throw new Error(`Expected default engine to be "freellmapi", got "${defaultEngine}"`);
    }

    // A fresh install must hold no credential of any kind.
    const orKeyCheck = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `
        new Promise(resolve => {
          chrome.storage.local.get('promptcraft_settings', res => {
            const settings = res.promptcraft_settings || {};
            resolve({
              anyKey: ['openrouter', 'gemini', 'openai', 'anthropic', 'freellmapi']
                .some(p => Boolean(settings[p + 'ApiKey'])),
              engine: settings.preferredEngine,
              schemaVersion: settings.schemaVersion,
              fallback1Engine: settings.fallback1Engine,
              fallback2Engine: settings.fallback2Engine,
              allowCloudFallback: settings.allowCloudFallback,
              suggestedRepliesEnabled: settings.suggestedRepliesEnabled
            });
          });
        })
      `,
      returnByValue: true
    });
    console.log('✓ Fresh-install settings verified in chrome.storage:', orKeyCheck.result.value);
    if (orKeyCheck.result.value.anyKey) {
      throw new Error('A fresh install must not ship with any API key.');
    }
    if (
      orKeyCheck.result.value.engine !== 'freellmapi' ||
      orKeyCheck.result.value.schemaVersion !== 6 ||
      orKeyCheck.result.value.fallback1Engine !== '' ||
      orKeyCheck.result.value.fallback2Engine !== '' ||
      orKeyCheck.result.value.allowCloudFallback !== false ||
      orKeyCheck.result.value.suggestedRepliesEnabled !== true
    ) {
      throw new Error(`Unexpected fresh-install settings: ${JSON.stringify(orKeyCheck.result.value)}`);
    }

    const toggled = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        const toggle = document.getElementById('replies-toggle');
        if (!toggle.checked || toggle.disabled) return false;
        for (const enabled of [false, true]) {
          toggle.click();
          for (let n = 0; toggle.disabled && n < 100; n++) await new Promise(r => setTimeout(r, 20));
          const { promptcraft_settings: saved } = await chrome.storage.local.get('promptcraft_settings');
          if (toggle.checked !== enabled || saved.suggestedRepliesEnabled !== enabled) return false;
        }
        return true;
      })()`
    });
    if (!toggled.result.value) throw new Error('Suggested Replies switch did not persist both states');

    // Optimize with the default engine. FreeLLMAPI may or may not exist in this
    // browser; either outcome is valid, but a fallback must be labelled as one.
    console.log('→ Testing optimization with the default FreeLLMAPI engine...');
    console.log('  Typing test prompt: "write a python script to parse csv files"');
    await popupClient.send('Runtime.evaluate', {
      expression: `
        document.getElementById('raw-prompt').value = 'write a python script to parse csv files';
        document.getElementById('raw-prompt').dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('optimize-btn').click();
      `
    });

    // Wait for result to appear
    let optimizedText = '';
    let resultBadge = '';
    let degradedShown = false;
    for (let wait = 0; wait < 30; wait++) {
      await sleep(500);
      const res = await popupClient.send('Runtime.evaluate', {
        expression: `({
          text: document.getElementById("result-text")?.textContent || '',
          badge: document.getElementById("engine-status-badge")?.textContent || '',
          status: document.getElementById("status-message")?.textContent || '',
          degradedShown: !document.getElementById("degraded-notice")?.hidden
        })`,
        returnByValue: true
      });
      if (res.result.value?.text && res.result.value.text.length > 50) {
        optimizedText = res.result.value.text;
        resultBadge = res.result.value.badge;
        degradedShown = res.result.value.degradedShown;
        break;
      }
    }

    if (!optimizedText) {
      throw new Error('Popup optimization test timed out without result text');
    }

    // Principle: a degraded result is never presented as a success.
    if (resultBadge === 'Offline' && !degradedShown) {
      throw new Error('FreeLLMAPI fell back to the offline template without showing the degraded notice.');
    }
    console.log(`✓ Degraded notice consistent with engine badge (badge=${resultBadge}, notice=${degradedShown})`);

    console.log(`✓ Successfully received optimized prompt from PromptOptimizer [Badge: ${resultBadge}]:`);
    console.log('---------------------------------------------------------');
    console.log(optimizedText.split('\n').slice(0, 10).join('\n') + '\n...');
    console.log('---------------------------------------------------------');

    const codeContext = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        const el = id => document.getElementById('repo-' + id);
        const original = document.getElementById('result-text').textContent;
        el('button').click();
        const transfer = new DataTransfer();
        transfer.items.add(new File(['import "./helper"; const token="privateFixture";'], 'entry.js'));
        transfer.items.add(new File(['export default 1'], 'helper.js'));
        transfer.items.add(new File(['do not read'], '.env'));
        el('folder').files = transfer.files;
        el('folder').dispatchEvent(new Event('change'));
        if (el('list').children.length !== 2) return 'filter';
        el('list').querySelector('button').click();
        for (let i = 0; i < 100 && !el('selected').children.length; i++) await new Promise(r => setTimeout(r, 20));
        if (!el('list').textContent.includes('+ Import')) return 'suggestions';
        el('patch').click();
        el('review').click();
        const preview = el('text').textContent;
        if (!preview.startsWith(original.trim()) || !preview.includes('unified diff') ||
            !preview.includes('entry.js') || !preview.includes('[REDACTED]') ||
            preview.includes('privateFixture') || preview.includes('export default 1')) return 'bundle';
        if (document.getElementById('result-text').textContent !== original ||
            JSON.stringify(await chrome.storage.session.get(null)).includes('privateFixture')) return 'isolation';
        el('back').click();
        el('clear').click();
        el('close').click();
        return el('result').hidden && !el('text').textContent ? 'ok' : 'clear';
      })()`
    });
    if (codeContext.result.value !== 'ok') throw Error('Code context check failed: ' + JSON.stringify(codeContext));
    console.log('✓ Reviewed a redacted prompt with selected files and cleared it without changing the rewrite');

    // The output box must show the whole result and run all the way down: no
    // fixed cap, no inner scrollbar, never underneath the status bar.
    console.log('→ Checking the output box runs all the way down in the popup...');
    await popupClient.send('Emulation.setDeviceMetricsOverride', { width: 440, height: 600, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const measure = `(() => {
      const box = document.querySelector('.pc-output__box');
      const bar = document.querySelector('.pc-statusbar');
      const main = document.getElementById('main-view');
      const text = document.getElementById('result-text');
      main.scrollTop = main.scrollHeight;            // read the end of the page
      const b = box.getBoundingClientRect();
      const r = bar.getBoundingClientRect();
      const t = text.getBoundingClientRect();
      return {
        boxHeight: Math.round(b.height),
        textHeight: Math.round(t.height),
        gapToStatusBar: Math.round(r.top - b.bottom),
        boxScrollsInside: box.scrollHeight > box.clientHeight + 1,
        statusBarInView: r.top >= 0 && r.bottom <= innerHeight + 1
      };
    })()`;
    const shortLayout = (await popupClient.send('Runtime.evaluate', { expression: measure, returnByValue: true })).result.value;
    console.log('  short result :', shortLayout);

    await popupClient.send('Runtime.evaluate', {
      expression: `document.getElementById('result-text').textContent = Array.from({ length: 80 }, (_, i) => 'Line ' + (i + 1) + ' of a long optimized prompt that keeps going.').join('\\n')`
    });
    await sleep(200);
    const longLayout = (await popupClient.send('Runtime.evaluate', { expression: measure, returnByValue: true })).result.value;
    console.log('  long result  :', longLayout);

    for (const [name, m] of [['short', shortLayout], ['long', longLayout]]) {
      if (m.gapToStatusBar < 0) throw new Error('Output box runs under the status bar (' + name + '): ' + JSON.stringify(m));
      if (m.boxScrollsInside) throw new Error('Output box has an inner scrollbar instead of showing the result (' + name + '): ' + JSON.stringify(m));
      if (!m.statusBarInView) throw new Error('Status bar (Save / Copy) is out of reach (' + name + '): ' + JSON.stringify(m));
    }
    if (shortLayout.boxHeight < 132) throw new Error('Output box fell below its minimum height: ' + JSON.stringify(shortLayout));
    if (longLayout.boxHeight < longLayout.textHeight) {
      throw new Error('The box is shorter than the text it holds: ' + JSON.stringify(longLayout));
    }
    if (longLayout.boxHeight <= 210) throw new Error('Output box is still capped at its old 210px: ' + JSON.stringify(longLayout));
    console.log('✓ The popup output box shows the whole result, runs all the way down, and Save / Copy stay in reach');

    console.log('→ Checking every engine is visible in the popup engine picker...');
    for (const height of [600]) {   // the popup body is a fixed 600px, Chrome's popup cap
      await popupClient.send('Emulation.setDeviceMetricsOverride', { width: 440, height, deviceScaleFactor: 1, mobile: false });
      await sleep(250);
      const v = (await popupClient.send('Runtime.evaluate', { expression: engineMenuVisibility('document', '#engine-slot'), awaitPromise: true, returnByValue: true })).result.value;
      if (v.error || v.visible.length !== v.total || v.total !== 6 || !v.visible.includes('freellmapi')) {
        throw new Error(`Popup engine picker at ${height}px hides engines or missing freellmapi: ${JSON.stringify(v)}`);
      }
    }
    console.log('✓ Popup engine picker shows all 6 engines including freellmapi');
    await popupClient.send('Emulation.clearDeviceMetricsOverride');

    // Test Framework switching in Popup (Switch to RTF without auto-running, then roving arrows, then Optimize)
    console.log('\n[4/5] Testing Framework switching (no auto-run + roving keyboard + RTF)...');
    const tabSwitchRes = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const tabsEl = document.getElementById('framework-tabs');
        const rtf = tabsEl.querySelector('.pc-segmented__item[data-framework="rtf"]');
        const smart = tabsEl.querySelector('.pc-segmented__item[data-framework="smart-expand"]');
        const beforeText = document.getElementById('result-text').textContent;
        rtf.click();
        await new Promise(r => setTimeout(r, 250));
        const afterClick = {
          rtfSelected: rtf.getAttribute('aria-selected'),
          rtfTabindex: rtf.getAttribute('tabindex'),
          smartSelected: smart.getAttribute('aria-selected'),
          smartTabindex: smart.getAttribute('tabindex'),
          status: document.getElementById('status-message').textContent,
          unchangedResult: document.getElementById('result-text').textContent === beforeText
        };
        rtf.focus();
        tabsEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        await new Promise(r => setTimeout(r, 50));
        const afterRight = {
          focusedFramework: document.activeElement?.dataset?.framework || '',
          tabindex: document.activeElement?.getAttribute?.('tabindex') || ''
        };
        tabsEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        await new Promise(r => setTimeout(r, 50));
        const afterLeft = {
          focusedFramework: document.activeElement?.dataset?.framework || '',
          tabindex: document.activeElement?.getAttribute?.('tabindex') || ''
        };
        document.getElementById('optimize-btn').click();
        return { afterClick, afterRight, afterLeft };
      })()`
    });
    const tsPopup = tabSwitchRes.result.value;
    if (
      tsPopup.afterClick.rtfSelected !== 'true' ||
      tsPopup.afterClick.rtfTabindex !== '0' ||
      tsPopup.afterClick.smartSelected !== 'false' ||
      tsPopup.afterClick.smartTabindex !== '-1' ||
      !/Switched to RTF/.test(tsPopup.afterClick.status) ||
      !tsPopup.afterClick.unchangedResult
    ) {
      throw new Error(`Popup tab switch behavior incorrect: ${JSON.stringify(tsPopup)}`);
    }
    if (tsPopup.afterRight.focusedFramework === 'rtf' || tsPopup.afterRight.tabindex !== '0' || tsPopup.afterLeft.focusedFramework !== 'rtf') {
      throw new Error(`Popup roving tabindex arrow navigation failed: ${JSON.stringify(tsPopup)}`);
    }
    console.log('✓ Popup framework tab switch updates selection/roving tabindex and hints without auto-running');

    for (let wait = 0; wait < 40; wait++) {
      await sleep(250);
      const st = await popupClient.send('Runtime.evaluate', {
        expression: 'document.getElementById("status-message")?.textContent'
      });
      if (st.result.value && !/Optimizing/.test(st.result.value)) break;
    }

    const rtfResult = await popupClient.send('Runtime.evaluate', {
      expression: 'document.getElementById("result-text")?.textContent'
    });
    const rtfText = rtfResult.result.value || '';
    if (/### Role[\s\S]*### Task[\s\S]*### Format/i.test(rtfText)) {
      console.log('✓ RTF Framework correctly formatted output with ROLE, TASK, and FORMAT sections');
    } else {
      console.warn('⚠️ RTF text did not contain standard headings:', rtfText);
    }

    // Inline output editing + Undo in Popup
    console.log('→ Testing Popup inline output editing and Undo...');
    const editUndoRes = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const resEl = document.getElementById('result-text');
        const orig = resEl.textContent;
        const customFormExists = Boolean(document.querySelector('.pc-assist__custom .pc-assist__custom-input'));
        const contentEditableAttr = resEl.getAttribute('contenteditable');
        resEl.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'x' }));
        resEl.textContent = 'Short manual edit without sections';
        resEl.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 150));
        const editedStatus = document.getElementById('status-message').textContent;
        const editedQuality = document.getElementById('quality-chip').textContent;
        const undoBtn = document.querySelector('[data-act="undo"]');
        const undoVisible = Boolean(undoBtn) && !undoBtn.hidden;
        undoBtn?.click();
        await new Promise(r => setTimeout(r, 150));
        return {
          customFormExists,
          contentEditableAttr,
          editedStatus,
          editedQuality,
          undoVisible,
          revertedMatchesOriginal: resEl.textContent === orig,
          revertedStatus: document.getElementById('status-message').textContent
        };
      })()`
    });
    const eu = editUndoRes.result.value;
    if (
      !eu.customFormExists ||
      eu.contentEditableAttr !== 'plaintext-only' ||
      eu.editedStatus !== 'Edited' ||
      !eu.undoVisible ||
      !eu.revertedMatchesOriginal ||
      eu.revertedStatus !== 'Reverted change'
    ) {
      throw new Error(`Popup inline edit / Undo failed: ${JSON.stringify(eu)}`);
    }
    console.log('✓ Popup inline output editing updates status/quality and Undo reverts cleanly');


    // Save the result on screen to the library, with a name and labels.
    console.log('→ Testing Save to library from the Popup...');
    const popupSave = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        document.getElementById('save-btn').click();
        await wait(300);
        const title = document.getElementById('popup-save-title');
        const form = document.querySelector('#save-slot form');
        if (!title || !form || form.hidden) return { error: 'save sheet did not open' };
        const suggested = title.value;
        title.value = 'CSV parser script';
        document.getElementById('popup-save-labels').value = 'code, python';
        form.requestSubmit();
        await wait(500);
        const stored = await new Promise(r =>
          chrome.storage.local.get('promptcraft_library', x => r(x.promptcraft_library || [])));
        const first = stored[0];
        return {
          suggested,
          count: stored.length,
          title: first?.title,
          labels: first?.labels,
          original: first?.original,
          textLength: first?.text.length,
          sheetClosed: form.hidden
        };
      })()`
    });
    const ps = popupSave.result.value;
    console.log('✓ Popup save result:', ps);
    if (ps.error) throw new Error('Popup Save: ' + ps.error);
    if (!ps.suggested) throw new Error('The save sheet should suggest a name from the prompt.');
    if (ps.count !== 1 || ps.title !== 'CSV parser script') throw new Error('Popup save did not store the prompt: ' + JSON.stringify(ps));
    if (JSON.stringify(ps.labels) !== JSON.stringify(['code', 'python'])) throw new Error('Labels were not stored: ' + JSON.stringify(ps.labels));
    if (ps.original !== 'write a python script to parse csv files') throw new Error('The original draft was not recorded: ' + ps.original);
    if (!(ps.textLength > 50) || !ps.sheetClosed) throw new Error('Saved text or sheet state wrong: ' + JSON.stringify(ps));

    /* New popup features: engine setup card, Ask me first, refine availability,
       the credential warning, and fill-in library templates. */
    console.log('→ Checking setup card, Ask me first, secret warning and library templates in the popup...');
    await popupClient.send('Emulation.setDeviceMetricsOverride', { width: 440, height: 600, deviceScaleFactor: 1, mobile: false });
    const assistRes = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(100); } return null; };
        const $ = id => document.getElementById(id);
        const out = {};

        // 1. No FreeLLMAPI in this browser and no key: the setup card says so.
        const engines = $('engine-slot');
        async function saveSettings(patch) {
          const response = await chrome.runtime.sendMessage({ type: 'WRITE_USER_DATA', operation: 'saveSettings', payload: patch });
          if (!response?.success) throw Error('Could not save setup fixture settings');
        }
        async function selectEngine(id) {
          const menu = engines.querySelector('.pc-select');
          if (menu.dataset.value !== id) {
            menu.querySelector('.pc-select__trigger').click();
            const option = menu.querySelector('.pc-select__option[data-value="'+id+'"]');
            if (!option) throw Error('Missing engine option: ' + id);
            option.click();
          }
          if (!(await until(() => menu.dataset.value === id &&
              (id === 'offline' ? $('setup-card').hidden :
                !$('setup-card').hidden &&
                $('setup-provider-slot').querySelector('.pc-select').dataset.value === id)))) {
            throw Error('Setup did not follow engine ' + id);
          }
        }
        await saveSettings({ setupDismissed: false, freellmapiApiKey: '', openaiApiKey: '' });
        await selectEngine('offline');
        await selectEngine('freellmapi');
        out.setupVisible = !(await until(() => !$('setup-card').hidden) === null);
        out.setupText = $('setup-text').textContent.slice(0, 60);
        const picker = $('setup-provider-slot');
        for (const provider of ['openai','freellmapi']) {
          $('setup-key').value = 'synthetic-test-only';
          picker.querySelector('.pc-select__trigger').click();
          await wait(180);
          picker.querySelector('.pc-select__option[data-value="'+provider+'"]').click();
          await wait(180);
          if ($('setup-key').value) throw Error('Provider switch retained the previous key');
        }
        out.keyCleared = true;

        // An unrelated provider's key must never suppress setup for the active engine.
        const savedSetup = (await chrome.storage.local.get('promptcraft_settings')).promptcraft_settings;
        try {
          await saveSettings({ geminiApiKey: 'fixture-only' });
          for (const id of ['offline', 'openai', 'freellmapi']) await selectEngine(id);
        } finally {
          await saveSettings({ geminiApiKey: savedSetup?.geminiApiKey || '' });
        }

        // 2. Offline fallback results offer no refinements.
        out.refineHiddenOnFallback = document.querySelector('.pc-assist')?.hidden !== false
          || document.querySelector('.pc-assist__refine')?.hidden === true;

        // 3. Ask me first: questions, answer one, the draft gains the details.
        $('raw-prompt').value = 'Plan a trip';
        $('ask-first-btn').click();
        const sheet = await until(() => !document.querySelector('.pc-clarify').hidden && document.querySelector('.pc-clarify'));
        out.questions = sheet ? [...sheet.querySelectorAll('.pc-clarify__q')].map(q => q.textContent) : [];
        out.clarifyNote = sheet?.querySelector('.pc-clarify__note')?.textContent || '';
        if (sheet) {
          sheet.querySelector('input').value = 'Lisbon, Portugal';
          sheet.querySelector('button[type="submit"]').click();
        }
        await until(() => $('status-message').textContent !== 'Optimizing…' && $('raw-prompt').value.includes('Details:'), 8000);
        await until(() => !$('result-text').hidden, 8000);
        out.draftAfterAnswers = $('raw-prompt').value;

        // 4. A credential in the draft is held back when it could leave the device.
        await chrome.runtime.sendMessage({ type: 'WRITE_USER_DATA', operation: 'saveSettings', payload: { openaiApiKey: 'fixture-only' } });
        const engineSlot = document.querySelector('#engine-slot .pc-select');
        engineSlot.querySelector('.pc-select__trigger').click();
        await wait(200);
        engineSlot.querySelector('.pc-select__option[data-value="openai"]').click();
        await wait(300);
        $('raw-prompt').value = 'why does this fail: AKIAIOSFODNN7EXAMPLE';
        const before = $('result-text').textContent;
        $('optimize-btn').click();
        const notice = await until(() => { const n = document.querySelector('.pc-secret-notice'); return n && !n.hidden && n; }, 3000);
        out.secretShown = Boolean(notice);
        out.secretText = notice?.querySelector('.pc-callout__text')?.textContent || '';
        await wait(400);
        notice?.querySelector('[data-act="send"]')?.click();
        await wait(200);
        out.secretBlockedRun = $('result-text').textContent === before && !notice?.hidden && $('status-message').textContent === 'Waiting for your approval';
        notice?.querySelector('[data-act="cancel"]')?.click();
        await until(() => $('status-message').textContent === 'Cancelled');
        await chrome.runtime.sendMessage({ type: 'WRITE_USER_DATA', operation: 'saveSettings', payload: { openaiApiKey: '' } });
        engineSlot.querySelector('.pc-select__trigger').click();
        await wait(200);
        engineSlot.querySelector('.pc-select__option[data-value="freellmapi"]').click();
        await wait(300);

        // 5. A saved template asks for its blank, then fills it in.
        const lib = await import(new URL('../shared/library.js', location.href).href);
        const tpl = await lib.saveToLibrary({ title: 'Status email', text: 'Write a status email to {{audience}} about the launch.', labels: ['email'] });
        $('library-toggle-btn').click();
        const item = await until(() => [...document.querySelectorAll('.pc-libpick__item')].find(b => b.textContent.includes('Status email')));
        out.blankBadge = item?.querySelector('.pc-badge')?.textContent || '';
        item?.click();
        await wait(200);
        const field = document.querySelector('.pc-libpick__fields input');
        out.fillLabel = document.querySelector('.pc-libpick__fields label')?.textContent || '';
        if (field) field.value = 'the board';
        document.querySelector('.pc-libpick__fill button[type="submit"]')?.click();
        await wait(300);
        out.templateResult = $('result-text').textContent;
        out.pickerClosed = document.querySelector('.pc-libpick').hidden;
        await lib.deleteLibraryEntry(tpl.id); // later tests expect only their own entries
        return out;
      })()`
    });
    if (assistRes.exceptionDetails) {
      throw new Error('Popup setup checks: ' + (assistRes.exceptionDetails.exception?.description || assistRes.exceptionDetails.text));
    }
    const assist = assistRes.result.value;
    console.log('  assist:', JSON.stringify(assist));
    if (!assist.setupVisible) throw new Error('Setup card should show when FreeLLMAPI is missing and no key is saved: ' + JSON.stringify(assist));
    if (!assist.keyCleared) throw Error('Provider isolation check failed');
    if (!assist.refineHiddenOnFallback) throw new Error('Refine actions must not be offered on an offline fallback');
    if (!/where.*dates.*budget/i.test(assist.questions.join(' '))) throw new Error('Ask me first should identify missing trip details: ' + JSON.stringify(assist.questions));
    if (!/Details:\n- .*Lisbon, Portugal/.test(assist.draftAfterAnswers)) {
      throw new Error('Answers were not folded into the draft: ' + JSON.stringify(assist.draftAfterAnswers));
    }
    if (!assist.secretShown || !/AWS access key/.test(assist.secretText) || !assist.secretBlockedRun) {
      throw new Error('A credential in the draft must be held back with a warning: ' + JSON.stringify(assist));
    }
    if (assist.blankBadge !== '1 blank' || assist.fillLabel !== 'audience' ||
        assist.templateResult !== 'Write a status email to the board about the launch.' || !assist.pickerClosed) {
      throw new Error('Library template fill failed: ' + JSON.stringify(assist));
    }
    console.log('✓ Popup: setup card, Ask me first, secret warning and library templates all behave');

    // Design picker in the Popup: the app bar carries a compact swatch trigger
    // that opens a named list of every design. Walk every one and check that
    // each renders its own tokens, not just that data-theme changed.
    console.log('→ Testing the ten-design picker in Popup...');
    const themeTestRes = await popupClient.send('Runtime.evaluate', {
      expression: `
        (async () => {
          const slot = document.querySelector('#theme-toggle-slot .pc-select');
          if (!slot) return { error: 'Design picker not mounted' };
          const trigger = slot.querySelector('.pc-select__trigger');
          const ids = [...slot.querySelectorAll('.pc-select__option')].map(o => o.dataset.value);
          const seen = [];
          for (const id of ids) {
            trigger.click();
            await new Promise(r => setTimeout(r, 60));
            slot.querySelector('.pc-select__option[data-value="' + id + '"]').click();
            await new Promise(r => setTimeout(r, 120));
            const cs = getComputedStyle(document.documentElement);
            seen.push({
              id,
              dataTheme: document.documentElement.getAttribute('data-theme'),
              accent: cs.getPropertyValue('--accent').trim(),
              canvas: cs.getPropertyValue('--bg-canvas').trim(),
              font: cs.getPropertyValue('--font-sans').trim(),
              radius: cs.getPropertyValue('--radius-md').trim(),
              bodyBg: getComputedStyle(document.body).backgroundColor,
              label: trigger.getAttribute('aria-label')
            });
          }
          return { ids, seen };
        })()
      `,
      awaitPromise: true,
      returnByValue: true
    });
    const themeRes = themeTestRes.result.value;
    if (themeRes.error) throw new Error(`Design picker missing: ${JSON.stringify(themeRes)}`);
    console.log('✓ Popup design picker offered:', themeRes.ids.join(', '));
    if (themeRes.ids.length < DESIGN_COUNT) {
      throw new Error(`Expected the full design set in the picker, found ${themeRes.ids.length}`);
    }
    for (const row of themeRes.seen) {
      if (row.dataTheme !== row.id) throw new Error(`Picking "${row.id}" set data-theme="${row.dataTheme}"`);
      if (!row.accent || !row.canvas) throw new Error(`Design "${row.id}" did not resolve its tokens: ${JSON.stringify(row)}`);
      if (!row.label.includes(':')) throw new Error(`Compact trigger lost its accessible name: ${row.label}`);
    }
    const accents = new Set(themeRes.seen.map(r => r.accent));
    if (accents.size !== themeRes.ids.length) {
      throw new Error(`Designs are not visually distinct, accents: ${[...accents].join(', ')}`);
    }
    const terminal = themeRes.seen.find(r => r.id === 'terminal');
    const manuscript = themeRes.seen.find(r => r.id === 'manuscript');
    if (!/mono/i.test(terminal.font)) throw new Error(`Terminal should use a monospace face, got: ${terminal.font}`);
    if (!/serif|Georgia|Palatino/i.test(manuscript.font)) throw new Error(`Manuscript should use a serif face, got: ${manuscript.font}`);
    if (terminal.radius === themeRes.seen.find(r => r.id === 'sand').radius) {
      throw new Error('Terminal and Sand share a corner radius; designs must differ in shape.');
    }
    console.log(`✓ All ${DESIGN_COUNT} designs render distinct tokens; sample:`, {
      terminal: { font: terminal.font.slice(0, 28), radius: terminal.radius },
      manuscript: { font: manuscript.font.slice(0, 28), radius: manuscript.radius }
    });

    // The last pick must have persisted, since every surface follows storage.
    const persisted = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `new Promise(r => chrome.storage.local.get('promptcraft_settings', x => r(x.promptcraft_settings.theme)))`
    });
    if (persisted.result.value !== themeRes.ids[themeRes.ids.length - 1]) {
      throw new Error(`Design choice was not persisted: ${persisted.result.value}`);
    }
    console.log(`✓ Design choice persisted: "${persisted.result.value}"`);

    // Leave the suite on the default so later steps start from a known state.
    await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `(async () => {
        const slot = document.querySelector('#theme-toggle-slot .pc-select');
        slot.querySelector('.pc-select__trigger').click();
        await new Promise(r => setTimeout(r, 60));
        slot.querySelector('.pc-select__option[data-value="dark"]').click();
        await new Promise(r => setTimeout(r, 150));
      })()`
    });

    // Clear draft & reset workspace
    const clearCheck = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const clearBtn = document.getElementById('clear-draft-btn');
        const visibleBefore = !clearBtn.hidden;
        clearBtn.click();
        await new Promise(r => setTimeout(r, 150));
        const sess = await chrome.storage.session?.get?.(null);
        return {
          visibleBefore,
          visibleAfter: !clearBtn.hidden,
          rawAfter: document.getElementById('raw-prompt').value,
          charCount: document.getElementById('char-counter').textContent,
          resultHidden: document.getElementById('result-text').hidden,
          placeholderHidden: document.getElementById('result-placeholder').hidden,
          sessionCleared: !sess || !Object.keys(sess).some(key => key.startsWith('promptcraft_popup_session.'))
        };
      })()`
    });
    const cc = clearCheck.result.value;
    if (!cc.visibleBefore || cc.visibleAfter || cc.rawAfter !== '' || cc.charCount !== '0' || !cc.resultHidden || cc.placeholderHidden || !cc.sessionCleared) {
      throw new Error(`Popup clear draft failed: ${JSON.stringify(cc)}`);
    }
    console.log('✓ Popup Clear draft resets input, result, undo, and session state');

    const popupAdvanced = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true, expression: `(async () => {
        const root = document.querySelector('.pc-advanced');
        if (!root) return false;
        root.open = true;
        const fields = [...root.querySelectorAll('[data-optimization-field]')];
        if (fields.length !== 3) return false;
        const mode = root.querySelector('[data-optimization-field="modeId"]');
        mode.value = 'coding';
        mode.dispatchEvent(new Event('change', { bubbles: true }));
        for (let i = 0; i < 30; i++) {
          const { promptcraft_settings: s } = await chrome.storage.local.get('promptcraft_settings');
          if (s.modeId === 'coding') break;
          await new Promise(r => setTimeout(r, 50));
        }
        const { promptcraft_settings: saved } = await chrome.storage.local.get('promptcraft_settings');
        mode.value = 'general';
        mode.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 300));
        root.open = false;
        return saved.modeId === 'coding';
      })()`
    });
    if (!popupAdvanced.result.value) throw new Error('Popup optimization controls failed to persist.');
    console.log('✓ Popup optimization controls persisted');
    const restoredProvider = await popupClient.send('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        const { promptcraft_history: previous = [] } = await chrome.storage.local.get('promptcraft_history');
        const selected = document.querySelector('#engine-slot .pc-select').dataset.value;
        const other = selected === 'openai' ? 'anthropic' : 'openai';
        try {
          await chrome.storage.local.set({ promptcraft_history: [{ id: 'fixture-restore', engine: other, original: 'Synthetic history input', optimized: 'Synthetic restored output', framework: 'rtf', timestamp: Date.now() }] });
          document.getElementById('history-toggle-btn').click();
          for (let i = 0; i < 40 && !document.querySelector('.pc-history__item'); i++) await new Promise(r => setTimeout(r, 50));
          const row = [...document.querySelectorAll('.pc-history__item')].find(el => el.textContent.includes('Synthetic history input'));
          if (!row) return false;
          row.click();
          const compare = document.querySelector('.pc-result-tabs__item[data-tab="compare"]');
          if (!compare) return false;
          compare.click();
          const pane = document.querySelector('.pc-result-tab[data-tab="compare"]');
          const box = document.querySelector('.pc-output__box');
          const correct = !pane.hidden && box.hidden &&
            pane.querySelector('.pc-diff__line--del')?.textContent === 'Synthetic history input' &&
            pane.querySelector('.pc-diff__line--add')?.textContent === 'Synthetic restored output';
          document.querySelector('.pc-result-tabs__item[data-tab="optimized"]').click();
          return correct && pane.hidden && !box.hidden &&
            document.querySelector('#engine-slot .pc-select').dataset.value === selected &&
            document.getElementById('result-text').textContent === 'Synthetic restored output';
        } finally {
          await chrome.storage.local.set({ promptcraft_history: previous });
          document.getElementById('clear-draft-btn').click();
          await new Promise(r => setTimeout(r, 200));
        }
      })()`
    });
    if (!restoredProvider.result.value) throw new Error('Restoring history silently changed provider or failed to restore content.');
    console.log('✓ History restoration retains the selected provider and Compare shows the original and result');
    popupClient.close();

    await verifyProjectMemory(extensionId);

    // 5. Test Options Page
    console.log('\n[5/5] Testing Options Page & Settings Storage...');
    const optionsUrl = `chrome-extension://${extensionId}/options/options.html`;
    const optionsTabRes = await cdpFetch('/json/new', { method: 'PUT' });
    const optionsTab = await optionsTabRes.json();

    const optionsClient = await createCdpClient(optionsTab.webSocketDebuggerUrl);
    const optionsLoadErrors = [];
    const optionsHardErrors = [];
    optionsClient.onEvent((evt) => {
      if (evt.method === 'Runtime.exceptionThrown') {
        const msg = `Exception: ${evt.params.exceptionDetails?.text || JSON.stringify(evt.params.exceptionDetails)}`;
        optionsLoadErrors.push(msg);
        optionsHardErrors.push(msg);
      } else if (evt.method === 'Log.entryAdded') {
        const lvl = evt.params.entry?.level;
        const msg = `Log[${lvl}]: ${evt.params.entry?.text}`;
        if (lvl === 'error' || lvl === 'warning') optionsLoadErrors.push(msg);
        if (lvl === 'error') optionsHardErrors.push(msg);
      } else if (evt.method === 'Console.messageAdded') {
        const lvl = evt.params.message?.level;
        const msg = `Console[${lvl}]: ${evt.params.message?.text}`;
        if (lvl === 'error' || lvl === 'warning') optionsLoadErrors.push(msg);
        if (lvl === 'error') optionsHardErrors.push(msg);
      }
    });
    await optionsClient.send('Runtime.enable');
    await optionsClient.send('Page.enable');
    await optionsClient.send('Console.enable');
    await optionsClient.send('Log.enable');
    await optionsClient.send('Page.navigate', { url: optionsUrl });

    for (let r = 0; r < 20; r++) {
      const state = await optionsClient.send('Runtime.evaluate', {
        expression: 'window.location.href + " | " + document.readyState'
      });
      if (state.result.value.includes('options.html') && state.result.value.includes('complete')) break;
      await sleep(250);
    }
    await sleep(400);
    if (optionsLoadErrors.length > 0) {
      throw new Error(`Options emitted console/runtime errors on load: ${JSON.stringify(optionsLoadErrors)}`);
    }

    const optTitle = await optionsClient.send('Runtime.evaluate', {
      expression: 'document.querySelector(".pc-brand__name")?.textContent'
    });
    console.log(`✓ Options Page Loaded: "${optTitle.result.value}"`);


    // Top of the page: the logo and the yourlegalaid wordmark, at the same size.
    const lockupOptions = await optionsClient.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const box = document.querySelector('.pc-lockup');
        const logo = document.querySelector('.pc-lockup__logo');
        const word = document.querySelector('.pc-lockup__word');
        if (!box || !logo || !word) return { error: 'lockup missing' };
        const lr = logo.getBoundingClientRect();
        const wr = word.getBoundingClientRect();
        const ws = getComputedStyle(word);
        return {
          first: document.body.firstElementChild === box || box.getBoundingClientRect().top <= 1,
          loaded: logo.complete && logo.naturalWidth > 0,
          transparent: true,
          logoHeight: Math.round(lr.height),
          wordFontSize: parseFloat(ws.fontSize),
          wordLineHeight: parseFloat(ws.lineHeight),
          wordText: word.textContent.trim(),
          appName: document.querySelector('.pc-brand__name')?.textContent.trim(),
          docTitle: document.title
        };
      })()`
    });
    const lkOptions = lockupOptions.result.value;
    console.log('✓ Options lockup:', lkOptions);
    if (lkOptions.error) throw new Error('Options: ' + lkOptions.error);
    if (!lkOptions.first) throw new Error('Options: the lockup must be at the very top of the page');
    if (!lkOptions.loaded) throw new Error('Options: the logo image did not load');
    if (lkOptions.wordText !== 'yourlegalaid') throw new Error('Options: wordmark text is "' + lkOptions.wordText + '"');
    if (lkOptions.logoHeight !== lkOptions.wordFontSize || lkOptions.wordFontSize !== lkOptions.wordLineHeight) {
      throw new Error('Options: logo and wordmark differ in size: ' + JSON.stringify(lkOptions));
    }
    if (lkOptions.appName !== 'PromptOptimizer') throw new Error('Options: app name is "' + lkOptions.appName + '"');

    // Console shell: nav, sections, theme picker, FreeLLMAPI check button & zero page errors
    const shellCheck = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `(async () => {
        return {
          sections: document.querySelectorAll('.pc-section').length,
          cloudSync: Boolean(document.querySelector("#sec-cloud-sync.pc-section")),
          navItems: document.querySelectorAll('.pc-nav__item[href^="#"]').length,
          allLinked: Array.from(document.querySelectorAll('.pc-section')).every(section =>
            document.querySelector('.pc-nav__item[href="#' + section.id + '"]')),
          designs: document.querySelectorAll('#theme-gallery button').length,
          activeDesigns: document.querySelectorAll('#theme-gallery [aria-pressed="true"]').length,
          themePicker: Boolean(document.querySelector('#theme-picker-slot .pc-select')),
          engineSelect: Boolean(document.querySelector('#preferred-engine-slot .pc-select')),
          frameworkCards: document.querySelectorAll('.pc-framework').length,
          localGatewaySection: Boolean(document.getElementById('freellmapi-base-url') && document.getElementById('freellmapi-api-key') && document.getElementById('freellmapi-model')),
          openrouterFilter: Boolean(document.getElementById('openrouter-all-models-toggle') && document.getElementById('openrouter-model-filter')),
          fallbackRows: Boolean(document.getElementById('fallback-1-row') && document.getElementById('fallback-2-row')),
          historyNav: Boolean(document.getElementById('history-nav-link')),
        };
      })()`,
      returnByValue: true
    });
    console.log('✓ Options console structure:', shellCheck.result.value);
    if (optionsHardErrors.length > 0) {
      throw new Error(`Options emitted uncaught errors: ${JSON.stringify(optionsHardErrors)}`);
    }
    if (
      shellCheck.result.value.sections !== 13 ||
      shellCheck.result.value.navItems !== 13 ||
      !shellCheck.result.value.cloudSync ||
      !shellCheck.result.value.allLinked ||
      shellCheck.result.value.designs !== 15 ||
      shellCheck.result.value.activeDesigns !== 1 ||
      !shellCheck.result.value.themePicker ||
      !shellCheck.result.value.localGatewaySection ||
      !shellCheck.result.value.openrouterFilter ||
      !shellCheck.result.value.fallbackRows ||
      !shellCheck.result.value.historyNav
    ) {
      throw new Error('Options console did not render all expected sections/controls: ' + JSON.stringify(shellCheck.result.value));
    }

    // Startup marks Cloud Sync busy; the first auth result must unlock the email form.
    const cloudFormReady = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `(async () => {
        const ready = () => {
          const email = document.getElementById('cloud-email');
          const submit = document.getElementById('cloud-signin-btn');
          return Boolean(email && submit && !email.disabled && !submit.disabled);
        };
        for (let i = 0; i < 100 && !ready(); i++) await new Promise(r => setTimeout(r, 100));
        return {
          ready: ready(),
          status: document.getElementById('cloud-sync-status')?.textContent || ''
        };
      })()`,
      returnByValue: true
    });
    if (!cloudFormReady.result.value?.ready) {
      throw new Error('Cloud Sync email sign-in stayed disabled after the session check: ' + JSON.stringify(cloudFormReady.result.value));
    }
    console.log('✓ Cloud Sync email sign-in unlocks after the session check:', cloudFormReady.result.value.status);

    const navigation = await optionsClient.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const $ = id => document.getElementById(id);
        const input = $('find-setting');
        for (const [query,id] of Object.entries({
          simple:'uiMode', profile:'sec-profiles', workflow:'sec-workflows',
          'favorite actions':'sec-favorites', 'rewrite language':'outputLanguage',
          learning:'sec-personalization', 'token rates':'sec-rates'
        })) {
          input.value=query;
          input.dispatchEvent(new Event('input'));
          if (!$(id) || !$('setting-results').querySelector('a[href="#'+id+'"]')) return false;
        }
        input.focus();
        input.value = 'intensity';
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const opened = document.querySelector('#advanced-controls details').open;
        document.querySelector('#advanced-controls details').open = false;
        const replies = $('suggestedRepliesEnabled');
        replies.click();
        const dirty = !$('discard-edits').hidden;
        replies.click();
        return opened && dirty && $('discard-edits').hidden &&
          $('recordHistory').checked && [1,2,3].includes(Number($('variantCount').value)) &&
          $('includePageContext').type === 'checkbox';
      })()`
    });
    if (!navigation.result.value) throw new Error('Settings navigation or dirty tracking failed');

    // Change a preference in the same turn as Save, before the worker can respond.
    const pendingEdits = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `(async () => {
        const language = document.getElementById('outputLanguage');
        const save = document.getElementById('save-btn');
        const original = language.value;
        const choose = value => {
          language.value = value;
          language.dispatchEvent(new Event('change', {bubbles:true}));
        };
        const finish = async () => {
          for (let i=0; save.disabled && i<100; i++) await new Promise(r=>setTimeout(r,30));
          if (save.disabled) throw Error('Settings save timed out');
          return (await chrome.storage.local.get('promptcraft_settings')).promptcraft_settings.outputLanguage;
        };
        choose('French');
        save.click();
        choose('Spanish');
        const first = await finish();
        const dirty = !document.getElementById('discard-edits').hidden;
        save.click();
        const second = await finish();
        choose(original);
        save.click();
        return await finish()===original && first==='French' && dirty && second==='Spanish';
      })()`
    });
    if (!pendingEdits.result.value) throw Error('Preference edit lost during save');

    // Test dirty tracking, preset bindings, clamping, privacy toggle, and Ctrl+S saving
    const saveFlowRes = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const $ = id => document.getElementById(id);
        const initialClean = $('save-status-text').textContent === 'Saved locally' && !$('save-status').classList.contains('is-dirty');

        // Dirty tracking + custom prompt
        $('custom-system-prompt').value = 'Always enforce clean architecture and unit tests.';
        $('custom-system-prompt').dispatchEvent(new Event('input', { bubbles: true }));

        // Strict local FreeLLMAPI toggle + maxHistory clamping
        $('allow-cloud-fallback').checked = false;
        $('allow-cloud-fallback').dispatchEvent(new Event('change', { bubbles: true }));
        $('max-history').value = '250';
        $('max-history').dispatchEvent(new Event('change', { bubbles: true }));
        const clampedHistoryInput = $('max-history').value;

        // Provider preset bidirectional sync (Gemini & FreeLLMAPI)
        const localGatewayPreset = document.querySelector('#freellmapi-model-slot .pc-select');
        localGatewayPreset.querySelector('.pc-select__trigger').click();
        await wait(60);
        localGatewayPreset.querySelector('.pc-select__option[data-value="auto"]')?.click();
        await wait(60);
        const localGatewayPresetSyncedInput = $('freellmapi-model').value;
        $('freellmapi-model').value = 'custom-route-test';
        $('freellmapi-model').dispatchEvent(new Event('input', { bubbles: true }));
        const localGatewayCustomPresetVal = localGatewayPreset.dataset.value;
        $('freellmapi-model').value = 'auto';
        $('freellmapi-model').dispatchEvent(new Event('input', { bubbles: true }));

        const gemPreset = document.querySelector('#gemini-model-slot .pc-select');
        gemPreset.querySelector('.pc-select__trigger').click();
        await wait(60);
        const currentGeminiPreset = gemPreset.querySelector('.pc-select__option[data-value="gemini-3.6-flash"]');
        if (!currentGeminiPreset) throw new Error('Current Gemini preset is missing');
        currentGeminiPreset.click();
        await wait(60);

        // OpenRouter filter test (does not mutate selection)
        const filterInput = $('openrouter-model-filter');
        filterInput.value = 'zzz-nonexistent';
        filterInput.dispatchEvent(new Event('input', { bubbles: true }));
        const orFilteredCount = document.querySelectorAll('#openrouter-model-slot .pc-select__option').length;
        filterInput.value = '';
        filterInput.dispatchEvent(new Event('input', { bubbles: true }));

        const dirtyShown = $('save-status-text').textContent === 'Unsaved changes' && $('save-status').classList.contains('is-dirty');

        // Save via Ctrl+S shortcut
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
        await wait(500);
        const savedCleanAfterCtrlS = $('save-status-text').textContent === 'Saved locally' && !$('save-status').classList.contains('is-dirty');

        const afterFirstSave = await new Promise(r => chrome.storage.local.get('promptcraft_settings', x => r(x.promptcraft_settings)));

        // Restore allowCloudFallback = true & maxHistoryItems = 20 via Save button
        $('allow-cloud-fallback').checked = true;
        $('allow-cloud-fallback').dispatchEvent(new Event('change', { bubbles: true }));
        $('max-history').value = '20';
        $('max-history').dispatchEvent(new Event('change', { bubbles: true }));
        $('save-btn').click();
        await wait(400);

        return {
          initialClean,
          clampedHistoryInput,
          localGatewayPresetSyncedInput,
          localGatewayCustomPresetVal,
          orFilteredCount,
          dirtyShown,
          savedCleanAfterCtrlS,
          customPrompt: afterFirstSave.customSystemPrompt,
          cloudFallbackSavedFalse: afterFirstSave.allowCloudFallback === false,
          maxHistorySaved100: afterFirstSave.maxHistoryItems === 100,
          geminiModelSaved: afterFirstSave.geminiModel
        };
      })()`
    });
    const sf = saveFlowRes.result.value;
    if (
      !sf.initialClean ||
      sf.clampedHistoryInput !== '100' ||
      sf.localGatewayPresetSyncedInput !== 'auto' ||
      sf.localGatewayCustomPresetVal !== '__custom__' ||
      sf.orFilteredCount !== 1 ||
      !sf.dirtyShown ||
      !sf.savedCleanAfterCtrlS ||
      sf.customPrompt !== 'Always enforce clean architecture and unit tests.' ||
      !sf.cloudFallbackSavedFalse ||
      !sf.maxHistorySaved100 ||
      sf.geminiModelSaved !== 'gemini-3.6-flash'
    ) {
      throw new Error(`Options save/dirty/presets/clamping failed: ${JSON.stringify(sf)}`);
    }
    console.log(`✓ Options dirty tracking, Ctrl+S save, privacy toggle, clamping, and presets verified`);

    // Ordered Fallback 1 & Fallback 2 controls, disabled model rules, presets, custom IDs, hints, and reload persistence
    const fbFlowRes = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const $ = id => document.getElementById(id);
        const pick = async (slotSel, val) => {
          const sel = document.querySelector(slotSel + ' .pc-select');
          sel.querySelector('.pc-select__trigger').click();
          await wait(60);
          const opt = sel.querySelector('.pc-select__option[data-value="' + val + '"]');
          if (!opt) throw new Error('Missing option ' + val + ' in ' + slotSel);
          opt.click();
          await wait(60);
        };

        const fb1Input = $('fallback-1-model');
        const fb2Input = $('fallback-2-model');
        const fb1Trigger = () => document.querySelector('#fallback-1-preset-slot .pc-select__trigger');
        const fb2Trigger = () => document.querySelector('#fallback-2-preset-slot .pc-select__trigger');
        const initialDisabled = fb1Input.disabled && fb2Input.disabled && fb1Trigger().disabled && fb2Trigger().disabled;


        await pick('#fallback-1-engine-slot', 'offline');
        const offlineDisabled = fb1Input.disabled && fb1Trigger().disabled;
        const offlineFb2Hint = $('fallback-2-hint').textContent;

        await pick('#fallback-1-engine-slot', 'openai');
        const openaiEnabled = !fb1Input.disabled && !fb1Trigger().disabled;
        await pick('#fallback-1-preset-slot', 'gpt-4.1');
        const fb1PresetVal = fb1Input.value;

        await pick('#fallback-2-engine-slot', 'freellmapi');
        const localGatewayEnabled = !fb2Input.disabled && !fb2Trigger().disabled;
        fb2Input.value = 'custom-localGateway-route:free';
        fb2Input.dispatchEvent(new Event('input', { bubbles: true }));
        const localGatewayCustomPreset = document.querySelector('#fallback-2-preset-slot .pc-select').dataset.value;
        const localGatewayHint = $('fallback-2-hint').textContent;

        // Save OpenAI preset + OpenRouter custom override so save needs no FreeLLMAPI permission dialog in headless Chromium
        await pick('#fallback-2-engine-slot', 'openrouter');
        fb2Input.value = 'meta-llama/custom-fallback-test';
        fb2Input.dispatchEvent(new Event('input', { bubbles: true }));
        const orCustomPreset = document.querySelector('#fallback-2-preset-slot .pc-select').dataset.value;
        $('save-btn').click();
        await wait(500);

        const stored = await new Promise(r => chrome.storage.local.get('promptcraft_settings', x => r(x.promptcraft_settings)));
        return {
          initialDisabled,
          offlineDisabled,
          offlineFb2Hint,
          openaiEnabled,
          fb1PresetVal,
          localGatewayEnabled,
          localGatewayCustomPreset,
          localGatewayHint,
          orCustomPreset,
          stored
        };
      })()`
    });
    const fbf = fbFlowRes.result.value;
    if (
      !fbf.initialDisabled ||
      !fbf.offlineDisabled ||
      !/Skipped because Fallback 1 stops/.test(fbf.offlineFb2Hint) ||
      !fbf.openaiEnabled ||
      fbf.fb1PresetVal !== 'gpt-4.1' ||
      !fbf.localGatewayEnabled ||
      fbf.localGatewayCustomPreset !== '__custom__' ||
      !/FreeLLMAPI \(custom-localGateway-route:free\)/.test(fbf.localGatewayHint) ||
      fbf.orCustomPreset !== '__custom__' ||
      fbf.stored.fallback1Engine !== 'openai' ||
      fbf.stored.fallback1Model !== 'gpt-4.1' ||
      fbf.stored.fallback2Engine !== 'openrouter' ||
      fbf.stored.fallback2Model !== 'meta-llama/custom-fallback-test'
    ) {
      throw new Error(`Options fallback controls failed: ${JSON.stringify(fbf)}`);
    }

    // Reload Options to confirm ordered fallback slots + presets restore cleanly from storage, then reset to defaults.
    // The outgoing document already shows the expected engine.
    await optionsClient.send('Runtime.evaluate', { expression: 'window.__beforeFallbackReload = true' });
    await optionsClient.send('Page.reload');
    for (let r = 0; ; r++) {
      const state = await optionsClient.send('Runtime.evaluate', {
        expression: '!window.__beforeFallbackReload && document.readyState === "complete" && document.querySelector("#fallback-1-engine-slot .pc-select")?.dataset.value === "openai" && !!document.querySelector("#fallback-2-engine-slot .pc-select")'
      });
      if (state.result.value) break;
      if (r >= 50) throw Error('Fallback controls did not restore after reload');
      await sleep(100);
    }

    const fbReloadRes = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const $ = id => document.getElementById(id);
        const restored = {
          fb1Engine: document.querySelector('#fallback-1-engine-slot .pc-select')?.dataset.value,
          fb1Model: $('fallback-1-model').value,
          fb1Preset: document.querySelector('#fallback-1-preset-slot .pc-select')?.dataset.value,
          fb1Disabled: $('fallback-1-model').disabled,
          fb2Engine: document.querySelector('#fallback-2-engine-slot .pc-select')?.dataset.value,
          fb2Model: $('fallback-2-model').value,
          fb2Preset: document.querySelector('#fallback-2-preset-slot .pc-select')?.dataset.value,
          fb2Disabled: $('fallback-2-model').disabled
        };
        const resetSlot = async slotSel => {
          const sel = document.querySelector(slotSel + ' .pc-select');
          sel.querySelector('.pc-select__trigger').click();
          await wait(60);
          sel.querySelector('.pc-select__option[data-value=""]')?.click();
          await wait(60);
        };
        await resetSlot('#fallback-1-engine-slot');
        await resetSlot('#fallback-2-engine-slot');
        $('save-btn').click();
        await wait(500);
        const afterReset = await new Promise(r => chrome.storage.local.get('promptcraft_settings', x => r(x.promptcraft_settings)));
        return { restored, afterReset };
      })()`
    });
    if (fbReloadRes.exceptionDetails) throw Error(fbReloadRes.exceptionDetails.exception?.description || fbReloadRes.exceptionDetails.text);
    const fbr = fbReloadRes.result.value;
    if (
      fbr.restored.fb1Engine !== 'openai' ||
      fbr.restored.fb1Model !== 'gpt-4.1' ||
      fbr.restored.fb1Preset !== 'gpt-4.1' ||
      fbr.restored.fb1Disabled !== false ||
      fbr.restored.fb2Engine !== 'openrouter' ||
      fbr.restored.fb2Model !== 'meta-llama/custom-fallback-test' ||
      fbr.restored.fb2Preset !== '__custom__' ||
      fbr.restored.fb2Disabled !== false ||
      fbr.afterReset.fallback1Engine !== '' ||
      fbr.afterReset.fallback1Model !== '' ||
      fbr.afterReset.fallback2Engine !== '' ||
      fbr.afterReset.fallback2Model !== ''
    ) {
      throw new Error(`Options fallback reload persistence failed: ${JSON.stringify(fbr)}`);
    }
    console.log('✓ Options ordered Fallback 1 & Fallback 2 controls, disabled states, custom IDs, hints, and reload persistence verified');

    // Test Adding a New Custom Optimizer Framework
    console.log('\n→ Testing "Add New Optimizer Type" in Options...');
    await optionsClient.send('Runtime.evaluate', {
      expression: `
        (async () => {
          document.getElementById('add-framework-btn').click();
          document.getElementById('fw-icon-trigger').click();
          document.querySelector('#fw-icon-grid [data-value="shield"]').click();
          document.getElementById('fw-name').value = 'Security Auditor';
          document.getElementById('fw-tagline').value = 'Performs strict threat modeling and vulnerability checks';
          document.getElementById('fw-system-prompt').value = 'You are a Chief Information Security Officer. Perform thorough threat modeling.';
          document.getElementById('fw-template').value = '### SECURITY REVIEW AUDIT\\nTarget System: {{prompt}}\\nPersona: {{persona}}\\nDeliverable: {{deliverable}}';
          document.getElementById('save-framework-btn').click();
        })()
      `,
      awaitPromise: true
    });
    await sleep(600);

    // Verify the new framework exists in the rendered cards and storage
    const customFwCheck = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `
        new Promise(resolve => {
          chrome.storage.local.get('promptcraft_frameworks', res => {
            const fw = (res.promptcraft_frameworks || []).find(f => f.name === 'Security Auditor');
            resolve(fw ? { found: true, icon: fw.icon, id: fw.id } : { found: false });
          });
        })
      `,
      returnByValue: true
    });
    if (!customFwCheck.result.value?.found || customFwCheck.result.value.icon !== 'shield') throw new Error('Stroke icon did not persist');
    console.log('✓ Custom Optimizer Framework Created & Persisted:', customFwCheck.result.value);
    const emojiCheck = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        const id = ${JSON.stringify(customFwCheck.result.value.id)};
        const edit = () => document.querySelector('[data-action="edit"][data-id="' + CSS.escape(id) + '"]').click();
        edit();
        document.getElementById('fw-icon-trigger').click();
        const input = document.getElementById('fw-emoji');
        input.value = '🚀🚀';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('save-framework-btn').click();
        if (input.getAttribute('aria-invalid') !== 'true' || document.getElementById('framework-modal-backdrop').hidden) return false;
        input.value = '👩🏽‍💻';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('save-framework-btn').click();
        for (let i = 0; i < 40; i++) {
          const { promptcraft_frameworks: list } = await chrome.storage.local.get('promptcraft_frameworks');
          if (list.find(f => f.id === id)?.icon === '👩🏽‍💻' && document.getElementById('framework-modal-backdrop').hidden) break;
          await new Promise(r => setTimeout(r, 50));
        }
        await new Promise(r => setTimeout(r, 250));
        edit();
        const correct = document.querySelector('#fw-icon-glyph .pc-emoji')?.textContent === '👩🏽‍💻';
        document.getElementById('cancel-framework-btn').click();
        return correct;
      })`
    });
    if (!emojiCheck.result.value) throw new Error('Custom emoji validation or persistence failed.');
    console.log('✓ Framework emoji validation and reopen persistence verified');

    // Library: the prompt saved from the popup is listed; add, filter, search, edit, refuse empty, delete.
    console.log('→ Testing the saved-prompt Library in Options...');
    const libRes = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        window.confirm = () => true;
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const titles = () => [...document.querySelectorAll('#library-list .pc-saved__title')].map(t => t.textContent);
        const out = {};
        await wait(400);
        out.initial = titles();
        out.nav = Boolean(document.querySelector('.pc-nav__item[href="#sec-library"]'));

        document.getElementById('add-prompt-btn').click();
        await wait(150);
        out.modalOpen = !document.getElementById('prompt-modal-backdrop').hidden;
        out.suggestedChips = [...document.querySelectorAll('#pm-label-chips .pc-labelchip')].map(c => c.dataset.label);
        document.getElementById('pm-title').value = 'Weekly status update';
        document.getElementById('pm-labels').value = 'writing, work';
        document.getElementById('pm-text').value = 'Draft a weekly status update for my manager.';
        document.getElementById('save-prompt-btn').click();
        await wait(600);
        out.afterAdd = titles();
        out.modalClosed = document.getElementById('prompt-modal-backdrop').hidden;
        out.chips = [...document.querySelectorAll('#library-labels .pc-labelchip')].map(c => c.dataset.label);

        document.querySelector('#library-labels .pc-labelchip[data-label="writing"]').click();
        await wait(150);
        out.filtered = titles();
        document.querySelector('#library-labels .pc-labelchip[data-label=""]').click();
        await wait(150);

        const search = document.getElementById('library-search');
        search.value = 'PYTHON';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(150);
        out.searched = titles();
        search.value = 'zzz-no-match';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(150);
        out.noMatch = document.querySelector('#library-list .pc-library__empty strong')?.textContent;
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(150);

        const find = name => [...document.querySelectorAll('#library-list .pc-saved')]
          .find(c => c.querySelector('.pc-saved__title').textContent === name);
        find('Weekly status update').querySelector('[data-action="edit"]').click();
        await wait(150);
        out.editPrefill = {
          title: document.getElementById('pm-title').value,
          labels: document.getElementById('pm-labels').value
        };
        document.getElementById('pm-title').value = 'Weekly status report';
        document.getElementById('save-prompt-btn').click();
        await wait(600);
        out.afterEdit = titles();

        document.getElementById('add-prompt-btn').click();
        await wait(150);
        document.getElementById('pm-title').value = 'Empty one';
        document.getElementById('pm-text').value = '   ';
        document.getElementById('save-prompt-btn').click();
        await wait(300);
        out.emptyKeptOpen = !document.getElementById('prompt-modal-backdrop').hidden;
        out.emptyMessage = document.getElementById('toast').textContent;
        document.getElementById('cancel-prompt-btn').click();
        await wait(150);

        find('Weekly status report').querySelector('[data-action="delete"]').click();
        await wait(600);
        out.afterDelete = titles();
        return out;
      })()`
    });
    const lr = libRes.result.value;
    console.log('✓ Library flow:', JSON.stringify(lr));
    if (!lr.nav) throw new Error('Library is missing from the Options navigation.');
    if (JSON.stringify(lr.initial) !== JSON.stringify(['CSV parser script'])) throw new Error('Popup-saved prompt not listed in Options: ' + JSON.stringify(lr.initial));
    if (!lr.modalOpen || !lr.modalClosed) throw new Error('Editor modal did not open and close: ' + JSON.stringify(lr));
    if (!lr.suggestedChips.includes('code')) throw new Error('Existing labels were not offered as chips: ' + JSON.stringify(lr.suggestedChips));
    if (lr.afterAdd.length !== 2 || !lr.afterAdd.includes('Weekly status update')) throw new Error('New prompt not added: ' + JSON.stringify(lr.afterAdd));
    if (!['', 'writing', 'work', 'code', 'python'].every(l => lr.chips.includes(l))) throw new Error('Label filter chips incomplete: ' + JSON.stringify(lr.chips));
    if (JSON.stringify(lr.filtered) !== JSON.stringify(['Weekly status update'])) throw new Error('Label filter wrong: ' + JSON.stringify(lr.filtered));
    if (JSON.stringify(lr.searched) !== JSON.stringify(['CSV parser script'])) throw new Error('Search wrong: ' + JSON.stringify(lr.searched));
    if (lr.noMatch !== 'No prompts match') throw new Error('Empty search state wrong: ' + lr.noMatch);
    if (lr.editPrefill.title !== 'Weekly status update' || lr.editPrefill.labels !== 'writing, work') throw new Error('Edit did not prefill: ' + JSON.stringify(lr.editPrefill));
    if (!lr.afterEdit.includes('Weekly status report') || lr.afterEdit.includes('Weekly status update')) throw new Error('Edit not applied: ' + JSON.stringify(lr.afterEdit));
    if (!lr.emptyKeptOpen || !/empty/i.test(lr.emptyMessage)) throw new Error('Empty prompt should be refused with a message: ' + JSON.stringify([lr.emptyKeptOpen, lr.emptyMessage]));
    if (JSON.stringify(lr.afterDelete) !== JSON.stringify(['CSV parser script'])) throw new Error('Delete did not remove the prompt: ' + JSON.stringify(lr.afterDelete));
    console.log('✓ Library: list, add, label filter, search, edit, empty refusal and delete all behave');

    // History section & Export buttons in Options
    console.log('→ Testing History management and Export buttons in Options...');
    const histExportRes = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const rows = () => [...document.querySelectorAll('#history-options-list .pc-history-entry')];
        const initialCount = rows().length;
        const search = document.getElementById('history-search');
        search.value = 'python';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(120);
        const filteredCount = rows().length;
        search.value = 'zzz-no-history-match';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(120);
        const emptyTitle = document.querySelector('#history-options-list .pc-library__empty strong')?.textContent || '';
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(120);

        rows()[0]?.querySelector('[data-action="delete"]')?.click();
        await wait(350);
        const afterDeleteCount = rows().length;

        document.getElementById('export-frameworks-btn').click();
        await wait(150);
        const fwExportToast = document.getElementById('toast').textContent;
        document.getElementById('export-library-btn').click();
        await wait(150);
        const libExportToast = document.getElementById('toast').textContent;
        return { initialCount, filteredCount, emptyTitle, afterDeleteCount, fwExportToast, libExportToast };
      })()`
    });
    const he = histExportRes.result.value;
    if (
      he.initialCount < 1 ||
      he.filteredCount < 1 ||
      he.emptyTitle !== 'No matching history entries' ||
      he.afterDeleteCount !== he.initialCount - 1 ||
      !/Exported \d+ optimizer/.test(he.fwExportToast) ||
      !/Exported \d+ saved prompt/.test(he.libExportToast)
    ) {
      throw new Error(`Options history / export check failed: ${JSON.stringify(he)}`);
    }
    console.log('✓ Options history list/search/delete and export buttons verified');

    // Quick-repair Step 1 toggle in Options
    const qrRes = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const toggle = document.getElementById('quick-repair-enabled');
        const initialChecked = toggle.checked;
        const toggleAndSave = async () => {
          const save = document.getElementById('save-btn');
          toggle.click();
          save.click();
          for (let i = 0; save.disabled && i < 100; i++) await wait(50);
          if (save.disabled) throw Error('Quick repair save timed out');
          return (await chrome.storage.local.get('promptcraft_settings')).promptcraft_settings.quickRepairEnabled;
        };
        const afterUncheck = await toggleAndSave();
        const afterRecheck = await toggleAndSave();
        return { initialChecked, afterUncheck, afterRecheck };
      })()`
    });
    const qrr = qrRes.result.value;
    if (qrr.initialChecked !== true || qrr.afterUncheck !== false || qrr.afterRecheck !== true) {
      throw new Error(`Options quick-repair toggle check failed: ${JSON.stringify(qrr)}`);
    }
    console.log('✓ Options quick-repair Step 1 toggle persistence verified');

    const optionsAdvanced = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true, expression: `(async () => {
        const root = document.querySelector('.pc-advanced');
        if (!root) return false;
        root.open = true;
        const target = root.querySelector('[data-optimization-field="preferredTarget"]');
        const intensity = root.querySelector('[data-optimization-field="optimizationIntensity"]');
        const choose = (control, value) => { control.value = value; control.dispatchEvent(new Event('change', { bubbles: true })); };
        choose(target, 'claude');
        choose(intensity, 'light');
        document.getElementById('save-btn').click();
        await new Promise(r => setTimeout(r, 350));
        const { promptcraft_settings: saved } = await chrome.storage.local.get('promptcraft_settings');
        choose(target, '');
        choose(intensity, 'balanced');
        document.getElementById('save-btn').click();
        await new Promise(r => setTimeout(r, 350));
        root.open = false;
        return saved.preferredTarget === 'claude' && saved.optimizationIntensity === 'light';
      })()`
    });
    if (!optionsAdvanced.result.value) throw new Error('Options optimization controls failed to persist.');
    console.log('✓ Options optimization controls persisted');
    const partialImport = await optionsClient.send('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        const { promptcraft_library: previous = [] } = await chrome.storage.local.get('promptcraft_library');
        const fixture = Array.from({ length: 499 }, (_, i) => ({ id: 'capacity-' + i, title: 'Capacity ' + i, text: 'Synthetic fixture ' + i, labels: [], createdAt: Date.now(), updatedAt: Date.now() }));
        try {
          await chrome.storage.local.set({ promptcraft_library: fixture });
          const input = document.getElementById('import-library-file');
          const data = new DataTransfer();
          data.items.add(new File([JSON.stringify([{ title: 'Last slot', text: 'Imported before limit' }, { title: 'Over limit', text: 'Must not save' }])], 'capacity.json', { type: 'application/json' }));
          input.files = data.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          let summary = '';
          for (let i = 0; i < 80; i++) {
            summary = document.getElementById('toast').textContent;
            if (summary.includes('Stopped:')) break;
            await new Promise(r => setTimeout(r, 50));
          }
          const { promptcraft_library: saved } = await chrome.storage.local.get('promptcraft_library');
          return saved.length === 500 && saved.some(x => x.title === 'Last slot') &&
            !saved.some(x => x.title === 'Over limit') && summary.includes('Imported 1 prompt') && summary.includes('500') &&
            document.body.textContent.includes('Last slot');
        } finally {
          await chrome.storage.local.set({ promptcraft_library: previous });
          await new Promise(r => setTimeout(r, 150));
        }
      })()`
    });
    if (!partialImport.result.value) throw new Error('Partial library import lost a successful entry or reported incorrect capacity.');
    console.log('✓ Partial library import preserves and displays successful entries at capacity');
    // 6. Test Content Script & Floating In-Page Widget
    console.log('\n[6/6] Testing Content Script & In-Page Floating Widget on Mock Chat Interface...');
    const http = require('http');
    const pendingMockTimers = new Set();
    const replyRequests = [], memoryRequests=[];
    const expectedReplies = [
      {intent:'advance',text:'Prepare the release checklist.'},
      {intent:'verify',text:'Which checks remain unverified?'},
      {intent:'alternative',text:'Explore a smaller pilot.'}
    ];
    let emailRequests = 0;
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          let sys = '';
          let userMsg = '';
          try {
            const parsed = JSON.parse(body || '{}');
            const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
            sys = String(msgs.find(m => m.role === 'system')?.content || '');
            userMsg = String(msgs.find(m => m.role === 'user')?.content || '');
          } catch {}
          const rawMatch = userMsg.match(/<raw_prompt>\n?([\s\S]*?)\n?<\/raw_prompt>/);
          const draft = (rawMatch ? rawMatch[1] : userMsg).trim();
          const isRepair = sys.includes('copy-editor repairing');

          const respondJson = (content, delayMs = 0) => {
            const sendPayload = () => {
              if (res.writableEnded || res.destroyed) return;
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ choices: [{ message: { content } }] }));
            };
            if (delayMs > 0) {
              const t = setTimeout(() => {
                pendingMockTimers.delete(t);
                sendPayload();
              }, delayMs);
              pendingMockTimers.add(t);
              const cancelTimer = () => { clearTimeout(t); pendingMockTimers.delete(t); };
              res.on('close', cancelTimer);
            } else {
              sendPayload();
            }
          };

          if (userMsg === 'Reply only with OK.') {
            const {model} = JSON.parse(body);
            if (req.headers.authorization !== 'Bearer setup-fixture') {
              res.writeHead(401); res.end(); return;
            }
            if (model === 'missing') {
              res.writeHead(404, { 'Content-Type':'application/json' });
              res.end(JSON.stringify({error:{message:'model not found, private diagnostics'}}));
              return;
            }
            respondJson([{type:'text',text:'OK'}]);
            return;
          }
          if (userMsg.includes('HIDDEN_PREHEADER') || userMsg.includes('WRONG_THREAD')) {
            res.writeHead(400); res.end(); return;
          }
          if (sys.startsWith('Write three possible next messages')) {
            const context=JSON.parse(userMsg).projectReferences;
            (context?memoryRequests:replyRequests).push({context,
              authorized: req.headers.authorization === 'Bearer fixture-only' && JSON.parse(body).model === 'reply-fixture',
              turns: JSON.parse(userMsg).conversation
            });
            return respondJson('```json\n' + JSON.stringify({replies:expectedReplies}) + '\n```');
          }
          if (userMsg.includes('<draft>') && userMsg.includes('Thursday works for me. Could you send the agenda?') &&
              userMsg.includes('Make it noticeably shorter')) {
            return respondJson('Thursday works. Agenda please?');
          }
          if (userMsg.includes('<brief>') || userMsg.includes('<draft>')) {
            emailRequests++;
            const compose = userMsg.includes('<brief>');
            const revise = userMsg.includes('<requested_change>');
            const valid = userMsg.includes('Lead with the answer.') &&
              userMsg.includes('Thanks for checking in.') && !userMsg.includes('Do not include this sample.') &&
              !userMsg.includes('Quoted text') && !userMsg.includes('gmail_signature') &&
              (compose ? userMsg.includes('Request the agenda') && !userMsg.includes('<incoming_email>') :
                userMsg.includes('Ask for an agenda.') && userMsg.includes('Can we meet Thursday?')) &&
              (!revise || userMsg.includes('Make it noticeably shorter'));
            if (!valid) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { message: 'Unexpected advanced email fields' } }));
              return;
            }
            respondJson(compose ? 'Subject: Meeting agenda\n\nPlease send the meeting agenda.' :
              revise ? 'Please send the agenda.' : 'Could you please send the agenda?');
            return;
          }
          if (userMsg.includes('<conversation>')) {
            if (userMsg.includes('<writing_sample>') || userMsg.includes('<style_instructions>') || userMsg.includes('<draft>')) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { message: 'Summary must not send style or draft' } }));
              return;
            }
            respondJson('Key points\n- Meet Thursday\nAsked of you\n- Confirm\nDates and deadlines\n- Thursday');
            return;
          }
          if (userMsg.includes('__PARTIAL_REPLY__')) {
            if (userMsg.includes('<partial_draft>')) return respondJson('the agenda.');
            res.writeHead(200, { 'Content-Type':'application/json' });
            res.end(JSON.stringify({choices:[{finish_reason:'length',message:{content:'Please send'}}]}));
            return;
          }
          if (userMsg.includes('<incoming_email>')) {
            emailRequests++;
            if (!userMsg.includes('Can we meet Thursday?') || !userMsg.includes('Lead with the answer.') ||
                !userMsg.includes('Ask for an agenda.') || !userMsg.includes('Thanks for checking in.') ||
                userMsg.includes('Do not include this sample.') ||
                (userMsg.includes('From: Pat') && !userMsg.includes('Ask for an agenda.\nKeep it concise.'))) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { message: 'Unexpected email drafting fields' } }));
              return;
            }
            respondJson('Thursday works for me. Could you send the agenda?', userMsg.includes('__GMAIL_WAIT__') ? 3000 : 0);
            return;
          }

          if (isRepair) {
            if (draft.includes('__SLOW_STEP1__')) {
              respondJson(draft, 1500);
              return;
            }
            if (draft === '__SLOW_STEP2__ helo wrld') {
              respondJson('__SLOW_STEP2__ hello world', 0);
              return;
            }
            if (draft === 'wrte a tst for lgoin') {
              respondJson('write a test for login', 0);
              return;
            }
            if (draft === 'helo  gemni\n\npls expln async') {
              respondJson('hello  gemini\n\nplease explain async', 0);
              return;
            }
            respondJson(draft, 0);
            return;
          }

          if (draft.includes('__SLOW_STEP2__')) {
            respondJson(`ENHANCED_MOCK: ${draft}`, 1500);
            return;
          }
          if (draft.includes('__SLOW_EDIT__')) {
            respondJson(`ENHANCED_MOCK: ${draft}`, 400);
            return;
          }
          if (draft === 'hello  gemini\n\nplease explain async') {
            respondJson('### ROLE\nSenior engineer\n\n### TASK\n1. Explain event loop\n2. Compare promises', 0);
            return;
          }
          respondJson(`ENHANCED_MOCK: ${draft}`, 0);
        });
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      if (req.url && req.url.startsWith('/gemini')) {
        res.end(`
          <!DOCTYPE html>
          <html>
          <head>
            <title>Mock Gemini Quill Composer</title>
            <style>
              body { margin: 0; font-family: system-ui, sans-serif; }
              #gemini-stage { padding: 80px 24px; }
              .input-area {
                display: flex;
                align-items: flex-end;
                gap: 10px;
                width: 680px;
                max-width: 100%;
                box-sizing: border-box;
                border: 1px solid #999;
                border-radius: 24px;
                padding: 12px 16px;
                background: #fff;
              }
              .text-input-field { flex: 1; min-width: 0; }
              .ql-editor {
                white-space: pre-wrap;
                word-wrap: break-word;
                min-height: 44px;
                line-height: 1.4;
                outline: none;
              }
              .ql-editor p { margin: 0; padding: 0; }
            </style>
          </head>
          <body>
            <div id="gemini-stage">
              <input-area-v2 id="gemini-composer">
                <div class="input-area">
                  <div class="text-input-field">
                    <rich-textarea>
                      <div id="ql" class="ql-editor ql-blank textarea" contenteditable="true" role="textbox" aria-label="Enter a prompt for Gemini"><p><br></p></div>
                    </rich-textarea>
                  </div>
                  <button id="gemini-mic" class="mic-button" type="button" style="width: 36px; height: 36px; flex-shrink: 0;">Mic</button>
                  <button id="gemini-send" class="send-button" type="button" disabled style="width: 36px; height: 36px; flex-shrink: 0;">Send</button>
                </div>
              </input-area-v2>
            </div>
            <script>
              const ql = document.getElementById('ql');
              const sendBtn = document.getElementById('gemini-send');
              window.__pasteEvents = 0;
              ql.addEventListener('paste', () => { window.__pasteEvents += 1; });

              let normalizing = false;
              const syncQuillUi = () => {
                const text = (ql.innerText || '').trim();
                const isBlank = text.length === 0;
                ql.classList.toggle('ql-blank', isBlank);
                sendBtn.disabled = isBlank;
              };

              new MutationObserver(() => {
                syncQuillUi();
                if (normalizing) return;
                queueMicrotask(() => {
                  normalizing = true;
                  try {
                    // Simulate Quill asynchronously converting double spaces into space + NBSP.
                    const walker = document.createTreeWalker(ql, NodeFilter.SHOW_TEXT);
                    let tn;
                    while ((tn = walker.nextNode())) {
                      if (tn.nodeValue && tn.nodeValue.includes('  ')) {
                        tn.nodeValue = tn.nodeValue.replace(/  /g, ' \\u00a0');
                      }
                    }
                    if (!ql.querySelector('p')) {
                      const p = document.createElement('p');
                      p.appendChild(document.createElement('br'));
                      ql.replaceChildren(p);
                    }
                    syncQuillUi();
                  } finally {
                    normalizing = false;
                  }
                });
              }).observe(ql, { childList: true, subtree: true, characterData: true });

              sendBtn.addEventListener('click', () => {
                const p = document.createElement('p');
                p.appendChild(document.createElement('br'));
                ql.replaceChildren(p);
                syncQuillUi();
              });
            </script>
          </body>
          </html>
        `);
        return;
      }
      if (req.url && req.url.startsWith('/composer')) {
        res.end(`
          <!DOCTYPE html>
          <html>
          <head><title>Composer Fixture</title></head>
          <body style="padding: 80px;">
            <div class="input-area" id="composer-shell" style="width: 560px; display: flex; align-items: center; gap: 10px; border: 1px solid #999; border-radius: 16px; padding: 12px 16px;">
              <textarea id="prompt-textarea" style="display: none;"></textarea>
              <div id="ce-input" contenteditable="true" role="textbox" style="flex: 1; min-height: 44px; outline: none;"></div>
              <button id="send-btn" type="button" style="width: 72px; height: 34px;">Send</button>
            </div>
          </body>
          </html>
        `);
        return;
      }
      res.end(`
        <!DOCTYPE html>
        <html>
        <head><title>Mock AI Chat</title></head>
        <body style="padding: 50px;">
          <h1>Mock AI Chat Interface</h1>
          <div id="chat-scroller" style="margin-top: 60px; height: 220px; overflow-y: auto; border: 1px solid #888; padding: 16px;">
            <textarea id="prompt-textarea" style="width: 400px; height: 100px;" placeholder="Message ChatGPT..."></textarea>
            <div style="height: 600px;">Spacer content</div>
          </div>
          <div style="margin-top: 40px;">
            <input id="login-password" type="password" value="hunter2-do-not-read">
            <input id="login-token" type="text" name="otp_code" value="123456">
          </div>
        </body>
        </html>
      `);
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(fixturePort, '127.0.0.1', resolve);
    });
    fixturePort = server.address().port;

    try {
      const gatewaySetup = await optionsClient.send('Runtime.evaluate', {
        awaitPromise:true, returnByValue:true,
        expression: `(async () => {
          const read = async () => (await chrome.storage.local.get('promptcraft_settings')).promptcraft_settings;
          const previous = await read();
          const el = id => document.getElementById(id);
          const set = (id, value) => {
            el(id).value = value;
            el(id).dispatchEvent(new Event('input', {bubbles:true}));
          };
          const test = async () => {
            el('gateway-test').click();
            for (let i=0; i<100 && el('gateway-test').disabled; i++)
              await new Promise(resolve => setTimeout(resolve, 50));
            return el('gateway-card').dataset.state;
          };
          try {
            set('freellmapi-api-key', 'Authorization: Bearer setup-fixture');
            set('freellmapi-model', 'missing');
            if (await test() !== 'error' || !el('gateway-message').textContent.includes('Model unavailable') ||
                el('gateway-message').textContent.includes('private diagnostics')) return 'model error';
            if ((await read()).freellmapiApiKey !== previous.freellmapiApiKey) return 'overwritten key';
            el('gateway-auto').click();
            if (await test() !== 'ok') return 'auto failed';
            const saved = await read();
            return saved.freellmapiApiKey === 'setup-fixture' && saved.freellmapiModel === 'auto' &&
              saved.preferredEngine === previous.preferredEngine ? 'pass' : 'unexpected save';
          } finally {
            await chrome.storage.local.set({promptcraft_settings:previous});
          }
        })()`
      });
      if (gatewaySetup.result.value !== 'pass') throw Error('FreeLLMAPI setup regression: ' + (gatewaySetup.result.value || gatewaySetup.exceptionDetails?.exception?.description));
      console.log('✓ FreeLLMAPI rejected model kept settings and tested Auto saved the normalized key');
      const pageTabRes = await cdpFetch('/json/new', { method: 'PUT' });
      const pageTab = await pageTabRes.json();

      const pageClient = await createCdpClient(pageTab.webSocketDebuggerUrl);
      let isolatedContextId = null;

      pageClient.onEvent((evt) => {
        if (evt.method === 'Runtime.executionContextCreated') {
          const ctx = evt.params.context;
          if (ctx.auxData && !ctx.auxData.isDefault) {
            isolatedContextId = ctx.id;
            console.log(`✓ Detected Extension Isolated World Context ID: ${isolatedContextId} (${ctx.name})`);
          }
        } else if (evt.method === 'Runtime.consoleAPICalled') {
          console.log('  [Content Script Console]:', evt.params.type, evt.params.args.map(a => a.value || a.description || JSON.stringify(a)).join(' '));
        } else if (evt.method === 'Console.messageAdded') {
          console.log('  [Page Console]:', evt.params.message.text);
        } else if (evt.method === 'Runtime.exceptionThrown') {
          console.error('  [Page Exception]:', evt.params.exceptionDetails);
        }
      });

      await pageClient.send('Runtime.enable');
      await pageClient.send('Page.enable');
      await pageClient.send('Console.enable');
      // A headless page is not focused, so element.focus() would not fire focus
      // events and the star button focus/blur logic would go untested.
      await pageClient.send('Emulation.setFocusEmulationEnabled', { enabled: true });

      // Seed a legacy snapshot before the extension's document_idle initialization.
      const legacySeed = await pageClient.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `if (location.pathname === '/chat') {
          sessionStorage.setItem('pc_draft_v1:' + location.origin + '/chat', JSON.stringify({text:'LEGACY_UNSENT_SYNTHETIC'}));
          sessionStorage.setItem('host_unrelated_fixture', 'preserve');
        }`
      });
      await pageClient.send('Page.navigate', { url: fixtureUrl('127.0.0.1', '/chat') });
      // Navigation can finish before the content script has mounted.
      let mounted = false;
      for (let i = 0; i < 80; i++) {
        const host = await pageClient.send('Runtime.evaluate', {
          expression: 'Boolean(document.getElementById("promptcraft-root-host")?.shadowRoot?.querySelector("#pc-star-btn"))'
        });
        if (host.result.value) { mounted = true; break; }
        await sleep(100);
      }
      if (!mounted) throw Error('Content script did not mount on the chat fixture');
      console.log('✓ PromptOptimizer Shadow DOM injected into chat page');
      await pageClient.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: legacySeed.identifier });
      const legacyCheck = await pageClient.send('Runtime.evaluate', {
        expression: `({ removed: sessionStorage.getItem('pc_draft_v1:' + location.origin + '/chat') === null,
          unrelated: sessionStorage.getItem('host_unrelated_fixture') })`, returnByValue: true
      });
      if (!legacyCheck.result.value?.removed || legacyCheck.result.value?.unrelated !== 'preserve') {
        throw Error('Legacy draft cleanup must remove only extension-owned keys');
      }


      // Exercise a host SPA replacing the body without a navigation. Keep the
      // actual fixture composer and its listeners; remove only the old body/host.
      const bodyRecovery = await pageClient.send('Runtime.evaluate', {
        expression: `(async () => {
          const oldBody = document.body;
          const oldHost = document.getElementById('promptcraft-root-host');
          if (!oldHost?.shadowRoot) throw Error('Missing original extension host');
          const replacement = oldBody.cloneNode(false);
          for (const node of oldBody.childNodes) if (node !== oldHost) replacement.appendChild(node.cloneNode(true));
          // No mutation inside oldBody before it is detached. An observer
          // attached only to oldBody would miss this replacement.
          oldBody.replaceWith(replacement);
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            if (oldHost.isConnected && oldHost.parentNode === replacement &&
                document.querySelectorAll('#promptcraft-root-host').length === 1) {
              // Restore the original fixture nodes/listeners for the remaining tests.
              for (const node of [...replacement.childNodes]) if (node !== oldHost) node.remove();
              for (const node of [...oldBody.childNodes]) replacement.insertBefore(node, oldHost);
              return true;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return false;
        })()`, awaitPromise: true, returnByValue: true
      });
      if (bodyRecovery.result.value !== true) throw Error('Extension did not recover after SPA body replacement');
      console.log('✓ Content script recovered the same host after SPA body replacement');

      // Test-only CDP bridge: set up synthetic settings in the trusted Options
      // page, not in the content script. No production message bypass is added.
      await pageClient.send('Runtime.addBinding', { name: '__fixtureStorageRequest' });
      pageClient.onEvent(evt => {
        if (evt.method !== 'Runtime.bindingCalled' || evt.params.name !== '__fixtureStorageRequest' ||
            evt.params.executionContextId !== isolatedContextId) return;
        const contextId = evt.params.executionContextId;
        (async () => {
          const request = JSON.parse(evt.params.payload);
          try {
            if (!['get', 'set'].includes(request.operation)) throw new Error('Unknown fixture operation');
            const response = await optionsClient.send('Runtime.evaluate', {
              expression: `chrome.storage.local[${JSON.stringify(request.operation)}](${JSON.stringify(request.value)})`,
              awaitPromise: true, returnByValue: true
            });
            if (response.exceptionDetails) throw new Error('Trusted fixture storage operation failed');
            await pageClient.send('Runtime.evaluate', { contextId,
              expression: `globalThis.__fixtureStorageResolve(${request.id}, true, ${JSON.stringify(response.result.value ?? null)})` });
          } catch (error) {
            await pageClient.send('Runtime.evaluate', { contextId,
              expression: `globalThis.__fixtureStorageResolve(${request.id}, false, ${JSON.stringify(String(error))})` });
          }
        })().catch(error => console.error('Fixture storage bridge failed:', error));
      });
      const initializedFixtureContexts = new Set();
      const evalInIsolated = async (expr, awaitPromise = false) => {
        const contextId = isolatedContextId || undefined;
        if (contextId && !initializedFixtureContexts.has(contextId)) {
          const setup = await pageClient.send('Runtime.evaluate', { contextId, expression: `(() => {
            let id = 0;
            const pending = new Map();
            const request = (operation, value) => new Promise((resolve, reject) => {
              const key = ++id;
              pending.set(key, { resolve, reject });
              globalThis.__fixtureStorageRequest(JSON.stringify({ id: key, operation, value }));
            });
            globalThis.__fixtureStorageResolve = (key, ok, value) => {
              const call = pending.get(key);
              pending.delete(key);
              if (call) (ok ? call.resolve : call.reject)(value);
            };
            globalThis.__fixtureStorageGet = (value, cb) => {
              const result = request('get', value);
              if (cb) result.then(cb);
              return result;
            };
            globalThis.__fixtureStorageSet = value => request('set', value);
            return true;
          })()` });
          if (setup.exceptionDetails) throw new Error('Cannot initialize trusted fixture storage bridge');
          initializedFixtureContexts.add(contextId);
        }
        return pageClient.send('Runtime.evaluate', { expression: expr, contextId, returnByValue: true, awaitPromise });
      };
      const isolation = await evalInIsolated(`(async () => {
        const safe = await chrome.runtime.sendMessage({ type: 'READ_STATE', keys: ['settings'] });
        let directBlocked = false;
        try { await chrome.storage.local.get('promptcraft_settings'); }
        catch { directBlocked = true; }
        return { directBlocked, safe: safe.success && !Object.keys(safe.state.settings).some(key => /apiKey/i.test(key)) };
      })()`, true);
      if (!isolation.result.value?.directBlocked || !isolation.result.value?.safe) {
        throw new Error('Content script could access trusted storage or received credential fields.');
      }
      console.log('✓ Content-script direct storage access blocked; UI settings relay contains no API keys');

      // Helper to open the in-page modal via the service worker command route
      const openModalViaSwCommand = async (urlFragment) => {
        await evalInIsolated(`chrome.runtime.sendMessage({ type: 'GET_STATUS' }).catch(() => {})`, true);
        let activeSw = swClient;
        const probeSw = async client => {
          if (!client) return false;
          try {
            await client.send('Runtime.evaluate', { expression: '1 + 1', returnByValue: true });
            return true;
          } catch {
            return false;
          }
        };
        if (!(await probeSw(activeSw))) {
          const targetsRes = await cdpFetch('/json/list');
          const targets = await targetsRes.json();
          const sw = targets.find(t => t.type === 'service_worker' && t.url.includes('background/service-worker.js'));
          if (!sw?.webSocketDebuggerUrl) throw new Error('Service worker target unavailable for modal open command');
          activeSw = await createCdpClient(sw.webSocketDebuggerUrl);
          await activeSw.send('Runtime.enable');
          swClient = activeSw;
        }
        await activeSw.send('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: `(async () => {
            const tabs = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
            const tab = tabs.find(t => (t.url || '').includes(${JSON.stringify(urlFragment)})) || tabs[0];
            if (!tab?.id) throw new Error('No matching test tab found');
            const reply = await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_OPTIMIZER_MODAL', payload: { fromShortcut: true } });
            if (reply?.opened !== true) throw Error('In-page modal did not acknowledge successful opening');
            return tab.id;
          })()`
        });
      };

      // Focus the textarea to verify ONLY the floating star button renders (no Optimize pill)
      console.log('→ Focusing chat textarea #prompt-textarea...');
      await pageClient.send('Runtime.evaluate', {
        expression: `
          const ta = document.getElementById('prompt-textarea');
          ta.value = 'build a rest api in go';
          ta.focus();
        `
      });
      await sleep(400);

      // Verify legacy Optimize pill does NOT exist and floating star button sits on the far right
      const starOnlyCheck = await evalInIsolated(`
        (() => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const legacyPill = shadow.querySelector('#pc-trigger, .pc-trigger-pill');
          const star = shadow.querySelector('#pc-star-btn');
          const ta = document.getElementById('prompt-textarea');
          const sRect = star.getBoundingClientRect();
          const taRect = ta.getBoundingClientRect();
          return {
            hasLegacyPill: Boolean(legacyPill),
            starDisplay: star.style.display,
            starHasSvg: Boolean(star.querySelector('svg')),
            starOnFarRight: sRect.left >= taRect.right - 2,
            starInViewport: sRect.right <= window.innerWidth && sRect.bottom <= window.innerHeight && sRect.left >= 0 && sRect.top >= 0
          };
        })()
      `);
      const sc = starOnlyCheck.result.value;
      console.log(`✓ Floating Star Button Only (no legacy Optimize pill): display="${sc.starDisplay}", hasLegacyPill=${sc.hasLegacyPill} (farRight=${sc.starOnFarRight})`);
      if (sc.hasLegacyPill || sc.starDisplay !== 'flex' || !sc.starHasSvg || !sc.starOnFarRight || !sc.starInViewport) {
        throw new Error(`Star-only placement assertion failed: ${JSON.stringify(sc)}`);
      }

      // Capture-phase scroll listener must hide star button when textarea scrolls out of view
      const scrollStarCheck = await pageClient.send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
          const scroller = document.getElementById('chat-scroller');
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const star = shadow.querySelector('#pc-star-btn');
          scroller.scrollTop = 450;
          await new Promise(r => setTimeout(r, 250));
          const starScrolledOut = star.style.display;
          scroller.scrollTop = 0;
          await new Promise(r => setTimeout(r, 250));
          const starScrolledBack = star.style.display;
          return { starScrolledOut, starScrolledBack };
        })()`
      });
      const ssc = scrollStarCheck.result.value;
      if (ssc.starScrolledOut !== 'none' || ssc.starScrolledBack !== 'flex') {
        throw new Error(`Floating star button did not hide/restore on container scroll: ${JSON.stringify(ssc)}`);
      }
      console.log('✓ Floating star button hides when target scrolls offscreen and returns on scroll back');

      // Star button must follow the chat box, never a credential field.
      const sensitiveCheck = await pageClient.send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
          const out = {};
          for (const id of ['login-password', 'login-token']) {
            document.getElementById(id).focus();
            await new Promise(r => setTimeout(r, 300));
            const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
            out[id] = {
              star: shadow.querySelector('#pc-star-btn').style.display
            };
          }
          document.getElementById('prompt-textarea').focus();
          await new Promise(r => setTimeout(r, 400));
          return out;
        })()`
      });
      console.log('✓ Star button display after focusing sensitive fields:', sensitiveCheck.result.value);
      for (const [id, st] of Object.entries(sensitiveCheck.result.value)) {
        if (st.star !== 'none') throw new Error(`Star button stayed visible on sensitive field #${id}: ${JSON.stringify(st)}`);
      }

      // Clicking star when the draft is empty gives friendly feedback without opening the modal
      const emptyStarRes = await evalInIsolated(`(async () => {
        const ta = document.getElementById('prompt-textarea');
        const prev = ta.value;
        ta.value = '   ';
        const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
        shadow.querySelector('#pc-star-btn').dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        await new Promise(r => setTimeout(r, 150));
        const modalOpen = shadow.querySelector('.pc-backdrop').classList.contains('is-open');
        const toastText = shadow.querySelector('#pc-toast').textContent.trim();
        ta.value = prev;
        ta.focus();
        await new Promise(r => setTimeout(r, 150));
        return { modalOpen, toastText };
      })()`, true);
      if (emptyStarRes.result.value.modalOpen || !/Type a prompt/i.test(emptyStarRes.result.value.toastText)) {
        throw new Error(`Empty-draft star click behaved unexpectedly: ${JSON.stringify(emptyStarRes.result.value)}`);
      }
      console.log('✓ Shift-clicking star button with empty draft prompts cleanly without opening modal');

      // Open the modal via OPEN_OPTIMIZER_MODAL command (Alt+O / Context menu path)
      console.log('→ Opening optimizer modal via OPEN_OPTIMIZER_MODAL command...');
      await openModalViaSwCommand('/chat');
      await sleep(400);

      // Verify modal opened and pre-filled with textarea value
      const modalCheck = await evalInIsolated(`
        (() => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const backdrop = shadow.querySelector('.pc-backdrop');
          const rawInput = shadow.querySelector('#pc-raw-input');
          const root = shadow.querySelector('.pc-root');
          const cs = getComputedStyle(root);
          return {
            isOpen: backdrop.classList.contains('is-open'),
            prefilled: rawInput.value,
            theme: root.getAttribute('data-theme'),
            accent: cs.getPropertyValue('--accent').trim()
          };
        })()
      `);
      console.log(`✓ In-Page Modal Opened: active=${modalCheck.result.value.isOpen}, prefilled="${modalCheck.result.value.prefilled}"`);

      // Privacy regression: exercise actual Chrome storage and runtime messaging
      // without real provider traffic or account data. Read the private snapshot
      // only through a trusted extension page, separately from host-page storage.
      const draftMarker = 'SYNTHETIC_UNSENT_PRIVATE_DRAFT_42';
      const readDrafts = async () => {
        const r = await optionsClient.send('Runtime.evaluate', { expression: `(async () =>
          Object.entries(await chrome.storage.session.get(null)).filter(([key]) => key.startsWith('pc_private_draft_v1:')))()`,
          awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails || !Array.isArray(r.result.value)) throw Error('Cannot inspect private draft session fixture');
        return r.result.value;
      };
      const waitForDraft = async (predicate, label) => {
        for (let i = 0; i < 60; i++) {
          if (await predicate()) return;
          await sleep(100);
        }
        throw Error('Draft privacy regression: ' + label);
      };
      const draftUI = async expression => {
        const r = await evalInIsolated(`(() => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const raw = shadow.querySelector('#pc-raw-input');
          const bar = shadow.querySelector('#pc-draft-recovery');
          ${expression}
        })()`);
        if (r.exceptionDetails) throw Error('Draft recovery UI fixture failed');
        return r.result.value;
      };
      await pageClient.send('Page.bringToFront');
      await draftUI("raw.focus(); raw.select(); return true;");
      await pageClient.send('Input.insertText', {text:draftMarker});
      // A site can change live DOM, but a synthetic event or change during
      // debounce must not replace the captured genuine edit in private storage.
      await pageClient.send('Runtime.evaluate', {
        expression: `(() => {
          const raw = document.getElementById('promptcraft-root-host').shadowRoot.querySelector('#pc-raw-input');
          raw.value = 'HOST_SYNTHETIC_TAMPER';
          raw.dispatchEvent(new Event('input', {bubbles:true}));
        })()`
      });
      await waitForDraft(async () => (await readDrafts()).some(([,v]) => v.text === draftMarker), 'autosave did not reach trusted session storage');
      const hostDraftCheck = await pageClient.send('Runtime.evaluate', {
        expression: `[sessionStorage,localStorage].some(storage => JSON.stringify(Object.entries(storage)).includes(${JSON.stringify(draftMarker)}))`,
        returnByValue: true
      });
      if (hostDraftCheck.result.value !== false) throw Error('Unsent draft exposed to host Web Storage');
      const persistentDraftCheck = await optionsClient.send('Runtime.evaluate', {
        expression: `(async () => JSON.stringify(await chrome.storage.local.get(null)).includes(${JSON.stringify(draftMarker)}))()`,
        awaitPromise:true, returnByValue:true
      });
      if (persistentDraftCheck.result.value !== false) throw Error('Unsent draft reached persistent extension storage');
      const draftBoundary = await evalInIsolated(`(async () => {
        let blocked = false;
        try { await chrome.storage.session.get(null); } catch { blocked = true; }
        const wrongRoute = await chrome.runtime.sendMessage({ type:'DRAFT_LOAD', page:location.origin+'/other-conversation' });
        return { blocked, wrongRouteRejected: wrongRoute?.success === false };
      })()`, true);
      if (!draftBoundary.result.value?.blocked || !draftBoundary.result.value?.wrongRouteRejected) {
        throw Error('Draft session storage boundary or route authorization failed');
      }
      // An actual second tab with the same URL must not recover this tab's draft.
      const draftTab = await (await cdpFetch('/json/new', {method:'PUT'})).json();
      const draftTabClient = await createCdpClient(draftTab.webSocketDebuggerUrl);
      let draftTabContext = null;
      draftTabClient.onEvent(event => {
        if (event.method === 'Runtime.executionContextCreated' && event.params.context.auxData?.isDefault === false && event.params.context.name === 'PromptOptimizer') {
          draftTabContext = event.params.context.id;
        }
      });
      try {
        await draftTabClient.send('Runtime.enable');
        await draftTabClient.send('Page.enable');
        await draftTabClient.send('Page.navigate', {url:fixtureUrl('127.0.0.1','/chat')});
        await waitForDraft(async () => draftTabContext !== null, 'second-tab content script not available');
        const secondTab = await draftTabClient.send('Runtime.evaluate', {contextId:draftTabContext,
          expression:`chrome.runtime.sendMessage({type:'DRAFT_LOAD',page:location.origin+location.pathname})`,
          awaitPromise:true, returnByValue:true});
        if (secondTab.result.value?.success !== true || secondTab.result.value?.snapshot !== null) {
          throw Error('Draft read crossed browser tabs');
        }
        const saved = await draftTabClient.send('Runtime.evaluate', {contextId:draftTabContext,
          expression:`chrome.runtime.sendMessage({type:'DRAFT_SAVE',page:location.origin+location.pathname,text:'SYNTHETIC_SECOND_TAB_DRAFT'})`,
          awaitPromise:true, returnByValue:true});
        if (saved.result.value?.success !== true) throw Error('Second-tab draft save failed');
        await waitForDraft(async () => (await readDrafts()).some(([,v]) => v.text === 'SYNTHETIC_SECOND_TAB_DRAFT'), 'second-tab draft not stored');
      } finally {
        draftTabClient.close();
        await cdpFetch('/json/close/' + draftTab.id);
      }
      await waitForDraft(async () => {
        const drafts = await readDrafts();
        return drafts.some(([,v]) => v.text === draftMarker) && !drafts.some(([,v]) => v.text === 'SYNTHETIC_SECOND_TAB_DRAFT');
      }, 'closing second tab did not clear only its own draft');
      await pageClient.send('Page.bringToFront');
      // Same-document navigation must not attach the old modal to a new route.
      await pageClient.send('Runtime.evaluate', {expression:"history.pushState({}, '', '/other-conversation');"});
      await waitForDraft(() => draftUI("return !shadow.querySelector('.pc-backdrop').classList.contains('is-open');"), 'SPA route change did not close old modal');
      let newRouteStatus = 'no response';
      await waitForDraft(async () => {
        const differentRoute = await evalInIsolated(`chrome.runtime.sendMessage({type:'DRAFT_LOAD',page:location.origin+location.pathname})`,true);
        const reply = differentRoute.result.value;
        newRouteStatus = reply?.reason || (reply?.success ? 'accepted' : 'no success');
        if (reply?.snapshot != null) throw Error('Draft crossed same-tab SPA route');
        return reply?.success === true && reply.snapshot === null;
      }, 'new SPA route was never authorized').catch(error => { throw Error(error.message + ' (last reply: ' + newRouteStatus + ')'); });
      console.log('✓ Live SPA route authorized after same-document navigation:', newRouteStatus);
      const hiddenDraft = await pageClient.send('Runtime.evaluate', {
        expression: "document.getElementById('promptcraft-root-host').shadowRoot.querySelector('#pc-raw-input').value",
        returnByValue:true
      });
      if (hiddenDraft.result.value !== '') throw Error('Closed modal retains raw draft text in host-readable DOM');
      await pageClient.send('Runtime.evaluate', {expression:"history.replaceState({}, '', '/chat');"});
      const trustedDraftClick = async selector => {
        const point = await draftUI(`const button=shadow.querySelector(${JSON.stringify(selector)});
          button.scrollIntoView({block:'nearest'}); const r=button.getBoundingClientRect();
          return r.width&&r.height?{x:r.left+r.width/2,y:r.top+r.height/2}:null;`);
        if (!point) throw Error('Draft recovery button not hit-testable: ' + selector);
        await pageClient.send('Input.dispatchMouseEvent',{...point,type:'mousePressed',button:'left',clickCount:1});
        await pageClient.send('Input.dispatchMouseEvent',{...point,type:'mouseReleased',button:'left',clickCount:1});
      };
      const hostDraftClick = selector => pageClient.send('Runtime.evaluate', {expression:
        `document.getElementById('promptcraft-root-host').shadowRoot.querySelector(${JSON.stringify(selector)}).click()`});
      await openModalViaSwCommand('/chat');
      await waitForDraft(() => draftUI('return !bar.hidden;'), 'restore offer not shown');
      await hostDraftClick('#pc-draft-restore-btn');
      if (await draftUI('return raw.value;') === draftMarker || !(await draftUI('return !bar.hidden;'))) {
        throw Error('Host synthetic click revealed private draft');
      }
      await trustedDraftClick('#pc-draft-restore-btn');
      await waitForDraft(async () => (await draftUI('return raw.value;')) === draftMarker, 'trusted restore did not restore saved text');
      await draftUI("shadow.querySelector('#pc-close-btn').click(); return true;");
      await openModalViaSwCommand('/chat');
      await waitForDraft(() => draftUI('return !bar.hidden;'), 'second restore offer not shown');
      await hostDraftClick('#pc-draft-dismiss-btn');
      if (!(await draftUI('return !bar.hidden;')) || !(await readDrafts()).some(([,v])=>v.text===draftMarker)) {
        throw Error('Host synthetic click dismissed private draft');
      }
      await trustedDraftClick('#pc-draft-dismiss-btn');
      await waitForDraft(async () => !(await readDrafts()).some(([,v]) => v.text === draftMarker), 'dismiss did not delete saved draft');
      if (await draftUI('return !bar.hidden;')) throw Error('Dismiss left recovery offer visible');
      console.log('✓ Private draft browser regression: legacy cleanup, storage boundary, untrusted edits/clicks, tab/SPA isolation, closed DOM, trusted restore and dismiss');

      // The modal header carries the logo (loaded through the web-accessible resource).
      const modalLogo = await evalInIsolated(`
        (() => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const img = shadow.querySelector('.pc-modal__logo');
          return {
            present: Boolean(img),
            loaded: Boolean(img && img.complete && img.naturalWidth > 0),
            title: shadow.querySelector('#pc-modal-title')?.textContent.trim(),
            sub: shadow.querySelector('.pc-modal__subtitle')?.textContent.trim()
          };
        })()
      `);
      console.log('✓ In-page modal brand:', modalLogo.result.value);

      console.log('→ Checking every engine is visible in the in-page engine picker...');
      for (const height of [900, 560]) {
        await pageClient.send('Emulation.setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 1, mobile: false });
        await sleep(250);
        const v = (await evalInIsolated(engineMenuVisibility("document.getElementById('promptcraft-root-host').shadowRoot", '#pc-engine-slot'), true)).result.value;
        if (v.error || v.visible.length !== v.total || v.total !== 6 || !v.visible.includes('freellmapi')) {
          throw new Error(`In-page engine picker at ${height}px hides engines or missing freellmapi: ${JSON.stringify(v)}`);
        }
      }
      await pageClient.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      console.log('✓ In-page engine picker shows all engines at 900px and 560px tall');
      // A long menu in the real shadow-root container exercises native scroll
      // events without changing the shipped options or weakening the existing
      // all-engines-visible acceptance checks.
      await pageClient.send('Page.bringToFront');
      await sleep(350);
      const menuSetup = await evalInIsolated(`(async () => {
        const root = document.getElementById('promptcraft-root-host').shadowRoot;
        const slot = root.querySelector('#pc-engine-slot');
        const trigger = slot.querySelector('.pc-select__trigger');
        const menu = slot.querySelector('.pc-select__menu');
        if (menu.classList.contains('is-open')) trigger.click();
        trigger.scrollIntoView({ block: 'nearest' });
        for (let i = 0; i < 40; i++) {
          const filler = document.createElement('div');
          filler.className = 'fixture-scroll-row';
          filler.style.height = '32px';
          filler.textContent = 'Synthetic scroll row ' + i;
          menu.append(filler);
        }
        await new Promise(r => setTimeout(r, 150));
        trigger.click();
        await new Promise(r => setTimeout(r, 350));
        menu.scrollTop = 0;
        await new Promise(r => setTimeout(r, 150));
        const rect = menu.getBoundingClientRect();
        const x = Math.round(rect.left + rect.width / 2);
        let y = null;
        for (let candidate = Math.max(1, Math.ceil(rect.top + 8)); candidate < Math.min(innerHeight - 1, rect.bottom - 8); candidate += 8) {
          const hit = root.elementFromPoint(x, candidate);
          if (hit && menu.contains(hit)) { y = candidate; break; }
        }
        const wheel = { count: 0, trusted: false };
        menu.addEventListener('wheel', event => { wheel.count++; wheel.trusted ||= event.isTrusted; }, { passive: true });
        menu.__fixtureWheel = wheel;
        return { x, y, scrollable: menu.scrollHeight > menu.clientHeight, initial: menu.scrollTop,
          bounds: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
          client: menu.clientHeight, total: menu.scrollHeight };
      })()`, true);
      const setup = menuSetup.result.value;
      if (!setup?.scrollable || setup.y == null || setup.initial !== 0) throw new Error('Dropdown scroll fixture is not hit-testable: ' + JSON.stringify(setup));
      await pageClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: setup.x, y: setup.y });
      await pageClient.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: setup.x, y: setup.y, deltaX: 0, deltaY: 180 });
      await sleep(400);
      const scrollCheck = await evalInIsolated(`(async () => {
        const root = document.getElementById('promptcraft-root-host').shadowRoot;
        const slot = root.querySelector('#pc-engine-slot');
        const menu = slot.querySelector('.pc-select__menu');
        const before = menu.scrollTop;
        const wheel = menu.__fixtureWheel;
        menu.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('resize'));
        await new Promise(r => setTimeout(r, 200));
        const after = menu.scrollTop;
        const open = menu.classList.contains('is-open');
        menu.querySelectorAll('.fixture-scroll-row').forEach(el => el.remove());
        slot.querySelector('.pc-select__trigger').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { before, after, wheel, open, closed: !menu.classList.contains('is-open') };
      })()`, true);
      const dropdownScrollResult = scrollCheck.result.value;
      if (!dropdownScrollResult || !dropdownScrollResult.wheel?.trusted || dropdownScrollResult.before <= 0 ||
          dropdownScrollResult.after !== dropdownScrollResult.before || !dropdownScrollResult.open ||
          !dropdownScrollResult.closed) throw new Error('Dropdown wheel position or Escape regression: ' + JSON.stringify({setup, result: dropdownScrollResult}));
      console.log('✓ Shadow-root dropdown retains wheel position and closes on Escape');

      const pageAdvanced = await evalInIsolated(`(async () => {
        const root = document.getElementById('promptcraft-root-host').shadowRoot;
        const details = root.querySelector('.pc-advanced');
        if (!details) return false;
        details.open = true;
        const field = details.querySelector('[data-optimization-field="preferredTarget"]');
        const choose = value => { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); };
        choose('claude');
        let ok = false;
        for (let i = 0; i < 40; i++) {
          const safe = await chrome.runtime.sendMessage({ type: 'READ_STATE', keys: ['settings'] });
          if (safe.state?.settings?.preferredTarget === 'claude' && root.querySelector('#pc-target-badge')?.textContent.includes('Claude')) { ok = true; break; }
          await new Promise(r => setTimeout(r, 50));
        }
        choose('');
        for (let i = 0; i < 40; i++) {
          const safe = await chrome.runtime.sendMessage({ type: 'READ_STATE', keys: ['settings'] });
          if (safe.state?.settings?.preferredTarget === '') break;
          await new Promise(r => setTimeout(r, 50));
        }
        details.open = false;
        return ok;
      })()`, true);
      if (!pageAdvanced.result.value) throw new Error('In-page target did not persist or update the badge.');
      console.log('✓ In-page optimization target persisted through the key-free worker');
      console.log('→ Checking Ask me first, page context and saved prompts in the in-page panel...');
      const ipAssist = (await evalInIsolated(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(100); } return null; };
        const root = document.getElementById('promptcraft-root-host').shadowRoot;
        const $ = sel => root.querySelector(sel);
        const out = {};
        $('#pc-ask-btn').click();
        const sheet = await until(() => { const f = $('.pc-clarify'); return f && !f.hidden && f; });
        out.questions = sheet ? sheet.querySelectorAll('.pc-clarify__q').length : 0;
        sheet?.querySelector('[data-act="cancel"]').click();
        await wait(100);
        out.sheetClosed = $('.pc-clarify').hidden;

        const toggle = $('#pc-context-toggle');
        toggle.click();
        await wait(500);
        out.contextSaved = (await __fixtureStorageGet('promptcraft_settings')).promptcraft_settings.includePageContext;
        toggle.click();
        await wait(500);
        out.contextCleared = (await __fixtureStorageGet('promptcraft_settings')).promptcraft_settings.includePageContext;

        $('#pc-library-btn').click();
        const items = await until(() => root.querySelectorAll('.pc-libpick__item').length && root.querySelectorAll('.pc-libpick__item'));
        out.libraryItems = items ? items.length : 0;
        $('.pc-libpick [data-act="close"]').click();
        await wait(100);
        out.libraryClosed = $('.pc-libpick').hidden;
        return out;
      })()`, true)).result.value;
      console.log('  in-page assist:', JSON.stringify(ipAssist));
      if (ipAssist.questions !== 3 || !ipAssist.sheetClosed) throw new Error('In-page Ask me first failed: ' + JSON.stringify(ipAssist));
      if (ipAssist.contextSaved !== true || ipAssist.contextCleared !== false) throw new Error('Page context switch did not persist through the worker: ' + JSON.stringify(ipAssist));
      if (!(ipAssist.libraryItems >= 1) || !ipAssist.libraryClosed) throw new Error('In-page saved prompts failed: ' + JSON.stringify(ipAssist));
      console.log('✓ In-page: Ask me first, page context and saved prompts behave');
      if (!modalLogo.result.value.loaded) throw new Error('In-page modal logo did not load (is assets/logo.png web-accessible?)');
      if (modalLogo.result.value.title !== 'PromptOptimizer') throw new Error('In-page modal title is wrong: ' + modalLogo.result.value.title);

      // Switch to the newly created "Security Auditor" custom framework tab
      console.log('→ Switching to custom "Security Auditor" tab in the in-page modal...');
      const tabSwitched = await evalInIsolated(`
        (() => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const customTab = Array.from(shadow.querySelectorAll('.pc-segmented__item')).find(t => t.textContent.includes('Security Auditor'));
          if (!customTab) return { found: false };
          customTab.click();
          return {
            found: true,
            name: customTab.textContent.trim(),
            selected: customTab.getAttribute('aria-selected'),
            tabindex: customTab.getAttribute('tabindex'),
            status: shadow.querySelector('#pc-footer-status')?.textContent || '',
            autoOptimized: !shadow.querySelector('#pc-result-text')?.hidden
          };
        })()
      `);
      console.log('✓ In-Page Tab Switch:', tabSwitched.result.value);
      const tsv = tabSwitched.result.value;
      if (!tsv.found || tsv.selected !== 'true' || tsv.tabindex !== '0' || tsv.autoOptimized) {
        throw new Error(`In-page tab switch assertion failed: ${JSON.stringify(tsv)}`);
      }

      // In-page design picker: the modal header carries the same compact menu.
      console.log('→ Testing the design picker in the In-Page Modal...');
      const inPageThemeRes = await evalInIsolated(`
        (async () => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const root = shadow.querySelector('.pc-root');
          const slot = shadow.querySelector('#pc-theme-slot .pc-select');
          if (!slot) return { error: 'Design picker not mounted in shadow DOM' };
          const before = root.getAttribute('data-theme');
          slot.querySelector('.pc-select__trigger').click();
          await new Promise(r => setTimeout(r, 80));
          slot.querySelector('.pc-select__option[data-value="manuscript"]').click();
          await new Promise(r => setTimeout(r, 200));
          const cs = getComputedStyle(root);
          return {
            before,
            after: root.getAttribute('data-theme'),
            accent: cs.getPropertyValue('--accent').trim(),
            font: cs.getPropertyValue('--font-sans').trim().slice(0, 24),
            options: slot.querySelectorAll('.pc-select__option').length
          };
        })()
      `, true);
      console.log('✓ In-Page Modal design picker:', inPageThemeRes.result.value);
      const ip = inPageThemeRes.result.value;
      if (ip.error) throw new Error(`In-page design picker missing: ${JSON.stringify(ip)}`);
      if (ip.options !== DESIGN_COUNT) throw new Error(`In-page picker should list ${DESIGN_COUNT} designs, found ${ip.options}`);
      if (ip.after !== 'manuscript' || ip.accent.toUpperCase() !== '#8C2F2B') {
        throw new Error(`In-page design did not apply: ${JSON.stringify(ip)}`);
      }
      const persistedInPage = await evalInIsolated(`
        new Promise(r => setTimeout(() =>
          __fixtureStorageGet('promptcraft_settings', x => r(x.promptcraft_settings.theme)), 400))
      `, true);
      if (persistedInPage.result.value !== 'manuscript') {
        throw new Error('In-page design pick was not persisted through the worker: ' + persistedInPage.result.value);
      }
      console.log('✓ In-page design pick persisted through the service worker');

      // Click Optimize with the offline engine
      console.log('→ Clicking "Optimize"...');
      const optClickRes = await evalInIsolated(`
        (() => {
          try {
            const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
            const engine = shadow.querySelector('#pc-engine-slot .pc-select');
            engine.querySelector('.pc-select__trigger').click();
            engine.querySelector('.pc-select__option[data-value="offline"]').click();
            const btn = shadow.querySelector('#pc-optimize-btn');
            const inputVal = shadow.querySelector('#pc-raw-input').value;
            btn.click();
            return { inputVal, engine: engine.dataset.value, btnDisabled: btn.disabled, btnText: btn.textContent.trim() };
          } catch(e) {
            return { error: e.message, stack: e.stack };
          }
        })()
      `);
      console.log('→ Click diagnostic:', optClickRes.result.value);

      /* Wait until the run settles, then assert on the outcome.
         A failed optimization writes its message into #pc-placeholder and leaves
         #pc-result-text empty, so "0 chars" is ambiguous — it means either "still
         running" or "threw an error". Previously this logged a ✓ unconditionally
         and let the failure surface two steps later as a confusing textarea
         mismatch. Wait for a terminal state, report which one, and fail here. */
      let shadowResult = '';
      let lastState = null;
      for (let w = 0; w < 40; w++) {
        await sleep(250);
        const checkRes = await evalInIsolated(`
          (() => {
            const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
            const resText = shadow.querySelector('#pc-result-text')?.textContent || '';
            const placeholder = shadow.querySelector('#pc-placeholder')?.textContent || '';
            const status = shadow.querySelector('#pc-footer-status')?.textContent || '';
            const busy = Boolean(shadow.querySelector('#pc-optimize-btn')?.disabled);
            return { resText, placeholder, status, busy };
          })()
        `);
        lastState = checkRes.result.value;
        if (lastState?.resText && lastState.resText.length > 50) {
          shadowResult = lastState.resText;
          break;
        }
        // Settled with no result => it failed. Stop early and report the reason.
        if (lastState && !lastState.busy && /failed|error/i.test(lastState.status || '')) break;
      }
      if (shadowResult) {
        console.log(`✓ Result generated in in-page modal (${shadowResult.length} chars)`);
      } else {
        /* Distinguish "the round-trip hangs" from "the round-trip failed".
           A Manifest V3 worker is evicted after ~30s idle, and this step runs
           minutes into the suite, so a hang here usually means the worker was
           not woken to answer. Ask Chrome directly which case we are in. */
        let swAlive = null;
        try {
          const listRes = await cdpFetch('/json/list');
          const targets = await listRes.json();
          swAlive = targets.some(t => String(t.type).includes('service_worker'));
        } catch (err) {
          swAlive = `probe failed: ${err.message}`;
        }
        console.log('✗ In-page optimization produced no result.');
        console.log('  Final in-page state:', lastState);
        console.log('  Service worker target present:', swAlive);
        throw new Error(
          'In-page modal produced no output. ' +
          `status=${JSON.stringify(lastState?.status)} busy=${lastState?.busy} ` +
          `swTarget=${swAlive} ` +
          `placeholder=${JSON.stringify((lastState?.placeholder || '').slice(0, 300))}`
        );
      }

      // Test in-page inline output editing, Undo revert, and custom refine bar state
      console.log('→ Testing In-Page Modal inline editing and Undo...');
      const inPageEditUndo = await evalInIsolated(`
        (async () => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const resEl = shadow.querySelector('#pc-result-text');
          const orig = resEl.textContent;
          const customForm = shadow.querySelector('.pc-assist__custom');
          const customHiddenForOffline = customForm ? customForm.hidden : false;
          const ce = resEl.getAttribute('contenteditable');
          resEl.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'x' }));
          resEl.textContent = 'Inline shadow DOM manual edit';
          resEl.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(r => setTimeout(r, 150));
          const editedStatus = shadow.querySelector('#pc-footer-status')?.textContent || '';
          const undoBtn = shadow.querySelector('[data-act="undo"]');
          const undoVisible = Boolean(undoBtn) && !undoBtn.hidden;
          undoBtn?.click();
          await new Promise(r => setTimeout(r, 150));
          return {
            customExists: Boolean(customForm),
            customHiddenForOffline,
            ce,
            editedStatus,
            undoVisible,
            revertedMatchesOrig: resEl.textContent === orig,
            revertedStatus: shadow.querySelector('#pc-footer-status')?.textContent || ''
          };
        })()
      `, true);
      const ipe = inPageEditUndo.result.value;
      if (
        !ipe.customExists ||
        !ipe.customHiddenForOffline ||
        ipe.ce !== 'plaintext-only' ||
        ipe.editedStatus !== 'Edited' ||
        !ipe.undoVisible ||
        !ipe.revertedMatchesOrig ||
        ipe.revertedStatus !== 'Reverted change'
      ) {
        throw new Error(`In-page inline edit / Undo failed: ${JSON.stringify(ipe)}`);
      }
      console.log('✓ In-page modal inline editing and Undo revert verified');

      // Save the in-page result to the library; it goes through the service worker.
      console.log('→ Testing Save to library from the In-Page Modal...');
      const inPageSave = await evalInIsolated(`
        (async () => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const wait = ms => new Promise(r => setTimeout(r, ms));
          shadow.querySelector('#pc-save-btn').click();
          await wait(500);
          const form = shadow.querySelector('#pc-save-slot form');
          if (!form || form.hidden) return { error: 'in-page save sheet did not open' };
          const chips = [...form.querySelectorAll('.pc-labelchip')].map(c => c.dataset.label);
          shadow.querySelector('#pc-save-title').value = 'REST API in Go';
          shadow.querySelector('#pc-save-labels').value = 'backend';
          form.requestSubmit();
          await wait(700);
          const stored = await new Promise(r =>
            __fixtureStorageGet('promptcraft_library', x => r(x.promptcraft_library || [])));
          return {
            chips,
            closed: form.hidden,
            titles: stored.map(e => e.title),
            labels: stored.find(e => e.title === 'REST API in Go')?.labels,
            original: stored.find(e => e.title === 'REST API in Go')?.original
          };
        })()
      `, true);
      const ips = inPageSave.result.value;
      console.log('✓ In-page save result:', ips);
      if (ips.error) throw new Error(ips.error);
      if (!ips.chips.includes('code')) throw new Error('In-page sheet did not offer existing labels: ' + JSON.stringify(ips.chips));
      if (!ips.closed || !ips.titles.includes('REST API in Go') || !ips.titles.includes('CSV parser script')) {
        throw new Error('In-page save did not land in the library: ' + JSON.stringify(ips));
      }
      if (JSON.stringify(ips.labels) !== JSON.stringify(['backend']) || ips.original !== 'build a rest api in go') {
        throw new Error('In-page save lost its labels or original draft: ' + JSON.stringify(ips));
      }

      // The modal's output box must show the whole result too, not stop at a fixed height.
      await pageClient.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      const modalLayout = await evalInIsolated(`
        (async () => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const out = shadow.querySelector('#pc-result-text');
          const keep = out.textContent;
          out.textContent = Array.from({ length: 60 }, (_, i) => 'Line ' + (i + 1) + ' of a long optimized prompt that keeps going.').join('\\n');
          await new Promise(r => setTimeout(r, 200));
          const body = shadow.querySelector('.pc-modal__body');
          body.scrollTop = body.scrollHeight;
          const boxEl = shadow.querySelector('.pc-modal__outbox');
          const box = boxEl.getBoundingClientRect();
          const text = out.getBoundingClientRect();
          const foot = shadow.querySelector('.pc-modal__footer').getBoundingClientRect();
          const result = {
            boxHeight: Math.round(box.height),
            textHeight: Math.round(text.height),
            gapToFooter: Math.round(foot.top - box.bottom),
            boxScrollsInside: boxEl.scrollHeight > boxEl.clientHeight + 1,
            footerInView: foot.bottom <= innerHeight + 1
          };
          out.textContent = keep;
          return result;
        })()
      `, true);
      const ml = modalLayout.result.value;
      console.log('  in-page modal layout:', ml);
      if (ml.gapToFooter < 0) throw new Error('In-page output box overlaps the footer: ' + JSON.stringify(ml));
      if (ml.boxScrollsInside) throw new Error('In-page output box has an inner scrollbar: ' + JSON.stringify(ml));
      if (ml.boxHeight < ml.textHeight) throw new Error('In-page box is shorter than its text: ' + JSON.stringify(ml));
      if (ml.boxHeight <= 240) throw new Error('In-page output box is still capped at its old 240px: ' + JSON.stringify(ml));
      if (!ml.footerInView) throw new Error('In-page footer (Save / Copy / Insert) is out of reach: ' + JSON.stringify(ml));
      console.log('✓ The in-page output box shows the whole result and runs down to the footer');

      // Click "Insert into Chat"
      console.log('→ Clicking "Insert into Chat"...');
      const clickRes = await evalInIsolated(`
        (() => {
          try {
            const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
            const btn = shadow.querySelector('#pc-insert-btn');
            btn.click();
            return { clicked: true };
          } catch(e) {
            return { error: e.message };
          }
        })()
      `);
      console.log('→ Insert click return:', clickRes.result.value);
      await sleep(500);

      // Verify that the host page's textarea now contains the custom elevated prompt!
      const finalTaCheck = await pageClient.send('Runtime.evaluate', {
        expression: 'document.getElementById("prompt-textarea").value'
      });
      const finalVal = finalTaCheck.result.value || '';
      if (finalVal.includes('SECURITY REVIEW AUDIT') && finalVal.includes('build a rest api in go')) {
        console.log('✓ Successfully replaced chat textarea with the custom elevated prompt!');
        console.log('  New textarea preview:\n  ' + finalVal.split('\n').slice(0, 4).join('\n  '));
      } else {
        throw new Error('Chat textarea was not updated with custom prompt. Value: ' + finalVal);
      }

      // Test far-right Star button quick auto-enhance in-place using preconfigured settings + Undo toast
      console.log('→ Testing far-right Star button auto-enhance with preconfigured setup and Undo...');
      const quickStarRes = await evalInIsolated(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(100); } return null; };
        const stored = await __fixtureStorageGet('promptcraft_settings');
        await __fixtureStorageSet({
          promptcraft_settings: { ...stored.promptcraft_settings, preferredEngine: 'offline', preferredFramework: 'rtf' }
        });

        const ta = document.getElementById('prompt-textarea');
        const originalDraft = 'plan a weekend hiking trip';
        ta.value = originalDraft;
        ta.focus();
        await wait(200);

        const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
        const star = shadow.querySelector('#pc-star-btn');
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));

        const replaced = await until(() => ta.value !== originalDraft && ta.value.includes(originalDraft));
        const modalWasOpened = shadow.querySelector('.pc-backdrop').classList.contains('is-open');
        const enhancedValue = ta.value;
        const toastEl = shadow.querySelector('#pc-toast');
        const undoBtn = shadow.querySelector('.pc-toast__action');
        const toastShown = toastEl.classList.contains('is-visible') && Boolean(undoBtn);
        const toastText = toastEl.textContent.trim();

        undoBtn?.click();
        await wait(150);
        const restoredValue = ta.value;

        return { replaced: Boolean(replaced), modalWasOpened, enhancedValue, toastShown, toastText, restoredValue, originalDraft };
      })()`, true);
      const qsr = quickStarRes.result.value;
      if (
        !qsr.replaced ||
        qsr.modalWasOpened ||
        !/### Role[\s\S]*### Task[\s\S]*### Format/i.test(qsr.enhancedValue) ||
        !qsr.enhancedValue.includes(qsr.originalDraft) ||
        !qsr.toastShown ||
        qsr.restoredValue !== qsr.originalDraft
      ) {
        throw new Error(`Star quick-enhance / Undo check failed: ${JSON.stringify(qsr)}`);
      }
      console.log(`✓ Star button auto-enhanced draft in-place via preconfigured RTF+offline without opening modal, then Undo restored original`);

      // Verify the same selection and undo path that a user invokes from the star.
      const partialEdit = await evalInIsolated(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async fn => {
          for (let i=0; i<80; i++) { if(fn()) return true; await wait(50); }
          return false;
        };
        const ta = document.getElementById('prompt-textarea');
        const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
        const find = selector => shadow.querySelector(selector);
        const selected='Please write a report';
        ta.value='Before '+selected+' after';
        ta.focus();
        ta.setSelectionRange(7,7+selected.length);
        await wait(150);
        find('#pc-star-btn').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
        if (!await until(()=>!find('#pc-quick-menu').hidden)) return 'menu did not open';
        const shorten=[...shadow.querySelectorAll('#pc-quick-menu button')].find(b=>b.textContent==='Shorten');
        if (!shorten) return 'no Shorten action';
        shorten.click();
        if (!await until(()=>find('#pc-result-text').textContent==='Write a report' && !find('#pc-insert-btn').disabled)) return 'rewrite unavailable';
        if (find('#pc-raw-input').value!==selected) return 'incorrect selection';
        find('#pc-review [data-tab=compare]').click();
        if (!find('#pc-review del')) return 'no removal in comparison';
        find('#pc-insert-btn').click();
        if (!await until(()=>ta.value==='Before Write a report after')) return 'selection lost';
        await wait(550);
        ta.value+='!';
        ta.dispatchEvent(new Event('input',{bubbles:true}));
        find('.pc-toast__action')?.click();
        return ta.value;
      })()`, true);
      if (partialEdit.result.value !== 'Before Write a report after!') {
        throw new Error('Selection or guarded undo failed: '+JSON.stringify(partialEdit.result));
      }
      console.log('✓ Menu, word comparison, replacement and guarded undo preserve surrounding edits');

      // Test composer-shell anchoring (clears internal Send button, skips hidden backing textarea, enhances contenteditable)
      console.log('→ Testing content script composer-shell anchoring and contenteditable quick enhance on /composer...');
      isolatedContextId = null;
      await pageClient.send('Page.navigate', { url: fixtureUrl('127.0.0.1', '/composer') });
      for (let i = 0; i < 30 && !isolatedContextId; i++) await sleep(100);
      if (!isolatedContextId) throw Error('Composer content script did not load');
      const ceCheck = await evalInIsolated(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(100); } return null; };
        const ce = await until(() => document.getElementById('ce-input'));
        const star = await until(() => document.getElementById('promptcraft-root-host')?.shadowRoot?.querySelector('#pc-star-btn'));
        if (!ce || !star) throw Error('Composer or star button did not mount');
        const shadow = star.getRootNode();
        ce.textContent = 'draft a launch announcement';
        ce.dispatchEvent(new InputEvent('input', { bubbles: true }));
        await until(() => star.style.display === 'flex' && star.getBoundingClientRect().width > 0);
        const sRect = star.getBoundingClientRect();
        const sendRect = document.getElementById('send-btn').getBoundingClientRect();
        const shellRect = document.getElementById('composer-shell').getBoundingClientRect();

        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const updated = await until(() => /### Role/i.test(ce.innerText || ce.textContent) && (ce.innerText || ce.textContent).includes('draft a launch announcement'));
        const afterText = ce.innerText || ce.textContent;
        shadow.querySelector('.pc-toast__action')?.click();
        await wait(150);
        const undoneText = (ce.innerText || ce.textContent).trim();

        return {
          starDisplay: star.style.display,
          clearsComposerRightEdge: sRect.left >= shellRect.right - 2,
          clearsSendButton: sRect.left >= sendRect.right,
          updated: Boolean(updated),
          afterLen: afterText.length,
          undoneText
        };
      })()`, true);
      if (ceCheck.exceptionDetails) throw Error(ceCheck.exceptionDetails.exception?.description || ceCheck.exceptionDetails.text);
      const cec = ceCheck.result.value;
      if (
        cec.starDisplay !== 'flex' ||
        !cec.clearsComposerRightEdge ||
        !cec.clearsSendButton ||
        !cec.updated ||
        cec.undoneText !== 'draft a launch announcement'
      ) {
        throw new Error(`Composer-shell / contenteditable quick-enhance failed: ${JSON.stringify(cec)}`);
      }
      console.log('✓ Composer anchor skipped hidden textarea, cleared Send button on far right, and enhanced/undid contenteditable draft');

      // Submit auto-reset on /composer: enhance then click Send clearing composer resets star button to idle
      const ceSubmitReset = await evalInIsolated(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(60); } return null; };
        const ce = document.getElementById('ce-input');
        const sendBtn = document.getElementById('send-btn');
        const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
        const star = shadow.querySelector('#pc-star-btn');
        ce.textContent = 'submit reset check';
        ce.focus();
        await wait(150);
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const becameEnhanced = await until(() => star.dataset.state === 'enhanced');
        ce.textContent = '';
        sendBtn.click();
        const resetIdle = await until(() => star.dataset.state === 'idle' && !star.classList.contains('is-revert'), 2000);
        return { becameEnhanced: Boolean(becameEnhanced), resetIdle: Boolean(resetIdle), finalState: star.dataset.state };
      })()`, true);
      const csr = ceSubmitReset.result.value;
      if (!csr.becameEnhanced || !csr.resetIdle || csr.finalState !== 'idle') {
        throw new Error(`Submit auto-reset check failed: ${JSON.stringify(csr)}`);
      }
      console.log('✓ Send click clearing composer automatically resets star button back to idle');

      // Test Gemini Quill rich-editor behavior (/gemini): multi-line repair->enhance, no paste event, NBSP survival, revert fidelity, layout shift, narrow viewport button clearance, and submit reset
      console.log('→ Testing Gemini Quill composer fixture (/gemini)...');
      isolatedContextId = null;
      await pageClient.send('Page.navigate', { url: fixtureUrl('127.0.0.1', '/gemini') });
      for (let i = 0; i < 40 && !isolatedContextId; i++) await sleep(100);
      await sleep(500);

      const geminiRes = await evalInIsolated(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(50); } return null; };
        const stored = await __fixtureStorageGet('promptcraft_settings');
        const baseSettings = stored.promptcraft_settings || {};
        await __fixtureStorageSet({
          promptcraft_settings: {
            ...baseSettings,
            preferredEngine: 'freellmapi',
            freellmapiApiKey: 'fixture-only',
            freellmapiBaseUrl: '${fixtureUrl('127.0.0.1', '/v1')}',
            preferredFramework: 'rtf',
            quickRepairEnabled: true,
            enableFloatingWidget: true
          }
        });
        await wait(250);

        const shadow = await until(() => document.getElementById('promptcraft-root-host')?.shadowRoot);
        const star = await until(() => shadow.querySelector('#pc-star-btn'));
        const legacyPill = shadow.querySelector('#pc-trigger, .pc-trigger-pill');
        await until(() => star.style.display === 'flex');

        const ql = document.getElementById('ql');
        const sendBtn = document.getElementById('gemini-send');
        const micBtn = document.getElementById('gemini-mic');

        const rectOverlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);

        const starInitialRect = star.getBoundingClientRect();
        const clearsButtonsInitially =
          !rectOverlap(starInitialRect, sendBtn.getBoundingClientRect()) &&
          !rectOverlap(starInitialRect, micBtn.getBoundingClientRect());

        // Populate multi-line draft with blank <p><br></p> paragraph and double space
        const mkP = txt => {
          const p = document.createElement('p');
          if (txt) p.textContent = txt;
          else p.appendChild(document.createElement('br'));
          return p;
        };
        ql.replaceChildren(mkP('helo  gemni'), mkP(''), mkP('pls expln async'));
        ql.focus();
        await wait(150);

        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const enhancedOk = await until(() => star.dataset.state === 'enhanced' && ql.textContent.includes('Explain event loop'));
        await wait(100);
        const enhancedPs = Array.from(ql.querySelectorAll('p')).map(p => p.textContent);
        const enhancedBlankClass = ql.classList.contains('ql-blank');
        const sendEnabledWhenEnhanced = !sendBtn.disabled;

        // Revert via in-button click and check exact multi-line restoration
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const revertedOk = await until(() => star.dataset.state === 'idle');
        await wait(120);
        const revertedParagraphs = Array.from(ql.querySelectorAll('p')).map(p => (p.textContent || '').replace(/\\u00a0/g, ' '));

        // Layout shift without resize: star must move down with composer
        const beforeShiftTop = star.getBoundingClientRect().top;
        const composer = document.getElementById('gemini-composer');
        composer.style.display = 'block';
        composer.style.marginTop = '180px';
        await wait(450);
        const afterShiftTop = star.getBoundingClientRect().top;

        // Submit auto-reset: enhance then click Send clearing back to <p><br></p>
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        await until(() => star.dataset.state === 'enhanced');
        sendBtn.click();
        const resetAfterSubmit = await until(() => star.dataset.state === 'idle' && ql.classList.contains('ql-blank'), 2500);

        return {
          hasLegacyPill: Boolean(legacyPill),
          clearsButtonsInitially,
          enhancedOk: Boolean(enhancedOk),
          enhancedPs,
          enhancedBlankClass,
          sendEnabledWhenEnhanced,
          revertedOk: Boolean(revertedOk),
          revertedParagraphs,
          shiftDeltaTop: Math.round(afterShiftTop - beforeShiftTop),
          resetAfterSubmit: Boolean(resetAfterSubmit)
        };
      })()`, true);

      const pasteEventsCount = (await pageClient.send('Runtime.evaluate', {
        expression: 'window.__pasteEvents',
        returnByValue: true
      })).result.value;

      // Also test narrow viewport (Split / Canvas width) on /gemini to ensure star clears Send and Mic
      await pageClient.send('Emulation.setDeviceMetricsOverride', { width: 720, height: 800, deviceScaleFactor: 1, mobile: false });
      await sleep(400);
      const narrowCheck = await evalInIsolated(`
        (() => {
          const shadow = document.getElementById('promptcraft-root-host').shadowRoot;
          const star = shadow.querySelector('#pc-star-btn');
          const s = star.getBoundingClientRect();
          const send = document.getElementById('gemini-send').getBoundingClientRect();
          const mic = document.getElementById('gemini-mic').getBoundingClientRect();
          const rectOverlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
          return {
            display: star.style.display,
            inViewport: s.left >= 0 && s.top >= 0 && s.right <= window.innerWidth && s.bottom <= window.innerHeight,
            overlapsSend: rectOverlap(s, send),
            overlapsMic: rectOverlap(s, mic)
          };
        })()
      `);
      await pageClient.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(200);

      const gr = geminiRes.result.value;
      const nc = narrowCheck.result.value;
      if (
        gr.hasLegacyPill ||
        !gr.clearsButtonsInitially ||
        !gr.enhancedOk ||
        gr.enhancedBlankClass ||
        !gr.sendEnabledWhenEnhanced ||
        JSON.stringify(gr.enhancedPs) !== JSON.stringify(['### ROLE', 'Senior engineer', '', '### TASK', '1. Explain event loop', '2. Compare promises']) ||
        !gr.revertedOk ||
        JSON.stringify(gr.revertedParagraphs) !== JSON.stringify(['helo  gemni', '', 'pls expln async']) ||
        Math.abs(gr.shiftDeltaTop - 180) > 10 ||
        !gr.resetAfterSubmit ||
        pasteEventsCount !== 0 ||
        nc.display !== 'flex' ||
        !nc.inViewport ||
        nc.overlapsSend ||
        nc.overlapsMic
      ) {
        throw new Error(`Gemini Quill composer check failed: ${JSON.stringify({ gr, pasteEventsCount, nc })}`);
      }
      console.log('✓ Gemini Quill fixture verified: multi-line repair->enhance (0 paste events, NBSP safe), exact <p> revert, layout-shift tracking, narrow-viewport button clearance, and submit reset');

      // Navigate back to /chat and test full two-stage Repair -> Enhance, Alt+Click, in-button Revert, Cancel & Guards
      console.log('→ Testing two-stage Repair -> Enhance pipeline, Alt+Click, in-button Revert, mid-flight Cancel & Snapshot Guards...');
      isolatedContextId = null;
      await pageClient.send('Page.navigate', { url: fixtureUrl('127.0.0.1', '/chat') });
      for (let i = 0; i < 50 && !isolatedContextId; i++) await sleep(100);
      await sleep(500);

      const twoStageRes = await evalInIsolated(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(40); } return null; };
        const stored = await __fixtureStorageGet('promptcraft_settings');
        const baseSettings = stored.promptcraft_settings || {};
        await __fixtureStorageSet({
          promptcraft_settings: {
            ...baseSettings,
            preferredEngine: 'freellmapi',
            freellmapiApiKey: 'fixture-only',
            freellmapiBaseUrl: '${fixtureUrl('127.0.0.1', '/v1')}',
            preferredFramework: 'rtf',
            quickRepairEnabled: true,
            enableFloatingWidget: true
          }
        });
        await wait(250);

        const ta = document.getElementById('prompt-textarea');
        const shadow = await until(() => document.getElementById('promptcraft-root-host')?.shadowRoot);
        const star = await until(() => shadow.querySelector('#pc-star-btn'));
        const toastEl = shadow.querySelector('#pc-toast');
        ta.focus();
        await wait(200);

        // 1. Two-stage Repair -> Enhance + In-Button Revert (enhanced -> idle)
        const typoDraft = 'wrte a tst for lgoin';
        ta.value = typoDraft;
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const enhancedDone = await until(() => star.dataset.state === 'enhanced' && ta.value === 'ENHANCED_MOCK: write a test for login');
        const enhancedState = {
          state: star.dataset.state,
          hasRevertClass: star.classList.contains('is-revert'),
          hasSvg: Boolean(star.querySelector('svg')),
          toastUndo: Boolean(shadow.querySelector('.pc-toast__action')),
          value: ta.value
        };
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true})); // In-button ↩ revert
        const revertedIdle = await until(() => star.dataset.state === 'idle');
        const afterButtonRevert = {
          revertedIdle: Boolean(revertedIdle),
          state: star.dataset.state,
          hasRevertClass: star.classList.contains('is-revert'),
          value: ta.value
        };

        // 2. Alt+Click Repair-Only + In-Button Revert (repaired -> idle)
        ta.value = typoDraft;
        star.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
        const repairOnlyDone = await until(() => star.dataset.state === 'repaired' && ta.value === 'write a test for login');
        const repairOnlyState = {
          done: Boolean(repairOnlyDone),
          state: star.dataset.state,
          hasRevertClass: star.classList.contains('is-revert'),
          hasSvg: Boolean(star.querySelector('svg')),
          toastText: toastEl.textContent.trim(),
          value: ta.value
        };
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true})); // In-button ↩ revert
        await until(() => star.dataset.state === 'idle');
        const repairOnlyReverted = ta.value;

        // 3. Fast Step 1 + Slow Step 2 -> Mid-flight Cancel keeps Step 1 repair in repaired (↩) state -> Revert
        const slowStep2Orig = '__SLOW_STEP2__ helo wrld';
        ta.value = slowStep2Orig;
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const reachedStep2Busy = await until(() =>
          star.dataset.state === 'enhancing' &&
          star.classList.contains('is-busy') &&
          Boolean(star.querySelector('.pc-spinner')) &&
          ta.value === '__SLOW_STEP2__ hello world'
        );
        const valueAtStep2Busy = ta.value;
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true})); // Cancel Step 2 in flight
        const cancelledKeptRepair = await until(() => star.dataset.state === 'repaired' && !star.classList.contains('is-busy'));
        const midCancelToast = toastEl.textContent.trim();
        await wait(150);
        const valueAfterStep2Cancel = ta.value;
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true})); // Revert Step 1 back to original
        await until(() => star.dataset.state === 'idle');
        await wait(200);
        const valueAfterStep1Revert = ta.value;

        // 4. Slow Step 1 Cancel -> resets directly to idle without overwrite
        const slowStep1Orig = '__SLOW_STEP1__ draft';
        ta.value = slowStep1Orig;
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const reachedStep1Busy = await until(() => star.dataset.state === 'repairing' && star.classList.contains('is-busy'));
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const step1CancelIdle = await until(() => star.dataset.state === 'idle' && !star.classList.contains('is-busy'));
        const step1CancelVal = ta.value;

        // 5. Mid-flight composer edit snapshot guard aborts Step 2 overwrite
        await __fixtureStorageSet({
          promptcraft_settings: { ...baseSettings, preferredEngine: 'freellmapi', freellmapiApiKey: 'fixture-only', freellmapiBaseUrl: '${fixtureUrl('127.0.0.1', '/v1')}', quickRepairEnabled: false, enableFloatingWidget: true }
        });
        await wait(120);
        ta.value = '__SLOW_EDIT__ base prompt';
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        await until(() => star.dataset.state === 'enhancing' && star.classList.contains('is-busy'));
        await wait(50);
        ta.value = '__SLOW_EDIT__ base prompt + user typed';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        const snapshotAbortedIdle = await until(() => star.dataset.state === 'idle' && /kept your edit/i.test(toastEl.textContent));
        const snapshotPreservedValue = ta.value;

        // 6. > 8000 char refusal + Clear-composer auto-reset
        await __fixtureStorageSet({
          promptcraft_settings: { ...baseSettings, preferredEngine: 'freellmapi', freellmapiApiKey: 'fixture-only', freellmapiBaseUrl: '${fixtureUrl('127.0.0.1', '/v1')}', quickRepairEnabled: true, enableFloatingWidget: true }
        });
        await wait(120);
        ta.value = 'a'.repeat(8001);
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        await wait(120);
        const overLimitState = {
          state: star.dataset.state,
          toastText: toastEl.textContent.trim(),
          len: ta.value.length
        };

        ta.value = 'reset on clear draft';
        star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
        const readyToClear = await until(() => star.dataset.state === 'enhanced');
        ta.value = '';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        const clearedIdle = await until(() => star.dataset.state === 'idle' && !star.classList.contains('is-revert'));

        // Restore clean offline settings
        await __fixtureStorageSet({
          promptcraft_settings: { ...baseSettings, preferredEngine: 'offline', preferredFramework: 'rtf', quickRepairEnabled: true }
        });

        return {
          enhancedDone: Boolean(enhancedDone),
          enhancedState,
          afterButtonRevert,
          repairOnlyState,
          repairOnlyReverted,
          reachedStep2Busy: Boolean(reachedStep2Busy),
          valueAtStep2Busy,
          cancelledKeptRepair: Boolean(cancelledKeptRepair),
          midCancelToast,
          valueAfterStep2Cancel,
          valueAfterStep1Revert,
          slowStep2Orig,
          reachedStep1Busy: Boolean(reachedStep1Busy),
          step1CancelIdle: Boolean(step1CancelIdle),
          step1CancelVal,
          slowStep1Orig,
          snapshotAbortedIdle: Boolean(snapshotAbortedIdle),
          snapshotPreservedValue,
          overLimitState,
          readyToClear: Boolean(readyToClear),
          clearedIdle: Boolean(clearedIdle)
        };
      })()`, true);
      const tsr = twoStageRes.result.value;
      if (
        !tsr.enhancedDone ||
        tsr.enhancedState.state !== 'enhanced' ||
        !tsr.enhancedState.hasRevertClass ||
        !tsr.enhancedState.hasSvg ||
        !tsr.enhancedState.toastUndo ||
        !tsr.afterButtonRevert.revertedIdle ||
        tsr.afterButtonRevert.state !== 'idle' ||
        tsr.afterButtonRevert.hasRevertClass ||
        tsr.afterButtonRevert.value !== 'wrte a tst for lgoin'
      ) {
        throw new Error(`Two-stage Repair -> Enhance / in-button Revert failed: ${JSON.stringify(tsr)}`);
      }
      if (
        !tsr.repairOnlyState.done ||
        tsr.repairOnlyState.state !== 'repaired' ||
        !tsr.repairOnlyState.hasRevertClass ||
        !tsr.repairOnlyState.hasSvg ||
        !/Typos repaired/i.test(tsr.repairOnlyState.toastText) ||
        tsr.repairOnlyState.value !== 'write a test for login' ||
        tsr.repairOnlyReverted !== 'wrte a tst for lgoin'
      ) {
        throw new Error(`Alt+Click repair-only / revert failed: ${JSON.stringify(tsr)}`);
      }
      if (
        !tsr.reachedStep2Busy ||
        tsr.valueAtStep2Busy !== '__SLOW_STEP2__ hello world' ||
        !tsr.cancelledKeptRepair ||
        !/typo fixes kept/i.test(tsr.midCancelToast) ||
        tsr.valueAfterStep2Cancel !== '__SLOW_STEP2__ hello world' ||
        tsr.valueAfterStep1Revert !== tsr.slowStep2Orig
      ) {
        throw new Error(`Mid-flight Step 2 cancel keeping Step 1 repair failed: ${JSON.stringify(tsr)}`);
      }
      if (
        !tsr.reachedStep1Busy ||
        !tsr.step1CancelIdle ||
        tsr.step1CancelVal !== tsr.slowStep1Orig ||
        !tsr.snapshotAbortedIdle ||
        tsr.snapshotPreservedValue !== '__SLOW_EDIT__ base prompt + user typed' ||
        tsr.overLimitState.state !== 'idle' ||
        !/8001\/8000/.test(tsr.overLimitState.toastText) ||
        !tsr.readyToClear ||
        !tsr.clearedIdle
      ) {
        throw new Error(`Step 1 cancel / snapshot guard / 8000-cap / clear-reset failed: ${JSON.stringify(tsr)}`);
      }
      console.log('✓ Two-stage Repair -> Enhance, Alt+Click, in-button ↩ Revert, mid-flight Cancel, snapshot guard, 8000-char cap, and clear auto-reset verified');


      // Real browser DOM/range/hit-testing using synthetic host markup.
      // No live conversation, no provider request, no production sender bypass.
      const srFixture = await evalInIsolated(`(async () => {
        const sr=await import(chrome.runtime.getURL('shared/suggested-replies-ui.js'));
        const hidden=[...document.body.children].filter(e=>e.id!=='promptcraft-root-host').map(e=>[e,e.style.display]);
        hidden.forEach(([e])=>e.style.display='none');
        const box=document.createElement('div');
        box.style.cssText='position:fixed;inset:0;z-index:1000;background:white;color:black;font:16px sans-serif';
        document.body.append(box);
        const checks=[];
        const fail=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
        const rect=(left,top,right,bottom)=>({left,top,right,bottom});
        const layouts=[
          ['chatgpt.com','main','div','div','data-message-author-role','user','assistant','textarea','id','prompt-textarea','data-testid','stop-button'],
          ['gemini.google.com','chat-window','user-query','model-response',null,null,null,'div','class','ql-editor','aria-label','Stop response'],
          ['claude.ai','main','div','div','data-testid','user-message',null,'div','class','ProseMirror','aria-label','Stop']
        ];
        try {
          for(const [host,rootTag,userTag,assistantTag,roleAttr,userRole,assistantRole,editorTag,editorAttr,editorVal,stopAttr,stopVal] of layouts) {
            box.replaceChildren();
            const root=document.createElement(rootTag);
            root.style.cssText='display:block;position:absolute;left:20px;top:20px;width:350px;height:130px;overflow:hidden';
            const u=document.createElement(userTag), a=document.createElement(assistantTag);
            if(roleAttr)u.setAttribute(roleAttr,userRole);
            if(assistantRole)a.setAttribute(roleAttr,assistantRole);
            if(host==='claude.ai')a.className='font-claude-message';
            for(const e of [u,a])e.style.display='block';
            u.textContent='Synthetic request.';
            const p=document.createElement('p');p.style.margin='0';p.textContent='Synthetic answer.';
            const off=document.createElement('p');off.style.cssText='position:absolute;top:180px';off.textContent='CLIPPED_SECRET';
            const concealed=document.createElement('span');concealed.hidden=true;concealed.textContent='HIDDEN_SECRET';
            a.append(p,off,concealed);root.append(u,a);box.append(root);
            const editor=document.createElement(editorTag);
            editor.setAttribute(editorAttr,editorVal);
            if(editorTag==='div')editor.contentEditable='true';
            editor.style.cssText='display:block;position:absolute;left:30px;top:220px;width:300px;height:44px';
            if(host==='gemini.google.com'){const rich=document.createElement('rich-textarea');rich.append(editor);box.append(rich);}else box.append(editor);
            const adapter=sr.createReplyAdapter(host);
            fail(adapter.composer()===editor,host+' composer');
            const snap=sr.visibleReplySnapshot(adapter);
            fail(snap?.context.map(t=>t.text).join('|')==='Synthetic request.|Synthetic answer.',host+' visible turns only');
            fail(sr.sameReplySnapshot(snap,sr.visibleReplySnapshot(adapter)),host+' stable snapshot');
            p.textContent='Updated answer.';
            fail(!sr.sameReplySnapshot(snap,sr.visibleReplySnapshot(adapter)),host+' stale snapshot');
            const stop=document.createElement('button');stop.setAttribute(stopAttr,stopVal);stop.textContent='Stop';box.append(stop);
            fail(adapter.streaming(),host+' streaming');
            stop.remove();
            fail(!adapter.streaming(),host+' stopped');
            const read=e=>e.tagName==='TEXTAREA'?e.value:e.textContent;
            const write=(e,v)=>{if(e.tagName==='TEXTAREA')e.value=v;else e.textContent=v;return true;};
            write(editor,'Existing draft');
            fail(!sr.insertReplyIntoEmptyComposer(adapter,editor,'Suggested',read,write) && read(editor)==='Existing draft',host+' draft protected');
            write(editor,'');
            if(editorTag==='div'){
              const img=document.createElement('img');editor.append(img);
              fail(!sr.isEmptyReplyComposer(editor,read),host+' attachment protected');img.remove();
            }
            const safeWrite=(e,v)=>sr.insertEmptyReplyText(e,v,{
              readDraft:read,eligible:t=>adapter.composer()===t,matches:(actual,expected)=>actual.trim()===expected
            });
            const veto=e=>e.preventDefault();
            editor.addEventListener('beforeinput',veto);
            fail(!safeWrite(editor,'Suggested') && !read(editor),host+' editor veto respected');
            editor.removeEventListener('beforeinput',veto);
            editor.blur();
            const populate=()=>write(editor,'Draft restored during focus');
            editor.addEventListener('focus',populate,{once:true});
            fail(!safeWrite(editor,'Suggested') && read(editor)==='Draft restored during focus',host+' focus draft protected');
            write(editor,'');
            fail(sr.insertReplyIntoEmptyComposer(adapter,editor,'Suggested',read,safeWrite) && read(editor)==='Suggested',host+' native insert only');
            const duplicate=editor.cloneNode(true);
            duplicate.style.top='280px';editor.parentElement.append(duplicate);
            fail(adapter.composer()===null,host+' ambiguous composer');
            duplicate.remove();
            // A tall clipped paragraph must yield only complete visible words.
            p.style.cssText='margin:0;white-space:pre-wrap;line-height:20px';
            p.textContent='VISIBLE_PREFIX\\n'+Array(16).fill('VISIBLE_LINE').join('\\n')+'\\nOFFSCREEN_TAIL';
            const partial=sr.visibleReplySnapshot(adapter);
            fail(partial?.context.at(-1)?.text.includes('VISIBLE_PREFIX')&&!partial.context.at(-1).text.includes('OFFSCREEN_TAIL'),host+' partially visible paragraph');
          }
          const anchor=rect(100,300,460,360), star=rect(470,315,504,349), bounds=rect(0,0,640,480);
          const args={anchor,star,blockers:[anchor,star,rect(0,0,640,250)],width:200,height:30,bounds};
          const pos=sr.chooseReplyDockPosition(args);
          fail(pos && pos.top>=250 && pos.bottom<=300,'unobstructed placement');
          fail(sr.chooseReplyDockPosition({...args,blockers:[bounds]})===null,'no space hides dock');
          return {checks};
        } finally {box.remove();hidden.forEach(([e,d])=>e.style.display=d);}
      })()`, true);
      if(srFixture.exceptionDetails || !srFixture.result.value?.checks?.includes('no space hides dock')){
        throw new Error('Suggested Replies host fixture failed: '+JSON.stringify(srFixture));
      }
      console.log('✓ Suggested Replies ChatGPT/Gemini/Claude synthetic DOM: '+srFixture.result.value.checks.join('; '));

      // Mounted lifecycle fixture: actual UI, trusted mouse/keyboard events,
      // real MutationObservers and mock port. No real provider request.
      await pageClient.send('Page.bringToFront');
      const lifecycleSetup=await evalInIsolated(`(async()=>{
        const sr=await import(chrome.runtime.getURL('shared/suggested-replies-ui.js'));
        const app=document.getElementById('promptcraft-root-host');
        const hidden=[...document.body.children].map(e=>[e,e.style.display]);
        const css=app.shadowRoot.querySelector('style').textContent;
        hidden.forEach(([e])=>e.style.display='none');
        const box=document.createElement('div');
        box.style.cssText='position:fixed;inset:0;z-index:1000;background:white;color:black;font:16px sans-serif';
        document.body.append(box);
        const thread=document.createElement('main');
        thread.style.cssText='position:absolute;left:20px;top:20px;width:300px;height:100px;overflow:hidden';
        const user=document.createElement('div'),answer=document.createElement('div');
        user.dataset.messageAuthorRole='user';answer.dataset.messageAuthorRole='assistant';
        user.textContent='Synthetic release request.';answer.textContent='Synthetic release answer.';
        thread.append(user,answer);box.append(thread);
        const editor=document.createElement('textarea');editor.id='prompt-textarea';
        editor.style.cssText='position:absolute;left:30px;top:300px;width:360px;height:60px';
        box.append(editor);
        const overlay=document.createElement('div');box.append(overlay);
        const shadow=overlay.attachShadow({mode:'open'});
        const style=document.createElement('style');
        style.textContent=css+'\\n:host{--text-xs:12px;--accent-fg:#222;--bg-raised:#fff;--accent-border:#444;--radius-full:18px;--border-focus:#2255bb}.pc-suggested-replies{z-index:5000}';
        const root=document.createElement('div');shadow.append(style,root);
        const messages=[],notifications=[];
        const candidates=[{intent:'advance',text:'Prepare the release checklist.'},{intent:'verify',text:'Which checks remain unverified?'},{intent:'alternative',text:'Explore a smaller pilot.'}];
        let handler,onDisconnect,closed=false,submits=0,available=true;
        const p={onMessage:{addListener(fn){handler=fn;}},onDisconnect:{addListener(fn){onDisconnect=fn;}},
          postMessage(m){messages.push(m);if(m.type==='prepare')queueMicrotask(()=>handler({type:'ready',model:'synthetic/model'}));
            if(m.type==='approve')queueMicrotask(()=>handler({type:'enabled'}));},
          disconnect(){if(closed)return;closed=true;onDisconnect?.();}};
        const adapter=sr.createReplyAdapter('chatgpt.com');
        const mount=sr.mountSuggestedReplies({root,readDraft:e=>e.value,canUse:()=>available,notify:m=>notifications.push(m),
          insert:(target,text)=>sr.insertEmptyReplyText(target,text,{readDraft:e=>e.value,eligible:e=>adapter.composer()===e,matches:(a,b)=>a===b})},
          {adapter,connect:()=>{closed=false;return p;}});
        editor.addEventListener('keydown',e=>{if(e.key==='Enter')submits++;});
        const rect=(left,top,right,bottom)=>({left,top,right,bottom});
        const place=()=>mount.position(editor,rect(30,300,390,360),rect(400,315,434,349),[]);
        place();
        globalThis.__srLife={
          box,root,thread,answer,editor,messages,notifications,candidates,mount,place,
           deliver(){const m=messages.filter(x=>x.type==='generate').at(-1);handler({type:'result',id:m.id,code:'OK',replies:candidates});},
          state(){const dock=root.querySelector('.pc-suggested-replies'),items=dock.querySelector('.pc-sr-items');
            return {enabled:dock.querySelector('button').getAttribute('aria-pressed'),hidden:dock.hidden,
              replies:[...items.querySelectorAll('button:not(.pc-sr-refresh)')].map(b=>b.textContent),collapsed:items.hidden,
              focus:shadow.activeElement?.textContent,itemsBusy:items.hidden,
              generated:messages.filter(m=>m.type==='generate').length,cancelled:messages.filter(m=>m.type==='cancel').length,
              closed,submits,draft:editor.value,notifications:[...notifications],
              consentVisible:!root.querySelector('.pc-sr-consent').hidden,
              disclosed:root.querySelector('#pc-sr-consent-description').textContent,
              approvals:messages.filter(m=>m.type==='approve').length};},
          point(selector){const b=root.querySelector(selector),r=b?.getBoundingClientRect();
            return b&&!b.hidden&&r.width&&r.height?{x:r.left+r.width/2,y:r.top+r.height/2}:null;},
          cleanup(){available=false;mount.hide();box.remove();hidden.forEach(([e,d])=>e.style.display=d);delete globalThis.__srLife;}
        };
        return __srLife.state();
      })()`,true);
      if(lifecycleSetup.exceptionDetails||lifecycleSetup.result.value?.hidden)throw Error('Suggested Replies mounted fixture setup failed: '+JSON.stringify(lifecycleSetup));
      const srEval=async expression=>{
        const r=await evalInIsolated(expression,true);
        if(r.exceptionDetails)throw Error('Suggested Replies lifecycle: '+JSON.stringify(r.exceptionDetails));
        return r.result.value;
      };
      const srState=()=>srEval('__srLife.state()');
      const srWait=async(predicate,label)=>{
        for(let i=0;i<65;i++){const v=await srState();if(predicate(v))return v;await sleep(80);}
        throw Error('Suggested Replies lifecycle '+label+': '+JSON.stringify(await srState()));
      };
      const srClick=async selector=>{
        const point=await srEval('__srLife.point('+JSON.stringify(selector)+')');
        if(!point)throw Error('Suggested Replies button not hit-testable: '+selector);
        await pageClient.send('Input.dispatchMouseEvent',{...point,type:'mousePressed',button:'left',clickCount:1});
        await pageClient.send('Input.dispatchMouseEvent',{...point,type:'mouseReleased',button:'left',clickCount:1});
      };
      const srToggle='.pc-suggested-replies > button:first-child',srExpand='.pc-suggested-replies > button:nth-child(2)',srFirst='.pc-sr-items .pc-sr-pair:first-child > button:first-child';
      try{
        if((await srState()).generated!==0)throw Error('Generated before opt-in');
        await srClick(srToggle);
        const disclosure=await srWait(v=>v.consentVisible,'actual consent disclosure');
        if(!disclosure.disclosed.includes('synthetic/model')||!disclosure.disclosed.includes('OpenRouter')||disclosure.generated||disclosure.approvals)throw Error('Consent disclosure incomplete or premature request');
        await srClick('.pc-sr-decline');
        await srWait(v=>v.closed&&v.enabled==='false'&&!v.consentVisible,'declined consent');
        if((await srState()).generated!==0)throw Error('Declined consent generated');
        await srClick(srToggle);
        await srWait(v=>v.consentVisible,'second actual consent disclosure');
        await srClick('.pc-sr-allow');
        await srWait(v=>v.generated===1&&v.enabled==='true'&&v.approvals===1&&!v.consentVisible,'generation after explicit consent');
        await srEval('__srLife.deliver()');
        await srWait(v=>v.replies.length===4&&v.replies[0]==="Prepare the release checklist."&&v.replies[3]==="Continue.",'three suggestions and plain continuation');
        const labels=await srEval('Array.from(__srLife.root.querySelectorAll(".pc-sr-pair button[data-direction]"), b=>b.dataset.direction).join(",")');
        if(labels!=='Build next,Senior review,New idea')throw Error('Missing reply directions');
        // Geometry changes alone must never authorize another generation.
        await srEval('(__srLife.thread.style.transform="translateY(-500px)",__srLife.place(),true)');
        const clipped=await srState();
        if(clipped.generated!==1||clipped.replies.join()!=='Retry')throw Error('Missing recovery after visible answer changed');
        await srEval('(__srLife.thread.style.transform="",__srLife.place(),true)');
        await srWait(v=>v.generated===1&&v.replies.length===4,'restore cached choices without regenerating');
        // Focus a chip, then induce an unchanged mutation; the focused button
        // must survive rather than being replaced by an equivalent new node.
        await srEval('(__srLife.root.querySelector(".pc-sr-items button").focus(),__srLife.answer.append(document.createTextNode("")),true)');
        await sleep(300);
        if((await srState()).focus!=='Prepare the release checklist.')throw Error('Keyboard focus lost on unchanged render');
        await pageClient.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
        await pageClient.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
        await srWait(v=>v.collapsed&&v.focus==='Replies · OpenRouter','Escape collapse and focus');
        await srClick(srExpand);
        await srWait(v=>!v.collapsed&&v.focus==='Prepare the release checklist.','keyboard expansion');
        await srEval('(__srLife.editor.value="Existing draft",true)');
        await srClick(srFirst);
        if((await srState()).draft!=='Existing draft')throw Error('Existing draft was overwritten');
        await srEval('(__srLife.editor.value="",true)');
        await srClick(srFirst);
        const inserted=await srState();
        if(inserted.draft!=='Prepare the release checklist.'||inserted.submits!==0)throw Error('Reply was not inserted safely');
        await srEval('(__srLife.editor.value="",__srLife.place(),true)');
        await srClick('.pc-sr-continue');
        const simple=await srState();
        if(simple.draft!=='Continue.'||simple.submits||simple.generated!==1)throw Error('Plain continuation must only insert text');
        // Changing geometry alone must not create another request.
        await srEval('(__srLife.place(),true)');await sleep(250);
        if((await srState()).generated!==1)throw Error('Reposition regenerated replies');
        await srEval('(__srLife.editor.value="",__srLife.answer.textContent="Second synthetic answer.",true)');
        await srWait(v=>v.generated===2,'regeneration on changed answer');
        await srEval('(__srLife.mount.hide(),true)');
        await srWait(v=>v.closed&&v.enabled==='false','disable disconnect');
        await srEval('(__srLife.deliver(),true)');
        const end=await srState();
        if(end.replies.length||end.enabled!=='false'||end.submits)throw Error('Late result restored disabled suggestions');
        console.log('✓ Suggested Replies mounted lifecycle: consent decline/approve, generation, focus retention, Escape/expand, existing draft, insertion-only, no geometry regeneration, changed response, disconnect and stale result');
      } finally {await srEval('(__srLife.cleanup(),true)');}


      pageClient.close();

      // Scope: the same page under an unlisted hostname must get no injection.
      console.log('→ Verifying no content script runs on an unlisted origin (localhost)...');
      const otherTabRes = await cdpFetch('/json/new', { method: 'PUT' });
      const otherTab = await otherTabRes.json();
      const otherClient = await createCdpClient(otherTab.webSocketDebuggerUrl);
      await otherClient.send('Runtime.enable');
      await otherClient.send('Page.enable');
      await otherClient.send('Page.navigate', { url: fixtureUrl('localhost', '/chat') });
      await sleep(1500);
      const otherHost = await otherClient.send('Runtime.evaluate', {
        expression: 'Boolean(document.getElementById("promptcraft-root-host"))',
        returnByValue: true
      });
      if (otherHost.result.value) {
        throw new Error('Content script ran on an origin that is not on the AI-site list.');
      }
      console.log('✓ No injection on an unlisted origin');

      const siteUrl = fixtureUrl('localhost', '/chat');
      const siteOrigin = new URL(siteUrl).origin;
      const manageSite = async type => {
        const response = await optionsClient.send('Runtime.evaluate', {
          expression: `(async () => {
            const origin = ${JSON.stringify(siteOrigin)};
            const [tab] = await chrome.tabs.query({ url: origin + '/*' });
            return chrome.runtime.sendMessage({ type: ${JSON.stringify(type)}, origin, tabId: tab?.id });
          })()`,
          awaitPromise: true,
          returnByValue: true
        });
        if (!response.result.value?.success) throw new Error('Site preference update failed: ' + JSON.stringify(response.result.value));
      };
      const saveSiteSettings = async payload => {
        const message = { type: 'WRITE_USER_DATA', operation: 'saveSettings', payload };
        const saved = await optionsClient.send('Runtime.evaluate', {
          expression: `chrome.runtime.sendMessage(${JSON.stringify(message)})`,
          awaitPromise: true,
          returnByValue: true
        });
        if (!saved.result.value?.success) throw new Error('Could not set up the site fixture.');
      };
      await saveSiteSettings({
        preferredEngine: 'anthropic', freellmapiApiKey: 'fixture-only',
        freellmapiBaseUrl: fixtureUrl('127.0.0.1', '/v1'),
        allowCloudFallback: true,
        fallback1Engine: 'freellmapi',
        quickRepairEnabled: false,
        enableFloatingWidget: true
      });
      await manageSite('ENABLE_SITE');
      await otherClient.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      const runOnSite = (draft, waitForApproval) => otherClient.send('Runtime.evaluate', {
        expression: `(async () => {
          const field = document.getElementById('prompt-textarea');
          const until = async fn => {
            for (let i = 0; i < 40; i++) {
              const value = fn();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            return null;
          };
          const shadow = await until(() => document.getElementById('promptcraft-root-host')?.shadowRoot);
          if (!shadow) return null;
          const star = shadow.querySelector('#pc-star-btn');
          field.value = ${JSON.stringify(draft)};
          field.focus();
          star.dispatchEvent(new MouseEvent('click',{shiftKey:true}));
          if (!${waitForApproval}) return true;
          const notice = await until(() => shadow.querySelector('.pc-quick-send-notice:not([hidden])'));
          if (!notice) return null;
          const rect = notice.querySelector('[data-act="send"]').getBoundingClientRect();
          return {
            draft: field.value,
            destination: notice.querySelector('.pc-callout__text').textContent,
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2
          };
        })()`,
        awaitPromise: true,
        returnByValue: true
      });

      const exampleDraft = 'Write a sample test plan';
      const approval = (await runOnSite(exampleDraft, true)).result.value;
      if (approval?.draft !== exampleDraft || !approval.destination.includes(fixtureUrl('127.0.0.1', ''))) {
        throw new Error('The configured fallback did not wait for approval with its destination visible.');
      }
      const click = { x: approval.x, y: approval.y, button: 'left', clickCount: 1 };
      await otherClient.send('Input.dispatchMouseEvent', { ...click, type: 'mousePressed' });
      await otherClient.send('Input.dispatchMouseEvent', { ...click, type: 'mouseReleased' });
      const approvedResult = await otherClient.send('Runtime.evaluate', {
        expression: `(async () => {
          const field = document.getElementById('prompt-textarea');
          for (let i = 0; i < 40 && !field.value.startsWith('ENHANCED_MOCK:'); i++) {
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return field.value;
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      if (approvedResult.result.value !== 'ENHANCED_MOCK: ' + exampleDraft) {
        throw new Error('Approving a configured fallback did not deliver its rewrite.');
      }
      console.log('✓ Quick rewrite displayed the fallback destination and waited for a trusted click');

      await saveSiteSettings({ preferredEngine: 'freellmapi', quickRepairEnabled: true });
      await otherClient.send('Runtime.evaluate', {
        expression: `(() => {
          const field = document.getElementById('prompt-textarea');
          field.value = '';
          field.dispatchEvent(new Event('input', { bubbles: true }));
        })()`
      });
      const beginRun = await runOnSite('__SLOW_STEP1__ site deactivation test', false);
      if (!beginRun.result.value) throw new Error('The opted-in site did not mount in the open tab.');
      for (let attempt = 0; attempt < 20 && pendingMockTimers.size === 0; attempt++) await sleep(50);
      if (!pendingMockTimers.size) throw new Error('The opted-in site did not start its delayed provider request.');
      await manageSite('DISABLE_SITE');
      await sleep(400);
      const revoked = await otherClient.send('Runtime.evaluate', {
        expression: '({ host: Boolean(document.getElementById("promptcraft-root-host")), draft: document.getElementById("prompt-textarea").value })',
        returnByValue: true
      });
      if (revoked.result.value?.host || revoked.result.value?.draft !== '__SLOW_STEP1__ site deactivation test' || pendingMockTimers.size) {
        throw new Error('Turning off an opted-in site did not remove its widget or preserve the draft.');
      }
      await otherClient.send('Page.reload');
      await sleep(1000);
      const reloaded = await otherClient.send('Runtime.evaluate', {
        expression: 'Boolean(document.getElementById("promptcraft-root-host"))',
        returnByValue: true
      });
      if (reloaded.result.value) throw new Error('The opted-out site was injected again after reloading.');
      console.log('✓ Site deactivation removed the widget in the open tab and prevented reinjection');
      const replyTab = await (await cdpFetch('/json/new', { method: 'PUT' })).json();
      const replyClient = await createCdpClient(replyTab.webSocketDebuggerUrl);
      const evaluateReply = async expression => {
        const evaluated = await replyClient.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (evaluated.exceptionDetails) throw new Error(JSON.stringify(evaluated.exceptionDetails));
        return evaluated.result.value;
      };
      await replyClient.send('Page.enable');
      const replyUrl = `chrome-extension://${extensionId}/options/email-reply.html`;
      // The profile selector starts disabled in HTML and is enabled only after
      // the offscreen document has finished reading and migrating the style.
      const loadReplyPage = async () => {
        await evaluateReply('window.__previousReplyPage = true');
        await replyClient.send('Page.navigate', { url: replyUrl });
        for (let i = 0; i < 100; i++) {
          const ready = await evaluateReply(
            "!window.__previousReplyPage && document.getElementById('profile-name')?.disabled === false"
          );
          if (ready) return;
          await sleep(100);
        }
        throw Error('Email profile did not load: ' + await evaluateReply("document.getElementById('style-status')?.textContent"));
      };
      await loadReplyPage();
      // Seed a legacy profile from an earlier installed version. Migration
      // must preserve it and remove the old copy only after a confirmed write.
      await evaluateReply(`(async () => {
        await chrome.storage.local.remove('promptoptimizer.emailStyle.v1');
        localStorage.setItem('promptoptimizer.emailStyle.v1', JSON.stringify({ instructions: 'Legacy synthetic style', samples: [] }));
      })()`);
      await loadReplyPage();
      const migratedStyle = await evaluateReply(`(async () => {
        const key = 'promptoptimizer.emailStyle.v1';
        const saved = (await chrome.storage.local.get(key))[key];
        return saved?.instructions === 'Legacy synthetic style' &&
          document.getElementById('style-instructions').value === 'Legacy synthetic style' &&
          localStorage.getItem(key) === null;
      })()`);
      if (!migratedStyle) throw new Error('Legacy email style migration did not preserve profile.');
      console.log('✓ Legacy email style migrated to trusted storage');
      await evaluateReply(`localStorage.setItem('promptoptimizer.emailStyle.v1', JSON.stringify({instructions:'Conflicting legacy backup',samples:[]}))`);
      await loadReplyPage();
      const conflictPreserved = await evaluateReply(`(async () => {
        const key = 'promptoptimizer.emailStyle.v1';
        const stored = (await chrome.storage.local.get(key))[key];
        const legacy = JSON.parse(localStorage.getItem(key) || 'null');
        const correct = stored?.instructions === 'Legacy synthetic style' &&
          document.getElementById('style-instructions').value === 'Legacy synthetic style' &&
          legacy?.instructions === 'Conflicting legacy backup';
        localStorage.removeItem(key); // remove only the synthetic test backup
        return correct;
      })()`);
      if (!conflictPreserved) throw new Error('Canonical profile or conflicting legacy backup was lost.');
      console.log('✓ Canonical writing style wins while conflicting legacy backup is retained');
      await replyClient.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
      await sleep(250);
      const emailLayout = await evaluateReply(`(() => {
        const header = document.querySelector('.reply-appbar');
        const img = document.querySelector('.pc-lockup__logo');
        const actions = [document.querySelector('#memory-email'), header?.querySelector('a[href="options.html"]')];
        const bounds = header?.getBoundingClientRect();
        const visibleActions = !!bounds && actions.every(action => {
          if (!action) return false;
          const rect = action.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.left >= bounds.left &&
            rect.right <= Math.min(bounds.right, innerWidth) + 1 && rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1;
        });
        return !!header && visibleActions && img?.complete && img.naturalWidth > 0 &&
          document.querySelector('.pc-lockup__word')?.textContent === 'yourlegalaid' &&
          document.querySelector('#incoming-email').classList.contains('pc-textarea') &&
          document.documentElement.scrollWidth <= innerWidth+1;
      })()`);
      await replyClient.send('Emulation.clearDeviceMetricsOverride');
      if (!emailLayout) throw new Error('Email workspace brand or narrow layout regression.');
      console.log('✓ Email workspace branding and narrow layout verified');
      const uploaded = await evaluateReply(`(async () => {
        const files = document.getElementById('sample-files');
        const upload = new DataTransfer();
        upload.items.add(new File(['Thanks for checking in.'], 'voice.txt', { type: 'text/plain' }));
        upload.items.add(new File(['Do not include this sample.'], 'other.md', { type: 'text/markdown' }));
        files.files = upload.files;
        files.dispatchEvent(new Event('change'));
        for (let i = 0; i < 30 && document.querySelectorAll('#sample-list input').length !== 2; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        const samples = document.querySelectorAll('#sample-list input');
        if (samples.length !== 2) return false;
        samples[1].click();
        document.getElementById('style-instructions').value = 'Lead with the answer.';
        document.getElementById('save-style').click();
        for (let i = 0; i < 50 && document.getElementById('save-style').disabled; i++) await new Promise(r => setTimeout(r, 50));
        return document.getElementById('style-status').textContent.includes('saved');
      })()`);
      if (!uploaded) throw new Error('Email writing style upload or save failed.');
      await evaluateReply(`localStorage.setItem('promptoptimizer.emailStyle.v1', JSON.stringify({ instructions: 'Stale legacy data', samples: [] }))`);
      await loadReplyPage();
      const emailApproval = await evaluateReply(`(async () => {
        const samples = document.querySelectorAll('#sample-list input');
        if (document.getElementById('style-instructions').value !== 'Lead with the answer.' ||
            samples.length !== 2 || !samples[0].checked || samples[1].checked) return null;
        document.getElementById('incoming-email').value = 'Can we meet Thursday?';
        document.getElementById('reply-notes').value = 'Ask for an agenda.';
        document.getElementById('reply-engine').value = 'freellmapi';
        document.getElementById('draft-reply').click();
        for (let i = 0; i < 30; i++) {
          const notice = document.querySelector('#reply-approval .pc-secret-notice:not([hidden])');
          if (notice) {
            const rect = notice.querySelector('[data-act="send"]').getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, privacy: notice.textContent.includes('samples you selected') };
          }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return null;
      })()`);
      if (!emailApproval?.privacy) throw new Error('Email drafting did not display its provider approval.');
      const emailClick = { x: emailApproval.x, y: emailApproval.y, button: 'left', clickCount: 1 };
      await replyClient.send('Input.dispatchMouseEvent', { ...emailClick, type: 'mousePressed' });
      await replyClient.send('Input.dispatchMouseEvent', { ...emailClick, type: 'mouseReleased' });
      const emailDraft = await evaluateReply(`(async () => {
        const draft = document.getElementById('reply-result');
        const copy = document.getElementById('copy-reply');
        for (let i = 0; i < 30 && copy.disabled; i++) await new Promise(resolve => setTimeout(resolve, 50));
        const { promptcraft_history: history = [] } = await chrome.storage.local.get('promptcraft_history');
        const key = 'promptoptimizer.emailStyle.v1';
        const storedStyle = JSON.stringify((await chrome.storage.local.get(key))[key] || {});
        const savedEmail = JSON.stringify(history).includes('Can we meet Thursday?') ||
          storedStyle.includes('Can we meet Thursday?') || storedStyle.includes(draft.value);
        return { text: draft.value, editable: !draft.readOnly, canCopy: !copy.disabled, savedEmail };
      })()`);
      if (emailDraft.text !== 'Thursday works for me. Could you send the agenda?' ||
          !emailDraft.editable || !emailDraft.canCopy || emailDraft.savedEmail) {
        throw new Error('Email drafting did not produce an editable, copyable reply: ' + JSON.stringify(emailDraft));
      }
      console.log('✓ Email replies uploaded and restored a writing profile, shared only the selected sample, and generated an editable draft');
      const runEmailAction = async selector => {
        const point = await evaluateReply(`(async () => {
          document.querySelector(${JSON.stringify(selector)}).click();
          for (let i = 0; i < 60; i++) {
            const approve = document.querySelector('#reply-approval .pc-secret-notice:not([hidden]) [data-act="send"]');
            if (approve) {
              approve.scrollIntoView({block:'center'});
              const r=approve.getBoundingClientRect();
              return {x:r.x+r.width/2,y:r.y+r.height/2};
            }
            await new Promise(r=>setTimeout(r,50));
          }
        })()`);
        if (!point) throw Error('Approval missing for '+selector);
        for (const type of ['mousePressed','mouseReleased']) {
          await replyClient.send('Input.dispatchMouseEvent',{...point,type,button:'left',clickCount:1});
        }
        await evaluateReply(`(async () => {
          for(let i=0;i<60 && document.querySelector('#reply-result').readOnly;i++) await new Promise(r=>setTimeout(r,50));
        })()`);
      };
      await runEmailAction('#summarize-email');
      if (!await evaluateReply(`document.querySelector('#thread-summary').textContent.includes('Meet Thursday') &&
        document.querySelector('#reply-result').value.includes('Thursday works for me.')`)) throw Error('Summary replaced the standalone draft.');
      await runEmailAction('[data-edit=shorter]');
      if (!await evaluateReply(`(() => {
        const draft=document.querySelector('#reply-result');
        if (draft.value !== 'Thursday works. Agenda please?') return false;
        document.querySelector('#compare-draft').click();
        if (!document.querySelector('#before-text').textContent.includes('Thursday works for me.')) return false;
        document.querySelector('#undo-draft').click();
        return draft.value.includes('Thursday works for me.');
      })()`)) throw Error('Shorten, compare or undo failed.');
      console.log('✓ Standalone summary, shortening, comparison and undo');
      const staleGuard = await evaluateReply(`(() => {
        const field = document.getElementById('incoming-email');
        field.value = 'A different message';
        field.dispatchEvent(new Event('input', {bubbles:true}));
        return document.getElementById('copy-reply').disabled;
      })()`);
      if (!staleGuard) throw Error('Copy remained enabled after the incoming message changed.');
      await loadReplyPage();
      const recovered = await evaluateReply(`(() => {
        document.getElementById('restore-work').click();
        const ok = document.getElementById('incoming-email').value === 'A different message' &&
          document.getElementById('copy-reply').disabled;
        document.getElementById('clear-work').click();
        return ok && !document.getElementById('reply-result').value;
      })()`);
      if (!recovered) throw Error('Could not restore or clear session-only work');
      replyClient.close();

      const gmailTab = await (await cdpFetch('/json/new', { method: 'PUT' })).json();
      const gmail = await createCdpClient(gmailTab.webSocketDebuggerUrl);
      const gmailUrl = 'https://mail.google.com/mail/u/0/promptoptimizer-test';
      const originalGmailDraft = '<div>Ask for an agenda.<br>Keep it concise.' +
        '<div class="gmail_signature">Alex</div></div><div class="gmail_quote">Quoted text</div>';
      const fixture = '<main role="main"><div class="adn"><span class="gD">Pat</span>' +
        '<div class="a3s">Can we meet Thursday?<span style="display:none">HIDDEN_PREHEADER</span></div></div><div contenteditable="true" role="textbox" g_editable="true">' +
        originalGmailDraft + '</div></main>';
      gmail.onEvent(event => {
        if (event.method === 'Fetch.requestPaused') {
          const { request, requestId } = event.params;
          const handling = request.url === gmailUrl
            ? gmail.send('Fetch.fulfillRequest', {
                requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
                body: Buffer.from(fixture).toString('base64')
              })
            : gmail.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
          handling.catch(() => {});
        }
      });
      await gmail.send('Fetch.enable', { patterns: [{ urlPattern: 'https://mail.google.com/*' }] });
      await gmail.send('Page.navigate', { url: gmailUrl });
      const optedIn = await optionsClient.send('Runtime.evaluate', {
        expression: `(async () => {
          const [tab] = await chrome.tabs.query({url: 'https://mail.google.com/*'});
          return chrome.runtime.sendMessage({type: 'ENABLE_SITE', origin: 'https://mail.google.com', tabId: tab?.id});
        })()`, awaitPromise: true, returnByValue: true
      });
      if (!optedIn.result.value?.success) throw new Error('Gmail fixture could not be opted in.');
      const gmailButton = async selector => {
        const found = await gmail.send('Runtime.evaluate', {
          expression: `(async () => {
            for (let i = 0; i < 50; i++) {
              const button = document.querySelector('[data-promptoptimizer-gmail]')?.shadowRoot?.querySelector(${JSON.stringify(selector)});
              if (button && button.getClientRects().length) {
                const box = button.getBoundingClientRect();
                return {x:box.x + box.width/2, y:box.y + box.height/2, button:'left', clickCount:1};
              }
              await new Promise(resolve => setTimeout(resolve, 80));
            }
            return null;
          })()`, awaitPromise: true, returnByValue: true
        });
        if (!found.result.value) throw new Error('Gmail control missing: ' + selector);
        return found.result.value;
      };
      const clickGmail = async selector => {
        const button = await gmailButton(selector);
        await gmail.send('Input.dispatchMouseEvent', { ...button, type: 'mousePressed' });
        await gmail.send('Input.dispatchMouseEvent', { ...button, type: 'mouseReleased' });
      };
      await clickGmail('.gmail-reply__button');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      const inserted = await gmail.send('Runtime.evaluate', {
        expression: `(async () => {
          const editor = document.querySelector('[g_editable]');
          for (let i = 0; i < 50 && !editor.innerText.includes('Thursday works'); i++) {
            await new Promise(resolve => setTimeout(resolve, 80));
          }
          return {text:editor.innerText, signature:editor.querySelector('.gmail_signature')?.textContent,
            quote:editor.querySelector('.gmail_quote')?.textContent};
        })()`, awaitPromise: true, returnByValue: true
      });
      const inline = inserted.result.value;
      if (!inline.text.includes('Thursday works for me. Could you send the agenda?') ||
          inline.text.includes('Ask for an agenda.') || inline.signature !== 'Alex' || inline.quote !== 'Quoted text') {
        throw new Error('Gmail draft did not preserve the signature and quoted text: ' + JSON.stringify(inline));
      }
      console.log('✓ Gmail reply star used the saved style, requested approval, and inserted a draft with the signature and quote intact');

      const setGmailDraft = html => gmail.send('Runtime.evaluate', {
        expression: `(() => {
          const editor = document.querySelector('[g_editable]');
          editor.innerHTML = ${JSON.stringify(html)};
          editor.dispatchEvent(new InputEvent('input', {bubbles:true}));
        })()`
      });
      const verifyGmailStopped = async (phrase, expectedDraft) => {
        const result = await gmail.send('Runtime.evaluate', {
          expression: `(async () => {
            const ui = document.querySelector('[data-promptoptimizer-gmail]').shadowRoot;
            for (let i = 0; i < 50; i++) {
              if (ui.querySelector('.gmail-reply__status').textContent.includes(${JSON.stringify(phrase)}) &&
                  ui.querySelector('.gmail-reply__button').textContent.includes('Draft reply')) {
                return document.querySelector('[g_editable]').innerHTML === ${JSON.stringify(expectedDraft)} &&
                  !ui.querySelector('.pc-secret-notice:not([hidden])');
              }
              await new Promise(resolve => setTimeout(resolve, 60));
            }
            return false;
          })()`, awaitPromise: true, returnByValue: true
        });
        if (!result.result.value) throw new Error('Gmail did not preserve the draft after ' + phrase);
      };
      const countBeforeEdits = emailRequests;
      await setGmailDraft(originalGmailDraft);
      await clickGmail('.gmail-reply__button');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      const userEdit = '<p>I can also meet Friday.</p>';
      await setGmailDraft(userEdit);
      await verifyGmailStopped('Your edits were kept', userEdit);
      if (emailRequests !== countBeforeEdits) throw new Error('Gmail dispatched a draft without approval.');

      // Gmail can change the message text in place without navigating or emitting an editor input event.
      const setIncomingText = text => gmail.send('Runtime.evaluate', {
        expression: `document.querySelector('.a3s').firstChild.data = ${JSON.stringify(text)}`
      });
      await setGmailDraft(originalGmailDraft);
      await clickGmail('.gmail-reply__button');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      await setIncomingText('Can we meet Friday instead?');
      await verifyGmailStopped('Your edits were kept', originalGmailDraft);
      if (emailRequests !== countBeforeEdits) throw new Error('Gmail dispatched a draft after the incoming message changed without approval.');
      await setIncomingText('Can we meet Thursday?');
      console.log('✓ Gmail message changes invalidate pending provider approval without editing the draft');

      const slowDraft = originalGmailDraft.replace('Keep it concise.', 'Keep it concise. __GMAIL_WAIT__');
      await setGmailDraft(slowDraft);
      await clickGmail('.gmail-reply__button');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      for (let i = 0; i < 30 && !pendingMockTimers.size; i++) await sleep(50);
      if (!pendingMockTimers.size) throw new Error('Gmail cancellation fixture did not start a provider request.');
      await clickGmail('.gmail-reply__button');
      await verifyGmailStopped('Drafting cancelled', slowDraft);
      for (let i = 0; i < 30 && pendingMockTimers.size; i++) await sleep(40);
      if (pendingMockTimers.size) throw new Error('The Gmail provider request continued after cancellation.');
      await clickGmail('.gmail-reply__button');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      for (let i = 0; i < 30 && !pendingMockTimers.size; i++) await sleep(50);
      if (!pendingMockTimers.size) throw new Error('Gmail thread-change fixture did not start a provider request.');
      await setIncomingText('Can we meet Monday instead?');
      await verifyGmailStopped('Your edits were kept', slowDraft);
      for (let i = 0; i < 30 && pendingMockTimers.size; i++) await sleep(40);
      if (pendingMockTimers.size) throw new Error('The Gmail provider request continued after the incoming message changed.');
      console.log('✓ Gmail edits dismiss stale approval and cancellation stops an in-flight provider request');
      console.log('✓ Gmail message changes cancel in-flight drafts and preserve the user reply');
      await setIncomingText('Can we meet Thursday?');
      await setGmailDraft(originalGmailDraft);
      await clickGmail('.gmail-reply__row:first-child .gmail-reply__button:nth-child(4)');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      const summaryCheck = await gmail.send('Runtime.evaluate', {
        expression: `(async () => {
          const ui = document.querySelector('[data-promptoptimizer-gmail]').shadowRoot;
          for (let i = 0; i < 50; i++) {
            const panel = ui.querySelector('.gmail-reply__panel:not(.gmail-reply__partial)');
            if (panel && !panel.hidden) return panel.textContent.includes('Meet Thursday') &&
              document.querySelector('[g_editable]').innerHTML === ${JSON.stringify(originalGmailDraft)};
            await new Promise(resolve => setTimeout(resolve, 80));
          }
          return false;
        })()`, awaitPromise: true, returnByValue: true
      });
      if (!summaryCheck.result.value) throw new Error('Gmail summary did not preserve the reply.');
      console.log('✓ Gmail summary requested approval and left the reply unchanged');
      const readGmail = async (condition) => (await gmail.send('Runtime.evaluate', {
        expression: `(async () => {
          for (let i = 0; i < 60; i++) {
            const editor = document.querySelector('[g_editable]');
            const ui = document.querySelector('[data-promptoptimizer-gmail]')?.shadowRoot;
            if (editor && ui && (${condition})) return true;
            await new Promise(r => setTimeout(r, 80));
          }
          return false;
        })()`, awaitPromise: true, returnByValue: true
      })).result.value;
      const checkBody = async text => {
        if (!await readGmail(`editor.innerText.includes(${JSON.stringify(text)}) &&
            editor.querySelector('.gmail_signature')?.textContent === 'Alex' &&
            editor.querySelector('.gmail_quote')?.textContent === 'Quoted text'`)) {
          throw new Error('Gmail rewrite failed or changed protected blocks: ' + text);
        }
      };
      // Each action must show fresh consent before the mock endpoint sees a request.
      await setGmailDraft(originalGmailDraft);
      const beforePolish = emailRequests;
      await clickGmail('.gmail-reply__row:first-child button:nth-child(2)');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (emailRequests !== beforePolish) throw new Error('Polish dispatched before consent.');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      await checkBody('Could you please send the agenda?');
      const beforeCheck = emailRequests;
      await clickGmail('button[data-action="check"]');
      if (!await readGmail('ui.querySelector(".gmail-reply__status").textContent.includes("thursday")'))
        throw Error('Gmail local check missed the unanswered meeting date.');
      await checkBody('Could you please send the agenda?');
      if (emailRequests !== beforeCheck) throw Error('Gmail check sent a provider request.');
      await clickGmail('button[data-action="undo"]');
      await checkBody('Ask for an agenda.');
      console.log('✓ Gmail Polish and Undo preserve signature and quoted text');
      await setGmailDraft(originalGmailDraft);
      const reviseOpen = await readGmail('ui.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded") === "true"');
      if (!reviseOpen) await clickGmail('.gmail-reply__row:first-child button:nth-child(3)');
      const beforeRevise = emailRequests;
      await clickGmail('.gmail-reply__row[aria-label="Revise the text in the box"] button:first-child');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (emailRequests !== beforeRevise) throw new Error('Revise dispatched before consent.');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      await checkBody('Please send the agenda.');
      console.log('✓ Gmail Revise requires consent and preserves protected blocks');
      await setGmailDraft(originalGmailDraft.replace('Keep it concise.', '__PARTIAL_REPLY__'));
      await clickGmail('.gmail-reply__button');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (!await readGmail('ui.querySelector(".gmail-reply__partial:not([hidden])")?.textContent.includes("Please send") && editor.innerText.includes("__PARTIAL_REPLY__")'))
        throw Error('Partial draft overwrote the original');
      await clickGmail('.email-partial-actions button:first-child');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      await checkBody('Please send the agenda.');
      console.log('✓ Gmail partial response held for review and continued with fresh approval');

      // Replace the inline editor with a synthetic Compose dialog, retaining the
      // thread behind it so accidental context inclusion is detectable.
      await gmail.send('Runtime.evaluate', { expression: `(() => {
        document.querySelector('[g_editable]').remove();
        const dialog = document.createElement('section');
        dialog.setAttribute('role', 'dialog');
        dialog.innerHTML = '<input name="subjectbox"><div role="textbox" contenteditable="true" g_editable="true">Request the agenda</div>';
        document.body.append(dialog);
      })()` });
      if (!await readGmail('ui.querySelector(".gmail-reply__button")?.textContent.includes("Write email")')) throw new Error('Compose editor not detected.');
      const beforeCompose = emailRequests;
      await clickGmail('.gmail-reply__button');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      await gmail.send('Runtime.evaluate', { expression: `(() => {
        const subject = document.querySelector('[name=subjectbox]');
        subject.value = 'My own subject';
        subject.dispatchEvent(new Event('input', { bubbles: true }));
      })()` });
      if (!await readGmail('ui.querySelector(".gmail-reply__status")?.textContent.includes("Your edits were kept") && !ui.querySelector(".pc-secret-notice:not([hidden])") && editor.innerText.includes("Request the agenda")')) throw new Error('Subject edit did not cancel stale approval.');
      if (emailRequests !== beforeCompose) throw new Error('Compose dispatched after subject edit without consent.');
      await clickGmail('.gmail-reply__button');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (!await readGmail('editor.innerText.includes("Please send the meeting agenda.") && document.querySelector("[name=subjectbox]").value === "My own subject"')) throw new Error('Compose overwrote the existing subject.');
      await gmail.send('Runtime.evaluate', { expression: `(() => {
        const subject = document.querySelector('[name=subjectbox]');
        subject.value = '';
        subject.dispatchEvent(new Event('input', { bubbles: true }));
        const editor = document.querySelector('[g_editable]');
        editor.innerText = 'Request the agenda';
        editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
      })()` });
      await clickGmail('.gmail-reply__button');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (!await readGmail('editor.innerText.includes("Please send the meeting agenda.") && document.querySelector("[name=subjectbox]").value === "Meeting agenda"')) throw new Error('Compose failed to generate subject and body.');
      console.log('✓ Gmail Compose cancels stale approval, preserves existing subject, and generates a missing subject');
      // A popped-out reply has a visible Re: subject with the thread still
      // open behind it. It must remain a reply and use the actual Gmail theme.
      await gmail.send('Runtime.evaluate', {expression:`(() => {
        const editor = document.querySelector('[g_editable]');
        const subject = document.querySelector('[name=subjectbox]');
        subject.value = 'Re: Meeting agenda';
        subject.dispatchEvent(new Event('input',{bubbles:true}));
        editor.innerHTML = ${JSON.stringify(originalGmailDraft)};
        editor.style.backgroundColor = 'rgb(255,255,255)';
        editor.dispatchEvent(new InputEvent('input',{bubbles:true}));
      })()`});
      if (!await readGmail('ui.querySelector(".gmail-reply__button")?.textContent.includes("Draft reply") && ui.querySelector(".gmail-reply")?.dataset.theme === "light"')) throw new Error('Popped-out reply or light theme not detected.');
      // A detached Re: subject alone cannot authenticate the background pane.
      const beforePopout = emailRequests;
      await clickGmail('.gmail-reply__button');
      if (!await readGmail('ui.querySelector(".gmail-reply__status")?.textContent.includes("Cannot verify") && !ui.querySelector(".pc-secret-notice:not([hidden])")')) throw Error('Unverified pop-out was allowed');
      await gmail.send('Runtime.evaluate',{expression:`(() => {
        document.querySelector('[role="dialog"]').dataset.threadId='thread-A';
        document.querySelector('[role="main"]').dataset.threadId='thread-B';
      })()`});
      await clickGmail('.gmail-reply__button');
      if (!await readGmail('ui.querySelector(".gmail-reply__status")?.textContent.includes("Cannot verify") && !ui.querySelector(".pc-secret-notice:not([hidden])")')) throw Error('Mismatched thread was allowed');
      await gmail.send('Runtime.evaluate',{expression:`document.querySelector('[role="main"]').dataset.threadId='thread-A'`});
      await clickGmail('.gmail-reply__button');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (emailRequests !== beforePopout) throw new Error('Popped-out reply dispatched before approval.');
      if (!await readGmail('getComputedStyle(ui.querySelector(".gmail-reply__notice")).backgroundColor === "rgb(255, 255, 255)"')) throw new Error('Light Gmail approval lacks its opaque surface.');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      await checkBody('Thursday works for me. Could you send the agenda?');
      await gmail.send('Runtime.evaluate', {expression:`document.querySelector('[g_editable]').style.backgroundColor = 'rgb(12,16,24)'`});
      if (!await readGmail('ui.querySelector(".gmail-reply")?.dataset.theme === "dark"')) throw new Error('Gmail dark theme update failed.');
      await setGmailDraft(originalGmailDraft);
      const beforeDarkPopout = emailRequests;
      await clickGmail('.gmail-reply__button');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (!await readGmail('ui.querySelector(".gmail-reply")?.dataset.theme === "dark" && ui.querySelector(".pc-secret-notice:not([hidden])")?.textContent.includes("visible conversation")')) throw new Error('Dark pop-out approval missing or wrong scope.');
      await gmail.send('Runtime.evaluate', { expression: `(() => {
        const subject = document.querySelector('[name=subjectbox]');
        subject.value = 'Re: Updated agenda';
        subject.dispatchEvent(new Event('input', { bubbles: true }));
      })()` });
      if (!await readGmail('!ui.querySelector(".pc-secret-notice:not([hidden])") && ui.querySelector(".gmail-reply__status")?.textContent.includes("Your edits were kept") && editor.innerText.includes("Ask for an agenda.")')) throw new Error('Pop-out subject change did not cancel consent.');
      if (emailRequests !== beforeDarkPopout) throw new Error('Stale pop-out request was sent.');
      await clickGmail('.gmail-reply__button');
      await gmailButton('.pc-secret-notice:not([hidden]) [data-act="send"]');
      if (emailRequests !== beforeDarkPopout) throw new Error('Dark pop-out sent before approval.');
      await clickGmail('.pc-secret-notice:not([hidden]) [data-act="send"]');
      await checkBody('Thursday works for me. Could you send the agenda?');
      if (!await readGmail('document.querySelector("[name=subjectbox]").value === "Re: Updated agenda"')) throw new Error('Pop-out reply changed its subject.');
      console.log('✓ Popped-out Gmail reply requires approval and follows light/dark themes');
      console.log('✓ Dark pop-out subject edits cancel stale approval and preserve protected text');
      gmail.close();
      await testReplyIntegration({optionsClient, saveSiteSettings, requests:replyRequests, expected:expectedReplies, memoryRequests});
      optionsClient.close();
      otherClient.close();
    } finally {
      for (const t of pendingMockTimers) clearTimeout(t);
      pendingMockTimers.clear();
      server.close();
    }

    console.log('\n🎉 ALL 6 AUTOMATED VERIFICATION TESTS PASSED SUCCESSFULLY! 🎉');
  } finally {
    if (browserSocket) {
      let browserClient;
      try {
        await Promise.race([
          (async () => {
            browserClient = await createCdpClient(browserSocket);
            await browserClient.send('Browser.close');
          })(),
          sleep(1500)
        ]);
      } catch {} finally {
        browserClient?.close();
      }
      await sleep(350);
    }
    /* Tear down only the browser tree we spawned.
       `taskkill /T` on Windows and `-pid` group kill on POSIX prevent orphaned
       child processes (zygote/GPU/renderers) from lingering on the debug port. */
    const pid = browserProcess.pid;
    if (pid) {
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
      } else {
        try { process.kill(-pid, 'SIGTERM'); } catch {}
        await sleep(350);
        try { process.kill(-pid, 'SIGKILL'); } catch {}
      }
    }
    try { browserProcess.kill('SIGKILL'); } catch {}
    await sleep(1200);

    /* Chromium keeps file handles open for a moment after the process dies, so a
       single rmSync loses the race and leaks a ~12 MB profile into %TEMP% on every
       run. Retry briefly, then report rather than swallow — a silent failure here
       quietly filled the temp directory with eight orphaned profiles. */
    let removed = false;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(TEMP_USER_DATA, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
        removed = !fs.existsSync(TEMP_USER_DATA);
        if (removed) break;
      } catch {}
      await sleep(700);
    }
    if (!removed) {
      console.warn(`⚠ Could not remove temp profile ${TEMP_USER_DATA} — delete it manually.`);
    }
    try { fs.rmSync(extUnderTest, { recursive: true, force: true }); } catch {}
    try { fs.rmdirSync(TEMP_ROOT); } catch {}
  }
}

runTests().catch(err => {
  console.error('\n❌ Verification Failed:', err);
  process.exit(1);
});
