// @ts-check
import path from 'node:path';

import { signedIn } from '../../lib/claude-login.mjs';
import { claudeCli, desktopCliDir } from '../../lib/config.mjs';
import { quote } from '../../lib/command-result.mjs';
import { managedFiles } from '../../lib/managed-settings.mjs';
import { tilde, where } from '../../lib/platform.mjs';
import { runtimeVerdict } from '../../lib/runtime.mjs';
import { API_KEY, claudeAccess, ENV_FILE, overridesOf, PRODUCT_FILE } from '../../lib/settings.mjs';
import { productGiven, systemPrefix } from '../../lib/system-root.mjs';
import { folderVerdict, sleepVerdict } from '../deployment.mjs';
import { namesNotifySh, PUSH_ON, pushesOffWhy, sendersVerdict } from '../push-verdict.mjs';
import { conductorPush, deploymentIn } from '../push-handoff.mjs';
import { pushDeclined } from '../watchdog.mjs';
import { subscriptionAt } from '../setup/claude-accounts.mjs';
import { accountSettings, ANNOUNCE_TOOLS, CLAUDE_SETTINGS, factoryRules, FACTORY, knowsFactory, missingRules } from '../setup/claude-settings.mjs';
import { accountCure, accountListing, catalog, enables } from '../../lib/plugin-settings.mjs';
import { masked, readScheduleLine } from '../watch/schedule-line.mjs';
import { defaultAccount } from '../usage.mjs';
import { socketsOf } from '../arrival.mjs';
import { readStore, reasonOf, storeWords } from '../git-store.mjs';
import { deploymentOf } from '../../lib/files.mjs';
import { CLAUDE_HOST } from './claude-host.mjs';

const CLAUDE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash';

/** [macOS, Linux]; null where the OS needs none. The code host's and the cloud's rows are the wizard's (10-machine.mjs). */
export const INSTALL = Object.freeze({
  node: ['brew install node@24', 'nvm install 24'],
  git: ['brew install git', 'sudo apt install git'],
  claude: ['brew install --cask claude-code', CLAUDE_INSTALL],
  tmux: ['brew install tmux', 'sudo apt install tmux'],
  curl: ['brew install curl', 'sudo apt install curl'],
  crontab: [null, 'sudo apt install cron'],
  flock: [null, 'sudo apt install util-linux'],
});

/**
 * @typedef {'ok' | 'warn' | 'fail'} Level
 * @typedef {{ level: Level, found: string, fix?: string | null, required?: boolean, label?: string }} Result  required, label: in place of its check's, for this result alone
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: NodeJS.ErrnoException }} Ran
 * @typedef {object} Io
 * @property {Record<string, string | undefined>} env
 * @property {string} home
 * @property {string | null} root
 * @property {string} system
 * @property {string} checkout
 * @property {'linux' | 'darwin' | null} platform
 * @property {string | null} platformError
 * @property {boolean} wsl
 * @property {boolean} beforeSetup
 * @property {string} node
 * @property {string} user
 * @property {(cmd: string, args: string[], o?: { timeoutMs?: number, cwd?: string }) => Ran} run
 * @property {(file: string) => string | null} read
 * @property {(file: string) => boolean} exists
 * @property {(dir: string) => string[]} list
 * @property {() => import('../../lib/settings.mjs').Settings | null} settings
 * @property {() => { name: string, dir: string }[]} accounts
 * @property {() => boolean} login  `claude auth status`: the subscription, for ~/.claude
 * @property {() => { lines: string[], status: number }} checkSettings
 * @property {import('../../lib/code-host/hosts.mjs').Adapter} [host]  in place of the one RT_CODE_HOST names (#2920)
 * @property {boolean} [fresh]  --fresh: a probe asks again whatever its cache holds (#2099)
 * @property {{ announce: (o: { home: string, env: Record<string, string | undefined>, root: string | null, system: string, accounts: { name: string, dir: string }[], read: (file: string) => string | null }) => { applicable: boolean, rows?: { ok: boolean, found: string, fix?: string }[] }, pluginInterface?: (o: import('./claude-host.mjs').Asked) => import('./claude-host.mjs').Interface }} [conductorHost]  another host's in place of Claude's (#2377, #2549)
 * @typedef {'core' | 'code-host' | 'product'} Source
 * @typedef {{ id: string, label: string, required: boolean, platforms: string[], setup?: boolean, source?: Source, run: (io: Io) => Result | Result[] | null }} Check  run: null prints nothing, a list a row each
 */

/** @param {string} found @returns {Result} */
const ok = (found) => ({ level: 'ok', found });
/** @param {string} found @param {string} fix @returns {Result} */
const fail = (found, fix) => ({ level: 'fail', found, fix });
/** @param {string} found @param {string} fix @returns {Result} */
const warn = (found, fix) => ({ level: 'warn', found, fix });

/** @param {Io} io @param {keyof typeof INSTALL} name */
const installOf = (io, name) => String(INSTALL[name][io.platform === 'darwin' ? 0 : 1]);

const VERSION = /\d+\.\d+(?:\.\d+)?/;
/** @type {Partial<Record<keyof typeof INSTALL, string[]>>} */
const VERSION_ARGS = { git: ['--version'], tmux: ['-V'], curl: ['--version'], flock: ['--version'] };

/** @param {keyof typeof INSTALL} name @param {string[]} [platforms] @returns {Check} */
const tool = (name, platforms = ['any']) => ({
  id: `tool.${name}`,
  label: `${name} installed`,
  required: true,
  platforms,
  run: (io) => {
    const at = where(io, name);
    if (!at) return fail('not on the PATH', installOf(io, name));
    const args = VERSION_ARGS[name];
    if (!args) return ok(tilde(at, io.home));
    const r = io.run(name, args);
    if (r.status !== 0 || r.error) return fail(`${tilde(at, io.home)} found, but ${name} ${args.join(' ')} ${r.error ? `could not run (${r.error.code ?? r.error.message})` : `ended with ${r.status ?? 'a signal'}`}`, installOf(io, name));
    return ok(VERSION.exec(r.stdout.split('\n')[0])?.[0] ?? tilde(at, io.home));
  },
});

/** #2305: the PATH's claude, else Claude Desktop's own; it fails naming both places. @param {Io} io @returns {Result} */
function claudeCheck(io) {
  const cli = claudeCli({ env: io.env, home: io.home, platform: io.platform, onPath: () => where(io, 'claude'), list: io.list, isFile: io.exists });
  if (!cli) return fail(`not on the PATH, nor in Claude Desktop's folder ${tilde(desktopCliDir(io.home, io.platform, io.env), io.home)}`, installOf(io, 'claude'));
  const at = tilde(cli.path, io.home);
  const whose = cli.desktop ? `Claude Desktop's own, ${at}` : at;
  const r = io.run(cli.path, ['--version']);
  if (r.status !== 0 || r.error) return fail(`${whose} found, but claude --version ${r.error ? `could not run (${r.error.code ?? r.error.message})` : `ended with ${r.status ?? 'a signal'}`}`, installOf(io, 'claude'));
  const version = VERSION.exec(r.stdout.split('\n')[0])?.[0];
  return ok(cli.desktop ? `${version ? `${version}, ` : ''}${whose}` : (version ?? at));
}

/** This run's Node, then the one bin/rt-node starts the plugin's server and the session hook on (#2671). @param {Io} io @returns {Result} */
function nodeCheck(io) {
  const start = path.join(io.system, 'bin', 'rt-node');
  const asked = io.run('sh', [start, '-p', 'process.versions.node']);
  const hosts = asked.status === 0 ? asked.stdout.trim() : '';
  const own = runtimeVerdict({ tree: io.system, node: io.node, run: io.run });
  if (own.ok && !hosts) return fail(`${io.node} runs this check, but the plugin's server and the session hook get none: ${asked.stderr.trim().split('\n')[0] || 'bin/rt-node gave no answer'}`, installOf(io, 'node'));
  const v = own.ok && hosts !== io.node ? runtimeVerdict({ tree: io.system, node: hosts, run: (_, args) => io.run('sh', [start, ...args]) }) : own;
  const whose = v === own ? '' : "the plugin's server and the session hook: ";
  if (!v.ok) return fail(`${whose}${v.reason}`, String(v.fix));
  if (v.warn) return warn(`${whose}${v.line.replace(/^runtime: /, '')}`, installOf(io, 'node'));
  return ok(v === own ? io.node : `${io.node}; ${whose}${hosts}`);
}

/** @param {Io} io @returns {Result} */
function loginCheck(io) {
  const settings = io.settings();
  if (settings && claudeAccess(settings) === API_KEY) {
    const mode = `RT_CLAUDE_ACCESS is ${API_KEY}`;
    // The conductor unsets every ANTHROPIC_* and its key helper reads the file alone, as deployment.mjs's keyVerdict holds.
    if (settings.atLevel('anthropicApiKey', 'local')) return ok(`${mode}, a key in a settings file`);
    return fail(`${mode}, and no settings file holds the key (one the shell exports does not reach the conductors)`, `fill in the line ANTHROPIC_API_KEY of ${ENV_FILE} yourself`);
  }
  const accounts = io.accounts();
  const home = path.resolve(defaultAccount(io.env).dir);
  const stored = accounts.filter((a) => signedIn(a, { run: io.run, env: io.env }));
  const subscribed = stored.filter((a) => (a.dir === home ? io.login() : subscriptionAt(/** @type {import('../setup/wizard.mjs').Io} */ (/** @type {unknown} */ (io)), a.dir))).map((a) => a.name);
  if (subscribed.length) return ok(`the subscription${accounts.length > 1 ? `: ${subscribed.join(', ')} of ${accounts.map((a) => a.name).join(', ')}` : ''}`);
  return fail(stored.length ? 'not signed in to the subscription' : 'no saved sign-in the trains can read', 'claude auth login (or run claude and type /login in it)');
}

/** @param {any} s */
const autoOff = (s) => s?.disableAutoMode === 'disable' || s?.permissions?.disableAutoMode === 'disable';

/** #1505: read from the files, never by running claude. @param {Io} io @returns {Result} */
function permissionCheck(io) {
  const files = [...io.accounts().map((a) => path.join(a.dir, 'settings.json')), ...managedFiles(io)];
  /** @type {string[]} */ const off = [];
  /** @type {string[]} */ const bypass = [];
  /** @type {string[]} */ const broken = [];
  let read = 0;
  for (const file of files) {
    const text = io.read(file);
    if (text == null) continue;
    read++;
    let s;
    try {
      s = JSON.parse(text);
    } catch {
      broken.push(tilde(file, io.home));
      continue;
    }
    if (autoOff(s)) off.push(tilde(file, io.home));
    else if (s?.permissions?.defaultMode === 'bypassPermissions') bypass.push(tilde(file, io.home));
  }
  const managed = off.some((f) => f.startsWith('/'));
  if (off.length) return fail(`auto mode switched off in ${off.join(', ')}`, `${managed ? 'ask whoever manages this machine to take ' : 'remove '}"disableAutoMode": "disable" out of ${off.join(', ')}: the conductors start with --permission-mode auto, and without it every command waits on a prompt nobody answers`);
  if (bypass.length) return warn(`${bypass.join(', ')} makes bypassPermissions the default for every session on this machine`, `remove "defaultMode": "bypassPermissions" from ${bypass.join(', ')}; the trains start their conductors in auto mode themselves`);
  if (broken.length) return warn(`${broken.join(', ')} is not JSON, so Claude Code skips it`, `correct ${broken.join(', ')} (claude doctor names the error)`);
  return ok(`auto mode not switched off, no bypassPermissions default, ${read} settings file${read === 1 ? '' : 's'} read`);
}

/** @param {Io} io @param {string} file @returns {Record<string, any> | null} null: none there, or not JSON */
const jsonAt = (io, file) => {
  try {
    return JSON.parse(io.read(file) ?? 'null');
  } catch {
    return null;
  }
};

/** #2156: the product's settings hold each of the factory's allow rules but the announcements' (#2377's row); the system's own root has none to hold. @param {Io} io @returns {Result | null} */
function allowCheck(io) {
  if (!io.root || path.resolve(io.root) === path.resolve(io.system)) return null;
  const all = factoryRules().filter((r) => !ANNOUNCE_TOOLS.includes(r));
  const missing = missingRules(jsonAt(io, path.join(io.root, CLAUDE_SETTINGS)), all);
  if (!missing.length) return ok(`${all.length} rules in ${CLAUDE_SETTINGS}`);
  return warn(`${CLAUDE_SETTINGS} lacks ${missing.length} of the factory's ${all.length} allow rules (${missing[0]}${missing.length > 1 ? ', …' : ''}), so those commands wait on a prompt or on auto mode`, `node ${systemPrefix()}train/setup/wizard.mjs --only machine-install writes them, then commit ${CLAUDE_SETTINGS}; an update adds them too`);
}

/** #2156: each conductor account's own settings name the factory in auto mode's lines, a row for each one that does not. @param {Io} io @returns {Result | Result[] | null} */
function autoModeCheck(io) {
  if (!io.accounts().length) return null;
  const read = io.accounts().map((a) => ({ name: a.name, file: tilde(accountSettings(a.dir), io.home), knows: knowsFactory(jsonAt(io, accountSettings(a.dir))) }));
  const lacking = read.filter((a) => !a.knows);
  if (!lacking.length) return ok(read.map((a) => a.file).join(', '));
  return lacking.map((a) => warn(`${a.file} (${a.name}) has no autoMode.environment line naming ${FACTORY}, so auto mode refuses the trains' releases and reviews as unsanctioned`, `add the lines \`node ${systemPrefix()}train/setup/claude-settings.mjs --auto-mode\` prints to "autoMode": { "environment": [...] } in ${a.file}, after "$defaults", or in a session of that account: /permissions, its Auto mode tab; your own step, which no session takes`));
}

/** #2377: the conductor host's announcement permissions, rendered as it reports them; a host they do not apply to has no row. @param {Io} io @returns {Result[] | null} */
function announceCheck(io) {
  const seen = (io.conductorHost ?? CLAUDE_HOST).announce({ home: io.home, env: io.env, root: io.root, system: io.system, accounts: io.accounts(), read: io.read });
  if (!seen.applicable || !seen.rows?.length) return null;
  return seen.rows.map((r) => (r.ok ? ok(r.found) : warn(r.found, String(r.fix))));
}

/** Whether a row about a product has one to read: rt doctor on an installed release, called outside any checkout, has none (#2680). @param {Io} io */
const forProduct = (io) => Boolean(io.root) || productGiven(io.env);

/** #2549: whether the conductor host loads the plugin's interface, rendered as it reports it; a host with no such probe has no row, nor has the system's own repository, which never loads the plugin (#2557). @param {Io} io @returns {Result | null} */
function interfaceCheck(io) {
  if (!forProduct(io) || (io.root && path.resolve(io.root) === path.resolve(io.system))) return null;
  const { env, home, platform, run, list, exists } = io;
  const seen = (io.conductorHost ?? CLAUDE_HOST).pluginInterface?.({ root: io.checkout, env, home, platform, run, list, exists, where: (name) => where(io, name), tilde: (file) => tilde(file, home) });
  if (!seen) return null;
  if (seen.state === 'loads') return ok(seen.found);
  return (seen.state === 'refused' ? fail : warn)(seen.found, String(seen.fix ?? ''));
}

/** What points a pasted command at one account: the tilde outside the quotes, or it names no home. @param {Io} io @param {string} dir */
function accountWord(io, dir) {
  if (dir === path.join(io.home, '.claude')) return io.env.CLAUDE_CONFIG_DIR?.trim() ? 'env -u CLAUDE_CONFIG_DIR ' : '';
  const shown = tilde(dir, io.home);
  return `CLAUDE_CONFIG_DIR=${shown.startsWith('~/') ? `~/${quote(shown.slice(2))}` : quote(shown)} `;
}

/** Each path of the home folder in the text, but a quoted one, which a tilde would break. @param {Io} io @param {string} text */
const homeless = (io, text) => ` ${text}`.replaceAll(` ${io.home}/`, ' ~/').slice(1);

/** The row of an account whose plugin does not load, or that lists a skill twice; none where all is well. @param {Io} io @param {{ name: string, dir: string } & ReturnType<typeof accountListing>} a @returns {Result[]} */
function listingRow(io, a) {
  const at = tilde(a.dir, io.home);
  const answer = `node ${systemPrefix()}train/setup/wizard.mjs --only plugin, and answer user`;
  if (a.why) {
    const cure = accountCure(a.dir, catalog(io.system), { as: accountWord(io, a.dir) }, io) ?? `${answer}: it names the marketplace in ${accountSettings(a.dir)} and prints the commands that install the plugin`;
    return [warn(homeless(io, `${a.dir} (${a.name}) turns ${a.key} on, yet ${a.why}, so its sessions list none of the plugin's skills`), homeless(io, cure))];
  }
  if (!a.twice.length) return [];
  const shared = enables(jsonAt(io, path.join(String(io.root), CLAUDE_SETTINGS)), catalog(io.system));
  // nosemgrep: javascript.lang.security.html-in-template-string -- a terminal line of the doctor, never HTML: <name> is a placeholder
  return [warn(`${at} (${a.name}) lists ${a.twice.join(', ')} twice here, a copy or a pointer beside ${a.prefix}:<name>, so every session pays for each description twice`, shared ? `node ${systemPrefix()}lib/skills.mjs --sync, then commit ${CLAUDE_SETTINGS}` : `${answer}: it writes the overrides into ${tilde(accountSettings(a.dir), io.home)}`)];
}

/** #2159: each account's session in this checkout lists a skill once, by the plugin's listing rule; a row for each account that does not, or whose own plugin does not load (#2900). @param {Io} io @returns {Result | Result[] | null} */
function listingCheck(io) {
  const { root, system } = io;
  if (!root) return null;
  const accounts = io.accounts().length ? io.accounts() : [{ name: 'main', dir: path.join(io.home, '.claude') }];
  const read = accounts.map((a) => ({ ...a, ...accountListing({ account: a.dir, root, system, read: io.read, list: io.list, platform: io.platform }) }));
  const rows = read.flatMap((a) => listingRow(io, a));
  return rows.length ? rows : ok(`${read.map((a) => `${a.name}: ${a.names.length}`).join(', ')} skills, each listed once${read.some((a) => a.plugin) ? ` beside ${read[0].key}` : ''}`);
}

/** checkSettings run once: its own lines say what each item needs, and it prints no value. @param {Io} io @returns {Result | null} */
function settingsCheck(io) {
  if (!forProduct(io)) return null;
  const { lines, status } = io.checkSettings();
  if (!status) return ok('no required group missing');
  const groups = lines.map((l) => /^(\S.*?): missing, required \(/.exec(l)?.[1]).filter(Boolean);
  return fail(groups.length ? `missing: ${groups.join(', ')}` : 'a setting is refused', `node ${systemPrefix()}lib/config.mjs --check`);
}

/** @param {Io} io @returns {Result} */
function folderCheck(io) {
  const v = folderVerdict(io.checkout, io.home);
  if (v.ok) return ok(tilde(io.checkout, io.home));
  const note = String(v.note);
  const at = note.indexOf(': ');
  return fail(note.slice(0, at), note.slice(at + 2));
}

const NO_SLEEP = 'System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off';

/** @param {Io} io @returns {Result} */
function sleepCheck(io) {
  const v = sleepVerdict(io.run('pmset', ['-g', 'custom']).stdout || null);
  return v.ok ? ok(String(v.note)) : warn(String(v.note).replace(/ \(System Settings[^)]*\)$/, ''), NO_SLEEP);
}

/** #2104: files only, as the deployment check's two push rows read them: the dispatcher's cron run has no shell's command; #2378: then each sender's channel. @param {Io} io @returns {Result[]} */
function pushCheck(io) {
  const s = io.settings();
  const why = pushesOffWhy({ settings: s && { get: (key) => s.atLevel(key, 'local') }, home: io.home, read: io.read });
  const command = s?.atLevel('notifyCommand', 'local')?.trim() || null;
  const senders = sendersVerdict({ command, off: !command && pushDeclined(deploymentIn(io.env), io.home), conductor: conductorPush({ host: 'claude', state: s && accessOf(s) === API_KEY ? 'missing' : 'on' }) });
  return [why ? warn(why, PUSH_ON) : ok(command && !namesNotifySh(command) ? 'WATCHDOG_NOTIFY_CMD set' : 'WATCHDOG_NOTIFY_CMD set, NTFY_TOPIC in notify.env'), senders.ok ? ok(senders.found) : warn(senders.found, PUSH_ON)];
}

/** @param {import('../../lib/settings.mjs').Settings} s */
const accessOf = (s) => {
  try {
    return claudeAccess(s);
  } catch {
    return null;
  }
};

/** #2158: a warn for each team key this machine overrides, the key, both values and where it is set; nothing where the settings are not read. @param {Io} io @returns {Result | Result[] | null} */
function overrideCheck(io) {
  const s = io.settings();
  if (!s) return null;
  const over = overridesOf(s);
  if (!over.length) return ok(`none: every team key ${PRODUCT_FILE} sets stands`);
  return over.map((o) => {
    const where = o.file ? path.basename(o.file) : 'the environment';
    const fix = o.file ? `take ${o.variable} out of ${where} to run on the team's value, or change the team's value in ${PRODUCT_FILE} by a pull request` : `unset ${o.variable} in your shell to run on the team's value`;
    return warn(`${o.variable} is ${JSON.stringify(o.value)} from ${where}, over the team's ${JSON.stringify(o.team)} in ${PRODUCT_FILE}`, fix);
  });
}

/** #2127: the dispatchers' schedule lines, read as every reader reads them; a line none can read is named, its values masked. @param {Io} io @returns {Result} */
function scheduleCheck(io) {
  const r = io.platform === 'darwin' ? io.run(process.execPath, [path.join(io.system, 'train', 'dispatch.mjs'), '--schedule']) : io.run(io.env.DISPATCH_CRONTAB || 'crontab', ['-l']);
  if (r.status !== 0 && !/no crontab/i.test(r.stderr)) return warn(`the schedule is not read (${(r.error?.message ?? r.stderr.trim().split('\n')[0]) || `exit ${r.status}`})`, io.platform === 'darwin' ? `node ${systemPrefix()}train/dispatch.mjs --schedule` : 'crontab -l');
  const lines = r.status === 0 ? r.stdout.split('\n') : [];
  const unread = lines.flatMap((line) => {
    const read = readScheduleLine(line);
    return read && 'unread' in read ? [line.startsWith('!! ') ? read.unread : `${masked(line.trim())}: ${read.unread}`] : [];
  });
  if (unread.length) return warn(unread.join('; '), `${systemPrefix()}train/dispatch.sh --install from its checkout, in manual mode`);
  const read = lines.filter((line) => readScheduleLine(line)).length;
  return ok(`${read} deployment${read === 1 ? '' : 's'} read`);
}

/** The whole line that tells our launcher from another program named rt, as bin/install.sh reads it (#2669). */
const LAUNCHER_LINE = '# @rt-launcher@';

/** #2670: another program that `rt` starts in place of the launcher laid here; nothing where none is laid, or no rt is on the PATH. @param {Io} io @returns {Result | null} */
function launcherCheck(io) {
  const ours = (/** @type {string} */ file) => Boolean(io.read(file)?.split('\n').includes(LAUNCHER_LINE));
  const bin = path.join(io.home, '.local', 'bin');
  const laid = ['rt', 'rational-trains'].filter((name) => ours(path.join(bin, name)));
  const at = where(io, 'rt');
  if (!laid.length || !at) return null;
  if (ours(at)) return ok(tilde(at, io.home));
  const first = `put ${tilde(bin, io.home)} before ${tilde(path.dirname(at), io.home)} on your PATH`;
  const other = `call the launcher as ${tilde(path.join(bin, 'rational-trains'), io.home)}`;
  const fix = [laid.includes('rt') ? first : '', laid.includes('rational-trains') ? other : ''].filter(Boolean).join(', or ');
  return warn(`${tilde(at, io.home)} comes first on the PATH, and is another program`, fix);
}

/**
 * #2375: each of this deployment's conductor servers (its tmux socket's) by the cgroup it sits in: one in a session's scope
 * or another user service ends with it; nothing where no server runs or its cgroup is not read. @param {Io} io @returns {Result[] | null}
 */
function detachedCheck(io) {
  let sockets;
  try {
    sockets = socketsOf(deploymentOf(io.env));
  } catch {
    return null;
  }
  const rows = sockets.flatMap((socket) => {
    const pid = Number(io.run(io.env.DISPATCH_TMUX || 'tmux', ['-L', socket, 'list-sessions', '-F', '#{pid}']).stdout.trim().split('\n')[0]);
    if (!pid) return [];
    const group = /^0::(\S+)$/m.exec(io.read(`/proc/${pid}/cgroup`) ?? '')?.[1];
    if (!group) return [];
    const unit = group.split('/').at(-1) || group;
    if (unit.startsWith('rt-conductor-') || !(unit.endsWith('.scope') || /\/user@\d+\.service\//.test(group))) return [ok(`${socket}'s server in ${unit}`)];
    return [warn(`${socket}'s server (pid ${pid}) sits in ${unit}: when it ends, every conductor on ${socket} ends with it`, `once no train runs, tmux -L ${socket} kill-server; the next start puts the server in its own unit (#2375)`)];
  });
  return rows.length ? rows : null;
}

const STORE_FIX = 'move the empty files aside, out of objects/, and keep them; point each branch named back at its last sound commit (its reflog lists them), then fetch';

/** #2335: the empty objects a host crash leaves in the store every worktree shares, and the heads they break; it only reads. @param {Io} io @returns {Result | null} */
function storeCheck(io) {
  if (!io.root) return null;
  const short = (/** @type {string} */ file) => tilde(file, io.home);
  let store;
  try {
    store = readStore(io.root, { run: io.run });
  } catch (error) {
    return warn(`not read (${reasonOf(error)})`, `git -C ${short(io.root)} status says what git finds wrong there`);
  }
  if (!store.empty.length) return ok('no empty object');
  const { count, heads, none } = storeWords(store, short);
  return warn([count, ...(heads.length ? heads.map((h) => `${h.name}: ${h.why}`) : [none])].join('; '), STORE_FIX);
}

/** The core list: nothing in it names a vendor; the adapters' checks join the same list (#1506). @type {readonly Check[]} */
export const CORE = Object.freeze([
  { id: 'platform', label: 'the platform', required: true, platforms: ['any'], run: (io) => (io.platform ? ok(io.platform === 'darwin' ? 'macOS' : io.wsl ? 'Linux (WSL)' : 'Linux') : fail(String(io.platformError), 'run it on Linux, macOS, or WSL on Windows')) },
  { id: 'node', label: 'Node', required: true, platforms: ['any'], run: nodeCheck },
  tool('git'),
  tool('tmux'),
  tool('curl'),
  { id: 'tool.claude', label: 'claude installed', required: true, platforms: ['any'], run: claudeCheck },
  { id: 'launcher', label: 'rt starts the launcher', required: false, platforms: ['any'], run: launcherCheck },
  tool('crontab', ['linux']),
  tool('flock', ['linux']),
  { id: 'claude.login', label: 'Claude Code signed in', required: true, setup: true, platforms: ['any'], run: loginCheck },
  { id: 'claude.permissions', label: "Claude Code's permission mode", required: true, platforms: ['any'], run: permissionCheck },
  { id: 'claude.allow', label: "the factory's allow rules", required: false, platforms: ['any'], run: allowCheck },
  { id: 'claude.auto-mode', label: "auto mode's lines for the factory", required: false, platforms: ['any'], run: autoModeCheck },
  { id: 'conductor.announce', label: "the conductor's announcements allowed", required: false, platforms: ['any'], run: announceCheck },
  { id: 'plugin.interface', label: "the plugin's interface loads", required: true, setup: true, platforms: ['any'], run: interfaceCheck },
  { id: 'skills.listed-once', label: "each skill listed once in this checkout's sessions", required: false, platforms: ['any'], run: listingCheck },
  { id: 'settings', label: 'the settings', required: true, setup: true, platforms: ['any'], run: settingsCheck },
  { id: 'push', label: 'the push channel', required: false, platforms: ['any'], run: pushCheck },
  { id: 'settings.overrides', label: "the team's keys this machine overrides", required: false, platforms: ['any'], run: overrideCheck },
  { id: 'conductor.detached', label: "the conductors' tmux server outside a session", required: false, platforms: ['linux'], run: detachedCheck },
  { id: 'git.objects', label: "the shared git store's objects", required: false, platforms: ['any'], run: storeCheck },
  { id: 'schedule.lines', label: "the dispatcher's schedule lines read", required: false, platforms: ['any'], run: scheduleCheck },
  { id: 'macos.folder', label: "macOS: the checkout's folder", required: true, platforms: ['darwin'], run: folderCheck },
  { id: 'macos.sleep', label: 'macOS: sleep on AC', required: false, platforms: ['darwin'], run: sleepCheck },
]);
