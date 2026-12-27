// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { laidCheck, sha256 } from '../../lib/laid.mjs';
import { moveLaid } from '../../lib/lay-worktree.mjs';
import { PIN_FILE, pinText, readPin } from '../../lib/pin.mjs';
import { SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, readLedger } from '../../lib/update-migrations.mjs';
import { activationFile, readActivation } from '../../train/activate.mjs';
import { runner } from '../../train/command-result.mjs';
import { install } from '../../train/dispatch-cron.mjs';
import { BIN, deployed, dir, ENV_TEXT, failing, git, go, read } from './fixtures/activation-world.mjs';
import { pinned, putAll, releaseIn, unlayable } from './fixtures/laid-release.mjs';
import { filesOf, linkReleases, release, RELEASES } from './fixtures/pinned-releases.mjs';

/** @typedef {ReturnType<typeof machine>} Machine */

const FOLDER = `${SYSTEM_FOLDER}/`;
const [R0, R1, R2] = ['0.9.0', '0.9.1', '0.9.2'].map(release);

/** A product whose commits hold a copy of R0, a pin of R1, a pin of R2, and what no activation may take. */
const PRODUCT = (() => {
  const repo = path.join(dir, 'pinning');
  fs.cpSync(fileURLToPath(new URL('fixtures/blank-product', import.meta.url)), repo, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main', repo);
  const commit = (/** @type {string} */ name) => {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', name);
    git(repo, 'branch', name);
    return git(repo, 'rev-parse', 'HEAD');
  };
  fs.cpSync(path.join(RELEASES, '0.9.0', SYSTEM_FOLDER), path.join(repo, SYSTEM_FOLDER), { recursive: true });
  const copy = commit('copy');
  putAll(repo, { [PIN_FILE]: pinText(R0) });
  const both = commit('both');
  fs.rmSync(path.join(repo, SYSTEM_FOLDER), { recursive: true });
  /** @param {string} name @param {Record<string, string>} files */
  const pinning = (name, files) => (putAll(repo, files), commit(name));
  const pin1 = pinning('pin1', pinned(R1));
  const pin2 = pinning('pin2', pinned(R2));
  const digest = pinning('digest', pinned({ ...R2, manifest: 'f'.repeat(64) }));
  const absent = pinning('absent', pinned(unlayable('0.9.7')));
  const older = pinning('older', pinned(unlayable('0.8.12')));
  const malformed = pinning('malformed', { [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' });
  const shown = pinning('shown', { ...pinned(R2), '.gitignore': 'node_modules/\n' });
  return { repo, sys: SYSTEM_FOLDER, c0: copy, c1: pin1, copy, both, pin1, pin2, digest, absent, older, malformed, shown };
})();
const VERSIONS = { [PRODUCT.copy]: '0.9.0', [PRODUCT.both]: '0.9.0', [PRODUCT.pin1]: '0.9.1', [PRODUCT.pin2]: '0.9.2' };

/** A deployment of it, its release laid as the last activation left it, over the releases this file installed. @param {string} installed @param {string} at origin/main's */
function machine(installed, at) {
  const m = deployed(PRODUCT, { installed, at, migrated: VERSIONS[installed] });
  const versions = linkReleases(m.home);
  const inWt = (/** @type {string[]} */ args) => runner('git', ['-C', m.wt, ...args]);
  if (installed !== PRODUCT.both) moveLaid(m.wt, installed, inWt, { home: m.home, log: () => {} });
  return { ...m, at, versions, inWt };
}

/** The worktree's commit, whether its folder is a release whole, which releases it holds files of, and git's status. @param {Pick<Machine, 'wt' | 'head'>} m */
function stateOf(m) {
  const pin = git(m.wt, 'ls-files', SYSTEM_FOLDER) ? null : readPin(m.wt);
  const lib = path.join(m.wt, SYSTEM_FOLDER, 'lib');
  return { head: m.head(), folder: pin ? laidCheck(m.wt, pin).state : 'a copy', only: fs.existsSync(lib) ? fs.readdirSync(lib).filter((f) => f.startsWith('only-')) : [], status: git(m.wt, 'status', '--porcelain') };
}
/** @param {string} sha */
const whole = (sha) => ({ head: sha, folder: [PRODUCT.copy, PRODUCT.both].includes(sha) ? 'a copy' : 'ok', only: [`only-${VERSIONS[sha]}.mjs`], status: '' });

/** This machine's own copy of the releases, with one file of `version` damaged: it is there, so nothing is fetched, and it cannot be laid. @param {Machine} m @param {string} version @returns {() => void} the mending */
function damage(m, version) {
  fs.unlinkSync(m.versions);
  fs.cpSync(RELEASES, m.versions, { recursive: true });
  const file = path.join(m.versions, version, SYSTEM_FOLDER, 'README.md');
  const was = fs.readFileSync(file);
  fs.appendFileSync(file, 'damaged\n');
  return () => fs.writeFileSync(file, was);
}
const watchdogOf = (/** @type {string} */ system) => read(path.join(system, 'train', 'watchdog.sh'));
const installedWatchdog = (/** @type {Machine} */ m) => read(path.join(m.home, '.local', 'lib', 'rt-train', 'watchdog.sh'));
/** Every file of the machine's HOME but its releases and the activation's own record and locks. @param {Machine} m */
const live = (m) => filesOf(m.home).filter((rel) => !/(?:^|\/)(?:activation\.(?:json|lock)|dispatch-tick\.lock)$|^\.local\/share\/rational-trains\//.test(rel)).map((rel) => `${rel} ${sha256(fs.readFileSync(path.join(m.home, rel)))}`);
const releaseLines = (/** @type {{ lines: string[] }} */ r) => r.lines.filter((l) => l.startsWith('the release: '));

// protects: [2762-56fe6c] a tick that reads a pinned main as no system, or switches to a commit with no factory in it (integration)
test('a tick moves a committed copy to a pin commit: the release is laid, nothing of the copy is left, and the record names it', () => {
  const m = machine(PRODUCT.copy, PRODUCT.pin1);
  const r = go(m, { caller: 'tick', inTick: true, smoke: null });
  assert.deepEqual([r.code, r.state, r.version, r.sha, r.from?.version], [0, 'activated', '0.9.1', PRODUCT.pin1, '0.9.0'], r.text);
  assert.deepEqual(stateOf(m), whole(PRODUCT.pin1));
  const record = readActivation(m.home, null);
  assert.deepEqual([record?.version, record?.sha, record?.failed], ['0.9.1', PRODUCT.pin1, undefined]);
  assert.equal(installedWatchdog(m), watchdogOf(path.join(RELEASES, '0.9.1', SYSTEM_FOLDER)));
  const next = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([next.state, releaseLines(next)], ['current', []], next.text);
});

// protects: [2762-13e9cd] the old release run under the new pin, since git changes nothing in an ignored folder between two pin commits (integration)
test('from one pin to the next the machine step runs from the new release', () => {
  const m = machine(PRODUCT.pin1, PRODUCT.pin2);
  /** @type {(string | null)[]} */
  const ran = [];
  const intercept = (/** @type {string} */ _cmd, /** @type {string[]} */ args) => (args.includes('--machine') && ran.push(args[0].startsWith(`${m.wt}/`) ? read(path.join(path.dirname(args[0]), '..', 'VERSION')) : args[0]), null);
  const r = go(m, { caller: 'tick', inTick: true, intercept });
  assert.deepEqual([r.state, r.from?.version, ran], ['activated', '0.9.1', ['0.9.2\n']], r.text);
  assert.deepEqual(stateOf(m), whole(PRODUCT.pin2));
  assert.equal(installedWatchdog(m), watchdogOf(path.join(RELEASES, '0.9.2', SYSTEM_FOLDER)));
});

const REFUSED = { status: 128, stdout: '', stderr: "fatal: Unable to create 'index.lock': File exists.\n" };

/** @typedef {{ step: string, stop: (m: Machine) => { o?: Parameters<typeof go>[1], mend?: () => void } }} Stop */
/** What stops an activation after the switch has begun. @type {Record<string, Stop>} */
const STOPS = {
  'a refused checkout': { step: 'switch', stop: () => ({ o: { intercept: (cmd, args) => (cmd === 'git' && args.includes('checkout') ? REFUSED : null) } }) },
  'a release that cannot be laid': {
    step: 'switch',
    stop: (m) => {
      /** @type {(() => void)[]} */
      const mends = [];
      return { o: { during: () => void mends.push(damage(m, VERSIONS[m.at])) }, mend: () => mends.forEach((mend) => mend()) };
    },
  },
  'a failed machine step': { step: 'install', stop: () => ({ o: { intercept: failing('a stand-in failure') } }) },
  'a record that cannot be written': {
    step: 'record',
    stop: (m) => {
      fs.mkdirSync(activationFile(m.home, null), { recursive: true });
      return { mend: () => fs.rmdirSync(activationFile(m.home, null)) };
    },
  },
};
const { copy, both, pin1, pin2 } = PRODUCT;

for (const [said, from, to, caller] of /** @type {[string, string, string, 'tick' | 'check'][]} */ ([['copy to pin', copy, pin1, 'tick'], ['pin to pin', pin1, pin2, 'tick'], ['a pin beside a copy to pin', both, pin1, 'tick'], ['pin to copy, a rollback', pin1, copy, 'check']])) {
  // protects: [2762-f9252d] a failed switch that leaves the new release, half of one or none under the old commit, or files git calls local changes, so no tick runs again (integration)
  test(`${said}: after a failure at each step from the switch on, the previous release is whole and the next activation runs`, () => {
    for (const [name, { step, stop }] of Object.entries(STOPS)) {
      if (to === copy && name === 'a release that cannot be laid') continue;
      const m = machine(from, to);
      const { o = {}, mend = () => {} } = stop(m);
      const r = go(m, { caller, inTick: caller === 'tick', ...o });
      assert.deepEqual([r.code, r.state, r.step], [1, 'failed', step], `${name}: ${r.text}`);
      assert.deepEqual(stateOf(m), whole(from), name);
      assert.ok(r.lines.includes(`the dispatcher's worktree is back at ${from.slice(0, 8)}`), `${name}: ${r.text}`);
      assert.deepEqual([read(m.envFile), readLedger(ledgerFile(m.home, null)).migrated], [ENV_TEXT, VERSIONS[from]], name);
      if (step !== 'switch') assert.equal(installedWatchdog(m), watchdogOf(path.join(m.wt, SYSTEM_FOLDER)), `${name}: the previous release's own installer ran`);
      if (step !== 'record') {
        const record = readActivation(m.home, null);
        assert.deepEqual([record?.version, record?.sha, record?.failed?.version, record?.failed?.step], [VERSIONS[from], from, VERSIONS[to], step], name);
      }
      mend();
      const next = go(m, { caller, inTick: caller === 'tick' });
      assert.deepEqual([next.state, stateOf(m)], ['activated', whole(to)], `${name}: ${next.text}`);
    }
  });
}

/** The printed commands that take the worktree back by hand, run as a person runs them. @param {Machine} m @param {{ text: string }} r */
function byHand(m, r) {
  const command = /^the dispatcher's worktree is NOT back at [0-9a-f]{8} \(.*\): (git -C .*)$/m.exec(r.text)?.[1];
  assert.ok(command, r.text);
  fs.writeFileSync(path.join(BIN, 'rt'), `#!/bin/sh\nshift\nexec '${process.execPath}' '${path.join(systemRoot(), 'lib/lay.mjs')}' "$@"\n`, { mode: 0o755 });
  const ran = spawnSync('sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, HOME: m.home } });
  assert.equal(ran.status, 0, `${command}\n${ran.stderr}`);
  return command;
}

/** An activation whose checkout is refused, and whose own release cannot be laid again over a folder that lost a file; how to mend that release. @param {Machine} m */
function halfBack(m) {
  let mend = () => {};
  const r = go(m, { intercept: (cmd, args) => (cmd === 'git' && args.includes('checkout') ? (fs.rmSync(path.join(m.wt, SYSTEM_FOLDER, 'README.md')), (mend = damage(m, VERSIONS[m.installed])), REFUSED) : null) });
  assert.deepEqual([r.step, m.head(), stateOf(m).folder], ['switch', m.installed, 'differs'], r.text);
  return { r, mend };
}
const markOf = (/** @type {Machine} */ m) => /** @type {any} */ (readActivation(m.home, null))?.unfinished?.sha;
/** @param {Machine} m @param {string} sha */
const mainAt = (m, sha) => git(path.join(path.dirname(m.primary), 'origin.git'), 'update-ref', 'refs/heads/main', sha);

// protects: #2800 a worktree half way back at the release before told as whole once a later attempt fails, or main is there too (integration)
test('a release before that cannot be laid again stays unfinished through a red check and at its own commit, until it is laid', () => {
  const m = machine(pin1, pin2);
  const { mend } = halfBack(m);
  assert.equal(markOf(m), pin2);
  const red = go(m, { red: 'a check of the target' });
  assert.deepEqual([red.step, markOf(m)], ['check', pin2], red.text);
  mainAt(m, pin1);
  const same = go(m);
  assert.deepEqual([same.state, markOf(m)], ['failed', pin2], same.text);
  mend();
  const r = go(m);
  assert.deepEqual([r.state, readActivation(m.home, null)?.failed, markOf(m), stateOf(m)], ['current', undefined, undefined, whole(pin1)], r.text);
  assert.match(r.text, /^laid again by /m);
});

// protects: #2800 a rollback only a person may start, begun again by a tick from above its target (integration)
test('a tick begins no rollback again from the release above, and says that it is unfinished', () => {
  const m = machine(pin2, pin1);
  const { mend } = halfBack(m);
  const held = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([held.state, m.head(), markOf(m)], ['failed', pin2, pin1], held.text);
  assert.match(String(held.why), /a rollback is a person's/);
  mend();
  const r = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([r.state, markOf(m), stateOf(m)], ['none', undefined, whole(pin2)], r.text);
});

// protects: a rollback whose own release cannot be laid leaving no factory, the machine's files unrestored, or a line with no way out (integration)
test('a rollback that cannot lay the previous release keeps the new one whole, restores the files, and prints commands that finish it', () => {
  const m = machine(pin1, pin2);
  const before = [live(m), read(m.envFile)];
  let mend = () => {};
  const r = go(m, { during: () => (mend = damage(m, '0.9.1')), intercept: failing('a stand-in failure') });
  assert.deepEqual([r.code, r.step, readActivation(m.home, null)?.failed?.why], [1, 'install', 'a stand-in failure'], r.text);
  assert.deepEqual([stateOf(m), live(m), read(m.envFile)], [whole(pin2), ...before], r.text);
  assert.doesNotMatch(r.text, /laid again by|stays installed/, "the new release's installers did not run");
  assert.match(r.text, /^activation: FAILED at the machine step \(a stand-in failure\); the dispatcher's worktree is NOT back at 0\.9\.1 \([0-9a-f]{8}\)$/m);
  const installers = /^NOT laid again: the installers of 0\.9\.1 .*: cd (\S+) && (.*)$/m.exec(r.text);
  assert.deepEqual([installers?.[1], installers?.[2].split(' && ').map((c) => fs.existsSync(path.join(m.wt, c.split(' ')[1])))], [m.wt, [true, true, true]], r.text);
  mend();
  assert.equal(byHand(m, r), `git -C ${m.wt} checkout --detach ${pin1} && rt lay --root ${m.wt}`);
  assert.deepEqual(stateOf(m), whole(pin1));

  const n = machine(copy, pin1);
  const back = failing('a stand-in failure');
  const refused = go(n, { intercept: (cmd, args, o) => (cmd === 'git' && args.includes('checkout') && args.includes(copy) ? REFUSED : back(cmd, args, o)) });
  assert.deepEqual([refused.step, stateOf(n)], ['install', whole(pin1)], refused.text);
  const lock = path.join(git(n.wt, 'rev-parse', '--absolute-git-dir'), 'index.lock');
  fs.writeFileSync(lock, '');
  assert.throws(() => byHand(n, refused), /index\.lock/);
  assert.deepEqual(stateOf(n), whole(pin1), 'commands that git refuses take nothing away');
  fs.rmSync(lock);
  assert.equal(byHand(n, refused), `git -C ${n.wt} checkout --detach ${copy} && git -C ${n.wt} clean -fdx -- ${SYSTEM_FOLDER}`);
  assert.deepEqual(stateOf(n), whole(copy));

  const k = machine(copy, pin1);
  const edited = path.join(k.wt, 'package.json');
  const killed = go(k, {
    during: () => fs.appendFileSync(edited, 'mine\n'),
    intercept: (cmd, args) => (cmd === 'git' && args.includes('checkout') ? (fs.rmSync(path.join(k.wt, SYSTEM_FOLDER, 'README.md')), { status: null, stdout: '', stderr: 'killed' }) : null),
  });
  assert.match(killed.text, /is NOT back at [0-9a-f]{8} \(it has local changes, an edit or what a stopped git left: M package\.json\)/);
  byHand(k, killed);
  assert.deepEqual(stateOf(k), whole(copy));
  assert.match(git(k.wt, 'stash', 'show', '-p'), /^\+mine$/m, 'an edit made while it ran is kept');

  const half = machine(pin1, pin2);
  const { r: unseen, mend: mendHalf } = halfBack(half);
  assert.match(unseen.text, /is NOT back at [0-9a-f]{8} \(release 0\.9\.1 is not laid in /, 'git ignores the folder, so its status is clean');
  mendHalf();
  byHand(half, unseen);
  assert.deepEqual(stateOf(half), whole(pin1));
});

/** An activation of a commit it must not take: it stops at `step`, runs nothing of the candidate's and changes nothing live. @param {string} from @param {string} to @param {string} step @param {RegExp} why */
function refusedAt(from, to, step, why) {
  const m = machine(from, to);
  const before = [live(m), read(m.envFile)];
  /** @type {string[]} */
  const ran = [];
  const r = go(m, { intercept: (cmd, args) => (cmd !== 'git' && ran.push(args.join(' ')), null) });
  assert.deepEqual([r.code, r.step, ran, r.seen, r.did], [1, step, [], [], []], r.text);
  assert.match(String(r.why), why);
  assert.deepEqual([stateOf(m), live(m), read(m.envFile)], [whole(from), ...before]);
  assert.deepEqual([fs.existsSync(path.join(m.state, 'candidate')), readActivation(m.home, null)?.sha, readActivation(m.home, null)?.failed?.step], [false, from, step]);
}

// protects: [2762-21caa7] the code of a release nobody checked run by an activation, or a rollback's settings written before its release is there (integration)
test('a release that cannot be laid or is not the pin’s stops in the candidate, with none of its code run and nothing live changed', () => {
  refusedAt(copy, PRODUCT.absent, 'lay', /^release 0\.9\.7 is not laid in the candidate: release 0\.9\.7 is not installed on this machine, and /);
  refusedAt(pin1, PRODUCT.digest, 'lay', /^release 0\.9\.2 is not laid in the candidate: the installed release 0\.9\.2 is not the one rational-trains\.pin names: /);
  refusedAt(pin1, PRODUCT.older, 'lay', /^release 0\.8\.12 is not laid in the candidate: /);
});

// protects: [2762-17aeaa] a pin merged without its ignore line switched to, whose laid files every later tick refuses as local changes (integration)
test('a pin commit that does not ignore the folder, tracks a copy beside the pin, or does not read is refused before the switch', () => {
  refusedAt(copy, PRODUCT.shown, 'lay', /: git does not ignore rational-trains\/ in \S+, .*: add the line \/rational-trains\/ to its \.gitignore$/);
  refusedAt(pin1, PRODUCT.both, 'fetch', /^[0-9a-f]{12} holds rational-trains\.pin and tracks rational-trains\/ too, /);
  refusedAt(pin1, PRODUCT.malformed, 'fetch', /^rational-trains\.pin, line 1: RT_PIN_RELEASE is not /);
});

// protects: [2762-e49d73] a dispatcher whose folder was deleted or edited found current for good, with no code to tick with (integration)
test('an activation that finds the release current lays a deleted or edited folder again, and fails where it cannot', () => {
  const m = machine(pin1, pin1);
  const folder = path.join(m.wt, SYSTEM_FOLDER);
  fs.rmSync(folder, { recursive: true });
  const healed = go(m, { caller: 'install', inTick: true });
  assert.deepEqual([healed.code, healed.state, healed.version, stateOf(m)], [0, 'current', '0.9.1', whole(pin1)], healed.text);
  assert.match(healed.text, /^the release: \S+\/rational-trains is release 0\.9\.1 now: /m);
  fs.appendFileSync(path.join(folder, 'README.md'), 'mine\n');
  const edited = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([edited.state, stateOf(m)], ['current', whole(pin1)]);
  assert.ok(edited.lines.includes('the release:    changed rational-trains/README.md'), edited.text);

  fs.rmSync(folder, { recursive: true });
  damage(m, '0.9.1');
  const failed = go(m);
  assert.deepEqual([failed.code, failed.state, failed.step], [1, 'failed', 'lay'], failed.text);
  assert.match(failed.text, /^activation: FAILED at laying the release \(release 0\.9\.1 is not laid in \S+ \(rt lay --root \S+ lays it\): .* the installed release is damaged/m);
  assert.deepEqual([readActivation(m.home, null)?.sha, readActivation(m.home, null)?.failed?.step], [pin1, 'lay']);
});

// protects: a machine whose folder is gone, or whose release cannot be laid again, kept from the release that would mend it (integration)
test('a folder that is gone does not hold back a newer pin, and the installed release is read from its commit', () => {
  for (const damaged of [false, true]) {
    const m = machine(pin1, pin2);
    fs.rmSync(path.join(m.wt, SYSTEM_FOLDER), { recursive: true });
    if (damaged) damage(m, '0.9.1');
    const r = go(m, { caller: 'tick', inTick: true });
    assert.deepEqual([r.state, r.from?.version, stateOf(m)], ['activated', '0.9.1', whole(pin2)], r.text);
    assert.equal(/^the installed release: release 0\.9\.1 is not laid in /m.test(r.text), damaged, r.text);
  }
});

// protects: a worktree on a commit with a pin beside its copy, which an older controller activated, left with no factory once the pin is taken out (integration)
test('a move from a commit that holds both to its copy keeps the folder, and one from a pin leaves nothing of the laid release', () => {
  const m = machine(both, copy);
  const failed = go(m, { intercept: failing('a stand-in failure') });
  assert.deepEqual([failed.step, stateOf(m)], ['install', whole(both)], failed.text);
  assert.match(failed.text, /laid again by rational-trains\/train\/machine\.mjs --watchdog/);
  const r = go(m);
  assert.deepEqual([r.state, stateOf(m)], ['activated', whole(copy)], r.text);

  const back = machine(both, PRODUCT.absent);
  assert.throws(() => moveLaid(back.wt, PRODUCT.absent, back.inWt, { home: back.home }), /did not move to /);
  assert.deepEqual([back.head(), releaseIn(back.wt), git(back.wt, 'status', '--porcelain')], [both, '0.9.0', '']);

  const laid = machine(pin1, copy);
  moveLaid(laid.wt, copy, laid.inWt, { home: laid.home });
  assert.deepEqual(stateOf(laid), whole(copy));
  assert.throws(() => moveLaid(laid.wt, PRODUCT.absent, laid.inWt, { home: laid.home }), /did not move to /);
  assert.deepEqual(stateOf(laid), whole(copy), 'the way back after a failed lay');
});

// protects: a copy from before the controller installed through it, or a pinned commit moved around it (integration)
test('--install goes through the controller where the commit carries it or names its release by a pin, and past it where neither holds', { skip: os.platform() !== 'linux' && 'linux crontab path' }, () => {
  const held = { [`${FOLDER}VERSION`]: '0.7.20\n', [`${FOLDER}lib/system-root.mjs`]: 'export {};\n', [`${systemPrefix()}train/dispatch.sh`]: '#!/bin/sh\n' };
  for (const [files, through] of /** @type {[Record<string, string>, boolean][]} */ ([[held, false], [{ ...held, [`${FOLDER}train/activate.mjs`]: 'export {};\n' }, true], [{ [`${systemPrefix()}train/dispatch.sh`]: '#!/bin/sh\n', ...pinned(R1) }, true]])) {
    const top = fs.mkdtempSync(path.join(dir, 'install-'));
    const [origin, repo, wt, home] = ['origin.git', 'repo', 'rt-dispatcher', 'home'].map((n) => path.join(top, n));
    git(top, 'init', '-q', '--bare', '-b', 'main', origin);
    git(top, 'init', '-q', '-b', 'main', repo);
    putAll(repo, files);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'x');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    linkReleases(home);
    const c = { repo, worktree: wt, newWorktree: wt, home, env: process.env, stateDir: path.join(top, 'state'), crontab: 'stub-crontab', deployment: null, cronLog: path.join(top, 'cron.log'), log: path.join(top, 'd.log') };
    /** @type {(string | null)[]} */
    const activated = [];
    const activate = () => (activated.push(releaseIn(wt)), { state: 'current', lines: [], version: null });
    install(c, (cmd, args, o) => (cmd === c.crontab ? { status: 0, stdout: '', stderr: '' } : runner(cmd, args, o)), { activate, processOnly: [] });
    assert.deepEqual([activated, git(wt, 'status', '--porcelain')], [through ? [releaseIn(wt)] : [], ''], JSON.stringify(Object.keys(files)));
  }
});
