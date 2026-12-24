import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { assetNames } from '../../train/release-artifact.mjs';
import { N, N1, SOURCE, world } from './fixtures/seamless/world.mjs';

const w = world();
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));

// One machine with two installed releases; the newest one's own wizard cannot run, so a wizard that answers is a copy's.
const home = path.join(w.dir, 'machine');
for (const version of [N, N1]) {
  const laid = path.join(releasesDir(home), version);
  fs.mkdirSync(laid, { recursive: true });
  const from = path.join(w.hub, `${SOURCE}.releases`, `v${version}`);
  execFileSync('tar', ['-xzf', path.join(from, assetNames(version)[0]), '-C', laid]);
  fs.copyFileSync(path.join(from, 'manifest.json'), path.join(laid, 'manifest.json'));
}
const release = path.join(releasesDir(home), N1, SYSTEM_FOLDER);
fs.writeFileSync(path.join(release, 'train/setup/wizard.mjs'), "throw new Error('the wizard of the installed release');\n");

const { git, env } = w.factory();
// The person's git has no stand-in for github.com, so a product's origin reads as the GitHub repository it is.
fs.writeFileSync(path.join(home, 'gitconfig'), '[user]\n\tname = t\n\temail = t@t\n');
const machine = { ...env, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), DISPATCH_CHECKOUT: undefined, DISPATCH_WORKTREE: undefined };

/** The launcher, as a person calls it; whatever it says names nothing the next release or a prune takes away. @param {string} cwd @param {string[]} args */
const rtSetup = (cwd, ...args) => rtSetupOn({}, cwd, ...args);
/** @param {Record<string, string>} more @param {string} cwd @param {string[]} args */
function rtSetupOn(more, cwd, ...args) {
  const r = spawnSync('sh', [path.join(release, 'bin/rt'), 'setup', ...args], { cwd, env: { ...machine, ...more }, encoding: 'utf8', timeout: 300_000 });
  const text = `${r.stdout}${r.stderr}`;
  assert.ok(!text.includes(releasesDir(home)), text);
  return { code: r.status, out: r.stdout.trimEnd(), text };
}

/** A person's product, cloned from its repository; `files` are its own. @param {string} name @param {Record<string, string>} [files] */
function product(name, files = {}) {
  const [bare, root] = [path.join(w.hub, 'example-owner', `${name}.git`), path.join(w.dir, name)];
  git(w.dir, 'init', '-q', '--bare', '-b', 'main', bare);
  git(w.dir, 'clone', '-q', `https://github.com/example-owner/${name}.git`, root);
  for (const [rel, text] of Object.entries({ 'package.json': '{"version":"1.2.3"}\n', 'src/app.js': 'the product\n', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  git(root, 'switch', '-q', '-C', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  git(root, 'push', '-q', '-u', 'origin', 'main');
  return root;
}

/** Every file with its content, a repository's own folder left out. @param {string} dir */
const files = (dir) =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !path.relative(dir, e.parentPath).split(path.sep).includes('.git'))
    .map((e) => `${path.relative(dir, path.join(e.parentPath, e.name))} ${createHash('sha256').update(fs.readFileSync(path.join(e.parentPath, e.name))).digest('hex')}`).sort();
/** @param {string} root */
const stateOf = (root) => [files(root), git(root, 'for-each-ref'), git(root, 'symbolic-ref', 'HEAD'), git(root, 'status', '--porcelain')];

// protects: a first look that writes, or that shows another release than the installed one (process)
test('[2672-7eb308] rt setup --dry-run in a product with no copy shows the installed release\'s first copy and writes nothing', () => {
  const root = product('looked-at');
  const was = [stateOf(root), files(home)];
  for (const cwd of [root, path.join(root, 'src')]) {
    const r = rtSetup(cwd, '--source', SOURCE, '--dry-run');
    assert.equal(r.code, 0, r.text);
    assert.match(r.out, new RegExp(`^rt setup: example-owner/looked-at \\(${root}\\), one commit on rational-trains/install-v${N1.replaceAll('.', '\\.')}, from its HEAD; nothing is pushed\\n`));
    assert.match(r.out, /\na dry run: nothing written\./);
  }
  const older = rtSetupOn({ RT_VERSION: N }, root, '--source', SOURCE, '--dry-run');
  assert.ok(older.out.includes(`one commit on rational-trains/install-v${N},`), `the release that runs, never the source's newest: ${older.text}`);
  assert.deepEqual([stateOf(root), files(home)], was);
});

// protects: a person left after the merge with no way on, or handed the release's wizard in place of their copy's (process)
test('[2672-3097fd] rt setup lays the installed release on the install branch, and after the merge starts the wizard from the copy', () => {
  const root = product('shop');
  const branch = `rational-trains/install-v${N1}`;
  const laid = rtSetup(root, '--source', SOURCE);
  assert.equal(laid.code, 0, laid.text);
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), branch);
  assert.equal(fs.readFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'utf8'), `${N1}\n`);
  assert.equal(git(root, 'rev-list', '--count', 'main..HEAD'), '1');
  assert.equal(laid.out.split('\n').at(-1), '  rt setup');

  git(root, 'push', '-q', '-u', 'origin', branch);
  git(root, 'checkout', '-q', 'main');
  const early = rtSetup(root, '--source', SOURCE);
  assert.equal(early.code, 2, early.text);
  assert.match(early.out, /^rt setup: refused, nothing written: the branch \S+ is there already: once its pull request has merged, .* checkout main, then .* pull --ff-only origin main, then rt setup;/);
  git(root, 'checkout', '-q', branch);

  const elsewhere = path.join(w.dir, 'merge');
  git(w.dir, 'clone', '-q', 'https://github.com/example-owner/shop.git', elsewhere);
  git(elsewhere, 'merge', '-q', '--no-ff', '-m', 'the install', `origin/${branch}`);
  git(elsewhere, 'push', '-q', 'origin', 'main');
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
  const laid = rtSetup(here, '--source', SOURCE, '--root', '../there');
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
  const failed = rtSetup(hooked, '--source', SOURCE);
  assert.equal(failed.code, 1, failed.text);
  assert.match(failed.out, /\nrt setup: the commit's copy no longer matches [^]* then run rt setup again\n[^]*\nNothing was kept: /);

  const usage = rtSetup(hooked, '--nonsense');
  assert.equal(usage.code, 64, usage.text);
  assert.match(usage.out, /^usage: rt setup \[--to v<version>\]/);
});
