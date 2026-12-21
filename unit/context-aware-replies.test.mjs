import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractConversationContext,
  generateContextualSuggestions,
  replyDirection
} from '../shared/suggested-replies.js';

test('extractConversationContext correctly classifies code turns', () => {
  const turns = [
    { role: 'user', text: 'Can you write a parser for CSV rows in TypeScript?' },
    {
      role: 'assistant',
      text: 'Here is the implementation:\n```ts\nexport function parseCsv(raw: string): string[][] {\n  return raw.split("\\n").map(r => r.split(","));\n}\n```'
    }
  ];

  const ctx = extractConversationContext(turns);
  assert.equal(ctx.classification, 'code');
  assert.equal(ctx.hasCode, true);
  assert.equal(ctx.suggestedPrompts.length, 3);
  assert.ok(ctx.suggestedPrompts.some(p => p.intent === 'advance'));
  assert.ok(ctx.suggestedPrompts.some(p => p.intent === 'verify'));
  assert.ok(ctx.suggestedPrompts.some(p => p.intent === 'alternative'));
});

test('extractConversationContext correctly classifies error turns', () => {
  const turns = [
    { role: 'user', text: 'Why did the test fail?' },
    {
      role: 'assistant',
      text: 'The test failed with TypeError: Cannot read property "token" of undefined at line 42.'
    }
  ];

  const ctx = extractConversationContext(turns);
  assert.equal(ctx.classification, 'code');
  assert.equal(ctx.hasErrors, true);
  assert.equal(ctx.label, 'Fix error');
  assert.ok(ctx.suggestedPrompts[0].text.includes('fix'));
});

test('extractConversationContext correctly classifies decision questions', () => {
  const turns = [
    { role: 'user', text: 'Which storage strategy should we use?' },
    {
      role: 'assistant',
      text: 'We could use SQLite for single-file simplicity, or PostgreSQL for concurrent writes. Which one do you prefer?'
    }
  ];

  const ctx = extractConversationContext(turns);
  assert.equal(ctx.classification, 'decision');
  assert.equal(ctx.hasQuestion, true);
  assert.equal(ctx.label, 'Decide');
});

test('extractConversationContext correctly classifies implementation plans', () => {
  const turns = [
    { role: 'user', text: 'How do we migrate to OAuth 2.0?' },
    {
      role: 'assistant',
      text: 'Here is the implementation plan:\n1. Add redirect URI in provider console\n2. Implement authorization callback route\n3. Exchange authorization code for token'
    }
  ];

  const ctx = extractConversationContext(turns);
  assert.equal(ctx.classification, 'plan');
  assert.equal(ctx.hasPlan, true);
  assert.equal(ctx.label, 'Implement');
});

test('generateContextualSuggestions outputs 3 actionable distinct prompts', () => {
  const turns = [
    { role: 'user', text: 'Draft an announcement email for version 2.0.' },
    {
      role: 'assistant',
      text: 'Subject: PromptOptimizer 2.0 is live!\n\nDear team,\nWe are thrilled to release version 2.0 with conditional chains.'
    }
  ];

  const suggestions = generateContextualSuggestions(turns);
  assert.equal(suggestions.length, 3);
  assert.deepEqual(suggestions.map(s => s.intent), ['advance', 'verify', 'alternative']);
  assert.ok(suggestions[0].text.length > 10);
  assert.ok(suggestions[1].text.length > 10);
  assert.ok(suggestions[2].text.length > 10);
});
