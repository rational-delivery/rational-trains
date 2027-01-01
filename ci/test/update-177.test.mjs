import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemFolderOf } from '../system-smoke.mjs';
import { activationLock, stateDir } from '../../lib/files.mjs';
import { probe } from '../../lib/lock.mjs';
import { PENDING_NAMES } from '../../lib/settings.mjs';
import { ledgerFile, readLedger, writeLedger } from '../../lib/update-migrations.mjs';
import { activate, readActivation } from '../../train/activate.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { watchdogPlaces } from '../../train/machine.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { runCommand, trialFolder } from '../../train/update-trial.mjs';
import { FINISH } from '../../train/update-run.mjs';
import { BRIDGE, MACHINE_AGAIN, NO_REPO, PRODUCTS_OWN, receiverDeploy, receiverInputs, update } from '../../train/update.mjs';
import { copySystem } from './fixtures/product.mjs';
import { branchPr, OWN_PR } from './fixtures/gh-answers.mjs';

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const SOURCE = 'example-owner/example-system';
const PRODUCT = 'example-owner/example-product';
const PRODUCT_URL = `https://github.com/${PRODUCT}.git`;
const ERA_SOURCE = 'example-owner/example-product';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-177-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const BIN = path.join(dir, 'bin');
const SYSTEMCTL_LOG = path.join(dir, 'systemctl.log');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), `#!/bin/sh\necho "$@" >> '${SYSTEMCTL_LOG}'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const BREAKING = '- **A setting renamed** (#3): add RT_NEW=1 by hand.';
const ENTRY = { '0.1.0': ['- **First** (#1).'], '0.2.0': ['Breaking:', '', BREAKING, '', '- **A feature** (#4).'], '0.3.0': ['- **A fix** (#5).'], '0.4.0': ['- **A new key** (#6).'] };
const CHANGELOG = (versions) => `# Changelog\n\n${versions.map((v) => `## ${v} — 2026-11-03\n\n${ENTRY[v].join('\n')}\n`).join('\n')}`;

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
git(SYSTEM, 'init', '-q', '-b', 'main');
for (const [i, v] of ['0.1.0', '0.2.0', '0.3.0'].entries()) {
  fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${v}\n`);
  fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), CHANGELOG(['0.1.0', '0.2.0', '0.3.0'].slice(0, i + 1).reverse()));
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', v);
  git(SYSTEM, 'tag', '-a', `v${v}`, '-m', v);
}

const SYNTHETIC = 'RT_SYNTHETIC_560';
const NEXT_SYSTEM = path.join(dir, 'next-system');
git(dir, 'clone', '-q', SYSTEM, NEXT_SYSTEM);
const registryAt = path.join(NEXT_SYSTEM, 'lib/settings.mjs');
const FIRST_ENTRY = "    { key: 'project', variable: 'RT_GCP_PROJECT',";
fs.writeFileSync(registryAt, fs.readFileSync(registryAt, 'utf8').replace(FIRST_ENTRY, `    { key: 'synthetic', variable: '${SYNTHETIC}', levels: LOCAL, valid: /^on$/, what: 'a key only 0.4.0 knows', readers: [] },\n${FIRST_ENTRY}`));
fs.writeFileSync(path.join(NEXT_SYSTEM, 'VERSION'), '0.4.0\n');
fs.writeFileSync(path.join(NEXT_SYSTEM, 'CHANGELOG.md'), CHANGELOG(['0.4.0', '0.3.0', '0.2.0', '0.1.0']));
git(NEXT_SYSTEM, 'commit', '-qam', '0.4.0');
git(NEXT_SYSTEM, 'tag', '-a', 'v0.4.0', '-m', '0.4.0');

const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(BLANK, seed, { recursive: true });
fs.appendFileSync(path.join(seed, 'rational-trains.product.conf'), 'RT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_TEST_ONE=none\n');
git(seed, 'init', '-q', '-b', 'main');
const first = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', seed, '--to', 'v0.1.0', '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(first.status, 0, first.stderr);
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', 'the copy at 0.1.0');
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

const CAT = catalog();
const REGISTERED = { extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: SOURCE }, autoUpdate: true } }, enabledPlugins: { [CAT.key]: true } };

let cases = 0;
const product = ({ era = false, deployed = true, conf = [], follows = false, plugin = false } = {}) => {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, repo, home, wt] = ['origin.git', 'product', 'home', 'dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', ORIGIN, origin);
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
  if (conf.length) {
    fs.appendFileSync(path.join(repo, 'rational-trains.product.conf'), `${conf.join('\n')}\n`);
    git(repo, 'commit', '-qam', 'the product file says more');
    git(repo, 'push', '-q', 'origin', 'main');
  }
  if (era) {
    fs.rmSync(path.join(repo, SYSTEM_FOLDER, 'VERSION'));
    execFileSync(process.execPath, [path.join(repo, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--write', '--source', ERA_SOURCE, '--commit', 'c0ffee0', '--root', repo]);
    git(repo, 'commit', '-qam', 'a copy from before the releases');
    git(repo, 'push', '-q', 'origin', 'main');
  }
  if (plugin) {
    fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(repo, CLAUDE_SETTINGS), `${JSON.stringify(REGISTERED, null, 2)}\n`);
    git(repo, 'add', CLAUDE_SETTINGS);
    git(repo, 'commit', '-qm', 'the plugin registered');
    git(repo, 'push', '-q', 'origin', 'main');
  }
  if (deployed) {
    fs.writeFileSync(path.join(repo, 'rational-trains.env'), `# this machine runs this deployment\n${follows ? 'RT_PRIMARY_FOLLOWS_MAIN=yes\n' : ''}`);
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  }
  fs.mkdirSync(home);
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { base, origin, repo, home, wt, env };
};

const github = (p, system = SYSTEM) => {
  const g = { calls: [], merged: false, head: null, body: null };
  g.merge = () => {
    const tmp = path.join(p.base, `merge-${g.calls.length}`);
    git(dir, 'clone', '-q', p.origin, tmp);
    git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${g.head}`);
    git(tmp, 'push', '-q', 'origin', 'main');
    g.merged = true;
  };
  g.gh = (args) => {
    g.calls.push(args.slice(0, 2).join(' '));
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return git(system, 'tag', '-l', 'v*').split('\n').map((t) => `refs/tags/${t}`).join('\n');
    const at = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (at) return git(system, 'show', `${at}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') {
      [g.head, g.body] = ['--head', '--body'].map((f) => args[args.indexOf(f) + 1]);
      return 'https://github.com/example-owner/example-product/pull/7\n';
    }
    if (args[0] === 'pr' && args[1] === 'merge') return (g.merge(), '');
    if (args[0] === 'pr' && args.includes(OWN_PR)) return branchPr(g);
    if (args[0] === 'pr' && args[1] === 'view') return g.merged ? 'MERGED\n' : 'OPEN\n';
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  return g;
};

const versionIn = (root) => fs.readFileSync(path.join(root, systemFolderOf(root), 'VERSION'), 'utf8').trim();
const SMOKE_OK = { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
/** `smoke`, or a function of the root it smokes. */
const stub = ({ red = () => [], smoke = SMOKE_OK } = {}) => (cmd, args, options) => {
  if (args[0]?.endsWith('train/deployment.mjs')) {
    const marks = fs.existsSync(path.join(args.at(-1), SYSTEM_FOLDER, 'VERSION')) ? red(versionIn(args.at(-1))) : [];
    return { status: marks.length ? 1 : 0, stdout: ['  ✅ gh logged in', ...marks.map((m) => `  ❌ ${m}`)].join('\n'), stderr: '' };
  }
  if (args[0]?.endsWith('ci/system-smoke.mjs')) return typeof smoke === 'function' ? smoke(String(args.at(-1))) : smoke;
  if (args[0]?.endsWith('train/update-health.mjs')) return { status: 0, stdout: `${JSON.stringify({ verdict: 'health_passed', line: `health: passed after v${versionIn(String(args[2]))}`, paused: null })}\n`, stderr: '' };
  return runCommand(cmd, args, options);
};

const go = async (p, g, over = {}) => {
  const out = [];
  const code = await update({ root: p.repo, gh: g.gh, run: stub(), env: p.env, home: p.home, deployment: null, from: SYSTEM, log: (l) => out.push(l), ...over });
  return { code, text: out.join('\n'), out };
};

const files = (root) => (fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }).map(String).sort() : []);
const stateOf = (p) => [git(p.repo, 'rev-parse', 'HEAD'), git(p.repo, 'status', '--porcelain'), git(p.repo, 'branch', '-a'), git(p.repo, 'worktree', 'list'), git(p.origin, 'branch', '--list'), files(p.home)];
const trialDir = (p) => path.join(p.base, trialFolder(p.repo));
const pendingFile = (p) => path.join(stateDir(p.home, null), PENDING_NAMES);
const readPending = (p) => JSON.parse(fs.readFileSync(pendingFile(p), 'utf8'));

test('#182 --check prints the changes, breaking first, and leaves the tree, the branches and the HOME unchanged', async () => {
  const p = product();
  const g = github(p);
  const before = stateOf(p);
  const r = await go(p, g, { check: true });
  assert.equal(r.code, 0, r.text);
  const at = (s) => r.text.indexOf(s);
  assert.ok(at('What changed: breaking, oldest first') < at(`0.2.0 ${BREAKING}`) && at(`0.2.0 ${BREAKING}`) < at('The rest, oldest first (2 releases)'), r.text);
  assert.match(r.text, /the trial: passed, then discarded \(--check\): nothing was changed/);
  assert.deepEqual(stateOf(p), before);
  assert.equal(fs.existsSync(trialDir(p)), false);
  assert.ok(!g.calls.some((c) => c.startsWith('pr ')), g.calls.join('\n'));
});

test('#182 a full run with --yes ends on the latest release: the PR merged, the dispatcher moved, the watchdog new, one summary', async () => {
  const p = product();
  const g = github(p);
  let atPr = null;
  const r = await go(p, { ...g, gh: (args) => ((atPr ??= args[1] === 'create' ? readPending(p) : null), g.gh(args)) }, { yes: true });
  assert.equal(r.code, 0, r.text);
  assert.equal(atPr?.version, '0.3.0', 'recorded before the PR');
  assert.equal(fs.existsSync(pendingFile(p)), false, "the dispatcher's worktree reads 0.3.0: the file is gone");
  assert.ok(r.text.includes(`${PENDING_NAMES} removed`), r.text);
  assert.equal(git(p.origin, 'show', `main:${SYSTEM_FOLDER}/VERSION`), '0.3.0');
  assert.equal(git(p.origin, 'log', '-1', '--format=%s', 'main^2'), 'Rational Trains 0.1.0 → 0.3.0');
  assert.match(g.body, /### Needs your action first\n\nNone\.\n\n### What changed: breaking, oldest first[\s\S]*A setting renamed[\s\S]*### The trial/);
  assert.ok(g.body.includes(PRODUCTS_OWN));
  assert.ok(r.out.includes('  the release: none, the product has no version file') && g.calls.includes('pr merge'), r.text);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.origin, 'rev-parse', 'main'));
  const w = watchdogPlaces({ home: p.home, deployment: null });
  for (const f of ['watchdog.sh', 'watchdog.mjs', 'notify.sh']) assert.equal(fs.readFileSync(path.join(w.dir, f), 'utf8'), fs.readFileSync(path.join(p.wt, SYSTEM_FOLDER, 'train', f), 'utf8'), f);
  if (process.platform === 'linux') assert.match(fs.readFileSync(SYSTEMCTL_LOG, 'utf8'), new RegExp(`--user enable --now ${w.timer}`));
  assert.equal(r.out.filter((l) => l.startsWith('== Rational Trains update')).length, 1);
  assert.match(r.text, /What it did:\n {2}where it stands: 2 release\(s\) behind\n {2}nothing runs here\n/);
  assert.equal(fs.existsSync(trialDir(p)), false);
  assert.equal(git(p.origin, 'branch', '--list'), '* main');
  assert.equal(git(p.repo, 'branch', '--list', 'rational-trains/*'), '');
});

// protects: #599 a product with no version file under none still goes through its queue, never a merge of the update's own
test('#599 no version file and RT_COPY_UPDATE_RELEASE=none: the PR goes to the queue, never gh pr merge', async () => {
  const p = product({ conf: ['RT_COPY_UPDATE_RELEASE=none'] });
  const g = github(p);
  const queued = [];
  const r = await go(p, g, { yes: true, queue: (o) => (queued.push(o.pr), g.merge(), { status: 0 }) });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(queued, ['7']);
  assert.ok(!g.calls.includes('pr merge'), g.calls.join('\n'));
  assert.ok(r.out.includes('  PR #7: released through the queue'), r.text);
  assert.equal(git(p.origin, 'show', `main:${SYSTEM_FOLDER}/VERSION`), '0.3.0');
});

test('#182 a held dispatch-lock.json refuses with exit 3 and changes nothing', async () => {
  const p = product();
  fs.mkdirSync(path.join(p.home, '.rational-trains'));
  fs.writeFileSync(path.join(p.home, '.rational-trains/dispatch-lock.json'), JSON.stringify({ train: 9, startedAt: '2026-11-03T08:00:00Z' }));
  const before = stateOf(p);
  const g = github(p);
  const r = await go(p, g, { yes: true });
  assert.equal(r.code, 3, r.text);
  assert.match(r.text, /train #9 runs, since 2026-11-03T08:00:00Z[^\n]*\nnothing was changed/);
  assert.deepEqual(stateOf(p), before);
  assert.equal(fs.existsSync(trialDir(p)), false);
});

test('#182 a newly red setting and a failing smoke each exit 1, no branch pushed and no worktree left', async () => {
  const smoke = { status: 1, stdout: 'FAILED  imports rational-trains/train/dispatch.mjs (exit 1: boom)\n', stderr: '' };
  for (const [run, step] of [[stub({ red: (v) => (v === '0.3.0' ? ['the version line: add RT_VERSION_LINE=0.7'] : []) }), 'the settings check'], [stub({ smoke }), 'the smoke']]) {
    const p = product();
    const before = stateOf(p);
    const r = await go(p, github(p), { yes: true, run });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, new RegExp(`the trial: FAILED at ${step}`));
    assert.deepEqual(stateOf(p), before);
    assert.equal(fs.existsSync(trialDir(p)), false);
  }
});

test('#182 a record from before the releases is updated with its changes listed, not as a first copy', async () => {
  const open = product({ era: true });
  const left = await go(open, github(open), { source: SOURCE });
  assert.ok(left.out.includes(`after it merges: cd ${open.repo} && ${MACHINE_AGAIN} --source ${SOURCE}`), left.text);
  const p = product({ era: true });
  const r = await go(p, github(p), { yes: true, source: SOURCE });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /installed before the system's releases \(recorded from example-owner\/example-product\)/);
  assert.match(r.text, /copy refresh: rational-trains\/ 0\.0\.0 \(before the system's releases\) → 0\.3\.0/);
  assert.ok(r.text.includes(`  0.2.0 ${BREAKING}`), r.text);
  assert.equal(git(p.origin, 'show', 'main:rational-trains.copy').split('\n')[0], `source ${SOURCE}`);
});

test('#182 no terminal and no --yes leaves the PR open with the --machine line; --machine waits for the merge, then cleans', async () => {
  const p = product();
  const g = github(p);
  const r = await go(p, g, { ask: undefined });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes(`after it merges: cd ${p.repo} && ${MACHINE_AGAIN}`), r.text);
  assert.equal(g.merged, false);
  assert.equal(readPending(p).version, '0.3.0', 'an open PR keeps the names');
  assert.match(r.text, /add none of 0\.3\.0's new keys/, 'the dispatcher is older than the bridge');
  assert.match(git(p.origin, 'branch', '--list'), /rational-trains\/v0\.3\.0/);
  const early = await go(p, g, { machine: true });
  assert.equal(early.code, 2, early.text);
  assert.ok(fs.existsSync(trialDir(p)));
  g.merge();
  const late = await go(p, g, { machine: true });
  assert.equal(late.code, 0, late.text);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.origin, 'rev-parse', 'main'));
  assert.equal(fs.existsSync(trialDir(p)), false);
  assert.equal(git(p.origin, 'branch', '--list'), '* main');
  assert.equal(fs.existsSync(pendingFile(p)), false);
});

const leftOf = (r) => r.text.split('What is left for you:\n')[1].split('\n');
const PULL = (p) => `  pull main into your checkout, whose copy is not 0.3.0 yet (its check reads the old copy until then): git -C ${p.repo} checkout main && git -C ${p.repo} pull --ff-only origin main`;
const FINISHED = (p) => `  ${FINISH}, whose copy is not 0.3.0 yet (its check reads the old copy until then): press Finish update on the upgrade screen, or run: cd ${p.repo} && node ${SYSTEM_FOLDER}/train/catch-up.mjs --to 0.3.0`;

// protects: #665 a --machine run from the trial folder deleting its branches from the folder it has just removed
test('#665 --machine from the trial folder removes it and its branch here and on origin, then says cd and the catch-up that pulls main', async () => {
  const p = product();
  const g = github(p);
  await go(p, g, { ask: undefined });
  g.merge();
  const r = await go(p, g, { machine: true, root: trialDir(p) });
  assert.equal(r.code, 0, r.text);
  assert.equal(fs.existsSync(trialDir(p)), false);
  assert.equal(git(p.repo, 'branch', '--list', 'rational-trains/*'), '');
  assert.equal(git(p.origin, 'branch', '--list'), '* main');
  assert.doesNotMatch(r.text, /not removed|stays/);
  assert.deepEqual(leftOf(r).slice(0, 2), [`  this run's folder was the trial, now removed: cd ${p.repo}`, FINISHED(p)]);
});

// protects: #665 a merged trial left behind by a machine step that stops early
test('#665 a machine step that waits on a running train still removes the merged trial, pull main first', async () => {
  const p = product();
  const g = github(p);
  await go(p, g, { ask: undefined });
  g.merge();
  fs.mkdirSync(path.join(p.home, '.rational-trains'), { recursive: true });
  fs.writeFileSync(path.join(p.home, '.rational-trains/dispatch-lock.json'), JSON.stringify({ train: 9, startedAt: '2026-11-03T08:00:00Z' }));
  const r = await go(p, g, { machine: true });
  assert.equal(r.code, 3, r.text);
  assert.equal(fs.existsSync(trialDir(p)), false);
  assert.equal(git(p.repo, 'branch', '--list', 'rational-trains/*'), '');
  assert.deepEqual(leftOf(r).slice(0, 2), [PULL(p), `  once nothing runs: cd ${p.repo} && ${MACHINE_AGAIN}`]);
});

// protects: [2541-9d1ce1] #1032 a --yes update whose every step ran, or the session hook or the catch-up takes, still listing it as a person's step
test('#1032 a --yes update on both channels whose steps all ran leaves nothing; without the hook the catch-up and the refresh stay', async () => {
  for (const plugin of [false, true]) {
    const p = product({ follows: true, plugin });
    const r = await go(p, github(p), { yes: true });
    assert.equal(r.code, 0, r.text);
    assert.deepEqual(leftOf(r), ['  nothing'], r.text);
    assert.match(r.text, /^ {2}your checkout: the session hook moves it to origin\/main at the next session start/m);
    if (plugin) assert.match(r.text, /^ {2}the plugin: each person's session hook follows the pin v0\.3\.0 by itself/m);
  }
  const away = product({ follows: true });
  const skipped = await go(away, github(away), { yes: true, env: { ...away.env, DISPATCH_WORKTREE: path.join(away.base, 'no-dispatcher') } });
  assert.equal(skipped.code, 0, skipped.text);
  assert.deepEqual(leftOf(skipped).slice(0, 1), [PULL(away)], 'no activation recorded: the hook would not move it');
  const p = product({ plugin: true });
  const r = await go(p, github(p), { yes: true });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(leftOf(r), [FINISHED(p)], r.text);
  assert.deepEqual(r.text.split('What your teammates do:\n')[1]?.split('\nWhat is left for you:')[0].split('\n'), [`  each teammate, once they pull main: node ${SYSTEM_FOLDER}/lib/plugin-refresh.mjs --refresh, then a restart of their session (RT_PRIMARY_FOLLOWS_MAIN is not yes here, so no session hook follows the pin v0.3.0)`], '#2073: their machines, apart from this one');
});

// protects: a deployment's loader refusing the key a release adds, between the update's merge and its first tick
test("#560 the trial's own registry is recorded before the PR, and a discarded trial takes it back", async () => {
  const p = product();
  const g = github(p, NEXT_SYSTEM);
  let atPr = null;
  const gh = (args) => {
    if (args[0] !== 'pr' || args[1] !== 'create') return g.gh(args);
    atPr = readPending(p);
    throw Object.assign(new Error('gh pr create'), { stderr: 'refused\n' });
  };
  const r = await go(p, { ...g, gh }, { yes: true, from: NEXT_SYSTEM });
  assert.equal(r.code, 1, r.text);
  assert.equal(atPr?.version, '0.4.0', r.text);
  assert.ok(atPr.names.includes(SYNTHETIC) && atPr.names.includes('RT_DEPLOYMENT'), JSON.stringify(atPr));
  assert.deepEqual(atPr.was, []);
  assert.equal(fs.existsSync(pendingFile(p)), false, 'the discarded trial took it back');
  assert.equal(fs.existsSync(trialDir(p)), false);
});

test("#560 the hand-edit warning only while the dispatcher's copy is older than the bridge", async () => {
  const p = product();
  fs.writeFileSync(path.join(p.wt, SYSTEM_FOLDER, 'VERSION'), `${BRIDGE}\n`);
  const r = await go(p, github(p), { ask: undefined });
  assert.equal(r.code, 0, r.text);
  assert.doesNotMatch(r.text, /add none of/);
});

// protects: #252 a watchdog installed from the old worktree, now from anything at all, while main cannot be read (#934)
test('#252 --machine whose dispatcher fetch fails installs nothing and keeps the old worktree: the activation names the fetch', async () => {
  const p = product();
  const g = github(p);
  assert.equal((await go(p, g, { ask: undefined })).code, 0);
  g.merge();
  git(p.repo, 'config', '--unset', `url.${p.origin}.insteadOf`);
  git(p.repo, 'config', `url.${path.join(p.base, 'no-origin.git')}.insteadOf`, PRODUCT_URL);
  const before = git(p.wt, 'rev-parse', 'HEAD');
  const r = await go(p, g, { machine: true });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /^ {2}the machine: FAILED at reading origin\/main \(git fetch failed \(/m);
  assert.deepEqual([git(p.wt, 'rev-parse', 'HEAD'), fs.existsSync(watchdogPlaces({ home: p.home, deployment: null }).dir)], [before, false]);
});

// protects: an update that runs a release its activation refused, or hides the controller's lines behind its own
test('#934 --machine whose candidate fails keeps the old commit and the open range, and says why; the next --machine activates it with no trial', async () => {
  const p = product();
  const g = github(p);
  assert.equal((await go(p, g, { ask: undefined })).code, 0);
  g.merge();
  const before = git(p.wt, 'rev-parse', 'HEAD');
  const DIES = 'FAILED  imports rational-trains/train/dispatch.mjs (exit 1)';
  const smoke = (root) => (root.endsWith(`${path.sep}candidate`) ? { status: 1, stdout: `${DIES}\n`, stderr: '' } : SMOKE_OK);
  const failed = await go(p, g, { machine: true, run: stub({ smoke }) });
  assert.equal(failed.code, 1, failed.text);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), before, 'the installed release stays');
  assert.ok(failed.out.includes(DIES), "the controller's lines");
  assert.ok(failed.out.includes(`  the machine: FAILED at the smoke (${DIES}); 0.1.0 (${before.slice(0, 8)}) stays installed`), failed.text);
  assert.ok(failed.out.includes(`  fix what the activation names, then: cd ${p.repo} && ${MACHINE_AGAIN}`), failed.text);
  assert.deepEqual([readActivation(p.home, null)?.failed?.step, readLedger(ledgerFile(p.home, null)).update, fs.existsSync(watchdogPlaces({ home: p.home, deployment: null }).dir)], ['smoke', { from: '0.1.0', to: '0.3.0' }, false]);
  assert.equal(fs.existsSync(trialDir(p)), false, 'the merged trial goes either way');

  const r = await go(p, g, { machine: true });
  assert.equal(r.code, 0, r.text);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.origin, 'rev-parse', 'main'));
  assert.match(r.text, /^ {2}the machine: 0\.3\.0 \([0-9a-f]{8}\) activated, from 0\.1\.0 \([0-9a-f]{8}\)$/m);
  assert.match(r.text, /^ {2}the health check: passed after v0\.3\.0$/m, '#948: the activation\'s verdict, in the summary');
  assert.deepEqual([readLedger(ledgerFile(p.home, null)).migrated, readLedger(ledgerFile(p.home, null)).update, readActivation(p.home, null)?.caller], ['0.3.0', undefined, 'update']);
  assert.equal(fs.existsSync(pendingFile(p)), false);
});

// protects: a slow updater's own ledger write taking the machine back under an activation that moved it on
test('#934 an updater that comes back while another activation runs, or after one moved past it, writes no ledger', async () => {
  for (const [state, code] of /** @type {const} */ ([['busy', 3], ['current', 0]])) {
    const p = product();
    const g = github(p);
    assert.equal((await go(p, g, { ask: undefined })).code, 0);
    g.merge();
    const ledger = ledgerFile(p.home, null);
    const later = { migrated: '0.4.0', update: { from: '0.4.0', to: '0.5.0' } };
    const activate = (o) => {
      writeLedger(ledger, (l) => Object.assign(l, later));
      const line = state === 'busy' ? 'activation: nothing activated, an activation runs: it holds activation.lock' : 'activation: current, 0.4.0 (c0ffee00)';
      return { code, state, caller: o.caller, version: state === 'busy' ? undefined : '0.4.0', did: [], left: [], lines: [line] };
    };
    const r = await go(p, g, { machine: true, activate });
    assert.equal(r.code, code, r.text);
    const { migrated, update: open } = readLedger(ledger);
    assert.deepEqual({ migrated, update: open }, later, state);
  }
});

test('#252 --yes whose merge is refused exits 1 with the PR left open and named', async () => {
  const p = product();
  const g = github(p);
  const gh = (args) => (args[0] === 'pr' && args[1] === 'merge' ? assert.fail('GraphQL: Pull request is not mergeable') : g.gh(args));
  const r = await go(p, { ...g, gh }, { yes: true });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /PR #7: not merged \(GraphQL: Pull request is not mergeable\)[\s\S]*merge PR #7: https:\/\/github\.com\/example-owner\/example-product\/pull\/7/);
});

test('#182 --machine with no trial and a dispatcher not on the release never installs the watchdog from a stale checkout', async () => {
  const p = product();
  const r = await go(p, github(p), { machine: true });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /^ {2}the machine: FAILED \(the dispatcher's worktree is on origin\/main's 0\.1\.0, not 0\.3\.0: 0\.3\.0 is not on main yet\)$/m);
  assert.equal(fs.existsSync(watchdogPlaces({ home: p.home, deployment: null }).dir), false);
});

const UNNAMED = watchdogPlaces({ home: '', deployment: null });
const plantUnnamed = (p) => {
  const planted = [...['watchdog.sh', 'watchdog.mjs', 'notify.sh'].map((f) => path.join(p.home, UNNAMED.dir, f)), ...UNNAMED.units.map((u) => path.join(p.home, UNNAMED.unitDir, u))];
  for (const f of planted) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `the first deployment's ${path.basename(f)}, from another release\n`);
  }
  return () => planted.map((f) => fs.readFileSync(f, 'utf8'));
};
const homeBytes = (p) => files(p.home).map((f) => (fs.statSync(path.join(p.home, f)).isFile() ? `${f}: ${fs.readFileSync(path.join(p.home, f), 'utf8')}` : f));
const systemctlLog = () => (fs.existsSync(SYSTEMCTL_LOG) ? fs.readFileSync(SYSTEMCTL_LOG, 'utf8') : '');

test('#394 a plain clone (no env file, no dispatcher worktree, or one of another repository) changes nothing outside it and its PR', async () => {
  const another = (p) => {
    const wt = path.join(p.base, 'another-repository');
    git(dir, 'clone', '-q', ORIGIN, wt);
    return wt;
  };
  for (const [o, worktree, why] of [
    [{ deployed: false }, (p) => p.wt, 'no rational-trains.env'],
    [{}, (p) => path.join(p.base, 'no-dispatcher'), 'no dispatcher worktree at '],
    [{}, another, 'is not a worktree of this repository'],
  ]) {
    const p = product(o);
    plantUnnamed(p);
    const env = { ...p.env, DISPATCH_WORKTREE: worktree(p) };
    const before = [homeBytes(p), git(p.wt, 'rev-parse', 'HEAD'), systemctlLog()];
    const r = await go(p, github(p), { yes: true, env });
    assert.equal(r.code, 0, r.text);
    assert.ok(r.out.some((l) => l.startsWith('the machine: skipped, this checkout is not a deployment here (') && l.includes(why)), r.text);
    assert.deepEqual([homeBytes(p), git(p.wt, 'rev-parse', 'HEAD'), systemctlLog()], before);
    assert.equal(git(p.origin, 'show', `main:${SYSTEM_FOLDER}/VERSION`), '0.3.0');
    assert.equal(fs.existsSync(trialDir(p)), false);
  }
});

test("#394 a named deployment's checkout installs its own watchdog and leaves the first deployment's byte for byte", async () => {
  const NAMED = 'example-deployment';
  const p = product();
  const unnamed = plantUnnamed(p);
  const before = unnamed();
  const r = await go(p, github(p), { yes: true, deployment: NAMED, env: { ...p.env, RT_DEPLOYMENT: NAMED } });
  assert.equal(r.code, 0, r.text);
  const w = watchdogPlaces({ home: p.home, deployment: NAMED });
  for (const f of ['watchdog.sh', 'watchdog.mjs', 'notify.sh']) assert.equal(fs.readFileSync(path.join(w.dir, f), 'utf8'), fs.readFileSync(path.join(p.wt, SYSTEM_FOLDER, 'train', f), 'utf8'), f);
  assert.deepEqual(unnamed(), before);
  if (process.platform === 'linux') assert.ok(systemctlLog().includes(`--user enable --now ${w.timer}`));
});

// protects: a deployment whose settings fail reading as "not a deployment here", its update left half done under exit 0
test('#394 a deployment whose dispatcher worktree cannot be resolved fails the machine step, never skips it', async () => {
  const p = product();
  const env = { ...p.env, RT_DEPLOYMENT: 'Not A Name' };
  delete env.DISPATCH_WORKTREE;
  const r = await go(p, github(p), { yes: true, env });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /the machine: FAILED \(the dispatcher's worktree: /);
  assert.ok(!r.text.includes('the machine: skipped'), r.text);
});

/** The system's own repository, its dispatcher's worktree on v0.1.0 and its origin's tags up to v0.3.0. */
const factory = () => {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, repo, home, wt] = ['origin.git', 'factory', 'home', 'dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', SYSTEM, origin);
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', `https://github.com/${SOURCE}.git`);
  git(repo, 'config', `url.${origin}.insteadOf`, `https://github.com/${SOURCE}.git`);
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), '# this machine runs the system\n');
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  fs.mkdirSync(home);
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'v0.1.0');
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { base, origin, repo, home, wt, env };
};

// protects: #949 the factory's one command, a check that leaves its checkout or machine changed
test("#949 at the system's own root --check prints installed, latest and the trial's lines, exits 0 and changes nothing", async () => {
  const p = factory();
  const g = github(p);
  const before = stateOf(p);
  const r = await go(p, g, { check: true });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes(`installed 0.1.0 (run by ${p.wt}); latest 0.3.0; target 0.3.0 (${SOURCE})`), r.text);
  for (const line of [new RegExp(`^the trial worktree: .+ \\(rational-trains/v0\\.3\\.0\\) at v0\\.3\\.0$`), /^the settings check: 0 newly ❌/, /^the machine step, dry: /, /^system smoke: ok/, /^ {2}the trial: passed, then discarded \(--check\): nothing was changed$/]) assert.ok(r.out.some((l) => line.test(l)), `${line}\n${r.text}`);
  assert.doesNotMatch(r.text, /copy refresh|the skills/, 'no copy is laid at the root');
  assert.deepEqual(stateOf(p), before);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.repo, 'rev-parse', 'v0.1.0^{commit}'));
  assert.equal(fs.existsSync(trialDir(p)), false);
  assert.ok(!g.calls.some((c) => c.startsWith('pr ')), g.calls.join('\n'));
});

// protects: #949 the factory's update opening a PR of its own, or activating main in place of the release asked for
test("#949 at the system's own root a plain run activates the release tag with no PR and no queue, then reads nothing to update", async () => {
  const p = factory();
  const g = github(p);
  const r = await go(p, g, { to: 'v0.2.0', queue: () => assert.fail('no queue at the root') });
  assert.equal(r.code, 0, r.text);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.repo, 'rev-parse', 'v0.2.0^{commit}'), 'the tag, not main');
  assert.match(r.text, /^ {2}the machine: 0\.2\.0 \([0-9a-f]{8}\) activated, from 0\.1\.0 \([0-9a-f]{8}\)$/m);
  assert.match(r.text, /^ {2}the health check: passed after v0\.2\.0$/m);
  assert.deepEqual([readLedger(ledgerFile(p.home, null)).migrated, readActivation(p.home, null)?.caller], ['0.2.0', 'update']);
  assert.ok(!g.calls.some((c) => c.startsWith('pr ')), g.calls.join('\n'));
  assert.equal(git(p.origin, 'branch', '--list'), '* main');
  const again = await go(p, g, { to: 'v0.2.0' });
  assert.equal(again.code, 0, again.text);
  assert.ok(again.out.includes('Nothing to update: this deployment is on 0.2.0 or later'), again.text);
});

// protects: #951 D3 and G8, a tick deploying the shared Gemini job, or a plain update that leaves it behind once a tick installed the release
test('#951 a tick activation deploys no job; the plain update.mjs after it checks health and syncs the job once, --check never', async () => {
  const p = factory();
  const g = github(p);
  const synced = [];
  const sync = (o) => (synced.push(o.worktree), { ok: true, line: 'current: the job runs v0.3.0', lines: [] });
  const deployed = [];
  const receiver = (o) => (deployed.push([o.worktree, o.repo, o.version]), { ok: true, line: 'v0.3.0 deployed over v0.1.0' });
  const stubs = path.join(p.base, 'stubs.log');
  process.env.RT_STUB_LOG = stubs;
  let tick;
  try {
    tick = activate({ caller: 'tick', run: stub(), env: p.env, home: p.home, deployment: null });
  } finally {
    delete process.env.RT_STUB_LOG;
  }
  assert.deepEqual([tick.code, tick.state], [0, 'activated'], tick.lines.join('\n'));
  assert.doesNotMatch(fs.existsSync(stubs) ? fs.readFileSync(stubs, 'utf8') : '', /^gcloud /m, 'the tick ran no gcloud');
  const checked = await go(p, g, { check: true, sync, receiver });
  assert.deepEqual([checked.code, synced, deployed], [0, [], []], checked.text);
  const plain = await go(p, g, { sync, receiver });
  assert.equal(plain.code, 0, plain.text);
  assert.deepEqual(synced, [p.wt]);
  assert.match(plain.text, /^ {2}the health check: passed after v0\.3\.0$/m);
  assert.match(plain.text, /^ {2}the shared Gemini job: current: the job runs v0\.3\.0$/m);
  assert.deepEqual(deployed, [[p.wt, SOURCE, '0.3.0']], '#956: the receiver once, after the health check, from the installed copy');
  assert.match(plain.text, /^ {2}the health check: [^\n]*\n(?: {2}[^\n]*\n)* {2}the telemetry receiver: v0\.3\.0 deployed over v0\.1\.0$/m);
  assert.ok(!g.calls.some((c) => c.startsWith('pr ')), g.calls.join('\n'));
});

// protects: #956 D4 a product's update deploying the factory's telemetry receiver; #1163 the job's Cloud Build under activation.lock
test("#956 a product's update syncs the job after its health check, activation.lock let go (#1163), and never deploys the receiver", async () => {
  const p = product();
  const g = github(p);
  const synced = [];
  const deployed = [];
  const r = await go(p, g, { yes: true, sync: (o) => (synced.push([o.worktree, probe(activationLock(p.home))]), { ok: true, line: 'current', lines: [] }), receiver: (o) => (deployed.push(o), { ok: true, line: 'deployed' }) });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /^ {2}the machine: 0\.3\.0 \([0-9a-f]{8}\) activated, from 0\.1\.0 /m, 'activated by this update, then synced');
  assert.deepEqual([synced, deployed], [[[p.wt, true]], []], r.text);
  assert.doesNotMatch(r.text, /telemetry receiver/);
});

const service = (region, args) => ({ metadata: { name: 'rt-telemetry', labels: { 'cloud.googleapis.com/location': region } }, spec: { template: { spec: { containers: [{ args }] } } } });

/** A stand-in spawn for receiverDeploy: its health before and after the deploy, the diff since that version's tag, the services gcloud lists, and the deploy recorded. */
const deployStub = ({ health = { version: '0.7.25', supported: [1] }, after = { version: '0.7.26', supported: [1, 2] }, diff = 1, services = [service('europe-west4', ['--front=worker'])], deploy = 0 } = {}) => {
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push([path.basename(cmd), ...args.map((a) => (a.startsWith('/') ? path.relative(systemRoot(), a) : a))]);
    const said = calls.some((c) => c[0] === 'bash') ? after : health;
    if (cmd === process.execPath) return said ? { status: 0, stdout: `${JSON.stringify(said)}\n`, stderr: '' } : { status: 1, stdout: '', stderr: "telemetry: the receiver's health did not answer (RT_TELEMETRY_URL)\n" };
    if (cmd === 'git') return { status: diff, stdout: '', stderr: diff > 1 ? 'fatal: bad revision' : '' };
    if (cmd === 'gcloud') return services ? { status: 0, stdout: JSON.stringify(services, null, 2), stderr: '' } : { status: 1, stdout: '', stderr: 'ERROR: (gcloud.run.services.list) PERMISSION_DENIED' };
    return { status: deploy, signal: null };
  };
  return { calls, spawn };
};

// protects: #956 D4 a receiver redeployed on every update, deployed from another repository, or an older one left serving once its inputs changed
test('#956 receiverDeploy: the factory alone; deployed only over an older version whose inputs changed, with the project and region', () => {
  const env = { ...process.env, RT_GCP_PROJECT: 'example-project', RT_GCP_REGION: 'europe-west1' };
  const at = { worktree: systemRoot(), env, repo: 'omicron-soft/rational-trains', version: '0.7.26' };
  const deployOf = (stub) => stub.calls.filter((c) => c[0] === 'bash');
  const older = deployStub();
  assert.deepEqual(receiverDeploy(at, older.spawn), { ok: true, line: 'v0.7.26 deployed over v0.7.25 (rt-telemetry in europe-west4 of example-project, behind the worker front)' });
  const health = [path.basename(process.execPath), 'quality/telemetry.mjs', '--health'];
  assert.deepEqual(older.calls, [health, ['git', '-C', '', 'diff', '--quiet', 'v0.7.25', 'HEAD', '--', ...receiverInputs(systemRoot())], ['gcloud', 'run', 'services', 'list', '--project', 'example-project', '--filter=metadata.name=rt-telemetry', '--format=json'], ['bash', 'quality/telemetry/deploy.sh', '--project', 'example-project', '--region', 'europe-west4', '--front', 'worker'], health]);
  const inputs = receiverInputs(systemRoot());
  for (const file of ['quality/telemetry', 'settings.defaults.conf', 'quality/telemetry.mjs', 'quality/journal.mjs', 'quality/bigquery.mjs', 'lib/config.mjs', 'lib/version.mjs']) assert.ok(inputs.includes(file), `${file}: an input of the receiver's image`);
  assert.ok(!inputs.some((f) => f.startsWith('quality/telemetry/')) && !inputs.includes('train/update.mjs'), inputs.join(' '));
  const other = deployStub();
  assert.equal(receiverDeploy({ ...at, repo: SOURCE }, other.spawn), null);
  assert.deepEqual(other.calls, [], 'another repository reads not even the health');
  for (const [stub, line] of [
    [deployStub({ health: { version: '0.7.26', supported: [1, 2] } }), 'on v0.7.26: left as it is'],
    [deployStub({ diff: 0 }), 'on v0.7.25, its inputs unchanged since: left as it is'],
  ]) {
    assert.deepEqual(receiverDeploy(at, stub.spawn), { ok: true, line });
    assert.deepEqual(deployOf(stub), [], line);
  }
  for (const [stub, line, o = at] of [
    [deployStub({ health: null }), "its health did not answer (telemetry: the receiver's health did not answer (RT_TELEMETRY_URL))"],
    [deployStub({ diff: 128 }), 'v0.7.25 not compared with v0.7.26 (fatal: bad revision)'],
    [deployStub(), 'on v0.7.25, and this machine names no Google Cloud project (RT_GCP_PROJECT=none) to deploy v0.7.26 to', { ...at, env: { ...env, RT_GCP_PROJECT: 'none' } }],
  ]) {
    assert.deepEqual(receiverDeploy(o, stub.spawn), { ok: false, line });
    assert.deepEqual(deployOf(stub), [], line);
  }
  assert.deepEqual(receiverDeploy(at, deployStub({ deploy: 1 }).spawn), { ok: false, line: 'quality/telemetry/deploy.sh exited 1; v0.7.25 still serves' });
});

// protects: #1051 the auto-deploy switching a worker-front receiver to mapping, deploying into the deployment's region beside the running one, or saying deployed while the address still serves the old one
test('#1051 receiverDeploy takes the region and the front from the running service, deploys over no other, and reads the health again', () => {
  const env = { ...process.env, RT_GCP_PROJECT: 'example-project', RT_GCP_REGION: 'europe-west1' };
  const at = { worktree: systemRoot(), env, repo: 'omicron-soft/rational-trains', version: '0.7.26' };
  const deployOf = (stub) => stub.calls.filter((c) => c[0] === 'bash').map((c) => c.slice(2));
  const plain = deployStub({ services: [service('europe-west1', [])] });
  assert.deepEqual(receiverDeploy(at, plain.spawn), { ok: true, line: 'v0.7.26 deployed over v0.7.25 (rt-telemetry in europe-west1 of example-project, behind the mapping front)' });
  assert.deepEqual(deployOf(plain), [['--project', 'example-project', '--region', 'europe-west1', '--front', 'mapping']]);
  const split = deployStub({ services: [service('europe-west4', ['--front', 'worker'])] });
  receiverDeploy(at, split.spawn);
  assert.deepEqual(deployOf(split), [['--project', 'example-project', '--region', 'europe-west4', '--front', 'worker']]);
  for (const [stub, line] of [
    [deployStub({ services: [] }), 'on v0.7.25, and rt-telemetry runs in no region of example-project, not one: deploy it by hand where its address points (quality/telemetry/deploy.sh --project --region --front)'],
    [deployStub({ services: [service('europe-west1', []), service('europe-west4', ['--front=worker'])] }), 'on v0.7.25, and rt-telemetry runs in 2 regions of example-project, not one: deploy it by hand where its address points (quality/telemetry/deploy.sh --project --region --front)'],
    [deployStub({ services: null }), 'on v0.7.25, and rt-telemetry was not read in example-project (ERROR: (gcloud.run.services.list) PERMISSION_DENIED)'],
    [deployStub({ services: [service('europe-west1', ['--front=cdn'])] }), `on v0.7.25, and rt-telemetry's region or front was not read in example-project ("europe-west1", "cdn")`],
  ]) {
    assert.deepEqual(receiverDeploy(at, stub.spawn), { ok: false, line });
    assert.deepEqual(deployOf(stub), [], line);
  }
  assert.deepEqual(receiverDeploy(at, deployStub({ after: { version: '0.7.25', supported: [1] } }).spawn), { ok: false, line: 'v0.7.26 deployed to rt-telemetry in europe-west4 of example-project, behind the worker front, but its address answers v0.7.25' });
  assert.deepEqual(receiverDeploy(at, deployStub({ after: null }).spawn), { ok: false, line: "v0.7.26 deployed to rt-telemetry in europe-west4 of example-project, behind the worker front, but its address answers no health (telemetry: the receiver's health did not answer (RT_TELEMETRY_URL))" });
});

const FOREIGN = 'someone-else/another-repo';
const withForeignRepo = async (fn) => {
  const before = process.env.GH_REPO;
  process.env.GH_REPO = FOREIGN;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.GH_REPO;
    else process.env.GH_REPO = before;
  }
};

test("#500 under a foreign GH_REPO every gh call of the update names the product's repository", () =>
  withForeignRepo(async () => {
    const p = product();
    const g = github(p);
    const seen = [];
    const r = await go(p, { ...g, gh: (args) => (seen.push(args), g.gh(args)) }, { yes: true, env: { ...p.env, GH_REPO: FOREIGN } });
    assert.equal(r.code, 0, r.text);
    const pr = seen.filter((a) => a[0] === 'pr');
    assert.deepEqual(pr.map((a) => a[1]), ['create', 'merge', 'view']);
    for (const a of pr) assert.deepEqual(a.flatMap((x, i) => (['-R', '--repo'].includes(x) ? [a[i + 1]] : [])), [PRODUCT], a.join(' '));
    assert.ok(seen.filter((a) => a[0] === 'api').every((a) => a.some((x) => x.startsWith(`repos/${SOURCE}/`))), seen.join('\n'));
    assert.ok(!seen.flat().some((x) => x.includes(FOREIGN)), seen.join('\n'));
  }));

test("#500 a refused pr create reports gh's own reason, scrubbed, never the command with the PR's body", async () => {
  const p = product();
  const g = github(p);
  const token = `ghp_${'a'.repeat(36)}`;
  const gh = (args) => {
    if (args[0] !== 'pr' || args[1] !== 'create') return g.gh(args);
    throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}`), { stderr: `pull request create failed: GraphQL: Head sha can't be blank (createPullRequest)\n  for ${token}\n` });
  };
  const r = await go(p, { ...g, gh }, { yes: true });
  assert.equal(r.code, 1, r.text);
  assert.ok(r.out.includes("gh pr create failed: pull request create failed: GraphQL: Head sha can't be blank (createPullRequest) for [redacted]"), r.text);
  assert.ok(!r.text.includes('Command failed') && !r.text.includes(token), r.text);
  assert.equal(git(p.origin, 'branch', '--list'), '* main');
});

test('#500 an origin that names no GitHub repository refuses before the trial, exit 2, nothing changed', async () => {
  const p = product();
  git(p.repo, 'remote', 'set-url', 'origin', p.origin);
  const g = github(p);
  const before = stateOf(p);
  const r = await go(p, g, { yes: true });
  assert.equal(r.code, 2, r.text);
  assert.ok(r.out.includes(`  refused: ${NO_REPO}; nothing was changed`), r.text);
  assert.deepEqual(stateOf(p), before);
  assert.equal(fs.existsSync(trialDir(p)), false);
  assert.ok(!g.calls.some((c) => c.startsWith('pr ')), g.calls.join('\n'));
});
