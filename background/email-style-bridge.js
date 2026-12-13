import { CancelledError } from '../shared/optimizer-engine.js';

const OFFSCREEN_URL = 'offscreen/offscreen.html';

let creating = null;

async function ensureOffscreen() {
  const url = chrome.runtime.getURL(OFFSCREEN_URL);
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [url]
  });
  if (existing.length) return;
  // Two requests at once must not both create it ("Only a single offscreen document").
  creating ??= chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['LOCAL_STORAGE'],
    justification: 'Reads the writing style saved in the extension workspace.'
  }).finally(() => { creating = null; });
  await creating;
}

/** Open a port, send one message, and collect the response. */
async function request(message, { signal } = {}) {
  await ensureOffscreen();
  if (signal?.aborted) throw new CancelledError();
  const port = chrome.runtime.connect({ name: 'email-style' });

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try { port.disconnect(); } catch { /* already closed */ }
      fn(value);
    };
    const onAbort = () => finish(reject, new CancelledError());
    signal?.addEventListener('abort', onAbort, { once: true });

    port.onMessage.addListener(msg => {
      if (msg.type === 'email-style') finish(resolve, msg.profile);
      else if (msg.type === 'error') finish(reject, new Error(msg.message));
    });
    port.onDisconnect.addListener(() =>
      finish(reject, new Error('The email style document closed unexpectedly.')));
    port.postMessage(message);
  });
}

export function readSavedEmailStyle(signal) {
  return request({ type: 'email-style' }, { signal });
}
