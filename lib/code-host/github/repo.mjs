// @ts-check
// The repository's side of the code host on GitHub (#2908): its commits, files, branches, tags and statuses, the account's
// star, and what the pull requests' and the releases' side share. Each is the `gh` call its caller makes today.
import { attempt } from '../port.mjs';
import { limitHome, limitRecords, limitWords, standing } from './gh/limit.mjs';

/** @typedef {import('../port.mjs').CodeHost} CodeHost */
/**
 * How an adapter reaches one repository: `run` a gh command's text, `name` the repository in a path, `on` the flag that names
 * it to a command (none for the worktree's own remote).
 * @typedef {{ run: (args: string[], opts?: { input?: string, trim?: boolean, twinOf?: () => any }) => string, gh: import('./gh/once.mjs').Gh, name: string, on: string[] }} Over
 */

const PAGE = 100;
const PAGES = 30;
/** GitHub's own ends of a list it cuts without a word. */
const FOLDER_MOST = 1000;
const GONE = /\bHTTP 404\b|\bno commit found for sha\b|\bcould not resolve to a pullrequest\b|\brelease not found\b/i;
const CHANGES = Object.freeze({ added: 'added', copied: 'added', modified: 'modified', changed: 'modified', removed: 'removed', renamed: 'renamed' });
const STATES = Object.freeze({ success: 'success', failure: 'failure', error: 'failure', pending: 'pending' });
/** What of a branch's activity is a push (#2157): a merge GitHub made is none. */
const PUSHED = Object.freeze(['push', 'force_push', 'branch_creation']);
const CO_AUTHOR = /^co-authored-by:([^<\n]*)<([^>\n]*)>/gim;

/** @template {Record<string, string>} W @param {W} words @param {unknown} said @param {string} what @returns {W[keyof W]} */
function wordOf(words, said, what) {
  if (!Object.hasOwn(words, String(said))) throw new Error(`GitHub's ${what} ${said} is none the port has a word for`);
  return words[/** @type {keyof W} */ (String(said))];
}

/** gh's own words, never the message where it has any: that repeats the call's arguments. @param {unknown} error */
const saidBy = (error) => String(/** @type {any} */ (error)?.stderr || /** @type {any} */ (error)?.message || error);

/**
 * Null where GitHub has nothing of that name. It says the same of a repository that is not there or not to be read, so one
 * that does not read is a refusal. @template T @param {Over} o @param {() => T} read @returns {T | null}
 */
export function orNull({ run, name }, read) {
  try {
    return read();
  } catch (error) {
    if (!GONE.test(saidBy(error))) throw error;
    run(['api', `repos/${name}`, '--jq', '.full_name']);
    return null;
  }
}

/** A list as long as the most GitHub gives may be cut: refused. @template T @param {T[]} rows @param {number} most @param {string} what @returns {T[]} */
export function whole(rows, most, what) {
  if (rows.length >= most) throw new Error(`${rows.length} ${what} were read, the most GitHub lists: there may be more`);
  return rows;
}

/** @param {string} text */
export const linesOf = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

/** A path or a ref inside an address, its slashes kept. @param {string} text */
const inPath = (text) => text.split('/').map(encodeURIComponent).join('/');

/** Every row, read while a page comes back full. @param {(page: number) => unknown} read @param {string} what @returns {any[]} */
function rowsOf(read, what) {
  const rows = [];
  for (let page = 1; page <= PAGES; page += 1) {
    const got = read(page);
    if (!Array.isArray(got)) throw new Error(`GitHub answered with no list of ${what}`);
    rows.push(...got);
    if (got.length < PAGE) return rows;
  }
  return whole(rows, PAGES * PAGE, what);
}

/** A changed file as REST gives it. @param {any} f @returns {import('../port.mjs').Change} */
export function changeOf(f) {
  const change = wordOf(CHANGES, f.status, 'file status');
  return { path: String(f.filename), previous: change === 'renamed' ? String(f.previous_filename) : null, change, additions: Number(f.additions), deletions: Number(f.deletions), patch: f.patch ?? null };
}

/** A commit as REST gives it: it names the author's account alone, a co-author only by the message. @param {any} c @returns {import('../port.mjs').Commit} */
export function commitOf({ sha, parents, author, commit }) {
  const message = String(commit.message);
  const others = [...message.matchAll(CO_AUTHOR)].map(([, name, email]) => ({ name: name.trim(), email: email.trim(), login: null }));
  return {
    sha: String(sha),
    parents: parents.map((/** @type {any} */ p) => String(p.sha)),
    message,
    authoredAt: String(commit.author.date),
    committedAt: String(commit.committer.date),
    authors: [{ name: String(commit.author.name), email: String(commit.author.email), login: author?.login ?? null }, ...others],
  };
}

/** @param {any} r @returns {import('../port.mjs').Repository} */
const repositoryOf = (r) => ({
  owner: String(r.owner.login),
  name: String(r.name),
  url: String(r.html_url),
  visibility: wordOf(/** @type {const} */ ({ private: 'private', internal: 'internal', public: 'public' }), r.visibility, 'visibility'),
  ownedBy: wordOf(/** @type {const} */ ({ User: 'person', Organization: 'organization' }), r.owner.type, 'kind of owner'),
});

/** @param {Over} o @returns {Pick<CodeHost, 'commit' | 'commitChanges' | 'ahead' | 'fileAt' | 'namesAt' | 'tags'>} */
const treeReads = (o) => {
  const { run } = o;
  const at = `repos/${o.name}`;
  return {
    commit: (ref) => attempt('commit', () => orNull(o, () => commitOf(JSON.parse(run(['api', `${at}/commits/${inPath(ref)}`, '--jq', '{sha, parents, author, commit}']))))),
    commitChanges: (sha) => attempt('commitChanges', () => rowsOf((page) => JSON.parse(run(['api', `${at}/commits/${sha}?per_page=${PAGE}&page=${page}`])).files, `the files of ${sha}`).map(changeOf)),
    ahead: (base, head) =>
      attempt('ahead', () => {
        const count = orNull(o, () => run(['api', `${at}/compare/${inPath(base)}...${inPath(head)}`, '--jq', '.ahead_by']).trim());
        if (count !== null && !/^\d+$/.test(count)) throw new Error(`${base}...${head} could not be compared`);
        return count === null ? null : Number(count);
      }),
    fileAt: (path, ref) => attempt('fileAt', () => orNull(o, () => run(['api', '-H', 'Accept: application/vnd.github.raw', `${at}/contents/${inPath(path)}?ref=${inPath(ref)}`], { trim: false }))),
    namesAt: (path, ref) => attempt('namesAt', () => orNull(o, () => whole(linesOf(run(['api', `${at}/contents/${inPath(path)}?ref=${inPath(ref)}`, '--jq', '.[].name'])), FOLDER_MOST, `names in ${path}`))),
    tags: (prefix) => attempt('tags', () => linesOf(run(['api', '--paginate', `${at}/git/matching-refs/tags/${inPath(prefix)}`, '--jq', '.[].ref'])).map((ref) => ref.replace(/^refs\/tags\//, ''))),
  };
};

/** The newest status of each context, as GitHub lists them newest first. @param {any[]} rows @returns {import('../port.mjs').CommitStatus[]} */
function newestOf(rows) {
  /** @type {Map<string, import('../port.mjs').CommitStatus>} */
  const newest = new Map();
  for (const s of rows) if (!newest.has(s.context)) newest.set(s.context, { context: String(s.context), state: wordOf(STATES, s.state, 'status'), description: s.description ?? '' });
  return [...newest.values()];
}

/** The machine's record of GitHub's limits (#2288), which has no call of its own. @param {string | null} dir @returns {import('../port.mjs').HostLimit[]} */
function limitsIn(dir) {
  if (!dir) throw new Error('the state folder that keeps the limits is not known');
  const now = Date.now();
  return limitRecords(dir).filter((l) => standing(l, now)).map((l) => ({ id: `${l.host}:${l.resource}:${l.since}`, what: `${l.host} limits ${l.resource}: ${limitWords({ ...l, left: null })}, met by ${l.tool}`, since: l.since }));
}

/**
 * @param {Over} o @param {string | null} [limitDir] the state folder; unset, the deployment's
 * @returns {Pick<CodeHost, 'repository' | 'collaborators' | 'pushes' | 'statuses' | 'setStatus' | 'starred' | 'star' | 'limits' | 'budget'> & ReturnType<typeof treeReads>}
 */
export const repositoryOps = (o, limitDir) => {
  const { run, name } = o;
  const at = `repos/${name}`;
  return {
    ...treeReads(o),
    repository: () => attempt('repository', () => repositoryOf(JSON.parse(run(['api', at])))),
    collaborators: () => attempt('collaborators', () => linesOf(run(['api', `${at}/collaborators`, '--paginate', '--jq', '.[].login']))),
    pushes: (branch) =>
      attempt('pushes', () =>
        linesOf(run(['api', '--paginate', `${at}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=100`, '--jq', '.[] | {id, after, at: .timestamp, kind: .activity_type}']))
          .map((line) => JSON.parse(line))
          .filter((a) => PUSHED.includes(a.kind))
          .map((a) => ({ id: String(a.id), at: String(a.at), after: String(a.after), kind: a.kind })),
      ),
    statuses: (sha) => attempt('statuses', () => newestOf(rowsOf((page) => JSON.parse(run(['api', `${at}/commits/${sha}/statuses?per_page=${PAGE}${page > 1 ? `&page=${page}` : ''}`])), `statuses of ${sha}`))),
    setStatus: (sha, { context, state, description }) =>
      attempt('setStatus', () => {
        run(['api', '-X', 'POST', `${at}/statuses/${sha}`, '-f', `state=${state}`, '-f', `context=${context}`, '-f', `description=${description}`]);
        return null;
      }),
    starred: () => attempt('starred', () => orNull(o, () => run(['api', `/user/starred/${name}`])) !== null),
    star: () =>
      attempt('star', () => {
        run(['api', '-X', 'PUT', `user/starred/${name}`]);
        return null;
      }),
    budget: () =>
      attempt('budget', () => {
        const core = JSON.parse(run(['api', 'rate_limit']))?.resources?.core;
        return core ? { remaining: Number(core.remaining), reset: Number(core.reset) } : null;
      }),
    limits: () => attempt('limits', () => limitsIn(limitDir === undefined ? limitHome(process.env) : limitDir)),
  };
};
