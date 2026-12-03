import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isEmoji, icon, iconValue } from '../shared/icons.js';
import { migrateFrameworks } from '../shared/frameworks.js';
test('single emoji and grapheme sequences are accepted but markup and multiple emoji are rejected', () => {
  for (const value of ['🚀', '⚖️', '👩🏽‍💻', '🇨🇦']) {
    assert.ok(isEmoji(value), value);
    assert.equal(iconValue(value), value);
    assert.match(icon(value), /pc-emoji/);
  }
  for (const value of ['<img onerror=x>', '🚀🚀', 'plain text', '']) {
    assert.equal(isEmoji(value), false);
    assert.equal(iconValue(value), 'wand');
  }
});
test('custom optimizer emoji survive migration and unsafe values become safe defaults', () => {
  const { frameworks } = migrateFrameworks([{ id: 'custom-emoji', icon: '👩🏽‍💻', name: 'Example' }, { id: 'invalid', icon: '<script>' }]);
  assert.equal(frameworks[0].icon, '👩🏽‍💻');
  assert.equal(frameworks[0].name, 'Example');
  assert.equal(frameworks[1].icon, 'wand');
});
