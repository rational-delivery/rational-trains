// @ts-check
// #2375: a conductor's tmux server started outside its caller's process tree and cgroup, so a chat or shell that ends does
// not take the conductor with it; docs/designs/train-dispatcher.md has how and why.
import fs from 'node:fs';
import path from 'node:path';

import { firstLine, userBus } from '../lib/command-result.mjs';
import { named } from '../lib/files.mjs';
import { standIn } from '../lib/platform.mjs';

const NAME = /^[A-Za-z_]\w*$/;
/** systemd sets these for the unit it starts: the caller's would name the caller's unit. */
const UNIT_OWN = /^(INVOCATION_ID|JOURNAL_STREAM|SYSTEMD_EXEC_PID|MANAGERPID|NOTIFY_SOCKET|LISTEN_(PID|FDS|FDNAMES)|WATCHDOG_(PID|USEC))$/;

/** The systemd unit, or the launchd label, of the server a start of train `n` creates. @param {string | null | undefined} deployment @param {number} n */
const unitOf = (deployment, n) => `${named('rt-conductor', deployment ?? null)}-${Number(n)}`;

/** A server that could not be asked is taken for none: the launcher's start then finds the one there, if any. @param {any} c @param {any} run @param {string} socket */
const serverUp = (c, run, socket) => {
  try {
    return run(c.tmux, ['-L', socket, 'list-sessions', '-F', '#{pid}'], { timeout: 30_000 }).status === 0;
  } catch {
    return false;
  }
};

/** A stood-in tmux (DISPATCH_TMUX, a test's) never reaches a real launcher; `c.launchOn` stands in a host's platform. @param {any} c */
const hostOf = (c) => c.launchOn ?? (c.env?.DISPATCH_TMUX ? null : standIn(c.env));

/** @param {Record<string, string | undefined>} env @returns {Record<string, string>} */
const defined = (env) => Object.fromEntries(Object.entries(env).filter(([k, v]) => v != null && NAME.test(k) && !UNIT_OWN.test(k)));

/**
 * Linux: a transient user service the server's fork stays in (`Type=forking`), the caller's environment by name, never a value in an argument;
 * a name the job unsets is unset from the user manager's too. An out-of-memory pane is not the server's end (`OOMPolicy=continue`).
 * The server's exit kills it alone (`KillMode=process`, #2523): the lanes left in the unit run on for a resume, and the unit, inactive, is
 * collected once they end; while they run its name stays taken, so a start then takes the name with a suffix.
 * Only for a user who lingers: without it the user manager, and the unit, end at the last logout, which a cron tick's server outlives.
 * @typedef {{ n: number, args: string[], timeout?: number, env?: Record<string, string | undefined> }} Job  args: tmux's, `-L <socket> new-session …`
 * @param {any} c @param {(cmd: string, args: string[], o?: any) => any} run @param {Job} job
 */
function systemd(c, run, { n, args, ...o }) {
  const env = { ...o.env, ...userBus({ ...process.env, ...o.env }) };
  const state = run('systemctl', ['--user', 'is-system-running'], { timeout: 30_000, env });
  if (!/^[a-z-]+$/.test(String(state.stdout ?? '').trim())) return { why: 'no user bus here' };
  const linger = run('loginctl', ['show-user', String(process.getuid?.()), '-p', 'Linger', '--value'], { timeout: 30_000, env });
  if (String(linger.stdout ?? '').trim() !== 'yes') return { why: 'this user does not linger, so a unit would end at the last logout; loginctl enable-linger lets it' };
  const base = unitOf(c.deployment, n);
  const held = run('systemctl', ['--user', 'show', '-p', 'LoadState', '--value', `${base}.service`], { timeout: 30_000, env });
  const unit = String(held.stdout ?? '').trim() === 'loaded' ? `${base}-${Date.now().toString(36)}` : base;
  const names = Object.keys(defined({ ...process.env, ...env })).map((k) => `--setenv=${k}`);
  const unset = Object.keys(o.env ?? {}).filter((k) => o.env?.[k] == null && NAME.test(k)).flatMap((k) => ['-p', `UnsetEnvironment=${k}`]);
  return { unit, made: run('systemd-run', ['--user', `--unit=${unit}`, '--collect', '--quiet', '-p', 'Type=forking', '-p', 'OOMPolicy=continue', '-p', 'KillMode=process', ...unset, ...names, '--', c.tmux, ...args], { ...o, env }) };
}

/** @param {unknown} s */
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** @param {string[]} list */
// nosemgrep: javascript.lang.security.html-in-template-string -- launchd's plist, never HTML: every value goes through xml()
const strings = (list) => list.map((s) => `<string>${xml(s)}</string>`).join('');
/** launchd runs a bare name on its own short PATH. @param {string} cmd @param {string} [PATH] */
const onPath = (cmd, PATH = '') => (cmd.includes('/') ? cmd : (PATH.split(':').map((d) => path.join(d, cmd)).find((f) => fs.existsSync(f)) ?? cmd));

/**
 * macOS: a launchd job in the user's GUI domain that leaves the server it forks (`AbandonProcessGroup`), unthrottled as the dispatcher's own agent
 * (`ProcessType Interactive`); its plist, which holds the environment, is gone once loaded.
 * @param {any} c @param {(cmd: string, args: string[], o?: any) => any} run @param {Job} job
 */
function launchd(c, run, { n, args, ...o }) {
  const label = unitOf(c.deployment, n);
  const env = defined({ ...process.env, ...o.env });
  const domain = `gui/${process.getuid?.()}`;
  const plist = path.join(c.stateDir, `${label}.plist`);
  // nosemgrep: javascript.lang.security.html-in-template-string -- launchd's plist, never HTML: every value goes through xml()
  const vars = Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join('');
  fs.mkdirSync(c.stateDir, { recursive: true });
  fs.rmSync(plist, { force: true });
  fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>${xml(label)}</string><key>ProgramArguments</key><array>${strings([onPath(c.tmux, env.PATH), ...args])}</array><key>EnvironmentVariables</key><dict>${vars}</dict><key>RunAtLoad</key><true/><key>AbandonProcessGroup</key><true/><key>ProcessType</key><string>Interactive</string></dict></plist>\n`, { mode: 0o600 });
  try {
    run('launchctl', ['bootout', `${domain}/${label}`], { timeout: 30_000 });
    return { unit: label, made: run('launchctl', ['bootstrap', domain, plist], { timeout: 30_000 }) };
  } finally {
    fs.rmSync(plist, { force: true });
  }
}

/**
 * `tmux <args>` (`-L <socket> new-session …`) as `run` would run it, except that a start which creates the socket's server
 * creates it through the host's launcher; a server already up is reused as before. `said`: the start line's words, none or one.
 * @param {any} c @param {(cmd: string, args: string[], o?: any) => any} run @param {Job} job
 */
export function launch(c, run, job) {
  const { n, args, ...o } = job;
  const platform = hostOf(c);
  if (!platform || serverUp(c, run, args[1])) return { ...run(c.tmux, args, o), said: [] };
  let tried = null;
  try {
    tried = platform === 'darwin' ? launchd(c, run, job) : platform === 'linux' ? systemd(c, run, job) : null;
  } catch (error) {
    tried = { unit: unitOf(c.deployment, n), made: { status: null, stdout: '', stderr: '', error: String(error?.message ?? error) } };
  }
  if (tried?.made?.status === 0) return { ...tried.made, said: [`its tmux server in its own unit ${tried.unit} (#2375)`] };
  if (tried?.made && serverUp(c, run, args[1])) return { ...tried.made, said: [`its tmux server came up though ${tried.unit}'s launcher said ${firstLine(tried.made)}`] };
  const why = tried?.why ?? (tried?.made ? `${platform === 'darwin' ? 'launchctl' : 'systemd-run'} said ${firstLine(tried.made)}` : 'no launcher on this platform');
  return { ...run(c.tmux, args, o), said: [`its tmux server not detached from its caller (${why}): it ends with the session that started it (#2375)`] };
}
