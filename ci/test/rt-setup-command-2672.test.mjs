import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { filesIn as files, setupMachine } from './fixtures/setup-machine.mjs';
import { N, N1, SOURCE } from './fixtures/seamless/world.mjs';

const { w, home, release, git, rtSetupOn: setupOn, product, merge, stateOf } = setupMachine();
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
// The newest release's own wizard cannot run, so a wizard that answers is a copy's.
fs.writeFileSync(path.join(release, 'train/setup/wizard.mjs'), "throw new Error('the wizard of the installed release');\n");

/** The launcher, as a person calls it; whatever it says names nothing the next release or a prune takes away. @param {string} cwd @param {string[]} args */
const rtSetup = (cwd, ...args) => rtSetupOn({}, cwd, ...args);
/** @param {Record<string, string>} more @param {string} cwd @param {string[]} args */
function rtSetupOn(more, cwd, ...args) {
  const r = setupOn(more, cwd, ...args);
  assert.ok(!r.text.includes(releasesDir(home)), r.text);
  return r;
}

// protects: a first look that writes, or that shows another release than the installed one (process)
test('[2672-7eb308] rt setup --dry-run in a product with no copy shows the installed release\'s first copy and writes nothing', () => {
  const root = product('looked-at');
  const was = [stateOf(root), files(home)];
  for (const cwd of [root, path.join(root, 'src')]) {
    const r = rtSetup(cwd, '--source', SOURCE, '--dry-run');
    assert.equal(r.code, 0, r.text);
    assert.match(r.out, new RegExp(`^rt setup: this product starts on a pin: [^\\n]*\\nrt setup: example-owner/looked-at \\(${root}\\), one commit on rational-trains/install-v${N1.replaceAll('.', '\\.')}, from its HEAD; nothing is pushed\\n`));
    assert.match(r.out, /\na dry run: nothing written\./);
  }
  const older = rtSetupOn({ RT_VERSION: N }, root, '--source', SOURCE, '--dry-run');
  assert.ok(older.out.includes(`one commit on rational-trains/install-v${N},`), `the release that runs, never the source's newest: ${older.text}`);
  assert.deepEqual([stateOf(root), files(home)], was);
});

// protects: a person left after the merge with no way on, or handed the release's wizard in place of their copy's (process)
test('[2672-3097fd] rt setup --copy lays the installed release on the install branch, and after the merge starts the wizard from the copy', () => {
  const root = product('shop');
  const branch = `rational-trains/install-v${N1}`;
  const laid = rtSetup(root, '--source', SOURCE, '--copy');
  assert.equal(laid.code, 0, laid.text);
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), branch);
  assert.equal(fs.readFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'utf8'), `${N1}\n`);
  assert.equal(git(root, 'rev-list', '--count', 'main..HEAD'), '1');
  assert.equal(laid.out.split('\n').at(-1), '  rt setup');

  git(root, 'checkout', '-q', 'main');
  const early = rtSetup(root, '--source', SOURCE);
  assert.equal(early.code, 2, early.text);
  assert.match(early.out, /^rt setup: refused, nothing written: the branch \S+ is there already: once its pull request has merged, .* checkout main, then .* pull --ff-only origin main, then rt setup;/);
  git(root, 'checkout', '-q', branch);

  merge('shop', root, branch);
  git(root, 'fetch', '-q', 'origin');

  const onBranch = rtSetup(root, '--plan', '--json');
  assert.equal(onBranch.code, 1, onBranch.text);
  assert.deepEqual(JSON.parse(onBranch.out).preflight.commands.map((/** @type {{ name: string }} */ c) => c.name), ['preflight.checkout', 'preflight.pull']);
  git(root, 'checkout', '-q', 'main');
  git(root, 'pull', '-q', '--ff-only', 'origin', 'main');
  const plan = rtSetup(path.join(root, 'src'), '--plan', '--json', '--quick', '--only', 'product');
  assert.equal(plan.code, 0, plan.text);
  assert.deepEqual(JSON.parse(plan.out).steps.map((/** @type {{ id: string }} */ s) => s.id), ['product']);

  const naming = git(root, 'ls-files').split('\n').filter((rel) => fs.readFileSync(path.join(root, rel), 'utf8').includes(releasesDir(home)));
  assert.deepEqual(naming, [], 'no file it lays leads into the releases');
});

/** @param {string} why */
const said = (why) => ({ out: `rt setup: refused, nothing written: ${why}`, text: `rt setup: refused, nothing written: ${why}\n` });

// protects: the printed next command installing into the checkout the terminal is in, in place of the one --root named (process)
test('rt setup --root names that checkout again in the command it goes on with', () => {
  const [here, there] = [product('here'), product('there')];
  const was = stateOf(here);
  const laid = rtSetup(here, '--source', SOURCE, '--copy', '--root', '../there');
  assert.equal(laid.code, 0, laid.text);
  assert.equal(laid.out.split('\n').at(-1), `  rt setup --root ${there}`);
  git(there, 'checkout', '-q', 'main');
  assert.ok(rtSetup(here, '--source', SOURCE, '--root', there).out.includes(`pull --ff-only origin main, then rt setup --root ${there};`));
  assert.deepEqual(stateOf(here), was);
});

// protects: a copy of the system laid into the system itself, or a folder with no repository written into (process)
test("[2672-1e5000] in the system's own checkout and outside git rt setup says why in one sentence and writes nothing", () => {
  const system = path.join(w.dir, 'system');
  const plain = path.join(w.dir, 'a plain folder');
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, 'notes.txt'), 'mine\n');
  const projects = path.join(w.dir, 'projects');
  git(w.dir, 'clone', '-q', system, path.join(projects, 'rational-trains'));
  const was = [stateOf(system), files(plain), files(projects), files(home)];
  for (const more of [[], ['--dry-run']]) {
    assert.deepEqual(rtSetup(system, ...more), { code: 2, ...said("it is the system's own checkout: run rt setup in your product's") });
    assert.deepEqual(rtSetup(plain, ...more), { code: 2, ...said(`${plain} is not a git checkout's root: run rt setup in your product's checkout`) });
    assert.deepEqual(rtSetup(projects, ...more), { code: 2, ...said(`${projects} is not a git checkout's root: run rt setup in your product's checkout`) }, 'a clone of the system beside the projects is no copy');
  }
  assert.deepEqual([stateOf(system), files(plain), files(projects), files(home)], was);
});

// protects: a repair that starts a script in a release rt prune may have removed by then (process)
test('[2672-20d2b3] no line of rt setup names a path inside the releases\' folder, a refusal\'s repair and a failed run included', () => {
  const old = product('old-copy', { 'rational-trains/VERSION': '0.7.5\n' });
  const outside = product('outside-the-range', { 'rational-trains/VERSION': '0.7.10\n', 'rational-trains/train/update.mjs': '' });
  for (const root of [old, outside]) {
    const r = rtSetup(root, '--source', SOURCE);
    assert.equal(r.code, 2, r.text);
    const beside = path.join(w.dir, `rational-trains-v${N1}`);
    assert.ok(r.out.includes(`git clone -q --branch v${N1} https://github.com/${SOURCE}.git ${beside}, then node ${beside}/train/uninstall.mjs --root ${root} --keep-journal`), r.text);
  }

  const hooked = product('hooked');
  const hook = path.join(hooked, '.git/hooks/pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho "" >> rational-trains/VERSION\ngit add rational-trains/VERSION\n', { mode: 0o755 });
  const failed = rtSetup(hooked, '--source', SOURCE, '--copy');
  assert.equal(failed.code, 1, failed.text);
  assert.match(failed.out, /\nrt setup: the commit's copy no longer matches [^]* then run rt setup again\n[^]*\nNothing was kept: /);

  const usage = rtSetup(hooked, '--nonsense');
  assert.equal(usage.code, 64, usage.text);
  assert.match(usage.out, /^usage: rt setup \[--to v<version>\]/);
});
