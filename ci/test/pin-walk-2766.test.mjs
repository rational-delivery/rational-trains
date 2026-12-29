// @ts-check
// A pinned product walked whole (#2766): a committed copy, the pin commit a person writes, ticks by the schedule's own line, a car
// through the gate and the release queue, the next release, one whose smoke fails, and the copy again. What it does not run:
// - GitHub and nodejs.org: gh and curl are stand-ins over local folders and repositories, and Node's archive is this test's own Node;
// - Cloud Build: the car's test run is the one of a machine with no Google Cloud project;
// - a service manager, cron and tmux: the schedule is a file, and sh runs its line in cron's environment;
// - a model: the car's review is a rounds file with a pass, and with the journal off the queue asks for no other evidence;
// - rt upgrade: the pin commits and the way back are written here as a person would write them, and pin-move-walk-2831.test.mjs walks
//   the commands, and a car with the journal on.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { failsItsSmoke, instead, LINUX, OWN_IGNORE, pinWalkWorld, read, TRAIN_BRANCH } from './fixtures/pin-walk-world.mjs';
import { put } from './fixtures/pinned-product.mjs';
import { N, N1 } from './fixtures/seamless/world.mjs';

/** Its gate.sh does not parse, which the smoke alone reads. */
const BAD = '0.9.2';
/** It moves a worktree and lays nothing in it, and its test bundle holds no release. */
const HOLLOW = '0.9.3';

// Each release's tree is the one before it, changed: HOLLOW puts BAD's gate.sh right.
const { home, code, LAUNCHER, SEEN, run, passes, git, push, dispatcher, lineOf, bytesOf, tick, remote, copyAt, install, deploy, digestOf, untouched, keepNeighbour, sound, activates, gate, laneOf, throughQueue } = pinWalkWorld({
  versions: [N, N1, BAD, HOLLOW],
  each: (at, version) => {
    if (version === BAD) failsItsSmoke(at);
    if (version !== HOLLOW) return;
    instead(at, 'train/gate.sh', 'set -u\nif\n', 'set -u\n');
    instead(at, 'lib/lay-worktree.mjs', '    move(sha, toPin);\n    layWorktree(dir, o);\n', '    move(sha, toPin);\n');
    instead(at, 'ci/pack-release.mjs', "if (here?.kind !== 'pin') return [];", 'return [];');
  },
});

/** @param {string} at @param {string} version */
async function movePin(at, version) {
  put(at, { [PIN_FILE]: pinText({ release: version, manifest: digestOf(version), source: PUBLIC_SOURCE }) });
  await push(at, `the pin: ${version}`);
}
/** The pin commit, by a person in a clone of their own. @param {string} name @param {string} version @param {string} [ignore] */
async function pinned(name, version, ignore = `${IGNORE_LINE}\n`) {
  const desk = code(`${name}-desk`);
  await passes(['git', 'clone', '-q', remote(name), desk]);
  await git(desk, 'rm', '-rq', SYSTEM_FOLDER, COPY_FILE);
  put(desk, { '.gitignore': `${OWN_IGNORE}${ignore}` });
  await movePin(desk, version);
  return desk;
}

// protects: [2831-25ba3d] each part of the pin green alone while a product cannot go from one stage to the next (end to end)
test('[2766-2ece54] from the committed copy to the pin, a tick, a car through the queue, the next release, and back to the copy', LINUX, async (t) => {
  const [shop, wt, lane] = [code('shop'), dispatcher('shop'), code('shop-lane')];
  await install();
  for (const name of ['shop', 'blog']) {
    await deploy(name, N);
    await tick(name);
  }
  const blog = keepNeighbour();
  await sound(wt, shop);

  const desk = await pinned('shop', N);
  await git(shop, 'pull', '-q');
  await activates('shop', N, true);
  await tick('shop');
  await passes([LAUNCHER, 'lay'], { cwd: desk });
  await sound(wt, shop, desk);

  // protects: a dispatcher that stops for good once its laid folder is gone, as git clean takes it (end to end)
  await t.test("[2766-feb6f1] with the laid folder deleted from the dispatcher's worktree, the next tick lays it and runs", async () => {
    fs.rmSync(path.join(wt, SYSTEM_FOLDER), { recursive: true });
    assert.match(await tick('shop'), /\| idle: no ready train \|/);
    await sound(wt);
  });

  await laneOf(shop, desk, lane);
  assert.match(await gate(lane), new RegExp(`admitted on the pin ${N} `));
  const queue = await throughQueue(lane);
  await git(shop, 'fetch', '-q', 'origin');
  assert.equal(await git(shop, 'show', `origin/${TRAIN_BRANCH}:greeting.txt`), 'hello', queue);
  assert.equal(read(SEEN), `${N} ok\n`, queue);
  await sound(wt, shop, lane);

  // protects: a running train moved to another release by the dispatcher's own update (end to end)
  await t.test("[2766-f505ec] a train's worktree keeps its release while the dispatcher runs the next", async () => {
    await movePin(desk, N1);
    await activates('shop', N1, true);
    await sound(lane);
    assert.match(await passes([LAUNCHER, 'version'], { cwd: lane }), new RegExp(`^release +${N} \\(this checkout's pin\\) `, 'm'));
    await gate(lane);
  });

  // protects: a release that does not start taking the dispatcher, its schedule or its machine files with it (end to end)
  await t.test('[2766-adebf0] a pinned release that fails its smoke changes nothing that runs', async () => {
    const running = async () => ({ line: lineOf('shop'), head: await git(wt, 'rev-parse', 'HEAD'), files: bytesOf(wt, path.join(home, '.local/lib/rt-train'), path.join(home, '.rational-trains/session-hook')) });
    const before = await running();
    await movePin(desk, BAD);
    const said = await tick('shop');
    assert.match(said, /^activation: FAILED at the smoke .*gate\.sh parses.* stays installed$/m);
    assert.match(said, /\| idle: no ready train \|/);
    assert.deepEqual(await running(), before);
    await sound(wt, lane);
  });

  fs.rmSync(path.join(desk, SYSTEM_FOLDER), { recursive: true, force: true });
  fs.rmSync(path.join(desk, PIN_FILE));
  put(desk, { '.gitignore': OWN_IGNORE });
  await copyAt(desk, N1);
  await push(desk, `the copy again: ${N1}`);
  await activates('shop', N1, false);
  assert.match(await tick('shop'), /\| idle: no ready train \|/);
  await sound(wt, desk, lane);

  // protects: one product's move to a pin reaching another on the same machine (end to end)
  await t.test('[2766-b86cbc] the product with a committed copy in the same home is byte for byte what it was, its schedule line included', async () => {
    assert.match(await tick('blog'), /\| idle: no ready train \|/);
    assert.deepEqual(untouched(), blog);
  });
});

// protects: the walk green over a release that lays nothing where it moves, a pin beside a folder git would commit, or a bundle with no release (end to end)
test("[2766-48788e] the walk fails without the lay after the activation, the ignore line or the bundle's release", LINUX, async () => {
  await deploy('tram', HOLLOW);
  const desk = await pinned('tram', HOLLOW, '');
  await assert.rejects(activates('tram', HOLLOW, true), /git does not ignore rational-trains\//);

  put(desk, { '.gitignore': `${OWN_IGNORE}${IGNORE_LINE}\n` });
  await push(desk, 'the ignore line');
  await assert.rejects(activates('tram', HOLLOW, true), /^activation: FAILED at the machine step .* stays installed$/m);

  await passes([LAUNCHER, 'lay'], { cwd: desk });
  const bundle = await run(['bash', path.join(SYSTEM_FOLDER, 'ci/cloud-test.sh')], { cwd: desk });
  assert.notEqual(bundle.exit, 0, bundle.text);
  assert.match(bundle.text, /rational-trains\/ci\/run-tests\.sh: No such file or directory/);
});
