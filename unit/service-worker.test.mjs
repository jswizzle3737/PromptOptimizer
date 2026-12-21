import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeStub } from './helpers.mjs';

/* The worker registers its listeners at import time, so stub chrome first, import
   once, and drive the captured listeners with per-test behaviour. */
const listeners = {};
const on = name => ({ addListener: fn => { (listeners[name] ||= []).push(fn); } });

const calls = [];
const behaviour = {};
let registered = [];

function resetBehaviour() {
  calls.length = 0;
  registered = [];
  for (const k of Object.keys(behaviour)) delete behaviour[k];
  Object.assign(behaviour, {
    sendMessage: async () => ({ opened: true }),
    executeScript: async () => undefined,
    openPanel: async () => undefined,
    contains: async () => true,
    queryTabs: async () => [{ id: 7 }],
    getTab: async id => ({ id, url: 'https://chatgpt.com/c/one', incognito: false })
  });
}
resetBehaviour();

const stub = installChromeStub();
let storageAccessLevel;
chrome.storage.local.setAccessLevel = async options => { storageAccessLevel = options.accessLevel; };
let sessionAccessLevel;
chrome.storage.session.setAccessLevel = async options => { sessionAccessLevel = options.accessLevel; };
chrome.storage.session.getKeys = async () => Object.keys(stub.__session);
Object.assign(globalThis.chrome, {
  runtime: {
    id: 'fixture',
    getURL: path => 'chrome-extension://fixture/' + path,
    onInstalled: on('installed'),
    onStartup: on('startup'),
    onMessage: on('message'),
    onConnect: on('connect'),
    openOptionsPage: async () => { calls.push(['openOptionsPage']); }
  },
  permissions: {
    onRemoved: on('permRemoved'),
    contains: async q => { calls.push(['contains', q]); return behaviour.contains(q); },
    remove: async q => { calls.push(['remove', q]); }
  },
  contextMenus: {
    onClicked: on('menu'),
    removeAll: async () => { calls.push(['removeAll']); },
    create: o => { calls.push(['create', o.id]); }
  },
  commands: { onCommand: on('command') },
  tabs: {
    onRemoved: on('tabRemoved'),
    get: id => behaviour.getTab(id),
    sendMessage: async (id, msg) => { calls.push(['sendMessage', id, msg]); return behaviour.sendMessage(id, msg); },
    query: async q => { calls.push(['query', q]); return behaviour.queryTabs(q); }
  },
  scripting: {
    insertCSS: async o => { calls.push(['insertCSS', o.target.tabId]); },
    executeScript: async o => { calls.push(['executeScript', o.target.tabId]); return behaviour.executeScript(o); },
    getRegisteredContentScripts: async () => registered,
    registerContentScripts: async list => { calls.push(['register', list[0].id, list[0].matches]); registered.push(...list); },
    unregisterContentScripts: async ({ ids }) => { calls.push(['unregister', ids]); registered = registered.filter(s => !ids.includes(s.id)); }
  },
  sidePanel: {
    setOptions: async o => { calls.push(['panelOptions', o]); },
    open: async options => { calls.push(['openPanel']); return behaviour.openPanel(options); }
  },
  action: {
    onClicked: on('action'),
    setBadgeText: async o => { calls.push(['badge', o.text, o.tabId]); },
    setTitle: async o => { calls.push(['title', o.title, o.tabId]); }
  }
});

await import('../background/service-worker.js');

const fire = (name, ...args) => Promise.all((listeners[name] || []).map(fn => fn(...args)));
const names = () => calls.map(c => c[0]);
const sent = () => calls.filter(c => c[0] === 'sendMessage').map(c => c[2]);

beforeEach(() => {
  resetBehaviour();
  for (const k of Object.keys(stub)) if (k !== '__session') delete stub[k];
  for (const k of Object.keys(stub.__session)) delete stub.__session[k];
});

/* ----------------------------------------------------------- opening */

test('context menu with a selection messages the tab and runs immediately', async () => {
  await fire('menu', { menuItemId: 'promptcraft-optimize-selection', selectionText: '  fix my draft ' }, { id: 7 });
  assert.deepEqual(sent(), [{
    type: 'OPEN_OPTIMIZER_MODAL',
    payload: { text: 'fix my draft', autoRun: true, fromContextMenu: true }
  }]);
  assert.ok(!names().includes('executeScript'), 'no injection when the script is already there');
});

test('context menu on an empty editable still opens the modal, without auto-run', async () => {
  await fire('menu', { menuItemId: 'promptcraft-optimize-selection', selectionText: '' }, { id: 7 });
  assert.equal(sent().length, 1);
  assert.equal(sent()[0].payload.text, '');
  assert.equal(sent()[0].payload.autoRun, false);
});

test('other menu ids are ignored', async () => {
  await fire('menu', { menuItemId: 'something-else', selectionText: 'x' }, { id: 7 });
  assert.equal(calls.length, 0);
});

test('a tab with no content script gets one injected, then the message', async () => {
  let first = true;
  behaviour.sendMessage = async () => {
    if (first) { first = false; throw new Error('Receiving end does not exist'); }
    return { opened: true };
  };
  await fire('menu', { menuItemId: 'promptcraft-optimize-selection', selectionText: 'hello' }, { id: 7 });
  assert.deepEqual(names().filter(n => n !== 'query'), ['sendMessage', 'insertCSS', 'executeScript', 'sendMessage']);
});

test('delivered but unacknowledged modal request retries injection and falls back safely', async () => {
  behaviour.sendMessage = async () => undefined;
  await fire('menu', { menuItemId: 'promptcraft-optimize-selection', selectionText: 'synthetic draft' }, { id: 7 });
  assert.deepEqual(names().filter(n => n !== 'query'), ['sendMessage', 'insertCSS', 'executeScript', 'sendMessage', 'panelOptions', 'openPanel']);
  assert.equal(stub.__session['promptcraft_pending.7'].text, 'synthetic draft');
  assert.ok(!('promptcraft_pending.7' in stub));
});

test('failed initialization response falls back; superseded request does not open a second surface', async () => {
  behaviour.sendMessage = async () => ({ opened: false });
  await fire('menu', { menuItemId: 'promptcraft-optimize-selection', selectionText: '' }, { id: 7 });
  assert.ok(names().includes('openPanel'));
  calls.length = 0;
  behaviour.sendMessage = async () => ({ opened: false, superseded: true });
  await fire('command', 'open-optimizer', { id: 7 });
  assert.deepEqual(names(), ['sendMessage']);
});

test('a page extensions cannot script falls back to the side panel with the text parked', async () => {
  behaviour.sendMessage = async () => { throw new Error('nope'); };
  behaviour.executeScript = async () => { throw new Error('Cannot access a chrome:// URL'); };
  await fire('menu', { menuItemId: 'promptcraft-optimize-selection', selectionText: 'my draft' }, { id: 7 });

  assert.ok(names().includes('openPanel'));
  assert.equal(stub.__session['promptcraft_pending.7'].text, 'my draft');
  assert.equal(stub.__session['promptcraft_pending.7'].autoRun, true);
  assert.ok(!('promptcraft_pending.7' in stub), 'never written to persistent storage');
});

test('if even the panel cannot open, the user is told through the badge', async () => {
  behaviour.sendMessage = async () => { throw new Error('nope'); };
  behaviour.executeScript = async () => { throw new Error('restricted'); };
  behaviour.openPanel = async () => { throw new Error('no window'); };
  await fire('menu', { menuItemId: 'promptcraft-optimize-selection', selectionText: 'x' }, { id: 7 });
  assert.ok(calls.some(c => c[0] === 'badge' && c[1] === '!' && c[2] === 7));
  assert.ok(calls.some(c => c[0] === 'title' && c[2] === 7));
  await fire('tabRemoved', 7);
  assert.equal(stub.__session['promptcraft_pending.7'], undefined);
});

test('closing tabs during browser shutdown tolerates session storage teardown', async t => {
  t.mock.method(chrome.storage.session, 'remove', async () => {
    throw new Error('The browser is shutting down.');
  });
  await fire('tabRemoved', 7);
});

test('keyboard command opens the modal in the tab it was invoked on', async () => {
  await fire('command', 'open-optimizer', { id: 9 });
  assert.deepEqual(sent(), [{
    type: 'OPEN_OPTIMIZER_MODAL',
    payload: { text: '', fromShortcut: true }
  }]);
  assert.equal(calls.find(c => c[0] === 'sendMessage')[1], 9);
});

test('keyboard command without a tab argument looks up the active tab', async () => {
  await fire('command', 'open-optimizer', undefined);
  assert.equal(calls.find(c => c[0] === 'sendMessage')[1], 7);
});

test('other commands are ignored', async () => {
  await fire('command', 'unrelated', { id: 9 });
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------- install/update */

test('install recreates the menu from scratch and migrates stored settings', async () => {
  Object.assign(stub, { promptcraft_settings: { schemaVersion: 2, geminiModel: 'gemini-1.5-flash' } });
  await fire('installed', { reason: 'update' });
  assert.deepEqual(names().slice(0, 2), ['removeAll', 'create'], 'removeAll must precede create');
  assert.equal(stub.promptcraft_settings.schemaVersion, 6);
  assert.notEqual(stub.promptcraft_settings.geminiModel, 'gemini-1.5-flash');
});

/* ----------------------------------------------------------- site opt-in */

const send = (message, sender = { url: 'chrome-extension://fixture/options/options.html' }) => new Promise(resolve => {
  const [listener] = listeners.message;
  listener(message, sender, resolve);
});

/* Private, sender-scoped recovery; never the host page's Web Storage. */
const draftSender = (id = 7, page = 'https://chatgpt.com/c/one') => ({
  id: chrome.runtime.id, tab: { id, url: page, incognito: false }, frameId: 0, url: page
});
const pageOne = 'https://chatgpt.com/c/one';
const draft = (type, sender, message = {}) => send({ type, page: pageOne, ...message }, sender);
test('draft save/load is extension-session only, scoped to tab and route', async () => {
  assert.equal((await draft('DRAFT_SAVE', draftSender(), { text: 'synthetic unsent draft' })).success, true);
  assert.equal(sessionAccessLevel, 'TRUSTED_CONTEXTS');
  assert.deepEqual((await draft('DRAFT_LOAD', draftSender())).snapshot?.text, 'synthetic unsent draft');
  assert.equal((await draft('DRAFT_LOAD', draftSender(8))).snapshot, null);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(stub).filter(([key]) => key !== '__session'))).includes('synthetic unsent draft'), false);
  const pageTwo = 'https://chatgpt.com/c/two';
  behaviour.getTab = async id => ({ id, url: pageTwo, incognito: false });
  assert.equal((await draft('DRAFT_LOAD', draftSender(7, pageTwo), { page: pageTwo })).snapshot, null);
  // MessageSender can retain the original document URL across same-document navigation.
  assert.deepEqual(await draft('DRAFT_LOAD', draftSender(), { page: pageTwo }), {success:true,snapshot:null});
  // Original-route data must also be unavailable while the real tab is elsewhere.
  assert.equal((await draft('DRAFT_LOAD', draftSender())).success, false);
});

test('draft load sweeps expired snapshots without deleting unrelated session data', async () => {
  const expired = 'pc_private_draft_v1:92:https://chatgpt.com/c/old';
  const live = 'pc_private_draft_v1:93:https://chatgpt.com/c/live';
  await chrome.storage.session.set({
    [expired]: {v:1,text:'expired',savedAt:Date.now()-25*60*60*1000},
    [live]: {v:1,text:'live',savedAt:Date.now()},
    unrelated_fixture: {savedAt:0}
  });
  assert.equal((await draft('DRAFT_LOAD', draftSender())).success, true);
  assert.equal(stub.__session[expired], undefined);
  assert.equal(stub.__session[live].text, 'live');
  assert.deepEqual(stub.__session.unrelated_fixture, {savedAt:0});
});

test('same-document SPA may retain sender URL while live tab route controls recovery', async () => {
  const pageTwo = 'https://chatgpt.com/c/two';
  const staleSender = {...draftSender(), origin:'https://chatgpt.com', documentLifecycle:'active'};
  assert.equal((await draft('DRAFT_SAVE', staleSender, {text:'old conversation'})).success, true);
  behaviour.getTab = async id => ({id, url:pageTwo, incognito:false});
  const current = await draft('DRAFT_LOAD', staleSender, {page:pageTwo});
  assert.deepEqual(current, {success:true,snapshot:null});
  assert.equal((await draft('DRAFT_SAVE', staleSender, {page:pageTwo,text:'new conversation'})).success,true);
  assert.equal((await draft('DRAFT_LOAD', staleSender)).success,false);
  assert.equal((await draft('DRAFT_LOAD', {...staleSender, origin:'https://example.com'}, {page:pageTwo})).success,false);
  assert.equal((await draft('DRAFT_LOAD', {...staleSender, documentLifecycle:'cached'}, {page:pageTwo})).success,false);
  assert.equal((await draft('DRAFT_LOAD', staleSender, {page:pageTwo})).snapshot.text,'new conversation');
  behaviour.getTab = async id => ({id,url:'https://example.com/c/two',incognito:false});
  assert.equal((await draft('DRAFT_LOAD', staleSender, {page:'https://example.com/c/two'})).success,false);
  assert.equal((await draft('DRAFT_LOAD', staleSender, {page:pageTwo})).success,false);
});

test('draft rejects missing or foreign sender, subframe, incognito, and page spoofing', async () => {
  const sender = draftSender();
  for (const bad of [
    { ...sender, id: 'not-the-extension' },
    { ...sender, id: undefined },
    { ...sender, frameId: 2 },
    { ...sender, tab: { ...sender.tab, incognito: true } },
    { ...sender, tab: undefined },
    { ...sender, url: 'https://example.com/c/one' },
    { ...sender, url: 'chrome-extension://fixture/options/options.html' }
  ]) assert.equal((await draft('DRAFT_SAVE', bad, { text: 'reject me' })).success, false);
  assert.equal((await draft('DRAFT_SAVE', sender, { page: 'https://example.com/', text: 'reject me' })).success, false);
  assert.equal((await draft('DRAFT_SAVE', sender, { text: { arbitrary: true } })).success, false);
  assert.deepEqual(Object.keys(stub.__session), []);
});

test('draft dismiss and tab close delete private drafts, not another tab or user-data keys', async () => {
  await draft('DRAFT_SAVE', draftSender(), { text: 'tab seven' });
  await draft('DRAFT_SAVE', draftSender(8), { text: 'tab eight' });
  assert.equal((await draft('DRAFT_CLEAR', draftSender())).success, true);
  assert.equal((await draft('DRAFT_LOAD', draftSender())).snapshot, null);
  await draft('DRAFT_SAVE', draftSender(), { text: 'tab seven again' });
  await fire('tabRemoved', 7);
  assert.equal((await draft('DRAFT_LOAD', draftSender())).snapshot, null);
  assert.equal((await draft('DRAFT_LOAD', draftSender(8))).snapshot?.text, 'tab eight');
});

test('draft save and clear serialize so a slow older write cannot resurrect a dismissed draft', async t => {
  let release, started;
  const held = new Promise(resolve => { release = resolve; });
  const begin = new Promise(resolve => { started = resolve; });
  const realSet = chrome.storage.session.set;
  t.mock.method(chrome.storage.session, 'set', async obj => { started(); await held; return realSet(obj); });
  const saving = draft('DRAFT_SAVE', draftSender(), { text: 'slow' });
  const ready = await Promise.race([begin.then(() => true), saving.then(() => false)]);
  assert.equal(ready, true, 'save must reach private session storage');
  const clearing = draft('DRAFT_CLEAR', draftSender());
  release();
  assert.equal((await saving).success, true);
  assert.equal((await clearing).success, true);
  assert.equal((await draft('DRAFT_LOAD', draftSender())).snapshot, null);
});

test('a web page cannot enable a site', async () => {
  const res = await send({ type: 'ENABLE_SITE', origin: 'https://example.com' }, { tab: { id: 1 } });
  assert.equal(res.success, false);
  assert.match(res.error, /not allowed/i);
  assert.ok(!names().includes('register'));
});

test('enabling a site requires a permission the user actually granted', async () => {
  behaviour.contains = async () => false;
  const res = await send({ type: 'ENABLE_SITE', origin: 'https://example.com' });
  assert.equal(res.success, false);
  assert.match(res.error, /permission/i);
  assert.ok(!names().includes('register'));
});

test('enabling a site registers a script for that origin only and records it', async () => {
  const res = await send({ type: 'ENABLE_SITE', origin: 'https://example.com/some/path?q=1' });
  assert.equal(res.success, true);
  assert.equal(res.origin, 'https://example.com');
  const reg = calls.find(c => c[0] === 'register');
  assert.deepEqual(reg[2], ['https://example.com/*']);
  assert.deepEqual(stub.promptcraft_sites, ['https://example.com']);
});

test('non-web origins are refused', async () => {
  const res = await send({ type: 'ENABLE_SITE', origin: 'chrome://extensions' });
  assert.equal(res.success, false);
});

test('enabling also injects into the page the user is on', async () => {
  await send({ type: 'ENABLE_SITE', origin: 'https://example.com', tabId: 5 });
  assert.ok(calls.some(c => c[0] === 'executeScript' && c[1] === 5));
});

test('disabling a site drops the opt-in and its registered script', async () => {
  await send({ type: 'ENABLE_SITE', origin: 'https://example.com' });
  calls.length = 0;
  behaviour.contains = async () => false; // permission is gone after removal
  const res = await send({ type: 'DISABLE_SITE', origin: 'https://example.com' });
  assert.equal(res.success, true);
  assert.deepEqual(stub.promptcraft_sites, []);
  assert.ok(calls.some(c => c[0] === 'unregister'));
});

test('a revoked permission is reconciled on startup', async () => {
  await send({ type: 'ENABLE_SITE', origin: 'https://example.com' });
  calls.length = 0;
  behaviour.contains = async () => false;
  await fire('startup');
  assert.deepEqual(stub.promptcraft_sites, []);
  assert.ok(calls.some(c => c[0] === 'unregister'));
});

test('unknown message types get an error, not silence', async () => {
  const res = await send({ type: 'NOPE' });
  assert.equal(res.success, false);
  assert.match(res.error, /unknown/i);
});

test('OPEN_OPTIONS opens the extension options page from a page request', async () => {
  const res = await send({ type: 'OPEN_OPTIONS' }, { tab: { id: 3 } });
  assert.equal(res.success, true);
  assert.ok(names().includes('openOptionsPage'));
});

test('SET_ENGINE accepts freellmapi and rejects unknown engine ids', async () => {
  const ok = await send({ type: 'SET_ENGINE', payload: { engine: 'freellmapi' } }, { tab: { id: 3 } });
  assert.equal(ok.success, true);
  assert.equal(ok.preferredEngine, 'freellmapi');
  assert.equal(stub.promptcraft_settings.preferredEngine, 'freellmapi');

  const bad = await send({ type: 'SET_ENGINE', payload: { engine: 'madeup' } }, { tab: { id: 3 } });
  assert.equal(bad.success, false);
  assert.match(bad.error, /unknown engine/i);
});

/* ---------------------------------------------------------- saved prompts */

test('the in-page modal can save a labelled prompt through the worker', async () => {
  const res = await send({
    type: 'SAVE_PROMPT',
    payload: {
      title: 'Cold email', text: 'Write a cold email', original: 'cold email',
      labels: 'sales, email', framework: 'rtf', engine: 'offline'
    }
  }, { tab: { id: 3 } });
  assert.equal(res.success, true);
  assert.match(res.id, /^lib_/);
  assert.equal(stub.promptcraft_library.length, 1);
  assert.equal(stub.promptcraft_library[0].title, 'Cold email');
  assert.deepEqual(stub.promptcraft_library[0].labels, ['sales', 'email']);
});

test('saving an empty prompt is refused and nothing is stored', async () => {
  const res = await send({ type: 'SAVE_PROMPT', payload: { title: 'x', text: '   ' } }, { tab: { id: 3 } });
  assert.equal(res.success, false);
  assert.match(res.error, /empty/i);
  assert.ok(!('promptcraft_library' in stub));
});

test('LIBRARY_LABELS reports labels in use with counts', async () => {
  await send({ type: 'SAVE_PROMPT', payload: { text: 'one', labels: 'a, b' } }, { tab: { id: 3 } });
  await send({ type: 'SAVE_PROMPT', payload: { text: 'two', labels: 'a' } }, { tab: { id: 3 } });
  const res = await send({ type: 'LIBRARY_LABELS' }, { tab: { id: 3 } });
  assert.equal(res.success, true);
  assert.deepEqual(res.labels, [{ label: 'a', count: 2 }, { label: 'b', count: 1 }]);
});

/* ----------------------------------------------------------- design from a page */

test('the in-page design picker writes one field through the worker', async () => {
  Object.assign(stub, {
    promptcraft_settings: { schemaVersion: 5, theme: 'dark', geminiApiKey: 'keep-me', preferredEngine: 'offline' }
  });
  const res = await send({ type: 'SET_THEME', payload: { theme: 'ember' } }, { tab: { id: 3 } });
  assert.equal(res.success, true);
  assert.equal(res.theme, 'ember');
  assert.equal(stub.promptcraft_settings.theme, 'ember');
  assert.equal(stub.promptcraft_settings.geminiApiKey, 'keep-me', 'other fields, keys included, are untouched');
  assert.equal(stub.promptcraft_settings.preferredEngine, 'offline');
  assert.equal(stub.promptcraft_settings.schemaVersion, 6);
});

test('a page cannot store an arbitrary or retired design', async () => {
  for (const bad of ['<script>', 'cyberpunk', '', undefined]) {
    const res = await send({ type: 'SET_THEME', payload: { theme: bad } }, { tab: { id: 3 } });
    assert.equal(res.success, true);
    assert.equal(res.theme, 'dark', 'falls back to the default for ' + String(bad));
  }
});

test('the in-page design write migrates old settings instead of preserving them stale', async () => {
  Object.assign(stub, { promptcraft_settings: { schemaVersion: 2, geminiModel: 'gemini-1.5-flash', theme: 'dark' } });
  await send({ type: 'SET_THEME', payload: { theme: 'harbor' } }, { tab: { id: 3 } });
  assert.equal(stub.promptcraft_settings.schemaVersion, 6);
  assert.notEqual(stub.promptcraft_settings.geminiModel, 'gemini-1.5-flash');
});

/* ----------------------------------------------------------- streaming port */

/** A fake runtime Port: records what the worker posts, lets the test post. */
function fakePort(name = 'optimize', sender = {}) {
  const msgL = [];
  const discL = [];
  const posted = [];
  return {
    name,
    sender,
    posted,
    onMessage: { addListener: fn => msgL.push(fn) },
    onDisconnect: { addListener: fn => discL.push(fn) },
    postMessage: m => posted.push(m),
    send: m => Promise.all(msgL.map(fn => fn(m))),
    disconnect: () => discL.forEach(fn => fn())
  };
}

const settle = () => new Promise(r => setTimeout(r, 30));

test('optimize port: an offline run posts start-free done with the result', async () => {
  stub.promptcraft_settings = { schemaVersion: 5, preferredEngine: 'offline' };
  const port = fakePort();
  await fire('connect', port);
  await port.send({ type: 'start', payload: { text: 'write a haiku' } });
  await settle();
  const done = port.posted.find(m => m.type === 'done');
  assert.ok(done, JSON.stringify(port.posted));
  assert.equal(done.data.engine, 'offline');
  assert.ok(done.data.optimized.length > 20);
});

test('a failed history write returns a usable rewrite and a history warning', async () => {
  const write = chrome.storage.local.set;
  chrome.storage.local.set = async changes => {
    if ('promptcraft_history' in changes) throw new Error('Storage is full');
    return write(changes);
  };
  try {
    const port = fakePort();
    await fire('connect', port);
    await port.send({ type: 'start', payload: { engine: 'offline', text: 'Write a test plan' } });
    const done = port.posted.at(-1);
    assert.equal(done.type, 'done');
    assert.match(done.data.optimized, /Write a test plan/i);
    assert.match(done.data.historyWarning, /could not be saved to history/i);
  } finally {
    chrome.storage.local.set = write;
  }
});

test('Gmail drafting requires an opted-in top-level Gmail page', async () => {
  const gmail = 'https://mail.google.com/mail/u/0/';
  const cases = [
    { frameId: 0, url: gmail, tab: { url: gmail } },
    { frameId: 1, url: gmail, tab: { url: gmail }, optedIn: true },
    { frameId: 0, url: 'https://example.com/', tab: { url: gmail }, optedIn: true }
  ];
  for (const { optedIn, ...sender } of cases) {
    stub.promptcraft_sites = optedIn ? ['https://mail.google.com'] : [];
    const port = fakePort('optimize', sender);
    await fire('connect', port);
    await port.send({ type: 'start', payload: { action: 'draft-gmail', email: 'Can we meet Thursday?' } });
    assert.equal(port.posted.at(-1).type, 'error');
    assert.match(port.posted.at(-1).error, /enable the reply star/i);
  }
});

test('writes from separate extension surfaces retain both settings changes and library entries', async () => {
  const write = (operation, payload) => send({ type: 'WRITE_USER_DATA', operation, payload });
  const results = await Promise.all([
    write('saveSettings', { variantCount: 3 }),
    send({ type: 'SET_THEME', payload: { theme: 'rose' } }, { tab: { id: 7 } }),
    write('saveToLibrary', { text: 'Draft saved by the popup' }),
    send({ type: 'SAVE_PROMPT', payload: { text: 'Draft saved from the page' } }, { tab: { id: 7 } })
  ]);
  assert.ok(results.every(result => result.success));
  assert.equal(stub.promptcraft_settings.theme, 'rose');
  assert.equal(stub.promptcraft_settings.variantCount, 3);
  assert.deepEqual(stub.promptcraft_library.map(entry => entry.text).sort(),
    ['Draft saved by the popup', 'Draft saved from the page']);
});

test('provider approval covers page context, edited results, custom instructions and system guidelines', async t => {
  const originalFetch = globalThis.fetch;
  const outbound = [];
  globalThis.fetch = async (_url, init) => {
    outbound.push(JSON.parse(init.body).messages);
    return Response.json({ choices: [{ message: { content: 'A completed rewrite' } }] });
  };
  const text = 'Write a test plan';
  const marker = 'password=fixture-only-password';
  const cases = [
    ['context', { text, context: marker, variantCount: 2 }],
    ['edited result', { action: 'refine', kind: 'shorter', text, previous: marker }],
    ['custom instruction', { action: 'refine', kind: 'custom', text, previous: text, instruction: marker }],
    ['system guidelines', { text }, { customSystemPrompt: marker }],
    ['clarification', { action: 'clarify', text: marker }],
    ['repair', { action: 'repair', text: marker }]
  ];
  try {
    for (const [title, payload, settings] of cases) {
      await t.test(title, async () => {
        stub.promptcraft_settings = { schemaVersion: 6, preferredEngine: 'openai', openaiApiKey: 'fixture-only', ...settings };
        const port = fakePort();
        await fire('connect', port);
        const sentBefore = outbound.length;
        const running = port.send({ type: 'start', payload });
        await settle();
        const approval = port.posted.find(message => message.type === 'approval');
        assert.equal(approval.details.origin, 'https://api.openai.com');
        assert.deepEqual(approval.details.secrets, ['a password']);
        assert.equal(JSON.stringify(approval).includes(marker), false);
        assert.equal(outbound.length, sentBefore);
        await port.send({ type: 'approval', id: approval.id + 1, approved: true });
        assert.equal(outbound.length, sentBefore);
        const approved = title === 'context';
        await port.send({ type: 'approval', id: approval.id, approved });
        await running;
        assert.equal(port.posted.at(-1).type, approved ? 'done' : 'cancelled');
        assert.equal(outbound.length, sentBefore + Number(approved));
        if (approved) {
          assert.ok(outbound.at(-1).every(message => !message.content.includes(marker)));
          assert.ok(outbound.at(-1).some(message => message.content.includes('[REDACTED]')));
        }
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('optimize port: cancel aborts an in-flight request and reports cancelled', async () => {
  stub.promptcraft_settings = { schemaVersion: 5, preferredEngine: 'openai', openaiApiKey: 'K' };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((_, reject) =>
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  try {
    const port = fakePort();
    await fire('connect', port);
    const running = port.send({ type: 'start', payload: { text: 'write a haiku' } });
    await settle();
    await port.send({ type: 'cancel' });
    await running;
    await settle();
    assert.deepEqual(port.posted.map(m => m.type), ['start', 'cancelled']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('optimize port: refine routes to refinePrompt and errors are posted, not thrown', async () => {
  stub.promptcraft_settings = { schemaVersion: 5, preferredEngine: 'offline' };
  const port = fakePort();
  await fire('connect', port);
  await port.send({ type: 'start', payload: { action: 'refine', kind: 'shorter', previous: 'x', text: 'y' } });
  await settle();
  const last = port.posted.at(-1);
  assert.equal(last.type, 'error');
  assert.match(last.error, /needs an AI engine/);
});

test('optimize port: custom refine forwards instruction and records history', async () => {
  stub.promptcraft_settings = { schemaVersion: 5, preferredEngine: 'freellmapi', freellmapiApiKey: 'K' };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'YAML version of the prompt' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  try {
    const port = fakePort();
    await fire('connect', port);
    await port.send({
      type: 'start',
      payload: {
        action: 'refine',
        kind: 'custom',
        instruction: 'Output YAML only',
        previous: 'Act as a security reviewer.',
        text: 'review security'
      }
    });
    await settle();
    const done = port.posted.find(m => m.type === 'done');
    assert.ok(done, JSON.stringify(port.posted));
    assert.equal(done.data.engine, 'freellmapi');
    assert.equal(done.data.refinement, 'custom');
    assert.equal(done.data.optimized, 'YAML version of the prompt');
    assert.match(requests[0].url, /^http:\/\/127.0.0.1:31415\/v1\/chat\/completions$/);
    assert.match(requests[0].body.messages[1].content, /<instruction>\nOutput YAML only\n<\/instruction>/);
    assert.equal(stub.promptcraft_history.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('optimize port: start events carry model ID across ordered same-provider fallback', async () => {
  stub.promptcraft_settings = {
    schemaVersion: 5,
    preferredEngine: 'openai',
    openaiApiKey: 'K',
    openaiModel: 'gpt-4.1',
    allowCloudFallback: true,
    fallback1Engine: 'openai',
    fallback1Model: 'gpt-4o-mini'
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.model === 'gpt-4.1') {
      return new Response(JSON.stringify({ error: { message: 'Model overloaded' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Fallback model rewrite' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  try {
    const port = fakePort();
    await fire('connect', port);
    const running = port.send({ type: 'start', payload: { text: 'write a test plan' } });
    await settle();
    const approval = port.posted.find(m => m.type === 'approval');
    assert.equal(approval.details.origin, 'https://api.openai.com');
    assert.equal(approval.details.model, 'gpt-4o-mini');
    assert.equal(approval.details.fallback, true);
    assert.equal(port.posted.some(message => message.type === 'done'), false);
    await port.send({ type: 'approval', id: approval.id, approved: true });
    await running;
    const starts = port.posted.filter(m => m.type === 'start');
    assert.deepEqual(starts.map(s => [s.engine, s.model]), [
      ['openai', 'gpt-4.1'],
      ['openai', 'gpt-4o-mini']
    ]);
    const done = port.posted.find(m => m.type === 'done');
    assert.equal(done.data.engine, 'openai');
    assert.equal(done.data.model, 'gpt-4o-mini');
    assert.equal(done.data.requestedModel, 'gpt-4.1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('optimize port: repair runs without adding history and forwards 429 retry status', async () => {
  stub.promptcraft_settings = {
    schemaVersion: 5,
    preferredEngine: 'freellmapi',
    freellmapiApiKey: 'K',
    freellmapiBaseUrl: 'http://127.0.0.1:31415/v1'
  };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { message: 'Slow down' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '0.02' }
      });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'write a test for login' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  try {
    const port = fakePort();
    await fire('connect', port);
    await port.send({ type: 'start', payload: { action: 'repair', text: 'wrte a tst for lgoin' } });
    await new Promise(r => setTimeout(r, 80));

    const statusMsg = port.posted.find(m => m.type === 'status');
    assert.ok(statusMsg, `expected retry status message, got ${JSON.stringify(port.posted)}`);
    assert.equal(statusMsg.kind, 'retry');
    assert.equal(statusMsg.status, 429);

    const done = port.posted.find(m => m.type === 'done');
    assert.ok(done, JSON.stringify(port.posted));
    assert.equal(done.data.changed, true);
    assert.equal(done.data.repaired, 'write a test for login');
    assert.equal(stub.promptcraft_history, undefined, 'repair must not pollute prompt history');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OPTIMIZE_PROMPT honors action: repair cleanly', async () => {
  stub.promptcraft_settings = { schemaVersion: 5, preferredEngine: 'offline' };
  const res = await send({ type: 'OPTIMIZE_PROMPT', payload: { action: 'repair', text: 'fix typo' } }, { tab: { id: 4 } });
  assert.equal(res.success, true);
  assert.equal(res.data.changed, false);
  assert.equal(res.data.skipped, 'offline');
});

test('ports with other names are ignored', async () => {
  const port = fakePort('email-style');
  await fire('connect', port);
  await port.send({ type: 'start', payload: { text: 'x' } });
  await settle();
  assert.deepEqual(port.posted, []);
});

test('page state omits credentials, custom guidelines and arbitrary keys', async () => {
  stub.promptcraft_settings = { schemaVersion: 6, preferredEngine: 'openai', openaiApiKey: 'fixture-only', customSystemPrompt: 'private guideline', unknownSecret: 'private value' };
  const res = await send({ type: 'READ_STATE', keys: ['settings', 'sites', 'unknownSecret'] }, { tab: { id: 7 }, url: 'https://example.com' });
  assert.equal(res.success, true);
  assert.equal(res.state.settings.preferredEngine, 'openai');
  assert.ok(!JSON.stringify(res).includes('fixture-only'));
  assert.ok(!JSON.stringify(res).includes('private'));
  assert.ok(!Object.hasOwn(res.state, 'unknownSecret'));
});
test('Gmail summary asks for provider approval and sends no style or draft', async () => {
  const gmail = 'https://mail.google.com/mail/u/0/';
  stub.promptcraft_sites = ['https://mail.google.com'];
  stub.promptcraft_settings = { schemaVersion: 6, preferredEngine: 'openai', openaiApiKey: 'fixture-only' };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body);
    assert.match(request.messages[1].content, /<conversation>/);
    assert.doesNotMatch(request.messages[1].content, /private style|private draft/);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Key points\n- Meet Thursday' } }] }));
  };
  try {
    const port = fakePort('optimize', { frameId: 0, url: gmail, tab: { url: gmail } });
    await fire('connect', port);
    const pending = port.send({ type: 'start', payload: { action: 'draft-gmail', task: 'summary', email: 'Meet Thursday.', instructions: 'private style', draft: 'private draft' } });
    await settle();
    const approval = port.posted.find(m => m.type === 'approval');
    assert.ok(approval);
    assert.equal(approval.details.email, 'This sends the visible conversation only.');
    assert.equal(calls, 0);
    await port.send({ type: 'approval', id: approval.id, approved: true });
    await pending;
    assert.equal(calls, 1);
    assert.equal(port.posted.at(-1).type, 'done');
  } finally { globalThis.fetch = originalFetch; }
});

test('local credential storage is restricted and privileged writes require extension origin', async () => {
  assert.equal(storageAccessLevel, 'TRUSTED_CONTEXTS');
  const write = { type: 'WRITE_USER_DATA', operation: 'saveSettings', payload: { openaiApiKey: 'fixture-only' } };
  const denied = await send(write, { url: 'https://example.com/', tab: { id: 7 } });
  assert.equal(denied.success, false);
  const foreign = await send(write, { url: 'chrome-extension://foreign/options/options.html' });
  assert.equal(foreign.success, false);
  assert.equal((await send(write)).success, true);
  assert.equal(stub.promptcraft_settings.openaiApiKey, 'fixture-only');
});

test('optimization patches are isolated from credentials and preserve other selected controls', async () => {
  stub.promptcraft_settings = { schemaVersion: 6, preferredEngine: 'openai', openaiApiKey: 'fixture', modeId: 'coding', preferredTarget: 'claude', optimizationIntensity: 'balanced' };
  const sender = { tab: { id: 7 }, url: 'https://example.com' };
  const res = await send({ type: 'SET_OPTIMIZATION', payload: { optimizationIntensity: 'light', openaiApiKey: 'overwritten' } }, sender);
  assert.equal(res.success, true);
  assert.equal(res.settings.modeId, 'coding');
  assert.equal(res.settings.preferredTarget, 'claude');
  assert.equal(res.settings.optimizationIntensity, 'light');
  assert.equal(stub.promptcraft_settings.openaiApiKey, 'fixture');
  assert.ok(!Object.hasOwn(res.settings, 'openaiApiKey'));
});

test('canonical writing style is private to trusted pages and preserves selected samples', async () => {
  const profile = { instructions: 'Synthetic guidance', samples: [{ name: 'a.txt', text: 'Synthetic sample', selected: false }] };
  const write = { type: 'WRITE_USER_DATA', operation: 'saveEmailStyle', payload: profile };
  const page = { url: 'chrome-extension://fixture/options/email-reply.html' };
  const external = { url: 'https://mail.google.com/', tab: { id: 7 } };
  assert.equal((await send(write, external)).success, false);
  const otherPage = { url: 'chrome-extension://fixture/options/options.html' };
  assert.equal((await send(write, otherPage)).success, false);
  assert.equal((await send({ type: 'READ_EMAIL_STYLE' }, otherPage)).success, false);
  assert.equal((await send(write, page)).success, true);
  assert.equal((await send({ type: 'READ_EMAIL_STYLE' }, external)).success, false);
  assert.deepEqual((await send({ type: 'READ_EMAIL_STYLE' }, page)).data, profile);
  const safe = await send({ type: 'READ_STATE', keys: ['emailStyle', 'settings'] }, external);
  assert.ok(!JSON.stringify(safe).includes('Synthetic guidance'));
  await send({ ...write, payload: { instructions: '', samples: [] } }, page);
  assert.deepEqual((await send({ type: 'READ_EMAIL_STYLE' }, page)).data, { instructions: '', samples: [] });
});

test('v1.7.0-shaped saved state survives the worker upgrade and stays private', async () => {
  const settings = {
    schemaVersion: 6, preferredEngine: 'openrouter', openrouterApiKey: 'fixture-upgrade-key',
    openrouterModel: 'custom/upgrade-model', preferredFramework: 'custom-upgrade',
    theme: 'light', modeId: 'coding', preferredTarget: 'claude',
    optimizationIntensity: 'light', variantCount: 2, showDiffView: true,
    allowCloudFallback: true, fallback1Engine: 'anthropic', fallback1Model: 'claude-haiku-4-5',
    customSystemPrompt: 'Synthetic upgrade instruction', maxHistoryItems: 20
  };
  const framework = { id: 'custom-upgrade', name: 'Upgrade example', icon: '👩🏽‍💻', tagline: 'Synthetic', systemPrompt: 'Example instruction', template: '{{prompt}}' };
  const history = [{ id: 'hist-upgrade', timestamp: 12345, original: 'Synthetic input', optimized: 'Synthetic output', engine: 'openrouter', framework: 'custom-upgrade' }];
  const library = [{ id: 'lib-upgrade', title: 'Saved example', text: 'Synthetic library content', original: '', labels: ['example'], framework: 'custom-upgrade', engine: 'openrouter', createdAt: 12345, updatedAt: 12345 }];
  const style = { instructions: 'Synthetic writing preference', samples: [{ name: 'fixture.txt', text: 'Synthetic sample', selected: true }] };
  Object.assign(stub, { promptcraft_settings: settings, promptcraft_frameworks: [framework],
    promptcraft_history: history, promptcraft_library: library, 'promptoptimizer.emailStyle.v1': style });
  await fire('installed', { reason: 'update', previousVersion: '1.7.0' });
  for (const key of Object.keys(settings)) assert.deepEqual(stub.promptcraft_settings[key], settings[key], key);
  assert.deepEqual(stub.promptcraft_history, history);
  assert.deepEqual(stub.promptcraft_library, library);
  assert.deepEqual(stub.promptcraft_frameworks, [framework]);
  assert.deepEqual(stub['promptoptimizer.emailStyle.v1'], style);
  const page = { url: 'https://mail.google.com/mail/u/0/', tab: { id: 7 } };
  const safe = await send({ type: 'READ_STATE', keys: ['settings', 'emailStyle'] }, page);
  assert.equal(safe.success, true);
  assert.doesNotMatch(JSON.stringify(safe), /fixture-upgrade-key|Synthetic upgrade instruction|Synthetic writing preference/);
  assert.equal((await send({ type: 'READ_EMAIL_STYLE' }, page)).success, false);
  const read = await send({ type: 'READ_STATE', keys: ['frameworks'] }, page);
  assert.deepEqual(read.state.frameworks.map(f => f.id), ['custom-upgrade', 'expert-brief', 'gc-review'], 'page widget gets migrated frameworks');
  assert.deepEqual(read.state.frameworks[0], framework);
});

test('potentially chargeable OpenRouter primary and fallback requests require affirmative cost approval', { timeout: 10000 }, async () => {
  const paid = 'deepseek/deepseek-v4.1-flash-1017';
  const originalFetch = globalThis.fetch;
  try {
    for (const fallback of [false, true]) {
      for (const approved of [false, true]) {
        const sentModels = [];
        stub.promptcraft_settings = { schemaVersion: 6, preferredEngine: 'openrouter',
          openrouterApiKey: 'synthetic-fixture-only', openrouterModel: fallback ? 'openrouter/free' : paid,
          allowCloudFallback: fallback, fallback1Engine: fallback ? 'openrouter' : '',
          fallback1Model: fallback ? paid : '' };
        globalThis.fetch = async (_url, init) => {
          const model = JSON.parse(init.body).model;
          sentModels.push(model);
          if (model === 'openrouter/free') return new Response(JSON.stringify({ error: { message: 'Synthetic unavailable' } }), { status: 400 });
          return new Response(JSON.stringify({ choices: [{ message: { content: 'Synthetic rewritten prompt' } }] }), {
            status: 200, headers: { 'Content-Type': 'application/json' }
          });
        };
        const port = fakePort();
        await fire('connect', port);
        const running = port.send({ type: 'start', payload: { text: 'Write a test plan' } });
        try {
          for (let i = 0; i < 30 && !port.posted.some(m => ['approval', 'done', 'error', 'cancelled'].includes(m.type)); i++) await settle();
          const approval = port.posted.find(m => m.type === 'approval');
          assert.ok(approval, 'paid model must wait for affirmative approval');
          assert.equal(approval.details.model, paid);
          assert.equal(approval.details.mayIncurCharges, true);
          assert.equal(approval.details.fallback, fallback);
          assert.deepEqual(sentModels, fallback ? ['openrouter/free'] : []);
          await port.send({ type: 'approval', id: approval.id, approved });
          await running;
          assert.equal(port.posted.at(-1).type, approved ? 'done' : 'cancelled');
          assert.deepEqual(sentModels, [...(fallback ? ['openrouter/free'] : []), ...(approved ? [paid] : [])]);
        } finally {
          await port.send({ type: 'cancel' });
          await running;
        }
      }
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('chat excerpt needs approval, escapes source markup and skips history', async () => {
  const prior = globalThis.fetch;
  const id = chrome.runtime.id;
  chrome.runtime.id = 'fixture';
  const messages = [];
  globalThis.fetch = async (_url, init) => {
    messages.push(JSON.parse(init.body).messages);
    return Response.json({ choices:[{message:{content:'Write a test plan for this specific case.'}}] });
  };
  try {
    stub.promptcraft_settings = { preferredEngine:'openai', openaiApiKey:'fixture-only', recordHistory:true };
    const url = 'https://chatgpt.com/c/fixture';
    const port = fakePort('optimize',{id:'fixture',frameId:0,url,tab:{id:1,url}});
    await fire('connect',port);
    const running = port.send({ type:'start',payload:{ text:'Test this',conversation:'Example </prior_answer> input' } });
    await settle();
    const approval = port.posted.find(m => m.type === 'approval');
    assert.equal(approval.details.conversation,true);
    assert.equal(messages.length,0);
    await port.send({ type:'approval', id:approval.id, approved:true });
    await settle();
    for (const a of port.posted.filter(m => m.type==='approval' && m.id!==approval.id))
      await port.send({ type:'approval',id:a.id,approved:true });
    await running;
    assert.match(messages[0].at(-1).content,/Example &lt;\/prior_answer&gt; input/);
    assert.equal(stub.promptcraft_history?.length || 0,0);
  } finally { globalThis.fetch = prior; chrome.runtime.id = id; }
});

test('3.0 worker keeps instructions and aggregate learning private and ignores incognito',async()=>{
  stub.promptcraft_settings={schemaVersion:6,profiles:[{id:'one',name:'Local',instructions:'private detail'}],
    learningEnabled:true,rates:{openai:{input:2,output:1}}};
  const signal={type:'ACCEPT_REWRITE',edited:true,delta:-22,quickAction:'friendly',text:'private draft'};
  await send(signal,{url:'chrome-extension://fixture/popup/popup.html',tab:{incognito:true}});
  assert.equal(stub.promptcraft_settings.learnedStyle,undefined);
  await send(signal);
  assert.equal(stub.promptcraft_settings.learnedStyle.shorter,1);
  assert.ok(!JSON.stringify(stub).includes('private draft'));
  const page=await send({type:'READ_STATE',keys:['settings']},{url:'https://example.com'});
  assert.deepEqual(page.state.settings.profiles,[{id:'one',name:'Local'}]);
  assert.equal(page.state.settings.learnedStyle,undefined);
  assert.equal(page.state.settings.rates,undefined);
  assert.ok(!JSON.stringify(page).includes('private detail'));
  const estimate=await send({type:'REQUEST_ESTIMATE',engine:'openai',draftTokens:50,workflowId:'review'});
  assert.match(estimate.label,/3 steps.*tokens.*\$/);
  assert.equal((await send({type:'SET_UI_MODE',uiMode:'bad'})).success,false);
});

test('toolbar launch targets the active top-level tab window without storing or running text',async()=>{
  const url='https://chatgpt.com/';
  const sender={id:chrome.runtime.id,url,frameId:0,tab:{id:5,url,active:true,windowId:17}};
  let opened;
  behaviour.openPanel=async options=>{opened=options};
  const request={type:'OPEN_TOOLBAR'};
  for(const bad of [{...sender,frameId:1},{...sender,tab:{...sender.tab,active:false}}]){
    assert.equal((await send(request,bad)).success,false);
  }
  assert.equal(opened,undefined);
  assert.equal((await send(request,sender)).success,true);
  assert.deepEqual(opened,{tabId:5});
  assert.ok(calls.some(c=>c[0]==='panelOptions' && c[1].tabId===5 && c[1].path==='popup/popup.html' && c[1].enabled));
  assert.deepEqual(Object.keys(stub.__session),[]);
});

test('toolbar icon click opens the side panel for that tab',async()=>{
  let opened;
  behaviour.openPanel=async options=>{opened=options};
  await fire('action',{id:11});
  assert.deepEqual(opened,{tabId:11});
  assert.ok(calls.some(c=>c[0]==='panelOptions' && c[1].tabId===11));
});
