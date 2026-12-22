import test from 'node:test';
import assert from 'node:assert/strict';
import { planTiles, captureFullPage, captureErrorMessage, screenshotFileName, guardCapturePort, claimCapture } from '../shared/full-page-capture.js';

test('a normal page is one image of one tile', () => {
  assert.deepEqual(planTiles(1280, 3000, 2), [{ y: 0, height: 3000, tiles: [{ y: 0, height: 3000 }] }]);
});

test('tall pages split into tiles that cover every pixel exactly once', () => {
  for (const [w, h, dpr] of [[1280, 50000, 2], [1920, 200000, 1], [800, 9000, 1.25], [4000, 120000, 3]]) {
    const segments = planTiles(w, h, dpr);
    let y = 0;
    for (const seg of segments) {
      assert.equal(seg.y, y);
      assert.ok(seg.height * dpr <= 32767, 'segment fits a canvas');
      let ty = seg.y;
      for (const tile of seg.tiles) {
        assert.equal(tile.y, ty);
        assert.ok(tile.height * dpr <= 8192, 'tile fits one GPU texture');
        ty += tile.height;
      }
      assert.equal(ty, seg.y + seg.height);
      y += seg.height;
    }
    assert.equal(y, h);
  }
});

test('tile edges land on whole device pixels at fractional scales', () => {
  // Zoom levels times device scales, including float32 noise as Chrome reports it.
  for (const dpr of [1.25, 1.2500000149011612, 1.5, 1.75, 2.5, 3, 0.8375, Math.fround(2 / 3), Math.fround(1 / 3), 5 / 3, 1.1, 1.125]) {
    const tiles = planTiles(1280, 200000, dpr).flatMap(seg => seg.tiles);
    assert.ok(tiles.length > 1);
    for (const tile of tiles.slice(0, -1)) {
      const px = tile.height * dpr;
      assert.ok(Math.abs(px - Math.round(px)) < 1e-3, `dpr ${dpr}: tile ${tile.height} is ${px} device px`);
    }
  }
});

// The first 33 bytes of a PNG: signature and IHDR with the given size.
function pngHeader(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b.toString('base64');
}

// `scale(i)` is the capture scale of the i-th screenshot; it defaults to the page's dpr.
// `navigates`: the tab loads a new document partway through the capture.
function fakeDebugger({ failOn, width = 1280.4, height = 2400, dpr = 2, scale = () => dpr, navigates = false } = {}) {
  let shot = 0, frames = 0;
  const calls = [];
  let attached = false;
  const png = Buffer.from('fake-png').toString('base64');
  return {
    calls,
    async attach(target, version) {
      calls.push(['attach', target.tabId, version]);
      if (attached) throw new Error('Another debugger is already attached to the tab with id: ' + target.tabId);
      attached = true;
    },
    async detach(target) { calls.push(['detach', target.tabId]); attached = false; },
    leaveAttached() { attached = true; },
    async sendCommand(target, method, params) {
      calls.push([method, params]);
      if (method === failOn) throw new Error('boom');
      if (method === 'Runtime.evaluate') return { result: { value: dpr } };
      if (method === 'Page.getLayoutMetrics') return { cssContentSize: { width, height } };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { loaderId: navigates && frames++ > 0 ? 'B' : 'A' } } };
      if (method === 'Page.captureScreenshot') {
        const k = scale(shot++);
        return { data: height > 2400 ? pngHeader(Math.round(params.clip.width * k), Math.round(params.clip.height * k)) : png };
      }
      return {};
    }
  };
}

test('captures the whole layout beyond the viewport and detaches afterwards', async () => {
  const dbg = fakeDebugger();
  const images = await captureFullPage(7, dbg);
  assert.equal(images.length, 1);
  assert.equal(images[0].type, 'image/png');
  assert.equal(await images[0].text(), 'fake-png');
  const shot = dbg.calls.find(c => c[0] === 'Page.captureScreenshot')[1];
  assert.equal(shot.captureBeyondViewport, true);
  assert.deepEqual(shot.clip, { x: 0, y: 0, width: 1281, height: 2400, scale: 1 });
  assert.deepEqual(dbg.calls[0], ['attach', 7, '1.3']);
  assert.deepEqual(dbg.calls.at(-1), ['detach', 7]);
  assert.ok(dbg.calls.some(c => c[0] === 'Emulation.setScrollbarsHidden' && c[1].hidden === false), 'scrollbars restored');
});

test('detaches even when the capture fails', async () => {
  const dbg = fakeDebugger({ failOn: 'Page.captureScreenshot' });
  await assert.rejects(captureFullPage(3, dbg), /boom/);
  assert.deepEqual(dbg.calls.at(-1), ['detach', 3]);
});

test('a session left attached by a closed panel is released and retried', async () => {
  const dbg = fakeDebugger();
  dbg.leaveAttached();
  const images = await captureFullPage(5, dbg);
  assert.equal(images.length, 1);
  assert.deepEqual(dbg.calls.slice(0, 3), [['attach', 5, '1.3'], ['detach', 5], ['attach', 5, '1.3']]);
  assert.deepEqual(dbg.calls.at(-1), ['detach', 5]);
});

test('pages wider than one GPU texture are refused, not captured blank', async () => {
  const dbg = fakeDebugger({ width: 5000 });
  await assert.rejects(captureFullPage(4, dbg), /too wide/);
  assert.ok(!dbg.calls.some(c => c[0] === 'Page.captureScreenshot'));
  assert.deepEqual(dbg.calls.at(-1), ['detach', 4]);
  assert.match(captureErrorMessage(new Error('Page too wide')), /too wide to capture/);
});

test('restricted pages get a plain explanation', () => {
  assert.match(captureErrorMessage(new Error('Cannot access a chrome:// URL')), /does not allow/);
  assert.match(captureErrorMessage(new Error('Cannot attach to this target.')), /does not allow/);
  assert.match(captureErrorMessage(new Error('weird')), /Screenshot failed: weird/);
});

test('file names carry the site, the time and a part number', () => {
  const when = new Date(2026, 11, 21, 14, 5, 9);
  assert.equal(screenshotFileName('https://www.example.com/a?b', when), 'screenshot-www.example.com-2026-12-21-140509.png');
  assert.equal(screenshotFileName(undefined, when, 1), 'screenshot-page-2026-12-21-140509-part2.png');
});

// Worker-side debugger: records sweep stops and detaches, in order.
function workerDbg(log = [], detachResult = () => Promise.resolve()) {
  return {
    log,
    sendCommand: (t, method, params) => { log.push(`stop:${t.tabId}`); assert.match(params.expression, /stopped = true/); return Promise.resolve(); },
    detach: t => { log.push(t.tabId); return detachResult(); },
  };
}

function fakePort() {
  const on = { message: [], disconnect: [] };
  return {
    onMessage: { addListener: f => on.message.push(f) },
    onDisconnect: { addListener: f => on.disconnect.push(f) },
    posted: [],
    postMessage(m) { this.posted.push(m); },
    send: m => on.message.forEach(f => f(m)),
    close: () => on.disconnect.forEach(f => f()),
  };
}

test('closing the panel mid-capture detaches from the service worker, twice to catch a pending attach', async () => {
  const port = fakePort();
  const { log } = workerDbg();
  guardCapturePort(port, workerDbg(log, () => Promise.reject(new Error('not attached'))), 0);
  port.send({ type: 'start', tabId: 9 });
  port.close();
  await new Promise(r => setTimeout(r, 10));
  // Each release stops the page's scroll sweep first, so an abandoned capture can't keep scrolling.
  assert.deepEqual(log, ['stop:9', 9, 'stop:9', 9]);
});

test('a finished capture leaves nothing for the service worker to clean up', async () => {
  const dbg = workerDbg();
  const port = fakePort();
  guardCapturePort(port, dbg, 0);
  port.send({ type: 'start', tabId: 9 });
  port.send({ type: 'done' });
  port.close();
  port.send({ type: 'start', tabId: 'x' });
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(dbg.log, []);
});

test('the delayed detach spares a newer capture on the same tab', async () => {
  const dbg = workerDbg();
  const closed = fakePort();
  guardCapturePort(closed, dbg, 5);
  closed.send({ type: 'start', tabId: 11 });
  closed.close();
  await new Promise(r => setTimeout(r, 0));
  const reopened = fakePort();
  guardCapturePort(reopened, dbg, 5);
  reopened.send({ type: 'start', tabId: 11 });
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(dbg.log, ['stop:11', 11], 'only the immediate release, before the new capture started');
  reopened.close();
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(dbg.log.filter(e => typeof e === 'number'), [11, 11, 11]);
});

test('the worker confirms ownership before the panel attaches', () => {
  const port = fakePort();
  guardCapturePort(port, workerDbg(), 0);
  assert.deepEqual(port.posted, []);
  port.send({ type: 'start', tabId: 3 });
  assert.deepEqual(port.posted, [{ type: 'ready' }]);
  port.send({ type: 'done' });
});

test('a 12000 px page at 5/3 stitches to exactly 20000 rows under per-tile rounding', () => {
  const tiles = planTiles(1280, 12000, 5 / 3).flatMap(seg => seg.tiles);
  assert.equal(tiles.reduce((rows, t) => rows + Math.round(t.height * 5 / 3), 0), 20000);
});

test('the panel attaches only after the worker confirms; otherwise it fails', async () => {
  // Real round trip through the worker's guard.
  const panelSide = fakePort(), workerSide = fakePort();
  panelSide.postMessage = m => workerSide.send(m);
  workerSide.postMessage = m => panelSide.send(m);
  guardCapturePort(workerSide, workerDbg(), 0);
  await claimCapture(panelSide, 21, 50);
  workerSide.send({ type: 'done' });

  // Worker never answers (start delivered late or lost): no capture.
  await assert.rejects(claimCapture(fakePort(), 22, 20), /did not respond/);

  // Worker port drops before answering: no capture.
  const dropped = fakePort();
  const claim = claimCapture(dropped, 23, 1000);
  dropped.close();
  await assert.rejects(claim, /did not respond/);
  assert.match(captureErrorMessage(new Error('Screenshot helper did not respond')), /did not start/);
});

test('a failed or abandoned capture stops the scroll sweep before detaching', async () => {
  const dbg = fakeDebugger({ failOn: 'Page.getLayoutMetrics' });
  await assert.rejects(captureFullPage(4, dbg));
  const stop = dbg.calls.findIndex(c => c[0] === 'Runtime.evaluate' && /stopped = true/.test(c[1].expression));
  assert.ok(stop > 0, 'sweep stopped');
  assert.ok(stop < dbg.calls.findIndex(c => c[0] === 'detach'), 'before detaching');
});

// Stub the panel's canvas APIs; bitmaps take their size from the PNG header.
async function withCanvasStub(fn) {
  const canvases = [];
  const saved = { OffscreenCanvas: globalThis.OffscreenCanvas, createImageBitmap: globalThis.createImageBitmap };
  globalThis.OffscreenCanvas = class {
    constructor(w, h) { this.width = w; this.height = h; this.draws = []; canvases.push(this); }
    getContext() { return { drawImage: (b, x, y) => this.draws.push([b.width, b.height, y]) }; }
    async convertToBlob() { return new Blob(['stitched']); }
  };
  globalThis.createImageBitmap = async blob => {
    const head = Buffer.from(await blob.arrayBuffer());
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20), close() {} };
  };
  try { return await fn(canvases); } finally { Object.assign(globalThis, saved); }
}

test('the stitched canvas matches the tiles exactly, so no blank bottom row', async () => {
  const dpr = 0.8911;
  await withCanvasStub(async canvases => {
    await captureFullPage(5, fakeDebugger({ width: 800, height: 25000, dpr }));
    const [canvas] = canvases;
    assert.ok(canvas.draws.length > 1, 'more than one tile');
    assert.equal(canvas.height, canvas.draws.reduce((rows, [, h]) => rows + h, 0));
    assert.equal(canvas.height, 22277, 'per-tile rounding, not round(25000 * dpr) = 22278');
    canvas.draws.forEach(([w, , y], i) => {
      assert.equal(w, canvas.width);
      assert.equal(y, canvas.draws.slice(0, i).reduce((rows, [, h]) => rows + h, 0), 'tiles touch');
    });
  });
});

test('the canvas follows the real capture scale when the page reports another', async () => {
  // Seen in Chromium with a forced 0.8911 display scale: devicePixelRatio says 1.
  await withCanvasStub(async canvases => {
    await captureFullPage(8, fakeDebugger({ width: 1200, height: 20000, dpr: 1, scale: () => 0.8911 }));
    assert.equal(canvases[0].width, 1069);
  });
});

test('a tile at a different display scale fails the capture instead of saving a broken PNG', async () => {
  await withCanvasStub(async () => {
    const dbg = fakeDebugger({ width: 800, height: 12000, dpr: 2, scale: i => (i === 0 ? 2 : 1.5) });
    await assert.rejects(captureFullPage(6, dbg), /scale changed/);
    assert.deepEqual(dbg.calls.at(-1), ['detach', 6]);
  });
  assert.match(captureErrorMessage(new Error('Display scale changed')), /display scale changed/i);
});

test('a tab that navigates during the capture gets no screenshot of the new page', async () => {
  const dbg = fakeDebugger({ navigates: true });
  await assert.rejects(captureFullPage(12, dbg), /Page changed/);
  assert.deepEqual(dbg.calls.at(-1), ['detach', 12]);
  assert.match(captureErrorMessage(new Error('Page changed')), /page changed during the screenshot/);
  // What Chrome itself reports when the page navigates mid-command.
  assert.match(captureErrorMessage(new Error('{"code":-32000,"message":"Inspected target navigated or closed"}')), /page changed during the screenshot/);
});

test('an endlessly tall page is refused before any screenshot is taken', async () => {
  const dbg = fakeDebugger({ width: 800, height: 400000, dpr: 2 });
  await assert.rejects(captureFullPage(13, dbg), /too tall/);
  assert.ok(!dbg.calls.some(c => c[0] === 'Page.captureScreenshot'));
  assert.deepEqual(dbg.calls.at(-1), ['detach', 13]);
  assert.match(captureErrorMessage(new Error('Page too tall')), /more than 10 images/);
});

test('a hung page still gets detached when the panel closes', async () => {
  const port = fakePort();
  const log = [];
  // Runtime.evaluate never answers, as on a frozen renderer.
  const dbg = { sendCommand: () => new Promise(() => {}), detach: t => { log.push(t.tabId); return Promise.resolve(); } };
  guardCapturePort(port, dbg, 2000);
  port.send({ type: 'start', tabId: 14 });
  port.close();
  await new Promise(r => setTimeout(r, 1100));
  assert.deepEqual(log, [14]);
});
