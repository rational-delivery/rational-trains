// @ts-check
// An in-memory issue tracker for tests (#2608, #2905), and the comments a recorded approval may link (#2602).
import { createHash } from 'node:crypto';

import { attempt } from '../port.mjs';
import { ACCOUNT, answering, AT, commentary, picked, rowOf, ticking } from './answers.mjs';
import { bodyAt, edited, historyOf } from './revisions.mjs';

/** @typedef {import('../port.mjs').IssueTracker} IssueTracker */
/** @typedef {import('../port.mjs').Issue} Issue */
/** @typedef {{ number: number, url: string, state: 'OPEN' | 'CLOSED', body: string, comments?: import('../port.mjs').Comment[], pinned?: boolean } & Partial<Issue> & Partial<import('./revisions.mjs').Edited>} FakeIssue `bodyRevision` null: this one's is not to be had */
/** @typedef {import('../port.mjs').Discussion & { category: string, comments?: import('../port.mjs').Comment[] }} FakeDiscussion */
/**
 * `cars` by their train; `approvals` by the reference that names each; `advisories` absent: a tracker with no such
 * enrichment; `discussions` absent with `lacks` naming their operations: a tracker with none.
 * @typedef {{ issues?: FakeIssue[], cars?: Record<number, number[]>, labels?: import('../port.mjs').Label[], milestones?: import('../port.mjs').Milestone[], account?: import('../port.mjs').Account, approvals?: Record<string, import('../port.mjs').Approval>, discussions?: FakeDiscussion[], categories?: string[], board?: import('../port.mjs').Board, advisories?: import('../port.mjs').Advisory[] } & import('./answers.mjs').Faults} TrackerWorld
 */
/** @typedef {TrackerWorld & { issues: FakeIssue[] }} OwnWorld */
/** @typedef {{ w: OwnWorld, answer: import('./answers.mjs').Answer, now: () => string, login: string }} Over */

const LOGIN = /^[a-z0-9][a-z0-9-]*$/i;

/** @param {string} body */
const tokenOf = (body) => createHash('sha256').update(body).digest('hex').slice(0, 16);

/** The issue whole, its body's token made from the body, as a host with no edit history makes it. @param {FakeIssue} i @returns {Issue} */
const issueOf = (i) => ({ title: '', labels: [], milestone: null, author: null, createdAt: AT, updatedAt: AT, closedAt: null, ...i, bodyRevision: i.bodyRevision === null ? null : tokenOf(i.body) });

/** @param {Issue} i @param {import('../port.mjs').IssueFilter} filter */
const matches = (i, { state, labels = [], author = i.author ?? undefined, title = '', text = '' }) =>
  (state === 'all' || i.state === state.toUpperCase()) && labels.every((l) => i.labels.includes(l)) && (i.author ?? undefined) === author && i.title.toLowerCase().includes(title.toLowerCase()) && `${i.title}\n${i.body}`.includes(text);

/** @param {{ number: number, url: string }} row @returns {import('../port.mjs').IssueRef} */
const refOf = ({ number, url }) => ({ number, url });

/** @param {readonly { number: number }[]} rows */
const nextOf = (rows) => Math.max(0, ...rows.map((r) => r.number)) + 1;

/** @param {Over} o @returns {Pick<IssueTracker, 'openIssueWith' | 'issue' | 'issues' | 'issuesOf' | 'carsOf' | 'withCars' | 'trainOf' | 'carIssue' | 'comments' | 'approval' | 'revisions' | 'bodiesAt' | 'labels' | 'milestones' | 'account' | 'identity'>} */
const reads = ({ w, answer }) => {
  const find = (/** @type {number} */ n) => rowOf(w.issues, n, 'issue');
  const one = (/** @type {number} */ n, /** @type {readonly (keyof Issue)[]} */ fields) => {
    const i = w.issues.find((x) => x.number === Number(n));
    return /** @type {any} */ (i ? picked(issueOf(i), fields) : null);
  };
  const carsOf = (/** @type {number} */ train, /** @type {readonly (keyof Issue)[]} */ fields) => (w.cars?.[train] ?? []).map((n) => picked(issueOf(find(n)), fields));
  const trainOf = (/** @type {number} */ car) => Number(Object.entries(w.cars ?? {}).find(([, cars]) => cars.includes(car))?.[0]) || null;
  return {
    openIssueWith: (marker) =>
      answer('openIssueWith', [marker], () => {
        const found = w.issues.find((i) => i.state === 'OPEN' && i.body.includes(marker));
        return found ? refOf(found) : null;
      }),
    issue: (n, fields) => answer('issue', [n, fields], () => one(n, fields)),
    issues: (filter, fields) => answer('issues', [filter, fields], () => w.issues.map(issueOf).filter((i) => matches(i, filter)).sort((a, b) => b.number - a.number).slice(0, filter.limit).map((i) => picked(i, fields))),
    issuesOf: (numbers, fields) => answer('issuesOf', [numbers, fields], () => numbers.map((n) => ({ ok: /** @type {const} */ (true), value: one(n, fields) }))),
    carsOf: (train, fields) => answer('carsOf', [train, fields], () => (find(train), /** @type {any} */ (carsOf(train, fields)))),
    withCars: (train, fields, carFields) => answer('withCars', [train, fields, carFields], () => ({ issue: picked(issueOf(find(train)), fields), cars: /** @type {any} */ (carsOf(train, carFields)) })),
    trainOf: (car) => answer('trainOf', [car], () => (find(car), trainOf(car))),
    carIssue: (n) =>
      answer('carIssue', [n], () => {
        const issue = one(n, ['number', 'url', 'createdAt', 'body']);
        const train = issue && trainOf(Number(n));
        return issue && { ...issue, train: train ? picked(find(train), ['number', 'body']) : null };
      }),
    comments: (n) => answer('comments', [n], () => find(n).comments ?? []),
    approval: (ref) =>
      answer('approval', [ref], () => {
        if (!/^https:\/\/tracker\.example\/issues\/\d+#comment-\d+$/.test(ref)) throw new Error('not a link to a comment of this repository');
        return w.approvals?.[ref] ?? null;
      }),
    revisions: (n, page) => answer('revisions', [n, page], () => historyOf({ ...issueOf(find(n)), history: find(n).history }, page)),
    bodiesAt: (numbers, at) => answer('bodiesAt', [numbers, at], () => numbers.map((n) => attempt('bodiesAt', () => bodyAt({ ...issueOf(find(n)), history: find(n).history }, at)))),
    labels: () => answer('labels', [], () => w.labels ?? []),
    milestones: () => answer('milestones', [], () => w.milestones ?? []),
    account: () => answer('account', [], () => w.account ?? ACCOUNT),
    identity: (name) => answer('identity', [name], () => (LOGIN.test(name.replace(/^@/, '')) ? name.replace(/^@/, '').toLowerCase() : null)),
  };
};

/** @param {Over} o @returns {Pick<IssueTracker, 'createIssue' | 'editIssue' | 'closeIssue' | 'pinIssue' | 'comment' | 'editComment' | 'deleteComment' | 'createLabel' | 'link'>} */
const writes = ({ w, answer, now, login }) => {
  const said = commentary({ rows: () => w.issues, login, now });
  /** Every write is activity; only a new body is an edit of it. */
  const touched = (/** @type {number} */ n) => Object.assign(rowOf(w.issues, n, 'issue'), { updatedAt: now() });
  return {
    createIssue: (issue) =>
      answer('createIssue', [issue], () => {
        const { title, body, labels = [], milestone = null, kind, priority, side } = issue;
        const [number, at] = [nextOf(w.issues), now()];
        const made = { number, url: `https://tracker.example/issues/${number}`, state: /** @type {const} */ ('OPEN'), title, body, labels: [kind, priority, side, ...labels].filter((l) => l !== undefined), milestone, author: login, createdAt: at, updatedAt: at };
        w.issues.push(made);
        return refOf(made);
      }),
    editIssue: (n, change) =>
      answer('editIssue', [n, change], () => {
        const issue = touched(n);
        const { title = issue.title, body = issue.body, addLabels = [], removeLabels = [], milestone = issue.milestone } = change;
        if (body !== issue.body) edited(issue, { body, author: login, at: issue.updatedAt });
        Object.assign(issue, { title, milestone, labels: [...new Set([...(issue.labels ?? []), ...addLabels])].filter((l) => !removeLabels.includes(l)) });
        return null;
      }),
    closeIssue: (n, reason, comment) =>
      answer('closeIssue', [n, reason, comment], () => {
        const issue = touched(n);
        if (comment !== undefined) said.add(issue, comment);
        Object.assign(issue, { state: 'CLOSED', closedAt: issue.updatedAt });
        return null;
      }),
    pinIssue: (n) => answer('pinIssue', [n], () => (Object.assign(touched(n), { pinned: true }), null)),
    comment: (n, body) => answer('comment', [n, body], () => said.add(touched(n), body)),
    editComment: (id, body) => answer('editComment', [id, body], () => said.edit(id, body)),
    deleteComment: (id) => answer('deleteComment', [id], () => said.remove(id)),
    createLabel: (label) => answer('createLabel', [label], () => ((w.labels ??= []).push(label), null)),
    link: (train, car) =>
      answer('link', [train, car], () => {
        for (const n of [train, car]) touched(n);
        const others = Object.fromEntries(Object.entries(w.cars ?? {}).map(([t, cars]) => [t, cars.filter((c) => c !== car)]));
        w.cars = { ...others, [train]: [...(others[train] ?? []), car] };
        return null;
      }),
  };
};

/** @param {Over} o @returns {Pick<IssueTracker, 'discussion' | 'discussionComments' | 'discussionCategories' | 'createDiscussion' | 'editDiscussion' | 'commentDiscussion'>} */
const discussions = ({ w, answer, now, login }) => {
  const said = commentary({ kind: 'discussion-comment', rows: () => w.discussions ?? [], login, now });
  const find = (/** @type {number} */ n) => rowOf(w.discussions, n, 'Discussion');
  return {
    discussion: (n) =>
      answer('discussion', [n], () => {
        const d = w.discussions?.find((x) => x.number === n);
        return d ? picked(d, ['number', 'title', 'body', 'url', 'updatedAt']) : null;
      }),
    discussionComments: (n) => answer('discussionComments', [n], () => find(n).comments ?? []),
    discussionCategories: () => answer('discussionCategories', [], () => w.categories ?? []),
    createDiscussion: (discussion) =>
      answer('createDiscussion', [discussion], () => {
        if (!w.categories?.includes(discussion.category)) throw new Error(`no category ${discussion.category}`);
        const number = nextOf(w.discussions ?? []);
        const made = { ...discussion, number, url: `https://tracker.example/discussions/${number}`, updatedAt: now() };
        (w.discussions ??= []).push(made);
        return refOf(made);
      }),
    editDiscussion: (n, body) => answer('editDiscussion', [n, body], () => (Object.assign(find(n), { body, updatedAt: now() }), null)),
    commentDiscussion: (n, body) => answer('commentDiscussion', [n, body], () => said.add(find(n), body)),
  };
};

/** @param {TrackerWorld} [world] @returns {Readonly<IssueTracker & { calls: unknown[][], world: OwnWorld }>} */
export function fakeTracker(world = {}) {
  /** @type {OwnWorld} */
  const w = { ...structuredClone(world), issues: structuredClone(world.issues ?? []) };
  const { calls, answer } = answering(w);
  /** @type {Over} */
  const over = { w, answer, now: ticking(), login: w.account?.login ?? ACCOUNT.login };
  return Object.freeze({
    calls,
    world: w,
    board: w.board ?? null,
    ...reads(over),
    ...writes(over),
    ...discussions(over),
    ...(w.advisories || w.fail?.advisories ? { advisories: async () => answer('advisories', [], () => w.advisories ?? []) } : {}),
  });
}

/** @param {{ comments?: TrackerWorld['approvals'], fail?: string }} [world] */
export const fakeApprovals = ({ comments, fail } = {}) => fakeTracker({ approvals: comments, ...(fail ? { fail: { approval: fail } } : {}) });
