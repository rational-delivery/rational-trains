import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copyVersion, discover, exitOf, givenRoot, listPlugins, main, MANIFEST, pluginVersion, readVersions, skewLine, versionsVerdict } from '../../lib/plugin-version.mjs';
import { COPY_FILE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { main as uninstall, pluginLines } from '../../train/uninstall.mjs';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const scratch = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-skew-')));
  dirs.push(d);
  return d;
};
const CAT = catalog();
const RECORD = `source omicron-soft/rational-trains\ncommit 0123456\n${'a'.repeat(64)}  ${SYSTEM_FOLDER}/VERSION\n`;

/** A product with a recorded copy, the plugin on in its settings; `version` null: a copy from before VERSION. @param {{ version?: string | null, record?: boolean, settings?: string | null }} [o] */
function product({ version = '0.7.20', record = true, settings = JSON.stringify({ enabledPlugins: { [CAT.key]: true } }) } = {}) {
  const root = scratch();
  fs.mkdirSync(path.join(root, SYSTEM_FOLDER), { recursive: true });
  fs.mkdirSync(path.join(root, '.claude'));
  if (settings != null) fs.writeFileSync(path.join(root, '.claude', 'settings.json'), settings);
  if (version != null) fs.writeFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), `${version}\n`);
  if (record) fs.writeFileSync(path.join(root, COPY_FILE), RECORD);
  return root;
}

/** @param {unknown} version the manifest's value; a string that is no JSON is written raw */
function plugin(version) {
  const root = scratch();
  fs.mkdirSync(path.join(root, '.claude-plugin'));
  fs.writeFileSync(path.join(root, MANIFEST), typeof version === 'string' && version.startsWith('{') ? version : JSON.stringify({ name: CAT.plugin, version }));
  return root;
}

const ok = (entries) => () => ({ status: 0, stdout: JSON.stringify(entries), stderr: '' });
const never = () => assert.fail('a plugin root given needs no discovery');

// protects: each of the four readings and the window, from an explicit root, with its sentence
test('#778 the reading: equal, plugin ahead, copy ahead, not applicable', () => {
  const root = product();
  assert.deepEqual(readVersions({ root, pluginRoot: plugin('0.7.20'), list: never }).state, 'equal');
  const ahead = readVersions({ root, pluginRoot: plugin('0.7.21'), list: never });
  assert.deepEqual([ahead.state, ahead.within], ['plugin-ahead', true]);
  assert.equal(ahead.line, "the plugin is 0.7.21 and this product's copy 0.7.20: a newer product on this account holds 0.7.21, inside the 0.7 line this copy admits: follow this skill's text in the copy, rational-trains/skills/<this skill>/SKILL.md, from its step after **Versions**");
  const past = readVersions({ root, pluginRoot: plugin('0.8.0'), list: never });
  assert.deepEqual([past.state, past.within], ['plugin-ahead', undefined]);
  assert.equal(past.line, "the plugin is 0.8.0 and this product's copy 0.7.20: 0.8.0 is past the 0.7 line this copy admits: update the copy (`node rational-trains/train/update.mjs --to v0.8.0`)");
  const behind = readVersions({ root, pluginRoot: plugin('0.7.9'), list: never });
  assert.equal(behind.state, 'copy-ahead', '0.7.9 is older than 0.7.20: numbers, never text');
  assert.equal(behind.line, "the plugin is 0.7.9 and this product's copy 0.7.20: update the plugin to the pin: the next session start that moves this checkout to origin/main does it, then restart the session; without the session hook, `node rational-trains/lib/plugin-refresh.mjs --refresh`");
  assert.equal(readVersions({ root, list: ok([]) }).state, 'not-applicable', 'no plugin installed');
  assert.equal(readVersions({ root: systemRoot(), list: never }).state, 'not-applicable', "the system's own repository");
  assert.equal(readVersions({ root: product({ record: false }), pluginRoot: plugin('0.7.21'), list: never }).state, 'not-applicable', 'no recorded copy');
  assert.deepEqual(['equal', 'not-applicable', 'plugin-ahead', 'copy-ahead', 'unread', 'undiscovered'].map((state) => exitOf({ state })), [0, 0, 1, 1, 2, 2]);
  assert.equal(exitOf(ahead), 3, "inside the window: the copy's own skill text");
});

// protects: the reading never writes the copy's record, and reads it for its presence alone
test('#778 an existing rational-trains.copy is left byte for byte', () => {
  const root = product();
  const before = fs.statSync(path.join(root, COPY_FILE)).mtimeMs;
  readVersions({ root, pluginRoot: plugin('0.7.21'), list: never });
  assert.equal(fs.readFileSync(path.join(root, COPY_FILE), 'utf8'), RECORD);
  assert.equal(fs.statSync(path.join(root, COPY_FILE)).mtimeMs, before);
});

// protects: a version missing or malformed is said with its cause, never read as equal or absent
test('#778 a copy from before VERSION, and malformed versions, are unread with their cause', () => {
  const old = readVersions({ root: product({ version: null }), pluginRoot: plugin('0.7.21'), list: never });
  assert.equal(old.state, 'unread');
  assert.match(old.line, /copy names no version \(.*VERSION is missing\): update the copy \(`node rational-trains\/train\/update\.mjs --to v0\.7\.21`\)/);
  for (const bad of ['v0.7.20', '0.7', '0.07.1', '']) {
    assert.match(copyVersion(product({ version: bad }))?.cause ?? '', /names no <major>\.<minor>\.<patch>/, JSON.stringify(bad));
    assert.equal(readVersions({ root: product({ version: bad }), pluginRoot: plugin('0.7.20'), list: never }).state, 'unread', JSON.stringify(bad));
  }
  for (const bad of ['0.7', 7, null, '{"version": "0.7.20"']) {
    const v = readVersions({ root: product(), pluginRoot: plugin(bad), list: never });
    assert.equal(v.state, 'unread', JSON.stringify(bad));
    assert.match(v.line, /the plugin's version is not read \(.*(names no|does not parse).*\): reinstall the plugin/);
  }
  assert.match(pluginVersion(scratch()).cause ?? '', /plugin\.json is missing/);
});

// protects: a skill's `${CLAUDE_PLUGIN_ROOT}` left unsubstituted is no root, so discovery runs instead
test('#778 a plugin root left as written names none', () => {
  assert.equal(givenRoot('${CLAUDE_PLUGIN_ROOT}'), null);
  assert.equal(givenRoot('  '), null);
  assert.equal(givenRoot(undefined), null);
  assert.equal(givenRoot('/a/b'), '/a/b');
});

// protects: outside a skill the gate and the check find the installation serving this product, for this account only
test('#778 discovery without CLAUDE_PLUGIN_ROOT: scopes, projects and accounts', () => {
  const root = product();
  const elsewhere = product();
  const [mine, theirs, user, other] = ['0.7.21', '0.7.22', '0.7.19', '0.7.30'].map(plugin);
  const entry = (scope, installPath, extra = {}) => ({ id: CAT.key, scope, enabled: true, installPath, ...extra });
  const byAccount = { '/acct/a': [entry('project', theirs, { projectPath: elsewhere }), entry('user', user)], '/acct/b': [entry('local', mine, { projectPath: root }), entry('user', user)] };
  const list = (_dir, env) => ok(byAccount[env.CLAUDE_CONFIG_DIR] ?? [])();
  const a = readVersions({ root, list, env: { CLAUDE_CONFIG_DIR: '/acct/a' } });
  assert.deepEqual([a.state, a.plugin], ['copy-ahead', '0.7.19'], "another project's installation never serves this one; the user's does");
  const b = readVersions({ root, list, env: { CLAUDE_CONFIG_DIR: '/acct/b' } });
  assert.deepEqual([b.state, b.plugin], ['plugin-ahead', '0.7.21'], 'the local scope over the user one');
  assert.equal(readVersions({ root: elsewhere, list, env: { CLAUDE_CONFIG_DIR: '/acct/a' } }).plugin, '0.7.22');
  assert.equal(readVersions({ root, list, env: { CLAUDE_CONFIG_DIR: '/acct/c' } }).state, 'not-applicable', 'an account without it');
  const off = [entry('user', other, { enabled: false }), { ...entry('user', other), id: 'other@rational-delivery' }];
  assert.deepEqual(discover({ root, list: ok(off), key: CAT.key }), { state: 'absent' }, 'disabled, or another plugin');
  const folder = discover({ root, list: ok([entry('user', '/nowhere', { readFromFolder: mine })]), key: CAT.key });
  assert.deepEqual(folder, { state: 'found', root: mine, scope: 'user' }, 'the manifest read where it loads from');
});

// protects: a discovery that fails is unread with its cause, never the plugin's absence
test('#778 a failed discovery is told apart from absence', () => {
  const root = product();
  for (const [ran, cause] of [
    [{ status: null, stdout: '', error: 'spawnSync claude ETIMEDOUT' }, /ETIMEDOUT/],
    [{ status: 1, stdout: '', stderr: 'not signed in\nmore' }, /not signed in/],
    [{ status: 0, stdout: 'Installed plugins:' }, /no JSON list/],
  ]) {
    const v = readVersions({ root, list: () => ran });
    assert.equal(v.state, 'undiscovered');
    assert.match(v.line, cause);
    assert.match(v.line, /run `claude plugin list` from /);
  }
  assert.equal(discover({ root, list: ok([{ id: CAT.key, scope: 'user', enabled: true }]), key: CAT.key }).state, 'failed', 'an entry with no folder');
});

// protects: no claude runs where no settings scope enables the plugin, and a settings file that does not parse never reads as off
test('#778 the listing runs only where a settings scope may enable the plugin', () => {
  const home = scratch();
  const env = { HOME: home };
  assert.equal(readVersions({ root: product({ settings: null }), env, list: never }).line, `not applicable: no settings scope enables ${CAT.key} for this product`);
  assert.equal(readVersions({ root: product({ settings: '{"enabledPlugins":{}}' }), env, list: never }).state, 'not-applicable');
  assert.equal(readVersions({ root: product({ settings: '{ not json' }), env, list: ok([]) }).state, 'not-applicable', 'listed, then absent');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [CAT.key]: true } }));
  const user = [{ id: CAT.key, scope: 'user', enabled: true, installPath: plugin('0.7.21') }];
  assert.equal(readVersions({ root: product({ settings: null }), env, list: ok(user) }).state, 'plugin-ahead', "the user's settings");
  const account = scratch();
  fs.writeFileSync(path.join(account, 'settings.json'), JSON.stringify({ enabledPlugins: { [CAT.key]: true } }));
  assert.equal(readVersions({ root: product({ settings: null }), env: { HOME: scratch(), CLAUDE_CONFIG_DIR: account }, list: ok(user) }).state, 'plugin-ahead', "the account's own folder");
});

// protects: the real call runs claude in the product's folder, for the account its env names, and is bounded
test('#778 listPlugins runs `claude plugin list --json` in the product, with the account', () => {
  const bin = scratch();
  const root = product();
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf \'[{"args":"%s","cwd":"%s","account":"%s"}]\' "$*" "$(pwd)" "$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
  const r = listPlugins(root, { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: '/acct/b' });
  assert.deepEqual(JSON.parse(r.stdout), [{ args: 'plugin list --json', cwd: root, account: '/acct/b' }]);
});

// protects: the command's exits, the window's 3 among them, and its account flag
test('#778 the command: 0, 1, 2, 3 and 64, with --config-dir handed to discovery', () => {
  const root = product();
  const said = [];
  const say = (l) => said.push(l);
  assert.equal(main(['--root', root, '--plugin-root', plugin('0.7.20')], { say, list: never }), 0);
  assert.equal(main(['--root', root, '--plugin-root', plugin('0.8.0')], { say, list: never }), 1);
  assert.equal(said.at(-1), skewLine('0.8.0', '0.7.20'));
  assert.equal(main(['--root', root, '--plugin-root', plugin('0.7.21')], { say, list: never }), 3);
  assert.equal(said.at(-1), skewLine('0.7.21', '0.7.20'));
  assert.equal(main(['--root', root, '--plugin-root', plugin('0.7.9')], { say, list: never }), 1);
  assert.equal(main(['--root', root, '--plugin-root', '${CLAUDE_PLUGIN_ROOT}', '--config-dir', '/acct/x', '--json'], { say, list: (_d, env) => ({ status: 1, stdout: '', stderr: env.CLAUDE_CONFIG_DIR }) }), 2);
  assert.match(JSON.parse(said.at(-1)).line, /\/acct\/x/);
  assert.equal(main(['--nope'], { say }), 64);
});

const SKILLS = fs.readdirSync(path.join(systemRoot(), 'skills')).filter((n) => fs.existsSync(path.join(systemRoot(), 'skills', n, 'SKILL.md')));
const RUN = "run `node '<the plugin's root>/lib/plugin-version.mjs' --plugin-root '<the plugin's root>'`, the plugin's root being `${CLAUDE_PLUGIN_ROOT}`";

// protects: every skill reads both versions right after its needs, and says a skew in one sentence; only rt-setup goes on
test('#778 every skill says a skew in one sentence: rt-setup goes on, the others stop', () => {
  assert.ok(SKILLS.length >= 9, SKILLS.join(', '));
  for (const skill of SKILLS) {
    const lines = fs.readFileSync(path.join(systemRoot(), 'skills', skill, 'SKILL.md'), 'utf8').split('\n');
    const at = lines.findIndex((l) => l.startsWith('**Versions** (#778): '));
    assert.equal(at, lines.findIndex((l) => l.startsWith('**Needs:** ')) + 4, `${skill}: the versions step follows its Needs and #1481 data lines`);
    const line = lines[at];
    assert.ok(line.includes(RUN), `${skill}: the plugin's own reading, with its root passed explicitly`);
    assert.ok(line.includes('`node rational-trains/lib/plugin-version.mjs`, which finds an installed plugin itself'), `${skill}: the copy's reading where no plugin brought it`);
    assert.match(line, /Exit 0: go on, saying nothing\. Exit 1 .* or 2 .*: say its line in one sentence/, skill);
    assert.match(line, /Exit 3[ :(]/, `${skill}: #950, the plugin ahead inside the copy's window`);
    assert.match(line, skill === 'rt-setup' ? /, then go on,/ : /and stop, since this skill runs the copy's commands\.$/, skill);
  }
});

// protects: the check reports both versions, and a skew outside the window or an unread version is red
test('#778 the deployment check: equal and not applicable green, a skew outside the window and unread red, a failed listing or a plugin inside the window a warning', () => {
  const root = product();
  const at = (version) => ({ list: ok([{ id: CAT.key, scope: 'user', enabled: true, installPath: plugin(version) }]) });
  assert.deepEqual(versionsVerdict(root, at('0.7.20')), { ok: true, note: "the plugin and this product's copy are both 0.7.20" });
  assert.deepEqual(versionsVerdict(root, at('0.7.21')), { ok: true, warn: true, note: skewLine('0.7.21', '0.7.20') }, '#950: a plugin inside the window passes');
  assert.deepEqual(versionsVerdict(root, at('0.8.0')), { ok: false, note: skewLine('0.8.0', '0.7.20') });
  assert.deepEqual(versionsVerdict(root, at('0.7.9')), { ok: false, note: skewLine('0.7.9', '0.7.20') });
  assert.deepEqual(versionsVerdict(root, { list: () => ({ status: 1, stdout: '', stderr: 'down' }) }), { ok: true, warn: true, note: `the plugin's installation could not be read (claude plugin list failed: down): run \`claude plugin list\` from ${root} to see it` });
  assert.deepEqual(versionsVerdict(root, { list: ok([]) }), { ok: true, note: 'not applicable: the plugin is not installed for this product' });
  assert.equal(versionsVerdict(null).ok, null);
});

// protects: the uninstall names the plugin's scoped removal and the marketplace's shared one, and runs neither
test('#778 the uninstall names the plugin, and the marketplace only where nothing else uses it', () => {
  const root = product();
  const here = { id: CAT.key, scope: 'project', projectPath: root, installPath: '/x' };
  const alone = pluginLines({ root, cat: CAT, list: ok([here]) });
  assert.ok(alone.includes(`  cd ${root} && claude plugin uninstall ${CAT.key} --scope project`), alone.join('\n'));
  assert.ok(alone.some((l) => l.includes('--keep-data')));
  assert.ok(alone.includes(`  claude plugin marketplace remove ${CAT.marketplace}`));
  assert.ok(alone.some((l) => /Without --scope it leaves every scope: every plugin installed from it is uninstalled, and their saved data can go/.test(l)));
  const shared = pluginLines({ root, cat: CAT, list: ok([here, { ...here, projectPath: '/another/product' }]) });
  assert.ok(!shared.some((l) => l.includes('marketplace remove')), shared.join('\n'));
  assert.match(shared.at(-1), /Kept: the marketplace rational-delivery, which 1 other installation still uses \(rational-trains@rational-delivery, project in \/another\/product\)/);
  const local = pluginLines({ root, cat: CAT, list: ok([{ ...here, scope: 'local' }]) });
  assert.ok(local.includes(`  cd ${root} && claude plugin uninstall ${CAT.key} --scope local`), 'the scope it was installed in');
  assert.ok(!local.some((l) => l.endsWith('--scope project')), local.join('\n'));
  const unread = pluginLines({ root, cat: CAT, list: () => ({ status: 1, stdout: '', stderr: 'boom' }) });
  assert.ok(unread.some((l) => /could not be read \(claude plugin list failed: boom\): run `claude plugin list` first/.test(l)), unread.join('\n'));
});

// protects: the uninstall's last lines come after its commit, read with the plugin's name taken before the copy goes
test('#778 the uninstall ends with the plugin lines, and runs no claude command but the listing', () => {
  const root = product();
  fs.cpSync(path.join(systemRoot(), '.claude-plugin'), path.join(root, SYSTEM_FOLDER, '.claude-plugin'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('add', '-A');
  git('commit', '-qm', 'product');
  const said = [];
  const asked = [];
  const list = (dir, env) => (asked.push(dir), ok([])(dir, env));
  const home = scratch();
  uninstall(['--root', root], { env: { HOME: home }, home, say: (l) => said.push(l), list, run: () => ({ status: 1, stdout: '', stderr: '', error: null }) });
  assert.ok(!fs.existsSync(path.join(root, SYSTEM_FOLDER)), said.join('\n'));
  assert.deepEqual(asked, [root]);
  const from = said.findIndex((l) => l.startsWith('Then the plugin'));
  assert.ok(from > said.findIndex((l) => l.startsWith('Or, to keep it removed')), said.join('\n'));
  assert.equal(said.at(-2), `  claude plugin marketplace remove ${CAT.marketplace}`);
});
