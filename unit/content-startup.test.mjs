import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the exact content-script bootstrap and message listener in a small
// isolated runtime. The real wire/DOM paths remain covered by Chromium fixtures.
const src = readFileSync(new URL('../content/content.js', import.meta.url), 'utf8');
const marker = '  const FALLBACK_FRAMEWORKS = [';
const start = src.slice(0, src.indexOf(marker));
assert.ok(start.includes('chrome.runtime.onMessage.addListener'));
function fixture({ body = {}, result = true, href = 'https://chatgpt.com/' } = {}) {
  let listener, opened = 0, resolve;
  const pending = new Promise(r => { resolve = r; });
  const timers = new Set();
  const ctx = vm.createContext({
    window: {}, document: { body }, location: new URL(href),
    URL, chrome: { runtime: {
      getURL: p => 'chrome-extension://fixture/' + p,
      getManifest: () => ({ content_scripts: [{ matches: ['https://chatgpt.com/*'] }] }),
      onMessage: { addListener: fn => { listener = fn; } }
    } },
    setTimeout: fn => { timers.add(fn); return fn; },
    clearTimeout: fn => timers.delete(fn),
    startup: pending,
    recordOpen: () => opened++
  });
  const code = start + `
    let isModalOpen = false;
    initialization = startup;
    handleOpen = async () => { recordOpen(); isModalOpen = true; };
  })();`;
  const run = () => vm.runInContext(code, ctx);
  const send = () => new Promise((ok, no) => {
    if (listener?.({ type: 'OPEN_OPTIMIZER_MODAL', payload: {} }, {}, ok) !== true) no(Error('No async reply'));
  });
  return {ctx, run, send, resolve: (value = result) => resolve(value),
    timeout: () => { for (const cb of [...timers]) cb(); }, opened: () => opened, listener: () => listener};
}
test('early injection without a body remains retryable', () => {
  const f = fixture({ body: null });
  f.run();
  assert.notEqual(f.ctx.window.__promptcraft_loaded, true);
  f.ctx.document.body = {};
  f.run();
  assert.equal(f.ctx.window.__promptcraft_loaded, true);
  assert.equal(typeof f.listener(), 'function');
});
test('open waits for startup and acknowledges actual open', async () => {
  const f = fixture(); f.run();
  const response = f.send();
  assert.equal(f.opened(), 0);
  f.resolve(true);
  assert.equal((await response).opened, true);
  assert.equal(f.opened(), 1);
});
test('failed startup never opens and reports failure', async () => {
  const f = fixture(); f.run();
  const response = f.send(); f.resolve(false);
  assert.equal((await response).opened, false);
  assert.equal(f.opened(), 0);
});
test('startup timeout cannot cause a delayed second open after popup fallback', async () => {
  const f = fixture(); f.run();
  const response = f.send(); f.timeout();
  assert.equal((await response).opened, false);
  f.resolve(true);
  await Promise.resolve();
  assert.equal(f.opened(), 0);
});
test('newer pending open supersedes older request without duplicate opening', async () => {
  const f = fixture(); f.run();
  const first = f.send(), second = f.send(); f.resolve(true);
  assert.equal((await first).superseded, true);
  assert.equal((await second).opened, true);
  assert.equal(f.opened(), 1);
});

test('revoking an optional site while startup is pending cancels the open without popup fallback', async () => {
  const f = fixture({ href: 'https://optional.invalid/' }); f.run();
  const response = f.send();
  f.listener()({ type: 'OPTIMIZER_SITE_DISABLED', origin: 'https://optional.invalid' }, {}, () => {});
  f.resolve(true);
  assert.equal((await response).superseded, true);
  assert.equal(f.opened(), 0);
});

test('draft recovery uses worker messages; no page Web Storage payload reads or writes', () => {
  const section = src.slice(src.indexOf('let draftSaveTimer = null'), src.indexOf('let draftRevision = 0'));
  assert.match(section, /DRAFT_SAVE/);
  assert.match(section, /DRAFT_LOAD/);
  assert.match(section, /DRAFT_CLEAR/);
  assert.doesNotMatch(section, /sessionStorage|localStorage/);
});

test('closing draft modal removes hidden raw input after requesting any pending save', () => {
  const close = src.slice(src.indexOf('function closeModal('), src.indexOf("closeBtn.addEventListener('click'"));
  const save = close.indexOf('flushPendingDraft()');
  const clear = close.indexOf("rawInput.value = ''");
  assert.ok(save >= 0 && clear > save, 'clear raw input only after snapshot request');
  assert.match(close, /draftScope = null/);
});

test('draft recovery restore and dismiss reject host-dispatched click events', () => {
  const restore = src.slice(src.indexOf("draftRestoreBtn.addEventListener"), src.indexOf("draftDismissBtn.addEventListener"));
  const dismiss = src.slice(src.indexOf("draftDismissBtn.addEventListener"), src.indexOf('let draftRevision = 0'));
  for (const handler of [restore, dismiss]) assert.match(handler, /if \(!event\.isTrusted\) return/);
  assert.match(restore, /isFreshDraft\(pendingRecovery\)/);
});

test('snapshot text is captured on trusted edits, before debounce or host DOM mutation', () => {
  assert.match(src, /rawInput\.addEventListener\('input', event => draftChanged\(\{ persist: event\.isTrusted \}\)\)/);
  const section = src.slice(src.indexOf('function flushPendingDraft()'), src.indexOf('async function clearPersistedDraft()'));
  assert.match(section, /pendingDraftText = rawInput\.value/);
  assert.match(section, /const text = pendingDraftText/);
  assert.doesNotMatch(section, /persistDraftNow\(rawInput\.value\)/);
});
