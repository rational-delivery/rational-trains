// `gh pr view|list|create|edit|merge` over REST in the forms the system passes, read off gh 2.100's source, and the
// registration's read of a commit's workflow files (lib/code-host/github/workflows.mjs), its one GraphQL query.
import { WORKFLOW_FOLDERS } from '../../ci-folders.mjs';
import { COMMON_FIELDS, fieldsOf, flagsOf, isNumber, need, plainJq, printed, readPages, repoPath, rowsPrinter } from '../twin-parts.mjs';

/** @typedef {(args: string[], input?: string) => string} Call */
/** @typedef {import('../twin-parts.mjs').OneRequest | import('../twin-parts.mjs').Compound | null} Rest */

const REPO = { '--repo': { name: 'repo' }, '-R': { name: 'repo' } };
const JSON_FLAGS = { '--json': { name: 'json' }, '--jq': { name: 'jq' }, '-q': { name: 'jq' } };
const TITLE = { '--title': { name: 'title' }, '-t': { name: 'title' } };
const BRANCHES = { '--base': { name: 'base' }, '-B': { name: 'base' }, '--head': { name: 'head' }, '-H': { name: 'head' } };
const VIEW_FLAGS = { ...REPO, ...JSON_FLAGS };
const LIST_FLAGS = { ...VIEW_FLAGS, ...BRANCHES, '--state': { name: 'state' }, '-s': { name: 'state' }, '--limit': { name: 'limit' }, '-L': { name: 'limit' } };
const CREATE_FLAGS = { ...REPO, ...TITLE, ...BRANCHES, '--body': { name: 'body' }, '-b': { name: 'body' }, '--body-file': { name: 'bodyFile' }, '-F': { name: 'bodyFile' }, '--draft': { name: 'draft', bare: true }, '-d': { name: 'draft', bare: true } };
const EDIT_FLAGS = { ...REPO, ...TITLE, '--base': { name: 'base' }, '-B': { name: 'base' } };
const MERGE_FLAGS = { ...REPO, '--merge': { name: 'merge', bare: true }, '-m': { name: 'merge', bare: true }, '--match-head-commit': { name: 'head' } };

/** @param {string} key */
const as = (key) => (/** @type {any} */ r) => need(r[key], key);
const merged = (/** @type {any} */ r) => Boolean(need(r.merged_at, 'merged_at'));
/** @type {Record<string, (r: any) => unknown>} */
const FIELDS = {
  ...COMMON_FIELDS,
  state: (r) => (merged(r) ? 'MERGED' : need(r.state, 'state').toUpperCase()),
  headRefOid: (r) => need(r.head?.sha, 'head.sha'),
  headRefName: (r) => need(r.head?.ref, 'head.ref'),
  baseRefName: (r) => need(r.base?.ref, 'base.ref'),
  baseRefOid: (r) => need(r.base?.sha, 'base.sha'),
  // A deleted fork leaves no repository behind.
  isCrossRepository: (r) => need(r.head?.repo, 'head.repo')?.full_name !== need(r.base?.repo?.full_name, 'base.repo'),
  mergeCommit: (r) => (merged(r) ? { oid: need(r.merge_commit_sha, 'merge_commit_sha') } : null),
  url: as('html_url'),
  isDraft: as('draft'),
  createdAt: as('created_at'),
  updatedAt: as('updated_at'),
  closedAt: as('closed_at'),
  mergedAt: as('merged_at'),
};
const CHANGES = Object.freeze({ added: 'ADDED', removed: 'DELETED', modified: 'MODIFIED', renamed: 'RENAMED', copied: 'COPIED', changed: 'CHANGED' });
const STATES = Object.freeze({ open: 'open', closed: 'closed', merged: 'closed', all: 'all' });
// gh merges at once only in these; it refuses a blocked, behind or conflicting one, and REST would merge some of them.
const MERGEABLE = new Set(['clean', 'unstable', 'has_hooks']);

/** gh prints `--json`'s fields sorted by name. @param {string | undefined} json @param {Record<string, (r: any) => unknown>} map */
const sortedFields = (json, map) => fieldsOf(json?.split(',').sort().join(','), map);

/** @param {string} method @param {string} endpoint @param {Record<string, unknown>} body @returns {import('../twin-parts.mjs').OneRequest} */
const sent = (method, endpoint, body) => ({ args: ['api', '--method', method, endpoint, '--input', '-', '--jq', '.html_url'], input: JSON.stringify(body), answer: (text) => text });

/** gh's `files`: the first 100, as its query asks; undefined where REST names a change GraphQL has no word for. @param {Call} call @param {string} pull */
const filesOf = (call, pull) => () => {
  const rows = JSON.parse(call(['api', `${pull}/files?per_page=100`]));
  if (!rows.every((/** @type {any} */ f) => Object.hasOwn(CHANGES, f.status))) return undefined;
  return rows.map((/** @type {any} */ f) => ({ path: need(f.filename, 'filename'), additions: need(f.additions, 'additions'), deletions: need(f.deletions, 'deletions'), changeType: CHANGES[/** @type {keyof typeof CHANGES} */ (f.status)] }));
};

/** @param {string[]} argv @returns {Rest} */
function view([n, ...argv]) {
  const f = isNumber(n) ? flagsOf(argv, VIEW_FLAGS) : null;
  const base = f && repoPath(f.repo);
  if (!base || (f.jq !== undefined && !plainJq(f.jq))) return null;
  const pull = `${base}/pulls/${n}`;
  const one = sortedFields(f.json, FIELDS);
  if (one) return { args: ['api', pull], answer: (text) => printed(one(JSON.parse(text)), f.jq) };
  const readWith = (/** @type {Call} */ call) => sortedFields(f.json, { ...FIELDS, files: filesOf(call, pull) });
  if (!readWith(String)) return null;
  return {
    compound: (call) => {
      const out = /** @type {(r: any) => Record<string, unknown>} */ (readWith(call))(JSON.parse(call(['api', pull])));
      return Object.values(out).includes(undefined) ? null : printed(out, f.jq);
    },
  };
}

/**
 * gh finds a head branch by its name in any repository, a deleted fork's included; REST's own filter only by
 * `owner:branch`. So the rows are read whole and kept by their head's name: one no pull request has reads every page.
 * @param {string[]} argv @returns {Rest}
 */
function list(argv) {
  const f = flagsOf(argv, LIST_FLAGS);
  const base = f && repoPath(f.repo);
  const read = f && sortedFields(f.json, FIELDS);
  const print = f && rowsPrinter(f.jq);
  const state = f?.state ?? 'open';
  if (!base || !read || !print || !Object.hasOwn(STATES, state) || !isNumber(f.limit ?? '30') || [f.base, f.head].some((b) => b === '' || b?.includes(':'))) return null;
  const by = f.base === undefined ? '' : `&base=${encodeURIComponent(f.base)}`;
  const endpoint = `${base}/pulls?state=${STATES[/** @type {keyof typeof STATES} */ (state)]}&sort=created&direction=desc&per_page=100${by}`;
  const kept = (/** @type {any} */ r) => (state !== 'merged' || merged(r)) && (f.head === undefined || need(r.head?.ref, 'head.ref') === f.head);
  return {
    compound: (call) => {
      const rows = readPages(call, endpoint, (page) => page.filter(kept), Number(f.limit ?? 30));
      return rows && print(rows.map(read));
    },
  };
}

/** @param {string[]} argv @returns {Rest} */
function edit([n, ...argv]) {
  const f = isNumber(n) ? flagsOf(argv, EDIT_FLAGS) : null;
  const base = f && repoPath(f.repo);
  if (!base || f.title === '' || f.base === '' || !(f.title || f.base)) return null;
  return sent('PATCH', `${base}/pulls/${n}`, { title: f.title, base: f.base });
}

/** @param {string[]} argv @param {string} [input] @returns {Rest} */
function create(argv, input) {
  const f = flagsOf(argv, CREATE_FLAGS);
  const base = f && repoPath(f.repo);
  const body = f?.bodyFile === undefined ? f?.body : f.body === undefined && f.bodyFile === '-' ? input : undefined;
  if (!base || !f.title || body == null || !f.base || !f.head || f.head.includes(':')) return null;
  return sent('POST', `${base}/pulls`, { title: f.title, body, head: f.head, base: f.base, draft: f.draft });
}

/**
 * gh reads the pull request, then merges it with the head it must still have. A merged one it leaves as it is and
 * prints nothing; one it would refuse, or whose state GitHub has not worked out yet, is left to gh.
 * @param {string[]} argv @returns {Rest}
 */
function merge([n, ...argv]) {
  const f = isNumber(n) ? flagsOf(argv, MERGE_FLAGS) : null;
  const base = f && repoPath(f.repo);
  if (!base || !f.merge || (f.head !== undefined && !/^[0-9a-f]{40}$/.test(f.head))) return null;
  const pull = `${base}/pulls/${n}`;
  return {
    compound: (call) => {
      const r = JSON.parse(call(['api', pull]));
      if (merged(r)) return '';
      if (need(r.state, 'state') !== 'open' || need(r.draft, 'draft') || !MERGEABLE.has(need(r.mergeable_state, 'mergeable_state'))) return null;
      const done = JSON.parse(call(['api', '--method', 'PUT', `${pull}/merge`, '--input', '-'], JSON.stringify({ merge_method: 'merge', sha: f.head })));
      if (done?.merged !== true) throw new Error(`gh: GitHub did not say that PR #${n} merged`);
      return '';
    },
  };
}

const WORKFLOWS_QUERY = 'query($owner: String!, $name: String!, $expr: String!) { repository(owner: $owner, name: $name) { object(expression: $expr) { ... on Tree { entries { name path type object { ... on Blob { text } } } } } } }';
/** @param {string} sha @param {string} [owner] @param {string} [name] @param {string} [folder] */
export const workflowsRead = (sha, owner = '{owner}', name = '{repo}', folder = WORKFLOW_FOLDERS[0]) => ['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-f', `expr=${sha}:${folder}`, '-f', `query=${WORKFLOWS_QUERY}`];
const TEXT_MAX = 100_000;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** A tree's entries; undefined where GitHub cut the list. @param {Call} call @param {string} git @param {string} sha */
function entriesOf(call, git, sha) {
  const t = JSON.parse(call(['api', `${git}/trees/${sha}`]));
  return need(t.truncated, 'truncated') ? undefined : /** @type {any[]} */ (need(t.tree, 'tree'));
}

/**
 * A blob's text as GraphQL gives it: null for a binary one, which git knows by a NUL byte; undefined for one GitHub may
 * cut, or read in another encoding.
 * @param {Call} call @param {string} git @param {any} e @returns {string | null | undefined}
 */
function textOf(call, git, e) {
  if (!(need(e.size, 'size') <= TEXT_MAX)) return undefined;
  const b = JSON.parse(call(['api', `${git}/blobs/${need(e.sha, 'sha')}`]));
  if (need(b.encoding, 'encoding') !== 'base64') return undefined;
  const bytes = Buffer.from(need(b.content, 'content'), 'base64');
  if (bytes.includes(0)) return null;
  try {
    return UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * The query's `object` at `sha:folder`: null where no such path is, `{}` for a file, else the folder's
 * entries with each file's text; undefined for a form this does not answer as GraphQL would.
 * @param {Call} call @param {string} git the repository's git data @param {string} sha @param {string} folder
 */
function workflowsAt(call, git, sha, folder) {
  let entries = entriesOf(call, git, sha);
  const parts = folder.split('/');
  for (const [i, name] of parts.entries()) {
    const e = entries?.find((x) => x.path === name);
    if (!entries || e?.type === 'commit') return undefined;
    if (e?.type !== 'tree') return e?.type === 'blob' && i === parts.length - 1 ? {} : null;
    entries = entriesOf(call, git, e.sha);
  }
  if (!entries || entries.some((e) => !['blob', 'tree'].includes(e.type))) return undefined;
  const out = entries.map((e) => ({ name: e.path, path: `${folder}/${e.path}`, type: e.type, object: e.type === 'blob' ? { text: textOf(call, git, e) } : {} }));
  return out.some((e) => 'text' in e.object && e.object.text === undefined) ? undefined : { entries: out };
}

/** @param {string[]} argv @returns {Rest} */
function workflows(argv) {
  const [, sha, folder = ''] = /^expr=([0-9a-f]{40}):(.+)$/.exec(argv[7] ?? '') ?? [];
  const [owner, name] = [argv[3], argv[5]].map((field) => /^\w+=(.*)$/.exec(field ?? '')?.[1]);
  const base = repoPath(owner === '{owner}' && name === '{repo}' ? undefined : `${owner}/${name}`);
  const asked = sha && base ? workflowsRead(sha, owner, name, folder) : [];
  if (!base || argv.length !== asked.length || asked.some((a, i) => a !== argv[i])) return null;
  return {
    compound: (call) => {
      const object = workflowsAt(call, `${base}/git`, /** @type {string} */ (sha), folder);
      return object === undefined ? null : JSON.stringify({ data: { repository: { object } } });
    },
  };
}

/** @type {import('../twin-parts.mjs').Twin} */
export function pr([noun, verb, ...argv], input) {
  if (noun === 'api') return verb === 'graphql' ? workflows([noun, verb, ...argv]) : null;
  if (noun !== 'pr') return null;
  if (verb === 'view') return view(argv);
  if (verb === 'list') return list(argv);
  if (verb === 'create') return create(argv, input);
  if (verb === 'edit') return edit(argv);
  return verb === 'merge' ? merge(argv) : null;
}
