// protects: #2417 a command on the upgrade screen that fails outside the checkout, the plugin left behind in a scope, or a session behind left unnamed
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { RECORD } from '../../lib/session-hook.mjs';
import { stateRoot } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { catchUp, pluginRefresh, RECONNECT } from '../../train/catch-up.mjs';
import { activationStop, components, copyText, partsBehind, shellWord } from '../../train/ops/core/components.mjs';
import { CATCH_UP, upgradeOf } from '../../train/ops/core/upgrade.mjs';
import { runChild, upgradeRuns } from '../../train/ops/node/posts.mjs';
import { catalog } from '../../train/setup/plugin-settings.mjs';
import { recordSession, sessionsFolder, startOf } from '../../train/status/mcp-sessions.mjs';
import { hopOf } from '../../train/update-changes.mjs';

const CAT = catalog();
const SOURCE = 'example-owner/example-system';
const REFRESH = path.join(systemRoot(), 'lib', 'plugin-refresh.mjs');
const ID = ['-c', 'user.name=Stand In', '-c', 'user.email=stand-in@example.com'];
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-2417-')));
const ELSEWHERE = fs.mkdtempSync(path.join(os.tmpdir(), 'elsewhere-2417-'));
const kids = /** @type {import('node:child_process').ChildProcess[]} */ ([]);
after(() => {
  for (const k of kids) k.kill();
  for (const d of [ROOT, ELSEWHERE]) fs.rmSync(d, { recursive: true, force: true });
});
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ file, /** @type {string | object} */ body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
};
const read = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(file, 'utf8'));
/** A pasted command, run by a shell in another folder. @param {string} command @param {NodeJS.ProcessEnv} [env] */
const pasted = (command, env = process.env) => spawnSync('sh', ['-c', command], { cwd: ELSEWHERE, env, encoding: 'utf8' });

/** Claude Code's plugin commands on a test account's own files: a GitHub marketplace at a tag, or a folder's. */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const world = process.env.FAKE_CLAUDE_WORLD; const a = process.argv.slice(2);
const account = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude');
if (!world || !path.resolve(account).startsWith(world + path.sep)) { console.error('the stand-in claude runs only on a test account'); process.exit(9); }
fs.appendFileSync(path.join(world, 'calls.jsonl'), JSON.stringify({ args: a.join(' '), cwd: process.cwd(), account }) + '\\n');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\\n'); };
const known = path.join(account, 'plugins', 'known_marketplaces.json'); const installed = path.join(account, 'plugins', 'installed_plugins.json');
const plugins = read(installed, { version: 2, plugins: {} }); const name = ${JSON.stringify(CAT.marketplace)};
const key = a[2]; const scope = a[a.indexOf('--scope') + 1]; const here = fs.realpathSync('.');
const same = (e) => e.scope === scope && (scope === 'user' || e.projectPath === here);
if (a.slice(0, 3).join(' ') === 'plugin marketplace add') {
  const [repo, ref] = a[3].split('@');
  write(known, { ...read(known, {}), [name]: { source: path.isAbsolute(a[3]) ? { source: 'directory', path: a[3] } : ref ? { source: 'github', repo, ref } : { source: 'github', repo } } });
} else if (a.slice(0, 3).join(' ') === 'plugin marketplace remove') {
  const k = read(known, {}); delete k[a[3]]; write(known, k);
  for (const id of Object.keys(plugins.plugins)) if (id.endsWith('@' + a[3])) delete plugins.plugins[id];
  write(installed, plugins);
} else if (a[0] === 'plugin' && a[1] === 'install') {
  const s = read(known, {})[name]?.source;
  const version = s?.source === 'directory' ? read(path.join(s.path, '.claude-plugin', 'plugin.json'), {}).version : s?.ref?.slice(1);
  if (!version) { console.error('no release to install'); process.exit(1); }
  const at = path.join(account, 'plugins', 'cache', name, 'p', version);
  write(path.join(at, '.claude-plugin', 'plugin.json'), { name: 'p', version });
  plugins.plugins[key] = [...(plugins.plugins[key] ?? []).filter((e) => !same(e)), { scope, installPath: at, version, ...(scope === 'user' ? {} : { projectPath: here }) }];
  if (scope !== 'user') write(path.join('.claude', 'settings.json'), { ...read(path.join('.claude', 'settings.json'), {}), enabledPlugins: { [key]: true } });
  write(installed, plugins);
} else if (a[0] === 'plugin' && a[1] === 'disable') {
  for (const e of plugins.plugins[key] ?? []) if (same(e)) e.enabled = false;
  write(installed, plugins);
} else if (a.join(' ') === 'plugin list --json') {
  console.log(JSON.stringify(Object.entries(plugins.plugins).flatMap(([id, es]) => es.map((e) => ({ id, enabled: e.enabled !== false, ...e })))));
} else { console.error('the stand-in claude has no ' + a.join(' ')); process.exit(1); }
`;

let worlds = 0;
/**
 * A home whose accounts hold the plugin as `installs` say, behind a stand-in claude, and a local repository standing in for
 * the source's tags, so a pasted refresh reads them without the network. @param {Record<string, { installs: object[], source?: object }>} accounts
 */
function claudeWorld(accounts) {
  const base = path.join(ROOT, `claude world ${++worlds}`);
  const home = path.join(base, 'home');
  write(path.join(base, 'bin', 'claude'), FAKE);
  fs.chmodSync(path.join(base, 'bin', 'claude'), 0o755);
  const tags = path.join(base, 'gh', `${SOURCE}.git`);
  fs.mkdirSync(tags, { recursive: true });
  execFileSync('git', ['init', '-q', tags]);
  git(tags, 'commit', '-q', '--allow-empty', '-m', 'release');
  git(tags, 'tag', 'v0.8.5');
  const folders = Object.fromEntries(Object.keys(accounts).map((n) => [n, path.join(home, n === 'main' ? '.claude' : `.claude-${n}`)]));
  for (const [n, { installs, source = { source: 'github', repo: SOURCE, ref: 'v0.8.3' } }] of Object.entries(accounts)) {
    const account = folders[n];
    write(path.join(account, 'plugins', 'known_marketplaces.json'), { [CAT.marketplace]: { source } });
    const entries = installs.map((/** @type {any} */ i) => {
      const at = path.join(account, 'plugins', 'cache', CAT.marketplace, 'p', i.version);
      write(path.join(at, '.claude-plugin', 'plugin.json'), { name: 'p', version: i.version });
      return { scope: i.scope, installPath: at, version: i.version, ...(i.project ? { projectPath: i.project } : {}), ...(i.enabled === false ? { enabled: false } : {}) };
    });
    write(path.join(account, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [CAT.key]: entries } });
  }
  const env = {
    PATH: `${path.join(base, 'bin')}${path.delimiter}${process.env.PATH}`,
    HOME: home,
    FAKE_CLAUDE_WORLD: base,
    RT_CLAUDE_ACCOUNTS: Object.keys(accounts).map((n) => `${n}=~/${path.basename(folders[n])}`).join(','),
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${path.join(base, 'gh')}/.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/',
  };
  /** @param {string} n */
  const listing = (n) => read(path.join(folders[n], 'plugins', 'installed_plugins.json')).plugins[CAT.key].map((/** @type {any} */ e) => `${e.scope}${e.projectPath ? ` ${path.basename(e.projectPath)}` : ''} ${e.version}${e.enabled === false ? ' off' : ''}`).sort();
  const calls = () => fs.readFileSync(path.join(base, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { base, home, env, folders, listing, calls };
}

/** A product folder, pinned at `pin` where one is given. @param {string} at @param {string | null} pin */
function pinned(at, pin) {
  write(path.join(at, '.claude', 'settings.json'), pin ? { extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: SOURCE, ref: pin } } }, enabledPlugins: { [CAT.key]: true } } : {});
  return at;
}

/** The upgrade side of a page's server over `product`, the hop answered by `hop` and every other command run for real. @param {string} product @param {any} hop @param {string | null} [release] */
function server(product, hop, release = null) {
  const state = path.join(ROOT, `state-${++worlds}`);
  /** @type {import('../../train/ops/node/posts.mjs').Ran} */
  const run = async (command, args, o) => (String(args[0]).endsWith('update-changes.mjs') ? { code: 0, out: JSON.stringify(hop), err: '' } : runChild(command, args, o));
  return upgradeRuns({ product, stateDir: () => state, hub: null, log: () => {}, run, prefix: () => 'rational-trains/', release: () => release });
}

/** A hop to 9.0.0 whose steps are the copy's update and the journal's tables, as update-changes.mjs builds them. */
const HOP = hopOf(
  { copy: { state: 'copy', version: '0.8.4', source: SOURCE }, source: SOURCE, from: '0.8.4', to: '9.0.0', latest: '9.0.0', current: false, down: false, releases: ['0.8.4', '9.0.0'], changes: { releases: ['9.0.0'], breaking: [{ version: '9.0.0', line: '- **New tables**' }], rest: [] } },
  { system: 'rational-trains/', cloud: true },
  { notes: [{ version: '9.0.0', match: 'New tables', id: 'journal-tables', kind: 'you', handler: 'journal-tables' }] },
);

test("[2417-18102a] every command the upgrade screen copies runs from any folder, and a button runs its words in a checkout whose path holds spaces", async () => {
  const origin = path.join(ROOT, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const product = path.join(ROOT, "the team's product folder");
  execFileSync('git', ['clone', '-q', origin, product], { stdio: 'ignore' });
  const log = path.join(ROOT, 'ran.log');
  const stand = `process.getBuiltinModule('node:fs').appendFileSync(${JSON.stringify(log)}, process.cwd() + ' ' + process.argv.slice(2).join(' ') + '\\n');\n`;
  for (const f of ['train/update.mjs', 'lib/skills.mjs']) write(path.join(product, 'rational-trains', f), stand);
  write(path.join(product, 'rational-trains', 'quality', 'setup.sh'), `echo "$(pwd) $*" >> ${shellWord(log)}\n`);
  write(path.join(product, 'rational-trains', 'VERSION'), '0.8.4\n');
  git(product, 'add', '-A');
  git(product, 'commit', '-q', '-m', 'the copy');
  git(product, 'push', '-q', 'origin', 'HEAD:main');
  const ahead = path.join(ROOT, 'ahead');
  execFileSync('git', ['clone', '-q', origin, ahead], { stdio: 'ignore' });
  git(ahead, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
  git(ahead, 'push', '-q', 'origin', 'HEAD:main');

  const u = server(product, HOP);
  const view = await u.view(false);
  assert.equal(view.dir, product);
  const activation = activationStop({ failed: { version: '9.0.0', sha: 'b'.repeat(40), step: 'check', why: '❌ the skills: node rational-trains/lib/skills.mjs --sync writes them' } });
  const parts = partsBehind(components([{ name: 'copy', label: 'the copy on main', version: '9.0.0', applies: true }, { name: 'checkout', label: 'the primary checkout', version: '0.8.4', applies: true }]).list, view.commands);
  const U = upgradeOf({ hop: view.hop, activation, parts, catchUp: view.catch_up, dir: view.dir });
  const shown = /** @type {string[]} */ ((U?.you ?? []).map((s) => s.command).filter(Boolean));
  assert.deepEqual(shown, [
    `cd ${shellWord(product)} && node rational-trains/lib/skills.mjs --sync`,
    `cd ${shellWord(product)} && node rational-trains/train/update.mjs --to v9.0.0`,
    `cd ${shellWord(product)} && bash rational-trains/quality/setup.sh --tables`,
    `cd ${shellWord(product)} && node ${path.join(systemRoot(), 'train', 'catch-up.mjs')} --to 9.0.0`,
  ], "each in its folder: the activation's line, the hop's steps and the catch-up; the checkout's row is the catch-up's");
  assert.equal(view.commands.checkout, `git -C ${shellWord(product)} pull --ff-only`);
  assert.equal(pasted(`cd ${product} && node rational-trains/lib/skills.mjs`).status, 2, 'unquoted, the folder is lost');

  for (const command of shown.slice(0, 3)) assert.equal(pasted(command).status, 0, command);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [`${product} --sync`, `${product} --to v9.0.0`, `${product} --tables`], 'each ran in the checkout, pasted from another folder');
  const caught = pasted(shown[3], { ...process.env, HOME: path.join(ROOT, 'no-home') });
  assert.match(caught.stdout, new RegExp(`^${product.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is in no deployment's repository`), "the catch-up reads the checkout it was given, not the folder it was pasted in");
  const pull = pasted(view.commands.checkout);
  assert.equal(pull.status, 0, pull.stderr);
  assert.equal(git(product, 'rev-parse', 'HEAD'), git(ahead, 'rev-parse', 'HEAD'), 'the checkout fast-forwarded from another folder');

  fs.writeFileSync(log, '');
  write(path.join(product, 'rational-trains', 'VERSION'), '9.0.0\n');
  const ran = await u.start('journal-tables');
  assert.equal(ran.status, 202, JSON.stringify(ran.body));
  await ran.after();
  assert.equal(u.up.runs['journal-tables'].state, 'done', u.up.runs['journal-tables'].why);
  assert.equal(fs.readFileSync(log, 'utf8'), `${product} --tables\n`, "the button's words, never split from the copy text, in the checkout whose path holds spaces");
});

test('[2417-88077e] the shown repair reaches the release in every installation, each in its own account, scope and folder, enabled or not, read back; a pin, else the release asked for', async () => {
  const w = claudeWorld({});
  const mine = pinned(path.join(w.base, 'mine'), 'v0.8.5');
  const theirs = pinned(path.join(w.base, 'their project'), null);
  const two = claudeWorld({
    main: { installs: [{ scope: 'project', project: mine, version: '0.8.3' }, { scope: 'project', project: theirs, version: '0.8.3', enabled: false }, { scope: 'user', version: '0.8.3' }] },
    work: { installs: [{ scope: 'user', version: '0.8.3' }] },
  });
  const settings = fs.readFileSync(path.join(mine, '.claude', 'settings.json'), 'utf8');
  const repair = (await server(mine, HOP, '0.8.5').view(false)).commands.plugin;
  assert.equal(repair, `node ${shellWord(REFRESH)} --refresh --root ${shellWord(mine)}`, 'the pin decides: no --to');
  const r = pasted(repair, { ...process.env, ...two.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /followed v0\.8\.3 → v0\.8\.5, 3 installation\(s\)/);
  assert.deepEqual([two.listing('main'), two.listing('work')], [['project mine 0.8.5', 'project their project 0.8.5 off', 'user 0.8.5'], ['user 0.8.5']], 'every scope at the release, the disabled one still off');
  const installs = two.calls().filter((c) => c.args.startsWith('plugin install'));
  assert.deepEqual(installs.map((c) => [c.args.split(' ')[4], c.cwd, c.account]), [['project', mine, two.folders.main], ['project', theirs, two.folders.main], ['user', mine, two.folders.main], ['user', mine, two.folders.work]], "each installation in its own folder and account");
  assert.equal(fs.readFileSync(path.join(mine, '.claude', 'settings.json'), 'utf8'), settings, "the product's settings as they were");

  const bare = pinned(path.join(w.base, 'unpinned'), null);
  const user = claudeWorld({ main: { installs: [{ scope: 'user', version: '0.8.3' }], source: { source: 'github', repo: SOURCE } } });
  const asked = (await server(bare, HOP, '0.8.5').view(false)).commands.plugin;
  assert.equal(asked, `node ${shellWord(REFRESH)} --refresh --root ${shellWord(bare)} --to 0.8.5`, "no pin: origin/main's release");
  const moved = pasted(asked, { ...process.env, ...user.env });
  assert.equal(moved.status, 0, moved.stdout + moved.stderr);
  assert.deepEqual([user.listing('main'), read(path.join(user.folders.main, 'plugins', 'known_marketplaces.json'))[CAT.marketplace].source], [['user 0.8.5'], { source: 'github', repo: SOURCE, ref: 'v0.8.5' }], 'the marketplace on its own repository, at the release');
  assert.equal((await server(bare, HOP, null).view(false)).commands.plugin, null, 'no pin and no release read: no command');

  const folder = path.join(w.base, 'a checkout');
  write(path.join(folder, '.claude-plugin', 'plugin.json'), { name: 'p', version: '0.8.5' });
  const local = claudeWorld({ main: { installs: [{ scope: 'user', version: '0.8.3' }], source: { source: 'directory', path: folder } } });
  const fromFolder = pasted(asked, { ...process.env, ...local.env });
  assert.equal(fromFolder.status, 0, fromFolder.stdout + fromFolder.stderr);
  assert.deepEqual([local.listing('main'), local.calls().find((c) => c.args.startsWith('plugin marketplace add'))?.args], [['user 0.8.5'], `plugin marketplace add ${folder}`], 'a folder holding the release is re-added as itself');
  write(path.join(folder, '.claude-plugin', 'plugin.json'), { name: 'p', version: '0.8.6' });
  const current = pasted(asked, { ...process.env, ...local.env });
  assert.deepEqual([current.status, /: already at v0\.8\.5$/.test(current.stdout.trim())], [0, true], `installations already at the release stay, whatever the folder holds now: ${current.stdout}`);
  write(path.join(folder, '.claude-plugin', 'plugin.json'), { name: 'p', version: '0.8.4' });
  write(path.join(local.folders.main, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [CAT.key]: [{ scope: 'user', installPath: path.join(local.folders.main, 'plugins', 'cache', CAT.marketplace, 'p', '0.8.3'), version: '0.8.3' }] } });
  const held = pasted(asked, { ...process.env, ...local.env });
  assert.equal(held.status, 1);
  assert.match(held.stdout, new RegExp(`follows the folder ${folder}, which holds v0\\.8\\.4, not v0\\.8\\.5: nothing moved`));
});

/**
 * A deployment's origin at 0.8.4, one release on at 0.8.5 that pins the plugin there, activated in `home`, and its primary
 * checkout. @param {ReturnType<typeof claudeWorld>} w @param {string} home
 */
function deployment(w, home) {
  const origin = path.join(w.base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const up = path.join(w.base, 'up');
  execFileSync('git', ['clone', '-q', origin, up], { stdio: 'ignore' });
  const commit = (/** @type {Record<string, string>} */ files) => {
    for (const [f, text] of Object.entries(files)) write(path.join(up, f), text);
    git(up, 'add', '-A');
    git(up, 'commit', '-q', '-m', 'release');
    git(up, 'push', '-q', 'origin', 'HEAD:main');
  };
  const system = (/** @type {string} */ v) => ({ 'rational-trains/lib/system-root.mjs': '', 'rational-trains/train/activate.mjs': '', 'rational-trains/train/status/mcp-server.mjs': '', 'rational-trains/VERSION': `${v}\n` });
  commit({ VERSION: '1.0.0\n', 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n', ...system('0.8.4') });
  const primary = path.join(w.base, 'primary');
  execFileSync('git', ['clone', '-q', origin, primary], { stdio: 'ignore' });
  write(path.join(primary, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=no\n');
  fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  pinned(up, 'v0.8.5');
  commit({ VERSION: '1.0.1\n', ...system('0.8.5') });
  write(path.join(stateRoot(home), RECORD), `${JSON.stringify({ at: '2026-12-12T00:00:00.000Z', caller: 'tick', version: '0.8.5', sha: git(up, 'rev-parse', 'HEAD') })}\n`);
  return primary;
}

test('[2417-84a2bc] Bring this machine updates the plugin in every installed scope by the shown plan, and names each session behind with its step, stopping none', async () => {
  const w = claudeWorld({});
  const primary = path.join(w.base, 'primary');
  const two = claudeWorld({ main: { installs: [{ scope: 'project', project: primary, version: '0.8.4' }, { scope: 'user', version: '0.8.4' }] } });
  deployment(w, two.home);
  const env = { ...two.env, XDG_CACHE_HOME: path.join(two.base, 'cache'), GIT_CEILING_DIRECTORIES: two.base };
  const folder = sessionsFolder(two.home, env);
  const named = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: primary, stdio: 'ignore' });
  kids.push(named);
  const id = '0f4e6c2a-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
  write(path.join(two.folders.main, 'projects', '-primary', `${id}.jsonl`), [{ type: 'user', message: 'hi' }, { type: 'custom-title', customTitle: 'Old name', sessionId: id }, { type: 'custom-title', customTitle: 'Night conductor', sessionId: id }].map((l) => JSON.stringify(l)).join('\n'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  recordSession(folder, { pid: /** @type {number} */ (named.pid), version: '0.8.4', client: 'claude-code', state: stateRoot(two.home), session: id, account: two.folders.main });
  write(path.join(folder, '2.json'), { pid: 2, start: 's', version: '0.8.4', client: 'claude-code', state: stateRoot(two.home) });
  /** @type {string[][]} */
  const asked = [];
  const refresh = pluginRefresh(env, { tagged: () => true, waitMs: 5000 });
  git(primary, 'fetch', '-q', 'origin');
  const ahead = await catchUp({ env, cwd: primary, dryRun: true, refresh: () => undefined, hub: async () => null, where: () => primary, plugin: (argv) => (asked.push(argv), { ok: true, line: 'checked' }) });
  assert.deepEqual([ahead.code, ahead.lines.find((l) => l.startsWith('the plugin')), asked], [0, 'the plugin: decided once the checkout holds 0.8.5, which this dry run does not move it to', []], "a dry run before the move never checks against the checkout's old pin");
  const r = await catchUp({ env, cwd: primary, start: () => assert.fail('no after-move command'), refresh: () => undefined, hub: async () => null, alive: (pid) => (pid === 2 ? 's' : startOf(pid)), where: () => primary, plugin: (argv) => (asked.push(argv), refresh(argv)) });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.deepEqual(r.lines.slice(-4), [
    `the plugin: the plugin's refresh to v0.8.5: ${two.folders.main}: followed v0.8.4 → v0.8.5, 2 installation(s) of ${CAT.key}; put back as they were: ${path.join(primary, '.claude', 'settings.json')}: a session started before loads it once restarted`,
    'the sessions whose status MCP is behind 0.8.5: 2',
    `  pid 2, on 0.8.4: ${RECONNECT}`,
    `  "Night conductor" (pid ${named.pid}), on 0.8.4: ${RECONNECT}`,
  ], "the plugin after the checkout's move, at its new pin; each session behind by its last name where it has one");
  assert.deepEqual(two.listing('main'), ['project primary 0.8.5', 'user 0.8.5']);
  assert.equal(named.exitCode, null, 'a session is never stopped');
  assert.equal(named.signalCode, null);

  const shown = (await server(primary, HOP, '0.8.5').view(false)).commands.plugin;
  assert.equal(shown, copyText(['node', REFRESH, ...asked[0]]), 'the screen shows the very refresh the catch-up runs');
  const onlyPlugin = partsBehind(components([{ name: 'copy', label: 'the copy on main', version: '0.8.5', applies: true }, { name: 'plugin', label: 'the plugin', version: '0.8.4', applies: true }]).list);
  const offered = (await server(primary, HOP, '0.8.5').view(false)).catch_up;
  assert.deepEqual(upgradeOf({ hop: { ...HOP, from: '9.0.0', current: true, you: [] }, parts: onlyPlugin, catchUp: offered })?.you.map((s) => s.id), [CATCH_UP, 'part:plugin:0.8.4'], 'the plugin alone behind: Bring this machine is offered, since it moves the plugin');
  const dry = await catchUp({ env, cwd: primary, dryRun: true, refresh: () => undefined, hub: async () => null, plugin: (argv) => (asked.push(argv), { ok: true, line: 'checked' }) });
  assert.deepEqual([dry.code, asked[1]], [0, ['--check', '--root', primary]], 'a dry run only checks');
});

test('[2417-48852f] once the catch-up ends, the parts are read again before the server is free, and each part it moved reads green on the page with no reload', async () => {
  const calls = /** @type {{ args: string[], running: string | null, state: string | undefined }[]} */ ([]);
  /** @type {ReturnType<typeof upgradeRuns>} */
  let u;
  /** @type {import('../../train/ops/node/posts.mjs').Ran} */
  const run = async (command, args) => {
    calls.push({ args, running: u.up.running, state: u.up.runs[CATCH_UP]?.state });
    return String(args[0]).endsWith('update-changes.mjs') ? { code: 0, out: JSON.stringify({ ...HOP, from: '9.0.0', current: true, you: [], system: [], new: [] }), err: '' } : { code: 0, out: '', err: '' };
  };
  const product = path.join(ROOT, 'green');
  fs.mkdirSync(product, { recursive: true });
  u = upgradeRuns({ product, stateDir: () => path.join(ROOT, 'green-state'), hub: null, log: () => {}, run, prefix: () => 'rational-trains/', release: () => null });
  const view = await u.view(false);
  const started = await u.start(CATCH_UP);
  await started.after();
  const [caught, written] = calls.slice(-2);
  assert.ok(caught.args[0].endsWith('catch-up.mjs'));
  assert.deepEqual([written.args, written.running, written.state, u.up.running], [[path.join(systemRoot(), 'train', 'snapshot.mjs'), '--now'], CATCH_UP, 'done', null], "the snapshot written again once the catch-up is done, while the server still says it is busy");

  const R = (/** @type {string} */ name, /** @type {string} */ version) => ({ name, label: `the ${name}`, version, applies: true });
  const before = components([R('copy', '9.0.0'), R('checkout', '0.8.4'), R('mcp', '0.8.4'), R('plugin', '0.8.4')]);
  const now = components([R('copy', '9.0.0'), R('checkout', '9.0.0'), R('mcp', '9.0.0'), R('plugin', '9.0.0')]);
  const screen = (/** @type {ReturnType<typeof components>} */ C) => upgradeOf({ hop: view.hop, parts: partsBehind(C.list, view.commands), runs: u.up.runs, catchUp: view.catch_up, dir: view.dir });
  assert.deepEqual(screen(before)?.you.map((s) => [s.id, s.state]), [[CATCH_UP, 'done'], ['part:mcp:0.8.4', 'waiting'], ['part:plugin:0.8.4', 'waiting']]);
  assert.deepEqual([now.mark, now.list.map((c) => c.state), screen(now)], ['✓ all on 9.0.0', ['ok', 'ok', 'ok', 'ok'], null], 'every part it moved green, nothing left on the screen');
  const page = fs.readFileSync(path.join(systemRoot(), 'train', 'ops', 'index.html'), 'utf8');
  assert.match(page, /function apply\(payload\) \{[\s\S]*?renderHeader\(\); renderHealth\(\); renderLine\(\); renderBoard\(\); renderTodo\(\); renderInbox\(\); renderQuality\(\); renderUpgrade\(\);/, "a new snapshot redraws the header's parts and the screen in place");
  assert.match(page, /UPGRADE\.parts = C \? partsBehind\(C\.list, UPGRADE\.read\?\.commands\) : \[\];/);
  const serverJs = fs.readFileSync(path.join(systemRoot(), 'train', 'ops', 'server.mjs'), 'utf8');
  assert.match(serverJs, /S\.debounce = setTimeout\(\(\) => void run\('auto', 'snapshot changed'\), 1500\);/, 'the server pushes a rewritten snapshot to the open page');

  calls.length = 0;
  const other = upgradeRuns({ product, stateDir: () => path.join(ROOT, 'green-state-2'), hub: null, log: () => {}, run: async (c, args) => (calls.push({ args, running: null, state: undefined }), { code: 0, out: JSON.stringify(HOP), err: '' }), prefix: () => 'rational-trains/', release: () => null });
  write(path.join(product, 'rational-trains', 'VERSION'), '9.0.0\n');
  await (await other.start('journal-tables')).after();
  assert.ok(!calls.some((c) => String(c.args[0]).endsWith('snapshot.mjs')), 'another step writes no snapshot');
});
