// @ts-check
// A car's own identity on GitHub (#2964): what signs gh and git in as the car's token alone, and what gh's own arguments say, which
// train/host.mjs takes on every host (#2921). train/car-identity.mjs is the guard that asks.
import { addressShown, remoteOf, repoOf } from '../remotes.mjs';
import { USER } from './app/git.mjs';
import { HOST } from './web.mjs';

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

/** A route with no address is `at`'s, the deployment's host. @param {string} text @param {string} at @returns {Target} */
function routeTarget(text, at) {
  const url = /^https?:/i.test(text) && URL.canParse(text) ? new URL(text) : null;
  const host = !url ? at : url.host === `api.${HOST}` ? HOST : url.host;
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

/** Every repository and host the arguments of train/host.mjs name, `at` the host where they name none. @param {string[]} args @param {string} [at] @returns {Target[]} */
export function targetsOf(args, at = HOST) {
  const rest = args.slice(1);
  const named = ghRepos(args).map((text) => ({ text, host: remoteOf(text)?.host ?? (text.split('/').length === 3 ? text.split('/')[0].toLowerCase() : at), repo: repoOf(text, at) ?? '' }));
  if (args[0] !== 'api') return [...named, ...addressTargets(args)];
  const { endpoint, hostname } = ghApiCall(rest);
  return [...named, ...(hostname == null ? [] : [{ text: hostname, host: hostname.toLowerCase(), repo: null }]), routeTarget(endpoint ?? '', at)];
}

/** The same for train/host.mjs (#2921), and every repository and host but the car's. @param {string[]} args @param {string} repo @param {string} [host] @returns {string | null} */
export function hostRefusal(args, repo, host = HOST) {
  // gh finds its verb past an option before it, so one there could hide a merge from the check.
  if (args.slice(0, args[0] === 'api' ? 1 : 2).some((a) => a.startsWith('-'))) return 'an option before the command: the command comes first';
  const refused = ghRefusal(args);
  if (refused) return refused.replace(/^gh /, 'host.mjs ');
  if (args[0] === 'api' && /^(?:https?:\/\/[^/]+)?\/?(?:api\/)?graphql\/?$/i.test(ghApiCall(args.slice(1)).endpoint ?? '')) return 'host.mjs api graphql: a query can name any repository, which this guard cannot read: read over REST, or with issue view and pr view';
  const other = targetsOf(args, host).filter((t) => t.host !== host || (t.repo !== null && t.repo !== repo));
  return other.length ? `host.mjs names ${other.map((t) => JSON.stringify(addressShown(t.text))).join(', ')}, not ${repo}, the one repository this car's identity serves` : null;
}

/** gh run by its own name. @param {string[]} args @param {string} repo @returns {string | null} */
function refusal(args, repo) {
  const notOurs = ghRefusal(args);
  if (notOurs) return notOurs;
  const other = ghRepos(args).filter((r) => repoOf(r) !== repo);
  return other.length ? `gh names ${other.map((r) => JSON.stringify(addressShown(r))).join(', ')}, not ${repo}, the one repository this car's identity serves` : null;
}

/** @type {Readonly<import('../hosts.mjs').CarSide>} */
export const car = Object.freeze({
  user: USER,
  secrets: Object.freeze(['GH_TOKEN']),
  env: ({ repo, token, home }) => ({ GH_TOKEN: token, GH_REPO: repo, GH_HOST: HOST, GH_CONFIG_DIR: home, GH_PROMPT_DISABLED: '1' }),
  refusal,
  hostRefusal,
});
