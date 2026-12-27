// A reference estimate of a car's developer hours by a fixed formula over the PR's lines, so it can be backfilled.
// A deletion counts half; a moved line (an added line paired with a deleted one of the same content) a tenth.
import { execFileSync } from 'node:child_process';
import { REPO_ROOT } from '../lib/product.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { migrationsDir } from './migration-ledger.mjs';

const RATES = { code: 20, tests: 35, docs: 50, perPr: 1, perRound: 1.5, perMigration: 2, moved: 0.1 };

// Must match pr-size.mjs and v_pr_size's CASE.
export const GENERATED_FILES = /(^|\/)(npm-shrinkwrap\.json|bun\.lockb|[^/]*[-.]lock(\.json|\.yaml|\.yml)?)$|\.generated\.[^/]+$|(^|\/)dist\//;

const literal = (/** @type {string} */ name) => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** The folder and the record or the pin it stands by, anchored at the root: where the system is the root, no path is the copy. rt#407 */
export const COPY_PATHS = new RegExp(`^${literal(SYSTEM_FOLDER)}/|^${literal(COPY_FILE)}$|^${literal(PIN_FILE)}$`); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- constants of system-root.mjs and pin.mjs, escaped by literal()

/** @param {string | null} migrations */
export const kindsWith = (migrations) => (file) => {
  const p = String(file ?? '');
  if (COPY_PATHS.test(p) || GENERATED_FILES.test(p) || /\.generated\.|(^|\/)(VERSION|package\.json)$/.test(p)) return 'skip';
  if (migrations && p.startsWith(`${migrations}/`) && p.length > migrations.length + 5 && p.endsWith('.sql')) return 'migration';
  if (/(^|\/)(test|tests|__tests__)\/|\.test\.[cm]?[jt]sx?$|\.spec\.[cm]?[jt]sx?$/.test(p)) return 'tests';
  if (/\.mdx?$|^docs\//.test(p)) return 'docs';
  return 'code';
};

export function kindOf(file) {
  return kindsWith(migrationsDir())(file);
}

// A release PR's lines are its cars', already counted: 0 h. Same test as v_trains and prod-verify's releasedTrain.
export const isReleaseHead = (head) => /^train\//.test(String(head ?? ''));

// Trimmed, blanks never paired, a multiset; a deleted copy in the added line's own file pairs first.
export function movedLines(lines) {
  const priced = (lines ?? []).filter((f) => kindOf(f.path) !== 'skip');
  const pool = new Map();
  for (const f of priced) {
    for (const line of f.deleted ?? []) {
      const key = String(line).trim();
      if (!key) continue;
      if (!pool.has(key)) pool.set(key, []);
      pool.get(key).push(f.path);
    }
  }
  const out = new Map(priced.map((f) => [f.path, { added: 0, deleted: 0 }]));
  for (const f of priced) {
    for (const line of f.added ?? []) {
      const copies = pool.get(String(line).trim());
      if (!copies?.length) continue;
      const own = copies.indexOf(f.path);
      const [from] = copies.splice(own >= 0 ? own : 0, 1);
      out.get(f.path).added += 1;
      out.get(from).deleted += 1;
    }
  }
  return out;
}

// `files` are GitHub's counts (gh pr view --json files); `lines` (diffFiles) only finds the moved ones.
export function humanHours({ files = [], rounds = 0, head = null, lines = null, rates = RATES }) {
  if (isReleaseHead(head)) return 0;
  const moved = movedLines(lines);
  let hours = rates.perPr + rates.perRound * (Number(rounds) || 0);
  for (const f of files) {
    const kind = kindOf(f.path);
    if (kind === 'skip') continue;
    const additions = Number(f.additions || 0);
    const deletions = Number(f.deletions || 0);
    // Never more than the file's own counts: git and GitHub can disagree on a rename.
    const pairs = Math.min(additions, moved.get(f.path)?.added ?? 0);
    const gone = Math.min(deletions, moved.get(f.path)?.deleted ?? 0);
    const changed = additions - pairs + (deletions - gone) / 2 + pairs * rates.moved;
    if (kind === 'migration') hours += rates.perMigration + changed / rates.code;
    else hours += changed / rates[kind];
  }
  return Math.round(hours * 2) / 2;
}

const REPO = REPO_ROOT;

const gitText = (args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

const pathOf = (raw, prefix) => {
  let p = raw.replace(/\t$/, '');
  if (/^".*"$/.test(p)) p = p.slice(1, -1).replace(/\\(["\\])/g, '$1');
  return p.startsWith(prefix) ? p.slice(prefix.length) : p;
};

export function parseDiff(text) {
  const files = [];
  let cur = null;
  let inHunk = false;
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = { path: null, from: null, added: [], deleted: [] };
      files.push(cur);
      inHunk = false;
      // A rename or a mode change with no hunk names its file only here.
      const m = line.match(/^diff --git a\/(.*) b\/(.*)$/);
      if (m) cur.path = m[2];
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      if (line.startsWith('--- ')) cur.from = line.slice(4) === '/dev/null' ? null : pathOf(line.slice(4), 'a/');
      else if (line.startsWith('+++ ')) cur.path = line.slice(4) === '/dev/null' ? cur.from : pathOf(line.slice(4), 'b/');
      else if (line.startsWith('rename to ')) cur.path = line.slice('rename to '.length);
      else if (line.startsWith('@@')) inHunk = true;
      continue;
    }
    if (line.startsWith('@@')) continue;
    if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.deleted.push(line.slice(1));
  }
  return files.map(({ path: p, added, deleted }) => ({ path: p, additions: added.length, deletions: deleted.length, added, deleted }));
}

// Read locally: GitHub's file list has no content and the REST `patch` is cut off for a large file.
export function diffFiles(commit, { git = gitText } = {}) {
  const sha = String(commit ?? '');
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return null;
  const have = () => {
    try {
      git(['cat-file', '-e', `${sha}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  };
  try {
    if (!have()) git(['fetch', '--quiet', 'origin', sha]);
    if (!have()) return null;
    return parseDiff(git(['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '-U0', '--src-prefix=a/', '--dst-prefix=b/', `${sha}^1`, sha]));
  } catch {
    return null;
  }
}
