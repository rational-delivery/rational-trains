import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { main } from '../../lib/plugin-refresh.mjs';
import { catalog, settingsText } from '../../train/setup/plugin-settings.mjs';

const CAT = catalog();
const REPO = 'example-owner/example-system';
const FROM = '0.8.7.1';
const TO = '0.8.8';
const source = (ref) => ({ source: 'github', repo: REPO, ...(ref ? { ref } : {}) });
const declaration = (s) => ({ extraKnownMarketplaces: { [CAT.marketplace]: { source: s } } });
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, settingsText(value));
};
const ok = (value = '') => ({ status: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '' });
const LOAD_ERROR = 'The stand-in project installation failed to load its train skills';
const MISMATCH = `Marketplace ${CAT.marketplace} is added but ignored. Its source doesn't match its extraKnownMarketplaces entry in user or managed settings.`;

/** A fake Claude operating only on this test's files; no CLI, network, or real account is used. */
function world(t, { pinned = false, version = FROM, userSource = null, projectAtHome = true, loadError = false, failInstall = false } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-declaration-2592-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  const account = path.join(home, '.claude');
  const root = path.join(base, 'product');
  const project = projectAtHome ? home : path.join(base, 'other-project');
  const settings = path.join(account, 'settings.json');
  const known = path.join(account, 'plugins', 'known_marketplaces.json');
  const projectSettings = path.join(project, '.claude', 'settings.json');
  const localSettings = path.join(project, '.claude', 'settings.local.json');
  write(path.join(root, '.claude', 'settings.json'), pinned ? { ...declaration(source(`v${TO}`)), enabledPlugins: { [CAT.key]: true } } : {});
  write(projectSettings, { permissions: { allow: ['Read'] }, enabledPlugins: { 'another@example': true } });
  write(localSettings, { permissions: { deny: ['Write'] }, enabledPlugins: { 'local@example': false } });
  write(settings, { theme: 'dark', ...(userSource ? declaration(userSource) : {}), enabledPlugins: { [CAT.key]: true, 'another@example': true } });
  write(known, { [CAT.marketplace]: { source: source(`v${version}`) } });
  let installs = [{ id: CAT.key, scope: 'user', version, enabled: true }, { id: CAT.key, scope: 'project', projectPath: project, version, enabled: false }];
  const calls = [];
  const mutations = () => calls.filter((c) => c.args.join(' ') !== 'plugin list --json');
  const currentSource = () => read(known)[CAT.marketplace]?.source;
  const userDeclaration = () => read(settings).extraKnownMarketplaces?.[CAT.marketplace]?.source;
  const listing = () => installs.map((i) => ({ ...i, errors: [
    ...(userDeclaration() && !isDeepStrictEqual(userDeclaration(), currentSource()) ? [MISMATCH] : []),
    ...(loadError && i.scope === 'project' && i.version === TO ? [LOAD_ERROR] : []),
  ] }));
  const install = (scope, cwd) => {
    const ref = currentSource().ref;
    if (failInstall && ref === `v${TO}` && scope === 'project') return { status: 1, stdout: '', stderr: 'the stand-in refuses the target project install' };
    installs.push({ id: CAT.key, scope, version: ref.slice(1), enabled: true, ...(scope === 'user' ? {} : { projectPath: cwd }) });
    if (scope !== 'user') {
      const file = path.join(cwd, '.claude', 'settings.json');
      write(file, { ...read(file), permissions: { allow: ['Read', 'Glob'] }, enabledPlugins: { [CAT.key]: true } });
    }
    return ok();
  };
  const claude = (args, { cwd, env }) => {
    const targetAccount = env.CLAUDE_CONFIG_DIR || path.join(env.HOME, '.claude');
    assert.equal(targetAccount, account, 'the stand-in refuses any other account');
    assert.ok(path.resolve(cwd).startsWith(base + path.sep), 'the stand-in refuses any other project');
    calls.push({ args, cwd, declaration: userDeclaration() });
    if (args.join(' ') === 'plugin list --json') return ok([
      ...listing(), { id: 'unrelated@example', scope: 'user', version: TO, errors: ['An unrelated plugin does not load'] },
    ]);
    if (args.slice(0, 3).join(' ') === 'plugin marketplace remove') {
      const entries = read(known);
      delete entries[CAT.marketplace];
      write(known, entries);
      installs = [];
      const file = path.join(cwd, '.claude', 'settings.json');
      const value = read(file);
      if (value.extraKnownMarketplaces) delete value.extraKnownMarketplaces[CAT.marketplace];
      write(file, value);
      return ok();
    }
    if (args.slice(0, 3).join(' ') === 'plugin marketplace add') {
      const [repo, ref] = args[3].split('@');
      write(known, { [CAT.marketplace]: { source: { source: 'github', repo, ...(ref ? { ref } : {}) } } });
      return ok();
    }
    const scope = args[args.indexOf('--scope') + 1];
    if (args[1] === 'install') return install(scope, cwd);
    if (args[1] === 'disable') {
      for (const i of installs) if (i.scope === scope && (scope === 'user' || i.projectPath === cwd)) i.enabled = false;
      return ok();
    }
    assert.fail(`unexpected fake claude command: ${args.join(' ')}`);
  };
  const refresh = () => {
    const lines = [];
    const code = main(['--refresh', '--root', root, '--config-dir', account, ...(pinned ? [] : ['--to', TO])], {
      env: { HOME: home, PATH: process.env.PATH }, claude, tagged: () => true, waitMs: 0, say: (line) => lines.push(line),
    });
    assert.equal(lines.length, 1, 'one result line');
    assert.equal(lines[0].split('\n').length, 1, 'the result contains no extra lines');
    return { code, line: lines[0] };
  };
  return { home, account, settings, known, projectSettings, localSettings, refresh, calls, mutations, listing, currentSource, userDeclaration };
}

function namesDeclaration(r, file) {
  assert.ok(r.line.includes(file) || r.line.includes(file.replace(/.*\/home\//, '~/')), r.line);
  assert.ok(r.line.includes(CAT.marketplace), r.line);
  assert.match(r.line, /extraKnownMarketplaces/, r.line);
  assert.doesNotMatch(r.line, /\bfollowed\b|\balready at\b/);
}

for (const pinned of [false, true]) {
  for (const projectAtHome of [false, true]) {
    test(`[2592-ad85f0] ${pinned ? 'pinned' : 'unpinned'} refresh agrees with the user declaration, account ${projectAtHome ? 'also a project' : 'outside project snapshots'}`, (t) => {
      const w = world(t, { pinned, projectAtHome, userSource: source() });
      const r = w.refresh();
      if (r.code === 1) {
        namesDeclaration(r, w.settings);
        assert.deepEqual(w.mutations(), [], 'a refusal precedes removal');
      } else {
        assert.equal(r.code, 0, r.line);
        assert.match(r.line, /followed v0\.8\.7\.1 → v0\.8\.8/);
        assert.deepEqual(w.currentSource(), source(`v${TO}`));
        assert.deepEqual(w.userDeclaration(), w.currentSource(), 'put-back must keep the declaration at the registered release');
        assert.ok(w.listing().every((i) => i.errors.length === 0));
      }
    });
  }

  test(`[2592-d76842] ${pinned ? 'pinned' : 'unpinned'} same-version refresh cannot hide an installation load error behind already at`, (t) => {
    const w = world(t, { pinned, version: TO, loadError: true });
    const r = w.refresh();
    assert.equal(r.code, 1, r.line);
    assert.ok(r.line.includes(LOAD_ERROR), r.line);
    assert.doesNotMatch(r.line, /\bfollowed\b|\balready at\b/);
  });

  test(`[2592-ad85f0] ${pinned ? 'pinned' : 'unpinned'} same-version refresh checks declaration consistency before already at`, (t) => {
    const w = world(t, { pinned, version: TO, userSource: source() });
    const r = w.refresh();
    if (r.code === 1) {
      assert.ok(r.line.includes(MISMATCH) || r.line.includes('extraKnownMarketplaces'), r.line);
      assert.doesNotMatch(r.line, /\bfollowed\b|\balready at\b/);
    } else {
      assert.equal(r.code, 0, r.line);
      assert.deepEqual(w.userDeclaration(), w.currentSource(), 'same version does not mean the installation loads');
      assert.ok(w.listing().every((i) => i.errors.length === 0));
    }
  });
}

test('[2592-d76842] a successful install whose project read-back has errors fails with its cause', (t) => {
  const w = world(t, { loadError: true });
  const r = w.refresh();
  assert.ok(w.calls.some((c) => c.args[1] === 'install'), 'the target install actually ran');
  assert.equal(r.code, 1, r.line);
  assert.ok(r.line.includes(LOAD_ERROR), r.line);
  assert.doesNotMatch(r.line, /\bfollowed\b/);
});

test('[2592-b351fd] loaded installs follow the release, preserve other plugins and keep concurrent personal settings', (t) => {
  const w = world(t);
  const before = read(w.settings);
  const local = fs.readFileSync(w.localSettings, 'utf8');
  const r = w.refresh();
  assert.equal(r.code, 0, r.line);
  assert.match(r.line, /followed v0\.8\.7\.1 → v0\.8\.8, 2 installation\(s\)/);
  assert.match(r.line, /put back as they were:/);
  assert.deepEqual(w.listing().map((i) => [i.scope, i.version, i.enabled, i.errors]), [['user', TO, true, []], ['project', TO, false, []]]);
  assert.deepEqual(read(w.settings), { ...before, permissions: { allow: ['Read', 'Glob'] } });
  assert.equal(fs.readFileSync(w.localSettings, 'utf8'), local);
});

for (const priorRef of [undefined, `v${FROM}`]) {
  test(`[2592-9dbc47] failed refresh restores the declaration's ${priorRef ? 'prior ref' : 'absent ref'} with the prior registration`, (t) => {
    const w = world(t, { userSource: source(priorRef), failInstall: true });
    const before = read(w.settings);
    const prior = w.currentSource();
    const r = w.refresh();
    assert.equal(r.code, 1, r.line);
    assert.match(r.line, /the stand-in refuses the target project install/);
    const firstRemove = w.calls.find((c) => c.args[2] === 'remove');
    assert.deepEqual(firstRemove?.declaration, source(`v${TO}`), 'the declaration is written before removal and the settings snapshot');
    assert.deepEqual(w.currentSource(), prior);
    assert.deepEqual(read(w.settings), { ...before, permissions: { allow: ['Read', 'Glob'] } }, 'restore the plugin keys while keeping the concurrent permissions edit');
    assert.ok(w.listing().every((i) => i.version === FROM));
    assert.doesNotMatch(r.line, /\bfollowed\b/);
  });
}

test('[2592-684e33] a user declaration on another repository is refused before marketplace removal', (t) => {
  const w = world(t, { pinned: true, userSource: { source: 'github', repo: 'someone-else/other-system' } });
  const before = fs.readFileSync(w.settings, 'utf8');
  const r = w.refresh();
  assert.equal(r.code, 1, r.line);
  namesDeclaration(r, w.settings);
  assert.deepEqual(w.mutations(), []);
  assert.equal(fs.readFileSync(w.settings, 'utf8'), before);
});

for (const dropIn of [false, true]) {
  test(`[2592-684e33] a declaration in managed ${dropIn ? 'drop-in' : 'settings'} is refused before removal`, (t) => {
    const w = world(t);
    const managedDir = process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
    const drops = path.join(managedDir, 'managed-settings.d');
    const file = dropIn ? path.join(drops, '20-marketplace.json') : path.join(managedDir, 'managed-settings.json');
    const originalRead = fs.readFileSync;
    const originalExists = fs.existsSync;
    const originalList = fs.readdirSync;
    const managed = (p) => String(p).startsWith(managedDir + path.sep);
    // Virtual managed files: never write /etc or read this machine's policy.
    t.mock.method(fs, 'readFileSync', (p, ...args) => {
      if (!managed(p)) return originalRead(p, ...args);
      if (String(p) === file) {
        const text = JSON.stringify(declaration(source()));
        return args[0] ? text : Buffer.from(text);
      }
      throw Object.assign(new Error('no virtual managed settings'), { code: 'ENOENT' });
    });
    t.mock.method(fs, 'existsSync', (p) => managed(p) ? String(p) === file || String(p) === drops : originalExists(p));
    t.mock.method(fs, 'readdirSync', (p, ...args) => {
      if (!managed(p)) return originalList(p, ...args);
      const names = String(p) === drops && dropIn ? ['20-marketplace.json'] : [];
      return args[0]?.withFileTypes ? names.map((name) => ({ name, isFile: () => true, isDirectory: () => false })) : names;
    });
    const before = fs.readFileSync(w.known, 'utf8');
    const r = w.refresh();
    assert.equal(r.code, 1, r.line);
    namesDeclaration(r, file);
    assert.deepEqual(w.mutations(), []);
    assert.equal(fs.readFileSync(w.known, 'utf8'), before);
  });
}
