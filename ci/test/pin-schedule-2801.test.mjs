// @ts-check
// The nightly jobs an update writes, the push of a night whose release is not laid, and the PATH and the worktree the dispatcher's
// schedule is read by. Every machine tool is a stand-in, first on this process's PATH and on each child's.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../../lib/config.mjs';
import { renderBuild } from '../cloud-checkout.mjs';
import { TEST_REAL_HOME } from '../../lib/env-names.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { migrate, TAG as NIGHT_TAG } from '../../lib/test-executor/schedule.mjs';
import { runner } from '../../lib/command-result.mjs';
import { config, kick } from '../../train/dispatch-kick.mjs';
import { install, lockOf, placesOf, staleLine } from '../../train/dispatch-cron.mjs';
import { scheduleOf } from '../../lib/schedule.mjs';
import { followed } from '../../train/schedule-move.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';
import { lineRunsIn, scheduleLine } from '../../train/watch/schedule-line.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';
import { toolsWithoutNode } from './fixtures/node-archive.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-schedule-2801-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const scratch = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
/** @param {string} file @param {string} text */
const tool = (file, text) => (putAll(path.dirname(file), { [`${path.basename(file)}.sh`]: text }), fs.renameSync(`${file}.sh`, file));

const [BIN, CALLED] = [path.join(dir, 'bin'), path.join(dir, 'called')];
const STOOD_IN = ['systemctl', 'loginctl', 'launchctl', 'crontab', 'gcloud', 'curl', 'tmux'];
for (const name of STOOD_IN) tool(path.join(BIN, name), `#!/bin/sh\necho ${name} >> '${CALLED}'\nexit 1\n`);
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;
process.env.RT_PLATFORM_STANDIN = 'linux';
for (const name of STOOD_IN) {
  spawnSync(name);
  assert.equal(read(CALLED).trimEnd().split('\n').at(-1), name, `the stand-in ${name} is the one called`);
}

const SCRIPT = path.join(systemRoot(), 'ci/coverage-daily.sh');
const [COVERAGE, TRAIN] = ['rt-coverage-daily', 'rt-nightly-train'];

/** A machine whose project holds the jobs `held` and whose own crontab holds `line`. @param {{ held: string[], line?: string, env?: NodeJS.ProcessEnv }} o */
function nights({ held, line = '', env: more = {} }) {
  const at = scratch('nights');
  const [bin, log, tab] = ['bin', 'log', 'tab'].map((name) => path.join(at, name));
  putAll(at, { log: '', tab: line, ...Object.fromEntries(held.map((job) => [`saved.${job}`, '{}'])) });
  tool(path.join(bin, 'gcloud'), `#!/usr/bin/env bash
case "$*" in 'scheduler jobs describe '*) [ -f '${at}/saved.'"$4" ] || { echo 'NOT_FOUND: no job' >&2; exit 1; } ;; esac
mark='Nightly [rt-deployment: first]'
case "$*" in
  *'json(description,state)'*) printf '{"description":"%s","state":"ENABLED"}\\n' "$mark" ;;
  *'value(description)'*) echo "$mark" ;;
  *'value(httpTarget.body)'*) base64 < '${at}/saved.'"$4" | tr -d '\\n' ;;
  'scheduler jobs update http '* | 'scheduler jobs create http '*) echo "wrote $5" >> '${log}'; prev=; for a in "$@"; do [ "$prev" = --message-body-from-file ] && cp "$a" '${at}/saved.'"$5"; prev=$a; done ;;
  'scheduler jobs pause '*) echo "paused $4" >> '${log}' ;;
  'scheduler jobs delete '*) echo "deleted $4" >> '${log}'; rm '${at}/saved.'"$4" ;;
  *) exit 1 ;;
esac
`);
  tool(path.join(bin, 'crontab'), `#!/bin/sh\nif [ "$1" = -l ]; then exec cat '${tab}'; fi\nexec cat > '${tab}'\n`);
  const env = { ...process.env, [TEST_REAL_HOME]: undefined, HOME: at, RT_DEPLOYMENT: '', PATH: `${bin}${path.delimiter}${process.env.PATH}`, DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_GCP_PROJECT: 'example-project', ...more };
  const taken = () => {
    const lines = read(log).split('\n').filter(Boolean);
    fs.writeFileSync(log, '');
    return lines;
  };
  const verbRun = (/** @type {string} */ verb, /** @type {string} */ executor) => spawnSync('bash', [SCRIPT, verb], { env: { ...env, RT_TEST_EXECUTOR: executor }, encoding: 'utf8' });
  return {
    taken,
    tab: () => read(tab),
    update: (/** @type {string} */ executor) => migrate({ settings: loadSettings({ env: { ...env, RT_TEST_EXECUTOR: executor } }), env: { ...env, RT_TEST_EXECUTOR: executor }, run: runner, crontab: env.DISPATCH_CRONTAB }),
    byHand: (/** @type {string} */ verb, /** @type {string} */ executor) => {
      const r = verbRun(verb, executor);
      assert.equal(r.status, 0, r.stderr);
    },
    refused: (/** @type {string} */ verb) => {
      const r = verbRun(verb, 'local');
      assert.equal(r.status, 1, r.stdout);
      return r.stderr;
    },
  };
}
const nightLine = (/** @type {string} */ kind) => `0 3 * * * PATH=/usr/bin node /x/lib/test-executor/schedule.mjs --run ${kind} >> /x.log 2>&1  ${NIGHT_TAG}\n`;

// protects: main's coverage run twice a night, by another machine's crontab and by a job the update made beside it (process)
test("[2801-8f5661] the update writes the jobs the cloud holds: the train's alone makes no coverage job, both are written as both", () => {
  const alone = nights({ held: [TRAIN] });
  assert.match(alone.update('cloud-build'), new RegExp(`== ${TRAIN}: updated`));
  assert.deepEqual(alone.taken(), [`wrote ${TRAIN}`]);
  const both = nights({ held: [COVERAGE, TRAIN] });
  both.update('cloud-build');
  assert.deepEqual(both.taken(), [`wrote ${COVERAGE}`, `wrote ${TRAIN}`]);
});

/** The two verbs the update names where this machine's executor is not Cloud Build: in place, and to this crontab. @param {string} said */
const named = (said) => /run RT_TEST_EXECUTOR=cloud-build bash \S+ ([\w-]+).*, run bash \S+ ([\w-]+) by hand$/.exec(said)?.slice(1) ?? assert.fail(said);

// protects: a command the update tells a person to run making the coverage night the update itself does not (process)
test("[2801-8f5661] the commands named for the train's job alone write that job, or move that night, and leave the coverage to whoever runs it", () => {
  const m = nights({ held: [TRAIN] });
  assert.deepEqual(named(m.update('local')), ['schedule-train', 'schedule-train']);
  m.byHand('schedule-train', 'cloud-build');
  assert.deepEqual([m.taken(), m.tab()], [[`wrote ${TRAIN}`], '']);
  m.byHand('schedule-train', 'local');
  assert.deepEqual([m.taken(), m.tab().includes(' --run train >> '), m.tab().split('\n').length], [[`deleted ${TRAIN}`], true, 2]);
  assert.match(m.update('local'), /the crontab line is already there/);
  m.update('cloud-build');
  assert.deepEqual([m.taken(), m.tab()], [[`wrote ${TRAIN}`], ''], "this machine's own train line goes back as the train's job alone");

  const beside = nights({ held: [COVERAGE], line: `# ${nightLine('train')}` });
  const said = beside.update('local');
  assert.deepEqual(named(said), ['schedule', 'schedule-train']);
  assert.match(said, /as that line is off, pauses the train's job;/);
  beside.update('cloud-build');
  assert.deepEqual(beside.taken(), [`wrote ${COVERAGE}`, `wrote ${TRAIN}`, `paused ${TRAIN}`]);

  const other = nights({ held: [TRAIN], line: nightLine('coverage') });
  other.byHand('schedule-train', 'cloud-build');
  assert.deepEqual([other.taken(), other.tab()], [[`wrote ${TRAIN}`], nightLine('coverage')], "the coverage night's line stays");

  for (const [off, paused] of /** @type {const} */ ([['', []], ['# ', [`paused ${TRAIN}`]]])) {
    const shared = nights({ held: [], line: `${off}${nightLine('night')}` });
    shared.byHand('schedule-train', 'cloud-build');
    assert.deepEqual([shared.taken(), shared.tab()], [[`wrote ${TRAIN}`, ...paused], `${off}${nightLine('coverage')}`], 'a line of both nights keeps the coverage night');
  }
  for (const [had, verb, runs] of [['coverage', 'schedule-train', 'the coverage night'], ['night', 'schedule-train', 'both nights'], ['train', 'schedule-coverage', 'the train night']]) {
    const here = nights({ held: [COVERAGE, TRAIN], line: nightLine(had) });
    assert.match(here.refused(verb), new RegExp(`^!! this machine's crontab line runs ${runs}, .*nothing was changed; coverage-daily\\.sh schedule lays one line for both`));
    assert.deepEqual([here.taken(), here.tab()], [[], nightLine(had)]);
  }
  const untested = nights({ held: [TRAIN], env: { RT_TEST_COMMAND: 'none', RT_SYSTEM_LANES: 'skip' } });
  assert.match(untested.update('cloud-build'), /no tests: the train's nightly job has nothing to run/);
  assert.deepEqual(untested.taken(), []);
});

/** @typedef {{ steps: { id: string, entrypoint: string, args: string[], secretEnv?: string[] }[], availableSecrets: { secretManager: { env: string }[] } }} Build */
/** @param {string} file @returns {Build} */
const body = (file) => JSON.parse(renderBuild(read(path.join(systemRoot(), 'ci', file)), loadConfig({ root: null, env: NAMES_ENV })));

/** A build's lay step as Cloud Build runs it, over a clone that holds `files`: the installer that curl gives it lays nothing. @param {Build} build @param {Record<string, string>} files @param {{ online?: boolean }} [o] */
function layStep(build, files, { online = true } = {}) {
  const ws = scratch('ws');
  putAll(ws, { commit: 'abc12345\n', branch: 'train/1.2.3\n', 'src/rational-trains/ci/x': '', ...Object.fromEntries(Object.entries(files).map(([rel, text]) => [`src/${rel}`, text])) });
  tool(path.join(ws, 'bin/curl'), `#!/usr/bin/env bash
while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; -K) to=$(cat "$2"); shift ;; esac; shift; done
if [ -n "\${to:-}" ]; then printf '%s | %s' "$to" "$(cat)" >> '${ws}/pushes'; echo >> '${ws}/pushes'; exit ${online ? 0 : 6}; fi
echo 'echo "the installer sees \${NTFY_TOPIC-no topic}"; exit 1' > "$out"
`);
  const step = build.steps.find((s) => s.id === 'lay') ?? assert.fail('a lay step');
  const args = step.args.map((text) => text.replace(/(?<!\$)\$BUILD_ID/g, 'b-2801').replaceAll('$$', () => '$').replaceAll('/workspace', ws));
  const secrets = Object.fromEntries((step.secretEnv ?? []).map((name) => [name, `secret-${name}`]));
  const r = spawnSync(step.entrypoint, args, { cwd: ws, env: { ...process.env, PATH: `${ws}/bin${path.delimiter}${process.env.PATH}`, ...secrets }, encoding: 'utf8' });
  return { status: r.status, said: r.stdout + r.stderr, pushes: read(path.join(ws, 'pushes')).split('\n').filter(Boolean) };
}
/** Each secret a step asks for that the build does not name: Cloud Build refuses such a build whole. @param {Build} build */
const undeclared = (build) => build.steps.flatMap((s) => s.secretEnv ?? []).filter((name) => !build.availableSecrets.secretManager.some((s) => s.env === name));
const PIN = { release: '0.9.7', manifest: '0'.repeat(64), source: 'example-owner/example-system' };

// protects: a wrong pin that stops every night in silence, or a push that names no release (process)
test('[2801-9e3a07] a night whose release is not laid pushes once, by its name, and ends red; one with no pin pushes nothing', () => {
  for (const [file, on] of [['coverage-daily-build.json', 'coverage-daily red on main abc12345'], ['nightly-train-build.json', 'nightly-train red on train/1.2.3 abc12345']]) {
    const build = body(file);
    assert.deepEqual(undeclared(build), []);
    const red = layStep(build, pinned(PIN));
    assert.deepEqual([red.status, red.pushes], [1, [`url = "https://ntfy.sh/secret-NTFY_TOPIC" | ${on}: release 0.9.7, which rational-trains.pin names, is not laid, so no test ran; the log of build b-2801 says why`]], red.said);
    assert.match(red.said, /the installer sees no topic\n/);
    const offline = layStep(build, pinned(PIN), { online: false });
    assert.equal(offline.status, 1);
    assert.match(offline.said, /== the push did not go out \(curl exit 6\): the build stays red\n/);
    const copy = layStep(build, {});
    assert.deepEqual([copy.status, copy.pushes, copy.said], [0, [], '']);
  }
});

// protects: the journal's own night refused whole by Cloud Build, for a secret its project does not hold (process)
test('[2801-9e3a07] the journal-only body asks for the deploy key alone, and its failed lay ends red with no push', () => {
  const at = scratch('sent');
  tool(path.join(at, 'bin/gcloud'), '#!/bin/sh\n[ "$1 $2" = "auth print-access-token" ] && echo t\nexit 0\n');
  tool(path.join(at, 'bin/curl'), `#!/usr/bin/env bash\nwhile [ "$1" != --data-binary ]; do shift; done\ncp "\${2#@}" '${at}/sent.json'\necho '{"metadata":{"build":{"id":"b-2801"}}}'\n`);
  const r = spawnSync('bash', [SCRIPT, 'run'], { env: { ...process.env, PATH: `${at}/bin${path.delimiter}${process.env.PATH}`, RT_TEST_COMMAND: 'none', RT_SYSTEM_LANES: 'skip' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const build = /** @type {Build} */ (JSON.parse(read(path.join(at, 'sent.json'))));
  assert.deepEqual([build.availableSecrets.secretManager.map((s) => s.env), undeclared(build)], [['DEPLOY_KEY'], []]);
  const red = layStep(build, pinned(PIN));
  assert.deepEqual([red.status, red.pushes], [1, []], red.said);
  assert.match(red.said, /release 0\.9\.7, which rational-trains\.pin names, is not laid: nothing else runs\n/);
});

const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const DISPATCH = `${systemPrefix()}train/dispatch.sh`;

/** The deployment `shop`, its product pinned, its dispatcher's worktree, and a HOME with the pinned release and the launcher. No Node is laid. */
function deployment() {
  const at = scratch('shop');
  const [home, repo, wt, tab] = ['home', 'product', 'rt-dispatcher-shop', 'tab'].map((name) => path.join(at, name));
  const pin = installRelease(home, '0.9.1');
  tool(path.join(home, '.local/bin/rt'), read(path.join(systemRoot(), 'bin/rt')));
  putAll(repo, { ...pinned(pin), 'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRODUCT_LABEL=shop\n', [DISPATCH]: '#!/bin/sh\n' });
  fs.appendFileSync(path.join(repo, '.gitignore'), 'rational-trains.env\n');
  git('init', '-q', '-b', 'main', repo);
  git('-C', repo, 'add', '-Af');
  git('-C', repo, 'commit', '-qm', 'pinned');
  git('-C', repo, 'worktree', 'add', '-q', '--detach', wt);
  putAll(repo, { 'rational-trains.env': 'RT_DEPLOYMENT=shop\n' });
  tool(path.join(at, 'crontab'), `#!/bin/sh\nif [ "$1" = -l ]; then exec cat '${tab}'; fi\nexec cat > '${tab}'\n`);
  const env = /** @type {NodeJS.ProcessEnv} */ ({ PATH: process.env.PATH, HOME: home, USER: 'test', RT_DEPLOYMENT: 'shop', RT_CLAUDE_ACCOUNTS: 'main=~/.claude', DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(at, 'crontab') });
  const forms = { script: [path.join(wt, DISPATCH), '--tick'], launcher: [path.join(home, '.local/bin/rt'), 'tick', '--checkout', wt] };
  const line = (/** @type {string[]} */ program, own = '') => scheduleLine({ schedule: scheduleOf('shop'), env: own, program, log: path.join(home, '.claude/logs/dispatcher-shop.cron.log'), deployment: 'shop' });
  return { at, home, repo, wt, env, forms, line, tab: () => read(tab), put: (/** @type {string[]} */ ...lines) => fs.writeFileSync(tab, `${lines.join('\n')}\n`) };
}

// protects: a right schedule called stale for good, kept by the uninstall it was named to, its worktree left open to removal (integration)
test('[2801-ceb556] with trailing slashes in DISPATCH_WORKTREE the status, the lock step and the uninstall take either form of the line for theirs', () => {
  for (const form of /** @type {const} */ (['script', 'launcher'])) {
    for (const slashes of ['/', '//']) {
      const w = deployment();
      const env = { ...w.env, DISPATCH_WORKTREE: `${w.wt}${slashes}` };
      const places = placesOf({ env, home: w.home, checkout: () => w.repo, deployment: 'shop' });
      assert.deepEqual([places.worktree, places.newWorktree], [w.wt, w.wt]);
      const line = w.line(w.forms[form]);
      w.put(line);
      assert.equal(staleLine({ ...Object.fromEntries(['worktree', 'cronLog', 'deployment'].map((k) => [k, /** @type {any} */ (places)[k]])), home: w.home }, [line]), null, form);
      for (const seen of [line, `# ${line}`]) assert.deepEqual([lineRunsIn(seen, `${w.wt}${slashes}`), lineRunsIn(seen, `${w.wt}-2${slashes}`)], [true, false], seen);

      /** @type {string[]} */
      const said = [];
      const run = /** @type {any} */ ((/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (cmd === 'gh' ? { status: 1, stdout: '', stderr: 'stood in\n', error: null } : runner(cmd, args, o)));
      uninstall(['--root', w.repo, '--dry-run'], /** @type {any} */ ({ env, home: w.home, run, say: (/** @type {string} */ l) => said.push(l.trim()) }));
      assert.ok(said.includes("would remove the dispatcher's schedule line"), said.join('\n'));

      const locked = MACHINE['dispatcher-lock']({ home: w.home, deployment: 'shop', env: { ...env, RT_PRODUCT_ROOT: w.repo }, run: /** @type {any} */ (runner) });
      assert.match(String(locked), /^locked the dispatcher's worktree against removal/);
      assert.match(String(lockOf(runner, w.repo, w.wt)), /shop/);
    }
  }
});

const TOOLS = path.join(dir, 'tools');
toolsWithoutNode(TOOLS);
fs.mkdirSync(path.join(dir, 'node'));
fs.symlinkSync(process.execPath, path.join(dir, 'node/node'));
const WITH_NODE = `${path.join(dir, 'node')}:${TOOLS}`;

/** What a kick of `w` starts, and on which PATH. @param {ReturnType<typeof deployment>} w */
function kicked(w) {
  /** @type {{ words: string[], PATH: string | undefined }[]} */
  const started = [];
  const r = kick(config(w.env), { start: (/** @type {string[]} */ words, /** @type {NodeJS.ProcessEnv} */ env) => (started.push({ words, PATH: env.PATH }), 4242) });
  return { ...started[0], text: r.text };
}

// protects: a kick that says a tick runs where the launcher finds no Node, so the next train waits for the schedule (process)
test("[2801-3ffc7c] a kick runs on the schedule's PATH: the launcher where it finds a Node there, the worktree's script where it finds none", () => {
  const w = deployment();
  const kicks = (/** @type {string[]} */ ...lines) => (w.put(...lines), kicked(w));
  const { script, launcher } = w.forms;
  for (const lines of [[w.line(script, `PATH=${TOOLS}`)], [`PATH=${TOOLS}`, w.line(script)]]) {
    const { words, PATH } = kicks(...lines);
    assert.deepEqual([words, PATH], [script, TOOLS], lines.join('\n'));
  }
  for (const lines of [[w.line(launcher, `PATH=${WITH_NODE}`)], [`PATH=${WITH_NODE}`, w.line(launcher)], [`PATH=${TOOLS}`, w.line(launcher, `A=1 PATH=${WITH_NODE}`)]]) {
    const { words, PATH } = kicks(...lines);
    assert.deepEqual([words, PATH], [launcher, WITH_NODE], lines.join('\n'));
  }
  assert.equal(kicks(w.line(launcher)).PATH, '/usr/bin:/bin');

  fs.rmSync(script[0]);
  const none = kicks(w.line(script, `PATH=${TOOLS}`));
  assert.deepEqual([none.words, none.text.startsWith(`no tick kicked: ${script[0]} is not there to run, nor can the launcher that lays it: on the schedule's PATH, ${TOOLS}, rt has no Node to start on (`)], [undefined, true], none.text);
});

// protects: a schedule moved to rt tick on a Node that cron's own PATH hides, so no tick ever runs again (process)
test("[2801-48ee98] a line moves by the PATH cron gives it: the last PATH= above it, unless it sets its own, in the activation and in --install alike", () => {
  const w = deployment();
  const { script, launcher } = w.forms;
  const where = { home: w.home, deployment: 'shop', worktree: w.wt, env: w.env };
  const c = { ...placesOf({ env: w.env, home: w.home, checkout: () => w.repo, deployment: 'shop' }), worktree: w.wt, newWorktree: w.wt, repo: w.repo, home: w.home, env: w.env, deployment: 'shop', crontab: w.env.DISPATCH_CRONTAB };
  /** @type {[string, (command: string[]) => string[], 'moves' | 'stays'][]} */
  const cases = [
    ['no Node on the one above', (p) => [`PATH=${TOOLS}`, w.line(p)], 'stays'],
    ['a Node on the one above', (p) => [`PATH=${WITH_NODE}`, w.line(p)], 'moves'],
    ['quoted, with spaces', (p) => [` "PATH" = "${WITH_NODE}" `, w.line(p)], 'moves'],
    ['the last above wins', (p) => [`PATH=${WITH_NODE}`, `PATH=${TOOLS}`, w.line(p)], 'stays'],
    ['one below is not its own', (p) => [`PATH=${TOOLS}`, w.line(p), `PATH=${WITH_NODE}`], 'stays'],
    ['a comment and another name are none', (p) => [`PATH=${TOOLS}`, `# PATH=${WITH_NODE}`, `MY_PATH=${WITH_NODE}`, w.line(p)], 'stays'],
    ["the job's own wins", (p) => [`PATH=${TOOLS}`, w.line(p, `PATH=${WITH_NODE}`)], 'moves'],
    ["the job's own, last", (p) => [w.line(p, `PATH=${WITH_NODE} PATH=${TOOLS}`)], 'stays'],
    ["the job's own, for the shell to expand", (p) => [`PATH=${WITH_NODE}`, w.line(p, `PATH="$HOME/bin:${TOOLS}"`)], 'stays'],
  ];
  for (const [name, lines, want] of cases) {
    const wanted = `${lines(want === 'moves' ? launcher : script).join('\n')}\n`;
    w.put(...lines(script));
    const r = followed(where);
    assert.deepEqual([w.tab(), r?.left], [wanted, want === 'stays'], `${name}: ${r?.line}`);
    w.put(...lines(script));
    const said = install(c, runner, { processOnly: [] });
    assert.deepEqual([w.tab(), said.includes('not rt tick: ')], [wanted, want === 'stays'], `--install, ${name}: ${said}`);
  }

  w.put(`PATH=${TOOLS}`);
  install(c, runner, { processOnly: [] });
  assert.equal(w.tab(), `PATH=${TOOLS}\n${w.line(script)}\n`, 'a new line goes last, under every PATH=');
});

// protects: a kick on another PATH than cron's own tick, or a move on a Node that is not on it, for a line whose PATH the shell expands (process)
test("[2801-48ee98] [2801-3ffc7c] a PATH the shell expands is expanded as cron's is, over the crontab's own, for the move and for the kick", (t) => {
  const w = deployment();
  const { script, launcher } = w.forms;
  const where = { home: w.home, deployment: 'shop', worktree: w.wt, env: w.env };
  const lines = (/** @type {string[]} */ command, own = 'N=node PATH="$HOME/my 50\\% $N:$PATH"') => [`PATH=${TOOLS}`, w.line(command, own)];
  const PATH = `${w.home}/my 50% node:${TOOLS}`;
  w.put(...lines(script));
  assert.ok(followed(where)?.line.includes(`on the schedule's PATH, ${PATH}, rt has no Node to start on`), followed(where)?.line);
  assert.deepEqual([kicked(w).words, kicked(w).PATH], [script, PATH]);

  fs.mkdirSync(path.join(w.home, 'my 50% node'));
  fs.symlinkSync(process.execPath, path.join(w.home, 'my 50% node/node'));
  assert.match(String(followed(where)?.line), /^moved the crontab line/);
  assert.equal(w.tab(), `${lines(launcher).join('\n')}\n`);
  assert.deepEqual([kicked(w).words, kicked(w).PATH], [launcher, PATH]);

  process.env.SESSION_2801 = path.dirname(process.execPath);
  t.after(() => delete process.env.SESSION_2801);
  w.put(...lines(script, 'PATH="$SESSION_2801:$PATH"'));
  assert.ok(followed(where)?.line.includes(`on the schedule's PATH, :${TOOLS}, rt has no Node`), "never this session's variables");
  w.put(`SESSION_2801 = "${path.join(dir, 'node')}"`, ...lines(script, 'PATH="$SESSION_2801:$PATH"'));
  assert.deepEqual([kicked(w).words, kicked(w).PATH], [launcher, WITH_NODE], "the crontab's own are cron's");

  w.put(...lines(launcher, 'PATH="${NONE:?not set}"'));
  assert.match(kicked(w).text, /^no tick kicked: the crontab line's PATH is not one sh can expand \(.*not set\)$/);
});
