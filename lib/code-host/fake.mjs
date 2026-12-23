// @ts-check
// An in-memory code host for tests (#1997): one world of pull requests, checks and releases, held to the same contract
// as the GitHub implementation; and an issue tracker (#2608) and the comments an approval may link (#2602).
import { createHash } from 'node:crypto';

import { noRunnerOf } from '../../ci/ci-status.mjs';
import { attempt, WRITES } from './port.mjs';

/** @typedef {import('./port.mjs').CodeHost} CodeHost */
/** @typedef {import('./port.mjs').Op} Op */
/** @typedef {import('./port.mjs').Registration} Registration */
/** @typedef {import('./port.mjs').Transport} Transport */
/** @typedef {import('../../ci/ci-status.mjs').Runner} Runner */
/** @typedef {{ path: string, previous?: string }} FakeFile */
/** @typedef {{ number: number, head: string, state: string, title: string, branch: string, base?: string, mergeCommit?: string | null, files?: FakeFile[] }} FakePr */
/**
 * A queued job (`conclusion: 'queued'`) asks for its runner by `labels`.
 * @typedef {{ name: string, state: 'passed' | 'failed' | 'pending' | 'not run', conclusion?: string, url?: string, workflow?: string, run?: number, attempt?: number | null, job?: number, labels?: string[] }} FakeCheck
 */
/**
 * `fail` makes an operation throw before it acts: `timeout` as a runner that stopped it at its limit, `error` as any other.
 * `runners.complete` false is a list that is not every runner the jobs could take. `graphql` is how GraphQL fails: `refused`
 * before it acts, as a rate limit, or `lost`, its answer gone after it acted; `transport` is what the host does then (#2289).
 * @typedef {{ transport?: Transport, graphql?: 'refused' | 'lost', prs?: FakePr[], checks?: Record<string, FakeCheck[]>, registrations?: Record<string, Registration>, runners?: { complete: boolean, list: Runner[] }, releases?: { tag: string, draft: boolean }[], fail?: Partial<Record<Op, 'timeout' | 'error'>> }} World
 */

const CONCLUSION = Object.freeze({ passed: 'success', failed: 'failure', pending: 'in_progress', 'not run': 'cancelled' });
const IDENTITY = /** @type {const} */ (['workflow', 'run', 'attempt', 'job']);

/** @param {FakeCheck} c @param {string} sha @param {World['runners']} runners */
function hostCheck(c, sha, runners) {
  const conclusion = c.conclusion ?? CONCLUSION[c.state];
  const noRunner = c.state === 'pending' && conclusion === 'queued' ? noRunnerOf(c.labels ?? [], runners?.complete ? runners.list : null) : null;
  return { name: c.name, sha, state: c.state, conclusion, url: c.url ?? '', ...Object.fromEntries(IDENTITY.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])), ...(noRunner ? { noRunner } : {}) };
}

/**
 * `world` is the host's own copy, which a test changes between two reads; `sent` is each request's operation and transport.
 * @param {World} world @returns {Readonly<CodeHost & { calls: unknown[][], sent: [Op, 'graphql' | 'rest'][], world: World }>}
 */
export function fakeHost(world = {}) {
  const w = structuredClone(world);
  /** @type {unknown[][]} */
  const calls = [];
  /** @type {[Op, 'graphql' | 'rest'][]} */
  const sent = [];
  /** @template T @param {Op} op @param {() => T} fn @returns {T} */
  const overTransport = (op, fn) => {
    const { transport = 'graphql-then-rest', graphql } = w;
    if (transport !== 'rest') {
      sent.push([op, 'graphql']);
      if (!graphql) return fn();
      const write = WRITES.includes(op);
      if (graphql === 'lost' && write) fn();
      if (transport === 'graphql' || (graphql === 'lost' && write)) throw Object.assign(new Error(`${op}: GraphQL ${graphql === 'lost' ? 'did not answer' : 'refused it'}`), { timedOut: graphql === 'lost' });
    }
    sent.push([op, 'rest']);
    return fn();
  };
  const find = (/** @type {number} */ pr) => {
    const found = (w.prs ?? []).find((p) => p.number === Number(pr));
    if (!found) throw new Error(`no pull request #${pr}`);
    return found;
  };
  /** @template T @param {Op} op @param {unknown[]} args @param {() => T} fn */
  const answer = (op, args, fn) => {
    calls.push([op, ...args]);
    return attempt(op, () => {
      const kind = w.fail?.[op];
      if (kind === 'timeout') throw Object.assign(new Error(`${op} did not finish in time and was stopped`), { timedOut: true });
      if (kind === 'error') throw new Error(`${op} failed`);
      return overTransport(op, fn);
    });
  };
  /** @param {FakePr} p @param {string} name @returns {string} */
  const valueOf = (p, name) => {
    switch (name) {
      case 'head':
        return p.head;
      case 'state':
        return p.state;
      case 'title':
        return p.title;
      case 'branch':
        return p.branch;
      case 'base':
        return p.base ?? '';
      case 'mergeCommit':
        return p.mergeCommit ?? '';
      default:
        throw new Error(`a pull request has no field ${name}`);
    }
  };
  return Object.freeze({
    calls,
    sent,
    world: w,
    field: (pr, name) => answer('field', [pr, name], () => valueOf(find(pr), name)),
    view: (pr) => answer('view', [pr], () => ({ head: find(pr).head, branch: find(pr).branch, title: find(pr).title })),
    openPrs: () => answer('openPrs', [], () => (w.prs ?? []).filter((p) => p.state === 'OPEN').map((p) => ({ number: p.number, title: p.title, branch: p.branch }))),
    files: (pr) => answer('files', [pr], () => (find(pr).files ?? []).flatMap((f) => [f.path, ...(f.previous ? [f.previous] : [])])),
    checks: (sha) => answer('checks', [sha], () => (w.checks?.[sha] ?? []).map((c) => hostCheck(c, sha, w.runners))),
    registration: (pr, sha) =>
      answer('registration', [pr, sha], () => {
        find(pr);
        return structuredClone(w.registrations?.[sha] ?? { state: /** @type {const} */ ('unknown'), producers: [], reason: `the world names no registration at ${sha.slice(0, 7)}` });
      }),
    releases: (repo) => answer('releases', [repo], () => (w.releases ?? []).map((r) => ({ tag: r.tag, draft: r.draft }))),
    setTitle: (pr, title) =>
      answer('setTitle', [pr, title], () => {
        find(pr).title = title;
        return null;
      }),
    merge: (pr, head) =>
      answer('merge', [pr, head], () => {
        const p = find(pr);
        if (p.state !== 'OPEN') throw new Error(`pull request #${pr} is ${p.state}`);
        if (p.head !== head) throw new Error(`pull request #${pr}'s head is ${p.head}, not ${head}`);
        p.state = 'MERGED';
        p.mergeCommit = createHash('sha1').update(`merge ${pr} ${head}`).digest('hex');
        return null;
      }),
  });
}

/** @typedef {{ number: number, url: string, state: 'OPEN' | 'CLOSED', body: string, title?: string }} FakeIssue */
/** `advisories` absent: a tracker with no such enrichment. @typedef {{ issues?: FakeIssue[], advisories?: import('./port.mjs').Advisory[], fail?: Partial<Record<import('./port.mjs').TrackerOp, string>> }} TrackerWorld */

/** @param {TrackerWorld} [world] @returns {Readonly<import('./port.mjs').IssueTracker & { calls: unknown[][], world: TrackerWorld & { issues: FakeIssue[] } }>} */
export function fakeTracker(world = {}) {
  const w = { ...structuredClone(world), issues: structuredClone(world.issues ?? []) };
  /** @type {unknown[][]} */
  const calls = [];
  /** @template T @param {import('./port.mjs').TrackerOp} op @param {unknown[]} args @param {() => T} fn */
  const answer = (op, args, fn) => {
    calls.push([op, ...args]);
    return attempt(op, () => {
      if (w.fail?.[op]) throw new Error(w.fail[op]);
      return fn();
    });
  };
  const refOf = (/** @type {FakeIssue} */ { number, url }) => ({ number, url });
  return Object.freeze({
    calls,
    world: w,
    openIssueWith: (marker) =>
      answer('openIssueWith', [marker], () => {
        const found = w.issues.find((i) => i.state === 'OPEN' && i.body.includes(marker));
        return found ? refOf(found) : null;
      }),
    createIssue: (issue) =>
      answer('createIssue', [issue], () => {
        const number = Math.max(0, ...w.issues.map((i) => i.number)) + 1;
        const made = { number, url: `https://tracker.example/issues/${number}`, state: /** @type {const} */ ('OPEN'), title: issue.title, body: issue.body };
        w.issues.push(made);
        return refOf(made);
      }),
    ...(w.advisories || w.fail?.advisories ? { advisories: async () => answer('advisories', [], () => w.advisories ?? []) } : {}),
  });
}

/** @param {{ comments?: Record<string, import('./port.mjs').Approval>, fail?: string }} [world] @returns {Readonly<import('./port.mjs').Approvals & { calls: string[] }>} */
export function fakeApprovals({ comments = {}, fail } = {}) {
  /** @type {string[]} */
  const calls = [];
  return Object.freeze({
    calls,
    approval: (ref) =>
      attempt('approval', () => {
        calls.push(ref);
        if (fail) throw new Error(fail);
        if (!/^https:\/\/tracker\.example\/issues\/\d+#comment-\d+$/.test(ref)) throw new Error('not a link to a comment of this repository');
        return comments[ref] ?? null;
      }),
  });
}
