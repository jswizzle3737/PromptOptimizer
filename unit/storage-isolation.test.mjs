import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeStub } from './helpers.mjs';

const error = /private storage could not be protected/;
for (const failure of ['missing', 'rejected']) {
  test('storage isolation ' + failure + ' denies worker operations before reading or writing private data', async () => {
    const events = {};
    const on = name => ({ addListener: fn => { (events[name] ||= []).push(fn); } });
    const fire = (name, ...args) => Promise.all((events[name] || []).map(fn => fn(...args)));
    installChromeStub();
    let reads = 0, writes = 0, injections = 0, fetches = 0;
    chrome.storage.local.get = async () => { reads++; throw new Error('unexpected read'); };
    chrome.storage.local.set = async () => { writes++; throw new Error('unexpected write'); };
    if (failure === 'rejected') chrome.storage.local.setAccessLevel = async () => { throw new Error('synthetic platform failure'); };
    else delete chrome.storage.local.setAccessLevel;
    chrome.storage.onChanged = on('changed');
    Object.assign(chrome, {
      runtime: { getURL: path => 'chrome-extension://fixture/' + path, onInstalled: on('installed'), onStartup: on('startup'), onMessage: on('message'), onConnect: on('connect') },
      permissions: { onRemoved: on('removed') },
      contextMenus: { onClicked: on('menu'), removeAll: async () => {}, create() {} },
      commands: { onCommand: on('command') },
      action: { onClicked: on('action') },
      tabs: { onRemoved: on('tabRemoved'), sendMessage: async () => { injections++; }, query: async () => [{ id: 7 }] },
      scripting: { executeScript: async () => { injections++; } }
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { fetches++; throw new Error('unexpected network'); };
    try {
      await import('../background/service-worker.js?isolation=' + failure);
      const trusted = { url: 'chrome-extension://fixture/options/options.html' };
      const page = { url: 'https://example.com/', tab: { id: 7 } };
      const send = (message, sender) => new Promise(resolve => events.message[0](message, sender, resolve));
      for (const [message, sender] of [
        [{ type: 'STORAGE_STATUS' }, trusted],
        [{ type: 'READ_STATE', keys: ['settings', 'library'] }, page],
        [{ type: 'WRITE_USER_DATA', operation: 'saveSettings', payload: { openaiApiKey: 'synthetic' } }, trusted],
        [{ type: 'READ_EMAIL_STYLE' }, { url: 'chrome-extension://fixture/options/email-reply.html' }],
        [{ type: 'SET_ENGINE', payload: { engine: 'openai' } }, page],
        [{ type: 'OPTIMIZE_PROMPT', payload: { text: 'synthetic', engine: 'openai' } }, page],
        [{ type: 'ENABLE_SITE', origin: 'https://example.com' }, trusted]
      ]) {
        const response = await send(message, sender);
        assert.equal(response.success, false, message.type);
        assert.match(response.error, error);
        assert.equal(Object.hasOwn(response, 'data'), false);
      }
      const messages = [], posted = [];
      await fire('connect', { name: 'optimize', sender: page,
        onDisconnect: { addListener() {} }, onMessage: { addListener: fn => messages.push(fn) },
        postMessage: message => posted.push(message) });
      await Promise.all(messages.map(fn => fn({ type: 'start', payload: { action: 'optimize', text: 'synthetic', engine: 'openai' } })));
      assert.equal(posted.length, 1);
      assert.equal(posted[0].type, 'error');
      assert.match(posted[0].error, error);
      await fire('installed', { reason: 'update' });
      await fire('startup');
      await fire('removed');
      await fire('changed', { promptcraft_settings: { newValue: { openaiApiKey: 'synthetic' } } }, 'local');
      await fire('menu', { menuItemId: 'promptcraft-optimize-selection' }, { id: 7 });
      await fire('command', 'open-optimizer', { id: 7 });
      assert.deepEqual([reads, writes, injections, fetches], [0, 0, 0, 0]);
    } finally { globalThis.fetch = originalFetch; }
  });
}

test('trusted UI refuses a failed or unavailable storage status without displaying private data', async () => {
  const { requireProtectedStorageUI } = await import('../shared/storage-guard.js');
  const original = globalThis.document;
  const notices = [];
  globalThis.document = { createElement: () => ({ setAttribute() {} }), body: { replaceChildren: node => notices.push(node.textContent) } };
  try {
    for (const reply of [async () => ({ success: false, error: 'synthetic private details' }), async () => { throw Error('synthetic private details'); }]) {
      globalThis.chrome = { runtime: { sendMessage: reply } };
      assert.equal(await requireProtectedStorageUI(), false);
      assert.match(notices.at(-1), error);
      assert.doesNotMatch(notices.at(-1), /synthetic private details/);
    }
    globalThis.chrome = { runtime: { sendMessage: async () => ({ success: true }) } };
    assert.equal(await requireProtectedStorageUI(), true);
    assert.equal(notices.length, 2);
  } finally { globalThis.document = original; }
});
