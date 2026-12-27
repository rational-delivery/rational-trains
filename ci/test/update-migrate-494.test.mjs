import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { dispatcherWorktree, named, socketOf } from '../../lib/files.mjs';
import { loadSettings, MACHINE_NAMES, machinePath, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, pinPlugin, readLedger } from '../../lib/update-migrations.mjs';
import { installWatchdog } from '../../train/machine.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { MACHINE, migrateMachine, moveFolder } from '../../train/update-migrate.mjs';
import { migrateStep } from '../../train/update-trial.mjs';
import { copySystem } from './fixtures/product.mjs';
import { OLD_SWITCH_PREFIX } from '../../lib/env-names.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-migrate-494-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
// The machine step runs systemctl and reads the crontab: stand-ins first on PATH, never this machine's.
const BIN = path.join(dir, 'bin');
const SYSTEMCTL_LOG = path.join(dir, 'systemctl.log');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), `#!/bin/sh\necho "$@" >> '${SYSTEMCTL_LOG}'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const D = 'rd';
const TOPIC = 'example-topic-494';
const OLD = OLD_MACHINE_NAMES;
let homes = 0;
const put = (file, text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};
/** A copy from before #494 hard-codes its folder: it prints the topic it reads there. */
const OLDER_NOTIFY = `#!/bin/sh\n. "$HOME/.config/${OLD.dir}/notify.env"\necho "$NTFY_TOPIC"\n`;

/** This machine on 0.7.17: the first deployment and rd, both installed under the old names. */
function oldMachine({ command = `~/.local/lib/${OLD.dir}/notify.sh` } = {}) {
  const home = path.join(dir, `home-${++homes}`);
  put(path.join(home, 'product', 'rational-trains.env'), `${OLD_SWITCH_PREFIX}QUALITY_OFF=1\n`);
  const config = path.join(home, '.config', OLD.dir);
  put(path.join(config, 'notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  put(path.join(config, 'dispatch.env'), `DISPATCH_CONDUCTOR_EFFORT=high\nWATCHDOG_NOTIFY_CMD=${command}\n`);
  put(path.join(config, `dispatch-${D}.env`), `WATCHDOG_NOTIFY_CMD=~/.local/lib/${OLD.dir}/${D}/notify.sh\n`);
  for (const at of ['', D]) for (const f of ['watchdog.sh', 'watchdog.mjs', 'notify.sh']) put(path.join(home, '.local/lib', OLD.dir, at, f), OLDER_NOTIFY, 0o755);
  const units = path.join(home, '.config/systemd/user');
  for (const u of ['', '@']) for (const kind of ['service', 'timer']) put(path.join(units, `${OLD.watchdog}${u}.${kind}`), `# ${OLD.dir}\n`);
  for (const t of [`${OLD.watchdog}.timer`, `${OLD.watchdog}@${D}.timer`]) put(path.join(units, 'timers.target.wants', t), '');
  return { home, units, wants: path.join(units, 'timers.target.wants') };
}

/** The update's machine step for one deployment, as update.mjs runs the copy's own child. @param {string} home @param {string | null} deployment */
function update(home, deployment) {
  fs.rmSync(SYSTEMCTL_LOG, { force: true });
  const product = path.join(home, 'product');
  fs.mkdirSync(product, { recursive: true });
  const r = migrateMachine({ from: '0.7.17', to: '0.7.18', env: { ...process.env, HOME: home, RT_DEPLOYMENT: deployment ?? '', RT_PRODUCT_ROOT: product } });
  const calls = fs.existsSync(SYSTEMCTL_LOG) ? fs.readFileSync(SYSTEMCTL_LOG, 'utf8').trim().split('\n') : [];
  return { ...r, calls };
}

const commandOf = (file) => /^WATCHDOG_NOTIFY_CMD=(.*)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1];
const expand = (home, command) => command.replace(/^~/, home);

// protects: an updated machine keeps every deployment's settings, push and watchdog, the one still on 0.7.17 included
test('#494 the first deployment updates while rd stays on 0.7.17: folders moved behind links, its own unit replaced, rd untouched and still working', { skip: process.platform !== 'linux' && 'the machine step lays systemd units on Linux' }, () => {
  const m = oldMachine();
  const r = update(m.home, null);
  assert.equal(r.ok, true, r.why);
  for (const at of ['.config', '.local/lib']) {
    const was = path.join(m.home, at, OLD.dir);
    assert.ok(fs.lstatSync(was).isSymbolicLink(), `${at}: a link at the old name`);
    assert.equal(fs.readlinkSync(was), MACHINE_NAMES.dir);
    assert.ok(fs.lstatSync(path.join(m.home, at, MACHINE_NAMES.dir)).isDirectory());
  }
  const config = path.join(m.home, '.config', MACHINE_NAMES.dir);
  assert.equal(commandOf(path.join(config, 'dispatch.env')), `~/.local/lib/${MACHINE_NAMES.dir}/notify.sh`, "the wizard's command follows the folder");
  assert.match(fs.readFileSync(path.join(config, 'dispatch.env'), 'utf8'), /^DISPATCH_CONDUCTOR_EFFORT=high$/m);
  assert.equal(commandOf(path.join(config, `dispatch-${D}.env`)), `~/.local/lib/${OLD.dir}/${D}/notify.sh`, "rd's own file waits for rd's update");
  assert.deepEqual(r.calls, ['--user show --property=Version', '--user daemon-reload', `--user enable --now ${MACHINE_NAMES.watchdog}.timer`, `--user disable --now ${OLD.watchdog}.timer`, '--user daemon-reload']);
  assert.ok(!r.calls.some((c) => c.includes(`@${D}`)), "rd's watchdog instance is never touched");
  assert.deepEqual(fs.readdirSync(m.units).filter((f) => f.includes('watchdog')).sort(), [`${OLD.watchdog}@.service`, `${OLD.watchdog}@.timer`, `${MACHINE_NAMES.watchdog}.service`, `${MACHINE_NAMES.watchdog}.timer`], "the first deployment's old units gone, rd's template kept");
  assert.ok(Object.keys(readLedger(ledgerFile(m.home, null)).applied).includes('0.7.18 machine machine-names'));
  assert.match(fs.readFileSync(path.join(m.home, 'product', 'rational-trains.env'), 'utf8'), /^RT_QUALITY_OFF=1$/m, "the product root's file the env names is the one migrated, never this checkout's");

  const rdCommand = expand(m.home, commandOf(path.join(m.home, '.config', OLD.dir, `dispatch-${D}.env`)));
  fs.accessSync(rdCommand, fs.constants.X_OK);
  for (const exec of [rdCommand, path.join(m.home, '.local/lib', OLD.dir, D, 'watchdog.sh')]) {
    const ran = spawnSync(exec, { env: { ...process.env, HOME: m.home }, encoding: 'utf8' });
    assert.equal(ran.stdout.trim(), TOPIC, `${exec}: the old copy reads notify.env through the link`);
  }
  assert.equal(fs.readFileSync(path.join(m.home, '.config', OLD.dir, 'notify.env'), 'utf8'), `NTFY_TOPIC=${TOPIC}\n`);

  const again = update(m.home, null);
  assert.equal(again.ok, true, again.why);
  assert.match(again.did[0], /2 already applied, .*: 0\.7\.18 machine machine-names, 0\.7\.18 settings$/);
  assert.equal(MACHINE['machine-names']({ home: m.home, deployment: null, env: {} }), `nothing to move: no ~/.config/${OLD.dir} or ~/.local/lib/${OLD.dir} folder here`);

  const rd = update(m.home, D);
  assert.equal(rd.ok, true, rd.why);
  assert.equal(commandOf(path.join(config, `dispatch-${D}.env`)), `~/.local/lib/${MACHINE_NAMES.dir}/${D}/notify.sh`);
  assert.deepEqual(rd.calls.slice(-3), [`--user enable --now ${MACHINE_NAMES.watchdog}@${D}.timer`, `--user disable --now ${OLD.watchdog}@${D}.timer`, '--user daemon-reload']);
  assert.deepEqual(fs.readdirSync(m.units).filter((f) => f.startsWith(OLD.watchdog)), [], "the shared template went with rd's instance, the last");
});

test('#494 a command of the operator\'s own is kept; a folder both names hold is merged, and two different files stop the step with nothing moved', () => {
  const m = oldMachine({ command: "'cat >> /tmp/x'" });
  MACHINE['machine-names']({ home: m.home, deployment: null, env: {} });
  assert.equal(commandOf(path.join(m.home, '.config', MACHINE_NAMES.dir, 'dispatch.env')), "'cat >> /tmp/x'");

  const from = path.join(dir, `merge-${++homes}`, 'old');
  const to = path.join(path.dirname(from), 'new');
  put(path.join(from, 'a.env'), 'A=1\n');
  put(path.join(from, 'same.env'), 'S=1\n');
  put(path.join(to, 'same.env'), 'S=1\n');
  put(path.join(to, 'telemetry-first.salt'), 'x\n');
  const same = (a, b) => fs.readFileSync(a, 'utf8') === fs.readFileSync(b, 'utf8');
  assert.equal(moveFolder(from, to, same), `${from} → ${to}, a link left at the old name`);
  assert.deepEqual(fs.readdirSync(to).sort(), ['a.env', 'same.env', 'telemetry-first.salt']);
  assert.equal(moveFolder(from, to, same), null, 'a link: moved already');

  const other = path.join(path.dirname(from), 'other');
  put(path.join(other, 'a.env'), 'A=2\n');
  fs.unlinkSync(from);
  fs.renameSync(other, from);
  assert.throws(() => moveFolder(from, to, same), /both hold a\.env, not the same: keep one of each/);
  assert.equal(fs.readFileSync(path.join(from, 'a.env'), 'utf8'), 'A=2\n', 'nothing moved');
});

// protects: #641 C7, a new name that links back to the old folder is dropped, never the folder's files
test('#494 a new name that is a link to the old folder: the link goes, the files move, no loop', () => {
  const from = path.join(dir, `alias-${++homes}`, OLD.dir);
  const to = path.join(path.dirname(from), MACHINE_NAMES.dir);
  put(path.join(from, 'notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  fs.symlinkSync(OLD.dir, to);
  assert.equal(moveFolder(from, to, () => true), `${from} → ${to}, a link left at the old name`);
  assert.ok(fs.lstatSync(to).isDirectory() && fs.lstatSync(from).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(from, 'notify.env'), 'utf8'), `NTFY_TOPIC=${TOPIC}\n`);
});

test("#494 until the move, every file is read where it is: the new folder's first, else the old one's, file by file", () => {
  const home = path.join(dir, `home-${++homes}`);
  put(path.join(home, '.config', OLD.dir, 'notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  put(path.join(home, '.config', OLD.dir, 'dispatch.env'), 'DISPATCH_CONDUCTOR_EFFORT=low\n');
  put(path.join(home, '.config', MACHINE_NAMES.dir, 'dispatch.env'), 'DISPATCH_CONDUCTOR_EFFORT=medium\n');
  assert.equal(machinePath(home, 'notify.env'), path.join(home, '.config', OLD.dir, 'notify.env'));
  assert.equal(machinePath(home, 'dispatch.env'), path.join(home, '.config', MACHINE_NAMES.dir, 'dispatch.env'));
  assert.equal(machinePath(home, 'telemetry-first.salt'), path.join(home, '.config', MACHINE_NAMES.dir, 'telemetry-first.salt'), 'a file neither has is made under the new name');
  const s = loadSettings({ env: { HOME: home }, root: null });
  assert.equal(s.get('conductorEffort'), 'medium');
  assert.equal(s.get('ntfyTopic'), TOPIC);

  const notify = spawnSync('bash', [path.join(systemRoot(), 'train/notify.sh')], { input: 'x', env: { PATH: process.env.PATH, HOME: home, NTFY_SERVER: 'http://127.0.0.1:9' }, encoding: 'utf8' });
  assert.equal(notify.status, 1, `the topic read from the old folder, the server then refusing: ${notify.stderr}`);
  const copy = path.join(home, '.local/lib', MACHINE_NAMES.dir, 'notify.sh');
  put(copy, fs.readFileSync(path.join(systemRoot(), 'train/notify.sh'), 'utf8'), 0o755);
  const installed = spawnSync(copy, { input: 'x', env: { PATH: process.env.PATH, HOME: home, NTFY_SERVER: 'http://127.0.0.1:9' }, encoding: 'utf8' });
  assert.equal(installed.status, 1, `the installed copy, with no loader beside it, reads the old folder too: ${installed.stderr}`);
});

test('#494 a fresh machine: no ratio- name in its folders, units, socket or dispatcher worktree', { skip: process.platform !== 'linux' && 'the units are laid on Linux' }, () => {
  const home = path.join(dir, `home-${++homes}`);
  const run = () => ({ status: 0, stdout: '', stderr: '', error: null });
  for (const deployment of [null, D]) assert.ok(installWatchdog({ from: systemRoot(), home, deployment, run, platform: 'linux' }).ok);
  put(machinePath(home, 'notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  const names = fs.readdirSync(home, { recursive: true });
  assert.ok(names.length > 8, names.join(', '));
  assert.deepEqual(names.filter((n) => n.includes('acme')), []);
  const checkout = path.join(home, 'solution', 'product');
  for (const deployment of [null, D]) {
    assert.equal(path.basename(dispatcherWorktree(checkout, deployment)), named(MACHINE_NAMES.dispatcher, deployment));
    assert.equal(socketOf(deployment), named(MACHINE_NAMES.socket, deployment));
  }
});

/** The machine step with every child stood in: journal-install.mjs answers as `store` would, the repair as itself. @param {string} store */
function upgradeOn(store) {
  const home = path.join(dir, `home-${++homes}`);
  const product = path.join(home, 'product');
  fs.mkdirSync(product, { recursive: true });
  const calls = [];
  const run = (cmd, args) => {
    calls.push(path.basename(args[0] ?? cmd));
    const said = args[0]?.endsWith('journal-install.mjs') ? { ok: true, store, did: [`the journal's ${args[1].slice(2)}: applied`], left: [] } : { ok: true, did: ["the test costs' repair: 1 run(s) priced, 1 car cost row(s) rewritten (PR #280); 0 left unknown"], left: [] };
    return { status: 0, stdout: `${JSON.stringify(said)}\n`, stderr: '', error: null };
  };
  const r = migrateMachine({ from: '0.7.17', to: '0.7.18', env: { ...process.env, HOME: home, RT_DEPLOYMENT: '', RT_PRODUCT_ROOT: product }, run });
  return { ...r, calls };
}

// protects: #1328 the unpriced cloud runs left for an operator to repair by hand, or a local installation asking Cloud Build
test('#1328 an upgrade on BigQuery prices the unpriced runs itself, after the journal; a local journal skips it', { skip: process.platform !== 'linux' && 'the machine step lays systemd units on Linux' }, () => {
  const cloud = upgradeOn('bigquery');
  assert.deepEqual(cloud.calls.slice(0, 3), ['journal-install.mjs', 'journal-install.mjs', 'backfill-test-runs.mjs']);
  assert.ok(cloud.did.includes("the test costs' repair: 1 run(s) priced, 1 car cost row(s) rewritten (PR #280); 0 left unknown"), cloud.did.join('\n'));
  const local = upgradeOn('sqlite');
  assert.ok(!local.calls.includes('backfill-test-runs.mjs'), local.calls.join(', '));
  assert.ok(local.lines.some((l) => l.startsWith("the test costs' repair: not run")), local.lines.join('\n'));
});

const CAT = catalog();
const PIN = '0.7.22';
const REGISTERED = {
  permissions: { allow: ['Bash(npm test)'] },
  extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system' }, autoUpdate: true }, other: { source: { source: 'github', repo: 'o/other' }, autoUpdate: true } },
  enabledPlugins: { [CAT.key]: true, 'other@other': true },
  model: 'opus',
};

/** A trial as the updater lays it: the new copy in rational-trains/, the product's settings beside it. @param {object | null} settings */
function trialWith(settings) {
  const root = path.join(dir, `trial-${++homes}`);
  copySystem(path.join(root, 'rational-trains'), { tests: false });
  if (settings) put(path.join(root, CLAUDE_SETTINGS), `${JSON.stringify(settings, null, 4)}\n`);
  return root;
}
const settingsOf = (root) => JSON.parse(fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8'));
const env = () => ({ ...process.env, HOME: path.join(dir, `home-${++homes}`), RT_DEPLOYMENT: '' });

// protects: #838 an updater from before the pin, unchanged, runs the new copy's own child: it pins an autoUpdate registration and stages the file; the next update moves the pin
test('#838 a pre-train updater upgrading to the pin, then the next update advancing it', () => {
  const root = trialWith(REGISTERED);
  const first = migrateStep(root, '0.7.21', PIN, undefined, env());
  assert.equal(first.ok, true, first.lines.join('\n'));
  assert.deepEqual(first.files, [CLAUDE_SETTINGS], 'the updater commits what the child returns');
  assert.deepEqual(first.lines, [`the settings migration: ${CLAUDE_SETTINGS}: ${CAT.marketplace} pinned at v${PIN}, its autoUpdate taken out`]);
  assert.deepEqual(settingsOf(root), { ...REGISTERED, extraKnownMarketplaces: { ...REGISTERED.extraKnownMarketplaces, [CAT.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system', ref: `v${PIN}` } } } }, "every other key kept, the other marketplace's autoUpdate too");

  const next = migrateStep(root, PIN, '0.7.23', undefined, env());
  assert.deepEqual([next.files, next.lines], [[CLAUDE_SETTINGS], [`the settings migration: ${CLAUDE_SETTINGS}: ${CAT.marketplace} pinned at v0.7.23 (was v${PIN})`]]);
  assert.equal(settingsOf(root).extraKnownMarketplaces[CAT.marketplace].source.ref, 'v0.7.23');
  assert.deepEqual(migrateStep(root, '0.7.23', '0.7.23', undefined, env()).files, [], 'a pin already there is no change');
});

// protects: #838 a product that never registered the plugin stays unregistered, its file byte for byte, and none is made
test('#838 an unregistered product: no pin, no file staged, none made', () => {
  const own = trialWith({ enabledPlugins: { 'other@other': true }, model: 'opus' });
  const before = fs.readFileSync(path.join(own, CLAUDE_SETTINGS), 'utf8');
  const r = migrateStep(own, '0.7.21', PIN, undefined, env());
  assert.deepEqual([r.ok, r.files, r.lines], [true, [], []]);
  assert.equal(fs.readFileSync(path.join(own, CLAUDE_SETTINGS), 'utf8'), before);
  const none = trialWith(null);
  assert.deepEqual(migrateStep(none, '0.7.21', PIN, undefined, env()).files, []);
  assert.ok(!fs.existsSync(path.join(none, CLAUDE_SETTINGS)));
  const broken = trialWith(null);
  put(path.join(broken, CLAUDE_SETTINGS), '{ "model": "opus", }');
  const said = migrateStep(broken, '0.7.21', PIN, undefined, env());
  assert.deepEqual([said.ok, said.files], [true, []], 'a file that does not parse stops no update');
  assert.match(said.lines[0], /does not parse as a JSON object, so it is left as it is/);
});

// protects: #838 a source that takes no ref is said and left; a pin already there, or a product that only names the marketplace, is no change
test('#838 pinPlugin: a source with no ref is left and said; nothing to change is null', () => {
  const local = { enabledPlugins: { [CAT.key]: true }, extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'directory', path: '/x' }, autoUpdate: true } } };
  assert.deepEqual(pinPlugin(local, CAT, '0.7.22'), { value: null, line: `${CAT.marketplace}'s source "directory" takes no ref, so it is left unpinned` });
  assert.equal(pinPlugin({ extraKnownMarketplaces: local.extraKnownMarketplaces }, CAT, '0.7.22'), null, 'not enabled: not registered');
  const off = { ...REGISTERED, extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'git', url: 'u', ref: 'v0.7.22' }, autoUpdate: false } } };
  assert.equal(pinPlugin(off, CAT, '0.7.22'), null, "pinned already; autoUpdate false is the person's");
});
