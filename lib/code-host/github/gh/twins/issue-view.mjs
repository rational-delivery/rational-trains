// `gh issue view <n> --json <fields> [--jq <path>]` over REST; a path may run over a list, `.a[].b`, alone or collected as `[.a[].b]`.
import { COMMON_FIELDS, fieldsOf, flagsOf, isNumber, need, plainJq, repoPath } from '../twin-parts.mjs';

const FLAGS = { '--json': { name: 'json' }, '--jq': { name: 'jq' }, '-q': { name: 'jq' }, '--repo': { name: 'repo' }, '-R': { name: 'repo' } };
// GraphQL's order, which gh keeps.
const REACTIONS = Object.entries({ THUMBS_UP: '+1', THUMBS_DOWN: '-1', LAUGH: 'laugh', HOORAY: 'hooray', CONFUSED: 'confused', HEART: 'heart', ROCKET: 'rocket', EYES: 'eyes' });

/** @typedef {(args: string[]) => string} Call */

/** What REST's issue alone answers, `gh issue list`'s rows too. @type {Record<string, (r: any) => unknown>} */
export const FIELDS = {
  ...COMMON_FIELDS,
  state: (r) => need(r.state, 'state').toUpperCase(),
  url: (r) => need(r.html_url, 'html_url'),
  createdAt: (r) => need(r.created_at, 'created_at'),
  updatedAt: (r) => need(r.updated_at, 'updated_at'),
  closedAt: (r) => need(r.closed_at, 'closed_at'),
  milestone: (r) => {
    const m = need(r.milestone, 'milestone');
    return m && { number: m.number, title: m.title, description: m.description ?? '', dueOn: m.due_on };
  },
};

/**
 * GraphQL names no deleted account, REST its stand-in `ghost`, and only REST marks a bot's login. A bot REST leaves unmarked
 * has another name there (`Claude` is gh's `anthropic-code-agent`): undefined. @param {any} user
 */
function loginOf(user) {
  if (user == null || user.login === 'ghost') return '';
  if (user.type === 'Bot' && !user.login.endsWith('[bot]')) return undefined;
  return user.login.replace(/\[bot\]$/, '');
}

/** @param {any} c @param {string} viewer */
const commentOf = (c, viewer) => ({
  id: need(c.node_id, "comment's node_id"),
  author: { login: loginOf(need(c.user, "comment's user")) },
  authorAssociation: need(c.author_association, "comment's author_association"),
  body: need(c.body, "comment's body"),
  createdAt: need(c.created_at, "comment's created_at"),
  includesCreatedEdit: need(c.updated_at, "comment's updated_at") !== c.created_at,
  isMinimized: false,
  minimizedReason: '',
  reactionGroups: REACTIONS.flatMap(([content, key]) => (need(c.reactions, "comment's reactions")[key] ? [{ content, users: { totalCount: c.reactions[key] } }] : [])),
  url: need(c.html_url, "comment's html_url"),
  viewerDidAuthor: c.user?.login === viewer,
});

/** A bot has no profile to ask. @param {Call} call @param {any} user */
const nameOf = (call, user) => (user.type === 'User' ? (need(JSON.parse(call(['api', `users/${user.login}`])).name, "user's name") ?? '') : '');

/** The fields a further request answers; undefined for one REST cannot give. @param {Call} call @param {string} issue its endpoint @returns {Record<string, (r: any) => unknown>} */
const asked = (call, issue) => ({
  comments: () => {
    const lines = call(['api', '--paginate', `${issue}/comments?per_page=100`, '--jq', '.[]']).split('\n').filter(Boolean);
    const comments = lines.map((line) => JSON.parse(line));
    // Hiding a comment moves its updated_at, so REST no longer says whether it was edited, and it spells an old reason another way.
    if (comments.some((c) => need(c.minimized, "comment's minimized") || loginOf(c.user) === undefined)) return undefined;
    const viewer = comments.length ? call(['api', 'user', '--jq', '.login']) : '';
    return comments.map((c) => commentOf(c, viewer));
  },
  assignees: (r) => need(r.assignees, 'assignees').map((/** @type {any} */ a) => ({ id: a.node_id, login: a.login, name: nameOf(call, a), databaseId: a.id })),
  author: (r) => {
    const user = need(r.user, 'user');
    const login = loginOf(user);
    if (login === undefined) return undefined;
    if (!login || user.type !== 'User') return { is_bot: true, login: `app/${login}` };
    return { id: user.node_id, is_bot: false, login, name: nameOf(call, user) };
  },
});

/** @param {string} jq @returns {{ paths: string[], collected: boolean } | null} null for anything but a path */
function pathsOf(jq) {
  const collected = jq.startsWith('[') && jq.endsWith(']');
  const paths = (collected ? jq.slice(1, -1) : jq).split('[]');
  return paths.every((p, i) => (i > 0 && p === '') || plainJq(p)) ? { paths, collected } : null;
}

/** `v` at a plain path, undefined where jq fails: it indexes no string, number or list by name. @param {any} v @param {string} path */
function at(v, path) {
  for (const key of path.split('.').slice(1)) {
    if (v === null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) return undefined;
    v = Object.hasOwn(v, key) ? v[key] : null;
  }
  return v;
}

/** @param {string} _ @param {any} v */
const keysSorted = (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
/** As gh writes what `--jq` gives it: a string bare, null as an empty line, the rest as Go's compact JSON. @param {unknown} v */
const jqText = (v) => (v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v, keysSorted).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));

/** @param {Record<string, unknown>} out @param {ReturnType<typeof pathsOf>} jq @returns {string | null} null where jq fails */
function shown(out, jq) {
  if (!jq) return JSON.stringify(out);
  let values = [at(out, jq.paths[0])];
  for (const path of jq.paths.slice(1)) {
    if (!values.every(Array.isArray)) return null;
    values = values.flat().map((v) => at(v, path));
  }
  if (values.includes(undefined)) return null;
  return (jq.collected ? [values] : values).map(jqText).join('\n');
}

/** @type {import('../twin-parts.mjs').Twin} */
export function issueView([noun, verb, n, ...rest]) {
  if (noun !== 'issue' || verb !== 'view' || !isNumber(n)) return null;
  const f = flagsOf(rest, FLAGS);
  const base = f && repoPath(f.repo);
  const jq = f?.jq === undefined ? null : pathsOf(f.jq);
  if (!base || (f.jq !== undefined && !jq)) return null;
  const issue = `${base}/issues/${n}`;
  const answer = (/** @type {string} */ text, /** @type {(r: any) => Record<string, unknown>} */ read) => {
    const r = JSON.parse(text);
    const out = r.pull_request ? null : read(r);
    return !out || Object.values(out).includes(undefined) ? null : shown(out, jq);
  };
  const one = fieldsOf(f.json, FIELDS);
  if (one) return { args: ['api', issue], answer: (text) => answer(text, one) };
  const readWith = (/** @type {Call} */ call) => fieldsOf(f.json, { ...FIELDS, ...asked(call, issue) });
  if (!readWith(String)) return null;
  return { compound: (call) => answer(call(['api', issue]), /** @type {any} */ (readWith(call))) };
}
