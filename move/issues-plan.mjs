#!/usr/bin/env node
// @ts-check
// node rational-trains/move/issues-plan.mjs [--post <issue>] [--json <file>] [--to <owner/name>] [--no-board] [--scope <scope>] [--keep <n,…>]
// Prints the move's issue map; read-only REST GETs (never GraphQL: the secondary limit blocks it first), --post comments.
// Exit 0 the map was made (a map, not a gate); 2 a read failed or a wrong argument.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { config } from '../lib/config.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { ghText } from '../lib/code-host/github/gh/run.mjs';
import { issueRef, mapIssues, reportOf, SCOPES, titlePrefixes } from './issues.mjs';
import { TOP } from '../lib/boundary.mjs';
import { REPO_ROOT } from '../lib/product.mjs';
import { boundaryPaths } from './paths.mjs';
import { planOf } from './rehearse.mjs';

const ROOT = REPO_ROOT;

/** Product folders both sides' issues name, so no hint. */
const NAMED_BY_BOTH = new Set(['docs/', 'tools/', 'changelog.d/']);

/**
 * Side-hint paths: the move's paths and the system's emptied former folders, against the product's own folders.
 * @param {{ path: string }[]} paths
 * @param {{ old: string }[]} past
 * @param {string[]} tree the files at the ref
 * @param {Record<string, { side: string }>} [top]
 */
export function pathHintsOf(paths, past, tree, top = TOP) {
  const gone = new Set();
  for (const p of past) {
    const dir = p.old.includes('/') ? `${p.old.slice(0, p.old.lastIndexOf('/'))}/` : '';
    if (dir && !tree.some((f) => f.startsWith(dir))) gone.add(dir);
  }
  const all = [...new Set([...paths.map((p) => p.path), ...gone])];
  const system = all.filter((d) => !all.some((o) => o !== d && o.endsWith('/') && d.startsWith(o))).sort();
  const product = Object.entries(top)
    .filter(([e, v]) => v.side === 'product' && e.endsWith('/') && !e.startsWith('.') && !NAMED_BY_BOTH.has(e))
    .map(([e]) => e)
    .sort();
  return { system, product };
}

/** The hints at `ref`, or none when the history cannot be read (a shallow clone). */
export function pathHintsAt(root = ROOT, ref = 'origin/main') {
  try {
    const sha = execFileSync('git', ['-C', root, 'rev-parse', '--verify', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
    const plan = planOf(root, sha);
    return pathHintsOf(plan.paths, plan.past, plan.tree);
  } catch {
    return undefined;
  }
}

export function trainTemplates(root = ROOT) {
  return boundaryPaths()
    .filter((p) => p.from === 'HOSTED' && p.path.startsWith('.github/ISSUE_TEMPLATE/'))
    .map((p) => path.join(root, p.path))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8'));
}

/** Exit 2. */
export class PlanError extends Error {}

/** Board fields GitHub derives from the issue: they move with it. */
const DERIVED = new Set(['title', 'assignees', 'labels', 'linked_pull_requests', 'milestone', 'repository', 'reviewers', 'parent_issue', 'sub_issues_progress', 'tracks', 'tracked_by']);

const BIG = 1024 * 1024 * 1024;
const run = (cmd, args, opts) => execFileSync(cmd, args, { ...opts, timeout: 15 * 60_000, maxBuffer: BIG });

/** `gh api` GET of every page, and how many requests. @param {string} path @returns {{ pages: any[], calls: number }} */
export function ghPages(path) {
  const text = ghText(['api', '--method', 'GET', '--paginate', '--slurp', path], undefined, { run });
  const pages = JSON.parse(text);
  return { pages, calls: Math.max(1, pages.length) };
}

/** ghPages(), null on a 404. */
export function ghMaybe(path) {
  try {
    return ghPages(path);
  } catch (e) {
    if (/HTTP 404|Not Found/i.test(String(e?.stderr ?? e?.message ?? ''))) return null;
    throw e;
  }
}

/** One issue of the REST listing as the map reads it. @param {any} i */
export const issueOf = (i) => ({
  number: i.number,
  title: String(i.title ?? ''),
  state: i.state,
  labels: (i.labels ?? []).map((/** @type {any} */ l) => (typeof l === 'string' ? l : l.name)),
  milestone: i.milestone?.title ?? null,
  parent: issueRef(i.parent_issue_url),
  created: String(i.created_at ?? ''),
  subTotal: i.sub_issues_summary?.total ?? 0,
  blockedBy: i.issue_dependencies_summary?.total_blocked_by ?? 0,
  body: String(i.body ?? ''),
});

/**
 * @param {{ repo: string, to: string, owner: string, board: number, noBoard?: boolean }} o
 * @param {{ pages: (path: string) => { pages: any[], calls: number }, maybe: (path: string) => { pages: any[], calls: number } | null, log?: (line: string) => void }} gh
 */
export function readAll(o, gh) {
  const log = gh.log ?? ((line) => process.stderr.write(`${line}\n`));
  let reads = 0;
  const all = (path) => {
    const r = gh.pages(path);
    reads += r.calls;
    return r.pages.flat();
  };
  const maybe = (path) => {
    const r = gh.maybe(path);
    reads += r ? r.calls : 1;
    return r ? r.pages.flat() : null;
  };

  log(`== issues and pull requests of ${o.repo}`);
  const items = all(`repos/${o.repo}/issues?state=all&per_page=100`);
  const issues = items.filter((i) => !i.pull_request).map(issueOf);
  const pulls = items.filter((i) => i.pull_request).map((i) => ({ number: i.number, state: i.state, body: String(i.body ?? '') }));
  if (!issues.length) throw new PlanError(`${o.repo} listed no issues: a wrong repository, or a read that came back empty`);

  log('== every comment');
  const comments = all(`repos/${o.repo}/issues/comments?per_page=100`)
    .map((c) => ({ issue: issueRef(c.issue_url)?.number ?? 0, body: String(c.body ?? '') }))
    .filter((c) => c.issue);

  const blocked = issues.filter((i) => i.blockedBy > 0);
  log(`== "blocked by" of ${blocked.length} issues`);
  /** @type {Map<number, { repo: string, number: number }[]>} */
  const deps = new Map();
  for (const i of blocked) {
    const list = all(`repos/${o.repo}/issues/${i.number}/dependencies/blocked_by?per_page=100`);
    deps.set(
      i.number,
      list.map((b) => ({ repo: issueRef(b.url)?.repo ?? String(b.repository_url ?? '').replace(/^.*\/repos\//, ''), number: b.number })),
    );
  }

  let board = null;
  if (!o.noBoard) {
    log(`== the board (#${o.board} of ${o.owner})`);
    const owner = maybe(`users/${o.owner}`);
    const scope = owner?.[0]?.type === 'Organization' ? 'orgs' : 'users';
    const fields = all(`${scope}/${o.owner}/projectsV2/${o.board}/fields?per_page=100`).filter((f) => !DERIVED.has(String(f.data_type)));
    const ids = fields.map((f) => f.id).join(',');
    const raw = all(`${scope}/${o.owner}/projectsV2/${o.board}/items?per_page=100${ids ? `&fields=${ids}` : ''}`);
    board = raw
      .filter((it) => it.content_type === 'Issue' && it.content)
      .map((it) => {
        const ref = issueRef(it.content.url);
        return {
          issue: ref?.number ?? 0,
          repo: ref?.repo ?? '',
          fields: (it.fields ?? []).filter((f) => f.value !== null && f.value !== undefined && f.value !== '').map((f) => String(f.name)),
        };
      })
      .filter((b) => b.issue);
  }

  log(`== the new repository, ${o.to}`);
  const target = maybe(`repos/${o.to}`);
  const tLabels = target ? maybe(`repos/${o.to}/labels?per_page=100`) ?? [] : [];
  const tMiles = target ? maybe(`repos/${o.to}/milestones?state=all&per_page=100`) ?? [] : [];

  return {
    reads,
    data: {
      repo: o.repo,
      issues,
      pulls,
      comments,
      deps,
      board,
      target: { repo: o.to, readable: Boolean(target), labels: tLabels.map((l) => l.name), milestones: tMiles.map((m) => m.title) },
    },
  };
}

const USAGE = `node rational-trains/move/issues-plan.mjs [--post <issue>] [--json <file>] [--to <owner/name>] [--no-board] [--scope ${SCOPES.join('|')}] [--keep <n,…>]`;

/** @param {string[]} argv */
export function parseArgs(argv) {
  const o = { post: '', json: '', to: '', noBoard: false, scope: 'labelled', keep: /** @type {number[]} */ ([]) };
  const takes = { '--post': 'post', '--json': 'json', '--to': 'to', '--scope': 'scope', '--keep': 'keep' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--no-board') o.noBoard = true;
    else if (takes[a] && argv[i + 1] !== undefined) o[takes[a]] = argv[(i += 1)];
    else throw new PlanError(`unknown argument ${a}\n${USAGE}`);
  }
  if (o.post && !/^\d+$/.test(o.post)) throw new PlanError(`--post takes an issue number, not ${o.post}`);
  if (o.to && !/^[\w.-]+\/[\w.-]+$/.test(o.to)) throw new PlanError(`--to takes owner/name, not ${o.to}`);
  if (!SCOPES.includes(o.scope)) throw new PlanError(`--scope takes ${SCOPES.join(' or ')}, not ${o.scope}`);
  const keep = /** @type {unknown} */ (o.keep);
  if (typeof keep === 'string') {
    if (!/^\d+(,\d+)*$/.test(keep)) throw new PlanError(`--keep takes issue numbers with commas, not ${keep}`);
    o.keep = keep.split(',').map(Number);
  }
  return o;
}

/** @param {string[]} argv */
export function main(argv, gh = { pages: ghPages, maybe: ghMaybe }, hints = () => pathHintsAt()) {
  let o;
  let r;
  const at = new Date().toISOString();
  let repo;
  try {
    o = parseArgs(argv);
    const c = config();
    repo = c.repo;
    r = readAll({ repo, to: o.to || `${c.repoOwner}/rational-trains`, owner: c.repoOwner, board: c.boardNumber, noBoard: o.noBoard }, gh);
  } catch (e) {
    process.stderr.write(`issues-plan: ${e instanceof Error ? String(e.message).split('\n')[0] : e}\n`);
    return 2;
  }
  const m = mapIssues({ ...r.data, trainPrefixes: titlePrefixes(trainTemplates()), pathHints: hints(), scope: o.scope, keep: o.keep });
  const text = reportOf(m, { at, reads: r.reads });
  process.stdout.write(`${text}\n`);
  if (o.json) fs.writeFileSync(o.json, `${JSON.stringify({ at, reads: r.reads, ...m }, null, 2)}\n`);
  if (o.post) {
    ghText(['issue', 'comment', o.post, '--repo', repo, '--body-file', '-'], text);
    process.stderr.write(`== posted on #${o.post}\n`);
  }
  return 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
