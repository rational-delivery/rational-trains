import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { bareSuppressions } from '../static/semgrep.mjs';
import { claudeCli, desktopCliDir } from '../../lib/config.mjs';
import { ENVELOPE_VERSION, validate } from '../../lib/result-file.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { publishLine } from '../../train/copy-offer.mjs';
import { upgradeWindowOf } from '../../train/status/health-view.mjs';

const HOSTILE = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'];

// protects: [2407-6bf958] a Desktop version folder whose crafted name stalls the setup's search for claude, or is taken for a version
test('[2407-6bf958] a long hostile folder name in Claude Desktop is refused quickly, and the newest real version is still found', () => {
  const dir = desktopCliDir('/h', 'linux', {});
  const names = ['2.1.9', `${'1.'.repeat(50_000)}x`, `${'9'.repeat(100_000)}a`, `${'1.'.repeat(50_000)}`, '2.1.10', '.2', '2..1'];
  const started = performance.now();
  const found = claudeCli({ env: { HOME: '/h' }, platform: 'linux', onPath: () => '', list: (d) => (d === dir ? names : []), isFile: (f) => f.endsWith('/claude') });
  assert.ok(performance.now() - started < 2000, 'the search finishes quickly');
  assert.deepEqual(found, { path: path.join(dir, '2.1.10', 'claude'), desktop: true });
  const tried = /** @type {string[]} */ ([]);
  claudeCli({ env: { HOME: '/h' }, platform: 'linux', onPath: () => '', list: (d) => (d === dir ? names.slice(1, 4).concat(['.2', '2..1']) : []), isFile: (f) => (tried.push(f), false) });
  assert.deepEqual(tried, [], 'no hostile or malformed name is read as a version');
});

// protects: [2407-6bf958] a result file whose kind names a property every object has, run as its kind's checks
test('[2407-6bf958] a result file whose kind is an inherited method name is refused as an unknown kind, never run', () => {
  for (const kind of HOSTILE) {
    const problems = validate({ v: ENVELOPE_VERSION, kind, repo: 'acme/shop', subject: {}, event_id: 'x', produced_at: '2026-12-12T10:00:00.000Z', producer: 'test', rt_version: null, rows: { car_events: [{}] } });
    assert.ok(problems.includes(`kind ${JSON.stringify(kind)} is not one of car-result, car-review, finding-action, owner-message, push-request, sweep-run, test-run`), kind);
  }
});

// protects: [2407-6bf958] an unknown pause or window kind that runs an inherited method into the health check's upgrade advice
test("[2407-6bf958] an unknown pause kind adds no words to the upgrade advice, and the owner's and the health check's keep theirs", () => {
  const v = { main: { version: '0.8.5', sha: 'bbbbbbbb' }, dispatcher: { installed: true, version: '0.8.4', behind: 3, sha: 'aaaaaaaa' }, train: null };
  const plain = upgradeWindowOf(v, { ready: 41 })?.text;
  assert.equal(plain, 'no train runs: the next tick tries to activate 0.8.5 before it dispatches #41, which rides 0.8.5 only if that activation succeeds, else 0.8.4');
  for (const paused of HOSTILE) assert.equal(upgradeWindowOf(v, { ready: 41, paused: /** @type {any} */ (paused) })?.text, plain, paused);
  assert.match(upgradeWindowOf(v, { ready: 41, paused: 'owner' })?.text ?? '', /^the dispatcher is paused by its owner: no tick tries 0\.8\.5 .*; after that, no train runs: /);
  assert.match(upgradeWindowOf(v, { ready: 41, paused: 'health' })?.text ?? '', /^the health check holds the dispatcher: its ticks still try 0\.8\.5, .*; after that, no train runs: /);
});

// protects: [2407-6bf958] the publish command's text changed, or its HTML finding silenced without a reason
test('[2407-6bf958] the publish command stays plain text, its placeholder unescaped, under a reasoned suppression', () => {
  assert.equal(publishLine('0.8.5'), 'node move/publish.mjs --dry-run --tag v0.8.5, then node move/publish.mjs --tag v0.8.5 --author <ID+login@users.noreply.github.com>, from the factory\'s checkout');
  const text = fs.readFileSync(path.join(systemRoot(), 'train', 'copy-offer.mjs'), 'utf8');
  assert.deepEqual(bareSuppressions(text), []);
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith('export const publishLine'));
  assert.match(lines[at - 1], /^\/\/\x20nosemgrep: javascript\.lang\.security\.html-in-template-string -- \S/);
});
