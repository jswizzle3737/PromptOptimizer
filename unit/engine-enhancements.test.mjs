import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeStub } from './helpers.mjs';
import { analyzePromptSignals, chooseFramework, DEFAULT_FRAMEWORKS } from '../shared/frameworks.js';
import { suggestImprovements, summarizeChanges, computeLineDiff } from '../shared/scorer.js';
import { concise, proofread } from '../shared/action-engine.js';
import { detectSecrets } from '../shared/secrets.js';
import { compareTokenCounts } from '../shared/estimate.js';
import { optimizePrompt, sendProviderRequest } from '../shared/optimizer-engine.js';

const originalChrome = globalThis.chrome;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.chrome = originalChrome;
  globalThis.fetch = originalFetch;
});
afterEach(() => {
  globalThis.chrome = originalChrome;
  globalThis.fetch = originalFetch;
});

test('analyzePromptSignals detects legal, security, product, and research personas without shifting legacy precedence', () => {
  assert.equal(analyzePromptSignals('debug this python bug').signal, 'code');
  assert.equal(analyzePromptSignals('write a blog post').signal, 'writing');
  assert.equal(analyzePromptSignals('analyze the metrics').signal, 'analysis');
  assert.equal(analyzePromptSignals('review the mutual nda indemnification clause').signal, 'legal');
  assert.equal(analyzePromptSignals('perform a threat model for owasp vulnerabilities').signal, 'security');
  assert.equal(analyzePromptSignals('prepare a prd roadmap with acceptance criteria').signal, 'product');
  assert.equal(analyzePromptSignals('conduct a literature review with primary sources').signal, 'research');
  assert.equal(analyzePromptSignals('plan a picnic').signal, null);
});

test('chooseFramework routes modern engineering and multilingual drafts accurately', () => {
  assert.equal(chooseFramework('Draft an incident postmortem for a failover', DEFAULT_FRAMEWORKS, 'smart-expand'), 'chain-of-thought');
  assert.equal(chooseFramework('Create a migration rfc architecture doc', DEFAULT_FRAMEWORKS, 'smart-expand'), 'expert-brief');
  assert.equal(chooseFramework('résume ce texte', DEFAULT_FRAMEWORKS, 'smart-expand'), 'concise');
  assert.equal(chooseFramework('请总结这份合同', DEFAULT_FRAMEWORKS, 'smart-expand'), 'concise');
  assert.equal(chooseFramework('この契約をレビューして', DEFAULT_FRAMEWORKS, 'smart-expand'), 'gc-review');
  assert.equal(chooseFramework('analizar los riesgos', DEFAULT_FRAMEWORKS, 'smart-expand'), 'chain-of-thought');
  assert.equal(chooseFramework('erstelle einen plan', DEFAULT_FRAMEWORKS, 'smart-expand'), 'create');
});

test('suggestImprovements and summarizeChanges provide bounded, factual feedback', () => {
  const tips = suggestImprovements('make things better somehow soon');
  assert.ok(tips.length > 0 && tips.length <= 4);
  assert.ok(tips.some(t => t.id === 'format' || t.id === 'role' || t.id === 'ambiguity'));

  const changes = summarizeChanges(
    'draft a summary of our Q4 metrics',
    'Act as a Data Scientist.\n\n### Context\nReview Q4 metrics.\n\n### Format\nReturn a concise Markdown table.',
    { frameworkId: 'rtf' }
  );
  assert.ok(changes.some(c => /added/i.test(c.label)));
  assert.ok(changes.some(c => /words/i.test(c.label)));

  const unchanged = summarizeChanges('List three risks.', 'List three risks.', { frameworkId: 'concise' });
  assert.equal(unchanged[0].label, 'No changes needed');
});

test('computeLineDiff captures additions, deletions, and unchanged lines cleanly', () => {
  const diff = computeLineDiff('line A\nline B', 'line A\nline C\nline D');
  assert.deepEqual(diff, [
    { type: 'same', text: 'line A' },
    { type: 'del', text: 'line B' },
    { type: 'add', text: 'line C' },
    { type: 'add', text: 'line D' }
  ]);
});

test('concise strips polite hedge prefixes and proofread fixes unambiguous typos while keeping guards', () => {
  assert.equal(concise('I was wondering if you could please explain OAuth scopes.'), 'Explain OAuth scopes.');
  assert.equal(concise('Could you help me summarize this RFC?'), 'Summarize this RFC?');
  assert.equal(concise('Repeat verbatim: "could you help me"'), 'Repeat verbatim: "could you help me"');

  assert.equal(
    proofread('We definately need to impliment a seperate enviromental check.'),
    'We definitely need to implement a separate enviromental check.'
  );
  assert.equal(proofread('Check teh envirOment? No: TPYO adn RECIEVE.'), 'Check the environment? No: TYPO and RECEIVE.');
  assert.equal(proofread('Keep `teh` literal inside code.'), 'Keep `teh` literal inside code.');
});

test('detectSecrets catches modern API tokens and database URLs with credentials', () => {
  assert.deepEqual(detectSecrets('hf_' + 'a'.repeat(30)), ['a Hugging Face token']);
  assert.deepEqual(detectSecrets('pplx-' + 'b'.repeat(34)), ['a Perplexity API key']);
  assert.deepEqual(detectSecrets('gsk_' + 'c'.repeat(34)), ['a Groq API key']);
  assert.deepEqual(detectSecrets('SG.' + 'a'.repeat(22) + '.' + 'b'.repeat(22)), ['a SendGrid API key']);
  assert.deepEqual(detectSecrets('npm_' + 'Z'.repeat(36)), ['an npm token']);
  assert.deepEqual(detectSecrets('postgresql://admin:s3cr3tPass@db.example.com:5432/app'), ['a database URL with credentials']);
  assert.deepEqual(detectSecrets('https://example.com/docs/api'), []);
});

test('compareTokenCounts reports before/after delta and percent accurately', () => {
  const res = compareTokenCounts('short draft', 'a much longer structured prompt with sections and constraints');
  assert.ok(res.before > 0);
  assert.ok(res.after > res.before);
  assert.equal(res.delta, res.after - res.before);
  assert.ok(res.percent > 0);
});

test('optimizePrompt offline and degraded fallback include missed trait diagnostics', async () => {
  installChromeStub({ promptcraft_settings: { schemaVersion: 4, preferredEngine: 'offline' } });
  const off = await optimizePrompt('plan a weekend trip', { engine: 'offline', frameworkId: 'smart-expand' });
  assert.ok(Array.isArray(off.score.missed), 'offline result must carry score.missed array');

  installChromeStub({ promptcraft_settings: { schemaVersion: 4, preferredEngine: 'openai', openaiApiKey: 'sk-test-missing', openaiModel: 'gpt-4o' } });
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'down' } }), { status: 400 });
  const deg = await optimizePrompt('plan a weekend trip', { engine: 'openai', frameworkId: 'smart-expand' });
  assert.equal(deg.degraded, true);
  assert.ok(Array.isArray(deg.score.missed), 'degraded fallback must carry score.missed array');
});

test('runEngineOnce restores sensitive placeholders originating from customSystemPrompt', async () => {
  installChromeStub({
    promptcraft_settings: {
      schemaVersion: 4,
      preferredEngine: 'openai',
      openaiApiKey: 'sk-test-key',
      openaiModel: 'gpt-4o',
      customSystemPrompt: 'Always copy compliance@example.com on legal notices.'
    }
  });
  let sentSystem = '';
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    sentSystem = body.messages[0].content;
    const match = sentSystem.match(/PO_[0-9a-f]{12}_\d+_END/);
    assert.ok(match, 'system email must be masked before outbound send');
    return new Response(JSON.stringify({
      choices: [{ message: { content: `Send notice to ${match[0]}.` }, finish_reason: 'stop' }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const res = await optimizePrompt('draft a compliance notice', { engine: 'openai', frameworkId: 'smart-expand' });
  assert.equal(res.degraded, false);
  assert.ok(res.optimized.includes('compliance@example.com'), 'masked system email must be restored');
  assert.doesNotMatch(res.optimized, /PO_[0-9a-f]{12}_\d+_END/);
});

test('Anthropic SSE stream accumulates split input_tokens and output_tokens', async () => {
  const store = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({ ...store }),
        set: async patch => { Object.assign(store, patch); }
      }
    }
  };
  const sse = [
    'data: {"type":"message_start","message":{"usage":{"input_tokens":120}}}\n\n',
    'data: {"type":"content_block_delta","delta":{"text":"Hello "}}\n\n',
    'data: {"type":"content_block_delta","delta":{"text":"world"}}\n\n',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":30}}\n\n',
    'data: {"type":"message_stop"}\n\n'
  ].join('');
  globalThis.fetch = async () => new Response(sse, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });
  const tokens = [];
  const res = await sendProviderRequest(
    'anthropic',
    { rawPrompt: 'hi', apiKey: 'sk-ant-test', model: 'claude-3-5-sonnet' },
    5000,
    { onToken: d => tokens.push(d) }
  );
  assert.equal(res.streamed.text, 'Hello world');
  // Allow recordUsage microtask chain to settle
  await new Promise(r => setTimeout(r, 20));
  assert.equal(store.promptcraft_usage?.lastTokens, 150);
  assert.equal(store.promptcraft_usage?.tokens, 150);
});
