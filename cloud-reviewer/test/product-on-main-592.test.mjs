import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { due, MIGRATIONS } from '../../lib/update-migrations.mjs';
import { NONE, OLD_CLOUD_NAMES } from '../../lib/settings.mjs';
import { checkLedgers, describe, functionsDir, migrationsDir } from '../../quality/migration-ledger.mjs';
import { OLD_DATABASE } from '../../lib/product.mjs';
import { checkDeployment, MARK, wizardChangesOff } from '../../train/deployment.mjs';
import { withAnchor } from '../../train/setup/steps/40-product.mjs';
import { onMain } from '../../train/setup/steps/60-machine-install.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';

const PRODUCT = 'rational-trains.product.conf';
const STARTER = 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRODUCT_LABEL=example\n';
const WIZARD = `${STARTER}RT_VERSION_LINE=0.1\nRT_MIGRATIONS_DIR=none\nRT_FUNCTIONS_DIR=none\n`;
const NOTES = '# Changelog\n\n## 0.0.1 — 2026-01-01\n\n- First.\n';
const LABEL = "the wizard's changes on origin/main";
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'product-on-main-592-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A product whose origin is a bare repository holding bootstrap's starter file and an unanchored changelog. @param {string} name */
function product(name) {
  const origin = path.join(dir, `${name}.git`);
  const root = path.join(dir, name);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  fs.writeFileSync(path.join(root, PRODUCT), STARTER);
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), NOTES);
  fs.writeFileSync(path.join(root, 'README.md'), 'readme\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'bootstrap');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  const io = {
    root,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      const r = spawnSync(file, args, { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
  };
  return { root, io: /** @type {any} */ (io) };
}

/** As the wizard's product step leaves the checkout. @param {string} root */
const wizardWrote = (root) => {
  fs.writeFileSync(path.join(root, PRODUCT), WIZARD);
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), withAnchor(NOTES));
};

/** Each offered command, as --yes runs it. @param {{ argv: string[] }[]} commands */
const runAll = (commands) => commands.forEach((c) => execFileSync(c.argv[0], c.argv.slice(1), { stdio: 'ignore' }));

/** The check's line for the item, on a checkout with no other reader. @param {string} root */
async function checkLine(root) {
  const none = () => {
    throw new Error('not read here');
  };
  const io = { env: { HOME: root }, root, home: root, codeRoot: root, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gh: () => null, gcloud: () => null }, gh: none, run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      const r = file === 'git' ? spawnSync(file, args, { encoding: 'utf8' }) : null;
      return r?.status === 0 ? r.stdout : null;
    }, query: async () => none(), secret: none, httpStatus: async () => 500 };
  const { lines } = await checkDeployment(/** @type {any} */ (io));
  return lines.find((l) => l.includes(LABEL))?.trim() ?? assert.fail(lines.join('\n'));
}

// protects: a colleague's first train run on origin/main's starter file while the wizard and the check read green
test("#592 the wizard's uncommitted facts: the step and the check read ❌ with the commit and the push, and ✅ once origin/main holds them", async () => {
  const p = product('fresh');
  wizardWrote(p.root);
  fs.writeFileSync(path.join(p.root, 'README.md'), 'mine, staged\n');
  git(p.root, 'add', 'README.md');
  const first = onMain(p.io);
  assert.equal(first.lines[0].mark, MARK.bad, first.lines[0].text);
  assert.match(first.lines[0].text, /rational-trains\.product\.conf \(uncommitted\), CHANGELOG\.md \(uncommitted\)/);
  assert.deepEqual(first.commands.map((c) => [c.id, c.kind, c.argv.slice(3)]), [
    ['product-commit', 'yes', ['commit', '-m', "Rational Trains: the wizard's facts", '--', PRODUCT, 'CHANGELOG.md']],
    ['product-push', 'yes', ['push', 'origin', 'main']],
  ]);
  assert.match(await checkLine(p.root), /^❌ .*rational-trains\.product\.conf uncommitted, CHANGELOG\.md uncommitted/);
  runAll(first.commands);
  assert.deepEqual(git(p.root, 'show', '--name-only', '--format=', 'origin/main').trim().split('\n').sort(), ['CHANGELOG.md', PRODUCT], 'the wizard\'s files alone');
  assert.equal(git(p.root, 'diff', '--cached', '--name-only').trim(), 'README.md', 'the staged README stays the person\'s');
  assert.equal(git(p.root, 'show', `origin/main:${PRODUCT}`), WIZARD);
  assert.deepEqual(onMain(p.io), { lines: [{ mark: MARK.ok, text: `the wizard's files (${PRODUCT}, the notes' anchor) are on origin/main` }], commands: [] });
  assert.match(await checkLine(p.root), /^✅ /);
});

// protects: a commit that sweeps the person's own notes into the wizard's, and a pushed-later file read as on main
test('#592 another change in the notes is left out and said; a committed, unpushed file is offered the push alone; behind main is on it', () => {
  const p = product('mixed');
  wizardWrote(p.root);
  fs.appendFileSync(path.join(p.root, 'CHANGELOG.md'), '- Mine.\n');
  const mixed = onMain(p.io);
  assert.match(mixed.lines.map((l) => l.text).join('\n'), /CHANGELOG\.md holds changes of yours beside the wizard's anchor, which the commands below leave out: git -C \S+ commit -m '<your message>' -- CHANGELOG\.md, then run this step again/);
  assert.deepEqual(mixed.commands[0].argv.slice(-2), ['--', PRODUCT]);

  const q = product('unpushed');
  fs.writeFileSync(path.join(q.root, PRODUCT), WIZARD);
  git(q.root, 'commit', '-qam', 'facts');
  assert.deepEqual(wizardChangesOff((args) => q.io.run('git', ['-C', q.root, ...args]).stdout || null, q.root)?.map((o) => [o.file, o.state]), [[PRODUCT, 'unpushed']]);
  assert.deepEqual(onMain(q.io).commands.map((c) => c.id), ['product-push']);
  git(q.root, 'push', '-q', 'origin', 'main');
  fs.appendFileSync(path.join(q.root, PRODUCT), 'RT_TEST_COMMAND=none\n');
  git(q.root, 'commit', '-qam', 'later');
  git(q.root, 'push', '-q', 'origin', 'main');
  git(q.root, 'reset', '-q', '--hard', 'HEAD~1');
  assert.equal(onMain(q.io).lines[0].mark, MARK.ok, 'a checkout behind origin/main');
});

// protects: a wizard run in a linked worktree read green from the primary checkout while its answers sat uncommitted
test('#642 a linked worktree: the step and the check read where the wizard wrote, and its commands run there', async () => {
  const p = product('primary');
  const wt = path.join(dir, 'linked');
  git(p.root, 'worktree', 'add', '-q', '-b', 'setup', wt);
  wizardWrote(wt);
  const io = /** @type {any} */ ({ ...p.io, root: wt });
  const first = onMain(io);
  assert.equal(first.lines[0].mark, MARK.bad, first.lines[0].text);
  assert.deepEqual(first.commands.map((c) => [c.id, c.argv.slice(2, 5)]), [['product-commit', [wt, 'commit', '-m']], ['product-push', [wt, 'push', '-u']]]);
  assert.match(await checkLine(wt), /^❌ .*rational-trains\.product\.conf uncommitted.* in .*linked/);
});

// protects: the offered push publishing the person's own unpushed commits on main, or carrying nothing of the wizard's
test("#642 main ahead of origin/main with the person's commits: the commit alone, no push, and the commits named", () => {
  const p = product('ahead');
  fs.writeFileSync(path.join(p.root, 'README.md'), 'mine, unreviewed\n');
  git(p.root, 'commit', '-qam', 'my own work');
  wizardWrote(p.root);
  const ahead = onMain(p.io);
  assert.deepEqual(ahead.commands.map((c) => c.id), ['product-commit']);
  assert.match(ahead.lines.map((l) => l.text).join('\n'), /main holds commits of yours that origin\/main lacks \([0-9a-f]+ my own work\), and no push is offered, which would publish them: git -C \S+ push origin main yourself/);
  runAll(ahead.commands);
  assert.deepEqual(onMain(p.io).commands, [], 'the wizard\'s commit ahead too: still no push');

  const q = product('theirs');
  fs.writeFileSync(path.join(q.root, 'CHANGELOG.md'), `${withAnchor(NOTES)}- Mine.\n`);
  const theirs = onMain(q.io);
  assert.equal(theirs.lines[0].mark, MARK.bad);
  assert.deepEqual(theirs.commands, [], 'nothing of the wizard\'s to carry');
});

// protects: a product-file commit whose extra line the working tree took back, published by the offered push (#822 C20)
test('#822 C20 a product-file commit the working tree took back is named, and no push is offered', () => {
  const p = product('taken-back');
  fs.writeFileSync(path.join(p.root, PRODUCT), `${WIZARD}RT_PRODUCTION_URL=https://user:stand-in@app.example.com/\n`);
  git(p.root, 'commit', '-qam', 'facts and more');
  wizardWrote(p.root);
  const said = onMain(p.io);
  assert.deepEqual(said.commands.map((c) => c.id), ['product-commit'], JSON.stringify(said));
  assert.match(said.lines.map((l) => l.text).join('\n'), /main holds commits of yours that origin\/main lacks \([0-9a-f]+ facts and more\)/);
});

const INSTALL = 'rational-trains/install-v0.1.0';
const GITHUB = 'https://github.com/example-owner/example-product.git';
const branchOf = (/** @type {string} */ root) => git(root, 'symbolic-ref', '--short', 'HEAD').trim();

/** On bootstrap's branch, its pull request merged as `merge` says: a squash (a new commit, the same blobs), a fast-forward, or not at all. @param {string} name @param {'squash' | 'ff' | null} merge */
function installed(name, merge) {
  const p = product(name);
  git(p.root, 'config', `url.${path.join(dir, `${name}.git`)}.insteadOf`, GITHUB);
  git(p.root, 'remote', 'set-url', 'origin', GITHUB);
  git(p.root, 'checkout', '-q', '-b', INSTALL);
  fs.writeFileSync(path.join(p.root, 'rational-trains.copy'), 'a copy\n');
  git(p.root, 'add', '-A');
  git(p.root, 'commit', '-qm', 'install');
  const merged = merge === 'squash' ? git(p.root, 'commit-tree', 'HEAD^{tree}', '-p', 'origin/main', '-m', 'squash').trim() : 'HEAD';
  if (merge) git(p.root, 'push', '-q', 'origin', `${merged}:refs/heads/main`);
  git(p.root, 'fetch', '-q', 'origin');
  return p;
}

/** The wizard with one stand-in step that, as the deployment step does, writes the tracked product file. @param {{ root: string, io: any }} p @param {string[]} args @param {() => string} [gh] */
async function run(p, args, gh = () => JSON.stringify([{ number: 1, headRefOid: git(p.root, 'rev-parse', INSTALL).trim() }])) {
  const said = [];
  const seen = [];
  const asked = [];
  const io = { root: p.root, home: dir, env: {}, dryRun: false, tty: false, run: p.io.run, gh: (/** @type {string[]} */ a) => (asked.push(a), gh()), say: (/** @type {string} */ l) => said.push(l), ask: async () => false, settings: () => loadSettings({ env: {}, root: p.root, localDir: null, repoRoot: p.root }) };
  const steps = [{ id: 'deployment', title: 'a stand-in', detect: () => (seen.push(branchOf(p.root)), {}), questions: () => [], apply: (/** @type {any} */ _f, /** @type {any} */ _a, /** @type {any} */ o) => (o.dryRun || fs.appendFileSync(path.join(p.root, PRODUCT), 'RT_CAR_REVIEWERS=sonnet\n'), { lines: [], status: 0 }) }];
  const code = await wizard(args, /** @type {any} */ ({ io, steps }));
  return { code, seen, asked, text: said.join('\n') };
}

// protects: the wizard's facts committed onto a merged install branch, a second pull request, and a primary the hook never moves
test('#656 a squash-merged install branch, its copy the same blob as main: nothing reads before the yes; with it, main pulled, then every step reads and writes there', async () => {
  const p = installed('squashed', 'squash');
  const plan = await run(p, ['--plan', '--json']);
  assert.equal(plan.code, 1);
  const json = JSON.parse(plan.text);
  assert.deepEqual([json.steps, plan.seen, branchOf(p.root)], [[], [], INSTALL]);
  assert.deepEqual(json.preflight.commands.map((/** @type {any} */ c) => [c.name, c.argv.slice(3), c.result]), [
    ['preflight.checkout', ['checkout', 'main'], 'not run: it waits for your yes (--yes preflight.checkout)'],
    ['preflight.pull', ['pull', '--ff-only', 'origin', 'main'], 'not run: the command before it did not run'],
  ]);
  const dry = await run(p, ['--dry-run', '--yes', 'preflight.checkout,preflight.pull']);
  assert.deepEqual([dry.code, dry.seen, branchOf(p.root)], [1, [], INSTALL], dry.text);
  assert.match(dry.text, /not run: a dry run/);

  const moved = await run(p, ['--yes', 'preflight.checkout,preflight.pull']);
  assert.equal(moved.code, 0, moved.text);
  assert.deepEqual([branchOf(p.root), moved.seen], ['main', ['main']]);
  assert.equal(git(p.root, 'rev-parse', 'HEAD'), git(p.root, 'rev-parse', 'origin/main'));
  assert.equal(git(p.root, 'status', '--porcelain').trim(), `M ${PRODUCT}`, "the deployment step's write lands on main");
  const again = await run(p, ['--yes', 'preflight.checkout,preflight.pull']);
  assert.deepEqual([again.code, again.asked], [0, []], 'on main: nothing to move, and the same --yes is no ❌');
});

// protects: a checkout move that would carry or clash with the person's uncommitted work
test('#656 a dirty tree on the merged branch stops with the repair, and nothing runs; an unread pull request stops too', async () => {
  const p = installed('dirty', 'squash');
  fs.appendFileSync(path.join(p.root, 'README.md'), 'mine\n');
  const dirty = await run(p, ['--yes', 'preflight.checkout,preflight.pull']);
  assert.deepEqual([dirty.code, dirty.seen, branchOf(p.root)], [1, [], INSTALL]);
  assert.match(dirty.text, /with uncommitted changes: git -C \S+ stash, then git -C \S+ checkout main && git -C \S+ pull --ff-only origin main, then git -C \S+ stash pop/);
  const unread = await run(installed('unread', 'squash'), ['--plan'], () => {
    throw new Error('gh: not logged in');
  });
  assert.equal(unread.code, 1);
  assert.match(unread.text, /whether its pull request merged could not be read \(gh auth status/);
  const busy = installed('busy', 'squash');
  git(busy.root, 'worktree', 'add', '-q', path.join(dir, 'busy-main'), 'main');
  const elsewhere = await run(busy, ['--yes', 'preflight.checkout,preflight.pull']);
  assert.deepEqual([elsewhere.code, branchOf(busy.root)], [1, INSTALL]);
  assert.match(elsewhere.text, /main is checked out in \S+busy-main: run the wizard there/);
});

// protects: a fast-forwarded install read without GitHub, and an open install pull request moved off its branch
test('#656 a fast-forward merge is read from git alone; an unmerged install branch stays, and the steps read it', async () => {
  const ff = installed('fast-forward', 'ff');
  const moved = await run(ff, ['--yes', 'preflight.checkout,preflight.pull']);
  assert.deepEqual([moved.code, moved.asked, branchOf(ff.root)], [0, [], 'main'], moved.text);
  const open = installed('open', null);
  const stays = await run(open, [], () => '[]');
  assert.deepEqual([stays.code, stays.seen, stays.asked.length], [0, [INSTALL], 1], stays.text);
  assert.doesNotMatch(stays.text, /preflight/);
});

// protects: a reinstall's unmerged branch moved onto a main without its copy, because an earlier pull request of the same branch name merged (#733 L7)
test('#733 a merged pull request of the same branch name with another head is not this branch\'s merge: the steps read the branch', async () => {
  const p = installed('reinstall', 'squash');
  const merged = git(p.root, 'rev-parse', 'HEAD').trim();
  git(p.root, 'commit', '-q', '--allow-empty', '-m', 'the install again');
  const stays = await run(p, ['--yes', 'preflight.checkout,preflight.pull'], () => JSON.stringify([{ number: 1, headRefOid: merged }]));
  assert.deepEqual([stays.code, stays.seen, branchOf(p.root), stays.asked.length], [0, [INSTALL], INSTALL, 1], stays.text);
  assert.doesNotMatch(stays.text, /preflight/);
});

// protects: a retry after the checkout alone ran, whose steps read a main without the merged installation
test('#726 C5 on main without the merged install, the retry pulls before any step reads; a main behind for another reason reads as before', async () => {
  for (const merge of /** @type {const} */ (['squash', 'ff'])) {
    const p = installed(`half-${merge}`, merge);
    const first = await run(p, ['--yes', 'preflight.checkout']);
    assert.deepEqual([first.code, first.seen, branchOf(p.root)], [1, [], 'main'], first.text);
    const merged = git(p.root, 'rev-parse', 'origin/main').trim();
    const gh = () => JSON.stringify([{ number: 1, mergeCommit: { oid: merged } }]);
    const waits = await run(p, [], gh);
    assert.deepEqual([waits.code, waits.seen], [1, []], waits.text);
    assert.match(waits.text, /--yes preflight\.pull\b/);
    const pulled = await run(p, ['--yes', 'preflight.pull'], gh);
    assert.deepEqual([pulled.code, pulled.seen, git(p.root, 'rev-parse', 'HEAD').trim()], [0, ['main'], merged], pulled.text);
    if (merge === 'ff') assert.deepEqual(pulled.asked, [], 'a fast-forward is read from git alone');

    const later = git(p.root, 'commit-tree', 'HEAD^{tree}', '-p', merged, '-m', 'another change').trim();
    git(p.root, 'push', '-q', 'origin', `${later}:refs/heads/main`);
    git(p.root, 'fetch', '-q', 'origin');
    const behind = await run(p, [], gh);
    assert.deepEqual([behind.code, behind.seen], [0, ['main']], behind.text);
  }
});

// protects: a check-only run whose printed continuation ran every step after the preflight
test('#726 C8 the preflight continuation keeps --only', async () => {
  const p = installed('only', 'squash');
  const r = await run(p, ['--only', 'deployment', '--json']);
  assert.equal(r.code, 1, r.text);
  assert.match(JSON.parse(r.text).next[0].command, /wizard\.mjs --only deployment --yes preflight\.checkout,preflight\.pull$/);
});

// protects: an unset key reading the first product's supabase/migrations, which turned the rehearsal's every tick red
test('#592 unset RT_MIGRATIONS_DIR and RT_FUNCTIONS_DIR read none; only RT_PRODUCT_FACTS=off takes the old path', async () => {
  const unset = () => null;
  assert.deepEqual([migrationsDir(unset), functionsDir(unset)], [null, null]);
  assert.deepEqual([migrationsDir(unset, true), functionsDir(unset, true)], [OLD_DATABASE.migrationsDir, OLD_DATABASE.functionsDir]);
  let asked = 0;
  const none = await checkLedgers({ fact: unset, token: 't0ken', fetchImpl: async () => (asked++, { ok: false }) });
  assert.deepEqual([none.ok, none.none, asked], [true, true, 0]);
  assert.doesNotMatch(describe(none).join('\n'), /supabase/);
});

// protects: an installation updated past #592 silently losing the migrations it checked, and with them the signal's hold
test('#592 the update writes the old folders where the product file left them unset, keeps an explicit one, and the hold stays', async () => {
  assert.deepEqual(due('0.7.17', '0.7.18').map((m) => m.version), ['0.7.18']);
  assert.ok(MIGRATIONS.some((m) => m.version === '0.7.18'));
  const old = path.join(dir, 'old-install');
  fs.mkdirSync(path.join(old, 'supabase', 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(old, 'supabase', 'migrations', '20261101000000_add_table.sql'), '');
  fs.writeFileSync(path.join(old, PRODUCT), `${STARTER}RT_FUNCTIONS_DIR=${NONE}\n`);
  const r = migrateSettings({ root: old, from: '0.7.17', to: '0.7.18', env: { HOME: dir } });
  assert.deepEqual(r.files, [PRODUCT]);
  const text = fs.readFileSync(path.join(old, PRODUCT), 'utf8');
  assert.equal(text, `${STARTER}RT_FUNCTIONS_DIR=${NONE}\nRT_MIGRATIONS_DIR=supabase/migrations\nRT_RUNNER_REPOSITORY=${OLD_CLOUD_NAMES.runnerRepository}\nRT_PROBE_JOB=${OLD_CLOUD_NAMES.prefix}-probe\nRT_COVERAGE_JOB=${OLD_CLOUD_NAMES.prefix}-coverage-daily\nRT_NIGHTLY_TRAIN_JOB=${OLD_CLOUD_NAMES.prefix}-nightly-train\n`);
  const facts = Object.fromEntries(text.trim().split('\n').map((l) => l.split('=')));
  const fact = (/** @type {string} */ k) => ({ migrationsDir: facts.RT_MIGRATIONS_DIR, functionsDir: facts.RT_FUNCTIONS_DIR })[k] ?? null;
  assert.equal(functionsDir(fact), null, 'an explicit none kept');
  const held = await checkLedgers({ dir: path.join(old, String(migrationsDir(fact))), token: 't0ken', projects: { dev: 'd', prod: 'p' }, fetchImpl: /** @type {any} */ (async () => ({ ok: true, json: async () => [] })) });
  assert.equal(held.ok, false);
  assert.deepEqual(held.envs.dev.missing.map((/** @type {any} */ f) => f.version), ['20261101000000']);
  assert.equal(migrateSettings({ root: old, from: '0.7.17', to: '0.7.18', env: { HOME: dir } }).files.length, 0, 'again: nothing to change');
});
