import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { releaseCar, PR_HEAD_FIELDS } from '../../train/release-queue.mjs';
import { FIELDS, readAll, signal, trainOf, UNREADABLE } from '../../train/signal.mjs';
import { config, filesOf, pause, tick } from '../../train/dispatch.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { copySystem, oneSide } from '../../ci/test/fixtures/product.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';

const ROOT = productRoot();
const git = (cwd) => (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (dir, f, t) => {
  fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  fs.writeFileSync(path.join(dir, f), t);
};
const inDir = async (dir, fn) => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(before);
  }
};

function trainRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q727-'));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = git(work);
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  write(work, 'VERSION', '0.5.1.0\n');
  write(work, 'apps/web/package.json', '{\n  "name": "app",\n  "version": "0.5.1"\n}\n');
  write(work, 'apps/web/src/utils/changelog.generated.json', '["0.5.1"]\n');
  write(work, 'apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify(['0.5.1']) + '\\n');\n");
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', 'train/0.5.x');
  g('push', '-q', 'origin', 'train/0.5.x');
  g('checkout', '-qb', 'fix/9-thing');
  write(work, 'src/car.js', 'export const car = 1;\n');
  write(work, 'changelog.d/9.md', '- the thing (#9)\n');
  g('add', '-A');
  g('commit', '-qm', 'car');
  g('checkout', '-q', 'train/0.5.x');
  write(work, 'src/other.js', 'export const other = 1;\n');
  g('add', '-A');
  g('commit', '-qm', 'another car');
  g('push', '-q', 'origin', 'train/0.5.x');
  g('checkout', '-q', 'fix/9-thing');
  return { dir, work, g };
}

function pushOutside({ g }) {
  const tip = g('rev-parse', 'refs/remotes/origin/train/0.5.x').trim();
  const moved = g('commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'a push outside the queue').trim();
  g('push', '-q', 'origin', `${moved}:refs/heads/train/0.5.x`);
}

function standIn(work, { lag, onLook = () => {} }) {
  const calls = [];
  let shown = git(work)('rev-parse', 'HEAD').trim();
  let pending = [];
  let merged = false;
  let looks = 0;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh` || cmd === 'node') return '';
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'fix/9-thing', headRefOid: git(work)('rev-parse', 'HEAD').trim(), title: 'fix: the thing (#9)' });
      if (args[1] === 'view' && args.includes('headRefName')) return 'fix/9-thing\n';
      if (args[1] === 'view' && args.includes('headRefOid')) {
        onLook((looks += 1));
        if (pending.length) shown = pending.shift();
        return `${shown}\n`;
      }
      if (args[1] === 'view' && args.includes('title')) return 'fix: the thing (#9)\n';
      if (args[1] === 'merge') {
        if (pending.length || args.at(-1) !== shown) throw new Error('Command failed: gh pr merge');
        merged = true;
        return '';
      }
      if (args[1] === 'view' && args.includes('state')) return merged ? 'MERGED\n' : 'OPEN\n';
      if (args[1] === 'view' && args.includes('mergeCommit')) return `${'c'.repeat(40)}\n`;
      const tracked = trackerAnswer(args);
      if (tracked !== null) return tracked;
      return '';
    }
    if (cmd === 'git' && args[0] === 'push') {
      pending = [...Array(lag).fill(shown), git(work)('rev-parse', 'HEAD').trim()];
      return '';
    }
    return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  return { sh, calls, looks: () => looks };
}

test("#727: the queue reads its target again after the wait for the head", { skip: oneSide() }, async () => {
  const run = async (move) => {
    const r = trainRepo();
    try {
      let t = 0;
      const s = standIn(r.work, { lag: 2, onLook: (n) => n === 2 && move && pushOutside(r) });
      const out = await inDir(r.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh: s.sh, readStatusImpl: () => ({ status: 'Todo' }), sleep: async (ms) => void (t += ms), clock: () => t, log: () => {} })).catch((e) => e);
      return { out, merges: s.calls.filter((c) => c[0] === 'gh' && c[2] === 'merge').length, looks: s.looks() };
    } finally {
      fs.rmSync(r.dir, { recursive: true, force: true });
    }
  };
  const moved = await run(true);
  assert.ok(moved.out instanceof Error, 'stopped');
  assert.equal(moved.out.message, 'push and merge: origin/train/0.5.x moved during the release: run the queue again');
  assert.equal(moved.out.merged, false, 'said: nothing was merged');
  assert.equal(moved.merges, 0, 'no merge asked');
  assert.equal(moved.looks, 3, 'it moved during the wait, after the check before the push');

  const still = await run(false);
  assert.ok(!(still.out instanceof Error), String(still.out?.message));
  assert.equal(still.merges, 1, 'the same run, the target still: merged');
});

const board = (values) => Object.entries(values).map(([key, value]) => (key === 'Version' ? { text: value, field: { id: FIELDS[key], name: key } } : { name: value, field: { id: FIELDS[key], name: key } }));
const issue = (number, body, { state = 'OPEN', fields = {}, cars = [] } = {}) => ({
  number,
  title: `Autopilot train: #${number}`,
  state,
  body,
  projectItems: { nodes: [{ id: `item-${number}`, project: { number: 2 }, fieldValues: { nodes: board(fields) } }] },
  subIssues: { nodes: cars.map((c) => ({ number: c, state: 'OPEN' })) },
});
const GO = "## Before the start: Owner's go\n\n- [x] **Authority** as below.\n- [x] **Lanes: 2.**";
const B707 = ['**Short name:** Train Ops', '**Version:** 0.5.2. The train branch is `train/0.5.2`.', '**State:** running', '', GO].join('\n');
const B708 = ['**Kind:** cart (🛒)', '**Short name:** Cart', '**Version:** 0.5.3', '**State:** ready', '', GO].join('\n');
const T504 = issue(504, '**Short name:** Watchlist\n**Version:** 0.5.1', { state: 'CLOSED', fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.1' } });
const readers = { comments: () => ['A car landed.'], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }) };

test('#727: a closed train whose board Train state is unset is still read', () => {
  const asked = [];
  const open = [issue(708, B708, { fields: { Version: '0.5.3' }, cars: [458] })];
  const closed = [issue(707, B707, { state: 'CLOSED', fields: { Status: 'Done', Version: '0.5.2' } }), issue(492, 'An issue template, with no State line.', { state: 'CLOSED' })];
  // #2216: over REST; the title's vehicles keep their board items, read from the board apart.
  const rest = restTrains({ board: [T504], items: [T504, ...open, ...closed], open, closed, asked });
  const searched = [];
  const gh = (args) => {
    const q = /search\(query: ("(?:[^"\\]|\\.)*")/.exec(String(args.find((a) => String(a).startsWith('query=')) ?? ''))?.[1];
    if (q) searched.push(JSON.parse(q));
    return rest(args) ?? assert.fail(`unexpected gh ${args.join(' ')}`);
  };
  const { trains } = readAll({ gh });
  assert.deepEqual(trains.map((t) => [t.number, t.state, t.open]).sort((a, b) => a[0] - b[0]), [[504, 'closed', false], [707, 'running', false], [708, 'ready', true]]);
  assert.match(String(searched.find((q) => /is:closed/.test(q))), /^repo:\S+ is:issue is:closed in:title "Autopilot" sort:updated-desc$/, 'the closed search newest first');

  const r = signal({ trains, ...readers });
  assert.equal(r.outcome, 'red', 'released and closed, no retrospective yet: still running');
  assert.match(r.line, /^#708 🔴 red: 1\. #707 \(Train Ops 0\.5\.2\) is running \(released, but no comment opens with `## Retrospective` yet/);
});

test('#727: a State word outside the five is unreadable, never the board value', () => {
  const t707 = (word, fields) => trainOf(issue(707, B707.replace('**State:** running', `**State:** ${word}`), { fields: { Status: 'Done', Version: '0.5.2', ...fields } }));
  const paused = t707('paused (Owner, 2026-10-10)', { 'Train state': 'arrived' });
  assert.deepEqual([paused.state, paused.stateFrom, paused.stateWord], [UNREADABLE, null, 'paused']);
  assert.equal(t707('arrived', { 'Train state': 'running' }).state, 'arrived', 'a known word is the line, as before');
  assert.equal(trainOf(issue(616, '**Short name:** New Release Process', { fields: { 'Train state': 'closed' } })).state, 'closed', 'no State line: the board, as before');

  const red = signal({ trains: [trainOf(T504), paused, trainOf(issue(708, B708, { fields: { 'Train state': 'ready', Version: '0.5.3' } }))], ...readers });
  assert.equal(red.outcome, 'red');
  assert.match(red.line, /^#708 🔴 red: 1\. #707 \(Train Ops 0\.5\.2\)'s \*\*State:\*\* line says "paused", no train state: it may be running \(fix its line, or `--set-state 707 <state>`\); 2\. the previous train, #707 \(Train Ops 0\.5\.2\), has not arrived: it is unreadable/);
  assert.ok(red.notes.some((n) => /^#707 .*\*\*State:\*\* "paused" is no train state/.test(n)));

  const typo = trainOf(issue(708, B708.replace('**State:** ready', '**State:** redy'), { fields: { 'Train state': 'ready', Version: '0.5.3' } }));
  const notChosen = signal({ trains: [trainOf(T504), t707('arrived', { 'Train state': 'arrived' }), typo], ...readers });
  assert.equal(notChosen.outcome, 'idle', 'a typo is never chosen, whatever the board says');
  assert.ok(notChosen.notes.some((n) => /^#708 .*\*\*State:\*\* "redy" is no train state/.test(n)));

  const rest = restTrains({ open: [{ ...issue(709, B708.replace('**State:** ready', '**State:** paused')), projectItems: { nodes: [] } }] });
  const gh = (args) => rest(args) ?? assert.fail(`unexpected gh ${args.join(' ')}`);
  assert.deepEqual(readAll({ gh }).trains.map((t) => [t.number, t.state]), [[709, UNREADABLE]]);
});

test('#727: the train scripts run from a path with a space, and through a symlink', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry check 727 '));
  try {
    copySystem(path.join(dir, 'rational-trains'));
    const doctrine = path.join(ROOT, 'apps/web/src/test/doctrine');
    if (fs.existsSync(doctrine)) fs.cpSync(doctrine, path.join(dir, 'apps/web/src/test/doctrine'), { recursive: true });
    const scripts = ['signal', 'release-queue', 'train-release', 'preview-verify', 'heartbeat', 'watchdog'];
    for (const name of scripts) {
      const r = spawnSync(process.execPath, [path.join(dir, 'rational-trains/train', `${name}.mjs`), '--no-such-option'], { encoding: 'utf8', timeout: 30_000 });
      assert.notEqual(r.status, 0, `${name}.mjs from "${dir}" ran nothing (exit ${r.status}, ${JSON.stringify(r.stderr.slice(0, 200))})`);
      assert.match(r.stderr, /Unknown option '--no-such-option'/, name);
    }
    write(dir, 'supabase/migrations/20261001000000_first.sql', '-- one\n');
    write(dir, 'supabase/migrations/20261002000000_second.sql', '-- two\n');
    write(dir, 'supabase/supabase-token.env', 'token-1127\n');
    const DEV = 'devdevdevdevdevdev11';
    const PROD = 'prodprodprodprodpr11';
    const stub = path.join(dir, 'stub fetch.mjs');
    fs.writeFileSync(stub, [
      `const ledgers = { ${DEV}: ['20261001000000', '20261002000000'], ${PROD}: ['20261001000000'] };`,
      'globalThis.fetch = async (url, init) => {',
      "  if (init?.headers?.Authorization !== 'Bearer token-1127') return { ok: false, status: 401, json: async () => ({}) };",
      '  const versions = ledgers[String(url).match(/\\/projects\\/([^/]+)\\//)?.[1]];',
      '  return versions ? { ok: true, status: 200, json: async () => versions.map((version) => ({ version })) } : { ok: false, status: 404, json: async () => ({}) };',
      '};',
    ].join('\n'));
    const ledger = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, path.join(dir, 'rational-trains/quality/migration-ledger.mjs'), '--json'], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, RT_SUPABASE_DEV: DEV, RT_SUPABASE_PROD: PROD },
    });
    const answer = JSON.parse(ledger.stdout.trim().split('\n').at(-1) || 'null');
    assert.deepEqual(answer, { ok: false, envs: { dev: { missing: [] }, prod: { missing: ['20261002000000_second'] } } }, `migration-ledger.mjs from "${dir}" did not read its ledgers (exit ${ledger.status}, ${JSON.stringify(ledger.stderr.slice(0, 200))})`);
    fs.symlinkSync(ROOT, path.join(dir, 'linked repo'));
    const linked = spawnSync(process.execPath, [path.join(dir, 'linked repo', `${systemPrefix()}train/signal.mjs`), '--no-such-option'], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(linked.status, 64, 'through a symlink: the usage error, exit 64');
    assert.match(linked.stderr, /^usage: signal\.mjs/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const NOW = new Date('2026-10-09T18:24:00Z');
const GREEN = "#708 🟢 green: Cart 0.5.3 may start (Owner's go and all six conditions hold)\n";

function dispatcher({ duringSignal = () => {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch727-'));
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_START_CHECK_MS: '0' });
  const calls = [];
  const sessions = new Set();
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
    if (cmd === 'SIGNAL' && args[0] === '--set-state') return r(0, `== #${args[1]}: ready -> ${args[2]}\n`);
    if (cmd === 'SIGNAL') {
      duringSignal(c);
      return r(0, GREEN);
    }
    if (cmd === 'GH' && args[1] === 'view') return r(0, issueSaid('**Short name:** Cart\n**State:** ready\n'));
    if (cmd === 'GH' && args[1] === 'comment') return r(0, COMMENTED);
    if (cmd === 'TMUX' && args[2] === 'has-session') return r(sessions.has(args[4].replace(/^=/, '')) ? 0 : 1, '', 'no server running');
    if (cmd === 'TMUX' && args[2] === 'new-session') return sessions.add(args[args.indexOf('-s') + 1]), r(0);
    if (cmd === 'TMUX' && args[2] === 'list-sessions') return r(1, '', `no server running on /tmp/tmux-1000/${OLD_MACHINE_NAMES.socket}\n`);
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  const line = tick({ c, run, notify: () => true, sleep: () => {}, now: NOW });
  const out = { line, calls, lock: fs.existsSync(filesOf(c).lock) };
  fs.rmSync(home, { recursive: true, force: true });
  return out;
}

test('#727: a pause set while the signal runs stops that tick from starting', () => {
  const paused = dispatcher({ duringSignal: (c) => pause(c, 'Owner, mid-tick', { now: NOW }) });
  assert.match(paused.line, /^2026-10-09T18:24:00Z \| #708 \| 🟢 \| green: Cart 0\.5\.3 may start .* \| not started: paused during this tick \(since 2026-10-09T18:24:00\.000Z, Owner, mid-tick\); nothing started$/);
  assert.ok(!paused.calls.some((c) => c.includes('--set-state')), 'no state moved');
  assert.ok(!paused.calls.some((c) => c.includes(' new-session ')), 'no conductor');
  assert.equal(paused.lock, false, 'no lock taken');

  const free = dispatcher();
  assert.match(free.line, /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; plan not checked \(unexpected call: git [^;|]*\)$/, 'no pause: the same tick starts');
});
