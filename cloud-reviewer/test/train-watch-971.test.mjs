// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { GROUPS, closeoutLines, stepStates, strip } from '../../train/watch/train-closeout.mjs';
import { briefLines, carsOf, codexOf, missingStatus, nowOf, reviewsFor, rideCarOf, rideOrder, SNAPSHOT_EVERY_MS, snapshotDue, statusLines, stepsOf, takeLock, noCarLeft } from '../../train/watch/train-status-brief.mjs';
import { stages } from '../../train/watch/train-bar.mjs';
import { progressOf } from '../../train/status/progress.mjs';
import { nowState, sinceMarker } from '../../quality/summary.mjs';
import { renderStatus } from '../../quality/ride.mjs';
import { assembleCars, withBeat } from '../../quality/train-status.mjs';
import { beatOf, heartbeatOf } from '../../train/beat-file.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const root = productRoot();
const WATCH = path.join(systemRoot(), 'train/watch/train-watch');
const TEMPLATE = fs.readFileSync(path.join(root, '.github/ISSUE_TEMPLATE/train-close-out.md'), 'utf8');

test('#971: the close-out strip reads the template, step by step', () => {
  const ids = GROUPS.flatMap((g) => g.steps.map((s) => s.id));
  assert.deepEqual(ids, ['0', '0b', '0c', '1', '1b', '1c', '2', '2b', '2c', '3', '4', '5', '6', '7', '8']);
  assert.deepEqual(GROUPS.map((g) => g.name), ['checks', 'review', 'triage', 'release', 'rehearse', 'mig', 'fn', 'mail', 'stats', 'steps', 'retro']);
  assert.deepEqual(GROUPS.filter((g) => g.manual).map((g) => `${g.name}${g.icon}`), ['mig🐘', 'fn⚡', 'mail📧', 'steps🔧']);
  const fresh = stepStates(TEMPLATE);
  assert.deepEqual(Object.entries(fresh).filter(([, s]) => s !== 'open'), [], 'a renamed or reformatted step reads as missing here');
  assert.match(TEMPLATE, /\*\*Tick a step's box when the step is done\*\*/);
  const body = TEMPLATE.replace('- [ ] **0. Mobile', '- [x] **0. Mobile')
    .replace('- [ ] **0b. Coverage', '- [x] **0b. Coverage')
    .replace('- [ ] **1. The close-out reviewers', '- [X] **1. The close-out reviewers')
    .replace('- [ ] **3. Migrations, by hand, never in auto mode:**', '- [x] **3. Migrations, by hand, never in auto mode:** not needed: no migration in this train')
    .replace('- [ ] **5. Auth email templates**', '- [x] **5. Auth email templates** Not needed: no template changed.')
    .replace('- [ ] **7. The owner', '- [ ] **7. The owner')
    .replace('- [ ] **1c. The tile check**', '- [ ] **1c. The tile check** not needed (no new event)');
  const states = stepStates(body);
  assert.deepEqual(states, { 0: 'done', '0b': 'done', '0c': 'open', 1: 'done', '1b': 'open', '1c': 'skipped', 2: 'open', '2b': 'open', '2c': 'open', 3: 'skipped', 4: 'open', 5: 'skipped', 6: 'open', 7: 'open', 8: 'open' });
  const s = strip(states);
  const cellsOf = (line) => [...line.matchAll(/\S+(?: \S+)?/g)].map((m) => ({ text: m[0], at: [...line.slice(0, m.index)].length }));
  const tops = cellsOf(s.top);
  const names = cellsOf(s.names);
  assert.deepEqual(tops.map((c) => c.text), ['0 ●●○', '1 ●○—', '2 ○', '2b ○', '2c ○', '3 —', '4 ○', '5 —', '6 ○', '7 ○', '8 ○']);
  assert.deepEqual(names.map((c) => c.text), ['checks', 'review', 'triage', 'release', 'rehearse', 'mig', 'fn', 'mail', 'stats', 'steps', 'retro']);
  assert.deepEqual(names.map((c) => c.at), tops.map((c) => c.at));
  assert.equal(stepStates(body.replace('**1b. The end-to-end', '**1b) The end-to-end'))['1b'], 'missing');
  assert.match(strip(stepStates('')).top, /^0 \?\?\?/);
  assert.deepEqual(closeoutLines(702, null), ['NONE\tclose-out: not filed yet for train #702 (it is filed when the train\'s last car is Done)']);
  assert.deepEqual(closeoutLines(702, { state: 'none', issue: null, steps: null }), closeoutLines(702, null));
  assert.match(closeoutLines(702, { state: 'unread', issue: null, steps: null })[0], /^UNREAD\t/);
  assert.deepEqual(closeoutLines(702, { state: 'filed', issue: 978, steps: states }).slice(0, 2), ['CLOSEOUT\t#978', `STRIP\t${s.top}`]);
});

const STATUS = [
  '<!-- train-status -->',
  '### Train status: #972 · 1 of 5 cars merged',
  '',
  '_Updated 2026-10-14 18:28:09 Warsaw, from `example_dataset`._',
  '',
  '**Now:** between cars. Next: car 2, #971, not started.',
  '<!-- now-since 2026-10-14T16:27:22.000Z -->',
  '',
  '| # | car | PR | version | state | last tests | Sonnet k/r/f | Gemini k/r/f | rounds | PR → live |',
  '|---|---|---|---|---|---|---|---|---|---|',
  '| 1 | [#964](https://x/issues/964) Lanes three cars | [#985](https://x/pull/985) ([7b16275](https://x)) | – | merged | PASSED | 0 / 0 / 1 | 1 / 1 / 0 | 2 | – |',
  '| 2 | [#971](https://x/issues/971) Lanes the touches | – | – | ⏳ | – | – | – | – | – |',
].join('\n');

test('#971: the brief carries the times, and the Now: line when its state began', () => {
  assert.deepEqual(nowOf(STATUS), { now: 'Now: between cars. Next: car 2, #971, not started.', since: '2026-10-14T16:27:22.000Z' });
  assert.deepEqual(nowOf(STATUS.replace(/\n<!-- now-since [^>]*-->/, '')).since, null, 'a comment from before #971');
  assert.equal(nowOf('').now, 'Now: no car has reported yet.');
  assert.deepEqual(carsOf(STATUS).map((c) => [c.issue, c.pr, c.state, c.krf.Sonnet, c.krf.Gemini, c.rounds]), [[964, 985, 'merged', '0/0/1', '1/1/0', '2'], [971, null, 'todo', '–', '–', '–']]);
  const lines = briefLines({ status: STATUS, updatedAt: '2026-10-14T16:28:09Z', subs: [{ number: 964, title: 'Lanes: three cars', state: 'CLOSED' }, { number: 984, title: 'The process can be watched', state: 'OPEN' }], codex: codexOf('', null), readAt: '2026-10-14T17:00:00.000Z' });
  assert.deepEqual(lines.slice(0, 4), ['READ\t2026-10-14T17:00:00.000Z', 'UPDATED\t2026-10-14T16:28:09Z', 'NOW\tNow: between cars. Next: car 2, #971, not started.', 'SINCE\t2026-10-14T16:27:22.000Z']);
  assert.equal(lines.filter((l) => l.startsWith('CAR\t')).length, 3, 'the table, and a sub-issue the table does not have yet');
  assert.match(lines.find((l) => l.startsWith("CAR\tmerged")), /#964\s.*Lanes: three cars$/);
  assert.match(lines.find((l) => l.startsWith('CODEX\t')), /^CODEX\tCodex over the whole train: – /);
  const codex = codexOf('### Codex train review\nKept findings: 4 (critical: 1) · ~$2.10\n| #985 | x | 3 |\n', 978);
  assert.deepEqual([codex.kept, codex.critical, codex.cost, codex.byPr.get(985)], ['4', '1', '2.10', '3']);

  const NOW = '2026-10-14T17:00:00.000Z';
  const car = (issue, extra = {}) => ({ issue, pr: issue + 100, state: 'OPEN', events: [], ...extra });
  const released = { stage: 'preview_verified', ts: '2026-10-14T16:27:22.000Z' };
  const between = nowState([car(964, { state: 'MERGED', events: [{ stage: 'merged', ts: '2026-10-14T16:24:39.000Z' }, released] }), { issue: 971 }], { now: NOW });
  assert.deepEqual(between, { text: '**Now:** between cars. Next: car 2, #971, not started.', since: '2026-10-14T16:27:22.000Z' });
  const waiting = nowState([car(964, { state: 'MERGED', events: [{ stage: 'merged', ts: '2026-10-14T16:24:39.000Z' }] })], { now: NOW });
  assert.equal(waiting.since, '2026-10-14T16:24:39.000Z');
  const last = nowState([car(971, { events: [{ stage: 'pr_opened', ts: '2026-10-14T16:50:00.000Z' }] })], { now: NOW });
  assert.match(last.text, /last, PR opened 10 min ago/);
  assert.equal(last.since, '2026-10-14T16:50:00.000Z');
  assert.equal(nowState([{ issue: 1 }], { now: NOW }).since, null, 'nothing recorded: no time is made up');
  assert.equal(sinceMarker(between.since), '\n<!-- now-since 2026-10-14T16:27:22.000Z -->');
  assert.equal(sinceMarker(null), '');
  assert.deepEqual(nowOf(`${between.text}${sinceMarker(between.since)}`), { now: 'Now: between cars. Next: car 2, #971, not started.', since: between.since });
});

const at = (hm) => `2026-10-14T${hm}:00.000Z`;
const ev = (pr, stage, ts, more = {}) => ({ id: `${pr}:${stage}${more.reviewer ? `:${more.reviewer}` : ''}`, stage, at: ts, reviewer: null, head: 'abc1234', detail: null, ...more });
const verdict = (round, reviewer, kept, real, falses, gate = 'PASS', failed = null) => ({ round, reviewer, gate, kept, real, false: falses, failed });
const blank = { depends: [], lane: null, tests: null, size: { said: null, max_code_lines: null }, hand_back: null };
/** Car 964 merged and on the preview, 971 not started: the status comment's STATUS above, as the snapshot carries it. */
const SNAP_CARS = [
  { ...blank, car: 964, place: 1, title: 'Lanes: three cars', state: 'merged', pr: 985, opened_at: at('15:30'), review: { rounds: 2, verdicts: [verdict(1, 'gemini', 1, 1, 0), verdict(1, 'sonnet', 0, 0, 1), verdict(2, 'sonnet', 0, 0, 0)] }, test_runs: [{ id: 'r1', head: 'abc1234', at: at('15:40'), seconds: 600, verdict: 'PASSED' }], events: [ev(985, 'pr_opened', at('15:30')), ev(985, 'merged', '2026-10-14T16:24:39.000Z'), ev(985, 'preview_verified', '2026-10-14T16:27:22.000Z')], moments: [{ stage: 'status_in_progress', at: at('15:00') }, { stage: 'status_ready', at: at('16:00') }] },
  { ...blank, car: 971, place: 2, title: 'Lanes: the touches check', state: 'planned', pr: null, opened_at: null, review: null, test_runs: [], events: [], moments: [] },
];
const source = (when) => ({ ok: true, read_at: when, age_s: 0, error: null });
const MAIN_835 = '0.5.17.0';
const trainOf = (now, cars, heartbeat, counted) => {
  const t = { train: 972, state: 'running', version: '0.5.17.1', kind: null, short_name: 'Load & Lanes', go: 'x', lanes: [], heartbeat, critical_path: [971], cars, manual: null, closeout: { state: 'filed', issue: 978, steps: stepStates(TEMPLATE.replace('- [ ] **0. Mobile', '- [x] **0. Mobile')) }, gate: null, ride: { sub_issues: [964, 971], closed_sub_issues: [964], closeout_open: true, retrospective: null, release: null, closeout_reviews: { issue: 978, reviewers: [] } } };
  return counted ? { ...t, progress: progressOf(t, { mainVersion: MAIN_835, now }) } : t;
};
const snapshotOf = (now, { cars = SNAP_CARS, heartbeat = null, journal = source(now), progress = true } = {}) => ({
  schema: 2,
  at: now,
  by: 'heartbeat',
  writer: { version: fs.readFileSync(path.join(systemRoot(), 'VERSION'), 'utf8').trim(), sha: null },
  journal: { ok: true, read_at: now, error: null },
  trains: [{ train: 972, state: 'running', state_at: '2026-10-14T15:00:00.000Z', arrived_at: null, kind: null, short_name: 'Load & Lanes', version: '0.5.17.1', go: 'x' }],
  beats: [{ train: 972, at: '2026-10-14T16:37:27.765Z', line: '1 of 5 done; in progress: #971 (lane 1)', done: 1, total: 5, account: null }],
  closeout_reviewers: [{ name: 'codex', on: true }, { name: 'deepseek', on: true }],
  status: {
    generated_at: now,
    deployment: { repo: 'example-owner/example-repo', deployment: null, product_label: null, versions: { rt: null, main: { version: MAIN_835, sha: 'abcd1234' }, dispatcher: { installed: false, version: null, behind: null }, train: null, line: 'main 0.5.17.0 @abcd1234 · dispatcher: not installed · no train running' } },
    trains: [trainOf(now, cars, heartbeat, progress)],
    waiting: [],
    costs: { trains: [], cars: [] },
    sources: { journal, inputs: source(now), inbox: source(now), local: source(now) },
  },
});

function machine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-971-'));
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'gstack');
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gcloud'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const asked = path.join(dir, 'asked.log');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${asked}'\nexit 9\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(state, 'dispatch-lock.json'), JSON.stringify({ train: 972, session: 'train-972', socket: OLD_MACHINE_NAMES.socket }));
  const snapshot = (o) => fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify(snapshotOf(new Date().toISOString(), o)));
  snapshot();
  // HOME too: the view puts ~/.local/bin and ~/bin first on PATH, where the real gh lives. `tput cols` reads COLUMNS.
  const run = (...args) => spawnSync('bash', [WATCH, ...args], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, TRAIN_WATCH_STATE_DIR: state, TERM: 'xterm', COLUMNS: '40' } });
  const queries = () => (fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8').split('\n').filter(Boolean) : []);
  return { dir, state, run, queries, snapshot, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// protects: two windows writing one snapshot at once, or a crashed writer's lock holding every window off (#835)
test('#835: one window writes the snapshot at a time', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-835-'));
  try {
    const file = path.join(dir, 'snapshot.json');
    const release = takeLock(file);
    assert.equal(takeLock(file), null, 'one window writes at a time');
    assert.equal(typeof takeLock(file, Date.now() + 3 * 60_000), 'function', "a crashed writer's lock is taken over");
    release();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#971: train-watch draws a train that has no conductor', () => {
  const m = machine();
  try {
    for (const args of [[], ['972', '-s']]) {
      const r = m.run(...args);
      assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr} ${r.stdout}`);
      assert.match(r.stdout, /^train #972: no conductor is running \(no window train-972\): this is the snapshot's record, read \d\d:\d\d:\d\d$/m);
      assert.match(r.stdout, /^last heartbeat \d\d:\d\d:\d\d \(.+ ago\): 1 of 5 done; in progress: #971 \(lane 1\)$/m);
      assert.match(r.stdout, /^ car *│ ?state/m);
      assert.match(r.stdout, /^ #964 *│ ?merged *│.*Lanes: three cars$/m);
      assert.match(r.stdout, /^Now: between cars\. Next: car 2, #971, not started\. · in this state for .+ · snapshot written \d\d:\d\d:\d\d by heartbeat \d+(?:\.\d+){2,3}$/m);
      const out = r.stdout.split('\n');
      assert.equal(out[out.findIndex((l) => l.startsWith(' #971')) + 2], " train: Railgun Speed — (no car's lines are visible yet: 1 car with a GO, none with a readable diff)", "the car's GO is the snapshot's: no journal read here");
      const bar = out.slice(out.findIndex((l) => l.startsWith(' #971')) + 3, out.findIndex((l) => l.startsWith('Now:')));
      assert.deepEqual(bar, [' go ● car ●○ 1/2 chk ●○○ rev ○○○ tri ○', ' rel ○○ sts ○ ret ○ arr ○', ' man 🐘○⚡○📧○🔧○', ' ███░░░░░░░░░░░░░░░░ 15% · 3 of 19 steps']);
      for (const l of bar) assert.ok([...l].length <= 40, `"${l}" fits 40 columns`);
      assert.doesNotMatch(r.stdout, /^ sweep +codex/m, "#971 item 9's strip is superseded by the bar");
    }
    m.snapshot({ progress: false });
    const older = m.run('972', '-s').stdout;
    assert.match(older, /^ progress: not read/m, '#1323: a snapshot written before progress: not read, never 0%');
    assert.doesNotMatch(older, /% · /);
    fs.rmSync(path.join(m.state, 'dispatch-lock.json'));
    fs.rmSync(path.join(m.state, 'snapshot.json'));
    const none = m.run();
    assert.equal(none.status, 1);
    assert.match(none.stdout.trim(), /^no train is running: no conductor window, no dispatcher lock, and no train or heartbeat in the snapshot; no snapshot at .+snapshot\.json$/);
    assert.equal(m.run('x').status, 64);
  } finally {
    m.done();
  }
});

// protects: a named deployment's header carries its display name, quotes and spaces as typed (#658)
test('#658: the header names the display name beside the deployment', () => {
  const m = machine();
  try {
    const header = (env) => {
      const r = spawnSync('bash', [WATCH, '972', '-s'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: m.dir, PATH: `${path.join(m.dir, 'bin')}:${process.env.PATH}`, TRAIN_WATCH_STATE_DIR: m.state, TERM: 'xterm', COLUMNS: '40', ...env } });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.split('\n').find((l) => l.includes('no conductor is running'))?.split(': no conductor')[0];
    };
    assert.equal(header({ RT_DEPLOYMENT: 'mac-trains', RT_SYSTEM_NAME: `Owner's "Mac" trains` }), `Owner's "Mac" trains (mac-trains) · train #972`);
    assert.equal(header({ RT_DEPLOYMENT: 'mac-trains', RT_SYSTEM_NAME: 'mac-trains' }), 'mac-trains · train #972');
    assert.equal(header({ RT_SYSTEM_NAME: `Owner's "Mac" trains` }), 'train #972', "the first deployment's header is as it was");
  } finally {
    m.done();
  }
});

const until = async (what, ok, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (ok()) return;
  assert.fail(`timed out waiting for ${what}`);
};

// protects: a view restarts itself when its checkout moves, and no restart leaves a temp folder (#421)
test('#421: the live view restarts on a new version and leaves nothing behind', { skip: spawnSync('script', ['--version']).status !== 0 && 'no script(1) for a terminal' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-421-'));
  const repo = path.join(dir, 'repo');
  const tmp = path.join(dir, 'tmp');
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'starts.log');
  for (const d of [path.join(repo, 'train/watch'), path.join(repo, 'lib'), tmp, bin, path.join(dir, 'state')]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(WATCH, path.join(repo, 'train/watch/train-watch'));
  // The deployment's name is asked once per start, before the view reads its version; a frame drawn after it says the view runs.
  fs.writeFileSync(path.join(repo, 'lib/files.mjs'), "import fs from 'node:fs';\nif (process.argv[2] === '--deployment') fs.appendFileSync(process.env.START_LOG, 'start\\n');\nprocess.exit(1);\n");
  fs.writeFileSync(path.join(repo, 'train/watch/train-frame.mjs'), "import fs from 'node:fs';\nfs.appendFileSync(process.env.START_LOG, 'frame\\n');\n");
  fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'free'), '#!/bin/sh\necho "Mem: 1000 500"\n', { mode: 0o755 });
  const git = (...args) => assert.equal(spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]).status, 0, args.join(' '));
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'one');
  const starts = () => {
    const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : [];
    return lines.filter((l, i) => l === 'start' && lines.slice(i + 1).includes('frame'));
  };
  const env = { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmp, TRAIN_WATCH_STATE_DIR: path.join(dir, 'state'), TRAIN_WATCH_SOCKET: 'watch-421-test', TERM: 'xterm', START_LOG: log };
  delete env.RT_DEPLOYMENT;
  const view = spawn('script', ['-qec', `bash ${path.join(repo, 'train/watch/train-watch')} 5`, '/dev/null'], { env, stdio: ['pipe', 'ignore', 'ignore'] });
  const exited = new Promise((resolve) => view.on('exit', resolve));
  try {
    await until('the first view', () => starts().length === 1);
    git('commit', '-q', '--allow-empty', '-m', 'two');
    await until('the first restart', () => starts().length === 2);
    git('commit', '-q', '--allow-empty', '-m', 'three');
    await until('the second restart', () => starts().length === 3);
    view.stdin.write('q');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000))]);
    await until('no temp folder from any invocation', () => fs.readdirSync(tmp).length === 0, 5_000);
  } finally {
    view.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const NOW_835 = at('17:00');
const REVIEWERS_835 = ['sonnet', 'gemini'];
/** A car in review: Sonnet's round, Gemini over quota, a test run still going. */
const CAR_990 = {
  ...blank,
  car: 990,
  place: 3,
  title: 'Third car',
  state: 'review',
  pr: 1990,
  opened_at: at('16:40'),
  review: { rounds: 1, verdicts: [verdict(1, 'gemini', 0, 0, 0, 'FAIL (429 on every try)', 'quota'), verdict(1, 'sonnet', 2, 1, 1)] },
  test_runs: [{ id: 'r9', head: 'def5678', at: at('16:45'), seconds: 300, verdict: 'PASSED' }],
  events: [ev(1990, 'pr_opened', at('16:40')), ev(1990, 'review_start', at('16:50'), { reviewer: 'sonnet' }), ev(1990, 'review_landed', at('16:58'), { reviewer: 'sonnet', detail: 'PASS' }), ev(1990, 'tests_start', at('16:59'), { id: 'r10:tests_start' })],
  moments: [{ stage: 'status_in_progress', at: at('16:30') }],
};
const BRIEF_OPTS = { readAt: NOW_835, cols: 140, carReviewers: REVIEWERS_835, head: { state: 'running', version: '0.5.17.1', go: 'x' }, closeOutSteps: null, mainVersion: '0.5.17.0' };
const screen = (lines) => lines.filter((l) => !/^(READ|UPDATED)\t/.test(l));

// protects: the views' screens changing when their source moves from the status comment to the snapshot (#835)
test('#835 the snapshot draws the screen the status comment drew from the same cars', () => {
  const train = { cars: [SNAP_CARS[0], SNAP_CARS[1], CAR_990], heartbeat: null };
  const got = statusLines(train, { now: NOW_835, configured: REVIEWERS_835 });
  const rides = withBeat(rideOrder(train.cars.map((c) => rideCarOf(c)), []), null, { now: NOW_835 });
  const state = nowState(rides, { now: NOW_835 });
  const comment = renderStatus({ train: 972, repoUrl: 'https://x', cars: rides, configured: REVIEWERS_835, updated: NOW_835, now: NOW_835, nowText: `${state.text}${sinceMarker(state.since)}` });
  const before = briefLines({ status: comment, subs: got.subs, ...BRIEF_OPTS });
  const after = briefLines({ table: got.table, said: got.said, failing: got.failing, subs: got.subs, ...BRIEF_OPTS });
  assert.deepEqual(screen(after), screen(before));
  assert.equal(after.find((l) => l.startsWith('NOW\t')), 'NOW\tNow: car 2, #990, PR #1990: tests running for 1 min.');
  assert.deepEqual(got.table.map((c) => [c.issue, c.state, c.krf.Sonnet, c.krf.Gemini, c.rounds]), [[964, 'merged', '0/0/1', '1/1/0', '2'], [990, 'open', '2/1/1', '✗ quota', '1'], [971, 'todo', '–', '–', '–']]);

  // The journal's rows the comment reads, as assembleCars reads them: the snapshot's car is the same car.
  const prOf = new Map([[964, { pr: 985, car_issue: 964, state: 'MERGED', opened_at: at('15:30') }], [990, { pr: 1990, car_issue: 990, state: 'OPEN', opened_at: at('16:40') }]]);
  const reviews = [[985, 'gemini', 1, 1, 1, 0], [985, 'sonnet', 2, 0, 0, 1], [1990, 'gemini', 1, 0, 0, 0], [1990, 'sonnet', 1, 2, 1, 1]].map(([pr, reviewer, rounds, kept, real, f]) => ({ pr, reviewer, rounds, kept, real, false_: f }));
  const events = train.cars.flatMap((c) => c.events.map((e) => ({ event_id: e.id, stage: e.stage, pr: c.pr, ts: e.at, reviewer: e.reviewer, head: e.head, detail: e.detail })));
  const tests = train.cars.flatMap((c) => c.test_runs.map((r) => ({ run_id: r.id, pr: c.pr, commit: r.head, started_at: r.at, wall_seconds: r.seconds, verdict: r.verdict })));
  const failed = [{ pr: 1990, reviewer: 'gemini', gate: 'FAIL (429 on every try)' }];
  const issues = train.cars.map((c) => ({ number: c.car, title: c.title, state: 'OPEN' }));
  const pick = (c) => ({ issue: c.issue, pr: c.pr, state: c.state, opened: c.opened, live: c.live, events: c.events.map((e) => e.event_id).sort(), reviews: Object.fromEntries(Object.entries(c.reviews).map(([k, r]) => [k, [r.rounds, r.kept, r.real, r.false, r.failed ?? null]])) });
  assert.deepEqual(rides.map(pick), assembleCars(issues, { prOf, reviews, events, tests, failed }).map(pick));
});

// protects: the builder dropping the ride, the board's GO or the heartbeat the views now draw from it (#835)
test('#835 the builder carries each car\'s ride, GO and test runs, and the train\'s heartbeat', async () => {
  const { build } = await import('../../train/snapshot.mjs');
  const trainRow = { train_issue: 972, state: 'running', state_at: at('15:00'), kind: null, short_name: 'Load & Lanes', version: '0.5.17.1', arrived_at: null };
  const event = (event_id, stage, pr, ts, more = {}) => ({ event_id, recorded_at: ts, stage, pr, ts, reviewer: null, head: null, detail: null, ...more });
  const rows = {
    trains: [trainRow],
    inputs: [{ train_issue: 972, input: 'roster', value: '964 971 990', said_at: at('14:00') }],
    cars: [{ pr: 985, car_issue: 964, train_issue: 972, state: 'MERGED', opened_at: at('15:30'), branch: 'feat/964-a' }, { pr: 1990, car_issue: 990, train_issue: 972, state: 'OPEN', opened_at: at('16:40'), branch: 'feat/990-b' }],
    reviews: [{ pr: 1990, reviewer: 'gemini', round: 1, gate: 'FAIL: API 402', kept: 0, verified_real: 0, verified_false: 0 }, { pr: 1990, reviewer: 'sonnet', round: 1, gate: 'PASS', kept: 2, verified_real: 1, verified_false: 1 }],
    tests: [{ run_id: 'r8', pr: null, branch: 'feat/990-b', commit: 'aaa', verdict: 'FAILED', started_at: at('16:30'), wall_seconds: 200 }, { run_id: 'r9', pr: 1990, branch: 'feat/990-b', commit: 'bbb', verdict: 'PASSED', started_at: at('16:45'), wall_seconds: null, run_seconds: 300 }, { run_id: 'rx', pr: null, branch: 'feat/other', commit: 'ccc', verdict: 'PASSED', started_at: at('16:50') }],
    costs: [],
    steps: [],
    gates: [],
    handbacks: [],
    events: [
      event('1990:pr_opened', 'pr_opened', 1990, at('16:40')),
      { ...event('1990:review_landed:sonnet', 'review_landed', 1990, at('16:58'), { reviewer: 'sonnet', detail: 'FAIL' }), recorded_at: at('16:58') },
      { ...event('1990:review_landed:sonnet', 'review_landed', 1990, at('16:58'), { reviewer: 'sonnet', detail: 'PASS' }), recorded_at: at('16:59') },
      event('1990:issue_opened', 'issue_opened', 1990, at('16:41'), { detail: '#991' }),
      event('990:go', 'status_in_progress', null, at('16:30'), { detail: '#990' }),
      event('964:go', 'status_in_progress', null, at('15:00'), { detail: '#964' }),
    ],
  };
  const beat = { at: at('16:55'), line: '1 of 3 done; in progress: #971 (lane 1)', inProgress: [{ car: 971, lane: '1', status: 'In Progress', since: at('16:50') }], load: { l1: 0.82, cores: 8, lanes: 1, workers: 4, overCoresMs: 0 }, order: [964, 990, 971], account: 'family' };
  const snap = build({ trains: [trainRow] }, { by: 'heartbeat', at: NOW_835, repo: 'o/r', deployment: null, rowsAt: NOW_835, journalError: null, dispatcher: null, beats: { 972: beat }, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows, error: null }, inbox: null, productLabel: null, previous: null });
  assert.deepEqual(validateSnapshot(snap), []);
  const [t] = snap.status.trains;
  const car = (n) => t.cars.find((c) => c.car === n);
  assert.deepEqual(t.heartbeat, { at: at('16:55'), line: beat.line, account: 'family', load: { l1: 0.82, cores: 8, lanes: 1, workers: 4 }, order: [964, 990, 971], in_progress: [{ car: 971, lane: '1', status: 'In Progress', since: at('16:50') }] });
  assert.deepEqual(beatOf(t.heartbeat), { at: beat.at, line: beat.line, account: 'family', load: t.heartbeat.load, order: beat.order, inProgress: beat.inProgress });
  assert.equal(heartbeatOf({ line: 'no time' }), null);
  assert.deepEqual(car(990).events.map((e) => [e.stage, e.detail]), [['pr_opened', null], ['review_landed', 'PASS']], "the newest row of an event, and another issue's filing left out");
  assert.deepEqual([car(990).moments, car(964).moments], [[{ stage: 'status_in_progress', at: at('16:30') }], [{ stage: 'status_in_progress', at: at('15:00') }]], 'GO by the issue, a PR or none');
  assert.deepEqual(car(990).test_runs.map((r) => [r.id, r.seconds, r.verdict]), [['r9', 300, 'PASSED'], ['r8', 200, 'FAILED']], "its PR's runs and its branch's before the PR, newest first");
  assert.deepEqual(car(990).tests, { verdict: 'PASSED', at: at('16:45'), total: null, passed: null, skipped: null });
  assert.deepEqual(car(990).review.verdicts.map((v) => [v.reviewer, v.kept, v.false, v.failed]), [['gemini', 0, 0, 'balance'], ['sonnet', 2, 1, null]]);
  assert.deepEqual([car(990).opened_at, car(971).opened_at, car(971).events], [at('16:40'), null, []]);

  const later = { ...beat, at: at('17:10') };
  const carried = build({ trains: [trainRow] }, { by: 'heartbeat', at: at('17:11'), repo: 'o/r', deployment: null, rowsAt: at('17:11'), journalError: null, dispatcher: null, beats: { 972: later }, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows: null, error: 'denied' }, inbox: null, productLabel: null, previous: snap });
  assert.deepEqual([carried.status.sources.journal.ok, carried.status.trains[0].cars.length, carried.status.trains[0].heartbeat.at], [false, 3, at('17:10')], "the journal unread: its cars carried, the beat read now (Sonnet's S1 on #895)");

  const drawn = statusLines(t, { now: NOW_835, configured: REVIEWERS_835 });
  assert.deepEqual(drawn.table.map((c) => [c.issue, c.state]), [[964, 'merged'], [990, 'open'], [971, 'running']], "the heartbeat's car runs, in the conductor's order, with no heartbeat file read");
  assert.match(drawn.said.now, /^Now: .*car 3, #971: in development \(the conductor's heartbeat, \d\d:55; no events recorded yet\) · load 0\.82\/8, 1 lane, 4 test workers\. Claude account: `family` \(#1778\)\.$/);
  assert.equal(drawn.table[1].krf.Gemini, '✗ balance');
});

// protects: a running train's view lagging a road event behind once the status comment's minute reads are gone (#835)
test("#835 the view writes a running train's snapshot when it is two minutes old, and keeps the last on a failed read", () => {
  const fresh = snapshotOf(NOW_835);
  const later = (ms) => new Date(Date.parse(NOW_835) + ms).toISOString();
  assert.deepEqual([snapshotDue(fresh, 972, later(SNAPSHOT_EVERY_MS - 1)), snapshotDue(fresh, 972, later(SNAPSHOT_EVERY_MS))], [false, true]);
  assert.equal(snapshotDue({ ...fresh, status: { ...fresh.status, trains: [{ ...fresh.status.trains[0], state: 'arrived' }] } }, 972, later(60 * 60_000)), false, 'a finished train is written by the road events alone');
  assert.deepEqual([snapshotDue(null, 972, NOW_835), snapshotDue({ schema: 1 }, 972, NOW_835)], [true, true]);
  const m = machine();
  try {
    const file = path.join(m.state, 'snapshot.json');
    fs.writeFileSync(file, JSON.stringify(snapshotOf(new Date(Date.now() - 10 * 60_000).toISOString())));
    const r = m.run('972', '-s');
    assert.equal(r.status, 0, r.stderr);
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(written.by, 'reader');
    assert.deepEqual(written.status.trains.map((t) => t.train), [972], "the journal unread here: the last status stays");
    assert.match(r.stdout, /^ #964 *│ ?merged/m);
  } finally {
    m.done();
  }
});

// protects: the close-out's state in the snapshot read as the bar and the train reviews line read the issue (#835)
test('#835 the close-out from the snapshot: unread, none filed and filed apart', () => {
  assert.equal(stepsOf(null), null, 'a train before its run: every step still to come');
  assert.equal(stepsOf({ state: 'none', issue: null, steps: null }), null);
  assert.deepEqual(Object.values(stepsOf({ state: 'unread', issue: null, steps: null })), Object.values(stepStates('')));
  assert.deepEqual(stepsOf({ state: 'filed', issue: 978, steps: { 0: 'done' } }), { 0: 'done' });
  assert.equal(reviewsFor({ state: 'unread' }, null).read, false, 'never read: the reviews are unread');
  assert.equal(reviewsFor({ state: 'none' }, null).read, true, 'none filed: none can be posted');
  assert.equal(reviewsFor({ state: 'filed', issue: 978 }, { issue: 977, reviewers: [] }).read, false, "another close-out's reviews are not this one's");
  assert.match(missingStatus(null, 972, '/s.json'), /^no snapshot at \/s\.json/);
  assert.match(missingStatus({ schema: 1, trains: [] }, 972, '/s.json'), /schema 1/);
  assert.match(missingStatus(snapshotOf(NOW_835), 973, '/s.json'), /^train #973 is not in the snapshot's status/);
  assert.equal(missingStatus(snapshotOf(NOW_835), 972, '/s.json'), null);
  assert.deepEqual(validateSnapshot(snapshotOf(NOW_835)), [], "this file's fixture holds the contract");
});

// protects: a running train's close-out stages drawn as a red ? before its close-out can exist (#1106, #1096 item 9)
test('#1106 a close-out never read is still to come while a car is left to merge, ? once none is', () => {
  const unread = { state: 'unread', issue: null, steps: null };
  const cars = [{ car: 1, state: 'merged' }, { car: 2, state: 'review' }, { car: 3, state: 'planned' }];
  assert.equal(noCarLeft(cars, new Set([3])), false, 'car 2 is in review');
  assert.equal(noCarLeft(cars.slice(0, 1), new Set()), true);
  assert.equal(noCarLeft([...cars.slice(0, 1), { car: 3, state: 'planned' }], new Set([3])), true, 'a car whose issue was closed by hand is past');
  assert.equal(stepsOf(unread, false), null);
  assert.equal(reviewsFor(unread, null, false).read, true, 'no review can be posted before the close-out');
  const road = stages({ cars: cars.map((c) => ({ state: c.state })), head: { state: 'running', version: '0.7.28' }, go: '●', steps: stepsOf(unread, false), mainVersion: '0.7.27' });
  assert.ok(road.every((s) => !s.dots.includes('?')), road.map((s) => `${s.name} ${s.dots}`).join(' '));
  assert.deepEqual(Object.values(stepsOf(unread, true)), Object.values(stepStates('')), 'every car done: it may be filed, so unread is ?');
  assert.deepEqual(stepsOf({ state: 'filed', issue: 978, steps: null }, false), stepStates(''), 'filed and unread stays ?');
});

// protects: the header naming no roles until a car's transcript, or an asked-for model passed off as one read (#1106, #1096 item 10)
test('#1106 the header names each role as asked for until its transcript reads it', async () => {
  const { askedOf, rolesLine } = await import('../../train/watch/train-cost.mjs');
  const roles = { at: '2026-11-14T10:04:00.000Z', conductor: { model: 'claude-opus-5-5', effort: 'xhigh' }, developers: { model: 'claude-sonnet-5-5', effort: 'high' } };
  const asked = askedOf({ status: { trains: [{ train: 971, roles: null }, { train: 972, roles }] } }, 972);
  assert.deepEqual(asked, roles);
  assert.equal(askedOf({ status: { trains: [{ train: 972 }] } }, 972), null, 'a snapshot written before the field');
  const none = { models: '', effort: null };
  assert.equal(rolesLine({ conductor: none, car: none }, asked), 'conductor asked for: opus-5-5 (xhigh) · car asked for: sonnet-5-5 (high)');
  assert.equal(rolesLine({ conductor: { models: 'opus-5-5', effort: 'xhigh' }, car: none }, asked), 'conductor: opus-5-5 (xhigh) · car asked for: sonnet-5-5 (high)', 'read once its transcript exists');
  assert.equal(rolesLine({ conductor: { models: 'opus-5-5', effort: null }, car: { models: 'sonnet-5-5', effort: 'high' } }, null), 'conductor: opus-5-5 · car: sonnet-5-5 (high)');
  assert.equal(rolesLine({ conductor: none, car: none }, null), '', 'started by hand: nothing asked, nothing said');
  const codex = { ...roles, developers: { model: 'CODEX_MODEL', effort: 'high' }, executor: 'codex', helpers: 'claude-opus-5-5' };
  assert.match(rolesLine({ conductor: none, car: none }, codex), / · car asked for: codex CODEX_MODEL, Codex's default \(high\)$/, '#2600');
  assert.equal(rolesLine({ conductor: { models: 'opus-5-5', effort: null }, car: { models: 'opus-5-5', effort: 'medium' } }, { ...codex, developers: { model: 'gpt-6.3-astra', effort: 'high' } }), 'conductor: opus-5-5 · car asked for: codex gpt-6.3-astra (high) · helpers: opus-5-5 (medium)', "a helper's transcript is no Codex developer's (#2600)");
});

// protects: a view reaching GitHub, the journal or a heartbeat file for a status the snapshot already carries (#835, #1280)
test('#835 the views read no GitHub, journal or heartbeat file', () => {
  const m = machine();
  try {
    const r = m.run('972', '-s');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(m.queries(), [], 'no gh call: the snapshot carries what GitHub holds (#1280)');
    const brief = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-status-brief.mjs'), 'utf8');
    const closeout = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-closeout.mjs'), 'utf8');
    for (const src of [brief, closeout]) assert.doesNotMatch(src, /readBeat|quality\/journal\.mjs|quality\/gh\.mjs|momentsSql|contents\/|\/comments\?|issue', 'list'/, 'no GitHub, journal, heartbeat file, status comment, version file or issue search of its own');

    m.snapshot({ journal: { ok: false, read_at: at('16:00'), age_s: 3600, error: 'denied' } });
    assert.match(m.run('972', '-s').stdout, /^ the journal's rows are from 2026-10-14T16:00:00\.000Z: denied$/m);
    const gone = m.run('973', '-s');
    assert.equal(gone.status, 0, gone.stderr);
    assert.match(gone.stdout, /^Now: unknown: train #973 is not in the snapshot's status/m);
    const file = path.join(m.state, 'snapshot.json');
    const shown = spawnSync(process.execPath, [path.join(systemRoot(), 'train/watch/train-closeout.mjs'), '972', '--snapshot', file], { encoding: 'utf8' });
    const { steps } = JSON.parse(fs.readFileSync(file, 'utf8')).status.trains[0].closeout;
    assert.deepEqual(shown.stdout.split('\n').slice(0, 2), ['CLOSEOUT\t#978', `STRIP\t${strip(steps).top}`]);
  } finally {
    m.done();
  }
});
