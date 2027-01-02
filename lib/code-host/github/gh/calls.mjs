// @ts-check
// gh as one of the commands a caller's runner takes (#2911): what a call does, so a runner repeats only a read and gives a
// merge its own time; which repository it is for (#2960); the runner's gh calls alone, for a reader that takes those; and the
// commands a message gives a person.
import { HOST } from '../web.mjs';

const FIELDS = new Set(['-f', '-F', '--field', '--raw-field', '-X', '--method', '--input']);

/** @param {readonly string[]} args */
function apiReads(args) {
  // A GraphQL query is a POST that only reads; a mutation is not.
  if (args[1] === 'graphql') return !args.some((x) => /^query=\s*mutation\b/.test(String(x)));
  // A REST call with fields or a method is a write (gh posts once it has a field).
  return !args.some((x) => FIELDS.has(x));
}

/** null: no host's command. One not known to read is a write. @param {string} cmd @param {readonly string[]} args @returns {'read' | 'write' | 'merge' | null} */
export function hostCall(cmd, args) {
  if (cmd !== 'gh') return null;
  const [noun, verb] = args;
  if (noun === 'pr' && verb === 'merge') return 'merge';
  const reads = noun === 'api' ? apiReads(args) : ['pr', 'issue'].includes(noun) && ['view', 'list'].includes(verb);
  return reads ? 'read' : 'write';
}

/** The switches of `gh api`; its every other option takes a value. */
const SWITCHES = new Set(['-i', '--include', '--paginate', '--slurp', '--silent', '--verbose']);
/** Options whose value is a person's text, a filter or another thing's address: a repository it mentions is not the call's. */
const TEXTS = new Set(['--body', '-b', '--title', '-t', '--notes', '-n', '--comment', '--description', '--subject', '--search', '-S', '--jq', '-q', '--template', '--url', '--homepage', '--source', '--branch']);
/** What gh fills in from GH_REPO. */
const FILLED = /^(?:\{owner\}\/\{repo\}|:owner\/:repo)$/;

/** A repository as gh takes one, `[host/]owner/name` or its address: `owner/name`, its host before it where that is another. @param {string | undefined} text @param {string} host @returns {string | null} */
function named(text, host) {
  const [, web, path] = /^(?:https?:\/\/|ssh:\/\/git@|git@)([^/:]+)[/:](.*)$/.exec(text ?? '') ?? [];
  const parts = web ? [web.replace(/^www\./, ''), ...path.split('/').slice(0, 2)] : String(text ?? '').split('/');
  const [at, owner, name] = parts.length === 3 ? parts : [host, ...parts];
  const repo = `${owner}/${(name ?? '').replace(/\.git$/, '')}`;
  if (parts.length > 3 || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return (at.toLowerCase() === HOST ? repo : `${at}/${repo}`).toLowerCase();
}

/** `gh api`'s endpoint, its place in the arguments, its fields by name and the host its option names. @param {readonly string[]} args @returns {{ endpoint: string, at: number, fields: Map<string, string>, hostname: string }} */
function apiParts(args) {
  let at = -1;
  let hostname = '';
  /** @type {Map<string, string>} */
  const fields = new Map();
  for (let i = 1; i < args.length; i += 1) {
    const a = args[i];
    if (at < 0 && (a === '--' || !a.startsWith('-'))) at = a === '--' ? i + 1 : i;
    if (a === '--') break;
    if (!a.startsWith('-') || SWITCHES.has(a)) continue;
    const [, flag, glued] = /^(--[^=]+|-[^-])=?(.*)$/s.exec(a) ?? [];
    const value = glued || String(args[(i += 1)] ?? '');
    if (flag === '--hostname') hostname = value;
    if (['-f', '-F', '--field', '--raw-field'].includes(String(flag))) fields.set(value.split('=', 1)[0], value.slice(value.indexOf('=') + 1));
  }
  return { endpoint: args[at] ?? '', at, fields, hostname };
}

/** The commands beside `api` that take `--hostname`: none of them is given a person's text. */
const HOSTED = new Set(['auth', 'attestation']);

/** The host the command names, by its option or its endpoint's URL, never by a text in it; null for gh's own. @param {readonly string[]} args @returns {string | null} */
export function hostnameIn(args) {
  if (args[0] !== 'api') {
    const i = HOSTED.has(args[0]) ? args.findIndex((a) => /^--hostname(?:=|$)/.test(a)) : -1;
    return i < 0 ? null : args[i].slice('--hostname='.length) || args[i + 1] || null;
  }
  const { endpoint, hostname } = apiParts(args);
  return hostname || (/^https:\/\/(?:api\.)?([^/]+)/.exec(endpoint)?.[1] ?? null);
}

/** An argument in a GraphQL query, its text or its variable. */
const ARGUMENT = /\b(\w+):\s*(?:"((?:[^"\\]|\\.)*)"|\$(\w+))/g;
/** The repository of a search, its first `repo:`. @param {string} text */
const searchedIn = (text) => /(?:^|\s)repo:([\w.-]+\/[\w.-]+)/.exec(text)?.[1];

/** The one repository a query reads, by its own text or a variable, else its search's; a mutation goes by a node's id and names none. @param {Map<string, string>} fields */
function queried(fields) {
  const query = fields.get('query') ?? '';
  if (/^\s*mutation\b/.test(query)) return undefined;
  const valuesOf = (/** @type {string} */ text) => new Map([...text.matchAll(ARGUMENT)].map(([, key, literal, variable]) => [key, literal ?? fields.get(variable) ?? '']));
  const found = new Set([...query.matchAll(/\brepository\(([^)]*)\)/g)].map(([, text]) => valuesOf(text)).map((v) => `${v.get('owner') ?? ''}/${v.get('name') ?? ''}`));
  if (found.size) return found.size === 1 ? [...found][0] : undefined;
  return searchedIn(valuesOf(/\bsearch\((.*)/s.exec(query)?.[1] ?? '').get('query') ?? '');
}

/** @param {readonly string[]} args @returns {string | undefined} */
function ofApi(args) {
  const { endpoint, fields } = apiParts(args);
  const route = endpoint.replace(/^https:\/\/[^/]+/, '').replace(/^\//, '');
  if (/^graphql\b/.test(route)) return queried(fields);
  if (route.startsWith('search/')) return searchedIn(new URLSearchParams(route.split('?')[1]).get('q') ?? '');
  return /^repos\/([^/]+\/[^/?]+)/.exec(route)?.[1];
}

/** @param {readonly string[]} args @returns {string | undefined} */
function ofCommand(args) {
  // `-c` is a comment's text where one closes, and a switch elsewhere.
  const closing = ['close', 'reopen'].includes(args[1]);
  // A search's words are its text.
  const isAddress = (/** @type {string} */ a) => args[0] !== 'search' && (/^https?:\/\//.test(a) || (args[0] === 'repo' && /^[^-].*\//.test(a)));
  let address;
  let found;
  for (let i = 1; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') return address ?? args.slice(i + 1).find(isAddress) ?? found;
    const [flag, glued] = /^(?:--repo(?:=|$)|-[cdw]*R=?)(.*)$/s.exec(a) ?? [];
    if (TEXTS.has(a) || (closing && a === '-c')) i += 1;
    else if (flag !== undefined && !(closing && a.startsWith('-c'))) found = glued || args[(i += 1)];
    else if (isAddress(a)) address ??= a;
  }
  // An address in place of a number is the repository gh takes, whatever -R says.
  return address ?? found;
}

/** The fields of a GraphQL query, without the texts in it. @param {string} query */
const unquoted = (query) => query.replace(/"""[\s\S]*?"""|"(?:[^"\\]|\\.)*"/g, '""');

/** Whether a call is a board's, by its command, its route or the fields its query names. @param {readonly string[]} args */
export function isBoardCall(args) {
  if (args[0] !== 'api') return args[0] === 'project';
  const { endpoint, fields } = apiParts(args);
  return /project(?:s?V2|Items)/i.test(`${endpoint} ${unquoted(fields.get('query') ?? '')}`);
}

/** A call as an App makes it: GitHub answers `user` for a person alone, and an App's account by its name. @param {string[]} args @param {string} login */
export function askedAsApp(args, login) {
  const { endpoint, at } = apiParts(args);
  return args[0] === 'api' && /^\/?user$/.test(endpoint) ? args.with(at, `users/${login}`) : args;
}

/**
 * The repository a gh call is for (#2960), by its arguments, then by GH_REPO where gh fills it in: owner/name in lower case, a
 * host other than GitHub's before it. Null where it names none: a query by a node's id, the limit's own reading.
 * @param {readonly string[]} args @param {Record<string, string | undefined>} [env] @returns {string | null}
 */
export function repoOfCall(args, env = {}) {
  const host = hostnameIn(args) ?? (env.GH_HOST?.trim() || HOST);
  const api = args[0] === 'api';
  const found = api ? ofApi(args) : ofCommand(args);
  const filled = found === undefined ? !api : FILLED.test(found);
  return named(filled ? env.GH_REPO : found, host) ?? (host === HOST ? null : `${host}/`);
}

/** What the queue reads of a pull request at its start, in gh's `--json` names. */
export const PR_HEAD_FIELDS = 'headRefName,headRefOid,title';

/** What a message tells a person to run or to write: that read again (#752), a release's Latest mark, a failed publish's draft gone, the address a publish is made by. */
export const BY_HAND = Object.freeze({
  head: (/** @type {number} */ pr) => `gh pr view ${pr} --json ${PR_HEAD_FIELDS}`,
  latest: (/** @type {string} */ tag, /** @type {string} */ repo) => `gh release edit ${tag} --repo ${repo} --latest`,
  dropRelease: (/** @type {string} */ tag, /** @type {string} */ repo) => `gh release delete ${tag} --repo ${repo}`,
  noreply: '<ID+login@users.noreply.github.com>',
});

/** @param {(cmd: string, args: string[], opts?: any) => string} sh @returns {(args: string[], input?: string, opts?: object) => string} */
export const hostCalls = (sh) => (args, input, opts) => sh('gh', args, { ...opts, input });

/** A runner that answers a status, as one that gives the text or throws. @param {import('./once.mjs').Gh} once @returns {(args: string[]) => string} */
export const answered = (once) => (args) => {
  const { status, stdout, stderr } = once(args);
  if (status !== 0) throw Object.assign(new Error(stderr.trim().split('\n')[0] || `gh exited ${status}`), { status, stderr });
  return stdout;
};
