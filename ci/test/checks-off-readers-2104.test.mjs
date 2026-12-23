import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { SIDE_LABELS } from '../../lib/boundary.mjs';
import { ON, readerWorker } from './fixtures/reader-worker.mjs';

const TOPIC = 'reader-private-topic';

test('[2104-5c5cf8] the signal prints one line of the checks off after settings and omits it when every check runs', async (t) => {
  const { signal } = readerWorker(t);
  const said = await signal({ RT_GATES: 'none' });
  const lines = said.filter((s) => s.startsWith('!! checks off with no owner decision'));
  assert.equal(lines.length, 1, said.join('\n'));
  for (const check of ['lint', 'format', 'typecheck', 'test lanes', 'class:duplication']) assert.ok(lines[0].includes(check), lines[0]);
  assert.ok(said.findIndex((s) => s.startsWith('== settings:')) < said.indexOf(lines[0]), 'after the settings');
  assert.deepEqual((await signal(ON)).filter((s) => /^(?:==|!!) checks off/.test(s)), []);
});

test('[2104-b617f6] the signal names a missing push channel and its remedy, and stays quiet when both settings are present', async (t) => {
  const { home, signal } = readerWorker(t);
  const lines = (await signal({})).filter((s) => s.startsWith('== pushes are off'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /WATCHDOG_NOTIFY_CMD unset/);
  assert.match(lines[0], /switch them on with node rational-trains\/train\/setup\/wizard\.mjs --only machine-install$/);
  fs.writeFileSync(path.join(home, '.config/rt-train/notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  assert.doesNotMatch((await signal({ WATCHDOG_NOTIFY_CMD: 'notify.sh' })).join('\n'), /^== pushes are off|reader-private-topic/m);
});

test('[2104-b898f9] the make-up lint reads the checks off itself, in one item of the train, and none when every check runs', async (t) => {
  const { root, run } = readerWorker(t);
  const file = path.join(root, 'make-up.json');
  const facts = {
    train: 42, line: '0.5',
    head: { kind: 'standard', state: 'draft', stateWord: 'draft', version: '0.5.4', shortName: 'Fixture', manual: 'none' },
    whatsNew: { found: true, text: 'A fixture change.' }, lanes: 1,
    plan: { order: [41], depends: { 41: [] }, touches: { 41: [] }, cells: { 41: '—' }, noTouchesCell: [] },
    subIssues: [{ number: 41, open: true }],
    cars: { 41: { title: 'Fixture car', open: true, effort: 'high', size: { lines: 20 }, labels: [SIDE_LABELS.system, 'P1'], milestone: 'Phase 1', onBoard: true, status: 'Todo' } },
    vehicles: [], prs: [], files: [], manualSteps: [],
    check: { head: 'c0ffee00', stale: [], unplaced: [], version: { main: '0.5.3' } },
  };
  fs.writeFileSync(file, JSON.stringify(facts));
  const lint = async (env) => {
    const r = await run('train/plan-lint.mjs', ['--stand-in', file, '--json'], env);
    const said = JSON.parse(r.stdout);
    return { status: r.status, said, items: said.sections.find((s) => s.name === 'The train').items.filter((i) => i.text.startsWith('checks off')) };
  };
  const off = await lint({ RT_GATES: 'none' });
  assert.deepEqual([off.status, off.said.ready, off.items.length, off.items[0].level], [1, false, 1, 'error'], JSON.stringify(off.items));
  assert.match(off.items[0].text, /^checks off with no owner decision: lint, format .*, class:duplication, .*; switch each on, or record the owner's decision \(node \S*lib\/seams\/check-decisions\.mjs --draft <check>\)$/);
  const on = await lint(ON);
  assert.deepEqual([on.status, on.said.ready, on.said.errors, on.items], [0, true, 0, []]);
});
