import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { MARK } from '../../train/deployment.mjs';
import { callLine, main as guard } from '../../train/push-guard.mjs';
import { machineInstallStep, onMain } from '../../train/setup/steps/60-machine-install.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';
import { dryMachine, MACHINE, migrateMachine } from '../../train/update-migrate.mjs';

const box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1870-')));
after(() => fs.rmSync(box, { recursive: true, force: true }));
const BIN = path.join(box, 'bin');
fs.mkdirSync(BIN);
for (const tool of ['systemctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
Object.assign(process.env, { PATH: `${BIN}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(box, 'no-global-config') });
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const PRODUCT = 'RT_APP_DIR=app\nRT_QA_DIR=qa\nRT_FLAG_REGISTRY=app/flags.js\nRT_VERSION_LINE=1.0\n';
const GITHUB = 'https://github.com/example-owner/example-repo.git';
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const real = (/** @type {string} */ file, /** @type {string[]} */ args) => {
  const r = spawnSync(file, args, { encoding: 'utf8', env: ENV });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
const g = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
  const r = real('git', ['-C', cwd, ...args]);
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (/** @type {string} */ file, /** @type {string} */ text, mode = 0o755) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
};
const listing = (/** @type {string} */ dir) => fs.readdirSync(dir).toSorted().map((f) => `${f}:${fs.readFileSync(path.join(dir, f), 'utf8').length}`);

let n = 0;
/** A product on main as origin has it, its product file pushed, the real system linked in as its copy; the guard's install and git run for real, the rest stood in. */
function product() {
  n += 1;
  const at = path.join(box, `p${n}`);
  const [bare, checkout, home] = ['origin.git', 'checkout', 'home'].map((x) => path.join(at, x));
  fs.mkdirSync(home, { recursive: true });
  g(box, 'init', '-q', '--bare', '-b', 'main', bare);
  g(box, 'init', '-q', '-b', 'main', checkout);
  fs.writeFileSync(path.join(checkout, 'rational-trains.env'), 'RT_DEPLOYMENT=rd\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nRT_BOARD_NUMBER=none\nRT_GCP_PROJECT=none\n');
  fs.writeFileSync(path.join(checkout, '.gitignore'), 'rational-trains.env\nrational-trains\n');
  fs.writeFileSync(path.join(checkout, PRODUCT_FILE), PRODUCT);
  g(checkout, 'add', '-A');
  g(checkout, 'commit', '-qm', 'one');
  g(checkout, 'config', `url.${bare}.insteadOf`, GITHUB);
  g(checkout, 'remote', 'add', 'origin', GITHUB);
  g(checkout, 'push', '-q', '-u', 'origin', 'main');
  fs.symlinkSync(systemRoot(), path.join(checkout, 'rational-trains'));
  /** @type {string[][]} */
  const ran = [];
  const io = {
    root: checkout,
    home,
    env: { HOME: home, RT_PLATFORM_STANDIN: 'linux' },
    dryRun: false,
    tty: false,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      ran.push([file, ...args]);
      if (file === 'git' || String(args[0]).endsWith(path.join('train', 'push-guard.mjs'))) return real(file, args);
      return file.endsWith('dispatch.sh') ? ok('== installed: */5 * * * * … # #706 train dispatcher\n') : ok();
    },
    gh: () => assert.fail('gh'),
    say: () => {},
    ask: async () => false,
    prompt: async () => null,
    settings: () => loadSettings({ env: io.env, root: checkout, localDir: null, repoRoot: checkout }),
  };
  return { bare, checkout, home, io, ran, hooks: path.join(checkout, '.git', 'hooks') };
}

const step = machineInstallStep({ check: async () => ({ lines: ['== the check', 'This machine', '  ✅ a stand-in item'] }) });
/** The machine step's round that installs, `push: no` so nothing reaches a phone. @param {ReturnType<typeof product>} p @param {{ dryRun?: boolean }} [o] */
async function round(p, { dryRun = false } = {}) {
  const io = { ...p.io, dryRun };
  const ctx = { facts: {}, steps: ['machine-install'] };
  const facts = await step.detect(io, ctx);
  const out = await step.apply(facts, { push: 'no' }, io, ctx);
  return { facts, out, guard: out.lines.filter((l) => l.text.startsWith('push guard') || l.text === callLine()) };
}

/** @param {string} cwd */
const status = (cwd) => {
  const said = { stdout: '' };
  const code = guard(['--status'], { cwd, out: (l) => (said.stdout += `${l}\n`), err: () => {} });
  return [code, said.stdout];
};

// protects: [1870-c53e41] a fresh deployment whose primary checkout takes force-pushes and pushes to main, as no setup step installed its guard
test('[1870-c53e41] the machine step installs the guard in the primary checkout, and its read-back shows --status', async () => {
  const p = product();
  const { out, guard: lines, facts } = await round(p);
  assert.deepEqual(lines, [{ mark: MARK.ok, text: `push guard: installed in ${p.hooks}` }], out.lines.map((l) => `${l.mark} ${l.text}`).join('\n'));
  assert.deepEqual(status(p.checkout), [0, `push guard: installed in ${p.hooks}\n`]);
  const back = await step.after?.(facts, p.io, { facts: {}, steps: ['machine-install'] });
  assert.ok(back?.lines.some((l) => l.mark === MARK.ok && l.text === `push guard: installed in ${p.hooks}`), JSON.stringify(back?.lines));
  assert.ok(p.ran.some((r) => r.slice(1).join(' ') === `${path.join(p.checkout, 'rational-trains', 'train', 'push-guard.mjs')} --status --root ${p.checkout}`), 'the checkout\'s own copy, on the primary checkout');
  assert.deepEqual((await round(p)).guard, [{ mark: MARK.ok, text: `push guard: installed in ${p.hooks} already` }], 'a second run writes nothing');
});

// protects: [1870-ac2bdf] a dry run that writes a hook, or one that hides what the run would install
test('[1870-ac2bdf] the dry run says what the guard would install and writes nothing in the hooks folder', async () => {
  const p = product();
  const before = listing(p.hooks);
  const { guard: lines } = await round(p, { dryRun: true });
  assert.deepEqual(lines, [{ mark: MARK.notMine, text: `push guard: --dry-run, nothing written: would install in ${p.hooks}` }]);
  assert.ok(p.ran.some((r) => r.includes('--install') && r.includes('--dry-run')), 'push-guard.mjs --install --dry-run');
  assert.deepEqual(listing(p.hooks), before);
  assert.equal(status(p.checkout)[0], 1);
});

// protects: [1870-d5f7b0] a product's own pre-push written over, or kept without a word
test('[1870-d5f7b0] a foreign pre-push that never reads its own name is kept as pre-push.kept, and the step says so', async () => {
  const p = product();
  const theirs = '#!/bin/sh\necho "their hook: $1" >&2\n';
  write(path.join(p.hooks, 'pre-push'), theirs);
  const { guard: lines } = await round(p);
  const hook = path.join(p.hooks, 'pre-push');
  assert.deepEqual(lines, [
    { mark: MARK.ok, text: `push guard: kept ${hook} as ${hook}.kept, run after the guard's refusals pass` },
    { mark: MARK.ok, text: `push guard: installed in ${p.hooks}` },
  ]);
  assert.equal(fs.readFileSync(`${hook}.kept`, 'utf8'), theirs);
});

// protects: [1870-1cd401] a product's tracked hooks folder (husky, .githooks) written into by the setup
test('[1870-1cd401] with core.hooksPath the step shows the line to add, callLine, and writes nothing into that folder', async () => {
  const p = product();
  const tracked = path.join(p.checkout, '.githooks');
  write(path.join(tracked, 'pre-push'), '#!/bin/sh\nexit 0\n');
  g(p.checkout, 'config', 'core.hooksPath', '.githooks');
  const before = listing(tracked);
  const { out, guard: lines } = await round(p);
  assert.deepEqual(lines, [
    { mark: MARK.bad, text: 'push guard: not installed: core.hooksPath is .githooks, a folder this writes nothing into; add this line at the top of its pre-push:' },
    { mark: '', text: callLine() },
  ]);
  assert.equal(out.status, 1);
  assert.deepEqual(listing(tracked), before);
  assert.equal(fs.readFileSync(path.join(tracked, 'pre-push'), 'utf8'), '#!/bin/sh\nexit 0\n');
  assert.ok(!fs.existsSync(path.join(p.hooks, 'pre-push')));
});

// protects: [1870-9e7e52] a hook manager that dispatches by $0 renamed to pre-push.kept, so the product's checks stop running (#1622 L1)
test('[1870-9e7e52] a hook manager that dispatches by $0 stays untouched and is named; with the line added, its pre-push still runs and the guard refuses main', async () => {
  const p = product();
  const hook = path.join(p.hooks, 'pre-push');
  const acted = path.join(box, `husky-acted-${n}`);
  const manager = '#!/bin/sh\n# husky\n\n# Created by Husky v4.3.8\n\n. "$(dirname "$0")/husky.sh"\n';
  write(hook, manager);
  write(path.join(p.hooks, 'husky.sh'), `hookName=$(basename "$0")\n[ "$hookName" = pre-push ] && echo "$hookName" >> '${acted}'\n:\n`, 0o644);
  const { guard: lines } = await round(p);
  assert.deepEqual(lines, [
    { mark: MARK.bad, text: `push guard: not installed: ${hook} reads the name it runs under ($0), as a hook manager that dispatches by it does (husky v4, yorkie), so as pre-push.kept it would run none of its checks; add this line at the top of ${hook}:` },
    { mark: '', text: callLine() },
  ]);
  assert.deepEqual([fs.readFileSync(hook, 'utf8'), fs.existsSync(`${hook}.kept`)], [manager, false]);

  write(hook, manager.replace('#!/bin/sh\n', `#!/bin/sh\n${callLine()}\n`));
  assert.deepEqual(status(p.checkout), [0, `push guard: installed in ${p.hooks}\n`]);
  g(p.checkout, 'switch', '-q', '-c', 'feat/1-x');
  g(p.checkout, 'commit', '-q', '--allow-empty', '-m', 'x');
  g(p.checkout, 'push', '-q', 'origin', 'feat/1-x');
  assert.equal(fs.readFileSync(acted, 'utf8'), 'pre-push\n', "the manager's own pre-push ran, by its own name");
  const refused = real('git', ['-C', p.checkout, 'push', 'origin', 'feat/1-x:main']);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /push guard: push refused: main: main changes through a pull request/);
  assert.equal(fs.readFileSync(acted, 'utf8'), 'pre-push\n', 'a refused push never reaches it');
});

// protects: a hook whose rename safety cannot be read (a binary, a file another shell line runs) renamed anyway
test('#1870 a hook that is no readable script, or that runs another file in its shell, stays untouched with the line to add', () => {
  const p = product();
  const hook = path.join(p.hooks, 'pre-push');
  for (const [text, why] of [['\u007fELF\0\0binary', 'is no script this can read'], ['#!/bin/sh\n. ./scripts/hooks.sh\n', 'runs another file in its own shell']]) {
    write(hook, text);
    const said = { stdout: '' };
    assert.equal(guard(['--install', '--root', p.checkout], { cwd: box, out: (l) => (said.stdout += `${l}\n`), err: () => {} }), 1);
    assert.ok(said.stdout.startsWith(`push guard: not installed: ${hook} ${why}`), said.stdout);
    assert.deepEqual([fs.readFileSync(hook, 'utf8'), fs.existsSync(`${hook}.kept`)], [text, false]);
  }
  write(hook, '#!/bin/sh\nexec "$0.real" "$@"\n', 0o644);
  assert.equal(guard(['--install', '--root', p.checkout], { cwd: box, out: () => {}, err: () => {} }), 0, 'a hook git never runs still runs never as pre-push.kept');
  for (const argv of [['--install', '--root'], ['--status', '--root', '--dry-run'], ['--status', '--root', p.checkout, '--root', p.checkout]]) assert.equal(guard(argv, { cwd: box, out: () => {}, err: () => {} }), 64, argv.join(' '));
});

// protects: the undo the Next steps name, which leaves the hook it kept aside, or edits a hook of the person's
test('#1870 --uninstall takes the guard out and puts the kept hook back; a dry run writes nothing; a hook that calls it by the added line is left, named', () => {
  const p = product();
  const hook = path.join(p.hooks, 'pre-push');
  const theirs = '#!/bin/sh\nexit 0\n';
  write(hook, theirs);
  const run = (/** @type {string[]} */ ...argv) => {
    const said = { stdout: '' };
    const code = guard(argv, { cwd: box, out: (l) => (said.stdout += `${l}\n`), err: () => {} });
    return [code, said.stdout];
  };
  assert.equal(run('--install', '--root', p.checkout)[0], 0);
  const installed = fs.readFileSync(hook, 'utf8');
  assert.deepEqual(run('--uninstall', '--dry-run', '--root', p.checkout), [0, `push guard: --dry-run, nothing written: would remove ${hook}\npush guard: --dry-run, nothing written: would put ${hook}.kept back as ${hook}\n`]);
  assert.equal(fs.readFileSync(hook, 'utf8'), installed);
  assert.deepEqual(run('--uninstall', '--root', p.checkout), [0, `push guard: removed ${hook}\npush guard: put ${hook}.kept back as ${hook}\n`]);
  assert.deepEqual([fs.readFileSync(hook, 'utf8'), fs.existsSync(`${hook}.kept`)], [theirs, false]);
  assert.deepEqual(run('--uninstall', '--root', p.checkout), [0, `push guard: not installed in ${p.hooks}, nothing to take out\n`]);

  write(hook, `#!/bin/sh\n${callLine()}\nexit 0\n`);
  assert.deepEqual(run('--uninstall', '--root', p.checkout), [1, `push guard: left for you: ${hook} calls the guard by the line added at its top; take it out, as no push passes it once the guard is gone\n`]);
  const inside = path.join(p.checkout, 'app');
  fs.mkdirSync(inside);
  assert.deepEqual(run('--uninstall', '--root', inside), [1, `push guard: nothing taken out: ${inside} is not a git checkout's top level\n`]);
});

const STUB = { id: 'deployment', title: 'a stand-in', detect: () => ({}), questions: () => [], apply: () => ({ lines: [], status: 0 }) };
/** @param {{ argv: string[] }[]} commands */
const runAll = (commands) => commands.forEach((c) => assert.equal(real(c.argv[0], c.argv.slice(1)).status, 0, c.argv.join(' ')));
/** A commit with HEAD's tree on origin/main, pushed there as a merge on GitHub lands it. @param {ReturnType<typeof product>} p @param {string} message */
const merged = (p, message) => {
  const sha = g(p.checkout, 'commit-tree', 'HEAD^{tree}', '-p', 'origin/main', '-m', message);
  g(p.checkout, 'push', '-q', '--no-verify', 'origin', `${sha}:refs/heads/main`);
  return sha;
};
/** The facts branch squash-merged, then the wizard's preflight back to main, pulled. @param {ReturnType<typeof product>} p */
async function squashedBack(p) {
  const squash = merged(p, 'squash');
  const head = g(p.checkout, 'rev-parse', 'HEAD');
  const io = { ...p.io, gh: () => JSON.stringify([{ number: 1, headRefOid: head }]) };
  assert.equal(await wizard(['--yes', 'preflight.checkout,preflight.pull'], /** @type {any} */ ({ io, steps: [STUB] })), 0);
  assert.deepEqual([g(p.checkout, 'symbolic-ref', '--short', 'HEAD'), g(p.checkout, 'rev-parse', 'HEAD')], ['main', squash]);
  assert.deepEqual(onMain(/** @type {any} */ (p.io)), { lines: [{ mark: MARK.ok, text: `the wizard's files (${PRODUCT_FILE}, the notes' anchor) are on origin/main` }], commands: [] });
}

// protects: G2, the wizard's second run offering a push to main that the guard it installed refuses, or a facts branch left behind once merged; C2, a later change named as a merged one
test('#1870 G2 a second run with the guard installed puts the changed product file on a branch and its pull request; once merged, the preflight goes back to main', async () => {
  const p = product();
  await round(p);
  fs.appendFileSync(path.join(p.checkout, PRODUCT_FILE), 'RT_CAR_REVIEWERS=sonnet\n');
  const said = onMain(/** @type {any} */ (p.io));
  assert.equal(said.lines[0].mark, MARK.bad);
  assert.deepEqual(said.commands.map((c) => [c.id, Boolean(c.chained)]), [['product-branch', false], ['product-commit', true], ['product-push', true], ['product-pr', true]]);
  const branch = said.commands[0].argv.at(-1);
  assert.match(branch, /^rational-trains\/facts-[0-9a-f]{8}$/);
  assert.ok(!said.commands.some((c) => c.argv.includes('main') && c.argv.includes('push')), 'no push to main is offered');
  assert.deepEqual(said.commands[3].argv.slice(0, 9), ['gh', 'pr', 'create', '--repo', 'example-owner/example-repo', '--base', 'main', '--head', branch]);
  runAll(said.commands.slice(0, 3));
  assert.equal(real('git', ['-C', p.bare, 'rev-parse', branch]).stdout.trim(), g(p.checkout, 'rev-parse', 'HEAD'), 'through the real guard');
  assert.match(real('git', ['-C', p.checkout, 'push', 'origin', `${branch}:main`]).stderr, /push guard: push refused: main/);
  await squashedBack(p);

  fs.appendFileSync(path.join(p.checkout, PRODUCT_FILE), 'RT_CAR_REVIEWERS=sonnet,codex\n');
  const first = onMain(/** @type {any} */ (p.io)).commands[0].argv.at(-1);
  assert.equal(onMain(/** @type {any} */ (p.io)).commands[0].argv.at(-1), first, 'a retry names the same branch');
  merged(p, 'another pull request');
  g(p.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
  assert.notEqual(onMain(/** @type {any} */ (p.io)).commands[0].argv.at(-1), first, 'the same files on a later origin/main name another branch');
});

// protects: G2 C1, commits of the wizard's left on a guarded main, which a squash merge leaves where no fast-forward reaches
test('#1870 G2 commits of the wizard\'s on a guarded main ride the branch the uncommitted change would have named, and main goes back to origin/main', async () => {
  const p = product();
  assert.equal(guard(['--install', '--root', p.checkout], { cwd: box, out: () => {}, err: () => {} }), 0);
  fs.appendFileSync(path.join(p.checkout, PRODUCT_FILE), 'RT_CAR_REVIEWERS=sonnet\n');
  const branch = onMain(/** @type {any} */ (p.io)).commands[0].argv.at(-1);
  const base = g(p.checkout, 'rev-parse', 'origin/main');
  g(p.checkout, 'commit', '-qm', 'by hand', '--', PRODUCT_FILE);
  const said = onMain(/** @type {any} */ (p.io));
  assert.deepEqual(said.commands.map((c) => [c.id, c.argv.slice(3)]), [
    ['product-branch', ['switch', '-c', branch]],
    ['product-main', ['branch', '-f', 'main', 'origin/main']],
    ['product-push', ['push', '-u', 'origin', branch]],
    ['product-pr', ['--repo', 'example-owner/example-repo', '--base', 'main', '--head', branch, '--title', "Rational Trains: the wizard's facts", '--body', `The setup wizard's own files (${PRODUCT_FILE}), alone: main takes no push while the push guard is installed.`]],
  ]);
  runAll(said.commands.slice(0, 3));
  assert.equal(g(p.checkout, 'rev-parse', 'main'), base, "main holds none of the wizard's commits");
  await squashedBack(p);
});

// protects: G2 C2, the commit run on main after its branch's switch failed
test('#1870 a chained command waits on the one before it: a branch not made runs no commit', async () => {
  const p = product();
  /** @type {string[][]} */
  const ran = [];
  const commands = [{ id: 'branch', kind: 'yes', argv: ['false'] }, { id: 'commit', kind: 'yes', argv: ['true'], chained: true }, { id: 'push', kind: 'yes', argv: ['true'], chained: true }];
  const step = { ...STUB, id: 'chain', apply: () => ({ lines: [], status: 0, commands }) };
  const io = { ...p.io, run: (/** @type {string} */ file, /** @type {string[]} */ args) => (ran.push([file, ...args]), file === 'false' ? { status: 1, stdout: '', stderr: '' } : ok()) };
  assert.equal(await wizard(['--yes', 'chain.branch,chain.commit,chain.push'], /** @type {any} */ ({ io, steps: [step] })), 1);
  assert.deepEqual(ran.filter((r) => ['true', 'false'].includes(r[0])), [['false']]);
});

const ONLY = MIGRATIONS.filter((e) => e.version === '0.7.46');
/** @param {ReturnType<typeof product>} p */
const envOf = (p) => ({ ...ENV, HOME: p.home, RT_PRODUCT_ROOT: p.checkout, RT_DEPLOYMENT: '' });

// protects: an installation updated past 0.7.46 still without a guard, a repeat that writes twice, a dry run that writes a hook
test('#1870 G3 0.7.46 machine push-guard: an update installs the guard once in the primary checkout, keeps a hook manager untouched, and its dry run writes no hook', () => {
  assert.deepEqual(ONLY.map((e) => e.machine), [['push-guard']]);
  const p = product();
  const quiet = () => ok('done\n');
  const first = migrateMachine({ from: '0.7.45', to: '0.7.46', env: envOf(p), run: quiet, list: ONLY });
  assert.ok(first.lines.includes(`0.7.46 machine push-guard: push guard: installed in ${p.hooks}`), first.lines.join('\n'));
  assert.equal(status(p.checkout)[0], 0);
  assert.match(migrateMachine({ from: '0.7.45', to: '0.7.46', env: envOf(p), run: quiet, list: ONLY }).did[0], /none applied; 1 already applied/);
  assert.equal(MACHINE['push-guard']({ home: p.home, deployment: null, env: envOf(p) }), `push guard: installed in ${p.hooks} already`);

  const managed = product();
  const hook = path.join(managed.hooks, 'pre-push');
  write(hook, '#!/bin/sh\n. "$(dirname "$0")/husky.sh"\n');
  const kept = migrateMachine({ from: '0.7.45', to: '0.7.46', env: envOf(managed), run: quiet, list: ONLY });
  assert.ok(kept.lines.some((l) => l.startsWith(`0.7.46 machine push-guard: push guard: not installed: ${hook} reads the name it runs under ($0)`)), kept.lines.join('\n'));
  assert.equal(fs.readFileSync(hook, 'utf8'), '#!/bin/sh\n. "$(dirname "$0")/husky.sh"\n');

  const dry = product();
  const before = listing(dry.hooks);
  const r = dryMachine({ from: '0.7.45', to: '0.7.46', env: envOf(dry), run: quiet });
  assert.ok(r.lines.includes(`0.7.46 machine push-guard: push guard: --dry-run, nothing written: would install in ${dry.hooks}`), r.lines.join('\n'));
  assert.deepEqual(listing(dry.hooks), before);
});

// protects: an installation past 0.7.46 whose checkout moved, its hook still reading the kept hook at the old place (#2163)
test('#2163 0.8.4 machine push-guard: an update from 0.8.3, 0.7.46 recorded, rewrites a moved checkout\'s hook and keeps pre-push.kept', () => {
  const GUARDS = MIGRATIONS.filter((e) => e.machine.includes('push-guard'));
  assert.deepEqual(GUARDS.map((e) => e.version), ['0.7.46', '0.8.4']);
  const p = product();
  const theirs = '#!/bin/sh\necho "kept hook ran" >&2\n';
  write(path.join(p.hooks, 'pre-push'), theirs);
  const quiet = () => ok('done\n');
  assert.ok(migrateMachine({ from: '0.7.45', to: '0.7.46', env: envOf(p), run: quiet, list: GUARDS }).lines.some((l) => l.startsWith('0.7.46 machine push-guard: push guard: kept ')));
  const hook = path.join(p.hooks, 'pre-push');
  write(hook, fs.readFileSync(hook, 'utf8').replace(/^kept=.*$/m, `kept='${p.hooks}/pre-push.kept'`));
  const checkout = path.join(path.dirname(p.checkout), 'moved');
  fs.renameSync(p.checkout, checkout);
  const hooks = path.join(checkout, '.git', 'hooks');
  assert.equal(status(checkout)[0], 1);

  const r = migrateMachine({ from: '0.8.3', to: '0.8.4', env: envOf({ ...p, checkout }), run: quiet, list: GUARDS });
  assert.ok(r.lines.includes(`0.8.4 machine push-guard: push guard: installed in ${hooks}`), r.lines.join('\n'));
  assert.deepEqual(status(checkout), [0, `push guard: installed in ${hooks}\n`]);
  assert.equal(fs.readFileSync(path.join(hooks, 'pre-push.kept'), 'utf8'), theirs);
  assert.match(migrateMachine({ from: '0.7.45', to: '0.8.4', env: envOf({ ...p, checkout }), run: quiet, list: GUARDS }).did[0], /none applied; 2 already applied/);
});
