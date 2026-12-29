// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { PIN_FILE, readPin } from '../../lib/pin.mjs';
import { releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { readActivation } from '../../train/activate.mjs';
import { resumer } from '../../train/ops/hub-upgrade.mjs';
import { readUpgrade } from '../../train/upgrade-record.mjs';
import { committed, deployment, forge, git, go, installed, mergedElsewhere, pulled, R1, R2, R3, read, unmoved } from './fixtures/pinned-updates.mjs';

/** @typedef {ReturnType<typeof deployment>} Deployment */
/** @typedef {ReturnType<typeof forge>} Forge */

const UNPIN = 'rt upgrade --unpin --deployment first';
const CONF = 'rational-trains.product.conf';
/** @param {Deployment} p @param {Forge} g @param {Record<string, any>} [o] */
const unpin = (p, g, o = {}) => go(p, g, { move: 'copy', yes: undefined, unattended: true, json: true, ...o });
/** @param {Awaited<ReturnType<typeof go>>} r */
const answer = (r) => JSON.parse(String(r.out.at(-1)));
const pinned = (/** @type {string} */ root) => fs.existsSync(path.join(root, PIN_FILE));
const soft = (/** @type {Deployment} */ p) => (committed(p, (at) => fs.appendFileSync(path.join(at, CONF), 'RT_AUTOPILOT=soft\n')), pulled(p));

/** The dispatcher holds main's commit and its copy, no trial is left, and one more run changes nothing. @param {Deployment} p @param {Forge} g */
async function finished(p, g) {
  assert.deepEqual([pinned(p.wt), git(p.wt, 'status', '--porcelain'), git(p.wt, 'rev-parse', 'HEAD'), fs.existsSync(p.trial)], [false, '', git(p.origin, 'rev-parse', 'main'), false]);
  const was = unmoved(p);
  const again = await unpin(p, g, { queue: () => assert.fail('the queue ran again') });
  assert.deepEqual([again.code, answer(again).state, unmoved(p)], [0, 'updated', was], again.text);
  assert.match(again.text, new RegExp(`nothing to move: origin/main holds a committed copy of ${R3}, from \\S+ already`));
}

// protects: a pull request merged with nobody's yes, or a person left with no way on (integration)
test("[2828-0e8a3e] under RT_AUTOPILOT=soft the pull request stays open with its command, and [2828-e7da02] once a person has merged it the same command finishes", async () => {
  const p = deployment({ version: R3 });
  soft(p);
  const g = forge(p);
  const left = await unpin(p, g);
  const { state, stage, pr, why, command } = answer(left);
  assert.deepEqual([left.code, state, stage, pr, g.merged, pinned(p.wt)], [0, 'waiting', 'merge', 7, false, true], left.text);
  assert.match(command, /release-queue\.mjs --pr 7$/);
  assert.match(why, /^PR #7: the merge is withheld with nobody at the terminal, by origin\/main's RT_AUTOPILOT=soft/);
  assert.ok(left.out.includes(`  after it merges: ${UNPIN}`), left.text);

  const open = await unpin(p, g);
  assert.deepEqual([answer(open).state, g.merged], ['waiting', false], 'taken up, and left open again');
  assert.match(open.text, /PR #7 of an earlier run: taken up/);

  g.merge();
  const r = await unpin(p, g);
  assert.deepEqual([r.code, answer(r).state], [0, 'updated'], r.text);
  await finished(p, g);
});

// protects: a product whose main has the copy and whose dispatcher keeps the pin, for good (integration)
test('[2828-e7da02] killed between the merge and the activation, or its trial removed by hand after the merge, the same command finishes; under a recorded full it had merged', async (t) => {
  await t.test('[2828-0e8a3e] killed once the queue has merged', async () => {
    const p = deployment({ version: R3 });
    const g = forge(p);
    await assert.rejects(unpin(p, g, { queue: () => (g.merge(), assert.fail('killed')) }), /killed/);
    assert.deepEqual([g.merged, pinned(p.wt), fs.existsSync(p.trial)], [true, true, true]);
    const r = await unpin(p, g);
    assert.deepEqual([r.code, answer(r).state], [0, 'updated'], r.text);
    await finished(p, g);
  });
  await t.test('merged by another machine, no trial here', async () => {
    const p = deployment({ version: R3 });
    assert.equal((await go(p, forge(p), { machine: true })).code, 0);
    assert.equal(readActivation(p.home, null)?.version, R3, 'the pin was activated here');
    mergedElsewhere(p, { version: R3, pin: false });
    const look = await unpin(p, forge(p), { check: true });
    assert.deepEqual([look.code, answer(look).state, pinned(p.wt)], [0, 'waiting', true], 'the same release is no sign that this machine holds the copy');
    const r = await unpin(p, forge(p));
    assert.deepEqual([r.code, answer(r).state], [0, 'updated'], r.text);
    assert.match(r.text, /this machine has not activated it: the machine step is what is left of the move/);
    await finished(p, forge(p));
  });
  await t.test('a trial of the merged move that somebody changed', async () => {
    const p = deployment({ version: R3 });
    const g = forge(p);
    await assert.rejects(unpin(p, g, { queue: () => (g.merge(), assert.fail('killed')) }), /killed/);
    fs.writeFileSync(path.join(p.trial, 'notes.txt'), 'mine\n');
    const r = await unpin(p, g);
    assert.deepEqual([r.code, pinned(p.wt), read(path.join(p.trial, 'notes.txt'))], [0, false, 'mine\n'], r.text);
    assert.match(r.text, /the trial: kept, since /);
  });
});

// protects: an update of the same release that takes the move's trial for its own, or the move the update's (integration)
test('a move and an update of one release have a trial, a branch and a record each', async () => {
  const p = deployment({ version: R2 });
  soft(p);
  const g = forge(p);
  const moved = await unpin(p, g);
  assert.equal(g.head, `rational-trains/v${R2}-copy`, moved.text);
  const was = unmoved(p);
  const r = await go(p, g, { to: `v${R3}`, yes: undefined, unattended: true, json: true });
  assert.deepEqual([r.code, answer(r).state, unmoved(p)], [1, 'failed', was], r.text);
  assert.match(r.text, /from an earlier trial/);
});

/** What the stand-in updater of the newest release writes down, and how it answers. */
const STAND_IN = `import fs from 'node:fs';
fs.appendFileSync(process.env.HOME + '/calls', process.argv.slice(1).map((a) => a.split('/').at(-1)).join(' ') + '\\n');
if (process.argv[1].endsWith('update.mjs')) console.log(JSON.stringify({ state: 'updated', stage: 'activation', pr: null, why: null, command: null, ...JSON.parse(process.env.STAND_IN_SAYS ?? '{}') }));
`;
const NEWEST = '0.9.0';

/** The machine of `p` with its schedule, and a newer release than any deployment's whose tools are stand-ins. @param {Deployment} p */
function machine(p) {
  const at = path.join(releasesDir(p.home), NEWEST);
  for (const [rel, text] of Object.entries({ 'manifest.json': '{}\n', [`${SYSTEM_FOLDER}/VERSION`]: `${NEWEST}\n`, [`${SYSTEM_FOLDER}/train/update.mjs`]: STAND_IN, [`${SYSTEM_FOLDER}/train/catch-up.mjs`]: STAND_IN })) {
    fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
    fs.writeFileSync(path.join(at, rel), text);
  }
  const crontab = path.join(p.base, 'crontab');
  fs.writeFileSync(crontab, `#!/bin/sh\necho '4-59/20 * * * * ${p.wt}/${SYSTEM_FOLDER}/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher'\n`, { mode: 0o755 });
  for (const at of [p.repo, p.wt]) fs.appendFileSync(path.join(at, 'rational-trains.env'), 'RT_GCP_PROJECT=none\n');
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...p.env, DISPATCH_CRONTAB: crontab, RT_VERSION: NEWEST };
  return {
    env,
    run: (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/upgrade.mjs'), ...args], { cwd: p.home, env, encoding: 'utf8', timeout: 120_000 }),
    calls: () => {
      const said = read(path.join(p.home, 'calls')) ?? '';
      fs.rmSync(path.join(p.home, 'calls'), { force: true });
      return said.split('\n').filter(Boolean);
    },
    entry: () => /** @type {import('../../train/upgrade-record.mjs').Shown} */ (readUpgrade(p.home)?.deployments.first),
  };
}

// protects: a move that a machine-wide upgrade, a hub or a button ends or undoes on its own (process)
test('[2828-dd5da1] a plain rt upgrade, --all and the hub leave a begun move alone and name its command; --unpin takes one deployment and no release', async () => {
  const idle = deployment({ version: R3 });
  const p = deployment({ version: R3 });
  soft(p);
  await unpin(p, forge(p));
  const [m, n] = [machine(p), machine(idle)];
  for (const args of [['--unpin', '--all'], ['--unpin', '--pin'], ['--unpin', '--to', `v${R3}`], ['--unpin', '--from-hub']]) {
    const r = m.run(...args);
    assert.deepEqual([r.status, r.stderr.split('\n')[1], m.calls()], [2, '       rt upgrade --unpin [--deployment <name>] [--dry-run]', []], args.join(' '));
  }

  const lock = path.join(stateDir(idle.home, null), 'dispatch-lock.json');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ train: 12, startedAt: '2026-12-28T08:00:00Z' }));
  const waits = n.run('--unpin', '--deployment', 'first');
  assert.deepEqual([waits.status, waits.stdout.trim().split('\n').at(-1), n.calls()], [0, `first: waiting: train #12; run: ${UNPIN}`, []], waits.stderr);
  const { state, move, to, waits: held } = n.entry();
  assert.deepEqual([state, move, to, held], ['waiting', 'copy', R3, { for: 'other', what: 'train #12', train: 12 }]);
  fs.rmSync(lock);
  /** @type {object[]} */
  const started = [];
  await resumer({ home: idle.home, bare: n.env, known: () => ['first'], log: () => {}, runs: () => [], start: async (o) => void started.push(o) })();
  assert.deepEqual(started, []);

  m.env.STAND_IN_SAYS = JSON.stringify({ state: 'waiting', stage: 'merge', pr: 7, why: 'its owner merges it', command: 'the queue' });
  const left = m.run('--unpin', '--deployment', 'first');
  assert.deepEqual([left.status, left.stdout.trim().split('\n').at(-1), m.calls().length], [0, `first: waiting for your merge of PR #7; run: the queue, then ${UNPIN}`, 1], left.stderr);
  delete m.env.STAND_IN_SAYS;
  const was = [unmoved(p), m.entry()];
  for (const args of [['--deployment', 'first'], ['--all'], ['--all', '--from-hub'], ['--all', '--dry-run']]) {
    const r = m.run(...args, '--to', `v${NEWEST}`);
    assert.equal(r.status, args.includes('--dry-run') ? 0 : 3, r.stderr);
    assert.equal(r.stdout.split('\n')[0], `first: its move back to a committed copy is begun and not ended, and nothing was run for it: ${UNPIN} ends it`);
    assert.deepEqual([unmoved(p), m.entry(), m.calls()], [...was, []], args.join(' '));
  }

  const again = m.run('--unpin');
  assert.equal(again.status, 2, 'called in no checkout, it names no deployment');
  const r = m.run('--unpin', '--deployment', 'first');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(m.calls(), ['update.mjs --root product --move copy --unattended --json', `catch-up.mjs --repo product --to ${R3}`], "the newest release's own tools, whatever the pin names");
});

// protects: an open update's trial named for deletion as the move's own next step, or its pull request gone from the record (process)
test("a move runs nothing over an update's trial, open or kept, leaves its record and names both ways on", async () => {
  const p = deployment({ version: R2 });
  soft(p);
  const g = forge(p);
  await go(p, g, { to: `v${R3}`, yes: undefined, unattended: true, json: true });
  assert.equal(g.head, `rational-trains/v${R3}`);
  const m = machine(p);
  m.env.STAND_IN_SAYS = JSON.stringify({ state: 'waiting', stage: 'merge', pr: 7, why: 'its owner merges it', command: 'the queue' });
  m.run('--deployment', 'first', '--to', `v${NEWEST}`);
  delete m.env.STAND_IN_SAYS;
  m.calls();
  const was = [unmoved(p), m.entry(), git(p.trial, 'rev-parse', 'HEAD')];
  for (const [status, ...more] of /** @type {[number, ...string[]][]} */ ([[3], [0, '--dry-run']])) {
    const r = m.run('--unpin', '--deployment', 'first', ...more);
    assert.deepEqual([r.status, unmoved(p), m.entry(), git(p.trial, 'rev-parse', 'HEAD'), m.calls()], [status, ...was, []], r.stderr);
    assert.match(r.stdout, new RegExp(`^first: an update's trial, rational-trains/v${R3}, is in ${p.trial}, and nothing was run for it: rt upgrade --deployment first goes on with it, or drop it first: git -C `));
  }
  const drop = String(/drop it first: (.*)/.exec(m.run('--unpin', '--deployment', 'first', '--dry-run').stdout)?.[1]);
  assert.equal(spawnSync('sh', ['-c', drop], { env: m.env }).status, 0, drop);
  assert.equal(m.run('--unpin', '--deployment', 'first').status, 0);
  assert.equal(m.calls()[0], 'update.mjs --root product --move copy --unattended --json');
});

// protects: a primary checkout left on an older release for good, as both checkouts are copies already (process)
test('two checkouts on an older committed copy, main pinned by another machine since: the catch-up runs, and a dry run says what is to do', () => {
  const p = deployment({ version: R1, pin: false });
  mergedElsewhere(p, { version: R3, pin: true });
  const m = machine(p);
  assert.match(m.run('--unpin', '--deployment', 'first', '--dry-run').stdout, new RegExp(`^first: back to a committed copy, at ${R3}: its move `));
  assert.equal(m.run('--unpin', '--deployment', 'first').status, 0);
  assert.deepEqual(m.calls(), ['update.mjs --root product --move copy --unattended --json', `catch-up.mjs --repo product --to ${R3}`]);
});

// protects: the journal's steps of an update forgotten, as the move's entry takes the place of the update's (process)
test('a move waits for the end of an update this machine has begun, and is no update that a later rt upgrade goes on with', async () => {
  const p = deployment({ version: R3 });
  const m = machine(p);
  const failing = path.join(releasesDir(p.home), NEWEST, SYSTEM_FOLDER, 'train/catch-up.mjs');
  fs.writeFileSync(failing, 'process.exitCode = 1;\n');
  fs.writeFileSync(path.join(releasesDir(p.home), NEWEST, SYSTEM_FOLDER, 'train/update.mjs'), `${STAND_IN}if (process.argv.includes('--to')) fs.writeFileSync('${p.wt}/${SYSTEM_FOLDER}/VERSION', '${NEWEST}\\n');\n`);
  m.run('--deployment', 'first', '--to', `v${NEWEST}`);
  assert.deepEqual([m.entry().state, m.entry().stage, m.entry().from], ['failed', 'catch-up', R3]);
  m.calls();
  const was = m.entry();
  const r = m.run('--unpin', '--deployment', 'first');
  assert.deepEqual([r.status, m.calls(), m.entry()], [3, [], was], r.stderr);
  assert.match(r.stdout, new RegExp(`^first: its update from ${R3} to ${NEWEST} is begun and not ended, and nothing was run for it: rt upgrade --deployment first ends it first`));
  installed(p.home, R3);
  assert.equal(readPin(p.repo)?.release, R3);
});
