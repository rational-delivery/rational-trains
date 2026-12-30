import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { runner } from '../../lib/command-result.mjs';
import { accountEntries, accountsRecorded, writeAccount } from '../../lib/plugin-accounts.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { lockOf, main as refresh } from '../../lib/plugin-refresh.mjs';
import { catalog, skillsIn } from '../../lib/plugin-settings.mjs';
import { stateDbFile } from '../../lib/state-db.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { tagOf } from '../../train/dispatch-cron.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { giveBackAccounts, removalLines } from '../../train/uninstall-plugin.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uninstall-plugin-2870-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const CAT = catalog();
const SOURCE = { source: 'github', repo: 'example-owner/example-system' };
const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`;
const read = (file) => fs.readFileSync(file, 'utf8');
const json = (file) => JSON.parse(read(file));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
};
function repo(root, files) {
  write(root, files);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  return root;
}

/** A made-up machine: a product deployed as `shop`, `other` beside it when asked, and the setup's answer `user` written into two Claude accounts, the second holding `held` before it. */
function machine({ held = { theme: 'dark' }, other = false } = {}) {
  const where = fs.mkdtempSync(path.join(dir, 'm-'));
  const home = path.join(where, 'home');
  const root = repo(path.join(where, 'product'), { '.gitignore': 'rational-trains.env\n', 'app.js': 'product\n' });
  write(root, { 'rational-trains.env': 'RT_DEPLOYMENT=shop\n' });
  let crontab = ['shop', ...(other ? ['other'] : [])].map((name) => `4-59/20 * * * * '${path.join(where, `rt-dispatcher-${name}`)}/rational-trains/train/dispatch.sh' --tick >> /dev/null 2>&1  ${tagOf(name)}\n`).join('');
  const accounts = ['.claude', '.claude-work'].map((n) => path.join(home, n));
  const files = accounts.map((a) => path.join(a, 'settings.json'));
  write(accounts[0], { 'settings.json': pretty({ model: 'opus' }) });
  write(accounts[1], { 'settings.json': pretty(held) });
  const setUp = () => accounts.forEach((folder) => writeAccount({ home, folder, entriesOf: (value) => accountEntries(value, SOURCE.repo, skillsIn(systemRoot()), CAT), writer: 'the setup' }));
  setUp();
  const env = { PATH: process.env.PATH, HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,work=~/.claude-work', TMUX_TMPDIR: path.join(where, 'tmux') };
  const said = [];
  const run = (cmd, args, o) => {
    if (cmd === 'git') return runner(cmd, args, o);
    if (cmd !== 'crontab') return { status: 1, stdout: '', stderr: 'nothing on the stand-in\n', error: null };
    if (args[0] === '-') crontab = o.input;
    return { status: 0, stdout: args[0] === '-l' ? crontab : '', stderr: '', error: null };
  };
  const m = { where, home, root, accounts, files, env, said, setUp, installed: [], text: () => said.join('\n'), record: () => accountsRecorded(home) };
  m.go = (...args) => (said.length = 0, uninstall(['--root', root, ...args], { env, home, run, say: (l) => said.push(l), list: () => ({ status: 0, stdout: JSON.stringify(m.installed), stderr: '', error: null }) }));
  /** What the run says of the accounts' settings. */
  m.about = () => said.map((l) => l.trim()).filter((l) => l.includes("the plugin's entries the setup wrote") || l.startsWith('kept in ') || /^[+-] (?:enabledPlugins|extraKnown|skillOver)/.test(l));
  return m;
}

// protects: a removal that leaves the plugin on with its overrides hiding skills in an account, or touches a key of the person's (integration)
test("[2870-96db95] the last deployment's uninstall takes the setup's lines out of every account, the other keys byte for byte, an empty container of theirs too; the dry run says the same and writes nothing", () => {
  const held = { model: 'opus', permissions: { allow: ['Bash(npm test)'] }, skillOverrides: { mine: 'name-only' }, enabledPlugins: {}, extraKnownMarketplaces: { theirs: { source: { source: 'github', repo: 'a/b' } } } };
  const m = machine({ held });
  m.setUp();
  const [written, record] = [m.files.map(read), m.record()];
  assert.notEqual(written[1], pretty(held));
  assert.equal(m.go('--dry-run'), 0, m.text());
  assert.deepEqual([m.files.map(read), m.record()], [written, record]);
  const dry = m.about();
  assert.ok(dry.includes(`- enabledPlugins.${CAT.key}: true`), dry.join('\n'));
  assert.equal(m.go(), 0, m.text());
  assert.deepEqual(m.about(), dry.map((l) => l.replace(/^would take /, 'took ')));
  assert.equal(read(m.files[1]), pretty(held));
  assert.equal(read(m.files[0]), pretty({ model: 'opus' }));
  assert.deepEqual(m.record(), {});
});

// protects: a person's own setting taken out or written over, or left with no word of it (integration)
test("[2870-e87217] a value the setup replaced is given back; one changed since, one there before and one no record names are kept and said", () => {
  const before = { theme: 'dark', skillOverrides: { factory: 'off', 'rt-setup': 'name-only' }, enabledPlugins: { [CAT.key]: false } };
  const m = machine({ held: before });
  const value = json(m.files[1]);
  value.skillOverrides['train-groom'] = 'name-only';
  delete value.skillOverrides['train-review'];
  write(m.accounts[1], { 'settings.json': pretty(value) });
  const third = path.join(m.home, '.claude-third');
  m.env.RT_CLAUDE_ACCOUNTS += ',third=~/.claude-third';
  const theirs = pretty({ enabledPlugins: { [CAT.key]: true }, extraKnownMarketplaces: { [CAT.marketplace]: { source: SOURCE } } });
  write(third, { 'settings.json': theirs });
  assert.equal(m.go(), 0, m.text());
  assert.deepEqual(json(m.files[1]), { ...before, skillOverrides: { ...before.skillOverrides, 'train-groom': 'name-only' } });
  assert.equal(read(path.join(third, 'settings.json')), theirs);
  const about = m.about();
  for (const line of [
    `+ enabledPlugins.${CAT.key}: false (was true)`,
    `kept in ${m.files[1]}, changed since the setup wrote it: skillOverrides.train-groom`,
    `kept in ${m.files[1]}, which the setup did not write: skillOverrides.factory`,
    `kept in ${third}/settings.json, which the setup did not write: extraKnownMarketplaces.${CAT.marketplace}, enabledPlugins.${CAT.key}`,
  ]) assert.ok(about.includes(line), `${line}\n${about.join('\n')}`);
});

// protects: a settings file that does not parse written over, or one bad account leaving the others' lines in (integration)
test("an account whose settings do not parse is left as it is with its record, named, and the others are given back", () => {
  const m = machine();
  write(m.accounts[1], { 'settings.json': '{ "theme": ' });
  assert.equal(m.go(), 1, m.text());
  assert.ok(m.text().includes(`FAILED: the plugin's entries the setup wrote stay (${m.files[1]} does not parse as a JSON object`), m.text());
  assert.equal(read(m.files[1]), '{ "theme": ');
  assert.ok(!read(m.files[0]).includes(CAT.key));
  assert.deepEqual(Object.keys(m.record()), [m.accounts[1]]);
});

// protects: an update's refresh making the setup's entry look like the person's, so the uninstall leaves it (integration)
test("[2870-f2fa8a] set up, refreshed to a newer plugin, then uninstalled: each account's first settings come back", () => {
  const held = { theme: 'dark', enabledPlugins: { [CAT.key]: false }, extraKnownMarketplaces: { [CAT.marketplace]: { source: { ...SOURCE, ref: 'v0.8.13' } } } };
  const m = machine({ held });
  const versions = new Map();
  const claude = (args, { env }) => {
    const account = env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude');
    const words = args.join(' ');
    const at = versions.get(account) ?? '0.8.14';
    if (words.startsWith('plugin marketplace add')) {
      const [repo, ref] = args[3].split('@');
      versions.set(account, ref.slice(1));
      write(account, { 'plugins/known_marketplaces.json': JSON.stringify({ [CAT.marketplace]: { source: { source: 'github', repo, ref } } }) });
    }
    return { status: 0, stdout: words === 'plugin list --json' ? JSON.stringify([{ id: CAT.key, scope: 'user', version: at, enabled: true }]) : '', stderr: '' };
  };
  for (const a of m.accounts) write(a, { 'plugins/known_marketplaces.json': JSON.stringify({ [CAT.marketplace]: { source: SOURCE } }) });
  const said = [];
  assert.equal(refresh(['--refresh', '--root', m.root, '--to', '0.9.0'], { env: m.env, claude, tagged: () => true, waitMs: 0, say: (l) => said.push(l) }), 0, said.join('\n'));
  assert.equal(json(m.files[1]).extraKnownMarketplaces[CAT.marketplace].source.ref, 'v0.9.0', said.join('\n'));
  assert.equal(m.go(), 0, m.text());
  assert.equal(read(m.files[1]), pretty(held));
  assert.ok(!read(m.files[0]).includes(CAT.marketplace), m.text());
});

// protects: the plugin taken from another product of the machine by the first uninstall (integration)
test("[2870-ae80b9] with another deployment, or another project whose settings turn the plugin on, the entries stay and the user is named; a checkout of this product and an account's own folder are none", () => {
  const on = pretty({ enabledPlugins: { [CAT.key]: true } });
  for (const other of [true, false]) {
    const m = machine({ other });
    const project = other ? null : repo(path.join(m.where, 'their-project'), { '.claude/settings.json': on });
    const checkout = path.join(m.where, 'second-checkout');
    git(m.root, 'worktree', 'add', '-q', '--detach', checkout);
    write(checkout, { '.claude/settings.json': on });
    write(m.home, { '.claude.json': JSON.stringify({ projects: Object.fromEntries([m.home, m.root, checkout, `${m.home}/gone`, ...(project ? [project] : [])].map((p) => [p, {}])) }) });
    const line = `kept: the plugin's entries the setup wrote into ${m.files.join(', ')}, still used by ${project ?? 'the deployment other'}`;
    const [written, record] = [read(m.files[1]), m.record()];
    for (const args of [['--dry-run'], []]) {
      assert.equal(m.go(...args), 0, m.text());
      assert.deepEqual(m.about(), [line], m.text());
    }
    assert.deepEqual([read(m.files[1]), json(m.files[0]).enabledPlugins[CAT.key], m.record()], [written, true, record]);
  }
});

// protects: a printed command that names a scope the plugin is not at, or takes the plugin another product still uses (integration)
test('[2870-f1d96a] each printed removal names the scope and the account the plugin was found at; a user scope still in use gets none', () => {
  for (const other of [false, true]) {
    const m = machine({ other });
    const entry = { id: CAT.key, scope: 'user', enabled: true };
    m.installed = [entry, { ...entry, scope: 'project', projectPath: m.root }];
    write(m.accounts[1], { 'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: { [CAT.key]: [{ scope: 'user', installPath: '/x' }] } }) });
    assert.equal(m.go(), 0, m.text());
    const at = m.said.indexOf(`Then the plugin in the Claude account ${m.accounts[0]}, which this command never removes (from your own terminal):`);
    assert.equal(m.said[at + 1], `  cd ${m.root} && claude plugin uninstall ${CAT.key} --scope project`, m.text());
    const work = m.said.indexOf(`The plugin in the Claude account ${m.accounts[1]} too:`);
    const kept = (dir) => `  Kept: the plugin installed at user scope in ${dir}, still used by the deployment other.`;
    assert.deepEqual([m.said[at + 2], m.said[work + 1]], other ? m.accounts.map(kept) : [`  claude plugin uninstall ${CAT.key} --scope user`, `  CLAUDE_CONFIG_DIR=${m.accounts[1]} claude plugin uninstall ${CAT.key} --scope user`]);
    assert.equal(m.said.includes(`  claude plugin marketplace remove ${CAT.marketplace}`), !other);
  }
  const m = machine();
  assert.equal(m.go(), 0, m.text());
  assert.ok(m.said.includes(`  ${m.accounts[0]} has no installation of it for this product.`), m.text());
  assert.ok(!m.text().includes('claude plugin uninstall'), 'found nowhere: no command');
});

// protects: a schedule that is not read taken for no deployment left, so the command for the whole account is printed (integration)
test('a schedule or a record that is not read counts as in use: nothing is taken, and no user-scope command is printed', () => {
  const o = { root: dir, home: dir, env: { HOME: dir }, accounts: {}, cat: CAT };
  const list = () => ({ status: 0, stdout: JSON.stringify([{ id: CAT.key, scope: 'user' }]), stderr: '', error: null });
  const lines = removalLines({ ...o, list, run: () => ({ status: 1, stdout: '', stderr: 'no answer', error: null }) });
  assert.ok(lines.includes(`  Kept: the plugin installed at user scope in ${dir}/.claude, still used by what this machine's schedule names, which is not read.`), lines.join('\n'));
  assert.ok(!lines.join('\n').includes('--scope user'));

  const m = machine();
  const db = new DatabaseSync(stateDbFile(m.home));
  db.exec("UPDATE state SET value = '{'");
  db.close();
  const written = m.files.map(read);
  assert.equal(m.go('--dry-run'), 0);
  assert.match(m.text(), /FAILED: what the setup wrote into the Claude accounts for the plugin is not read \(.+\), so it stays/);
  assert.deepEqual(m.files.map(read), written);
});

// protects: a project known only beside a linked ~/.claude missed, so the entries it uses are taken (integration)
test('an account reached by a link is still the default one: the projects it opened keep its entries', () => {
  const m = machine();
  const profile = path.join(m.where, 'profile');
  fs.renameSync(m.accounts[0], profile);
  fs.symlinkSync(profile, m.accounts[0]);
  const project = repo(path.join(m.where, 'their-project'), { '.claude/settings.json': pretty({ enabledPlugins: { [CAT.key]: true } }) });
  write(m.home, { '.claude.json': pretty({ projects: { [project]: {} } }) });
  const written = m.files.map(read);
  assert.equal(m.go(), 0, m.text());
  assert.deepEqual(m.files.map(read), written);
  assert.ok(m.text().includes(`still used by ${project}`), m.text());
});

// protects: a refresh that runs during the removal putting the entries back after their record is gone (integration)
test('while a refresh of an account runs its entries and their record stay, said as a failure; once it ends they go, and the lock with them', () => {
  const m = machine();
  const written = m.files.map(read);
  const record = m.record();
  const lock = lockOf(m.home, m.accounts[0]);
  const give = () => (m.said.length = 0, giveBackAccounts({ root: m.root, home: m.home, env: m.env, dry: false, schedule: '', say: (l) => m.said.push(l), accounts: { value: m.env.RT_CLAUDE_ACCOUNTS }, cat: CAT, system: systemRoot(), waitMs: 50 }));
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const fd = tryHold(lock);
  assert.equal(give(), true);
  assert.ok(m.text().includes(`FAILED: the plugin's entries the setup wrote stay (an update of the plugin runs in ${m.accounts[0]}`), m.text());
  assert.equal(read(m.files[0]), written[0]);
  assert.deepEqual(m.record(), { [m.accounts[0]]: record[m.accounts[0]] }, 'the other account is given back');
  fs.closeSync(fd);
  assert.equal(give(), false, m.text());
  assert.deepEqual([read(m.files[0]), m.record(), fs.existsSync(path.dirname(lock))], [pretty({ model: 'opus' }), {}, false]);
});

// protects: a removal ended red over an account the setup never wrote into (integration)
test('an account with no record whose settings do not parse is kept and said, and the uninstall ends well', () => {
  const m = machine();
  const third = path.join(m.home, '.claude-third');
  write(third, { 'settings.json': '{ "theme": "dark", }' });
  m.env.RT_CLAUDE_ACCOUNTS += ',third=~/.claude-third';
  assert.equal(m.go(), 0, m.text());
  assert.match(m.text(), /kept: the plugin's entries in \S+\.claude-third, if any, which the setup did not write \(/);
  assert.equal(read(path.join(third, 'settings.json')), '{ "theme": "dark", }');
  assert.deepEqual(m.record(), {}, 'the accounts it did write into are given back');
});
