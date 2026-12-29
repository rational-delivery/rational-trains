import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { PIN_FILE, pinText, readPin } from '../../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { ledgerFile, readLedger } from '../../lib/update-migrations.mjs';
import { commitOwn } from '../../train/update-kept.mjs';
import { completeRepair, openRepair, workspaceAt } from '../../train/update-repair.mjs';
import { deployment, dir, envText, forge, git, go, R1, R2, R3, read, releasesWhole, SKILL, standing, unmoved } from './fixtures/pinned-updates.mjs';

/** As rt upgrade starts it. */
const ALONE = { yes: undefined, unattended: true, json: true };
const PULL_REQUEST = ['.claude/settings.json', `.claude/${SKILL}`, 'CHANGELOG.md', 'VERSION', PIN_FILE];

// protects: an update that refuses a pinned product, or commits the release git ignores (integration)
test('[2825-1d7468] a pinned product goes to the next release: the pull request holds its pin and what an update of a copy holds beside the copy', async () => {
  const p = deployment();
  const g = forge(p);
  const r = await go(p, g, { to: `v${R2}`, ...ALONE });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(g.files, PULL_REQUEST);
  assert.deepEqual(standing(p), { main: R2, runs: R2, laid: 'ok' });
  assert.equal(JSON.parse(String(r.out.at(-1))).state, 'updated', r.text);
  assert.deepEqual(releasesWhole(p), [R1, R2], 'the target is installed beside the one before it');
  assert.deepEqual(readPin(p.wt)?.source, readPin(p.repo)?.source);
});

// protects: a hop over a release that skips its migration, or runs it twice (integration)
test('[2825-cb0555] two releases behind, one update takes it there, each migration once and in order', async () => {
  const p = deployment();
  const g = forge(p);
  const r = await go(p, g);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([standing(p), g.files], [{ main: R3, runs: R3, laid: 'ok' }, PULL_REQUEST]);
  const { migrated, history } = readLedger(ledgerFile(p.home, null));
  assert.deepEqual([read(p.envFile), migrated, history.map((h) => h.entry)], [envText(R3), R3, [R2, R3]], r.text);
});

const inTrial = (/** @type {string} */ root) => root.includes('rational-trains-update');

// protects: a release that does not start reaching main or the machine (integration)
test('[2825-c24435] a target that fails its smoke in the trial leaves the old pin on main and the old release running', async () => {
  const p = deployment();
  const before = unmoved(p);
  const r = await go(p, forge(p), { to: `v${R2}`, broken: inTrial });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /the trial: FAILED at the smoke \(step 5\); the old version is in place/);
  assert.deepEqual([unmoved(p), standing(p)], [before, { main: R1, runs: R1, laid: 'ok' }]);
});

// protects: a repair of a pinned update judged by a laid release the session edited, which git never shows (integration)
test("a session's repair is judged by the release itself, never by an edit of its laid folder", async () => {
  const p = deployment();
  const g = forge(p);
  const failed = await go(p, g, { to: `v${R2}`, ...ALONE, broken: inTrial });
  assert.equal(failed.code, 1, failed.text);
  const at = () => /** @type {import('../../train/update-repair.mjs').Workspace} */ (workspaceAt({ root: p.repo, version: R2, deployment: null }));
  openRepair(at());
  fs.appendFileSync(path.join(p.trial, SYSTEM_FOLDER, 'README.md'), 'an edit\n');
  fs.writeFileSync(path.join(p.trial, 'repaired.txt'), 'by a session\n');
  git(p.trial, 'add', '-A');
  git(p.trial, 'commit', '-qm', 'the repair');
  completeRepair(at());
  const r = await go(p, g, { to: `v${R2}`, ...ALONE });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([standing(p).main, g.files], [R2, [...PULL_REQUEST, 'repaired.txt'].sort()]);
});

// protects: a pinned release taken from a repository the installer never reads, in place of a refusal (integration)
test("a target that is not installed, from a source of the pin's own, is refused with exit 2 in the lay's words and changes nothing", async () => {
  const p = deployment({ source: 'example-owner/elsewhere' });
  const before = unmoved(p);
  const r = await go(p, forge(p), { to: `v${R2}` });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /^release 0\.8\.12 is not installed on this machine, and rational-trains\.pin takes it from example-owner\/elsewhere, where the installer reads /m);
  assert.deepEqual([unmoved(p), standing(p).runs, releasesWhole(p)], [before, R1, [R1]]);
});

/** What commitOwn stages of an update in `worktree`. @param {string} worktree @returns {string[]} */
function stagedIn(worktree) {
  /** @type {string[][]} */
  const calls = [];
  const u = { stand: { to: R2, down: false }, from: R1, t: { worktree, migrated: { files: ['rational-trains.product.conf'] }, skills: [`.claude/${SKILL}`] }, git: (/** @type {string} */ _dir, /** @type {string[]} */ args) => (calls.push(args), { status: 0, stdout: '', stderr: '' }) };
  assert.equal(commitOwn(/** @type {any} */ (u), ['VERSION']), null);
  return calls[0];
}

// protects: [2825-5ce3be] a committed copy's update that stages other paths since a pin has its own (unit)
test('an update of a committed copy stages the folder and its record, as before; a pinned one its pin in their place', () => {
  const [copy, pin] = ['staged-copy', 'staged-pin'].map((n) => path.join(dir, n));
  fs.mkdirSync(copy);
  fs.mkdirSync(pin);
  fs.writeFileSync(path.join(pin, PIN_FILE), pinText({ release: R2, manifest: '0'.repeat(64), source: 'o/r' }));
  const rest = ['VERSION', 'rational-trains.product.conf', `.claude/${SKILL}`];
  assert.deepEqual(stagedIn(copy), ['add', SYSTEM_FOLDER, COPY_FILE, ...rest]);
  assert.deepEqual(stagedIn(pin), ['add', PIN_FILE, ...rest]);
});

const RELEASE = `import { execFileSync } from 'node:child_process';
const { trainRelease, writeSystemRelease } = await import('./rational-trains/train/train-release.mjs');
const said = [];
const tried = (act) => { try { act(); } catch (error) { said.push(error.message); } };
const o = { train: 900, dryRun: true, sh: (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }), readTrainImpl: () => ({ title: 'Autopilot train: Words', body: '**Short name:** Words\\n**Version:** 1.0.1\\n\\n| # | car |\\n|---|---|\\n| 1 | #901: x |\\n', cars: [901] }), log: (line) => said.push(line) };
tried(() => trainRelease(o));
tried(() => trainRelease({ ...o, systemBump: 'minor' }));
tried(() => writeSystemRelease());
console.log(JSON.stringify(said.filter((line) => /the system here is|asks for a system release/.test(line))));
`;

/** What the product's own train-release.mjs says of the system on a train branch. @param {boolean} pin @returns {string[]} */
function saidOfTheSystem(pin) {
  const { repo, env } = deployment({ pin });
  git(repo, 'switch', '-qc', 'train/1.0.1');
  fs.mkdirSync(path.join(repo, 'changelog.d'));
  fs.writeFileSync(path.join(repo, 'changelog.d/901.md'), '- **A word** (#901).\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'a car');
  git(repo, 'push', '-q', 'origin', 'train/1.0.1');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', RELEASE], { cwd: repo, env: { ...env, RT_PRODUCT_ROOT: repo }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(String(r.stdout.trim().split('\n').at(-1)));
}

// protects: a pinned product's release that calls the system a copy (integration)
test("[2825-2c71b8] a train's release and its refusal of a system release name what the product holds: the pin, or the copy in today's words", () => {
  const refused = (/** @type {string} */ what, /** @type {string} */ held, /** @type {string} */ from) => `${what} asks for a system release, and this product holds the system as ${held}: the system is released in its own repository, never from the ${from}`;
  const pinned = saidOfTheSystem(true);
  assert.deepEqual(pinned, [
    `== the system here is the release ${PIN_FILE} names: no system release, and rational-trains/changelog.d/ is left as it is (86.md: that release's, never this one's)`,
    ...['--system-bump minor', '--system'].map((what) => refused(what, `a release named by ${PIN_FILE}`, 'laid release')),
  ]);
  assert.ok(pinned.every((line) => !/copy/.test(line)));
  assert.deepEqual(saidOfTheSystem(false), [
    `== the system here is the product's copy (${COPY_FILE}): no system release, and rational-trains/changelog.d/ is left as it is (86.md: the copy's, never this release's)`,
    ...['--system-bump minor', '--system'].map((what) => refused(what, `a copy (${COPY_FILE})`, 'copy')),
  ]);
});
