// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CHECKS, defaultIo, doctor as inProcess, render, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { TRAPS, trapCheck } from '../../train/doctor/traps.mjs';
import { cureOf, FALLBACK, SANDBOX_FILE } from '../../cloud-reviewer/lib/codex-sandbox.mjs';
import { USERNS_SYSCTL } from '../../cloud-reviewer/codex-train.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { scheduleLine, unreadLine } from '../../train/watch/schedule-line.mjs';
import { accountCommands, accountCure, catalog, MARKETPLACE_FILE } from '../../lib/plugin-settings.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOCTOR = path.join(ROOT, 'train', 'doctor.mjs');
const SHELL = path.join(ROOT, 'train', 'doctor.sh');
const tmp = (/** @type {string} */ tag) => fs.mkdtempSync(path.join(os.tmpdir(), `rt-doctor-${tag}-`));
const WSL_KERNEL = '5.15.167.4-microsoft-standard-WSL2';

/**
 * A stand-in machine: `files` for every read, `shell` and `jobs` for where `command -v` finds a command, `said` for a tool's answer.
 * @param {{ files?: Record<string, string>, shell?: Record<string, string>, jobs?: Record<string, string>, said?: Record<string, string>, platform?: string, home?: string, exists?: string[], over?: object }} [o]
 */
function machine({ files = {}, shell = {}, jobs = shell, said = {}, platform = 'linux', home = '/home/u', exists = [], over = {} } = {}) {
  /** @type {string[][]} */
  const ran = [];
  const io = defaultIo({
    env: { HOME: home, USER: 'u', RT_PLATFORM_STANDIN: platform },
    root: `${home}/code/product`,
    read: (file) => files[file] ?? null,
    exists: (file) => exists.includes(file),
    list: (dir) => Object.keys(files).filter((f) => path.dirname(f) === dir).map((f) => path.basename(f)),
    run: (cmd, args) => {
      ran.push([cmd, ...args]);
      if (cmd === 'sh') {
        const at = args.length === 5 ? jobs[args[4]] : shell[args[3]];
        return { status: at ? 0 : 1, stdout: at ? `${at}\n` : '', stderr: '' };
      }
      const out = said[[cmd, ...args].join(' ')];
      return { status: out == null ? 1 : 0, stdout: out ?? '', stderr: '' };
    },
    ...over,
  });
  return { io, ran };
}

const check = (/** @type {string} */ id) => /** @type {import('../../train/doctor/core.mjs').Check} */ ([...CORE, ...TRAPS.map(trapCheck)].find((c) => c.id === id));
const trap = (/** @type {string} */ id, /** @type {ReturnType<typeof machine>['io']} */ io) => runChecks(io, [check(id)]).checks[0];

/** A gh that answers nothing, first on the PATH, so no run of the doctor here asks GitHub (#1506). */
const NO_GH = tmp('gh');
fs.writeFileSync(path.join(NO_GH, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

/** A crontab with no line, so no run of the doctor here reads this machine's own schedule (#2127). */
fs.writeFileSync(path.join(NO_GH, 'crontab'), '#!/bin/sh\necho "no crontab for u" >&2\nexit 1\n', { mode: 0o755 });

/** @param {string[]} args @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} [o] */
const doctor = (args, { env = process.env, cwd = ROOT } = {}) => spawnSync(process.execPath, [DOCTOR, ...args], { encoding: 'utf8', env: { DISPATCH_CRONTAB: path.join(NO_GH, 'crontab'), ...env, PATH: `${NO_GH}:${env.PATH ?? ''}` }, cwd, timeout: 120_000 });

/** Every file under `dir`, with its size and time: a write anywhere in it shows. @param {string} dir @returns {string[]} */
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => {
  const file = path.join(e.parentPath, e.name);
  const s = fs.lstatSync(file);
  return `${file} ${s.size} ${s.mtimeMs}`;
}).sort();

test('one line per check, padded to five, a fix: line under each warn and FAIL, the count line; exit 1 only on a required FAIL', () => {
  const { io } = machine();
  /** @type {import('../../train/doctor/core.mjs').Check[]} */
  const list = [
    { id: 'a', label: 'git installed', required: true, platforms: ['any'], run: () => ({ level: 'ok', found: '2.47' }) },
    { id: 'b', label: 'a soft one', required: false, platforms: ['any'], run: () => ({ level: 'fail', found: 'off', fix: 'turn it on' }) },
    { id: 'c', label: 'a hard one', required: true, platforms: ['any'], run: () => ({ level: 'warn', found: 'odd', fix: 'look' }) },
    { id: 'd', label: 'macOS only', required: true, platforms: ['darwin'], run: () => ({ level: 'fail', found: 'x', fix: 'y' }) },
  ];
  const soft = runChecks(io, list);
  assert.equal(soft.status, 0);
  assert.deepEqual(render(soft.checks), ['ok   git installed (2.47)', 'warn a soft one (off)', '     fix: turn it on', 'warn a hard one (odd)', '     fix: look', '1 ok, 2 warn, 0 FAIL']);
  const thrown = runChecks(io, [...list, { id: 'e', label: 'a broken one', required: true, platforms: ['linux'], run: () => { throw new Error('no such file'); } }]);
  assert.equal(thrown.status, 1);
  assert.deepEqual(render(thrown.checks).slice(-3), ['FAIL a broken one (the check failed: no such file)', '     fix: report this line as a bug of the doctor', '1 ok, 2 warn, 1 FAIL']);
  assert.deepEqual(Object.keys(thrown.checks[0]), ['id', 'label', 'level', 'required', 'found', 'fix', 'source']);
});

test('an unknown platform runs the platform check alone, FAIL with PlatformError\'s own words', () => {
  const { io } = machine({ platform: 'win32' });
  const r = runChecks(io);
  assert.deepEqual([r.status, r.checks.map((c) => c.id)], [1, ['platform']]);
  assert.match(r.checks[0].found, /not on win32; on Windows, use WSL/);
});

test('the core list and the traps name no code host, package manager or its folder (#1506 adds them through the adapters)', () => {
  for (const file of ['train/doctor/core.mjs', 'train/doctor/traps.mjs']) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /\bgh\b|pnpm|node_modules/, file);
  assert.deepEqual(CHECKS.slice(0, CORE.length), [...CORE]);
});

// protects: auto mode off is "disableAutoMode": "disable" (top level or under permissions, code.claude.com/docs/en/permission-modes); bypass is permissions.defaultMode "bypassPermissions" (docs/en/settings)
test("Claude Code's permission mode: auto mode off in the user or the managed settings is FAIL, a bypassPermissions default warn, neither ok; each account folder is read", () => {
  const accounts = [{ name: 'main', dir: '/home/u/.claude' }, { name: 'second', dir: '/home/u/.claude-2' }];
  const at = (/** @type {Record<string, string>} */ files, platform = 'linux') => trap('claude.permissions', machine({ files, platform, over: { accounts: () => accounts } }).io);
  assert.deepEqual([at({}).level, at({}).found], ['ok', 'auto mode not switched off, no bypassPermissions default, 0 settings files read']);
  const off = at({ '/home/u/.claude-2/settings.json': JSON.stringify({ disableAutoMode: 'disable' }) });
  assert.deepEqual([off.level, off.found], ['fail', 'auto mode switched off in ~/.claude-2/settings.json']);
  assert.match(String(off.fix), /^remove "disableAutoMode": "disable" out of ~\/\.claude-2\/settings\.json: the conductors start with --permission-mode auto/);
  const managed = at({ '/etc/claude-code/managed-settings.d/20-security.json': JSON.stringify({ permissions: { disableAutoMode: 'disable' } }) });
  assert.deepEqual([managed.level, managed.found], ['fail', 'auto mode switched off in /etc/claude-code/managed-settings.d/20-security.json']);
  assert.match(String(managed.fix), /^ask whoever manages this machine/);
  const bypass = at({ '/home/u/.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }), '/home/u/.claude-2/settings.json': '{}' });
  assert.deepEqual([bypass.level, bypass.found, bypass.fix], ['warn', '~/.claude/settings.json makes bypassPermissions the default for every session on this machine', 'remove "defaultMode": "bypassPermissions" from ~/.claude/settings.json; the trains start their conductors in auto mode themselves']);
  assert.equal(at({ '/home/u/.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'auto' } }), '/home/u/.claude-2/settings.json': '{}' }).found, 'auto mode not switched off, no bypassPermissions default, 2 settings files read');
  assert.equal(at({ '/home/u/.claude/settings.json': '{ "a": 1, }' }).level, 'warn');
});

test('the settings: checkSettings once, the required groups it misses named; before the setup the wizard supplies them, so a warning', () => {
  const settings = (/** @type {boolean} */ beforeSetup, status = 1) =>
    trap('settings', machine({ over: { beforeSetup, checkSettings: () => ({ lines: ['Read: no rational-trains.env', 'Claude: missing, required (the reviews)', 'GitHub: missing, required (the board)', 'Cloudflare: missing, optional (previews)'], status }) } }).io);
  const after = settings(false);
  assert.deepEqual([after.level, after.required, after.found], ['fail', true, 'missing: Claude, GitHub']);
  assert.match(String(after.fix), /^node (?:rational-trains\/)?lib\/config\.mjs --check$/);
  assert.deepEqual([settings(true).level, settings(true).required], ['warn', false]);
  assert.deepEqual([settings(false, 0).level, settings(false, 0).fix], ['ok', null]);
});

test('RT_CLAUDE_ACCESS=api-key: a key in a settings file is ok; one only the shell exports is FAIL, since the conductor unsets it', () => {
  const login = (/** @type {string | null} */ inFile) => {
    const settings = { get: (/** @type {string} */ key) => (key === 'claudeAccess' ? 'api-key' : null), atLevel: (/** @type {string} */ key, /** @type {string} */ level) => (key === 'anthropicApiKey' && level === 'local' ? inFile : null) };
    return trap('claude.login', machine({ over: { settings: () => settings } }).io);
  };
  assert.deepEqual([login('set').level, login('set').found], ['ok', 'RT_CLAUDE_ACCESS is api-key, a key in a settings file']);
  assert.deepEqual([login(null).level, login(null).fix], ['fail', 'fill in the line ANTHROPIC_API_KEY of rational-trains.env yourself']);
});

test('the tools: each found with its version, else FAIL with its install line', () => {
  const { io } = machine({ shell: { git: '/usr/bin/git', crontab: '/usr/bin/crontab' }, said: { 'git --version': 'git version 2.47.1\n' } });
  assert.deepEqual([trap('tool.git', io).level, trap('tool.git', io).found], ['ok', '2.47.1']);
  assert.equal(trap('tool.crontab', io).found, '/usr/bin/crontab');
  assert.deepEqual([trap('tool.tmux', io).level, trap('tool.tmux', io).fix], ['fail', 'sudo apt install tmux']);
  const broken = trap('tool.git', machine({ shell: { git: '/usr/bin/git' } }).io);
  assert.deepEqual([broken.level, broken.found, broken.fix], ['fail', '/usr/bin/git found, but git --version ended with 1', 'sudo apt install git']);
  const mac = machine({ platform: 'darwin' }).io;
  assert.equal(trap('tool.claude', mac).fix, 'brew install --cask claude-code');
  assert.deepEqual(runChecks(mac, CORE.filter((c) => c.id.startsWith('tool.'))).checks.map((c) => c.id), ['tool.git', 'tool.tmux', 'tool.curl', 'tool.claude']);
});

test('the WSL traps run where the kernel release file says WSL, and only there', () => {
  const traps = TRAPS.map(trapCheck);
  const wslIds = TRAPS.filter((t) => t.platform === 'wsl').map((t) => t.id);
  const on = machine({ files: { '/proc/sys/kernel/osrelease': WSL_KERNEL } }).io;
  const off = machine({ files: { '/proc/sys/kernel/osrelease': '6.8.0-49-generic' } }).io;
  assert.deepEqual([on.wsl, off.wsl], [true, false]);
  assert.deepEqual(runChecks(on, traps).checks.map((c) => c.id), [...wslIds, 'linux.linger', 'linux.codex-sandbox']);
  assert.deepEqual(runChecks(off, traps).checks.map((c) => c.id), ['linux.linger', 'linux.codex-sandbox']);
  assert.equal(trap('platform', on).found, 'Linux (WSL)');
});

test('each trap of the table, its ok and its problem case', () => {
  const wsl = (/** @type {Parameters<typeof machine>[0]} */ o = {}) => machine({ ...o, files: { '/proc/sys/kernel/osrelease': WSL_KERNEL, ...o.files } }).io;
  const cases = /** @type {[string, Parameters<typeof machine>[0], Parameters<typeof machine>[0], string][]} */ ([
    ['wsl.checkout', { home: '/home/u' }, { home: '/mnt/c/Users/u' }, 'clone it into the Linux home (~/), not under /mnt/<drive>/: bind mounts there are slow and lose executable bits'],
    ['wsl.autocrlf', { said: { 'git config --get core.autocrlf': 'input\n' } }, { said: { 'git config --get core.autocrlf': 'true\n' } }, 'git config --global core.autocrlf input'],
    ['wsl.windows-path', { shell: { node: '/home/u/.nvm/versions/node/v24.11.0/bin/node', git: '/usr/bin/git' } }, { shell: { git: '/mnt/c/Program Files/Git/cmd/git' } }, "install the Linux one (sudo apt install git, nvm install 24, Claude Code's install script), or appendWindowsPath=false under [interop] in /etc/wsl.conf, then wsl --shutdown"],
    ['wsl.systemd', { files: { '/etc/wsl.conf': '[boot]\nsystemd = true\n\n[user]\ndefault=u\n' } }, { files: { '/etc/wsl.conf': '[user]\nsystemd=true\n[boot]\nsystemd=false\n' } }, 'put [boot] systemd=true in /etc/wsl.conf, then wsl --shutdown'],
    ['linux.linger', { exists: ['/var/lib/systemd/linger/u'] }, {}, 'loginctl enable-linger $USER'],
  ]);
  for (const [id, good, bad, fix] of cases) {
    const okRow = trap(id, wsl(good));
    const badRow = trap(id, wsl(bad));
    assert.deepEqual([okRow.level, okRow.fix], ['ok', null], id);
    assert.deepEqual([badRow.level, badRow.fix], [TRAPS.find((t) => t.id === id)?.required ? 'fail' : 'warn', fix], id);
  }
  assert.equal(trap('wsl.checkout', wsl({ home: '/mnt/c/Users/u' })).found, '~/code/product');
  assert.equal(trap('wsl.windows-path', wsl({ shell: { git: '/mnt/c/Program Files/Git/cmd/git' } })).found, 'git at /mnt/c/Program Files/Git/cmd/git');
});

// protects: [2099-51e8cb] a host whose Codex sandbox is refused passing the doctor silently, or the doctor keeping a verdict
test('[2099-51e8cb] linux.codex-sandbox: ok when codex reads the probe, warn with the cure and the fallback as its fix: when refused, never a write', () => {
  const LINE = 'bwrap: loopback: Failed RTM_NEWADDR';
  const said = (/** @type {object[]} */ ...events) => events.map((e) => JSON.stringify(e)).join('\n');
  const cmd = (/** @type {string} */ command, /** @type {number} */ exit, /** @type {string} */ out) => ({ type: 'item.completed', item: { type: 'command_execution', command, aggregated_output: out, exit_code: exit } });
  /** @param {(dir: string, nonce: string) => string} stream @param {{ fresh?: boolean }} [o] */
  const at = (stream, o = {}) => {
    /** @type {string[][]} */
    const ran = [];
    const { io } = machine({ files: { [USERNS_SYSCTL]: '1\n' }, shell: { codex: '/home/u/.local/bin/codex' }, over: { ...o, run: (/** @type {string} */ c, /** @type {string[]} */ args) => {
      ran.push([c, ...args]);
      if (c === 'sh') return { status: 0, stdout: '/home/u/.local/bin/codex\n', stderr: '' };
      if (c === 'codex') return { status: 0, stdout: 'codex-cli 0.166.0\n', stderr: '' };
      if (c !== 'env') return { status: 0, stdout: '', stderr: '' };
      const dir = args[args.indexOf('-C') + 1];
      return { status: 0, stdout: stream(dir, fs.readFileSync(path.join(dir, 'probe.txt'), 'utf8').trim()), stderr: '' };
    } } });
    return { row: trap('linux.codex-sandbox', io), ran };
  };
  const ok = at((_dir, nonce) => said(cmd("bash -lc 'cat probe.txt'", 0, nonce), { type: 'item.completed', item: { type: 'agent_message', text: nonce } }));
  assert.deepEqual([ok.row.level, ok.row.found, ok.row.fix], ['ok', 'reads a file (codex-cli 0.166.0)', null]);
  const refused = at(() => said(cmd("bash -lc 'cat probe.txt'", 1, `${LINE}\n`)));
  assert.deepEqual([refused.row.level, refused.row.required, refused.row.found], ['warn', false, `refused: ${LINE}`]);
  assert.equal(refused.row.fix, `${cureOf(LINE, { read: () => '1' })}\n${FALLBACK}`);
  assert.ok(render([refused.row]).join('\n').includes(`     fix: This host blocks unprivileged user namespaces`));
  assert.ok(!fs.existsSync(path.join(reviewsDir(), SANDBOX_FILE)), 'the doctor keeps no verdict');
  const cache = path.join(reviewsDir(), SANDBOX_FILE);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ key: { codex: 'codex-cli 0.166.0', kernel: os.release(), userns: '1' }, checkedAt: new Date().toISOString(), seen: { state: 'ok' } }));
  try {
    const probes = (/** @type {{ fresh?: boolean }} */ o) => at(() => '', o).ran.filter((r) => r[0] === 'env').length;
    assert.deepEqual([probes({}), probes({ fresh: true })], [0, 1], "a kept ok is read; --fresh probes past it");
  } finally {
    fs.rmSync(cache);
  }
  const none = trap('linux.codex-sandbox', machine().io);
  assert.deepEqual([none.level, none.found], ['ok', 'codex not installed']);
});

// protects: [2104-fccc96] a push command only the shell exports read as on, while the dispatcher's cron run has none
test('[2104-fccc96] the push channel reads the command from the files alone: a shell-only WATCHDOG_NOTIFY_CMD is a warn with the wizard as its fix', () => {
  const files = { '/home/u/.config/rt-train/notify.env': 'NTFY_TOPIC=t\n' };
  const settings = (/** @type {string | null} */ local) => () => /** @type {any} */ ({ get: () => 'notify.sh', atLevel: (/** @type {string} */ k, /** @type {string} */ level) => (k === 'notifyCommand' && level === 'local' ? local : null) });
  const row = (/** @type {string | null} */ local) => runChecks(machine({ files, over: { settings: settings(local) } }).io, [check('push')]).checks[0];
  assert.deepEqual([row(null).level, row(null).found, row(null).fix], ['warn', 'WATCHDOG_NOTIFY_CMD unset', 'node rational-trains/train/setup/wizard.mjs --only machine-install']);
  assert.equal(row('notify.sh').level, 'ok');
});

test("a Windows user's folder is printed as <user>, never its name", () => {
  const io = machine({ files: { '/proc/sys/kernel/osrelease': WSL_KERNEL }, shell: { claude: '/mnt/c/Users/Bob Smith/AppData/Roaming/npm/claude' }, over: { checkout: '/mnt/c/Users/Bob Smith/code/product' } }).io;
  assert.equal(trap('wsl.checkout', io).found, '/mnt/c/Users/<user>/code/product');
  assert.equal(trap('wsl.windows-path', io).found, 'claude at /mnt/c/Users/<user>/AppData/Roaming/npm/claude');
});

test('the doctor writes nothing and prints no value: a token in the environment, a key file, a Claude token, none in the output, and the HOME and the tree unchanged', () => {
  const home = tmp('home');
  const values = { GH_TOKEN: `ghp_${'A1b2'.repeat(9)}`, CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-${'Zx9'.repeat(20)}`, ANTHROPIC_API_KEY: `sk-ant-api03-${'Qw7'.repeat(20)}` };
  const stored = `sk-ant-oat01-${'Kp4'.repeat(20)}`;
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: stored } }));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }));
  fs.writeFileSync(path.join(home, 'key.txt'), stored);
  const env = { ...process.env, ...values, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), RT_QUALITY_OFF: '', RT_LEDGER_OFF: '', RT_LEASES_OFF: '' };
  const tree = spawnSync('git', ['-C', ROOT, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).stdout;
  const before = snapshot(home);
  const r = doctor(['--json'], { env });
  const text = doctor([], { env }).stdout;
  assert.deepEqual(snapshot(home), before, 'the HOME is unchanged, and no journal, ledger or lease file is made in it');
  assert.equal(spawnSync('git', ['-C', ROOT, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).stdout, tree);
  for (const value of [...Object.values(values), stored, home]) assert.ok(!r.stdout.includes(value) && !text.includes(value) && !r.stderr.includes(value), 'a value in the output');
  const json = JSON.parse(r.stdout);
  assert.equal(r.status, json.status);
  for (const row of json.checks) assert.deepEqual(Object.keys(row), ['id', 'label', 'level', 'required', 'found', 'fix', 'source']);
  assert.equal(json.checks.find((/** @type {any} */ c) => c.id === 'claude.permissions').level, 'warn');
  assert.match(text, /^warn Claude Code's permission mode \(~\/\.claude\/settings\.json makes bypassPermissions the default/m);
  assert.match(text, /^\d+ ok, \d+ warn, \d+ FAIL$/m);
});

test('a first installation with no configuration: before the setup the settings and the sign-in are warnings, after it FAILs; a usage error is exit 2', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !(name in NAMES_ENV)));
  const cwd = tmp('product');
  const before = JSON.parse(doctor(['--before-setup', '--json'], { env, cwd }).stdout);
  const after = JSON.parse(doctor(['--json'], { env, cwd }).stdout);
  const row = (/** @type {any} */ r, /** @type {string} */ id) => r.checks.find((/** @type {any} */ c) => c.id === id);
  assert.deepEqual([row(before, 'settings').level, row(before, 'settings').required, row(before, 'claude.login').level], ['warn', false, 'warn']);
  assert.deepEqual([row(after, 'settings').level, row(after, 'claude.login').level, after.status], ['fail', 'fail', 1]);
  assert.equal(before.status, before.checks.some((/** @type {any} */ c) => c.level === 'fail') ? 1 : 0);
  const usage = doctor(['--fix']);
  assert.deepEqual([usage.status, usage.stderr.trim()], [2, 'usage: node train/doctor.mjs [--json] [--before-setup] [--root DIR] [--fresh]']);
});

// protects: [1814-48389b] the doctor the wizard's Next-step names reading the checkout it runs from instead of the target
test('doctor.mjs --root reads that checkout, as the wizard reads its target', () => {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !(name in NAMES_ENV))), RT_PLATFORM_STANDIN: 'darwin' };
  const target = tmp('target');
  spawnSync('git', ['init', '-q', target]);
  const levels = (/** @type {{ checks: any[] }} */ r) => r.checks.map((c) => `${c.id} ${c.level} ${c.found}`);
  const seen = levels(JSON.parse(doctor(['--json', '--root', target], { env, cwd: ROOT }).stdout));
  assert.deepEqual(seen, levels(inProcess({ root: target, env: { ...env, PATH: `${NO_GH}:${env.PATH ?? ''}` } })));
  assert.ok(seen.some((line) => line.includes(target)), seen.join('\n'));
});

// protects: [1814-23173a] the sign-in check reading another environment than the one the doctor was handed
test("the doctor's sign-in check runs claude auth status in its injected environment, never this process's", () => {
  const bin = tmp('claude');
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$STUB_LOGIN" = in ]; then echo \'{"loggedIn":true,"authMethod":"claude.ai"}\'; else echo \'{"loggedIn":false}\'; fi\n', { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try {
    const login = (/** @type {Record<string, string>} */ more) => defaultIo({ env: { HOME: tmp('home'), PATH: process.env.PATH ?? '', RT_PLATFORM_STANDIN: 'linux', ...more }, root: tmp('root') }).login();
    assert.deepEqual([login({ STUB_LOGIN: 'in' }), login({})], [true, false]);
  } finally {
    process.env.PATH = before;
  }
});

/** A PATH of the test's own, with `sed` and, where given, a stand-in node. @param {string | null} node */
function shellPath(node) {
  const bin = tmp('bin');
  fs.symlinkSync(spawnSync('sh', ['-c', 'command -v sed'], { encoding: 'utf8' }).stdout.trim(), path.join(bin, 'sed'));
  if (node != null) fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\n${node}\n`, { mode: 0o755 });
  return bin;
}

test('bash train/doctor.sh: no node, or Node 22, is one FAIL with its fix: line and exit 1; Node 24 runs the doctor with its arguments', () => {
  const run = (/** @type {string} */ bin) => spawnSync('/bin/bash', [SHELL, '--json'], { encoding: 'utf8', env: { PATH: bin, HOME: os.tmpdir() } });
  const none = run(shellPath(null));
  assert.deepEqual([none.status, none.stdout], [1, 'FAIL Node 24 or newer installed (no node on the PATH)\n     fix: nvm install 24 (on macOS, brew install node@24), then run this again\n']);
  const old = run(shellPath('echo 22'));
  assert.deepEqual([old.status, old.stdout.split('\n')[0]], [1, 'FAIL Node 24 or newer installed (Node 22)']);
  const current = run(shellPath('if [ "$1" = -p ]; then echo 24; else echo "ran $*"; fi'));
  assert.deepEqual([current.status, current.stdout], [0, `ran ${DOCTOR} --json\n`]);
});

test('the rt-setup skill runs the doctor before the setup, once rt setup has laid the system and before the wizard reads, and its copy is the source', () => {
  const source = fs.readFileSync(path.join(ROOT, 'skills', 'rt-setup', 'SKILL.md'), 'utf8');
  assert.equal(fs.readFileSync(path.join(ROOT, '.claude', 'skills', 'rt-setup', 'SKILL.md'), 'utf8'), source);
  const script = source.slice(source.indexOf('## The script'));
  const at = ['rt setup --dry-run', 'bash rational-trains/train/doctor.sh --before-setup', 'wizard.mjs --plan --json --quick'].map((s) => script.indexOf(s));
  assert.ok(at.every((i, n) => i > (n ? at[n - 1] : 0)), `in order: ${at}`);
});

// protects: [2127-282cf7] a dispatcher agent or line no reader can read passing the doctor quietly, or its values in the row
test('[2127-282cf7] schedule.lines: a warn naming each line or LaunchAgent none can read, masked, with --install as its fix; ok with the count read', () => {
  const line = scheduleLine({ schedule: '4-59/20 * * * *', env: 'RT_OWNERS=a', script: '/s/train/dispatch.sh', log: '/l', deployment: 'shop' });
  const agent = unreadLine('the LaunchAgent /h/x.plist is not read (outside the subset)', 'mac');
  const row = (/** @type {string} */ platform, /** @type {Record<string, string>} */ said) => trap('schedule.lines', machine({ platform, said }).io);
  const good = row('linux', { 'crontab -l': `${line}\n` });
  assert.deepEqual([good.level, good.found], ['ok', '1 deployment read']);
  const mac = row('darwin', { [`${process.execPath} ${path.join(ROOT, 'train', 'dispatch.mjs')} --schedule`]: `${line}\n${agent}\n` });
  assert.deepEqual([mac.level, mac.found], ['warn', 'the LaunchAgent /h/x.plist is not read (outside the subset)']);
  const other = line.replace('/train/dispatch.sh', '/train/other.sh');
  const bad = row('linux', { 'crontab -l': `${other}\n` });
  assert.deepEqual([bad.level, bad.found], ['warn', `${other.replace('RT_OWNERS=a', 'RT_OWNERS=…')}: the word after its NAME=value assignments is no …/train/dispatch.sh`]);
  assert.match(String(bad.fix), /train\/dispatch\.sh --install from its checkout, in manual mode$/);
});

// protects: [2159-82da80] a skill listed twice in an account's sessions the doctor does not name, or a shared pointer the overrides hide named as a duplicate
test('[2159-82da80] skills.listed-once: ok without the plugin and with it ruled beside the shared pointers; a warn per account where the plugin is on in its own settings alone', () => {
  const home = tmp('listing');
  const root = path.join(home, 'code', 'product');
  const [main, family] = ['.claude', '.claude-family'].map((d) => path.join(home, d));
  const put = (/** @type {string} */ file, /** @type {string} */ text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
  const shared = ['train-groom', 'train-review'];
  for (const dir of [path.join(root, '.claude'), main, family]) for (const n of shared) put(path.join(dir, 'skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: x\n---\n`);
  const io = defaultIo({ env: { HOME: home, USER: 'u' }, root, accounts: () => [{ name: 'main', dir: main }, { name: 'family', dir: family }] });
  const rows = () => runChecks(io, [check('skills.listed-once')]).checks.map((r) => [r.level, r.found, r.fix]);
  const cat = catalog();
  const skills = fs.readdirSync(path.join(ROOT, 'skills'));

  assert.deepEqual(rows(), [['ok', 'main: 2, family: 2 skills, each listed once', null]], 'no plugin: a pointer over the copy of its name');
  put(path.join(root, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [cat.key]: true }, skillOverrides: Object.fromEntries(skills.flatMap((n) => [[n, 'off'], [`${cat.plugin}:${n}`, 'on']])) }));
  assert.deepEqual(rows(), [['ok', `main: ${skills.length}, family: ${skills.length} skills, each listed once beside ${cat.key}`, null]], 'the shared pointers kept, hidden');
  fs.rmSync(path.join(root, '.claude', 'settings.json'));
  put(path.join(family, 'settings.json'), JSON.stringify({ enabledPlugins: { [cat.key]: true } }));
  const install = 'claude plugin install rational-trains@rational-delivery --scope user';
  const unnamed = rows();
  assert.deepEqual([unnamed.length, unnamed[0][0], /its marketplace, rational-delivery, is not registered there/.test(unnamed[0][1])], [1, 'warn', true], unnamed[0][1]);
  assert.match(unnamed[0][2], /--only plugin, and answer user: it names the marketplace in ~\/\.claude-family\/settings\.json and prints the commands/, 'no source to add it from');
  put(path.join(family, 'plugins', 'known_marketplaces.json'), JSON.stringify({ [cat.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system' } } }));
  assert.deepEqual([rows()[0][1].includes('it is not installed there'), rows()[0][2]], [true, `\`CLAUDE_CONFIG_DIR=~/.claude-family ${install}\``], 'for that account, whatever the shell has');
  const at = path.join(family, 'plugins', 'cache');
  put(path.join(family, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { [cat.key]: [{ scope: 'user', installPath: at }] } }));
  assert.equal(rows()[0][2], `\`CLAUDE_CONFIG_DIR=~/.claude-family ${install}\``, 'recorded, its folder gone: an update would find nothing to do');
  put(path.join(at, MARKETPLACE_FILE), JSON.stringify({ name: cat.marketplace, plugins: [{ name: cat.plugin }] }));
  for (const n of shared) put(path.join(at, 'skills', n, 'SKILL.md'), '---\ndescription: x\n---\n');
  const [[level, found, fix], ...more] = rows();
  assert.deepEqual([level, found, more], ['warn', `~/.claude-family (family) lists ${shared.join(', ')} twice here, a copy or a pointer beside ${cat.plugin}:<name>, so every session pays for each description twice`, []]);
  assert.match(fix, /^node \S*train\/setup\/wizard\.mjs --only plugin, and answer user: it writes the overrides into ~\/\.claude-family\/settings\.json$/);
  put(path.join(root, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [cat.key]: true } }));
  assert.match(String(rows()[0][2]), /^node \S*lib\/skills\.mjs --sync, then commit \.claude\/settings\.json$/, "the team's file turns it on: its own cure");
});

// protects: a repair that Claude Code refuses, since the managed settings and the account's name two sources (unit)
test("[2900-6d4fed] where the managed settings name another source than the account's, the cure is theirs, the account's entry changed first", () => {
  const cat = catalog();
  const [mine, managed] = ['/a/settings.json', '/etc/claude-code/managed-settings.json'];
  const source = (/** @type {string} */ ref) => ({ extraKnownMarketplaces: { [cat.marketplace]: { source: { source: 'github', repo: 'o/r', ref } } } });
  const files = /** @type {Record<string, unknown>} */ ({ [mine]: source('v0.8.13'), [managed]: source('v0.8.14') });
  const from = { read: (/** @type {string} */ f) => (files[f] ? JSON.stringify(files[f]) : null), list: () => [], platform: 'linux' };
  assert.equal(
    accountCure('/a', cat, {}, from),
    `change the source of extraKnownMarketplaces.${cat.marketplace} in ${mine} to the one in ${managed}, then \`claude plugin marketplace add o/r@v0.8.14\`, then \`claude plugin install ${cat.key} --scope user\``,
  );
  assert.equal(accountCommands('/a', { source: 'git', url: 'https://example.com/r.git', ref: 'v1' }, cat, from)[0].at(-1), 'https://example.com/r.git#v1', 'its ref too, or the registration is on another source again');
});
