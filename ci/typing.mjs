#!/usr/bin/env node
// node rational-trains/ci/typing.mjs: the typing ratchet over this checkout against its base, exit 1 when it fails;
// --context --flag-context <file> --out <file>: the base's share and the changed files, for cloud-test.sh.
// A run fails when the share tsc checks falls below the merge base's, or a changed source file is unchecked and unallowed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { changedFiles } from './static/ratchet.mjs';
import { inApp, product, REPO_ROOT } from '../lib/product.mjs';
import { isMain } from '../lib/main.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

const ROOT = REPO_ROOT;
export const CONTEXT_FILE = `${systemPrefix()}ci/typing-context.json`;
export const ALLOWLIST_FILE = 'typecheck-allowlist.json';
/** The fewest characters a reason in the allowlist may have: a reason, not a word. */
const MIN_REASON = 20;
/** How many files a list in summary.json keeps; the report page has them all. */
export const SUMMARY_FILES = 20;

const SOURCE_FILE = /\.(jsx?|tsx?)$/;
const TEST_FILE = /\.(test|spec)\.[a-z]+$/;

// The directive as tsc reads one: `//` or `///`, any case, then nothing, a space or a colon (`// @ts-check-x` is another).
const DIRECTIVE = /^\/\/\/?\s*@ts-(check|nocheck)(?=[\s:]|$)/i;

/** The `@ts-check` / `@ts-nocheck` among a file's leading comments, read a comment at a time as tsc does: true, false or null. */
export function checkDirective(source) {
  const text = String(source);
  let directive = null;
  let at = text.startsWith('#!') ? text.indexOf('\n') : 0;
  if (at < 0) return null;
  const space = /\s*/y;
  while (at < text.length) {
    space.lastIndex = at;
    space.exec(text);
    at = space.lastIndex;
    if (text.startsWith('//', at)) {
      const nl = text.indexOf('\n', at);
      const end = nl < 0 ? text.length : nl;
      const found = DIRECTIVE.exec(text.slice(at, end).trim());
      if (found) directive = found[1].toLowerCase() === 'check';
      at = end;
    } else if (text.startsWith('/*', at)) {
      const close = text.indexOf('*/', at + 2);
      // An unclosed block comment holds the rest of the file: no code, and no directive after it.
      if (close < 0) break;
      at = close + 2;
    } else {
      break;
    }
  }
  return directive;
}

export function isTypeChecked(file, source) {
  const directive = checkDirective(source);
  return /\.tsx?$/.test(file) ? directive !== false : directive === true;
}

/** Whether a `/`-separated path inside src is a source file (no test, no `.d.ts`), so the base's tree reads the same way. */
export function isSourcePath(rel) {
  const parts = String(rel).split('/');
  const name = parts[parts.length - 1];
  if (parts[0] === 'test' || parts.includes('node_modules')) return false;
  return SOURCE_FILE.test(name) && !name.endsWith('.d.ts') && !TEST_FILE.test(name);
}

/** Every source file of the app's src as `{ file, checked }`, `file` from the app's folder, sorted; null when unreadable. */
export function sourceFiles(srcDir) {
  const out = [];
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || (!rel && entry.name === 'test')) continue;
        walk(file, name);
      } else if (entry.isFile() && isSourcePath(name)) {
        out.push({ file: `src/${name}`, checked: isTypeChecked(entry.name, fs.readFileSync(file, 'utf8')) });
      }
    }
  };
  try {
    walk(srcDir, '');
  } catch {
    return null;
  }
  return out.sort(byFile);
}

const byFile = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);

/** `{ checked, total, pct }` of a list of `{ checked }`, `pct` to one decimal place; null for no list or an empty one. */
export function shareOf(files) {
  if (!files?.length) return null;
  const checked = files.filter((f) => f.checked).length;
  return { checked, total: files.length, pct: Math.round((checked / files.length) * 1000) / 10 };
}

/** `{ checked, total, pct }` for the app's src; null when not counted, which is said, never 0%. */
export const typeCheckedShare = (srcDir) => shareOf(sourceFiles(srcDir));

export const typeCheckedText = (share) => (share ? `${share.checked} of ${share.total} source files type-checked (${share.pct}%)` : 'type-checked source files: not counted');

/** The contents of `git cat-file --batch`'s output, one string per object, in order. Throws on an object git does not have. */
export function parseBatch(buf) {
  const out = [];
  let at = 0;
  while (at < buf.length) {
    const nl = buf.indexOf(0x0a, at);
    if (nl < 0) break;
    const header = buf.subarray(at, nl).toString('utf8');
    const m = /^\S+ \S+ (\d+)$/.exec(header);
    if (!m) throw new Error(`git cat-file: ${header.slice(0, 120)}`);
    const size = Number(m[1]);
    out.push(buf.subarray(nl + 1, nl + 1 + size).toString('utf8'));
    at = nl + 1 + size + 1;
  }
  return out;
}

const gitIn = (cwd) => (args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
const catFileIn = (cwd) => (shas) =>
  parseBatch(execFileSync('git', ['cat-file', '--batch'], { cwd, input: shas.length ? `${shas.join('\n')}\n` : '', timeout: 120_000, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 512 * 1024 * 1024 }));

/** The app's source files at a commit, as `sourceFiles` gives them; `git(args)` returns stdout, `catFile(shas)` the objects. */
export function filesAt({ commit, appDir, git, catFile }) {
  const prefix = inApp('src/', appDir);
  const blobs = [];
  for (const entry of git(['ls-tree', '-r', '-z', '--full-tree', commit, '--', inApp('src', appDir)]).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, type, sha] = entry.slice(0, tab).split(' ');
    const file = entry.slice(tab + 1);
    if (type !== 'blob' || mode === '120000' || !file.startsWith(prefix)) continue;
    const rel = file.slice(prefix.length);
    if (isSourcePath(rel)) blobs.push({ file: `src/${rel}`, sha, name: rel.split('/').pop() });
  }
  const contents = catFile(blobs.map((b) => b.sha));
  if (contents.length !== blobs.length) throw new Error(`git cat-file gave ${contents.length} objects for ${blobs.length}`);
  return blobs.map((b, i) => ({ file: b.file, checked: isTypeChecked(b.name, contents[i]) })).sort(byFile);
}

/** The context cloud-test.sh uploads: the merge base, its share and checked files, the changed source files; else `{ version, error }`. */
export function buildContext({ flagContext, appDir, git, catFile }) {
  const base = flagContext?.base;
  if (!base?.mergeBase) return { version: 1, error: `no merge base to compare with${base?.error ? ` (${base.error})` : ''}` };
  try {
    const files = filesAt({ commit: base.mergeBase, appDir, git, catFile });
    const prefix = inApp('src/', appDir);
    const changed = changedFiles({ mergeBase: base.mergeBase, git })
      .filter((f) => f.startsWith(prefix) && isSourcePath(f.slice(prefix.length)))
      .map((f) => `src/${f.slice(prefix.length)}`);
    return {
      version: 1,
      base: { ref: base.ref ?? null, mergeBase: base.mergeBase },
      share: shareOf(files),
      checked: files.filter((f) => f.checked).map((f) => f.file),
      changed,
    };
  } catch (error) {
    return { version: 1, error: String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 200) };
  }
}

/** A context file, or null; named by the caller, never looked for: a test inside a cloud run must not read the run's own. */
export function readContext(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { version: 1, error: `${path.basename(file)} is not JSON` };
  }
}

/** The allowlist's text as `{ files: { <file>: <reason> } }`, each reason MIN_REASON characters at least; throws on anything else. */
export function parseAllowlist(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`not JSON (${error.message})`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
  const files = data.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('"files" is not an object of file → reason');
  for (const [file, reason] of Object.entries(files)) {
    if (!file.startsWith('src/') || !isSourcePath(file.slice(4))) throw new Error(`"${file}" is not a source file named from the app's folder (src/…, no test, no .d.ts)`);
    if (typeof reason !== 'string' || reason.trim().length < MIN_REASON) throw new Error(`"${file}" has no reason (at least ${MIN_REASON} characters: why it cannot pass without a behaviour change)`);
  }
  return { files: { ...files } };
}

export function readAllowlist(appRoot) {
  const file = path.join(appRoot, ALLOWLIST_FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { files: {}, missing: true };
    return { error: `${ALLOWLIST_FILE} cannot be read (${error.code ?? error.message})` };
  }
  try {
    return parseAllowlist(text);
  } catch (error) {
    return { error: `${ALLOWLIST_FILE}: ${error.message}` };
  }
}

const validShare = (s) => s && Number.isInteger(s.checked) && Number.isInteger(s.total) && s.total > 0 && s.checked >= 0 && s.checked <= s.total;

/**
 * The ratchet's reading of a run: `{ state, failed, reason, share, base, fell, unchecked, allowed, lost, stale, changed }`.
 * `failed` only for a share below the base's, a changed file unchecked and unallowed, or an unreadable allowlist.
 */
export function judge({ files, context, allowlist }) {
  const share = shareOf(files);
  const none = { share, base: null, fell: null, unchecked: [], allowed: [], lost: [], stale: [], changed: 0 };
  if (!files) return { state: 'not judged', failed: false, reason: 'the source files could not be read', ...none };
  if (!context) return { state: 'not judged', failed: false, reason: `the run was given no base to compare with (no ${CONTEXT_FILE}: ${systemPrefix()}ci/cloud-test.sh writes it)`, ...none };
  if (context.error) return { state: 'not judged', failed: false, reason: `the base could not be worked out: ${context.error}`, ...none };
  if (!Array.isArray(context.changed) || !Array.isArray(context.checked) || !(context.share === null || validShare(context.share))) {
    return { state: 'not judged', failed: false, reason: `${CONTEXT_FILE} is not a context this run can read`, ...none };
  }
  const base = { ref: context.base?.ref ?? null, mergeBase: context.base?.mergeBase ?? null, share: context.share };
  if (allowlist?.error) return { state: 'invalid', failed: true, reason: allowlist.error, ...none, base };

  const now = new Map(files.map((f) => [f.file, f.checked]));
  const listed = allowlist?.files ?? {};
  const changed = [...new Set(context.changed.filter((f) => typeof f === 'string'))].sort();
  const unchecked = [];
  const allowed = [];
  for (const file of changed) {
    // A changed path that is no source file in this tree (an upload that left it out) is not judged here.
    if (now.get(file) !== false) continue;
    if (Object.hasOwn(listed, file)) allowed.push({ file, reason: listed[file] });
    else unchecked.push(file);
  }
  const lost = context.checked.filter((f) => typeof f === 'string' && now.get(f) !== true).sort();
  const stale = Object.keys(listed)
    .filter((f) => now.get(f) !== false)
    .sort()
    .map((file) => ({ file, why: now.has(file) ? 'type-checked now' : 'no such source file' }));
  // Compared as fractions, not as the rounded percentages: 91 of 470 is below 90 of 464, though both read 19.4%.
  const fell = share && validShare(base.share) ? share.checked * base.share.total < base.share.checked * share.total : null;
  const failed = Boolean(fell) || unchecked.length > 0;
  return { state: 'judged', failed, reason: failed ? failedReason({ fell, share, base, unchecked }) : null, share, base, fell, unchecked, allowed, lost, stale, changed: changed.length };
}

function failedReason({ fell, share, base, unchecked }) {
  const named = unchecked.slice(0, SUMMARY_FILES).join(', ') + (unchecked.length > SUMMARY_FILES ? ` and ${unchecked.length - SUMMARY_FILES} more` : '');
  return [fell && `the share fell from ${pctText(base.share)} on ${baseName(base)} to ${pctText(share)}`, unchecked.length && `changed and not type-checked: ${named}`].filter(Boolean).join('; ');
}

/** The verdict as summary.json keeps it: every list cut to SUMMARY_FILES, with its length beside it. */
export function brief(t) {
  if (!t) return t;
  const cut = (list) => list.slice(0, SUMMARY_FILES);
  return { ...t, unchecked: cut(t.unchecked), allowed: cut(t.allowed), lost: cut(t.lost), stale: cut(t.stale), counts: { unchecked: t.unchecked.length, allowed: t.allowed.length, lost: t.lost.length, stale: t.stale.length } };
}

const pctText = (s) => (s ? `${s.checked} of ${s.total} (${s.pct}%)` : 'not counted');
const baseName = (b) => b?.ref ?? (b?.mergeBase ? String(b.mergeBase).slice(0, 8) : 'the base');
export const remedy = (appDir) => `add \`// @ts-check\` as its first line, or name it in ${appDir ? inApp(ALLOWLIST_FILE, appDir) : ALLOWLIST_FILE} with the reason it cannot pass without a behaviour change`;

/** The verdict's lines, for the run's log, the wrapper's printout (`counts` says how many there were) and the local check. */
export function typingLines(t, { appDir = null } = {}) {
  if (!t) return [];
  const more = (list, key) => {
    const n = t.counts?.[key] ?? list.length;
    return n > list.length ? ` … and ${n - list.length} more (the report has them all)` : '';
  };
  if (t.state === 'not judged') return [`!! typing ratchet: not judged, which fails nothing: ${t.reason}`];
  if (t.state === 'invalid') return [`!! typing ratchet: the allowlist cannot be read, which fails the run: ${t.reason}`];
  const lines = [];
  const changedText = `${t.changed} changed source file${t.changed === 1 ? '' : 's'}`;
  lines.push(`${t.failed ? '!!' : '=='} typing ratchet ${t.failed ? 'FAILED' : 'passed'}: ${pctText(t.share)} type-checked, ${baseName(t.base)} ${pctText(t.base?.share)}; ${changedText}`);
  if (t.fell) {
    lines.push(`!! typing: the share fell below ${baseName(t.base)}'s (${t.share.checked}/${t.share.total} against ${t.base.share.checked}/${t.base.share.total}), which fails the run: type-check a file more, or bring back the one that lost it`);
    if (t.lost.length) lines.push(`   type-checked on ${baseName(t.base)}, not here: ${t.lost.join(', ')}${more(t.lost, 'lost')}`);
  }
  for (const file of t.unchecked) lines.push(`!! typing: ${file} changed and is not type-checked: ${remedy(appDir)}`);
  if (t.counts?.unchecked > t.unchecked.length) lines.push(`   … and ${t.counts.unchecked - t.unchecked.length} more (the report has them all)`);
  for (const a of t.allowed) lines.push(`   allowed, not type-checked: ${a.file} (${a.reason})`);
  if (t.stale.length) lines.push(`   the allowlist can lose: ${t.stale.map((s) => `${s.file} (${s.why})`).join(', ')}${more(t.stale, 'stale')}`);
  return lines;
}

async function main(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--flag-context' || arg === '--out') {
      if (argv[i + 1] === undefined) return usage(`${arg} needs a value`);
      flags[arg.slice(2)] = argv[(i += 1)];
    } else if (arg === '--context') flags.context = true;
    else return usage(`unknown argument ${arg}`);
  }
  const appDir = product().appDir;
  const git = gitIn(ROOT);
  const catFile = catFileIn(ROOT);

  if (flags.context) {
    if (!flags.out || !flags['flag-context']) return usage('--context needs --flag-context <file> and --out <file>');
    let flagContext = null;
    try {
      flagContext = JSON.parse(fs.readFileSync(flags['flag-context'], 'utf8'));
    } catch {
      // No flag context: the context below says there is no merge base.
    }
    const context = buildContext({ flagContext, appDir, git, catFile });
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    fs.writeFileSync(flags.out, `${JSON.stringify(context, null, 2)}\n`);
    console.log(
      context.error
        ? `== typing context: the base is not known (${context.error}): the typing ratchet will not judge this run`
        : `== typing context: ${baseName(context.base)} has ${pctText(context.share)} type-checked; ${context.changed.length} source file${context.changed.length === 1 ? '' : 's'} changed`
    );
    return 0;
  }

  const { collect } = await import('./flag-context.mjs');
  const context = buildContext({ flagContext: collect({ cwd: ROOT, withApprovals: false }), appDir, git, catFile });
  const appRoot = path.join(ROOT, appDir);
  const t = judge({ files: sourceFiles(path.join(appRoot, 'src')), context, allowlist: readAllowlist(appRoot) });
  for (const line of typingLines(t, { appDir })) console.log(line);
  return t.failed ? 1 : 0;
}

function usage(message) {
  console.error(`${message}\nnode ${systemPrefix()}ci/typing.mjs | --context --flag-context <file> --out <file>`);
  return 2;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
