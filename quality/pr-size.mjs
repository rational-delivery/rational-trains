// @ts-check
// The classes, first match wins, must stay in the same order as views/v_pr_size.sql's CASE (pr-size-1254.test.mjs).
// It reports and never blocks: the cap guards the planner's rule, a car whole, connected and finished.
import { GENERATED_FILES } from './human.mjs';
import { addedComments, fileOf, lineKinds, movedBlocks, NO_KINDS, PATH_CLASSES, releaseNames, releasePattern } from './railgun.mjs';
import { portsOn, whyOf } from './host.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { config } from '../lib/config.mjs';
import { ConfigError, loadSettings } from '../lib/settings.mjs';
import { anchorCounts } from '../lib/line-kinds.mjs';
import { repoCodes } from '../lib/product.mjs';
import { loadReleaseFiles } from '../train/release-files.mjs';

/** @typedef {'copy' | 'release' | 'generated' | 'docs' | 'tests' | 'code'} SizeClass */

// RT_CAR_MAX_CODE_LINES's default, and the cap of every car between LEGACY_CAP_FROM and LEGACY_CAP_UNTIL (v_pr_size).
export const LARGE_CODE_LINES = 250;
export const LEGACY_CAP_FROM = '2026-10-29';
export const LEGACY_CAP_UNTIL = '2026-11-10';

/** A value the loader refuses throws, never a default. @param {(key: string) => string | null | undefined} [get] @returns {number} */
export const carMaxCodeLines = (get = (key) => loadSettings().get(key)) => Number(get('carMaxCodeLines') ?? LARGE_CODE_LINES);

// RT_CAR_SPLIT_CODE_LINES's default (#2141).
export const SPLIT_CODE_LINES = 450;

/**
 * The line above which a car is split by default: a deployment's own value, never below the cap; else the system's, raised to the cap (#2141).
 * @param {{ get: (key: string) => string | null, resolve: (key: string) => { value: string, level: string, text: string } | null }} [settings]
 * @returns {number}
 */
export function carSplitCodeLines(settings = loadSettings()) {
  const cap = carMaxCodeLines((key) => settings.get(key));
  const found = settings.resolve('carSplitCodeLines');
  const split = Number(found?.value ?? SPLIT_CODE_LINES);
  if (!found || found.level === 'system') return Math.max(split, cap);
  if (split < cap) throw new ConfigError(`RT_CAR_SPLIT_CODE_LINES is ${split}, from ${found.text}, below RT_CAR_MAX_CODE_LINES (${cap}): a car is split only above the line it is large at. Raise it to ${cap} or more, or take it out.`, 'RT_CAR_SPLIT_CODE_LINES');
  return split;
}

const railgun = Object.fromEntries(PATH_CLASSES);

/** @param {readonly string[]} names @returns {ReadonlyArray<readonly [SizeClass, RegExp]>} */
export const sizeClassesOf = (names) =>
  Object.freeze([
    /** @type {const} */ (['copy', railgun.copy]),
    /** @type {const} */ (['release', releasePattern(names)]),
    /** @type {const} */ (['generated', GENERATED_FILES]),
    /** @type {const} */ (['docs', railgun.docs]),
    /** @type {const} */ (['tests', railgun.tests]),
  ]);

/** @type {ReadonlyArray<readonly [SizeClass, RegExp]>} */
export const SIZE_CLASSES = sizeClassesOf(releaseNames(loadReleaseFiles({ fact: () => null })));

/** @type {ReadonlyArray<readonly [SizeClass, RegExp]> | null} */
let mine = null;
export const sizeClasses = () => (mine ??= sizeClassesOf(releaseNames()));

/**
 * @param {unknown} path
 * @param {ReadonlyArray<readonly [SizeClass, RegExp]>} [classes]  the product's (sizeClasses()) by default
 * @returns {SizeClass}
 */
export function sizeClass(path, classes = sizeClasses()) {
  const p = String(path ?? '');
  for (const [name, re] of classes) if (re.test(p)) return name;
  return 'code';
}

/**
 * @typedef {{ files: number, pureRenames: number, bare: number, barePartial: boolean, moved: number, comments: number, typeComments: number, blanks: number, code: number, tests: number, docs: number, release: number, generated: number, copy: number, total: number, cap: number, large: boolean }} PrSize
 */

/** @param {Record<string, any>} f @param {string} p @returns {import('./railgun.mjs').LineKinds} */
function kindsOf(f, p) {
  if (f.comment_additions !== undefined) return /** @type {any} */ (Object.fromEntries(Object.keys(NO_KINDS).map((k) => [k, f[k] == null ? null : Number(f[k])])));
  try {
    return lineKinds(p, f.patch, f);
  } catch {
    return { ...NO_KINDS };
  }
}

/**
 * A code file with changed lines and no counts goes in whole and sets `barePartial`, as v_pr_size's rule.
 * @param {Array<Record<string, any>>} files
 * @param {ReadonlyArray<readonly [SizeClass, RegExp]>} [classes]  the product's by default
 * @param {number} [cap]  RT_CAR_MAX_CODE_LINES by default
 * @returns {PrSize}
 */
export function prSize(files, classes = sizeClasses(), cap = carMaxCodeLines()) {
  /** @type {Record<SizeClass, number>} */
  const lines = { code: 0, tests: 0, docs: 0, release: 0, generated: 0, copy: 0 };
  const code = { comments: 0, typeComments: 0, blanks: 0, barePartial: false, moved: 0 };
  const moves = movedBlocks(files);
  let count = 0;
  let pureRenames = 0;
  for (const f of files ?? []) {
    const p = f?.path ?? f?.filename;
    if (p == null || p === '') continue;
    count += 1;
    const changed = (Number(f.additions) || 0) + (Number(f.deletions) || 0);
    if (f.status === 'renamed' && changed === 0) pureRenames += 1;
    const cls = sizeClass(p, classes);
    lines[cls] += changed;
    if (cls !== 'code') continue;
    const k = kindsOf(f, p);
    if (k.comment_additions == null) code.barePartial ||= changed > 0;
    else {
      code.comments += Number(k.comment_additions) + Number(k.comment_deletions);
      code.blanks += Number(k.blank_additions) + Number(k.blank_deletions);
      code.typeComments += Number(k.type_comment_additions);
    }
    const moved = f.moved_deletions !== undefined ? f.moved_deletions : moves.get(String(p))?.moved_deletions;
    if (moved == null) code.barePartial ||= changed > 0;
    else code.moved += Number(moved);
  }
  const total = lines.code + lines.tests + lines.docs + lines.release + lines.generated;
  const bare = lines.code - code.comments - code.blanks - code.moved;
  return { files: count, pureRenames, bare, ...code, ...lines, total, cap, large: bare > cap };
}

/** @typedef {{ lines: number, comments: number, unread: number, bare: number, chains: number }} AddedComments */

/**
 * @param {Array<Record<string, any>>} files
 * @param {{ has: (code: string) => boolean, size: number }} [codes]  RT_REPO_CODE's
 * @param {ReadonlyArray<readonly [SizeClass, RegExp]>} [classes]
 * @returns {AddedComments}
 */
export function commentShare(files, codes = repoCodes(), classes = sizeClasses()) {
  const out = { lines: 0, comments: 0, unread: 0, bare: 0, chains: 0 };
  for (const f of files ?? []) {
    const p = f?.path ?? f?.filename;
    if (!p || !['code', 'tests'].includes(sizeClass(p, classes))) continue;
    const k = kindsOf(f, p);
    if (k.comment_additions == null) {
      if (Number(f.additions) > 0) out.unread += 1;
      continue;
    }
    out.lines += Number(f.additions) || 0;
    out.comments += Number(k.comment_additions) - Number(k.type_comment_additions);
    for (const line of addedComments(p, f.patch, f)) {
      const a = anchorCounts(line, codes);
      out.bare += a.bare;
      out.chains += a.chains;
    }
  }
  return out;
}

/**
 * @param {number} pr
 * @param {{ gh?: import('./host.mjs').Gh, repo?: string, codeHost?: import('../lib/code-host/port.mjs').CodeHost }} [o]
 * @returns {PrSize & { added: AddedComments }}
 */
export function readPrSize(pr, { gh, repo = config().repo, codeHost = portsOn(gh, repo).codeHost } = {}) {
  const files = valueOf(codeHost.changes(Number(pr))).map(fileOf);
  return { ...prSize(files), added: commentShare(files) };
}

const n = (/** @type {number} */ v) => v.toLocaleString('en-US');

/** @typedef {{ issue: number | null, size?: import('../train/settings.mjs').CarSize | null, error?: string }} Estimate */

// Its state is always `success`, so it never blocks.
export const SIZE_CONTEXT = 'rational-trains/size';

/** @param {PrSize} size @param {Estimate | undefined} est */
export function estimateData(size, est) {
  const lines = est?.size && 'lines' in est.size ? est.size.lines : null;
  return { estimate: lines, declaredLarge: Boolean(est?.size && 'large' in est.size), ratio: lines ? Math.round((size.bare / lines) * 100) / 100 : null };
}

const times = (/** @type {number | null} */ ratio) => (ratio == null ? '' : ` (${ratio.toFixed(1)}×)`);

/** @param {PrSize} size @param {Estimate | undefined} est */
function estimateText(size, est) {
  if (est === undefined) return '';
  if (!est.issue) return ' · no estimate (no car issue in the branch or the title)';
  if (est.error) return ` · the estimate on #${est.issue} was not read (${est.error})`;
  if (!est.size) return ` · no estimate on #${est.issue}`;
  if ('large' in est.size) return ` · declared large: ${est.size.reason}`;
  return ` · estimate about ${n(est.size.lines)} · actual ${n(size.bare)}${times(estimateData(size, est).ratio)}`;
}

/** Within GitHub's 140 characters for a status description. @param {PrSize} size @param {Estimate | undefined} est */
export function sizeStatusText(size, est) {
  const { estimate, declaredLarge, ratio } = estimateData(size, est);
  const bare = `${size.barePartial ? 'at most ' : ''}${n(size.bare)} bare code lines`;
  const beside = estimate != null ? `estimate ${n(estimate)}${times(ratio)}` : declaredLarge ? 'declared large' : est?.error ? 'estimate not read' : est?.issue ? `no estimate on #${est.issue}` : 'no estimate';
  return (size.large ? `large: ${bare}, over ${size.cap}, ${beside}` : `${bare}, ${beside}`).slice(0, 140);
}

/**
 * Never throws.
 * @param {string} head
 * @param {PrSize} size
 * @param {Estimate | undefined} est
 * @param {{ gh?: import('./host.mjs').Gh, repo?: string, codeHost?: import('../lib/code-host/port.mjs').CodeHost, warn?: (line: string) => void }} [o]
 * @returns {'set' | 'kept' | 'failed'}
 */
export function postSizeStatus(head, size, est, { gh, repo, codeHost, warn = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const description = sizeStatusText(size, est);
  try {
    const host = codeHost ?? portsOn(gh, repo).codeHost;
    if (valueOf(host.statuses(head)).find((s) => s.context === SIZE_CONTEXT)?.description === description) return 'kept';
    valueOf(host.setStatus(head, { context: SIZE_CONTEXT, state: 'success', description }));
    return 'set';
  } catch (error) {
    warn(`== the size status was not set on ${String(head).slice(0, 7)}: ${whyOf(error)}`);
    return 'failed';
  }
}

/**
 * @param {PrSize | null} size
 * @param {Array<{ name: string, read: unknown, of: unknown }>} [readers] the reviewers that ran on this commit
 * @param {Estimate} [estimate] the car issue's `**Size:**` line; not passed: no estimate part
 */
export function sizeLine(size, readers = [], estimate = undefined) {
  if (!size) return "**Size:** not read (GitHub's file list of the PR could not be read).";
  const renames = size.pureRenames ? `, ${n(size.pureRenames)} of them pure rename${size.pureRenames === 1 ? '' : 's'} (0 lines)` : '';
  const read = readers.length ? ` · changed files read: ${readers.map((r) => `${r.name} ${r.read ?? '?'}/${r.of ?? '?'}`).join(', ')}` : '';
  const large = size.large ? ` · **large**: over ${size.cap} code lines without comments and blanks (a car is split at planning; nothing blocks on it)` : '';
  const partial = size.barePartial ? ' (at most: a code file had no readable patch, its lines counted whole)' : '';
  const moved = size.moved ? ` · of them ${n(size.moved)} moved (counted once)` : '';
  const copy = size.copy ? ` · copy ${n(size.copy)}, not counted` : '';
  const kinds = `${n(size.comments)} comment${size.comments === 1 ? '' : 's'}, of them ${n(size.typeComments)} type annotation${size.typeComments === 1 ? '' : 's'}; ${n(size.blanks)} blank`;
  return `**Size:** **${n(size.bare)} code line${size.bare === 1 ? '' : 's'}** without comments and blanks${partial}${moved}${estimateText(size, estimate)} · ${n(size.code)} with them (${kinds}) · tests ${n(size.tests)} · docs ${n(size.docs)} · release ${n(size.release)} · generated ${n(size.generated)}${copy} · ${n(size.total)} in all, ${n(size.files)} file${size.files === 1 ? '' : 's'}${renames}${read}${large}`;
}

/** @param {AddedComments} c */
export function commentsLine(c) {
  const pct = c.lines ? `${((100 * c.comments) / c.lines).toFixed(1)}%` : 'none added';
  const unread = c.unread ? ` · ${n(c.unread)} file${c.unread === 1 ? '' : 's'} with no readable patch left out` : '';
  return `**Comment rule:** comments added: ${n(c.comments)} of ${n(c.lines)} added lines (${pct}, JSDoc types excluded) · in them ${n(c.bare)} bare \`#N\` and ${n(c.chains)} chain${c.chains === 1 ? '' : 's'}${unread} · telemetry, never a gate`;
}
