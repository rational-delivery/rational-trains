import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { merged, pluginEntries } from '../../lib/plugin-settings.mjs';
import { contentOf, rulesLeft } from '../../train/setup/rehearsal-machine.mjs';

const cat = { marketplace: 'rational-delivery', plugin: 'rational-trains', key: 'rational-trains@rational-delivery' };
const repo = 'example-owner/example-system';
const n = ['rt-setup', 'train-groom', 'train-review'];
const before = { permissions: { allow: ['Bash(npm test)'] }, ...pluginEntries(repo, n, cat, '0.7.31') };
const updated = merged(before, pluginEntries(repo, [...n, 'factory'], cat, '0.7.32'));
const rolledBack = merged(updated, pluginEntries(repo, n, cat, '0.7.31'));
const was = contentOf(JSON.stringify(before));
const left = (value, newer = ['factory'], from = was) => rulesLeft(JSON.stringify(value, null, 2), from, newer, cat.plugin);

// protects: #1391 N's rollback keeps N+1's new skill's rule, which the rung's content check alone reads as a change
test('the rule of a skill N+1 added is the only difference a rollback leaves, and it is forgiven by name', () => {
  assert.notEqual(contentOf(JSON.stringify(rolledBack)), was);
  assert.equal(rolledBack.skillOverrides.factory, 'off');
  assert.deepEqual(left(rolledBack), ['factory']);
  const reordered = Object.fromEntries(Object.entries(rolledBack).reverse());
  assert.deepEqual(left(reordered), ['factory']);
  const bare = { ...before, skillOverrides: undefined };
  assert.deepEqual(rulesLeft(JSON.stringify({ ...bare, skillOverrides: { factory: 'off', 'rational-trains:factory': 'on' } }), contentOf(JSON.stringify(bare)), ['factory'], cat.plugin), ['factory']);
});

// protects: #1391 any other difference after a rollback stays the rung's ❌
test('any other difference is not forgiven', () => {
  const rules = rolledBack.skillOverrides;
  assert.equal(left({ ...rolledBack, permissions: { allow: [] } }), null);
  assert.equal(left({ ...rolledBack, skillOverrides: { ...rules, 'rt-setup': 'on' } }), null);
  assert.equal(left({ ...rolledBack, skillOverrides: { ...rules, 'rational-trains:factory': 'off' } }), null);
  assert.equal(left(rolledBack, []), null);
  assert.equal(left(rolledBack, ['factory', 'rt-setup']), null);
  assert.equal(left(merged(rolledBack, { extraKnownMarketplaces: pluginEntries(repo, n, cat, '0.7.32').extraKnownMarketplaces })), null);
  assert.equal(left(rolledBack, ['factory'], null), null);
  assert.equal(rulesLeft('not json', was, ['factory'], cat.plugin), null);
  assert.equal(rulesLeft(null, was, ['factory'], cat.plugin), null);
});
