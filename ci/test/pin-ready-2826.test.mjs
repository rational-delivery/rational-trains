// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { runner } from '../../lib/command-result.mjs';
import { markObsolete } from '../../lib/deployment-obsolete.mjs';
import { stateDir, trainLock } from '../../lib/files.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { laySnippet } from '../../lib/pin-line.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, writeLedger } from '../../lib/update-migrations.mjs';
import { CHECKS, defaultIo, runChecks } from '../../train/doctor.mjs';
import { OTHERS } from '../../train/pin-start.mjs';
import { INSTALL_LAUNCHER } from '../../train/watch/schedule-line.mjs';
import { toolsWithoutNode } from './fixtures/node-archive.mjs';
import { git, LATER, OLD, OWN, putAll, recorded, refusedFor, RELEASES, world } from './fixtures/pin-ready-world.mjs';
import { release } from './fixtures/pinned-releases.mjs';

const CI = '.github/workflows/ci.yml';
const CHECK = path.join(systemRoot(), 'train/pin-ready.mjs');
const CALL = '      - run: node rational-trains/ci/x.mjs\n';
const LAY = `      - run: |\n${laySnippet().split('\n').map((l) => `          ${l}`).join('\n')}\n`;
const workflow = (/** @type {string} */ steps) => ({ [CI]: `on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n${steps}` });
const OLD_LAUNCHER = '#!/bin/sh\n# @rt-launcher@\n  launcher=1\n';

// protects: a tool that says a pinned product, or the system itself, can take a pin (integration)
test('[2826-18b497] the system\'s own checkout and a product with a pin are refused at once', () => {
  const own = world();
  putAll(own.root, { 'lib/system-root.mjs': '' });
  fs.rmSync(path.join(own.root, SYSTEM_FOLDER), { recursive: true });
  refusedFor(own, /is the system's own checkout/, /pin-ready\.mjs --root DIR, DIR a product's checkout$/);
  assert.deepEqual(own.ask().others, OTHERS);

  const pinned = world();
  pinned.push({ [PIN_FILE]: pinText({ release: OWN, manifest: 'a'.repeat(64), source: PUBLIC_SOURCE }) });
  refusedFor(pinned, /^the product has a pin already/, /^rt upgrade/);
});

// protects: a move on a machine whose schedule never activates it (integration)
test('[2826-18b497] a deployment this machine does not run is refused, whatever the reason', () => {
  const none = world();
  const install = `${none.root}/rational-trains/train/dispatch.sh --install`;
  none.unscheduled();
  refusedFor(none, /^this machine's schedule does not run this deployment: no line/, install);

  const other = world();
  other.schedule({ dispatcher: none.wt });
  refusedFor(other, new RegExp(`its line runs ${none.wt}, a worktree of another checkout$`), `${other.root}/rational-trains/train/dispatch.sh --install`);

  const broken = world();
  fs.rmSync(path.join(broken.wt, SYSTEM_FOLDER, 'VERSION'));
  refusedFor(broken, /VERSION names no release$/, `${broken.root}/rational-trains/train/dispatch.sh --install`);

  const moved = world();
  markObsolete(stateDir(moved.home, null), { to: 'elsewhere' });
  refusedFor(moved, /it moved to elsewhere/, /^on that machine: /);

  const unread = world();
  fs.writeFileSync(path.join(unread.bin, 'crontab'), '#!/bin/sh\necho no answer >&2\nexit 1\n');
  refusedFor(unread, /is not known: the schedule: crontab -l failed \(no answer\)/, 'crontab -l');
});

// protects: a schedule that stops for good at the move, with no launcher or no Node to start it on (process)
test('[2826-18b497] a schedule that cannot run rt tick is refused with the words and the cure of the schedule itself', () => {
  const none = world();
  for (const name of ['rt', 'rational-trains']) fs.rmSync(path.join(none.launchers, name));
  refusedFor(none, new RegExp(`the launcher is not in .*Install it: ${INSTALL_LAUNCHER.replace(/[|.]/g, '\\$&')}$`), null);

  const nodeless = world();
  fs.rmSync(nodeless.node);
  const tools = path.join(nodeless.at, 'tools');
  toolsWithoutNode(tools);
  nodeless.schedule({ PATH: tools });
  refusedFor(nodeless, /rt has no Node to start on .*Link one into a folder of that PATH$/, null);

  const unread = world();
  unread.schedule({ PATH: '$HOME/bin' });
  const run = /** @type {typeof runner} */ ((cmd, args, o) => (cmd === '/usr/bin/env' ? { status: 3, stdout: '', stderr: 'no sh', error: null } : runner(cmd, args, o)));
  assert.deepEqual(unread.ask(run).refusals.map((r) => [/the PATH of the schedule is not read: .*no sh/.test(r.why), r.cure]), [[true, 'crontab -l']]);
});

// protects: a machine on the right release whose launcher from before pins runs its next tick (integration)
test('[2826-271c5d] a launcher of a lower number is refused under either name, and one of the same number or another program is not', () => {
  for (const name of ['rt', 'rational-trains']) {
    const w = world();
    fs.writeFileSync(path.join(w.launchers, name), OLD_LAUNCHER, { mode: 0o755 });
    // The other name answers the schedule's own question, so the number alone is refused.
    const { refusals } = w.ask();
    const old = refusals.filter((r) => /has number 1, and/.test(r.why));
    assert.deepEqual(old.map((r) => [r.why.includes(path.join(w.launchers, name)), r.cure]), [[true, `rt upgrade --deployment first --to v${OWN}`]]);
    fs.writeFileSync(path.join(w.launchers, name), '#!/bin/sh\n  launcher=1\n', { mode: 0o755 });
    assert.equal(w.ask().refusals.some((r) => /has number/.test(r.why)), false, 'another program');
  }
  const mended = world();
  const lower = fs.readFileSync(path.join(systemRoot(), 'bin/rt'), 'utf8').replace(/^( *launcher=)\d+$/m, '$11');
  for (const name of ['rt', 'rational-trains']) fs.writeFileSync(path.join(mended.launchers, name), lower, { mode: 0o755 });
  const [{ cure }] = mended.ask().refusals;
  const r = follow(mended, String(cure));
  assert.deepEqual(mended.ask().refusals, [], `${r.stdout}${r.stderr}`);

  const away = world({ installed: [LATER] });
  fs.writeFileSync(path.join(away.launchers, 'rational-trains'), OLD_LAUNCHER, { mode: 0o755 });
  refusedFor(away, /has number 1/, `RT_VERSION=${OWN} sh ${systemRoot()}/bin/install.sh`);
});

// protects: a move over a machine step or an activation that never ended (integration)
test('[2826-18b497] an owed machine step, an unfinished activation and a ledger that is not read are each refused', () => {
  const owed = world();
  writeLedger(ledgerFile(owed.home, null), (l) => Object.assign(l, { update: { from: OLD, to: OWN } }));
  const again = `cd ${owed.root} && node rational-trains/train/update.mjs --machine`;
  refusedFor(owed, new RegExp(`the machine step of the update ${OLD} → ${OWN} is still owed`), again);

  const open = world();
  const sha = git(open.wt, 'rev-parse', 'HEAD');
  open.activated({ unfinished: { version: OWN, sha, step: 'install', why: 'the hook was not laid', at: '', from: { version: OLD, sha: 'b'.repeat(40) }, migrated: OLD, commands: [] } });
  refusedFor(open, new RegExp(`the last activation, of ${OWN}, is unfinished: the hook was not laid`), again.replace(owed.root, open.root));

  // An older controller's record names the failure alone.
  open.activated({ version: OLD, sha: 'b'.repeat(40), failed: { version: OWN, sha, step: 'install', why: 'no hook', at: '' } });
  refusedFor(open, new RegExp(`the last activation, of ${OWN}, is unfinished: no hook$`), again.replace(owed.root, open.root));
  writeLedger(ledgerFile(open.home, null), (l) => Object.assign(l, { migrated: OWN }));
  assert.deepEqual(open.ask().refusals, [], 'a person ended it by the machine step');

  const broken = world();
  putAll('/', { [ledgerFile(broken.home, null)]: 'no JSON' });
  refusedFor(broken, /machine step is owed is not known: .*it is not JSON/, null);
});

// protects: an edit of the committed copy lost by the move, or a pin no other machine can lay (integration)
test('[2826-18b497] a copy that differs from its record, and one from a source no other machine reaches, are refused', () => {
  const edited = world();
  edited.push({ 'rational-trains/lib/files.mjs': '// an edit\n' });
  const cure = refusedFor(edited, /would lose what differs: changed rational-trains\/lib\/files\.mjs$/, /^git -C /);
  assert.match(follow(edited, cure.split(' names ')[0]).stdout, /^[0-9a-f]+ a change\n/, 'the commit is on main alone, and the checkout does not hold it');

  const bare = world();
  bare.push({}, (up) => fs.rmSync(path.join(up, 'rational-trains.copy')));
  refusedFor(bare, /it has no record, rational-trains\.copy$/, /by a pull request/);

  const away = world({ installed: [LATER] });
  away.push({}, (up) => recorded(up, 'example-owner/elsewhere'));
  refusedFor(away, new RegExp(`no other machine could fetch ${OWN}: the copy is from example-owner/elsewhere, not ${PUBLIC_SOURCE}`), `RT_VERSION=${OWN} sh ${systemRoot()}/bin/install.sh --release-only`);

  const here = world();
  here.push({}, (up) => recorded(up, 'example-owner/elsewhere'));
  assert.deepEqual(here.ask().refusals, [], 'installed here, it is laid from this machine');
});

// protects: a merge step left out because it is only on a person's desk, or asked for though main has it (integration)
test('[2826-82b138] the CI is read on origin/main: a lay step in the checkout alone does not pass, and one on origin/main does', () => {
  const w = world();
  w.push(workflow(CALL));
  putAll(w.root, workflow(LAY + CALL));
  git(w.root, 'add', '-A');
  const cure = refusedFor(w, /^the CI on origin\/main .*: \.github\/workflows\/ci\.yml:6 \(/, /^merge this step/);
  assert.ok(cure.includes(`\n${laySnippet()}\n`), 'the step itself, though the checkout has it already');

  w.push(workflow(LAY + CALL));
  putAll(w.root, workflow(CALL));
  assert.deepEqual(w.ask().refusals, []);
});

// protects: a check that stops at its first refusal, so a person clears them one run at a time (integration)
test('[2826-18b497] two refusals at once are both listed, and a Dockerfile or a package script is only noticed', () => {
  const w = world();
  w.push({ ...workflow(CALL), Dockerfile: 'RUN node rational-trains/ci/x.mjs\n' });
  writeLedger(ledgerFile(w.home, null), (l) => Object.assign(l, { update: { from: OLD, to: OWN } }));
  const { refusals, notices } = w.ask();
  assert.deepEqual(refusals.map((r) => r.why.split(' ').slice(0, 2).join(' ')), ['the machine', 'the CI']);
  assert.match(notices.join('\n'), /^Dockerfile:1 {2}an image is built/);
});

/** What the check says of the release, and the command it gives. @param {import('./fixtures/pin-ready-world.mjs').World} w */
const offOf = (w) => w.ask().refusals.filter((r) => r.why.startsWith(`not on ${OWN}`));
/** `cure` as a person runs it. @param {import('./fixtures/pin-ready-world.mjs').World} w @param {string} cure */
function follow(w, cure) {
  const { RT_GCP_PROJECT: _none, ...env } = w.env;
  return spawnSync('sh', ['-c', cure], { cwd: w.at, env: { ...env, RT_PLATFORM_STANDIN: 'linux' }, encoding: 'utf8', timeout: 300_000 });
}

// protects: a cure that leaves the refusal as it was for a checkout that only lags (process)
test('[2826-ef2cab] a lagging primary checkout is brought up by the printed catch-up, which still refuses a changed one', () => {
  const w = world({ primary: OLD });
  const [{ why, cure }, ...more] = offOf(w);
  assert.deepEqual(more, []);
  assert.equal(why, `not on ${OWN}, the release this check is of: the primary checkout ${w.root} is on ${OLD}, older than 0.8.11, which stops at a pin`);
  assert.equal(cure, `node ${releasesDir(w.home)}/${OWN}/rational-trains/train/catch-up.mjs --repo ${w.root} --to ${OWN}`);

  putAll(w.root, { 'package.json': '{ "name": "my edit" }\n' });
  assert.match(follow(w, String(cure)).stdout, /not moved to origin\/main: a tracked file there is changed/);
  assert.equal(offOf(w).length, 1);
  git(w.root, 'checkout', '-q', '--', 'package.json');

  const r = follow(w, String(cure));
  assert.deepEqual(w.ask().refusals, [], `${r.stdout}${r.stderr}`);
});

/** The updater's part of a move: main and the dispatcher's worktree on the release, the activation on record. @param {import('./fixtures/pin-ready-world.mjs').World} w @param {string} sha */
const updater = (w, sha) => `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const git = (...args) => execFileSync('git', args, { stdio: 'pipe' });
git('-C', '${w.origin}', 'update-ref', 'refs/heads/main', '${sha}');
git('-C', '${w.wt}', 'fetch', '-q', 'origin', 'main');
git('-C', '${w.wt}', 'checkout', '-q', '--detach', '${sha}');
const record = '${path.join(stateDir(w.home, null), 'activation.json')}';
fs.writeFileSync(record, JSON.stringify({ version: '${OWN}', sha: '${sha}', at: '2026-12-28T00:00:00.000Z', caller: 'update' }));
console.log(JSON.stringify({ state: 'updated', stage: 'activation', pr: null, why: null, command: null }));
`;

// protects: a command that upgrades nothing where the deployment itself is behind (process)
test('[2826-ef2cab] a deployment on an older release is brought up by the printed rt upgrade, its primary checkout with it', () => {
  const w = world({ main: OLD, installed: [] });
  const at = path.join(releasesDir(w.home), OWN);
  fs.cpSync(path.join(RELEASES, OWN), at, { recursive: true });
  putAll(at, { 'rational-trains/train/update.mjs': updater(w, ownSha(w)) });

  const [{ why, cure }] = offOf(w);
  assert.match(why, new RegExp(`the dispatcher's worktree ${w.wt} is on ${OLD}, .*; origin/main is on ${OLD}, .*; the primary checkout ${w.root} is on ${OLD}, `));
  assert.equal(cure, `rt upgrade --deployment first --to v${OWN}`);
  const r = follow(w, String(cure));
  assert.deepEqual(offOf(w), [], `${r.stdout}${r.stderr}`);
});

/** The product's commit on this code's release. @param {import('./fixtures/pin-ready-world.mjs').World} w */
const ownSha = (w) => git(path.join(path.dirname(w.at), 'product'), 'log', '--format=%H', '--grep', `^${OWN.replaceAll('.', '\\.')}$`).trim();

// protects: rt upgrade prescribed where it finds nothing to do, since the dispatcher is there already (process)
test('[2826-ef2cab] a main behind its dispatcher is brought up by its own updater, and a later deployment is asked by its own check', () => {
  const behind = world({ main: OLD, dispatcher: OWN });
  putAll(behind.root, { 'rational-trains/train/update.mjs': updater(behind, ownSha(behind)) });
  const [{ cure }] = offOf(behind);
  assert.equal(cure, `cd ${behind.root} && node rational-trains/train/update.mjs --to v${OWN}`);
  const moved = follow(behind, String(cure));
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(String(offOf(behind)[0].cure), /catch-up\.mjs/, 'the checkout alone is left');

  release(LATER);
  const later = world({ main: LATER, installed: [LATER] });
  const [asked] = offOf(later);
  assert.equal(asked.cure, `node ${releasesDir(later.home)}/${LATER}/rational-trains/train/pin-ready.mjs --root ${later.root}`);
  const r = follow(later, String(asked.cure));
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^ready to move to a pin$/m);
});

// protects: a check that leaves its worktree, or a hook's work, in the product it only asks about (integration)
test('[2826-308a26] the product, its worktrees, the home and the crontab stay byte for byte, after a refusal and after a failure', () => {
  const w = world();
  w.push(workflow(CALL));
  const before = w.state();
  const moved = () => {
    const after = w.state();
    return Object.keys({ ...before, ...after }).filter((f) => after[f] !== before[f]);
  };
  assert.equal(w.ask().refusals.length, 1);
  assert.deepEqual([moved(), w.left()], [[], []]);

  const failing = /** @type {typeof runner} */ ((cmd, args, o) => {
    if (args.includes('--show-toplevel')) throw new Error('a failure in the middle');
    return runner(cmd, args, o);
  });
  assert.throws(() => w.ask(failing), /a failure in the middle/);
  assert.deepEqual([moved(), w.left()], [[], []]);

  fs.renameSync(w.origin, `${w.origin}.gone`);
  assert.throws(() => w.ask(), /origin\/main is not fetched in/);
  fs.renameSync(`${w.origin}.gone`, w.origin);
  // git empties FETCH_HEAD as a fetch begins.
  assert.deepEqual([moved().filter((f) => !f.endsWith('/FETCH_HEAD')), w.left(), fs.existsSync(path.join(w.at, 'hook-ran'))], [[], [], false]);
});

/** The command as a person runs it. @param {import('./fixtures/pin-ready-world.mjs').World} w @param {...string} args */
const cli = (w, ...args) => spawnSync(process.execPath, [CHECK, ...args], { env: w.env, encoding: 'utf8', timeout: 120_000 });

// protects: a person who merges the move with no word on the machines it cannot see (process)
test('[2826-c95b59] what other machines need is printed whether it refuses or not, and the exit says which', () => {
  const w = world();
  const said = (/** @type {{ stdout: string }} */ r) => OTHERS.every((o) => r.stdout.includes(`  - ${o}\n`));
  const ready = cli(w, '--root', w.root);
  assert.deepEqual([ready.status, said(ready)], [0, true], ready.stderr);

  fs.mkdirSync(stateDir(w.home, null), { recursive: true });
  fs.writeFileSync(trainLock(stateDir(w.home, null)), '{"train":7,"startedAt":"noon"}');
  const waits = cli(w, '--root', w.root);
  assert.deepEqual([waits.status, said(waits)], [3, true]);
  assert.match(waits.stdout, /^waits {4}train #7 runs, since noon/m);

  w.push(workflow(CALL));
  const refused = cli(w, '--root', w.root);
  assert.deepEqual([refused.status, said(refused)], [1, true]);
  assert.match(refused.stdout, /^refused {2}the CI on origin\/main[^]*^ {9}to clear it: merge this step[^]*^not ready: 1 refused$/m);

  assert.deepEqual([cli(w, '--rot').status, cli(w, '--root', w.at).status], [2, 2]);
  const [check] = runChecks(defaultIo({ env: w.env, root: w.root }), CHECKS.filter((c) => c.id === 'pin.ci-lays')).checks;
  assert.equal(check, undefined, 'the checkout itself calls nothing');
  putAll(w.root, workflow(CALL));
  git(w.root, 'add', '-A');
  assert.match(String(runChecks(defaultIo({ env: w.env, root: w.root }), CHECKS.filter((c) => c.id === 'pin.ci-lays')).checks[0].fix), /rational-trains\/train\/pin-ready\.mjs says whether the whole move can start/);
});
