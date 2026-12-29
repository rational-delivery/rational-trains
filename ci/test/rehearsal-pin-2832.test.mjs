import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { candidate, FACTORY, git, names, OWNER, published, stateOf, world } from './fixtures/rehearsal-world.mjs';
import { IGNORE_LINE, PIN_FILE } from '../../lib/pin.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { putRelease } from '../../train/setup/rehearsal-pin.mjs';

const [ONE, TWO, THREE, SYSTEM] = names(4);
const LOCAL = ['wizard', 'conf', 'machine', 'check', 'telemetry'];
const CHECKOUT = ['create', 'clone', 'bootstrap', 'merge', ...LOCAL];
const PLUGIN = ['create', 'clone', 'plugin', 'bootstrap', 'merge', 'wizard', 'conf', 'teammate', 'machine', 'check', 'telemetry'];
const WALKED = [...CHECKOUT, 'bridge', 'inject', 'candidate', 'remove', 'delete'];

/** A release check from `n` to `next`, run as often as the test asks; `clone`: a repository's checkout. @param {string} n @param {string} next */
function checkOf(n, next) {
  const built = candidate(n, next);
  const w = world();
  published(w, { n, from: built.candidate, artifact: built.n });
  const args = ['--release-check', '--from', built.candidate, '--source', FACTORY, '--walk', `v0.1.0,v${n}`];
  const run = (/** @type {Record<string, unknown>} */ set) => (w.set({ commits: true, ...set }), w.run(args));
  const push = (/** @type {string} */ name) => execFileSync('git', ['-C', path.join(w.scratch, name), 'push', '-q', '--no-verify', path.join(w.hub, OWNER, `${name}.git`), 'HEAD:main'], { stdio: 'pipe' });
  return { w, run, push, clone: (/** @type {string} */ name) => path.join(w.scratch, name), home: (/** @type {string} */ name) => path.join(w.scratch, `${name}.profiles`, 'profile') };
}

/** Each repository's rungs in their order, every one of them ✅. @param {ReturnType<typeof world>} w */
const greenRungs = (w) => stateOf(w).repos.map((/** @type {any} */ r) => Object.entries(r.rungs).filter(([, x]) => /** @type {any} */ (x).mark === '✅').map(([name]) => name));
/** Made by the first test that asks for it, and by no other. @template T @param {() => Promise<T>} make @returns {() => Promise<T>} */
const once = (make) => {
  /** @type {Promise<T> | undefined} */
  let made;
  return () => (made ??= make());
};
const line = (/** @type {string} */ text, /** @type {string} */ start) => text.split('\n').find((l) => l.startsWith(start)) ?? `no line starts with: ${start}`;

/** 0.8.12 before 0.8.13: a first run whose move leaves a file in git, one with that file taken out by hand and a teammate who gets no plugin, then all of it right. */
const older = once(async () => {
  const at = checkOf('0.8.12', '0.8.13');
  const failed = await at.run({ leavesTracked: true });
  for (const name of [ONE, TWO]) {
    git(at.clone(name), 'rm', '-q', '--cached', `${SYSTEM_FOLDER}/VERSION`);
    git(at.clone(name), 'commit', '-qm', 'the file out');
    at.push(name);
  }
  const apart = await at.run({ leavesTracked: false, noFetch: true });
  return { ...at, failed, apart, done: await at.run({ noFetch: false }) };
});

// protects: [2832-49f600] a move to a pin called green while git still holds a file of the system (integration)
test('[2832-49f600] a move that leaves one tracked file under rational-trains/ is the pin rung\'s ❌, by its name', async () => {
  const { failed } = await older();
  assert.equal(failed.code, 1, failed.text);
  for (const name of [ONE, TWO]) assert.equal(line(failed.text, `❌ ${name} `), `❌ ${name} pin: git still tracks ${SYSTEM_FOLDER}/VERSION`);
});

// protects: [2832-360f70] a release whose own move to a pin and back no real product has walked before it is published (integration)
test('[2832-360f70] the check of 0.8.12 before 0.8.13 walks pin and unpin between health and rollback on both channels, and starts a product on a pin', async () => {
  const { w, done } = await older();
  assert.equal(done.code, 0, done.text);
  const last = ['update', 'health', 'pin', 'unpin', 'rollback', 'remove'];
  assert.deepEqual(greenRungs(w), [[...CHECKOUT, ...last, 'start', 'delete'], [...PLUGIN, ...last, 'delete'], WALKED]);
  const asked = w.calls().filter((l) => l.startsWith('rt upgrade '));
  for (const name of [ONE, TWO]) assert.deepEqual([...new Set(asked.filter((l) => l.includes(` ${name} `)))], [`rt upgrade --pin --deployment ${name} --yes at 0.8.13`, `rt upgrade --unpin --deployment ${name} at 0.8.13`], 'nobody is asked, and the release is named');
  const report = w.report();
  for (const name of [ONE, TWO]) assert.match(report, new RegExp(`^## ${name} \\(.*\\)\\n\\nIt ran on a committed copy, moved to a pin and back at N\\+1\\.$`, 'm'));
});

// protects: [2832-1cdd4d] the bridge walk, which older updaters run, given a rung or a pin that they do not know (integration)
test('[2832-1cdd4d] the bridge walk has the rungs it had, on a committed copy', async () => {
  const { w } = await older();
  assert.deepEqual(greenRungs(w)[2], WALKED);
  assert.match(w.report(), new RegExp(`^## ${THREE} \\(.*the bridge walk\\)\\n\\nIt ran on a committed copy\\.$`, 'm'));
});

/** 0.8.13 before 0.8.14: the release lost after the pull, and a copy that is not the release's; then a removal that leaves the schedule, and one that leaves the pin; then all of it right. */
const newer = once(async () => {
  const at = checkOf('0.8.13', '0.8.14');
  const lost = await at.run({ losesRelease: true, editsCopy: true });
  const [two, release] = [at.clone(TWO), path.join(releasesDir(at.home(TWO)), '0.8.14')];
  fs.copyFileSync(path.join(release, SYSTEM_FOLDER, 'README.md'), path.join(two, SYSTEM_FOLDER, 'README.md'));
  execFileSync(process.execPath, [path.join(release, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--write', '--source', `${OWNER}/${SYSTEM}`, '--commit', 'c0ffee1c0ffee1c0ffee1c0ffee1c0ffee1c0ffe', '--root', two], { stdio: 'pipe' });
  git(two, 'commit', '-qam', "the release's own file back");
  at.push(TWO);
  const ticks = await at.run({ losesRelease: false, editsCopy: false, keepsPin: true, keepsSchedule: true });
  const kept = await at.run({ keepsSchedule: false });
  const one = at.clone(ONE);
  fs.rmSync(path.join(one, PIN_FILE));
  fs.writeFileSync(path.join(one, '.gitignore'), fs.readFileSync(path.join(one, '.gitignore'), 'utf8').replace(`${IGNORE_LINE}\n`, ''));
  git(one, 'commit', '-qam', 'the pin out');
  return { ...at, lost, ticks, kept, done: await at.run({ keepsPin: false }) };
});

// protects: [2832-993d58] a release that is not laid after a pull read as a checkout of no version, which sends a person after the update (integration)
test("[2832-993d58] a lay that fails after the update's pull is the rung's ❌ in the lay's own words", async () => {
  const { lost } = await newer();
  const said = line(lost.text, `❌ ${ONE} `);
  assert.match(said, new RegExp(`^❌ ${ONE} update: .*rt lay --no-fetch: .*release 0\\.8\\.14 is not installed`));
  assert.doesNotMatch(said, /no version/);
});

// protects: a move back that is green over a copy no release holds, its record written over the edit (integration)
test("a move back to a copy that is not the release's is the unpin rung's ❌, and names the file", async () => {
  const { lost } = await newer();
  assert.match(line(lost.text, `❌ ${TWO} `), new RegExp(`^❌ ${TWO} unpin: the release 0\\.8\\.14 installed here is not the one the copy .*: changed ${SYSTEM_FOLDER}/README\\.md\\.`));
});

// protects: [2832-41a0bb] a removal called clean that leaves the product on a pin, or its folder ignored for good (integration)
test('[2832-41a0bb] a removal that leaves the pin and the ignore line is ❌ and names both', async () => {
  const { kept } = await newer();
  assert.equal(line(kept.text, `❌ ${ONE} `), `❌ ${ONE} remove: left behind: ${ONE}: ${PIN_FILE}; ${ONE}: .gitignore's line ${IGNORE_LINE}`);
});

// protects: a removal called clean while cron goes on ticking a product that is gone, its line `rt tick --checkout` and no script's path (integration)
test("a removal that leaves a pinned product's schedule is ❌ and names it", async () => {
  const { ticks } = await newer();
  assert.match(line(ticks.text, `❌ ${ONE} `), /^❌ \S+ remove: uninstall: train\/uninstall\.mjs exit 0 .*; still on this machine: the dispatcher's crontab line$/);
});

// protects: [2832-31fe3a] an update, a rollback or a removal that works on a committed copy alone, published for products that start on a pin (integration)
test('[2832-31fe3a] the check of 0.8.13 before 0.8.14 installs, updates, rolls back and removes one repository on the pin, and walks the other through pin and unpin', async () => {
  const { w, lost, ticks, done } = await newer();
  assert.equal(done.code, 0, done.text);
  assert.deepEqual(greenRungs(w), [[...CHECKOUT, 'update', 'health', 'rollback', 'remove', 'start', 'delete'], [...PLUGIN, 'update', 'health', 'pin', 'unpin', 'rollback', 'remove', 'delete'], WALKED]);
  assert.match(line(lost.text, `✅ ${ONE} bootstrap`), /, on a pin$/);
  assert.match(line(ticks.text, `✅ ${ONE} update`), /from the laid release at v0\.8\.13, .*: the laid release at v0\.8\.14, /);
  assert.match(line(ticks.text, `✅ ${ONE} rollback`), /: the laid release at v0\.8\.13, /);
  const report = w.report();
  assert.match(report, new RegExp(`^## ${ONE} \\(.*\\)\\n\\nIt ran on a pin, its release laid on its own machine\\.$`, 'm'));
  assert.match(report, new RegExp(`^## ${TWO} \\(.*\\)\\n\\nIt ran on a committed copy, moved to a pin and back at N\\+1\\.$`, 'm'));
});

// protects: [2832-45d524] a colleague's clone of a pinned product, which has no system until its release is laid, broken by a release whose check never tried one (integration)
test("[2832-45d524] a teammate's fresh clone of a pinned product lays its release and passes the teammate's check, in the pin rung; one that does not is its ❌", async () => {
  const { w, apart, done } = await older();
  assert.equal(line(apart.text, `❌ ${TWO} `), `❌ ${TWO} pin: a teammate on the pin: claude plugin install rational-trains@rational-delivery --scope project: no marketplace rational-delivery`);
  assert.match(line(done.text, `✅ ${TWO} pin`), /; a teammate on it: a fresh clone in a second, empty profile, .*: rational-trains@rational-delivery 0\.8\.13, the laid release's, loaded, each of its \d+ skills listed once, the tree left clean$/);
  assert.match(line(apart.text, `✅ ${ONE} pin`), /the dispatcher's worktree on the pin$/, 'a checkout has no teammate rung');
  assert.deepEqual(fs.readdirSync(releasesDir(path.join(w.scratch, `${TWO}.profiles`, 'teammate'))), ['0.8.13'], "on the teammate's own machine");
});

/** What of releases and launchers a HOME holds. @param {string} home */
const putIn = (home) => [releasesDir(home), path.join(home, '.local', 'bin')].flatMap((dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []));

// protects: [2832-4fca2e] a release nobody checked run by every rung after it, or the rehearsal's release on the owner's own machine (integration)
test("[2832-4fca2e] a release whose artifact does not match its manifest is not put on the machine, and none is put under your own HOME", () => {
  const w = world();
  const built = candidate('0.8.13', '0.8.14');
  published(w, { n: '0.8.13', from: built.candidate, artifact: built.n });
  fs.mkdirSync(w.scratch, { recursive: true });
  const c = /** @type {any} */ ({ io: w.io, scratch: w.scratch, state: { system: { repo: FACTORY } } });
  const home = path.join(w.scratch, `${ONE}.profiles`, 'profile');
  const tarball = path.join(w.hub, `${FACTORY}.releases`, 'v0.8.13', 'rational-trains-0.8.13-copy.tar.gz');
  const bytes = fs.readFileSync(tarball);

  fs.writeFileSync(tarball, Buffer.concat([bytes, Buffer.from('more')]));
  assert.match(String(putRelease(c, home, '0.8.13')), /^v0\.8\.13 is not put on the repository's own machine: the release v0\.8\.13 of .* does not match its artifact/);
  assert.deepEqual([putIn(home), fs.readdirSync(w.scratch)], [[], []]);

  fs.writeFileSync(tarball, bytes);
  assert.equal(putRelease(c, home, '0.8.13'), null);
  assert.deepEqual(putIn(home), ['0.8.13', 'rational-trains', 'rt']);
  for (const own of [w.home, path.join(w.scratch, '..', 'elsewhere')]) {
    assert.match(String(putRelease(c, own, '0.8.13')), /it is no machine of this rehearsal's$/);
    assert.deepEqual(putIn(own), []);
  }
});
