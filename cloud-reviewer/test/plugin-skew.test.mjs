import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { installRelease, pinned, putAll } from '../../ci/test/fixtures/laid-release.mjs';
import { pluginOfPointers } from '../../ci/test/fixtures/plugin-of-pointers.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { copyVersion, discover, exitOf, givenRoot, listPlugins, main, MANIFEST, pluginVersion, readVersions, skewLine, versionsVerdict } from '../../lib/plugin-version.mjs';
import { COPY_FILE, productRoot, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { catalog, hasPointers, MARKETPLACE_FILE } from '../../lib/plugin-settings.mjs';
import { pluginVersionsVerdict } from '../../train/deployment.mjs';
import { skillText } from '../../train/rt-skill.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { pluginLines } from '../../train/uninstall-plugin.mjs';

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

// protects: [2867-2774f2] each of the four readings and the window, from an explicit root, with its sentence, for a plugin with texts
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

/** A product on a pin, nothing laid, the plugin on in no settings of its own. @param {string} release */
function pinnedProduct(release) {
  const root = scratch();
  fs.writeFileSync(path.join(root, PIN_FILE), pinText({ release, manifest: 'a'.repeat(64), source: 'example-owner/example-system' }));
  return root;
}
/** An account that turns the plugin on for every project, with the one installation at `at`. @param {string} at */
function account(at) {
  const dir = scratch();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: { [CAT.key]: true } }));
  return { env: { HOME: scratch(), CLAUDE_CONFIG_DIR: dir }, list: ok([{ id: CAT.key, scope: 'user', enabled: true, installPath: at }]) };
}

// protects: a train held, or a product told to move, over a plugin that holds no skill's text (integration)
test('[2867-47d761] a plugin of pointers reads `pointers` and exits 0 beside an older copy, a newer one, and a pin', () => {
  const at = pluginOfPointers(scratch(), '0.9.0');
  const o = account(at);
  for (const [root, word, held] of [[product({ version: '0.8.14' }), 'copy', '0.8.14'], [product({ version: '1.0.0' }), 'copy', '1.0.0'], [pinnedProduct('0.8.14'), 'pin', '0.8.14'], [pinnedProduct('1.0.0'), 'pin', '1.0.0']]) {
    const line = `the plugin is 0.9.0 and this product's ${word} ${held}: fine, since the plugin holds pointers and no skill's text, so each skill comes from the release this product runs`;
    const v = readVersions({ root, ...o });
    assert.deepEqual([v.state, v.plugin, v.copy, v.line, v.within, exitOf(v)], ['pointers', '0.9.0', held, line, undefined, 0]);
    const said = [];
    for (const more of [[], ['--plugin-root', at]]) assert.equal(main(['--root', root, ...more], { ...o, say: (l) => said.push(l) }), 0);
    assert.deepEqual(said, [line, line], "found by the listing, and by the installed plugin's own root");
  }
  assert.equal(readVersions({ root: product({ version: '0.9.0' }), ...o }).state, 'equal');
  assert.equal(readVersions({ root: product({ version: null }), ...o }).state, 'unread', "a copy's version not read is never passed over");
});

// protects: the texts a developer's --plugin-dir lists taken for pointers, and run on another release's commands (integration)
test('[2867-1520bd] a plugin loaded by --plugin-dir is never read as one of pointers', () => {
  const root = product({ version: '0.8.14' });
  const at = pluginOfPointers(scratch(), '0.9.0');
  const entry = { id: CAT.key, scope: 'user', enabled: true, installPath: at };
  const read = (list) => readVersions({ root, pluginRoot: at, list });
  assert.equal(read(ok([entry])).state, 'pointers', 'the folder of the installed plugin');
  for (const [why, list] of [
    ['nothing installed', ok([])],
    ['installed from another folder', ok([{ ...entry, installPath: pluginOfPointers(scratch(), '0.9.0') }])],
    ['turned off', ok([{ ...entry, enabled: false }])],
    ["another project's", ok([{ ...entry, scope: 'project', projectPath: scratch() }])],
    ['another plugin', ok([{ ...entry, id: 'other@rational-delivery' }])],
    ['an entry with no folder', ok([{ ...entry, installPath: undefined }])],
    ['a listing that failed', () => ({ status: 1, stdout: '', stderr: 'boom' })],
  ]) {
    const v = read(list);
    assert.deepEqual([v.state, v.line, exitOf(v)], ['plugin-ahead', skewLine('0.9.0', '0.8.14'), 1], why);
  }
});

// protects: a plugin from before the pointers, or one half laid, passed for one of pointers (integration)
test('#2867 only an entry that lists pointers alone, each there, is a plugin of pointers', () => {
  const at = pluginOfPointers(scratch(), '0.9.0');
  const file = path.join(at, MARKETPLACE_FILE);
  const market = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [{ skills }] = market.plugins;
  fs.cpSync(path.join(at, 'plugin/skills/factory'), path.join(at, 'skills/factory'), { recursive: true });
  const listing = (value) => (fs.writeFileSync(file, JSON.stringify({ ...market, plugins: [{ ...market.plugins[0], skills: value }] })), hasPointers(at));
  assert.equal(listing(skills), true);
  assert.equal(listing(undefined), false, 'no list: its skills/ are the texts');
  assert.equal(listing([...skills, './skills/factory']), false, 'a text beside the pointers');
  assert.equal(listing([]), false);
  assert.equal(listing(['./plugin/skills/gone']), false, 'a pointer not there');
  fs.writeFileSync(file, '{');
  assert.equal(hasPointers(at), false);
  fs.rmSync(file);
  assert.equal(hasPointers(at), false);
});

// protects: one of two products on an account red for the other's release (integration)
test('[2867-f54792] two products on different releases share one plugin of pointers at user scope, and both deployment checks are green', () => {
  const o = account(pluginOfPointers(scratch(), '0.9.0'));
  for (const root of [product({ version: '0.8.14', settings: null }), pinnedProduct('1.0.0')]) {
    const verdict = versionsVerdict(root, o);
    assert.deepEqual([verdict.ok, verdict.warn], [true, undefined], verdict.note);
    assert.match(verdict.note, /^the plugin is 0\.9\.0 and .*: fine, since the plugin holds pointers/);
    assert.deepEqual(pluginVersionsVerdict(root, { ...o, trial: true }), verdict, "an update's trial too");
  }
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
const skillFile = (skill, dir = path.join(systemRoot(), 'skills')) => path.join(dir, skill, 'SKILL.md');
const quoted = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** What a skill's guard, the first sentence of its Needs, says: the folders its text is followed from, the commands that give it, and the files without them. */
function guardOf(skill) {
  const needs = fs.readFileSync(skillFile(skill), 'utf8').split('\n').find((l) => l.startsWith('**Needs:** ')) ?? '';
  const [sentence, rest] = needs.slice('**Needs:** '.length).split(/ (?=Then a checkout )/);
  assert.ok(rest, `${skill}: the guard, then what the skill needs`);
  const [own, elsewhere] = sentence.split('; from anywhere else, ');
  const [route, without] = elsewhere.split(', or, where that program is not there or exits 2, ');
  assert.match(route, /^a plugin's folder included, run nothing it says but, at the checkout's root, /, skill);
  return {
    sentence,
    folders: quoted(own.slice(own.indexOf('follow it only from '))).filter((p) => p.endsWith('/')),
    commands: quoted(route).filter((c) => c.includes(' skill ')),
    files: quoted(without).filter((f) => f.endsWith('/SKILL.md')),
  };
}

/** A release's tree whose every skill names it. @param {string} version */
const releaseOf = (version) => ({ 'lib/system-root.mjs': '', ...Object.fromEntries(SKILLS.map((s) => [`skills/${s}/SKILL.md`, `---\nname: ${s}\ndescription: d\n---\n# ${s} of ${version}\n`])) });

// protects: [2868-309d80] a text of another release followed on this product's commands (integration)
test("[2868-309d80] a text loaded from a plugin's folder is sent to the product's own release, for a copy and a pin, older and newer", () => {
  const home = scratch();
  const pin = installRelease(home, '0.8.14', releaseOf('0.8.14'));
  installRelease(home, '0.9.9', releaseOf('0.9.9'));
  const [copied, pinning] = [scratch(), scratch()];
  putAll(path.join(copied, SYSTEM_FOLDER), { VERSION: '0.8.14\n', ...releaseOf('0.8.14') });
  putAll(pinning, pinned(pin));
  for (const root of [copied, pinning]) {
    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    for (const version of ['0.8.13', '0.9.0']) for (const plugin of [path.join(root, 'plugins', version), path.join(scratch(), version)]) {
      putAll(plugin, { VERSION: `${version}\n`, ...releaseOf(version) });
      for (const skill of SKILLS) {
        const { folders, commands, files } = guardOf(skill);
        const loaded = path.join(plugin, 'skills', skill);
        assert.ok(!folders.some((f) => path.resolve(root, f) === loaded), `${skill} is not followed from ${loaded}`);
        assert.deepEqual(commands, ['rt', 'rational-trains'].map((name) => `~/.local/bin/${name} skill ${skill}`));
        const own = path.join(root, SYSTEM_FOLDER, 'skills', skill);
        const sent = skillText(commands[0].split(' ').at(-1), root, { home, env: { PATH: process.env.PATH }, log: () => {} });
        assert.equal(sent, `skill ${skill}, release 0.8.14, in ${own}\n# ${skill} of 0.8.14\n`);
        assert.equal(path.resolve(root, files[0]), path.join(own, 'SKILL.md'), 'the same text where there is no rt');
        assert.ok(folders.some((f) => path.resolve(root, f) === own), 'the text it is sent to is followed');
      }
    }
  }
});

// protects: [2868-309d80] a skill with no guard, a command before it, or one that goes on where no release gives the text (unit)
test('[2868-309d80] every skill opens its Needs with the one guard, before any command; only rt-setup goes on where nothing is installed', () => {
  assert.ok(SKILLS.length >= 12, SKILLS.join(', '));
  const said = (skill) => guardOf(skill).sentence.replaceAll(skill, '<name>');
  const guard = said('factory');
  const end = 'say so in one sentence and stop.';
  assert.ok(guard.startsWith('this text from the release the checkout runs: follow it only from ') && guard.endsWith(`, and where neither gives the text, ${end}`), guard);
  for (const skill of SKILLS) {
    const text = fs.readFileSync(skillFile(skill), 'utf8');
    assert.ok(!text.slice(0, text.indexOf('**Needs:** ')).includes('```'), `${skill}: no command before its Needs`);
    const { folders, files } = guardOf(skill);
    assert.deepEqual(folders, [`${SYSTEM_FOLDER}/skills/${skill}/`, `skills/${skill}/`, `.claude/skills/${skill}/`], skill);
    assert.deepEqual(files, [`${SYSTEM_FOLDER}/skills/${skill}/SKILL.md`, `skills/${skill}/SKILL.md`], skill);
    if (skill !== 'rt-setup') assert.equal(said(skill), guard, skill);
  }
  const setup = said('rt-setup');
  assert.ok(setup.startsWith(`where the root holds \`${SYSTEM_FOLDER}/\` or \`${PIN_FILE}\`, or is the system's own repository, ${guard.slice(0, -end.length)}`), setup);
  assert.ok(setup.endsWith(' and stop; where the root holds none of them, this text from any folder.'), "a new machine's way in from the plugin's own folder");
});

// protects: [2868-111fd1] the version check left in a skill, in its copy, or in a step that sends to it (unit)
test('[2868-111fd1] no skill, nor its copy, holds the versions paragraph or a reference to it', () => {
  for (const skill of SKILLS) for (const dir of [path.join(systemRoot(), 'skills'), path.join(productRoot(), '.claude/skills')]) {
    const text = fs.readFileSync(skillFile(skill, dir), 'utf8');
    for (const gone of ['**Versions**', 'plugin-version.mjs', 'Exit 3 (#950', '(#780)']) assert.ok(!text.includes(gone), `${dir}/${skill}: ${gone}`);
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
