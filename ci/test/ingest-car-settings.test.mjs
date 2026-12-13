// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bodyReaders } from '../../lib/body-readers.mjs';
import { agreeLines, ingestInputs, onceEach, readRoad, STATE_FILE, valuesOf } from '../../train/ingest.mjs';
import { CAR_LINES, carLines, carLineValues, resolve } from '../../train/settings.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';

const root = productRoot();
const AT = '2026-10-30T12:00:00.000Z';
const LATER = '2026-10-30T12:20:00.000Z';
const BOARD = 'PVT_test';
const TRAIN = ['**Kind:** standard', '**Version:** 0.5.90.', '**State:** draft.', '', "## Before the start: the owner's go", '', '- [x] **Box 1** as below.'].join('\n');

/** A car's body with these head lines. @param {string[]} lines */
const car = (...lines) => ['## What', '', 'A car.', '', ...lines].join('\n');

/**
 * GitHub as readAll and readTails ask it: one train, #1900, with these sub-issues; `asked` says what was read.
 * @param {{ number: number, body: string }[]} tails
 */
function github(tails) {
  /** @type {string[]} */
  const asked = [];
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    if (/issue\(number: 1900\) \{ subIssues/.test(q)) {
      asked.push('tails');
      return JSON.stringify({ data: { repository: { issue: { subIssues: { nodes: tails.map((s) => ({ number: s.number, state: 'OPEN', body: s.body })) } } } } });
    }
    // #2216: readAll's reads over REST, said once as the board's vehicles; any other call as before.
    const rest = restTrains({ board: [{ number: 1900, title: 'Autopilot train: #1900', body: TRAIN, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args);
    if (rest == null || args.some((a) => String(a).includes('... on ProjectV2 { items('))) asked.push('trains');
    return rest ?? '{}';
  };
  return { gh, asked };
}

test('#1859 a changed car line becomes one row on the next tick, an unchanged one none', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-1859-')), STATE_FILE);
  /** @type {Record<string, any>[][]} */
  const writes = [];
  const tick = async (/** @type {ReturnType<typeof github>} */ g, /** @type {string} */ at) =>
    (await ingestInputs({ read: () => readRoad({ gh: onceEach(g.gh), board: BOARD }), file, write: async (rows) => void writes.push(rows), latest: async () => [], now: () => new Date(at) })).written.filter((v) => v.input.startsWith('car:') && !v.input.includes(':done'));

  const one = github([{ number: 9001, body: car('**Developer effort:** high', '', '**Size:** about 90 code lines') }, { number: 9002, body: car() }]);
  assert.deepEqual(await tick(one, AT), [
    { train: 1900, input: 'car:9001:developer_effort', value: 'high' },
    { train: 1900, input: 'car:9001:size', value: 'about 90 code lines' },
    { train: 1900, input: 'car:9001:bug_fix', value: 'no' },
    { train: 1900, input: 'car:9002:bug_fix', value: 'no' },
  ]);
  assert.deepEqual(one.asked.slice(0, 2), ['trains', 'tails'], 'then the roster and the close-outs (#833), neither a tails read');
  assert.equal(one.asked.filter((a) => a === 'tails').length, 1, 'the sub-issues read once for both readers');
  assert.equal(writes[0].find((r) => r.input === 'car:9001:developer_effort').event_id, '1900:car:9001:developer_effort:high');

  assert.deepEqual(await tick(one, LATER), [], 'the same lines: no row');

  const changed = github([{ number: 9001, body: car('**Developer effort:** xhigh', '', '**Size:** about 90 code lines') }, { number: 9002, body: car() }]);
  assert.deepEqual(await tick(changed, LATER), [{ train: 1900, input: 'car:9001:developer_effort', value: 'xhigh' }]);

  const edited = github([{ number: 9001, body: car('**Size:** about 90 code lines') }, { number: 9002, body: car('**Runs alone:** maybe') }]);
  assert.deepEqual(await tick(edited, LATER), [
    { train: 1900, input: 'car:9001:developer_effort', value: 'none' },
    { train: 1900, input: 'car:9002:runs_alone', value: 'refused' },
  ]);

  const left = github([{ number: 9001, body: car('**Size:** about 90 code lines') }]);
  assert.deepEqual(await tick(left, LATER), [{ train: 1900, input: 'car:9002:runs_alone', value: 'none' }, { train: 1900, input: 'car:9002:bug_fix', value: 'none' }]);
  assert.deepEqual(await tick(left, LATER), []);
});

test('#1859 every car line has its row value, as the gate reads it', () => {
  const body = car('**Developer effort:** xhigh', '**Review effort:** high', '**Reviewers:** sonnet, gemini', '**Runs alone:** yes', '**Review rounds:** 3', '**Feature flag:** launch-valuables', '**Bug fix:** yes', '**Locked test:** none: a prompt wording only', '**Tripwire:** expected', '**Size:** large', '', 'The reason: a rewrite.');
  assert.deepEqual(carLineValues(body, 9001), { developerEffort: 'xhigh', reviewEffort: 'high', reviewers: 'sonnet, gemini', runsAlone: 'yes', reviewRounds: '3', featureFlag: 'launch-valuables', size: 'large', bugFix: 'yes', lockedTest: 'none: a prompt wording only', tripwire: 'expected' });
  assert.deepEqual(Object.keys(carLineValues(body, 9001)), Object.keys(CAR_LINES));
  assert.deepEqual(Object.keys(carLines(body, 9001).set), Object.keys(CAR_LINES));
  const gate = resolve({ car: 9001, carBody: body }).settings;
  assert.deepEqual([gate.developerEffort.value, gate.runsAlone.value, gate.reviewRounds.value, gate.featureFlag.value], ['xhigh', true, 3, 'launch-valuables']);

  assert.deepEqual(carLineValues(car('**Size:** large', '**Reviewers:** gemini', '**Runs alone:** no'), 9002), { developerEffort: 'none', reviewEffort: 'none', reviewers: 'refused', runsAlone: 'no', reviewRounds: 'none', featureFlag: 'none', size: 'refused', bugFix: 'no', lockedTest: 'none', tripwire: 'none' });
  assert.deepEqual(carLineValues(car('```', '**Developer effort:** max', '```'), 9003).developerEffort, 'none', 'a quoted example sets nothing');
});

test('#1859 the check holds the car rows against what the reader reads now', () => {
  const lines = { developerEffort: 'high', reviewEffort: 'none', reviewers: 'none', runsAlone: 'none', reviewRounds: 'none', featureFlag: 'none', size: 'about 9 code lines' };
  const values = valuesOf([
    { train: 1900, go: [{ name: 'Box 1', ticked: true }], weekly: 'default', tails: [], cars: [{ issue: 9001, lines }] },
    { train: 1901, go: [{ name: 'Box 1', ticked: true }], weekly: 'default', tails: [], cars: [{ issue: 9101, lines }] },
  ]);
  const rows = [
    ...[1900, 1901].flatMap((t) => [{ train_issue: t, input: 'go', value: 'x', said_at: AT }, { train_issue: t, input: 'weekly_window', value: 'default', said_at: AT }, { train_issue: t, input: 'go:Box 1', value: 'ticked', said_at: AT }]),
    { train_issue: 1900, input: 'car:9001:developer_effort', value: 'high', said_at: AT },
    { train_issue: 1900, input: 'car:9001:size', value: 'about 9 code lines', said_at: AT },
    { train_issue: 1901, input: 'car:9101:developer_effort', value: 'max', said_at: AT },
    { train_issue: 1901, input: 'car:9101:size', value: 'about 9 code lines', said_at: AT },
    { train_issue: 1901, input: 'car:9102:review_effort', value: 'high', said_at: AT },
  ];
  assert.deepEqual(agreeLines(values, rows), [
    'OK    #1900: go x, weekly_window default, 2 car lines, 1 status line, as the rows say',
    '!!    #1901 car:9101:developer_effort: the signal reads high, the rows say max (since 2026-10-30T12:00:00.000Z)',
    '!!    #1901 car:9102:review_effort: the rows say high, and it is no longer a sub-issue the signal reads',
  ]);
  assert.equal(bodyReaders(root).has(`${systemPrefix()}train/ingest.mjs`), false, 'ingest.mjs parses no body: settings.mjs reads the lines');
});
