// What in a train's plan went stale while it stood in the queue: it reports, never blocks, and reads no issue body.
// A planned path is on main when a file is it, is under it, or ends with it at a folder boundary; a path on neither
// main nor the baseline is a file the car will create, never stale.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { noVersionFile, OLD_RELEASE_FILES, releaseFiles, shortName } from './release-files.mjs';
import { compare, full, next, parse } from './versions.mjs';
import { ghRun } from '../quality/gh.mjs';
import { TICK_WAITS } from './gh-bounded.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { installedManifest, systemAt } from '../lib/system-at.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

const RT = systemPrefix();

const MAIN = 'origin/main';
const RECENT_DAYS = 90;
const SUMMARY_NAMES = 4;

/** Null for what names nothing to look for (`**`, `*.md`). */
export function patternOf(touch) {
  const written = String(touch ?? '').trim().replace(/^\.\//, '').replace(/^\/+/, '');
  let t = written;
  if (/[*?[]/.test(t)) {
    const parts = t.split('/');
    const at = parts.findIndex((p) => /[*?[]/.test(p));
    t = at > 0 ? `${parts.slice(0, at).join('/')}/` : '';
  }
  if (!t) return null;
  // What followed the folder in the plan (`**`), put back after the folder a path moved to.
  if (t.endsWith('/')) return { touch, dir: t, after: written.startsWith(t) ? written.slice(t.length) : '' };
  return t.includes('/') ? { touch, path: t } : { touch, name: t };
}

/** Always at a folder boundary: `context/x.js` meets `src/context/x.js`, never `src/mycontext/x.js`. */
export function meet(p, file) {
  const at = (s) => (file.startsWith(s) ? 0 : file.includes(`/${s}`) ? file.indexOf(`/${s}`) + 1 : -1);
  if (p.dir) {
    const i = at(p.dir);
    return i < 0 ? null : { start: i, rest: file.slice(i + p.dir.length) };
  }
  const s = p.path ?? p.name;
  if (file === s || file.endsWith(`/${s}`)) return { start: file.length - s.length, rest: '' };
  const i = at(`${s}/`);
  return i < 0 ? null : { start: i, rest: file.slice(i + s.length + 1) };
}

const onTree = (p, files) => files.some((f) => meet(p, f));

const fits = (g, s) => {
  if (!g.length) return !s.length;
  if (g[0] === '*') return fits(g.slice(1), s) || (s.length > 0 && fits(g, s.slice(1)));
  return s.length > 0 && (g[0] === '?' || g[0] === s[0]) && fits(g.slice(1), s.slice(1));
};
const fitsFrom = (gs, ps) => {
  if (!gs.length) return true;
  if (gs[0] === '**') return fitsFrom(gs.slice(1), ps) || (ps.length > 0 && fitsFrom(gs, ps.slice(1)));
  return ps.length > 0 && fits(gs[0], ps[0]) && fitsFrom(gs.slice(1), ps.slice(1));
};
/** A glob by its whole pattern: its folder alone would name every page beside it. */
const globFits = (glob, file) => {
  const gs = glob.replace(/\/+$/, '').split('/');
  const ps = file.split('/');
  return ps.some((_, i) => fitsFrom(gs, ps.slice(i)));
};

export function names(touch, file) {
  const written = String(touch ?? '').trim().replace(/^\.\//, '').replace(/^\/+/, '');
  if (!written) return false;
  // No wildcard: the path as written (a `[` in a file's name is a letter here, never a cut).
  if (!/[*?]/.test(written)) return Boolean(meet(written.endsWith('/') ? { dir: written } : written.includes('/') ? { path: written } : { name: written }, file));
  const p = patternOf(written);
  return Boolean(p && meet(p, file) && globFits(written, file));
}

/** Never a change under a car; the first product's files of today when the product's cannot be read: it never throws. */
function bookkeeping() {
  try {
    return [...releaseFiles().list];
  } catch {
    return Object.values(OLD_RELEASE_FILES).filter((f) => !f.includes(' '));
  }
}
const isBookkeeping = (file, list) => list.includes(file) || /^changelog\.d(?:\/|$)/.test(file);

/** A move or a deletion is point 2's, never one. */
const CONTENT = new Set(['A', 'M', 'T']);
const CHANGED_COMMITS = 5;
const CHANGED_FILES = 6;
const PR_LOOKUPS = 40;

/** Bounds a cycle. */
const CHAIN = 8;

/** Only a place on main is named: a path moved twice is followed through each rename. */
function movedTo(p, changes, files) {
  const to = new Set();
  const seen = new Set();
  let hops = renamesOf(p, changes, changes.length);
  for (let depth = 0; hops.length && depth < CHAIN; depth++) {
    const further = [];
    for (const hop of hops) {
      if (seen.has(hop.to)) continue;
      seen.add(hop.to);
      const q = patternOf(hop.to);
      if (!q) continue;
      // A file renamed on again is followed even when a newcomer took its old name: the planned file is where its renames end.
      const next = q.dir && onTree(q, files) ? [] : renamesOf(q, changes, hop.at);
      if (!next.length && onTree(q, files)) {
        to.add(hop.to);
        if (to.size >= 3) return [...to];
      } else further.push(...next);
    }
    hops = further;
  }
  return [...to];
}

function renamesOf(p, changes, before) {
  const out = [];
  for (let i = 0; i < before; i++) {
    const ch = changes[i];
    if (ch.status !== 'R') continue;
    const m = meet(p, ch.from);
    if (!m) continue;
    let dest = null;
    if (p.dir) {
      // The folder as it is now, with the plan's own wildcard after it again (`tools/train/**` -> `rational-trains/train/**`).
      if (ch.to.endsWith(`/${m.rest}`)) dest = `${ch.to.slice(0, ch.to.length - m.rest.length)}${p.after}`;
    } else if (!m.rest) dest = ch.to;
    else if (ch.to.endsWith(`/${m.rest}`)) dest = ch.to.slice(0, ch.to.length - m.rest.length - 1);
    if (dest && !out.some((o) => o.to === dest)) out.push({ to: dest, at: i });
  }
  return out;
}

const ageOf = (ms) => (ms < 2 * 3_600_000 ? `${Math.max(0, Math.round(ms / 60_000))} min` : ms < 48 * 3_600_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.round(ms / 86_400_000)} d`);

/** Reads only; throws only when main itself cannot be read, and the train starts all the same. */
export function checkPlan(plan, repo, { now = new Date(), changed = true, bookkeeping: release = null } = {}) {
  const head = repo.head();
  const files = repo.files(head);
  const out = { head, baseline: { said: plan.baseline ?? null, sha: null, behind: null, age: null, why: null }, checked: 0, stale: [], unplaced: [], emptied: [], version: null, changed: [], changedWhy: null };

  if (!out.baseline.said) out.baseline.why = 'no readable `Baseline:` line';
  else {
    try {
      out.baseline.sha = repo.resolve(out.baseline.said);
      if (!out.baseline.sha) out.baseline.why = `\`${out.baseline.said}\` is not in the fetched history`;
      else {
        out.baseline.behind = repo.behind(out.baseline.sha, head);
        const at = repo.dateOf(out.baseline.sha);
        out.baseline.age = at ? ageOf(now.getTime() - at.getTime()) : null;
      }
    } catch (error) {
      out.baseline.sha = null;
      out.baseline.why = `\`${out.baseline.said}\` could not be read (${firstLine(error)})`;
    }
  }

  // A baseline whose tree or changes cannot be read is no baseline: the paths are classified again without it.
  try {
    classify(out, plan, repo, files, head);
  } catch (error) {
    if (!out.baseline.sha) throw error;
    Object.assign(out.baseline, { sha: null, behind: null, age: null, why: `\`${out.baseline.said}\` could not be read (${firstLine(error)})` });
    Object.assign(out, { checked: 0, stale: [], unplaced: [], emptied: [] });
    classify(out, plan, repo, files, head);
  }

  out.version = versionCheck(plan.version, () => repo.version(head), repo.versionName ?? 'VERSION');
  if (changed) changedUnder(out, plan, repo, release ?? bookkeeping());
  return out;
}

/** One diff, so a change made and reverted since is none. Never throws: what it could not read is `out.changedWhy`. */
function changedUnder(out, plan, repo, release) {
  if (!out.baseline.sha) {
    out.changedWhy = 'no readable baseline to read them from';
    return;
  }
  if (!repo.touched) {
    out.changedWhy = 'this repository reads no commits';
    return;
  }
  try {
    const head = out.head;
    const differ = repo
      .changes(out.baseline.sha, head)
      .filter((ch) => CONTENT.has(ch.status) && !isBookkeeping(ch.from, release))
      .map((ch) => ch.from);
    const cars = Object.entries(plan.touches ?? {})
      .map(([car, touches]) => ({ car: Number(car), files: differ.filter((f) => touches.some((t) => names(t, f))) }))
      .filter((c) => c.files.length);
    if (!cars.length) return;
    const commits = repo.touched(out.baseline.sha, head, [...new Set(cars.flatMap((c) => c.files))]);
    const prs = new Map();
    const prOf = (sha) => {
      if (!prs.has(sha)) prs.set(sha, prs.size < PR_LOOKUPS && repo.prOf ? repo.prOf(sha, head) : null);
      return prs.get(sha);
    };
    out.changed = cars.map(({ car, files }) => {
      const mine = new Set(files);
      const own = commits.filter((k) => k.files.some((f) => mine.has(f))).map((k) => ({ sha: k.sha, subject: k.subject, pr: null, files: k.files.filter((f) => mine.has(f)) }));
      for (const k of own.slice(0, CHANGED_COMMITS)) k.pr = prOf(k.sha);
      return { car, files, commits: own };
    });
  } catch (error) {
    out.changed = [];
    out.changedWhy = `they could not be read (${firstLine(error)})`;
  }
}

/** With no baseline or history, a missing path is `absent`, and stale. */
function classify(out, plan, repo, files, head) {
  let then = null;
  let changes = null;
  let recent;
  const baseTree = () => (then ??= repo.files(out.baseline.sha));
  const moves = () => (changes ??= repo.changes(out.baseline.sha, head));
  const history = () => {
    if (recent !== undefined) return recent;
    try {
      recent = repo.recent ? repo.recent(head) : null;
    } catch (error) {
      out.baseline.history = `main's history could not be read (${firstLine(error)})`;
      recent = null;
    }
    return recent;
  };
  for (const [car, touches] of Object.entries(plan.touches ?? {})) {
    let named = 0;
    let missing = 0;
    let stale = 0;
    for (const touch of touches) {
      const p = patternOf(touch);
      if (!p) continue;
      named++;
      out.checked++;
      if (onTree(p, files)) continue;
      missing++;
      const seen = out.baseline.sha ? moves() : history();
      const was = out.baseline.sha ? onTree(p, baseTree()) : seen ? seen.some((ch) => meet(p, ch.from)) : true;
      if (!was) {
        out.unplaced.push({ car: Number(car), touch });
        continue;
      }
      const to = seen ? movedTo(p, seen, files) : [];
      out.stale.push({ car: Number(car), touch, kind: to.length ? 'moved' : seen ? 'deleted' : 'absent', to });
      stale++;
    }
    if (named && missing === named && stale) out.emptied.push(Number(car));
  }
}

function versionCheck(said, mainVersion, name = 'VERSION') {
  const v = { said: said ?? null, kind: null, main: null, expected: null, ok: null, why: null };
  const p = parse(said);
  if (!p) {
    v.why = 'no readable **Version:** line';
    return v;
  }
  v.kind = p[3] > 0 ? 'manual' : 'train';
  try {
    v.main = mainVersion();
  } catch (error) {
    v.why = `main's ${name} could not be read (${firstLine(error)})`;
    return v;
  }
  if (!parse(v.main)) {
    v.why = v.main == null ? `main has no ${name} file` : `main's ${name} is not a version (${JSON.stringify(String(v.main).slice(0, 20))})`;
    return v;
  }
  try {
    v.expected = full(next(v.main, v.kind === 'train' ? { kind: 'train', phase: p[1] } : { kind: 'manual' }));
    v.ok = compare(p, v.expected) === 0;
  } catch (error) {
    v.ok = false;
    v.why = firstLine(error);
  }
  return v;
}

const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 160);
const short = (sha) => String(sha ?? '').slice(0, 8);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const isStale = (r) => r.stale.length > 0 || r.version?.ok === false;

const staleSaid = (s, tick) => (s.kind === 'moved' ? `${tick(s.touch)} moved to ${s.to.map(tick).join(', ')}` : s.kind === 'deleted' ? `${tick(s.touch)} deleted since the baseline` : `${tick(s.touch)} not on main`);
const code = (s) => `\`${s}\``;
const plain = (s) => s;

function baselineSaid(b, tick) {
  if (b.why) return `the baseline: ${b.why}${b.history ? `, and ${b.history}: a missing path cannot be told moved from new` : `; a missing path is read against main's renames and deletions of the last ${RECENT_DAYS} days`}`;
  return `the baseline ${tick(short(b.sha))} is ${plural(b.behind, 'commit')}${b.age ? ` and ${b.age}` : ''} behind`;
}

function versionSaid(v, { bold }) {
  const name = bold ? '**Version:**' : 'Version';
  const cmd = v.kind === 'manual' ? 'next --manual' : 'next --train';
  if (v.why && v.ok == null) return `${name} not checked: ${v.why}`;
  if (v.ok) return `${name} ${v.said} is \`versions.mjs ${cmd}\` from main's ${v.main}`;
  return `${name} says ${v.said}, but \`versions.mjs ${cmd}\` from main's ${v.main} is ${v.expected ?? `nothing (${v.why})`}`;
}

const before = (r) => (r.baseline.sha ? 'the baseline' : "main's recent history");
const onMainSaid = (r) => {
  const on = r.checked - r.stale.length - r.unplaced.length;
  if (!r.checked) return 'the plan names no paths to check';
  return `${on === r.checked ? `all ${plural(r.checked, 'planned path')}` : `${on} of ${plural(r.checked, 'planned path')}`} on main`;
};

export function planSummary(r) {
  const b = r.baseline;
  const v = r.version;
  const cmd = v.kind === 'manual' ? 'next --manual' : 'next --train';
  const parts = [];
  if (r.stale.length) {
    const named = r.stale.slice(0, SUMMARY_NAMES).map((s) => `#${s.car} ${staleSaid(s, plain)}`);
    parts.push(`${plural(r.stale.length, 'planned path')} not on main (${named.join(', ')}${r.stale.length > SUMMARY_NAMES ? `, ${r.stale.length - SUMMARY_NAMES} more` : ''})`);
  } else if (r.checked) parts.push(onMainSaid(r));
  if (r.emptied.length) parts.push(`re-read the brief of ${r.emptied.map((n) => `#${n}`).join(', ')} before it starts`);
  if (r.unplaced.length) parts.push(`${r.unplaced.length} on neither main nor ${before(r)} (new files?)`);
  if (b.sha) parts.push(`baseline ${short(b.sha)} ${plural(b.behind, 'commit')}${b.age ? `, ${b.age}` : ''} behind`);
  else if (b.said) parts.push(`baseline ${b.said} unreadable`);
  if (r.changed?.length) parts.push(`main changed under ${plural(r.changed.length, 'car')} since it (${r.changed.map((c) => `#${c.car} ${plural(c.files.length, 'file')}`).join(', ')})`);
  else if (r.changedWhy && b.sha) parts.push('what changed under the cars not read');
  if (v.ok) parts.push(`Version ${v.said} agrees (${cmd})`);
  else if (v.ok === false) parts.push(`Version ${v.said}, but ${cmd} is ${v.expected ?? `nothing (${v.why})`}`);
  else if (v.said) parts.push(`Version not checked (${v.why})`);
  const missing = [!r.checked && 'touches', !b.said && 'Baseline line', !v.said && 'Version line'].filter(Boolean);
  if (missing.length) parts.push(`no ${missing.join(', no ')}`);
  // One clause of a log line split by `; ` and ` | `: none of them in it, no backtick.
  return `plan vs main ${short(r.head)}${isStale(r) ? ' STALE' : ''}: ${parts.join(', ')}`.replace(/`/g, '').replace(/\|/g, '/').replace(/;/g, ',');
}

export function planComment(r, { local = null } = {}) {
  // A main that was not fetched may be behind: no base to cut from.
  const lead = local
    ? `**The plan, checked against the local \`${MAIN}\` = \`${short(r.head)}\`** (${local}: it may be behind, so the train branch is cut from a freshly fetched \`${MAIN}\`, not from it)`
    : `**The plan, checked against \`${MAIN}\` = \`${short(r.head)}\`**, which the train branch is cut from`;
  const notes = [];
  if (r.unplaced.length) notes.push(`${plural(r.unplaced.length, 'path')} on neither main nor ${before(r)}, so a file its car will create, or a typo: ${r.unplaced.map((u) => `#${u.car} ${code(u.touch)}`).join(', ')}`);
  const changed = changedComment(r);
  if (!isStale(r)) {
    return [`${lead}: ✅ ${onMainSaid(r)} · ${baselineSaid(r.baseline, code)} · ${versionSaid(r.version, { bold: true })}${notes.length ? ` · ${notes.join(' · ')}` : ''}.`, changed].filter(Boolean).join('\n\n');
  }
  const head = r.stale.length ? `⚠️ ${r.stale.length} of ${plural(r.checked, 'planned path')} ${r.stale.length === 1 ? 'is' : 'are'} not on main` : '⚠️ the **Version:** line disagrees';
  const lines = [`${lead}: ${head}. The train starts all the same; the conductor resolves this list before the first car (\`docs/designs/train-dispatcher.md\`, "The plan check").`];
  for (const s of r.stale) lines.push(`- #${s.car}: ${staleSaid(s, code)}`);
  for (const n of r.emptied) lines.push(`- **#${n}: none of its planned paths is on main: its brief is re-read before it starts.**`);
  for (const n of notes) lines.push(`- ${n}`);
  lines.push(`- ${baselineSaid(r.baseline, code)}`);
  lines.push(`- ${r.version.ok === false ? '⚠️ ' : ''}${versionSaid(r.version, { bold: true })}`);
  return [lines.join('\n'), changed].filter(Boolean).join('\n\n');
}

const listed = (items, max, tick = plain) => `${items.slice(0, max).map(tick).join(', ')}${items.length > max ? ` and ${items.length - max} more` : ''}`;
const commitSaid = (k) => {
  const subject = [...String(k.subject ?? '').replace(/\s+/g, ' ').trim()];
  const said = subject.length > 90 ? `${subject.slice(0, 89).join('').trimEnd()}…` : subject.join('');
  return `${code(short(k.sha))} ${said}${k.pr ? ` (PR #${k.pr})` : ''}`;
};
const REREAD = `\`${RT}instructions/trains.md\`, "The re-read at the start"`;

/** Holds nothing: it asks the conductor for the re-read before the first gate. */
export function changedComment(r) {
  if (!r.changed?.length) {
    if (!r.changedWhy) return null;
    return `**What changed on main under each car since the baseline was not read** (${r.changedWhy}): the train starts all the same, and before the first gate the conductor reads each car's touched files against main by hand (${REREAD}).`;
  }
  const range = `${short(r.baseline.sha)}..${short(r.head)}`;
  const lines = [
    `**What changed on main under ${plural(r.changed.length, 'car')} since the baseline** (\`${range}\`; release bookkeeping left out). The train starts all the same: before the first gate the conductor reads each car's diffs (\`git log -p ${range} --\` and the car's files) against its issue, and where its scope, a number or a path moved, says so on the car's issue (${REREAD}).`,
  ];
  for (const c of r.changed) {
    const more = c.commits.length > CHANGED_COMMITS ? `; and ${plural(c.commits.length - CHANGED_COMMITS, 'commit')} more` : '';
    const by = c.commits.length ? `by ${c.commits.slice(0, CHANGED_COMMITS).map(commitSaid).join('; ')}${more}` : 'by a merge alone (no commit of its own names them)';
    lines.push(`- #${c.car}: ${listed(c.files, CHANGED_FILES, code)}, ${by}`);
  }
  return lines.join('\n');
}

const MAKE_UP_ITEMS = 10;

/** Holds nothing: the train starts whatever it says. */
export function makeUpStartComment(r, train, why = null) {
  const again = `\`node ${RT}train/plan-lint.mjs --train ${Number(train)}\``;
  if (!r) return `**The make-up was not read again at the start** (${why ?? 'no reason given'}): the train starts all the same, and the conductor runs ${again} before the first gate.`;
  const lead = `**The make-up, read again at the start** (\`plan-lint.mjs\`, #1422${r.read ? `, against \`${MAIN}\` = \`${short(r.read)}\`` : ''})`;
  if (r.ready) return `${lead}: ✅ ready${r.warnings ? `, ${plural(r.warnings, 'warning')}` : ''}.`;
  const errors = (r.sections ?? []).flatMap((s) => s.items ?? []).filter((i) => i.level === 'error');
  const lines = [`${lead}: ❌ not ready: ${plural(r.errors ?? errors.length, 'item')}. The train starts all the same; the conductor resolves each before the first gate, on the car's issue or in the plan table, and runs ${again} again.`];
  for (const e of errors.slice(0, MAKE_UP_ITEMS)) lines.push(`- ❌ ${e.text}`);
  if (errors.length > MAKE_UP_ITEMS) lines.push(`- and ${errors.length - MAKE_UP_ITEMS} more: ${again} lists them`);
  return lines.join('\n');
}

export const notCheckedComment = (why) => `**The plan was not checked** against \`${MAIN}\` (${why}): the train starts all the same; re-read its touches, baseline and version by hand.`;

export function changesOf(text) {
  const words = String(text).split('\0').map((w) => w.replace(/^\n+/, ''));
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const status = words[i].match(/^([A-Z])\d*$/)?.[1];
    if (!status) continue;
    if (status === 'R' || status === 'C') {
      out.push({ status, from: words[i + 1], to: words[i + 2] });
      i += 2;
    } else {
      out.push({ status, from: words[i + 1], to: null });
      i += 1;
    }
  }
  return out;
}

/** Each commit opens with a record separator; its header ends at the first NUL, its files follow, one per NUL. */
export function commitsOf(text) {
  return String(text)
    .split('\x1e')
    .filter((chunk) => chunk.includes('\x1f'))
    .map((chunk) => {
      const [header, ...rest] = chunk.split('\0');
      const at = header.indexOf('\x1f');
      return { sha: header.slice(0, at).trim(), subject: header.slice(at + 1), files: rest.map((f) => f.replace(/^\n+/, '')).filter(Boolean) };
    });
}

/** `fetched` says when the main read is only the local one. */
export function gitRepo({ git, ref = MAIN, fetch = false, fetchFailed = null, versionFile }) {
  // A file that cannot be resolved is said by the version's reason, never thrown: the check reports, never blocks.
  let file = versionFile;
  let unresolved = null;
  if (file === undefined) {
    try {
      file = releaseFiles().version;
    } catch (error) {
      unresolved = error;
    }
  }
  const ok = (args, what) => {
    const r = git(args);
    if (r.status !== 0) throw new Error(`${what}: ${String(r.error || r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0]}`);
    return r.stdout;
  };
  const repo = { fetched: fetchFailed ? `the fetch failed (${String(fetchFailed).slice(0, 120)}), so the local ${ref}` : null, versionName: file ? shortName(file) : 'version file' };
  if (fetch) {
    const r = git(['fetch', '-q', 'origin', 'main']);
    repo.fetched = r.status === 0 ? 'yes' : `the fetch failed (${String(r.error || r.stderr || `exit ${r.status}`).trim().split('\n')[0].slice(0, 120)}), so the local ${ref}`;
  }
  /** A pinned commit's files with those of the release it names, which git does not hold. */
  const treeAt = (sha) => {
    const tree = ok(['ls-tree', '-r', '-z', '--name-only', sha], `the tree of ${short(sha)} could not be read`).split('\0').filter(Boolean);
    if (!tree.includes(PIN_FILE)) return tree;
    const { pin } = systemAt((rev, file) => (tree.includes(file) ? ok(['show', `${rev}:${file}`], `${file} at ${short(rev)} could not be read`) : null), sha);
    return [...new Set([...tree, ...Object.keys(installedManifest(pin).files)])];
  };
  const trees = new Map();
  const diffs = new Map();
  Object.assign(repo, {
    head: () => ok(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], `${ref} could not be read`).trim(),
    files: (sha) => {
      if (!trees.has(sha)) trees.set(sha, treeAt(sha));
      return trees.get(sha);
    },
    // An abbreviation git cannot place reads as none.
    resolve: (said) => {
      const r = git(['rev-parse', '--verify', '--quiet', `${said}^{commit}`]);
      return r.status === 0 ? r.stdout.trim() : null;
    },
    behind: (base, head) => Number(ok(['rev-list', '--count', `${base}..${head}`], 'the commits since the baseline could not be counted').trim()),
    dateOf: (sha) => {
      const r = git(['show', '-s', '--format=%cI', sha]);
      const at = new Date(String(r.stdout).trim());
      return r.status === 0 && !Number.isNaN(at.getTime()) ? at : null;
    },
    changes: (base, head) => {
      const key = `${base} ${head}`;
      if (!diffs.has(key)) diffs.set(key, changesOf(ok(['-c', 'diff.renameLimit=0', 'diff', '--name-status', '-z', '-M', base, head], 'the changes since the baseline could not be read')));
      return diffs.get(key);
    },
    // Merges left out: a merge's own diff repeats its commits'.
    touched: (base, head, files) => commitsOf(ok(['--literal-pathspecs', 'log', '--reverse', '--no-merges', '--diff-filter=AMT', '--format=%x1e%H%x1f%s', '--name-only', '-z', `${base}..${head}`, '--', ...files], 'the commits since the baseline could not be read')),
    // A car's merge into its train branch comes before the train's release into main. Never throws.
    prOf: (sha, head) => {
      const r = git(['log', '--ancestry-path', '--merges', '--topo-order', '--reverse', '--format=%s', `${sha}..${head}`]);
      if (r.status !== 0) return null;
      const merges = String(r.stdout).split('\n');
      const merged = merges.map((s) => s.match(/^Merge pull request #(\d+) /)?.[1]).find(Boolean);
      if (merged) return Number(merged);
      if (merges.some((s) => s.trim())) return null;
      const own = git(['show', '-s', '--format=%s', sha]);
      const squashed = own.status === 0 ? String(own.stdout).trim().match(/\(#(\d+)\)$/)?.[1] : null;
      return squashed ? Number(squashed) : null;
    },
    recent: (head) => changesOf(ok(['-c', 'diff.renameLimit=0', 'log', `--since=${RECENT_DAYS}.days`, '--format=', '--name-status', '-z', '-M', '--diff-filter=RD', head], "main's recent renames could not be read")),
    version: (sha) => {
      if (unresolved) throw unresolved;
      if (!file) throw new Error(noVersionFile('the plan check of the **Version:** line'));
      const r = git(['show', `${sha}:${file}`]);
      if (r.status === 0) return r.stdout.trim();
      if (/does not exist|exists on disk, but not in/.test(String(r.stderr))) return null;
      throw new Error(String(r.stderr || `exit ${r.status}`).trim().split('\n')[0]);
    },
  });
  return repo;
}

export const MAKE_UP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plan-lint.mjs');

export const ghVia =
  (cmd, run, waits = TICK_WAITS) =>
  (args, input, opts = {}) =>
    ghRun(args, {
      ...opts,
      input,
      waits,
      run: (_gh, argv, o) => {
        const r = run(cmd, argv, { timeout: 60_000, ...(o.input == null ? {} : { input: o.input }) });
        if (r.status !== 0) throw Object.assign(new Error(`gh ${argv.slice(0, 2).join(' ')}: ${String(r.error || r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0].slice(0, 160)}`), { stderr: r.stderr });
        return String(r.stdout ?? '');
      },
    });

export const ghOrNull = (cmd, run, args, input) => {
  try {
    return ghVia(cmd, run)(args, input);
  } catch {
    return null;
  }
};

/** A child process: a dynamic import of the lint deadlocks under the dispatcher's top-level await. Never throws. */
export function makeUpAtStart(n, { gh, run, repo, read, repoName, lint = [process.execPath, MAKE_UP] }) {
  const notRead = (why) => ({ result: null, comment: makeUpStartComment(null, n, String(why).split('\n')[0].slice(0, 200)) });
  // A make-up is read only against a freshly fetched main.
  if (repo?.fetched && repo.fetched !== 'yes') return notRead(`main was not freshly fetched: ${repo.fetched}`);
  try {
    const facts = read(Number(n), { gh, repo });
    facts.labels = JSON.parse(gh(['issue', 'view', String(Number(n)), '--repo', repoName, '--json', 'labels', '--jq', '[.labels[].name]']));
    // A child's stdin is a socket, which /dev/stdin cannot open.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'make-up-'));
    let r;
    try {
      const file = path.join(dir, `train-${Number(n)}.json`);
      fs.writeFileSync(file, JSON.stringify(facts));
      // --journal: the child reads the train's manual steps, which this synchronous read cannot (#924).
      r = run(lint[0], [...lint.slice(1), '--stand-in', file, '--json', '--journal'], { timeout: 120_000 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    let result = null;
    try {
      result = JSON.parse(String(r.stdout ?? '').trim().split('\n').at(-1));
    } catch {
      result = null;
    }
    if (![0, 1].includes(r.status) || typeof result?.ready !== 'boolean' || result.unreadable) return notRead(result?.line ?? `plan-lint.mjs gave no verdict (${String(r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0].slice(0, 160)})`);
    return { result, comment: makeUpStartComment(result, n) };
  } catch (error) {
    return notRead(error?.message ?? error);
  }
}

/** A child process, so the signal never imports the lint; a make-up that could not be checked is refused too. */
export function makeUpRefusal(train, { spawn = spawnSync, script = MAKE_UP, env = process.env } = {}) {
  const n = Number(train);
  const r = spawn(process.execPath, [script, '--train', String(n), '--json'], { encoding: 'utf8', timeout: 300_000, env });
  let said = null;
  try {
    said = JSON.parse(String(r.stdout ?? '').trim().split('\n').at(-1));
  } catch {
    said = null;
  }
  if (r.status === 0 && said?.ready === true) return null;
  const err = String(r.stderr ?? '').trim().split('\n')[0].slice(0, 120);
  const why = said?.line ?? `plan-lint.mjs gave no answer (exit ${r.status ?? r.signal}${err ? `: ${err}` : ''})`;
  const lead = said?.ready === false && !said.unreadable ? why : `#${n}'s make-up could not be checked: ${why}`;
  return `${lead}. Fix it and run \`node ${RT}train/plan-lint.mjs --train ${n} --post\` again; --force passes it, for a person who has read why (#1422)`;
}

