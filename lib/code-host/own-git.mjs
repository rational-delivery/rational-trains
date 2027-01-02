#!/usr/bin/env node
// @ts-check
// node lib/code-host/own-git.mjs <command> [args...]   runs it, git's or one that runs git, as the factory's own account (#2961)
// The environment git runs in on the host RT_CODE_HOST names: each of the factory's processes takes it at its start, and its
// children have it. It loads each host's own account and no adapter, since the session hook's copy carries what it loads.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { bothWays, redacted, signsInAsCar, signsInTo } from '../git-credentials.mjs';
import { nodeCommand } from '../platform.mjs';
import { ConfigError, isMainModule, loadSettings, REPO_ROOT } from '../settings.mjs';
import { own } from './github/own.mjs';

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {Pick<import('../settings.mjs').Settings, 'get'>} Read */
/** @typedef {Pick<import('./hosts.mjs').Adapter, 'own'>} Host */
/**
 * `cwd` is the checkout whose remotes are read; `settings` may be what reads them. `unread`: settings that do not read leave git as it was, for what must run to
 * bring the release that reads them (#934).
 * @typedef {{ env?: Env, settings?: Read | (() => Read), cwd?: string, host?: Host, unread?: boolean }} Options
 */

/** @type {Readonly<Record<import('../config.mjs').Config['codeHost'], Host>>} */
const ACCOUNTS = Object.freeze({ github: Object.freeze({ own }) });

/** git's environment as the factory's own account, the one given where the host or the deployment has none and in a car's own identity (#2964), whose rights are fewer; throws why it cannot be. @param {Options} [o] @returns {Env} */
export function ownGitEnv({ env = process.env, settings: given, cwd = REPO_ROOT, host, unread = false } = {}) {
  if (signsInAsCar(env)) return env;
  let [settings, chosen] = [/** @type {Read | null} */ (null), /** @type {keyof typeof ACCOUNTS} */ ('github')];
  try {
    settings = typeof given === 'function' ? given() : (given ?? loadSettings({ env }));
    chosen = /** @type {keyof typeof ACCOUNTS} */ (settings.get('codeHost') ?? chosen);
  } catch (error) {
    if (unread && error instanceof ConfigError) return env;
    throw error;
  }
  const account = (host ?? ACCOUNTS[chosen]).own?.({ env, settings });
  if (!account?.gitEnv) return env;
  const [owner, name] = [settings.get('repoOwner'), settings.get('repoName')];
  if (owner && name) return account.gitEnv({ repo: `${owner}/${name}`, cwd });
  if (unread) return env;
  throw new ConfigError("git does not go out as the factory's account: RT_REPO_OWNER and RT_REPO_NAME do not both name the product's repository");
}

/** The same, kept in the environment given, this process's by default. @param {Options} [o] */
export const takeOwnGit = ({ env = process.env, ...o } = {}) => void Object.assign(env, ownGitEnv({ env, ...o }));

const WORD = 'git-config=';
const HELD = '--held';
const shellWord = (/** @type {string} */ text) => `'${text.replace(/'/g, `'\\''`)}'`;
/**
 * For bash, before it runs "$0" "$@": the words ownGitWords gives at their head are put after the pairs its environment holds. That is a
 * tmux server's, which nobody has read, so what signs in there in the account's place is taken out first; it runs nothing where that fails.
 */
export const WORDS_TAKEN = `unset GIT_CONFIG_PARAMETERS; s=$(env -u RT_PRODUCT_ROOT ${shellWord(nodeCommand())} ${shellWord(fileURLToPath(import.meta.url))} ${HELD} "$@") || exit 1; eval "$s"; n=\${GIT_CONFIG_COUNT:-0}; while [[ \${1-} == ${WORD}* ]]; do p=\${1#${WORD}}; export "GIT_CONFIG_KEY_$n=\${p%%=*}" "GIT_CONFIG_VALUE_$n=\${p#*=}"; n=$((n+1)); shift; done; export GIT_CONFIG_COUNT=$n; `;

/** What it adds to an environment, a word each for a command line: never what the environment holds already, which may be a secret of another host's. @param {Options} [o] @returns {string[]} */
export function ownGitWords({ env = process.env, ...o } = {}) {
  const bare = Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/.test(name)));
  const own = ownGitEnv({ ...o, env: bare });
  return Array.from({ length: own === bare ? 0 : Number(own.GIT_CONFIG_COUNT) }, (_, i) => `${WORD}${own[`GIT_CONFIG_KEY_${i}`]}=${own[`GIT_CONFIG_VALUE_${i}`]}`);
}

/** The pairs an environment holds, in git's order. @param {Env} env */
const heldIn = (env) => Array.from({ length: Number(env.GIT_CONFIG_COUNT) || 0 }, (_, i) => ({ key: env[`GIT_CONFIG_KEY_${i}`] ?? '', value: env[`GIT_CONFIG_VALUE_${i}`] ?? '' }));

/**
 * The pairs of an environment that would sign in to the product's repository, or lead it elsewhere, once the words are put after them.
 * @param {Env} env @param {string[]} words @returns {{ kept: ReturnType<typeof heldIn>, out: ReturnType<typeof heldIn> }}
 */
export function heldBeside(env, words) {
  const own = words.filter((word) => word.startsWith(WORD)).map((word) => word.slice(WORD.length)).map((pair) => ({ key: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1) }));
  const places = [...new Set(own.flatMap(({ key }) => /^credential\.(.+)\.helper$/.exec(key)?.[1] ?? []))];
  const spelled = [...places, ...own.filter(({ key }) => places.includes(/^url\.(.+)\.(?:push)?insteadOf$/i.exec(key)?.[1] ?? '')).map(({ value }) => value)];
  const ours = (/** @type {string} */ address) => places.includes(address.replace(/^(https:\/\/)[^/]*@/, '$1'));
  const held = heldIn(env);
  const out = held.filter((pair) => signsInTo([pair], { addresses: places, at: places, ours }).length || spelled.some((address) => !bothWays([pair, ...own], address).every((to) => places.includes(to))));
  return { kept: held.filter((pair) => !out.includes(pair)), out };
}

/** The same for bash to run: nothing where each pair stays. @param {Env} env @param {string[]} words */
function heldWords(env, words) {
  const { kept, out } = heldBeside(env, words);
  if (!out.length) return '';
  for (const { key } of out) process.stderr.write(`== git as the factory's account: ${redacted(key)}, which the tmux server's environment holds, is left out of this session: git would not sign in as the account with it\n`);
  const pairs = kept.flatMap(({ key, value }, i) => [`GIT_CONFIG_KEY_${i}=${shellWord(key)}`, `GIT_CONFIG_VALUE_${i}=${shellWord(value)}`]);
  return `unset ${heldIn(env).map((_, i) => `GIT_CONFIG_KEY_${i} GIT_CONFIG_VALUE_${i}`).join(' ')}; export ${[`GIT_CONFIG_COUNT=${kept.length}`, ...pairs].join(' ')}`;
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === HELD) return void process.stdout.write(heldWords(process.env, args));
  try {
    if (!command) throw new ConfigError('usage: node lib/code-host/own-git.mjs <command> [args...]');
    const r = spawnSync(command, args, { stdio: 'inherit', env: ownGitEnv({ unread: true }) });
    if (r.error) throw r.error;
    process.exitCode = r.status ?? 1;
  } catch (error) {
    process.stderr.write(`${/** @type {Error} */ (error).message.split('\n')[0]}\n`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) main();
