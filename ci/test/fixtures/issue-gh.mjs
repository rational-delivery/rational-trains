// @ts-check
import { config } from '../../../lib/config.mjs';

/** An issue as `gh issue view --json` gives it. @param {string} body @param {{ number?: number, title?: string, state?: string }} [more] */
export const issueSaid = (body, more = {}) => JSON.stringify({ number: 1, title: '', state: 'OPEN', ...more, body, url: 'https://github.com/o/r/issues/1' });
/** What gh prints of a comment it made. */
export const COMMENTED = 'https://github.com/o/r/issues/1#issuecomment-1\n';

/** The signed-in account, as `gh api user` gives it. @param {string} login */
export const accountSaid = (login) => JSON.stringify({ id: 1, login });
/** An issue's comments as the adapter's `--jq` leaves them, a line each. @param {{ id: number, body: string, login?: string, association?: string, created?: string, updated?: string }[]} rows */
export const commentsSaid = (rows) => rows.map((c) => JSON.stringify({ url: `https://github.com/o/r/issues/1#issuecomment-${c.id}`, created: null, association: 'OWNER', updated: c.created ?? null, minimized: null, ...c })).join('\n');

/** Whether a GraphQL query is the adapter's read of a train's cars. @param {string} q */
export const carsAsked = (q) => /issue\(number: \d+\) \{ repository \{ nameWithOwner \} subIssues\(/.test(q);
/** Its answer, the train's `own` fields with it; no body: none was read. @param {any[]} cars @param {object} [own] */
export function carsSaid(cars, own = { body: null }) {
  const home = { repository: { nameWithOwner: config().repo } };
  return JSON.stringify({ data: { repository: { issue: { ...home, ...own, subIssues: { nodes: cars.map((c) => ({ body: '', updatedAt: null, ...c, ...home })), pageInfo: { hasNextPage: false, endCursor: null } } } } } });
}

/** A train's cars over REST, by number, as `gh api --slurp` gives them. @param {number[]} numbers */
export const restCarsSaid = (numbers) => JSON.stringify([numbers.map((number) => ({ number, state: 'open', repository_url: 'https://api.github.com/repos/o/r', parent_issue_url: 'https://api.github.com/repos/o/r/issues/1' }))]);

/** One alias of a batch, or the train whose cars are asked: `i7: issue(number: 7)`, `issue(number: 7)`. */
const ASKED = /(?:\b(i\d+): )?issue\(number: (\d+)\) \{/g;

/**
 * What the tracker's adapter asks gh of an issue, of a train's cars and of a batch of issues, answered from `issueOf`, which
 * gives them in GraphQL's shape or null; null for any other call.
 * @param {string[]} args @param {(n: number) => any} issueOf @param {{ repo?: string }} [o] @returns {string | null}
 */
export function issueGh(args, issueOf, { repo = config().repo } = {}) {
  const home = { repository: { nameWithOwner: repo } };
  if (args[0] === 'issue' && args[1] === 'view') {
    const issue = issueOf(Number(args[2]));
    if (issue) return JSON.stringify({ title: '', body: '', state: 'OPEN', ...issue, url: `https://github.com/${repo}/issues/${args[2]}` });
    throw Object.assign(new Error('Command failed: gh issue view'), { stderr: `GraphQL: Could not resolve to an issue or pull request with the number of ${args[2]}. (repository.issue)` });
  }
  const query = args[1] === 'graphql' ? String(args.find((a) => String(a).startsWith('query='))) : '';
  const asked = [...query.matchAll(ASKED)];
  if (!asked.length || (!/subIssues\(/.test(query) && !asked[0][1])) return null;
  const node = (/** @type {any} */ n) => ({ title: '', state: 'OPEN', body: '', updatedAt: null, milestone: null, labels: { nodes: [] }, ...n, ...home });
  const answered = (/** @type {any} */ issue) => issue && { ...node(issue), subIssues: { nodes: (issue.subIssues?.nodes ?? []).map(node), pageInfo: { hasNextPage: false, endCursor: null } } };
  const repository = Object.fromEntries(asked.map(([, alias, n]) => [alias ?? 'issue', answered(issueOf(Number(n))) ?? null]));
  const errors = asked.filter(([, alias, n]) => alias && !issueOf(Number(n))).map(([, alias]) => ({ type: 'NOT_FOUND', path: ['repository', alias] }));
  if (!errors.length) return JSON.stringify({ data: { repository } });
  throw Object.assign(new Error('gh: Could not resolve to an Issue'), { stdout: JSON.stringify({ data: { repository }, errors }), stderr: 'gh: Could not resolve to an Issue' });
}
