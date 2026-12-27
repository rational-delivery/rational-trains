// @ts-check
// A car's locked test as the journal and the repository at a head have it (#1741), and what the car report and the
// reviewers' prompt say of it; what decides a release is queue-locked-tests.mjs's (#2119).
import { inlineCode } from '../cloud-reviewer/lib/comment.mjs';
import { couldBeSame } from '../cloud-reviewer/lib/ladder.mjs';
import { scrubPosted } from '../cloud-reviewer/lib/scrub.mjs';
import { authorsOf, executionOf } from '../lib/execution-identity.mjs';
import { isTestPath } from '../lib/paths-of-tests.mjs';
import { gcloudToken, ofRepo, query } from '../quality/journal.mjs';
import { qualityOff } from '../quality/record.mjs';
import { settingsNamed } from './one-test-run.mjs';

/** @typedef {(cmd: string, args: string[]) => string} Sh */
/** @typedef {import('../lib/execution-identity.mjs').Execution} Execution */
/** @typedef {{ revision: number, state: string, commit: string | null, author: string | null, model: string | null, harness: string | null, reason: string | null, files: { path: string, blob: string | null }[] }} Revision */
/** @typedef {{ queryImpl?: typeof query, token?: () => string }} Read */

/** #2090: the harness of a revision the owner ruled. */
export const OWNER = 'owner';

export const why = (/** @type {unknown} */ error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 160);
export const text = (/** @type {unknown} */ v) => (v == null || v === '' ? null : String(v));
export const short = (/** @type {unknown} */ sha) => String(sha).slice(0, 7);
/** A store that needs none (SQLite) reads without it. @param {() => string} token */
function tokenOf(token) {
  try {
    return token();
  } catch {
    return undefined;
  }
}

/** @param {string} sql @param {Read} o @returns {Promise<Record<string, any>[]>} */
export async function rowsOf(sql, { queryImpl = query, token = gcloudToken }) {
  const rows = await queryImpl(sql, { token: tokenOf(token), from: 'write' });
  if (!Array.isArray(rows)) throw new Error('the journal gave no rows');
  return rows;
}

/** A write run twice records revision 1 twice (#1788 S3, a branch cut again): the newest write's commit is the answer in force. @param {number} revision @param {Record<string, any>[]} rows @returns {Revision} */
function revisionOf(revision, rows) {
  const newest = rows.reduce((a, r) => (Number(r.recorded_ms) > Number(a.recorded_ms) ? r : a));
  const answer = rows.filter((r) => text(r.commit) === text(newest.commit));
  const files = answer.filter((r) => r.path);
  const lead = files[0] ?? answer[0];
  return { revision, state: String(lead.state), commit: text(lead.commit), author: text(lead.author), model: text(lead.author_model), harness: text(lead.harness), reason: text(lead.reason), files: files.map((r) => ({ path: String(r.path), blob: text(r.blob) })) };
}

/** @param {number} car @param {Read} [o] @returns {Promise<Revision[]>} */
export async function lockedRevisions(car, o = {}) {
  const sql = `SELECT revision, state, path, \`commit\`, blob, author, author_model, harness, reason, UNIX_MILLIS(recorded_at) AS recorded_ms FROM \`{{project}}.{{dataset}}.locked_tests_latest\` WHERE car_issue = ${Math.trunc(car)} AND state != 'unanswered' AND ${ofRepo(null, { raw: true })} ORDER BY revision, path`;
  /** @type {Map<number, Record<string, any>[]>} */
  const by = new Map();
  for (const r of await rowsOf(sql, o)) by.set(Number(r.revision), [...(by.get(Number(r.revision)) ?? []), r]);
  return [...by].sort(([a], [b]) => a - b).map(([n, rows]) => revisionOf(n, rows));
}

/** @param {Sh} sh @param {string} tree @param {string[]} paths @returns {Map<string, string>} each path there, to its blob */
function blobsAt(sh, tree, paths) {
  if (!paths.length) return new Map();
  const entries = sh('git', ['ls-tree', '-z', '--full-tree', tree, '--', ...paths]).split('\0').filter(Boolean);
  return new Map(entries.map((e) => [e.slice(e.indexOf('\t') + 1), e.split(' ')[2].split('\t')[0]]));
}

/** @param {Sh} sh @param {string} commit @param {string} head */
function inHistory(sh, commit, head) {
  try {
    sh('git', ['merge-base', '--is-ancestor', commit, head]);
    return true;
  } catch (error) {
    if (/** @type {any} */ (error)?.status === 1) return false;
    throw error;
  }
}

/** @param {Sh} sh @param {string} commit @returns {{ status: string, path: string }[]} what it changes over its first parent */
function changedBy(sh, commit) {
  const out = sh('git', ['diff-tree', '-r', '-z', '--no-renames', '--name-status', `${commit}^`, commit]).split('\0').filter(Boolean);
  return out.flatMap((status, i) => (i % 2 ? [] : [{ status, path: out[i + 1] }]));
}

/** The car's base is the first commit's parent, the commit it was cut from (#1702 L3). @param {Sh} sh @param {Revision[]} written @param {string} head */
export function commitProblems(sh, written, head) {
  const base = `${written[0].commit}^`;
  /** @type {Set<string>} */
  const lock = new Set();
  return written.flatMap((r) => {
    const commit = String(r.commit);
    const changed = changedBy(sh, commit);
    const added = changed.filter((c) => c.status === 'A' && isTestPath(c.path)).map((c) => c.path);
    const there = lock.size ? blobsAt(sh, base, added) : new Map();
    const stray = changed.filter((c) => !lock.has(c.path) && !(added.includes(c.path) && !there.has(c.path))).map((c) => c.path);
    for (const f of r.files) lock.add(f.path);
    return [
      ...(inHistory(sh, commit, head) ? [] : [`revision ${r.revision}'s commit ${short(commit)} is not in the car's history`]),
      ...(stray.length ? [`revision ${r.revision}'s commit ${short(commit)} changes ${stray.slice(0, 5).join(', ')}, outside the locked files and new test files`] : []),
    ];
  });
}

/** @param {Revision[]} answers @param {Execution[]} authors the car's recorded authors */
function authorProblems(answers, authors) {
  if (!authors.some((a) => a.role !== 'tester')) return ['no developer of the car is recorded on this host (execution-identity.mjs --author <car>), so its test cannot be told from its own work'];
  return answers.flatMap((r) => {
    const who = executionOf({ env: { RT_EXECUTION: r.author ?? '' }, cwd: '/' });
    const own = who && authors.find((a) => a.role !== 'tester' && couldBeSame(a, who));
    if (!who) return [`revision ${r.revision} names no author the lock can read`];
    return own ? [`revision ${r.revision} was answered by ${r.author}, which could be the car's own ${own.role} session`] : [];
  });
}

/** @param {Sh} sh @param {Revision} newest @param {string} head */
function blobProblems(sh, newest, head) {
  if (!newest.files.length) return [`revision ${newest.revision} locks no file`];
  const at = blobsAt(sh, head, newest.files.map((f) => f.path));
  return newest.files.flatMap((f) => (!f.blob ? [`the record of ${f.path} holds no blob`] : !at.has(f.path) ? [`deleted or moved: ${f.path}`] : at.get(f.path) !== f.blob ? [`changed: ${f.path}`] : []));
}

/** Throws when the journal or the repository cannot be read. @param {{ car: number, head: string, sh: Sh, authors: Execution[] } & Read} o @returns {Promise<{ lock: Revision | null, problems: string[] }>} */
export async function lockAt({ car, head, sh, authors, ...read }) {
  const revisions = await lockedRevisions(car, read);
  const lock = revisions.at(-1) ?? null;
  if (!lock || lock.state === 'none') return { lock, problems: [] };
  const answers = revisions.filter((r) => r.state !== 'none');
  const written = answers.filter((r) => r.state === 'locked');
  const unrecorded = written.filter((r) => !r.commit).map((r) => `revision ${r.revision} records no commit`);
  const commits = unrecorded.length || !written.length ? unrecorded : commitProblems(sh, written, head);
  return { lock, problems: [...authorProblems(answers, authors), ...commits, ...blobProblems(sh, lock, head)] };
}

/** @param {Revision} lock */
const ownReviewer = (lock) => (lock.harness === 'codex' ? 'codex' : /sonnet/i.test(String(lock.model)) ? 'sonnet' : null);

/**
 * An unread lock is said on stderr alone: the queue's hold is the gate.
 * @param {{ car: number | null, head: string, sh: Sh, env?: NodeJS.ProcessEnv, authors?: typeof authorsOf, say?: (line: string) => void } & Read} o
 * @returns {Promise<{ line: string, mark: (file: string, key: string | undefined) => string } | null>}
 */
export async function lockedReport({ car, head, sh, env = process.env, authors = authorsOf, say = (l) => process.stderr.write(`${l}\n`), ...read }) {
  if (!car || qualityOff(env)) return null;
  try {
    const { lock, problems } = await lockAt({ car, head, sh, authors: authors(car), ...read });
    if (!lock) return null;
    const code = (/** @type {string} */ s) => inlineCode(scrubPosted(s));
    const files = lock.files.map((f) => f.path);
    const verdict = problems.length ? `not held at \`${short(head)}\`: ${problems.map(code).join('; ')}` : `held at \`${short(head)}\``;
    const line = lock.state === 'none' ? `**Locked test:** none: ${code(settingsNamed(lock.reason ?? 'no reason recorded'))}.` : `**Locked test:** ${files.length} file${files.length === 1 ? '' : 's'} by ${lock.harness === OWNER ? "the owner's ruling, " : ''}${code(String(lock.author))}${lock.model ? ` (${code(lock.model)})` : ''}, revision ${lock.revision}, ${verdict}: ${files.map(code).join(', ')}.`;
    const own = ownReviewer(lock);
    return { line, mark: (file, key) => (own === key && files.includes(file) ? " (own model's test)" : '') };
  } catch (error) {
    say(`== the locked test of #${car} was not read (${why(error)}): the report goes out without its line`);
    return null;
  }
}

/** @param {number | null} car @param {Read & { env?: NodeJS.ProcessEnv, say?: (line: string) => void }} [o] */
export async function lockedFocus(car, { env = process.env, say = (l) => process.stderr.write(`${l}\n`), ...read } = {}) {
  if (!car || qualityOff(env)) return null;
  try {
    const lock = (await lockedRevisions(car, read)).at(-1);
    if (!lock?.files.length) return null;
    return `${lock.files.map((f) => f.path).join(', ')} ${lock.files.length === 1 ? 'is' : 'are'} this car's locked test (docs/designs/locked-tests.md), ${lock.harness === OWNER ? `ruled by the owner (${lock.author}) after a session other than the developer's wrote it` : `written by ${lock.author}${lock.model ? ` on ${lock.model}` : ''}, a session other than the developer's`}, to fail on the bug before its fix. Read each one: the developer never edits them, so a finding on one is about the test itself, and it goes back to the test's author`;
  } catch (error) {
    say(`== the locked test of #${car} was not read (${why(error)}): the prompt names none`);
    return null;
  }
}
