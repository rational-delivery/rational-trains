#!/usr/bin/env node
// @ts-check
// node rational-trains/train/car-identity.mjs status | check [--worktree <wt>] | run [--worktree <wt>] -- <command> [args...]
// On where RT_CAR_TOKEN_FILE names a token, else where the factory has an account of its own on the code host (#2964): a command
// started through `run` then sees only the car's token, for its one repository. Off, it runs as it was. Never prints the token.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { issueOfBranch } from '../lib/car-issue.mjs';
import { chosenHost, factoryAccount, productHost, productPorts, valueOf } from '../lib/code-host/hosts.mjs';
import { addressShown, HOSTS, repoOf } from '../lib/code-host/remotes.mjs';
import { config as deployment } from '../lib/config.mjs';
import { carriesPassword, configuredIn, passwordUrls, redacted } from '../lib/git-credentials.mjs';
import { loadFacts } from '../lib/product.mjs';
import { ConfigError, isMainModule, loadSettings, REGISTRY } from '../lib/settings.mjs';
import { gitFacts, refusals } from './push-guard.mjs';

export { ghRefusal, ghRepos, hostRefusal } from '../lib/code-host/hosts.mjs';

export const SELF = fileURLToPath(import.meta.url);

/** @typedef {import('../lib/code-host/hosts.mjs').Adapter} Adapter */
/** @typedef {import('../lib/code-host/hosts.mjs').Rights} Rights */
/** One of `file`, the token a person wrote there, and `account`, the factory's own, which gives the car a token. @typedef {{ repo: string, host: Adapter, file?: string, account?: import('../lib/code-host/hosts.mjs').Own }} Identity */
/** What signs a car in for one command: `words` have git's helper find the same. @typedef {{ token: string, words: string, said: string[] }} Pass */

/** What a car may do on its one repository, and nothing else; `workflows` beside it where its plan names one. @type {Rights} */
const CAR_RIGHTS = Object.freeze({ code: 'write', prs: 'write', issues: 'write', checks: 'read', runs: 'read' });

/** Nothing that authenticates: an allowlist, never a denylist. */
const KEPT = Object.freeze(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TERM', 'TZ', 'TMPDIR', 'COLUMNS', 'NO_COLOR', 'FORCE_COLOR']);
const KEPT_SHAPE = /^LC_[A-Z]+$/;

/** `check` fails on any of them, and on any name shaped like one. */
export const KNOWN_SECRETS = Object.freeze([
  ...REGISTRY.filter((e) => e.secret).map((e) => e.variable),
  'GITHUB_TOKEN',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_DB_PASSWORD',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'CLOUDSDK_AUTH_ACCESS_TOKEN_FILE',
  'CLOUDFLARE_API_TOKEN',
  'POSTHOG_PERSONAL_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'SSH_AUTH_SOCK',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
].filter((name, i, all) => all.indexOf(name) === i));
const SECRET_SHAPE = /TOKEN|SECRET|PASSW|PRIVATE|API_KEY|_KEY$|CREDENTIAL|ASKPASS|AUTH_SOCK/i;

/** Main is the release's, a train branch is the queue's. */
const PROTECTED = /^refs\/heads\/(?:main|master|train\/.+)$/;
const ZERO = /^0+$/;
/** Its length and its characters are the host's to change. */
const TOKEN_SHAPE = /^[!-~]+$/;

/** @param {Iterable<string>} names @param {readonly string[]} [own] the identity's */
export const secretNames = (names, own = chosenHost().car.secrets) => [...names].filter((n) => !own.includes(n) && (KNOWN_SECRETS.includes(n) || SECRET_SHAPE.test(n))).sort();

/** @param {string} value @param {Record<string, string | undefined>} env */
const expand = (value, env) => (value.startsWith('~/') ? path.join(env.HOME || os.homedir(), value.slice(2)) : value);

/**
 * Null when off: no RT_CAR_TOKEN_FILE (or RT_PRODUCT_FACTS=off), and no account of the factory's own. The file wins.
 * @param {{ env?: Record<string, string | undefined>, facts?: { get: (key: string) => string | null }, repo?: () => string }} [options]
 * @returns {Identity | null}
 */
export function carIdentity({ env = process.env, facts, repo = () => deployment().repo } = {}) {
  const settings = loadSettings({ env });
  const value = (facts ?? loadFacts({ env, settings })).get('carTokenFile');
  const host = chosenHost(settings);
  const account = value == null ? factoryAccount(host, { env, settings }) : null;
  if (value == null && !account) return null;
  const name = repo();
  const r = repoOf(name, host.host);
  if (!r) throw new ConfigError(`the car identity is on (${account ? account.login : 'RT_CAR_TOKEN_FILE'}), and the repository the train delivers, ${JSON.stringify(String(name).slice(0, 80))}, is not owner/name`);
  return { repo: r, host, ...(account ? { account } : { file: expand(String(value), env) }) };
}

/** The error names the file and what is wrong, never a byte of what it holds. @param {string} file */
export function readToken(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    throw new ConfigError(`the car identity's file ${file} (RT_CAR_TOKEN_FILE) cannot be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? error}): the person who holds the token writes it there, mode 600`);
  }
  if (!stat.isFile()) throw new ConfigError(`the car identity's file ${file} (RT_CAR_TOKEN_FILE) is not a file`);
  if ((stat.mode & 0o077) !== 0) throw new ConfigError(`the car identity's file ${file} (RT_CAR_TOKEN_FILE) is readable by others (mode ${(stat.mode & 0o777).toString(8)}): it is used only at mode 600`);
  const token = fs.readFileSync(file, 'utf8').trim();
  if (!TOKEN_SHAPE.test(token)) throw new ConfigError(`the car identity's file ${file} (RT_CAR_TOKEN_FILE) does not hold one token on one line`);
  return token;
}

/** A path with a quote in it is refused rather than quoted around. @param {string} text */
const shellWord = (text) => {
  if (text.includes("'")) throw new ConfigError(`${text.slice(0, 120)} has a quote in it, which git's helper line cannot carry`);
  return `'${text}'`;
};

/** With no RT_PRODUCT_ROOT: a tool in the lane may name a checkout that does not hold this code, which its modules refuse as they load (#2967). @param {...string} args */
const selfLine = (...args) => `env -u RT_PRODUCT_ROOT ${[process.execPath, SELF].map(shellWord).concat(args).join(' ')}`;

/** Whether the car's next push may change a workflow file on its branch: one no branch of origin's has, committed or not, or one a merge brings from there. @param {string} worktree @param {string} branch @param {string[]} folders */
const changesWorkflow = (worktree, branch, folders) => [
  ['status', '--porcelain'],
  ['rev-list', '-n', '1', 'HEAD', '--not', '--remotes=origin'],
  ['diff', '--name-only', `refs/remotes/origin/${branch}`, 'HEAD'],
].some((args) => gitOut(worktree, ...args, '--', ...folders.map((f) => `:(top)${f}`)));

/** The car's rights, and what is said of them: its plan is read only where it changes a workflow. @param {string} worktree @returns {Promise<{ rights: Rights, said: string[] }>} */
async function rightsOf(worktree) {
  const branch = gitOut(worktree, 'branch', '--show-current') ?? '';
  const car = issueOfBranch(branch);
  if (!car) return { rights: CAR_RIGHTS, said: [] };
  const { ci, tracker } = productPorts({ waits: [] });
  const folders = valueOf(ci.workflowFolders());
  if (!changesWorkflow(worktree, branch, folders)) return { rights: CAR_RIGHTS, said: [] };
  const without = (/** @type {string} */ why) => ({ rights: CAR_RIGHTS, said: [`#${car} changes a workflow file or merges one in, and ${why}: its token has no right to push one`] });
  try {
    const train = valueOf(tracker.trainOf(car));
    if (train == null) return without('it is in no train');
    const [{ carPlanned }, { predictTrips }] = await Promise.all([import('./release-queue.mjs'), import('./tripwire-scope.mjs')]);
    const planned = predictTrips({ touches: carPlanned(tracker, train, car), folders }).some((t) => t.kind === 'workflow');
    return planned ? { rights: { ...CAR_RIGHTS, workflows: 'write' }, said: [] } : without(`its touches in the plan of #${train} name none`);
  } catch (error) {
    return without(`its plan could not be read (${String(/** @type {Error} */ (error).message).split('\n')[0].slice(0, 160)})`);
  }
}

/** A token for one command, asked for anew each time: its host's part keeps those that still last. @param {Identity} identity @param {string} worktree @returns {Promise<Pass>} */
async function passOf({ repo, host, file, account }, worktree) {
  if (!account) return { token: readToken(String(file)), words: `--token-file ${shellWord(String(file))}`, said: [] };
  const { rights, said } = await rightsOf(worktree);
  const { token, narrowed } = account.token({ repo, rights });
  const all = `${host.host} cannot hold a token to one repository and a car's rights: this car runs under ${account.login} with all that account may do, and this guard's refusals are what holds it`;
  return { token, words: `--rights ${shellWord(JSON.stringify(rights))} --found ${shellWord(JSON.stringify(account.found ?? {}))}`, said: narrowed ? said : [all, ...said] };
}

/**
 * The repository, its host and where the token is found go on the helper's command line, never through the environment; `rules`
 * are more of git's url rewrites.
 * @param {{ base: Record<string, string | undefined>, identity: { file?: string, repo: string, host?: Adapter }, token: string, words?: string, home: string, user?: { name?: string | null, email?: string | null }, rules?: [string, string][] }} options
 * @returns {Record<string, string>}
 */
export function laneEnv({ base, identity, token, words = `--token-file ${shellWord(String(identity.file))}`, home, user = {}, rules = [] }) {
  const { repo, host = chosenHost() } = identity;
  /** @type {Record<string, string>} */
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    if (value != null && (KEPT.includes(name) || KEPT_SHAPE.test(name))) env[name] = value;
  }
  /** @type {[string, string][]} */
  const git = [
    ['credential.helper', ''],
    ['credential.helper', `!${selfLine('credential', '--repo', shellWord(repo), '--host', shellWord(host.host), words)}`],
    ['credential.useHttpPath', 'true'],
    // Without it git sends the login a person keeps in ~/.netrc before it asks a helper (#2961).
    ['http.emptyAuth', 'true'],
    // git itself stops at a URL with a password in it, for one this file never read: a URL on a command line.
    ['transfer.credentialsInUrl', 'die'],
    ...rules,
    ...host.ssh.map((form) => /** @type {[string, string]} */ ([`url.${host.origin}.insteadOf`, form])),
    ['core.hooksPath', path.join(home, 'hooks')],
  ];
  if (user.name) git.push(['user.name', user.name]);
  if (user.email) git.push(['user.email', user.email]);
  git.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  Object.assign(env, {
    GIT_CONFIG_COUNT: String(git.length),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: selfLine('refuse-ssh'),
    ...host.car.env({ repo, token, home: path.join(home, 'host') }),
  });
  return env;
}

/** `--no-verify` skips the push hook; `-c`/`--config-env` would set git's configuration over the identity's. @param {string[]} command @returns {string[]} */
function gitBypasses(command) {
  if (path.basename(command[0] ?? '') !== 'git') return [];
  // git takes any unambiguous prefix of a long option (`--no-veri` is `--no-verify`), so a prefix is refused as the whole.
  const prefixOf = (/** @type {string} */ a, /** @type {string} */ full, /** @type {number} */ min) => {
    const name = a.split('=')[0];
    return name.length >= min && full.startsWith(name);
  };
  return command.slice(1).filter((a) => a === '-c' || /^-c./.test(a) || prefixOf(a, '--no-verify', 5) || prefixOf(a, '--config-env', 3));
}

/** The arguments of train/host.mjs in a command that runs it, from whatever folder; null for any other. @param {string[]} command @param {string} worktree @returns {string[] | null} */
export function hostArgs(command, worktree) {
  const at = command.findIndex((a) => /(?:^|\/)host\.mjs$/.test(a) && path.resolve(worktree, a).endsWith('/train/host.mjs'));
  if (at < 0) return null;
  const node = command.slice(0, at).findLastIndex((a) => /^node(?:js)?$/.test(path.basename(a)));
  if (at !== 0 && node < 0) return null;
  if (at !== 0 && node !== at - 1) {
    if (!command[node + 1].startsWith('-')) return null; // another script's argument
    throw new ConfigError('refused: node options before host.mjs: run it as node <path>/train/host.mjs <arguments>');
  }
  return command.slice(at + 1);
}

/** Why the car's identity does not run a command, or null. @param {string[]} command @param {string} worktree @param {Identity} identity @returns {string | null} */
function commandRefusal(command, worktree, { repo, host }) {
  const args = hostArgs(command, worktree);
  if (args) return host.car.hostRefusal(args, repo);
  const tool = path.basename(command[0]);
  if (host.needs.tools.includes(tool)) return host.car.refusal(command.slice(1), repo);
  const other = Object.values(HOSTS).find((h) => h.host !== host.host && h.needs.tools.includes(tool));
  return other ? `${tool} is ${other.needs.name}'s own command, and this car's identity serves ${repo} on ${host.host} alone` : null;
}

/**
 * The checkout's push guard rules a car's own branch too, with no rt.pushRewrite: a car merges, never rewrites (#1503).
 * @param {{ url: string, lines: string[], repo: string, host?: string, facts?: { isAncestor: (older: string, newer: string) => boolean, known: (sha: string) => boolean } }} push
 * @returns {string[]}
 */
export function pushRefusals({ url, lines, repo, host = HOSTS.github.host, facts = gitFacts() }) {
  const out = [];
  const target = repoOf(url, host);
  if (target !== repo) out.push(`${redacted(url)} is not ${repo}, the one repository this car's identity pushes to`);
  if (carriesPassword(url)) out.push(`${redacted(url)} carries a password, which git pushes with instead of the car's token (#1587)`);
  const branches = [];
  for (const line of lines) {
    const [localRef, localSha, remoteRef] = line.trim().split(/\s+/);
    if (!remoteRef) continue;
    if (ZERO.test(localSha ?? '')) out.push(`deleting ${remoteRef}: a car deletes no branch`);
    else if (PROTECTED.test(remoteRef)) out.push(`${remoteRef}: main is the release's and a train branch the queue's; a car pushes its own branch`);
    else if (!remoteRef.startsWith('refs/heads/')) out.push(`${remoteRef} (from ${localRef}): a car pushes a branch, never a tag or another ref`);
    else branches.push(line);
  }
  return [...out, ...refusals({ lines: branches, own: false, ...facts })];
}

/** @param {{ repo: string, host?: string, chain: string | null }} options */
export const hookScript = ({ repo, host = HOSTS.github.host, chain }) => `#!/bin/sh\nexec ${selfLine('pre-push', '--repo', shellWord(repo), '--host', shellWord(host), ...(chain ? ['--chain', shellWord(chain)] : []))} "$@"\n`;

/** @param {string[]} args @param {string[]} names @returns {{ rest: string[], repo?: string, host?: string, chain?: string, 'token-file'?: string, rights?: string, found?: string }} */
function flags(args, names) {
  /** @type {Record<string, string>} */
  const out = {};
  let i = 0;
  while (i < args.length && names.includes(args[i]) && args[i + 1] != null) {
    out[args[i].slice(2)] = args[i + 1];
    i += 2;
  }
  return { ...out, rest: args.slice(i) };
}

/** @param {string} text */
const attributes = (text) => Object.fromEntries(text.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

/**
 * `quit` for anything else: git stops asking any other helper, and any person.
 * @param {{ input: string, repo: string, host?: Pick<Adapter, 'host' | 'origin' | 'car'>, token: () => string }} ask
 * @returns {{ stdout: string, stderr: string }}
 */
export function credentialAnswer({ input, repo, host = chosenHost(), token }) {
  const a = attributes(input);
  const asked = a.protocol === 'https' && a.host === host.host ? repoOf(a.path ?? '', host.host) : null;
  if (asked !== repo) {
    const what = a.host ? `${a.protocol ?? '?'}://${a.host}/${a.path ?? '(no path)'}` : 'a request with no host';
    return { stdout: 'quit=1\n', stderr: `car identity: refused: ${what} is not ${host.origin}${repo}, the one repository this car's identity serves\n` };
  }
  return { stdout: `username=${host.car.user}\npassword=${token()}\n`, stderr: '' };
}

/** @param {string[]} argv @returns {{ worktree: string, command: string[] }} */
function runArgs(argv) {
  let worktree = process.cwd();
  let i = 0;
  for (; i < argv.length; i += 1) {
    if (argv[i] === '--') {
      i += 1;
      break;
    }
    if (argv[i] === '--worktree' && argv[i + 1]) {
      worktree = path.resolve(argv[i + 1]);
      i += 1;
    } else throw new ConfigError('unknown argument ' + JSON.stringify(argv[i].slice(0, 60)) + ': usage: car-identity.mjs run [--worktree WORKTREE] -- COMMAND [ARGS...]');
  }
  return { worktree, command: argv.slice(i) };
}

/** @param {string} worktree @param {string[]} args */
const gitOut = (worktree, ...args) => {
  const r = spawnSync('git', ['-C', worktree, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

/** The rewrites by which the factory's own git reaches the repository over https, from an alias of ssh's too; its helper, whose rights are more, stays behind. @param {Identity} identity @param {string} cwd */
function rulesOf({ account, repo, host }, cwd) {
  const env = account?.gitEnv?.({ repo, cwd }) ?? {};
  return Array.from({ length: Number(env.GIT_CONFIG_COUNT) || 0 }, (_, i) => /** @type {[string, string]} */ ([env[`GIT_CONFIG_KEY_${i}`] ?? '', env[`GIT_CONFIG_VALUE_${i}`] ?? ''])).filter(([key]) => key.startsWith(`url.${host.origin}`));
}

/** What one command runs in; `leaks` is why it must not. `chained`: the repository's own pre-push hook runs after the guard's. @param {{ identity: Identity, worktree: string, command?: string[], base?: Record<string, string | undefined>, chained?: boolean }} options */
async function prepare({ identity, worktree, command = [], base = process.env, chained = true }) {
  if (gitOut(worktree, 'rev-parse', '--show-toplevel') == null) throw new ConfigError(`${worktree} is not a git worktree: the car identity runs a command in its car's worktree`);
  const { token, words, said } = await passOf(identity, worktree);
  const hooks = chained ? gitOut(worktree, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks') : null;
  const user = { name: gitOut(worktree, 'config', 'user.name'), email: gitOut(worktree, 'config', 'user.email') };
  const home = fs.mkdtempSync(path.join(base.TMPDIR || os.tmpdir(), 'car-identity-'));
  const done = () => fs.rmSync(home, { recursive: true, force: true });
  try {
    fs.chmodSync(home, 0o700);
    fs.mkdirSync(path.join(home, 'host'), { mode: 0o700 });
    fs.mkdirSync(path.join(home, 'hooks'));
    fs.writeFileSync(path.join(home, 'hooks', 'pre-push'), hookScript({ repo: identity.repo, host: identity.host.host, chain: hooks }), { mode: 0o755 });
    const lane = { base, identity, token, words, home, user };
    const env = laneEnv(lane);
    const leaks = credentialLeaks({ worktree, env, command });
    return { env: leaks.length ? env : laneEnv({ ...lane, rules: rulesOf(identity, worktree) }), leaks, said, done };
  } catch (error) {
    done();
    throw error;
  }
}

/** @param {string[]} leaks */
const leaking = (leaks) => new ConfigError(`refused: ${leaks.join('; ')}. A car pushes with its own token alone: take the password out of the URL`);

/**
 * What the executor's driver fetches and pushes with in `dir` (#2964), null where the factory has no account of its own: the
 * driver's own git, as it was. The repository's own hook does not run: it is the executor's code (#1747).
 * @param {{ dir: string, env?: Record<string, string | undefined> }} options
 */
export async function carGit({ dir, env = process.env }) {
  const settings = loadSettings({ env });
  const identity = factoryAccount(chosenHost(settings), { env, settings }) && carIdentity({ env });
  if (!identity) return null;
  const lane = await prepare({ identity, worktree: dir, base: env, chained: false });
  if (lane.leaks.length) {
    lane.done();
    throw leaking(lane.leaks);
  }
  sayAll(lane.said);
  return lane;
}

/** @param {string[]} said */
const sayAll = (said) => said.forEach((line) => console.error(`car identity: ${line}`));

/**
 * A configuration that cannot be read is a refusal too: nothing could be ruled out.
 * @param {{ worktree: string, env: Record<string, string>, command?: string[] }} options
 * @returns {string[]}
 */
export function credentialLeaks({ worktree, env, command = [] }) {
  const read = configuredIn(worktree, env);
  const out = 'why' in read ? [read.why] : passwordUrls(read.listing);
  if (command.slice(1).some(carriesPassword)) out.push("an argument carries a password, which git would use instead of the car's token");
  return out;
}

/** @param {Record<string, string>} env @param {string} cwd */
function seenNames(env, cwd) {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(Object.keys(process.env).sort().join("\\n"))'], { encoding: 'utf8', env, cwd });
  if (r.status !== 0) throw new ConfigError(`the check's child did not run: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout.split('\n').filter(Boolean);
}

/** @param {string[]} names @param {string[]} [leaks] @param {readonly string[]} [own] */
export function checkReport(names, leaks = [], own = chosenHost().car.secrets) {
  const secrets = secretNames(names, own);
  const lines = [`car identity: a command run through it sees ${names.length} names: ${names.join(' ')}`];
  if (secrets.length) lines.push(`car identity: FAILED: secret names a car must not see: ${secrets.join(', ')}`);
  else lines.push('car identity: no secret name but the car identity\'s own (' + own.join(', ') + ')');
  for (const leak of leaks) lines.push(`car identity: FAILED: ${leak}: git would push with it, not with the car's token`);
  return { lines, code: secrets.length || leaks.length ? 1 : 0 };
}

const OFF = "car identity: off (RT_CAR_TOKEN_FILE unset, or RT_PRODUCT_FACTS=off, and the factory has no account of its own): a lane runs the code host's command and git as this developer, as before";

/** git's helper, inside a command `run` started: its facts come on its command line. A given token that the host did not take is given to nobody again. @param {string[]} argv @param {() => string} stdin */
function credential(argv, stdin) {
  const { repo, host: at, 'token-file': file, rights: asked, found, rest: [action] } = flags(argv, ['--repo', '--host', '--token-file', '--rights', '--found']);
  // A token in a file stays there: nothing to keep or forget.
  if (action !== 'get' && !(action === 'erase' && asked)) return 0;
  const input = stdin();
  if (!repo || !(file || asked)) {
    process.stdout.write('quit=1\n');
    console.error('car identity: refused: this helper answers only inside car-identity.mjs run');
    return 0;
  }
  const [owner, name] = repo.split('/');
  const host = at ? productHost({ host: at, owner, name }) : chosenHost();
  if (!asked) return answered(credentialAnswer({ input, repo, host, token: () => readToken(String(file)) }));
  try {
    const env = { ...process.env, ...JSON.parse(found ?? '{}') };
    const account = factoryAccount(host, { env, settings: loadSettings({ env }) });
    if (!account) throw new ConfigError(`the factory has no account of its own on ${host.host}`);
    const ask = { repo, rights: /** @type {Rights} */ (JSON.parse(asked)) };
    if (action === 'get') return answered(credentialAnswer({ input, repo, host, token: () => account.token(ask).token }));
    account.refused(ask, attributes(input).password ?? '');
    return 0;
  } catch (error) {
    // `quit`, so that git asks no other helper and no person in the car's place.
    return answered({ stdout: action === 'get' ? 'quit=1\n' : '', stderr: `car identity: ${/** @type {Error} */ (error).message.split('\n')[0]}\n` });
  }
}

/** @param {{ stdout: string, stderr: string }} answer */
function answered({ stdout, stderr }) {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  return 0;
}

/** The pre-push hook, inside a command `run` started, then the repository's own. @param {string[]} argv @param {() => string} stdin */
function prePush(argv, stdin) {
  const { repo, host, chain, rest: args } = flags(argv, ['--repo', '--host', '--chain']);
  const [remote, url] = args;
  const input = stdin();
  const refused = repo ? pushRefusals({ url: url ?? remote ?? '', lines: input.split('\n'), repo, host }) : ['this hook pushes only inside car-identity.mjs run'];
  if (refused.length) {
    for (const r of refused) console.error(`car identity: push refused: ${r}`);
    return 1;
  }
  const chained = chain ? path.join(chain, 'pre-push') : null;
  if (!chained || !fs.existsSync(chained)) return 0;
  try {
    fs.accessSync(chained, fs.constants.X_OK);
  } catch {
    return 0; // git skips a hook that is not executable; so does this
  }
  return spawnSync(chained, args, { input, stdio: ['pipe', 'inherit', 'inherit'] }).status ?? 1;
}

/** @param {string[]} command @param {string} cwd @param {Record<string, string>} [env] */
function ran(command, cwd, env) {
  const r = spawnSync(command[0], command.slice(1), { cwd, env, stdio: 'inherit' });
  if (r.error) throw new ConfigError(`${command[0]} did not start: ${r.error.message}`);
  return r.status ?? 1;
}

/** @param {Identity | null} identity */
async function status(identity) {
  if (!identity) return [OFF];
  const { repo, host, file, account } = identity;
  const { said } = await passOf(identity, process.cwd());
  return [`car identity: on, for ${repo}, ${account ? `on ${host.host} as ${account.login}, the factory's own account` : `from ${file} (RT_CAR_TOKEN_FILE)`}`, ...said.map((line) => `car identity: ${line}`)];
}

/** @param {Identity | null} identity @param {string[]} argv */
async function check(identity, argv) {
  const { worktree } = runArgs([...argv, '--']);
  if (!identity) return { lines: [OFF], code: 0 };
  const lane = await prepare({ identity, worktree });
  try {
    const { lines, code } = checkReport(seenNames(lane.env, worktree), lane.leaks, identity.host.car.secrets);
    return { lines: [...lines, ...lane.said.map((line) => `car identity: ${line}`)], code };
  } finally {
    lane.done();
  }
}

/** @param {Identity | null} identity @param {string[]} argv */
async function run(identity, argv) {
  const { worktree, command } = runArgs(argv);
  if (!command.length) throw new ConfigError('usage: car-identity.mjs run [--worktree <wt>] -- <command> [args...]');
  // Off: the command as it would have run, this process's environment untouched.
  if (!identity) return ran(command, worktree);
  const refused = gitBypasses(command);
  if (refused.length) throw new ConfigError(`refused: ${refused.join(', ')} would step round the car identity's checks`);
  const lane = await prepare({ identity, worktree, command });
  try {
    // Any command, not only git's: gh and a script push through git too.
    if (lane.leaks.length) throw leaking(lane.leaks);
    const notOurs = commandRefusal(command, worktree, identity);
    if (notOurs) throw new ConfigError(`refused: ${notOurs}`);
    sayAll(lane.said);
    return ran(command, worktree, lane.env);
  } finally {
    lane.done();
  }
}

/** @param {string[]} argv @param {{ stdin?: () => string }} [io] */
async function main(argv, { stdin = () => fs.readFileSync(0, 'utf8') } = {}) {
  const [verb, ...rest] = argv;
  try {
    if (verb === 'credential') return credential(rest, stdin);
    if (verb === 'pre-push') return prePush(rest, stdin);
    if (verb === 'refuse-ssh') {
      console.error('car identity: SSH is refused: the car pushes over https with its own token');
      return 1;
    }
    if (verb === 'run') return await run(carIdentity(), rest);
    if (verb === 'status' || verb === 'check') {
      const { lines, code } = verb === 'check' ? await check(carIdentity(), rest) : { lines: await status(carIdentity()), code: 0 };
      for (const line of lines) console.log(line);
      return code;
    }
    console.error('usage: node rational-trains/train/car-identity.mjs status | check [--worktree <wt>] | run [--worktree <wt>] -- <command> [args...]');
    return 64;
  } catch (error) {
    // No token is a refusal too: nobody else's login is taken in its place.
    if (!(error instanceof ConfigError) && !(/** @type {any} */ (error).noToken)) throw error;
    console.error(`car identity: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
