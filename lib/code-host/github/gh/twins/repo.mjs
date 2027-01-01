// `gh repo view|list|create` and `gh release list` over REST, in the forms the system passes, read off gh 2.100's source.
// `gh label list` has no twin: it lists by creation, which REST's labels do not carry.
import { fieldsOf, flagsOf, isNumber, need, plainJq, printed, readPages, repoPath } from '../twin-parts.mjs';

/** @typedef {(args: string[], input?: string) => string} Call */
/** @typedef {import('../twin-parts.mjs').OneRequest | import('../twin-parts.mjs').Compound | null} Rest */

const JSON_FLAG = { '--json': { name: 'json' } };
const LIMIT = { '--limit': { name: 'limit' }, '-L': { name: 'limit' } };
const VIEW_FLAGS = { ...JSON_FLAG, '--jq': { name: 'jq' }, '-q': { name: 'jq' } };
const LIST_FLAGS = { ...JSON_FLAG, ...LIMIT };
const RELEASE_FLAGS = { ...LIST_FLAGS, '--repo': { name: 'repo' }, '-R': { name: 'repo' }, '--exclude-drafts': { name: 'published', bare: true } };
const CREATE_FLAGS = { '--private': { name: 'private', bare: true }, '--description': { name: 'description' }, '-d': { name: 'description' } };
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** @type {Record<string, (r: any) => unknown>} */
const REPO_FIELDS = {
  name: (r) => need(r.name, 'name'),
  nameWithOwner: (r) => need(r.full_name, 'full_name'),
  owner: (r) => ({ id: need(r.owner?.node_id, 'owner.node_id'), login: need(r.owner.login, 'owner.login') }),
  url: (r) => need(r.html_url, 'html_url'),
};
/** @type {Record<string, (r: any) => unknown>} */
const RELEASE_FIELDS = {
  isDraft: (r) => need(r.draft, 'draft'),
  tagName: (r) => need(r.tag_name, 'tag_name'),
};

/** gh prints `--json`'s fields sorted by name. @param {string | undefined} json @param {Record<string, (r: any) => unknown>} map */
const sortedFields = (json, map) => fieldsOf(json?.split(',').sort().join(','), map);

/** @param {string[]} argv @returns {Rest} */
function view(argv) {
  const named = argv[0] !== undefined && !argv[0].startsWith('-');
  const f = flagsOf(named ? argv.slice(1) : argv, VIEW_FLAGS);
  const base = repoPath(named ? argv[0] : undefined);
  const read = f && sortedFields(f.json, REPO_FIELDS);
  if (!base || !read || (f.jq !== undefined && !plainJq(f.jq))) return null;
  return { args: ['api', base], answer: (text) => printed(read(JSON.parse(text)), f.jq) };
}

/**
 * Where an owner's repositories are, private ones included; null for another person's, whose private ones REST leaves out.
 * @param {Call} call @param {string} owner @returns {string | null}
 */
function reposOf(call, owner) {
  const { type, login } = JSON.parse(call(['api', `users/${owner}`]));
  if (type === 'Organization') return `orgs/${owner}/repos`;
  return call(['api', 'user', '--jq', '.login']) === login ? 'user/repos' : null;
}

/** @param {string[]} argv @returns {Rest} */
function list([owner, ...argv]) {
  const f = OWNER.test(owner ?? '') ? flagsOf(argv, LIST_FLAGS) : null;
  const read = f && sortedFields(f.json, REPO_FIELDS);
  if (!read || !isNumber(f.limit ?? '30')) return null;
  return {
    compound: (call) => {
      const at = reposOf(call, owner);
      if (!at) return null;
      const all = at === 'user/repos' ? 'affiliation=owner' : 'type=all';
      const rows = readPages(call, `${at}?${all}&sort=pushed&direction=desc&per_page=100`, (page) => page, Number(f.limit ?? 30));
      return rows && JSON.stringify(rows.map(read));
    },
  };
}

/** @param {string[]} argv @returns {Rest} */
function create([full, ...argv]) {
  const [owner, name] = repoPath(full ?? '')?.split('/').slice(1) ?? [];
  const f = name ? flagsOf(argv, CREATE_FLAGS) : null;
  if (!f?.private) return null;
  return {
    compound: (call) => {
      const at = reposOf(call, owner);
      return at && need(JSON.parse(call(['api', '--method', 'POST', at, '--input', '-'], JSON.stringify({ name, description: f.description, private: true }))).html_url, 'html_url');
    },
  };
}

/** @param {string[]} argv @returns {Rest} */
function releases(argv) {
  const f = flagsOf(argv, RELEASE_FLAGS);
  const base = f && repoPath(f.repo);
  const read = f && sortedFields(f.json, RELEASE_FIELDS);
  if (!base || !read || !isNumber(f.limit ?? '30')) return null;
  return {
    compound: (call) => {
      const rows = readPages(call, `${base}/releases?per_page=100`, (page) => page.filter((/** @type {any} */ r) => !(f.published && r.draft)), Number(f.limit ?? 30));
      return rows && JSON.stringify(rows.map(read));
    },
  };
}

/** @type {import('../twin-parts.mjs').Twin} */
export function repo([noun, verb, ...argv]) {
  if (noun === 'release') return verb === 'list' ? releases(argv) : null;
  if (noun !== 'repo') return null;
  if (verb === 'view') return view(argv);
  if (verb === 'list') return list(argv);
  return verb === 'create' ? create(argv) : null;
}
