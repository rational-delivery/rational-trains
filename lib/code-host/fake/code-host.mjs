// @ts-check
// An in-memory code host for tests (#1997, #2905): one world of pull requests, commits, releases and files, held to the same
// contract as the GitHub implementation.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { issueOfBranch } from '../../car-issue.mjs';
import { WRITES } from '../port.mjs';
import { ACCOUNT, answering, AT, commentary, picked, rowOf, ticking } from './answers.mjs';

/** @typedef {import('../port.mjs').CodeHost} CodeHost */
/** @typedef {import('../port.mjs').Pr} Pr */
/** @typedef {import('../port.mjs').ReleaseView} ReleaseView */
/** @typedef {{ path: string, previous?: string } & Partial<Omit<import('../port.mjs').Change, 'path' | 'previous'>>} FakeFile */
/** @typedef {{ number: number, head: string, state: string, title: string, branch: string, mergeCommit?: string | null, files?: FakeFile[], commits?: import('../port.mjs').Commit[], comments?: import('../port.mjs').Comment[], closes?: number[], links?: import('../port.mjs').CarIssue[] | null, fork?: boolean } & Partial<Omit<Pr, 'state' | 'files'>>} FakePr `links` the issues it closes as `carPr` gives them, null: not read; unset, made of `closes` */
/** `assets` by name, each its text. @typedef {{ tag: string, draft: boolean, assets?: Record<string, string> } & Partial<Omit<ReleaseView, 'assets'>>} FakeRelease */
/** `commits`, `changed`, `trees` (a file's text by its path) by the ref or SHA asked, `ahead` by `base...head`. @typedef {{ commits?: Record<string, import('../port.mjs').Commit>, changed?: Record<string, import('../port.mjs').Change[]>, trees?: Record<string, Record<string, string>>, ahead?: Record<string, number>, pushes?: Record<string, import('../port.mjs').Push[]>, statuses?: Record<string, import('../port.mjs').CommitStatus[]>, tags?: string[] }} Refs */
/**
 * `graphql` is how GraphQL fails: `refused` before it acts, as a rate limit, or `lost`, its answer gone after it acted;
 * `transport` is what the host does then (#2289).
 * @typedef {{ transport?: import('../port.mjs').Transport, graphql?: 'refused' | 'lost', prs?: FakePr[], releases?: FakeRelease[], repository?: import('../port.mjs').Repository, collaborators?: string[], account?: import('../port.mjs').Account, starred?: boolean, limits?: import('../port.mjs').HostLimit[], budget?: import('../port.mjs').Budget } & Refs & import('./answers.mjs').Faults} World
 */

const HOST = 'https://code.example/owner/name';
/** @type {import('../port.mjs').Repository} */
const REPOSITORY = Object.freeze({ owner: 'owner', name: 'name', url: HOST, visibility: 'private', ownedBy: 'person' });

/** @param {FakePr} p @returns {Pr} */
const prOf = (p) => /** @type {Pr} */ ({ body: '', draft: false, base: '', baseHead: '', mergeCommit: null, url: `${HOST}/pull/${p.number}`, createdAt: AT, updatedAt: AT, closedAt: null, mergedAt: null, ...p, files: (p.files ?? []).slice(0, 100).map(({ path: at, additions = 0, deletions = 0 }) => ({ path: at, additions, deletions })) });

/** @param {FakeRelease} r @returns {ReleaseView} */
const releaseOf = ({ assets = {}, ...r }) => ({ url: `${HOST}/releases/${r.tag}`, publishedAt: r.draft ? null : AT, immutable: true, ...r, assets: Object.keys(assets) });

/** @param {World} w @param {string} tag @returns {FakeRelease} */
function releaseIn(w, tag) {
  const found = w.releases?.find((r) => r.tag === tag);
  if (!found) throw new Error(`no release ${tag}`);
  return found;
}

/** GraphQL first or REST, as the world's transport orders a call (#2289); `sent` is each request. @param {World} w @param {[import('../port.mjs').Op, 'graphql' | 'rest'][]} sent */
const overTransport = (w, sent) => (/** @type {any} */ op, /** @type {() => any} */ fn) => {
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

/** @param {World} w @param {import('../port.mjs').PrFilter} filter */
const prsWhere = (w, { state, branch, base, limit, own }) =>
  (w.prs ?? [])
    .filter((p) => (state === 'all' || p.state === state.toUpperCase()) && (branch ?? p.branch) === p.branch && (base ?? p.base) === p.base && !(own && p.fork))
    .sort((a, b) => b.number - a.number)
    .slice(0, limit);

/** A folder's entries among a tree's paths. @param {Record<string, string>} tree @param {string} folder */
function entriesOf(tree, folder) {
  const under = Object.keys(tree).filter((p) => p.startsWith(`${folder}/`));
  return under.length ? [...new Set(under.map((p) => p.slice(folder.length + 1).split('/')[0]))] : null;
}

/** @typedef {{ w: World, answer: import('./answers.mjs').Answer, find: (pr: number) => FakePr }} Over */

/** @param {FakePr} p @returns {import('../port.mjs').Closes<import('../port.mjs').CarIssue>} */
function closesOf({ closes = [], links = closes.map((number) => ({ number, url: `https://tracker.example/issues/${number}`, createdAt: AT, body: '', train: null })) }) {
  return links ? { issues: links, named: [] } : { issues: null, named: closes };
}

/** @param {FakePr} p @returns {import('../port.mjs').MergedCarPr} */
function mergedOf(p) {
  const { issues, named } = closesOf(p);
  return { ...picked(prOf(p), ['number', 'title', 'branch', 'createdAt']), closes: { issues: issues && issues.map((i) => ({ number: i.number, train: i.train?.number ?? null })), named } };
}

const CAR_PR = /** @type {const} */ (['number', 'title', 'state', 'url', 'createdAt', 'mergedAt', 'branch', 'head', 'base', 'mergeCommit']);

/** @param {Over} o @returns {Pick<CodeHost, 'carPr' | 'carPrs' | 'pathsOf' | 'prsSaying'>} */
const carPrReads = ({ w, answer, find }) => ({
  carPr: (n) =>
    answer('carPr', [n], () => {
      const p = w.prs?.find((x) => x.number === Number(n));
      return p ? { ...picked(prOf(p), CAR_PR), closes: closesOf(p), commits: (p.commits ?? []).slice(0, 100).map(({ sha, committedAt }) => ({ sha, committedAt })) } : null;
    }),
  carPrs: (base) => answer('carPrs', [base], () => prsWhere(w, { state: 'merged', base }).map(mergedOf)),
  pathsOf: (prs) =>
    answer('pathsOf', [prs], () =>
      prs.map((n) => {
        const { state, mergedAt = null, base = '', files = [] } = find(n);
        const merged = state === 'MERGED';
        return { number: n, merged, mergedAt, base, files: merged ? files.map((f) => ({ path: f.path, change: f.change ?? (f.previous ? /** @type {const} */ ('renamed') : /** @type {const} */ ('modified')) })) : [] };
      }),
    ),
  prsSaying: (words, limit) => answer('prsSaying', [words, limit], () => (w.prs ?? []).filter((p) => p.comments?.some((c) => c.body.includes(words))).map((p) => p.number).sort((a, b) => a - b).slice(0, limit)),
});

/** @param {Over} o */
const queueReads = ({ w, answer, find }) => ({
  field: (/** @type {number} */ pr, /** @type {import('../port.mjs').Field} */ name) =>
    answer('field', [pr, name], () => {
      const p = find(pr);
      const of = { head: p.head, state: p.state, title: p.title, branch: p.branch, base: p.base ?? '', mergeCommit: p.mergeCommit ?? '' };
      if (!Object.hasOwn(of, name)) throw new Error(`a pull request has no field ${name}`);
      return of[name];
    }),
  view: (/** @type {number} */ pr) => answer('view', [pr], () => picked(prOf(find(pr)), ['head', 'branch', 'title'])),
  openPrs: () => answer('openPrs', [], () => (w.prs ?? []).filter((p) => p.state === 'OPEN' && !p.fork).map((p) => picked(prOf(p), ['number', 'title', 'branch']))),
  files: (/** @type {number} */ pr) => answer('files', [pr], () => (find(pr).files ?? []).flatMap((f) => [f.path, ...(f.previous ? [f.previous] : [])])),
  releases: (/** @type {string} */ repo) => answer('releases', [repo], () => (w.releases ?? []).map((r) => ({ tag: r.tag, draft: r.draft }))),
});

/** @param {Over} o @returns {Pick<CodeHost, 'pr' | 'prs' | 'prsOf' | 'carOf' | 'changes' | 'commits' | 'comments'>} */
const prReads = ({ w, answer, find }) => {
  const one = (/** @type {number} */ n, /** @type {readonly (keyof Pr)[]} */ fields) => {
    const p = w.prs?.find((x) => x.number === Number(n));
    return /** @type {any} */ (p ? picked(prOf(p), fields) : null);
  };
  return {
    pr: (n, fields) => answer('pr', [n, fields], () => one(n, fields)),
    prs: (filter, fields) => answer('prs', [filter, fields], () => prsWhere(w, filter).map((p) => picked(prOf(p), fields))),
    prsOf: (numbers, fields) => answer('prsOf', [numbers, fields], () => numbers.map((n) => ({ ok: /** @type {const} */ (true), value: one(n, fields) }))),
    carOf: (n) => answer('carOf', [n], () => issueOfBranch(find(n).branch) ?? find(n).closes?.[0] ?? null),
    changes: (n) => answer('changes', [n], () => (find(n).files ?? []).map((f) => ({ previous: null, change: f.previous ? /** @type {const} */ ('renamed') : /** @type {const} */ ('modified'), additions: 0, deletions: 0, patch: null, ...f }))),
    commits: (n) => answer('commits', [n], () => find(n).commits ?? []),
    comments: (n) => answer('comments', [n], () => find(n).comments ?? []),
  };
};

/** @param {Over} o @returns {Pick<CodeHost, 'repository' | 'collaborators' | 'account' | 'commit' | 'commitChanges' | 'ahead' | 'fileAt' | 'namesAt' | 'pushes' | 'statuses' | 'tags' | 'release' | 'download' | 'starred' | 'limits' | 'budget'>} */
const repositoryReads = ({ w, answer }) => ({
  repository: () => answer('repository', [], () => w.repository ?? REPOSITORY),
  collaborators: () => answer('collaborators', [], () => w.collaborators ?? []),
  account: () => answer('account', [], () => w.account ?? ACCOUNT),
  commit: (ref) => answer('commit', [ref], () => w.commits?.[ref] ?? null),
  commitChanges: (sha) => answer('commitChanges', [sha], () => w.changed?.[sha] ?? []),
  ahead: (base, head) => answer('ahead', [base, head], () => w.ahead?.[`${base}...${head}`] ?? null),
  fileAt: (file, ref) => answer('fileAt', [file, ref], () => w.trees?.[ref]?.[file] ?? null),
  namesAt: (folder, ref) => answer('namesAt', [folder, ref], () => entriesOf(w.trees?.[ref] ?? {}, folder)),
  pushes: (branch) => answer('pushes', [branch], () => w.pushes?.[branch] ?? []),
  statuses: (sha) => answer('statuses', [sha], () => w.statuses?.[sha] ?? []),
  tags: (prefix) => answer('tags', [prefix], () => (w.tags ?? []).filter((t) => t.startsWith(prefix))),
  release: (tag) => answer('release', [tag], () => (w.releases?.some((r) => r.tag === tag) ? releaseOf(releaseIn(w, tag)) : null)),
  download: (tag, to, files) =>
    answer('download', [tag, to, files], () => {
      const { assets = {} } = releaseIn(w, tag);
      for (const name of files ?? Object.keys(assets)) {
        if (!Object.hasOwn(assets, name)) throw new Error(`the release ${tag} has no file ${name}`);
        fs.writeFileSync(path.join(to, name), assets[name], { flag: 'wx' });
      }
      return null;
    }),
  starred: () => answer('starred', [], () => w.starred ?? false),
  limits: () => answer('limits', [], () => w.limits ?? []),
  budget: () => answer('budget', [], () => w.budget ?? null),
});

/** @param {Over} o @returns {Pick<CodeHost, 'setTitle' | 'setBase' | 'endDraft' | 'merge' | 'openPr' | 'comment' | 'editComment'>} */
const prWrites = ({ w, answer, find }) => {
  const now = ticking();
  const said = commentary({ rows: () => w.prs ?? [], login: w.account?.login ?? ACCOUNT.login, now });
  const set = (/** @type {number} */ pr, /** @type {Partial<FakePr>} */ to) => {
    Object.assign(find(pr), to);
    return null;
  };
  return {
    setTitle: (pr, title) => answer('setTitle', [pr, title], () => set(pr, { title })),
    setBase: (pr, base) => answer('setBase', [pr, base], () => set(pr, { base })),
    endDraft: (pr) => answer('endDraft', [pr], () => set(pr, { draft: false })),
    merge: (pr, head) =>
      answer('merge', [pr, head], () => {
        const p = find(pr);
        if (p.state !== 'OPEN') throw new Error(`pull request #${pr} is ${p.state}`);
        if (p.head !== head) throw new Error(`pull request #${pr}'s head is ${p.head}, not ${head}`);
        const at = now();
        return set(pr, { state: 'MERGED', mergeCommit: createHash('sha1').update(`merge ${pr} ${head}`).digest('hex'), mergedAt: at, closedAt: at });
      }),
    openPr: (pr) =>
      answer('openPr', [pr], () => {
        const number = Math.max(0, ...(w.prs ?? []).map((p) => p.number)) + 1;
        (w.prs ??= []).push({ ...pr, number, state: 'OPEN', head: createHash('sha1').update(pr.branch).digest('hex'), createdAt: now() });
        return { number, url: prOf(find(number)).url };
      }),
    comment: (pr, body) => answer('comment', [pr, body], () => said.add(Object.assign(find(pr), { url: prOf(find(pr)).url }), body)),
    editComment: (id, body) => answer('editComment', [id, body], () => said.edit(id, body)),
  };
};

/** @param {Over} o @returns {Pick<CodeHost, 'setStatus' | 'createRelease' | 'editRelease' | 'star'>} */
const repositoryWrites = ({ w, answer }) => ({
  setStatus: (sha, status) =>
    answer('setStatus', [sha, status], () => {
      const others = (w.statuses?.[sha] ?? []).filter((s) => s.context !== status.context);
      w.statuses = { ...w.statuses, [sha]: [status, ...others] };
      return null;
    }),
  createRelease: (release) =>
    answer('createRelease', [release], () => {
      const { tag, files } = release;
      if (!w.tags?.includes(tag)) throw new Error(`no tag ${tag}`);
      if (w.releases?.some((r) => r.tag === tag)) throw new Error(`the tag ${tag} has a release already`);
      (w.releases ??= []).push({ tag, draft: false, assets: Object.fromEntries(files.map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')])) });
      return { url: releaseOf(releaseIn(w, tag)).url };
    }),
  editRelease: (tag, change) =>
    answer('editRelease', [tag, change], () => {
      const release = releaseIn(w, tag);
      if (change.draft === false) release.draft = false;
      return null;
    }),
  star: () =>
    answer('star', [], () => {
      w.starred = true;
      return null;
    }),
});

/**
 * `world` is the host's own copy, which a test changes between two reads; `sent` is each request's operation and transport.
 * @param {World} world @returns {Readonly<CodeHost & { calls: unknown[][], sent: [import('../port.mjs').Op, 'graphql' | 'rest'][], world: World }>}
 */
export function fakeHost(world = {}) {
  const w = structuredClone(world);
  /** @type {[import('../port.mjs').Op, 'graphql' | 'rest'][]} */
  const sent = [];
  const { calls, answer } = answering(w, overTransport(w, sent));
  /** @type {Over} */
  const over = { w, answer, find: (pr) => rowOf(w.prs, pr, 'pull request') };
  return Object.freeze({ calls, sent, world: w, ...queueReads(over), ...prReads(over), ...carPrReads(over), ...repositoryReads(over), ...prWrites(over), ...repositoryWrites(over) });
}
