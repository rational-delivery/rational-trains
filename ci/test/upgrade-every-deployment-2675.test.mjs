import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { markObsolete } from '../../lib/deployment-obsolete.mjs';
import { OWN_STATE, stateDir, upgradeLock } from '../../lib/files.mjs';
import { probe } from '../../lib/lock.mjs';
import { jobEnv } from '../../lib/platform.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { PLATFORMS } from '../../train/node-release.mjs';
import { hubOf, looksOf } from '../../train/ops/hub.mjs';
import { resumer } from '../../train/ops/hub-upgrade.mjs';
import { check } from '../../train/release-fetch.mjs';
import { startOf } from '../../train/status/mcp-sessions.mjs';
import { openRepair, workspaceAt } from '../../train/update-repair.mjs';
import { keepRun, keptRun } from '../../train/update-trial.mjs';
import { planOf } from '../../train/upgrade.mjs';
import { readUpgrade, SESSION_MARK, setSession } from '../../train/upgrade-record.mjs';
import { DISPOSABLE } from '../../train/uninstall.mjs';
import { stubbedPath } from './fixtures/stubs.mjs';

const ROOT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-2675-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const [N, N1] = ['9.0.0', '9.1.0'];
const RELEASES = 'github.com/rational-delivery/rational-trains/releases';
const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const read = (file) => fs.readFileSync(file, 'utf8');
/** Every file under each root with its content, links by their target. */
const tree = (...roots) =>
  roots.flatMap((root) => fs.readdirSync(root, { recursive: true }).sort().map((rel) => {
    const [file, s] = [path.join(root, rel), fs.lstatSync(path.join(root, rel))];
    return `${file} ${s.isSymbolicLink() ? fs.readlinkSync(file) : s.isFile() ? sha256(fs.readFileSync(file)) : 'folder'}`;
  }));

/**
 * One stand-in for the updater, the journal's steps and the catch-up. It notes its call with the release its deployment's copy
 * is at, then does what plan.json says for that deployment and tool: `hold` says its lines and waits for a file, `takes` a repair
 * in that trial's record for the update's own (#2678).
 */
const STAND_IN = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const at = process.env.HOME + '/stand-in/';
const [tool, args] = [path.basename(process.argv[1]), process.argv.slice(2)];
const root = args[args.findIndex((a) => a === '--root' || a === '--repo') + 1];
const place = fs.existsSync(root) ? root : process.cwd();
const id = /(?:product|dispatcher)-(\\w+)$/.exec(place)[1];
const copy = path.join(path.dirname(place), 'dispatcher-' + id, 'rational-trains/VERSION');
const what = tool === 'setup.mjs' ? 'setup.sh ' + args[0] : tool === 'update-changes.mjs' ? 'hop' : tool;
const { settings, ...plan } = JSON.parse(fs.readFileSync(at + 'plan.json', 'utf8'))[id]?.[what] ?? {};
fs.appendFileSync(at + 'calls', JSON.stringify({ id, what, args, cwd: process.cwd(), on: fs.readFileSync(copy, 'utf8').trim(), product: process.env.RT_PRODUCT_ROOT ?? null, leaked: process.env.RT_DEPLOYMENT ?? process.env.RT_VERSION ?? null }) + '\\n');
for (const line of plan.say ?? []) console.log(line);
if (plan.hold) while (!fs.existsSync(at + plan.hold)) await new Promise((r) => setTimeout(r, 20));
if (plan.moves) fs.writeFileSync(copy, plan.moves + '\\n');
if (plan.takes) {
  const kept = JSON.parse(fs.readFileSync(plan.takes, 'utf8'));
  fs.writeFileSync(plan.takes, JSON.stringify({ ...kept, head: kept.repair.head, repair: undefined }));
}
if (plan.json) console.log(JSON.stringify(plan.json, null, what === 'hop' ? 2 : 0));
process.exitCode = plan.code ?? 0;
`;
const TOOLS = ['train/update.mjs', 'train/catch-up.mjs'];

/** curl as bin/install.sh calls it: an address is a file under $SOURCE, and the newest release a redirect. */
const CURL = `#!/bin/sh
out='' format=''
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift 2 ;;
    -w) format=$2; shift 2 ;;
    --proto | --connect-timeout | --retry) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
[ -z "$format" ] || exec cat "$SOURCE/newest"
[ -z "$out" ] || exec cp "$SOURCE/\${url#*://}" "$out"
exec cat "$SOURCE/\${url#*://}"
`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' });

const ended = (state, stage, more = {}) => ({ state, stage, pr: null, why: null, command: null, ...more });
/** The updater's whole run: it moves the copy to the release. */
const updates = (more = {}) => ({ say: ['stage: trial', 'stage: checks', 'stage: activation'], moves: N1, json: ended('updated', 'activation', { pr: 7 }), ...more });
const HOP = { json: { you: [{ id: 'journal-views', argv: ['bash', 'rational-trains/quality/setup.sh', '--views'] }, { id: 'journal-tables', argv: ['bash', 'rational-trains/quality/setup.sh', '--tables'] }] } };
const QUIET_HOP = { json: { you: [{ id: 'update', argv: ['node', 'x'] }] } };

/**
 * A machine with a deployment per entry, each a primary checkout and its dispatcher's worktree, on the schedule in this order;
 * the target is installed, its tools stand-ins. `cloud`: the ones whose journal is BigQuery. No network, and no systemd.
 */
function machine(copies, { cloud = [], laid = true } = {}) {
  const [home, bin, source] = [scratch('home'), scratch('bin'), scratch('source')];
  const data = path.join(home, '.local/share/rational-trains');
  const releases = path.join(data, 'versions');
  const checkouts = {};
  for (const [id, version] of Object.entries(copies)) {
    const root = (checkouts[id] = path.join(home, `product-${id}`));
    write(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
    write(path.join(root, 'rational-trains/train/dispatch.sh'), '');
    for (const tool of ['quality/journal-install.mjs', 'train/update-changes.mjs']) write(path.join(root, 'rational-trains', tool), STAND_IN);
    write(path.join(root, 'rational-trains/quality/setup.sh'), '#!/usr/bin/env bash\nexec node "$HOME/stand-in/setup.mjs" "$@"\n');
    git(home, 'init', '-q', '-b', 'main', root);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'one');
    git(root, 'worktree', 'add', '-q', '--detach', path.join(home, `dispatcher-${id}`));
    write(path.join(root, 'rational-trains.env'), `${id === 'first' ? '' : `RT_DEPLOYMENT=${id}\n`}RT_GCP_PROJECT=${cloud.includes(id) ? 'example-project' : 'none'}\n`);
  }
  const cron = Object.keys(copies).map((id) => `4-59/20 * * * * ${home}/dispatcher-${id}/rational-trains/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher${id === 'first' ? '' : `, deployment ${id}`}\n`).join('');
  write(path.join(bin, 'crontab'), `#!/bin/sh\ncat <<'EOF'\n${cron}EOF\n`, 0o755);
  write(path.join(bin, 'curl'), CURL, 0o755);
  write(path.join(bin, 'systemd-run'), '#!/bin/sh\necho "$*" >>"$HOME/stand-in/scopes"\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n', 0o755);
  write(path.join(home, 'stand-in/setup.mjs'), STAND_IN);
  write(path.join(home, 'stand-in/calls'), '');

  /** A release as its archive holds it, whose launcher and rt.mjs are this tree's own. */
  const systemAt = (at, version) => {
    write(path.join(at, 'VERSION'), `${version}\n`);
    write(path.join(at, 'package.json'), '{"type":"module"}\n');
    for (const tool of TOOLS) write(path.join(at, tool), STAND_IN);
    write(path.join(at, 'bin/rt'), read(path.join(ROOT, 'bin/rt')), 0o755);
    write(path.join(at, 'train/rt.mjs'), `import { spawnSync } from 'node:child_process';\nprocess.exitCode = spawnSync(process.execPath, [${JSON.stringify(path.join(ROOT, 'train/rt.mjs'))}, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;\n`);
  };
  const nodeOf = (version) => `#!/bin/sh\n[ "$1" != --version ] || { echo v${version}; exit 0; }\necho "${version} $*" >>"$HOME/stand-in/starts"\nexec '${process.execPath}' "$@"\n`;
  if (laid) {
    systemAt(path.join(releases, N1, 'rational-trains'), N1);
    const archives = Object.fromEntries(PLATFORMS.map((p) => [`node-v24.2.0-${p}.tar.gz`, 'aa']));
    write(path.join(releases, N1, 'manifest.json'), `${JSON.stringify({ name: 'rational-trains', version: N1, node: { version: '24.2.0', archives } }, null, 2)}\n`);
    write(path.join(data, 'runtimes/node-24.2.0/bin/node'), nodeOf('24.2.0'), 0o755);
  }
  /** Published where the installer reads it, and the newest. */
  const publish = (version, node) => {
    const made = scratch('made');
    systemAt(path.join(made, 'rational-trains'), version);
    const put = (at, name, bytes) => (write(path.join(source, at, name), bytes), [name, sha256(bytes)]);
    const tar = (folder) => execFileSync('tar', ['-czf', '-', '-C', made, folder]);
    const archives = Object.fromEntries(PLATFORMS.map((p) => {
      write(path.join(made, `node-v${node}-${p}/bin/node`), nodeOf(node), 0o755);
      return put(`nodejs.org/dist/v${node}`, `node-v${node}-${p}.tar.gz`, tar(`node-v${node}-${p}`));
    }));
    const manifest = JSON.stringify({ name: 'rational-trains', version, node: { version: node, archives }, files: { 'rational-trains/bin/rt': sha256(read(path.join(ROOT, 'bin/rt'))) } }, null, 2);
    const at = `${RELEASES}/download/v${version}`;
    const assets = [put(at, `rational-trains-${version}-copy.tar.gz`, tar('rational-trains')), put(at, 'manifest.json', `${manifest}\n`)];
    put(at, 'SHA256SUMS', assets.map(([name, sum]) => `${sum}  ${name}\n`).join(''));
    fs.writeFileSync(path.join(source, 'newest'), `https://${RELEASES}/tag/v${version}`);
  };

  const env = { ...process.env, HOME: home, SOURCE: source, DISPATCH_CRONTAB: path.join(bin, 'crontab'), PATH: `${bin}${path.delimiter}${process.env.PATH}`, RT_DEPLOYMENT: 'callers' };
  // RT_VERSION is what the launcher is given with a release: the tree under test then runs that release's upgrade itself.
  const upgrade = [path.join(ROOT, 'train/upgrade.mjs'), '--to', `v${N1}`];
  const run = (...args) => {
    const r = spawnSync(process.execPath, [...upgrade, ...args], { env: { ...env, RT_VERSION: N1 }, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: r.stdout.trim().split('\n'), err: r.stderr.trim() };
  };
  const m = {
    home, data, env, checkouts, publish, run,
    copy: (id) => path.join(home, `dispatcher-${id}`),
    state: (id) => stateDir(home, id === 'first' ? null : id),
    plan: (plan) => write(path.join(home, 'stand-in/plan.json'), JSON.stringify(plan)),
    /** The calls since the last reading. */
    calls: () => {
      const file = path.join(home, 'stand-in/calls');
      const lines = read(file).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
      fs.writeFileSync(file, '');
      return lines;
    },
    let: (name) => write(path.join(home, 'stand-in', name), ''),
    train: (id, n) => write(path.join(m.state(id), 'dispatch-lock.json'), JSON.stringify({ train: n, startedAt: '2026-12-24T08:00:00Z' })),
    ends: (id) => fs.rmSync(path.join(m.state(id), 'dispatch-lock.json')),
    entry: (id) => readUpgrade(home).deployments[id],
    until: async (what, probed) => assert.ok(!(await pollUntil(() => (probed() ? true : null), { timeoutMs: 60_000, everyMs: 50 })).timedOut, what),
    /** A run that goes on beside the test, once the stage is on record. */
    begun: async (args, id, stage) => {
      const child = spawn(process.execPath, [...upgrade, ...args], { env: { ...env, RT_VERSION: N1 }, stdio: 'ignore' });
      await m.until(`${id} at ${stage}`, () => readUpgrade(home)?.deployments[id]?.stage === stage);
      return child;
    },
  };
  return m;
}
const did = (calls) => calls.map((c) => `${c.id} ${c.what}`);
const DONE = (id) => [`${id} update.mjs`, `${id} catch-up.mjs`];

// protects: a machine-wide upgrade that stops at the first deployment it cannot move, or ends green over one that failed (process)
test('[2675-a2bd27] --all takes three deployments past one with a train and one that fails, names each with its reason and command, and exits 1', () => {
  const m = machine({ shop: N, blog: N, idle: N });
  m.train('shop', 12);
  const merge = 'gh pr merge 7 --merge -R example/blog';
  m.plan({
    blog: { 'update.mjs': { say: ['stage: trial', 'stage: checks', 'PR #7 opened: https://example.test/example/blog/pull/7'], json: ended('failed', 'checks', { pr: 7, why: 'the cloud tests failed', command: merge }), code: 1 } },
    idle: { 'update.mjs': updates() },
  });
  const r = m.run('--all');
  assert.deepEqual([r.code, r.err], [1, '']);
  assert.deepEqual(r.out.slice(-3), [
    'shop: waiting for train #12; once it has ended a running hub goes on by itself, or run: rt upgrade --deployment shop',
    `blog: failed at checks: the cloud tests failed; its log: ${path.join(m.state('blog'), 'upgrade.log')}; run: ${merge}, then rt upgrade --deployment blog`,
    `idle: updated, on ${N1}`,
  ]);
  const calls = m.calls();
  assert.deepEqual(did(calls), ['blog update.mjs', ...DONE('idle')]);
  assert.deepEqual(calls.map((c) => c.args), [
    ...['blog', 'idle'].map((id) => ['--root', m.checkouts[id], '--to', `v${N1}`, '--unattended', '--json']),
    ['--repo', m.checkouts.idle, '--to', N1],
  ]);
  assert.deepEqual(new Set(calls.map((c) => c.leaked)), new Set([null]), "no caller's setting reaches a deployment");

  const { since, tail, ...blog } = m.entry('blog');
  assert.deepEqual(blog, {
    state: 'failed', stage: 'checks', from: N, to: N1, move: null, by: 'person', waits: null, pr: { number: 7, url: 'https://example.test/example/blog/pull/7' },
    why: 'the cloud tests failed', command: merge, note: null, log: path.join(m.state('blog'), 'upgrade.log'), trial: null, session: null,
  });
  assert.ok(Date.parse(since) && tail.includes('stage: checks\n'));
  assert.ok(read(blog.log).includes('stage: trial\n'));
  assert.deepEqual([m.entry('shop').waits, m.entry('shop').stage, m.entry('idle').state], [{ for: 'run', what: 'train #12', train: 12 }, null, 'updated']);
  const { live, process: by, endedAt } = readUpgrade(m.home);
  assert.deepEqual([live, by, Boolean(Date.parse(endedAt))], [false, null, true]);
  assert.ok([blog.log, upgradeLock(m.home), 'upgrade-run.log'].every((f) => OWN_STATE.test(path.basename(f))), '--move-state carries them');
  assert.ok(['upgrade.log', 'upgrade-run.log'].every((f) => DISPOSABLE.test(f)), 'and an uninstall removes them');
});

// protects: #2678 an update run by another beside the session that repairs it, or a session's own commits taken for a stranger's (process)
test('a deployment a session has in hand is run by that session alone, whose commits are then its repair, and is free again once it is gone', async () => {
  const m = machine({ shop: N, blog: N });
  const [trial, branch] = [path.join(m.home, 'rational-trains-update-shop'), `rational-trains/v${N1}`];
  const head = () => execFileSync('git', ['-C', trial, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const commit = (name) => (write(path.join(trial, name), 'x\n'), git(trial, 'add', name), git(trial, 'commit', '-qm', name), head());
  git(m.checkouts.shop, 'worktree', 'add', '-q', '-b', branch, trial);
  const start = head();
  keepRun(trial, { pr: '7', url: 'x', head: start, checked: false, released: null, local: null, pin: false, back: false });
  const stops = { say: ['stage: trial', 'stage: checks'], json: ended('failed', 'checks', { pr: 7, why: 'red' }), code: 1 };
  m.plan({ shop: { 'update.mjs': stops }, blog: { 'update.mjs': updates() } });
  assert.equal(m.run('--deployment', 'shop').code, 1);
  assert.deepEqual([m.entry('shop').trial, m.entry('shop').session], [{ path: trial, branch }, null], 'what a session can start from');
  m.calls();

  const session = { id: 's1', since: '2026-12-24T08:00:00.000Z', pid: process.pid, start: startOf(process.pid), attach: 'tmux attach', said: null, endedAt: null };
  setSession(m.home, 'shop', session);
  openRepair(workspaceAt({ root: m.checkouts.shop, version: N1, deployment: 'shop' }));
  const theirs = m.run('--deployment', 'shop');
  assert.deepEqual([theirs.code, theirs.out], [3, ['shop: a Claude session works on it since 2026-12-24T08:00:00.000Z, and nothing was run for it: tmux attach']]);
  assert.equal(m.run('--all').code, 0);
  assert.deepEqual([did(m.calls()), m.entry('shop').session.live], [DONE('blog'), true]);

  const fixed = commit('fix.js');
  m.env[SESSION_MARK] = 's1';
  m.train('shop', 12);
  assert.equal(m.run('--deployment', 'shop').code, 0);
  assert.deepEqual([m.entry('shop').state, m.entry('shop').session, keptRun(trial).repair], ['waiting', { ...session, live: true }, { start, head: fixed, done: true }], 'its own run waits for the train, and is still its own');
  m.ends('shop');
  const look = resumer({ home: m.home, bare: m.env, known: () => ['shop'], log: () => {}, runs: () => [], start: async () => assert.fail('the hub ran it beside its session') });
  await look();
  delete m.env[SESSION_MARK];
  assert.deepEqual([m.run('--deployment', 'shop').code, m.calls()], [3, []]);

  m.env[SESSION_MARK] = 's1';
  m.plan({ shop: { 'update.mjs': { ...stops, takes: path.join(m.checkouts.shop, '.git/worktrees', path.basename(trial), 'rational-trains-update.json') } } });
  assert.equal(m.run('--deployment', 'shop').code, 1, 'taken, and red again');
  assert.deepEqual([keptRun(trial).repair, m.entry('shop').session, did(m.calls())], [{ start: fixed, head: fixed, done: false }, { ...session, live: true }, ['shop update.mjs']], 'what it commits next is a repair again');
  assert.deepEqual([m.entry('shop').state, m.entry('shop').why], ['failed', 'red']);
  const second = commit('second.js');
  m.plan({ shop: { 'update.mjs': stops } });
  assert.equal(m.run('--deployment', 'shop').code, 1);
  const said = { start: fixed, head: second, done: true };
  assert.deepEqual([keptRun(trial).repair, did(m.calls())], [said, ['shop update.mjs']]);

  delete m.env[SESSION_MARK];
  setSession(m.home, 'shop', { ...session, start: 'another process' });
  commit('unfinished.js');
  m.run('--deployment', 'shop');
  assert.deepEqual([keptRun(trial).repair, m.entry('shop').session, did(m.calls())], [said, null, ['shop update.mjs']], 'a commit that no session said it left is never made its repair');
  m.plan({ shop: { 'update.mjs': updates() } });
  assert.equal(m.run('--deployment', 'shop').code, 0);
  assert.equal(m.entry('shop').trial, null);
});

// protects: a second run that repeats what is done, or takes a deployment back to an older release (process)
test('[2675-36265d] run again once the train has ended, it takes the one that waited, and runs nothing for the one updated', () => {
  const m = machine({ shop: N, idle: N });
  m.train('shop', 12);
  m.plan({ shop: { 'update.mjs': updates() }, idle: { 'update.mjs': updates() } });
  assert.equal(m.run('--all').code, 0, 'a deployment that waits is no failure');
  assert.deepEqual(did(m.calls()), DONE('idle'));
  const idle = m.entry('idle');

  m.ends('shop');
  const r = m.run('--all');
  assert.deepEqual([r.code, r.out.slice(-2)], [0, [`shop: updated, on ${N1}`, `idle: updated, on ${N1}`]]);
  assert.deepEqual(did(m.calls()), DONE('shop'));
  assert.deepEqual(m.entry('idle'), idle, 'its entry stays as its own run left it');

  assert.deepEqual([m.run('--all', '--to', `v${N}`).code, m.calls()], [0, []]);
});

// protects: #2675 R2S1 a rollback opened and merged where the checkout holds a newer release than the dispatcher's worktree runs (process)
test('a checkout past the target is never rolled back: it waits for its tick, and what follows that activation is run then', () => {
  const m = machine({ shop: N, blog: N });
  m.plan({ shop: { 'update.mjs': updates() }, blog: { 'update.mjs': updates() } });
  write(path.join(m.checkouts.shop, 'rational-trains.copy'), `source example/system\ncommit c0ffee0\n${'a'.repeat(64)}  rational-trains/VERSION\n`);
  write(path.join(m.checkouts.blog, 'rational-trains.copy'), 'a damaged record\n');
  for (const id of ['shop', 'blog']) write(path.join(m.checkouts[id], 'rational-trains/VERSION'), '9.2.0\n');
  const what = `9.2.0, past ${N1} and in its checkout already, to be activated by its next tick`;
  assert.match(m.run('--all', '--dry-run').out[0], new RegExp(`waiting for ${what}`));
  const r = m.run('--all');
  assert.deepEqual([r.code, r.out.at(-2)], [0, `shop: waiting: ${what}; run: rt upgrade --deployment shop`]);
  assert.deepEqual(did(m.calls()), DONE('blog'), "a record that is not read is the updater's to say, and ends no other deployment's upgrade");

  write(path.join(m.home, 'dispatcher-shop/rational-trains/VERSION'), '9.2.0\n');
  assert.equal(m.run('--all').out.at(-2), 'shop: updated, on 9.2.0');
  assert.deepEqual(did(m.calls()), ['shop catch-up.mjs']);
});

// protects: a killed run that reads as running for ever, is started over from its first step, or is doubled over its own step (process)
test('[2675-68f0ba] a run killed in the middle reads as stopped, and the next run goes on from its stage', async () => {
  const m = machine({ first: N }, { cloud: ['first'] });
  const url = 'https://example.test/example/first/pull/7';
  m.plan({ first: { 'update.mjs': updates({ say: ['stage: trial', `PR #7: ${url}`, 'stage: checks'], hold: 'updated' }), hop: HOP, 'setup.sh --tables': { hold: 'tables' }, 'journal-install.mjs': { json: { ok: true } } } });
  const kill = async (child) => (child.kill('SIGKILL'), once(child, 'exit'));

  await kill(await m.begun(['--all'], 'first', 'checks'));
  assert.deepEqual([readUpgrade(m.home).live, m.entry('first').state, m.entry('first').stage], [false, 'stopped', 'checks']);
  const beside = m.run('--all');
  assert.equal(beside.code, 3);
  assert.match(beside.err, /^rt upgrade: the last run's process \d+ is gone, but the step it started still runs, first at checks: nothing was started/);
  m.let('updated');
  await m.until('its step ends', () => probe(upgradeLock(m.home)));
  assert.deepEqual(did(m.calls()), ['first update.mjs'], 'and it was not cut short');

  const second = await m.begun(['--all'], 'first', 'journal-tables');
  await m.until('the tables begin', () => read(path.join(m.home, 'stand-in/calls')).includes('--tables'));
  await kill(second);
  assert.deepEqual([m.entry('first').state, m.entry('first').stage, m.entry('first').from, m.entry('first').pr], ['stopped', 'journal-tables', N, { number: 7, url }]);
  assert.deepEqual(did(m.calls()), ['first update.mjs', 'first hop', 'first setup.sh --tables'], 'the updater again, which finds its own pull request');
  m.let('tables');
  await m.until('its step ends', () => probe(upgradeLock(m.home)));

  assert.deepEqual(m.run('--all').out, ['first: journal-tables', 'first: journal-views', 'first: catch-up', `first: updated, on ${N1}`]);
  const calls = m.calls();
  assert.deepEqual(did(calls), ['first hop', 'first setup.sh --tables', 'first hop', 'first journal-install.mjs', 'first setup.sh --views', 'first catch-up.mjs']);
  assert.deepEqual(calls[0].args.slice(2, 6), ['--from', `v${N}`, '--to', `v${N1}`], 'the hop is still the one from what ran before');
});

// protects: views laid before their tables or from the old copy, a local journal sent to BigQuery, or a shared journal's views replaced by its second deployment (process)
test('[2675-18f212] the journal steps run after the activation, tables before views, for a BigQuery deployment whose hop names them, and a shared journal\'s views are said', () => {
  const m = machine({ first: N, shop: N, local: N, quiet: N }, { cloud: ['first', 'shop', 'quiet'] });
  const plan = { 'update.mjs': updates(), hop: HOP, 'journal-install.mjs': { json: { ok: true, plan: { changes: [], refused: [] }, did: [], left: [] } } };
  m.plan({ first: plan, shop: { ...plan, 'journal-install.mjs': { json: { ok: true, owner: 'example/first', plan: { changes: [], refused: [] }, did: [], left: [] } } }, local: plan, quiet: { ...plan, hop: QUIET_HOP } });
  const r = m.run('--all');
  assert.equal(r.code, 0, r.err + r.out.join('\n'));
  const calls = m.calls();
  assert.deepEqual(did(calls), [
    'first update.mjs', 'first hop', 'first setup.sh --tables', 'first hop', 'first journal-install.mjs', 'first setup.sh --views', 'first catch-up.mjs',
    'shop update.mjs', 'shop hop', 'shop setup.sh --tables', 'shop hop', 'shop journal-install.mjs', 'shop catch-up.mjs',
    ...DONE('local'),
    'quiet update.mjs', 'quiet hop', 'quiet hop', 'quiet catch-up.mjs',
  ]);
  for (const c of calls.filter((x) => /setup\.sh|journal-install|hop/.test(x.what))) assert.deepEqual([c.on, c.cwd, c.product], [N1, m.copy(c.id), m.copy(c.id)], 'its own copy, at the release');
  assert.deepEqual(calls.find((c) => c.what === 'journal-install.mjs').args, ['--views', '--diff']);
  const theirs = /its journal's views are example\/first's, this journal's first deployment, which alone replaces them/;
  assert.match(m.entry('shop').note, theirs);
  assert.match(r.out.at(-3), new RegExp(`^shop: updated, on ${N1}; ${theirs.source}`));
  assert.deepEqual([m.entry('first').note, m.entry('shop').state], [null, 'updated']);

  const further = machine({ first: N }, { cloud: ['first'] });
  further.plan({ first: { ...plan, 'update.mjs': updates({ moves: '9.2.0' }) } });
  assert.equal(further.run('--all').out.at(-1), 'first: updated, on 9.2.0');
  assert.deepEqual(further.calls().find((c) => c.what === 'hop').args.slice(2), ['--from', `v${N}`, '--to', 'v9.2.0'], 'the hop to what its activation took, a release out since');

  const cut = machine({ first: N }, { cloud: ['first'] });
  cut.plan({ first: { ...plan, 'setup.sh --tables': { say: ['FAIL  dataset example is not there'], code: 1 } } });
  assert.deepEqual([cut.run('--all').out.at(-1), did(cut.calls()).at(-1)], [`first: failed at journal-tables: exit 1: FAIL  dataset example is not there; its log: ${path.join(cut.state('first'), 'upgrade.log')}; run: rt upgrade --deployment first`, 'first setup.sh --tables'], 'no view is laid over a table that is not');
});

// protects: two runs moving one machine at once (process)
test('[2675-1cb7f8] a second run beside a live one starts nothing and names it', async () => {
  const m = machine({ shop: N, blog: N });
  m.plan({ shop: { 'update.mjs': updates({ hold: 'updated' }) }, blog: { 'update.mjs': updates() } });
  const live = await m.begun(['--all'], 'shop', 'activation');
  const before = readUpgrade(m.home);
  const r = m.run('--deployment', 'blog');
  assert.equal(r.code, 3);
  assert.match(r.err, new RegExp(`^rt upgrade: a run is live already: to ${N1.replaceAll('.', '\\.')}, since \\S+, process ${live.pid}, shop at activation: nothing was started$`));
  assert.deepEqual([did(m.calls()), readUpgrade(m.home), before.live], [['shop update.mjs'], before, true]);
  m.let('updated');
  assert.deepEqual(await once(live, 'exit'), [0, null]);
  assert.deepEqual(did(m.calls()), ['shop catch-up.mjs', ...DONE('blog')]);
});

// protects: a dry run that fetches, moves or records anything, or leaves a deployment out (process)
test("[2675-eed81d] --dry-run names each deployment's plan and writes nothing", () => {
  const m = machine({ shop: N, blog: N, idle: N1, first: N, moved: N }, { cloud: ['blog'] });
  markObsolete(m.state('moved'), { to: 'the studio mac', now: new Date('2026-12-23T09:00:00Z'), by: 'andy@laptop' });
  m.train('shop', 12);
  m.plan({ first: { 'update.mjs': { say: ['stage: checks'], json: ended('waiting', 'merge', { pr: 7, why: 'PR #7: left open, not merged' }) } } });
  const all = () => tree(m.home);
  const fresh = all();
  const left = 'moved: left out, obsolete: it moved to the studio mac on 2026-12-23 (marked by andy@laptop)';
  const update = 'its update (trial, pull-request, checks, merge, activation), the Node link';
  const plan = [
    left,
    `shop: ${N} → ${N1}, waiting for train #12 as it stands now: ${update}, the catch-up`,
    `blog: ${N} → ${N1}: ${update}, its journal's tables, and views, where this hop names them, the catch-up`,
    `idle: on ${N1} already, nothing to run`,
  ];
  const r = m.run('--all', '--dry-run');
  assert.deepEqual([r.code, r.err, r.out], [0, '', [...plan, `first: ${N} → ${N1}: ${update}, the catch-up`, '--dry-run: nothing was changed']]);
  assert.deepEqual([all(), m.calls()], [fresh, []], 'on a machine with no record, none is made');

  assert.equal(m.run('--deployment', 'first').code, 0);
  m.calls();
  const recorded = all();
  assert.deepEqual(m.run('--all', '--dry-run').out, [...plan, `first: ${N} → ${N1}, going on from merge: its update (merge, activation), the Node link, the catch-up`, '--dry-run: nothing was changed']);
  assert.equal(m.run('--deployment', 'shop', '--dry-run', '--to', 'v9.2.0').out[0], '9.2.0 is not installed: it is fetched first');
  assert.deepEqual([all(), m.calls()], [recorded, []]);
});

// protects: an upgrade left half done until a person looks, or a hub that starts it over and over or past the owner's merge (process)
test('[2675-40d0b7] the hub starts the run again for a deployment that waited, and never for one the owner has to merge', async () => {
  const m = machine({ shop: N, blog: N });
  m.train('shop', 12);
  const url = 'https://example.test/example/blog/pull/7';
  m.plan({ shop: { 'update.mjs': updates() }, blog: { 'update.mjs': { say: ['stage: merge', `merge PR #7: ${url}`], json: ended('waiting', 'merge', { pr: 7, why: 'PR #7: soft', command: 'gh pr merge 7' }) } } });
  const r = m.run('--all');
  assert.equal(r.out.at(-1), `blog: waiting for your merge of PR #7 (${url}); run: gh pr merge 7, then rt upgrade --deployment blog`);
  m.calls();

  // The page's own start names its checkout to the hub, which then lists that one in the scheduled one's place.
  const asked = [{ id: 'shop', deployment: 'shop', checkout: m.checkouts.shop, from: '--product' }];
  const [, [look]] = looksOf(hubOf({ home: m.home, env: m.env, asked }));
  const scopes = () => (fs.existsSync(path.join(m.home, 'stand-in/scopes')) ? read(path.join(m.home, 'stand-in/scopes')).trim().split('\n') : []);
  await look();
  assert.deepEqual(scopes(), [], 'its train still runs');
  m.ends('shop');
  await look();
  await m.until('shop goes on', () => readUpgrade(m.home).endedAt && m.entry('shop').state === 'updated');
  await m.until('its run ends', () => probe(upgradeLock(m.home)));
  const launcher = path.join(m.data, 'versions', N1, 'rational-trains/bin/rt');
  assert.deepEqual(scopes(), ['--user --scope --quiet --collect -- true', `--user --scope --quiet --collect -- sh ${launcher} upgrade --deployment shop --from-hub --to v${N1}`]);
  assert.deepEqual([did(m.calls()), m.entry('shop').by, m.entry('blog').state], [DONE('shop'), 'hub', 'waiting']);
  await look();
  assert.deepEqual([scopes().length, m.calls()], [2, []], "the owner's merge is not the hub's to wait out");

  const again = machine({ shop: N });
  again.train('shop', 12);
  assert.equal(again.run('--all', '--from-hub').code, 0);
  again.ends('shop');
  await looksOf(hubOf({ home: again.home, env: again.env, asked: [] }))[1][0]();
  assert.equal(fs.existsSync(path.join(again.home, 'stand-in/scopes')), false, 'nor what its own run left waiting');
});

// protects: a rollback by an upgrade, or the journal's steps of a hop lost when a release came out, or the deployment was rolled back, before they ran (unit)
test('where a deployment goes on: never back, at its stage only while its release still runs there, and always with the hop it owes', () => {
  const system = scratch('copy');
  const plan = (runs, was, to = N1) => {
    write(path.join(system, 'VERSION'), `${runs}\n`);
    return planOf({ id: 'shop', deployment: 'shop', system, copy: system, root: system, why: null }, was && { from: N, to: N1, ...was }, to);
  };
  const goes = (stage, begun, resumed, from = N) => ({ stage, from, begun, resumed });
  const [views, merge] = ['journal-views', 'merge'].map((stage) => ({ state: 'failed', stage }));
  assert.deepEqual([plan(N), plan(N1), plan('9.2.0')], [goes('trial', false, false), { done: N1 }, { done: '9.2.0' }]);
  const waits = { state: 'waiting', stage: null };
  assert.deepEqual([plan(N1, { state: 'updated', stage: null }), plan(N, waits), plan(N1, waits)], [{ done: N1 }, goes('trial', false, false), goes('trial', true, true)], 'a tick activated what waited');
  assert.deepEqual([plan('9.2.0', views), plan('9.2.0', waits)], [goes('node-link', true, true), goes('node-link', true, true)], 'past the target: what follows an activation, and never the updater');
  assert.deepEqual([plan(N, merge), plan(N1, merge), plan(N1, views)], [goes('merge', true, true), goes('merge', true, true), goes('journal-views', true, true)], 'merged and activated since by the tick, it still owes what follows');
  assert.deepEqual(plan(N, views), goes('trial', true, false), 'rolled back since');
  assert.deepEqual(plan(N1, views, '9.2.0'), goes('trial', true, false), 'a newer release takes the older hop with it');
});

// protects: a run the page or the hub started dying with the server that started it, whose own update restarts it (process)
test('a run started by a server goes on after that server and its whole group are killed, with a user systemd and without', async () => {
  for (const systemd of [true, false]) {
    const m = machine({ shop: N });
    m.plan({ shop: { 'update.mjs': updates({ hold: 'updated' }) } });
    if (!systemd) write(path.join(m.home, '../', path.basename(path.dirname(m.env.DISPATCH_CRONTAB)), 'systemd-run'), '#!/bin/sh\nexit 1\n', 0o755);
    const server = spawn(process.execPath, ['--input-type=module', '-e', `
      import { startUpgrade } from ${JSON.stringify(path.join(ROOT, 'train/upgrade-start.mjs'))};
      await startUpgrade({ home: process.env.HOME, env: process.env, to: '${N1}', args: ['--all'] });
      setInterval(() => {}, 1000);`], { env: m.env, detached: true, stdio: 'ignore' });
    await m.until('the run is under way', () => readUpgrade(m.home)?.deployments.shop?.stage === 'activation');
    process.kill(-server.pid, 'SIGKILL');
    await once(server, 'exit');
    assert.equal(readUpgrade(m.home).live, true);
    m.let('updated');
    await m.until('it ends', () => readUpgrade(m.home).endedAt);
    assert.equal(m.entry('shop').state, 'updated');
    assert.match(read(path.join(m.home, '.rational-trains/upgrade-run.log')), /^shop: trial\n/);
  }
});

// protects: a schedule or an MCP server started on a Node no deployment has activated, or left on the old one after an upgrade (process)
test('a fetch and a failed activation leave the Node link as it is, and an activation moves it, for the next tick and MCP server', () => {
  const m = machine({ shop: N, blog: N }, { laid: false });
  const link = () => fs.readlinkSync(path.join(m.data, 'node'));
  const rt = (cwd, ...args) => {
    const r = spawnSync('sh', [path.join(m.home, '.local/bin/rt'), ...args], { cwd, env: m.env, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: r.stdout.trim().split('\n'), err: r.stderr.trim() };
  };
  m.publish(N, '24.1.0');
  const installed = spawnSync('sh', [path.join(ROOT, 'bin/install.sh')], { env: m.env, encoding: 'utf8' });
  assert.deepEqual([installed.status, link()], [0, 'runtimes/node-24.1.0'], installed.stderr);

  m.publish(N1, '24.2.0');
  assert.equal(check({ home: m.home, env: m.env }).ok, true);
  assert.deepEqual([fs.readdirSync(path.join(m.data, 'versions')).sort(), link()], [[N, N1], 'runtimes/node-24.1.0'], 'fetched, and no deployment runs it');
  m.publish('9.2.0', '24.3.0');
  m.plan({ shop: { 'update.mjs': { say: ['stage: activation'], json: ended('failed', 'activation', { why: 'the smoke failed' }), code: 1 } } });
  const failed = rt(m.checkouts.shop, 'upgrade');
  assert.deepEqual([failed.code, failed.out, link()], [1, ['fetching 9.2.0', 'shop: trial', 'shop: activation', `shop: failed at activation: the smoke failed; its log: ${path.join(m.state('shop'), 'upgrade.log')}; run: rt upgrade --deployment shop`], 'runtimes/node-24.1.0'], failed.err);

  m.plan({ shop: { 'update.mjs': updates() } });
  write(path.join(m.data, 'install.lock/pid'), `${process.pid}\n`);
  const lock = spawn('sh', ['-c', `sleep 1; rm -r '${m.data}/install.lock'`]);
  assert.equal(rt(m.checkouts.shop, 'upgrade', '--to', `v${N1}`).code, 0, 'an install beside it is waited out');
  lock.kill();
  assert.equal(link(), 'runtimes/node-24.2.0', "the newest a deployment runs, not 9.2.0's, which is only installed");

  const elsewhere = rt(m.home, 'upgrade');
  assert.deepEqual([elsewhere.code, elsewhere.err.split('\n')[0]], [2, "rt upgrade: this folder is no deployment's checkout: name one with --deployment, of shop, blog, or give --all for every one"]);

  const starts = path.join(m.home, 'stand-in/starts');
  const { RT_DEPLOYMENT, ...env } = m.env;
  markObsolete(m.state('shop'), { to: 'the studio mac' });
  const tick = (what, r) => {
    const said = read(starts);
    fs.rmSync(starts);
    assert.match(said, /^24\.2\.0 /, `${what}: ${r.stderr}`);
    assert.doesNotMatch(said, /^24\.[13]/m, what);
    return r.stdout;
  };
  fs.rmSync(starts, { force: true });
  const { PATH } = jobEnv({ home: m.home, platform: 'linux' });
  const scheduled = spawnSync('bash', [path.join(ROOT, 'train/dispatch.sh'), '--tick'], { env: { ...env, PATH: stubbedPath(PATH), RT_DEPLOYMENT: 'shop', RT_PLATFORM_STANDIN: 'linux' }, encoding: 'utf8' });
  assert.match(tick('the tick', scheduled), /tick: skipped, this deployment is obsolete/);
  const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  const mcp = spawnSync('sh', [path.join(ROOT, 'bin/rt-node'), path.join(ROOT, 'train/status/mcp-server.mjs'), '--product', ROOT], { env, encoding: 'utf8', input: `${JSON.stringify(hello)}\n` });
  assert.ok(JSON.parse(tick('the MCP server', mcp).split('\n')[0]).result?.serverInfo);
});
