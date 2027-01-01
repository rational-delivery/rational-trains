import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { activeMarker } from '../lib/round-loader.mjs';
import { conductorsDir, stateDir, stateRoot, OLD_CACHES } from '../../lib/files.mjs';
import { admissionsDir } from '../../lib/plugin-version.mjs';
import { AFTER_LOG, REFRESH_LOG } from '../../lib/session-hook.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { machineFile, main as telemetry, outboxDir } from '../../quality/telemetry.mjs';
import { telemetryLine } from '../../train/ingest.mjs';
import { copyDir, COPIED, entryCommand, MARK } from '../../lib/session-hook-install.mjs';
import { MARKER, OLD_MARKER } from '../../lib/skill-pointers.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { runner } from '../../lib/command-result.mjs';
import { CHANGELOG_START, main as bootstrap } from '../../train/setup/bootstrap.mjs';
import { labelled, readManifest, systemText } from '../../train/setup/templates.mjs';
import { TEMPLATE_DIR } from '../../lib/issue-templates.mjs';
import { installTw, twPlaces } from '../../train/machine.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { BRANCH, main as uninstall } from '../../train/uninstall.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uninstall-436-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ROUNDS_MARKER = path.basename(activeMarker());

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
};
const read = (file) => fs.readFileSync(file, 'utf8');

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
write(SYSTEM, { VERSION: '0.1.0\n', 'CHANGELOG.md': `${CHANGELOG_START}\n## 0.1.0 — 2026-11-01\n\n- **First** (#1).\n` });
git(SYSTEM, 'init', '-q', '-b', 'main');
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', '0.1.0');
git(SYSTEM, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');

const CONF = 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRODUCT_LABEL=example-product\n';
const HANDMADE = 'labels: example-product\nthe product edited this one\n';

function repo(where, name, files) {
  const root = path.join(where, name);
  write(root, files);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'remote', 'add', 'origin', `https://github.com/example-owner/${name}.git`);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', name);
  return root;
}

/** A product with a 0.7.8 copy (no update.mjs), deployed here as `shop`, beside a second deployment `other` when asked. */
/** `old`: what a copy from before #494 left beside the new names, its worktree, copies, timer and settings. */
function machine({ other = false, old = false } = {}) {
  const where = fs.mkdtempSync(path.join(dir, 'm-'));
  const home = path.join(where, 'home');
  const sys = readManifest(systemRoot());
  const root = repo(where, 'example-product', {
    'app.js': 'product\n',
    '.gitignore': 'rational-trains.env\n',
    'rational-trains/VERSION': '0.7.8\n',
    'rational-trains/train/dispatch.sh': '#!/bin/sh\n',
    'rational-trains/skills/train-review/SKILL.md': '---\nname: train-review\ndescription: x\n---\n',
    'rational-trains.copy': 'source example-owner/example-system\n',
    'rational-trains.env.example': 'RT_DEPLOYMENT=\n',
    'rational-trains.product.conf': CONF,
    '.claude/skills/train-review/SKILL.md': 'the copy\n',
    '.claude/skills/mine/SKILL.md': "the product's own\n",
    [`${TEMPLATE_DIR}/autopilot-train.md`]: labelled(systemText('autopilot-train.md', sys), 'example-product'),
    [`${TEMPLATE_DIR}/ambulance-train.md`]: HANDMADE,
  });
  write(root, { 'rational-trains.env': 'RT_DEPLOYMENT=shop\n' });
  const wt = path.join(where, 'rt-dispatcher-shop');
  git(root, 'worktree', 'add', '-q', '--detach', wt);
  const lines = [`4-59/20 * * * * '${wt}/rational-trains/train/dispatch.sh' --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment shop`, '0 5 * * * echo the person own line'];
  if (other) {
    const o = repo(where, 'other-product', { 'rational-trains.product.conf': CONF, 'rational-trains/skills/train-review/SKILL.md': '---\nname: train-review\ndescription: the other\n---\n', 'rational-trains/train/dispatch.sh': '#!/bin/sh\n' });
    write(o, { 'rational-trains.env': 'RT_DEPLOYMENT=other\nRT_PRIMARY_FOLLOWS_MAIN=yes\n' });
    lines.push(`4-59/20 * * * * '${o}/rational-trains/train/dispatch.sh' --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment other`);
  }
  const cron = path.join(where, 'crontab.txt');
  write(where, { 'crontab.txt': `${lines.join('\n')}\n`, 'bin/crontab': '#!/bin/sh\nif [ "$1" = -l ]; then cat "$CRONFILE"; else cat > "$CRONFILE"; fi\n' });
  fs.chmodSync(path.join(where, 'bin/crontab'), 0o755);
  const state = stateDir(home, 'shop');
  write(state, { 'heartbeat-12.json': '{}', 'heartbeat-11.done.json': '{}', 'todo-written.json': '{}', 'pending-names.json': '{}', 'update-migrations.json': '{}', [ROUNDS_MARKER]: '{}', 'notes.txt': 'not ours to remove\n' });
  const db = new DatabaseSync(path.join(state, 'journal.db'));
  db.exec("CREATE TABLE rides (car TEXT); INSERT INTO rides VALUES ('seeded')");
  db.close();
  write(home, { '.local/lib/rt-train/shop/watchdog.sh': '#!/bin/sh\n', '.config/systemd/user/timers.target.wants/rt-train-watchdog@shop.timer': '','.claude/skills/train-review/SKILL.md': `---\nname: train-review\n---\n${MARKER}\n`, '.claude/skills/userskill/SKILL.md': 'mine\n' });
  if (old) {
    git(root, 'worktree', 'add', '-q', '--detach', path.join(where, `${OLD_MACHINE_NAMES.dispatcher}-shop`));
    write(home, { [`.local/lib/${OLD_MACHINE_NAMES.dir}/shop/watchdog.sh`]: '#!/bin/sh\n', [`.config/systemd/user/timers.target.wants/${OLD_MACHINE_NAMES.watchdog}@shop.timer`]: '', [`.config/${OLD_MACHINE_NAMES.dir}/dispatch-shop.env`]: 'DISPATCH_CONDUCTOR_EFFORT=high\n', '.config/rt-train/dispatch-shop.env': 'DISPATCH_CONDUCTOR_EFFORT=high\n' });
  }
  for (const f of COPIED) write(copyDir(home), { [f]: read(path.join(systemRoot(), f)) });
  const user = { matcher: 'startup', hooks: [{ type: 'command', command: 'echo mine' }] };
  const ours = { matcher: 'startup|resume', hooks: [{ type: 'command', command: entryCommand(copyDir(home)) }] };
  write(home, { '.claude/settings.json': JSON.stringify({ theme: 'dark', hooks: { SessionStart: [user, ours] } }) });
  const ran = [];
  const env = { PATH: process.env.PATH, HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude', DISPATCH_CRONTAB: path.join(where, 'bin/crontab'), TMUX_TMPDIR: path.join(where, 'tmux') };
  const said = [];
  const none = { status: 1, stdout: '', stderr: 'no server running on the stand-in\n', error: null };
  const m = { root, home, wt, state, cron, ran, said, env, systemctl: null, tmux: () => none, gh: () => none, asked: [], text: () => said.join('\n') };
  const run = (cmd, args, opts = {}) => {
    if (cmd === 'tmux' || cmd === 'gh') return (m.asked.push([cmd, ...args].join(' ')), m[cmd](args));
    if (cmd !== 'systemctl') return runner(cmd, args, { ...opts, env: { ...opts.env, CRONFILE: cron } });
    const r = m.systemctl?.() ?? { status: 0, stdout: '', stderr: '', error: null };
    ran.push([cmd, ...args]);
    if (r.status === 0) fs.rmSync(path.join(home, '.config/systemd/user/timers.target.wants', args.at(-1)), { force: true });
    return r;
  };
  m.go = (...args) => uninstall(['--root', root, ...args], { env, home, run, say: (l) => said.push(l), system: m.system, list: m.list });
  return m;
}

const hooks = (home) => JSON.parse(read(path.join(home, '.claude/settings.json'))).hooks?.SessionStart ?? [];
const journal = (state) => {
  const db = new DatabaseSync(path.join(state, 'journal.db'));
  try {
    return db.prepare('SELECT car FROM rides').all().map((r) => r.car);
  } finally {
    db.close();
  }
};

// protects: [2865-c55a8e] a 0.7.8 install leaves the machine and the repository, the journal, the product file and a person's skills kept, and bootstrap takes it again
test('a 0.7.8 install is uninstalled and bootstrapped again with no step guessed, the pointers gone from every folder', async () => {
  const m = machine();
  m.env.RT_CLAUDE_ACCOUNTS = 'main=~/.claude,family=~/.claude-family';
  for (const f of ['.claude', '.claude-family', '.agents']) write(path.join(m.home, f, 'skills'), { 'train-groom/SKILL.md': MARKER, 'factory/SKILL.md': OLD_MARKER, 'userskill/SKILL.md': 'mine\n' });
  assert.equal(m.go(), 0, m.text());
  assert.equal(git(m.root, 'symbolic-ref', '--short', 'HEAD'), BRANCH);
  assert.equal(git(m.root, 'status', '--porcelain'), '');
  const gone = git(m.root, 'diff', '--name-only', 'main', 'HEAD').split('\n');
  for (const rel of ['rational-trains/VERSION', 'rational-trains.copy', 'rational-trains.env.example', '.claude/skills/train-review/SKILL.md', `${TEMPLATE_DIR}/autopilot-train.md`]) assert.ok(gone.includes(rel), rel);
  for (const rel of ['rational-trains.product.conf', '.claude/skills/mine/SKILL.md', `${TEMPLATE_DIR}/ambulance-train.md`, 'rational-trains.env', 'app.js']) assert.ok(fs.existsSync(path.join(m.root, rel)), rel);
  assert.deepEqual([path.join(m.root, 'rational-trains'), m.wt].filter((f) => fs.existsSync(f)), []);
  assert.equal(read(m.cron), '0 5 * * * echo the person own line\n');
  assert.deepEqual(m.ran, [['systemctl', '--user', 'disable', '--now', 'rt-train-watchdog@shop.timer']]);
  assert.ok(!fs.existsSync(path.join(m.home, '.local/lib/rt-train/shop')));
  assert.deepEqual(fs.readdirSync(m.state).sort(), ['install.json', 'journal.db', 'notes.txt']);
  assert.match(read(path.join(m.state, 'install.json')), /"removed":"\d{4}-/, '#674: the next install under the name starts clean');
  assert.deepEqual(journal(m.state), ['seeded']);
  assert.deepEqual(hooks(m.home).map((g) => g.hooks[0].command), ['echo mine'], 'the marked entry removed, the person own kept');
  assert.ok(!fs.existsSync(copyDir(m.home)));
  assert.deepEqual(['.claude', '.claude-family', '.agents'].map((f) => fs.readdirSync(path.join(m.home, f, 'skills'))), [['userskill'], ['userskill'], ['userskill']]);

  const said = [];
  const io = { say: (l) => said.push(l), gh: (args) => (args[0] === 'label' ? '[]' : ''), tty: false, ask: async () => false, run: () => ({ status: 0 }) };
  assert.equal(await bootstrap(['--root', m.root, '--source', 'example-owner/example-system', '--from', SYSTEM, '--to', 'v0.1.0'], { io }), 0, said.join('\n'));
  assert.equal(read(path.join(m.root, 'rational-trains/VERSION')), '0.1.0\n');
  assert.equal(read(path.join(m.root, 'rational-trains.product.conf')), `${CONF}RT_SYSTEM_REPO=none\n`, '#2061: the reinstall keeps the items in the product');
  assert.deepEqual(journal(m.state), ['seeded']);
});

// protects: a machine an update left with both names loses both (#494)
test('the names from before #494 go with the new ones: both worktrees, both timers, both copies, both settings files', () => {
  const m = machine({ old: true });
  assert.equal(m.go(), 0, m.text());
  const where = path.dirname(m.wt);
  for (const gone of [m.wt, path.join(where, `${OLD_MACHINE_NAMES.dispatcher}-shop`), path.join(m.home, '.local/lib/rt-train/shop'), path.join(m.home, `.local/lib/${OLD_MACHINE_NAMES.dir}/shop`), path.join(m.home, '.config/rt-train/dispatch-shop.env'), path.join(m.home, `.config/${OLD_MACHINE_NAMES.dir}/dispatch-shop.env`)]) assert.ok(!fs.existsSync(gone), gone);
  assert.deepEqual(m.ran, [['systemctl', '--user', 'disable', '--now', 'rt-train-watchdog@shop.timer'], ['systemctl', '--user', 'disable', '--now', `${OLD_MACHINE_NAMES.watchdog}@shop.timer`]]);
});

test('a second deployment keeps its schedule line, the hook entry and its pointers', () => {
  const m = machine({ other: true });
  assert.equal(m.go(), 0, m.text());
  assert.match(read(m.cron), /deployment other/);
  assert.doesNotMatch(read(m.cron), /deployment shop/);
  assert.deepEqual(hooks(m.home).map((g) => g.hooks[0].command.includes(MARK)), [false, true]);
  assert.ok(fs.existsSync(copyDir(m.home)));
  assert.match(read(path.join(m.home, '.claude/skills/train-review/SKILL.md')), /^description: \(pointer\) the other$/m);
  assert.ok(fs.existsSync(path.join(m.home, '.claude/skills/userskill/SKILL.md')));
});

test('a dry run writes nothing, and a running train refuses before any write', () => {
  const m = machine();
  const head = git(m.root, 'rev-parse', 'HEAD');
  const cron = read(m.cron);
  assert.equal(m.go('--dry-run'), 0, m.text());
  assert.match(m.text(), /would remove the dispatcher's schedule line/);
  assert.match(m.text(), /- rational-trains\.copy/);
  assert.ok(m.said.some((l) => l.includes(`from ${m.state}: `) && l.includes(ROUNDS_MARKER)), `#1807: the dry run names the rounds marker beside the other disposable files\n${m.text()}`);
  assert.ok(fs.existsSync(path.join(m.state, ROUNDS_MARKER)));
  assert.equal(git(m.root, 'rev-parse', 'HEAD'), head);
  assert.equal(read(m.cron), cron);
  assert.ok(fs.existsSync(m.wt) && fs.existsSync(copyDir(m.home)));
  write(m.state, { 'dispatch-lock.json': '{"train":7}' });
  assert.equal(m.go(), 3, m.text());
  assert.equal(read(m.cron), cron);
  assert.equal(git(m.root, 'symbolic-ref', '--short', 'HEAD'), 'main');
});

test('a shared step that fails still commits and reports, and a rerun finishes the hook and pointers', () => {
  const m = machine();
  m.env.RT_CLAUDE_ACCOUNTS = 'not a list';
  assert.equal(m.go(), 1, m.text());
  m.env.RT_CLAUDE_ACCOUNTS = 'main=~/.claude';
  assert.match(m.text(), /removed the dispatcher's worktree[\s\S]*FAILED: the session hook and skill pointers[\s\S]*committed on rational-trains\/uninstall/);
  assert.equal(hooks(m.home).length, 2);
  assert.equal(m.go(), 0, m.text());
  assert.deepEqual(hooks(m.home).map((g) => g.hooks[0].command), ['echo mine']);
  assert.ok(!fs.existsSync(path.join(m.home, '.claude/skills/train-review')));
});

test('--remove-product removes the product file too', () => {
  const m = machine();
  assert.equal(m.go('--remove-product'), 0, m.text());
  assert.ok(!fs.existsSync(path.join(m.root, 'rational-trains.product.conf')));
});

// protects: #580 C7, a branch this run did not create keeps its unmerged commits
test('an existing uninstall branch is refused with --remove-product and survives a failed switch -c', () => {
  const m = machine();
  assert.equal(m.go(), 0, m.text());
  git(m.root, 'switch', '-q', 'main');
  git(m.root, 'merge', '-q', '--ff-only', BRANCH);
  git(m.root, 'switch', '-q', BRANCH);
  git(m.root, 'commit', '-q', '--allow-empty', '-m', 'unmerged');
  git(m.root, 'switch', '-q', 'main');
  const mine = git(m.root, 'rev-parse', BRANCH);
  assert.equal(m.go('--remove-product'), 2, m.text());
  assert.match(m.text(), /the branch rational-trains\/uninstall is there already/);
  assert.equal(git(m.root, 'rev-parse', BRANCH), mine);

  const r = machine();
  r.systemctl = () => {
    const sha = git(r.root, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'made meanwhile');
    git(r.root, 'update-ref', `refs/heads/${BRANCH}`, sha);
  };
  assert.equal(r.go(), 1, r.text());
  assert.match(r.text(), /git switch failed/);
  assert.equal(git(r.root, 'log', '-1', '--format=%s', BRANCH), 'made meanwhile');
  assert.equal(git(r.root, 'symbolic-ref', '--short', 'HEAD'), 'main');
});

// protects: #580 C8, a rerun after the watchdog step threw still removes the watchdog and the state
test('a rerun after a watchdog failure removes the watchdog and the state', () => {
  const m = machine();
  m.systemctl = () => {
    throw new Error('bootout: unexpected status 5');
  };
  assert.equal(m.go(), 1, m.text());
  assert.match(m.text(), /FAILED: the machine side/);
  assert.ok(!fs.existsSync(m.wt));
  m.systemctl = null;
  assert.equal(m.go(), 0, m.text());
  assert.deepEqual(m.ran, [['systemctl', '--user', 'disable', '--now', 'rt-train-watchdog@shop.timer']]);
  assert.ok(!fs.existsSync(path.join(m.home, '.local/lib/rt-train/shop')));
  assert.deepEqual(fs.readdirSync(m.state).sort(), ['install.json', 'journal.db', 'notes.txt']);
  assert.deepEqual(hooks(m.home).map((g) => g.hooks[0].command), ['echo mine']);
  m.said.length = 0;
  assert.equal(m.go(), 0, m.text());
  assert.equal(m.ran.length, 1, 'a third run finds nothing there and disables nothing');

  const n = machine();
  n.systemctl = () => ({ status: 1, stdout: '', stderr: 'Failed to stop', error: null });
  n.go();
  assert.match(n.text(), /not disabled \(Failed to stop\)/);
  assert.ok(!fs.existsSync(path.join(n.home, '.local/lib/rt-train/shop')));
  n.systemctl = null;
  assert.equal(n.go(), 0, n.text());
  assert.equal(n.ran.length, 2, 'the rerun disables the timer still enabled, its copies gone');
});

// protects: #2671 the rt-node beside the first deployment's watchdog left on the machine, whose folder every deployment's is in
test("the first deployment's watchdog goes with the rt-node laid beside it", () => {
  const m = machine();
  write(m.root, { 'rational-trains.env': 'RT_PRIMARY_FOLLOWS_MAIN=no\n' });
  const files = ['watchdog.sh', 'rt-node.sh'].map((f) => path.join(m.home, '.local/lib/rt-train', f));
  for (const f of files) write(path.dirname(f), { [path.basename(f)]: '#!/bin/sh\n' });
  assert.equal(m.go('--dry-run'), 0, m.text());
  for (const f of files) assert.ok(m.said.includes(`  would remove ${f}`), m.text());
});

// protects: [2127-c3c17b] #580 L8 and #603, a line for this deployment that runs another worktree keeps that deployment's worktrees, watchdog and state, and is named with its values masked
test('a kept schedule line keeps the worktrees, the watchdog and the state', () => {
  const m = machine();
  const conductor = path.join(conductorsDir(m.home, 'shop'), '3');
  git(m.root, 'worktree', 'add', '-q', '--detach', conductor);
  fs.writeFileSync(m.cron, read(m.cron).replace(m.wt, path.join(path.dirname(m.wt), 'elsewhere')).replace("* * * * '", "* * * * RT_OWNERS=a RT_BILLING_EXPORT=p.d.t '"));
  assert.equal(m.go(), 0, m.text());
  assert.match(m.text(), /kept: the schedule's line .*\(4-59\/20 \* \* \* \* RT_OWNERS=… RT_BILLING_EXPORT=… '/);
  assert.ok(!m.text().includes('p.d.t'), m.text());
  assert.ok(fs.existsSync(conductor) && !m.text().includes(conductor), m.text());
  assert.match(read(m.cron), /deployment shop/);
  assert.ok(!fs.existsSync(m.wt));
  assert.deepEqual(m.ran, []);
  assert.ok(fs.existsSync(path.join(m.home, '.local/lib/rt-train/shop/watchdog.sh')));
  assert.deepEqual(fs.readdirSync(m.state).sort(), ['conductors', 'heartbeat-11.done.json', 'heartbeat-12.json', 'journal.db', 'notes.txt', 'pending-names.json', ROUNDS_MARKER, 'todo-written.json', 'update-migrations.json']);
});

// protects: #580 L9 and #641 C2, an account folder named only in the product's env file or the deployment's own settings file is cleaned
test("an extra account folder named only in the product's env file or the deployment's settings file is cleaned", () => {
  const accounts = 'RT_CLAUDE_ACCOUNTS=main=~/.claude,family=~/.claude-family\n';
  for (const own of [false, true]) {
    const m = machine();
    delete m.env.RT_CLAUDE_ACCOUNTS;
    const file = path.join(m.home, '.config/rt-train/dispatch-shop.env');
    if (own) write(path.dirname(file), { [path.basename(file)]: accounts });
    else fs.writeFileSync(path.join(m.root, 'rational-trains.env'), `RT_DEPLOYMENT=shop\n${accounts}`);
    const family = path.join(m.home, '.claude-family');
    const ours = { matcher: 'startup|resume', hooks: [{ type: 'command', command: entryCommand(copyDir(m.home)) }] };
    write(family, { 'settings.json': JSON.stringify({ hooks: { SessionStart: [ours] } }), 'skills/train-review/SKILL.md': `---\nname: train-review\n---\n${MARKER}\n` });
    assert.equal(m.go(), 0, m.text());
    assert.deepEqual(JSON.parse(read(path.join(family, 'settings.json'))).hooks?.SessionStart ?? [], [], `own: ${own}`);
    assert.ok(!fs.existsSync(path.join(family, 'skills/train-review')), `own: ${own}`);
    assert.ok(!fs.existsSync(file));
  }
});

// protects: #641 C1, a linked checkout given as --root, a car's or the dispatcher's, is kept and takes the commit
test('a car or dispatcher worktree given as --root is kept, and the commit lands in it', () => {
  for (const which of ['car', 'dispatcher']) {
    const m = machine();
    const where = path.dirname(m.root);
    git(where, 'init', '-q', '--bare', '-b', 'main', path.join(where, 'origin.git'));
    git(m.root, 'remote', 'set-url', 'origin', path.join(where, 'origin.git'));
    git(m.root, 'push', '-q', 'origin', 'main');
    const at = which === 'car' ? path.join(where, 'shop-wt-5') : m.wt;
    if (which === 'car') git(m.root, 'worktree', 'add', '-q', '--detach', at);
    assert.equal(m.go('--root', at), 0, m.text());
    assert.ok(fs.existsSync(at), m.text());
    assert.match(m.text(), new RegExp(`kept: the ${which === 'car' ? 'worktree' : "dispatcher's worktree"} ${at}, it is the --root this uninstall runs on`));
    assert.equal(git(at, 'symbolic-ref', '--short', 'HEAD'), BRANCH);
  }
});

// protects: #641 L4, a template from the copy era holds the product's own lines, so the uninstall keeps it
test('a copy-era template is kept', () => {
  const m = machine();
  write(m.root, { [`${TEMPLATE_DIR}/ambulance-train.md`]: read(path.join(systemRoot(), 'ci/test/fixtures/copy-era-606/ambulance-train.md')) });
  git(m.root, 'commit', '-qam', 'copy era');
  assert.equal(m.go(), 0, m.text());
  const gone = git(m.root, 'diff', '--name-only', 'main', 'HEAD').split('\n');
  assert.ok(gone.includes(`${TEMPLATE_DIR}/autopilot-train.md`) && !gone.includes(`${TEMPLATE_DIR}/ambulance-train.md`), gone.join('\n'));
});

test('bootstrap over a copy with no update.mjs names an uninstall that exists; with one, update.mjs', async () => {
  const m = machine();
  const said = [];
  const io = { say: (l) => said.push(l), gh: () => '', tty: false, ask: async () => false, run: () => ({ status: 0 }) };
  assert.equal(await bootstrap(['--root', m.root, '--to', 'v0.1.0'], { io }), 2);
  const named = /node (\S+uninstall\.mjs) --root /.exec(said.join('\n'));
  assert.ok(named && fs.existsSync(named[1]), said.join('\n'));
  write(m.root, { 'rational-trains/train/update.mjs': '' });
  git(m.root, 'add', '-A');
  git(m.root, 'commit', '-qm', 'newer');
  said.length = 0;
  assert.equal(await bootstrap(['--root', m.root, '--to', 'v0.1.0'], { io }), 2);
  assert.match(said.join('\n'), /update with node rational-trains\/train\/update\.mjs/);
});

// protects: #603, the deployment's worktrees go, but one with an unpushed commit, a change, a process or a kept worktree inside stays, named
test("the deployment's conductor and car worktrees go, unless something in them is not saved", async () => {
  const m = machine();
  const where = path.dirname(m.root);
  git(where, 'init', '-q', '--bare', '-b', 'main', path.join(where, 'origin.git'));
  git(m.root, 'remote', 'set-url', 'origin', path.join(where, 'origin.git'));
  git(m.root, 'push', '-q', 'origin', 'main');
  const conductors = conductorsDir(m.home, 'shop');
  const [three, four, sandbox] = [path.join(conductors, '3'), path.join(conductors, '4'), path.join(conductors, '4', '.claude', 'worktrees', 'agent-abc123')];
  const car = (n) => path.join(where, `shop-wt-${n}`);
  for (const at of [three, four, sandbox, car(6), car(7), car(8), car('closeout-12'), path.join(where, 'elsewhere-wt-9'), path.join(where, 'shop-wt-north-wt-3'), car('hotfix')]) git(m.root, 'worktree', 'add', '-q', '--detach', at);
  git(m.root, 'worktree', 'add', '-q', '-b', 'fix/2', car(2));
  write(sandbox, { 'unsaved.txt': 'work\n' });
  git(car(6), 'commit', '-q', '--allow-empty', '-m', 'not pushed');
  write(car(7), { 'new.txt': 'x\n' });
  const busy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { cwd: car(8), stdio: 'ignore' });
  await once(busy, 'spawn');
  try {
    assert.equal(m.go('--dry-run'), 0, m.text());
    assert.ok(m.said.includes(`  would remove the worktree ${three}`) && fs.existsSync(three), m.text());
    m.said.length = 0;
    assert.equal(m.go(), 0, m.text());
  } finally {
    busy.kill();
  }
  for (const gone of [three, car(2), car('closeout-12')]) assert.ok(m.said.includes(`  removed the worktree ${gone}`) && !fs.existsSync(gone), gone);
  const kept = (at, why) => assert.ok(m.said.some((l) => l.startsWith(`  kept: the worktree ${at}, `) && why.test(l) && l.endsWith(`once that is settled: git -C ${m.root} worktree remove ${at}`)), `${at}\n${m.text()}`);
  kept(sandbox, /a tracked change or an untracked file/);
  kept(four, /the kept worktree .*agent-abc123 is inside it/);
  kept(car(6), /1 commit\(s\) of its HEAD are on no branch the remote advertises/);
  kept(car(7), /a tracked change or an untracked file/);
  kept(car(8), new RegExp(`process ${busy.pid} works inside it`));
  assert.ok(m.said.includes(`  kept: ${conductors}, which holds 4`), m.text());
  for (const other of ['elsewhere-wt-9', 'shop-wt-north-wt-3', 'shop-wt-hotfix'].map((n) => path.join(where, n))) assert.ok(fs.existsSync(other) && m.said.includes(`  kept: the worktree ${other}, not this deployment's; once it is not needed: git -C ${m.root} worktree remove ${other}`), `${other}\n${m.text()}`);
});

/** The receiver behind every fetch of a node the uninstall starts: it logs each call and answers 200, or does not answer while `<log>.down` is there. */
const RECEIVER = path.join(dir, 'receiver.mjs');
write(dir, { 'receiver.mjs': "import fs from 'node:fs';\nconst log = process.env.RECEIVER_LOG;\nglobalThis.fetch = async (url, init = {}) => {\n  if (fs.existsSync(`${log}.down`)) throw new TypeError('fetch failed');\n  fs.appendFileSync(log, `${url} ${init.headers?.authorization ?? '-'}\\n`);\n  return new Response('{}', { status: 200 });\n};\n" });
const URLS = { shop: 'https://shop.test/v1/', other: 'https://other.test/v1/' };

/** The machine with the shop's token, salt and outbox, each deployment's receiver in its env file, the real revoker run against RECEIVER. @param {{ down?: boolean, other?: boolean }} [o] */
function telemetryMachine({ down = false, other = false } = {}) {
  const m = machine({ other });
  const token = machineFile(m.home, 'shop', 'token');
  const log = path.join(m.home, 'receiver.log');
  Object.assign(m.env, { NODE_OPTIONS: `--import=${RECEIVER}`, RECEIVER_LOG: log });
  if (down) write(m.home, { 'receiver.log.down': '' });
  write(m.root, { 'rational-trains.env': `RT_DEPLOYMENT=shop\nRT_TELEMETRY_URL=${URLS.shop}\n` });
  const config = path.dirname(token);
  const t = { token, salt: machineFile(m.home, 'shop', 'salt'), outbox: outboxDir({ home: m.home, deployment: 'shop' }), inbox: path.join(m.home, '.rational-trains', 'inbox-shop'), own: path.join(config, 'dispatch-shop.env'), notify: path.join(config, 'notify.env'), waits: path.join(m.state, 'gate-waits'), admitted: admissionsDir({ root: m.root, env: m.env }), conductors: conductorsDir(m.home, 'shop') };
  write(config, { [path.basename(token)]: `${'a'.repeat(43)}\n`, [path.basename(t.salt)]: `${'0'.repeat(64)}\n`, 'dispatch-shop.env': 'RT_TELEMETRY=on\n', 'notify.env': 'NTFY_TOPIC=mine\n' });
  write(t.outbox, { stamp: `${new Date().toISOString()}\n`, 'telemetry-car.x.json': '{}\n' });
  write(t.waits, { '7.json': '{}\n' });
  write(t.admitted, { '749.json': '{}\n' });
  for (const d of [path.join(t.inbox, 'processed'), path.join(t.inbox, 'rejected'), t.conductors]) fs.mkdirSync(d, { recursive: true });
  return { m, t, log, revoker: path.join(systemRoot(), 'quality', 'telemetry.mjs') };
}

// protects: #603, the token revoked and gone with the salt, the outbox and its stamp, so a reinstall under the same name exports at its first tick
test('the telemetry token is revoked, then the salt, the outbox, the empty inbox and the deployment settings go; what stays is said', async () => {
  const { m, t, log, revoker } = telemetryMachine();
  const tick = async () => {
    const ran = [];
    await telemetryLine({ env: { HOME: m.home, RT_DEPLOYMENT: 'shop', RT_TELEMETRY: 'on' }, home: m.home, run: async (args) => (ran.push(args[0]), 0) });
    return ran;
  };
  assert.deepEqual(await tick(), [], "the stamp of today's export keeps the tick silent");
  const keptLine = `  kept on purpose: every database in ${m.state} (the journal among them), ${path.join(m.state, 'install.json')} (marked removed by this uninstall: an installation under shop again starts clean), ${t.notify}`;
  assert.equal(m.go('--dry-run'), 0, m.text());
  assert.ok(m.said.includes(`  would revoke the telemetry token ${t.token} (${revoker} --revoke, with this deployment's settings), which removes it`), m.text());
  for (const p of [t.salt, t.outbox, t.waits, t.admitted, t.own, t.inbox, `${t.conductors} once empty`]) assert.ok(m.said.includes(`  would remove ${p}`), `${p}\n${m.text()}`);
  assert.ok(m.said.includes(keptLine), m.text());
  for (const p of Object.values(t)) assert.ok(fs.existsSync(p), p);
  m.said.length = 0;
  assert.equal(m.go(), 0, m.text());
  assert.equal(read(log), `${URLS.shop}revoke Bearer ${'a'.repeat(43)}\n`);
  assert.ok(m.said.some((l) => l.startsWith(`  telemetry: revoked; ${t.token} is removed`)), m.text());
  for (const p of [t.token, t.salt, t.outbox, t.waits, t.admitted, t.own, t.inbox, t.conductors, path.join(m.home, '.local', 'lib', 'rt-train')]) assert.ok(!fs.existsSync(p), p);
  assert.ok(fs.existsSync(t.notify) && fs.existsSync(path.join(m.state, 'journal.db')));
  assert.ok(m.said.includes(keptLine), m.text());
  assert.deepEqual(await tick(), ['--export', '--send']);
});

/** The machine with a bare origin, so a worktree's commits read as pushed, and the product's repository named. */
function pushed() {
  const m = machine();
  const where = path.dirname(m.root);
  git(where, 'init', '-q', '--bare', '-b', 'main', path.join(where, 'origin.git'));
  git(m.root, 'remote', 'set-url', 'origin', path.join(where, 'origin.git'));
  git(m.root, 'push', '-q', 'origin', 'main');
  write(m.root, { 'rational-trains.env': 'RT_DEPLOYMENT=shop\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-product\n' });
  return m;
}
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '', error: null });

// protects: #670 and #1107, an arrived train's conductor idle for a minute is closed before its worktree is judged; a working one and a live socket are named with their command
test('the idle conductors of finished trains are closed first, the others named with the command that stops them, and a dead socket goes', () => {
  const m = pushed();
  const three = path.join(conductorsDir(m.home, 'shop'), '3');
  git(m.root, 'worktree', 'add', '-q', '--detach', three);
  const silent = new Map([[3, 2 * 3600], [4, 60], [5, 9 * 3600], [6, 10]]);
  const states = { 3: 'arrived', 4: 'arrived', 5: 'running', 6: 'arrived' };
  const now = Math.floor(Date.now() / 1000);
  m.gh = (args) => ok(JSON.stringify({ body: `**State:** ${states[args[2]]}\n`, url: 'u' }));
  m.tmux = (args) => {
    const n = Number(/=train-(\d+)/.exec(args.join(' '))?.[1]);
    if (args[1] !== 'rt-trains-shop' || !silent.size) return { status: 1, stdout: '', stderr: 'no server running on the stand-in\n', error: null };
    if (args[2] === 'list-sessions') return ok([...silent.keys()].map((t) => `train-${t}\n`).join(''));
    if (args[2] === 'list-windows') return ok(`${now - silent.get(n)} 0\n`);
    if (args[2] === 'kill-session') silent.delete(n);
    return ok();
  };
  const sockets = path.join(m.env.TMUX_TMPDIR, `tmux-${process.getuid()}`);
  write(sockets, { 'rt-trains-shop': '', [`${OLD_MACHINE_NAMES.socket}-shop`]: '' });
  assert.equal(m.go(), 0, m.text());
  const stop = (n) => `to stop it: tmux -L rt-trains-shop kill-session -t =train-${n}`;
  for (const line of [
    'CLOSED tmux train-3 (#3 is arrived, silent for 120 min)',
    'CLOSED tmux train-4 (#4 is arrived, silent for 1 min)',
    `kept: the conductor's tmux session train-6, left open (#6 is arrived, its last output 0 min ago: closed after 1 min of silence); ${stop(6)}`,
    `kept: the conductor's tmux session train-5, its train not finished; ${stop(5)}`,
    `removed the worktree ${three}`,
    `kept: the tmux socket ${path.join(sockets, 'rt-trains-shop')}, its server still runs; once its sessions are done: tmux -L rt-trains-shop kill-server`,
    `removed the tmux socket ${path.join(sockets, `${OLD_MACHINE_NAMES.socket}-shop`)}, no server on it`,
  ])
    assert.ok(m.said.includes(`  ${line}`), `${line}\n${m.text()}`);
  assert.deepEqual(m.asked.filter((a) => a.includes('kill')), ['tmux -L rt-trains-shop kill-session -t =train-3', 'tmux -L rt-trains-shop kill-session -t =train-4']);
  assert.deepEqual(fs.readdirSync(sockets), ['rt-trains-shop']);
});

// protects: #680, a lane's sandbox in the checkout no longer refuses the removal: a lock whose process is gone is lifted for it, a live one is named
test("a lane's sandbox under .claude/worktrees goes when its lock's process is gone, and is named while it lives", async () => {
  const m = pushed();
  const [gone, live] = ['agent-abc123', 'agent-def456'].map((id) => path.join(m.root, '.claude', 'worktrees', id));
  const dead = spawn(process.execPath, ['-e', '0']);
  await once(dead, 'exit');
  for (const [at, pid] of [[gone, dead.pid], [live, process.pid]]) {
    git(m.root, 'worktree', 'add', '-q', '--detach', at);
    git(m.root, 'worktree', 'lock', '--reason', `claude agent ${path.basename(at)} (pid ${pid} start 1)`, at);
  }
  assert.equal(m.go(), 0, m.text());
  assert.ok(m.said.includes(`  removed the worktree ${gone}`) && !fs.existsSync(gone), m.text());
  assert.ok(m.said.includes(`  kept: the worktree ${live}, locked (claude agent agent-def456 (pid ${process.pid} start 1)); once that is settled: git -C ${m.root} worktree unlock ${live} && git -C ${m.root} worktree remove ${live}`), m.text());
});

// protects: #668, #667 and #618, the caches go, the logs and the machine's own files are named, and a path through an old name's link is named once; #957 the plugin refresh's free locks go, a held one and its log are named; [2860-657e8d] so is the state folder's refresh log
test("the caches go, the logs and the last deployment's machine files are named, and the old names' links are named once, as links", () => {
  const m = machine();
  const [lib, config, root] = [path.join(m.home, '.local/lib'), path.join(m.home, '.config'), stateRoot(m.home)];
  write(config, { 'rt-train/dispatch-shop.env': 'DISPATCH_CONDUCTOR_EFFORT=high\n' });
  for (const at of [lib, config]) fs.symlinkSync('rt-train', path.join(at, OLD_MACHINE_NAMES.dir));
  const caches = ['rt-quality-shop', `${OLD_CACHES.reviews}-shop`, 'rt-cloud-test-shop'].map((n) => path.join(m.home, '.cache', n));
  for (const at of [...caches, path.join(m.home, '.cache', 'rt-quality-other')]) write(at, { x: '1\n' });
  const logs = [path.join(m.home, '.claude/logs/dispatcher-shop.cron.log'), path.join(m.home, '.claude/logs/watchdog-shop.log'), path.join(m.state, AFTER_LOG), path.join(m.state, REFRESH_LOG)];
  for (const at of logs) write(path.dirname(at), { [path.basename(at)]: 'a line\n' });
  write(root, { 'leases.db': '', 'release.lock': '', 'usage-cache.json': '{}\n', 'plugin-refresh.log': 'followed\n', 'plugin-refresh/free.lock': '', 'plugin-refresh/held.lock': '' });
  logs.push(path.join(root, 'plugin-refresh.log'));
  const held = tryHold(path.join(root, 'plugin-refresh/held.lock'));
  fs.mkdirSync(path.join(root, 'telemetry'));
  assert.equal(m.go('--dry-run'), 0, m.text());
  assert.ok(m.said.includes(`  would remove the plugin refresh's free locks in ${path.join(root, 'plugin-refresh')}`), m.text());
  assert.equal(m.said.filter((l) => l === `  would remove ${path.join(lib, 'rt-train', 'shop')}`).length, 1, m.text());
  for (const through of [path.join(lib, OLD_MACHINE_NAMES.dir, 'shop'), path.join(config, OLD_MACHINE_NAMES.dir, 'dispatch-shop.env')]) assert.ok(!m.text().includes(through), m.text());
  for (const at of [lib, config]) assert.ok(m.said.includes(`  would remove the link ${path.join(at, OLD_MACHINE_NAMES.dir)} once it leads nowhere`), m.text());
  m.said.length = 0;
  assert.equal(m.go(), 0, m.text());
  for (const at of [...caches, path.join(lib, OLD_MACHINE_NAMES.dir), path.join(lib, 'rt-train'), path.join(root, 'telemetry'), path.join(config, 'rt-train'), path.join(config, OLD_MACHINE_NAMES.dir)]) assert.ok(!fs.lstatSync(at, { throwIfNoEntry: false }), at);
  assert.ok(m.said.includes(`  removed the link ${path.join(config, OLD_MACHINE_NAMES.dir)}`), '#828: no link to the emptied folder is left');
  assert.ok(fs.existsSync(path.join(m.home, '.cache', 'rt-quality-other', 'x')));
  const lock = path.join(root, 'plugin-refresh/held.lock');
  assert.ok(m.said.includes(`  kept: the plugin refresh's lock ${lock}, a refresh holds it; once it ends: rm ${lock}`), m.text());
  assert.deepEqual(fs.readdirSync(path.join(root, 'plugin-refresh')), ['held.lock'], '#957: a free lock goes, a held one stays');
  fs.closeSync(Number(held));
  const keptLine = m.said.find((l) => l.startsWith('  kept on purpose: every database')) ?? '';
  for (const at of logs) assert.ok(keptLine.includes(at), `${at}\n${keptLine}`);
  const machineFiles = ['leases.db', 'release.lock', 'usage-cache.json'].map((n) => path.join(root, n)).join(', ');
  assert.ok(m.said.includes(`  kept on purpose, no deployment being left here: ${machineFiles}, and each deployment's journal in ${path.join(root, 'deployments')}`), m.text());
});

// protects: #727 a review running in the reviews cache keeps that cache, named with its stop command, while the idle ones go
test('a cache a live process works in is kept and named with its stop command; the others go', () => {
  const m = machine();
  const [busy, idle] = ['rt-reviews-shop', 'rt-quality-shop'].map((n) => path.join(m.home, '.cache', n));
  const checkout = path.join(busy, 'sonnet-123', 'checkout');
  write(checkout, { x: '1\n' });
  write(idle, { x: '1\n' });
  const review = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: checkout, stdio: 'ignore' });
  try {
    assert.equal(m.go(), 0, m.text());
    assert.ok(m.said.some((l) => l.endsWith(`kept: the cache ${busy}, process ${review.pid} still runs in it; stop it: kill ${review.pid}; once it has ended: rm -rf ${busy}`)), m.text());
    assert.ok(fs.existsSync(path.join(checkout, 'x')), 'the running review keeps its checkout');
    assert.ok(!fs.existsSync(idle), m.text());
  } finally {
    review.kill();
  }
});

// protects: #671, the reinstall hint never names the bootstrap.mjs of the copy the commit has just removed, nor turns a committed copy into a pin (#2830)
test('the reinstall hint names a bootstrap that is there after the removal, and asks it for a copy where it knows the word', () => {
  for (const [version, word] of [['0.8.12', ''], ['0.8.13', ' --copy']]) {
    const m = Object.assign(machine(), { system: path.join(dir, `release-${version}`) });
    write(m.system, { VERSION: `${version}\n` });
    assert.equal(m.go(), 0, m.text());
    assert.ok(m.said.includes(`  node ${path.join(m.system, 'train/setup/bootstrap.mjs')} --root ${m.root}${word}`), m.text());
  }
  const n = machine();
  n.system = path.join(n.root, 'rational-trains');
  assert.equal(n.go(), 0, n.text());
  const beside = path.join(path.dirname(n.root), 'example-system');
  assert.ok(n.text().includes(`  git clone https://github.com/example-owner/example-system.git ${beside}\n  node ${path.join(beside, 'train/setup/bootstrap.mjs')} --root ${n.root} --copy\n`), n.text());
  assert.ok(!fs.existsSync(n.system));
});

// protects: #603, a receiver that does not answer leaves the token, says so with the command, and fails the run; the rest still goes
test('a token the receiver did not revoke stays, named with its command, and the run exits 1', () => {
  const { m, t, revoker } = telemetryMachine({ down: true });
  write(t.inbox, { 'car-result.y.json': '{}\n', 'processed/car-result.x.json': '{}\n' });
  assert.equal(m.go(), 1, m.text());
  assert.ok(m.said.includes(`  FAILED: the telemetry token ${t.token} is not revoked (not revoked: the receiver did not answer; the token stays, for --revoke again): RT_DEPLOYMENT=shop RT_TELEMETRY_URL=${URLS.shop} node ${revoker} --revoke --root ${m.root}`), m.text());
  assert.ok(m.said.includes(`  kept: the inbox ${t.inbox}, 1 file(s) in it not processed; once read: rm -r ${t.inbox}`), m.text());
  assert.ok(fs.existsSync(t.token) && fs.existsSync(t.inbox));
  for (const p of [t.salt, t.outbox]) assert.ok(!fs.existsSync(p), p);
  assert.match(m.text(), /committed on rational-trains\/uninstall/);
});

// protects: #1143, the receiver named only in the deployment's env file stays with the token a failed revoke keeps, so the rerun revokes there
test("#1143 a failed revoke keeps the deployment's env file, and the rerun revokes at that file's receiver", () => {
  const { m, t, log } = telemetryMachine({ down: true });
  write(m.root, { 'rational-trains.env': 'RT_DEPLOYMENT=shop\n' });
  write(path.dirname(t.own), { 'dispatch-shop.env': `RT_TELEMETRY=on\nRT_TELEMETRY_URL=${URLS.other}\n` });
  assert.equal(m.go(), 1, m.text());
  assert.ok(fs.existsSync(t.token) && fs.existsSync(t.own), m.text());
  assert.ok(m.said.includes(`  kept: ${t.own}, whose settings the telemetry token's revoke reads; it goes with the token`), m.text());
  fs.rmSync(`${log}.down`);
  m.said.length = 0;
  assert.equal(m.go(), 0, m.text());
  assert.equal(read(log), `${URLS.other}revoke Bearer ${'a'.repeat(43)}\n`);
  for (const p of [t.token, t.own]) assert.ok(!fs.existsSync(p), p);
});

// protects: #759 the shared caches from before 0.7.18 go with the last deployment and stay, named, while another is left
test('the old shared caches go with the last deployment, and are named while another deployment is left', () => {
  for (const other of [false, true]) {
    const m = machine({ other });
    const old = [OLD_CACHES['cloud-test'], OLD_CACHES.quality].map((n) => path.join(m.home, '.cache', n));
    for (const at of old) write(at, { x: '1\n' });
    assert.equal(m.go(), 0, m.text());
    for (const at of old) {
      assert.equal(fs.existsSync(at), other, `${at}\n${m.text()}`);
      assert.equal(m.said.includes(`  kept: the old shared cache ${at}, another deployment here may read it; once none is left: rm -rf ${at}`), other, m.text());
    }
  }
});

// protects: #759 Claude Code's trust of the removed conductors' folder is named with a command that removes it, never edited
test("Claude Code's trust of the conductors' folder is named with the command that removes it, and the file is not edited", () => {
  const m = machine();
  const file = path.join(m.home, '.claude.json');
  const conductors = conductorsDir(m.home, 'shop');
  const text = JSON.stringify({ projects: { [conductors]: { hasTrustDialogAccepted: true }, [m.root]: { hasTrustDialogAccepted: true } } });
  write(m.home, { '.claude.json': text });
  assert.equal(m.go(), 0, m.text());
  assert.equal(read(file), text);
  const line = m.said.find((l) => l.startsWith(`  kept: Claude Code's trust of ${conductors} in ${file}, `)) ?? '';
  assert.ok(line && !m.said.some((l) => l.includes(`trust of ${m.root} `)), m.text());
  execFileSync('sh', ['-c', line.split('with Claude Code closed: ')[1]]);
  assert.deepEqual(Object.keys(JSON.parse(read(file)).projects), [m.root]);
});

// protects: #759 the folders the install made go once empty with the last deployment; one holding a kept file, or another deployment's, stays
test('the empty folders the install made go; one holding a kept file stays', () => {
  const m = machine();
  fs.mkdirSync(path.join(m.home, '.claude', 'logs'), { recursive: true });
  write(m.home, { '.config/rt-train/notify.env': 'NTFY_TOPIC=mine\n' });
  fs.symlinkSync('rt-train', path.join(m.home, '.config', OLD_MACHINE_NAMES.dir));
  assert.equal(m.go(), 0, m.text());
  for (const gone of ['.local/lib', '.claude/logs']) assert.ok(!fs.existsSync(path.join(m.home, gone)) && m.said.includes(`  removed ${path.join(m.home, gone)}`), `${gone}\n${m.text()}`);
  assert.ok(fs.existsSync(path.join(m.home, '.config/rt-train/notify.env')));
  assert.ok(fs.existsSync(path.join(m.home, `.config/${OLD_MACHINE_NAMES.dir}/notify.env`)) && m.said.includes(`  kept: the link ${path.join(m.home, '.config', OLD_MACHINE_NAMES.dir)}, as ${path.join(m.home, '.config', 'rt-train')} holds what is kept`), m.text());
  const o = machine({ other: true });
  fs.mkdirSync(path.join(o.home, '.claude', 'logs'), { recursive: true });
  assert.equal(o.go(), 0, o.text());
  assert.ok(fs.existsSync(path.join(o.home, '.claude', 'logs')), 'another deployment still logs there');
});

// protects: #1982, the reinstall an update outside its range asks for, its uninstall leaving the next setup to start clean
test('#1982 --keep-journal marks the removal as a reinstall that keeps its records, and says the setup carries them on', () => {
  const m = machine();
  write(m.state, { 'install.json': JSON.stringify({ id: 'abcdef12', repo: 'example-owner/example-product', at: '2026-11-01T00:00:00Z' }) });
  assert.equal(m.go('--keep-journal', '--dry-run'), 0, m.text());
  assert.ok(m.text().includes(`${path.join(m.state, 'install.json')} (marked removed by this uninstall: an installation under shop again offers to carry on with these records, its start question answered keep by default)`), m.text());
  assert.equal(JSON.parse(read(path.join(m.state, 'install.json'))).removed, undefined, 'a dry run writes nothing');
  m.said.length = 0;
  assert.equal(m.go('--keep-journal'), 0, m.text());
  const mark = JSON.parse(read(path.join(m.state, 'install.json')));
  assert.deepEqual([mark.id, mark.repo, mark.keep], ['abcdef12', 'example-owner/example-product', true]);
  assert.match(mark.removed, /^\d{4}-/);
  assert.deepEqual(journal(m.state), ['seeded']);
  assert.ok(m.said.some((l) => l.startsWith(`  then /rt-setup in ${m.root}: its start question reads keep, so shop's install id and journal carry on`)), m.text());

  const legacy = machine();
  assert.equal(legacy.go('--keep-journal'), 0, legacy.text());
  const bound = JSON.parse(read(path.join(legacy.state, 'install.json')));
  assert.deepEqual([bound.id, bound.repo, bound.keep], [null, 'example-owner/example-product', true], 'an install from before #674 bound to the checkout\'s repository, its null id kept');
});

// protects: #759 a fully processed inbox goes, keyed and the unkeyed one of a first install; another deployment's stays
test("a fully processed inbox goes, keyed and unkeyed, and another deployment's inbox stays", () => {
  const m = machine();
  write(m.state, { 'install.json': JSON.stringify({ id: 'abcdef12', repo: 'example-owner/example-product', at: '2026-11-01T00:00:00Z' }) });
  const box = (n) => path.join(m.home, '.rational-trains', n);
  for (const n of ['inbox-shop', 'inbox-shop.abcdef12', 'inbox-other']) write(box(n), { 'processed/car-result.x.json': '{}\n' });
  assert.equal(m.go(), 0, m.text());
  for (const n of ['inbox-shop', 'inbox-shop.abcdef12']) assert.ok(!fs.existsSync(box(n)) && m.said.includes(`  removed ${box(n)}`), `${n}\n${m.text()}`);
  assert.ok(fs.existsSync(path.join(box('inbox-other'), 'processed/car-result.x.json')));
});

// protects: [2127-59b9af] tw left broken by the removal of the deployment that supplied it, outliving the last one with its reader, or taking the person's ~/bin/tw
test('#732 tw outlives the deployment that supplied it and still finds the one left; the last uninstall removes it, never ~/bin/tw', () => {
  const m = machine({ other: true });
  const supplier = path.join(m.root, 'rational-trains');
  write(supplier, { 'train/watch/tw': read(path.join(systemRoot(), 'train/watch/tw')), 'train/watch/schedule-line.mjs': read(path.join(systemRoot(), 'train/watch/schedule-line.mjs')) });
  git(m.root, 'add', '-A');
  git(m.root, 'commit', '-qm', 'tw');
  assert.ok(installTw({ from: supplier, home: m.home }).ok);
  const other = path.join(path.dirname(m.root), 'other-product', 'rational-trains');
  write(other, { 'train/watch/train-watch': '#!/bin/sh\n' });
  fs.chmodSync(path.join(other, 'train/watch/train-watch'), 0o755);
  assert.equal(m.go(), 0, m.text());
  assert.ok(!fs.existsSync(supplier));
  const p = twPlaces(m.home);
  assert.match(m.text(), new RegExp(`kept: tw \\(${p.link}, ${p.copy}\\), as the deployments left here use it`));
  const r = spawnSync(p.link, ['-l'], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, HOME: m.home, DISPATCH_CRONTAB: m.env.DISPATCH_CRONTAB, CRONFILE: m.cron } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [`other\tother\t${other}/train/watch/train-watch`]);

  const last = machine();
  const q = twPlaces(last.home);
  assert.ok(installTw({ from: systemRoot(), home: last.home }).ok);
  write(last.home, { 'bin/tw': '#!/bin/sh\necho mine\n' });
  assert.equal(last.go(), 0, last.text());
  for (const gone of [q.link, q.copy, q.reader, path.dirname(q.copy)]) assert.ok(!fs.lstatSync(gone, { throwIfNoEntry: false }), `${gone}\n${last.text()}`);
  assert.match(last.text(), new RegExp(`removed the link ${q.link}`));
  assert.equal(read(q.own), '#!/bin/sh\necho mine\n');
});

// protects: #1107 G1, the running system's revoker bound to the target's settings revokes only its token, also on a rerun after its copy is gone
test("#1107 two deployments' tokens: only the target's is revoked, at its own receiver, by the running system's revoker after its copy is gone", async () => {
  const { m, t, log } = telemetryMachine({ down: true, other: true });
  const otherRoot = path.join(path.dirname(m.root), 'other-product');
  write(otherRoot, { 'rational-trains.env': `RT_DEPLOYMENT=other\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_TELEMETRY_URL=${URLS.other}\n` });
  const otherToken = machineFile(m.home, 'other', 'token');
  write(path.dirname(otherToken), { [path.basename(otherToken)]: `${'b'.repeat(43)}\n` });
  assert.equal(m.go(), 1, m.text());
  assert.ok(fs.existsSync(t.token) && !fs.existsSync(path.join(m.root, 'rational-trains')), m.text());
  fs.rmSync(`${log}.down`);
  m.said.length = 0;
  assert.equal(m.go(), 0, m.text());
  assert.equal(read(log), `${URLS.shop}revoke Bearer ${'a'.repeat(43)}\n`);
  assert.ok(!fs.existsSync(t.token) && fs.existsSync(otherToken), m.text());

  const calls = [];
  const fetchImpl = async (url, init) => (calls.push(`${url} ${init.headers.authorization}`), new Response('{}', { status: 200 }));
  assert.equal(await telemetry(['--revoke', '--root', otherRoot], { home: m.home, env: { PATH: process.env.PATH, HOME: m.home }, out: () => {}, err: () => {}, fetchImpl }), 0);
  assert.deepEqual(calls, [`${URLS.other}revoke Bearer ${'b'.repeat(43)}`], '--root reads the deployment and its receiver from that product');
  assert.ok(!fs.existsSync(otherToken));
});

// protects: #1107, an uninstall on a HOME that never had the hook or the pointers writes neither for the deployments left in the schedule
test('#1107 an uninstall writes no hook copy, no hook entry and no pointer where none was', () => {
  const m = machine({ other: true });
  fs.rmSync(copyDir(m.home), { recursive: true });
  write(m.home, { '.claude/settings.json': JSON.stringify({ theme: 'dark' }) });
  fs.rmSync(path.join(m.home, '.claude/skills/train-review'), { recursive: true });
  assert.equal(m.go(), 0, m.text());
  assert.ok(!fs.existsSync(copyDir(m.home)), m.text());
  assert.ok(!read(path.join(m.home, '.claude/settings.json')).includes(MARK), m.text());
  assert.ok(!fs.existsSync(path.join(m.home, '.claude/skills/train-review')) && !fs.existsSync(path.join(m.home, '.agents')), m.text());
});

// protects: #1107, a tw tab that holds the dispatcher's worktree is named as tw's, and its loop ends once the schedule drops the deployment
test("#1107 tw's tab is named as what holds the dispatcher's worktree, and tw listed stops listing a removed deployment", async () => {
  const m = machine();
  const view = path.join(m.wt, 'rational-trains/train/watch/train-watch');
  write(path.dirname(view), { 'train-watch': '#!/bin/sh\n' });
  fs.chmodSync(view, 0o755);
  const listed = () => spawnSync('bash', [path.join(systemRoot(), 'train/watch/tw'), 'listed', 'shop', view], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, HOME: m.home, DISPATCH_CRONTAB: m.env.DISPATCH_CRONTAB, CRONFILE: m.cron } }).status;
  assert.equal(listed(), 0);
  const tab = spawn('bash', ['-c', `while true; do RT_DEPLOYMENT=shop timeout 60 ${view}; rc=$?; sleep 60; done`], { cwd: dir, stdio: 'ignore', detached: true });
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(m.go(), 0, m.text());
    assert.ok(m.said.includes(`  kept: the dispatcher's worktree ${m.wt}, tw's tab for shop runs in it: close it, or kill ${tab.pid}; once the uninstall is done: git -C ${m.root} worktree unlock ${m.wt}; git -C ${m.root} worktree remove ${m.wt}`), m.text());
  } finally {
    process.kill(-tab.pid);
  }
  assert.equal(listed(), 1, 'its loop ends at the next restart');
});

// protects: #1189 the state root's locks and tw's socket named while another deployment is left, gone with the last
test("#1189 the machine's locks and tw's socket are kept and named while a deployment is left, and go with the last", () => {
  for (const other of [true, false]) {
    const m = machine({ other });
    const locks = ['activation.lock', 'journal.lock'].map((n) => path.join(stateRoot(m.home), n));
    for (const lock of locks) write(path.dirname(lock), { [path.basename(lock)]: '' });
    const socket = path.join(m.env.TMUX_TMPDIR, `tmux-${process.getuid()}`, 'watch');
    write(path.dirname(socket), { watch: '' });
    assert.equal(m.go(), 0, m.text());
    if (other) {
      assert.ok(m.said.includes(`  kept: the machine's locks ${locks.join(' and ')}, as the deployments left here take them`), m.text());
      assert.ok(m.said.includes(`  kept: tw's tmux socket ${socket}, as the deployments left here use it`), m.text());
      assert.ok([...locks, socket].every((f) => fs.existsSync(f)));
    } else {
      for (const lock of locks) assert.ok(!fs.existsSync(lock) && m.said.includes(`  removed the machine's lock ${lock}`), `${lock}\n${m.text()}`);
      assert.ok(!fs.existsSync(socket) && m.said.includes(`  removed the tmux socket ${socket}, no server on it`), m.text());
    }
  }
});

// protects: #1189 an extraKnownMarketplaces the plugin's entry alone filled leaves the product's settings, never as {}
test('#1189 an emptied extraKnownMarketplaces goes from the product settings with the plugin entry', () => {
  const m = machine();
  const cat = catalog();
  write(m.root, { '.claude/settings.json': JSON.stringify({ theme: 'dark', enabledPlugins: { [cat.key]: true, 'mine@elsewhere': true }, extraKnownMarketplaces: { [cat.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system' } } } }) });
  git(m.root, 'add', '-A');
  git(m.root, 'commit', '-qm', 'the plugin');
  m.list = () => ({ status: 0, stdout: '[]', stderr: '', error: null });
  assert.equal(m.go(), 0, m.text());
  assert.deepEqual(JSON.parse(git(m.root, 'show', `${BRANCH}:.claude/settings.json`)), { theme: 'dark', enabledPlugins: { 'mine@elsewhere': true } });
});

// protects: #1189 the marketplace and cache a trust step added to another account here are named with their removal, or kept while another installation uses them
test("#1189 the marketplace a trust step added to another account is named with its removal, kept while that account's other installation uses it", () => {
  const m = machine();
  const cat = catalog();
  const work = path.join(m.home, '.claude-work');
  m.env.RT_CLAUDE_ACCOUNTS = 'main=~/.claude,work=~/.claude-work';
  write(work, { 'plugins/known_marketplaces.json': JSON.stringify({ [cat.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system' } } }), [`plugins/cache/${cat.marketplace}/x`]: '1\n' });
  write(work, { 'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: { [cat.key]: [{ scope: 'project', projectPath: m.root }] } }) });
  m.list = () => ({ status: 0, stdout: '[]', stderr: '', error: null });
  assert.equal(m.go(), 0, m.text());
  const at = m.said.indexOf(`Optional: the marketplace ${cat.marketplace} in ${work} too (Claude Code adds it where the product's folder is trusted), which no other installation there uses:`);
  assert.ok(at > 0, m.text());
  assert.equal(m.said[at + 1], `  CLAUDE_CONFIG_DIR=${work} claude plugin marketplace remove ${cat.marketplace} && rm -rf ${path.join(work, 'plugins/cache', cat.marketplace)}`);
  assert.ok(!m.said.some((l) => l.includes(` in ${path.join(m.home, '.claude')} too`)), 'the account claude plugin list read is named once, above');

  const o = machine();
  o.env.RT_CLAUDE_ACCOUNTS = 'main=~/.claude,work=~/.claude-work';
  const theirs = path.join(o.home, '.claude-work');
  write(theirs, { 'plugins/known_marketplaces.json': JSON.stringify({ [cat.marketplace]: {} }), 'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: { [cat.key]: [{ scope: 'project', projectPath: '/elsewhere' }] } }) });
  o.list = m.list;
  assert.equal(o.go(), 0, o.text());
  assert.ok(o.said.includes(`Kept: the marketplace ${cat.marketplace} in ${theirs}, which 1 other installation(s) there still use (${cat.key}, project in /elsewhere).`), o.text());
});

// protects: #1249 the default account's removal line never acts on the account CLAUDE_CONFIG_DIR names in the person's shell
test("#1249 run under another account, the default account's marketplace line unsets CLAUDE_CONFIG_DIR", () => {
  const m = machine();
  const cat = catalog();
  const own = path.join(m.home, '.claude');
  m.env.RT_CLAUDE_ACCOUNTS = 'main=~/.claude,work=~/.claude-work';
  m.env.CLAUDE_CONFIG_DIR = path.join(m.home, '.claude-work');
  write(own, { 'plugins/known_marketplaces.json': JSON.stringify({ [cat.marketplace]: {} }) });
  m.list = () => ({ status: 0, stdout: '[]', stderr: '', error: null });
  assert.equal(m.go(), 0, m.text());
  const at = m.said.findIndex((l) => l.startsWith(`Optional: the marketplace ${cat.marketplace} in ${own} too`));
  assert.ok(at > 0, m.text());
  assert.equal(m.said[at + 1], `  env -u CLAUDE_CONFIG_DIR claude plugin marketplace remove ${cat.marketplace}`);
});

// protects: #1393 after a rollback, a newer release's skill copy goes by the bytes the copy's history shipped and its rule by its exact pair; a person's change or file stays, named
test('#1393 a skill a rolled-back release added goes where its bytes are a release\'s, its rule with it; a change or a file of yours stays, named', () => {
  const cat = catalog();
  const later = 'train-later';
  const shipped = { 'SKILL.md': `---\nname: ${later}\ndescription: x\n---\n`, 'ref.md': 'the reference\n' };
  const yours = {
    unchanged: [{}, []],
    changed: [{ 'ref.md': 'my own words\n' }, ['ref.md']],
    extended: [{ 'notes.md': 'mine\n' }, ['notes.md']],
    'no folder left': [null, []],
  };
  for (const [name, [change, kept]] of Object.entries(yours)) {
    const m = machine();
    const settings = (rule) => JSON.stringify({ theme: 'dark', enabledPlugins: { [cat.key]: true }, skillOverrides: { mine: 'off', ...rule } });
    write(m.root, { '.claude/settings.json': settings({}) });
    git(m.root, 'add', '-A');
    git(m.root, 'commit', '-qm', 'the plugin');
    write(m.root, { '.claude/settings.json': settings({ [later]: 'off', [`${cat.plugin}:${later}`]: 'on' }) });
    write(m.root, Object.fromEntries(Object.entries(shipped).flatMap(([f, t]) => [[`rational-trains/skills/${later}/${f}`, t], [`.claude/skills/${later}/${f}`, t]])));
    git(m.root, 'add', '-A');
    git(m.root, 'commit', '-qm', 'the update');
    git(m.root, 'rm', '-rq', `rational-trains/skills/${later}`);
    git(m.root, 'commit', '-qm', 'the rollback');
    if (change) write(path.join(m.root, '.claude/skills', later), change);
    else git(m.root, 'rm', '-rq', `.claude/skills/${later}`);
    git(m.root, 'add', '-A');
    git(m.root, 'commit', '-qm', 'yours', '--allow-empty');
    m.list = () => ({ status: 0, stdout: '[]', stderr: '', error: null });
    assert.equal(m.go(), 0, `${name}: ${m.text()}`);
    assert.deepEqual(JSON.parse(git(m.root, 'show', `${BRANCH}:.claude/settings.json`)), { theme: 'dark', skillOverrides: { mine: 'off' } }, name);
    assert.deepEqual(git(m.root, 'ls-tree', '--name-only', `${BRANCH}:.claude/skills/`).split('\n'), kept.length ? ['mine', later] : ['mine'], name);
    if (kept.length) assert.deepEqual(git(m.root, 'ls-tree', '--name-only', `${BRANCH}:.claude/skills/${later}`).split('\n'), kept, name);
    assert.deepEqual(m.said.filter((l) => l.startsWith('  kept on purpose: .claude/skills/')).map((l) => l.split(',')[0].split('/').at(-1)), kept, name);
    assert.equal(m.said.includes(`    - .claude/skills/${later}`), name === 'unchanged', name);
  }
});

// protects: [1816-ac5b35] [1816-6d65cf] a file of yours whose name git quotes, or whose name a shipped file's matches as a glob, removed with the obsolete skill
test('[1816-ac5b35] [1816-6d65cf] a quoted name of yours stays, and ref[1].md goes without ref1.md', () => {
  const later = 'train-later';
  const shipped = { 'SKILL.md': `---\nname: ${later}\ndescription: x\n---\n`, 'ref[1].md': 'the reference\n' };
  for (const [name, mine] of Object.entries({ quoted: 'notes"q.md', glob: 'ref1.md' })) {
    const m = machine();
    write(m.root, Object.fromEntries(Object.entries(shipped).flatMap(([f, t]) => [[`rational-trains/skills/${later}/${f}`, t], [`.claude/skills/${later}/${f}`, t]])));
    git(m.root, 'add', '-A');
    git(m.root, 'commit', '-qm', 'the update');
    git(m.root, 'rm', '-rq', `rational-trains/skills/${later}`);
    git(m.root, 'commit', '-qm', 'the rollback');
    write(path.join(m.root, '.claude/skills', later), { [mine]: 'mine\n' });
    git(m.root, 'add', '-A');
    git(m.root, 'commit', '-qm', 'yours');
    m.list = () => ({ status: 0, stdout: '[]', stderr: '', error: null });
    assert.equal(m.go(), 0, `${name}: ${m.text()}`);
    assert.deepEqual(git(m.root, 'ls-tree', '-z', '--name-only', `${BRANCH}:.claude/skills/${later}`).split('\0').filter(Boolean), [mine], name);
    assert.ok(m.said.includes(`  kept on purpose: .claude/skills/${later}/${mine}, in the folder of a skill the copy once shipped and no longer does, yet no release of the copy held these bytes there: a change or a file of yours`), `${name}: ${m.text()}`);
  }
});
