// @ts-check
// Raw rows only; every figure is a view. It reports, never gates: the name stays out of every prompt, lane brief
// and done-when, since a developer told it is measured in lines will write lines (railgun-1084.test.mjs).
import fs from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';

import { portsOn } from './host.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { COPY_PATHS, kindOf } from './human.mjs';
import { gcloudToken, query } from './journal.mjs';
import { qualityOff, record } from './record.mjs';
import { commentRule, lineKind } from '../lib/line-kinds.mjs';
import { loadReleaseFiles, releaseFiles, releaseNames as namesOf } from '../train/release-files.mjs';

export { COMMENT_RULES, TYPE_TAG } from '../lib/line-kinds.mjs';
export { COPY_PATHS } from './human.mjs';

/** @typedef {'copy' | 'release' | 'docs' | 'tests' | 'code'} PathClass */

// RE2 and JavaScript must read it alike.
export const LOCK_FILES = String.raw`npm-shrinkwrap\.json|bun\.lockb|[^/]*[-.]lock(\.json|\.yaml|\.yml)?`;

/**
 * In the classifier's old order, so the first product's names give the old pattern byte for byte.
 * @param {Readonly<import('../train/release-files.mjs').ReleaseFiles>} [files]  release-files.mjs's answer; the product's by default
 * @returns {string[]}
 */
export function releaseNames(files = releaseFiles()) {
  return namesOf(files);
}

/** @param {string} name */
const literal = (name) => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** @param {readonly string[]} names @param {readonly string[]} [more] */
export function releasePattern(names, more = []) {
  const ends = [...names.map(literal), ...more];
  return new RegExp(String.raw`(^|\/)changelog\.d\/` + (ends.length ? String.raw`|(^|\/)(` + ends.join('|') + ')$' : '')); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- names are the product's file names escaped by literal(), and `more` is this module's LOCK_FILES: no input reaches it unescaped
}

/** @param {readonly string[]} names  releaseNames() @returns {ReadonlyArray<readonly [PathClass, RegExp]>} */
export const pathClassesOf = (names) =>
  Object.freeze([
    /** @type {const} */ (['copy', COPY_PATHS]),
    /** @type {const} */ (['release', releasePattern(names, [LOCK_FILES])]),
    /** @type {const} */ (['docs', /^(docs|\.github)\/|\.md$/]),
    /** @type {const} */ (['tests', /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[^/]+$/]),
  ]);

/**
 * The same patterns, in the same order, as views/railgun_lines.sql's CASE: no lookaround, no backreference (RE2).
 * @type {ReadonlyArray<readonly [PathClass, RegExp]>}
 */
export const PATH_CLASSES = pathClassesOf(releaseNames(loadReleaseFiles({ fact: () => null })));

/** @type {ReadonlyArray<readonly [PathClass, RegExp]> | null} */
let mine = null;
export const pathClasses = () => (mine ??= pathClassesOf(releaseNames()));

/**
 * @param {unknown} path
 * @param {ReadonlyArray<readonly [PathClass, RegExp]>} [classes]  the product's (pathClasses()) by default
 * @returns {PathClass}
 */
export function pathClass(path, classes = pathClasses()) {
  const p = String(path ?? '');
  for (const [name, re] of classes) if (re.test(p)) return name;
  return 'code';
}

// Format-only commits are counted apart; views/railgun_lines.sql's format_commit must carry the same list.
export const FORMAT_FILE = '.git-blame-ignore-revs';

/** Full shas only: an abbreviated sha cannot be matched in the journal. @param {unknown} text @returns {string[]} */
export function parseFormatCommits(text) {
  const out = [];
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim().toLowerCase();
    if (/^[0-9a-f]{40}$/.test(line) && !out.includes(line)) out.push(line);
  }
  return out;
}

/** @type {Map<string, readonly string[]>} */
const formatRead = new Map();

/** @param {string} [root] @returns {readonly string[]} */
export function formatCommits(root = fileURLToPath(new URL('../../', import.meta.url))) {
  const hit = formatRead.get(root);
  if (hit) return hit;
  let text = '';
  try {
    text = fs.readFileSync(nodePath.join(root, FORMAT_FILE), 'utf8');
  } catch {
    /* no list: no commit is a reformat */
  }
  const list = Object.freeze(parseFormatCommits(text));
  formatRead.set(root, list);
  return list;
}

// Under this many minutes no figure, never an infinite one, as the views.
export const MIN_MINUTES = 5;

/**
 * @param {number | null | undefined} lines
 * @param {string | number | Date | null | undefined} from
 * @param {string | number | Date | null | undefined} to
 * @returns {number | null}
 */
export function rate(lines, from, to) {
  if (lines == null || !Number.isFinite(Number(lines)) || from == null || to == null) return null;
  const ms = new Date(to).getTime() - new Date(from).getTime();
  if (!Number.isFinite(ms) || ms < MIN_MINUTES * 60_000) return null;
  return Number(lines) / (ms / 3_600_000);
}

/** @param {Array<Record<string, any>>} files */
export function linesByClass(files) {
  /** @type {Record<PathClass, { add: number, del: number }>} */
  const out = { code: { add: 0, del: 0 }, tests: { add: 0, del: 0 }, docs: { add: 0, del: 0 }, release: { add: 0, del: 0 }, copy: { add: 0, del: 0 } };
  for (const f of files ?? []) {
    const c = pathClass(f?.path ?? f?.filename);
    out[c].add += Number(f?.additions) || 0;
    out[c].del += Number(f?.deletions) || 0;
  }
  return out;
}

/** @typedef {{ comment_additions: number | null, comment_deletions: number | null, blank_additions: number | null, blank_deletions: number | null, type_comment_additions: number | null }} LineKinds */

/** @type {Readonly<LineKinds>} */
export const NO_KINDS = Object.freeze({ comment_additions: null, comment_deletions: null, blank_additions: null, blank_deletions: null, type_comment_additions: null });

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/** @typedef {{ old: number, now: number, additions: number, deletions: number }} PatchCount */

/** @param {string} line @param {number} i @param {PatchCount} seen @returns {[string, string] | null} */
function patchLine(line, i, seen) {
  const hunk = seen.old === 0 && seen.now === 0 ? HUNK.exec(line) : null;
  if (hunk) {
    seen.old = Number(hunk[1] ?? 1);
    seen.now = Number(hunk[2] ?? 1);
    return ['@', ''];
  }
  if (line.startsWith('\\')) return null;
  const sign = line === '' ? ' ' : line[0];
  if (!['+', '-', ' '].includes(sign) || (sign !== '+' && seen.old === 0) || (sign !== '-' && seen.now === 0)) throw new Error(`line ${i + 1} of the patch is outside its hunk`);
  if (sign !== '+') seen.old -= 1;
  if (sign !== '-') seen.now -= 1;
  if (sign !== ' ') seen[sign === '+' ? 'additions' : 'deletions'] += 1;
  return [sign, line.slice(1)];
}

/**
 * Sign '@' is a hunk's start. Throws on a patch that is not whole or whose totals differ from `expect`'s.
 * @param {string} patch
 * @param {{ additions?: unknown, deletions?: unknown }} expect
 * @returns {Array<[string, string]>}
 */
function patchLines(patch, expect) {
  /** @type {Array<[string, string]>} */
  const out = [];
  /** @type {PatchCount} */
  const seen = { old: 0, now: 0, additions: 0, deletions: 0 };
  const lines = patch.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const [i, line] of lines.entries()) {
    const entry = patchLine(line, i, seen);
    if (entry) out.push(entry);
  }
  if (seen.old || seen.now) throw new Error('a hunk of the patch is cut short');
  for (const side of /** @type {const} */ (['additions', 'deletions'])) {
    if (expect[side] != null && Number(expect[side]) !== seen[side]) throw new Error(`the patch has ${seen[side]} ${side}, the file ${expect[side]}`);
  }
  return out;
}

/**
 * Throws on a patch that is not whole.
 * @param {unknown} file
 * @param {unknown} patch
 * @param {{ additions?: unknown, deletions?: unknown }} [expect]
 * @returns {LineKinds}
 */
export function lineKinds(file, patch, expect = {}) {
  if (typeof patch !== 'string') return { ...NO_KINDS };
  const comment = commentRule(file);
  const out = { comment_additions: 0, comment_deletions: 0, blank_additions: 0, blank_deletions: 0, type_comment_additions: 0 };
  for (const [sign, line] of patchLines(patch, expect)) {
    if (sign === '+' || sign === '-') tallyKind(out, sign === '+', lineKind(comment, line));
  }
  return out;
}

/** @param {Record<keyof LineKinds, number>} out @param {boolean} plus @param {ReturnType<typeof lineKind>} kind */
function tallyKind(out, plus, kind) {
  if (kind === 'blank') out[plus ? 'blank_additions' : 'blank_deletions'] += 1;
  else if (kind !== 'code') {
    out[plus ? 'comment_additions' : 'comment_deletions'] += 1;
    if (plus && kind === 'type_comment') out.type_comment_additions += 1;
  }
}

/**
 * @param {unknown} file @param {unknown} patch @param {{ additions?: unknown, deletions?: unknown }} [expect]
 * @returns {string[]}
 */
export function addedComments(file, patch, expect = {}) {
  if (typeof patch !== 'string') return [];
  const rule = commentRule(file);
  return patchLines(patch, expect)
    .filter(([sign, line]) => sign === '+' && ['comment', 'type_comment'].includes(lineKind(rule, line)))
    .map(([, line]) => line);
}

/** @typedef {{ moved_additions: number | null, moved_deletions: number | null }} Moves */

/** @type {Readonly<Moves>} */
export const NO_MOVES = Object.freeze({ moved_additions: null, moved_deletions: null });

// Code lines only: blank and comment lines ride inside a moved block but never count toward this.
export const MOVED_MIN_LINES = 3;

/** @typedef {{ key: string, code: boolean, used: boolean, counts: { moved_additions: number, moved_deletions: number } }} MoveLine */

/**
 * Only within one pathClass, so a move never leaves one class's figure for another's; a file kindOf skips moves
 * nothing, since it is never in the bare figure and must cancel no deletion that is.
 * @param {Array<Record<string, any>>} files  `pulls/N/files` items
 * @returns {Map<string, Moves>}
 */
export function movedBlocks(files) {
  /** @type {Map<string, Moves>} */
  const out = new Map();
  /** @type {Record<'+' | '-', MoveLine[][]>} */
  const runs = { '+': [], '-': [] };
  for (const f of files ?? []) {
    const name = String(f?.filename ?? f?.path ?? '');
    const lines = wholeLines(f);
    if (!lines) {
      out.set(name, { ...NO_MOVES });
      continue;
    }
    const counts = { moved_additions: 0, moved_deletions: 0 };
    out.set(name, counts);
    if (kindOf(name) !== 'skip') addRuns(runs, name, lines, counts);
  }
  const added = addedAt(runs['+']);
  for (const del of runs['-']) matchMoves(del, added);
  return out;
}

/** @param {Record<string, any>} f @returns {Array<[string, string]> | null} */
function wholeLines(f) {
  try {
    return typeof f?.patch === 'string' ? patchLines(f.patch, f) : null;
  } catch {
    return null;
  }
}

/** @param {Record<'+' | '-', MoveLine[][]>} runs @param {string} name @param {Array<[string, string]>} lines @param {MoveLine['counts']} counts */
function addRuns(runs, name, lines, counts) {
  const comment = commentRule(name);
  const cls = pathClass(name);
  /** @type {MoveLine[] | null} */
  let run = null;
  let last = '';
  for (const [sign, line] of lines) {
    if (sign !== last) run = null;
    last = sign;
    if (sign !== '+' && sign !== '-') continue;
    if (!run) runs[sign].push((run = []));
    const text = line.trim();
    run.push({ key: `${cls}\0${text.replace(/\s+/g, '')}`, code: lineKind(comment, line) === 'code', used: false, counts });
  }
}

/** @param {MoveLine[][]} runs  the added ones @returns {Map<string, Array<[MoveLine[], number]>>} */
function addedAt(runs) {
  /** @type {Map<string, Array<[MoveLine[], number]>>} */
  const added = new Map();
  for (const run of runs) {
    for (const [i, l] of run.entries()) {
      if (!l.code) continue;
      const at = added.get(l.key);
      if (at) at.push([run, i]);
      else added.set(l.key, [[run, i]]);
    }
  }
  return added;
}

/** @typedef {{ len: number, code: number, run: MoveLine[], at: number }} Match */

/** @param {MoveLine[]} del @param {Map<string, Array<[MoveLine[], number]>>} added */
function matchMoves(del, added) {
  let i = 0;
  while (i < del.length) {
    const best = longestMatch(del, i, added);
    if (best.code < MOVED_MIN_LINES) {
      i += 1;
      continue;
    }
    markMoved(del, i, best);
    i += best.len;
  }
}

/** @param {MoveLine[]} del @param {number} i @param {Map<string, Array<[MoveLine[], number]>>} added @returns {Match} */
function longestMatch(del, i, added) {
  /** @type {Match} */
  let best = { len: 0, code: 0, run: [], at: 0 };
  for (const [run, at] of del[i].code ? (added.get(del[i].key) ?? []) : []) {
    let len = 0;
    let code = 0;
    while (i + len < del.length && at + len < run.length && !run[at + len].used && run[at + len].key === del[i + len].key) code += Number(del[i + len++].code);
    if (code > best.code) best = { len, code, run, at };
  }
  return best;
}

/** @param {MoveLine[]} del @param {number} i @param {Match} best */
function markMoved(del, i, best) {
  for (let k = 0; k < best.len; k += 1) {
    for (const [l, side] of /** @type {const} */ ([[del[i + k], 'moved_deletions'], [best.run[best.at + k], 'moved_additions']])) {
      l.used = true;
      if (l.code) l.counts[side] += 1;
    }
  }
}

/** @param {Record<string, any>} f @param {number} pr @param {(line: string) => void} warn @returns {LineKinds} */
function kindsOf(f, pr, warn) {
  try {
    return lineKinds(f.filename, f.patch, f);
  } catch (error) {
    warn(`PR #${pr} ${f.filename}: comment and blank lines not counted (${/** @type {Error} */ (error).message})`);
    return { ...NO_KINDS };
  }
}

const int = (/** @type {unknown} */ v) => (v != null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
const sha = (/** @type {unknown} */ v) => (/^[0-9a-f]{7,40}$/.test(String(v ?? '')) ? String(v) : null);
const path = (/** @type {unknown} */ v) => (v == null || String(v) === '' ? null : String(v).slice(0, 500));
const iso = (/** @type {unknown} */ v) => {
  if (v == null || v === '') return null;
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const STATUSES = new Set(['added', 'modified', 'renamed', 'removed', 'copied', 'changed', 'unchanged']);
const status = (/** @type {unknown} */ v) => (STATUSES.has(String(v)) ? String(v) : null);

/**
 * @param {{ pr: number, carIssue?: number | null, head: string, files: Array<Record<string, any>>, recordedAt?: string, source?: string, warn?: (line: string) => void }} o
 */
export function diffRows({ pr, carIssue = null, head, files, recordedAt = new Date().toISOString(), source = 'sync', warn = say }) {
  const n = int(pr);
  const h = sha(head);
  if (!n || !h) throw new Error(`a diff needs its PR and head (got ${pr}, ${head})`);
  const moves = movedBlocks(files);
  return (files ?? [])
    .filter((f) => path(f?.filename))
    .map((f) => ({
      pr: n,
      car_issue: int(carIssue),
      head: h,
      path: path(f.filename),
      previous_path: path(f.previous_filename),
      status: status(f.status),
      additions: int(f.additions) ?? 0,
      deletions: int(f.deletions) ?? 0,
      ...kindsOf(f, n, warn),
      ...(moves.get(String(f.filename)) ?? NO_MOVES),
      recorded_at: recordedAt,
      source,
    }));
}

/**
 * A merge commit gets its own row alone: its lines are another branch's.
 * @param {{ pr: number, carIssue?: number | null, head: string, commits: Array<Record<string, any>>, recordedAt?: string, source?: string }} o
 */
export function commitRows({ pr, carIssue = null, head, commits, recordedAt = new Date().toISOString(), source = 'sync' }) {
  const n = int(pr);
  const h = sha(head);
  if (!n || !h) throw new Error(`commits need their PR and head (got ${pr}, ${head})`);
  const rows = [];
  for (const c of commits ?? []) {
    const s = sha(c?.sha);
    if (s) rows.push(...rowsOfCommit(c, { pr: n, car_issue: int(carIssue), head: h, sha: s, recorded_at: recordedAt, source }));
  }
  return rows;
}

/** @param {Record<string, any>} c @param {{ pr: number, car_issue: number | null, head: string, sha: string, recorded_at: string, source: string }} ids */
function rowsOfCommit(c, ids) {
  const parents = Array.isArray(c.parents) ? c.parents.length : null;
  const base = { pr: ids.pr, car_issue: ids.car_issue, head: ids.head, sha: ids.sha, committed_at: iso(c.commit?.committer?.date ?? c.commit?.author?.date), parents, recorded_at: ids.recorded_at, source: ids.source };
  const merge = parents != null && parents > 1;
  const own = { ...base, path: null, status: null, additions: merge ? null : int(c.stats?.additions), deletions: merge ? null : int(c.stats?.deletions) };
  if (merge) return [own];
  const files = (c.files ?? []).filter((/** @type {any} */ f) => path(f?.filename));
  return [own, ...files.map((/** @type {any} */ f) => ({ ...base, path: path(f.filename), status: status(f.status), additions: int(f.additions) ?? 0, deletions: int(f.deletions) ?? 0 }))];
}

export const MAIN_LOG_ARGS = Object.freeze(['log', '--first-parent', '--diff-merges=first-parent', '-M', '-z', '--numstat', '--format=%x01%H%x09%P%x09%cI%x09%s']);

/** @param {string} text */
export function parseMainLog(text) {
  const out = [];
  for (const chunk of String(text ?? '').split('\x01')) {
    if (!chunk.trim()) continue;
    // -z ends the header with a NUL (then a newline before the numstat); neither can be inside a subject.
    const nl = chunk.search(/[\0\n]/);
    const header = nl < 0 ? chunk : chunk.slice(0, nl);
    const [hash, parents = '', date = '', ...subject] = header.split('\t');
    if (!sha(hash)) continue;
    const files = numstatFiles((nl < 0 ? '' : chunk.slice(nl + 1)).split('\0'));
    out.push({ sha: hash, parents: parents.split(' ').filter(Boolean).length, committedAt: date, subject: subject.join('\t'), files });
  }
  return out;
}

/** @param {string[]} tokens */
function numstatFiles(tokens) {
  const files = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i].replace(/^\n+/, '');
    const m = t.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!m) continue;
    const add = m[1] === '-' ? 0 : Number(m[1]);
    const del = m[2] === '-' ? 0 : Number(m[2]);
    // -z writes a rename as "A\tD\t" and then its old and its new path, each a token of its own.
    if (m[3] === '') {
      files.push({ path: tokens[i + 2], previousPath: tokens[i + 1], additions: add, deletions: del });
      i += 2;
    } else files.push({ path: m[3], previousPath: null, additions: add, deletions: del });
  }
  return files;
}

/**
 * The own row last, so a write cut between batches leaves the commit unseen and written again whole.
 * @param {ReturnType<typeof parseMainLog>} commits
 * @param {{ recordedAt?: string, source?: string }} [o]
 */
export function mainRows(commits, { recordedAt = new Date().toISOString(), source = 'backfill' } = {}) {
  const files = [];
  const own = [];
  for (const c of commits ?? []) {
    const s = sha(c?.sha);
    if (!s || s.length !== 40) continue;
    const base = { sha: s, committed_at: iso(c.committedAt), parents: int(c.parents), recorded_at: recordedAt, source };
    let add = 0;
    let del = 0;
    for (const f of c.files ?? []) {
      if (!path(f?.path)) continue;
      add += int(f.additions) ?? 0;
      del += int(f.deletions) ?? 0;
      files.push({ ...base, subject: null, path: path(f.path), previous_path: path(f.previousPath), additions: int(f.additions) ?? 0, deletions: int(f.deletions) ?? 0 });
    }
    own.push({ ...base, subject: c.subject == null ? null : String(c.subject).slice(0, 500), path: null, previous_path: null, additions: add, deletions: del });
  }
  return [...files, ...own];
}

/** @typedef {import('../lib/code-host/port.mjs').CodeHost} CodeHost */

/** A change under the names the rows and the sizes are counted by. @param {import('../lib/code-host/port.mjs').Change} change */
export const fileOf = ({ path: filename, previous, change, additions, deletions, patch }) => ({ filename, previous_filename: previous, status: change, additions, deletions, patch });

/** @param {number} pr @param {import('../lib/code-host/port.mjs').Commit[]} commits */
function listed(pr, commits) {
  for (const c of commits) if (!sha(c.sha)) throw new Error(`PR #${pr}: a commit with no sha`);
  return commits.map(({ sha: id, parents, committedAt }) => ({ sha: id, parents, commit: { committer: { date: committedAt } } }));
}

/** Each with its files and their lines summed; a merge as it is. @param {CodeHost} codeHost @param {ReturnType<typeof listed>} commits */
function commitDetails(codeHost, commits) {
  return commits.map((c) => {
    if (c.parents.length > 1) return c;
    const files = valueOf(codeHost.commitChanges(c.sha)).map(fileOf);
    const sum = (/** @type {'additions' | 'deletions'} */ side) => files.reduce((n, f) => n + f[side], 0);
    return { ...c, stats: { additions: sum('additions'), deletions: sum('deletions') }, files };
  });
}

/**
 * Null when unread (the rows are then written, the views fold the copy); a write taken in part counts short.
 * @param {number} pr
 * @param {string} head
 */
export async function seenHead(pr, head, { queryImpl = query, tokenImpl = gcloudToken } = {}) {
  try {
    const where = `WHERE pr = ${Number(pr)} AND head = '${sha(head)}'`;
    const [row] = await queryImpl(
      `SELECT (SELECT COUNT(DISTINCT path) FROM \`{{project}}.{{dataset}}.car_diffs\` ${where}) AS diffs, (SELECT COUNT(DISTINCT IF(path IS NULL, sha, NULL)) FROM \`{{project}}.{{dataset}}.car_commits\` ${where}) AS commits`,
      { token: tokenImpl(), from: 'write' },
    );
    return { diffs: Number(row?.diffs ?? 0), commits: Number(row?.commits ?? 0) };
  } catch {
    return null;
  }
}

const say = (/** @type {string} */ line) => process.stderr.write(`== quality data: ${line}\n`);

/** @typedef {{ ok: boolean, pr?: number | null, head?: string | null, skipped?: string | boolean, written?: Record<string, any>, error?: string }} RailgunResult */

/**
 * @param {{ pr: number, head: string, carIssue: number | null, codeHost: CodeHost, recordImpl: typeof record, seenImpl: typeof seenHead, source: string, warn: (line: string) => void, again: boolean, recordedAt: string | undefined }} o
 * @returns {Promise<RailgunResult>}
 */
async function writeRailgun({ pr, head, carIssue, codeHost, recordImpl, seenImpl, source, warn, again, recordedAt }) {
  const at = recordedAt ?? new Date().toISOString();
  const diffs = diffRows({ pr, carIssue, head, files: valueOf(codeHost.changes(pr)).map(fileOf), recordedAt: at, source, warn });
  const read = codeHost.commits(pr);
  const all = read.ok ? listed(pr, read.value) : [];
  const want = { diffs: new Set(diffs.map((r) => r.path)).size, commits: new Set(all.map((c) => c.sha)).size };
  if (read.ok && !want.diffs && !want.commits) return { ok: true, pr, head, skipped: 'no rows', written: {} };
  const seen = await seenImpl(pr, head);
  const done = { diffs: !again && seen != null && seen.diffs >= want.diffs, commits: seen != null && seen.commits >= want.commits };
  // GitHub lists 250 commits at most, and more are refused: the files' rows do not wait for them.
  if (read.ok === false) {
    const files = want.diffs && !done.diffs ? await recordTables({ car_diffs: diffs, car_commits: [] }, recordImpl, pr, warn) : null;
    throw new Error(`its commits were not read: ${read.reason}${files?.ok === false ? `; nor its files recorded: ${files.error}` : ''}`);
  }
  if (done.diffs && done.commits) return { ok: true, pr, head, skipped: 'seen', written: {} };
  // A commit's own row after its file rows: a cut write leaves it uncounted, never counted with files missing.
  const commits = done.commits ? [] : commitRows({ pr, carIssue, head, commits: commitDetails(codeHost, all), recordedAt: at, source });
  // The diff first: record() stops at the first table that fails, so commit rows for a head mean its diff went in whole.
  const tables = {
    car_diffs: done.diffs ? [] : diffs,
    car_commits: [...commits.filter((r) => r.path != null), ...commits.filter((r) => r.path == null)],
  };
  const result = await recordTables(tables, recordImpl, pr, warn);
  if (!result.ok) warn(`PR #${pr} lines not recorded (${result.error}); nothing else is affected`);
  return { ...result, pr, head };
}

/**
 * @param {{ car_diffs: Array<Record<string, any>>, car_commits: Array<Record<string, any>> }} tables
 * @param {typeof record} recordImpl @param {number} pr @param {(line: string) => void} warn
 */
async function recordTables(tables, recordImpl, pr, warn) {
  const quiet = { warn: () => {} };
  const result = await recordImpl(tables, quiet);
  if (result.ok || !/no such field/i.test(String(result.error ?? '')) || !tables.car_diffs.length) return result;
  const bare = tables.car_diffs.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !(k in NO_KINDS) && !(k in NO_MOVES))));
  const again = await recordImpl({ ...tables, car_diffs: bare }, quiet);
  if (again.ok) warn(`PR #${pr}: car_diffs written without its comment, blank and moved lines (bash rational-trains/quality/setup.sh --tables adds the columns)`);
  return again;
}

/**
 * Never throws; a failure warns and is the result. `again` rewrites the diff, never the commits.
 * @param {Record<string, any>} node
 * @param {{ carIssue?: number | null, gh?: import('./host.mjs').Gh, codeHost?: CodeHost, recordImpl?: typeof record, seenImpl?: typeof seenHead, env?: Record<string, string | undefined>, source?: string, warn?: (line: string) => void, recordedAt?: string, again?: boolean }} [o]
 * @returns {Promise<RailgunResult>}
 */
export async function recordRailgun(node, { carIssue = null, gh, codeHost, recordImpl = record, seenImpl = seenHead, env = process.env, source = 'sync', warn = say, recordedAt, again = false } = {}) {
  const pr = int(node?.number);
  const head = sha(node?.headRefOid);
  if (!pr || !node?.mergedAt) return { ok: true, skipped: 'not merged' };
  if (qualityOff(env)) return { ok: true, skipped: 'quality data off' };
  try {
    if (!head) throw new Error('no head commit');
    return await writeRailgun({ pr, head, carIssue, codeHost: codeHost ?? portsOn(gh).codeHost, recordImpl, seenImpl, source, warn, again, recordedAt });
  } catch (error) {
    const message = String(/** @type {any} */ (error)?.message ?? error).slice(0, 300);
    warn(`PR #${pr} lines not recorded (${message}); nothing else is affected`);
    return { ok: false, pr, error: message };
  }
}
