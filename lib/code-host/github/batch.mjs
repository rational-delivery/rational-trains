// @ts-check
// Many issues and pull requests in one read (#2294): GraphQL asks them by alias in one query; its REST twin, routed by the
// transport (gh/run.mjs), reads each number alone, one request at a time, and answers GraphQL's JSON. REST lists
// filter by state and label, never by number, so none fits a list of numbers.
import { config } from '../../config.mjs';
import { ghText, limited } from './gh/run.mjs';
import { answerOf } from './gh/pages.mjs';
import { need } from './gh/twin-parts.mjs';
import { FIELDS } from './gh/twins/issue-view.mjs';

/** @typedef {(args: string[]) => string} Call */
/** @typedef {(r: any, more: (list: string) => any[]) => unknown} Field */

const STATES = Object.freeze({ open: 'OPEN', closed: 'CLOSED' });
const CHANGES = Object.freeze({ added: 'ADDED', removed: 'DELETED', renamed: 'RENAMED', modified: 'MODIFIED', copied: 'COPIED', changed: 'CHANGED' });

/** @param {Record<string, string>} words @param {unknown} said @param {string} what */
function wordOf(words, said, what) {
  const key = String(need(said, what));
  const word = Object.hasOwn(words, key) ? words[key] : null;
  if (!word) throw new Error(`gh: the REST fallback's ${what} ${said} has no GraphQL word`);
  return word;
}

/** @param {any} r @param {number} first */
const labelsOf = (r, first) => ({ nodes: need(r.labels, 'labels').slice(0, first).map((/** @type {any} */ l) => ({ name: need(l.name, 'label') })) });

const { url, createdAt, closedAt } = FIELDS;
/** An issue's selections off REST's `issues/<n>`, by GraphQL's text of each. @type {Record<string, Field>} */
const ISSUE = {
  number: (r) => need(r.number, 'number'),
  title: (r) => need(r.title, 'title'),
  state: (r) => wordOf(STATES, r.state, 'state'),
  body: (r) => need(r.body, 'body') ?? '',
  updatedAt: (r) => need(r.updated_at, 'updated_at'),
  ...{ url, createdAt, closedAt },
  'milestone { title }': (r) => (need(r.milestone, 'milestone') ? { title: need(r.milestone.title, 'milestone') } : null),
  'labels(first: 30) { nodes { name } }': (r) => labelsOf(r, 30),
  'labels(first: 100) { nodes { name } }': (r) => labelsOf(r, 100),
};

/** A pull request's selections off REST's `pulls/<n>`, its files' and commits' first page read only when asked. @type {Record<string, Field>} */
const PULL = {
  number: (p) => need(p.number, 'number'),
  state: (p) => (need(p.merged_at, 'merged_at') ? 'MERGED' : wordOf(STATES, p.state, 'state')),
  createdAt: (p) => need(p.created_at, 'created_at'),
  mergedAt: (p) => need(p.merged_at, 'merged_at'),
  title: (p) => need(p.title, 'title'),
  body: (p) => need(p.body, 'body') ?? '',
  url: (p) => need(p.html_url, 'html_url'),
  isDraft: (p) => need(p.draft, 'draft'),
  updatedAt: (p) => need(p.updated_at, 'updated_at'),
  closedAt: (p) => need(p.closed_at, 'closed_at'),
  headRefName: (p) => need(p.head?.ref, 'head.ref'),
  headRefOid: (p) => need(p.head?.sha, 'head.sha'),
  baseRefOid: (p) => need(p.base?.sha, 'base.sha'),
  'mergeCommit { oid }': (p) => (need(p.merged_at, 'merged_at') ? { oid: need(p.merge_commit_sha, 'merge_commit_sha') } : null),
  merged: (p) => need(p.merged, 'merged'),
  baseRefName: (p) => need(p.base?.ref, 'base'),
  'files(first: 100) { totalCount nodes { path additions deletions } }': (p, more) => ({ totalCount: need(p.changed_files, 'changed_files'), nodes: more('files').map((f) => ({ path: need(f.filename, 'filename'), additions: need(f.additions, 'additions'), deletions: need(f.deletions, 'deletions') })) }),
  'files(first: 100) { totalCount nodes { path changeType } }': (p, more) => ({ totalCount: need(p.changed_files, 'changed_files'), nodes: more('files').map((f) => ({ path: need(f.filename, 'filename'), changeType: wordOf(CHANGES, f.status, 'file status') })) }),
  'commits(first: 100) { totalCount nodes { commit { oid } } }': (p, more) => ({ totalCount: need(p.commits, 'commits'), nodes: more('commits').map((c) => ({ commit: { oid: need(c.sha, 'sha') } })) }),
};

/** A selection's top-level pieces, each a word with the arguments and braces after it; null where its braces do not close. @param {string} text */
function pieces(text) {
  /** @type {string[]} */
  const out = [];
  let depth = 0;
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    if (depth > 0 || /^[({]/.test(word)) {
      if (!out.length) return null;
      out[out.length - 1] += ` ${word}`;
    } else out.push(word);
    depth += (word.match(/[({]/g) ?? []).length - (word.match(/[)}]/g) ?? []).length;
  }
  return depth === 0 ? out : null;
}

/** The node `text` selects off REST's answer; null where a selection has no REST form. @param {Record<string, Field>} table @param {string} text */
function picker(table, text) {
  const fields = pieces(text);
  if (!fields?.every((f) => Object.hasOwn(table, f))) return null;
  return (/** @type {any} */ r, /** @type {(list: string) => any[]} */ more) => Object.fromEntries(fields.map((f) => [f.replace(/[({ ].*$/s, ''), table[f](r, more)]));
}

/** `... on Issue { … } ... on PullRequest { … }` as each type's selection, '' for one not asked. @param {string} text */
function fragments(text) {
  const p = pieces(text);
  /** @type {Record<string, string>} */
  const on = { Issue: '', PullRequest: '' };
  for (let i = 0; p && i < p.length; i += 3) {
    const m = /^(Issue|PullRequest) \{ (.*) \}$/s.exec(p[i + 2] ?? '');
    if (p[i] !== '...' || p[i + 1] !== 'on' || !m) return null;
    on[m[1]] = m[2];
  }
  return p && on;
}

/**
 * One alias's REST read, or null where a selection has no REST form. Undefined from the read: GraphQL would answer
 * otherwise (an issue's number that is a pull request's).
 * @param {string} kind @param {number} n @param {string} inner @param {string} base @returns {((call: Call) => unknown) | null}
 */
function readerOf(kind, n, inner, base) {
  const one = (/** @type {Call} */ call, /** @type {string} */ path) => {
    const r = answerOf(call(['api', `${base}/${path}`]), path);
    if (!r || typeof r !== 'object') throw new Error(`GitHub answered ${path} with nothing`);
    return r;
  };
  const pull = (/** @type {NonNullable<ReturnType<typeof picker>>} */ pick, /** @type {Call} */ call) =>
    pick(one(call, `pulls/${n}`), (list) => {
      const rows = one(call, `pulls/${n}/${list}?per_page=100`);
      if (!Array.isArray(rows)) throw new Error(`GitHub answered #${n}'s ${list} with no list`);
      return rows;
    });
  if (kind === 'pullRequest') {
    const pick = picker(PULL, inner);
    return pick && ((call) => pull(pick, call));
  }
  const on = kind === 'issue' ? { Issue: inner, PullRequest: null } : fragments(inner);
  const mine = on && picker(ISSUE, on.Issue);
  const theirs = on?.PullRequest == null ? null : picker(PULL, on.PullRequest);
  if (!mine || (on?.PullRequest != null && !theirs)) return null;
  return (call) => {
    const r = one(call, `issues/${n}`);
    if (!r.pull_request) return mine(r, () => []);
    if (!theirs) return undefined;
    return on?.PullRequest ? pull(theirs, call) : {};
  };
}

/** The REST twin of the aliases in `selection`; null where one has no REST form. @param {string} selection @param {{ owner: string, name: string }} repo */
function batchTwin(selection, repo) {
  const p = pieces(selection);
  /** @type {[string, (call: Call) => unknown][]} */
  const reads = [];
  for (let i = 0; p && i < p.length; i += 2) {
    const m = /^(issue|pullRequest|issueOrPullRequest)\(number: ([1-9][0-9]{0,9})\) \{ (.*) \}$/s.exec(p[i + 1] ?? '');
    const read = m && /^\w+:$/.test(p[i]) ? readerOf(m[1], Number(m[2]), m[3], `repos/${repo.owner}/${repo.name}`) : null;
    if (!read) return null;
    reads.push([p[i].slice(0, -1), read]);
  }
  return p?.length ? { compound: (/** @type {Call} */ call) => readEach(reads, call) } : null;
}

const notFound = (/** @type {any} */ error) => /\bHTTP 404\b/.test(String(error?.stderr ?? ''));
/** This number's own failure: an answer that cannot be used, or GitHub's refusal of it; a limit, a sign-in or a lost network is every number's. @param {any} error */
const ofOne = (error) => (error?.stderr === undefined && error?.code === undefined) || (/\bHTTP (?!401)\d{3}\b/.test(String(error?.stderr ?? '')) && !limited(error));

/** @typedef {{ alias: string, type: string, message: string, cause?: unknown }} Lost */

/**
 * One alias's node, or why it has none; a failure every number would meet is thrown as it came.
 * @param {string} alias @param {(call: Call) => unknown} read @param {Call} call @returns {{ node: unknown } | Lost}
 */
function readOne(alias, read, call) {
  try {
    const node = read(call);
    return node === undefined ? { alias, type: 'NOT_FOUND', message: 'a pull request, not an issue' } : { node };
  } catch (error) {
    if (!ofOne(error)) throw error;
    const cause = /** @type {any} */ (error);
    return notFound(error) ? { alias, type: 'NOT_FOUND', message: 'Not Found (HTTP 404)', cause } : { alias, type: 'UNREAD', message: String(cause.stderr ?? cause.message).trim().split('\n')[0], cause };
  }
}

/**
 * Each alias read in turn, its calls counted. One that cannot be read (#2913), or that GitHub does not have, is null among
 * the others and fails the read as GraphQL's does, the answer on the error's stdout. With none read, the first failure is
 * thrown as it came; a pull request's number asked as an issue alone is left to GraphQL.
 * @param {[string, (call: Call) => unknown][]} reads @param {Call} call
 */
function readEach(reads, call) {
  let calls = 0;
  const counted = (/** @type {string[]} */ argv) => ((calls += 1), call(argv));
  const found = reads.map(([alias, read]) => readOne(alias, read, counted));
  const lost = found.filter((f) => 'alias' in f);
  if (lost.length === reads.length) {
    if (lost.some((l) => !l.cause)) return null;
    const first = lost.find((l) => l.type !== 'NOT_FOUND');
    if (first) throw first.cause;
  }
  process.stderr.write(`== gh: ${reads.length} issues and pull requests read over REST in ${calls} calls, one at a time\n`);
  const repository = Object.fromEntries(reads.map(([alias], i) => [alias, 'node' in found[i] ? found[i].node : null]));
  if (!lost.length) return JSON.stringify({ data: { repository } });
  const errors = lost.map(({ alias, type, message }) => ({ type, message, path: ['repository', alias] }));
  const said = `REST: ${[['Not Found (HTTP 404)', 'NOT_FOUND'], ['not read', 'UNREAD']].map(([words, type]) => [words, lost.filter((l) => l.type === type).map((l) => l.alias)]).filter(([, names]) => names.length).map(([words, names]) => `${words}: ${/** @type {string[]} */ (names).join(', ')}`).join('; ')}`;
  throw Object.assign(new Error(`gh: ${said}`), { stdout: JSON.stringify({ data: { repository }, errors }), stderr: said });
}

/**
 * GraphQL's answer to `selection`, aliased issues and pull requests of `repo`, the deployment's unless named; the transport picks the form.
 * A selection REST lacks (an issue's revisions, a board's values) is read by GraphQL alone. Throws as gh does.
 * @param {string} selection @param {{ gh?: (args: string[], input?: string, opts?: object) => any, repo?: { owner: string, name: string } }} [o] @returns {any}
 */
export function readBatch(selection, { gh = ghText, repo = { owner: config().repoOwner, name: config().repoName } } = {}) {
  const twin = batchTwin(selection, repo);
  return JSON.parse(gh(['api', 'graphql', '-f', `query=query { repository(owner: "${repo.owner}", name: "${repo.name}") { ${selection} } }`], undefined, { twinOf: () => twin }));
}

/** What GitHub answered beside its errors, which fail gh all the same; an answer with none of it throws. @param {() => any} read @returns {any} */
export function partly(read) {
  try {
    return read();
  } catch (error) {
    /** @type {any} */
    let answer = null;
    try {
      answer = JSON.parse(String(/** @type {any} */ (error)?.stdout ?? ''));
    } catch {
      // Not an answer at all: the failure itself is thrown below.
    }
    if (!answer?.data?.repository) throw error;
    return answer;
  }
}

export const FILES_PER_READ = 100;
const COMMITS_PER_READ = 100;

/** @param {readonly number[]} prs */
export function prFields(prs) {
  return [...new Set(prs.filter((n) => Number.isInteger(n) && n > 0))]
    .map((n) => `pr${n}: pullRequest(number: ${n}) { number state createdAt mergedAt files(first: ${FILES_PER_READ}) { totalCount nodes { path additions deletions } } commits(first: ${COMMITS_PER_READ}) { totalCount nodes { commit { oid } } } }`)
    .join(' ');
}

/** Each pull request's state with the first page of its files and commits, in one read; one that cannot be read is left out. @param {readonly number[]} prs @param {Parameters<typeof readBatch>[1]} [o] @returns {Map<number, any>} */
export function diffsOf(prs, o) {
  const { repository } = partly(() => readBatch(prFields(prs), o)).data;
  return new Map(prs.map((n) => /** @type {[number, any]} */ ([n, repository[`pr${n}`]])).filter(([, node]) => node));
}
