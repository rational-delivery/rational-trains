// @ts-check
// The deployment check's verdicts on this machine alone: its platform, the jobs' commands, the Claude logins, and macOS's
// folders, sleep and LaunchAgents (#2594, moved out of deployment.mjs whole).
import fs from 'node:fs';
import path from 'node:path';

import { loginsOut } from '../lib/claude-login.mjs';
import { agentFile, agentState, readAgent } from '../lib/launchd.mjs';
import { isWsl, jobEnv, PlatformError, platformOf, standIn } from '../lib/platform.mjs';
import { ENV_FILE, MACHINE_DIR } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { ticksIn } from './dispatch-cron.mjs';
import { bad, notMine, ok } from './verdict.mjs';
import { readProgram } from './watch/schedule-line.mjs';

/** @typedef {import('./deployment.mjs').Io} Io */
/** @typedef {import('./verdict.mjs').Verdict} Verdict */

/** @param {string} file */
export const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** The commands every scheduled job runs, with the code host's own (#2920). @param {Pick<import('../lib/code-host/remotes.mjs').Needs, 'tools'>} needs */
export const jobCommands = ({ tools }) => ['tmux', 'git', ...tools, 'node', 'claude', 'curl'];
const HIDDEN_FOLDERS = Object.freeze(['Documents', 'Desktop', 'Downloads', path.join('Library', 'Mobile Documents')]);

/** @param {Record<string, string | undefined>} env @returns {{ platform: 'linux' | 'darwin' | null, why?: string }} */
export function platformRead(env) {
  try {
    return { platform: platformOf(standIn(env)) };
  } catch (error) {
    if (!(error instanceof PlatformError)) throw error;
    return { platform: null, why: error.message };
  }
}

/** io.run's answer as a spawn's: null is a non-zero exit. @param {Io} io */
export const runOf = (io) => (/** @type {string} */ command, /** @type {string[]} */ args) => ((out) => (out == null ? { status: 1 } : { status: 0, stdout: out }))(io.run(command, args));

/** @param {string | null} text */
const firstWord = (text) => text?.trim().split(/\s+/)[0] || '?';

/** @param {{ platform: string | null, why?: string }} read @param {Io} io @returns {Verdict} */
export function platformVerdict(read, io) {
  if (!read.platform) return bad(String(read.why));
  const name = read.platform === 'darwin' ? `macOS ${firstWord(io.run('sw_vers', ['-productVersion']))} (${firstWord(io.run('uname', ['-m']))})` : isWsl() ? 'Linux (WSL)' : 'Linux';
  return io.env.RT_PLATFORM_STANDIN ? bad(`${name}, stood in by RT_PLATFORM_STANDIN, which is for tests: unset it`) : ok(name);
}

const HOMEBREW_BINS = Object.freeze(['/opt/homebrew/bin', '/usr/local/bin']);

/**
 * On the PATH a scheduled job gets, never the shell's: Homebrew on zsh's PATH alone passes there and fails at night.
 * The dispatcher starts DISPATCH_CLAUDE, else ~/.local/bin/claude by its full path, so a claude found elsewhere stays ❌ (#335).
 * @param {Io} io @param {'linux' | 'darwin'} platform @param {{ commands: readonly string[], claude: string | null | undefined, deployment: string | null }} o
 * @returns {Verdict}
 */
export function commandsVerdict(io, platform, { commands, claude, deployment }) {
  const PATH = jobEnv({ home: io.home, platform }).PATH;
  const where = (/** @type {string} */ name, /** @type {string} */ dirs) => (io.run('sh', ['-c', 'PATH=$1; command -v "$2"', 'sh', dirs, name]) ?? '').trim();
  const of = (/** @type {string} */ name) => (name === 'claude' ? claude || path.join(io.home, '.local', 'bin', 'claude') : name);
  const missing = commands.filter((name) => !where(of(name), PATH));
  if (!missing.length) return ok(undefined);
  const anywhere = [...new Set([PATH, io.env.PATH ?? '', ...HOMEBREW_BINS].join(':').split(':').filter(Boolean))].join(':');
  const found = !claude && missing.includes('claude') ? where('claude', anywhere) : '';
  const absent = found ? missing.filter((m) => m !== 'claude') : missing;
  const formulae = absent.filter((m) => m !== 'claude');
  const brew = platform !== 'darwin' ? [] : [...(formulae.length ? [`brew install ${formulae.join(' ')}`] : []), ...(absent.includes('claude') ? ['brew install --cask claude-code'] : [])];
  const file = `~/.config/${MACHINE_DIR}/${deployment == null ? 'dispatch.env' : 'dispatch-<deployment>.env'}`;
  return bad(
    [
      ...(absent.length ? [`${absent.join(', ')} not on their PATH (${PATH})${brew.length ? `: ${brew.join(', then ')}` : ''}`] : []),
      ...(found ? [`claude is at ${found}, but the dispatcher starts ~/.local/bin/claude: add DISPATCH_CLAUDE=${found} to ${file}`] : []),
    ].join('; '),
  );
}

/** @param {Io} io @param {boolean} mac @param {{ name: string, dir: string }[]} accounts @param {string | null | undefined} [claude] @returns {Verdict} */
export function loginVerdict(io, mac, accounts, claude) {
  const { out, kicked } = loginsOut(accounts, { run: runOf(io), env: io.env, home: io.home, platform: mac ? 'darwin' : 'linux', claude });
  if (out.length) return bad(`${out.join(', ')}: ${mac ? 'no Keychain item and ' : ''}no .credentials.json in its folder, so the gate cannot read the windows: sign in with claude, then /login`);
  return kicked.length ? bad(`${kicked.join(', ')}: \`claude auth status\` reads "not logged in" in a kicked tick's environment (HOME, USER, LOGNAME, SHELL and the jobs' PATH alone), so a conductor that tick starts is logged out: sign in with claude there, then /login`) : ok(accounts.length > 1 ? `all ${accounts.length} accounts` : undefined);
}

/** @param {import('../lib/settings.mjs').Settings} settings @returns {Verdict} */
export function keyVerdict(settings) {
  return settings.atLevel('anthropicApiKey', 'local') ? ok('RT_CLAUDE_ACCESS=api-key: no login, Claude runs on ANTHROPIC_API_KEY and the gate reads no usage window') : bad(`RT_CLAUDE_ACCESS=api-key, and no settings file holds ANTHROPIC_API_KEY: put it in ${ENV_FILE}, where the conductor's key helper reads it`);
}

/** @param {string} checkout @param {string} home @returns {Verdict} */
export function folderVerdict(checkout, home) {
  const under = HIDDEN_FOLDERS.find((f) => {
    const rel = path.relative(path.join(home, f), checkout);
    return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
  });
  return under ? bad(`under ~/${under}: move it (e.g. ~/code): a LaunchAgent cannot read it without Full Disk Access`) : ok(undefined);
}

/** `pmset -g custom`'s AC Power section: `pmset -g` shows only the power source in use. @param {string | null} text @returns {Verdict} */
export function sleepVerdict(text) {
  const ac = /^AC Power:[^\n]*\n((?:[ \t][^\n]*(?:\n|$))*)/m.exec(text ?? '')?.[1] ?? '';
  const minutes = /^\s*sleep\s+(\d+)/m.exec(ac)?.[1];
  if (minutes == null) return notMine('pmset -g custom gave no sleep setting on AC, so whether it sleeps through the night is not known');
  if (Number(minutes) === 0) return ok('never on AC');
  return notMine('nights run only while it is awake (System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off)');
}

/** The agent runs this worktree's dispatch.sh, in a shell of a person's too, or the launcher on it. @param {string[] | undefined} program @param {string} worktree */
function agentTicks(program, worktree) {
  if (program?.includes(path.join(worktree, `${systemPrefix()}train/dispatch.sh`))) return true;
  const read = readProgram(program);
  return read !== null && ticksIn(read, worktree);
}

/**
 * Login Items' switch first: a switched-off agent reads as not loaded too.
 * @param {Io} io @param {string} label @param {string} fix @param {string} [worktree] the one its program must tick
 * @returns {Verdict}
 */
export function agentVerdict(io, label, fix, worktree) {
  const state = agentState({ label, run: runOf(io) });
  if (state.disabled) return bad('switched off in System Settings → General → Login Items ("Allow in the Background"): switch it on');
  if (!state.loaded) return bad(`not loaded: ${fix}`);
  if (worktree && !agentTicks(readAgent(readText(agentFile(io.home, label)) ?? '')?.program, worktree)) return bad(`its program is not this deployment's ${systemPrefix()}train/dispatch.sh: ${fix}`);
  return ok(undefined);
}

