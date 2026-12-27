// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stateDir, tickLock } from '../../lib/files.mjs';
import { agentFile, labelOf, minutesOf, readAgent, renderAgent } from '../../lib/launchd.mjs';
import { moveLaid } from '../../lib/lay-worktree.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { dispatcherSystems } from '../../lib/skill-pointers.mjs';
import { SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { runner } from '../../lib/command-result.mjs';
import { install, placesOf, TAG, tagOf } from '../../train/dispatch-cron.mjs';
import { readSchedule, SCHEDULE, scheduleOf } from '../../lib/schedule.mjs';
import { status } from '../../train/dispatch.mjs';
import { discover } from '../../train/ops/hub.mjs';
import { afterTick, followed, followKind, main } from '../../train/schedule-move.mjs';
import { INSTALL_LAUNCHER, readScheduleLine, scheduleLine } from '../../train/watch/schedule-line.mjs';
import { scheduledLine } from '../../train/watchdog.mjs';
import { BIN, deployed, dir, failing, git, go } from './fixtures/activation-world.mjs';
import { pinned, putAll } from './fixtures/laid-release.mjs';
import { toolsWithoutNode } from './fixtures/node-archive.mjs';
import { linkReleases, release, RELEASES, runtimeOf } from './fixtures/pinned-releases.mjs';

process.env.RT_PLATFORM_STANDIN = 'linux';
for (const tool of ['systemctl', 'loginctl', 'launchctl', 'crontab']) assert.equal(spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim(), path.join(BIN, tool), `a stand-in ${tool} comes first`);

const [OLDER, COPY, NEXT, PINNED] = ['0.8.10', '0.9.0', '0.9.1', '0.9.2'];
const PIN = release(PINNED);
const LAUNCHER = fs.readFileSync(path.join(systemRoot(), 'bin/rt'), 'utf8');

/** A product whose commits hold a copy of a release that reads no launcher's line, tagged, two later copies of one line, and a pin. */
const PRODUCT = (() => {
  const repo = path.join(dir, 'scheduled');
  fs.cpSync(fileURLToPath(new URL('fixtures/blank-product', import.meta.url)), repo, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main', repo);
  fs.cpSync(path.join(RELEASES, PINNED, SYSTEM_FOLDER), path.join(repo, SYSTEM_FOLDER), { recursive: true });
  const commit = (/** @type {string} */ name, /** @type {Record<string, string>} */ files) => {
    putAll(repo, files);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', name);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const older = commit('older', { [`${SYSTEM_FOLDER}/VERSION`]: `${OLDER}\n` });
  git(repo, 'tag', `v${OLDER}`);
  const copy = commit('copy', { [`${SYSTEM_FOLDER}/VERSION`]: `${COPY}\n` });
  const next = commit('next', { [`${SYSTEM_FOLDER}/VERSION`]: `${NEXT}\n` });
  fs.rmSync(path.join(repo, SYSTEM_FOLDER), { recursive: true });
  return { repo, sys: SYSTEM_FOLDER, c0: copy, c1: '', older, copy, next, pin: commit('pin', pinned(PIN)) };
})();
const VERSIONS = { [PRODUCT.older]: OLDER, [PRODUCT.copy]: COPY, [PRODUCT.next]: NEXT, [PRODUCT.pin]: PINNED };

/** A crontab in a file, which counts what is written to it. @param {string} at @param {string} text */
function crontabOf(at, text) {
  const [tab, writes] = [path.join(at, 'tab'), path.join(at, 'writes')];
  putAll(at, { tab: text, writes: '', 'crontab.sh': `#!/bin/sh\nif [ "$1" = -l ]; then cat '${tab}'; else cat > '${tab}'; echo x >> '${writes}'; fi\n` });
  return { bin: path.join(at, 'crontab.sh'), read: () => fs.readFileSync(tab, 'utf8'), put: (/** @type {string} */ now) => fs.writeFileSync(tab, now), writes: () => fs.readFileSync(writes, 'utf8').length / 2 };
}

const OTHERS = ['MAILTO=""', '17 3 * * *   /x/nightly.sh  # rt nightly tests', `${scheduleOf('shop')} /srv/shop/rational-trains/train/dispatch.sh --tick >> /l/shop.log 2>&1  ${tagOf('shop')}`];
/** @param {string} home */
const launcherAt = (home) => path.join(home, '.local/bin/rt');
/** @param {string} home @param {string} [text] */
const putLauncher = (home, text = LAUNCHER) => {
  fs.mkdirSync(path.dirname(launcherAt(home)), { recursive: true });
  fs.writeFileSync(launcherAt(home), text, { mode: 0o755 });
};

/** A deployment on `installed` with origin/main at `at`, its line hand-spaced, and the launcher of its installed releases. @param {string} installed @param {string} at */
function machine(installed, at) {
  const m = deployed(PRODUCT, { installed, at, migrated: VERSIONS[installed] });
  linkReleases(m.home);
  putLauncher(m.home);
  moveLaid(m.wt, installed, (args) => runner('git', ['-C', m.wt, ...args]), { home: m.home, log: () => {} });
  const script = `'${m.wt}/rational-trains/train/dispatch.sh'  --tick`;
  const launcher = `${launcherAt(m.home)} tick --checkout ${m.wt}`;
  const text = (/** @type {string} */ command) => `${OTHERS[0]}\n${OTHERS[1]}\n4-59/20  * * * *   RT_OWNERS='a b' P="50\\%"  ${command}   >>'/l/d.log' 2>&1   ${TAG}\n${OTHERS[2]}\n`;
  const cron = crontabOf(path.join(m.home, 'cron'), text(installed === PRODUCT.pin ? launcher : script));
  m.env.DISPATCH_CRONTAB = cron.bin;
  return { ...m, cron, byScript: text(script), byLauncher: text(launcher), tickOf: (/** @type {string} */ command) => text(command) };
}

// protects: [2765-f848e6] a pinned deployment left on a path inside a folder git ignores, or its owner's settings, hours or log changed with it (integration)
test("the first pin commit's activation moves the line to rt tick, every other byte of the crontab as it was, and the next one writes nothing", () => {
  const m = machine(PRODUCT.copy, PRODUCT.pin);
  const r = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([r.code, r.state, m.head()], [0, 'activated', PRODUCT.pin], r.text);
  assert.equal(m.cron.read(), m.byLauncher);
  const said = `the schedule: moved the crontab line to ${launcherAt(m.home)} tick --checkout ${m.wt}`;
  assert.deepEqual([r.did.includes(said), r.lines.includes(said), r.left.filter((l) => l.startsWith('the schedule'))], [true, true, []]);

  // protects: [2765-b0bcfb] a schedule written again by every tick
  const next = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([next.state, next.text.includes('the schedule'), m.cron.read(), m.cron.writes()], ['current', false, m.byLauncher, 1], next.text);
});

// protects: [2765-b0bcfb] a product with a committed copy whose schedule an update touches (integration)
test('an update of a deployment that keeps its committed copy writes nothing to the schedule', () => {
  const m = machine(PRODUCT.copy, PRODUCT.next);
  const r = go(m, { caller: 'update' });
  assert.deepEqual([r.state, r.version, m.cron.read(), m.cron.writes()], ['activated', NEXT, m.byScript, 0], r.text);
  assert.ok(!r.text.includes('the schedule'), r.text);
});

// protects: [2765-b3a87c] a schedule that runs a launcher nobody installed, another program named rt, or a release with no rt tick (integration)
test('with no launcher, a foreign rt, or no release that ticks by it, the old line stays and says the install; the next activation moves it', () => {
  const m = machine(PRODUCT.copy, PRODUCT.pin);
  fs.rmSync(launcherAt(m.home));
  const kept = (/** @type {{ left: string[], text: string, code: number }} */ r, /** @type {string} */ lacks) => {
    const line = r.left.find((l) => l.startsWith('the schedule: ')) ?? '';
    assert.deepEqual([r.code, m.cron.read(), m.cron.writes()], [0, m.byScript, 0], r.text);
    assert.ok(line.includes(lacks) && line.includes(INSTALL_LAUNCHER), r.text);
  };
  const r = go(m, { caller: 'tick', inTick: true });
  assert.equal(r.state, 'activated', r.text);
  kept(r, `the launcher is not in ${path.join(m.home, '.local/bin')}`);

  putLauncher(m.home, '#!/bin/sh\necho "another program"\n');
  kept(go(m), 'the launcher is not in');

  putLauncher(m.home);
  const versions = path.join(m.home, '.local/share/rational-trains/versions');
  fs.unlinkSync(versions);
  putAll(versions, { '0.8.10/manifest.json': '{}\n', '0.9.9/no-manifest': '' });
  const where = { home: m.home, deployment: null, worktree: m.wt, env: m.env };
  assert.match(String(followed(where)?.line), /rt tick needs release 0\.8\.11 or later installed, and the newest here is 0\.8\.10/);
  fs.rmSync(versions, { recursive: true });
  assert.match(String(followed(where)?.line), /or later installed, and none is/);
  assert.equal(m.cron.writes(), 0);

  linkReleases(m.home);
  const current = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([current.state, m.cron.read(), current.did.length], ['current', m.byLauncher, 1], current.text);
});

// protects: [2765-47b42a] a rollback the older release refuses for a line it cannot read, or one that fails and leaves a pin on its script (integration)
test("a rollback below 0.8.11 has the script's line before the older check runs, and one that fails has the launcher's line again", () => {
  const m = machine(PRODUCT.pin, PRODUCT.pin);
  const canonical = m.tickOf(`${m.wt}/rational-trains/train/dispatch.sh --tick`);
  /** @type {string[]} */
  const seen = [];
  const during = () => void seen.push(m.cron.read());
  const red = go(m, { tag: `v${OLDER}`, during, red: 'the journal: not reachable' });
  assert.deepEqual([red.code, red.step, m.head(), seen], [1, 'check', PRODUCT.pin, [canonical]], red.text);
  assert.equal(m.cron.read(), m.byLauncher, red.text);

  const late = go(m, { tag: `v${OLDER}`, during, intercept: failing('a stand-in failure') });
  assert.deepEqual([late.code, late.step, m.head(), m.cron.read()], [1, 'install', PRODUCT.pin, m.byLauncher], late.text);

  const back = go(m, { tag: `v${OLDER}`, during });
  assert.deepEqual([back.code, back.state, back.version, m.head(), seen], [0, 'activated', OLDER, PRODUCT.older, [canonical, canonical, canonical]], back.text);
  assert.equal(m.cron.read(), canonical);
});

let worlds = 0;
/** A home with the releases and the launcher, and a worktree that is a folder with its pin. @param {{ files?: Record<string, string> }} [o] */
function world({ files = pinned(PIN) } = {}) {
  const at = path.join(dir, `world-${++worlds}`);
  const [home, wt] = [path.join(at, 'home'), path.join(at, "it's a 100% worktree")];
  linkReleases(home);
  putLauncher(home);
  putAll(wt, files);
  const forms = { script: [`${wt}/rational-trains/train/dispatch.sh`, '--tick'], launcher: [launcherAt(home), 'tick', '--checkout', wt] };
  const env = /** @type {NodeJS.ProcessEnv} */ ({ ...process.env, HOME: home });
  return { at, home, wt, forms, env, where: { home, deployment: 'shop', worktree: wt, env } };
}

// protects: a line that is a person's, another deployment's or another worktree's rewritten, or a stopped schedule started (integration)
test('only a line that is there, reads, and runs this worktree moves; a worktree with a copy, or a pin from before rt tick, keeps its script', () => {
  const w = world();
  const line = (/** @type {string[]} */ program, deployment = 'shop') => scheduleLine({ schedule: SCHEDULE, env: 'A=1', program, log: '/l o/100%.log', deployment });
  const elsewhere = [w.forms.script[0].replace('worktree', 'worktree-2'), '--tick'];
  const still = [`# ${line(w.forms.script)}`, line(w.forms.script, 'other'), line(elsewhere), line(w.forms.script).replace('--tick >>', '--tick --more >>'), line(w.forms.launcher)];
  const cron = crontabOf(path.join(w.at, 'cron'), `${still.join('\n')}\n`);
  w.env.DISPATCH_CRONTAB = cron.bin;
  assert.equal(followKind(w.where), null);
  cron.put('');
  assert.equal(followKind(w.where), null, 'no line is added');

  cron.put(`${[...still, line(w.forms.script)].join('\n')}\n`);
  assert.match(String(followKind({ ...w.where, dry: true })), /^would move the crontab line to \S+\/rt tick --checkout '.*it'\\''s a 100% worktree'$/);
  assert.equal(cron.writes(), 0);
  assert.match(String(followKind(w.where)), /^moved the crontab line/);
  assert.equal(cron.read(), `${[...still, line(w.forms.launcher)].join('\n')}\n`);

  for (const files of [{ 'rational-trains.copy': 'source example-owner/example-system\n' }, pinned({ ...PIN, release: OLDER })]) {
    const c = world({ files });
    const tab = crontabOf(path.join(c.at, 'cron'), `${line(c.forms.launcher)}\n`);
    c.env.DISPATCH_CRONTAB = tab.bin;
    assert.match(String(followKind(c.where)), /^moved the crontab line to .*dispatch\.sh' --tick$/);
    assert.equal(tab.read(), `${line(c.forms.script)}\n`);
    assert.equal(followKind(c.where), null);
  }
});

// protects: [2806-e02edf] an unread crontab told to a product that asks for no move, or a refused write that stops an activation or loses its reason (integration)
test('a crontab that cannot be read or written is a line that is left, and none for a committed copy', () => {
  const w = world();
  const broken = (/** @type {string} */ body) => (putAll(w.at, { 'broken.sh': `#!/bin/sh\n${body}\n` }), path.join(w.at, 'broken.sh'));
  w.env.DISPATCH_CRONTAB = broken('echo "no access" >&2; exit 1');
  assert.deepEqual(followed(w.where), { line: 'the crontab is not read (crontab -l failed (no access)): the next activation moves its line', left: true });
  const copy = world({ files: { 'rational-trains.copy': 'source example-owner/example-system\n' } });
  assert.equal(followKind({ ...copy.where, env: { ...copy.env, DISPATCH_CRONTAB: w.env.DISPATCH_CRONTAB } }), null);
  const line = scheduleLine({ schedule: SCHEDULE, program: w.forms.script, log: '/l', deployment: 'shop' });
  putAll(w.at, { line: `# ${'more than a pipe holds '.repeat(10_000)}\n${line}\n` });
  w.env.DISPATCH_CRONTAB = broken(`[ "$1" = -l ] && exec cat '${w.at}/line'; cat > /dev/null; echo "read only" >&2; exit 1`);
  assert.deepEqual(followed(w.where), { line: 'not moved (crontab - failed (read only))', left: true });
});

/** The world's worktree as git's, of a repository that holds the same files, and the places --install takes. @param {Omit<ReturnType<typeof world>, 'at'>} w */
function placedAt(w) {
  const repo = path.join(path.dirname(w.wt), 'repo');
  fs.cpSync(w.wt, repo, { recursive: true });
  fs.rmSync(w.wt, { recursive: true });
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'pinned'], ['worktree', 'add', '-q', '--detach', w.wt]]) git(repo, ...args);
  const c = { ...placesOf({ env: w.env, home: w.home, deployment: 'shop', checkout: () => repo }), worktree: w.wt, newWorktree: w.wt, repo, home: w.home, env: w.env, deployment: 'shop', crontab: w.env.DISPATCH_CRONTAB ?? 'none', kickWaitSeconds: 60 };
  return { c, script: [`${w.wt}/${systemPrefix()}train/dispatch.sh`, '--tick'] };
}

const TOOLS = path.join(dir, 'tools');
toolsWithoutNode(TOOLS);

// protects: a schedule moved to a launcher that finds no Node under cron, where dispatch.sh did, so no tick ever runs again (process)
test("the launcher is asked for its Node on the schedule's own PATH first: with none the script stays, and --install and the activation agree", () => {
  const w = world({ files: { ...pinned(PIN), [`${systemPrefix()}train/dispatch.sh`]: '#!/bin/sh\n' } });
  const tools = path.join(w.at, 'tools');
  fs.cpSync(TOOLS, tools, { recursive: true, verbatimSymlinks: true });
  const line = (/** @type {string[]} */ program) => `${scheduleLine({ schedule: scheduleOf('shop'), env: `PATH=${tools} A=1`, program, log: path.join(w.home, '.claude/logs/dispatcher-shop.cron.log'), deployment: 'shop' })}\n`;
  const cron = crontabOf(path.join(w.at, 'cron'), line(w.forms.script));
  w.env.DISPATCH_CRONTAB = cron.bin;
  const said = `on the schedule's PATH, ${tools}, rt has no Node to start on (none that is 24 or newer (no Node on the PATH)). Link one into a folder of that PATH. The next activation then moves the schedule`;
  fs.rmSync(runtimeOf(w.home));
  assert.deepEqual([followed(w.where)?.left, followed(w.where)?.line.endsWith(said), cron.writes()], [true, true, 0], followed(w.where)?.line);

  const { c, script } = placedAt(w);
  cron.put(line(script));
  assert.ok(install(c, runner, { processOnly: [] }).includes(said));
  assert.equal(cron.read(), line(script));

  fs.symlinkSync(process.execPath, path.join(tools, 'node'));
  cron.put(line(w.forms.script));
  assert.match(String(followed(w.where)?.line), /^moved the crontab line/);
  install(c, runner, { processOnly: [] });
  assert.equal(cron.read(), line(w.forms.launcher));
});

/** `fn` on a stood-in macOS. @template T @param {() => T} fn @returns {T} */
function onMac(fn) {
  process.env.RT_PLATFORM_STANDIN = 'darwin';
  try {
    return fn();
  } finally {
    process.env.RT_PLATFORM_STANDIN = 'linux';
  }
}

const LABEL = labelOf('dispatcher', 'shop');
/** A Mac whose launchctl keeps its state in files and logs each call, with the dispatcher's agent loaded. @param {{ files?: Record<string, string>, program?: 'script' | 'launcher' }} [o] */
function mac({ files, program = 'script' } = {}) {
  const w = world({ files });
  const at = (/** @type {string} */ name) => path.join(w.at, name);
  putAll(w.at, { calls: '', loaded: '' });
  const launchctl = `#!/bin/sh
echo "launchctl $*" >> '${at('calls')}'
case $1 in
  print) [ -e '${at('loaded')}' ] || { echo 'Could not find service' >&2; exit 113; }; if [ -e '${at('running')}' ]; then echo '	state = running'; else echo '	state = not running'; fi ;;
  print-disabled) [ ! -e '${at('disabled')}' ] || echo '	"${LABEL}" => disabled' ;;
  bootout) rm -f '${at('loaded')}' ;;
  bootstrap) if [ -e '${at('refuse')}' ]; then rm '${at('refuse')}'; echo 'Bootstrap failed: 119' >&2; exit 119; fi; : > '${at('loaded')}' ;;
esac
`;
  fs.mkdirSync(at('bin'));
  fs.writeFileSync(at('bin/launchctl'), launchctl, { mode: 0o755 });
  w.env.RT_PLATFORM_STANDIN = 'darwin';
  w.env.PATH = `${at('bin')}${path.delimiter}${process.env.PATH}`;
  const agent = { label: LABEL, program: w.forms[program], env: { HOME: w.home, RT_OWNERS: 'a & b' }, minutes: minutesOf('7-59/20 * * * *'), log: path.join(w.home, '.claude/logs/dispatcher-shop.cron.log'), abandonProcessGroup: true, processType: 'Interactive' };
  const file = agentFile(w.home, LABEL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, renderAgent(agent));
  fs.chmodSync(file, 0o644);
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {{ env?: Record<string, string> }} */ o = {}) => runner(cmd, args, { ...o, env: /** @type {Record<string, string>} */ ({ ...w.env, ...o.env }) });
  return {
    ...w, at, agent, file, where: { ...w.where, run },
    note: (/** @type {string} */ text) => fs.appendFileSync(at('calls'), `${text}\n`),
    calls: () => fs.readFileSync(at('calls'), 'utf8').trimEnd().split('\n').filter(Boolean),
    text: () => fs.readFileSync(file, 'utf8'),
    moved: renderAgent({ ...agent, program: w.forms.launcher }),
  };
}

/** @param {() => unknown} ready @param {() => unknown} said what a run that never gets there shows */
async function until(ready, said) {
  for (const end = performance.now() + 120_000; !ready(); await new Promise((r) => setTimeout(r, 50))) assert.ok(performance.now() < end, String(said()));
}

// protects: [2765-aafb54] a tick that ends itself half way as it loads its own agent again, its agent gone or its file not written (process)
test("on macOS a move asked inside the agent's own tick waits for that tick's lock and job to end, then loads the agent, its minutes and environment kept", { skip: process.platform !== 'linux' && "the wait is seen through Linux's flock" }, async () => {
  const m = mac();
  const real = spawnSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(m.at('bin/flock'), `#!/bin/sh\necho 'a try for the lock' >> '${m.at('calls')}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  putAll(m.at('.'), { running: '' });
  const state = stateDir(m.home, 'shop');
  fs.mkdirSync(state, { recursive: true });
  const tick = tryHold(tickLock(state));
  const log = m.agent.log;
  const told = () => [...m.calls(), fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : 'no log'].join('\n');
  const before = m.text();

  const said = onMac(() => followKind({ ...m.where, env: { ...m.env, XPC_SERVICE_NAME: LABEL } }));
  assert.match(String(said), new RegExp(`^the LaunchAgent ${LABEL.replaceAll('.', '\\.')} moves to .*rt tick --checkout .* once this tick ends: its result goes to ${log}$`));
  const tries = (/** @type {string} */ what) => m.calls().filter((c) => c.startsWith(what)).length;
  await until(() => tries('a try for the lock') >= 2, told);
  assert.deepEqual([m.text(), m.calls().filter((c) => c.includes('boot'))], [before, []], 'nothing is loaded while the tick holds its lock');

  m.note('the tick lets its lock go');
  const prints = tries('launchctl print ');
  fs.closeSync(Number(tick));
  await until(() => tries('launchctl print ') >= prints + 2, told);
  m.note("the tick's job ends");
  fs.rmSync(m.at('running'));
  await until(() => told().includes('the schedule: '), told);

  const calls = m.calls();
  assert.ok(calls.findIndex((c) => c.startsWith('launchctl bootout')) > calls.indexOf("the tick's job ends"), told());
  assert.equal(m.text(), m.moved);
  assert.deepEqual([readAgent(m.text())?.minutes, readAgent(m.text())?.env, fs.existsSync(m.at('loaded'))], [[7, 27, 47], m.agent.env, true]);
  assert.match(fs.readFileSync(log, 'utf8'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ the schedule: moved the LaunchAgent \S+ to .*rt tick --checkout /m);
});

// protects: a Mac's stopped dispatcher started by an activation, or none left after a load that failed (integration)
test("on macOS outside the agent's tick the move is made at once; a stopped agent, one a person edited and a failed load each keep the agent there was", () => onMac(() => {
  const now = mac();
  assert.match(String(followKind({ ...now.where, dry: true })), /^would move the LaunchAgent /);
  assert.match(String(followKind(now.where)), /^moved the LaunchAgent \S+ to .*rt tick --checkout /);
  assert.equal(now.text(), now.moved);
  const calls = now.calls().length;
  assert.deepEqual([followKind(now.where), now.calls().length], [null, calls], 'the right form asks launchd nothing');

  /** @type {[string, (m: ReturnType<typeof mac>) => void, RegExp][]} */
  const cases = [
    ['not loaded', (m) => fs.rmSync(m.at('loaded')), /^the LaunchAgent \S+ is not loaded: /],
    ['disabled', (m) => putAll(m.at('.'), { disabled: '' }), /^the LaunchAgent \S+ is disabled: /],
    ['edited', (m) => fs.writeFileSync(m.file, m.text().replace('\n<plist', '\n\n<plist')), /is not read as written: dispatch\.sh --install writes its command$/],
    ['refused', (m) => putAll(m.at('.'), { refuse: '' }), /^not moved \(launchctl bootstrap .* exited 119: /],
    ['no launcher', (m) => fs.rmSync(launcherAt(m.home)), /the launcher is not in .*Install it: curl /],
    ['no Node', (m) => { fs.rmSync(runtimeOf(m.home)); fs.writeFileSync(m.file, renderAgent({ ...m.agent, env: { ...m.agent.env, PATH: TOOLS } })); }, /on the schedule's PATH, \S+\/tools, rt has no Node to start on/],
  ];
  for (const [name, change, why] of cases) {
    const m = mac();
    change(m);
    const before = [m.text(), fs.existsSync(m.at('loaded'))];
    const r = followed(m.where);
    assert.deepEqual([r?.left, m.text(), fs.existsSync(m.at('loaded'))], [true, ...before], name);
    assert.match(String(r?.line), why, name);
  }

  const none = mac();
  fs.writeFileSync(none.file, 'bplist00');
  assert.equal(followKind(none.where), null, 'one no reader reads');
  fs.rmSync(none.file);
  assert.equal(followKind(none.where), null, 'no agent is added');

  const back = mac({ program: 'launcher' });
  assert.match(String(followKind({ ...back.where, back: true })), /dispatch\.sh' --tick$/);
  assert.equal(back.text(), renderAgent({ ...back.agent, program: back.forms.script }));
}));

// protects: a move handed to nobody, or one that waits for ever on a tick that never ends (integration)
test('the move after a tick gives up with its reason: no installed release to run it, a lock or a job that does not end, a command it does not know', (t) => onMac(() => {
  const m = mac({ files: { 'rational-trains.copy': 'source example-owner/example-system\n' }, program: 'launcher' });
  fs.unlinkSync(path.join(m.home, '.local/share/rational-trains/versions'));
  assert.match(String(/** @type {any} */ (followKind({ ...m.where, ownTick: true })).left), /only by dispatch\.sh --install: \S+ is not there to do it$/);

  const late = { left: 'the tick still runs after 0 min: the next one moves the schedule' };
  const state = stateDir(m.home, 'shop');
  fs.mkdirSync(state, { recursive: true });
  const tick = tryHold(tickLock(state));
  assert.deepEqual(afterTick({ ...m.where, waitMs: 0 }), late);
  fs.closeSync(Number(tick));
  putAll(m.at('.'), { running: '' });
  assert.deepEqual(afterTick({ ...m.where, waitMs: 0 }), late);

  const out = t.mock.method(console, 'log', () => {}).mock;
  const err = t.mock.method(console, 'error', () => {}).mock;
  const words = ['--after-tick', '--worktree', m.wt, '--deployment', 'shop'];
  const o = { home: m.home, env: m.env, run: m.where.run };
  assert.equal(main(words, { ...o, waitMs: 0 }), 1);
  fs.rmSync(m.at('running'));
  assert.deepEqual([main(words, o), main(words, o)], [0, 0]);
  assert.equal(main(words, { ...o, run: () => ({ status: null, stdout: '', stderr: '', error: 'spawnSync launchctl ENOENT' }) }), 1);
  const said = out.calls.map((c) => String(c.arguments[0]).replace(/^\S+Z the schedule: /, ''));
  assert.deepEqual([said[0], said[2]], [late.left, 'nothing to move']);
  assert.match(said[1], /^moved the LaunchAgent \S+ to .*dispatch\.sh' --tick$/);
  assert.match(said[3], /^not moved \(launchctl print could not run: /);
  for (const argv of [[], ['--after-tick'], ['--after-tick', '--worktree', m.wt], ['--kick']]) assert.equal(main(argv, o), 2);
  assert.match(String(err.calls[0].arguments[0]), /^usage: node train\/schedule-move\.mjs --after-tick /);
}));

// protects: an --install that undoes the move, or puts a pinned product back on a script inside a folder git ignores (integration)
test('--install writes what the worktree asks for on both platforms, the kept environment with it, and says why a pinned one keeps its script; --status prints it', () => {
  const files = { ...pinned(PIN), [`${systemPrefix()}train/dispatch.sh`]: '#!/bin/sh\n' };
  const linux = world({ files });
  const cron = crontabOf(path.join(linux.at, 'cron'), '');
  linux.env.DISPATCH_CRONTAB = cron.bin;
  const { c, script } = placedAt(linux);
  const line = (/** @type {string[]} */ program) => `${scheduleLine({ schedule: scheduleOf('shop'), env: "RT_OWNERS='a b'", program, log: c.cronLog, deployment: 'shop' })}\n`;
  cron.put(line(script));
  fs.rmSync(launcherAt(linux.home));
  assert.ok(install(c, runner, { processOnly: [] }).includes(`== the schedule runs ${script[0]}, not rt tick: the launcher is not in `));
  assert.equal(cron.read(), line(script));
  putLauncher(linux.home);
  assert.ok(!install(c, runner, { processOnly: [] }).includes('not rt tick'));
  assert.equal(cron.read(), line(linux.forms.launcher));
  assert.ok(status(c, runner).startsWith(`== installed: ${line(linux.forms.launcher).trim().replace("'a b'", '…')}\n`), status(c, runner));

  onMac(() => {
    const m = mac({ files });
    const { c: at } = placedAt(m);
    install(at, m.where.run, { processOnly: [] });
    const now = readAgent(m.text());
    assert.deepEqual([now?.program, now?.minutes, now?.env?.RT_OWNERS, now?.log], [m.forms.launcher, minutesOf(scheduleOf('shop')), 'a & b', at.cronLog]);
    assert.match(status(at, m.where.run), /^== installed: LaunchAgent \S+ \(loaded\)/);
  });
});

/** Each reader's deployment and worktree of one machine's schedule. @param {ReturnType<typeof world>} w @param {string} text the schedule as the dispatcher reads it */
function readers(w, text) {
  const system = path.join(w.wt, SYSTEM_FOLDER);
  const project = discover({ home: w.home, env: w.env, run: /** @type {any} */ ((/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'git' || cmd === w.env.DISPATCH_CRONTAB ? runner(cmd, args) : { status: 1, stdout: '', stderr: '' })) }).projects.find((p) => p.from === 'schedule');
  const dog = scheduledLine('shop', { home: w.home, env: w.env });
  const tw = spawnSync('bash', [path.join(systemRoot(), 'train/watch/tw'), '-l'], { encoding: 'utf8', env: w.env });
  const seen = {
    discovery: [project?.deployment, project?.checkout, project?.system],
    systems: ['shop', w.wt, dispatcherSystems(text)[0]],
    watchdog: [dog?.deployment, dog?.checkout, dog?.system],
    tw: [tw.stdout.split('\t')[1], w.wt, tw.stdout.trim().split('\t')[2]?.replace('/train/watch/train-watch', '')],
  };
  for (const [reader, row] of Object.entries(seen)) assert.deepEqual(row, ['shop', w.wt, system], `${reader}: ${text}${tw.stderr}`);
}

// protects: [2765-6db9a6] a moved deployment gone from the hub, its watchdog or its tab, or shown under another folder (process)
test('deployment discovery, the watchdog and tw name the same deployment and worktree before and after the move, on Linux and on macOS', () => {
  const lay = { ...pinned(PIN), 'rational-trains/train/watch/train-watch': '#!/bin/sh\n' };
  const checkedOut = (/** @type {string} */ wt) => {
    git(wt, 'init', '-q', '-b', 'main');
    fs.chmodSync(path.join(wt, 'rational-trains/train/watch/train-watch'), 0o755);
  };
  const linux = world({ files: lay });
  checkedOut(linux.wt);
  const cron = crontabOf(path.join(linux.at, 'cron'), `${scheduleLine({ schedule: scheduleOf('shop'), env: 'A=1', program: linux.forms.script, log: '/l', deployment: 'shop' })}\n`);
  linux.env.DISPATCH_CRONTAB = cron.bin;
  readers(linux, cron.read());
  assert.match(String(followKind(linux.where)), /^moved /);
  assert.equal(/** @type {any} */ (readScheduleLine(cron.read().trim())).launcher, launcherAt(linux.home));
  readers(linux, cron.read());

  onMac(() => {
    const m = mac({ files: lay });
    checkedOut(m.wt);
    fs.writeFileSync(m.at('bin/plutil'), `#!${process.execPath}\nconst t = require('fs').readFileSync(process.argv[7], 'utf8');\nconst m = /<key>ProgramArguments<\\/key>\\s*<array>([^]*?)<\\/array>/.exec(t);\nconst plain = (w) => w.replace(/&apos;/g, "'").replace(/&amp;/g, '&');\nconsole.log(JSON.stringify([...m[1].matchAll(/<string>([^<]*)</g)].map((w) => plain(w[1]))));\n`, { mode: 0o755 });
    const text = () => readSchedule({ home: m.home, crontab: 'none' });
    readers(m, text());
    assert.match(String(followKind(m.where)), /^moved /);
    assert.match(text(), /rt tick --checkout /);
    readers(m, text());
  });
});
