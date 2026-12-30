import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { stateDbFile } from '../../lib/state-db.mjs';
import { stateRoot } from '../../lib/settings.mjs';
import { LOG, lockOf, main } from '../../lib/plugin-refresh.mjs';
import { FACTORY_REPO, PUBLIC_SOURCE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { accountsRecorded, restored, writeAccount } from '../../lib/plugin-accounts.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { DRY_NOTHING, MIGRATION_FLOOR } from '../../train/update-migrate.mjs';
import { pluginOfPointers } from './fixtures/plugin-of-pointers.mjs';
import { copySystem } from './fixtures/product.mjs';

const CAT = catalog();
const REPO = 'example-owner/example-system';
const TOOL = path.join(systemRoot(), 'lib/plugin-refresh.mjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-refresh-950-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

/** Claude Code's plugin commands on the account's own files, refusing any account outside this test's folder. */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const world = process.env.FAKE_CLAUDE_WORLD; const a = process.argv.slice(2);
const account = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude');
if (!world || !path.resolve(account).startsWith(world + path.sep)) { console.error('the stand-in claude runs only on a test account'); process.exit(9); }
fs.appendFileSync(path.join(world, 'calls.jsonl'), JSON.stringify({ args: a.join(' '), cwd: process.cwd(), account }) + '\\n');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\\n'); };
const known = path.join(account, 'plugins', 'known_marketplaces.json'); const installed = path.join(account, 'plugins', 'installed_plugins.json');
const fail = read(path.join(world, 'fail.json'), []);
if (fail.some((f) => a.join(' ').includes(f))) { console.error('the stand-in refuses ' + a.join(' ')); process.exit(1); }
const wait = Number(read(path.join(world, 'slow.json'), 0)); if (wait && a[1] === 'marketplace') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
const plugins = read(installed, { version: 2, plugins: {} });
const key = a[2]; const scope = a[a.indexOf('--scope') + 1]; const here = fs.realpathSync('.');
const same = (e) => e.scope === scope && (scope === 'user' || e.projectPath === here);
const during = read(path.join(world, 'during.json'), []);
if (a.slice(0, 3).join(' ') === 'plugin marketplace add') for (const e of during) write(e.file, { ...read(e.file, {}), ...e.set });
if (a.slice(0, 3).join(' ') === 'plugin marketplace add') {
  const [repo, ref] = a[3].split('@');
  write(known, { ...read(known, {}), 'rational-delivery': { source: ref ? { source: 'github', repo, ref } : { source: 'github', repo } } });
} else if (a.slice(0, 3).join(' ') === 'plugin marketplace remove') {
  const k = read(known, {}); if (!k[a[3]]) { console.error('no marketplace ' + a[3]); process.exit(1); }
  delete k[a[3]]; write(known, k);
  const own = read(path.join('.claude', 'settings.json'), null); if (own?.extraKnownMarketplaces?.[a[3]]) { delete own.extraKnownMarketplaces[a[3]]; write(path.join('.claude', 'settings.json'), own); }
  for (const id of Object.keys(plugins.plugins)) if (id.endsWith('@' + a[3])) delete plugins.plugins[id];
  write(installed, plugins);
} else if (a[0] === 'plugin' && a[1] === 'install') {
  const ref = read(known, {})['rational-delivery']?.source?.ref; if (!ref) { console.error('no marketplace rational-delivery'); process.exit(1); }
  const version = ref.slice(1); const at = path.join(account, 'plugins', 'cache', 'rational-delivery', 'rational-trains', version);
  write(path.join(at, '.claude-plugin', 'plugin.json'), { name: 'rational-trains', version });
  const list = (plugins.plugins[key] ?? []).filter((e) => !same(e));
  plugins.plugins[key] = [...list, { scope, installPath: at, version, ...(scope === 'user' ? {} : { projectPath: here }) }];
  if (scope !== 'user') write(path.join('.claude', 'settings.json'), { ...read(path.join('.claude', 'settings.json'), {}), enabledPlugins: { [key]: true } });
  write(installed, plugins); console.log(JSON.stringify({ ok: true, version }));
} else if (a[0] === 'plugin' && a[1] === 'disable') {
  for (const e of plugins.plugins[key] ?? []) if (same(e)) e.enabled = false;
  write(installed, plugins);
} else if (a.join(' ') === 'plugin list --json') {
  console.log(JSON.stringify(Object.entries(plugins.plugins).flatMap(([id, es]) => es.map((e) => ({ id, enabled: e.enabled !== false, ...e })))));
} else { console.error('the stand-in claude has no ' + a.join(' ')); process.exit(1); }
`;

let worlds = 0;
/** A home with one Claude account holding `installs` (scope, project name or null, version), and products pinned by name. */
function world({ installs = [], marketplace = 'v0.7.25', source = { source: 'github', repo: REPO, ref: marketplace } } = {}) {
  const base = path.join(dir, `w${++worlds}`);
  const [home, bin] = ['home', 'bin'].map((n) => path.join(base, n));
  const account = path.join(home, '.claude');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), FAKE, { mode: 0o755 });
  const product = (name, pin = 'v0.7.26', repo = REPO) => {
    const root = path.join(base, name);
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    const settings = pin ? { extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo, ref: pin } } }, enabledPlugins: { [CAT.key]: true } } : {};
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), JSON.stringify(settings));
    return root;
  };
  const write = (f, v) => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(v));
  };
  write(path.join(account, 'plugins', 'known_marketplaces.json'), { [CAT.marketplace]: { source } });
  const entries = installs.map(({ scope, project, version, enabled = true, manifest = {} }) => {
    const at = path.join(account, 'plugins', 'cache', CAT.marketplace, CAT.plugin, version);
    write(path.join(at, '.claude-plugin', 'plugin.json'), { name: CAT.plugin, version, ...manifest });
    return { scope, installPath: at, version, ...(project ? { projectPath: fs.existsSync(path.join(base, project)) ? path.join(base, project) : product(project, null) } : {}), ...(enabled ? {} : { enabled: false }) };
  });
  write(path.join(account, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [CAT.key]: entries } });
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: home, FAKE_CLAUDE_WORLD: base, RT_CLAUDE_ACCOUNTS: 'main=~/.claude' };
  const calls = () => (fs.existsSync(path.join(base, 'calls.jsonl')) ? fs.readFileSync(path.join(base, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const listing = () => JSON.parse(fs.readFileSync(path.join(account, 'plugins', 'installed_plugins.json'), 'utf8')).plugins[CAT.key] ?? [];
  const failOn = (...words) => fs.writeFileSync(path.join(base, 'fail.json'), JSON.stringify(words));
  return { base, home, account, env, product, calls, listing, failOn, mutating: () => calls().filter((c) => c.args !== 'plugin list --json') };
}

// Every pin here is a tag its repository holds, read without the network (#2344's check has its own test).
const tagged = () => true;
const refresh = (w, root, ...args) => {
  const said = [];
  const code = main(['--refresh', '--root', root, ...args], { env: w.env, say: (l) => said.push(l), waitMs: 5000, tagged });
  return { code, line: said.join('\n') };
};
const versions = (w) => w.listing().map((e) => `${e.scope}${e.projectPath ? ` ${path.basename(e.projectPath)}` : ''} ${e.version}${e.enabled === false ? ' off' : ''}`).sort();

// protects: a pin moved up that the account never follows, or a removal that loses another project's installation
test('#950 a pin moved up is followed: the marketplace re-added at the pin, every installation laid again in its own folder and read back', () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }, { scope: 'project', project: 'theirs', version: '0.7.25', enabled: false }, { scope: 'user', version: '0.7.25' }] });
  const root = w.product('mine');
  const settings = ['mine', 'theirs'].map((n) => path.join(w.base, n, '.claude', 'settings.json'));
  const before = settings.map((f) => fs.readFileSync(f, 'utf8'));
  const r = refresh(w, root);
  assert.equal(r.code, 0, r.line);
  assert.equal(r.line, `the plugin's refresh to v0.7.26: ${w.account}: followed v0.7.25 → v0.7.26, 3 installation(s) of ${CAT.key}; put back as they were: ${settings.join(', ')}: a session started before loads it once restarted`);
  assert.deepEqual(settings.map((f) => fs.readFileSync(f, 'utf8')), before, "each project's registration byte for byte, whatever the commands wrote");
  assert.deepEqual(versions(w), ['project mine 0.7.26', 'project theirs 0.7.26 off', 'user 0.7.26']);
  assert.deepEqual(w.mutating().map((c) => `${c.args} in ${path.basename(c.cwd)}`), [
    `plugin marketplace remove ${CAT.marketplace} in mine`,
    `plugin marketplace add ${REPO}@v0.7.26 in mine`,
    `plugin install ${CAT.key} --scope project --json in mine`,
    `plugin install ${CAT.key} --scope project --json in theirs`,
    `plugin disable ${CAT.key} --scope project in theirs`,
    `plugin install ${CAT.key} --scope user --json in mine`,
  ]);
  assert.ok(w.calls().every((c) => c.account === w.account), 'the default account: no CLAUDE_CONFIG_DIR');
  const log = fs.readFileSync(path.join(stateRoot(w.home), LOG), 'utf8');
  assert.match(log, /claude plugin marketplace add example-owner\/example-system@v0\.7\.26 \(in .*mine\): exit 0\n/);
  assert.ok(log.trim().endsWith(r.line), log);
  assert.ok(fs.existsSync(lockOf(w.home, w.account)));
  const again = refresh(w, root);
  assert.deepEqual([again.code, again.line], [0, `the plugin's refresh to v0.7.26: ${w.account}: already at v0.7.26`]);
  assert.equal(w.mutating().length, 6, 'nothing moved twice');
});

// protects: a session or an older product moving the account's plugin down, or a rollback that cannot
test('#950 a pin below the installation is left without --rollback and followed with it', () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.27' }], marketplace: 'v0.7.27' });
  const root = w.product('mine');
  const left = refresh(w, root);
  assert.deepEqual([left.code, left.line], [0, `the plugin's refresh to v0.7.26: ${w.account}: left at v0.7.27: a newer product on this account holds v0.7.27, and this one pins v0.7.26`]);
  assert.deepEqual(w.mutating(), []);
  const back = refresh(w, root, '--rollback');
  assert.equal(back.code, 0, back.line);
  assert.match(back.line, /followed v0\.7\.27 → v0\.7\.26, 1 installation/);
  assert.deepEqual(versions(w), ['project mine 0.7.26']);
});

// protects: one product's rollback taking the plugin of pointers, or its declaration, from every other product of the account (integration)
test("[2867-fa0241] a product taken back leaves the account's plugin of pointers and its unpinned declaration byte for byte; one on a newer release moves it up", () => {
  const unpinned = { source: 'github', repo: REPO };
  const w = world({ installs: [{ scope: 'user', version: '0.8.15' }], source: unpinned });
  pluginOfPointers(w.listing()[0].installPath, '0.8.15');
  const user = path.join(w.account, 'settings.json');
  fs.writeFileSync(user, JSON.stringify({ extraKnownMarketplaces: { [CAT.marketplace]: { source: unpinned } }, enabledPlugins: { [CAT.key]: true } }));
  const before = snapshot(w.account);
  const [back, below, none] = [w.product('back', 'v0.8.14'), w.product('below', 'v0.7.47'), w.product('none', null)];
  for (const [root, ref, ...args] of [[back, 'v0.8.14'], [back, 'v0.8.14', '--rollback'], [below, 'v0.7.47', '--rollback'], [none, 'v0.8.14', '--rollback', '--to', '0.8.14']]) {
    const r = refresh(w, root, ...args);
    assert.deepEqual([r.code, r.line], [0, `the plugin's refresh to ${ref}: ${w.account}: left at v0.8.15: a plugin of pointers serves every release from v0.8.14 on, so ${ref} moves it no lower`], args.join(' '));
  }
  assert.deepEqual(snapshot(w.account), before);
  assert.deepEqual(w.mutating(), []);
  const up = refresh(w, w.product('up', 'v0.9.0'));
  assert.equal(up.code, 0, up.line);
  assert.match(up.line, /followed v0\.8\.15 → v0\.9\.0, 1 installation/);
  assert.deepEqual(versions(w), ['user 0.9.0']);
  assert.deepEqual(JSON.parse(fs.readFileSync(user, 'utf8')).extraKnownMarketplaces[CAT.marketplace].source, { ...unpinned, ref: 'v0.9.0' }, 'declared on the source it is registered from (#2592)');
});

// protects: the newest pin read from one project only, so mixed versions hide a newer one or stay mixed
test('#950 mixed project versions: the newest decides, and a pin equal to it levels the rest', () => {
  const w = world({ installs: [{ scope: 'project', project: 'a', version: '0.7.24' }, { scope: 'project', project: 'b', version: '0.7.27' }] });
  const root = w.product('mine');
  assert.match(refresh(w, root).line, /left at v0\.7\.27: a newer product on this account holds v0\.7\.27, and this one pins v0\.7\.26$/);
  assert.deepEqual(w.mutating(), []);
  const level = refresh(w, w.product('level', 'v0.7.27'));
  assert.equal(level.code, 0, level.line);
  assert.match(level.line, /followed v0\.7\.24…0\.7\.27 → v0\.7\.27, 2 installation/);
  assert.deepEqual(versions(w), ['project a 0.7.27', 'project b 0.7.27']);
});

// protects: a failed add leaving every product on the account with no plugin at all
test('#950 a refresh that fails after the removal puts the prior source and every installation back', () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }, { scope: 'user', version: '0.7.25' }] });
  const root = w.product('mine');
  w.failOn(`marketplace add ${REPO}@v0.7.26`);
  const r = refresh(w, root);
  assert.equal(r.code, 1, r.line);
  assert.match(r.line, new RegExp(`claude plugin marketplace add ${REPO}@v0\\.7\\.26 failed \\(the stand-in refuses .*\\); put back at ${REPO}@v0\\.7\\.25; put back as they were: ${path.join(w.base, 'mine', '.claude', 'settings.json')}$`));
  assert.deepEqual(versions(w), ['project mine 0.7.25', 'user 0.7.25']);
  w.failOn(`marketplace add ${REPO}@v0.7.2`);
  const lost = refresh(w, root);
  assert.match(lost.line, /NOT put back \(claude plugin marketplace add .*@v0\.7\.25 failed .*\): claude plugin marketplace add example-owner\/example-system@v0\.7\.25, then claude plugin install/);
});

// protects: a marketplace removal that deletes a plugin's saved options or its servers
test('#950 a manifest declaring userConfig or mcpServers is refused before anything moves, and a gone project is said', () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25', manifest: { userConfig: { token: {} } } }] });
  const r = refresh(w, w.product('mine'));
  assert.equal(r.code, 1);
  assert.match(r.line, /plugin\.json declares userConfig or mcpServers, which removing the marketplace deletes: nothing moved, follow v0\.7\.26 by hand$/);
  assert.deepEqual(w.mutating(), []);
  const g = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }, { scope: 'project', project: 'gone', version: '0.7.25' }] });
  fs.rmSync(path.join(g.base, 'gone'), { recursive: true });
  const moved = refresh(g, g.product('mine'));
  assert.equal(moved.code, 0, moved.line);
  assert.match(moved.line, new RegExp(`; not laid again, their folders gone: project in ${path.join(g.base, 'gone')}; put back as they were: \\S+: a session`));
  assert.deepEqual(versions(g), ['project mine 0.7.26']);
});

// protects: a product that pins nothing, an account folder not there, or a usage error reaching claude
test('#950 nothing to follow: no registration, no installation, no account folder; usage is 2', () => {
  const w = world();
  assert.match(refresh(w, w.product('bare', null)).line, /registers no rational-trains@rational-delivery: nothing to follow$/);
  assert.match(refresh(w, w.product('mine')).line, /: rational-trains@rational-delivery is not installed on this account: nothing to follow$/);
  assert.match(refresh(w, w.product('mine'), '--config-dir', path.join(w.home, '.claude-other')).line, /\.claude-other: not there$/);
  assert.deepEqual(w.mutating(), []);
  assert.equal(main(['--check', '--refresh'], { env: w.env, say: () => {} }), 2);
  assert.equal(main([], { env: w.env, say: () => {} }), 2);
});

const snapshot = (root) => {
  const out = {};
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const f = path.join(d, n);
      const st = fs.lstatSync(f);
      out[path.relative(root, f)] = st.isSymbolicLink() ? `link ${fs.readlinkSync(f)}` : st.isDirectory() ? 'dir' : `${st.mode} ${fs.readFileSync(f, 'base64')}`;
      if (st.isDirectory()) walk(f);
    }
  };
  walk(root);
  return out;
};

// protects: #947's dry machine step moving a registered account's plugin, or writing its lock or log
test('#950 --check and the dry machine step, --machine --dry-run and the updater\'s --settings child, leave a registered account byte for byte and run only the listing', () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }] });
  const root = w.product('mine');
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  const copy = copySystem(path.join(root, SYSTEM_FOLDER), { tests: false });
  const crontab = path.join(w.base, 'bin', 'crontab');
  fs.writeFileSync(crontab, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, ...w.env, RT_PRODUCT_ROOT: root, RT_DEPLOYMENT: '', DISPATCH_CRONTAB: crontab };
  const before = snapshot(w.home);
  const said = [];
  assert.equal(main(['--check', '--root', root], { env: w.env, say: (l) => said.push(l) }), 0);
  assert.equal(said[0], `the plugin's refresh (a check, nothing changed) to v0.7.26: ${w.account}: would follow v0.7.25 → v0.7.26, 1 installation(s) of ${CAT.key}: claude plugin marketplace remove ${CAT.marketplace}, marketplace add ${REPO}@v0.7.26, then install each again`);
  const dry = spawnSync(process.execPath, [path.join(copy, 'train/update-migrate.mjs'), '--machine', '--dry-run', '--from', MIGRATION_FLOOR, '--to', '0.7.25'], { env, encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  const lines = dry.stdout.trim().split('\n');
  assert.ok(lines.includes(said[0]) && lines.at(-2) === DRY_NOTHING, dry.stdout);
  const child = spawnSync(process.execPath, [path.join(copy, 'train/update-migrate.mjs'), '--settings', '--root', root, '--from', '0.7.25', '--to', '0.7.27'], { cwd: root, env, encoding: 'utf8' });
  const out = JSON.parse(child.stdout.trim().split('\n').at(-1));
  assert.equal(out.ok, true, child.stdout + child.stderr);
  assert.ok(out.machine.lines.some((l) => l.includes('would follow v0.7.25 → v0.7.27')), "the trial's own pin, the one its PR moves");
  assert.deepEqual(snapshot(w.home), before, 'no lock, no log, no installation moved');
  assert.deepEqual(w.mutating(), []);
});

// protects: two products' refreshes interleaving, so the older pin wins or a registration is lost between them
test('#950 two products refreshing at once with different pins: one lock per account, the newest pin wins, both projects kept', async () => {
  const w = world({ installs: [{ scope: 'project', project: 'one', version: '0.7.25' }, { scope: 'project', project: 'two', version: '0.7.25' }] });
  const [one, two] = [w.product('one', 'v0.7.26'), w.product('two', 'v0.7.27')];
  fs.writeFileSync(path.join(w.base, 'slow.json'), '400');
  const run = (root) =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [TOOL, '--refresh', '--root', root], { env: { ...process.env, ...w.env } });
      let out = '';
      c.stdout.on('data', (d) => (out += d));
      c.on('close', (code) => resolve({ code, out }));
    });
  const both = await Promise.all([run(one), run(two)]);
  assert.deepEqual(both.map((r) => r.code), [0, 0], both.map((r) => r.out).join('\n'));
  assert.deepEqual(versions(w), ['project one 0.7.27', 'project two 0.7.27']);
  const moves = w.mutating().map((c) => c.args.split(' ').slice(0, 3).join(' '));
  const removals = moves.flatMap((m, i) => (m === 'plugin marketplace remove' ? [i] : []));
  assert.ok(removals.length && removals.every((at, k) => at === k * 4), `each removal, add and two installs whole before the next: ${moves.join(', ')}`);
});

const REHEARSED = 'example-owner/rt-rehearsal-2026-11-12-1';

// protects: #1033 a rehearsal's tick, or another product's pin, moving the owner's plugin to a repository it does not follow
test("#1033 only a product of the marketplace's repository moves it: a rehearsal's pin or deployment leaves the owner's account byte for byte", () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }, { scope: 'user', version: '0.7.25' }] });
  const before = snapshot(w.account);
  const pinned = refresh(w, w.product('rehearsal', 'v0.7.26', REHEARSED));
  assert.deepEqual([pinned.code, pinned.line], [0, `the plugin's refresh to v0.7.26: ${w.account}: left on ${REPO}: this product pins ${REHEARSED}@v0.7.26, and only a product of ${REPO} moves this account's ${CAT.marketplace}: nothing moved`]);
  w.env.RT_DEPLOYMENT = 'rt-rehearsal-2026-11-12-1';
  assert.match(refresh(w, w.product('fork', 'v0.7.27', 'someone/fork')).line, /: left on example-owner\/example-system: this product pins someone\/fork@v0\.7\.27, /);
  assert.deepEqual([snapshot(w.account), w.mutating()], [before, []]);
  delete w.env.RT_DEPLOYMENT;
  assert.match(refresh(w, w.product('upper', 'v0.7.26', REPO.toUpperCase())).line, /: followed v0\.7\.25 → v0\.7\.26, 2 installation/, "GitHub's names ignore case");

  const d = world({ installs: [{ scope: 'user', version: '0.7.25' }], source: { source: 'directory', path: path.join(dir, 'a-checkout') } });
  const kept = snapshot(d.account);
  d.env.RT_DEPLOYMENT = 'rt-rehearsal-2026-11-12-1';
  assert.match(refresh(d, d.product('mine')).line, new RegExp(`: left: the rehearsal deployment rt-rehearsal-2026-11-12-1 moves no ${CAT.marketplace} but a rehearsal's own: nothing moved$`));
  delete d.env.RT_DEPLOYMENT;
  assert.match(refresh(d, d.product('rehearsal', 'v0.7.26', REHEARSED)).line, /: left: the rehearsal's pin example-owner\/rt-rehearsal-2026-11-12-1@v0\.7\.26 moves no /);
  assert.deepEqual([snapshot(d.account), d.mutating()], [kept, []]);
});

// protects: #1033 the rehearsal's own profile no longer following its pin, or the owner's way back from a moved account refused
test("#1033 the rehearsal's own account follows its pin, and a product of the real repository moves an account back from a rehearsal's", () => {
  const p = world({ installs: [{ scope: 'project', project: 'clone', version: '0.7.25' }], source: { source: 'github', repo: REHEARSED, ref: 'v0.7.25' } });
  p.env.RT_DEPLOYMENT = 'rt-rehearsal-2026-11-12-1';
  const own = refresh(p, p.product('clone', 'v0.7.26', REHEARSED));
  assert.equal(own.code, 0, own.line);
  assert.match(own.line, /: followed v0\.7\.25 → v0\.7\.26, 1 installation/);

  const moved = world({ installs: [{ scope: 'user', version: '0.7.26' }], source: { source: 'github', repo: REHEARSED, ref: 'v0.7.26' } });
  const back = refresh(moved, moved.product('mine', 'v0.7.25'), '--rollback');
  assert.equal(back.code, 0, back.line);
  assert.match(back.line, /: followed v0\.7\.26 → v0\.7\.25, 1 installation/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(moved.account, 'plugins', 'known_marketplaces.json'), 'utf8'))[CAT.marketplace].source.repo, REPO);
});

const followsRepo = (w) => JSON.parse(fs.readFileSync(path.join(w.account, 'plugins', 'known_marketplaces.json'), 'utf8'))[CAT.marketplace].source.repo;

// protects: [1969-a03cd7] an account on the factory stranded once its product's pin moves to the public source, or kept there by a rollback's pin
test("#1969 the factory and the public source are one owner: an account follows a pin at either, up and back, and a third repository's is still left", () => {
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }], source: { source: 'github', repo: FACTORY_REPO, ref: 'v0.7.25' } });
  const up = refresh(w, w.product('mine', 'v0.7.26', PUBLIC_SOURCE));
  assert.match(up.line, /: followed v0\.7\.25 → v0\.7\.26, 1 installation/);
  assert.equal(followsRepo(w), PUBLIC_SOURCE);
  const back = refresh(w, w.product('back', 'v0.7.25', FACTORY_REPO), '--rollback');
  assert.match(back.line, /: followed v0\.7\.26 → v0\.7\.25, 1 installation/);
  assert.equal(followsRepo(w), FACTORY_REPO);
  assert.match(refresh(w, w.product('fork', 'v0.7.26', REPO)).line, new RegExp(`: left on ${FACTORY_REPO}: this product pins ${REPO}@v0\\.7\\.26, `));
});

const read = (file) => fs.readFileSync(file, 'utf8');
/** The account's user settings declaring the marketplace, as Claude Code's own add writes it, beside a person's keys. */
const declares = (w, source, entry = {}) => {
  const file = path.join(w.account, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ extraKnownMarketplaces: { [CAT.marketplace]: { ...entry, source }, theirs: { source: { source: 'github', repo: 'a/b' } } }, theme: 'dark' }, null, 2));
  return { file, now: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
};

// protects: [2592-ad85f0] a declaration left on the factory while its product's pin, and the registration, move to the public source
test('[2592-ad85f0] a declaration on another home of the system follows the pin, repository and ref, its other keys kept; --check says so and writes nothing', () => {
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }], source: { source: 'github', repo: FACTORY_REPO, ref: 'v0.7.25' } });
  const d = declares(w, { source: 'github', repo: FACTORY_REPO }, { autoUpdate: false });
  const root = w.product('mine', 'v0.7.26', PUBLIC_SOURCE);
  const before = d.now();
  const said = [];
  assert.equal(main(['--check', '--root', root], { env: w.env, say: (l) => said.push(l), tagged }), 0);
  assert.ok(said[0].includes(`${d.file} to declare ${CAT.marketplace} on ${PUBLIC_SOURCE}@v0.7.26, claude plugin marketplace remove`), said[0]);
  assert.deepEqual([d.now(), w.mutating()], [before, []]);
  const r = refresh(w, root);
  assert.equal(r.code, 0, r.line);
  assert.ok(r.line.includes(`; ${d.file} now declares ${CAT.marketplace} on ${PUBLIC_SOURCE}@v0.7.26`), r.line);
  const source = { source: 'github', repo: PUBLIC_SOURCE, ref: 'v0.7.26' };
  assert.deepEqual(d.now(), { ...before, extraKnownMarketplaces: { ...before.extraKnownMarketplaces, [CAT.marketplace]: { autoUpdate: false, source } } });
  assert.match(refresh(w, root).line, /: already at v0\.7\.26$/, 'nothing left to mend');
});

// protects: [2592-684e33] a managed declaration its owner moved to the pin refused for ever, or an older managed file read over the drop-in that wins
test('[2592-684e33] the last managed file that declares the marketplace decides: at the pin it is followed, elsewhere refused', (t) => {
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  const root = w.product('mine');
  const at = process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
  const drop = path.join(at, 'managed-settings.d', '20-plugins.json');
  const [readFile, list] = [fs.readFileSync, fs.readdirSync];
  let ref = 'v0.7.25';
  const declared = (/** @type {string} */ r) => JSON.stringify({ extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: REPO, ref: r } } } });
  t.mock.method(fs, 'readFileSync', (f, ...o) => (f === drop ? declared(ref) : f === path.join(at, 'managed-settings.json') ? declared('v0.7.20') : readFile(f, ...o)));
  t.mock.method(fs, 'readdirSync', (d, ...o) => (d === path.dirname(drop) ? [path.basename(drop)] : list(d, ...o)));
  const refused = refresh(w, root);
  assert.equal(refused.code, 1, refused.line);
  assert.ok(refused.line.includes(`${drop} declares extraKnownMarketplaces.${CAT.marketplace} on ${REPO}@v0.7.25, not ${REPO}@v0.7.26`) && refused.line.includes('ask whoever manages this machine'), refused.line);
  assert.deepEqual(w.mutating(), []);
  ref = 'v0.7.26';
  const r = refresh(w, root);
  assert.equal(r.code, 0, r.line);
  assert.match(r.line, /: followed v0\.7\.25 → v0\.7\.26, 1 installation/);
});

// protects: [2592-9dbc47] a settings file the refresh cannot write (a read-only or linked one) throwing, or found out after the removal
test('[2592-9dbc47] a declaration that cannot be written, or a removal that fails after it was, leaves the account as it was', (t) => {
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  const root = w.product('mine');
  const d = declares(w, { source: 'github', repo: REPO });
  const before = read(d.file);
  w.failOn('marketplace remove');
  const failed = refresh(w, root);
  assert.equal(failed.code, 1, failed.line);
  assert.ok(failed.line.includes(`: nothing moved; put back as they were: ${d.file}`), failed.line);
  assert.equal(read(d.file), before);
  const moved = w.mutating().length;
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (f, ...o) => {
    if (!String(f).startsWith(d.file)) return write(f, ...o);
    write(f, '{ "theme"');
    throw new Error('ENOSPC: no space left on device');
  });
  const r = refresh(w, root);
  assert.equal(r.code, 1, r.line);
  assert.ok(r.line.includes(`${d.file} declares extraKnownMarketplaces.${CAT.marketplace} and cannot be written (ENOSPC: no space left on device): nothing moved`), r.line);
  assert.equal(w.mutating().length, moved, 'before any removal');
  assert.equal(read(d.file), before, 'a write that fails midway leaves the file whole');
  assert.deepEqual(fs.readdirSync(w.account).sort(), ['plugins', 'settings.json'], 'and no partial file');
});

/** The setup's write of the account's entry, over the one it held before. */
const setUp = (w, before) => {
  const d = declares(w, before.source, before);
  const entry = { ...before, source: { source: 'github', repo: REPO } };
  writeAccount({ home: w.home, folder: w.account, entriesOf: () => ({ extraKnownMarketplaces: { [CAT.marketplace]: entry } }), writer: 'the setup' });
  return { ...d, entry, record: () => accountsRecorded(w.home)[w.account].extraKnownMarketplaces[CAT.marketplace] };
};

// protects: an update taking the setup's own entry for a person's edit, so no uninstall gives back what was there; an entry of theirs taken for the setup's (integration)
test("[2870-f2fa8a] a refresh that moves the entry the setup wrote moves its record, the first value kept; an entry the person changed, or one with no record, is never taken", () => {
  const before = { autoUpdate: false, source: { source: 'github', repo: REPO, ref: 'v0.7.20' } };
  const want = { source: 'github', repo: REPO, ref: 'v0.7.26' };
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  const d = setUp(w, before);
  const r = refresh(w, w.product('mine'));
  assert.equal(r.code, 0, r.line);
  assert.deepEqual(d.record(), { before, wrote: { autoUpdate: false, source: want } });
  assert.deepEqual(d.now().extraKnownMarketplaces[CAT.marketplace], d.record().wrote);
  assert.deepEqual(restored(d.now(), accountsRecorded(w.home)[w.account]).extraKnownMarketplaces[CAT.marketplace], before);

  const own = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  const e = setUp(own, before);
  const edited = e.now();
  edited.extraKnownMarketplaces[CAT.marketplace].autoUpdate = true;
  fs.writeFileSync(e.file, JSON.stringify(edited));
  assert.equal(refresh(own, own.product('mine')).code, 0);
  assert.deepEqual(e.record(), { before, wrote: e.entry }, "the person's edit stays theirs");

  const none = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  declares(none, { source: 'github', repo: REPO });
  assert.equal(refresh(none, none.product('mine')).code, 0);
  assert.deepEqual(accountsRecorded(none.home), {});
});

// protects: a refresh that fails after it moved the entry, its record left at a release the settings do not name (integration)
test('[2870-f2fa8a] a failed refresh leaves the settings and the record as they were, and a record that cannot be written stops it before anything moves', () => {
  const before = { source: { source: 'github', repo: REPO, ref: 'v0.7.20' } };
  for (const words of ['marketplace remove', `marketplace add ${REPO}@v0.7.26`]) {
    const w = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
    const d = setUp(w, before);
    const [text, record] = [read(d.file), accountsRecorded(w.home)];
    w.failOn(words);
    const r = refresh(w, w.product('mine'));
    assert.equal(r.code, 1, r.line);
    assert.deepEqual([read(d.file), accountsRecorded(w.home)], [text, record], words);
  }
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  const d = setUp(w, before);
  const text = read(d.file);
  const db = new DatabaseSync(stateDbFile(w.home));
  db.exec("CREATE TRIGGER full BEFORE UPDATE ON state BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
  db.close();
  const r = refresh(w, w.product('mine'));
  assert.deepEqual([r.code, read(d.file), w.mutating()], [1, text, []], r.line);
  assert.match(r.line, /the record of what the setup wrote there cannot be written \(the disk is full\): nothing moved/);
});

/** The stand-in claude, with `act` run once the target is added and its first user install then refused where `refuse`. */
const meanwhile = (w, act, refuse) => {
  let refused = !refuse;
  return (args, o) => {
    if (!refused && args.join(' ').includes('--scope user')) return (refused = true), { status: 1, stdout: '', stderr: 'refused once' };
    const r = spawnSync(path.join(w.base, 'bin', 'claude'), args, { ...o, encoding: 'utf8' });
    if (args.join(' ') === `plugin marketplace add ${REPO}@v0.7.26`) act();
    return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error?.message };
  };
};
const refreshBy = (w, root, claude) => {
  const said = [];
  return { code: main(['--refresh', '--root', root], { env: w.env, say: (l) => said.push(l), waitMs: 5000, tagged, claude }), line: said.join('\n') };
};

/** An account the setup wrote, with one installation turned off, whose refresh keeps each command beside the release its settings and its record name then. */
const stepped = () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }, { scope: 'user', version: '0.7.25', enabled: false }] });
  const d = setUp(w, { source: { source: 'github', repo: REPO, ref: 'v0.7.20' } });
  const root = w.product('mine');
  const project = path.join(root, '.claude', 'settings.json');
  const refOf = (entry) => entry.source.ref ?? 'none';
  const held = () => `${refOf(d.now().extraKnownMarketplaces[CAT.marketplace])}, ${refOf(d.record().wrote)}`;
  const steps = [];
  const run = (act = (_words) => {}) => {
    const r = refreshBy(w, root, (args, o) => {
      const words = args.join(' ');
      if (words !== 'plugin list --json') steps.push(`${words.replace(CAT.key, 'P').replace(CAT.marketplace, 'M').replace(`${REPO}@`, '')} | ${held()}`);
      act(words);
      const c = spawnSync(path.join(w.base, 'bin', 'claude'), args, { ...o, encoding: 'utf8' });
      return { status: c.status, stdout: c.stdout, stderr: c.stderr, error: null };
    });
    return { code: r.code, line: r.line.replace(`the plugin's refresh to v0.7.26: ${w.account}: `, '').split('; before it, ')[0] };
  };
  return { w, d, project, steps, held, run, before: [read(d.file), read(project), accountsRecorded(w.home)], now: () => [read(d.file), read(project), accountsRecorded(w.home)] };
};
const laidAt = (ref, held) => [`plugin marketplace add ${ref} | ${held}`, `plugin install P --scope project --json | ${held}`, `plugin install P --scope user --json | ${held}`, `plugin disable P --scope user | ${held}`];
const failedAdd = (ref) => `claude plugin marketplace add ${REPO}@${ref} failed (the stand-in refuses plugin marketplace add ${REPO}@${ref})`;

// protects: a refresh whose writes, commands or words change order, so a stop between two of them leaves another state (integration)
test('[2895-f669d7] a refresh writes the settings and the record, then moves the plugin; one that cannot write them moves nothing', (t) => {
  const s = stepped();
  const r = s.run();
  assert.deepEqual(r, { code: 0, line: `followed v0.7.25 → v0.7.26, 2 installation(s) of ${CAT.key}; ${s.d.file} now declares ${CAT.marketplace} on ${REPO}@v0.7.26; put back as they were: ${s.project}: a session started before loads it once restarted` });
  assert.deepEqual(s.steps, ['plugin marketplace remove M | v0.7.26, v0.7.26', ...laidAt('v0.7.26', 'v0.7.26, v0.7.26')]);
  assert.deepEqual([versions(s.w), read(s.project)], [['project mine 0.7.26', 'user 0.7.26 off'], s.before[1]]);

  const none = stepped();
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (f, ...o) => {
    if (String(f).startsWith(none.d.file)) throw new Error('ENOSPC: no space left on device');
    return write(f, ...o);
  });
  assert.deepEqual(none.run(), { code: 1, line: `${none.d.file} declares extraKnownMarketplaces.${CAT.marketplace} and cannot be written (ENOSPC: no space left on device): nothing moved` });
  assert.deepEqual([none.steps, none.now()], [[], none.before]);
});

// protects: a put-back that leaves the settings, the record or an installation turned off at the release it left, or says it did not (integration)
test('[2895-f669d7] a refresh that fails midway is put back in order, and one whose put-back fails too says each thing left', () => {
  const s = stepped();
  s.w.failOn(`marketplace add ${REPO}@v0.7.26`);
  assert.deepEqual(s.run(), { code: 1, line: `${failedAdd('v0.7.26')}; put back at ${REPO}@v0.7.25; put back as they were: ${s.project}, ${s.d.file}` });
  const tried = ['plugin marketplace remove M | v0.7.26, v0.7.26', 'plugin marketplace add v0.7.26 | v0.7.26, v0.7.26', 'plugin marketplace remove M | v0.7.26, v0.7.26'];
  assert.deepEqual(s.steps, [...tried, ...laidAt('v0.7.25', 'none, v0.7.26')], 'the settings go back before the prior marketplace, the record after the last command');
  assert.deepEqual([s.now(), versions(s.w)], [s.before, ['project mine 0.7.25', 'user 0.7.25 off']]);

  const lost = stepped();
  lost.w.failOn(`marketplace add ${REPO}@v0.7.2`);
  const r = lost.run((words) => {
    if (words !== `plugin marketplace add ${REPO}@v0.7.25`) return;
    const db = new DatabaseSync(stateDbFile(lost.w.home));
    db.exec("CREATE TRIGGER full BEFORE UPDATE ON state BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    db.close();
  });
  assert.deepEqual(r, { code: 1, line: `${failedAdd('v0.7.26')}; NOT put back (${failedAdd('v0.7.25')}): claude plugin marketplace add ${REPO}@v0.7.25, then claude plugin install ${CAT.key} --scope <scope> in each project; put back as they were: ${lost.project}, ${lost.d.file}; the record of what the setup wrote into ${lost.d.file} is NOT put back (the disk is full)` });
  assert.deepEqual(lost.steps, [...tried, 'plugin marketplace add v0.7.25 | none, v0.7.26']);
  assert.deepEqual([lost.now().slice(0, 2), lost.held(), versions(lost.w)], [lost.before.slice(0, 2), 'none, v0.7.26', []]);
});

for (const name of ['theirs', 'mine']) {
  // protects: [2592-9dbc47] a worktree removed while the marketplace downloads ending the put-back, and with it every installation of the account
  test(`[2592-9dbc47] the folder of ${name === 'mine' ? 'the product' : 'another project'} gone while a refresh runs is left out, and the others are laid or put back`, () => {
    for (const refuse of [false, true]) {
      const w = world({ installs: [{ scope: 'project', project: name, version: '0.7.25' }, { scope: 'user', version: '0.7.25' }] });
      const [root, folder] = [w.product('mine'), path.join(w.base, name)];
      const r = refreshBy(w, root, meanwhile(w, () => fs.rmSync(folder, { recursive: true }), refuse));
      assert.equal(r.code, refuse ? 1 : 0, r.line);
      assert.ok(r.line.includes(refuse ? `; put back at ${REPO}@v0.7.25` : `; not laid again, their folders gone: project in ${folder}`), r.line);
      assert.deepEqual(versions(w), [refuse ? 'user 0.7.25' : 'user 0.7.26']);
      assert.equal(fs.existsSync(folder), false, 'a removed folder is not made again');
    }
  });
}

// protects: [2592-9dbc47] a settings file that cannot be put back ending the rollback before the prior marketplace is registered
test('[2592-9dbc47] a settings file the put-back cannot write is said, and the prior marketplace and the installations come back', (t) => {
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  const root = w.product('mine');
  const settings = path.join(root, '.claude', 'settings.json');
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (f, ...o) => {
    if (String(f).startsWith(settings)) throw new Error('ENOSPC: no space left on device');
    return write(f, ...o);
  });
  const r = refreshBy(w, root, meanwhile(w, () => {}, true));
  assert.equal(r.code, 1, r.line);
  assert.ok(r.line.endsWith(`; put back at ${REPO}@v0.7.25; NOT put back as they were: ${settings} (ENOSPC: no space left on device)`), r.line);
  assert.deepEqual(versions(w), ['user 0.7.25']);
});

// protects: #1047 C17 an account left on a rehearsal's build because its version equals or passes the real pin
test("#1047 an account on a rehearsal's repository goes back to the pin's at the same version, and from above it without --rollback", () => {
  const same = world({ installs: [{ scope: 'user', version: '0.7.26' }], source: { source: 'github', repo: REHEARSED, ref: 'v0.7.26' } });
  const r = refresh(same, same.product('mine', 'v0.7.26'));
  assert.equal(r.code, 0, r.line);
  assert.ok(r.line.includes(`: followed v0.7.26 → v0.7.26, 1 installation(s) of ${CAT.key}, back from ${REHEARSED}; `), r.line);
  assert.deepEqual([followsRepo(same), versions(same)], [REPO, ['user 0.7.26']]);
  const above = world({ installs: [{ scope: 'user', version: '0.7.27' }], source: { source: 'github', repo: REHEARSED, ref: 'v0.7.27' } });
  const down = refresh(above, above.product('mine', 'v0.7.26'));
  assert.ok(down.line.includes(`: followed v0.7.27 → v0.7.26, 1 installation(s) of ${CAT.key}, back from ${REHEARSED}; `), down.line);
  assert.deepEqual([followsRepo(above), versions(above)], [REPO, ['user 0.7.26']]);
});

// protects: #1047 C8 a log that cannot be written throwing between the removal and the re-add, leaving every installation removed
test('#1047 a log that cannot be written stops nothing: the pin is followed and the line says the log was not written', () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }, { scope: 'user', version: '0.7.25' }] });
  const blocked = path.join(w.base, 'a-file');
  fs.writeFileSync(blocked, '');
  const log = path.join(blocked, LOG);
  let r = { code: -1, line: '' };
  assert.doesNotThrow(() => (r = refresh(w, w.product('mine'), '--log', log)));
  assert.equal(r.code, 0, r.line);
  assert.match(r.line, /: followed v0\.7\.25 → v0\.7\.26, 2 installation/);
  assert.ok(r.line.includes(`; its log ${log} not written (`), r.line);
  assert.deepEqual(versions(w), ['project mine 0.7.26', 'user 0.7.26']);
});

// protects: #1047 C10 a settings edit made while the refresh runs erased by its put-back, or a file the person made deleted
test("#1047 the put-back restores only the plugin's keys: an edit made meanwhile to a project's settings stays, and a file made meanwhile too", () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }] });
  const root = w.product('mine');
  const [shared, local] = ['settings.json', 'settings.local.json'].map((f) => path.join(root, '.claude', f));
  const before = JSON.parse(fs.readFileSync(shared, 'utf8'));
  const allow = { permissions: { allow: ['Bash(ls)'] } };
  fs.writeFileSync(path.join(w.base, 'during.json'), JSON.stringify([{ file: shared, set: allow }, { file: local, set: allow }]));
  const r = refresh(w, root);
  assert.equal(r.code, 0, r.line);
  assert.ok(r.line.endsWith(`; put back as they were: ${shared}: a session started before loads it once restarted`), r.line);
  assert.deepEqual(JSON.parse(fs.readFileSync(shared, 'utf8')), { ...before, ...allow }, 'the registration as it was, the edit kept');
  assert.deepEqual(JSON.parse(fs.readFileSync(local, 'utf8')), allow);
});

// protects: #1047 L7 two accounts' refreshes sharing a project, the second saving the first's half-done settings and putting them back
test("#1047 two accounts refreshing one project at once: the projects' settings window is one at a time, so the registration survives", async () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }] });
  const [root, theirs] = [w.product('mine'), w.product('theirs')];
  const other = path.join(w.home, '.claude-b');
  fs.cpSync(w.account, other, { recursive: true });
  const shared = path.join(root, '.claude', 'settings.json');
  const before = fs.readFileSync(shared, 'utf8');
  fs.writeFileSync(path.join(w.base, 'slow.json'), '1500');
  const run = (product, ...args) =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [TOOL, '--refresh', '--root', product, ...args], { env: { ...process.env, ...w.env } });
      let out = '';
      c.stdout.on('data', (d) => (out += d));
      c.on('close', (code) => resolve({ code, out }));
    });
  const first = run(root);
  while (!w.calls().some((c) => c.account === w.account && c.args.startsWith('plugin marketplace add'))) await new Promise((r) => setTimeout(r, 25));
  const both = await Promise.all([first, run(theirs, '--config-dir', other)]);
  assert.deepEqual(both.map((r) => r.code), [0, 0], both.map((r) => r.out).join('\n'));
  assert.ok(both.every((r) => /: followed v0\.7\.25 → v0\.7\.26, 1 installation/.test(r.out)), both.map((r) => r.out).join('\n'));
  assert.equal(fs.readFileSync(shared, 'utf8'), before, "the product's registration byte for byte");
});

// protects: #1047 C13 a refresh locking a lock file uninstall removed, so two refreshes of one account run at once
test("#1047 a refresh whose lock file was removed between its open and its lock takes the new file's lock, which another refresh holds", { skip: process.platform === 'darwin' && 'flock(1) is the Linux lock' }, async () => {
  const w = world({ installs: [{ scope: 'user', version: '0.7.25' }] });
  const root = w.product('mine');
  const lock = lockOf(w.home, w.account);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const real = execFileSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).trim();
  const theirs = `${lock}.theirs`;
  fs.writeFileSync(path.join(w.base, 'bin', 'flock'), `#!/bin/sh\n[ ! -e '${theirs}' ] || mv -f '${theirs}' '${lock}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  // It holds the lock until its stdin closes, which the test's own death does too.
  const other = spawn(real, [theirs, 'sh', '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = once(other, 'close');
  try {
    await once(other.stdout, 'data', { signal: AbortSignal.timeout(60_000) });
    process.env.PATH = w.env.PATH;
    const r = refresh(w, root);
    assert.deepEqual([r.code, r.line], [1, `the plugin's refresh to v0.7.26: ${w.account}: another refresh of this account holds ${lock}: nothing moved, run it again once it ends`]);
    assert.deepEqual(w.mutating(), []);
  } finally {
    process.env.PATH = PATH;
    other.stdin.end();
    await ended;
  }
});

// protects: #1047 C9 the updater's machine step outside an activation never refreshing the plugin, so the skew stays
test('#1047 the machine step outside an activation refreshes the plugin; under an activation (--held) it leaves it to the activation', () => {
  const w = world({ installs: [{ scope: 'project', project: 'mine', version: '0.7.25' }] });
  const root = w.product('mine');
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  const copy = copySystem(path.join(root, SYSTEM_FOLDER), { tests: false });
  for (const name of ['crontab', 'systemctl']) fs.writeFileSync(path.join(w.base, 'bin', name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, ...w.env, RT_PRODUCT_ROOT: root, RT_DEPLOYMENT: '', DISPATCH_CRONTAB: path.join(w.base, 'bin', 'crontab') };
  const machine = (...flags) => spawnSync(process.execPath, [path.join(copy, 'train/update-migrate.mjs'), '--machine', ...flags, '--from', '0.7.25', '--to', '0.7.25'], { env, encoding: 'utf8' });
  const held = machine('--held');
  assert.equal(held.status, 0, held.stdout + held.stderr);
  assert.ok(held.stdout.includes("the plugin's refresh: after the activation's record"), held.stdout);
  assert.deepEqual(versions(w), ['project mine 0.7.25']);
  const alone = machine();
  assert.equal(alone.status, 0, alone.stdout + alone.stderr);
  assert.match(alone.stdout, /the plugin's refresh to v0\.7\.26: \S+: followed v0\.7\.25 → v0\.7\.26, 1 installation/);
  assert.deepEqual(versions(w), ['project mine 0.7.26']);
});
