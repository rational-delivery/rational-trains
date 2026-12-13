// @ts-check
import path from 'node:path';

import { FALLBACK, sandboxVerdict } from '../../cloud-reviewer/lib/codex-sandbox.mjs';
import { conductorClaude } from '../../lib/config.mjs';
import { jobEnv } from '../../lib/platform.mjs';
import { MACHINE_DIR } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { tilde, where } from './core.mjs';

/**
 * @typedef {import('./core.mjs').Io} Io
 * @typedef {{ problem: boolean, found: string, fix?: string }} Seen  `fix` where it depends on what was found
 * @typedef {{ platform: 'wsl' | 'linux' | 'darwin', id: string, label: string, required: boolean, test: (io: Io) => Seen, fix: string }} Trap
 */

const LINUX_OWN = Object.freeze(['node', 'git', 'claude']);
/** The scheduled jobs' commands the core list knows; the code host's join with its adapter (#1506). */
const JOB_COMMANDS = Object.freeze(['tmux', 'git', 'node', 'curl']);
/** @type {Readonly<Record<string, string>>} */
const BREW = Object.freeze({ node: 'node@24' });
const DISPATCH_ENV = ['~/.config/', MACHINE_DIR, '/dispatch.env (dispatch-<deployment>.env for a named one)'].join('');

/** #2099: the probe's one write is its temporary folder; the doctor keeps no verdict. @param {Io} io @returns {Seen} */
function codexSandbox(io) {
  if (!where(io, 'codex')) return { problem: false, found: 'codex not installed' };
  const v = sandboxVerdict({ run: io.run, read: io.read, env: io.env, write: false, fresh: Boolean(io.fresh) });
  if (v.state === 'ok') return { problem: false, found: `reads a file (codex-cli ${v.version})` };
  if (v.state === 'refused') return { problem: true, found: `refused: ${v.refusal}`, fix: `${v.cure}\n${FALLBACK}` };
  return { problem: true, found: `unknown: ${v.why}`, fix: `once Codex can answer (codex login, or the plan's limit reset), probe again: node ${systemPrefix()}train/doctor.mjs --fresh` };
}

/** `[boot] systemd=true`, read as an ini file. @param {string} text */
function systemdOn(text) {
  let section = '';
  for (const line of text.split('\n')) {
    const head = /^\s*\[([^\]]+)\]/.exec(line);
    if (head) section = head[1].trim().toLowerCase();
    else if (section === 'boot' && /^\s*systemd\s*=\s*true\s*(?:[#;].*)?$/i.test(line)) return true;
  }
  return false;
}

/** One row per trap: a trap found at an acceptance is one row here and one test case (#1505). @type {readonly Trap[]} */
export const TRAPS = Object.freeze([
  {
    platform: 'wsl',
    id: 'wsl.checkout',
    label: 'WSL: the checkout in the Linux filesystem',
    required: true,
    test: (io) => ({ problem: /^\/mnt\/[a-z]\//i.test(io.checkout), found: tilde(io.checkout, io.home) }),
    fix: 'clone it into the Linux home (~/), not under /mnt/<drive>/: bind mounts there are slow and lose executable bits',
  },
  {
    platform: 'wsl',
    id: 'wsl.autocrlf',
    label: "WSL: git's core.autocrlf",
    required: false,
    test: (io) => {
      const value = io.run('git', ['config', '--get', 'core.autocrlf']).stdout.trim();
      return { problem: value.toLowerCase() === 'true', found: value || 'unset' };
    },
    fix: 'git config --global core.autocrlf input',
  },
  {
    platform: 'wsl',
    id: 'wsl.windows-path',
    label: "WSL: node, git and claude are Linux's own",
    required: true,
    test: (io) => {
      const windows = LINUX_OWN.map((name) => [name, where(io, name)]).filter(([, at]) => at.startsWith('/mnt/'));
      return { problem: windows.length > 0, found: windows.length ? windows.map(([name, at]) => `${name} at ${tilde(at, io.home)}`).join(', ') : 'none under /mnt/' };
    },
    fix: "install the Linux one (sudo apt install git, nvm install 24, Claude Code's install script), or appendWindowsPath=false under [interop] in /etc/wsl.conf, then wsl --shutdown",
  },
  {
    platform: 'wsl',
    id: 'wsl.systemd',
    label: 'WSL: systemd on',
    required: true,
    test: (io) => {
      const on = systemdOn(io.read('/etc/wsl.conf') ?? '');
      return { problem: !on, found: on ? '[boot] systemd=true' : 'not in /etc/wsl.conf' };
    },
    fix: 'put [boot] systemd=true in /etc/wsl.conf, then wsl --shutdown',
  },
  {
    platform: 'linux',
    id: 'linux.linger',
    label: "Linux: your systemd instance lingers after you log out",
    required: false,
    test: (io) => {
      const on = io.exists(`/var/lib/systemd/linger/${io.user}`);
      return { problem: !on, found: on ? 'yes' : 'no' };
    },
    fix: 'loginctl enable-linger $USER',
  },
  {
    platform: 'linux',
    id: 'linux.codex-sandbox',
    label: "Linux: Codex's sandbox lets codex exec -s read-only read a file",
    required: false,
    test: codexSandbox,
    fix: FALLBACK,
  },
  {
    platform: 'darwin',
    id: 'macos.job-path',
    label: "macOS: the scheduled jobs' PATH finds the commands, and the dispatcher its claude",
    required: true,
    test: (io) => {
      const PATH = jobEnv({ home: io.home, platform: 'darwin' }).PATH;
      const shellOnly = JOB_COMMANDS.filter((name) => !where(io, name, PATH) && where(io, name));
      // The dispatcher starts DISPATCH_CLAUDE, else ~/.local/bin/claude or Desktop's own by its full path, never a claude off the PATH.
      const claude = io.settings()?.get('claudeCommand') || conductorClaude({ home: io.home, env: io.env, platform: 'darwin', list: io.list, isFile: io.exists }) || path.join(io.home, '.local', 'bin', 'claude');
      const elsewhere = where(io, claude, PATH) ? '' : where(io, 'claude');
      const found = [...(shellOnly.length ? [`on the shell's PATH only: ${shellOnly.join(', ')}`] : []), ...(elsewhere ? [`the dispatcher starts ${tilde(claude, io.home)}, and claude is at ${tilde(elsewhere, io.home)}`] : [])];
      const fixes = [...shellOnly.map((name) => `brew install ${BREW[name] ?? name}`), ...(elsewhere ? [`add DISPATCH_CLAUDE=${elsewhere} to ${DISPATCH_ENV}`] : [])];
      return { problem: found.length > 0, found: found.join('; ') || 'every one', fix: fixes.join(', then ') };
    },
    fix: ['brew install <name>, or its absolute path in', DISPATCH_ENV].join(' '),
  },
]);

/** @param {Trap} trap @returns {import('./core.mjs').Check} */
export const trapCheck = (trap) => ({
  id: trap.id,
  label: trap.label,
  required: trap.required,
  platforms: [trap.platform],
  run: (io) => {
    const seen = trap.test(io);
    if (!seen.problem) return { level: 'ok', found: seen.found };
    return { level: trap.required ? 'fail' : 'warn', found: seen.found, fix: seen.fix || trap.fix };
  },
});
