// `gh issue list|create|edit|close` over REST, with the flags the system passes; what each does is read off gh 2.100's source.
import { fieldsOf, flagsOf, isNumber, need, readPages, repoPath, rowsPrinter } from '../twin-parts.mjs';
import { FIELDS } from './issue-view.mjs';

/** @typedef {(args: string[], input?: string) => string} Call */
/** @typedef {import('../twin-parts.mjs').Compound | null} Rest */

const REPO = { '--repo': { name: 'repo' }, '-R': { name: 'repo' } };
const TEXT = { '--title': { name: 'title' }, '-t': { name: 'title' }, '--body': { name: 'body' }, '-b': { name: 'body' }, '--body-file': { name: 'bodyFile' }, '-F': { name: 'bodyFile' }, '--milestone': { name: 'milestone' }, '-m': { name: 'milestone' } };
const LABEL = { '--label': { name: 'labels', many: true }, '-l': { name: 'labels', many: true } };
const LIST_FLAGS = {
  ...REPO,
  ...LABEL,
  ...{ '--state': { name: 'state' }, '-s': { name: 'state' }, '--limit': { name: 'limit' }, '-L': { name: 'limit' }, '--search': { name: 'search' }, '-S': { name: 'search' } },
  ...{ '--author': { name: 'author' }, '-A': { name: 'author' }, '--json': { name: 'json' }, '--jq': { name: 'jq' }, '-q': { name: 'jq' } },
};
const CREATE_FLAGS = { ...REPO, ...TEXT, ...LABEL };
const EDIT_FLAGS = { ...REPO, ...TEXT, '--add-label': { name: 'add', many: true }, '--remove-label': { name: 'remove', many: true } };
const CLOSE_FLAGS = { ...REPO, '--comment': { name: 'comment' }, '-c': { name: 'comment' }, '--reason': { name: 'reason' }, '-r': { name: 'reason' } };

const REASONS = Object.freeze({ completed: 'completed', 'not planned': 'not_planned' });
/** Search words gh refuses, or that change the state or the order it asks for. */
const OWN_QUALIFIER = /\b(?:is|type|state|sort|closed|merged):/i;
const SEARCH_MAX = 1000;

/** @param {Call} call @param {string} method @param {string} endpoint @param {Record<string, unknown>} body */
const send = (call, method, endpoint, body) => JSON.parse(call(['api', '--method', method, endpoint, '--input', '-'], JSON.stringify(body)));

/** The labels of a flag given once or more, `a,b` as two; null for a value gh's CSV reading may take otherwise. @param {string[]} [given] */
function namesOf(given = []) {
  const names = given.flatMap((v) => v.split(','));
  return names.every((n) => n !== '' && n === n.trim() && !/["\r\n]/.test(n)) ? names : null;
}

/** The body asked for: undefined for none, null for one only gh can read. @param {Record<string, any>} f @param {string} [input] */
function bodyOf({ body, bodyFile }, input) {
  if (bodyFile === undefined) return body;
  return body === undefined && bodyFile === '-' ? (input ?? null) : null;
}

/**
 * The repository's own row for each name, compared as gh does; null where one is missing or there twice: REST would make
 * a label it does not know, where gh refuses.
 * @param {Call} call @param {string} endpoint @param {string[]} names @param {'name' | 'title'} key
 */
function resolved(call, endpoint, names, key) {
  if (!names.length) return [];
  const rows = readPages(call, endpoint, (page) => page) ?? [];
  const hits = names.map((n) => rows.filter((r) => need(r[key], key).toLowerCase() === n.toLowerCase()));
  return hits.every((h) => h.length === 1) ? hits.map(([r]) => r) : null;
}

/** @param {Call} call @param {string} base @param {string[]} names @param {string | undefined} title */
function metadata(call, base, names, title) {
  const labels = resolved(call, `${base}/labels?per_page=100`, names, 'name');
  const milestones = labels && resolved(call, `${base}/milestones?state=open&per_page=100`, title === undefined ? [] : [title], 'title');
  return milestones && { labels: labels.map((l) => l.name), milestone: milestones[0]?.number };
}

/** The issue's URL; GitHub drops the labels and the milestone of a caller who may not set them, and says nothing. @param {any} r @param {string[]} labels @param {number | undefined} milestone */
function urlOf(r, labels, milestone) {
  const on = need(r.labels, 'labels').map((/** @type {any} */ l) => l.name);
  if (labels.some((l) => !on.includes(l)) || (milestone !== undefined && r.milestone?.number !== milestone)) throw new Error(`gh: GitHub did not set the labels or the milestone asked for on ${r.html_url}`);
  return need(r.html_url, 'html_url');
}

/** @param {string} base @param {Record<string, any>} f @param {string[]} labels @returns {string | null} */
function listEndpoint(base, { state = 'open', search, author }, labels) {
  if (!['open', 'closed', 'all'].includes(state)) return null;
  if (search === undefined) {
    const filter = labels.length ? `&labels=${encodeURIComponent(labels.join(','))}` : '';
    return author === undefined ? `${base}/issues?state=${state}&per_page=100${filter}` : null;
  }
  if (labels.length || !search.trim() || OWN_QUALIFIER.test(search) || !/^(?:@me|(?:app\/)?[A-Za-z0-9-]+)$/.test(author ?? '@me')) return null;
  const by = author === undefined ? '' : ` author:${author}`;
  const q = `( ${search} )${by}${state === 'all' ? '' : ` state:${state}`} type:issue repo:`;
  // gh asks the advanced search; REST's default one reads the brackets loosely and finds issues gh does not.
  return `search/issues?q=${encodeURIComponent(q)}${base.slice('repos/'.length)}&advanced_search=true&per_page=100`;
}

/** @param {string[]} argv @returns {Rest} */
function list(argv) {
  const f = flagsOf(argv, LIST_FLAGS);
  const base = f && repoPath(f.repo);
  const labels = f && namesOf(f.labels);
  const endpoint = base && labels && listEndpoint(base, f, labels);
  const read = f && fieldsOf(f.json, FIELDS);
  const print = f && rowsPrinter(f.jq);
  if (!endpoint || !read || !print || !isNumber(f.limit ?? '30')) return null;
  const limit = Number(f.limit ?? 30);
  const searched = f.search !== undefined;
  if (searched && limit > SEARCH_MAX) return null;
  const pick = searched ? (/** @type {any} */ page) => (need(page.incomplete_results, 'incomplete_results') ? null : need(page.items, 'items')) : (/** @type {any[]} */ page) => page.filter((r) => !r.pull_request);
  return {
    compound: (call) => {
      const rows = readPages(call, endpoint, pick, limit);
      return rows && print(rows.map(read));
    },
  };
}

/** @param {string[]} argv @param {string} [input] @returns {Rest} */
function create(argv, input) {
  const f = flagsOf(argv, CREATE_FLAGS);
  const base = f && repoPath(f.repo);
  const names = f && namesOf(f.labels);
  const body = f && bodyOf(f, input);
  if (!base || !names || !f.title || body == null || f.milestone === '') return null;
  return {
    compound: (call) => {
      const set = metadata(call, base, names, f.milestone);
      return set && urlOf(send(call, 'POST', `${base}/issues`, { title: f.title, body, ...set }), set.labels, set.milestone);
    },
  };
}

/** Adds and removes label by label, as gh does: a label another session sets meanwhile stays. @param {Call} call @param {string} issue @param {string[]} add @param {string[]} remove */
function relabel(call, issue, add, remove) {
  const r = JSON.parse(call(['api', issue]));
  const on = need(r.labels, 'labels').map((/** @type {any} */ l) => l.name);
  if (add.length) send(call, 'POST', `${issue}/labels`, { labels: add });
  // REST answers 404 for a label the issue does not carry; gh takes it as done.
  for (const name of remove.filter((l) => on.includes(l))) call(['api', '--method', 'DELETE', `${issue}/labels/${encodeURIComponent(name)}`]);
  return need(r.html_url, 'html_url');
}

/** @param {string[]} argv @param {string} [input] @returns {Rest} */
function edit([n, ...argv], input) {
  const f = isNumber(n) ? flagsOf(argv, EDIT_FLAGS) : null;
  const base = f && repoPath(f.repo);
  const add = f && namesOf(f.add);
  const remove = f && namesOf(f.remove);
  const body = f && bodyOf(f, input);
  if (!base || !add || !remove || body === null || f.title === '' || f.milestone === '') return null;
  const issue = `${base}/issues/${n}`;
  const relabels = add.length + remove.length > 0;
  const patches = [f.title, body, f.milestone].some((v) => v !== undefined);
  if (!relabels && !patches) return null;
  return {
    compound: (call) => {
      const set = metadata(call, base, [...add, ...remove], f.milestone);
      if (!set) return null;
      const url = relabels ? relabel(call, issue, set.labels.slice(0, add.length), set.labels.slice(add.length)) : null;
      return patches ? urlOf(send(call, 'PATCH', issue, { title: f.title, body, milestone: set.milestone }), [], set.milestone) : url;
    },
  };
}

const GH_LIFE_MS = 600_000;
/** gh comments, then closes: one refused between the two has left its comment, never said twice (#2289). @param {Call} call @param {string} issue @param {string} body */
const commented = (call, issue, body) => JSON.parse(call(['api', `${issue}/comments?since=${new Date(Date.now() - GH_LIFE_MS).toISOString()}&per_page=100`])).some((/** @type {any} */ c) => c.body === body);

/** @param {string[]} argv @returns {Rest} */
function close([n, ...argv]) {
  const f = isNumber(n) ? flagsOf(argv, CLOSE_FLAGS) : null;
  const base = f && repoPath(f.repo);
  if (!base || (f.reason !== undefined && !Object.hasOwn(REASONS, f.reason))) return null;
  const issue = `${base}/issues/${n}`;
  return {
    compound: (call) => {
      const r = JSON.parse(call(['api', issue]));
      if (r.pull_request) return null;
      // gh says nothing on stdout, and neither comments on nor closes an issue that is closed already.
      if (need(r.state, 'state') === 'closed') return '';
      if (f.comment && !commented(call, issue, f.comment)) send(call, 'POST', `${issue}/comments`, { body: f.comment });
      send(call, 'PATCH', issue, { state: 'closed', state_reason: REASONS[/** @type {keyof typeof REASONS} */ (f.reason)] });
      return '';
    },
  };
}

/** @type {import('../twin-parts.mjs').Twin} */
export function issueCommands([noun, verb, ...argv], input) {
  if (noun !== 'issue') return null;
  if (verb === 'list') return list(argv);
  if (verb === 'create') return create(argv, input);
  if (verb === 'edit') return edit(argv, input);
  return verb === 'close' ? close(argv) : null;
}
