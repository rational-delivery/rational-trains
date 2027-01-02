// @ts-check
// The tracker's issues, comments, labels and milestones on GitHub (#2907): each operation is the `gh` call the system's own
// tools make, through the runner its caller hands in, so its retries and time limits stay the caller's.
import { attempt } from '../port.mjs';
import { partly, readBatch } from './batch.mjs';
import { answerOf } from './gh/pages.mjs';
import { standingOf } from './owners.mjs';
import { releaseAccount } from './releases.mjs';
import { searched } from './search.mjs';

/** @typedef {import('../port.mjs').IssueTracker} IssueTracker */
/** @typedef {import('../port.mjs').Issue} Issue */
/** @typedef {(args: string[], input?: string, opts?: object) => any} Gh */
/** `repo`: owner/name. @typedef {{ gh: Gh, repo: string }} Over */

/** The most rows today's callers ask for, and all that GitHub's search gives. */
const ALL = 1000;

/** What GraphQL selects for a field that is more than its name. @type {Record<string, string>} */
const SELECTED = Object.freeze({ labels: 'labels(first: 100) { nodes { name } }', milestone: 'milestone { title }', author: 'author { __typename login }' });
/** An App's login as its comments have it, `ada[bot]`, which no person's is: gh's `--json` writes it `app/ada`, GraphQL `ada` of type Bot. @param {any} author @returns {string | null} */
export function loginOf(author) {
  const login = author?.login?.replace(/^app\//, '');
  if (!login) return null;
  return author.__typename === 'Bot' || login !== author.login ? `${login}[bot]` : login;
}
/** The form GitHub's search knows an App by. @param {string} login */
const searchedAs = (login) => login.replace(/^(.+)\[bot\]$/, 'app/$1');
/** A field's value in the port's shape, out of gh's `--json` or GraphQL's node. @param {string} key @param {any} v */
function plain(key, v) {
  if (key === 'labels') return (v.nodes ?? v).map((/** @type {{ name: string }} */ l) => l.name);
  if (key === 'milestone') return v?.title ?? null;
  if (key === 'author') return loginOf(v);
  return v;
}

/** The journal's `done_revision` is this value (#2905). @param {string} field */
const keyOf = (field) => (field === 'bodyRevision' ? 'updatedAt' : field);
/** @param {readonly string[]} fields */
const keysOf = (fields) => [...new Set(fields.map(keyOf))];
/** @param {readonly string[]} fields */
export const selectionsOf = (fields) => keysOf(fields).map((k) => SELECTED[k] ?? k);

/**
 * The fields asked for, off a row of gh's `--json` or a node of GraphQL; one the answer lacks throws.
 * @template {keyof Issue} F @param {any} row @param {readonly F[]} fields @returns {Pick<Issue, F>}
 */
export function issueOf(row, fields) {
  const read = (/** @type {string} */ field) => {
    const key = keyOf(field);
    if (row?.[key] === undefined) throw new Error(`GitHub's answer has no ${key}`);
    return plain(key, row[key]);
  };
  return /** @type {any} */ (Object.fromEntries(fields.map((f) => [f, read(f)])));
}

/** @param {any} error */
const saidBy = (error) => String(error?.stderr ?? error?.message ?? error);
/** GitHub has no such issue or Discussion; a repository it does not show over GraphQL is another failure. @param {unknown} error */
export const isAbsent = (error) => /Could not resolve to an? (?:issue|discussion)\b|\bHTTP (?:404|410)\b/i.test(saidBy(error));

/** @param {string} text @param {string} what @returns {any[]} */
function rowsOf(text, what) {
  const rows = answerOf(text, what);
  if (!Array.isArray(rows)) throw new Error(`GitHub answered ${what} with no list`);
  return rows;
}

/** @param {any[]} rows @param {string} what */
function whole(rows, what) {
  if (rows.length >= ALL) throw new Error(`${what} are ${ALL} or more, and a list cut short is no answer`);
  return rows;
}

/** GitHub reads a phrase without its punctuation, so what it finds is checked again. @param {import('../port.mjs').IssueFilter} filter */
function wordsOf({ title, text }) {
  const phrases = [title, text].flatMap((w) => (w ? [`"${w.replace(/["\\]/g, ' ')}"`] : []));
  return phrases.length ? `${phrases.join(' ')} in:${text ? 'title,body' : 'title'}` : null;
}

/** Upper and lower case are one, as GitHub's search has them. @param {string} title @param {string} words */
const titleHolds = (title, words) => title.toLowerCase().includes(words.toLowerCase());

/** @param {any} row @param {import('../port.mjs').IssueFilter} filter */
const holds = (row, { title = '', text = '' }) => titleHolds(row.title, title) && (!text || `${row.title}\n${row.body}`.includes(text));

/** The most rows of one page of a search. */
const PAGE = 100;

/**
 * One state's issues by title alone, with GitHub's count, so a list cut short is told (#2311); a few of them are those updated
 * last.
 * @param {Over} o @param {{ state: 'open' | 'closed', title: string, limit?: number }} filter @param {readonly (keyof Issue)[]} fields @returns {any[]}
 */
function titled({ gh, repo }, { state, title, limit }, fields) {
  const all = /** @type {(keyof Issue)[]} */ (['number', 'title', ...fields]);
  const find = (/** @type {number | undefined} */ first) => searched({ gh, keys: keysOf(all), selection: selectionsOf(all).join(' ') }, { repo, state, title, first });
  const same = (/** @type {string} */ a, /** @type {string} */ b) => a.toLowerCase() === b.toLowerCase();
  const ours = (/** @type {any[]} */ rows) => rows.filter((r) => titleHolds(r.title, title) && same(r.repository?.nameWithOwner ?? repo, repo));
  const cut = limit !== undefined && limit <= PAGE ? limit : undefined;
  const found = find(cut);
  // A full page with a row that is none of them may have left one out.
  const short = cut !== undefined && found.length >= cut && ours(found).length < found.length;
  return ours(short ? find(undefined) : found).sort((a, b) => b.number - a.number).slice(0, limit);
}

/** @template {keyof Issue} F @param {Over} o @param {import('../port.mjs').IssueFilter} filter @param {readonly F[]} fields */
function listed({ gh, repo }, filter, fields) {
  const { state, labels = [], author, title, text, limit } = filter;
  if (title && state !== 'all' && !text && !author && !labels.length) return titled({ gh, repo }, { state, title, limit }, fields);
  const words = wordsOf(filter);
  const keys = keysOf([...fields, ...(words ? ['number', 'title'] : []), ...(text ? ['body'] : [])]);
  const by = [...labels.flatMap((l) => ['--label', l]), ...(author ? ['--author', searchedAs(author)] : []), ...(words ? ['--search', words] : [])];
  const ask = (/** @type {number} */ most) => rowsOf(gh(['issue', 'list', '--repo', repo, '--state', state, ...by, '--limit', String(most), '--json', keys.join(',')]), 'the issues');
  const rows = ask(limit ?? ALL);
  if (!words) return limit === undefined ? whole(rows, 'the issues') : rows;
  // A search gives its best match first, so one its limit cut is asked again whole and cut here, the newest first.
  const found = limit !== undefined && limit < ALL && rows.length >= limit ? ask(ALL) : rows;
  return whole(found, 'the issues found').filter((r) => holds(r, filter)).sort((a, b) => b.number - a.number).slice(0, limit);
}

/** @template {keyof Issue} F @param {Over} o @param {readonly number[]} numbers @param {readonly F[]} fields */
function batched({ gh, repo }, numbers, fields) {
  if (!numbers.length) return [];
  const [owner, name] = repo.split('/');
  const selection = [...new Set(numbers.map(Number))].map((n) => `i${n}: issue(number: ${n}) { ${selectionsOf(fields).join(' ')} }`).join(' ');
  const { data, errors = [] } = partly(() => readBatch(selection, { gh, repo: { owner, name } }));
  return numbers.map((n) =>
    attempt('issuesOf', () => {
      const alias = `i${Number(n)}`;
      const wrong = errors.filter((/** @type {any} */ e) => e.path?.[1] === alias);
      if (!wrong.length) return issueOf(data.repository[alias], fields);
      if (wrong.every((/** @type {any} */ e) => e.type === 'NOT_FOUND' && e.path.length === 2)) return null;
      throw new Error(`#${n} could not be read: ${wrong[0].message ?? wrong[0].type}`);
    }),
  );
}

/** @param {Over} o @returns {Pick<IssueTracker, 'issue' | 'issues' | 'issuesOf' | 'labels' | 'milestones' | 'account'>} */
const reads = ({ gh, repo }) => ({
  issue: (n, fields) =>
    attempt('issue', () => {
      let row;
      try {
        // Its address always, since gh answers a pull request's number too.
        row = answerOf(gh(['issue', 'view', String(n), '--repo', repo, '--json', keysOf([...fields, 'url']).join(',')]), `#${n}`);
      } catch (error) {
        if (isAbsent(error)) return null;
        throw error;
      }
      return /\/pull\/\d+$/.test(row?.url) ? null : issueOf(row, fields);
    }),
  issues: (filter, fields) => attempt('issues', () => listed({ gh, repo }, filter, fields).map((r) => issueOf(r, fields))),
  issuesOf: (numbers, fields) => attempt('issuesOf', () => batched({ gh, repo }, numbers, fields)),
  labels: () =>
    attempt('labels', () =>
      whole(rowsOf(gh(['label', 'list', '--repo', repo, '--json', 'name,color,description', '--limit', String(ALL)]), 'the labels'), 'the labels').map(({ name, color, description }) => ({ name, color, description: description ?? '' })),
    ),
  milestones: () =>
    attempt('milestones', () =>
      linesOf(gh(['api', '--paginate', `repos/${repo}/milestones?state=open&sort=due_on&direction=asc&per_page=100`, '--jq', '.[] | {title, dueOn: .due_on}'])).map(({ title, dueOn }) => ({ title, dueOn: dueOn ?? null })),
    ),
  account: () => attempt('account', () => releaseAccount(gh)),
});

/** One JSON value a line, as gh prints a `--jq` that runs over a list. @param {string} text @returns {any[]} */
const linesOf = (text) => String(text).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

/** Hiding a comment moves its `updated_at`, as an edit does. @param {any} c */
const editedOf = (c) => (c.updated === c.created ? false : c.minimized ? null : true);

const COMMENT_JQ = '.[] | {id, url: .html_url, created: .created_at, body, login: .user.login, association: .author_association, updated: .updated_at, minimized}';

/** @param {Over} o @returns {Pick<IssueTracker, 'comments' | 'comment' | 'editComment' | 'deleteComment'>} */
const comments = ({ gh, repo }) => ({
  comments: (n) =>
    attempt('comments', () =>
      linesOf(gh(['api', '--paginate', `repos/${repo}/issues/${Number(n)}/comments?per_page=100`, '--jq', COMMENT_JQ])).map((c) => ({
        ...{ id: String(c.id), author: c.login ?? null, standing: standingOf(c.association), body: c.body ?? '' },
        ...{ url: c.url, createdAt: c.created, edited: editedOf(c) },
      })),
    ),
  comment: (n, body) =>
    attempt('comment', () => {
      const url = String(gh(['issue', 'comment', String(n), '--repo', repo, '--body-file', '-'], body)).trim();
      const id = /#issuecomment-(\d+)$/.exec(url)?.[1];
      if (!id) throw new Error(`could not read the new comment's id from "${url}"`);
      return { id, url };
    }),
  editComment: (id, body) =>
    attempt('editComment', () => {
      gh(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${id}`, '--input', '-'], JSON.stringify({ body }));
      return null;
    }),
  deleteComment: (id) =>
    attempt('deleteComment', () => {
      gh(['api', '-X', 'DELETE', `repos/${repo}/issues/comments/${id}`]);
      return null;
    }),
});

/** @param {import('../port.mjs').IssueChange} change */
const changeArgs = ({ title, body, addLabels = [], removeLabels = [], milestone }) => [
  ...(title === undefined ? [] : ['--title', title]),
  ...(removeLabels.length ? ['--remove-label', removeLabels.join(',')] : []),
  ...addLabels.flatMap((l) => ['--add-label', l]),
  ...(milestone === undefined ? [] : ['--milestone', milestone]),
  ...(body === undefined ? [] : ['--body-file', '-']),
];

/** @param {Over} o @returns {Pick<IssueTracker, 'editIssue' | 'closeIssue' | 'pinIssue' | 'createLabel'>} */
const writes = ({ gh, repo }) => ({
  editIssue: (n, change) =>
    attempt('editIssue', () => {
      gh(['issue', 'edit', String(n), '--repo', repo, ...changeArgs(change)], change.body);
      return null;
    }),
  closeIssue: (n, reason, comment) =>
    attempt('closeIssue', () => {
      gh(['issue', 'close', String(n), '--repo', repo, '--reason', reason, ...(comment === undefined ? [] : ['--comment', comment])]);
      return null;
    }),
  pinIssue: (n) =>
    attempt('pinIssue', () => {
      gh(['issue', 'pin', String(n), '--repo', repo]);
      return null;
    }),
  createLabel: ({ name, color, description }) =>
    attempt('createLabel', () => {
      gh(['label', 'create', name, '--repo', repo, '--color', color, '--description', description]);
      return null;
    }),
});

/** @param {Over} o */
export const githubIssues = (o) => ({ ...reads(o), ...comments(o), ...writes(o) });
