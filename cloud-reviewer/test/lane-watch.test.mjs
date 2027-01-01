import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pgrepPatterns, selfMatchingWait, waitLoop } from '../../lib/self-matching.mjs';
import { flagText } from '../../train/beat-file.mjs';
import { activityOf, conductorRoot, KIND, machineIo, pushUnanswered, readProc, readPs, stateFile, watch, watchLanes, watchLines } from '../../train/lane-watch.mjs';
import { beat, heartbeatFile } from '../../train/heartbeat.mjs';
import { laneWatchBlock, updateTrainStatus } from '../../quality/train-status.mjs';
import { carsSaid, restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const MIN = 60_000;
const NOW = new Date('2026-11-22T12:00:00Z');
const ago = (min) => NOW.getTime() - min * MIN;
const INCIDENT = 'until ! pgrep -f "claude-pr.mjs --pr 1580 --effort" >/dev/null; do sleep 15; done';
const SELF_LOOP = 'until ! pgrep -f "rational-trains/ci/cloud-sweep.sh|rational-trains/ci/cloud-e2e.sh|codex-train.mjs" >/dev/null; do sleep 20; done';
const AUTH = ['Author', 'ization: Bearer'].join('');
const SECRET_LOOP = `until curl -sf -H "${AUTH} s3cr3tT0ken" -d '{"password":"it'"'"'sAbc"}' -b "sid=c00kieV4l" "http://127.0.0.1:9/ready?token=abc123" && redis-cli -a r3disPw ping && mysql -pmy5qlPw -e 'select 1' && ! pgrep -f "curl -H ${AUTH} s3cr3tT0ken"; do sleep 20; done`;
const SECRETS = ['s3cr3tT0ken', 'sAbc', 'c00kieV4l', 'abc123', 'r3disPw', 'my5qlPw', 'curl', 'redis-cli', 'mysql'];
const wrap = (cmd) => `/bin/bash -c -l source /home/x/.claude/shell-snapshots/snapshot-bash.sh && eval '${cmd.replace(/'/g, `'"'"'`)}' < /dev/null && pwd -P >| /tmp/claude-a1b2-cwd`;
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));

test('#1585 the matcher: a wait that finds its own shell, by any alternative', () => {
  for (const c of [INCIDENT, SELF_LOOP, wrap(INCIDENT), "until ! pgrep -f '[c]laude-pr|reviewer' >/dev/null; do sleep 15; done", 'until ! pgrep -f "x y" >/dev/null; do sleep 15; done', 'pkill -f foo && echo foo', 'while [ -n "$(pgrep -f foo)" ]; do sleep 5; done', 'until ! pgrep -fi "FOO"; do sleep 5; done', 'node claude-pr.mjs & until ! pgrep -f "[c]laude-pr"; do sleep 5; done', 'until ! sudo -n pgrep -u andy -f "x"; do sleep 5; done', 'pkill -9 -f "x" ; sleep 1', 'until ! bash -c "pgrep --full x"; do sleep 5; done', SECRET_LOOP]) assert.equal(selfMatchingWait(c), true, c);
  for (const c of [SELF_LOOP.replace('"rational-trains/ci/cloud-sweep.sh|rational-trains/ci/cloud-e2e.sh|codex-train.mjs"', '"[c]i/cloud-sweep.sh|[c]i/cloud-e2e.sh|[c]odex-train.mjs"'), "pgrep -f '[x] y'", 'wait 123', 'pgrep -f x', 'pkill -f foo', 'until ! kill -0 4242; do sleep 20; done', 'until ! pgrep -f "$PAT"; do sleep 5; done', 'until ! pgrep -f "open; do sleep 5; done', 'until ! pgrep foo; do sleep 5; done', 'until ! pgrep -vf foo; do sleep 5; done', 'until ! pgrep -x -f foo; do sleep 5; done', 'until ! pgrep -f "(" ; do sleep 5; done', '# pgrep -f x && x', '', null]) assert.equal(selfMatchingWait(c), false, String(c));
});

test('#1585 the matcher: -A and --ignore-ancestors leave the containing shell out', () => {
  assert.equal(selfMatchingWait('until ! pgrep -Af foo; do echo foo; sleep 15; done'), false);
  assert.equal(selfMatchingWait('until ! pgrep --ignore-ancestors --full foo; do echo foo; sleep 15; done'), false);
  assert.equal(selfMatchingWait('until ! pgrep -f foo; do echo foo; sleep 15; done'), true);
});

test('#1585 the matcher: patterns and the loop shape it shares', () => {
  assert.deepEqual(pgrepPatterns('until ! pgrep -d, -f "[c]i/x" >/dev/null 2>&1; do sleep 1; done').map(String), ['/[c]i\\/x/']);
  assert.deepEqual(pgrepPatterns('pgrep --signal=TERM --pidfile /p -f "[[:digit:]]+"').map(String), ['/[0-9]+/']);
  assert.deepEqual(pgrepPatterns('pgrep -f'), []);
  assert.equal(waitLoop(`/bin/bash -c ${INCIDENT}`), true);
  assert.equal(waitLoop('node until.mjs'), false);
});

const PREFIX = 'rational-trains-wt-';
const WT = (car) => `/home/x/solution/${PREFIX}${car}`;
const BOX = '/home/x/solution/rational-trains/.claude/worktrees/agent-a1';
const CONDUCTOR = '/home/x/conductors/1485';
const p = ([pid, ppid, min, args, cwd = null]) => ({ pid, ppid, seconds: min * 60, args, cwd });
const TREE = [
  p([1, 0, 600, '/sbin/init', '/']),
  p([100, 1, 300, '/home/x/.local/bin/claude --model m --effort medium', CONDUCTOR]),
  p([200, 100, 1, wrap('node train/heartbeat.mjs --train 1485 --post'), CONDUCTOR]),
  p([210, 100, 50, wrap('while true; do sleep 840; echo beat; done'), CONDUCTOR]),
  p([211, 210, 1, 'sleep 840', CONDUCTOR]),
  p([310, 100, 0, wrap(INCIDENT), BOX]),
  p([311, 310, 0, 'sleep 15', BOX]),
  p([320, 100, 1, wrap(`node ${WT(1572)}/train/car-result.mjs read --car 1572 --pr 1580`), BOX]),
  p([410, 100, 15, wrap('until gh pr view 1611 --json state --jq .state | grep -q MERGED; do sleep 30; done'), WT(1580)]),
  p([411, 410, 0, 'sleep 30', WT(1580)]),
  p([510, 100, 40, '/bin/bash ci/cloud-test.sh', WT(1590)]),
  p([520, 100, 15, wrap('until [ -s /home/x/out.json ]; do sleep 20; done'), WT(1590)]),
  p([610, 100, 15, wrap('until grep -q PASS /home/x/run.log; do sleep 20; done'), WT(1595)]),
  p([900, 1, 5, 'node cloud-reviewer/claude-pr.mjs --pr 1611', '/elsewhere']),
];
const LANES = { 1: 1572, 2: 1580, 3: 1585, 4: 1590, 5: 1595, 6: 1600 };
const IN_PROGRESS = Object.entries(LANES).map(([lane, car]) => ({ car, lane, status: 'In Progress', since: new Date(ago(120)).toISOString() }));
const io = (over = {}) => ({
  mtime: () => ago(60),
  prUpdated: () => ago(20),
  logsAt: (car) => (car === 1595 ? ago(2) : null),
  activity: (car) => ({ 1572: { at: ago(5), unread: [] }, 1580: { at: ago(3), unread: [] }, 1585: { at: ago(45), unread: [] }, 1590: { at: ago(50), unread: [] }, 1595: { at: ago(2), unread: [] }, 1600: { at: null, unread: ['its PR'] } })[car],
  ...over,
});

test('[1843-fa8b05] #1585 the lane watch: a self-matching loop, a wait on a missing PR and a silent lane, each flagged once with its car and route', () => {
  const sandboxes = {};
  const w = watch({ procs: TREE, root: 100, prefix: PREFIX, lanes: LANES, inProgress: IN_PROGRESS, now: NOW, io: io(), sandboxes });
  assert.deepEqual(
    w.flags.map((f) => [f.kind, f.pid, f.lane, f.car, f.minutes]),
    [
      [KIND.self, 310, '1', 1572, 0],
      [KIND.empty, 410, '2', 1580, 15],
      [KIND.silent, null, '3', 1585, 45],
    ],
  );
  assert.ok(w.flags.every((f) => f.route && f.why), 'each with its reason and route');
  const status = laneWatchBlock({ laneWatch: w });
  for (const flag of w.flags.filter((f) => [KIND.self, KIND.empty].includes(f.kind))) {
    assert.match(flag.route, /TaskStop/);
    const line = status.split('\n').find((text) => text === `- ⛔ ${flagText(flag)}`);
    assert.equal(typeof line, 'string');
    assert.match(line, /`node rational-trains\/train\/wait-for\.mjs --pid <p> --timeout 10m`/);
    assert.match(line, /`node rational-trains\/train\/wait-for\.mjs --line <text> --in <log> --timeout 10m`/);
    assert.doesNotMatch(flag.route, /kill -0|wait <pid>|\buntil\b|\bwhile\b|\bsleep\b/);
  }
  assert.deepEqual(sandboxes, { [BOX]: 1572 }, 'the sandbox learned from a path its lane named');
  assert.deepEqual(w.unknown, [{ lane: '6', car: 1600, sources: ['its PR'] }], 'an unread source is unknown, never stalled');
  assert.deepEqual(w.lanes.find((l) => l.car === 1590).running, [{ what: 'a test run', minutes: 40 }, { what: 'a wait loop', minutes: 15 }]);
  assert.equal(w.lanes.find((l) => l.lane === 'conductor').processes, 3);
  assert.equal(w.processes, 11);
});

// protects: a silent driver lane whose route is a SendMessage that cannot reach it
test('[1825-2b8558] a silent lane: SendMessage only for an Agent lane, a driver lane read by its turn files and logs', () => {
  const route = (procs) => watch({ procs, root: 100, prefix: PREFIX, lanes: LANES, inProgress: IN_PROGRESS, now: NOW, io: io() }).flags.find((f) => f.kind === KIND.silent).route;
  assert.match(route(TREE), /by SendMessage where the lane is an Agent/);
  const driver = p([700, 100, 50, wrap(`node ${CONDUCTOR}/train/lane-run.mjs --lane --car 1585 -- node ${CONDUCTOR}/train/lane-exec.mjs --car 1585 --train 1784`), CONDUCTOR]);
  const driven = route([...TREE, driver]);
  assert.match(driven, /turn files and logs \(node_modules\/\.lane\/ in the car's worktree\)/);
  assert.match(driven, /no SendMessage reaches it/);
  assert.match(route([...TREE, { ...driver, args: driver.args.replaceAll('1585', '1586') }]), /by SendMessage where the lane is an Agent/, "another car's driver changes nothing");
});

test('#1585 the lane watch: a healthy lane is not flagged (a CI wait past 30 min, a growing log, a live PR, a timer)', () => {
  const quiet = watch({ procs: TREE.filter((x) => ![310, 410].includes(x.pid)), root: 100, prefix: PREFIX, lanes: LANES, inProgress: IN_PROGRESS.filter((x) => x.car !== 1585), now: NOW, io: io() });
  assert.deepEqual(quiet.flags, []);
  const live = watch({ procs: TREE, root: 100, prefix: PREFIX, lanes: LANES, now: NOW, io: io({ prUpdated: () => ago(2) }) });
  assert.deepEqual(live.flags.map((f) => f.kind), [KIND.self], 'a PR that moved: the wait is on something');
  const unknownPr = watch({ procs: TREE, root: 100, prefix: PREFIX, lanes: LANES, now: NOW, io: io({ prUpdated: () => null }) });
  assert.deepEqual(unknownPr.flags.map((f) => f.kind), [KIND.self]);
  const fresh = watch({ procs: TREE.map((x) => (x.pid === 410 ? { ...x, seconds: 9 * 60 } : x)), root: 100, prefix: PREFIX, lanes: LANES, now: NOW, io: io() });
  assert.deepEqual(fresh.flags.map((f) => f.kind), [KIND.self], 'under ten minutes, a wait is a wait');
  assert.deepEqual(watch({ procs: TREE, root: null, prefix: PREFIX, now: NOW, io: io() }).flags, []);
});

test('#1585 the lane watch: a wait on a live pid, a running process or a changed file is not empty', () => {
  const loop = (cmd) => [...TREE.filter((x) => x.pid !== 410), p([410, 100, 15, wrap(cmd), WT(1580)])];
  const kinds = (procs, o = {}) => watch({ procs, root: 100, prefix: PREFIX, lanes: LANES, now: NOW, io: io(o) }).flags.map((f) => f.kind);
  assert.deepEqual(kinds(loop('until ! kill -0 900; do sleep 20; done')), [KIND.self]);
  assert.deepEqual(kinds(loop('until ! kill -0 4242; do sleep 20; done')), [KIND.self, KIND.empty]);
  assert.deepEqual(kinds(loop('until ! pgrep -f "[c]laude-pr.mjs --pr 1611"; do sleep 20; done')), [KIND.self], 'its pattern finds the review');
  assert.deepEqual(kinds(loop('until [ -s ~/out.json ]; do sleep 20; done'), { mtime: () => ago(1) }), [KIND.self]);
  assert.deepEqual(kinds([...loop('until [ -s ~/out.json ]; do sleep 20; done'), p([412, 410, 0, 'gh pr view 1', WT(1580)])]), [KIND.self], 'something under it');
  assert.deepEqual(kinds(loop('until false; do sleep 20; done')), [KIND.self], 'it names nothing: not judged');
  assert.deepEqual(kinds(loop('until gh pr view 1611 --json state | grep -q claude-pr.mjs; do sleep 30; done')), [KIND.self, KIND.empty], 'a loop that names a review is no review');
  assert.deepEqual(kinds(loop('until node /w/rational-trains/train/host.mjs pr view 1611 --json state | grep -q MERGED; do sleep 30; done')), [KIND.self, KIND.empty], "the host command's pull request is read as gh's");
});

test('#1585 no command text leaves the watch: flags, lines, the heartbeat, the status and the push', async () => {
  const dir = tmp('lane-watch-1585-');
  try {
    const procs = [...TREE.filter((x) => x.pid !== 310), p([310, 100, 27, wrap(SECRET_LOOP), WT(1572)])];
    const w = watch({ procs, root: 100, prefix: PREFIX, lanes: LANES, inProgress: IN_PROGRESS, now: NOW, io: io() });
    assert.equal(w.flags.find((f) => f.pid === 310).kind, KIND.self, 'read from the command as it runs');
    const pushed = [];
    pushUnanswered(1485, w.flags, w.flags, { dir, push: (text) => pushed.push(text) });
    const status = laneWatchBlock({ laneWatch: w });
    for (const text of [JSON.stringify(w), watchLines(w).join('\n'), status, pushed.join('\n'), fs.readFileSync(stateFile(1485, dir), 'utf8')]) for (const secret of SECRETS) assert.ok(!text.includes(secret), `${secret} is not there`);
    assert.equal(pushed.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1585 an unanswered self-matching or empty wait is pushed once as a block; a silence never', () => {
  const dir = tmp('lane-watch-push-');
  try {
    const { flags } = watch({ procs: TREE, root: 100, prefix: PREFIX, lanes: LANES, inProgress: IN_PROGRESS, now: NOW, io: io() });
    const pushed = [];
    const push = (text, train, car) => pushed.push([text, train, car]);
    assert.deepEqual(pushUnanswered(1485, flags, [], { dir, push }), [], 'the first beat says it; nothing is pushed yet');
    assert.deepEqual(pushUnanswered(1485, flags, flags, { dir, push }), [`${KIND.self}:310:1572`, `${KIND.empty}:410:1580`]);
    assert.deepEqual(pushUnanswered(1485, flags, flags, { dir, push }), [], 'once');
    assert.match(pushed[0][0], /^⛔ BLOCK #1485 lane 1 \(#1572\): a self-matching wait \(pid 310, 0 min\) is unanswered since the last beat/);
    assert.deepEqual([pushed[0][1], pushed[0][2]], [1485, 1572]);
    const failed = tmp('lane-watch-fail-');
    assert.deepEqual(pushUnanswered(1485, flags, flags, { dir: failed, push: () => false }), [], 'a failed push is tried again next beat');
    fs.rmSync(failed, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const BOARD = { gh: () => restCarsSaid([1585]), readStatusImpl: () => ({ status: 'In Progress' }), named: { 1: 1585 }, clock: () => null, load: () => null, account: () => null, systemName: () => null, leasesImpl: async () => [], closeOut: () => [], notify: () => null };
const ghSub = () => carsSaid([{ number: 1585, title: 'lane watch', state: 'OPEN' }]);
const STATUS = { gh: ghSub, ghRaw: () => '', token: 't', queryImpl: async () => [] };

test('#1585 the heartbeat keeps the flags, says one line each, renders them, and a refresh reads them from disk', async () => {
  const dir = tmp('beat-1585-');
  try {
    const { flags } = watch({ procs: TREE, root: 100, prefix: PREFIX, lanes: LANES, inProgress: IN_PROGRESS, now: NOW, io: io() });
    const laneWatch = (train, o) => ({ ...watch({ procs: TREE, root: 100, prefix: PREFIX, now: o.now, lanes: LANES, inProgress: IN_PROGRESS, io: io() }), at: NOW.toISOString() });
    const bodies = [];
    const statusImpl = async (train, o) => {
      const r = await updateTrainStatus(train, { ...STATUS, beat: o.beat, now: NOW.toISOString() });
      bodies.push(r.body);
      return r;
    };
    const pushed = [];
    const s = await beat(1485, { ...BOARD, dir, post: true, statusImpl, laneWatch, blockPush: (text) => pushed.push(text), now: () => NOW });
    assert.equal(s.watch.filter((l) => l.startsWith('⛔ ')).length, 3, 'one line per flag');
    assert.deepEqual(JSON.parse(fs.readFileSync(heartbeatFile(1485, dir), 'utf8')).laneWatch.flags, flags, 'kept before the refresh');
    assert.match(bodies[0], /\*\*Lane watch\*\* \(the beat of 2026-11-22 12:00 UTC/);
    assert.ok(bodies[0].includes(`- ⛔ ${flagText(flags[0])}`));
    assert.deepEqual(pushed, [], 'the first beat pushes nothing');
    const again = await updateTrainStatus(1485, { ...STATUS, beatDir: dir, now: NOW.toISOString() });
    assert.ok(again.body.includes(`- ⛔ ${flagText(flags[2])}`), 'an independent refresh reads the beat from disk');
    await beat(1485, { ...BOARD, dir, laneWatch, blockPush: (text) => pushed.push(text), now: () => NOW });
    assert.equal(pushed.length, 2, 'unanswered at the next beat: pushed');
    const plain = await beat(1485, { ...BOARD, dir: tmp('beat-1585-none-'), now: () => NOW });
    assert.deepEqual(plain.watch, [], 'no watch given, none run');
    assert.equal(laneWatchBlock({ laneWatch: { flags: [] } }), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1585 the readers: a stand-in /proc, ps, the conductor above, and a lane\'s activity', () => {
  const dir = tmp('proc-1585-');
  try {
    fs.writeFileSync(path.join(dir, 'uptime'), '1000.00 900.00\n');
    const add = ([pid, ppid, startTicks, argv, cwd]) => {
      fs.mkdirSync(path.join(dir, String(pid)));
      fs.writeFileSync(path.join(dir, String(pid), 'stat'), `${pid} (a b) S ${ppid} ${Array.from({ length: 17 }, () => '0').join(' ')} ${startTicks} 0 0\n`);
      fs.writeFileSync(path.join(dir, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
      if (cwd) fs.symlinkSync(cwd, path.join(dir, String(pid), 'cwd'));
    };
    add([100, 1, 10_000, ['/home/x/.local/bin/claude', '--model', 'm'], CONDUCTOR]);
    add([300, 100, 70_000, ['/bin/bash', '-c', INCIDENT], null]);
    fs.mkdirSync(path.join(dir, '400'));
    fs.mkdirSync(path.join(dir, 'self'));
    const procs = readProc(dir);
    assert.deepEqual(procs, [{ pid: 100, ppid: 1, seconds: 900, args: '/home/x/.local/bin/claude --model m', cwd: CONDUCTOR, cpu: 0 }, { pid: 300, ppid: 100, seconds: 300, args: `/bin/bash -c ${INCIDENT}`, cwd: null, cpu: 0 }]);
    assert.equal(conductorRoot(procs, 300), 100);
    assert.equal(conductorRoot(procs, 999), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const ps = readPs(() => ({ status: 0, stdout: '  100     1   10:00 claude --x\n  300   100   05:00 /bin/bash -c x\n' }), () => [{ pid: 300, cwd: BOX }]);
  assert.deepEqual(ps.map((x) => [x.pid, x.ppid, x.seconds, x.cwd]), [[100, 1, 600, null], [300, 100, 300, BOX]]);
  assert.equal(readPs(() => ({ status: 0, stdout: '  1 0 01:00 init\n' }), () => null)[0].cwd, null);
  assert.throws(() => readPs(() => ({ status: 1, stdout: '' })), /ps exited 1/);
});

test("#1585 a lane's activity: its commit, edits, PR and test runs; what is not read is said", () => {
  const dir = tmp('activity-1585-');
  try {
    const wt = path.join(dir, `${PREFIX}1585`);
    fs.mkdirSync(wt);
    const git = (...args) => spawnSync('git', ['-C', wt, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'feat/1585-x');
    fs.writeFileSync(path.join(wt, 'a.txt'), 'a');
    git('add', 'a.txt');
    spawnSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'a'], { env: { ...process.env, GIT_COMMITTER_DATE: '2026-11-22T10:00:00Z', GIT_AUTHOR_DATE: '2026-11-22T10:00:00Z' } });
    const tests = path.join(dir, 'tests');
    fs.mkdirSync(tests);
    const asked = [];
    const UPDATED = { updatedAt: '2026-11-22T11:00:00Z' };
    const gh = (args) => (asked.push(args.slice(0, 4).join(' ')), JSON.stringify(args[1] === 'view' ? UPDATED : [{ ...UPDATED, isCrossRepository: false }]));
    assert.deepEqual(activityOf(wt, { gh, run: spawnSync, tests: () => tests }), { at: Date.parse('2026-11-22T11:00:00Z'), unread: [] });
    assert.deepEqual(asked, ['pr list --head feat/1585-x']);
    fs.writeFileSync(path.join(tests, 'feat-1585-x.json'), '{}');
    fs.utimesSync(path.join(tests, 'feat-1585-x.json'), new Date('2026-11-22T11:30:00Z'), new Date('2026-11-22T11:30:00Z'));
    assert.equal(activityOf(wt, { gh, run: spawnSync, tests: () => tests }).at, Date.parse('2026-11-22T11:30:00Z'), 'a test run row');
    const down = () => {
      throw new Error('gh: offline');
    };
    assert.deepEqual(activityOf(wt, { gh: down, run: spawnSync, tests: down }).unread, ['its PR', 'its test runs']);
    assert.deepEqual(activityOf(path.join(dir, 'gone'), { gh, run: spawnSync, tests: () => tests }), { at: null, unread: ['its worktree'] });
    assert.deepEqual(activityOf(dir, { gh, run: () => ({ status: 128, stdout: '' }), tests: () => tests }), { at: null, unread: ['its git'] });
    const m = machineIo({ prefix: PREFIX, primary: path.join(dir, 'primary'), gh, run: spawnSync });
    assert.equal(m.prUpdated(1611), Date.parse('2026-11-22T11:00:00Z'));
    assert.equal(machineIo({ prefix: PREFIX, primary: dir, gh: down }).prUpdated(1), null);
    assert.equal(m.logsAt(1585), null);
    assert.equal(m.mtime(path.join(dir, 'nothing')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1585 watchLanes keeps what it learns and never throws', () => {
  const dir = tmp('watch-lanes-1585-');
  try {
    const w = watchLanes(1485, { lanes: LANES, inProgress: IN_PROGRESS, now: NOW, dir, root: 100, read: () => TREE, io: io(), prefix: PREFIX });
    assert.equal(w.flags.length >= 2, true);
    assert.equal(JSON.parse(fs.readFileSync(stateFile(1485, dir), 'utf8')).sandboxes[BOX], 1572);
    assert.deepEqual(watchLanes(1485, { now: NOW, dir, root: null, read: () => [p([5, 1, 1, 'node x', '/'])], io: io() }).error, 'no Claude Code process above this one: run it from the conductor session, or give --root <pid>');
    const broke = watchLanes(1485, { now: NOW, dir, read: () => {
      throw new Error('no /proc');
    } });
    assert.deepEqual([broke.error, watchLines(broke)], ['no /proc', ['not read (no /proc)']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const LOADED = 900;
/** A process of 15 minutes, `cores` busy. */
const burning = ([pid, ppid, cores, args, cwd]) => ({ pid, ppid, seconds: LOADED, args, cwd, cpu: cores * LOADED });
const loaded = (procs, more = {}) => watch({ procs: [p([100, 1, 300, 'claude', CONDUCTOR]), ...procs], root: 100, prefix: PREFIX, lanes: { 1: 1727, 2: 1590, 3: 1595 }, budget: 2, now: NOW, io: io(), ...more }).flags;
const groupFor = (car, pid) => ({ car, pid, minutes: 15, ceilingMinutes: 45, overdue: false });

// protects: [2340-874ce6] a load whose route names no way to stop it, or another car's group; a driver's lane left out (unit)
test('[2340-874ce6] a load names its registered group, else the lane; a driver started from the conductor\'s folder is its car\'s by its group', () => {
  const lane = [burning([300, 100, 0, 'node train/lane-run.mjs', WT(1727)]), burning([301, 300, 0.1, 'sh load.sh', WT(1727)]), burning([302, 301, 4, 'node burn.mjs', WT(1727)])];
  const [flag, ...rest] = loaded(lane, { groups: [groupFor(1727, 301)] });
  assert.deepEqual([rest, flag.kind, flag.pid, flag.car, flag.lane, flag.minutes], [[], KIND.load, 302, 1727, '1', 15]);
  assert.match(flag.route, /node train\/lane-stop\.mjs --car 1727 --pid 301 --reason stuck$/);
  assert.match(flag.why, /average 4\.1 cores, over a core more than the lane's budget of 2;/);
  assert.doesNotMatch(loaded(lane, { groups: [groupFor(1590, 301)] })[0].route, /lane-stop/, "another car's group is never offered");

  const driver = [burning([500, 100, 0, 'node train/lane-run.mjs --lane', CONDUCTOR]), burning([501, 500, 0, 'node train/lane-exec.mjs', CONDUCTOR]), burning([502, 501, 5, 'codex', WT(1595)])];
  assert.deepEqual(loaded(driver, { groups: [groupFor(1595, 501)] }).map((f) => [f.kind, f.pid, f.car]), [[KIND.load, 502, 1595]]);
  assert.deepEqual(loaded(driver), [], "the conductor's own processes are no lane's");
});

// protects: [2340-874ce6] a lane stopped at night for a load within its budget (unit)
test('[2340-874ce6] three lanes on 8 cores have 2 each: 3 cores together pass, a tick more does not, and a CPU time that is no number counts for nothing', () => {
  const three = (last) => loaded([1, 1, last].map((cores, i) => burning([300 + i, 100, cores, 'node x', WT(1727)])));
  assert.deepEqual(three(1), []);
  assert.equal(three(1.1).length, 1);
  assert.deepEqual(loaded([{ ...burning([300, 100, 9, 'node x', WT(1727)]), cpu: NaN }]), []);
  assert.deepEqual(loaded([burning([300, 100, 2.5, 'node x', WT(1727)]), burning([301, 100, 2.5, 'node x', WT(1590)])]), [], "two cars' loads are not one");
});

// protects: [2340-874ce6] equal processes whose heaviest changes at every beat never pushed, or pushed at every beat (integration)
test('[2340-874ce6] a load is pushed once while it lasts, whichever process is the heaviest, and again once it came back', () => {
  const dir = tmp('load-push-2340-');
  try {
    const said = [];
    const beat = (flags, before) => pushUnanswered(2329, flags, before, { dir, push: (text) => (said.push(text), true) });
    const of = (pid) => loaded([300, 301].map((n) => burning([n, 100, n === pid ? 2.1 : 2, 'node x', WT(1727)])));
    assert.deepEqual([of(300)[0].pid, of(301)[0].pid], [300, 301]);
    beat(of(300), []);
    assert.equal(said.length, 0);
    beat(of(301), of(300));
    beat(of(300), of(301));
    assert.equal(said.length, 1);
    assert.match(said[0], /^⛔ BLOCK #2329 lane 1 \(#1727\): a load past the lane's budget \(pid 301, 15 min\)/);
    beat([], of(300));
    beat(of(300), []);
    assert.equal(said.length, 1);
    beat(of(300), of(300));
    assert.equal(said.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [2340-874ce6] a macOS or a long CPU time misread, or a command cut where ps gave no time (unit)
test("[2340-874ce6] ps's cumulative time in each of its forms, the command left whole", () => {
  const read = (time) => readPs(() => ({ status: 0, stdout: `  300   100   05:00 ${time}node x 1:02 y\n` }), () => null)[0];
  for (const [time, cpu] of [['0:12.34 ', 12.34], ['75:04.5 ', 4504.5], ['0:01,25 ', 1.25], ['01:02:03 ', 3723], ['1-00:00:01 ', 86_401], ['', null]]) assert.deepEqual([read(time).cpu, read(time).args], [cpu, 'node x 1:02 y'], time);
  assert.deepEqual(readPs(() => ({ status: 0, stdout: '  300   100   05:00 0:00.00\n' }), () => null)[0].args, '');
});
