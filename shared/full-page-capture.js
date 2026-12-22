/**
 * Full-page screenshot through the Chrome DevTools Protocol. Chrome renders the
 * whole layout itself (captureBeyondViewport), so there are no scroll seams and
 * sticky headers appear once.
 */

const PROTOCOL = '1.3';
const PRELOAD_TIMEOUT_MS = 20000;
// One capture beyond ~8k device pixels can come back blank on some GPUs.
const MAX_TILE_PX = 8192;
// Chrome's canvas limits for stitching tiles into one PNG.
const MAX_CANVAS_SIDE = 32767;
// Chrome allows 268M pixels; half that keeps the panel's memory reasonable on wide pages.
const MAX_CANVAS_AREA = 134217728;
// Bounds memory and time on endless pages: ten images is already hundreds of thousands of pixels tall.
const MAX_IMAGES = 10;

// Scroll through once so lazy images load, return to the start, then wait for images and fonts.
// The sweep registers itself on the page so STOP_SWEEP can end it if the capture is abandoned.
const SWEEP_KEY = '__promptOptimizerSweep';
const PRELOAD = `(async () => {
  const root = document.scrollingElement || document.documentElement;
  const sweep = window.${SWEEP_KEY} = { stopped: false, start: root.scrollTop };
  const stopAt = Date.now() + 8000;
  const pause = ms => new Promise(r => setTimeout(r, ms));
  for (let y = 0; y < root.scrollHeight && Date.now() < stopAt && !sweep.stopped; y += innerHeight) {
    root.scrollTo({ top: y, behavior: 'instant' });
    await pause(120);
  }
  if (window.${SWEEP_KEY} === sweep) delete window.${SWEEP_KEY};
  // A stopped sweep already restored the position; scrolling again could undo the user's own scroll.
  if (!sweep.stopped) root.scrollTo({ top: sweep.start, behavior: 'instant' });
  const pending = [...document.images].filter(i => !i.complete)
    .map(i => new Promise(r => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }));
  await Promise.race([Promise.all(pending), pause(3000)]);
  if (document.fonts) await Promise.race([document.fonts.ready, pause(2000)]);
  await pause(150);
  return devicePixelRatio;
})()`;
const STOP_SWEEP = `(() => {
  const sweep = window.${SWEEP_KEY};
  if (!sweep) return;
  sweep.stopped = true;
  delete window.${SWEEP_KEY};
  (document.scrollingElement || document.documentElement).scrollTo({ top: sweep.start, behavior: 'instant' });
})()`;
// End a running sweep and put the page back where the user left it. Harmless when nothing runs.
// Bounded so a hung renderer can't keep the debugger attached: detach must always follow.
const STOP_TIMEOUT_MS = 1000;
const stopSweep = (dbg, tabId) => Promise.race([
  dbg.sendCommand({ tabId }, 'Runtime.evaluate', { expression: STOP_SWEEP }).catch(() => {}),
  new Promise(resolve => setTimeout(resolve, STOP_TIMEOUT_MS))
]);

/**
 * Split a page (CSS pixels) into output images that fit a canvas, each made of
 * capture tiles that fit one GPU texture. Most pages give one image of one tile.
 */
export function planTiles(width, height, dpr = 1) {
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  const scale = dpr > 0 ? dpr : 1;
  // Chrome rounds each capture to whole device pixels, so tile edges must land on whole device pixels.
  // The tolerance absorbs float noise in reported ratios (1.2500000149, 0.6666666865).
  let tileH = Math.max(1, Math.floor(MAX_TILE_PX / scale));
  for (let h = tileH; h > tileH - 1000 && h > 0; h--) {
    if (Math.abs(h * scale - Math.round(h * scale)) < 1e-3) { tileH = h; break; }
  }
  const segH = Math.max(tileH, Math.floor(Math.min(MAX_CANVAS_SIDE, MAX_CANVAS_AREA / (w * scale)) / scale / tileH) * tileH);
  const segments = [];
  for (let y = 0; y < h; y += segH) {
    const height = Math.min(segH, h - y);
    const tiles = [];
    for (let t = y; t < y + height; t += tileH) tiles.push({ y: t, height: Math.min(tileH, y + height - t) });
    segments.push({ y, height, tiles });
  }
  return segments;
}

function pngBlob(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

// Width and height from a base64 PNG's IHDR chunk, without decoding the image.
function pngSize(base64) {
  const head = atob(base64.slice(0, 44));
  const u32 = at => ((head.charCodeAt(at) << 24) | (head.charCodeAt(at + 1) << 16) | (head.charCodeAt(at + 2) << 8) | head.charCodeAt(at + 3)) >>> 0;
  return { width: u32(16), height: u32(20) };
}

// The canvas comes from the tiles' real sizes: the page's devicePixelRatio can differ from the
// capture scale, and Chrome rounds every capture on its own.
async function stitch(shots) {
  const sizes = shots.map(pngSize);
  // Every tile has the same CSS width, so a different pixel width means the display scale changed.
  if (sizes.some(s => s.width !== sizes[0].width)) throw new Error('Display scale changed');
  const canvas = new OffscreenCanvas(sizes[0].width, sizes.reduce((sum, s) => sum + s.height, 0));
  const ctx = canvas.getContext('2d');
  let y = 0;
  // One decoded tile at a time keeps peak memory near the canvas size.
  for (const [i, s] of shots.entries()) {
    const b = await createImageBitmap(pngBlob(s));
    ctx.drawImage(b, 0, y);
    y += sizes[i].height;
    b.close();
  }
  return canvas.convertToBlob({ type: 'image/png' });
}

/** Turn a debugger error into something a user can act on. */
export function captureErrorMessage(error) {
  const text = String(error?.message || error || '');
  if (/chrome:\/\/|chrome-extension:\/\/|edge:\/\/|webstore|Cannot access|Cannot attach|cannot be scripted/i.test(text)) {
    return 'Chrome does not allow screenshots of this page. Try a regular website.';
  }
  if (/too wide/i.test(text)) return 'This page is too wide to capture (over 8192 screen pixels across).';
  if (/too tall/i.test(text)) return `This page is too tall to capture (it would need more than ${MAX_IMAGES} images).`;
  if (/page changed|navigated/i.test(text)) return 'The page changed during the screenshot. Try again.';
  if (/scale changed/i.test(text)) return 'The display scale changed during the screenshot. Try again.';
  if (/helper did not respond/i.test(text)) return 'The screenshot helper did not start. Reload the extension and try again.';
  if (/Another debugger/i.test(text)) return 'Close the other debugging tool on this tab and try again.';
  if (/No tab|tab was closed|Target closed|detached/i.test(text)) return 'The tab closed or changed during the screenshot.';
  return 'Screenshot failed: ' + (text || 'unknown error');
}

/**
 * Capture the whole page in `tabId`. Returns PNG Blobs: one for nearly every
 * page, more only when the page is too tall for a single image.
 */
export async function captureFullPage(tabId, dbg = globalThis.chrome?.debugger) {
  const target = { tabId };
  const send = (method, params = {}) => dbg.sendCommand(target, method, params);
  // loaderId changes when the tab loads a new document, so a capture can't mix or swap pages.
  const documentId = () => send('Page.getFrameTree').then(r => r?.frameTree?.frame?.loaderId);
  try {
    await dbg.attach(target, PROTOCOL);
  } catch (error) {
    // A side panel closed mid-capture can leave our own session attached: release it and retry once.
    if (!/already attached/i.test(String(error?.message || error))) throw error;
    await dbg.detach(target).catch(() => {});
    await dbg.attach(target, PROTOCOL);
  }
  try {
    const doc = await documentId();
    await send('Emulation.setScrollbarsHidden', { hidden: true }).catch(() => {});
    let timer;
    const preload = await Promise.race([
      send('Runtime.evaluate', { expression: PRELOAD, awaitPromise: true, returnByValue: true }),
      new Promise(resolve => { timer = setTimeout(resolve, PRELOAD_TIMEOUT_MS, null); })
    ]).finally(() => clearTimeout(timer));
    const ratio = preload ?? await send('Runtime.evaluate', { expression: 'devicePixelRatio', returnByValue: true });
    const dpr = Number(ratio?.result?.value) || 1;
    const { cssContentSize: size } = await send('Page.getLayoutMetrics');
    const width = Math.ceil(size.width);
    // shortcut: no horizontal tiling; add it if very wide pages (spreadsheets, timelines) matter.
    if (width * dpr > MAX_TILE_PX) throw new Error('Page too wide');
    const segments = planTiles(width, size.height, dpr);
    if (segments.length > MAX_IMAGES) throw new Error('Page too tall');
    const images = [];
    for (const segment of segments) {
      const shots = [];
      for (const tile of segment.tiles) {
        const { data } = await send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: true,
          clip: { x: 0, y: tile.y, width, height: tile.height, scale: 1 }
        });
        shots.push(data);
      }
      images.push(shots.length === 1 ? pngBlob(shots[0])
        : await stitch(shots));
    }
    if (await documentId() !== doc) throw new Error('Page changed');
    return images;
  } finally {
    await stopSweep(dbg, tabId);
    await send('Emulation.setScrollbarsHidden', { hidden: false }).catch(() => {});
    await dbg.detach(target).catch(() => {});
  }
}

// Cleanup owner that outlives the panel: the service worker holds this port and, if the panel
// closes mid-capture, detaches. The second detach catches an attach that was still in flight.
// A newer capture on the same tab takes ownership, so the delayed detach can't hit it.
const captureOwners = new Map();
export function guardCapturePort(port, dbg = globalThis.chrome?.debugger, retryMs = 1500) {
  let tabId = null;
  port.onMessage.addListener(msg => {
    if (msg?.type === 'start' && Number.isInteger(msg.tabId)) {
      captureOwners.set(tabId = msg.tabId, port);
      // The panel waits for this before attaching, so no older cleanup can catch the new session.
      try { port.postMessage({ type: 'ready' }); } catch { /* panel already gone */ }
    }
    else if (msg?.type === 'done') {
      if (captureOwners.get(tabId) === port) captureOwners.delete(tabId);
      tabId = null;
    }
  });
  port.onDisconnect.addListener(() => {
    const id = tabId;
    if (id == null || captureOwners.get(id) !== port) return;
    const release = async () => {
      if (captureOwners.get(id) !== port) return;
      await stopSweep(dbg, id);
      // Re-check: a newer capture may have taken the tab while the sweep was stopping.
      if (captureOwners.get(id) === port) await dbg.detach({ tabId: id }).catch(() => {});
    };
    release();
    setTimeout(async () => {
      await release();
      if (captureOwners.get(id) === port) captureOwners.delete(id);
    }, retryMs);
  });
}

/**
 * Panel side of the handshake: resolve once the service worker owns `tabId`.
 * Without that owner nothing would clean up after a closed panel, so refuse to capture.
 */
export function claimCapture(port, tabId, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const fail = () => { clearTimeout(timer); reject(new Error('Screenshot helper did not respond')); };
    const timer = setTimeout(fail, timeoutMs);
    port.onMessage.addListener(m => { if (m?.type === 'ready') { clearTimeout(timer); resolve(); } });
    port.onDisconnect.addListener(fail);
    port.postMessage({ type: 'start', tabId });
  });
}

/** `screenshot-example.com-2026-12-21-1430[-part2].png` */
export function screenshotFileName(url, date = new Date(), part = 0) {
  let host = 'page';
  try { host = new URL(url).hostname || host; } catch {}
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `screenshot-${host.replace(/[^a-z0-9.-]/gi, '_')}-${stamp}${part > 0 ? `-part${part + 1}` : ''}.png`;
}
