import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLocalNano } from '../shared/nano.js';
import { sendProviderRequest } from '../shared/optimizer-engine.js';

const cases = [
  ['openai', { choices: [{ delta: { content: 'partial' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }],
  ['openrouter', { choices: [{ delta: { content: 'partial' } }] }, 'data: [DONE]'],
  ['omniroute', { choices: [{ delta: { content: 'partial' } }] }, 'data: [DONE]'],
  ['gemini', { candidates: [{ content: { parts: [{ text: 'partial' }] } }] }, { candidates: [{ finishReason: 'STOP' }] }],
  ['anthropic', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } }, { type: 'message_stop' }]
];

function stream(events) {
  const bytes = new TextEncoder().encode(events.map(event => typeof event === 'string' ? event : `data: ${JSON.stringify(event)}`).join('\r\n\r\n') + '\r\n\r\n');
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
    controller.close();
  }}), { headers: { 'Content-Type': 'text/event-stream' } });
}

async function request(engine, events, tokens) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => stream(events);
  try {
    return await sendProviderRequest(engine, { apiKey: 'synthetic-key', model: 'fixture', rawPrompt: 'test' }, 1000, { onToken: value => tokens.push(value) });
  } finally { globalThis.fetch = original; }
}

test('Nano preserves repeated and prefix-matching delta chunks', async () => {
  const original = globalThis.LanguageModel;
  let destroyed = 0;
  globalThis.LanguageModel = {
    availability: async () => 'available',
    create: async () => ({ async *promptStreaming() { yield 'ha'; yield 'ha'; yield 'haha!'; }, destroy() { destroyed++; } })
  };
  const tokens = [];
  try {
    const result = await runLocalNano({ systemPrompt: 'test', userMessage: 'test', timeoutMs: 1000, onToken: value => tokens.push(value) });
    assert.equal(result.text, 'hahahaha!');
    assert.deepEqual(tokens, ['ha', 'ha', 'haha!']);
  } finally { if (original === undefined) delete globalThis.LanguageModel; else globalThis.LanguageModel = original; }
  assert.equal(destroyed, 1);
});

for (const [engine, partial, terminal] of cases) {
  test(`${engine}: EOF without completion fails`, async () => {
    const tokens = [];
    await assert.rejects(request(engine, [partial], tokens), /ended before completion/i);
    assert.deepEqual(tokens, ['partial']);
  });
  test(`${engine}: explicit completion preserves streamed text`, async () => {
    const tokens = [];
    const result = await request(engine, [partial, terminal], tokens);
    assert.deepEqual(result.streamed, { text: 'partial', truncated: false });
    assert.deepEqual(tokens, ['partial']);
  });
}

test('Anthropic stop reason is not the final message_stop event', async () => {
  await assert.rejects(request('anthropic', [cases[4][1], { type: 'message_delta', delta: { stop_reason: 'end_turn' } }], []), /ended before completion/i);
});

test('Gemini unspecified finish reason and foreign DONE marker do not complete a response', async () => {
  await assert.rejects(request('gemini', [cases[3][1], { candidates: [{ finishReason: 'FINISH_REASON_UNSPECIFIED' }] }, 'data: [DONE]'], []), /ended before completion/i);
});

test('malformed JSON is not silently discarded before completion', async () => {
  await assert.rejects(request('openai', [cases[0][1], 'data: {oops', cases[0][2]], []), /invalid stream event/i);
});

test('a token-limited completed stream remains truncated', async () => {
  const result = await request('anthropic', [cases[4][1], { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, cases[4][2]], []);
  assert.deepEqual(result.streamed, { text: 'partial', truncated: true });
});
