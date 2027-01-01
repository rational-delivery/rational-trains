// @ts-check
// A car's pull request on GitHub as the journal reads it (#2917): with its commits and the issues it closes, those merged
// into a train's branch, and their files. Each is the `gh` call the journal's tools made, with its REST form.
import { config } from '../../config.mjs';
import { attempt } from '../port.mjs';
import { readBatch } from './batch.mjs';
import { answerOf } from './gh/pages.mjs';
import { need, readPages } from './gh/twin-parts.mjs';
import { linesOf } from './repo.mjs';
import { isAbsent } from './tracker.mjs';

/** @typedef {import('../port.mjs').CodeHost} CodeHost */
/** @typedef {import('./gh/twin-parts.mjs').Compound} Compound */
/** @typedef {(args: string[], input?: string, opts?: object) => any} Gh */

const PR = `query($owner: String!, $name: String!, $pr: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pr) {
      number title state url createdAt mergedAt headRefName headRefOid baseRefName
      mergeCommit { oid }
      closingIssuesReferences(first: 20) { nodes { number url createdAt body parent { number body } } }
      commits(first: 100) { nodes { commit { oid committedDate } } }
    }
  }
}`;

const ISSUE = `query($owner: String!, $name: String!, $issue: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $issue) { number url createdAt body parent { number body } } }
}`;

const MERGED = `query($owner: String!, $name: String!, $base: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(baseRefName: $base, states: MERGED, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { number title headRefName createdAt closingIssuesReferences(first: 20) { nodes { number parent { number } } } }
    }
  }
}`;

const FILES_FIRST = 100;
const BATCH = 25;
/** GraphQL's and REST's words for a file's change; any other, a copy's too, is `modified`, as the train's marks have always read it. @type {Readonly<Record<string, import('../port.mjs').Change['change']>>} */
const CHANGE = Object.freeze({ ADDED: 'added', DELETED: 'removed', RENAMED: 'renamed', added: 'added', removed: 'removed', renamed: 'renamed' });

const KEYWORD = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#([1-9]\d{0,9})\b/gi;

/** #2296: the issues a body names by a closing keyword, which only GraphQL confirms: candidates, never a car. @param {unknown} body */
const namedIn = (body) => [...new Set([...String(body ?? '').matchAll(KEYWORD)].map((m) => Number(m[1])))];

/** A REST pull request in PR's names; closingIssuesReferences stays unread, REST has none (#2296). @param {any} r */
const restPrNode = (r) => ({
  number: need(r.number, 'number'),
  title: need(r.title, 'title'),
  state: need(r.merged_at, 'merged_at') ? 'MERGED' : String(need(r.state, 'state')).toUpperCase(),
  url: r.html_url ?? null,
  createdAt: need(r.created_at, 'created_at'),
  mergedAt: r.merged_at,
  headRefName: need(r.head?.ref, 'head.ref'),
  headRefOid: r.head?.sha ?? null,
  baseRefName: r.base?.ref ?? null,
  mergeCommit: r.merged_at ? { oid: need(r.merge_commit_sha, 'merge_commit_sha') } : null,
  named: namedIn(r.body),
});

const answered = (/** @type {object} */ repository) => JSON.stringify({ data: { repository } });

/** PR over REST: the pull request and its first 100 commits. @param {string} base @param {number} pr @returns {Compound} */
const prTwin = (base, pr) => ({
  compound: (call) => {
    const node = restPrNode(JSON.parse(call(['api', `${base}/pulls/${pr}`])));
    const commits = JSON.parse(call(['api', `${base}/pulls/${pr}/commits?per_page=100`]));
    if (!Array.isArray(commits)) return null;
    return answered({ pullRequest: { ...node, commits: { nodes: commits.map((c) => ({ commit: { oid: c.sha, committedDate: need(c.commit?.committer?.date, 'commit.committer.date') } })) } } });
  },
});

/** ISSUE over REST, its parent's body read too; null for a pull request's number or an answer without the parent field. @param {string} base @param {number} n @returns {Compound} */
const issueTwin = (base, n) => ({
  compound: (call) => {
    const issue = JSON.parse(call(['api', `${base}/issues/${n}`]));
    if (issue.pull_request || issue.parent_issue_url === undefined) return null;
    const up = Number(/\/issues\/(\d+)$/.exec(String(issue.parent_issue_url ?? ''))?.[1]);
    const parent = up ? JSON.parse(call(['api', `${base}/issues/${up}`])) : null;
    return answered({ issue: { number: issue.number, url: issue.html_url, createdAt: issue.created_at, body: issue.body ?? '', parent: parent && { number: parent.number, body: parent.body ?? '' } } });
  },
});

/** #2296: MERGED over REST, every page as one, merged ones only. @param {string} at @param {string} branch @returns {Compound} */
const mergedTwin = (at, branch) => ({
  compound: (call) => {
    const merged = readPages(call, `${at}/pulls?base=${encodeURIComponent(branch)}&state=all&per_page=100`, (page) => (Array.isArray(page) ? page.filter((r) => need(r.merged_at, 'merged_at')) : null));
    return merged && answered({ pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: merged.map(restPrNode) } });
  },
});

/** @param {any} i @returns {import('../port.mjs').CarIssue} */
const issueOf = (i) => ({ number: i.number, url: i.url, createdAt: i.createdAt, body: i.body, train: i.parent ? { number: i.parent.number, body: i.parent.body } : null });

/** @template T @param {any} node @param {(issue: any) => T} of @returns {import('../port.mjs').Closes<T>} */
const closesOf = (node, of) => (node.closingIssuesReferences?.nodes ? { issues: node.closingIssuesReferences.nodes.map(of), named: [] } : { issues: null, named: node.named ?? [] });

/** @param {string} repo owner/name @param {string} query @param {string[]} more */
function asked(repo, query, more) {
  const [owner, name] = repo.split('/');
  return ['api', 'graphql', '-f', `query=${query}`, '-F', `owner=${owner}`, '-F', `name=${name}`, ...more];
}

/** An issue with its train, null where GitHub has none of that number. @param {{ gh: Gh, repo: string }} o @param {number} n */
export function readCarIssue({ gh, repo }, n) {
  try {
    const found = answerOf(gh(asked(repo, ISSUE, ['-F', `issue=${Number(n)}`]), undefined, { twinOf: () => issueTwin(`repos/${repo}`, Number(n)) }), `#${n}`)?.data?.repository?.issue;
    return found ? issueOf(found) : null;
  } catch (error) {
    if (isAbsent(error)) return null;
    throw error;
  }
}

/** @typedef {(args: string[], opts?: { twinOf?: () => Compound }) => string} Run */

/** @param {Run} run @param {string} repo @param {number} pr @returns {import('../port.mjs').CarPr | null} */
function readCarPr(run, repo, pr) {
  const node = answerOf(run(asked(repo, PR, ['-F', `pr=${pr}`]), { twinOf: () => prTwin(`repos/${repo}`, pr) }), `#${pr}`)?.data?.repository?.pullRequest;
  if (!node) return null;
  return {
    ...{ number: node.number, title: node.title, state: node.state, url: node.url, createdAt: node.createdAt, mergedAt: node.mergedAt },
    ...{ branch: node.headRefName, head: node.headRefOid, base: node.baseRefName, mergeCommit: node.mergeCommit?.oid ?? null },
    closes: closesOf(node, issueOf),
    commits: (node.commits?.nodes ?? []).map((/** @type {any} */ c) => ({ sha: c.commit.oid, committedAt: c.commit.committedDate })),
  };
}

/** A page the REST form answered holds the whole list, its links unread: a link an earlier page gave stays (#2296). @param {Run} run @param {string} repo @param {string} base */
function readMerged(run, repo, base) {
  /** @type {Map<number, import('../port.mjs').MergedCarPr>} */
  const found = new Map();
  for (let after = /** @type {string | null} */ (''); after !== null; ) {
    const args = asked(repo, MERGED, ['-f', `base=${base}`, ...(after ? ['-f', `after=${after}`] : [])]);
    const page = answerOf(run(args, { twinOf: () => mergedTwin(`repos/${repo}`, base) }), `the PRs merged into ${base}`)?.data?.repository?.pullRequests;
    if (!page) throw new Error(`the PRs merged into ${base} could not be read`);
    for (const n of page.nodes ?? []) {
      const seen = found.get(n.number)?.closes;
      const closes = seen?.issues?.length ? seen : closesOf(n, (i) => ({ number: i.number, train: i.parent?.number ?? null }));
      found.set(n.number, { number: n.number, title: n.title, branch: n.headRefName, createdAt: n.createdAt, closes });
    }
    after = page.pageInfo?.hasNextPage ? (page.pageInfo.endCursor ?? null) : null;
  }
  return [...found.values()];
}

/** The files of one of a batch, read apart where they are more than its page. @param {Run} run @param {string} repo @param {number} n @param {any} files */
function pathsIn(run, repo, n, files) {
  if (files.totalCount <= files.nodes.length) return files.nodes.map((/** @type {any} */ f) => ({ path: f.path, change: CHANGE[f.changeType] ?? 'modified' }));
  const rows = linesOf(run(['api', '--paginate', `repos/${repo}/pulls/${n}/files?per_page=100`, '--jq', '.[] | [.status, .filename] | @tsv'])).map((l) => l.split('\t'));
  if (rows.length < files.totalCount) throw new Error(`PR #${n}: ${rows.length} of its ${files.totalCount} files read`);
  return rows.map(([status, path]) => ({ path, change: CHANGE[status] ?? 'modified' }));
}

/** @param {Run} run @param {string} repo @param {readonly number[]} chunk @returns {import('../port.mjs').PrPaths[]} */
function readPaths(run, repo, chunk) {
  const [owner, name] = repo.split('/');
  const parts = chunk.map((n) => `p${n}: pullRequest(number: ${n}) { merged mergedAt baseRefName files(first: ${FILES_FIRST}) { totalCount nodes { path changeType } } }`);
  const r = readBatch(parts.join(' '), { gh: (args, _input, opts) => run(args, opts), repo: { owner, name } });
  const found = r?.data?.repository;
  if (r?.errors?.length || !found) throw new Error(`the train's PRs could not be read (${r?.errors?.[0]?.message ?? 'no answer'})`);
  return chunk.map((n) => {
    const pr = found[`p${n}`];
    if (!pr?.files) throw new Error(`PR #${n} could not be read`);
    return { number: n, merged: pr.merged === true, mergedAt: pr.mergedAt ?? null, base: pr.baseRefName ?? null, files: pr.merged ? pathsIn(run, repo, n, pr.files) : [] };
  });
}

/** @param {{ run: Run }} o @param {string | undefined} named owner/name @returns {Pick<CodeHost, 'carPr' | 'carPrs' | 'pathsOf' | 'prsSaying'>} */
export function carPrReads({ run }, named) {
  const repo = () => named ?? config().repo;
  return {
    carPr: (n) => attempt('carPr', () => readCarPr(run, repo(), Number(n))),
    carPrs: (base) => attempt('carPrs', () => readMerged(run, repo(), base)),
    pathsOf: (prs) => attempt('pathsOf', () => Array.from({ length: Math.ceil(prs.length / BATCH) }, (_, i) => readPaths(run, repo(), prs.slice(i * BATCH, (i + 1) * BATCH))).flat()),
    prsSaying: (words, limit) =>
      attempt('prsSaying', () => JSON.parse(run(['search', 'prs', '--repo', repo(), `"${words}" in:comments`, '--json', 'number', '--limit', String(limit)])).map((/** @type {any} */ p) => Number(p.number)).sort((/** @type {number} */ a, /** @type {number} */ b) => a - b)),
  };
}
