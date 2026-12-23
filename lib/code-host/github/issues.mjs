// @ts-check
// A train's sub-issues and an issue's parent (#2293): one GraphQL form and its REST twin, the transport choosing between
// them (quality/gh/run.mjs). The twin answers the whole list at once: a GraphQL cursor never crosses to REST.
// And the tracker's port (#2608): an open issue found by its marker, one created, Dependabot's open advisories.
import { config } from '../../config.mjs';
import { productLabel } from '../../product.mjs';
import { attempt } from '../port.mjs';
import { allPages, ghText, subIssuePage } from '../../../quality/gh.mjs';
import { answerOf, restPages } from '../../../quality/gh/pages.mjs';
import { need } from '../../../quality/gh/twin-parts.mjs';
import { itemsOverRest } from './board.mjs';

/** @typedef {{ owner: string, name: string }} Repo */
/** @typedef {(args: string[], input?: string, opts?: object) => any} Gh */
/** @typedef {(args: string[]) => string} Call */

/** @param {any} r */
const repoOf = (r) => r.repository?.full_name ?? /\/repos\/([^/]+\/[^/]+)$/.exec(String(r.repository_url ?? ''))?.[1];

/** Each selection's value off REST's issue, as GraphQL answers it; a selection not named here has no REST form. @type {Record<string, (r: any) => unknown>} */
const FIELDS = {
  number: (r) => need(r.number, 'number'),
  title: (r) => need(r.title, 'title'),
  state: (r) => String(need(r.state, 'state')).toUpperCase(),
  body: (r) => need(r.body, 'body') ?? '',
  createdAt: (r) => need(r.created_at, 'created_at'),
  updatedAt: (r) => need(r.updated_at, 'updated_at'),
  closedAt: (r) => need(r.closed_at, 'closed_at'),
  id: (r) => need(r.node_id, 'node_id'),
  'repository { nameWithOwner }': (r) => ({ nameWithOwner: need(repoOf(r), 'repository') }),
};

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
export function restSubIssues(call, issue, fields, repo = ownRepo()) {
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
 * @returns {import('../../../quality/gh/twin-parts.mjs').Compound | null}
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
 * @param {number} issue @param {{ gh?: Gh, repo?: Repo }} [o] @returns {number | null}
 */
export function parentOf(issue, { gh = ghText, repo = ownRepo() } = {}) {
  const n = Number(issue);
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const r = restIssue(call, n, repo);
      if (!r) return null;
      need(r.sub_issues_summary, 'sub_issues_summary');
      const parent = r.parent_issue_url ? Number(/\/issues\/(\d+)$/.exec(String(r.parent_issue_url))?.[1]) : null;
      if (parent !== null && !(parent > 0)) throw new Error(`GitHub answered #${n}'s parent with ${r.parent_issue_url}`);
      return JSON.stringify({ data: { repository: { issue: { parent: parent ? { number: parent } : null } } } });
    },
  };
  const q = `query { ${repoPart(repo)} { issue(number: ${n}) { parent { number } } } }`;
  const node = parsed(gh(['api', 'graphql', '-f', `query=${q}`], undefined, { twinOf: () => twin }), `#${n}'s parent`)?.data?.repository?.issue;
  if (!node) throw new Error(`#${n} could not be read`);
  return node.parent?.number ?? null;
}

const ADVISORIES_MS = 20_000;
/** No wait at a limit: the caller holds a lock. */
const ONCE = Object.freeze({ timeout: 60_000, waits: [] });
const GHSA = /^GHSA(-[0-9a-z]{4}){3}$/i;

/**
 * The tracker's port on GitHub. GitHub's search finds the marker, so no tool reads a body (#947); its index lags a new issue by a moment.
 * @param {{ gh?: Gh, repo?: string, fetch?: typeof globalThis.fetch, env?: Record<string, string | undefined> }} [o] repo: owner/name
 * @returns {Readonly<import('../port.mjs').IssueTracker>}
 */
export function githubTracker({ gh = ghText, repo = config().repo, fetch = globalThis.fetch, env = process.env } = {}) {
  return Object.freeze({
    openIssueWith: (marker) =>
      attempt('openIssueWith', () => {
        const words = marker.replace(/^<!--\s*|\s*-->$/g, '');
        /** @type {{ number: number, url: string }[]} */
        const [found] = JSON.parse(gh(['issue', 'list', '--repo', repo, '--state', 'open', '--search', `"${words}" in:body`, '--limit', '1', '--json', 'number,url'], undefined, ONCE));
        return found ? { number: Number(found.number), url: String(found.url) } : null;
      }),
    createIssue: ({ title, body, kind, priority }) =>
      attempt('createIssue', () => {
        const labels = [kind, priority, productLabel()].flatMap((l) => ['--label', l]);
        const url = String(gh(['issue', 'create', '--repo', repo, '--title', title, ...labels, '--body-file', '-'], body, ONCE)).trim();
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
      const { urgentAdvisories } = await import('../../../ci/static/deps.mjs');
      const signal = AbortSignal.timeout(ADVISORIES_MS);
      const exec = async (/** @type {string} */ _cmd, /** @type {string[]} */ args) => ({ code: 0, stdout: String(gh(args, undefined, ONCE)) });
      const read = await urgentAdvisories({ exec }, { env, repo, fetch: (/** @type {string} */ url, /** @type {RequestInit} */ init) => fetch(url, { ...init, signal }) });
      return attempt('advisories', () => {
        if (!read.advisories) throw new Error(read.skipped);
        return read.advisories.map((a) => ({ ...a, url: GHSA.test(a.id) ? `https://github.com/advisories/${a.id}` : null }));
      });
    },
  });
}
