// @ts-check
// A train's sub-issues and an issue's parent (#2293): one GraphQL form and its REST twin, the transport choosing between
// them (gh/run.mjs). The twin answers the whole list at once: a GraphQL cursor never crosses to REST.
// And the tracker's port (#2608, #2907): its operations from tracker.mjs, discussions.mjs, owners.mjs and revisions.mjs, and
// here the train and its cars, an open issue found by its marker, one created, Dependabot's open advisories.
import { config } from '../../config.mjs';
import { productLabel } from '../../product.mjs';
import { loadSettings, NONE } from '../../settings.mjs';
import { attempt, completed, TRACKER_OPS } from '../port.mjs';
import { ghText } from './gh/run.mjs';
import { allPages, answerOf, restPages, subIssuePage } from './gh/pages.mjs';
import { need } from './gh/twin-parts.mjs';
import * as board from './board.mjs';
import { readCarIssue } from './car-pr.mjs';
import { githubDiscussions } from './discussions.mjs';
import { githubApprovals, identity } from './owners.mjs';
import { githubRevisions } from './revisions.mjs';
import { githubIssues, isAbsent, issueOf, selectionsOf } from './tracker.mjs';

const { itemsOverRest } = board;

/** @typedef {{ owner: string, name: string }} Repo */
/** @typedef {(args: string[], input?: string, opts?: object) => any} Gh */
/** @typedef {(args: string[]) => string} Call */

/** @param {any} r */
const repoOf = (r) => r.repository?.full_name ?? /\/repos\/([^/]+\/[^/]+)$/.exec(String(r.repository_url ?? ''))?.[1];
/** @param {any} r */
const parentRepoOf = (r) => /\/repos\/([^/]+\/[^/]+)\/issues\/\d+$/.exec(String(r.parent_issue_url ?? ''))?.[1];
const HOME = 'repository { nameWithOwner }';
const PARENT_HOME = `parent { ${HOME} }`;

/** Each selection's value off REST's issue, as GraphQL answers it; a selection not named here has no REST form. @type {Record<string, (r: any) => unknown>} */
const FIELDS = {
  number: (r) => need(r.number, 'number'),
  title: (r) => need(r.title, 'title'),
  state: (r) => String(need(r.state, 'state')).toUpperCase(),
  body: (r) => need(r.body, 'body') ?? '',
  createdAt: (r) => need(r.created_at, 'created_at'),
  updatedAt: (r) => need(r.updated_at, 'updated_at'),
  closedAt: (r) => need(r.closed_at, 'closed_at'),
  url: (r) => need(r.html_url, 'html_url'),
  'milestone { title }': (r) => (need(r.milestone, 'milestone') ? { title: need(r.milestone.title, 'milestone') } : null),
  'labels(first: 100) { nodes { name } }': (r) => ({ nodes: need(r.labels, 'labels').map((/** @type {any} */ l) => ({ name: need(l.name, 'label') })) }),
  id: (r) => need(r.node_id, 'node_id'),
  [HOME]: (r) => ({ nameWithOwner: need(repoOf(r), 'repository') }),
  [PARENT_HOME]: (r) => ({ repository: { nameWithOwner: need(parentRepoOf(r), 'parent_issue_url') } }),
};

/**
 * The port's numbers are one repository's, so a train and a car of two are refused, never read as a number of this one.
 * Compared as GitHub names both, which a renamed repository's old name in the settings does not touch. `elsewhere` tells the
 * refusal of this one train from a read that failed.
 * @template {{ number: number, repository?: { nameWithOwner?: string } }} T @param {{ repository?: { nameWithOwner?: string } }} issue @param {T} tied @returns {T}
 */
function ofOneHome(issue, tied) {
  const [here, there] = [issue, tied].map((i) => i.repository?.nameWithOwner);
  if (!here || !there) throw new Error(`GitHub did not say which repository #${tied.number} is of`);
  if (here.toLowerCase() !== there.toLowerCase()) throw Object.assign(new Error(`${there}#${tied.number} is of another repository than ${here}`), { elsewhere: true });
  return tied;
}

const ownRepo = () => ({ owner: config().repoOwner, name: config().repoName });
/** @param {Repo} repo */
const repoPart = (repo) => `repository(owner: ${JSON.stringify(repo.owner)}, name: ${JSON.stringify(repo.name)})`;
/** @param {any} out @param {string} what */
const parsed = (out, what) => (typeof out === 'string' ? answerOf(out, what) : out);

/** A selection's key in GraphQL's answer. @param {string} f */
const keyOf = (f) => f.replace(/[({ ].*$/s, '');

/** The selections REST answers, read off one issue and keyed as GraphQL keys them; null where one has no REST form. @param {string[]} fields */
function plainOf(fields) {
  if (!fields.every((f) => Object.hasOwn(FIELDS, f))) return null;
  return (/** @type {any} */ r) => Object.fromEntries(fields.map((f) => [keyOf(f), FIELDS[f](r)]));
}

/** Each sub-issue's fields over REST, the board's one selection apart; null where one has no REST form. @param {string[]} fields */
function restForm(fields) {
  const boards = fields.filter((f) => itemsOverRest(f));
  const plain = plainOf(fields.filter((f) => !itemsOverRest(f)));
  return plain && boards.length <= 1 ? { plain, board: boards[0] ?? null } : null;
}

/** An issue as REST has it; a pull request of that number is none of GraphQL's issues, so it has no REST answer. @param {Call} call @param {number} issue @param {Repo} repo */
function restIssue(call, issue, repo) {
  const r = answerOf(call(['api', `repos/${repo.owner}/${repo.name}/issues/${issue}`]), `#${issue}`);
  if (!r?.number) throw new Error(`GitHub answered #${issue} with no issue`);
  return r.pull_request ? null : r;
}

/**
 * Every sub-issue of `issue` over REST, each with `fields` as GraphQL answers them; null where a field has no REST form.
 * @param {Call} call @param {number} issue @param {string[]} fields @param {Repo} [repo]
 */
function restSubIssues(call, issue, fields, repo = ownRepo()) {
  const form = restForm(fields);
  if (!form) return null;
  const rows = restPages(call, `repos/${repo.owner}/${repo.name}/issues/${Number(issue)}/sub_issues?per_page=100`).flat();
  const nodes = rows.map(form.plain);
  if (!form.board) return nodes;
  const items = /** @type {import('./board.mjs').ItemsOverRest} */ (itemsOverRest(form.board))(call, rows.map((r) => Number(need(r.number, 'number'))));
  return nodes.map((x, i) => ({ ...x, [keyOf(form.board)]: items.get(Number(rows[i].number)) }));
}

/**
 * The REST twin of the first page: the issue's own fields and every sub-issue, in GraphQL's answer; null where a field has
 * no REST form or the number is a pull request's.
 * @param {number} issue @param {string[]} fields @param {string[]} own @param {Repo} repo
 * @returns {import('./gh/twin-parts.mjs').Compound | null}
 */
function subIssuesTwin(issue, fields, own, repo) {
  const mine = plainOf(own);
  if (!mine || !restForm(fields)) return null;
  return {
    compound: (call) => {
      const r = restIssue(call, issue, repo);
      const nodes = r && restSubIssues(call, issue, fields, repo);
      if (!r || !nodes) return null;
      return JSON.stringify({ data: { repository: { issue: { ...mine(r), subIssues: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } } });
    },
  };
}

/**
 * Every sub-issue of `issue` with `fields`, and the issue's `own` fields, read on the first page; the transport picks the
 * form. A page or an issue that does not read throws: never an empty list.
 * @param {number} issue @param {string[]} fields @param {{ own?: string[], gh?: Gh, repo?: Repo }} [o]
 * @returns {{ issue: Record<string, any>, nodes: any[] }}
 */
export function subIssuesOf(issue, fields, { own = [], gh = ghText, repo = ownRepo() } = {}) {
  const n = Number(issue);
  const page = (/** @type {string | null} */ after) => {
    const q = `query { ${repoPart(repo)} { issue(number: ${n}) { ${after || !own.length ? '' : `${own.join(' ')} `}${subIssuePage(fields.join(' '), after)} } } }`;
    const twin = after ? null : subIssuesTwin(n, fields, own, repo);
    return parsed(gh(['api', 'graphql', '-f', `query=${q}`], undefined, { twinOf: () => twin }), `#${n}'s sub-issues`)?.data?.repository?.issue;
  };
  const first = page(null);
  if (!first) throw new Error(`no issue #${n}`);
  if (!Array.isArray(first.subIssues?.nodes)) throw new Error(`#${n}'s sub-issues could not be read`);
  const { subIssues, ...mine } = first;
  return { issue: mine, nodes: allPages(subIssues, (/** @type {string} */ after) => page(after)?.subIssues) };
}

/**
 * The number of the issue `issue` is a sub-issue of, null for none. REST says a parent by `parent_issue_url` and none by
 * leaving it out, so an answer with no `sub_issues_summary` either is unread.
 * `home`: a parent in another repository is refused (#2907).
 * @param {number} issue @param {{ gh?: Gh, repo?: Repo, home?: boolean }} [o] @returns {number | null}
 */
export function parentOf(issue, { gh = ghText, repo = ownRepo(), home = false } = {}) {
  const n = Number(issue);
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const r = restIssue(call, n, repo);
      if (!r) return null;
      need(r.sub_issues_summary, 'sub_issues_summary');
      const parent = r.parent_issue_url ? Number(/\/issues\/(\d+)$/.exec(String(r.parent_issue_url))?.[1]) : null;
      if (parent !== null && !(parent > 0)) throw new Error(`GitHub answered #${n}'s parent with ${r.parent_issue_url}`);
      const at = (/** @type {any} */ of) => ({ repository: { nameWithOwner: repoOf(of) } });
      const above = { repository_url: String(r.parent_issue_url).replace(/\/issues\/\d+$/, '') };
      return JSON.stringify({ data: { repository: { issue: { ...at(r), parent: parent ? { number: parent, ...at(above) } : null } } } });
    },
  };
  const q = `query { ${repoPart(repo)} { issue(number: ${n}) { ${home ? `${HOME} parent { number ${HOME} }` : 'parent { number }'} } } }`;
  const node = parsed(gh(['api', 'graphql', '-f', `query=${q}`], undefined, { twinOf: () => twin }), `#${n}'s parent`)?.data?.repository?.issue;
  if (!node) throw new Error(`#${n} could not be read`);
  if (home && node.parent) ofOneHome(node, node.parent);
  return node.parent?.number ?? null;
}

const ADVISORIES_MS = 20_000;
/** No wait at a limit: the caller holds a lock. */
const ONCE = Object.freeze({ timeout: 60_000, waits: [] });
const GHSA = /^GHSA(-[0-9a-z]{4}){3}$/i;

/** A train's body and its cars', each with its item on the project board, in one read (#2293): the port's `withCars` has no board. @param {number} train @param {{ gh?: Gh }} [o] */
export const trainOnBoard = (train, { gh } = {}) => subIssuesOf(train, ['number', 'body', board.STATUS_ITEMS], { own: ['body'], gh });

/** A train's cars are its sub-issues on GitHub. @param {{ gh: Gh, repo: string }} o @returns {Pick<import('../port.mjs').IssueTracker, 'carsOf' | 'withCars' | 'trainOf' | 'carIssue' | 'link'>} */
function relation({ gh, repo }) {
  const [owner, name] = repo.split('/');
  const over = { gh, repo: { owner, name } };
  return {
    carsOf: (train, fields) =>
      attempt('carsOf', () => {
        const { issue, nodes } = subIssuesOf(train, [...selectionsOf(['number', ...fields]), HOME], { ...over, own: [HOME] });
        return nodes.map((n) => issueOf(ofOneHome(issue, n), fields));
      }),
    withCars: (train, fields, carFields) =>
      attempt('withCars', () => {
        const { issue, nodes } = subIssuesOf(train, [...selectionsOf(carFields), HOME], { ...over, own: [...selectionsOf(fields), HOME] });
        return { issue: issueOf(issue, fields), cars: nodes.map((n) => issueOf(ofOneHome(issue, n), carFields)) };
      }),
    carIssue: (n) => attempt('carIssue', () => readCarIssue({ gh, repo }, n)),
    trainOf: (car) => attempt('trainOf', () => parentOf(car, { ...over, home: true })),
    link: (train, car) =>
      attempt('link', () => {
        const id = String(gh(['api', `repos/${repo}/issues/${Number(car)}`, '--jq', '.id'])).trim();
        if (!/^\d+$/.test(id)) throw new Error(`GitHub gave #${car} no id`);
        gh(['api', '-X', 'POST', `repos/${repo}/issues/${Number(train)}/sub_issues`, '-F', `sub_issue_id=${id}`, '-F', 'replace_parent=true']);
        return null;
      }),
  };
}

/** @typedef {Pick<import('../port.mjs').IssueTracker, 'issue' | 'issues' | 'carsOf'>} Lists */

/**
 * Under `rest` each of them is its REST form's own call, through the caller's runner (#2913): the tick keeps bodies and lists
 * off GraphQL's points whatever the deployment's transport (#2216), and a failure names the call made (#2311). What has no
 * REST form stays `over`'s. @param {{ gh: Gh, repo: string }} o @param {Lists} over @returns {Lists}
 */
function restLists({ gh, repo }, over) {
  const [owner, name] = repo.split('/');
  const at = { owner, name };
  return {
    issue: (n, fields) => {
      const form = plainOf(selectionsOf(fields));
      if (!form) return over.issue(n, fields);
      return attempt('issue', () => {
        try {
          const row = restIssue(gh, Number(n), at);
          return row && issueOf(form(row), fields);
        } catch (error) {
          if (isAbsent(error)) return null;
          throw error;
        }
      });
    },
    issues: (filter, fields) => {
      const { state, labels = [], author, title, text, limit } = filter;
      const form = author || title || text || limit !== undefined ? null : plainOf(selectionsOf(fields));
      if (!form) return over.issues(filter, fields);
      const by = labels.length ? `&labels=${labels.map(encodeURIComponent).join(',')}` : '';
      return attempt('issues', () => restPages(gh, `repos/${repo}/issues?state=${state}${by}&per_page=100`).flat().filter((r) => !r.pull_request).map((r) => issueOf(form(r), fields)));
    },
    carsOf: (train, fields) => {
      const selections = [...selectionsOf(['number', ...fields]), HOME, PARENT_HOME];
      if (!plainOf(selections)) return over.carsOf(train, fields);
      return attempt('carsOf', () => /** @type {any[]} */ (restSubIssues(gh, train, selections, at)).map((n) => issueOf(ofOneHome(n.parent, n), fields)));
    },
  };
}

/** With no product configured none is. @param {string} repo */
function isProducts(repo) {
  try {
    return repo.toLowerCase() === config().repo.toLowerCase();
  } catch {
    return false;
  }
}

/** The board is the deployment's: the tracker of another repository, the system's own, has none. @param {string} repo @param {Record<string, string | undefined>} env */
function boardOf(repo, env) {
  const number = loadSettings({ env }).get('boardNumber');
  return number != null && number !== NONE && isProducts(repo) ? board : null;
}

/**
 * The tracker's port on GitHub. GitHub's search finds the marker, so no tool reads a body (#947); its index lags a new issue by a moment.
 * @param {{ gh?: Gh, repo?: string, fetch?: typeof globalThis.fetch, env?: Record<string, string | undefined> }} [o] repo: owner/name
 * @returns {Readonly<import('../port.mjs').IssueTracker>}
 */
export function githubTracker({ gh = ghText, repo = config().repo, fetch = globalThis.fetch, env = process.env } = {}) {
  const lists = { ...githubIssues({ gh, repo }), ...relation({ gh, repo }) };
  return completed(TRACKER_OPS, {
    ...lists,
    ...(loadSettings({ env }).get('codeHostTransport') === 'rest' ? restLists({ gh, repo }, lists) : {}),
    ...githubDiscussions({ gh, repo }),
    ...githubApprovals({ gh, repo }),
    ...githubRevisions({ gh, repo }),
    identity: (name) => attempt('identity', () => identity(name)),
    board: boardOf(repo, env),
    openIssueWith: (marker) =>
      attempt('openIssueWith', () => {
        const words = marker.replace(/^<!--\s*|\s*-->$/g, '');
        /** @type {{ number: number, url: string }[]} */
        const [found] = JSON.parse(gh(['issue', 'list', '--repo', repo, '--state', 'open', '--search', `"${words}" in:body`, '--limit', '1', '--json', 'number,url'], undefined, ONCE));
        return found ? { number: Number(found.number), url: String(found.url) } : null;
      }),
    createIssue: ({ title, body, kind, priority, side, labels = [], milestone }) =>
      attempt('createIssue', () => {
        const named = [kind, priority, side && productLabel(), ...labels].flatMap((l) => (l ? ['--label', l] : []));
        const due = milestone ? ['--milestone', milestone] : [];
        const url = String(gh(['issue', 'create', '--repo', repo, '--title', title, ...named, ...due, '--body-file', '-'], body, ONCE)).trim();
        const number = Number(/\/issues\/(\d+)/.exec(url)?.[1]);
        if (!number) throw new Error(`could not read the new issue's number from "${url}"`);
        return { number, url };
      }),
    advisories: async () => {
      const visibility = attempt('advisories', () => {
        const said = String(gh(['api', `repos/${repo}`, '--jq', '.visibility'], undefined, ONCE)).trim();
        if (said !== 'private') throw new Error(`${repo} is not confirmed private (${said || 'no answer'}), and its open alerts are: an issue would publish them`);
      });
      if (visibility.ok === false) return visibility;
      const { urgentAdvisories } = await import('./advisories.mjs');
      const signal = AbortSignal.timeout(ADVISORIES_MS);
      const exec = async (/** @type {string} */ _cmd, /** @type {string[]} */ args) => ({ code: 0, stdout: String(gh(args, undefined, ONCE)) });
      const read = await urgentAdvisories({ exec }, { env, repo, fetch: (url, init) => fetch(url, { ...init, signal }) });
      return attempt('advisories', () => {
        if (!read.advisories) throw new Error(read.skipped);
        return read.advisories.map((a) => ({ ...a, url: GHSA.test(a.id) ? `https://github.com/advisories/${a.id}` : null }));
      });
    },
  });
}
