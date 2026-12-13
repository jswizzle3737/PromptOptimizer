import test from 'node:test';
import assert from 'node:assert/strict';
import { maskSensitive } from '../shared/secrets.js';
import { reviewPromptIntent } from '../shared/scorer.js';

test('masks are request-local, stable for repetitions and never restore passwords', () => {
  const input = 'Send a@example.com to a@example.com at 212-555-0199. password=unsafe123';
  const a = maskSensitive(input);
  const b = maskSensitive(input);
  assert.ok(!/example|555|unsafe/.test(a.text));
  assert.equal(a.text.split(' ')[1], a.text.split(' ')[3]);
  assert.equal(a.restore(a.text), input.split('password')[0] + '[REDACTED]');
  assert.equal(b.restore(a.text), a.text);
  assert.equal(maskSensitive('-----BEGIN RSA PRIVATE KEY-----\nbody').text, '[REDACTED]');
});
test('scope and reference checks detect a changed ticket and excluded scope', () => {
  const report = reviewPromptIntent('Review APP-126 excluding archived clients.', 'Review APP-127.');
  assert.ok(['scope','references'].every(k => report.groups.find(g => g.kind === k)?.missing));
});
