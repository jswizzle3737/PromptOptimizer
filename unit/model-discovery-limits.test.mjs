import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverModels } from '../shared/local-tools.js';
const MAX_BYTES = 1024 * 1024;
const key = 'synthetic-discovery-key';
async function withResponse(response, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => response;
  try { await fn(); } finally { globalThis.fetch = original; }
}
test('reject oversized model discovery bodies even without Content-Length', async () => {
  const response = Response.json({ data: [{ id: 'valid/model', metadata: 'x'.repeat(MAX_BYTES) }] });
  assert.equal(response.headers.has('Content-Length'), false);
  await withResponse(response, () => assert.rejects(discoverModels(key), /model list exceeds/i));
});
test('reject an oversized announced body without reading it', async () => {
  const response = new Response('{"data":[{"id":"valid/model"}]}', {headers: {'Content-Length': String(MAX_BYTES + 1)}});
  await withResponse(response, () => assert.rejects(discoverModels(key), /model list exceeds/i));
});
test('cancel oversized streams and release their reader', async () => {
  let cancelled = false;
  let reads = 0;
  const body = new ReadableStream({pull(c) {
    if (reads++ === 0) c.enqueue(new Uint8Array(MAX_BYTES));
    else if (reads === 2) c.enqueue(new Uint8Array(1));
    else c.close();
  }, cancel() {cancelled = true;}}, {highWaterMark: 0});
  const response = new Response(body);
  await withResponse(response, () => assert.rejects(discoverModels(key), /model list exceeds/i));
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});
test('malformed JSON fails with a generic diagnostic that does not echo the body', async () => {
  await withResponse(new Response('synthetic-private-diagnostic'), async () => {
    await assert.rejects(discoverModels(key), e => e.message === 'Invalid model list');
  });
});
test('successful discovery after rejection retains deduplication and output cap', async () => {
  const data = [{id: 'valid/model'}, {id: 'valid/model'}, {id: key}, ...Array.from({length: 510}, (_,i)=>({id:'model-'+i}))];
  await withResponse(Response.json({data}), async () => {
    const result = await discoverModels(key);
    assert.equal(result.length, 500);
    assert.equal(result[0], 'valid/model');
    assert.equal(result[1], 'model-0');
    assert.ok(!result.includes(key));
  });
});
