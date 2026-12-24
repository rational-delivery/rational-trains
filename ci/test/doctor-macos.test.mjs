// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentFile, labelOf, renderAgent } from '../../lib/launchd.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { TRAPS, trapCheck } from '../../train/doctor/traps.mjs';
import { copySystem } from './fixtures/product.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HOME = '/Users/u';
const DARWIN = { skip: process.platform !== 'darwin' && 'the real run is macOS only; the cases above stand macOS in anywhere' };

/** A stood-in Mac: `shell` and `jobs` for where `command -v` finds a command on each PATH, `pmset` for `pmset -g custom`. */
function mac(/** @type {{ root?: string, shell?: Record<string, string>, jobs?: Record<string, string>, pmset?: string, files?: Record<string, string> }} */ { root = `${HOME}/code/product`, shell = {}, jobs = shell, pmset = '', files = {} } = {}) {
  return defaultIo({
    env: { HOME, USER: 'u', RT_PLATFORM_STANDIN: 'darwin' },
    root,
    read: (file) => files[file] ?? null,
    list: () => [],
    accounts: () => [{ name: 'main', dir: `${HOME}/.claude` }],
    run: (cmd, args) => {
      if (cmd === 'pmset') return { status: 0, stdout: pmset, stderr: '' };
      const at = cmd === 'sh' ? (args.length === 5 ? jobs[args[4]] : shell[args[3]]) : undefined;
      return { status: at ? 0 : 1, stdout: at ? `${at}\n` : '', stderr: '' };
    },
  });
}

const row = (/** @type {string} */ id, /** @type {ReturnType<typeof mac>} */ io) => runChecks(io, [...CORE, ...TRAPS.map(trapCheck)].filter((c) => c.id === id)).checks[0];

test("macOS: the checkout's folder, FAIL under ~/Documents, ~/Desktop or ~/Downloads, as the deployment check reads it", () => {
  assert.deepEqual([row('macos.folder', mac()).level, row('macos.folder', mac()).found], ['ok', '~/code/product']);
  const hidden = row('macos.folder', mac({ root: `${HOME}/Documents/product` }));
  assert.deepEqual([hidden.level, hidden.found, hidden.fix], ['fail', 'under ~/Documents', 'move it (e.g. ~/code): a LaunchAgent cannot read it without Full Disk Access']);
});

test('macOS: sleep on AC, a warning while it sleeps, never a FAIL', () => {
  assert.deepEqual([row('macos.sleep', mac({ pmset: 'Battery Power:\n sleep 1\nAC Power:\n sleep 0\n' })).level, row('macos.sleep', mac({ pmset: 'AC Power:\n sleep 0\n' })).found], ['ok', 'never on AC']);
  const sleeps = row('macos.sleep', mac({ pmset: 'AC Power:\n sleep 10\n' }));
  assert.deepEqual([sleeps.level, sleeps.required, sleeps.found], ['warn', false, 'nights run only while it is awake']);
  assert.match(String(sleeps.fix), /^System Settings → Battery → Options → Prevent automatic sleeping/);
});

test("macOS: a command found only on the shell's PATH (Homebrew), not on the scheduled jobs', is FAIL with its brew line", () => {
  const every = { tmux: '/opt/homebrew/bin/tmux', git: '/usr/bin/git', node: '/opt/homebrew/bin/node', claude: `${HOME}/.local/bin/claude`, [`${HOME}/.local/bin/claude`]: `${HOME}/.local/bin/claude`, curl: '/usr/bin/curl' };
  assert.deepEqual([row('macos.job-path', mac({ shell: every })).level, row('macos.job-path', mac({ shell: every })).found], ['ok', 'every one']);
  const shellOnly = row('macos.job-path', mac({ shell: every, jobs: { ...every, tmux: '', node: '' } }));
  assert.deepEqual([shellOnly.level, shellOnly.found, shellOnly.fix], ['fail', "on the shell's PATH only: tmux, node", 'brew install tmux, then brew install node@24']);
});

test('macOS: a claude the dispatcher does not start (Homebrew only, no ~/.local/bin/claude and no DISPATCH_CLAUDE) is FAIL, naming DISPATCH_CLAUDE', () => {
  const brew = { tmux: '/opt/homebrew/bin/tmux', git: '/usr/bin/git', node: '/opt/homebrew/bin/node', claude: '/opt/homebrew/bin/claude', curl: '/usr/bin/curl' };
  const r = row('macos.job-path', mac({ shell: brew }));
  assert.deepEqual([r.level, r.found], ['fail', 'the dispatcher starts ~/.local/bin/claude, and claude is at /opt/homebrew/bin/claude']);
  assert.match(String(r.fix), /^add DISPATCH_CLAUDE=\/opt\/homebrew\/bin\/claude to ~\/\.config\/rt-train\/dispatch\.env/);
});

test("macOS: the managed settings are read from /Library/Application Support/ClaudeCode, and Linux's tools are not asked for", () => {
  const off = row('claude.permissions', mac({ files: { '/Library/Application Support/ClaudeCode/managed-settings.json': JSON.stringify({ disableAutoMode: 'disable' }) } }));
  assert.deepEqual([off.level, off.found], ['fail', 'auto mode switched off in /Library/Application Support/ClaudeCode/managed-settings.json']);
  const ids = runChecks(mac(), [...CORE, ...TRAPS.map(trapCheck)].filter((c) => c.id.startsWith('tool.') || c.id.startsWith('macos.') || c.id.startsWith('wsl.') || c.id.startsWith('linux.'))).checks.map((c) => c.id);
  assert.deepEqual(ids, ['tool.git', 'tool.tmux', 'tool.curl', 'tool.claude', 'macos.folder', 'macos.sleep', 'macos.job-path']);
});

// protects: rt doctor outside a product, on every Mac, warning with a file's address in place of the schedule (process)
test('#2703 rt doctor on a Mac, outside a product, reads the schedule with no warning', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-macos-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const release = copySystem(path.join(releasesDir(home), '0.9.1', SYSTEM_FOLDER), { tests: false });
  const agent = agentFile(home, labelOf('dispatcher', 'shop'));
  fs.mkdirSync(path.dirname(agent), { recursive: true });
  fs.writeFileSync(agent, renderAgent({ label: labelOf('dispatcher', 'shop'), program: ['/w/rational-trains/train/dispatch.sh', '--tick'], env: { RT_DEPLOYMENT: 'shop' }, minutes: [4, 24, 44], log: '/l' }));
  const r = spawnSync(process.execPath, [path.join(release, 'train', 'rt.mjs'), 'doctor', '--json'], { encoding: 'utf8', cwd: home, env: { HOME: home, PATH: process.env.PATH, USER: 'u', RT_PLATFORM_STANDIN: 'darwin' }, timeout: 300_000 });
  const read = JSON.parse(r.stdout).checks.find((/** @type {{ id: string }} */ c) => c.id === 'schedule.lines');
  assert.deepEqual([read.level, read.found], ['ok', '1 deployment read'], r.stderr);
});

test('on a real Mac, the doctor runs whole and reads as macOS', DARWIN, () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'train', 'doctor.mjs'), '--json'], { encoding: 'utf8', cwd: ROOT, timeout: 120_000 });
  const json = JSON.parse(r.stdout);
  assert.equal(r.status, json.status);
  assert.equal(json.checks[0].found, 'macOS');
  assert.ok(json.checks.some((/** @type {{ id: string }} */ c) => c.id === 'macos.job-path') && !json.checks.some((/** @type {{ id: string }} */ c) => c.id === 'tool.crontab'));
});
