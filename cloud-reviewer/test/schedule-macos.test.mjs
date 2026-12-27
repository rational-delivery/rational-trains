import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cronLine, install, placesOf, staleLine, taggedLines, uninstall } from '../../train/dispatch-cron.mjs';
import { readSchedule, scheduleOf } from '../../lib/schedule.mjs';
import { kick, status } from '../../train/dispatch.mjs';
import { installWatchdog, main as machine, watchdogPlaces } from '../../train/machine.mjs';
import { dispatcherCheckout } from '../../train/watch/rt-version.mjs';
import { SYSTEM_DIR } from '../../ci/copy-integrity.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { stateWriters } from '../../lib/files.mjs';
import { agentFile, labelOf, minutesOf, readAgent, renderAgent } from '../../lib/launchd.mjs';
import { ENV_FILE, PRODUCT_FILE, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';

process.env.RT_PLATFORM_STANDIN = 'darwin';
const RT = systemRoot();
const UID = process.getuid();
const darwinOnly = { skip: process.platform !== 'darwin' && 'darwin only: plutil' };

function mac() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-191-'));
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  const calls = [];
  const loaded = new Set();
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'launchctl') {
      const label = args[0] === 'bootstrap' ? path.basename(args[2], '.plist') : String(args[1]).split('/').pop();
      if (args[0] === 'print') return loaded.has(label) ? ok('state = waiting\n') : { status: 113, stdout: '', stderr: 'Could not find service' };
      if (args[0] === 'bootout') return loaded.delete(label) ? ok() : { status: 3, stdout: '', stderr: 'No such process' };
      if (args[0] === 'bootstrap') loaded.add(label);
      return ok();
    }
    if (cmd !== 'git') throw new Error(`no stand-in for ${cmd}`);
    if (args[args.indexOf('worktree') + 1] === 'add') {
      const sh = path.join(args.at(-2), systemPrefix(), 'train/dispatch.sh');
      fs.mkdirSync(path.dirname(sh), { recursive: true });
      fs.writeFileSync(sh, '#!/bin/sh\n', { mode: 0o755 });
    }
    if (args.includes('symbolic-ref')) return { status: 1, stdout: '', stderr: '' };
    return ok(args.includes('--git-common-dir') ? '/r/.git\n' : args.includes('--short') ? 'abc1234\n' : '');
  };
  const places = (deployment = null, product = 'product') => ({
    ...placesOf({ env: {}, home, checkout: () => path.join(tmp, 'solution', product), deployment }),
    home,
    env: {},
    repo: '/r',
    crontab: 'crontab',
    kickWaitSeconds: 60,
  });
  const agent = (kind, deployment = null) => readAgent(fs.readFileSync(agentFile(home, labelOf(kind, deployment)), 'utf8'));
  return { tmp, home, run, calls, loaded, places, agent, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const envFor = (home, more = {}) => ({ ...process.env, HOME: home, TERM: 'xterm', RT_PLATFORM_STANDIN: 'darwin', ...more });

// protects: --install on a Mac writes the dispatcher's LaunchAgent, a named deployment's beside it, and --uninstall takes one alone
test('#191 the dispatcher on macOS: install, a second deployment beside the first, uninstall of one', () => {
  const m = mac();
  try {
    const first = m.places();
    const said = install(first, m.run);
    const file = agentFile(m.home, 'software.omicron.rational-trains.dispatcher');
    assert.ok(fs.existsSync(file), said);
    const a = m.agent('dispatcher');
    assert.deepEqual(a.program, [path.join(first.worktree, systemPrefix(), 'train/dispatch.sh'), '--tick']);
    assert.deepEqual(a.minutes, [4, 24, 44]);
    assert.equal(a.abandonProcessGroup, true);
    assert.equal(a.processType, 'Interactive');
    assert.equal(a.log, first.cronLog);
    assert.equal(a.env.HOME, m.home);
    assert.ok(a.env.PATH.split(':').includes(path.dirname(process.execPath)), a.env.PATH);
    assert.ok(m.calls.includes(`launchctl bootstrap gui/${UID} ${file}`), m.calls.join('\n'));
    assert.match(install(first, m.run), /== the LaunchAgent is already there: /);

    const acme = m.places('acme');
    install(acme, m.run);
    assert.equal(m.agent('dispatcher', 'acme').log, acme.cronLog);
    assert.deepEqual([...m.loaded].sort(), ['software.omicron.rational-trains.dispatcher', 'software.omicron.rational-trains.dispatcher.acme']);

    assert.match(uninstall(acme, m.run), /^== removed the dispatcher's LaunchAgent/);
    assert.equal(fs.existsSync(agentFile(m.home, labelOf('dispatcher', 'acme'))), false);
    assert.ok(fs.existsSync(file), "the first deployment's agent stays");
    assert.deepEqual([...m.loaded], ['software.omicron.rational-trains.dispatcher']);
  } finally {
    m.done();
  }
});

// protects: --status, --kick and a moved worktree read the LaunchAgent, never "not installed" nor a crontab line on a Mac that runs it
test('#191 status, kick and the stale line read the agent', () => {
  const m = mac();
  try {
    const c = m.places();
    const none = `no LaunchAgent (${agentFile(m.home, labelOf('dispatcher'))})`;
    assert.match(status(c, m.run), new RegExp(`^== not installed \\(${none.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}; the owner runs `));
    assert.match(kick(c, { run: m.run, start: () => 1 }).text, /the dispatcher is not installed \(no LaunchAgent \(/);
    install(c, m.run);
    assert.deepEqual(taggedLines(readSchedule(c, m.run)), [cronLine(c)]);
    const label = labelOf('dispatcher');
    assert.ok(status(c, m.run).startsWith(`== installed: LaunchAgent ${label} (loaded), minutes 4,24,44, log ${c.cronLog}\n== not paused`), status(c, m.run));
    assert.ok(!/crontab|#706|\* \* \* \*/.test(status(c, m.run).split('\n')[0]), status(c, m.run));
    m.loaded.delete(label);
    assert.match(status(c, m.run), /^== installed: LaunchAgent \S+ \(NOT loaded\), minutes 4,24,44, log /);
    m.loaded.add(label);
    const missing = (cmd, args) => (cmd === 'launchctl' ? { status: null, stdout: '', stderr: '', error: 'spawnSync launchctl ENOENT' } : m.run(cmd, args));
    assert.match(status(c, missing), /^== installed: LaunchAgent \S+ \(whether loaded is not known: launchctl print could not run: spawnSync launchctl ENOENT\), minutes 4,24,44, log /);
    const kicked = kick(c, { run: m.run, start: () => 4242 });
    assert.equal(kicked.kicked, true, kicked.text);
    assert.ok(!kicked.text.includes('But '), kicked.text);

    const moved = m.places(null, 'moved/product');
    assert.match(staleLine(moved, taggedLines(readSchedule(moved, m.run))), /^the LaunchAgent does not run \S+: a person re-installs it, in manual mode \(\S+ --install replaces the agent in place;/);
  } finally {
    m.done();
  }
});

// protects: train-watch -l, rt-version's and the snapshot's dispatcher, and the state's writers find a Mac's dispatcher from its agent
test("#191 the crontab's other readers find the dispatcher from the agent", () => {
  const m = mac();
  try {
    const [c, acme] = [m.places(), m.places('acme')];
    for (const p of [c, acme]) install(p, m.run);
    const text = readSchedule(c, m.run);
    assert.equal(dispatcherCheckout(text, null), c.worktree);
    assert.equal(dispatcherCheckout(text, 'acme'), acme.worktree);
    assert.deepEqual(stateWriters(m.home, text), [c, acme].map((p) => path.join(p.worktree, systemPrefix(), 'train/dispatch.sh')));

    fs.mkdirSync(path.join(m.home, 'bin'));
    fs.writeFileSync(path.join(m.home, 'bin/tmux'), `#!/bin/sh\ncase "$2" in ${OLD_MACHINE_NAMES.socket}) echo train-7 ;; ${OLD_MACHINE_NAMES.socket}-acme) echo train-9 ;; *) exit 1 ;; esac\n`, { mode: 0o755 });
    const listed = spawnSync('bash', [path.join(RT, 'train/watch/train-watch'), '-l'], { encoding: 'utf8', timeout: 60_000, env: envFor(m.home) });
    assert.equal(listed.status, 0, listed.stderr);
    const watchOf = (p) => path.join(p.worktree, systemPrefix(), 'train/watch/train-watch');
    assert.deepEqual(listed.stdout.trim().split('\n').map((l) => l.split('   (')[0]), [`the first deployment · train #7: RT_DEPLOYMENT= ${watchOf(c)} 7`, `acme · train #9: RT_DEPLOYMENT=acme ${watchOf(acme)} 9`]);

    const snapshot = `const m = await import(${JSON.stringify(path.join(RT, 'train/snapshot.mjs'))}); console.log(JSON.stringify(m.localVersions(null)));`;
    const installed = (args) => {
      const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000, env: envFor(m.home, { RT_DEPLOYMENT: 'acme' }) });
      return JSON.parse(r.stdout || '{}').dispatcher?.installed ?? r.stderr;
    };
    const readers = [[path.join(RT, 'train/watch/rt-version.mjs'), '--json'], ['--input-type=module', '-e', snapshot]];
    assert.deepEqual(readers.map(installed), [true, true]);
    uninstall(acme, m.run);
    assert.deepEqual(readers.map(installed), [false, false]);
  } finally {
    m.done();
  }
});

// protects: the watchdog on a Mac is its copies and an agent whose interval, arguments and environment come from the units
test('#191 the watchdog on macOS: the copies and an agent made from the units', () => {
  const m = mac();
  try {
    const r = installWatchdog({ from: RT, home: m.home, deployment: null, run: m.run, platform: 'darwin' });
    assert.equal(r.ok, true, r.lines.join('\n'));
    const dir = watchdogPlaces({ home: m.home, deployment: null }).dir;
    assert.deepEqual(fs.readdirSync(dir).sort(), ['notify.sh', 'rt-node.sh', 'watch', 'watchdog.mjs', 'watchdog.sh']);
    assert.equal(fs.existsSync(path.join(m.home, '.config/systemd')), false);
    const a = m.agent('watchdog');
    assert.deepEqual([a.program, a.interval, a.env.WATCHDOG_NOTIFY_CMD, a.env.RT_DEPLOYMENT], [[path.join(dir, 'watchdog.sh'), '--stale-min', '30'], 600, path.join(dir, 'notify.sh'), undefined]);
    assert.equal(a.log, path.join(m.home, '.claude/logs/watchdog.log'));
    assert.ok(fs.statSync(path.dirname(a.log)).isDirectory(), 'launchd makes no folder for the log');
    assert.ok(m.loaded.has(labelOf('watchdog')));

    installWatchdog({ from: RT, home: m.home, deployment: 'acme', run: m.run, platform: 'darwin' });
    const named = m.agent('watchdog', 'acme');
    assert.deepEqual([named.program[0], named.env.WATCHDOG_NOTIFY_CMD, named.env.RT_DEPLOYMENT], [path.join(dir, 'acme/watchdog.sh'), path.join(dir, 'acme/notify.sh'), 'acme']);
  } finally {
    m.done();
  }
});

// protects: --watchdog --dry-run takes darwin from platformOf() and writes nothing
test('#191 the watchdog dry run on macOS writes nothing and loads nothing', () => {
  const m = mac();
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    assert.equal(machine(['--watchdog', '--dry-run'], { home: m.home, deployment: null, run: m.run }), 0);
    assert.deepEqual(fs.readdirSync(m.home), []);
    assert.deepEqual(m.calls, []);
    assert.ok(said.at(-1).startsWith(`would: launchctl bootstrap gui/${UID} `), said.join('\n'));
  } finally {
    console.log = log;
    m.done();
  }
});

/**
 * launchctl as launchd keeps its jobs, in `loaded`; crontab, which a Mac's walk must never ask, logs a call and fails.
 * @param {string} bin @param {string} loaded @param {string} calls
 */
function darwinStandIns(bin, loaded, calls) {
  const script = (/** @type {string} */ body) => `#!${process.execPath}\nimport fs from 'node:fs';\nimport path from 'node:path';\nconst args = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([path.basename(process.argv[1]), ...args]) + '\\n');\n${body}\n`;
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'crontab'), script("process.stderr.write('crontab stand-in: not on a Mac\\n');\nprocess.exit(1);"), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'tmux'), script("process.stderr.write('no server running on ' + args[1] + '\\n');\nprocess.exit(1);"), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'lsof'), script("process.stdout.write('p' + process.ppid + '\\nn/\\n');"), { mode: 0o755 });
  fs.writeFileSync(
    path.join(bin, 'launchctl'),
    script(`const file = ${JSON.stringify(loaded)};
const jobs = new Set(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
const save = () => fs.writeFileSync(file, JSON.stringify([...jobs]));
const label = args[0] === 'bootstrap' ? path.basename(args[2], '.plist') : String(args[1]).split('/').pop();
if (args[0] === 'bootstrap') { jobs.add(label); save(); process.exit(0); }
if (args[0] === 'bootout') { const had = jobs.delete(label); save(); if (!had) { process.stderr.write('No such process\\n'); process.exit(3); } process.exit(0); }
if (args[0] === 'print') { if (!jobs.has(label)) { process.stderr.write('Could not find service\\n'); process.exit(113); } process.stdout.write('state = waiting\\n'); process.exit(0); }
process.exit(0);`),
    { mode: 0o755 },
  );
}

// protects: a Mac's dispatcher and watchdog installed, read and removed by the commands a person runs, never through a crontab
test('#610 the darwin walk: dispatch.sh --install, --status naming the LaunchAgent and no crontab line, machine.mjs --watchdog installed, uninstall.mjs leaving no agent', { timeout: 180_000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-walk-610-')));
  try {
    const [home, bin, origin, primary, loaded, calls] = ['home', 'bin', 'origin.git', 'solution/product', 'loaded.json', 'calls.jsonl'].map((p) => path.join(tmp, p));
    darwinStandIns(bin, loaded, calls);
    const env = { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), HOME: home, LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', TMUX_TMPDIR: path.join(tmp, 'tmux'), RT_PLATFORM_STANDIN: 'darwin', RT_QUALITY_OFF: '1', RT_LEASES_OFF: '1', RT_LEDGER_OFF: '1' };
    const sh = (/** @type {string} */ cwd, /** @type {string} */ cmd, /** @type {string[]} */ args) => {
      const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 120_000 });
      return { code: r.status, out: r.stdout ?? '', said: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}` };
    };
    const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => assert.equal(sh(cwd, 'git', args).code, 0, args.join(' '));
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = A Mac User\n\temail = mac@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n');
    copySystem(path.join(primary, SYSTEM_DIR), { tests: false });
    const files = { 'package.json': JSON.stringify({ name: 'product', private: true }), '.gitignore': `${ENV_FILE}\n`, [PRODUCT_FILE]: 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n' };
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(primary, f), text);
    git(tmp, ['init', '-q', '--bare', '-b', 'main', origin]);
    git(primary, ['init', '-q', '-b', 'main']);
    git(primary, ['remote', 'add', 'origin', origin]);
    git(primary, ['add', '-A']);
    git(primary, ['commit', '-q', '-m', 'the product']);
    git(primary, ['push', '-q', '-u', 'origin', 'main']);
    fs.writeFileSync(path.join(primary, ENV_FILE), 'RT_DEPLOYMENT=acme\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=product\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n');
    const dispatch = path.join(primary, SYSTEM_DIR, 'train/dispatch.sh');
    const [dispatcher, watchdog] = /** @type {const} */ (['dispatcher', 'watchdog']).map((kind) => labelOf(kind, 'acme'));
    const jobs = () => (fs.existsSync(loaded) ? JSON.parse(fs.readFileSync(loaded, 'utf8')).sort() : []);
    const agents = () => (fs.existsSync(path.dirname(agentFile(home, dispatcher))) ? fs.readdirSync(path.dirname(agentFile(home, dispatcher))) : []);

    const installed = sh(primary, dispatch, ['--install']);
    assert.equal(installed.code, 0, installed.said);
    assert.deepEqual([jobs(), agents()], [[dispatcher], [path.basename(agentFile(home, dispatcher))]], installed.said);
    const worktree = placesOf({ env: {}, home, checkout: () => primary, deployment: 'acme' }).newWorktree;
    assert.ok(fs.existsSync(path.join(worktree, SYSTEM_DIR, 'train/dispatch.sh')), installed.said);

    const status = sh(primary, dispatch, ['--status']);
    assert.equal(status.code, 0, status.said);
    assert.ok(status.out.startsWith(`== installed: LaunchAgent ${dispatcher} (loaded), minutes ${minutesOf(scheduleOf('acme')).join(',')}, log `), status.said);
    assert.doesNotMatch(status.out, /crontab|# #706|^\S+ \* \* \* \*/m, status.said);

    const dog = sh(primary, process.execPath, [path.join(SYSTEM_DIR, 'train/machine.mjs'), '--watchdog']);
    assert.equal(dog.code, 0, dog.said);
    const dir = watchdogPlaces({ home, deployment: 'acme' }).dir;
    assert.match(dog.out, new RegExp(`^${path.join(dir, 'watchdog.sh').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: installed$`, 'm'), dog.said);
    assert.ok(dog.out.includes(`launchctl bootstrap gui/${UID} ${agentFile(home, watchdog)}`), dog.said);
    assert.deepEqual(jobs(), [dispatcher, watchdog].sort(), dog.said);

    // #667: an update left the old names as links to the new folders; #668: launchd writes the watchdog's log.
    for (const at of ['.local/lib', '.config']) {
      fs.mkdirSync(path.join(home, at), { recursive: true });
      fs.symlinkSync('rt-train', path.join(home, at, OLD_MACHINE_NAMES.dir));
    }
    const log = path.join(home, '.claude', 'logs', 'watchdog-acme.log');
    fs.writeFileSync(log, 'a line\n');
    const uninstall = (/** @type {string[]} */ more) => sh(primary, process.execPath, [path.join(RT, 'train/uninstall.mjs'), '--root', primary, ...more]);
    const dry = uninstall(['--dry-run']);
    assert.equal(dry.code, 0, dry.said);
    const lines = dry.out.split('\n');
    assert.equal(lines.filter((l) => l.includes(`LaunchAgent ${watchdog}`)).length, 1, dry.said);
    assert.equal(lines.filter((l) => l.endsWith(dir)).length, 1, dry.said);
    assert.ok(!dry.out.includes(path.join(home, `.local/lib/${OLD_MACHINE_NAMES.dir}/acme`)), dry.said);
    const removed = uninstall([]);
    assert.equal(removed.code, 0, removed.said);
    assert.deepEqual({ jobs: jobs(), agents: agents(), copies: fs.existsSync(dir), worktree: fs.existsSync(worktree) }, { jobs: [], agents: [], copies: false, worktree: false }, removed.said);
    assert.match(removed.out, new RegExp(`^ {2}kept on purpose: (?:.*, )?the watchdog's log ${log.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:, |$)`, 'm'), removed.said);
    assert.equal(fs.lstatSync(path.join(home, `.local/lib/${OLD_MACHINE_NAMES.dir}`), { throwIfNoEntry: false }), undefined, removed.said);
    const asked = fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)[0]);
    assert.ok(asked.includes('launchctl') && !asked.includes('crontab'), 'launchctl, never crontab');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// protects: launchd itself accepts both agents as rendered
test('#191 plutil -lint passes the dispatcher and watchdog agents', darwinOnly, () => {
  const m = mac();
  try {
    install(m.places('acme'), m.run);
    installWatchdog({ from: RT, home: m.home, deployment: 'acme', run: m.run, platform: 'darwin' });
    for (const kind of ['dispatcher', 'watchdog']) {
      const file = agentFile(m.home, labelOf(kind, 'acme'));
      assert.equal(fs.readFileSync(file, 'utf8'), renderAgent(m.agent(kind, 'acme')));
      const r = spawnSync('plutil', ['-lint', file], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
  } finally {
    m.done();
  }
});
