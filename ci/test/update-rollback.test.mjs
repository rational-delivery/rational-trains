import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stateDir, tickLock } from '../../lib/files.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { PENDING_NAMES, PRODUCT_FILE } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { bridgedDown, bridgeRefusal, contextOf, keepRolledBack, ledgerFile, LEVELS_BRIDGE, MIGRATIONS, migrateText, NAME_BRIDGE, namesIn, readLedger, restoreOwned, RUNNER_BRIDGE, valueBridges, writeLedger } from '../../lib/update-migrations.mjs';
import { activate, readActivation } from '../../train/activate.mjs';
import { PAUSED } from '../../train/dispatch-pause.mjs';
import { compareVersions } from '../../ci/copy-refresh.mjs';
import { copyUpdateCheck } from '../../train/copy-update.mjs';
import { factoryRules, sameSettings } from '../../train/setup/claude-settings.mjs';
import { catalog, CLAUDE_SETTINGS, MARKETPLACE_FILE, pluginEntries, ruledIn, skillsIn, VERSIONS_ITEM, withoutPlugin, writeClaudeSettings } from '../../lib/plugin-settings.mjs';
import { ROLLBACK_FLOOR, whereItStands } from '../../train/update-changes.mjs';
import { migrateMachine } from '../../train/update-migrate.mjs';
import { LOCAL_SETTINGS, runCommand, settingsStep, trialFolder } from '../../train/update-trial.mjs';
import { MACHINE_AGAIN, update } from '../../train/update.mjs';
import { copySystem } from './fixtures/product.mjs';
import { branchPr, OWN_PR } from './fixtures/gh-answers.mjs';

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const SOURCE = 'example-owner/example-system';
const PRODUCT_URL = 'https://github.com/example-owner/example-product.git';
const [N, N1, N2, N3] = ['0.9.0', '0.9.1', '0.9.2', '0.9.3'];
const [OLD, NEW, GONE] = ['RT_CODEX_PLAN_USD', 'RT_CODEX_PLAN_DOLLARS', 'POSTHOG_HOST'];
const ENV_TEXT = `# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\n${OLD}=100   # renamed by ${N1}\n${GONE}=https://eu.posthog.com\n`;
const MIGRATED = `# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\n${NEW}=100   # renamed by ${N1}\n`;
const DISPATCH_TEXT = "# the machine's own\n";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-rollback-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
for (const tool of ['systemctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const edit = (file, change) => fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
git(SYSTEM, 'init', '-q', '-b', 'main');
const entries = [];
const release = (version, change = () => {}) => {
  change();
  edit(path.join(SYSTEM, 'lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(entries)});`));
  fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-11-12\n\n- **Release ${version}** (#953).\n`);
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', version);
  git(SYSTEM, 'tag', '-a', `v${version}`, '-m', version);
};
// Its plugin holds the skills' texts, whose teammates' steps these tests hold; one of pointers has none (#2867).
release(N, () => edit(path.join(SYSTEM, MARKETPLACE_FILE), (t) => JSON.stringify(JSON.parse(t), (key, value) => (key === 'skills' ? undefined : value))));
release(N1, () => {
  entries.push({ version: N1, settings: { renamed: [[OLD, NEW]], removed: [GONE] }, machine: [] });
  edit(path.join(SYSTEM, 'lib/settings.mjs'), (t) => t.replace(`variable: '${OLD}',`, `variable: '${NEW}', was: '${OLD}',`).split('\n').filter((l) => !l.includes(`variable: '${GONE}'`)).join('\n'));
});
release(N2);
release(N3);
const commitOf = (version) => git(SYSTEM, 'rev-parse', `v${version}^{commit}`);

const CAT = catalog();
const FAKE_CLAUDE = path.join(dir, 'claude.mjs');
fs.writeFileSync(
  FAKE_CLAUDE,
  `import fs from 'node:fs';
import path from 'node:path';
const plugins = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude'), 'plugins');
const [known, installed] = ['known_marketplaces.json', 'installed.json'].map((f) => path.join(plugins, f));
const args = process.argv.slice(2);
const said = args.slice(0, 3).join(' ');
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
if (!fs.existsSync(installed)) {
  console.error('no claude in this test: ' + args.join(' '));
  process.exit(1);
}
if (said === 'plugin list --json') console.log(JSON.stringify([{ id: ${JSON.stringify(CAT.key)}, scope: 'user', enabled: true, ...JSON.parse(fs.readFileSync(installed, 'utf8')) }]));
else if (said === 'plugin marketplace remove') write(known, {});
else if (said === 'plugin marketplace add') write(known, { ${JSON.stringify(CAT.marketplace)}: { source: { source: 'github', repo: args[3].split('@')[0], ref: args[3].split('@')[1] } } });
else if (args[0] === 'plugin' && args[1] === 'install') write(installed, { version: JSON.parse(fs.readFileSync(known, 'utf8'))[${JSON.stringify(CAT.marketplace)}].source.ref.slice(1) });
else process.exit(1);
`,
);
fs.writeFileSync(path.join(BIN, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${FAKE_CLAUDE}' "$@"\n`, { mode: 0o755 });
const REGISTERED = { extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: SOURCE } } }, enabledPlugins: { [CAT.key]: true } };
const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(BLANK, seed, { recursive: true });
/** #2599: the owner's choice of the mode, already made, so an update leaves nothing. */
const DECIDED = 'RT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_TEST_ONE=none\n';
fs.appendFileSync(path.join(seed, 'rational-trains.product.conf'), DECIDED);
git(seed, 'init', '-q', '-b', 'main');
const first = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', seed, '--to', `v${N}`, '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(first.status, 0, first.stderr);
fs.mkdirSync(path.join(seed, '.claude'));
fs.writeFileSync(path.join(seed, CLAUDE_SETTINGS), `${JSON.stringify({ ...REGISTERED, extraKnownMarketplaces: { [CAT.marketplace]: { source: { ...REGISTERED.extraKnownMarketplaces[CAT.marketplace].source, ref: `v${N}` } } } }, null, 2)}\n`);
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', `the copy at ${N}, the plugin pinned`);
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

let cases = 0;
const product = ({ seed = ORIGIN, envText = ENV_TEXT } = {}) => {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, repo, home, wt] = ['origin.git', 'product', 'home', 'dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', seed, origin);
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), envText);
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  fs.mkdirSync(path.join(home, '.config', 'rt-train'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'rt-train', 'dispatch.env'), DISPATCH_TEXT);
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  return { base, origin, repo, home, wt, env: envOf(home, repo, wt), files: { env: path.join(repo, 'rational-trains.env'), dispatch: path.join(home, '.config', 'rt-train', 'dispatch.env'), ledger: ledgerFile(home, null) } };
};
const envOf = (home, checkout, wt) => {
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: checkout, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT', 'RT_CLAUDE_ACCOUNTS', 'CLAUDE_CONFIG_DIR']) delete env[k];
  return env;
};

const github = (p, system = SYSTEM) => {
  const g = { merged: false, head: null, title: null };
  g.gh = (args) => {
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return git(system, 'tag', '-l', 'v*').split('\n').map((t) => `refs/tags/${t}`).join('\n');
    const at = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (at) return git(system, 'show', `${at}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') {
      [g.head, g.title] = ['--head', '--title'].map((f) => args[args.indexOf(f) + 1]);
      return 'https://github.com/example-owner/example-product/pull/7\n';
    }
    if (args[0] === 'pr' && args[1] === 'merge') {
      const tmp = path.join(p.base, `merge-${Date.now()}`);
      git(dir, 'clone', '-q', p.origin, tmp);
      git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${g.head}`);
      git(tmp, 'push', '-q', 'origin', 'main');
      g.merged = true;
      return '';
    }
    if (args[0] === 'pr' && args.includes(OWN_PR)) return branchPr(g);
    if (args[0] === 'pr' && args[1] === 'view') return g.merged ? 'MERGED\n' : 'OPEN\n';
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  return g;
};

/** Each checkout's own loader stands in for its deployment check; the plugin's refresh is only recorded, unless `refreshes` is null. */
const SMOKE_OK = { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
const machineRun = (refreshes, smoke = () => SMOKE_OK) => (cmd, args, options = {}) => {
  const tool = String(args[0] ?? '');
  if (tool.endsWith('train/deployment.mjs')) {
    const root = String(args.at(-1));
    const r = runCommand(process.execPath, [path.join(root, fs.existsSync(path.join(root, SYSTEM_FOLDER)) ? SYSTEM_FOLDER : '', 'lib/settings.mjs'), '--show'], options);
    return { status: r.status === 0 ? 0 : 1, stdout: `  ${r.status === 0 ? '✅ the settings load' : `❌ the settings load: ${r.stderr.trim().split('\n')[0]}`}\n`, stderr: '' };
  }
  if (tool.endsWith('ci/system-smoke.mjs')) return smoke(String(args.at(-1)));
  if (tool.endsWith('train/update-health.mjs')) return { status: 0, stdout: `${JSON.stringify({ verdict: 'health_passed', line: 'health: passed', paused: null })}\n`, stderr: '' };
  if (refreshes && tool.endsWith('lib/plugin-refresh.mjs') && args.includes('--refresh')) return (refreshes.push(args), { status: 0, stdout: "the plugin's refresh to its pin: followed\n", stderr: '' });
  return runCommand(cmd, args, options);
};

const go = async (p, g, { smoke, real = false, ...over } = {}) => {
  const out = [];
  const refreshes = [];
  const code = await update({ root: p.repo, gh: g.gh, run: machineRun(real ? null : refreshes, smoke), env: p.env, home: p.home, deployment: null, from: SYSTEM, sync: () => null, log: (l) => out.push(l), ...over });
  return { code, text: out.join('\n'), out, refreshes };
};
const leftOf = (r) => r.text.split('What is left for you:\n').at(-1).split('\n');
const pinOn = (tree) => JSON.parse(read(path.join(tree, CLAUDE_SETTINGS))).extraKnownMarketplaces[CAT.marketplace].source.ref;
const stateOf = (p) => [git(p.repo, 'rev-parse', 'HEAD'), git(p.repo, 'status', '--porcelain'), git(p.repo, 'branch', '-a'), git(p.repo, 'worktree', 'list'), git(p.origin, 'rev-parse', 'main'), git(p.origin, 'branch', '--list'), git(p.wt, 'rev-parse', 'HEAD'), read(p.files.env), read(p.files.dispatch), read(p.files.ledger)];

/** N → `to` by the update, then the checkout follows main, as the session hook moves it. */
const updated = async (to = N1) => {
  const p = product();
  const r = await go(p, github(p), { yes: true, to: `v${to}` });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([read(p.files.env), readLedger(p.files.ledger).migrated, readLedger(p.files.ledger).history.length], [MIGRATED, to, 1], r.text);
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  return p;
};

// protects: a rollback that leaves the newer release's renames in the machine's files, its pin, its ledger or a step for a person
test('#953 N → N+1, then update.mjs --to vN: the settings files as before the update, the pin at vN, migrated at N, nothing left', async () => {
  const p = await updated();
  const g = github(p);
  const r = await go(p, g, { yes: true, to: `v${N}` });
  assert.equal(r.code, 0, r.text);
  assert.equal(g.title, `Rational Trains ${N1} → ${N} (rollback)`);
  assert.ok(r.out.includes(`== Rational Trains update: ${N1} → ${N} (rollback)`), r.text);
  assert.deepEqual([read(p.files.env), read(p.files.dispatch)], [ENV_TEXT, DISPATCH_TEXT], 'byte for byte, as before the update');
  assert.deepEqual([pinOn(p.wt), git(p.origin, 'show', `main:${SYSTEM_FOLDER}/VERSION`), read(path.join(p.wt, SYSTEM_FOLDER, 'VERSION'))], [`v${N}`, N, `${N}\n`]);
  const l = readLedger(p.files.ledger);
  assert.deepEqual([l.migrated, l.update, l.history, Object.keys(l.applied).filter((k) => k.startsWith(N1))], [N, undefined, [], []]);
  assert.deepEqual(leftOf(r), ['  nothing'], r.text);
  assert.ok(r.out.includes(`  the settings newer than ${N}: 1 record(s) restored`), r.text);
  assert.ok(r.out.includes('  the shared Gemini job: left as it is, a rollback keeps the newer job (expand, then contract)'), r.text);
  assert.deepEqual(r.refreshes.map((a) => [a[0], a.slice(1, 3)]), [[path.join(systemRoot(), 'lib/plugin-refresh.mjs'), ['--refresh', '--rollback']]], "the updater's own refresh moves the plugin down");
  assert.equal(JSON.parse(read(path.join(stateDir(p.home, null), PENDING_NAMES))).version, N1, `${N}'s loader keeps taking a key ${N1} added`);
  assert.equal(readActivation(p.home, null)?.rolledBack, undefined, "a product's main is the rollback: nothing to hold");
});

// protects: [1780-d69d99] a rollback that loses the edited lines' place once the ledger keeps their neighbours by name, or a ledger that keeps a secret
test('[1780-d69d99] N → N+1 beside a secret and a commented-out one, then --to vN: the ledger holds neither, and the lines come back in place', async () => {
  const stand = ['stand-in-supabase-token-1780', 'stand-in-retired-token-1780', 'stand-in-posthog-key-1780'];
  const envText = `# this machine runs this deployment\n# SUPABASE_ACCESS_TOKEN=${stand[1]}\n${OLD}=100   # renamed by ${N1}\nSUPABASE_ACCESS_TOKEN=${stand[0]}\n${GONE}=https://eu.posthog.com\nPOSTHOG_PERSONAL_API_KEY=${stand[2]}\n`;
  const p = product({ envText });
  const up = await go(p, github(p), { yes: true, to: `v${N1}` });
  assert.equal(up.code, 0, up.text);
  assert.equal(read(p.files.env), envText.replace(`${OLD}=`, `${NEW}=`).replace(`${GONE}=https://eu.posthog.com\n`, ''));
  const ledger = String(read(p.files.ledger));
  assert.deepEqual([stand.filter((v) => ledger.includes(v)), readLedger(p.files.ledger).history.map((r) => [r.above, r.below])], [[], [[contextOf(`# SUPABASE_ACCESS_TOKEN=${stand[1]}`), 'SUPABASE_ACCESS_TOKEN=…'], ['SUPABASE_ACCESS_TOKEN=…', 'POSTHOG_PERSONAL_API_KEY=…']]]);
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  const down = await go(p, github(p), { yes: true, to: `v${N}` });
  assert.equal(down.code, 0, down.text);
  assert.equal(read(p.files.env), envText, 'the renamed line and the removed one between two secrets, byte for byte, in place');
  assert.ok(down.out.includes(`  the settings newer than ${N}: 2 record(s) restored`), down.text);
  assert.deepEqual([readLedger(p.files.ledger).history, stand.filter((v) => down.text.includes(v) || up.text.includes(v))], [[], []]);
});

// protects: #1041 a rollback that leaves the plugin on the newer release, or a renamed key that leaves a person a line after a passing update
test('#1041 N → N+1 renaming a key, then --to vN, through the real plugin refresh: the plugin follows both ways, nothing left either way', async () => {
  const p = product();
  const plugins = path.join(p.home, '.claude', 'plugins');
  fs.mkdirSync(plugins, { recursive: true });
  fs.writeFileSync(path.join(plugins, 'known_marketplaces.json'), JSON.stringify({ [CAT.marketplace]: { source: { source: 'github', repo: SOURCE, ref: `v${N}` } } }));
  fs.writeFileSync(path.join(plugins, 'installed.json'), JSON.stringify({ version: N }));
  const plugin = () => JSON.parse(String(read(path.join(plugins, 'installed.json')))).version;
  const up = await go(p, github(p), { yes: true, to: `v${N1}`, real: true });
  assert.equal(up.code, 0, up.text);
  assert.deepEqual([read(p.files.env), plugin(), leftOf(up)], [MIGRATED, N1, ['  nothing']], up.text);
  assert.ok(!up.text.includes('is not known'), up.text);
  assert.equal(fs.existsSync(path.join(stateDir(p.home, null), PENDING_NAMES)), false, `${N1}'s names are its own once the update ends`);
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  const down = await go(p, github(p), { yes: true, to: `v${N}`, real: true });
  assert.equal(down.code, 0, down.text);
  assert.deepEqual([read(p.files.env), plugin(), leftOf(down)], [ENV_TEXT, N, ['  nothing']], down.text);
  assert.match(down.text, new RegExp(`followed v${N1.replace(/\./g, '\\.')} → v${N.replace(/\./g, '\\.')}, 1 installation`));
});

// protects: a rollback whose activation fails leaving the newer release running on the older release's settings, its records or its names gone, or its retry handed to the older copy
test('#953 a rollback whose candidate fails puts the restored files and the ledger back, the newer release kept; --machine then finishes it', async () => {
  const p = await updated();
  const g = github(p);
  const installed = git(p.wt, 'rev-parse', 'HEAD');
  const DIES = 'FAILED  imports rational-trains/train/dispatch.mjs (exit 1)';
  const failed = await go(p, g, { yes: true, to: `v${N}`, smoke: (root) => (root.endsWith(`${path.sep}candidate`) ? { status: 1, stdout: `${DIES}\n`, stderr: '' } : SMOKE_OK) });
  assert.equal(failed.code, 1, failed.text);
  assert.ok(failed.out.includes(`  the machine: FAILED at the smoke (${DIES}); ${N1} (${installed.slice(0, 8)}) stays installed`), failed.text);
  const l = readLedger(p.files.ledger);
  assert.deepEqual([git(p.wt, 'rev-parse', 'HEAD'), read(p.files.env), l.migrated, l.update, l.history.length], [installed, MIGRATED, N1, { from: N1, to: N }, 1]);
  const pending = path.join(stateDir(p.home, null), PENDING_NAMES);
  assert.equal(JSON.parse(read(pending) ?? '{}').version, N1, `#1045 C23: ${N1}'s names stay for the retry`);
  assert.ok(leftOf(failed)[0].startsWith(`  do not pull main yet: retry this machine's rollback from this checkout as it is, whose ${N1} updater carries the rollback's steps; once it has passed: git -C `), failed.text);
  assert.ok(!failed.text.includes('pull main into your checkout'), failed.text);
  const r = await go(p, g, { machine: true });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([read(p.files.env), readLedger(p.files.ledger).migrated, read(path.join(p.wt, SYSTEM_FOLDER, 'VERSION'))], [ENV_TEXT, N, `${N}\n`]);
  assert.equal(JSON.parse(read(pending) ?? '{}').version, N1, `${N}'s loader keeps taking a key ${N1} added`);
});

// protects: #1045 L13 L14 a revert merged by hand whose machine step goes to the older copy's updater, or reads FAILED on every run
test('#1045 a revert merged by hand: --to vN names the rollback here before the pull, and a bare --machine rolls the machine back and passes, twice', async () => {
  const p = await updated();
  const g = github(p);
  const tmp = path.join(p.base, 'revert');
  git(dir, 'clone', '-q', p.origin, tmp);
  git(tmp, 'revert', '-m', '1', '--no-edit', 'HEAD');
  git(tmp, 'push', '-q', 'origin', 'main');
  const asked = await go(p, g, { yes: true, to: `v${N}` });
  assert.equal(asked.code, 0, asked.text);
  assert.deepEqual(leftOf(asked), [`  this machine's rollback first, from this checkout as it is, whose ${N1} updater carries the rollback's steps: cd ${p.repo} && ${MACHINE_AGAIN}`, `  then pull main here: this checkout's copy reads ${N1}`], asked.text);
  for (const run of ['the rollback', 'its re-run']) {
    const r = await go(p, g, { machine: true });
    assert.equal(r.code, 0, `${run}: ${r.text}`);
    assert.ok(r.out.includes(`== Rational Trains update: ${N1} → ${N} (rollback)`), r.text);
    assert.deepEqual([read(p.files.env), readLedger(p.files.ledger).migrated, read(path.join(p.wt, SYSTEM_FOLDER, 'VERSION'))], [ENV_TEXT, N, `${N}\n`], run);
  }
});

// protects: #1045 C16 a teammate told nothing of the plugin's refresh because this machine's own session hook follows the pin
test("#1045 C16 an update that moves the pin names the teammates' refresh when this machine's hook follows it, and leaves this person nothing", async () => {
  const p = product();
  const r = await go(p, github(p), { yes: true, to: `v${N1}` });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes(`  the plugin: each person's session hook follows the pin v${N1} by itself, at the session start that moves their checkout to origin/main; a teammate whose hook does not move it, or who pulls main by hand: node ${SYSTEM_FOLDER}/lib/plugin-refresh.mjs --refresh, then a restart of their session`), r.text);
  assert.deepEqual(leftOf(r), ['  nothing'], r.text);
});

// protects: a rollback two releases back, or below the bridge, that changes anything before it is refused
test('#953 a target two releases back, or below the bridge, is refused with exit 2 and nothing changed', async () => {
  const p = await updated(N2);
  const g = github(p);
  const before = stateOf(p);
  for (const [to, why] of [[N, `v${N} is not the release before ${N2}: a rollback goes back one release, the one before ${N2}, v${N1}`], ['0.7.20', 'v0.7.20 has no artifact to lay']]) {
    const r = await go(p, g, { yes: true, to: `v${to}` });
    assert.equal(r.code, 2, r.text);
    assert.ok(r.text.startsWith(`update: ${why}`) && r.text.endsWith('nothing was changed'), r.text);
  }
  assert.deepEqual(stateOf(p), before);
  assert.equal(fs.existsSync(path.join(p.base, trialFolder(p.repo))), false);
  assert.equal(g.head, null, 'no PR');
  const at = (from, to) => () => whereItStands({ root: SYSTEM, gh: g.gh, to, source: SOURCE, home: p.home, deployment: null, env: { DISPATCH_WORKTREE: makeSystemAt(from) } });
  assert.throws(at('0.7.24', '0.7.23'), new RegExp(`v0\\.7\\.23 is older than the bridge, v${ROLLBACK_FLOOR.replace(/\./g, '\\.')}`));
  assert.deepEqual([at(N2, N1)().down, at(N2, N2)().current], [true, true]);
});

const makeSystemAt = (version) => {
  const root = fs.mkdtempSync(path.join(dir, 'installed-'));
  fs.mkdirSync(path.join(root, 'lib'));
  fs.writeFileSync(path.join(root, 'lib/system-root.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(root, 'VERSION'), `${version}\n`);
  return root;
};

const factory =(source, installed, main, migrated) => {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, repo, home, wt] = ['origin.git', 'factory', 'home', 'dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', source, origin);
  git(origin, 'update-ref', 'refs/heads/main', main);
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', `https://github.com/${SOURCE}.git`);
  git(repo, 'config', `url.${origin}.insteadOf`, `https://github.com/${SOURCE}.git`);
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), '# this machine runs the system\n');
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  fs.mkdirSync(home);
  git(repo, 'worktree', 'add', '-q', '--detach', wt, installed);
  writeLedger(ledgerFile(home, null), (l) => Object.assign(l, { migrated }));
  return { base, origin, repo, home, wt, env: envOf(home, repo, wt) };
};

// protects: D2, the factory's rollback undone by its next tick, a retry that drops its target, a second rollback or a tag below the bar that lowers the hold, or a tick that rolls back by itself
test('#953 D2 the factory rolls back to the tag and holds it through ticks until a later release, a second rollback too; a tick never rolls back', async () => {
  const p = factory(SYSTEM, `v${N2}`, commitOf(N2), N2);
  const { origin, home, wt } = p;
  const tick = () => activate({ caller: 'tick', run: machineRun([]), env: p.env, home, deployment: null });
  const re = (v) => v.replace(/\./g, '\\.');
  const stands = () => [git(wt, 'rev-parse', 'HEAD'), readActivation(home, null)?.rolledBack, readLedger(ledgerFile(home, null)).migrated];

  git(origin, 'update-ref', 'refs/heads/main', commitOf(N1));
  const down = tick();
  assert.deepEqual([down.code, down.state, git(wt, 'rev-parse', 'HEAD')], [0, 'none', commitOf(N2)], down.lines.join('\n'));
  assert.match(down.lines.at(-1), new RegExp(`^activation: nothing activated, origin/main's ${re(N1)} \\([0-9a-f]{8}\\) is below the installed ${re(N2)} .*: a rollback is a person's, node train/update\\.mjs --to v${re(N1)} \\(#953\\)$`));
  git(origin, 'update-ref', 'refs/heads/main', commitOf(N2));

  const busy = async (/** @type {string} */ version) => {
    const ticking = tryHold(tickLock(stateDir(home, null)));
    try {
      const b = await go(p, github(p), { to: `v${version}` });
      assert.equal(b.code, 3, b.text);
      return leftOf(b);
    } finally {
      fs.closeSync(Number(ticking));
    }
  };
  assert.ok((await busy(N1)).includes(`  once nothing runs: cd ${p.repo} && node train/update.mjs --machine --to v${N1}`));
  const r = await go(p, github(p), { machine: true, to: `v${N1}` });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`^ {2}the machine: ${re(N1)} \\([0-9a-f]{8}\\) activated, from ${re(N2)} `, 'm'));
  assert.ok(r.out.includes(`  the hold: v${N1} stays activated until a release later than v${N2}; a tick keeps it, an update to v${N2} or later ends it`), r.text);
  assert.deepEqual(stands(), [commitOf(N1), N2, N1]);
  const again = await go(p, github(p), { to: `v${N}` });
  assert.equal(again.code, 0, again.text);
  assert.deepEqual(stands(), [commitOf(N), N2, N], "a second rollback keeps the first one's bar");

  const held = tick();
  assert.deepEqual([held.code, held.state, git(wt, 'rev-parse', 'HEAD')], [0, 'none', commitOf(N)], held.lines.join('\n'));
  assert.match(held.lines.at(-1), new RegExp(`is held, rolled back from v${re(N2)}, until a release later than v${re(N2)} \\(#953\\)$`));
  const below = await go(p, github(p), { to: `v${N1}` });
  assert.equal(below.code, 0, below.text);
  assert.deepEqual([...stands(), tick().state], [commitOf(N1), N2, N1, 'none'], '#1045 S1: a tag below the bar keeps it');
  assert.ok((await busy(N2)).includes(`  once nothing runs: cd ${p.repo} && node train/update.mjs --machine`), "a forward retry pins no target a tick may pass");
  git(origin, 'update-ref', 'refs/heads/main', commitOf(N3));
  const later = tick();
  assert.deepEqual([later.code, later.state, git(wt, 'rev-parse', 'HEAD'), readActivation(home, null)?.rolledBack], [0, 'activated', commitOf(N3), undefined], later.lines.join('\n'));
});

// protects: #1045 C18 the factory rolled back to a release whose own next tick moves it forward again, with no pause of its owner's
test("#1045 C18 the factory's rollback to a release whose controller keeps no hold is refused until its owner pauses the dispatcher", async () => {
  const held = path.join(dir, 'system-0.7');
  fs.cpSync(SYSTEM, held, { recursive: true, filter: (f) => path.basename(f) !== '.git' });
  git(held, 'init', '-q', '-b', 'main');
  for (const v of ['0.7.25', '0.7.26']) {
    fs.writeFileSync(path.join(held, 'VERSION'), `${v}\n`);
    git(held, 'add', '-A');
    git(held, 'commit', '-qm', v);
    git(held, 'tag', '-a', `v${v}`, '-m', v);
  }
  const p = factory(held, 'v0.7.26', git(held, 'rev-parse', 'v0.7.26^{commit}'), '0.7.26');
  const [paused, pending] = [PAUSED, PENDING_NAMES].map((f) => path.join(stateDir(p.home, null), f));
  const before = () => [git(p.wt, 'rev-parse', 'HEAD'), readActivation(p.home, null), fs.existsSync(pending)];
  const was = before();
  /** @type {any[]} */
  const seen = [];
  const activate = (/** @type {any} */ o) => (seen.push([o.tag, read(pending) && JSON.parse(String(read(pending))).version]), { code: 0, state: 'activated', caller: o.caller, version: '0.7.25', from: { version: '0.7.26' }, did: [], left: [], lines: ['activation: 0.7.25 activated, from 0.7.26'] });
  for (const pause of [null, { owner: 'health', token: 't', at: '2026-11-12T10:00:00Z', reason: 'health: failed' }]) {
    if (pause) fs.writeFileSync(paused, `${JSON.stringify(pause)}\n`);
    const r = await go(p, github(p, held), { to: 'v0.7.25', from: held, activate });
    assert.equal(r.code, 2, r.text);
    assert.ok(r.out.includes("  refused: v0.7.25's controller keeps no rollback hold (from v0.7.26 on), so its next tick would move this machine forward again to origin/main; nothing was changed"), r.text);
    assert.deepEqual(leftOf(r).slice(0, 2), [`  to roll back and stay there, the owner pauses the dispatcher first: cd ${p.repo} && train/dispatch.sh --pause "rolled back to v0.7.25"`, `  then: cd ${p.repo} && node train/update.mjs --machine --to v0.7.25`], r.text);
    assert.deepEqual(before(), was);
  }
  fs.writeFileSync(paused, `${JSON.stringify({ at: '2026-11-12T10:00:00Z', reason: 'rolled back to v0.7.25' })}\n`);
  const r = await go(p, github(p, held), { machine: true, to: 'v0.7.25', from: held, activate });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(seen, [['v0.7.25', '0.7.26']], "the tag activated, the installed release's names recorded first");
  assert.ok(leftOf(r).includes(`  the dispatcher stays paused, the hold v0.7.25's controller lacks; its owner resumes it: cd ${p.repo} && train/dispatch.sh --resume, once origin/main carries a release later than v0.7.26`), r.text);
});

// protects: G11, a rollback of one release that undoes the earlier releases an update crossed, or keeps the newest one applied
test('#953 G11 N → N+3 in one update, then back to N+2: only N+3 is restored and unapplied, N+1 and N+2 keep their records and keys', () => {
  const home = path.join(dir, 'g11', 'home');
  const file = path.join(dir, 'g11', 'product', 'rational-trains.env');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const was = 'RT_A=1\nRT_B=2\nRT_C=3\n';
  fs.writeFileSync(file, was);
  const list = ['A', 'B', 'C'].map((k, i) => ({ version: `0.9.${i + 1}`, settings: { renamed: [[`RT_${k}`, `RT_${k}${k}`]], removed: [] }, machine: [] }));
  const env = { HOME: home, RT_PRODUCT_ROOT: path.dirname(file), PATH: String(process.env.PATH) };
  const ledger = ledgerFile(home, null);
  const run = () => ({ status: 0, stdout: 'done\n', stderr: '' });
  assert.equal(migrateMachine({ from: N, to: '0.9.3', env, run, list: /** @type {any} */ (list) }).ok, true);
  assert.equal(read(file), 'RT_AA=1\nRT_BB=2\nRT_CC=3\n');
  const r = restoreOwned({ ledger, update: null, above: N2 });
  assert.deepEqual([r.restored, r.left], [[`${file}, line 3: RT_C, RT_CC (0.9.3) restored`], []]);
  keepRolledBack(ledger, N2);
  const l = readLedger(ledger);
  assert.deepEqual([read(file), l.migrated, l.history.map((x) => x.entry), Object.keys(l.applied).sort()], ['RT_AA=1\nRT_BB=2\nRT_C=3\n', N2, ['0.9.1', '0.9.2'], ['0.9.1 settings', '0.9.2 settings']]);
  assert.deepEqual(restoreOwned({ ledger, update: null, above: N2 }).lines, [`nothing recorded by any update newer than ${N2} in ${ledger}; it records ${N}-0.9.3`]);
  assert.equal(migrateMachine({ from: N2, to: '0.9.3', env, run, list: /** @type {any} */ (list) }).ok, true);
  assert.equal(read(file), 'RT_AA=1\nRT_BB=2\nRT_CC=3\n', 'the next update applies N+3 again');
});

/** #1415: 0.7.34, whose loader reads RT_SYSTEM_NAME at the local level alone, and the bridge, which moves it into the product file. */
const WAS = '0.7.34';
const NAMES = copySystem(path.join(dir, 'names'), { tests: false });
git(NAMES, 'init', '-q', '-b', 'main');
for (const [version, levels, list] of [[WAS, 'LOCAL', []], [NAME_BRIDGE, 'LOCAL_PROJECT', [{ version: NAME_BRIDGE, settings: { renamed: [], removed: [], moved: ['RT_SYSTEM_NAME'] }, machine: [] }]]]) {
  edit(path.join(NAMES, 'lib/settings.mjs'), (t) => t.replace(/(variable: 'RT_SYSTEM_NAME', levels: )\w+/, `$1${levels}`));
  edit(path.join(NAMES, 'lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(list)});`));
  fs.writeFileSync(path.join(NAMES, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(NAMES, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-11-21\n\n- **Release ${version}** (#1415).\n`);
  git(NAMES, 'add', '-A');
  git(NAMES, 'commit', '-qm', version);
  git(NAMES, 'tag', '-a', `v${version}`, '-m', version);
}
/** A bare origin whose main holds the copy at `version`, its product file `conf` more. @param {string} version @param {string} conf @param {string} [system] */
const seedAt = (version, conf, system = NAMES) => {
  const at = fs.mkdtempSync(path.join(dir, `names-seed-${version}-`));
  fs.cpSync(BLANK, at, { recursive: true });
  fs.appendFileSync(path.join(at, 'rational-trains.product.conf'), `${DECIDED}${conf}`);
  git(at, 'init', '-q', '-b', 'main');
  const laid = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', at, '--to', `v${version}`, '--source', SOURCE, '--from', system], { encoding: 'utf8' });
  assert.equal(laid.status, 0, laid.stderr);
  git(at, 'add', '-A');
  git(at, 'commit', '-qm', `the copy at ${version}`);
  git(dir, 'init', '-q', '--bare', '-b', 'main', `${at}.git`);
  git(at, 'push', '-q', `${at}.git`, 'main');
  return `${at}.git`;
};
const NAME_ENV = '# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_SYSTEM_NAME="Shop trains"   # ours\nRT_GCP_PROJECT=none\n';
const named = (p, to) => go(p, github(p, NAMES), { yes: true, to: `v${to}`, from: NAMES });
const productName = (p) => git(p.origin, 'show', 'main:rational-trains.product.conf').split('\n').filter((l) => l.startsWith('RT_SYSTEM_NAME='));
/** The name the dispatcher's worktree goes by, read by its own copy's loader. @param {ReturnType<typeof product>} p */
const goesBy = (p) => runCommand(process.execPath, [path.join(p.wt, SYSTEM_FOLDER, 'lib/settings.mjs'), 'RT_SYSTEM_NAME'], { env: { HOME: p.home, RT_PRODUCT_ROOT: p.wt, RT_SYSTEM_NAME: '' } }).stdout.trim();

// protects: #1415 G1 an update that loses the local name, or a rollback whose older loader refuses the product file's line or loses the name
test(`#1415 ${WAS} → ${NAME_BRIDGE} → ${WAS} → ${NAME_BRIDGE} on ${WAS}'s own loader: the local name moves into the product file, comes back for the rollback and moves again`, async () => {
  const p = product({ seed: seedAt(WAS, ''), envText: NAME_ENV });
  const moved = `# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_GCP_PROJECT=none\n`;
  for (const [to, conf, env] of [[NAME_BRIDGE, ["RT_SYSTEM_NAME='Shop trains'"], moved], [WAS, [], NAME_ENV], [NAME_BRIDGE, ["RT_SYSTEM_NAME='Shop trains'"], moved]]) {
    const r = await named(p, to);
    assert.equal(r.code, 0, r.text);
    assert.deepEqual([productName(p), read(p.files.env), goesBy(p), leftOf(r)], [conf, env, 'Shop trains', ['  nothing']], `to ${to}: ${r.text}`);
    git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  }
});

// protects: #1415 G1 a rollback of a fresh install, whose name only the product file held, that loses it or keeps a line the older loader refuses
test(`#1415 a fresh ${NAME_BRIDGE} install rolled back to ${WAS}: the product file's line goes in the PR, its name comes into rational-trains.env before the checks`, async () => {
  const p = product({ seed: seedAt(NAME_BRIDGE, 'RT_SYSTEM_NAME=Fresh trains\n'), envText: '# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_GCP_PROJECT=none\n' });
  const r = await named(p, WAS);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([productName(p), read(p.files.env), goesBy(p)], [[], "# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_GCP_PROJECT=none\nRT_SYSTEM_NAME='Fresh trains'\n", 'Fresh trains'], r.text);
  assert.ok(r.out.some((l) => l.startsWith(`the rollback's bridge (${NAME_BRIDGE}): RT_SYSTEM_NAME out of rational-trains.product.conf`)), r.text);
  assert.ok(r.out.includes(`  the rollback's bridge (${NAME_BRIDGE}): RT_SYSTEM_NAME=Fresh trains into ${p.files.env}, where the release's loader reads it`), r.text);
});

// protects: #1501 a rollback while the bridge's update is still open, which kept the product file's line the older loader refuses
test(`#1501 a ${NAME_BRIDGE} install rolled back to ${WAS} while the ${WAS} → ${NAME_BRIDGE} update is still open: the line still goes, the name still comes`, async () => {
  const p = product({ seed: seedAt(NAME_BRIDGE, 'RT_SYSTEM_NAME=Fresh trains\n'), envText: '# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_GCP_PROJECT=none\n' });
  writeLedger(ledgerFile(p.home, null), (l) => Object.assign(l, { update: { from: WAS, to: NAME_BRIDGE } }));
  const r = await named(p, WAS);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([productName(p), goesBy(p)], [[], 'Fresh trains'], r.text);
  assert.ok(r.out.some((l) => l.startsWith(`the rollback's bridge (${NAME_BRIDGE}): RT_SYSTEM_NAME out of rational-trains.product.conf`)), r.text);
});

/** #2158: the release before LEVELS_BRIDGE, whose loader reads these team keys at the local and system levels alone. */
const BEFORE = '0.8.3';
const OPENED = [['RT_TODO_LIST', 'LOCAL', 'git origin rt/todo TODO.md'], ['DISPATCH_CONDUCTOR_MODEL', 'LOCAL_SYSTEM', 'claude-team-1'], ['GATE_RESERVE_PCT', 'LOCAL_SYSTEM', '15']];
const LEVELS = copySystem(path.join(dir, 'levels'), { tests: false });
const LEVELS_TEXT = String(read(path.join(LEVELS, 'lib/settings.mjs')));
git(LEVELS, 'init', '-q', '-b', 'main');
for (const [version, list] of [[BEFORE, []], [LEVELS_BRIDGE, [{ version: LEVELS_BRIDGE, settings: { renamed: [], removed: [], opened: OPENED.map(([n]) => n) }, machine: [] }]]]) {
  const before = OPENED.reduce((t, [name, levels]) => t.replace(new RegExp(`(variable: '${name}', scope: 'team', levels: )\\w+`), `$1${levels}`), LEVELS_TEXT);
  fs.writeFileSync(path.join(LEVELS, 'lib/settings.mjs'), version === BEFORE ? before : LEVELS_TEXT);
  edit(path.join(LEVELS, 'lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(list)});`));
  fs.writeFileSync(path.join(LEVELS, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(LEVELS, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-12-10\n\n- **Release ${version}** (#2158).\n`);
  git(LEVELS, 'add', '-A');
  git(LEVELS, 'commit', '-qm', version);
  git(LEVELS, 'tag', '-a', `v${version}`, '-m', version);
}
const TEAM_CONF = OPENED.map(([name, , value]) => `${name}='${value}'\n`).join('');
const OWN_MODEL = '# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_GCP_PROJECT=none\nDISPATCH_CONDUCTOR_MODEL=claude-mine-1\n';
/** Each opened key as the dispatcher worktree's own copy reads it. @param {ReturnType<typeof product>} p */
const teamRead = (p) => OPENED.map(([name]) => runCommand(process.execPath, [path.join(p.wt, SYSTEM_FOLDER, 'lib/settings.mjs'), name], { env: { HOME: p.home, RT_PRODUCT_ROOT: p.wt } }).stdout.trim());
const teamConf = (p) => git(p.origin, 'show', 'main:rational-trains.product.conf').split('\n').filter((l) => OPENED.some(([name]) => l.startsWith(`${name}=`)));

// protects: [2158-c9d0fc] a rollback whose older loader refuses the team's keys the product file now sets, or that loses their values or this machine's override, or an update back that moves them
test(`[2158-c9d0fc] ${LEVELS_BRIDGE} rolled back to ${BEFORE} and updated again: the team's lines leave the product file in the PR, their values come into rational-trains.env past this machine's override, and the update back moves none`, async () => {
  const p = product({ seed: seedAt(LEVELS_BRIDGE, TEAM_CONF, LEVELS), envText: OWN_MODEL });
  assert.deepEqual(teamRead(p), ['git origin rt/todo TODO.md', 'claude-mine-1', '15'], 'the team keys from the product file, the model from this machine');
  const down = await go(p, github(p, LEVELS), { yes: true, to: `v${BEFORE}`, from: LEVELS });
  assert.equal(down.code, 0, down.text);
  const kept = `${OWN_MODEL}GATE_RESERVE_PCT=15\nRT_TODO_LIST='git origin rt/todo TODO.md'\n`;
  assert.deepEqual([teamConf(p), read(p.files.env), teamRead(p), leftOf(down)], [[], kept, ['git origin rt/todo TODO.md', 'claude-mine-1', '15'], ['  nothing']], down.text);
  assert.ok(down.out.includes(`the rollback's bridge (${LEVELS_BRIDGE}): RT_TODO_LIST, DISPATCH_CONDUCTOR_MODEL, GATE_RESERVE_PCT out of rational-trains.product.conf, whose lines the release's loader refuses; the PR carries that`), down.text);
  assert.ok(down.out.includes(`  the rollback's bridge (${LEVELS_BRIDGE}): GATE_RESERVE_PCT=15, RT_TODO_LIST=git origin rt/todo TODO.md into ${p.files.env}, where the release's loader reads them`), down.text);
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  const up = await go(p, github(p, LEVELS), { yes: true, to: `v${LEVELS_BRIDGE}`, from: LEVELS });
  assert.equal(up.code, 0, up.text);
  assert.deepEqual([teamConf(p), read(p.files.env), teamRead(p), leftOf(up)], [[], kept, ['git origin rt/todo TODO.md', 'claude-mine-1', '15'], ['  nothing']], up.text);
});

// protects: [2158-c9d0fc] a rollback that reads a local override its file unset again (C1 of #2325) as set, and loses the team's value
test('[2158-c9d0fc] the bridge keeps the team value where a local file set the key and unset it again, and leaves an override that stands', () => {
  const values = { GATE_RESERVE_PCT: '35' };
  assert.equal(namesIn('GATE_RESERVE_PCT=50\nGATE_RESERVE_PCT=\n', 'rational-trains.env', [], values)?.text, 'GATE_RESERVE_PCT=50\nGATE_RESERVE_PCT=\nGATE_RESERVE_PCT=35\n');
  assert.equal(namesIn('', 'rational-trains.env', [{ file: 'dispatch.env', text: 'GATE_RESERVE_PCT=\nGATE_RESERVE_PCT=50\n' }], values), null, 'the last line stands, an override');
});

// protects: a rollback's trial or candidate refused on its own skew, the plugin still on the release it leaves
test('#953 a rollback reads the plugin ahead of its copy as its own skew; an update still blocks on it', () => {
  const after = new Map([[VERSIONS_ITEM, `the plugin is ${N1} and this product's copy ${N}: update the copy`]]);
  assert.deepEqual([settingsStep(new Map(), after, { down: true }).ok, settingsStep(new Map(), after).ok], [true, false]);
  assert.match(settingsStep(new Map(), after, { down: true }).lines[0], /the plugin ahead of the new copy until the rollback merges$/);
});

/** The older release's settings rule, as its queue reads the PR: the plugin's entries its whole change (0.8.3's pluginChangeAlone). @param {(cmd: string, args: string[]) => string} sh */
function olderQueue(sh) {
  const base = sh('git', ['merge-base', 'HEAD', 'origin/main']).trim();
  if (!sh('git', ['diff', '--name-only', `${base}..HEAD`]).split('\n').includes(CLAUDE_SETTINGS)) return;
  const [now, was] = ['HEAD', base].map((rev) => JSON.parse(sh('git', ['show', `${rev}:${CLAUDE_SETTINGS}`])));
  const skills = [...new Set([...ruledIn(now, CAT), ...ruledIn(was, CAT)])];
  if (!sameSettings(withoutPlugin(now, skills, CAT), withoutPlugin(was, skills, CAT))) throw new Error(`this PR changes 1 file(s) outside the copy: ${CLAUDE_SETTINGS}`);
}

// protects: a rollback under none whose PR the older release's queue refuses for the rules its update added, or that leaves them on main
test("#2156 under none N → N+1 adds the factory's rules through the queue; --to vN takes them out first in a PR of their own, then the rollback's carries the pin alone: the settings as before the update", async () => {
  const at = fs.mkdtempSync(path.join(dir, 'none-seed-'));
  git(dir, 'clone', '-q', ORIGIN, at);
  fs.appendFileSync(path.join(at, 'rational-trains.product.conf'), 'RT_COPY_UPDATE_RELEASE=none\n');
  writeClaudeSettings(at, { skillOverrides: pluginEntries(SOURCE, skillsIn(SYSTEM), CAT, N).skillOverrides, ...JSON.parse(String(read(path.join(at, CLAUDE_SETTINGS)))) });
  git(at, 'commit', '-qam', 'under none');
  git(dir, 'init', '-q', '--bare', '-b', 'main', `${at}.git`);
  git(at, 'push', '-q', `${at}.git`, 'main');
  const p = product({ seed: `${at}.git` });
  const settings = () => git(p.origin, 'show', `main:${CLAUDE_SETTINGS}`);
  const before = settings();
  /** @type {string[]} */
  const seen = [];
  const queue = (/** @type {ReturnType<typeof github>} */ g) => async (/** @type {{ worktree: string, pr: string }} */ o) => {
    const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: o.worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    sh('git', ['fetch', '-q', 'origin', 'main']);
    const copyAt = (/** @type {string} */ rev) => sh('git', ['show', `${rev}:${SYSTEM_FOLDER}/VERSION`]).trim();
    try {
      if (compareVersions(copyAt('HEAD'), copyAt('origin/main')) < 0) seen.push((olderQueue(sh), 'the older queue'));
      else seen.push(copyUpdateCheck({ sh, target: 'main', head: 'HEAD', release: { version: null }, none: true, copy: () => `${SYSTEM_FOLDER}/` })?.allowOut ? 'the rules out' : 'a copy update');
    } catch (error) {
      seen.push(`refused: ${String(/** @type {Error} */ (error).message).slice(0, 200)}`);
      return { status: 1 };
    }
    g.gh(['pr', 'merge', o.pr]);
    return { status: 0 };
  };
  const machine = machineRun([]);
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (String(args[0]).endsWith('train/update-release.mjs') && args.includes('--lower') ? { status: 0, stdout: `${JSON.stringify({ files: [], lines: ['nothing to lower'] })}\n`, stderr: '' } : machine(cmd, args, o));
  const gUp = github(p);
  const up = await go(p, gUp, { yes: true, to: `v${N1}`, run, queue: queue(gUp), tests: () => ({ status: 0 }) });
  assert.equal(up.code, 0, `${up.text}\n${seen.join('\n')}`);
  assert.deepEqual(JSON.parse(settings()).permissions.allow, factoryRules(), 'the update adds them, and its queue takes them as the copy\'s');
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  const gDown = github(p);
  const down = await go(p, gDown, { yes: true, to: `v${N}`, run, queue: queue(gDown), tests: () => ({ status: 0 }) });
  assert.equal(down.code, 0, `${down.text}\n${seen.join('\n')}`);
  assert.deepEqual(seen, ['a copy update', 'the rules out', 'the older queue']);
  assert.equal(gDown.title, `Rational Trains ${N1} → ${N} (rollback)`);
  assert.equal(settings(), before, "byte for byte as before the update: the rehearsal's settings parity");
  assert.equal(git(p.origin, 'show', `main:${SYSTEM_FOLDER}/VERSION`), N);
  assert.deepEqual(leftOf(down), ['  nothing'], down.text);
  assert.ok(down.out.some((l) => /^ {2}PR #7: the factory's \d+ allow rule\(s\) the update to 0\.9\.1 added taken out, released through the queue ahead of the rollback$/.test(l)), down.text);
});

/** #2168: 0.8.5, whose loader takes RT_LOCAL_RUNNER host or image alone, and 0.8.6, which brings image,host and its bridge. */
const UNBRIDGED = '0.8.5';
const RUNNERS = copySystem(path.join(dir, 'runners'), { tests: false });
const RUNNERS_TEXT = String(read(path.join(RUNNERS, 'lib/settings.mjs')));
git(RUNNERS, 'init', '-q', '-b', 'main');
for (const [version, list] of [[UNBRIDGED, []], [RUNNER_BRIDGE, MIGRATIONS.filter((m) => m.version === RUNNER_BRIDGE)]]) {
  fs.writeFileSync(path.join(RUNNERS, 'lib/settings.mjs'), version === UNBRIDGED ? RUNNERS_TEXT.replace("['host', 'image', 'image,host']", "['host', 'image']") : RUNNERS_TEXT);
  edit(path.join(RUNNERS, 'lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(list)});`));
  fs.writeFileSync(path.join(RUNNERS, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(RUNNERS, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-12-14\n\n- **Release ${version}** (#2168).\n`);
  git(RUNNERS, 'add', '-A');
  git(RUNNERS, 'commit', '-qm', version);
  git(RUNNERS, 'tag', '-a', `v${version}`, '-m', version);
}
const FALLBACK_ENV = '# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_GCP_PROJECT=none\nRT_LOCAL_RUNNER=image,host   # mine\n';
const BRIDGED_LINE = 'RT_LOCAL_RUNNER=image  # rollback bridge: image,host until the update back';

// protects: [2168-08dcaa] a bridge that misses a rollback below 0.8.6, writes where a loader never reads, or restores a line the operator changed
test('[2168-08dcaa] the value bridge: a rollback below 0.8.6, to 0.8.3 too, marks each image,host line of a machine file image, never the product file or the project part; the update back restores the marked lines alone', () => {
  assert.deepEqual(valueBridges(RUNNER_BRIDGE, UNBRIDGED), [{ version: RUNNER_BRIDGE, name: 'RT_LOCAL_RUNNER', value: 'image,host', older: 'image' }]);
  assert.deepEqual([valueBridges(RUNNER_BRIDGE, '0.8.3').length, valueBridges(UNBRIDGED, RUNNER_BRIDGE).length, valueBridges(UNBRIDGED, '0.8.4').length], [1, 0, 0], 'below it from it alone, never forward');
  const bridges = valueBridges(RUNNER_BRIDGE, '0.8.3');
  const text = 'export RT_LOCAL_RUNNER="image,host" # mine\nRT_X=1\n# RT_LOCAL_RUNNER=image,host\n# project\nRT_LOCAL_RUNNER=image,host\n';
  const down = bridgedDown(text, 'rational-trains.env', bridges);
  assert.equal(down?.text, `export ${BRIDGED_LINE}\nRT_X=1\n# RT_LOCAL_RUNNER=image,host\n# project\nRT_LOCAL_RUNNER=image,host\n`);
  assert.equal(bridgedDown('RT_LOCAL_RUNNER=image,host\n', PRODUCT_FILE, bridges), null, 'a bridged name is a machine\'s');
  assert.equal(bridgedDown('RT_LOCAL_RUNNER=host\n', 'dispatch.env', bridges), null, 'another value stays');
  const entry = /** @type {import('../../lib/update-migrations.mjs').Migration} */ (MIGRATIONS.find((m) => m.version === RUNNER_BRIDGE));
  const up = migrateText(`${BRIDGED_LINE}\nRT_LOCAL_RUNNER=image\nRT_LOCAL_RUNNER=image  # rollback bridge: image,host until the update back, said I\n`, 'dispatch.env', entry.settings);
  assert.deepEqual([up.text, up.changed], ["RT_LOCAL_RUNNER=image,host\nRT_LOCAL_RUNNER=image\nRT_LOCAL_RUNNER=image  # rollback bridge: image,host until the update back, said I\n", ['RT_LOCAL_RUNNER → image,host: a rollback\'s bridge wrote image here']]);
  assert.equal(migrateText(BRIDGED_LINE, PRODUCT_FILE, entry.settings).text, BRIDGED_LINE);
  assert.equal(bridgeRefusal({ RT_LOCAL_RUNNER: 'image' }, bridges, '0.8.3'), null);
});
/** RT_LOCAL_RUNNER as a copy's own loader reads it in `root`, `local` its folder of the machine's files. @param {ReturnType<typeof product>} p @param {string} root @param {string | null} [local] */
const runnerIn = (p, root, local = null) => {
  const r = runCommand(process.execPath, [path.join(root, SYSTEM_FOLDER, 'lib/settings.mjs'), 'RT_LOCAL_RUNNER'], { env: { HOME: p.home, RT_PRODUCT_ROOT: root, RT_LOCAL_RUNNER: '', ...(local ? { [LOCAL_SETTINGS]: local } : {}) } });
  return r.status === 0 ? r.stdout.trim() : `refused: ${r.stderr.trim().split('\n')[0]}`;
};
/** The product's queue on its PR: the trial's copy reads the settings as update.mjs hands them, then merges. @param {ReturnType<typeof product>} p @param {ReturnType<typeof github>} g @param {string[]} seen */
const runnersQueue = (p, g, seen) => async (/** @type {{ worktree: string, pr: string, local?: string | null }} */ o) => {
  seen.push(`${read(path.join(o.worktree, SYSTEM_FOLDER, 'VERSION'))?.trim()}: ${runnerIn(p, o.worktree, o.local)}`);
  g.gh(['pr', 'merge', o.pr]);
  return { status: 0 };
};
const runnersGo = async (/** @type {ReturnType<typeof product>} */ p, /** @type {string} */ to, /** @type {string[]} */ seen, over = {}) => {
  const g = github(p, RUNNERS);
  return go(p, g, { yes: true, to: `v${to}`, from: RUNNERS, queue: runnersQueue(p, g, seen), tests: () => ({ status: 0 }), ...over });
};

// protects: [2168-08dcaa] a rollback whose older loader refuses image,host on every tool, or an update back that loses it or overrides the operator's own change
test(`[2168-08dcaa] ${RUNNER_BRIDGE} rolled back to ${UNBRIDGED} and updated again: image,host reads image in the trial, the queue and the machine's file that holds it, marked, and comes back where the operator left the line`, async () => {
  const PLAIN_ENV = FALLBACK_ENV.replace('RT_LOCAL_RUNNER=image,host   # mine\n', '');
  for (const home of ['env', 'dispatch']) {
    const p = product({ seed: seedAt(RUNNER_BRIDGE, 'RT_COPY_UPDATE_RELEASE=none\n', RUNNERS), envText: home === 'env' ? FALLBACK_ENV : PLAIN_ENV });
    if (home === 'dispatch') fs.appendFileSync(p.files.dispatch, 'RT_LOCAL_RUNNER=image,host\n');
    const file = p.files[home];
    const was = String(read(file));
    assert.equal(runnerIn(p, p.wt), 'image,host', home);
    const seen = [];
    const down = await runnersGo(p, UNBRIDGED, seen);
    assert.equal(down.code, 0, down.text);
    assert.deepEqual(seen, [`${UNBRIDGED}: image`], `the rollback's queue, on the older loader, reads image (${home})`);
    const bridged = was.replace(/^RT_LOCAL_RUNNER=image,host.*$/m, BRIDGED_LINE);
    assert.equal(read(file), bridged, down.text);
    assert.equal(runnerIn(p, p.wt), 'image', `the dispatcher's ${UNBRIDGED} copy reads its settings (${home})`);
    const said = down.out.filter((l) => l.includes(`the rollback's bridge (${RUNNER_BRIDGE}): `));
    assert.ok(said.some((l) => l.includes('read by the trial')) && said.some((l) => l.includes(`${file}: RT_LOCAL_RUNNER=image in place of image,host`)), `the trial's copy and the activation's live file, each said: ${down.text}`);
    assert.ok(!git(p.origin, 'ls-tree', '-r', '--name-only', 'main').split('\n').includes('rational-trains.env'), "the PR carries no machine's file");
    assert.deepEqual(leftOf(down), ['  nothing'], down.text);

    git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
    const mine = home === 'dispatch' ? bridged.replace(BRIDGED_LINE, 'RT_LOCAL_RUNNER=host') : bridged;
    fs.writeFileSync(file, mine);
    const up = await runnersGo(p, RUNNER_BRIDGE, seen);
    assert.equal(up.code, 0, up.text);
    assert.equal(read(file), home === 'dispatch' ? mine : bridged.replace(BRIDGED_LINE, 'RT_LOCAL_RUNNER=image,host'), `the marked line back, an operator's own change kept (${home}): ${up.text}`);
    assert.equal(runnerIn(p, p.wt), home === 'dispatch' ? 'host' : 'image,host', home);
    assert.deepEqual(leftOf(up), ['  nothing'], up.text);
  }
});

// protects: [2168-08dcaa] a rollback that changes the machine and then stops on an environment its older loader refuses
test(`[2168-08dcaa] RT_LOCAL_RUNNER=image,host in the environment stops the rollback to ${UNBRIDGED} before anything changes, naming the repair`, async () => {
  const p = product({ seed: seedAt(RUNNER_BRIDGE, '', RUNNERS), envText: FALLBACK_ENV });
  const before = stateOf(p);
  const r = await runnersGo(p, UNBRIDGED, [], { env: { ...p.env, RT_LOCAL_RUNNER: 'image,host' } });
  assert.equal(r.code, 2, r.text);
  assert.ok(r.out.includes(`RT_LOCAL_RUNNER=image,host is set in the environment, and v${UNBRIDGED}'s loader refuses it: unset it, or set RT_LOCAL_RUNNER=image, which v${UNBRIDGED} reads, then run the rollback again; nothing was changed`), r.text);
  assert.deepEqual(stateOf(p), before, 'the files, the ledger, main and the worktrees as they were');
});
