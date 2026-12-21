import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRubric, stripFluff } from '../shared/rubric-scorer.js';

test('evaluateRubric gives low scores to vague fluffy prompts', () => {
  const vague = 'Could you please kindly help me with writing something nice for my team? Basically I would like you to write it.';
  const res = evaluateRubric(vague);

  assert.ok(res.overallScore < 50, `Expected low overall score, got ${res.overallScore}`);
  assert.equal(res.grade, 'Needs Work');
  assert.ok(res.efficiency.fluffFound.length >= 2, 'Expected at least 2 fluff phrases found');
  assert.ok(res.recommendations.length > 0, 'Expected actionable recommendations');
});

test('evaluateRubric gives exceptional scores to well-structured, constrained prompts', () => {
  const excellent = `### Role
Act as a senior software architect and security engineer.

### Task
Analyze the authentication middleware below and identify failure modes.

### Steps
1. Review session token validation.
2. Check CORS and redirect handling.
3. Produce a prioritized remediation list.

### Constraints
- Do not use conversational filler or preamble.
- Never assume database permissions exist.
- Keep output under 300 words formatted in strict Markdown tables.

### Target Audience
Written for backend engineering leads.

### Verification
Self-check against OWASP Top 10 criteria before finalizing.`;

  const res = evaluateRubric(excellent);

  assert.ok(res.overallScore >= 80, `Expected high overall score, got ${res.overallScore}`);
  assert.equal(res.clarity.checks.find(c => c.id === 'active_verbs')?.passed, true);
  assert.equal(res.clarity.checks.find(c => c.id === 'role_context')?.passed, true);
  assert.equal(res.clarity.checks.find(c => c.id === 'output_format')?.passed, true);
  assert.equal(res.constraints.checks.find(c => c.id === 'negative_constraints')?.passed, true);
  assert.equal(res.constraints.checks.find(c => c.id === 'boundary_limits')?.passed, true);
  assert.equal(res.efficiency.fluffFound.length, 0);
});

test('stripFluff removes common pleasantries while preserving instruction content', () => {
  const raw = 'Could you please kindly analyze this code. I would like you to basically optimize the loop.';
  const stripped = stripFluff(raw);

  assert.doesNotMatch(stripped, /could you please kindly/i);
  assert.doesNotMatch(stripped, /i would like you to/i);
  assert.doesNotMatch(stripped, /basically/i);
  assert.match(stripped, /analyze this code/i);
  assert.match(stripped, /optimize the loop/i);
});
