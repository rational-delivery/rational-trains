import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beat, heartbeatFile } from '../../train/heartbeat.mjs';
import { startCheck, touchesMeet } from '../../train/release-queue.mjs';
import { standIn } from '../../train/touches.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { FIELD_IDS } from '../../lib/board-names.mjs';
import { restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const MIN = 60_000;
const root = productRoot();
const GATE = path.join(systemRoot(), 'train/gate.sh');
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);

test('#1004: the gate reads the load again before GO', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-1004-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const loadavg = path.join(dir, 'loadavg');
    const raised = path.join(dir, 'raised');
    // `timeout` runs the slow reads (the touches check here): the load the test gives it is what the box reads after.
    fs.writeFileSync(path.join(bin, 'timeout'), `#!/bin/sh\ncat "${raised}" > "${loadavg}"\nshift\nexec "$@"\n`, { mode: 0o755 });
    for (const [name, body] of [['nproc', 'echo 8'], ['pgrep', 'exit 1'], ['sleep', 'exit 0']]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const train = path.join(dir, 'train.json');
    fs.writeFileSync(train, JSON.stringify({ body: '| # | car | depends on | touches | lane | status |\n|---|---|---|---|---|---|\n| 1 | #871: sign-up | — | `apps/web/src/pages/login/Login.js` | A | ⏳ |', cars: [871], statuses: { 871: 'Todo' }, prs: [], prFiles: {}, branches: [], diffs: {} }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
    const run = (before, after) => {
      fs.writeFileSync(loadavg, `${before} 1/500 12345\n`);
      fs.writeFileSync(raised, `${after} 1/500 12345\n`);
      return spawnSync('bash', [GATE, '--train', '702', '--car', '871'], { env: { ...env, PATH: `${bin}:${process.env.PATH}`, GATE_LEFT_PCT: '50', GATE_NO_BOARD: '1', GATE_LOADAVG_FILE: loadavg, GATE_TOUCHES_STAND_IN: train }, encoding: 'utf8', timeout: 60_000 });
    };
    const rose = run('1.00 1.00 1.00', '9.00 7.00 3.00');
    assert.match(rose.stdout, /^touches: clear: car #871's/m, 'the touches check ran, between the two readings');
    assert.deepEqual([rose.status, lastLine(rose)], [2, 'GATE: WAIT (load 9.00 7.00 above 6, three quarters of 8 cores)'], rose.stdout + rose.stderr);
    assert.match(rose.stdout, /^load 1\.00 1\.00 1\.00 \(GATE_LOADAVG_FILE: stood in\) \/ 8 cores;/m, 'the first reading is what the gate printed');
    const stayed = run('1.00 1.00 1.00', '2.00 1.50 1.00');
    assert.deepEqual([stayed.status, lastLine(stayed)], [0, 'GATE: GO'], stayed.stdout + stayed.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1004: a restart between two beats adds no time above the core count', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-1004-'));
  try {
    const opts = { gh: () => restCarsSaid([871]), readStatusImpl: () => ({ status: 'In Progress' }), statusImpl: async () => {}, dir, named: { 1: 871 } };
    const clock = (iso, mono, boot) => ({ wallMs: Date.parse(iso), monoMs: mono, bootId: boot });
    await beat(702, { ...opts, now: new Date('2026-10-14T21:00:00Z'), clock: clock('2026-10-14T21:00:00Z', 50 * 3600_000, 'boot-a'), load: { avg: [9, 9, 9], cores: 8 } });
    const file = heartbeatFile(702, dir);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), load: { overCoresMs: 20 * MIN } }));
    const morning = await beat(702, { ...opts, now: new Date('2026-10-15T06:10:00Z'), clock: clock('2026-10-15T06:10:00Z', 10 * MIN, 'boot-b'), load: { avg: [12, 11, 9], cores: 8 } });
    assert.equal(morning.load.overCoresMs, 20 * MIN, 'kept, and nothing added across the restart');
    const next = await beat(702, { ...opts, now: new Date('2026-10-15T06:25:00Z'), clock: clock('2026-10-15T06:25:00Z', 25 * MIN, 'boot-b'), load: { avg: [12, 11, 9], cores: 8 } });
    assert.equal(next.load.overCoresMs, 35 * MIN);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1004: a directory and a bare file name can name one file', () => {
  assert.equal(touchesMeet('apps/web/src/pages/holdings/', 'HoldingDetail.js'), true);
  assert.equal(touchesMeet('HoldingDetail.js', 'apps/web/src/pages/holdings/'), true);
  assert.equal(touchesMeet('HoldingDetail.js', 'apps/web/src/pages/holdings/Dividends.js'), false, 'a file path is that file');
  assert.equal(touchesMeet('HoldingDetail.js', 'apps/web/src/pages/holdings/HoldingDetail.js'), true);
  assert.equal(touchesMeet('apps/web/src/pages/holdings/', 'apps/web/src/pages/login/'), false, 'two directories apart');
  const train = {
    body: ['| # | car | depends on | touches | lane | status |', '|---|---|---|---|---|---|', '| 1 | #10: holdings | — | `apps/web/src/pages/holdings/` | A | ⏳ |', '| 2 | #20: holding | — | `HoldingDetail.js` | B | ⏳ |'].join('\n'),
    cars: [10, 20],
    statuses: { 10: 'Todo', 20: 'In Progress' },
    prs: [],
    prFiles: {},
    branches: [],
    diffs: {},
  };
  const r = startCheck({ train: 702, car: 10, ...standIn(train) });
  assert.deepEqual(r.held.map((m) => [m.car, m.source, m.shared]), [[20, 'its planned touches', ['apps/web/src/pages/holdings/ ~ HoldingDetail.js']]]);
});

const NOW = '2026-10-15T10:00:00.000Z';
const openCar = (issue, opened) => ({ issue, pr: issue + 1000, state: 'OPEN', opened, events: [{ stage: 'pr_opened', ts: opened }] });
const releasedCar = (issue, opened) => ({ issue, pr: issue + 1000, state: 'MERGED', opened, events: [{ stage: 'pr_opened', ts: opened }, { stage: 'merged', ts: '2026-10-15T09:00:00.000Z' }, { stage: 'preview_verified', ts: '2026-10-15T09:05:00.000Z' }] });

test('#1004: an open car is never "done", whatever the table order', async () => {
  const { nowLine } = await import('../../quality/summary.mjs');
  const outOfOrder = [openCar(964, '2026-10-15T09:30:00.000Z'), releasedCar(971, '2026-10-15T08:00:00.000Z')];
  assert.equal(nowLine(outOfOrder, { now: NOW }), '**Now:** car 1, #964, PR #1964: last, PR opened 30 min ago.');
  const lanes = [openCar(964, '2026-10-15T08:00:00.000Z'), releasedCar(971, '2026-10-15T08:30:00.000Z')];
  assert.match(nowLine(lanes, { now: NOW }), /^\*\*Now:\*\* car 1, #964, PR #1964: last, PR opened 2 h/);
  const waiting = { ...releasedCar(964, '2026-10-15T08:00:00.000Z'), events: [{ stage: 'pr_opened', ts: '2026-10-15T08:00:00.000Z' }, { stage: 'merged', ts: '2026-10-15T09:50:00.000Z' }] };
  assert.equal(nowLine([waiting, releasedCar(971, '2026-10-15T08:30:00.000Z')], { now: NOW }), '**Now:** car 1, #964, PR #1964: merged, waiting for production.');
  assert.equal(nowLine([releasedCar(964, '2026-10-15T08:00:00.000Z'), releasedCar(971, '2026-10-15T08:30:00.000Z')], { now: NOW }), '**Now:** done. All 2 cars have merged.');
});

const STATUS = [
  '<!-- train-status -->',
  '### Train status: #972 · 3 of 5 cars merged',
  '',
  '**Now:** between cars. Next: car 4, #974, not started.',
  '<!-- now-since 2026-10-14T18:30:00.000Z -->',
  '',
  '| # | car | PR | version | state | last tests | Sonnet k/r/f | Gemini k/r/f | rounds | PR → live |',
  '|---|---|---|---|---|---|---|---|---|---|',
  '| 4 | [#974](https://x/issues/974) Cloud reviewer | – | – | ⏳ | – | – | – | – | – |',
  '| 5 | [#984](https://x/issues/984) The process can be watched | – | – | ⏳ | – | – | – | – | – |',
].join('\n');

test('#1004: the overlay names when its own state began', async () => {
  const { briefLines } = await import('../../train/watch/train-status-brief.mjs');
  const subs = [974, 984].map((number) => ({ number, title: `car ${number}`, state: 'OPEN' }));
  const sinceOf = (lines) => lines.find((l) => l.startsWith('SINCE\t')).slice('SINCE\t'.length);
  const beat = (inProgress) => ({ at: '2026-10-14T19:45:00.000Z', inProgress });
  const read = '2026-10-14T19:50:00.000Z';
  const over = briefLines({ status: STATUS, subs, readAt: read, beat: beat([{ car: 984, status: 'In Progress', lane: '1', since: '2026-10-14T19:30:00.000Z' }]) });
  assert.match(over.find((l) => l.startsWith('NOW\t')), /^NOW\tNow: in development: #984 /);
  assert.equal(sinceOf(over), '2026-10-14T19:30:00.000Z');
  assert.equal(sinceOf(briefLines({ status: STATUS, subs, readAt: read, beat: beat([{ car: 984, status: 'In Progress', lane: '1' }]) })), '');
  assert.equal(sinceOf(briefLines({ status: STATUS, subs, readAt: read, beat: null })), '2026-10-14T18:30:00.000Z');
});

test('#1004: a car\'s stamped Version is not cleared by a later write of its fields', async () => {
  const { projectFields } = await import('../../quality/project-fields.mjs');
  const run = async ({ onBoard, version }) => {
    const sent = [];
    const node = { id: 'I', project: { number: 2 }, fieldValues: { nodes: onBoard ? [{ text: onBoard, field: { id: FIELD_IDS.Version, name: 'Version' } }] : [] } };
    const gh = (args) => {
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ files: [], headRefName: 'fix/881-x', mergeCommit: { oid: 'abc1234' } });
      if (args[0] === 'project' && args[1] === 'view') return 'P';
      if (args[0] === 'project') return JSON.stringify({ fields: Object.entries(FIELD_IDS).map(([name, id]) => ({ name, id })) });
      if (args[0] === 'issue') return 't';
      if (args[0] === 'api' && args[1] === 'graphql' && /mutation/.test(args.join(' '))) return (sent.push(args.join(' ')), '{}');
      return JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [node] } } } } });
    };
    const car = { pr: 975, car_issue: 881, train_issue: null, branch: 'fix/881-x', merge_commit: 'abc1234', opened_at: '2026-10-14T03:00:00.000Z', version };
    const quiet = process.stderr.write;
    process.stderr.write = () => true;
    try {
      const r = await projectFields(975, { post: true, gh, readCarImpl: async () => ({ car, events: [], reviews: [], tests: [] }), queryImpl: async () => [], sessionsImpl: async () => new Map(), recordImpl: async () => ({ ok: true }), diffImpl: () => null, token: 't', startImpl: async () => null });
      assert.equal(r.ok, true, r.error);
      return { r, sent: sent.join('\n') };
    } finally {
      process.stderr.write = quiet;
    }
  };
  const versionWrite = new RegExp(`(clear|update)ProjectV2ItemFieldValue\\(input: \\{[^}]*fieldId: "${FIELD_IDS.Version}"`);
  const stamped = await run({ onBoard: '0.5.17.0', version: null });
  assert.doesNotMatch(stamped.sent, versionWrite, 'the stamped version is neither cleared nor rewritten');
  assert.equal(stamped.r.values.Version, '0.5.17.0');
  const own = await run({ onBoard: '0.1.98', version: '0.1.99' });
  assert.match(own.sent, new RegExp(`updateProjectV2ItemFieldValue\\(input: \\{[^}]*fieldId: "${FIELD_IDS.Version}"[^}]*value: \\{ text: "0\\.1\\.99" \\}`), 'a version of its own is written');
  const none = await run({ onBoard: null, version: null });
  assert.doesNotMatch(none.sent, versionWrite, 'nothing on the board and nothing known: nothing written');
});

// protects: the bar's release dot reading another file than the product's version file once it reads the snapshot (#835)
test("#1597 the bar's main version is the product's version file; unset or off, VERSION", async () => {
  const { productVersionFile } = await import('../../train/watch/rt-version.mjs');
  const { releaseThrough, unsetRelease } = await import('./release-facts.mjs');
  assert.equal(productVersionFile(() => unsetRelease()), 'VERSION', 'unset: VERSION');
  assert.equal(productVersionFile(() => releaseThrough('RT_PRODUCT_FACTS=off\n')), 'VERSION', "off: VERSION, whatever the product's file says");
  assert.equal(productVersionFile(() => releaseThrough()), 'meta/REL', "another product's file");
  assert.equal(productVersionFile(() => ({ version: null })), null, 'no version file: nothing read');
  const snapshot = fs.readFileSync(path.join(systemRoot(), 'train/snapshot.mjs'), 'utf8');
  assert.match(snapshot, /versions: one\.versions \}/, "the snapshot's versions, read from that file at main");
  assert.match(snapshot, /const mainVersion = one\.versions\?\.main\?\.version/, '#1323: the progress tw draws counts from those versions');
});

// protects: the close-out's step 1 names its reviewers by the setting, and the watch still reads its box (#421)
test("#421: the close-out's step 1 heading names RT_CLOSEOUT_REVIEWERS, not two fixed reviewers", async () => {
  const { stepStates } = await import('../../train/watch/train-closeout.mjs');
  const template = fs.readFileSync(path.join(root, '.github/ISSUE_TEMPLATE/train-close-out.md'), 'utf8');
  const step = template.split('\n').find((l) => l.startsWith('- [ ] **1. '));
  assert.match(step, /RT_CLOSEOUT_REVIEWERS/);
  assert.doesNotMatch(step, /Codex|DeepSeek/);
  assert.equal(stepStates(template.replace('- [ ] **1. ', '- [x] **1. '))['1'], 'done');
});
