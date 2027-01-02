// @ts-check
// git as the App (#2961): what its environment holds so that the product's repository, and no other, is reached over https with
// a token git asks for each time. Nothing is written to a checkout, and no token is in the environment: the helper is credential.mjs.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { bothWays, carriesPassword, configuredIn, entriesOf, pushRule, reached, redacted, remotesIn, signsInTo } from '../../../git-credentials.mjs';
import { nodeCommand } from '../../../platform.mjs';
import { ConfigError, homePath, loadSettings } from '../../../settings.mjs';
import { remoteOf, slugOf } from '../../remotes.mjs';
import { github } from '../web.mjs';
import { appFile, ownAccount } from './account.mjs';

/** @typedef {import('./account.mjs').Env} Env */
/** @typedef {import('../../../git-credentials.mjs').Entry} Entry */

const HELPER = fileURLToPath(new URL('credential.mjs', import.meta.url));
/** GitHub's name for the user of a token. */
export const USER = 'x-access-token';
/** Where ssh reaches GitHub, its own port's host and 443's. */
const SSH_HOSTS = [github.host, `ssh.${github.host}`];

const shellWord = (/** @type {string} */ text) => `'${text.replace(/'/g, `'\\''`)}'`;
/** An address over ssh, as a URL or as scp writes it: its host and its path. */
const SSH = /^(?:ssh:\/\/(?:[^@/\s]*@)?([^/:\s]+)(?::\d+)?\/|(?:[^@/:\s]*@)?([^@/:\s]+):)(.+?)(?:\.git)?\/?$/i;

/** Where ssh goes for a host, an alias of ~/.ssh/config resolved; nothing where it cannot say. @param {string} host @param {Env} env */
function sshHost(host, env) {
  const r = spawnSync('ssh', ['-G', '--', host], { encoding: 'utf8', env, timeout: 10_000 });
  return /^hostname (\S+)$/m.exec(r.stdout ?? '')?.[1].toLowerCase() ?? null;
}

/** The pairs after those the environment holds already; a parent's own of the same are taken out, so they never pile up. @param {Env} env @param {[string, string][]} pairs @returns {Env} */
function withPairs(env, pairs) {
  const held = Array.from({ length: Number(env.GIT_CONFIG_COUNT) || 0 }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`] ?? '', env[`GIT_CONFIG_VALUE_${i}`] ?? '']);
  const kept = held.filter(([key, value]) => !pairs.some(([k, v]) => k === key && (v === value || key.startsWith('credential.'))));
  const all = [...kept, ...pairs];
  return { ...env, GIT_CONFIG_COUNT: String(all.length), ...Object.fromEntries(all.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])) };
}

/**
 * Every way a checkout names the product's repository, as git reads the address, origin under an alias of ssh's too; an address
 * the machine leads to a mirror is left to it.
 * @param {Entry[]} entries @param {{ env: Env, repo: string, known: string[], ours: (address: string) => boolean }} of
 */
function spellings(entries, { env, repo, known, ours }) {
  const aliased = (/** @type {string} */ address) => {
    const [, url, scp, path] = SSH.exec(address) ?? [];
    const host = url ?? scp;
    return Boolean(host) && path.toLowerCase() === repo.toLowerCase() && SSH_HOSTS.includes(sshHost(host, env) ?? '');
  };
  const remotes = remotesIn(entries);
  const origin = remotes.filter(({ key }) => /^remote\.origin\./i.test(key)).map((e) => e.value);
  return [...new Set([...known, ...remotes.map((e) => e.value)])].filter((address) => {
    const to = bothWays(entries, address);
    return to.some(ours) || (origin.includes(address) && to.some(aliased));
  });
}

/** What a name goes on with where another repository's begins as the product's. */
const GOES_ON = ['-', '_', '.'];

/**
 * The rules that lead each spelling to https. A rule takes every address that begins as it does, so one the configuration names for
 * another repository, and one that goes on with a mark after the product's name, keeps where it went by a longer rule of its own; not
 * where that holds a login, which no process's words may.
 * @param {Entry[]} entries @param {string[]} spelled @param {{ places: string[], direct: (address: string) => boolean }} of @returns {[string, string][]}
 */
function rewrites(entries, spelled, { places, direct }) {
  const led = spelled.filter((address) => !bothWays(entries, address).every(direct));
  const rules = (/** @type {string} */ address, /** @type {string[]} */ [fetch, push]) => {
    const kinds = pushRule(entries, address) ? [['insteadOf', fetch], ['pushInsteadOf', push]] : [['insteadOf', fetch]];
    return kinds.map(([kind, to]) => /** @type {[string, string]} */ ([`url.${to}.${kind}`, address]));
  };
  const named = entries.filter(({ key }) => /^(?:remote|submodule)\..+\.(?:push)?url$/i.test(key)).map((e) => e.value);
  const clean = (/** @type {string} */ to) => (to.startsWith('ssh://') ? !carriesPassword(to) : redacted(to) === to);
  const marked = led.filter((l) => !/\.git\/?$|\/$/i.test(l)).flatMap((l) => GOES_ON.map((mark) => `${l}${mark}`));
  const others = [...new Set([...named, ...marked])].filter((address) => !spelled.includes(address) && led.some((l) => address.startsWith(l)) && bothWays(entries, address).every(clean));
  return [
    ...led.flatMap((address) => rules(address, Array(2).fill(places[/\.git\/?$/i.test(address) ? 1 : 0]))),
    ...others.flatMap((address) => rules(address, bothWays(entries, address))),
  ];
}

/** @param {{ env: Env, file: string, repo: string, cwd: string }} o @returns {Env} */
function gitEnv({ env, file, repo, cwd }) {
  const ours = (/** @type {string} */ address) => {
    const at = remoteOf(address);
    return at?.host === github.host && slugOf(at).toLowerCase() === repo.toLowerCase();
  };
  const refused = (/** @type {string} */ why) => new ConfigError(`git does not go out as the factory's account: ${why}`);
  const read = configuredIn(cwd, env);
  if ('why' in read) throw refused(read.why);
  const entries = entriesOf(read.listing);
  const known = [github.origin, ...github.ssh].flatMap((opens) => [`${opens}${repo}.git`, `${opens}${repo}`]);
  const places = [`${github.origin}${repo}`, `${github.origin}${repo}.git`];
  const direct = (/** @type {string} */ address) => places.includes(address.replace(/^(https:\/\/)[^@/]*@/, '$1'));
  const spelled = spellings(entries, { env, repo, known, ours });
  const held = signsInTo(entries, { addresses: known, at: [...places, ...spelled.flatMap((a) => bothWays(entries, a)).filter(direct)], ours });
  if (held.length) throw refused(`${held.join('; ')}, and git would sign in with that: take it out`);
  const led = rewrites(entries, spelled, { places, direct });
  const after = [...entries, ...led.map(([key, value]) => ({ key, value }))];
  const astray = spelled.flatMap((address) => [false, true].map((push) => reached(after, address, { push }))).find(({ to }) => !direct(to));
  if (astray?.by) throw refused(`url.${redacted(astray.by.base)}.${astray.by.kind} leads the product's repository elsewhere before the App's own rule can: take it out`);
  // The pusher's RT_PRODUCT_ROOT may name a checkout that does not hold this code, which its modules refuse as they load (#2967).
  const helper = `!env -u RT_PRODUCT_ROOT ${shellWord(nodeCommand())} ${shellWord(HELPER)} --repo ${shellWord(repo)} --file ${shellWord(file)}`;
  return withPairs(env, [
    ...places.flatMap((place) => /** @type {[string, string][]} */ ([[`http.${place}.emptyAuth`, 'true'], [`credential.${place}.helper`, ''], [`credential.${place}.helper`, helper]])),
    ...led,
  ]);
}

/** The App with git's environment beside its tokens. @type {NonNullable<import('../../hosts.mjs').Adapter['own']>} */
export function own({ env = process.env, settings = loadSettings({ env }) } = {}) {
  const account = ownAccount({ env, settings });
  const file = appFile(settings, env);
  if (!account || !file) return null;
  // A process that reads the setting again refuses the path of a home folder that is not plain, and takes `~/`.
  const found = Object.freeze({ RT_GITHUB_APP_FILE: homePath(file) ? file : String(settings.get('githubAppFile')), ...(env.XDG_CACHE_HOME && { XDG_CACHE_HOME: env.XDG_CACHE_HOME }) });
  return Object.freeze({ ...account, found, gitEnv: (/** @type {{ repo: string, cwd: string }} */ o) => gitEnv({ env, file, ...o }) });
}
