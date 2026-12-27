import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { dir, names, OWNER, published, stateOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { agentState, labelOf, loadAgent, unloadAgent } from '../../lib/launchd.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { HELD, holdKeys } from '../../lib/session-hook-install.mjs';
import { placesOf } from '../../train/dispatch-cron.mjs';
import { readCrontab } from '../../lib/schedule.mjs';
import { installWatchdog, unitAgent, watchdogPlaces, watchdogTimer } from '../../train/machine.mjs';
import { STATE } from '../../train/setup/rehearsal.mjs';
import { inside, layMachines, MACHINE_MARK, MOVED, OWN_MACHINE, profileEnv } from '../../train/setup/rehearsal-machine.mjs';
import { copied, releaseCheck } from './rehearsal-release-helpers.mjs';

/** Each entry under `at`, by its bytes or its link. @param {string} at */
const tree = (at) =>
  fs.readdirSync(at, { recursive: true, withFileTypes: true }).map((e) => {
    const f = path.join(e.parentPath, e.name);
    return `${path.relative(at, f)} ${e.isSymbolicLink() ? fs.readlinkSync(f) : e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : 'a folder'}`;
  }).sort();

// protects: #1100 a product's close-out never makes repositories on its owner's account: --release-check from a product's copy is refused before gh runs or the scratch folder is made
test("#1100 --release-check from a product's copy exits 2 with nothing made, no gh called", async () => {
  const w = world();
  const copy = await copied({ product: true });
  w.main = copy.main;
  w.io.copy = copy.rehearsalIo().copy;
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /^rehearsal: refused, nothing done: --release-check rehearses the system's own release, and this is a product's copy of the system \(rational-trains\.copy\): a product release has no 2c/);
  assert.doesNotMatch(r.text, /--delete/);
  assert.ok(!fs.existsSync(path.join(w.hub, 'calls.log')), 'no gh, claude or tool ran');
  assert.ok(!fs.existsSync(w.scratch), 'no scratch folder');
});

// protects: #1063 a fresh release check is ✅ on every rung with nothing by hand: each repository's terminal commands, trust and unsigned Claude on a machine of its own, all gone with its removal; your HOME, crontab and timers byte-identical, your crontab only read
test('#1063 --release-check: every rung on a machine of its own, nothing by hand, and your HOME, crontab and timers byte-identical', async () => {
  const w = world();
  published(w);
  w.set({ signIn: true });
  fs.mkdirSync(path.join(w.home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(w.home, '.claude', 'settings.json'), '{ "mine": true }\n');
  fs.writeFileSync(path.join(w.hub, 'crontab'), "0 * * * * the owner's own\n");
  const before = tree(w.home);
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 0, r.text);
  assert.doesNotMatch(r.text, /^⏳/m);
  assert.deepEqual(tree(w.home), before, 'your HOME byte for byte');
  assert.equal(fs.readFileSync(path.join(w.hub, 'crontab'), 'utf8'), "0 * * * * the owner's own\n");
  assert.ok(!fs.existsSync(path.join(w.hub, 'enabled')), 'no timer of yours');
  assert.deepEqual([...new Set(w.owner())], ['crontab -l'], 'your crontab read by the window alone, and no systemctl or launchctl of yours ran');
  assert.match(r.text, /^✅ the owner's crontab, timers, LaunchAgents and Claude files \(.*\), read at 09:30, byte-identical at its end \(\d+ read\)$/m);
  for (const x of ['train/dispatch.sh --install', 'train/machine.mjs --watchdog']) assert.equal(w.calls().filter((l) => l === x).length, 3, x);
  assert.ok(w.homes().filter((l) => !l.startsWith('train/release-artifact.mjs ')).every((l) => l.split(' ')[1].startsWith(`${w.scratch}${path.sep}`)), 'every tool of the check on a machine in the scratch folder');
  for (const name of names(3)) {
    const home = path.join(w.scratch, `${name}.profiles`, 'profile');
    assert.match(r.text, new RegExp(`^✅ ${name} wizard: every step before the machine is ✅ or ➖, but the sign-in to Claude of the repository's own machine, which a release check never makes: 2 line\\(s\\), listed below$`, 'm'));
    assert.match(r.text, new RegExp(`^✅ ${name} machine: read back: dispatch\\.sh --status installed, 3 items ✅ or ➖, on the repository's own machine`, 'm'));
    assert.match(r.text, new RegExp(`^✅ ${name} check: .*, its ❌ the own machine's Claude login, which a release check never signs in$`, 'm'));
    assert.match(r.text, new RegExp(`^✅ ${name} remove: nothing of the system is left in .* or its own machine \\(its crontab, timers, LaunchAgents and HOME\\), the trust it was given taken back`, 'm'));
    assert.equal(fs.readFileSync(path.join(home, '.rehearsal-machine', 'crontab'), 'utf8'), '', 'its crontab line gone with it');
    assert.deepEqual(fs.readdirSync(path.join(home, '.config', 'systemd', 'user', 'timers.target.wants')), [], 'its timer disabled');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).projects, {}, 'the trust it was given taken back');
  }
  const report = w.report();
  assert.ok(report.includes(OWN_MACHINE));
  assert.match(report, /^wizard:\n\n```\nmachine: claude: not signed in to the subscription: claude auth login, then run this step again\nkeys: Claude: missing/m);
});

// protects: #1063 the machine rung runs none of the wizard's terminal commands when one is no tool of the clone's copy, and an install that fails is ❌ with its line
test('#1063 the machine rung: a command that is no tool of the copy, and an install that fails, are each ❌', async () => {
  const cases = [
    [{ foreign: true }, /machine: the wizard leaves gcloud auth login for your terminal, no tool of the clone's copy: a release check runs none of them$/],
    [{ installFails: true }, /machine: train\/dispatch\.sh --install on the repository's own machine: exit 1: dispatch: nothing installed$/],
  ];
  for (const [more, line] of /** @type {[Record<string, unknown>, RegExp][]} */ (cases)) {
    const w = world();
    published(w);
    w.set(more);
    const r = await w.run(releaseCheck());
    assert.equal(r.code, 1, r.text);
    for (const name of names(3)) assert.match(r.text, new RegExp(`^❌ ${name} ${line.source}`, 'm'));
    assert.equal(w.calls().filter((l) => l === 'train/dispatch.sh --install').length, more.foreign ? 0 : 3, 'none of them ran');
    assert.ok(!w.calls().some((l) => l.startsWith('train/machine.mjs')));
  }
});

// protects: #1063 the own machine's crontab, systemctl and launchctl answer the real installers and readers from install to removal, and none of yours behind them on PATH runs
test("#1063 the own machine's crontab, systemctl and launchctl answer the real installers, and yours behind them never run", () => {
  const top = fs.mkdtempSync(path.join(dir, 'machine-'));
  const yours = path.join(top, 'yours');
  fs.mkdirSync(yours);
  for (const n of ['crontab', 'systemctl', 'launchctl']) fs.writeFileSync(path.join(yours, n), `#!/bin/sh\necho "${n} $*" >>'${path.join(top, 'ran')}'\nexit 99\n`, { mode: 0o755 });
  const repo = /** @type {any} */ ({ name: names(1)[0] });
  const c = /** @type {any} */ ({ io: { env: { PATH: `${yours}${path.delimiter}${process.env.PATH}` }, home: path.join(top, 'home') }, scratch: top, state: { check: true } });
  layMachines(c, repo);
  const env = profileEnv(c, repo, 'profile');
  const home = String(env.HOME);
  /** @param {string} cmd @param {string[]} args @param {{ input?: string }} [o] */
  const run = (cmd, args, o = {}) => {
    const r = spawnSync(cmd, args, { env, encoding: 'utf8', input: o.input });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, error: null };
  };
  assert.equal(readCrontab({ crontab: env.DISPATCH_CRONTAB }, run), '', 'none yet reads as empty, as a real one');
  assert.equal(run(String(env.DISPATCH_CRONTAB), ['-'], { input: '4-59/20 * * * * a tick\n' }).status, 0);
  assert.equal(readCrontab({ crontab: 'crontab' }, run), '4-59/20 * * * * a tick\n', 'by name on its PATH too');

  const timer = watchdogTimer(repo.name);
  const installed = installWatchdog({ from: systemRoot(), home, deployment: repo.name, run, platform: 'linux' });
  assert.ok(installed.ok && installed.lines.includes(`ran: systemctl --user enable --now ${timer}`), installed.lines.join('\n'));
  const units = path.join(home, '.config', 'systemd', 'user');
  assert.equal(fs.readlinkSync(path.join(units, 'timers.target.wants', timer)), path.join(units, timer.replace(/@[^.]+\./, '@.')), 'enabled as systemd links it, where the check reads it');
  assert.equal(run('systemctl', ['--user', 'disable', '--now', timer]).status, 0);
  assert.equal(run('systemctl', ['--user', 'is-enabled', timer]).status, 1);

  const label = labelOf('watchdog', repo.name);
  loadAgent({ home, label, text: unitAgent({ from: systemRoot(), home, deployment: repo.name, units: watchdogPlaces({ home, deployment: repo.name }).units }), run, pause: 0 });
  assert.deepEqual(agentState({ label, run }), { loaded: true, state: 'not running', lastExit: null, disabled: false });
  unloadAgent({ home, label, run });
  assert.equal(agentState({ label, run }).loaded, false);
  assert.ok(!fs.existsSync(path.join(top, 'ran')), 'none of yours ran');
});

// protects: #1082 C2 no place or program of yours a stand-in name moves reaches a release check's machine, so its dispatcher's state, worktree and log are its own and your held settings stay; a test's isolation and an install's profile keep theirs
test("#1082 a release check's machine inherits none of your moved places: your dispatcher's held settings stay", () => {
  const top = fs.mkdtempSync(path.join(dir, 'moved-'));
  const yours = path.join(top, 'yours');
  const moved = Object.fromEntries(MOVED.map((k) => [k, path.join(yours, k === 'DISPATCH_STATE_DIR' ? 'state' : k)]));
  const held = path.join(moved.DISPATCH_STATE_DIR, HELD);
  fs.mkdirSync(path.dirname(held), { recursive: true });
  fs.writeFileSync(held, '{"entries":[]}\n');
  const repo = /** @type {any} */ ({ name: names(1)[0] });
  const c = /** @type {any} */ ({ io: { env: { ...moved, PATH: process.env.PATH, RT_QUALITY_OFF: '1', RT_TEST_CHECKOUT: top }, home: path.join(top, 'home') }, scratch: top, state: { check: true } });
  for (const k of ['DISPATCH_STATE_DIR', 'DISPATCH_WORKTREE', 'DISPATCH_CHECKOUT', 'DISPATCH_LOG', 'RT_PRODUCT_ROOT']) assert.ok(MOVED.includes(k), k);
  const env = profileEnv(c, repo, 'profile');
  assert.deepEqual(MOVED.filter((k) => k !== 'DISPATCH_CRONTAB' && env[k] !== undefined), []);
  assert.ok(inside(String(env.DISPATCH_CRONTAB), String(env.HOME)), "the crontab its machine's own");
  assert.deepEqual([env.RT_QUALITY_OFF, env.RT_TEST_CHECKOUT], ['1', top]);
  const places = placesOf({ env, home: String(env.HOME), checkout: () => path.join(top, repo.name), deployment: repo.name });
  for (const p of [places.stateDir, places.worktree, places.log]) assert.ok(inside(p, top) && !inside(p, yours), p);
  holdKeys(places.stateDir, null);
  assert.ok(fs.existsSync(held), "the wizard takes back its own machine's held settings alone");
  assert.equal(profileEnv({ ...c, state: {} }, repo, 'profile').DISPATCH_STATE_DIR, moved.DISPATCH_STATE_DIR, "an install's profile keeps them, as before");
});

// protects: [1813-637b22] a release check's repositories never read your RT_DEPLOYMENT over their own, in either profile; an install's keeps it, as before
test("[1813-637b22] --release-check clears your RT_DEPLOYMENT for its own repositories", () => {
  const top = fs.mkdtempSync(path.join(dir, 'deployment-'));
  const repo = /** @type {any} */ ({ name: names(1)[0] });
  const c = /** @type {any} */ ({ io: { env: { RT_DEPLOYMENT: 'rational-trains', PATH: process.env.PATH }, home: path.join(top, 'home') }, scratch: top, state: { check: true } });
  for (const who of /** @type {const} */ (['profile', 'teammate'])) assert.equal(profileEnv(c, repo, who).RT_DEPLOYMENT, undefined, who);
  assert.equal(profileEnv({ ...c, state: {} }, repo, 'profile').RT_DEPLOYMENT, 'rational-trains');
});

// protects: #1082 L2 a release check's state from before #1063, whose rungs ran on your own machine, is never resumed on machines of their own: refused with the command that deletes it, nothing run
test('#1082 a release check from before #1063 is refused with its --delete, and one made since resumes', async () => {
  const w = world();
  published(w);
  w.set({ installFails: true });
  const first = await w.run(releaseCheck());
  assert.equal(first.code, 1, first.text);
  assert.equal(stateOf(w).machine, MACHINE_MARK);
  const again = await w.run(releaseCheck());
  assert.doesNotMatch(again.text, /refused/);
  const old = stateOf(w);
  delete old.machine;
  fs.writeFileSync(path.join(w.scratch, STATE), `${JSON.stringify(old)}\n`);
  const ran = w.calls().length;
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 2, r.text);
  assert.equal(r.text, `rehearsal: refused, nothing done: the release check in ${w.scratch} is from before #1063: its rungs ran on your own machine, which a resumed check no longer reads. Delete it first, from your terminal: node ${path.join(systemRoot(), 'train', 'setup', 'rehearsal.mjs')} --delete --owner ${OWNER} --scratch ${w.scratch}; then --release-check again`);
  assert.equal(w.calls().length, ran, 'no tool ran');
  assert.deepEqual(stateOf(w), old, 'the state as it was');
});
