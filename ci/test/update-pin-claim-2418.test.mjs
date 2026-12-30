import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { compareVersions, refresh } from '../copy-refresh.mjs';
import { refreshPlan } from '../../lib/plugin-refresh.mjs';
import { copyText } from '../../train/ops/core/components.mjs';
import { catalog, CLAUDE_SETTINGS, LOCAL_SETTINGS, MARKETPLACE_FILE } from '../../lib/plugin-settings.mjs';
import { POINTER_READERS_SINCE } from '../../lib/plugin-version.mjs';
import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';
import { outsideScopes, servesTeammates } from '../../train/update-plugin.mjs';
import { runCommand, trialPlace } from '../../train/update-trial.mjs';
import { update } from '../../train/update.mjs';
import { pluginOfPointers } from './fixtures/plugin-of-pointers.mjs';
import { copySystem } from './fixtures/product.mjs';

// Match test-executor-closeout-2472: this sandbox needs synchronous stdout
// writes for the test runner to receive individual TAP cases.
process.stdout._write = (chunk, encoding, callback) => { fs.writeSync(1, chunk); callback(); };
process.stdout._writev = (chunks, callback) => { for (const { chunk } of chunks) fs.writeSync(1, chunk); callback(); };

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'update-pin-2418-')));
const SOURCE = 'example-owner/example-system';
const PRODUCT = 'https://github.com/example-owner/example-product.git';
const [FROM, TARGET] = ['0.8.4', '0.8.5'];
const CAT = catalog();
const PERMISSIONS = { permissions: { allow: ['Read'] } };
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// Match the existing hook-skew regression fixture: feed Git's ignore query
// through a file descriptor on runtimes whose spawnSync stdin pipe stays open.
// Git still evaluates the real ignore rules; no result is substituted.
const originalSpawn = childProcess.spawnSync;
childProcess.spawnSync = (command, args, options) => {
  if (command !== 'git' || !args.includes('check-ignore') || options?.input == null) return originalSpawn(command, args, options);
  const file = path.join(scratch, 'ignore-input');
  fs.writeFileSync(file, options.input);
  const fd = fs.openSync(file, 'r');
  try {
    return originalSpawn(command, args, { ...options, input: undefined, stdio: [fd, 'pipe', 'pipe'] });
  } finally {
    fs.closeSync(fd);
  }
};
syncBuiltinESMExports();
const preload = path.join(scratch, 'git-stdin.mjs');
write(preload, `import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
process.stdout._write = ${process.stdout._write.toString()};
process.stdout._writev = ${process.stdout._writev.toString()};
const scratch = ${JSON.stringify(scratch)};
const originalSpawn = childProcess.spawnSync;
childProcess.spawnSync = ${childProcess.spawnSync.toString()};
syncBuiltinESMExports();
`);
const originalNodeOptions = process.env.NODE_OPTIONS;
process.env.NODE_OPTIONS = `${originalNodeOptions ?? ''} --import=${preload}`.trim();
after(() => {
  childProcess.spawnSync = originalSpawn;
  syncBuiltinESMExports();
  if (originalNodeOptions === undefined) delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = originalNodeOptions;
  fs.rmSync(scratch, { recursive: true, force: true });
});

let source;
function releases() {
  if (source) return source;
  source = copySystem(path.join(scratch, 'source'), { tests: false, skip: (rel) => ['.aws', '.agents', '.codex'].includes(rel.split('/')[0]) });
  git(source, 'init', '-q', '-b', 'main');
  for (const version of [FROM, TARGET, '0.8.14', '0.9.0']) {
    write(path.join(source, 'VERSION'), `${version}\n`);
    write(path.join(source, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-12-13\n\n- Regression fixture release.\n`);
    git(source, 'add', '.');
    git(source, 'commit', '-qm', version);
    git(source, 'tag', `v${version}`);
  }
  return source;
}

let cases = 0;
async function exercise({ settings = PERMISSIONS, scope = null, from = FROM, to = TARGET, follows = 'yes' } = {}) {
  const base = path.join(scratch, `case-${++cases}`);
  const root = path.join(base, 'product');
  const home = path.join(base, 'home');
  const origin = path.join(base, 'origin.git');
  const account = path.join(home, '.claude');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(account, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  write(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n');
  write(path.join(root, '.gitignore'), 'rational-trains.env\n.claude/settings.local.json\n');
  if (settings !== null) write(path.join(root, CLAUDE_SETTINGS), settings);
  refresh({ root, tag: `v${from}`, source: SOURCE, from: releases(), log: () => {} });
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'installed deployment');
  git(root, 'clone', '-q', '--bare', root, origin);
  git(root, 'remote', 'add', 'origin', PRODUCT);
  git(root, 'config', `url.${origin}.insteadOf`, PRODUCT);
  git(root, 'fetch', '-q', 'origin');
  const dispatcher = path.join(base, 'dispatcher');
  git(root, 'worktree', 'add', '-q', '--detach', dispatcher, 'origin/main');
  write(path.join(root, 'rational-trains.env'), `RT_PRIMARY_FOLLOWS_MAIN=${follows}\n`);

  const installs = scope ? [{ id: CAT.key, scope, enabled: true, version: '0.8.3', ...(scope === 'local' ? { projectPath: root } : {}) }] : [];
  const enabled = { enabledPlugins: { [CAT.key]: true } };
  write(path.join(account, 'settings.json'), scope === 'user' ? enabled : {});
  if (scope === 'local') write(path.join(root, LOCAL_SETTINGS), enabled);
  write(path.join(account, 'plugins', 'known_marketplaces.json'), { [CAT.marketplace]: { source: { source: 'github', repo: SOURCE, ref: 'v0.8.3' } } });
  write(path.join(account, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [CAT.key]: installs.map(({ id, ...entry }) => entry) } });
  const bin = path.join(base, 'bin');
  write(path.join(bin, 'claude'), `#!${process.execPath}\nif (process.argv.slice(2).join(' ') !== 'plugin list --json') process.exit(9);\nconsole.log(${JSON.stringify(JSON.stringify(installs))});\n`);
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  const env = {
    ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    RT_CLAUDE_ACCOUNTS: 'main=~/.claude', RT_PRIMARY_FOLLOWS_MAIN: follows,
    DISPATCH_CHECKOUT: root, DISPATCH_WORKTREE: dispatcher,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  for (const key of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT', 'RT_LOCAL_SETTINGS_DIR', 'CLAUDE_CONFIG_DIR']) delete env[key];
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  // The actual settings migration and Git/refresh run. Machine installation,
  // deployment health and smoke are unrelated seams; no account is contacted.
  const run = (command, args, options) => {
    if (args[0]?.endsWith('train/update-migrate.mjs') && args.includes('--settings')) {
      const flag = (name) => args[args.indexOf(name) + 1];
      const migrated = migrateSettings({ root: flag('--root'), from: flag('--from'), to: flag('--to'), env });
      return ok(JSON.stringify({ ok: true, ...migrated, machine: { ok: true, lines: [] } }));
    }
    if (['train/deployment.mjs', 'ci/system-smoke.mjs', 'lib/skills.mjs'].some((file) => args[0]?.endsWith(file))) return ok();
    if (args[0]?.endsWith('train/update-release.mjs')) return ok(JSON.stringify({ files: [] }));
    return runCommand(command, args, { ...options, env: { ...env, ...options?.env } });
  };
  let opened = false;
  const gh = (args) => {
    const url = args.find((arg) => arg.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return [from, to].sort().map((v) => `refs/tags/v${v}\n`).join('');
    if (url?.includes('contents/CHANGELOG.md?ref=')) return git(source, 'show', `${url.split('?ref=')[1]}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') { opened = true; return 'https://github.com/example-owner/example-product/pull/7\n'; }
    throw new Error(`unexpected stand-in gh call: ${args.join(' ')}`);
  };
  const lines = [];
  const code = await update({ root, home, env, deployment: null, gh, run, from: source, to: `v${to}`, ask: async () => false, log: (line) => lines.push(line) });
  const text = lines.join('\n');
  assert.equal(code, 0, text);
  assert.equal(opened, true, `the update must reach its PR, not fail during setup:\n${text}`);
  const trial = trialPlace({ repo: root, version: to }).worktree;
  return { root, trial, text, lines };
}

const pinnedAt = (version) => ({ ...PERMISSIONS, enabledPlugins: { [CAT.key]: true }, extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: SOURCE, ref: `v${version}` } } } });
const pinned = pinnedAt(FROM);
const unpinnable = { ...PERMISSIONS, enabledPlugins: { [CAT.key]: true }, extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'directory', path: '/example/local-marketplace' } } } };
test('[2418-144a6d] permissions-only project settings get no claim that the update wrote a plugin pin', async () => {
  const w = await exercise();
  assert.equal(read(path.join(w.trial, CLAUDE_SETTINGS)).enabledPlugins?.[CAT.key], undefined);
  assert.doesNotMatch(w.text, /the plugin's pin:/);
});

for (const scope of ['user', 'local']) {
  test(`[2418-4115f3] a plugin enabled only at ${scope} scope is named with the release refresh command`, async () => {
    const w = await exercise({ scope });
    assert.doesNotMatch(w.text, /the plugin's pin:/);
    const plan = refreshPlan({ root: w.root, to: TARGET });
    assert.ok(plan.argv, 'the #2417 refresh plan must name a repair');
    const command = copyText(['node', ...plan.argv]);
    const report = w.lines.filter((line) => /plugin/i.test(line) && line.includes(scope)).join('\n');
    assert.ok(report, `the update never names its ${scope}-scope installation:\n${w.text}`);
    assert.ok(report.includes(command), `the scope's line must give #2417's executable repair (${command}):\n${report}`);
    assert.equal(read(path.join(w.trial, CLAUDE_SETTINGS)).enabledPlugins?.[CAT.key], undefined);
  });
}

test('[2418-d5a292] a registered GitHub marketplace is pinned in the PR before the update claims it', async () => {
  const w = await exercise({ settings: pinned });
  const committed = JSON.parse(git(w.trial, 'show', `HEAD:${CLAUDE_SETTINGS}`));
  assert.equal(committed.extraKnownMarketplaces[CAT.marketplace].source.ref, `v${TARGET}`);
  assert.ok(committed.permissions.allow.includes('Read'));
  assert.match(w.text, /the plugin's pin: v0\.8\.5 in \.claude\/settings\.json, in PR #7/);
});

test('[2418-d5a292] changing permissions beside an unpinnable marketplace cannot claim a pin was written', async () => {
  const w = await exercise({ settings: unpinnable });
  const committed = JSON.parse(git(w.trial, 'show', `HEAD:${CLAUDE_SETTINGS}`));
  assert.deepEqual(committed.extraKnownMarketplaces[CAT.marketplace], unpinnable.extraKnownMarketplaces[CAT.marketplace]);
  assert.match(w.text, /takes no ref|left unpinned|cannot.*pin/i, 'the update must explain why it could not pin the source');
  assert.doesNotMatch(w.text, /the plugin's pin: v0\.8\.5/, 'a permissions migration is no evidence that the marketplace was pinned');
});

// protects: each teammate told to move a plugin that serves every release (integration)
for (const [from, to] of [['0.8.14', '0.9.0'], ['0.9.0', '0.8.14']]) {
  test(`[2867-5af91a] ${from} → ${to}: no step and no line for a teammate whose plugin has pointers`, async () => {
    const w = await exercise({ settings: pinnedAt(from), from, to, follows: 'no' });
    assert.ok(w.text.includes(`the plugin's pin: v${to} in ${CLAUDE_SETTINGS}, in PR #7`), w.text);
    assert.doesNotMatch(w.text, /teammate|plugin-refresh\.mjs/);
  });
}

/** A run from a checkout whose copy holds `holds`, its plugin with pointers or texts; the account's own one, at user scope alone, `installed`. */
function leaving(from, to, { pointers = true, holds = from, installed = null } = {}) {
  const base = path.join(scratch, `case-${++cases}`);
  const root = path.join(base, 'product');
  const account = path.join(base, 'home/.claude');
  const plugin = (at, version, listed) => (pluginOfPointers(at, version), listed || fs.rmSync(path.join(at, MARKETPLACE_FILE)), at);
  const system = plugin(path.join(root, SYSTEM_FOLDER), holds, pointers);
  write(path.join(system, 'VERSION'), `${holds}\n`);
  write(path.join(account, 'settings.json'), { enabledPlugins: { [CAT.key]: true } });
  if (installed) write(path.join(account, 'plugins/installed_plugins.json'), { version: 2, plugins: { [CAT.key]: [{ scope: 'user', installPath: plugin(path.join(base, 'plugin'), ...installed) }] } });
  return { root, env: { HOME: path.join(base, 'home'), RT_CLAUDE_ACCOUNTS: 'main=~/.claude' }, stand: { from, to, down: compareVersions(to, from) < 0 } };
}
// protects: a teammate's plugin with texts, or a release whose own gate waits on it, left with no step (unit)
test('#2867 only a plugin of pointers the target lets be needs nothing of a teammate', () => {
  const serves = (...o) => servesTeammates(leaving(...o));
  assert.deepEqual([serves('0.8.14', '0.8.15'), serves('0.9.0', POINTER_READERS_SINCE)], [true, true]);
  assert.equal(serves('0.8.14', '0.8.13'), true, '0.8.13 admits it on its own minor line, and this machine moves none down');
  assert.equal(serves('0.8.13', '0.8.14', { pointers: false }), false, 'the texts of the release before it');
  assert.equal(serves('0.9.0', '0.8.13'), false, "0.8.13's own gate waits on it");
  assert.equal(serves('0.8.13', '0.8.14', { holds: '0.8.14' }), false, 'a folder of another release says nothing of the one left');
  assert.equal(serves('0.8.14', '0.8.14'), false, 'nor does a checkout already pulled onto the target');
});
// protects: a rollback asking a person for a refresh that moves nothing, or hiding the one their plugin with texts needs (unit)
test("#2867 a rollback names no refresh for this person's own plugin of pointers, which none moves down, and keeps it for one with texts or not read", () => {
  const lines = (...o) => outsideScopes(...[leaving(...o)].flatMap((u) => [u, u.root])).join();
  assert.equal(lines('0.8.15', '0.8.14', { installed: ['0.8.15', true] }), '');
  const down = /plugin-refresh\.mjs --refresh .*--to 0\.8\.14 --rollback, then a restart/;
  assert.match(lines('0.8.15', '0.8.14', { installed: ['0.8.13', false] }), down, "the account's own plugin, never the checkout's");
  assert.match(lines('0.8.15', '0.8.14'), down, 'no installation read');
  assert.match(lines('0.8.14', '0.8.15', { installed: ['0.8.14', true] }), /the plugin, on at user scope only .*--to 0\.8\.15, then a restart/, 'an update may still move it up');
});
