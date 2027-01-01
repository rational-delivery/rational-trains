import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { oldSwitchName, switchName } from '../../lib/env-names.mjs';
import { stateDir, trainLock } from '../../lib/files.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { OLD_SYSTEM_NAME, parseEnvLines, PRODUCT_FILE, stateRoot, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { productRoot, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { due, keepUpdate, ledgerFile, MIGRATIONS, migrateText, NAME_BRIDGE, readLedger, writeLedger } from '../../lib/update-migrations.mjs';
import { journalTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { LOCAL_SETTINGS, runCommand, trialFolder } from '../../train/update-trial.mjs';
import { update } from '../../train/update.mjs';
import { DRY_NOTHING, MACHINE, migrateMachine, MIGRATION_FLOOR, migrateOwnMachine, migrateProductFile, migrateSettings } from '../../train/update-migrate.mjs';
import { copySystem } from './fixtures/product.mjs';
import { branchPr, OWN_PR } from './fixtures/gh-answers.mjs';

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const SOURCE = 'example-owner/example-system';
const PRODUCT_URL = 'https://github.com/example-owner/example-product.git';
const [TIP, N1, N2, LEGACY] = ['0.9.0', '0.9.1', '0.9.2', '0.9.3'];
const [OLD, NEW, GONE, MACHINE_ONLY, UNIT] = ['RT_CODEX_PLAN_USD', 'RT_CODEX_PLAN_DOLLARS', 'POSTHOG_HOST', 'POSTHOG_PROJECT_ID', 'rt-561-watchdog'];
const ENV_TEXT = `# this machine runs this deployment\n# the plan's price, renamed by ${N1}\n${OLD}=100\n${GONE}=https://eu.posthog.com\n`;
const DISPATCH_TEXT = `# the machine's own\n${MACHINE_ONLY}=12345\n`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-migrate-561-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const BIN = path.join(dir, 'bin');
const SYSTEMCTL_LOG = path.join(dir, 'systemctl.log');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), `#!/bin/sh\necho "$@" >> '${SYSTEMCTL_LOG}'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const edit = (file, change) => fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
const versionIn = (root) => fs.readFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'utf8').trim();

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
git(SYSTEM, 'init', '-q', '-b', 'main');
const entries = [];
const release = (repo, version, change = () => {}) => {
  change(repo);
  edit(path.join(repo, 'lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(entries)});`));
  fs.writeFileSync(path.join(repo, 'VERSION'), `${version}\n`);
  const older = /^# Changelog\n\n(## [\d.]+ — [\s\S]*)$/.exec(read(path.join(repo, 'CHANGELOG.md')) ?? '')?.[1] ?? '';
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-11-06\n\n- **Release ${version}** (#561).\n${older ? `\n${older}` : ''}`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', version);
  git(repo, 'tag', '-a', `v${version}`, '-m', version);
};
release(SYSTEM, TIP);
const LEGACY_SYSTEM = path.join(dir, 'legacy-system');
git(dir, 'clone', '-q', SYSTEM, LEGACY_SYSTEM);
release(LEGACY_SYSTEM, LEGACY, (repo) => fs.rmSync(path.join(repo, 'train/update-migrate.mjs')));
release(SYSTEM, N1, (repo) => {
  entries.push({ version: N1, settings: { renamed: [[OLD, NEW]], removed: [] }, machine: ['mark'] });
  edit(path.join(repo, 'lib/settings.mjs'), (t) => t.replace(`variable: '${OLD}',`, `variable: '${NEW}', was: '${OLD}',`));
  edit(path.join(repo, 'train/update-migrate.mjs'), (t) => t.replace('export const MACHINE = Object.freeze({ ', "export const MACHINE = Object.freeze({ mark: ({ home }) => (fs.appendFileSync(path.join(home, 'mark-561'), 'ran\\n'), 'marked'), "));
});
release(SYSTEM, N2, (repo) => {
  entries.push({ version: N2, settings: { renamed: [], removed: [GONE, MACHINE_ONLY] }, machine: [] });
  edit(path.join(repo, 'lib/settings.mjs'), (t) => t.split('\n').filter((l) => ![GONE, MACHINE_ONLY].some((n) => l.includes(`variable: '${n}'`))).join('\n'));
  edit(path.join(repo, 'lib/settings.mjs'), (t) => t.replace("watchdog: 'rt-train-watchdog'", `watchdog: '${UNIT}'`));
  for (const kind of ['service', 'timer']) fs.copyFileSync(path.join(repo, `train/systemd/rt-train-watchdog.${kind}`), path.join(repo, `train/systemd/${UNIT}.${kind}`));
});

const BROKEN_SYSTEM = path.join(dir, 'broken-system');
git(dir, 'clone', '-q', SYSTEM, BROKEN_SYSTEM);
release(BROKEN_SYSTEM, '0.9.4', (repo) => fs.rmSync(path.join(repo, 'train/notify.sh')));

const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(BLANK, seed, { recursive: true });
fs.appendFileSync(path.join(seed, 'rational-trains.product.conf'), `\n# the plan's price, renamed by ${N1}\n${OLD}=100\n`);
git(seed, 'init', '-q', '-b', 'main');
const first = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', seed, '--to', `v${TIP}`, '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(first.status, 0, first.stderr);
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', `the copy at ${TIP}`);
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

let cases = 0;
const product = ({ envText = ENV_TEXT, shared = null, at = 'origin/main' } = {}) => {
  const base = path.join(dir, `case-${++cases}`);
  const [own, repo, home, wt] = ['origin.git', 'product', 'home', 'dispatcher'].map((n) => path.join(base, n));
  const origin = shared ?? own;
  if (!shared) git(dir, 'clone', '-q', '--bare', ORIGIN, origin);
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), envText);
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  fs.mkdirSync(path.join(home, '.config', OLD_MACHINE_NAMES.dir), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', OLD_MACHINE_NAMES.dir, 'dispatch.env'), DISPATCH_TEXT);
  git(repo, 'worktree', 'add', '-q', '--detach', wt, at);
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  const files = { env: path.join(repo, 'rational-trains.env'), dispatch: path.join(home, '.config', OLD_MACHINE_NAMES.dir, 'dispatch.env'), mark: path.join(home, 'mark-561'), ledger: ledgerFile(home, null) };
  return { base, origin, repo, home, wt, env, files, trial: path.join(base, trialFolder(repo)) };
};

const github = (p, system = SYSTEM) => {
  const g = { merged: false, head: null, onCreate: () => {}, onMerge: () => {} };
  g.merge = () => {
    const tmp = path.join(p.base, `merge-${Date.now()}`);
    git(dir, 'clone', '-q', p.origin, tmp);
    git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${g.head}`);
    git(tmp, 'push', '-q', 'origin', 'main');
    g.merged = true;
    g.onMerge();
  };
  g.gh = (args) => {
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return git(system, 'tag', '-l', 'v*').split('\n').map((t) => `refs/tags/${t}`).join('\n');
    const at = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (at) return git(system, 'show', `${at}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') {
      g.head = args[args.indexOf('--head') + 1];
      g.onCreate();
      return 'https://github.com/example-owner/example-product/pull/7\n';
    }
    if (args[0] === 'pr' && args[1] === 'merge') return (g.merge(), '');
    if (args[0] === 'pr' && args.includes(OWN_PR)) return branchPr(g);
    if (args[0] === 'pr' && args[1] === 'view') return g.merged ? 'MERGED\n' : 'OPEN\n';
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  return g;
};

const checking = () => {
  const checks = [];
  const run = (cmd, args, options) => {
    if (args[0]?.endsWith('train/deployment.mjs')) {
      const root = args.at(-1);
      const r = runCommand(process.execPath, [path.join(root, SYSTEM_FOLDER, 'lib/settings.mjs'), '--show'], options);
      checks.push({ version: versionIn(root), ok: r.status === 0, view: options.env[LOCAL_SETTINGS] ?? null, said: r.stderr.trim() });
      return { status: r.status === 0 ? 0 : 1, stdout: `  ${r.status === 0 ? '✅' : '❌'} the settings load${r.status === 0 ? '' : `: ${r.stderr.trim().split('\n')[0]}`}\n`, stderr: '' };
    }
    if (args[0]?.endsWith('ci/system-smoke.mjs')) return { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
    return runCommand(cmd, args, options);
  };
  return { run, checks };
};

const go = async (p, g, over = {}) => {
  const out = [];
  const c = checking();
  const code = await update({ root: p.repo, gh: g.gh, run: c.run, env: p.env, home: p.home, deployment: null, from: SYSTEM, log: (l) => out.push(l), ...over });
  return { code, text: out.join('\n'), out, checks: c.checks };
};

const APPLIED = `the migrations ${TIP} → ${N2}: applied ${N1} machine mark, ${N1} settings, ${N2} settings`;
/** #934: the controller's staged step applied the settings, so its machine step applies the rest. */
const ACTIVATED = (p) => `the migrations ${TIP} → ${N2}: applied ${N1} machine mark; 2 already applied, as ${p.files.ledger} records: ${N1} settings, ${N2} settings`;
const CURRENT = new RegExp(`^ {2}the machine: current, ${N2.replace(/\./g, '\\.')} \\([0-9a-f]{8}\\)(?:; recorded in \\S+activation\\.json)?$`, 'm');

// protects: an installation that skips releases, whose renamed and removed keys turn the trial red or stay on the machine
test('#561 two skipped releases migrate in release order: the PR carries the product file, the trial reads a migrated view, the machine files change only after the merge', async () => {
  const p = product();
  const g = github(p);
  let atPr = null;
  g.onCreate = () => (atPr = { env: read(p.files.env), dispatch: read(p.files.dispatch), porcelain: git(p.trial, 'status', '--porcelain'), update: readLedger(p.files.ledger).update });
  const r = await go(p, g, { yes: true });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(atPr, { env: ENV_TEXT, dispatch: DISPATCH_TEXT, porcelain: '', update: { from: TIP, to: N2 } });
  const conf = git(p.origin, 'show', 'main:rational-trains.product.conf');
  assert.ok(conf.includes(`# the plan's price, renamed by ${N1}\n${NEW}=100`) && !conf.includes(OLD), conf);
  assert.deepEqual(r.checks.map((c) => [c.version, c.ok, c.view === null]), [[TIP, true, true], [N2, true, false], [TIP, true, true], [N2, true, false]], 'the trial, then the activation: each the old copy on the live files and the new one on its migrated view');
  assert.ok(r.out.includes(`the settings migration: ~/.config/${OLD_MACHINE_NAMES.dir}/dispatch.env, read by the trial from ${r.checks[1].view}: ${N2} ${MACHINE_ONLY} removed`), r.text);
  assert.deepEqual([r.checks[1].view, r.checks[3].view].map((v) => fs.existsSync(v)), [false, false], 'each view goes with its trial or candidate');
  assert.equal(read(p.files.env), `# this machine runs this deployment\n# the plan's price, renamed by ${N1}\n${NEW}=100\n`);
  assert.equal(read(p.files.dispatch), "# the machine's own\n");
  assert.equal(read(p.files.mark), 'ran\n');
  assert.ok(r.out.includes(`  ${ACTIVATED(p)}`), r.text);
  assert.deepEqual(readLedger(p.files.ledger).update, undefined, 'closed once the machine step passed');
  if (process.platform === 'linux') assert.match(fs.readFileSync(SYSTEMCTL_LOG, 'utf8'), new RegExp(`--user enable --now ${UNIT}\\.timer`));

  keepUpdate(p.files.ledger, { from: TIP, to: N2 });
  const again = await go(p, g, { machine: true });
  assert.equal(again.code, 0, again.text);
  assert.match(again.text, CURRENT);
  assert.ok(!again.text.includes('the migrations'), 'an activated release that is current runs no step twice');
  assert.equal(read(p.files.mark), 'ran\n');

  fs.appendFileSync(p.files.env, `${GONE}=https://eu.posthog.com\n`);
  const refused = runCommand(process.execPath, [path.join(p.wt, SYSTEM_FOLDER, 'lib/settings.mjs'), '--show'], { env: { HOME: p.home } });
  assert.match(refused.stderr, new RegExp(`${GONE}, which no tool reads`), 'without the migration the new copy refuses the file');
});

// protects: a step lost or run twice when the machine step is resumed from a pulled checkout
test('#561 interrupted before the machine step, then the checkout pulled to the release: --machine resumes the saved range', async () => {
  const p = product();
  const g = github(p);
  const lock = trainLock(stateDir(p.home, null));
  g.onMerge = () => fs.writeFileSync(lock, JSON.stringify({ train: 9, startedAt: '2026-11-06T08:00:00Z' }));
  const first = await go(p, g, { yes: true });
  assert.equal(first.code, 3, first.text);
  assert.deepEqual([readLedger(p.files.ledger).update, read(p.files.env), read(p.files.mark)], [{ from: TIP, to: N2 }, ENV_TEXT, null]);
  fs.rmSync(lock);
  git(p.repo, 'pull', '-q', 'origin', 'main');
  assert.equal(versionIn(p.repo), N2);
  const retry = await go(p, g, { machine: true });
  assert.equal(retry.code, 0, retry.text);
  assert.ok(retry.out.includes(`  ${ACTIVATED(p)}`), retry.text);
  assert.deepEqual([readLedger(p.files.ledger).update, read(p.files.mark), read(p.files.dispatch)], [undefined, 'ran\n', "# the machine's own\n"]);
});

// protects: a second machine of the deployment, pulled to the release, never migrated because no range was saved on it
test('#581 --machine with no open range migrates from the last migrated version to the installed copy, then runs nothing', async () => {
  const a = product();
  const tip = git(a.origin, 'rev-parse', 'main');
  assert.equal((await go(a, github(a), { yes: true })).code, 0);
  const sources = [
    { name: 'the dispatcher worktree it ran, activated by the controller', at: tip, ledger: null, applied: ACTIVATED },
    { name: 'the ledger, the worktree already on the release (#934: moved by a tick from before the controller)', at: 'origin/main', ledger: { migrated: TIP, applied: {} }, applied: () => APPLIED },
  ];
  for (const { name, at, ledger, applied } of sources) {
    const b = product({ shared: a.origin, at });
    if (ledger) writeLedger(b.files.ledger, (l) => Object.assign(l, ledger));
    const g = github(b);
    const r = await go(b, g, { machine: true });
    assert.equal(r.code, 0, `${name}: ${r.text}`);
    assert.ok(r.out.includes(`  ${applied(b)}`), `${name}: ${r.text}`);
    assert.deepEqual([read(b.files.env), read(b.files.dispatch), read(b.files.mark)], [`# this machine runs this deployment\n# the plan's price, renamed by ${N1}\n${NEW}=100\n`, "# the machine's own\n", 'ran\n'], name);
    assert.deepEqual(readLedger(b.files.ledger).migrated, N2, name);
    const again = await go(b, g, { machine: true });
    assert.match(again.text, CURRENT, name);
    assert.ok(!again.text.includes('the migrations'), name);
    assert.equal(read(b.files.mark), 'ran\n', name);
  }
});

// protects: #1484 update.mjs given the ticks' HOME migrating the machine in Claude's profile, or starting its machine step on the ticks' HOME
test("#1484 update.mjs --machine with RT_TICKS_HOME: the ledger, the local files and the machine's steps on the ticks' HOME, its machine step's child on the env's own HOME", async () => {
  const a = product();
  assert.equal((await go(a, github(a), { yes: true })).code, 0);
  const b = product({ shared: a.origin, at: 'origin/main' });
  writeLedger(b.files.ledger, (l) => Object.assign(l, { migrated: TIP, applied: {} }));
  const profile = path.join(b.base, 'profile');
  const c = checking();
  const homes = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => {
    if (String(args[0]).endsWith('train/update-migrate.mjs') && args.includes('--machine')) homes.push([o?.env?.HOME, o?.env?.RT_TICKS_HOME]);
    return c.run(cmd, args, o);
  };
  const out = [];
  const code = await update({ root: b.repo, gh: github(b).gh, run, env: { ...b.env, HOME: profile, RT_TICKS_HOME: b.home }, deployment: null, from: SYSTEM, log: (l) => out.push(l), machine: true });
  assert.equal(code, 0, out.join('\n'));
  assert.ok(out.includes(`  ${APPLIED}`), out.join('\n'));
  assert.deepEqual([read(b.files.dispatch), read(b.files.mark), readLedger(b.files.ledger).migrated], ["# the machine's own\n", 'ran\n', N2]);
  assert.deepEqual(homes, [[profile, b.home]], "the machine step's child: Claude's HOME, the ticks' apart");
  assert.deepEqual([fs.existsSync(ledgerFile(profile, null)), fs.existsSync(path.join(profile, 'mark-561'))], [false, false], 'nothing of the machine in the profile');
});

// protects: the releases after the saved range lost when the copy installed is newer than it
test('#581 a copy installed newer than the saved range migrates its own releases too', async () => {
  const p = product();
  const g = github(p);
  const lock = trainLock(stateDir(p.home, null));
  g.onMerge = () => fs.writeFileSync(lock, JSON.stringify({ train: 9, startedAt: '2026-11-06T08:00:00Z' }));
  assert.equal((await go(p, g, { yes: true, to: `v${N1}` })).code, 3);
  assert.deepEqual(readLedger(p.files.ledger).update, { from: TIP, to: N1 });
  fs.rmSync(lock);
  assert.equal(fs.existsSync(p.trial), false, 'the merged trial goes with the early return');
  const later = path.join(p.base, 'later');
  git(dir, 'clone', '-q', p.origin, later);
  const refresh = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', later, '--to', `v${N2}`, '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
  assert.equal(refresh.status, 0, refresh.stderr);
  git(later, 'add', '-A');
  git(later, 'commit', '-qm', `the copy at ${N2}`);
  git(later, 'push', '-q', 'origin', 'main');
  git(p.repo, 'pull', '-q', 'origin', 'main');
  const r = await go(p, g, { machine: true });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes(`  ${ACTIVATED(p)}`), r.text);
  const { history, ...ledger } = readLedger(p.files.ledger);
  assert.deepEqual([read(p.files.dispatch), ledger], ["# the machine's own\n", { applied: readLedger(p.files.ledger).applied, migrated: N2 }]);
  assert.deepEqual(history.map((r) => [r.update, r.entry, path.basename(r.file), r.names]), [[`${TIP}-${N2}`, N1, 'rational-trains.env', [OLD, NEW]], [`${TIP}-${N2}`, N2, 'rational-trains.env', [GONE]], [`${TIP}-${N2}`, N2, 'dispatch.env', [MACHINE_ONLY]]], '#952: the staged records, made live with the files');
});

// protects: #952 G9, an update through the activation whose records stay in the staged ledger, so nothing it rewrote can be put back
test('#952 an update through the activation keeps its records: --restore puts the live files back byte for byte, and the same update applies them again', async () => {
  const p = product();
  assert.equal((await go(p, github(p), { yes: true })).code, 0);
  const tool = (...args) => {
    const r = runCommand(process.execPath, [path.join(p.wt, SYSTEM_FOLDER, 'train/update-migrate.mjs'), ...args], { env: { ...p.env, RT_PRODUCT_ROOT: p.wt } });
    return { ...r, said: JSON.parse(r.stdout.trim().split('\n').at(-1) ?? 'null') };
  };
  const restore = tool('--restore', '--update', `${TIP}-${N2}`);
  assert.deepEqual([restore.status, restore.said.restored.length, restore.said.left, read(p.files.env), read(p.files.dispatch)], [0, 3, [], ENV_TEXT, DISPATCH_TEXT], restore.stdout);
  assert.deepEqual([readLedger(p.files.ledger).history, readLedger(p.files.ledger).applied], [[], {}], "the restored records and their entries' keys go");
  const again = tool('--machine', '--from', TIP, '--to', N2);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.ok(again.said.did.includes(APPLIED), again.stdout);
  assert.deepEqual([read(p.files.env), read(p.files.dispatch), readLedger(p.files.ledger).history.length], [`# this machine runs this deployment\n# the plan's price, renamed by ${N1}\n${NEW}=100\n`, "# the machine's own\n", 3]);
});

// protects: a migration that cannot apply leaving a commit, a branch or a half-written machine behind
test('#561 a failing migration stops the trial at its own step: nothing committed, the trial discarded, exit 1', async () => {
  const envText = `${ENV_TEXT}${NEW}=200\n`;
  const p = product({ envText });
  const r = await go(p, github(p), { yes: true });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /the trial: FAILED at the settings migration \(step 3\)/);
  assert.match(r.text, new RegExp(`${NEW} and ${OLD}, its old name, are both set, to different values`));
  assert.deepEqual([git(p.origin, 'branch', '--list'), fs.existsSync(p.trial), read(p.files.env), readLedger(p.files.ledger).update], ['* main', false, envText, undefined]);
});

// protects: a release the controller cannot prepare (before the migration step, a downgrade) installed unchecked over the one that runs (#934)
test('#561 a release with no update-migrate.mjs is refused by the activation: the installed release, its files and the open range stay', async () => {
  const p = product();
  const before = git(p.wt, 'rev-parse', 'HEAD');
  const r = await go(p, github(p, LEGACY_SYSTEM), { yes: true, from: LEGACY_SYSTEM });
  assert.equal(r.code, 1, r.text);
  assert.ok(r.out.includes(`  the machine: FAILED at the staged migration (the candidate has no ${SYSTEM_FOLDER}/train/update-migrate.mjs); ${TIP} (${before.slice(0, 8)}) stays installed`), r.text);
  assert.ok(!r.text.includes('the migrations') && !r.out.some((l) => l.startsWith('  the watchdog: from ')), r.text);
  assert.deepEqual([git(p.wt, 'rev-parse', 'HEAD'), read(p.files.env), readLedger(p.files.ledger).update], [before, ENV_TEXT, { from: TIP, to: LEGACY }]);
});

// protects: a rename that loses a comment, a project line or a value, and a step list out of release order
test('#561 the rewrite keeps every other byte and the project part, and refuses both names with different values', () => {
  const text = `# head\r\nexport ${OLD}=1   # note\r\n${GONE}="a b"\r\n# ---- project ----\r\n${GONE}=mine\r\n`;
  const { edits, ...rewrite } = migrateText(text, '/x/rational-trains.env', { renamed: [[OLD, NEW]], removed: [GONE] });
  assert.deepEqual(rewrite, { text: `# head\r\nexport ${NEW}=1   # note\r\n# ---- project ----\r\n${GONE}=mine\r\n`, changed: [`${OLD} → ${NEW}`, `${GONE} removed`] });
  assert.deepEqual(edits, [{ names: [OLD, NEW, GONE], line: 2, before: [`export ${OLD}=1   # note\r`, `${GONE}="a b"\r`], after: [`export ${NEW}=1   # note\r`], above: '# head\r', below: '# ---- project ----\r', kept: 0 }], '#952: the raw rows, each with its \\r');
  assert.deepEqual(migrateText(`${OLD}=1\n${NEW}=1\n`, '/x/dispatch.env', { renamed: [[OLD, NEW]], removed: [] }).text, `${NEW}=1\n`);
  assert.deepEqual(migrateText(`${NEW}=1\n`, '/x/dispatch.env', { renamed: [[OLD, NEW]], removed: [GONE] }), { text: `${NEW}=1\n`, changed: [], edits: [] });
  assert.throws(() => migrateText(`${OLD}=1\n${NEW}=2\n`, '/x/dispatch.env', { renamed: [[OLD, NEW]], removed: [] }), /lines 2 and 1: RT_CODEX_PLAN_DOLLARS and RT_CODEX_PLAN_USD/);
  assert.deepEqual(due('0.9.0', '0.9.2', [{ version: '0.9.2' }, { version: '0.9.0' }, { version: '0.9.10' }, { version: '0.9.1' }]).map((m) => m.version), ['0.9.1', '0.9.2']);
});

// protects: a local deployment's update writing cloud names, and the old display name left on a machine to title its pushes
test('#662 from 0.7.17 and 0.7.18 to 0.7.19: no cloud name for a local product, the old display name out of every machine file, any other kept', () => {
  const ENV = 'RT_GCP_PROJECT=none\nRT_SYSTEM_NAME=Rational Trains\n';
  for (const from of ['0.7.17', '0.7.18']) {
    const base = fs.mkdtempSync(path.join(dir, `local-${from}-`));
    const [root, home] = ['product', 'home'].map((n) => path.join(base, n));
    git(base, 'init', '-q', '-b', 'main', root);
    fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\n');
    fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\n');
    const envFile = path.join(root, 'rational-trains.env');
    fs.writeFileSync(envFile, ENV);
    const was = path.join(home, '.config', from === '0.7.17' ? OLD_MACHINE_NAMES.dir : 'rt-train');
    fs.mkdirSync(was, { recursive: true });
    fs.writeFileSync(path.join(was, 'notify.env'), '# the pushes\nRT_SYSTEM_NAME="Rational Trains"\n');
    fs.writeFileSync(path.join(was, 'dispatch.env'), 'RT_SYSTEM_NAME=Shop trains\n');
    const env = { HOME: home, RT_PRODUCT_ROOT: root };

    const s = migrateSettings({ root, from, to: '0.7.19', env });
    const folders = from === '0.7.17' ? 'RT_MIGRATIONS_DIR=supabase/migrations\nRT_FUNCTIONS_DIR=supabase/functions\n' : '';
    assert.equal(read(path.join(root, 'rational-trains.product.conf')), `RT_APP_DIR=.\n${folders}`, `${from}: the product file gets no cloud name`);
    assert.deepEqual([read(envFile), read(path.join(String(s.localDir), 'notify.env')), read(path.join(String(s.localDir), 'dispatch.env'))], ['RT_GCP_PROJECT=none\n', '# the pushes\n', 'RT_SYSTEM_NAME=Shop trains\n'], from);
    assert.equal(read(path.join(was, 'notify.env')), '# the pushes\nRT_SYSTEM_NAME="Rational Trains"\n', `${from}: the machine's own files wait for the merge`);

    fs.writeFileSync(envFile, ENV);
    const m = migrateMachine({ from, to: '0.7.19', env, run: () => ({ status: 0, stdout: 'done\n', stderr: '' }) });
    assert.equal(m.ok, true, m.why);
    assert.match(m.did[0], /applied .*0\.7\.19 settings/, from);
    const now = path.join(home, '.config', 'rt-train');
    assert.deepEqual([read(envFile), read(path.join(now, 'notify.env')), read(path.join(now, 'dispatch.env'))], ['RT_GCP_PROJECT=none\n', '# the pushes\n', 'RT_SYSTEM_NAME=Shop trains\n'], from);
  }
});

// protects: #1484 a machine step given the ticks' HOME writing its ledger, local files or watchdog into Claude's profile, or laying Claude's installers on the ticks' HOME
test("#1484 --machine with RT_TICKS_HOME keeps its ledger, local files and watchdog there and runs Claude's installers on the env's own HOME; without it, all on HOME", () => {
  const NOTIFY = '# the pushes\nRT_SYSTEM_NAME="Rational Trains"\n';
  for (const apart of [true, false]) {
    const base = fs.mkdtempSync(path.join(dir, 'ticks-home-'));
    const [root, profile, ticks] = ['product', 'profile', 'ticks'].map((n) => path.join(base, n));
    git(base, 'init', '-q', '-b', 'main', root);
    fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\n');
    fs.writeFileSync(path.join(root, PRODUCT_FILE), 'RT_APP_DIR=.\n');
    fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_GCP_PROJECT=none\n');
    const notify = (/** @type {string} */ home) => path.join(home, '.config', 'rt-train', 'notify.env');
    for (const home of [profile, ticks]) {
      fs.mkdirSync(path.dirname(notify(home)), { recursive: true });
      fs.writeFileSync(notify(home), NOTIFY);
    }
    const [home, other] = apart ? [ticks, profile] : [profile, ticks];
    const calls = [];
    const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (calls.push([path.basename(String(args[0])), o?.env?.HOME]), { status: 0, stdout: 'done\n', stderr: '' });
    const env = { HOME: profile, RT_PRODUCT_ROOT: root, ...(apart ? { RT_TICKS_HOME: ticks } : {}) };
    const m = migrateMachine({ from: '0.7.18', to: '0.7.19', env, run });
    assert.equal(m.ok, true, m.why);
    assert.ok(readLedger(ledgerFile(home, null)).applied['0.7.19 settings'], `${apart}: the ledger on the ticks' HOME`);
    assert.equal(fs.existsSync(ledgerFile(other, null)), false, `${apart}: no ledger elsewhere`);
    assert.deepEqual([read(notify(home)), read(notify(other))], ['# the pushes\n', NOTIFY], `${apart}: the local files of the ticks' HOME alone`);
    assert.deepEqual([home, other].map((h) => fs.existsSync(path.join(h, '.local', 'lib', 'rt-train', 'watchdog.sh'))), [true, false], `${apart}: the watchdog's copies`);
    assert.deepEqual(calls.filter(([tool]) => tool !== 'journal-install.mjs'), [['skills.mjs', profile], ['session-hook-install.mjs', profile], ['plugin-refresh.mjs', profile]], `${apart}: Claude's installers on the env's own HOME`);
    assert.deepEqual(calls.filter(([tool]) => tool === 'journal-install.mjs').map(([, h]) => h), [home, home], `${apart}: the journal where the ticks write it`);
  }
});

// protects: #1415 a local name lost, written over the product's, taken from every deployment's notify.env, or moved in its old meaning
test('#1415 to 0.7.35: a local name moves into the product file, and out of the machine file after the merge; an override, notify.env and the old name stay', () => {
  const run = () => ({ status: 0, stdout: 'done\n', stderr: '' });
  const nameIn = (text) => parseEnvLines(text ?? '', PRODUCT_FILE).filter((l) => l.name === 'RT_SYSTEM_NAME').map((l) => l.value);
  const world = ({ env, product = 'RT_APP_DIR=.\n', notify = null }) => {
    const base = fs.mkdtempSync(path.join(dir, 'name-'));
    const [root, home] = ['product', 'home'].map((n) => path.join(base, n));
    git(base, 'init', '-q', '-b', 'main', root);
    fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\n');
    fs.writeFileSync(path.join(root, PRODUCT_FILE), product);
    const files = { env: path.join(root, 'rational-trains.env'), product: path.join(root, PRODUCT_FILE), notify: path.join(home, '.config', 'rt-train', 'notify.env') };
    fs.writeFileSync(files.env, env);
    fs.mkdirSync(path.dirname(files.notify), { recursive: true });
    if (notify != null) fs.writeFileSync(files.notify, notify);
    const vars = { HOME: home, RT_PRODUCT_ROOT: root };
    const old = migrateProductFile({ root, from: '0.7.18', to: NAME_BRIDGE, env: vars });
    const s = migrateSettings({ root, from: '0.7.34', to: NAME_BRIDGE, env: vars });
    const trialEnv = read(files.env);
    fs.writeFileSync(files.env, env);
    const m = migrateMachine({ from: '0.7.34', to: NAME_BRIDGE, env: vars, run });
    assert.equal(m.ok, true, m.why);
    return { steps: s.steps.join('\n'), trialEnv, env: read(files.env), product: read(files.product), notify: read(files.notify), old };
  };

  const moved = world({ env: 'RT_GCP_PROJECT=none\nRT_SYSTEM_NAME="Shop #1"   # ours\n' });
  assert.equal(moved.product, "RT_APP_DIR=.\nRT_SYSTEM_NAME='Shop #1'\n", 'quoted, so the loader reads it whole');
  assert.deepEqual([nameIn(moved.product), moved.trialEnv, moved.env], [['Shop #1'], 'RT_GCP_PROJECT=none\n', 'RT_GCP_PROJECT=none\n'], moved.steps);
  assert.match(moved.steps, new RegExp(`^${PRODUCT_FILE}: ${NAME_BRIDGE} RT_SYSTEM_NAME=Shop #1 written: unset, the local level set it until now$`, 'm'));
  assert.match(moved.steps, new RegExp(`${NAME_BRIDGE} RT_SYSTEM_NAME removed: ${PRODUCT_FILE} sets the same value$`, 'm'));

  const override = world({ env: 'RT_SYSTEM_NAME=Shop here\n', product: 'RT_APP_DIR=.\nRT_SYSTEM_NAME=Shop\n' });
  assert.deepEqual([override.product, override.trialEnv, override.env], ['RT_APP_DIR=.\nRT_SYSTEM_NAME=Shop\n', 'RT_SYSTEM_NAME=Shop here\n', 'RT_SYSTEM_NAME=Shop here\n'], 'a name of its own stays over the product\'s');

  const shared = world({ env: 'RT_GCP_PROJECT=none\n', notify: 'RT_SYSTEM_NAME=Shared trains\n' });
  assert.deepEqual([shared.product, shared.notify], ['RT_APP_DIR=.\n', 'RT_SYSTEM_NAME=Shared trains\n'], "notify.env is every deployment's: nothing moves from it");

  const old = world({ env: `RT_GCP_PROJECT=none\nRT_SYSTEM_NAME=${OLD_SYSTEM_NAME}\n` });
  assert.deepEqual([nameIn(old.old?.text), nameIn(old.product)], [[], [OLD_SYSTEM_NAME]], `from 0.7.18, 0.7.19 takes ${OLD_SYSTEM_NAME} out first and it never moves; from 0.7.34 it is a name chosen since, and moves`);

  let conf = fs.readFileSync(path.join(productRoot(), PRODUCT_FILE), 'utf8');
  for (const e of MIGRATIONS) conf = migrateText(conf, PRODUCT_FILE, e.settings, { deployment: null, cloudOff: false, local: { RT_SYSTEM_NAME: 'Another name' } }).text;
  assert.deepEqual(nameIn(conf), [OLD_SYSTEM_NAME], "the factory's own product file keeps its name through every entry, 0.7.19's too");
});

// protects: the system's own deployment left on its old machine names, a failed run that forgets where it stopped, a run that repeats a step
test('#678 the system\'s own checkout migrates its machine to its VERSION: from the floor with no ledger, resumed after a failure, nothing twice', () => {
  const base = fs.mkdtempSync(path.join(dir, 'own-'));
  const [root, home] = ['system', 'home'].map((n) => path.join(base, n));
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'VERSION'), '0.7.19\n');
  const env = { HOME: home, RT_PRODUCT_ROOT: root, RT_DEPLOYMENT: '' };
  const run = () => ({ status: 0, stdout: 'done\n', stderr: '' });
  const ledger = () => readLedger(ledgerFile(home, null));
  const blocker = path.join(home, '.config', OLD_MACHINE_NAMES.dir);
  fs.mkdirSync(path.dirname(blocker), { recursive: true });
  fs.writeFileSync(blocker, 'not a folder\n');

  const failed = migrateOwnMachine({ env, root: fs.realpathSync(root), run });
  assert.equal(failed.ok, false);
  assert.match(String(failed.why), /is not a folder/);
  assert.deepEqual([ledger().update, ledger().migrated], [{ from: MIGRATION_FLOOR, to: '0.7.19' }, undefined]);

  fs.rmSync(blocker);
  fs.mkdirSync(path.join(blocker));
  fs.writeFileSync(path.join(blocker, 'notify.env'), 'RT_SYSTEM_NAME=Rational Trains\n');
  const resumed = migrateOwnMachine({ env, root: fs.realpathSync(root), run });
  assert.equal(resumed.ok, true, resumed.why);
  assert.match(resumed.did[0], /0\.7\.17 → 0\.7\.19: applied 0\.7\.18 machine machine-names, 0\.7\.18 settings, 0\.7\.19 settings/);
  assert.equal(read(path.join(home, '.config', 'rt-train', 'notify.env')), '');
  assert.deepEqual([ledger().update, ledger().migrated], [undefined, '0.7.19']);

  const again = migrateOwnMachine({ env, root: fs.realpathSync(root), run });
  assert.equal(again.ok, true, again.why);
  assert.deepEqual([again.range, again.did[0]], [{ from: '0.7.19', to: '0.7.19' }, 'the migrations 0.7.19 → 0.7.19: none due']);

  const copy = migrateOwnMachine({ env: { ...env, RT_PRODUCT_ROOT: base }, root: fs.realpathSync(root), run });
  assert.match(String(copy.why), /is a product's copy/);
});

// protects: #734 the bare command with no RT_DEPLOYMENT in the shell migrating the first deployment's machine in place of the system's own
test("#734 the system's own checkout takes its deployment from its rational-trains.env, and refuses a shell that names another", () => {
  const base = fs.mkdtempSync(path.join(dir, 'own-named-'));
  const [root, home] = ['system', 'home'].map((n) => path.join(base, n));
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'VERSION'), '0.7.19\n');
  fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=sys-own\n');
  const env = { HOME: home, RT_PRODUCT_ROOT: fs.realpathSync(root) };
  const run = () => ({ status: 0, stdout: 'done\n', stderr: '' });
  const r = migrateOwnMachine({ env, root: fs.realpathSync(root), run });
  assert.equal(r.ok, true, r.why);
  assert.deepEqual([readLedger(ledgerFile(home, 'sys-own')).migrated, readLedger(ledgerFile(home, null)).migrated], ['0.7.19', undefined]);
  const other = migrateOwnMachine({ env: { ...env, RT_DEPLOYMENT: 'shop' }, root: fs.realpathSync(root), run });
  assert.deepEqual([other.ok, /RT_DEPLOYMENT=shop here, but .* names sys-own/.test(String(other.why))], [false, true]);
});

// protects: a shared journal an installation cannot write stopping its machine step, two installations applying it at once, a named deployment making the views
test("#931 #932 the machine step applies the journal's tables, then its views: a 403 on the patch is one left line and exit 0; a named deployment's views wait while a row lacks repo; a held journal.lock skips the step with its line", () => {
  const base = fs.mkdtempSync(path.join(dir, 'journal-'));
  const [home, answers, state, log] = ['home', 'answers', 'dataset.json', 'requests.log'].map((n) => path.join(base, n));
  fs.mkdirSync(answers);
  fs.writeFileSync(path.join(answers, 'gcloud.out'), 'stand-in-token\n');
  const tables = Object.fromEntries(journalTables().map((t) => [t, { type: 'TABLE', schema: { fields: [...tableSchema(t)] } }]));
  const late = tables.cars.schema.fields.pop();
  fs.writeFileSync(state, JSON.stringify({ tables, refuse: { PATCH: 403 } }));
  const preload = pathToFileURL(fileURLToPath(new URL('fixtures/bigquery-tables.mjs', import.meta.url))).href;
  const env = { ...process.env, HOME: home, RT_QUALITY_OFF: '0', RT_STUB_ANSWERS: answers, NODE_OPTIONS: `--import=${preload}`, BQ_TABLES_FILE: state, BQ_TABLES_LOG: log };
  const machine = (extra = {}) => {
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/update-migrate.mjs'), '--machine', '--from', TIP, '--to', TIP], { env: { ...env, ...extra }, encoding: 'utf8' });
    return { ...r, said: JSON.parse(r.stdout.trim().split('\n').at(-1)) };
  };

  const r = machine();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.said.ok, true, r.said.why);
  const journal = r.said.left.filter((l) => l.startsWith("the journal's tables"));
  assert.equal(journal.length, 1, r.said.left.join('\n'));
  assert.match(journal[0], /not applied to cars \(cars: not patched: 403 Access Denied: /);
  assert.ok(r.stdout.indexOf(`PLAN  cars.${late.name}: added, ${late.type} ${late.mode}`) < r.stdout.indexOf('FAIL  table cars: cars: not patched: 403'), r.stdout);
  assert.ok(r.stdout.indexOf('FAIL  table cars') < r.stdout.indexOf('PLAN  view sweep_runs_latest: created'), 'the views after the tables');
  assert.deepEqual(r.said.did.slice(0, 3), [`the migrations ${TIP} → ${TIP}: applied 0.8.5 machine factory-hub-repair`, "the journal's tables in `example_dataset`: nothing applied", "the journal's views in `example_dataset`: 66 made, 0 unchanged; the cost views say the cost is not read: RT_BILLING_EXPORT is unset"]);

  fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), unstamped: ['cars'] }));
  fs.rmSync(log);
  const named = machine({ RT_DEPLOYMENT: 'pilot' });
  assert.equal(named.said.ok, true, named.said.why);
  assert.equal(named.said.left.filter((l) => /^the journal's views in `example_dataset`: none made: this deployment names itself \(RT_DEPLOYMENT=pilot\), and the journal holds rows with no repo \(in cars\)/.test(l)).length, 1, named.said.left.join('\n'));
  const asked = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(asked.some((q) => q.table == null) && asked.every((q) => q.table == null || journalTables().includes(q.table)), 'the count, and no view read or written');

  fs.rmSync(log);
  const fd = tryHold(path.join(stateRoot(home), 'journal.lock'));
  assert.ok(fd != null);
  try {
    const held = machine();
    assert.equal(held.status, 0, held.stdout + held.stderr);
    assert.equal(held.said.ok, true, held.said.why);
    assert.deepEqual(held.said.left.filter((l) => /^the journal's tables: skipped, another installation applies the journal \(.*journal\.lock is held\); the next machine step does, or node .*--tables once it is done$/.test(l)).length, 1, held.said.left.join('\n'));
    assert.equal(fs.existsSync(log), false, 'nothing asked of BigQuery');
  } finally {
    fs.closeSync(fd);
  }
});

const snapshot = (root) => {
  const out = {};
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const f = path.join(d, n);
      const st = fs.lstatSync(f);
      out[path.relative(root, f)] = st.isSymbolicLink() ? `link ${fs.readlinkSync(f)}` : st.isDirectory() ? `dir ${st.mode}` : `${st.mode} ${fs.readFileSync(f, 'base64')}`;
      if (st.isDirectory()) walk(f);
    }
  };
  walk(root);
  return out;
};

// protects: #947 a dry run that writes the deployment's HOME, or hides the unit it would change
test("#947 --machine --dry-run leaves a HOME of units, settings, copies, ledger and record byte for byte, takes no lock, runs no systemctl, and shows a changed unit's diff; a refused move fails it", () => {
  const base = fs.mkdtempSync(path.join(dir, 'dry-'));
  const [root, home] = ['product', 'home'].map((n) => path.join(base, n));
  git(base, 'init', '-q', '-b', 'main', root);
  const copy = copySystem(path.join(root, SYSTEM_FOLDER), { tests: false });
  const [old, now] = [oldSwitchName('TRAIN'), switchName('TRAIN')];
  const envFile = path.join(root, 'rational-trains.env');
  fs.writeFileSync(envFile, `${old}=1\n`);
  const lay = (to, from, mode, edit = (t) => t) => {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, edit(fs.readFileSync(from, 'utf8')));
    fs.chmodSync(to, mode);
  };
  const unit = path.join(home, '.config/systemd/user/rt-train-watchdog.service');
  const own = 'Environment=NTFY_TOKEN=the-persons-own';
  lay(unit, path.join(systemRoot(), 'train/systemd/rt-train-watchdog.service'), 0o644, (t) => `${t.replace(/^Environment=PATH=.*$/m, own).replace('notify.sh\nExecStart', 'notify-old.sh\nExecStart')}# a line an older release laid\n`);
  lay(path.join(home, '.config/systemd/user/rt-train-watchdog.timer'), path.join(systemRoot(), 'train/systemd/rt-train-watchdog.timer'), 0o644);
  for (const [name, mode] of [['watchdog.sh', 0o755], ['watchdog.mjs', 0o644], ['notify.sh', 0o755]]) lay(path.join(home, '.local/lib/rt-train', name), path.join(systemRoot(), 'train', name), mode);
  const dispatch = path.join(home, `.config/${OLD_MACHINE_NAMES.dir}/dispatch.env`);
  fs.mkdirSync(path.dirname(dispatch), { recursive: true });
  fs.writeFileSync(dispatch, `${old}=1\nWATCHDOG_NOTIFY_CMD=~/.local/lib/${OLD_MACHINE_NAMES.dir}/notify.sh\n`);
  writeLedger(ledgerFile(home, null), (l) => Object.assign(l, { migrated: MIGRATION_FLOOR }));
  fs.writeFileSync(path.join(stateRoot(home), 'activation.json'), `${JSON.stringify({ version: MIGRATION_FLOOR, sha: 'a'.repeat(40) })}\n`);
  const env = { ...process.env, HOME: home, RT_PRODUCT_ROOT: root, RT_DEPLOYMENT: '', DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  const dry = () => {
    const r = spawnSync(process.execPath, [path.join(copy, 'train/update-migrate.mjs'), '--machine', '--dry-run', '--from', MIGRATION_FLOOR, '--to', '0.7.25'], { env, encoding: 'utf8' });
    const out = r.stdout.trim().split('\n');
    assert.ok(out.at(-1)?.startsWith('{'), r.stdout + r.stderr);
    return { ...r, out, said: JSON.parse(out.at(-1)) };
  };
  const [before, envBefore, systemctl] = [snapshot(home), read(envFile), read(SYSTEMCTL_LOG)];

  const r = dry();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.said, { ok: true, dry: true });
  assert.deepEqual([snapshot(home), read(envFile), read(SYSTEMCTL_LOG)], [before, envBefore, systemctl], 'nothing written, no lock taken, no systemctl run');
  assert.ok(r.out.includes(`0.7.18 machine machine-names: would move ${path.join(home, `.config/${OLD_MACHINE_NAMES.dir}`)} → ${path.join(home, '.config/rt-train')}, a link left at the old name; dispatch.env, would rewrite: WATCHDOG_NOTIFY_CMD → ~/.local/lib/rt-train/notify.sh`), r.stdout);
  assert.ok(r.out.includes(`would rewrite ${dispatch}: 0.7.18 ${old} → ${now}`) && r.out.includes(`would rewrite ${envFile}: 0.7.18 ${old} → ${now}`), r.stdout);
  const at = r.out.indexOf(`${unit}: would be updated (mode 644)`);
  assert.deepEqual(r.out.slice(at + 1, at + 6), ['    @@ -16 +16 @@ (the installed lines not shown)', '    +Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin', '    @@ -20 +20 @@ (the installed lines not shown)', '    +Environment=WATCHDOG_NOTIFY_CMD=%h/.local/lib/rt-train/notify.sh', '    @@ -22 +21,0 @@ (the installed lines not shown)'], r.stdout);
  assert.ok(!r.stdout.includes('the-persons-own') && !r.stdout.includes('an older release laid'), '#1052: no installed line, nor a hunk header naming one, goes into the PR body');
  assert.ok(r.out.includes(`${path.join(home, '.local/lib/rt-train/notify.sh')}: unchanged`) && r.out.at(-2) === DRY_NOTHING, r.stdout);

  fs.mkdirSync(path.join(home, '.config/rt-train'));
  fs.writeFileSync(path.join(home, '.config/rt-train/dispatch.env'), `${now}=2\n`);
  const conflict = snapshot(home);
  const refused = dry();
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.said.why, /^the migrations 0\.7\.17 → 0\.7\.25: .*both hold dispatch\.env, not the same/);
  assert.deepEqual(snapshot(home), conflict);
});

// protects: #947 a release whose machine step cannot install found only once main runs it, by this updater or by 0.7.25's
test('#947 a release whose watchdog would not install stops the trial at the machine step, dry: nothing committed, the trial removed, exit 1; the settings child an older updater runs fails too', async () => {
  const p = product();
  const r = await go(p, github(p, BROKEN_SYSTEM), { yes: true, from: BROKEN_SYSTEM });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /the trial: FAILED at the machine step, dry \(step 4\)/);
  assert.match(r.text, /the machine step, dry: FAILED: the watchdog: not a system folder, nothing installed: \S+train\/notify\.sh missing/);
  assert.ok(!r.out.some((l) => l.startsWith('system smoke')), r.text);
  assert.deepEqual([git(p.origin, 'branch', '--list'), fs.existsSync(p.trial), read(p.files.env), read(p.files.dispatch), readLedger(p.files.ledger).update], ['* main', false, ENV_TEXT, DISPATCH_TEXT, undefined]);

  const copy = path.join(p.base, 'copy');
  git(dir, 'clone', '-q', p.origin, copy);
  fs.rmSync(path.join(copy, SYSTEM_FOLDER), { recursive: true });
  fs.cpSync(BROKEN_SYSTEM, path.join(copy, SYSTEM_FOLDER), { recursive: true, filter: (f) => path.basename(f) !== '.git' });
  const child = runCommand(process.execPath, [path.join(copy, SYSTEM_FOLDER, 'train/update-migrate.mjs'), '--settings', '--root', copy, '--from', TIP, '--to', '0.9.4'], { cwd: copy, env: { ...p.env, RT_PRODUCT_ROOT: copy, RT_DEPLOYMENT: '' } });
  const said = JSON.parse(child.stdout.trim().split('\n').at(-1));
  assert.deepEqual([child.status, said.ok, said.machine.ok], [1, false, false], child.stdout);
  assert.match(said.why, /^the machine step, dry: the watchdog: not a system folder/, "0.7.25's migrateStep reads exit 1 and this why as its settings migration failing");
});

// protects: [2468-e4348a] the nightly-schedule step read in-process: its child's exit 0, a dry run's word, exit 75 left for a later run, any other exit thrown
test("[2468-e4348a] the nightly-schedule machine step returns its child's lines, leaves exit 75 open, and throws any other failure but a dry run's", () => {
  const step = MACHINE['nightly-schedule'];
  const child = (code, lines) => {
    const file = path.join(dir, `nightly-${code}-${lines.length}.mjs`);
    fs.writeFileSync(file, `${lines.map((l) => `console.log(${JSON.stringify(l)});`).join('\n')}\nprocess.exit(${code});\n`);
    return { ...process.env, NODE_OPTIONS: `--import=${file}` };
  };
  const o = (env, dry = false) => ({ home: dir, deployment: null, env, dry });
  for (const dry of [false, true]) assert.match(step(o(process.env, dry)), /^the nightly runs: under a test, so no schedule is touched/);
  assert.deepEqual(step(o(child(75, ['gcloud cannot be read', 'the next update tries again']))), { left: 'gcloud cannot be read; the next update tries again' });
  assert.throws(() => step(o(child(1, ['crontab - failed', 'coverage-daily.sh schedule failed']))), /^Error: the nightly schedule is not moved \(coverage-daily\.sh schedule failed\): node \S*lib\/test-executor\/schedule\.mjs\S* --migrate, once it is fixed$/);
  assert.throws(() => step(o(child(1, []))), /^Error: the nightly schedule is not moved \(exit 1\)/);
  assert.equal(step(o(child(1, ['crontab - failed']), true)), 'crontab - failed');
  assert.equal(step(o(child(1, []), true)), 'exit 1');
});
