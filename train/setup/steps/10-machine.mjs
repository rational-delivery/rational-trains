// @ts-check
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { signedIn } from '../../../lib/claude-login.mjs';
import { ghLogin, INSTALL as GH_INSTALL } from '../../../lib/code-host/github/doctor.mjs';
import { claudeCli, defaultLogins, desktopCliDir } from '../../../lib/config.mjs';
import { isWsl, PlatformError, platformOf, standIn } from '../../../lib/platform.mjs';
import { runtimeVerdict } from '../../../lib/runtime.mjs';
import { ConfigError } from '../../../lib/settings.mjs';
import { withUserBus } from '../../../lib/command-result.mjs';
import { MARK } from '../../deployment.mjs';
import { INSTALL as CORE_INSTALL } from '../../doctor/core.mjs';
import { IDENTITY, NO_IDENTITY } from '../bootstrap.mjs';
import { coresOf, LANE_FLOOR } from '../../lane-budget.mjs';
import { defaultAccount } from '../../usage.mjs';
import { gateAccounts, subscriptionAt } from '../claude-accounts.mjs';
import { AGAIN, settingsRefused } from './40-product.mjs';

const SYSTEM = fileURLToPath(new URL('../../../', import.meta.url));
const GIB = 1024 ** 3;
const GCLOUD = 'https://cloud.google.com/sdk/docs/install';
const PROJECT = /^[a-z][a-z0-9:.-]*[a-z0-9]$/;
const SERVICE_UP = /^(?:running|degraded|starting|initializing)$/;

/** [macOS, Linux]; null where the OS needs none. The core rows are the doctor's (#1505), gh's its code host adapter's (#1506). */
export const INSTALL = Object.freeze({
  ...CORE_INSTALL,
  gh: GH_INSTALL,
  gcloud: [GCLOUD, GCLOUD],
  bq: ['gcloud components install bq', 'sudo apt install google-cloud-cli'],
});

/**
 * @typedef {import('../wizard.mjs').Io} Io
 * @typedef {{ mark: string, text: string }} Line
 * @typedef {keyof typeof INSTALL} Tool
 */

/** #67: the lanes this machine holds and the test workers each gets. @param {number} cores @param {number} bytes */
export function suggestLanes(cores, bytes) {
  const lanes = Math.max(1, Math.min(3, Math.floor(cores / 4), Math.floor(bytes / GIB / 8)));
  return { lanes, workers: Math.max(LANE_FLOOR, Math.floor(cores / lanes)) };
}

/** Whether the loader finds ANTHROPIC_API_KEY, never its value; a refused one is not found. @param {import('../../../lib/settings.mjs').Settings} settings */
function hasApiKey(settings) {
  try {
    return settings.resolve('anthropicApiKey') != null;
  } catch (error) {
    if (error instanceof ConfigError) return false;
    throw error;
  }
}

/** #2305: the PATH's claude, else Claude Desktop's own, and its line. @param {Io} io @param {'linux' | 'darwin'} platform @param {string} install @returns {{ installed: boolean, line: Line }} */
function claudeFound(io, platform, install) {
  const cli = claudeCli({ env: io.env, home: io.home, platform, onPath: () => io.run('sh', ['-c', 'command -v "$1"', 'sh', 'claude']).stdout.trim() });
  if (!cli) return { installed: false, line: { mark: MARK.bad, text: `claude: missing from the PATH and from Claude Desktop's folder ${desktopCliDir(io.home, platform, io.env)}: ${install}, ${AGAIN}` } };
  return { installed: true, line: { mark: MARK.ok, text: `claude: found${cli.desktop ? `, Claude Desktop's own (${cli.path})` : ''}` } };
}

/**
 * @param {{ loginsOf?: typeof defaultLogins, wsl?: () => boolean, node?: string, cores?: () => number, memory?: () => number }} [o]
 * @returns {import('../wizard.mjs').Step}
 */
export function machineStep({ loginsOf = defaultLogins, wsl = () => isWsl(), node = process.versions.node, cores = coresOf, memory = os.totalmem } = {}) {
  // The facts hold verdicts alone, so #200 and the plan see no login's output; the lines wait here for apply.
  /** @type {WeakMap<object, Line[]>} */
  const held = new WeakMap();
  return {
    id: 'machine',
    title: 'This machine: the tools the trains need (Node, git, GitHub CLI, Claude Code, Google Cloud CLI, tmux), its service manager, and how much work it can take at once',
    detect: (io) => {
      /** @type {Line[]} */
      const lines = [];
      const ok = (/** @type {string} */ text) => lines.push({ mark: MARK.ok, text });
      const bad = (/** @type {string} */ text) => lines.push({ mark: MARK.bad, text });
      const none = (/** @type {string} */ text) => lines.push({ mark: MARK.notMine, text });
      let platform;
      try {
        platform = platformOf(standIn(io.env));
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
        const facts = { platform: null };
        held.set(facts, [{ mark: MARK.bad, text: `OS: ${error.message}, ${AGAIN} there` }]);
        return facts;
      }
      const mac = platform === 'darwin';
      const onWsl = !mac && wsl();
      ok(`OS: ${mac ? 'macOS' : onWsl ? 'Linux (WSL)' : 'Linux'}${io.env.RT_PLATFORM_STANDIN ? ', stood in for a test' : ''}`);
      const install = (/** @type {Tool} */ tool) => INSTALL[tool][mac ? 0 : 1];
      const has = (/** @type {Tool} */ tool) => io.run('sh', ['-c', 'command -v "$1"', 'sh', tool]).status === 0;
      /** @param {Tool} name @param {boolean} required */
      const tool = (name, required) => {
        const found = has(name);
        if (found) ok(`${name}: found`);
        else (required ? bad : none)(`${name}: missing: ${/^https:/.test(install(name)) ? `install it from ${install(name)}` : install(name)}, ${AGAIN}`);
        return found;
      };
      /** @type {ReturnType<typeof defaultLogins> | undefined} */
      let logins;
      const login = (/** @type {'claude' | 'gcloud'} */ name) => Boolean((logins ??= loginsOf(io.settings(), io.env, io.root))[name]());

      const verdict = runtimeVerdict({ tree: SYSTEM, node, run: io.run });
      const runtime = verdict.ok;
      (runtime ? ok : bad)(runtime ? `Node ${node}: ok${verdict.warn ? ", though this SQLite is newer than the trains' records are tested on" : ''}` : `Node ${node} cannot run this release (${verdict.reason}): ${install('node')}, ${AGAIN}`);

      const git = tool('git', true);
      const gh = { installed: tool('gh', true), signedIn: false, repo: false, project: false, gitCredential: false };
      if (gh.installed) {
        const r = io.run('gh', ['auth', 'status']);
        const login = ghLogin(`${r.stdout}\n${r.stderr}`);
        gh.signedIn = login.signedIn;
        gh.repo = Boolean(login.scopes?.includes('repo'));
        gh.project = Boolean(login.scopes?.includes('project'));
        if (!login.signedIn) bad(`gh: not signed in to github.com: gh auth login, ${AGAIN}`);
        else if (login.scopes === null) none('gh: the token lists no scopes (a fine-grained token?), so `repo` is not confirmed');
        else (gh.repo ? ok : bad)(`gh: signed in, ${gh.repo ? 'with' : 'without'} the \`repo\` scope${gh.repo ? '' : `: gh auth refresh -s repo, ${AGAIN}`}`);
        if (login.signedIn) (gh.project ? ok : none)(`gh: ${gh.project ? 'with' : 'no'} \`project\` scope${gh.project ? '' : `, which a board needs: gh auth refresh -s project, ${AGAIN}`}`);
      }
      if (git) {
        gh.gitCredential = io.run('git', ['config', '--get-urlmatch', 'credential.helper', 'https://github.com']).status === 0;
        (gh.gitCredential ? ok : bad)(`git: ${gh.gitCredential ? 'a' : 'no'} credential helper for https://github.com${gh.gitCredential ? '' : `, which the first copy of Rational Trains needs: gh auth setup-git, ${AGAIN}`}`);
        const identity = IDENTITY.every((args) => io.run('git', [...(io.root ? ['-C', io.root] : []), ...args]).status === 0);
        (identity ? ok : bad)(identity ? 'git: a name and email for commits' : `git: ${NO_IDENTITY}, ${AGAIN}`);
      }

      const found = claudeFound(io, platform, String(install('claude')));
      lines.push(found.line);
      const claude = { installed: found.installed, signedIn: false };
      if (claude.installed) {
        /** @type {{ name: string, dir: string }[]} */
        let accounts = [];
        let refused = null;
        try {
          accounts = gateAccounts(io.settings(), io.env);
        } catch (error) {
          if (!(error instanceof ConfigError)) throw error;
          refused = settingsRefused(error);
        }
        const home = path.resolve(defaultAccount(io.env).dir);
        const listed = accounts.length > 1 || accounts.some((a) => a.dir !== home);
        const stored = accounts.filter((a) => signedIn(a, { run: (c, args) => io.run(c, args, { timeoutMs: 15_000 }), env: io.env }));
        const subscribed = stored.filter((a) => (a.dir === home ? login('claude') : subscriptionAt(io, a.dir))).map((a) => a.name);
        const names = listed ? ` in your list of Claude accounts (${accounts.map((a) => a.name).join(', ')})` : '';
        claude.signedIn = subscribed.length > 0;
        if (refused) bad(`claude: ${refused}`);
        else if (subscribed.length) ok(`claude: signed in (the subscription${listed ? `; the accounts the trains use, signed in: ${subscribed.join(', ')}` : ''})`);
        else if (stored.length || !login('claude')) {
          const key = hasApiKey(io.settings());
          (key ? none : bad)(`claude: not signed in to the subscription${stored.length ? names : ''}${key ? ': Claude runs on your API key, billed per token' : `: claude auth login, ${AGAIN}`}`);
        }
        else bad(`claude: signed in, but with no saved sign-in the trains can read${names}${mac ? ' (no Keychain item)' : ''}: run claude and type /login in it, ${AGAIN}`);
      }

      const gcloud = { installed: tool('gcloud', false), account: false, project: /** @type {string | null} */ (null), bq: false };
      if (gcloud.installed) {
        gcloud.bq = tool('bq', false);
        gcloud.account = login('gcloud');
        const out = gcloud.account ? io.run('gcloud', ['config', 'get-value', 'project']) : null;
        const project = out?.status === 0 ? out.stdout.trim() : '';
        gcloud.project = PROJECT.test(project) ? project : null;
        if (!gcloud.account) none(`gcloud: no active account, which Google Cloud needs: gcloud auth login, which here moves no one's account, as none is active, ${AGAIN}`);
        else if (!gcloud.project) none(`gcloud: no project set, which Google Cloud needs: gcloud config set project <id>, ${AGAIN}`);
        else ok(`gcloud: an active account, the project ${gcloud.project}`);
      }
      const cloud = Boolean(gcloud.project);
      if (!cloud) none("Google Cloud: not used; the trains' records stay in a file on this machine, and the tests run here");

      const tmux = tool('tmux', true);
      const curl = tool('curl', true);
      const crontab = tool('crontab', !mac);
      const flock = mac ? false : tool('flock', true);
      if (mac) none('flock: not on macOS, and not needed there');
      let serviceManager;
      if (mac) {
        serviceManager = io.run('launchctl', ['print', `gui/${os.userInfo().uid}`]).status === 0;
        (serviceManager ? ok : bad)(`launchctl: ${serviceManager ? 'your login session' : `no desktop session of yours, where the trains' schedule loads: log in at the Mac itself, not over SSH, ${AGAIN}`}`);
      } else {
        const state = withUserBus(io.run, io.env)('systemctl', ['--user', 'is-system-running']).stdout.trim();
        serviceManager = SERVICE_UP.test(state);
        const booted = !serviceManager && SERVICE_UP.test(io.run('systemctl', ['is-system-running']).stdout.trim());
        const fix = booted ? 'loginctl enable-linger $USER, then log in again with XDG_RUNTIME_DIR set' : onWsl ? 'put [boot] systemd=true in /etc/wsl.conf, then wsl --shutdown' : "boot this Linux with systemd, which runs the trains' timers";
        (serviceManager ? ok : bad)(`systemctl --user: ${state || 'no user manager'}${serviceManager ? '' : `: ${fix}, ${AGAIN}`}`);
      }

      const n = cores();
      const memoryGiB = Math.round((memory() / GIB) * 10) / 10;
      const { lanes, workers } = suggestLanes(n, memory());
      lines.push({ mark: '', text: `suggested: ${lanes} lane${lanes > 1 ? 's' : ''}, ${workers} test workers each (${n} cores, ${memoryGiB} GiB)` });

      const facts = { platform, wsl: onWsl, node, runtime, git, gh, claude, gcloud, cloud, tmux, curl, crontab, flock, serviceManager, cores: n, memoryGiB, lanes, workers };
      held.set(facts, lines);
      return facts;
    },
    questions: () => [],
    apply: (facts) => {
      const lines = held.get(facts) ?? [];
      return { lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands: [] };
    },
  };
}

export const step = machineStep();
