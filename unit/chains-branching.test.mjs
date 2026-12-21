import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeStepCondition,
  evaluateStepCondition,
  validateChain,
  normalizeChainStep
} from '../shared/chains.js';

test('normalizeStepCondition sanitizes condition rules and fallback text', () => {
  assert.equal(normalizeStepCondition(null), null);
  assert.equal(normalizeStepCondition({ enabled: false }), null);

  const valid = normalizeStepCondition({
    enabled: true,
    type: 'contains',
    value: 'SUCCESS',
    action: 'use_fallback',
    fallbackText: 'Default text'
  });
  assert.deepEqual(valid, {
    enabled: true,
    type: 'contains',
    value: 'SUCCESS',
    action: 'use_fallback',
    fallbackText: 'Default text'
  });

  const clamped = normalizeStepCondition({
    enabled: true,
    type: 'invalid_type',
    value: 'x'.repeat(500),
    action: 'invalid_action'
  });
  assert.equal(clamped.type, 'contains');
  assert.equal(clamped.action, 'continue');
  assert.equal(clamped.value.length, 240);
});

test('evaluateStepCondition correctly evaluates "contains" and "not_contains"', () => {
  const condContains = {
    enabled: true,
    type: 'contains',
    value: 'error',
    action: 'use_fallback',
    fallbackText: 'No errors occurred'
  };
  assert.equal(evaluateStepCondition(condContains, 'Build succeeded with 0 errors').matched, true);
  assert.equal(evaluateStepCondition(condContains, 'Build succeeded with all clean checks').matched, false);

  const condNotContains = {
    enabled: true,
    type: 'not_contains',
    value: 'deprecated',
    action: 'continue'
  };
  assert.equal(evaluateStepCondition(condNotContains, 'Using modern standard APIs').matched, true);
  assert.equal(evaluateStepCondition(condNotContains, 'This method is deprecated').matched, false);
});

test('evaluateStepCondition correctly evaluates "regex", "min_length", and "is_json"', () => {
  const condRegex = {
    enabled: true,
    type: 'regex',
    value: '^PASS:\\s+\\d+',
    action: 'continue'
  };
  assert.equal(evaluateStepCondition(condRegex, 'PASS: 42 tests passed').matched, true);
  assert.equal(evaluateStepCondition(condRegex, 'FAIL: 2 tests failed').matched, false);

  const condLen = {
    enabled: true,
    type: 'min_length',
    value: '50',
    action: 'use_fallback'
  };
  assert.equal(evaluateStepCondition(condLen, 'Too short').matched, false);
  assert.equal(evaluateStepCondition(condLen, 'This string is definitely longer than fifty characters in total length.').matched, true);

  const condJson = {
    enabled: true,
    type: 'is_json',
    action: 'skip_to_step'
  };
  assert.equal(evaluateStepCondition(condJson, '{"status":"ok","items":[1,2,3]}').matched, true);
  assert.equal(evaluateStepCondition(condJson, 'plain non-json text').matched, false);
});

test('validateChain preserves condition config on steps', () => {
  const chain = validateChain({
    title: 'Conditional Pipeline',
    steps: [
      {
        id: 's1',
        title: 'Generate JSON schema',
        promptText: 'Generate schema for {{model}}',
        outputVar: 'schema'
      },
      {
        id: 's2',
        title: 'Validate Schema Structure',
        promptText: 'Verify fields in schema:\n\n{{schema}}',
        outputVar: 'verified',
        condition: {
          enabled: true,
          type: 'is_json',
          action: 'use_fallback',
          fallbackText: 'Fallback: Input was not valid JSON, creating default boilerplate.'
        }
      }
    ]
  });

  assert.equal(chain.steps.length, 2);
  assert.equal(chain.steps[1].condition?.enabled, true);
  assert.equal(chain.steps[1].condition?.type, 'is_json');
  assert.equal(chain.steps[1].condition?.action, 'use_fallback');
  assert.equal(chain.steps[1].condition?.fallbackText.includes('Fallback:'), true);
});
