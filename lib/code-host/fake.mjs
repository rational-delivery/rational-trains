// @ts-check
// An in-memory code host for tests (#1997): one world of pull requests, checks and releases, held to the same contract
// as the GitHub implementation.
import { createHash } from 'node:crypto';

import { noRunnerOf } from '../../ci/ci-status.mjs';
import { attempt } from './port.mjs';

/** @typedef {import('./port.mjs').CodeHost} CodeHost */
/** @typedef {import('./port.mjs').Op} Op */
/** @typedef {import('./port.mjs').Registration} Registration */
/** @typedef {import('../../ci/ci-status.mjs').Runner} Runner */
/** @typedef {{ path: string, previous?: string }} FakeFile */
/** @typedef {{ number: number, head: string, state: string, title: string, branch: string, base?: string, mergeCommit?: string | null, files?: FakeFile[] }} FakePr */
/**
 * A queued job (`conclusion: 'queued'`) asks for its runner by `labels`.
 * @typedef {{ name: string, state: 'passed' | 'failed' | 'pending' | 'not run', conclusion?: string, url?: string, workflow?: string, run?: number, attempt?: number | null, job?: number, labels?: string[] }} FakeCheck
 */
/**
 * `fail` makes an operation throw before it acts: `timeout` as a runner that stopped it at its limit, `error` as any other.
 * `runners.complete` false is a list that is not every runner the jobs could take.
 * @typedef {{ prs?: FakePr[], checks?: Record<string, FakeCheck[]>, registrations?: Record<string, Registration>, runners?: { complete: boolean, list: Runner[] }, releases?: { tag: string, draft: boolean }[], fail?: Partial<Record<Op, 'timeout' | 'error'>> }} World
 */

const CONCLUSION = Object.freeze({ passed: 'success', failed: 'failure', pending: 'in_progress', 'not run': 'cancelled' });
const IDENTITY = /** @type {const} */ (['workflow', 'run', 'attempt', 'job']);

/** @param {FakeCheck} c @param {string} sha @param {World['runners']} runners */
function hostCheck(c, sha, runners) {
  const conclusion = c.conclusion ?? CONCLUSION[c.state];
  const noRunner = c.state === 'pending' && conclusion === 'queued' ? noRunnerOf(c.labels ?? [], runners?.complete ? runners.list : null) : null;
  return { name: c.name, sha, state: c.state, conclusion, url: c.url ?? '', ...Object.fromEntries(IDENTITY.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])), ...(noRunner ? { noRunner } : {}) };
}

/** `world` is the host's own copy, which a test changes between two reads. @param {World} world @returns {Readonly<CodeHost & { calls: unknown[][], world: World }>} */
export function fakeHost(world = {}) {
  const w = structuredClone(world);
  /** @type {unknown[][]} */
  const calls = [];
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
      return fn();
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
