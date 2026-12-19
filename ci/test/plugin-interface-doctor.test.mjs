import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CLAUDE_HOST } from '../../train/doctor/claude-host.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { catalog } from '../../train/setup/plugin-settings.mjs';
import { atTheUpdate } from './fixtures/rehearsal-world.mjs';

const { key, marketplace } = catalog();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-interface-doctor-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const root = path.join(dir, 'product');
const plugin = path.join(dir, 'cache', '0.8.7');
for (const d of [root, path.join(plugin, 'hooks')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(plugin, 'hooks', 'hooks.json'), '{ "modules": ["./main.mjs"] }\n');

const WORDS = 'modules../main.mjs: p: hooks/band.mjs:55: $ is passed to "cheerRows", a name bound to a function expression';
const refusal = (/** @type {string} */ at) => `Validating hooks: ${at}/hooks/hooks.json\n\n✘ Found 1 error:\n\n  ❯ ${WORDS.replace('hooks/', `${at}/hooks/`)}\n\n✘ Validation failed\n`;
const PASSED = { status: 0, stdout: '✔ Validation passed\n' };
const REFUSED = { status: 1, stdout: refusal(plugin) };
const HERE = [{ id: key, scope: 'project', projectPath: root, enabled: true, installPath: plugin }];

/** The doctor's row on a stand-in CLI. @param {{ cli?: boolean, list?: any, validate?: any, conductorHost?: any, beforeSetup?: boolean, copy?: boolean, at?: string, cliAt?: string, env?: Record<string, string> }} [o] */
function row({ cli = true, list = { status: 0, stdout: JSON.stringify(HERE) }, validate = PASSED, conductorHost, beforeSetup = false, copy = false, at = root, cliAt = '/bin/the-claude', env = {} } = {}) {
  /** @type {any[]} */ const ran = [];
  const io = defaultIo({
    env: { HOME: dir, RT_PLATFORM_STANDIN: 'linux', ...env },
    root: at,
    beforeSetup,
    read: () => null,
    list: () => [],
    exists: (file) => copy && file === path.join(at, 'rational-trains.copy'),
    run: (cmd, args, o = {}) => {
      if (cmd === 'sh') return { status: cli ? 0 : 1, stdout: cli ? `${cliAt}\n` : '', stderr: '' };
      ran.push([cmd, ...args, o.cwd]);
      return { stdout: '', stderr: '', ...(args[1] === 'list' ? list : validate) };
    },
    ...(conductorHost ? { conductorHost } : {}),
  });
  const { checks, status } = runChecks(io, CORE.filter((c) => c.id === 'plugin.interface'));
  return { checks, status, ran };
}

// protects: [2549-415e1f] a plugin no session draws shown as fine, or an unread one as a pass
test("[2549-415e1f] the doctor's row: ok on a good plugin, a FAIL with the file, the line and the cure on a refused one", () => {
  const good = row();
  assert.deepEqual(good.checks.map((r) => [r.level, r.label, r.found]), [['ok', "the plugin's interface loads", `${key} (project)`]]);
  assert.deepEqual(good.ran, [['/bin/the-claude', 'plugin', 'list', '--json', root], ['/bin/the-claude', 'plugin', 'validate', plugin, root]], "the machine's own CLI, in the checkout, reading only");

  const bad = row({ validate: REFUSED });
  assert.deepEqual([bad.status, bad.checks[0].level], [1, 'fail']);
  assert.ok(bad.checks[0].found.startsWith(`Claude Code refuses ${key} at hooks/band.mjs:55, `) && bad.checks[0].found.endsWith(WORDS), bad.checks[0].found);
  assert.ok(bad.checks[0].fix?.startsWith(`claude plugin marketplace update ${marketplace} && claude plugin update ${key} --scope project, then start a new session`), String(bad.checks[0].fix));
  assert.match(String(row({ validate: REFUSED, copy: true }).checks[0].fix), /^node rational-trains\/train\/update\.mjs, then start a new session/, "a copy's pin moves with the copy");
  assert.deepEqual([row({ validate: REFUSED, beforeSetup: true }).status, row({ validate: REFUSED, beforeSetup: true }).checks[0].level], [0, 'warn'], 'before the setup, which installs it');
});

// protects: [2549-415e1f] no verdict read as a pass, or as a refusal
test('[2549-415e1f] no plugin, no CLI and no verdict each read "not read", a warning that fails nothing', () => {
  const timeout = { status: null, error: Object.assign(new Error('spawnSync claude ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
  /** @type {[string, Parameters<typeof row>[0], RegExp][]} */
  const cases = [
    ['no CLI', { cli: false }, /^not read: no Claude Code here to ask$/],
    ['no plugin', { list: { status: 0, stdout: '[]' } }, /^not read: .* is not installed and enabled here$/],
    ["another project's plugin", { list: { status: 0, stdout: JSON.stringify([{ ...HERE[0], projectPath: dir }]) } }, /is not installed and enabled here$/],
    ['a listing that fails', { list: { status: 1, stderr: 'no such command' } }, /^not read: claude plugin list failed: no such command$/],
    ['a timeout', { validate: timeout }, /^not read: claude plugin validate gave no verdict \(ETIMEDOUT\)$/],
    ['an answer not known here', { validate: { status: 0, stdout: 'all good\n' } }, /gave no verdict \(exit 0: all good\)$/],
  ];
  for (const [what, o, found] of cases) {
    const { checks, status } = row(o);
    assert.deepEqual([checks.length, checks[0].level, status], [1, 'warn', 0], what);
    assert.match(checks[0].found, found, what);
    assert.ok(checks[0].fix, what);
  }
});

/** A folder of its own with the files given, as JSON or text. @param {string} name @param {Record<string, unknown>} files */
function folder(name, files) {
  const at = path.join(dir, name);
  for (const [file, value] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    fs.writeFileSync(path.join(at, file), typeof value === 'string' ? value : JSON.stringify(value));
  }
  return at;
}

// protects: #2557 a refused plugin behind its copy sent to an update that has nothing to update
test('#2557 a refused plugin older than the copy is refreshed to it; beside an older, equal or unread copy the copy is updated', () => {
  /** @type {[string, string, string | null, string][]} */
  const cases = [
    ['older', '0.8.7', '0.8.8', 'node rational-trains/lib/plugin-refresh.mjs --refresh --to 0.8.8'],
    ['newer', '0.8.8', '0.8.7', 'node rational-trains/train/update.mjs'],
    ['equal', '0.8.7', '0.8.7', 'node rational-trains/train/update.mjs'],
    ['unread', '0.8.7', null, 'node rational-trains/train/update.mjs'],
  ];
  for (const [what, version, copied, cure] of cases) {
    const product = folder(`copied-${what}`, { 'rational-trains.copy': '', ...(copied ? { 'rational-trains/VERSION': `${copied}\n` } : {}) });
    const installPath = folder(`plugin-${what}`, { '.claude-plugin/plugin.json': { version }, 'hooks/hooks.json': { modules: ['./main.mjs'] } });
    const list = { status: 0, stdout: JSON.stringify([{ ...HERE[0], projectPath: product, installPath }]) };
    const { checks } = row({ at: product, copy: true, list, validate: { status: 1, stdout: refusal(installPath) } });
    assert.equal(checks[0].level, 'fail', what);
    assert.ok(checks[0].fix?.startsWith(`${cure}, then start a new session`), `${what}: ${checks[0].fix}`);
    if (what !== 'older') continue;
    const own = row({ at: product, copy: true, list, validate: { status: 1, stdout: refusal(installPath) }, env: { CLAUDE_CONFIG_DIR: path.join(dir, '.claude-work') } });
    assert.ok(own.checks[0].fix?.startsWith(`${cure} --config-dir "$CLAUDE_CONFIG_DIR", then start a new session`), `the profile asked: ${own.checks[0].fix}`);
  }
});

// protects: #2557 an install that finds no marketplace, or lands at the user's scope
test("#2557 an absent plugin's cure adds the marketplace and installs for the project where the product registers it, else names the wizard's step", () => {
  const enabledPlugins = { [key]: true };
  const pinned = { enabledPlugins, extraKnownMarketplaces: { [marketplace]: { source: { source: 'github', repo: 'o/r', ref: 'v0.8.8' } } } };
  /** @type {[string, Record<string, unknown>, RegExp][]} */
  const cases = [
    ['registered', { '.claude/settings.json': pinned }, new RegExp(`^claude plugin marketplace add o/r@v0\\.8\\.8 && claude plugin install ${key} --scope project from this checkout, `)],
    ['no-settings', { 'README.md': '' }, /^node \S*train\/setup\/wizard\.mjs --only plugin --root ~\/absent-no-settings, /],
    ['no-marketplace', { '.claude/settings.json': { enabledPlugins } }, /wizard\.mjs --only plugin --root ~\/absent-no-marketplace, /],
    ['not-json', { '.claude/settings.json': '{' }, /wizard\.mjs --only plugin --root ~\/absent-not-json, /],
  ];
  for (const [what, files, cure] of cases) {
    const { checks } = row({ at: folder(`absent-${what}`, files), list: { status: 0, stdout: '[]' } });
    assert.equal(checks[0].level, 'warn', what);
    assert.match(String(checks[0].fix), cure, what);
  }
  const absent = { list: { status: 0, stdout: '[]' } };
  assert.ok(row({ ...absent, at: folder("a product's", {}) }).checks[0].fix?.includes(" --root ~/'a product'\\''s', then"), 'a path the shell reads back');
  assert.ok(row({ ...absent, at: '/mnt/c/Users/bob/product' }).checks[0].fix?.includes(' --root <the folder you gave the doctor>, then'), 'no masked path in a command');
  const asked = { root: productRoot(), env: {}, home: dir, platform: /** @type {const} */ ('linux'), run: () => ({ status: 0, stdout: '[]', stderr: '' }), list: () => [], exists: () => false, where: () => '/bin/the-claude', tilde: (/** @type {string} */ f) => f };
  assert.match(String(CLAUDE_HOST.pluginInterface(asked).fix), /wizard\.mjs --only plugin, then/, 'the checkout the wizard finds by itself');
});

// protects: #2557 the system's own repository told to install a plugin it never loads
test("#2557 the system's own repository has no row, and asks the CLI nothing", () => {
  const own = row({ at: systemRoot() });
  assert.deepEqual([own.checks, own.ran, own.status], [[], [], 0]);
});

// protects: #2557 a user's name in an output that is pasted into bug reports
test('#2557 a failed run of the CLI is named by its code, and no home path reaches the row', () => {
  const cli = path.join(dir, '.local', 'bin', 'claude');
  const failed = (/** @type {string} */ code) => ({ status: null, error: Object.assign(new Error(`spawnSync ${cli} ${code}`), { code }) });
  const uncoded = { status: null, error: new Error(`spawnSync ${cli}`) };
  // A home across the 160th letter, where the listing's cause is cut.
  const long = { status: 1, stderr: `${'x'.repeat(150)} ${cli} is broken` };
  /** @type {[string, Parameters<typeof row>[0], RegExp][]} */
  const cases = [
    ['list timeout', { list: failed('ETIMEDOUT') }, /claude plugin list failed: ETIMEDOUT$/],
    ['list start', { list: failed('EACCES') }, /claude plugin list failed: EACCES$/],
    ['list uncoded', { list: uncoded }, /claude plugin list failed: it could not start$/],
    ['list words', { list: long }, /claude plugin list failed: x{150} ~/],
    ['validate timeout', { validate: failed('ETIMEDOUT') }, /gave no verdict \(ETIMEDOUT\)$/],
    ['validate start', { validate: failed('ENOENT') }, /gave no verdict \(ENOENT\)$/],
    ['validate words', { validate: { status: 2, stdout: `${cli} is broken\n` } }, /\(exit 2: ~\/\.local\/bin\/claude is broken\)$/],
    ['refusal words', { validate: { status: 1, stdout: `✘ Found 1 error:\n\n  ❯ ${dir}/other/band.mjs:5: no\n\n✘ Validation failed\n` } }, /~\/other\/band\.mjs:5: no$/],
  ];
  for (const [what, o, found] of cases) {
    const { checks } = row({ ...o, cliAt: cli });
    assert.match(checks[0].found, found, what);
    assert.ok(!JSON.stringify(checks).includes(dir.slice(0, -2)), `${what}: ${JSON.stringify(checks)}`);
  }
});

// protects: [2549-55134a] a core that asks Claude for a host that is not Claude
test("[2549-55134a] another host's probe is rendered as it reports, and a host without one has no row", () => {
  const announce = () => ({ applicable: false });
  for (const [state, level] of [['loads', 'ok'], ['refused', 'fail'], ['unread', 'warn']]) {
    const seen = row({ conductorHost: { announce, pluginInterface: () => ({ state, found: `the panel: ${state}`, fix: 'mend the panel' }) } });
    assert.deepEqual([seen.checks.map((r) => [r.level, r.found, r.fix]), seen.ran], [[[level, `the panel: ${state}`, level === 'ok' ? null : 'mend the panel']], []]);
  }
  const none = row({ conductorHost: { announce } });
  assert.deepEqual([none.checks, none.ran], [[], []]);
});

// protects: [2549-2450b5] a release whose plugin this machine's Claude Code refuses passing its release check, as 0.8.7 did
test("[2549-2450b5] the update rung is ❌ with the CLI's words on a refused plugin, and on no verdict", async () => {
  /** @type {[any, string][]} */
  const cases = [
    [{ status: 1, text: refusal('<root>') }, `refuses the plugin, so no session draws its interface: ${WORDS}`],
    [{ status: 1, text: "unknown command 'validate'" }, "gives no verdict on the plugin: exit 1: unknown command 'validate'"],
  ];
  for (const [validate, words] of cases) {
    const { w, one } = await atTheUpdate({ validate: { '0.3.0': validate } });
    const r = await w.run(['--install', '--resume']);
    assert.equal(r.code, 1, r.text);
    assert.ok(r.text.includes(`❌ ${one} update: this machine's Claude Code ${words}`), r.text);
    assert.ok(!r.text.includes(`${one} health:`), 'nothing after it ran');
  }
});

// protects: [2549-2450b5] a published release that is refused holding the one that mends it
test('[2549-2450b5] the release updated from is not asked: a refused N passes its teammate and rollback rungs', async () => {
  const { w, one } = await atTheUpdate({ validate: { '0.2.0': { status: 1, text: refusal('<root>') } } });
  const r = await w.run(['--install', '--resume']);
  assert.equal(r.code, 0, r.text);
  assert.match(w.said.join('\n'), new RegExp(`✅ ${one} teammate: `));
  for (const rung of ['update', 'rollback']) assert.match(r.text, new RegExp(`✅ ${one} ${rung}: `), rung);
  assert.equal(w.calls().filter((l) => l.startsWith('claude plugin validate ')).length, 1, 'the release under test, once');
});
