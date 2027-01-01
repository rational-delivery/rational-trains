// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fixPushes, loopLine, loopPast } from '../lib/ladder.mjs';
import { beat, carLoops } from '../../train/heartbeat.mjs';
import { loopStep, main } from '../../train/lane-exec.mjs';
import { branchPushes, pushRecords } from '../../quality/reviews.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { MEMORY_FILE } from '../../train/notify-decisions.mjs';
import { kindOf } from '../../train/step-kind.mjs';
import { build, SNAPSHOT_SQL, writeSnapshot } from '../../train/snapshot.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rt-2157-${name}-`));
  made.push(dir);
  return dir;
};

const CAR = 2157;
const TRAIN = 2149;
const PR = 99157;
const BRANCH = 'feat/2157-loop';
const HEAD = 'a'.repeat(40);
const sha = (n) => String(n).padStart(40, 'b');
const round = (head = HEAD) => ({ head, sonnet: { ran: true, gate: 'PASS' }, findings: [], known: [] });
const push = (id, after, minute, o = {}) => ({ id: String(id), after, at: `2026-12-10T10:${String(minute).padStart(2, '0')}:00.000Z`, ...o });
/** The push that brought the round's head, then `n` pushes after it. @param {number} n */
const pushesAfter = (n) => [push(1, HEAD, 0), ...Array.from({ length: n }, (_, i) => push(i + 2, sha(i + 2), i + 1))];
/** The activity API's lines, as `gh api --paginate --jq` prints them. @param {ReturnType<typeof push>[]} list */
const activity = (list) => list.map((p) => JSON.stringify({ id: Number(p.id), after: p.after, at: p.at, kind: 'push' })).join('\n');

// protects: [2157-1102bc] a loop counted by commits, a duplicate or a failed push, or unknown history taken as none
test('[2157-1102bc] the counter: pushes after the push that brought the last counted round, at the limit, past it and with no rounds yet', () => {
  assert.deepEqual(fixPushes({ rounds: [], pushes: pushesAfter(9) }), { state: 'none', count: 0, round: 0 }, 'no counted round: no loop to count');
  assert.deepEqual(fixPushes({ rounds: [{ head: HEAD, codex: { ran: true, gate: 'PASS' } }], pushes: pushesAfter(9) }).state, 'none', "a round no gating review counted is no round");
  const at = fixPushes({ rounds: [round()], pushes: pushesAfter(3) });
  const past = fixPushes({ rounds: [round()], pushes: pushesAfter(4) });
  assert.deepEqual([at, loopPast(at, 3), past.count, loopPast(past, 3)], [{ state: 'known', count: 3, round: 1 }, false, 4, true]);
  assert.equal(loopLine(4), '⛔ loop: 4 pushes after the last round');
  const later = [round(sha(3)), round(sha(4))];
  assert.equal(fixPushes({ rounds: [round(), ...later], pushes: pushesAfter(4) }).count, 1, 'counted from the last counted round');
});

// protects: [2157-1102bc] a force push back to the reviewed head after the round resetting the count (C1 of PR #2323)
test('[2157-1102bc] a push back to the reviewed head after the round counts: the anchor is the last push of that head by the round\'s recordedAt', () => {
  const back = [...pushesAfter(3), push(9, HEAD, 20)];
  const recorded = { ...round(), recordedAt: '2026-12-10T10:00:30.000Z' };
  assert.equal(fixPushes({ rounds: [recorded], pushes: back }).count, 4);
  assert.equal(fixPushes({ rounds: [round()], pushes: back }).count, 4, 'no recordedAt: the first push of the head');
  const twice = [push(1, sha(1), 0), push(2, HEAD, 1), push(3, sha(3), 2), push(4, HEAD, 3), push(5, sha(5), 9)];
  assert.equal(fixPushes({ rounds: [{ ...round(), recordedAt: '2026-12-10T10:05:00.000Z' }], pushes: twice }).count, 1, 'the head pushed again before the round was recorded is its anchor');
});

// protects: [2157-1102bc] one push of four commits counted as four, or four pushes as one
test('[2157-1102bc] one push carrying four commits is one; four pushes of one commit each are four; a duplicate record or a failed push adds none', () => {
  const one = fixPushes({ rounds: [round()], pushes: [push(1, HEAD, 0), push(2, sha(5), 1)] });
  const four = fixPushes({ rounds: [round()], pushes: pushesAfter(4) });
  assert.deepEqual([one.count, four.count], [1, 4]);
  const doubled = [...pushesAfter(3), ...pushesAfter(3)].reverse();
  assert.equal(fixPushes({ rounds: [round()], pushes: doubled }).count, 3, 'a record read twice (a page overlap) is one push');
  assert.equal(fixPushes({ rounds: [round()], pushes: [...pushesAfter(3), push(90, sha(90), 30, { ok: false })] }).count, 3, 'a failed push is none');
  assert.deepEqual(pushRecords([{ id: 7, after: sha(7), at: '2026-12-10T10:00:00Z', kind: 'push' }, { id: 8, after: sha(8), at: '2026-12-10T10:01:00Z', kind: 'pr_merge' }, { id: 9, after: '0'.repeat(40), at: '2026-12-10T10:02:00Z', kind: 'branch_deletion' }]), [{ id: '7', after: sha(7), at: '2026-12-10T10:00:00.000Z' }], 'only pushes, force pushes and the branch creation are push records');
});

// protects: [2157-1102bc] history the forge cannot give read as zero pushes, or as a reason to stop the car
test('[2157-1102bc] unavailable history is unknown, never zero and never a stop', () => {
  const none = fixPushes({ rounds: [round()], pushes: null });
  const gap = fixPushes({ rounds: [round()], pushes: pushesAfter(9).slice(1) });
  assert.deepEqual([none.state, none.count, gap.state, gap.count], ['unknown', null, 'unknown', null]);
  assert.match(gap.why, /no push record brought round 1's head aaaaaaa/);
  assert.equal(loopPast(none, 1) || loopPast(gap, 1), false);
  assert.equal(branchPushes({ repo: REPO, branch: BRANCH, gh: () => { throw new Error('HTTP 502'); } }), null, 'a forge that cannot answer');
  const asked = [];
  const read = branchPushes({ repo: REPO, branch: BRANCH, gh: (args) => (asked.push(args), activity(pushesAfter(2))) });
  assert.equal(read.length, 3);
  assert.match(asked[0][2], /^repos\/[^/]+\/[^/]+\/activity\?ref=refs%2Fheads%2Ffeat%2F2157-loop&per_page=100$/);
});

// protects: [2157-1102bc] a car past the limit with no ⛔ loop on its beat line, or one at the limit with it
test('[2157-1102bc] the heartbeat: the car past RT_CAR_FIX_PUSHES_MAX reads ⛔ loop, the one at it does not', async () => {
  const branches = { 2157: 'feat/2157-loop', 2158: 'feat/2158-other' };
  const counts = { 'feat/2157-loop': 3, 'feat/2158-other': 4 };
  const gh = (args) => (args[0] === 'api' ? restCarsSaid([2157, 2158]) : JSON.stringify(Object.entries(branches).map(([car, headRefName]) => ({ number: Number(car) + 90000, headRefName }))));
  const loops = (cars) => carLoops(cars, { gh, repo: REPO, rounds: () => [round()], pushes: (branch) => pushesAfter(counts[branch]), max: 3 });
  assert.deepEqual(loops([2157, 2158]), { 2158: 4 });
  const dir = tmp('beat');
  const s = await beat(TRAIN, { named: { 1: 2157, 2: 2158 }, gh, readStatusImpl: () => ({ status: 'In Progress' }), primeImpl: () => {}, statusImpl: async () => {}, dir, now: new Date('2026-12-10T11:00:00Z'), leasesImpl: async () => [], fresh: null, loops });
  assert.equal(s.line, '0 of 2 done; in progress: #2157 (lane 1), #2158 (lane 2) ⛔ loop: 4 pushes after the last round');
  assert.deepEqual(carLoops([2157], { gh: () => { throw new Error('HTTP 502'); }, repo: REPO, max: 3 }), {}, 'a forge that cannot answer fails no beat');
});

// protects: [2157-b6e657] the cap missing from the system's defaults, or a value outside 1 to 20 taken
test('[2157-b6e657] RT_CAR_FIX_PUSHES_MAX reads 3 from settings.defaults.conf and refuses 0 and 21', () => {
  const found = loadSettings({ env: {} }).resolve('carFixPushesMax');
  assert.deepEqual([found.value, found.level, path.basename(found.file)], ['3', 'system', 'settings.defaults.conf']);
  for (const v of ['0', '21']) assert.throws(() => loadSettings({ env: { RT_CAR_FIX_PUSHES_MAX: v } }).get('carFixPushesMax'), /is not a whole number from 1 to 20/, v);
  assert.equal(loadSettings({ env: { RT_CAR_FIX_PUSHES_MAX: '20' } }).get('carFixPushesMax'), '20');
  const page = fs.readFileSync(path.join(productRoot(), 'docs/designs/rational-trains-settings.md'), 'utf8');
  assert.match(page, /^\| `RT_CAR_FIX_PUSHES_MAX` \| env, project, system \| `3` \(system\) \|/m);
});

// protects: [2157-6fed0d] a reviewer added beside the ladder with a round or a gate of its own
test('[2157-6fed0d] reviews.md says no gate runs beside the ladder and the loop is counted; the conductor runs no loop of its own', () => {
  const rules = fs.readFileSync(path.join(productRoot(), `${systemPrefix()}instructions/reviews.md`), 'utf8').replace(/\s+/g, ' ');
  assert.match(rules, /\*\*No gate beside the ladder\*\* \(#2157\): a reviewer that the owner, a product's brief or a session adds is a round-1 reviewer\. It goes into `RT_CAR_REVIEWERS` or the car's `\*\*Reviewers:\*\*` line/);
  assert.match(rules, /\*\*A car's fix loop is counted and stopped\*\* \(#2157\): `RT_CAR_FIX_PUSHES_MAX` \(3\)/);
  const inventory = fs.readFileSync(path.join(productRoot(), `${systemPrefix()}instructions/INVENTORY.md`), 'utf8');
  for (const rule of ['No gate beside the ladder', "A car's fix loop is counted and stopped"]) assert.ok(inventory.includes(`| **${rule}** | instructions/reviews.md |`), rule);
  const start = fs.readFileSync(path.join(productRoot(), `${systemPrefix()}prompts/conductor/start.txt`), 'utf8');
  assert.match(start, /you never run a review loop of your own beside the ladder of the queue/);
});

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const STAND_IN = `import fs from 'node:fs';
const [, answer] = process.argv.slice(2);
fs.readFileSync(0, 'utf8');
fs.appendFileSync(process.env.RT_STANDIN_MARK, 'turn\\n');
fs.writeFileSync(answer, '\`\`\`json\\n' + JSON.stringify({ status: 'blocked', block: 'the stand-in stops', fixed: [], refused: [] }) + '\\n\`\`\`\\n');
`;

/** A car's worktree on its branch and a primary checkout, the forge and the reviews stood in; `open` is the branch's open PR, `closed` its newest of any state. */
function driver({ pushes, open = PR, closed = open, store = [] }) {
  const dir = tmp('lane');
  const [repo, worktree] = ['primary', 'rt-wt-2157'].map((d) => path.join(dir, d));
  for (const [d, b] of [[repo, 'main'], [worktree, BRANCH]]) {
    execFileSync('git', ['init', '-q', '-b', b, d]);
    for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(d, 'config', k, v);
    fs.writeFileSync(path.join(d, 'README.md'), 'x\n');
    git(d, 'add', '-A');
    git(d, 'commit', '-q', '-m', 'start');
  }
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  const mark = path.join(dir, 'turns');
  const calls = { handBacks: [], stops: [] };
  const gh = (args) => {
    if (args[0] === 'api') {
      if (pushes == null) throw new Error('HTTP 502');
      return activity(pushesAfter(pushes));
    }
    const state = args[args.indexOf('--state') + 1];
    const n = state === 'open' ? open : closed;
    return JSON.stringify(n ? [{ number: n }] : []);
  };
  const steps = {
    worktree: () => {},
    install: () => {},
    author: () => {},
    rounds: (pr) => (pr === (open ?? closed) ? [round()] : []),
    gh,
    handBack: (args) => (calls.handBacks.push(args), 'car-result: handed back'),
    stop: (o) => (calls.stops.push(o), loopStep({ ...o, read: async () => store, add: async ({ title }) => (store.push({ stepId: `${TRAIN}:m${store.length + 1}`, status: 'open', title }), { ok: true, lines: [`== ${TRAIN}:m${store.length} added, open: ${title}`] }) })),
  };
  const run = async () => {
    const printed = [];
    const argv = ['--car', String(CAR), '--train', String(TRAIN), '--base', 'origin/train/0.8.4', '--executor', 'command', '--command', path.join(dir, 'stand-in.mjs'), '--worktree', worktree, '--branch', BRANCH, '--execution', 'command:test-2157', '--verifier-model', 'claude-opus-5-5'];
    const env = { ...process.env, RT_STANDIN_MARK: mark };
    const code = await main(argv, { env, repo, steps, issue: () => ({ title: 'The loop', body: '**Developer effort:** high\n\nThe car.', text: 'fenced', labels: ['rational-trains'] }), out: (s) => printed.push(s), write: async () => ({ ok: true }), rates: {} });
    return { code, result: JSON.parse(printed.join('')) };
  };
  const turns = () => (fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean).length : 0);
  return { run, calls, turns, head: () => git(worktree, 'rev-parse', 'HEAD'), store };
}

// protects: [2157-1102bc] a lane driver that runs another turn or pushes past the cap, or forgets the hold on a resume
test('[2157-1102bc] the lane driver: past the cap, the resumed car is handed back blocked before any turn, again on every resume; at the cap it goes on', async () => {
  const past = driver({ pushes: 4 });
  const before = past.head();
  for (const time of [1, 2]) {
    const { code, result } = await past.run();
    assert.equal(code, 2, `resume ${time}`);
    assert.deepEqual([result.status, result.pr, result.turns, result.loop], ['blocked', PR, [], loopLine(4)], `resume ${time}`);
    assert.match(result.block, /^⛔ loop: 4 pushes after the last round \(RT_CAR_FIX_PUSHES_MAX 3\)/);
  }
  assert.deepEqual([past.turns(), past.head(), past.calls.handBacks.length, past.calls.stops.length], [0, before, 2, 0], 'no developer turn, no commit, a blocked hand-back each time');
  assert.deepEqual(past.calls.handBacks[0].slice(0, 6), ['--car', String(CAR), '--pr', String(PR), '--status', 'blocked']);

  const at = driver({ pushes: 3 });
  const went = await at.run();
  assert.deepEqual([went.result.block, at.turns()], ['the stand-in stops', 1], 'at the cap the developer takes its turn');
  const unknown = driver({ pushes: null });
  assert.deepEqual([(await unknown.run()).result.block, unknown.turns()], ['the stand-in stops', 1], 'unknown history stops nothing');
});

const AT = '2026-12-10T11:00:00.000Z';
/** One heartbeat's snapshot write over the running train #TRAIN and its `steps`, as heartbeat-push-2195.test.mjs makes it. */
async function snapshotBeat(dir, steps, send) {
  const trains = [{ train_issue: String(TRAIN), state: 'running', state_at: '1764751200', kind: 'standard', short_name: 'Rules', version: '0.8.4' }];
  await writeSnapshot({
    dir, by: 'heartbeat', train: TRAIN, env: { RT_INBOX: 'folder:/nowhere/inbox' }, now: () => new Date(AT), warn: () => {}, beatSay: () => {}, send, tell: false,
    writerImpl: () => ({ version: '0.8.4', sha: null }), versionsImpl: () => null, closeoutImpl: () => null, inboxImpl: async () => [], telemetryImpl: () => ({}), machineImpl: async () => null,
    freshnessImpl: () => ({ store: 'bigquery', synced_at: AT, stale: false, why: null }),
    queryImpl: async (sql) => (sql === SNAPSHOT_SQL ? trains : String(sql).includes('manual_steps_latest') ? steps : []),
  });
}

// protects: [2157-1102bc] a loop stop with no PR that never reaches the owner, or is recorded and pushed again at every check
test('[2157-1102bc] a loop stop without a PR is one open manual step, found again on a resume, in Needs you and pushed once across beats', async () => {
  const store = [];
  const lane = driver({ pushes: 4, open: null, closed: PR, store });
  const first = await lane.run();
  const second = await lane.run();
  assert.deepEqual([first.result.status, first.result.pr, second.result.status, lane.calls.handBacks.length, lane.turns()], ['blocked', null, 'blocked', 0, 0]);
  assert.equal(store.length, 1, 'the resume reuses the open stop');
  assert.match(first.result.handBack, new RegExp(`^== ${TRAIN}:m1 added, open: Loop stop: car #${CAR}, ⛔ loop: 4 pushes after the last round`));
  assert.equal(second.result.handBack, `== ${TRAIN}:m1 open already: ${store[0].title}`);
  assert.match(store[0].title, /the car is stopped and the owner decides its next step$/);
  assert.equal(kindOf(store[0].title), 'decision', 'an owner step of an allowed kind, never one to ship as a machine step');

  const row = { step_id: `${TRAIN}:m1`, train_issue: String(TRAIN), status: 'open', title: store[0].title, ts: '2026-12-10T10:30:00.000Z', issue: TRAIN, ordinal: 1, kind: 'decision', blocks: null };
  const trains = [{ train_issue: String(TRAIN), state: 'running', state_at: '1764751200', kind: 'standard', short_name: 'Rules', version: '0.8.4' }];
  const status = { rows: { cars: [], reviews: [], tests: [], costs: [], steps: [row], gates: [], handbacks: [], roles: [], events: [], inputs: [], trains }, error: null };
  const snap = build({ trains }, { by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status, previous: null, question: null });
  assert.deepEqual(snap.status.waiting.map((w) => [w.kind, w.step_id]), [['manual', `${TRAIN}:m1`]], 'in Needs you');

  const dir = tmp('station');
  const sent = [];
  const send = (m) => (sent.push(m), true);
  for (let i = 0; i < 3; i++) await snapshotBeat(dir, [row], send);
  assert.equal(sent.length, 1, 'one station push across the beats');
  assert.ok(sent[0].includes(`"Loop stop: car #${CAR}, ⛔ loop: 4 pushes after the last round;`), sent[0]);
  assert.deepEqual(Object.values(JSON.parse(fs.readFileSync(path.join(dir, MEMORY_FILE), 'utf8')).told).map((w) => w.step_id), [`${TRAIN}:m1`]);
});
