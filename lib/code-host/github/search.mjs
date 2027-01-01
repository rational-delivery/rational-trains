// @ts-check
// One state's issues by a phrase of their title, with GitHub's own count beside them (#2311): gh's list of a search says
// nothing of one cut short. Numbers and titles, no body.
import { answerOf, restPages } from './gh/pages.mjs';
import { fieldsOf } from './gh/twin-parts.mjs';
import { FIELDS } from './gh/twins/issue-view.mjs';

/** `keys` as gh's `--json` names them, `selection` as GraphQL does. @typedef {{ gh: (args: string[], input?: string, opts?: object) => any, keys: readonly string[], selection: string }} Asked */

/** GitHub's search answers 1,000 results at most. */
const PAGES = 10;
const PAGE = 100;
const NEWEST = ' sort:updated-desc';

/**
 * The search over REST in GraphQL's answer (#2293), every page unless `first` cuts it; a page GitHub marks incomplete is
 * unread, never a shorter list. Null where a field has no REST form.
 * @param {string} q @param {Asked['keys']} keys @param {number | undefined} first @returns {import('./gh/twin-parts.mjs').Compound | null}
 */
function twinOf(q, keys, first) {
  const read = fieldsOf(keys.join(','), FIELDS);
  const newest = q.endsWith(NEWEST);
  const url = `search/issues?q=${encodeURIComponent(newest ? q.slice(0, -NEWEST.length) : q)}${newest ? '&sort=updated&order=desc' : ''}&per_page=${first ?? PAGE}`;
  return read && {
    compound: (call) => {
      const pages = first === undefined ? restPages(call, url) : [answerOf(call(['api', url]), `the search ${q}`)];
      if (!pages.length || pages.some((p) => p?.incomplete_results !== false || !Array.isArray(p.items))) throw new Error(`the search ${q} was answered incomplete`);
      const items = pages.flatMap((p) => p.items).filter((i) => !i.pull_request).slice(0, first);
      const nodes = items.map((i) => ({ ...read(i), repository: { nameWithOwner: String(i.repository_url ?? '').replace(/^.*\/repos\//, '') } }));
      return JSON.stringify({ data: { search: { issueCount: pages[0].total_count, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
    },
  };
}

/** @param {Asked} asked @param {string} q @param {{ first?: number, after?: string | null }} [o] */
function page({ gh, keys, selection }, q, { first, after = null } = {}) {
  const query = `query { search(query: ${JSON.stringify(q)}, type: ISSUE, first: ${first ?? PAGE}${after ? `, after: ${JSON.stringify(after)}` : ''}) { issueCount pageInfo { hasNextPage endCursor } nodes { ... on Issue { ${selection} repository { nameWithOwner } } } } }`;
  const twin = after ? null : twinOf(q, keys, first);
  const found = answerOf(gh(['api', 'graphql', '-f', `query=${query}`], undefined, { twinOf: () => twin }), `the search ${q}`)?.data?.search;
  if (!Array.isArray(found?.nodes)) throw new Error(`the search ${q} was not answered`);
  return { count: Number(found.issueCount), next: found.pageInfo?.hasNextPage ? String(found.pageInfo.endCursor) : null, nodes: found.nodes.filter((/** @type {any} */ n) => n?.number) };
}

/** Every page; a count they did not reach, past GitHub's most results too, is unread. @param {Asked} asked @param {string} q @returns {any[]} */
function whole(asked, q) {
  const { count, next, nodes } = page(asked, q);
  for (let after = next, i = 1; after && i < PAGES; i += 1) {
    const more = page(asked, q, { after });
    nodes.push(...more.nodes);
    after = more.next;
  }
  if (!(new Set(nodes.map((/** @type {any} */ n) => n.number)).size >= count)) throw new Error(`the search ${q} was read only in part (${nodes.length} of ${Number.isFinite(count) ? count : 'no count'})`);
  return nodes;
}

/** GraphQL's node of each, `first` those updated last, else all. @param {Asked} asked @param {{ repo: string, state: string, title: string, first?: number }} o */
export function searched(asked, { repo, state, title, first }) {
  const q = `repo:${repo} is:issue is:${state} in:title "${title.replace(/["\\]/g, ' ')}"`;
  return first === undefined ? whole(asked, q) : page(asked, `${q}${NEWEST}`, { first }).nodes;
}
