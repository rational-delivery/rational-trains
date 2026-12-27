import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateWriters } from '../../lib/files.mjs';
import { agentFile, labelOf, readAgent, renderAgent } from '../../lib/launchd.mjs';
import { jobEnv } from '../../lib/platform.mjs';
import { hookPlan } from '../../lib/session-hook-install.mjs';
import { dispatcherSystems, pointerPlan } from '../../lib/skill-pointers.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { install, placesOf, PROCESS_ONLY, staleLine, taggedLines } from '../../train/dispatch-cron.mjs';
import { readSchedule, SCHEDULE, scheduleOf } from '../../lib/schedule.mjs';
import { config, kick, status } from '../../train/dispatch.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { installTw, refreshTw, twPlaces, twState } from '../../train/machine.mjs';
import { discover } from '../../train/ops/hub.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';
import { dispatcherCheckout } from '../../train/watch/rt-version.mjs';
import { listOf, masked, readScheduleLine, scheduleLine } from '../../train/watch/schedule-line.mjs';
import { scheduledLine } from '../../train/watchdog.mjs';

const RT = systemRoot();
const READER = path.join(RT, 'train/watch/schedule-line.mjs');
const TW = path.join(RT, 'train/watch/tw');
const WATCH = path.join(RT, 'train/watch/train-watch');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2127-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });

/** `fn` run with lib/platform.mjs's stand-in at `platform`. @template T @param {string} platform @param {() => T} fn @returns {T} */
function on(platform, fn) {
  const was = process.env.RT_PLATFORM_STANDIN;
  process.env.RT_PLATFORM_STANDIN = platform;
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env.RT_PLATFORM_STANDIN;
    else process.env.RT_PLATFORM_STANDIN = was;
  }
}

/** A system folder with its dispatch.sh, a train-watch and a config.mjs that names no one. @param {string} at */
function system(at) {
  fs.mkdirSync(path.join(at, 'train/watch'), { recursive: true });
  fs.mkdirSync(path.join(at, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(at, 'train/dispatch.sh'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(at, 'train/watch/train-watch'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(at, 'lib/config.mjs'), 'process.exit(1);\n');
  return at;
}

const A = system(path.join(dir, 'plain', 'sys'));
const B = system(path.join(dir, 'env', 'sys'));
const C = system(path.join(dir, "it's 100%", 'sys'));
const D = system(path.join(dir, 'mac', 'sys'));
const E = system(path.join(dir, 'reordered', 'sys'));
const at = (/** @type {string} */ sys, /** @type {string | null} */ deployment, env = '') => scheduleLine({ schedule: SCHEDULE, env, script: `${sys}/train/dispatch.sh`, log: '/l/x.log', deployment });
const PLAIN = at(A, null);
const ENV = at(B, 'shop', 'RT_OWNERS=a RT_BILLING_EXPORT=p.d.t');
const QUOTED = at(C, 'quoted', `X='a b' Y="c d"`);
const UNREAD = '4-59/20 * * * * RT_OWNERS=a RT_BILLING_EXPORT=p.d.t /s/x/train/other.sh --tick >> /l 2>&1  # #706 train dispatcher, deployment broken';
const LINUX = [PLAIN, '0 5 * * * echo the person own line', ENV, QUOTED].join('\n');
const ROWS = [`-\t${A}`, `shop\t${B}`, `quoted\t${C}`];

/** A HOME whose crontab prints `text`, and a bin with a tmux and a plutil that read their stand-ins. @param {string} name @param {string} text */
function home(name, text) {
  const h = path.join(dir, name);
  fs.mkdirSync(path.join(h, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(h, 'cron.txt'), `${text}\n`);
  fs.writeFileSync(path.join(h, 'bin/crontab'), `#!/bin/sh\ncat '${path.join(h, 'cron.txt')}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(h, 'bin/tmux'), '#!/usr/bin/env bash\ncase "$2" in rt-trains-shop) echo train-7 ;; *) exit 1 ;; esac\n', { mode: 0o755 });
  fs.writeFileSync(path.join(h, 'bin/plutil'), `#!${process.execPath}\nconst t = require('fs').readFileSync(process.argv[7], 'utf8');\nconst m = /<key>ProgramArguments<\\/key>\\s*<array>([^]*?)<\\/array>/.exec(t);\nif (!m || process.argv[3] !== 'ProgramArguments' || process.argv[4] !== 'json') process.exit(1);\nconsole.log(JSON.stringify([...m[1].matchAll(/<string>([^<]*)</g)].map((w) => w[1])));\n`, { mode: 0o755 });
  const env = { PATH: `${path.join(h, 'bin')}:${process.env.PATH}`, HOME: h, TERM: 'xterm', DISPATCH_CRONTAB: path.join(h, 'bin/crontab') };
  const sh = (/** @type {string} */ file, /** @type {string[]} */ args, more = {}) => spawnSync('bash', [file, ...args], { encoding: 'utf8', timeout: 60_000, env: { ...env, ...more } });
  return { home: h, env, sh, run: () => ok(text) };
}

/** Each JS reader's rows of one schedule, `<deployment, - for the first> TAB <system>`. @param {{ home: string, env: Record<string, string>, run: () => any }} m @param {string} text @param {(string | null)[]} deployments */
function jsRows(m, text, deployments) {
  const sys = (/** @type {string} */ script) => script.slice(0, -'/train/dispatch.sh'.length);
  const row = (/** @type {string | null} */ d, /** @type {string | null} */ s) => `${d ?? '-'}\t${s}`;
  return {
    readScheduleLine: text.split('\n').map(readScheduleLine).flatMap((r) => (r && 'system' in r ? [row(r.deployment, r.system)] : [])),
    list: listOf(text).rows,
    cli: spawnSync(process.execPath, [READER, '--list'], { input: text, encoding: 'utf8' }).stdout.trim().split('\n'),
    dispatcherSystems: dispatcherSystems(text).map((s, i) => row(deployments[i], s)),
    stateWriters: stateWriters(m.home, text).map((s, i) => row(deployments[i], sys(s))),
    dispatcherCheckout: deployments.map((d) => row(d, dispatcherCheckout(text, d, ''))),
    discover: discover({ home: m.home, env: { DISPATCH_CRONTAB: 'CRONTAB' }, run: /** @type {any} */ ((/** @type {string} */ cmd) => (cmd === 'CRONTAB' ? m.run() : { status: 1, stdout: '', stderr: '' })) }).projects.filter((p) => p.from === 'schedule').map((p) => row(p.deployment, p.system)),
    watchdog: deployments.map((d) => row(d, scheduledLine(d, { home: m.home, env: m.env })?.system ?? null)),
  };
}

// protects: [2127-71aa4a] a line with NAME=value before its script read as a path, or its assignments lost
test('[2127-71aa4a] readScheduleLine reads a line with bare, single- and double-quoted assignments as the plain line, its env kept byte for byte', () => {
  assert.deepEqual(readScheduleLine(PLAIN), { deployment: null, schedule: SCHEDULE, env: '', assignments: [], launcher: null, checkout: A, script: `${A}/train/dispatch.sh`, system: A, log: '/l/x.log', redirections: ['1>> /l/x.log', '2>&1'] });
  const env = /** @type {any} */ (readScheduleLine(ENV));
  assert.deepEqual([env.deployment, env.system, env.env, env.assignments.map((/** @type {any} */ a) => [a.name, a.value])], ['shop', B, 'RT_OWNERS=a RT_BILLING_EXPORT=p.d.t', [['RT_OWNERS', 'a'], ['RT_BILLING_EXPORT', 'p.d.t']]]);
  assert.match(QUOTED, / X='a b' Y="c d" '.*\/it'\\''s 100\\%\/sys\/train\/dispatch\.sh' --tick /);
  const quoted = /** @type {any} */ (readScheduleLine(QUOTED));
  assert.deepEqual([quoted.system, quoted.env, quoted.assignments.map((/** @type {any} */ a) => a.value)], [C, `X='a b' Y="c d"`, ['a b', 'c d']]);
  assert.equal(readScheduleLine(`# ${PLAIN}`), null, 'commented out');
  assert.equal(readScheduleLine('0 5 * * * echo the person own line'), null, 'not tagged');
  assert.deepEqual(readScheduleLine(UNREAD), { deployment: 'broken', unread: 'the word after its NAME=value assignments is no …/train/dispatch.sh' });
  assert.equal(masked(ENV), ENV.replace('RT_OWNERS=a RT_BILLING_EXPORT=p.d.t', 'RT_OWNERS=… RT_BILLING_EXPORT=…'));
});

// protects: [2127-5f9fb5] one reader of the schedule drifting from the others, so a deployment shows in one view and vanishes from another
test('[2127-5f9fb5] every reader gives the same <deployment> TAB <system> for the plain, env, quoted and LaunchAgent fixtures', () => {
  const linux = home('linux', LINUX);
  for (const [reader, rows] of Object.entries(jsRows(linux, LINUX, [null, 'shop', 'quoted']))) assert.deepEqual(rows, ROWS, reader);
  const tw = linux.sh(TW, ['schedule']);
  assert.deepEqual([tw.status, tw.stdout.trim().split('\n'), tw.stderr], [0, ROWS, '']);

  const mac = home('mac', '');
  const agents = path.dirname(agentFile(mac.home, labelOf('dispatcher', 'mac')));
  fs.mkdirSync(agents, { recursive: true });
  const label = labelOf('dispatcher', 'mac');
  fs.writeFileSync(agentFile(mac.home, label), renderAgent({ label, program: [`${D}/train/dispatch.sh`, '--tick'], env: { RT_OWNERS: 'a', RT_BILLING_EXPORT: 'p.d.t' }, minutes: [4, 24, 44], log: '/l/x.log' }));
  const reordered = labelOf('dispatcher', 'reordered');
  fs.writeFileSync(agentFile(mac.home, reordered), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>StandardOutPath</key> <string>/l/x.log</string>\n  <key>ProgramArguments</key>\n  <array><string>${E}/train/dispatch.sh</string><string>--tick</string></array>\n  <key>StartCalendarInterval</key><array><dict><key>Minute</key><integer>4</integer></dict><dict><key>Minute</key><integer>24</integer></dict><dict><key>Minute</key><integer>44</integer></dict></array>\n  <key>Label</key><string>${reordered}</string>\n</dict>\n</plist>\n`);
  assert.equal(readAgent(fs.readFileSync(agentFile(mac.home, reordered), 'utf8')), null, 'not the bytes renderAgent writes');
  on('darwin', () => {
    const text = readSchedule({ home: mac.home, crontab: 'none' });
    mac.run = () => ok(text);
    const want = [`mac\t${D}`, `reordered\t${E}`];
    for (const [reader, rows] of Object.entries(jsRows(mac, text, ['mac', 'reordered']))) assert.deepEqual(rows, want, `macOS: ${reader}`);
    const mtw = mac.sh(TW, ['schedule'], { RT_PLATFORM_STANDIN: 'darwin' });
    assert.deepEqual([mtw.status, mtw.stdout.trim().split('\n')], [0, want]);
  });
});

// protects: [2127-951fab] tw and train-watch -l silently dropping a deployment whose line carries NAME=value, or the shell keeping its own parse
test('[2127-951fab] tw -l, tw listed and train-watch -l list the deployment whose line carries assignments, with its real train-watch', () => {
  const m = home('views', LINUX);
  const l = m.sh(TW, ['-l']);
  assert.deepEqual([l.status, l.stdout.trim().split('\n').map((r) => r.split('\t').slice(1).join('\t'))], [0, ROWS.map((r) => `${r}/train/watch/train-watch`)]);
  assert.equal(m.sh(TW, ['listed', 'shop', `${B}/train/watch/train-watch`]).status, 0);
  assert.equal(m.sh(TW, ['listed', 'gone', `${B}/train/watch/train-watch`]).status, 1);
  const w = m.sh(WATCH, ['-l'], { RT_DEPLOYMENT: 'shop' });
  assert.equal(w.stdout, `shop · train #7: RT_DEPLOYMENT=shop ${B}/train/watch/train-watch 7   (to type into it: tmux -L rt-trains-shop attach -t train-7; leave with Ctrl+b, then d; Ctrl+C interrupts the conductor)\n`);
  const none = home('none', '0 5 * * * echo the person own line');
  const fallback = none.sh(WATCH, ['-l'], { RT_DEPLOYMENT: 'shop' });
  assert.match(fallback.stdout, /^shop · train #7: RT_DEPLOYMENT=shop \S+\/train\/watch\/train-watch 7 /, 'no line at all: this deployment alone');
  for (const file of [TW, WATCH]) assert.ok(!/\$F\$F\$F\$F\$F|--tick\[\[:space:\]\]/.test(fs.readFileSync(file, 'utf8')), file);
});

// protects: [2127-282cf7] a line no reader can read dropped in silence, or its private values printed
test('[2127-282cf7] a tagged line no reader can read is one !! line from tw and train-watch -l and a doctor warn, its values masked', () => {
  const m = home('unread', [PLAIN, UNREAD].join('\n'));
  const want = '!! 4-59/20 * * * * RT_OWNERS=… RT_BILLING_EXPORT=… /s/x/train/other.sh --tick >> /l 2>&1  # #706 train dispatcher, deployment broken: the word after its NAME=value assignments is no …/train/dispatch.sh; its script must follow the five time fields and any NAME=value: run dispatch.sh --install from its checkout\n';
  const tw = m.sh(TW, ['-l']);
  assert.deepEqual([tw.status, tw.stderr, tw.stdout.split('\t').slice(1).join('\t')], [0, want, `-\t${A}/train/watch/train-watch\n`]);
  const w = m.sh(WATCH, ['-l']);
  assert.equal(w.stderr, want);
  const only = home('unread-only', UNREAD).sh(WATCH, ['-l'], { RT_DEPLOYMENT: 'shop' });
  assert.deepEqual([only.stderr, only.stdout], [want, 'no train windows are open\n'], 'an unread line is no empty schedule');
  const row = /** @type {any} */ (CORE.find((c) => c.id === 'schedule.lines')).run({ platform: 'linux', env: {}, system: RT, run: () => ok(`${PLAIN}\n${UNREAD}\n`) });
  assert.deepEqual([row.level, row.found, row.fix], ['warn', want.slice(3, want.indexOf('; its script')), `${systemPrefix()}train/dispatch.sh --install from its checkout, in manual mode`]);
  for (const said of [tw.stderr, w.stderr, row.found]) assert.ok(!said.includes('p.d.t'), said);
  const bare = home('no-reader', PLAIN);
  fs.copyFileSync(TW, path.join(bare.home, 'tw'));
  const lone = bare.sh(path.join(bare.home, 'tw'), ['-l']);
  assert.deepEqual([lone.status, lone.stdout], [1, '']);
  assert.match(lone.stderr, /^tw: its schedule reader \S+\/schedule-line\.mjs is not beside it: run the machine step again/);
});

// protects: [2127-36c0bd] a sixth copy of the line's parse, outside the one reader
test('[2127-36c0bd] no file under train/, lib/ or cloud-reviewer/ but schedule-line.mjs holds a regex of the line\'s shape', () => {
  const shapes = ['\\S+\\s+){5}', '$F$F$F$F$F', "dispatch\\.sh'?\\s+--tick", 'dispatch\\.sh)\\s+--tick', 'dispatch\\.sh\\s+--tick'];
  const files = ['train', 'lib', 'cloud-reviewer'].flatMap((top) => fs.readdirSync(path.join(RT, top), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.split(path.sep).includes('test') && !e.parentPath.includes('node_modules')).map((e) => path.join(e.parentPath, e.name)));
  assert.ok(files.length > 100 && files.includes(READER));
  const held = files.filter((f) => f !== READER && /\.(?:mjs|js|sh)$|\/[^.]+$/.test(f)).filter((f) => shapes.some((s) => fs.readFileSync(f, 'utf8').includes(s)));
  assert.deepEqual(held, []);
  assert.ok(shapes.some((s) => fs.readFileSync(READER, 'utf8').includes(s)), 'the guard reads the one reader');
});

/** git as a clean, detached worktree of one repository answers; `list`, its worktree list. @param {string[]} args @param {string} list */
function gitAnswer(args, list) {
  if (args.includes('symbolic-ref')) return { status: 1, stdout: '', stderr: '' };
  const said = { list, '--git-common-dir': '/r/.git\n', '--short': 'abc1234\n' };
  return ok(Object.entries(said).find(([k]) => args.includes(k))?.[1] ?? '');
}

/** A Linux deployment whose crontab is a string, its worktree a folder with dispatch.sh, its git read-only and its lock there. @param {string} name @param {string | null} cron @param {Record<string, string>} [env] */
function linuxInstall(name, cron, env = {}) {
  const h = path.join(dir, name);
  const wt = path.join(h, 'rt-dispatcher');
  fs.mkdirSync(path.join(wt, systemPrefix(), 'train'), { recursive: true });
  fs.writeFileSync(path.join(wt, systemPrefix(), 'train/dispatch.sh'), '#!/bin/sh\n', { mode: 0o755 });
  const box = { cron, writes: 0 };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o = {}) => {
    if (cmd === 'CRONTAB' && args[0] === '-l') return box.cron == null ? { status: 1, stdout: '', stderr: 'no crontab for u\n' } : ok(box.cron);
    if (cmd === 'CRONTAB') return ((box.cron = o.input), (box.writes += 1), ok());
    if (cmd !== 'git') throw new Error(`no stand-in for ${cmd}`);
    return gitAnswer(args, `worktree ${wt}\nlocked held\n`);
  };
  const vars = { HOME: h, DISPATCH_WORKTREE: wt, DISPATCH_CHECKOUT: '/r', DISPATCH_CRONTAB: 'CRONTAB', ...env };
  const c = { ...placesOf({ env: vars, home: h, checkout: () => '/r', deployment: 'rational-trains' }), home: h, env: vars, repo: '/r', crontab: 'CRONTAB', kickWaitSeconds: 60 };
  return { c, run, box, wt, line: (/** @type {string} */ env) => scheduleLine({ schedule: scheduleOf('rational-trains'), env, script: path.join(wt, systemPrefix(), 'train/dispatch.sh'), log: c.cronLog, deployment: 'rational-trains' }) };
}

// protects: [2127-d2f35a] --install dropping the owner's RT_OWNERS, escaping a kept % twice, or the stale check sending the owner to it
test('[2127-d2f35a] --install over a line with assignments writes them back byte for byte, a second run changes nothing, and the line reads as current', () => {
  const kept = `RT_OWNERS=a RT_BILLING_EXPORT='p.d.t'  P='50\\%'`;
  const x = linuxInstall('install', null);
  const before = `0 5 * * * echo the person own line\n${x.line(kept)}\n`;
  x.box.cron = before;
  const first = install(x.c, x.run);
  assert.equal(x.box.cron, before, first);
  assert.equal(x.box.writes, 0, 'already there');
  install(x.c, x.run);
  assert.deepEqual([x.box.cron, x.box.writes], [before, 0]);
  const read = /** @type {any} */ (readScheduleLine(x.line(kept)));
  assert.deepEqual(read.assignments.map((/** @type {any} */ a) => [a.name, a.value]), [['RT_OWNERS', 'a'], ['RT_BILLING_EXPORT', 'p.d.t'], ['P', '50%']]);
  const tagged = taggedLines(x.box.cron, 'rational-trains');
  assert.equal(staleLine(x.c, tagged), null);
  const said = status(/** @type {any} */ ({ ...config(x.c.env), ...x.c }), x.run);
  assert.match(said, /^== installed: 2-59\/20 \* \* \* \* RT_OWNERS=… RT_BILLING_EXPORT=…  P=… /m);
  assert.ok(!said.includes('!!') && !said.includes('p.d.t'), said);
  const changed = (/** @type {string} */ from, /** @type {string} */ to) => staleLine(x.c, [x.line(kept).replace(from, to)]);
  assert.match(String(changed('2-59/20', '*/5')), /does not run/, 'another schedule');
  assert.match(String(changed('>> ', '>> /elsewhere')), /does not run/, 'another log');
  assert.match(String(changed('2>&1', '2>/dev/null')), /does not run/, 'stderr elsewhere');
  assert.match(String(staleLine(x.c, [UNREAD.replace('broken', 'rational-trains')])), /^the crontab line is not read \(the word after .*\): 4-59\/20 \* \* \* \* RT_OWNERS=… RT_BILLING_EXPORT=… \/s\/x/);
});

// protects: [2127-85652b] [2127-c3c17b] the system's own process-only settings written by hand into the crontab, printed whole, or written into a product's line
test('[2127-85652b] --install writes RT_OWNERS and RT_BILLING_EXPORT for the system\'s own deployment, keeps a value the shell lacks, prints them masked, and none for a product', () => {
  assert.deepEqual(PROCESS_ONLY, ['RT_OWNERS', 'RT_BILLING_EXPORT']);
  const shell = { RT_OWNERS: 'owner-a', RT_BILLING_EXPORT: 'proj-a1.dset.tbl' };
  const x = linuxInstall('own', null, shell);
  const said = install(x.c, x.run);
  assert.equal(x.box.cron, `${x.line('RT_OWNERS=owner-a RT_BILLING_EXPORT=proj-a1.dset.tbl')}\n`);
  assert.match(said, /== added to the crontab:\n2-59\/20 \* \* \* \* RT_OWNERS=… RT_BILLING_EXPORT=… /);
  assert.ok(!said.includes('owner-a') && !said.includes('proj-a1'), said);

  const y = linuxInstall('kept', null, { RT_OWNERS: 'owner-c' });
  y.box.cron = `${y.line("RT_OWNERS=owner-b RT_BILLING_EXPORT='proj-b1.dset.tbl'")}\n`;
  install(y.c, y.run);
  assert.equal(y.box.cron, `${y.line("RT_OWNERS=owner-c RT_BILLING_EXPORT='proj-b1.dset.tbl'")}\n`, 'the shell wins, the line keeps the rest');

  const product = linuxInstall('product', null, shell);
  install(product.c, product.run, { processOnly: [] });
  assert.equal(product.box.cron, `${product.line('')}\n`);
});

// protects: [2127-01fd6d] a missing process-only setting failing the install in silence, or holding it
test('[2127-01fd6d] a setting in neither the shell nor the line is one line naming it, and the line is written without it', () => {
  const x = linuxInstall('missing', null, { RT_OWNERS: 'owner-a' });
  const said = install(x.c, x.run);
  assert.equal(x.box.cron, `${x.line('RT_OWNERS=owner-a')}\n`);
  assert.ok(said.split('\n').includes('== RT_BILLING_EXPORT is not set: the dispatcher runs without it; export it, then run --install again'), said);
  assert.ok(!said.includes('RT_OWNERS is not set'), said);
});

/** launchctl as one that loads what it bootstraps. @param {Set<string>} loaded @param {string[]} args */
function launchctl(loaded, args) {
  const label = String(args[0] === 'bootstrap' ? path.basename(args[2], '.plist') : args[1]).split('/').pop() ?? '';
  /** @type {Record<string, () => { status: number, stdout: string, stderr: string }>} */
  const answers = {
    print: () => (loaded.has(label) ? ok('state = waiting\n') : { status: 113, stdout: '', stderr: 'Could not find service' }),
    bootout: () => (loaded.delete(label) ? ok() : { status: 3, stdout: '', stderr: 'No such process' }),
    bootstrap: () => (loaded.add(label), ok()),
  };
  return (answers[args[0]] ?? ok)();
}

/** A macOS deployment's run: launchctl's stand-in, git as a clean detached worktree. */
function macRun(calls = /** @type {string[]} */ ([])) {
  const loaded = new Set();
  return { calls, run: (/** @type {string} */ cmd, /** @type {string[]} */ args) => (calls.push([cmd, ...args].join(' ')), cmd === 'launchctl' ? launchctl(loaded, args) : gitAnswer(args, '')) };
}

// protects: [2127-8d8b82] a macOS reinstall dropping the environment a person gave the dispatcher's agent, or replacing an agent it cannot read
test('[2127-8d8b82] on macOS a reinstall keeps the agent\'s EnvironmentVariables jobEnv does not set, from a reordered plist; an unread one is refused untouched', () => on('darwin', () => {
  const x = linuxInstall('mac-install', null, { RT_BILLING_EXPORT: 'proj-a1.dset.tbl' });
  const file = agentFile(x.c.home, labelOf('dispatcher', 'rational-trains'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `<?xml version="1.0"?>\n<plist version="1.0"><dict>\n<key>EnvironmentVariables</key><dict><key>PATH</key><string>/old</string><key>OWN_KEY</key><string>mine &amp; yours</string><key>RT_OWNERS</key><string>owner-a</string></dict>\n<key>Label</key><string>x</string></dict></plist>\n`);
  const said = install(x.c, macRun().run);
  const agent = /** @type {any} */ (readAgent(fs.readFileSync(file, 'utf8')));
  assert.deepEqual([agent.env.OWN_KEY, agent.env.RT_OWNERS, agent.env.RT_BILLING_EXPORT, agent.env.HOME], ['mine & yours', 'owner-a', 'proj-a1.dset.tbl', x.c.home], said);
  assert.notEqual(agent.env.PATH, '/old', "jobEnv's PATH over the agent's");
  assert.ok(!said.includes('owner-a') && !said.includes('proj-a1'), said);

  const broken = '<?xml version="1.0"?>\n<plist version="1.0"><dict><key>EnvironmentVariables</key><dict><key>A</key><real>1.5</real></dict></dict></plist>\n';
  fs.writeFileSync(file, broken);
  const n = macRun();
  assert.throws(() => install(x.c, n.run), /the LaunchAgent .* is not read \(.*\), so the environment a person gave it would be lost: nothing changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), broken);
  assert.ok(!n.calls.some((c) => c.startsWith('launchctl')), n.calls.join('\n'));
  assert.match(readSchedule(x.c), /^!! the LaunchAgent .* is not read \(.*\)  # #706 train dispatcher, deployment rational-trains\n$/, 'an unread agent reaches every reader as unread');
}));

/** One kick and one waited kick of a deployment installed with the process-only settings and a key of its own. @param {string} platform */
function kicked(platform) {
  const x = linuxInstall(`kick-${platform}`, null);
  const sh = path.join(x.wt, systemPrefix(), 'train/dispatch.sh');
  fs.writeFileSync(sh, `#!/bin/sh\nenv > '${path.join(x.c.home, 'tick-env')}'\n`, { mode: 0o755 });
  const label = labelOf('dispatcher', 'rational-trains');
  fs.mkdirSync(path.dirname(agentFile(x.c.home, label)), { recursive: true });
  if (platform === 'darwin') fs.writeFileSync(agentFile(x.c.home, label), renderAgent({ label, program: [sh, '--tick'], env: { RT_OWNERS: 'owner-a', RT_BILLING_EXPORT: 'proj-a1.dset.tbl', OWN_KEY: 'x' }, minutes: [4, 24, 44], log: x.c.cronLog }));
  else x.box.cron = `${x.line("RT_OWNERS=owner-a RT_BILLING_EXPORT='proj-a1.dset.tbl' OWN_KEY=x")}\n`;
  const c = config({ ...x.c.env, CLAUDECODE: '1', USER: 'u', RT_DEPLOYMENT: 'rational-trains' });
  const starts = /** @type {any[]} */ ([]);
  const started = kick(c, { run: x.run, start: (script, env) => (starts.push(env), 4242) });
  kick(c, { run: x.run, wait: true });
  return { started, env: starts[0] ?? {}, waited: fs.readFileSync(path.join(x.c.home, 'tick-env'), 'utf8') };
}

// protects: [2127-85652b] a kicked tick running without the settings its schedule was installed with, or with the asking session's
test('[2127-85652b] --kick and --kick --wait give the tick the schedule\'s own process-only settings, on Linux and on macOS, never the caller\'s', () => {
  for (const platform of ['linux', 'darwin']) {
    const { started, env, waited } = on(platform, () => kicked(platform));
    assert.equal(started.kicked, true, started.text);
    assert.deepEqual([env.RT_OWNERS, env.RT_BILLING_EXPORT, env.OWN_KEY, env.CLAUDECODE], ['owner-a', 'proj-a1.dset.tbl', undefined, undefined], platform);
    assert.ok(waited.includes('RT_OWNERS=owner-a\n') && waited.includes('RT_BILLING_EXPORT=proj-a1.dset.tbl\n') && !waited.includes('CLAUDECODE'), `${platform}: ${waited}`);
  }
});

// protects: [2127-d2f35a] --install over a line no reader can run dropping the NAME=value it holds, or replacing one whose words cannot be told apart
test('[2127-d2f35a] --install over this deployment\'s unread line keeps its leading NAME=value, and refuses one whose assignments it cannot read', () => {
  const x = linuxInstall('unread-install', null);
  x.box.cron = `${x.line('RT_OWNERS=a OWN_KEY=x').replace('--tick >>', '--tick>>')}\n`;
  assert.ok('unread' in /** @type {object} */ (readScheduleLine(x.box.cron.trim())));
  install(x.c, x.run);
  assert.equal(x.box.cron, `${x.line('RT_OWNERS=a OWN_KEY=x')}\n`);
  const bad = `${x.line('').replace('* * * * ', '* * * * X=50% ')}\n`;
  x.box.cron = bad;
  assert.throws(() => install(x.c, x.run), /the crontab line is not read and its NAME=value words cannot be told apart, so --install would lose them: nothing changed/);
  assert.equal(x.box.cron, bad);
});

// protects: [2127-85652b] a kicked tick running with a weaker owner rule than cron's, for an owner setting only the shell can expand
test('[2127-85652b] a kick refuses a process-only setting the line gives as a shell expansion, naming it', () => {
  const x = linuxInstall('kick-expands', null);
  x.box.cron = `${x.line('RT_OWNERS="$LOGNAME"')}\n`;
  const starts = /** @type {any[]} */ ([]);
  const r = kick(config({ ...x.c.env, RT_DEPLOYMENT: 'rational-trains' }), { run: x.run, start: (script, env) => (starts.push(env), 1) });
  assert.deepEqual([r.kicked, starts.length], [false, 0]);
  assert.match(r.text, /^no tick kicked: the crontab line's RT_OWNERS is a shell expansion a kicked tick cannot reproduce/);
});

// protects: [2127-5f9fb5] an agent whose calendar names an hour read as the hourly schedule, so it reads as current
test('[2127-5f9fb5] a LaunchAgent whose calendar names more than minutes reaches the readers as unread', () => on('darwin', () => {
  const h = path.join(dir, 'calendar');
  const label = labelOf('dispatcher', null);
  fs.mkdirSync(path.dirname(agentFile(h, label)), { recursive: true });
  fs.writeFileSync(agentFile(h, label), renderAgent({ label, program: [`${A}/train/dispatch.sh`, '--tick'], minutes: [4], log: '/l' }).replace('<key>Minute</key>', '<key>Hour</key>\n\t\t\t<integer>9</integer>\n\t\t\t<key>Minute</key>'));
  assert.match(readSchedule({ home: h, crontab: 'none' }), /^!! the LaunchAgent .* runs on a calendar of more than minutes  # #706 train dispatcher\n$/);
}));

// protects: [2127-36c0bd] a line the one reader cannot run counted as no deployment, so another deployment's tick prunes its pointers or switches the hook off
test('[2127-36c0bd] the skill pointers and the session hook count a line no reader can read as a deployment not read', () => {
  const none = () => ({ status: 1, stdout: '', stderr: '' });
  const plan = pointerPlan({ env: { HOME: path.join(dir, 'pointers') }, run: none, schedule: `${UNREAD}\n` });
  assert.deepEqual(plan.unread, [`unread: the schedule's line ${masked(UNREAD)} (the word after its NAME=value assignments is no …/train/dispatch.sh)`]);
  assert.equal(hookPlan({ env: {}, home: path.join(dir, 'hook'), run: none, schedule: `${UNREAD}\n` }).action, 'held');
});

// protects: [2127-2cdb6b] tw installed or updated without its reader, listing nothing
test('[2127-2cdb6b] the machine step installs and refreshes schedule-line.mjs beside tw.sh, stale while it is missing or differs; 0.8.1 refreshes a 0.8.0 tw', () => {
  const h = path.join(dir, 'tw-home');
  const p = twPlaces(h);
  assert.equal(p.reader, path.join(path.dirname(p.copy), 'schedule-line.mjs'));
  assert.ok(installTw({ from: RT, home: h }).ok);
  assert.ok(fs.readFileSync(p.reader).equals(fs.readFileSync(READER)));
  assert.equal(twState({ from: RT, home: h }), 'current');
  fs.rmSync(p.reader);
  assert.equal(twState({ from: RT, home: h }), 'stale', 'missing');
  fs.writeFileSync(p.reader, 'an older reader\n', { mode: 0o644 });
  assert.equal(twState({ from: RT, home: h }), 'stale', 'differs');

  assert.ok(MIGRATIONS.some((e) => e.version === '0.8.1' && e.machine.includes('tw-refresh')));
  fs.writeFileSync(p.copy, '#!/bin/sh\necho the 0.8.0 tw\n', { mode: 0o755 });
  fs.rmSync(p.reader);
  assert.match(refreshTw({ from: RT, home: h, dry: true }), /schedule-line\.mjs: would be installed .*; .*tw\.sh: would be updated/);
  assert.equal(fs.existsSync(p.reader), false, 'a preview writes neither');
  assert.match(fs.readFileSync(p.copy, 'utf8'), /the 0\.8\.0 tw/);
  assert.equal(MACHINE['tw-refresh']({ home: h, deployment: null, env: {} }), `${p.reader}: installed; ${p.copy}: updated`);
  assert.equal(twState({ from: RT, home: h }), 'current');
  const r = spawnSync(p.link, ['schedule'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: h, DISPATCH_CRONTAB: home('tw-run', ENV).env.DISPATCH_CRONTAB } });
  assert.deepEqual([r.status, r.stdout], [0, `shop\t${B}\n`], r.stderr);
});

// protects: a live machine's schedule moved to other folders by a link it does not have, or jobEnv and dispatch.sh naming two (process)
test("[2671-f89a26] jobEnv and dispatch.sh give the PATH they gave before where no Node is linked, and the same folder after ~/.local/bin where one is", () => {
  const brew = fs.existsSync('/opt/homebrew/bin') ? '/opt/homebrew/bin:' : '';
  for (const linked of [false, true]) {
    const h = path.join(dir, `path-${linked}`);
    const bins = [path.join(h, '.local/bin'), path.join(h, '.local/share/rational-trains/node/bin')];
    const node = '#!/bin/sh\nif [ "$2" = --name ]; then echo "$RT_PLATFORM_STANDIN"; else echo "$PATH"; fi\n';
    for (const bin of linked ? bins : bins.slice(0, 1)) {
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'node'), node, { mode: 0o755 });
    }
    const own = `${linked ? bins.join(':') : bins[0]}`;
    const shell = (/** @type {string} */ platform, /** @type {string} */ PATH) => spawnSync('bash', [path.join(RT, 'train/dispatch.sh'), '--status'], { encoding: 'utf8', env: { HOME: h, PATH, RT_PLATFORM_STANDIN: platform } }).stdout.trim();
    const linux = jobEnv({ home: h, platform: 'linux' }).PATH;
    assert.equal(linux, `${own}:/usr/local/bin:/usr/bin:/bin`);
    if (os.platform() === 'linux') assert.equal(shell('linux', '/usr/bin:/bin'), `${linux.replace('/usr/bin', `${brew}/usr/bin`)}:/usr/bin:/bin`);
    const mac = jobEnv({ home: h, platform: 'darwin', node: '/n/bin/node' }).PATH;
    assert.equal(mac, `${own}:/n/bin:${brew}/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`);
    assert.ok(shell('darwin', mac).startsWith(`${mac}:${own}:/usr/local/bin:`), 'the LaunchAgent leads');
  }
});
