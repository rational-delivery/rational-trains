#!/usr/bin/env node
// @ts-check
// node rational-trains/train/car-identity.mjs status | check [--worktree <wt>] | run [--worktree <wt>] -- <command> [args...]
// Unset RT_CAR_TOKEN_FILE is today's behaviour exactly; set, a command started through `run` sees only the car's
// repository-scoped token. Never prints the token.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOSTS, remoteOf, slugOf } from '../lib/code-host/remotes.mjs';
import { config as deployment } from '../lib/config.mjs';
import { loadFacts } from '../lib/product.mjs';
import { ConfigError, isMainModule, REGISTRY } from '../lib/settings.mjs';
import { gitFacts, refusals } from './push-guard.mjs';

export const SELF = fileURLToPath(import.meta.url);

/** The one host the identity serves. */
const { host: HOST, origin: ORIGIN, ssh: SSH } = HOSTS.github;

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
const OWN = Object.freeze(['GH_TOKEN']);

/** Main is the release's, a train branch is the queue's. */
const PROTECTED = /^refs\/heads\/(?:main|master|train\/.+)$/;
const ZERO = /^0+$/;
const TOKEN_SHAPE = /^[A-Za-z0-9_]{20,255}$/;

/** @param {Iterable<string>} names */
export const secretNames = (names) => [...names].filter((n) => !OWN.includes(n) && (KNOWN_SECRETS.includes(n) || SECRET_SHAPE.test(n))).sort();

/** @param {string} text */
export function repoOf(text) {
  const t = String(text ?? '').trim();
  const remote = remoteOf(t);
  if (remote) return remote.host === HOST ? slugOf(remote).toLowerCase() : null;
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/.exec(t.startsWith(`${HOST}/`) ? t.slice(HOST.length + 1) : t);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

const AUTHORITY = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#\s]*)/g;

/** git takes such a URL's own password and asks no helper; a user alone is not one. @param {string} text */
function carriesPassword(text) {
  for (const m of String(text ?? '').matchAll(AUTHORITY)) {
    const at = m[2].lastIndexOf('@');
    if (at > 0 && m[2].slice(0, at).includes(':')) return true;
  }
  return false;
}

/** The whole user part: a token is just as often the user. @param {string} text */
const redacted = (text) =>
  String(text ?? '').replace(AUTHORITY, (all, scheme, authority) => {
    const at = authority.lastIndexOf('@');
    return at > 0 ? `${scheme}<redacted>${authority.slice(at)}` : all;
  });

/** An address a refusal names: without its user's part, its query and its fragment, each of which may be a secret. @param {string} text */
export function addressShown(text) {
  const t = text.trim();
  if (!/^(?:https?:|[a-z][a-z0-9+.-]*:\/\/)/i.test(t)) return t.replace(/[?#].*$/s, '').replace(/^[^/]*@/, '').slice(0, 80);
  if (!URL.canParse(t)) return 'an address that does not read';
  const { protocol, host, pathname } = new URL(t);
  return `${protocol}//${host}${pathname}`.slice(0, 80);
}

/** One line each, never the secret. @param {string} listing @returns {string[]} */
export function passwordUrls(listing) {
  const out = [];
  for (const entry of String(listing ?? '').split('\0')) {
    if (!entry) continue;
    const nl = entry.indexOf('\n');
    const key = nl < 0 ? entry : entry.slice(0, nl);
    const value = nl < 0 ? '' : entry.slice(nl + 1);
    const rewrite = /^url\.(.+)\.(insteadof|pushinsteadof)$/i.exec(key);
    if (/^remote\..+\.(?:url|pushurl)$/i.test(key) && carriesPassword(value)) out.push(`${key} carries a password (${redacted(value)})`);
    else if (rewrite && carriesPassword(rewrite[1])) out.push(`url.${redacted(rewrite[1])}.${rewrite[2]} rewrites a URL to one that carries a password`);
    else if (/^http\.(?:.+\.)?extraheader$/i.test(key) && /^\s*authorization\s*:/i.test(value)) out.push(`${redacted(key)} sends an Authorization header`);
  }
  return out;
}

/** @param {string} value @param {Record<string, string | undefined>} env */
const expand = (value, env) => (value.startsWith('~/') ? path.join(env.HOME || os.homedir(), value.slice(2)) : value);

/**
 * Null when off (RT_CAR_TOKEN_FILE unset, or RT_PRODUCT_FACTS=off).
 * @param {{ env?: Record<string, string | undefined>, facts?: { get: (key: string) => string | null }, repo?: () => string }} [options]
 * @returns {{ file: string, repo: string } | null}
 */
export function carIdentity({ env = process.env, facts, repo = () => deployment().repo } = {}) {
  const value = (facts ?? loadFacts({ env })).get('carTokenFile');
  if (value == null) return null;
  const name = repo();
  const r = repoOf(name);
  if (!r) throw new ConfigError(`the car identity is on (RT_CAR_TOKEN_FILE), and the repository the train delivers, ${JSON.stringify(String(name).slice(0, 80))}, is not owner/name`);
  return { file: expand(value, env), repo: r };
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
  if (!TOKEN_SHAPE.test(token)) throw new ConfigError(`the car identity's file ${file} (RT_CAR_TOKEN_FILE) does not hold one GitHub token on one line`);
  return token;
}

/** A path with a quote in it is refused rather than quoted around. @param {string} text */
const shellWord = (text) => {
  if (text.includes("'")) throw new ConfigError(`${text.slice(0, 120)} has a quote in it, which git's helper line cannot carry`);
  return `'${text}'`;
};

/**
 * The repository and the token's file go on the helper's command line, never through the environment.
 * @param {{ base: Record<string, string | undefined>, identity: { file: string, repo: string }, token: string, home: string, user?: { name?: string | null, email?: string | null } }} options
 * @returns {Record<string, string>}
 */
export function laneEnv({ base, identity, token, home, user = {} }) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    if (value != null && (KEPT.includes(name) || KEPT_SHAPE.test(name))) env[name] = value;
  }
  const node = shellWord(process.execPath);
  const self = shellWord(SELF);
  /** @type {[string, string][]} */
  const git = [
    ['credential.helper', ''],
    ['credential.helper', `!${node} ${self} credential --repo ${shellWord(identity.repo)} --token-file ${shellWord(identity.file)}`],
    ['credential.useHttpPath', 'true'],
    // git itself stops at a URL with a password in it, for one this file never read: a URL on a command line.
    ['transfer.credentialsInUrl', 'die'],
    ...SSH.map((form) => /** @type {[string, string]} */ ([`url.${ORIGIN}.insteadOf`, form])),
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
    GIT_SSH_COMMAND: `${node} ${self} refuse-ssh`,
    GH_TOKEN: token,
    GH_REPO: identity.repo,
    GH_HOST: HOST,
    GH_CONFIG_DIR: path.join(home, 'gh'),
    GH_PROMPT_DISABLED: '1',
  });
  return env;
}

/** The short options of gh that take a value, beside those of every command: what follows one in its token is that value. */
const GH_VALUED = new Map(Object.entries({
  ...{ 'issue list': 'aAlLmSs', 'issue create': 'almpT', 'issue edit': 'm', 'issue close': 'cr', 'issue reopen': 'c' },
  ...{ 'pr list': 'aABHlLSs', 'pr diff': 'e', 'pr checks': 'i', 'pr create': 'aBHlmprT', 'pr edit': 'Bm', 'pr close': 'c', 'pr reopen': 'c', 'pr merge': 'A' },
}));

/** What follows the R of a bunch of short options (`-cR`), less the one `=` gh drops, null where it names no repository. An option not known to take a value is taken for a switch, so a doubt is refused. @param {string} token @param {string[]} args */
function bunchedRepo(token, [group, verb]) {
  const [, before, after] = /^-([a-zA-Z]*?)R(.*)$/s.exec(token) ?? [];
  const valued = group === 'api' ? GH_API_VALUED.short : `bFqt${GH_VALUED.get(`${group} ${verb}`) ?? ''}`;
  return before === undefined || [...before].some((o) => valued.includes(o)) ? null : after.replace(/^=(?=.)/s, '');
}

/** @param {string[]} args */
export function ghRepos(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') break;
    const bunched = bunchedRepo(a, args);
    if (a === '--repo') out.push(args[i + 1] ?? '');
    else if (a.startsWith('--repo=')) out.push(a.slice('--repo='.length));
    else if (bunched !== null) out.push(bunched || (args[i + 1] ?? ''));
  }
  return out;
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

const GH_NOT_A_CARS = Object.freeze(['release', 'repo', 'secret', 'variable', 'workflow', 'ruleset', 'run', 'cache', 'label', 'project']);

const GH_API_VALUED = Object.freeze({ short: 'XHfFqtp', long: Object.freeze(['method', 'header', 'field', 'raw-field', 'input', 'jq', 'template', 'preview', 'cache', 'hostname']) });
const GH_API_BODY = Object.freeze(['f', 'F', 'field', 'raw-field', 'input']);

/**
 * As gh reads it: every option takes its value first, and the endpoint is the first argument left over.
 * @param {string[]} args
 * @returns {{ method: string | null, body: boolean, endpoint: string | null, hostname: string | null, fields: { typed: boolean, key: string, value: string }[], input: boolean }}
 */
function ghApiCall(args) {
  /** @type {string | null} */
  let method = null;
  let body = false;
  let input = false;
  /** @type {string | null} */
  let endpoint = null;
  /** @type {string | null} */
  let hostname = null;
  /** @type {{ typed: boolean, key: string, value: string }[]} */
  const fields = [];
  /** @param {string} name @param {string} value */
  const take = (name, value) => {
    if (name === 'X' || name === 'method') method = value;
    if (GH_API_BODY.includes(name)) body = true;
    if (name === 'hostname') hostname = value;
    if (name === 'input') input = true;
    else if (GH_API_BODY.includes(name)) {
      const eq = value.indexOf('=');
      fields.push({ typed: name === 'F' || name === 'field', key: eq < 0 ? value : value.slice(0, eq), value: eq < 0 ? '' : value.slice(eq + 1) });
    }
  };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') {
      endpoint ??= args[i + 1] ?? null;
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
      if (!GH_API_VALUED.long.includes(name)) continue; // a switch (--paginate, --silent, ...)
      if (eq < 0) i += 1;
      take(name, eq < 0 ? (args[i] ?? '') : a.slice(eq + 1));
    } else if (a.startsWith('-') && a.length > 1) {
      // Short ones may be bunched (`-iXPATCH`, `-iX PATCH`): switches, then at most one that takes the rest as its value.
      for (let c = 1; c < a.length; c += 1) {
        if (!GH_API_VALUED.short.includes(a[c])) continue;
        // pflag takes `-X=DELETE` as `-X DELETE`: one `=` right after a short option is not part of its value.
        const equals = a[c + 1] === '=';
        const glued = a.slice(c + (equals ? 2 : 1));
        if (!glued && !equals) i += 1;
        take(a[c], glued || equals ? glued : (args[i] ?? ''));
        break;
      }
    } else endpoint ??= a;
  }
  return { method, body, endpoint, hostname, fields, input };
}

/**
 * Every mutation is refused: a GraphQL mutation walks round the REST route check, and a car needs none.
 * @param {ReturnType<typeof ghApiCall>} call
 * @returns {string | null}
 */
function graphqlRefusal(call) {
  if (!/^(?:https?:\/\/[^/]+)?\/?(?:api\/)?graphql\/?$/i.test(call.endpoint ?? '')) return null;
  if (call.input) return "gh api graphql --input: a body this guard cannot read, and a car's GraphQL is queries only";
  for (const f of call.fields) {
    if (f.key !== 'query') continue;
    if (f.typed && f.value.startsWith('@')) return "gh api graphql -F query=@file: a query this guard cannot read, and a car's GraphQL is queries only";
    if (/\bmutation\b/i.test(f.value)) return "gh api graphql with a mutation: a car's GraphQL is queries only (its writes go through git and gh pr)";
  }
  return null;
}

/** A guard on this machine, not the boundary: the branch rule and the token's scope are that. @param {string[]} args @returns {string | null} */
export function ghRefusal(args) {
  const word = (/** @type {string} */ a, /** @type {number} */ i) => !a.startsWith('-') && args[i - 1] !== '-R' && args[i - 1] !== '--repo';
  const words = args.filter(word);
  const [group, verb] = words;
  if (group === 'pr' && verb === 'merge') return "gh pr merge: the merge is the conductor's, through the queue";
  if (GH_NOT_A_CARS.includes(group)) return `gh ${group}: not a car's (the conductor's, or the repository owner's)`;
  if (group !== 'api') return null;
  const call = ghApiCall(args.slice(args.findIndex(word) + 1));
  const m = call.method == null ? null : call.method.toUpperCase();
  if (m === 'DELETE') return 'gh api -X DELETE: a car deletes nothing';
  const graphql = graphqlRefusal(call);
  if (graphql) return graphql;
  // gh api writes when a method says so, or when it is given fields or an input (it then POSTs).
  const writes = m != null ? m !== 'GET' : call.body;
  const route = call.endpoint ?? '';
  if (writes && /(?:^|\/)git\/refs(?:[/?#]|$)|\/merges?(?:[/?#]|$)/i.test(route)) return `gh api ${addressShown(route)}: a ref or a merge is not a car's to write`;
  return null;
}

/** `repo` is owner/name, null for the deployment's own, '' for none. @typedef {{ text: string, host: string, repo: string | null }} Target */

/** @param {string} text @returns {Target} */
function routeTarget(text) {
  const url = /^https?:/i.test(text) && URL.canParse(text) ? new URL(text) : null;
  const host = !url || url.host === `api.${HOST}` ? HOST : url.host;
  const route = (url?.pathname ?? text).replace(/^\//, '');
  const [, owner, name] = /^repos\/([^/]+)\/([^/?#]+)/.exec(route) ?? [];
  // A client may fold `..` away, and then the route is another repository's.
  if (!owner || /(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i.test(route)) return { text, host, repo: route === 'rate_limit' ? null : '' };
  return { text, host, repo: /^(?:\{owner\}|:owner)$/.test(owner) && /^(?:\{repo\}|:repo)$/.test(name) ? null : repoOf(`${owner}/${name}`) ?? '' };
}

/** The options whose value is a person's text or a filter, where an address names nothing the call goes to. */
const TEXT_OPTIONS = Object.freeze(['--body', '-b', '--title', '-t', '--comment', '--search', '-S', '--jq', '-q', '--template', '--subject']);

/** A web address given in place of a number. @param {string[]} args @returns {Target[]} */
function addressTargets(args) {
  return args.flatMap((a, i) => {
    const text = a.replace(/^--[a-z-]+=/, '');
    const option = text === a ? args[i - 1] : a.slice(0, a.length - text.length - 1);
    const closing = option === '-c' && ['close', 'reopen'].includes(args[1]);
    if (!/^https?:\/\/\S+$/i.test(text) || !URL.canParse(text) || TEXT_OPTIONS.includes(option) || closing) return [];
    const { host, pathname } = new URL(text);
    return [{ text, host, repo: repoOf(pathname.split('/').slice(1, 3).join('/')) ?? '' }];
  });
}

/** Every repository and host the arguments of train/host.mjs name. @param {string[]} args @returns {Target[]} */
export function targetsOf(args) {
  const rest = args.slice(1);
  const named = ghRepos(args).map((text) => ({ text, host: remoteOf(text)?.host ?? (text.split('/').length === 3 ? text.split('/')[0].toLowerCase() : HOST), repo: repoOf(text) ?? '' }));
  if (args[0] !== 'api') return [...named, ...addressTargets(args)];
  const { endpoint, hostname } = ghApiCall(rest);
  return [...named, ...(hostname == null ? [] : [{ text: hostname, host: hostname.toLowerCase(), repo: null }]), routeTarget(endpoint ?? '')];
}

/** The same for train/host.mjs (#2921), and every other repository and host. @param {string[]} args @param {string} repo @returns {string | null} */
export function hostRefusal(args, repo) {
  // gh finds its verb past an option before it, so one there could hide a merge from the check.
  if (args.slice(0, args[0] === 'api' ? 1 : 2).some((a) => a.startsWith('-'))) return 'an option before the command: the command comes first';
  const refused = ghRefusal(args);
  if (refused) return refused.replace(/^gh /, 'host.mjs ');
  if (args[0] === 'api' && /^(?:https?:\/\/[^/]+)?\/?(?:api\/)?graphql\/?$/i.test(ghApiCall(args.slice(1)).endpoint ?? '')) return 'host.mjs api graphql: a query can name any repository, which this guard cannot read: read over REST, or with issue view and pr view';
  const other = targetsOf(args).filter((t) => t.host !== HOST || (t.repo !== null && t.repo !== repo));
  return other.length ? `host.mjs names ${other.map((t) => JSON.stringify(addressShown(t.text))).join(', ')}, not ${repo}, the one repository this car's identity serves` : null;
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

/** Why the car's identity does not run a command, or null. @param {string[]} command @param {string} worktree @param {string} repo @returns {string | null} */
function commandRefusal(command, worktree, repo) {
  const host = hostArgs(command, worktree);
  if (host) return hostRefusal(host, repo);
  if (path.basename(command[0]) !== 'gh') return null;
  const notOurs = ghRefusal(command.slice(1));
  if (notOurs) return notOurs;
  const other = ghRepos(command.slice(1)).filter((r) => repoOf(r) !== repo);
  return other.length ? `gh names ${other.map((r) => JSON.stringify(addressShown(r))).join(', ')}, not ${repo}, the one repository this car's identity serves` : null;
}

/**
 * The checkout's push guard rules a car's own branch too, with no rt.pushRewrite: a car merges, never rewrites (#1503).
 * @param {{ url: string, lines: string[], repo: string, facts?: { isAncestor: (older: string, newer: string) => boolean, known: (sha: string) => boolean } }} push
 * @returns {string[]}
 */
export function pushRefusals({ url, lines, repo, facts = gitFacts() }) {
  const out = [];
  const target = repoOf(url);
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

/** @param {{ repo: string, chain: string | null }} options */
export const hookScript = ({ repo, chain }) => `#!/bin/sh\nexec ${shellWord(process.execPath)} ${shellWord(SELF)} pre-push --repo ${shellWord(repo)}${chain ? ` --chain ${shellWord(chain)}` : ''} "$@"\n`;

/** @param {string[]} args @param {string[]} names @returns {{ rest: string[], repo?: string, chain?: string, 'token-file'?: string }} */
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
 * @param {{ input: string, repo: string, token: () => string }} ask
 * @returns {{ stdout: string, stderr: string }}
 */
export function credentialAnswer({ input, repo, token }) {
  const a = attributes(input);
  const asked = a.protocol === 'https' && a.host === HOST ? repoOf(a.path ?? '') : null;
  if (asked !== repo) {
    const what = a.host ? `${a.protocol ?? '?'}://${a.host}/${a.path ?? '(no path)'}` : 'a request with no host';
    return { stdout: 'quit=1\n', stderr: `car identity: refused: ${what} is not ${ORIGIN}${repo}, the one repository this car's identity serves\n` };
  }
  return { stdout: `username=x-access-token\npassword=${token()}\n`, stderr: '' };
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

/** @param {{ identity: { file: string, repo: string }, worktree: string, base?: Record<string, string | undefined> }} options */
function prepare({ identity, worktree, base = process.env }) {
  if (gitOut(worktree, 'rev-parse', '--show-toplevel') == null) throw new ConfigError(`${worktree} is not a git worktree: the car identity runs a command in its car's worktree`);
  const token = readToken(identity.file);
  const hooks = gitOut(worktree, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks');
  const user = { name: gitOut(worktree, 'config', 'user.name'), email: gitOut(worktree, 'config', 'user.email') };
  const home = fs.mkdtempSync(path.join(base.TMPDIR || os.tmpdir(), 'car-identity-'));
  fs.chmodSync(home, 0o700);
  fs.mkdirSync(path.join(home, 'gh'), { mode: 0o700 });
  fs.mkdirSync(path.join(home, 'hooks'));
  fs.writeFileSync(path.join(home, 'hooks', 'pre-push'), hookScript({ repo: identity.repo, chain: hooks }), { mode: 0o755 });
  const env = laneEnv({ base, identity, token, home, user });
  return { env, home, done: () => fs.rmSync(home, { recursive: true, force: true }) };
}

/**
 * A configuration that cannot be read is a refusal too: nothing could be ruled out.
 * @param {{ worktree: string, env: Record<string, string>, command?: string[] }} options
 * @returns {string[]}
 */
export function credentialLeaks({ worktree, env, command = [] }) {
  const r = spawnSync('git', ['-C', worktree, 'config', '--list', '-z'], { encoding: 'utf8', env });
  const why = String(r.stderr || r.error?.message || '').trim().split('\n')[0].slice(0, 160);
  const out = r.status === 0 ? passwordUrls(r.stdout) : [`git's configuration in ${worktree} could not be read (${why}), so a URL with a password in it cannot be ruled out`];
  if (command.slice(1).some(carriesPassword)) out.push("an argument carries a password, which git would use instead of the car's token");
  return out;
}

/** @param {Record<string, string>} env @param {string} cwd */
function seenNames(env, cwd) {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(Object.keys(process.env).sort().join("\\n"))'], { encoding: 'utf8', env, cwd });
  if (r.status !== 0) throw new ConfigError(`the check's child did not run: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout.split('\n').filter(Boolean);
}

/** @param {string[]} names @param {string[]} [leaks] */
export function checkReport(names, leaks = []) {
  const secrets = secretNames(names);
  const lines = [`car identity: a command run through it sees ${names.length} names: ${names.join(' ')}`];
  if (secrets.length) lines.push(`car identity: FAILED: secret names a car must not see: ${secrets.join(', ')}`);
  else lines.push('car identity: no secret name but the car identity\'s own (GH_TOKEN)');
  for (const leak of leaks) lines.push(`car identity: FAILED: ${leak}: git would push with it, not with the car's token`);
  return { lines, code: secrets.length || leaks.length ? 1 : 0 };
}

const OFF = 'car identity: off (RT_CAR_TOKEN_FILE unset, or RT_PRODUCT_FACTS=off): a lane runs gh and git as this developer, as before';

/** @param {string[]} argv @param {{ stdin?: () => string }} [io] */
function main(argv, { stdin = () => fs.readFileSync(0, 'utf8') } = {}) {
  const [verb, ...rest] = argv;
  try {
    // The three git runs itself, inside a command `run` started: their facts come on their command line.
    if (verb === 'credential') {
      const { repo, 'token-file': file, rest: action } = flags(rest, ['--repo', '--token-file']);
      if (action[0] !== 'get') return 0; // store and erase: the token lives in its file, nothing to keep or forget
      const input = stdin();
      if (!repo || !file) {
        process.stdout.write('quit=1\n');
        console.error('car identity: refused: this helper answers only inside car-identity.mjs run');
        return 0;
      }
      const answer = credentialAnswer({ input, repo: repoOf(repo) ?? repo, token: () => readToken(file) });
      process.stdout.write(answer.stdout);
      process.stderr.write(answer.stderr);
      return 0;
    }
    if (verb === 'pre-push') {
      const { repo, chain, rest: args } = flags(rest, ['--repo', '--chain']);
      const [remote, url] = args;
      const input = stdin();
      const refused = repo ? pushRefusals({ url: url ?? remote ?? '', lines: input.split('\n'), repo: repoOf(repo) ?? repo }) : ['this hook pushes only inside car-identity.mjs run'];
      if (refused.length) {
        for (const r of refused) console.error(`car identity: push refused: ${r}`);
        return 1;
      }
      const chained = chain ? path.join(chain, 'pre-push') : null;
      if (chained && fs.existsSync(chained)) {
        try {
          fs.accessSync(chained, fs.constants.X_OK);
        } catch {
          return 0; // git skips a hook that is not executable; so does this
        }
        const r = spawnSync(chained, args, { input, stdio: ['pipe', 'inherit', 'inherit'] });
        return r.status ?? 1;
      }
      return 0;
    }
    if (verb === 'refuse-ssh') {
      console.error('car identity: SSH is refused: the car pushes over https with its own token');
      return 1;
    }

    const identity = carIdentity();
    if (verb === 'status') {
      if (identity) readToken(identity.file);
      console.log(identity ? `car identity: on, for ${identity.repo}, from ${identity.file} (RT_CAR_TOKEN_FILE)` : OFF);
      return 0;
    }
    if (verb === 'check' || verb === 'run') {
      const { worktree, command } = verb === 'run' ? runArgs(rest) : runArgs([...rest, '--']);
      if (verb === 'run' && !command.length) throw new ConfigError('usage: car-identity.mjs run [--worktree <wt>] -- <command> [args...]');
      if (!identity) {
        if (verb === 'check') {
          console.log(OFF);
          return 0;
        }
        // Off: the command as it would have run, this process's environment untouched.
        const r = spawnSync(command[0], command.slice(1), { cwd: worktree, stdio: 'inherit' });
        if (r.error) throw new ConfigError(`${command[0]} did not start: ${r.error.message}`);
        return r.status ?? 1;
      }
      const lane = prepare({ identity, worktree });
      try {
        if (verb === 'check') {
          const { lines, code } = checkReport(seenNames(lane.env, worktree), credentialLeaks({ worktree, env: lane.env }));
          for (const line of lines) console.log(line);
          return code;
        }
        const refused = gitBypasses(command);
        if (refused.length) throw new ConfigError(`refused: ${refused.join(', ')} would step round the car identity's checks`);
        // Any command, not only git's: gh and a script push through git too.
        const leaks = credentialLeaks({ worktree, env: lane.env, command });
        if (leaks.length) throw new ConfigError(`refused: ${leaks.join('; ')}. A car pushes with its own token alone: take the password out of the URL`);
        const notOurs = commandRefusal(command, worktree, identity.repo);
        if (notOurs) throw new ConfigError(`refused: ${notOurs}`);
        const r = spawnSync(command[0], command.slice(1), { cwd: worktree, env: lane.env, stdio: 'inherit' });
        if (r.error) throw new ConfigError(`${command[0]} did not start: ${r.error.message}`);
        return r.status ?? 1;
      } finally {
        lane.done();
      }
    }
    console.error('usage: node rational-trains/train/car-identity.mjs status | check [--worktree <wt>] | run [--worktree <wt>] -- <command> [args...]');
    return 64;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`car identity: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
