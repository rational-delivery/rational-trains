// @ts-check
// The go's evidence on GitHub (#2910): a body's edits, and bodies as they stood at a moment. GraphQL alone (#2294): REST
// keeps no revision, so what GraphQL did not give is refused, never answered with the body of now.
import { attempt } from '../port.mjs';
import { readBatch } from './batch.mjs';
import { answerOf } from './gh/pages.mjs';
import { loginOf } from './tracker.mjs';

/** @typedef {import('../port.mjs').IssueTracker} IssueTracker */

/** The edits of each issue a batch reads; a moment before the oldest of them is refused. */
const EDITS = 30;

/** @param {any} e @returns {import('../port.mjs').Revision} */
const revisionOf = (e) => ({ id: e.id, at: e.editedAt, writtenAt: e.updatedAt ?? e.editedAt, author: loginOf(e.editor), body: e.diff ?? null });

/** @param {any} pageInfo @returns {string | null} */
function nextOf(pageInfo) {
  if (!pageInfo?.hasNextPage) return null;
  if (!pageInfo.endCursor) throw new Error('the next page of the edits has no cursor');
  return pageInfo.endCursor;
}

/** @param {any} issue @param {number} n @param {string} at */
function bodyAt(issue, n, at) {
  const [t, opened] = [Date.parse(at), Date.parse(issue?.createdAt)];
  if (opened > t) return null;
  const unmoved = !issue?.lastEditedAt || Date.parse(issue.lastEditedAt) <= t;
  const body = unmoved ? (issue?.body ?? '') : issue.userContentEdits?.nodes?.find((/** @type {any} */ e) => Date.parse(e.editedAt) <= t)?.diff;
  if (!(opened <= t) || body == null) throw new Error(`#${n} as it stood at ${at} could not be read`);
  return body;
}

/** @param {import('./tracker.mjs').Over} o @returns {Pick<IssueTracker, 'revisions' | 'bodiesAt'>} */
export function githubRevisions({ gh, repo }) {
  const [owner, name] = repo.split('/');
  return {
    revisions: (n, { first = 25, after = null } = {}) =>
      attempt('revisions', () => {
        const edits = `userContentEdits(first: ${Number(first)}${after ? `, after: ${JSON.stringify(after)}` : ''}) { pageInfo { hasNextPage endCursor } nodes { id editedAt updatedAt editor { __typename login } diff } }`;
        const query = `query { repository(owner: "${owner}", name: "${name}") { issue(number: ${Number(n)}) { createdAt author { __typename login } body ${edits} } } }`;
        const issue = answerOf(gh(['api', 'graphql', '-f', `query=${query}`]), `#${n}'s edits`)?.data?.repository?.issue;
        const { nodes, pageInfo } = issue?.userContentEdits ?? {};
        if (!Array.isArray(nodes)) throw new Error(`#${n}'s edits could not be read`);
        return { createdAt: issue.createdAt, author: loginOf(issue.author), body: issue.body, revisions: nodes.map(revisionOf), next: nextOf(pageInfo) };
      }),
    // An answer in part fails whole, so a go is read again and never recorded as one whose plan is lost.
    bodiesAt: (numbers, at) =>
      attempt('bodiesAt', () => {
        if (!numbers.length) return [];
        const asked = numbers.map((n) => `i${Number(n)}: issue(number: ${Number(n)}) { createdAt lastEditedAt body userContentEdits(first: ${EDITS}) { nodes { editedAt diff } } }`);
        const found = readBatch(asked.join(' '), { gh, repo: { owner, name } })?.data?.repository;
        if (!found) throw new Error("the cars' bodies could not be read");
        return numbers.map((n) => attempt('bodiesAt', () => bodyAt(found[`i${Number(n)}`], n, at)));
      }),
  };
}
