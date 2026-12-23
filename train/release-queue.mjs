#!/usr/bin/env node
// node rational-trains/train/release-queue.mjs --pr 631 --train 616 [--target main | train/0.5.x] [--allow-overlap 711] [--dry-run]
// One car at a time under a machine-wide flock: touches and reviews, then `git merge origin/<target>` (never a rebase:
// the reviews are keyed by commit), the cloud tests on that tree, push, merge at exactly that head; with the train's
// Authority not given, the tested head is pushed and held for the owner's merge instead (exit 3, #1981).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { compare, display, isTrainLine, manifestOf, next, parse, releaseVersion, SYSTEM_LINE, trainLine, versionToken, written } from './versions.mjs';
import { readStatus } from '../quality/statuses.mjs';
import { queueExec, sleepSync } from './gh-bounded.mjs';
import { productFacts, REPO_ROOT } from '../lib/product.mjs';
import { githubHost } from '../lib/code-host/github/pr.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { copyAlone, mainStart, verifyCopyMerge } from './copy-update.mjs';
import { config, timeZone } from '../lib/config.mjs';
import { CHANGELOG_ANCHOR, releaseFiles, shortName, withManifestVersion } from './release-files.mjs';
import { readJson, stateRoot } from '../lib/files.mjs';
import { lockCommand, probe } from '../lib/lock.mjs';
import { planRow } from '../lib/issue-refs.mjs';
import { missingOnly } from '../ci/static/ratchet.mjs';
import { carLastRun, cloudRunCache, skipIfPassed } from './queue-skip.mjs';
import { crapGate, crapHeld } from './queue-crap.mjs';
import { viewsStep } from './queue-views.mjs';
import { checkReviews } from './queue-reviews.mjs';
import { checkDoneIds } from './queue-done-ids.mjs';
import { checkLockedTests } from './queue-locked-tests.mjs';
import { startHolds } from './queue-holds.mjs';
import { checkTripwire } from './tripwire.mjs';
import { carIssue, carNoteRefusal, issueOfBranch, issueOfTitle, knownCar, noteWhere, prAtHead } from './queue-notes.mjs';
import { trainCarried } from './queue-history.mjs';
import { backToEntry, leaveAsFound } from './queue-back.mjs';
import { HEAD_POLL_MS, HEAD_WAIT_MS, publishHead, treeTests, valueOf, waitForHead } from './queue-ci.mjs';
import { authorityHold, heldComment } from './queue-authority.mjs';
import { tagRelease } from './release-tag.mjs';
import { publishReleases } from './queue-artifacts.mjs';
import { recordStop, stopComment, stopHint } from './queue-stop.mjs';
import { teed } from './command-result.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { checkGo, goHold, refreshCommand } from './plan-digest.mjs';
import { checkRedChecks, checkReleaseReview, coAuthorOf, isTrainBranch, releaseHoldOf } from './queue-release-review.mjs';
import { holdingOf, orderOverlaps } from './queue-order.mjs';
import { lanesOf, queueLanes } from './lease.mjs';

export { cloudRunCache, stopHint, waitForHead };
export { issueOfBranch, issueOfPr, issueOfTitle, PR_HEAD_FIELDS } from './queue-notes.mjs';

/** The queue's lock: machine-wide and shared by every deployment on this machine, on purpose (#1637): one box, one release. */
export const LOCK = path.join(stateRoot(), 'release.lock');
/** What a car into a train branch may not change, and what the release writes. */
export const RELEASE_FILES = [...releaseFiles().list];

/** Into main a release run (`--release`), whose static analysis also fails on slack below a baseline. */
export const cloudTestArgs = (target) => (target === 'main' ? ['--release', 'release-queue'] : ['release-queue']);

/** Only this run's own summary counts: a wrapper that stopped before writing one leaves the last run's there. */
const ownRun = (now, before) => (now?.run && now.run !== before ? now : null);

/** A failure's evidence, given the report its own run wrote (#2115); null with none. */
function withReport(error, own) {
  const evidence = error?.evidence ?? null;
  if (evidence && own?.report) evidence.report = own.report;
  return evidence;
}

/**
 * Into main, a failure only an enforced tool's missing result caused is run once more; anything else stops at once. Its
 * output is kept beside the run's cache, and a failure carries it with the report this run wrote (#2115).
 */
export function runCloudTests({ sh, target, log = () => {}, readCache = readJson, cacheFile = null }) {
  const file = cacheFile ?? cloudRunCache(sh('git', ['branch', '--show-current']).trim());
  const output = `${file.replace(/\.json$/, '')}.log`;
  const said = (tools) => tools.map((t) => `${t.tool} (${t.reason})`).join('; ');
  for (let attempt = 1; ; attempt += 1) {
    const before = readCache(file)?.run ?? null;
    try {
      return sh(`${systemPrefix()}ci/cloud-test.sh`, cloudTestArgs(target), { inherit: true, log: output });
    } catch (error) {
      const own = ownRun(readCache(file), before);
      const evidence = withReport(error, own);
      const tools = target === 'main' && own ? missingOnly(own) : null;
      if (!tools) throw error;
      if (attempt > 1) throw Object.assign(new Error(`the release run failed twice because an enforced static tool did not run: ${said(tools)}`), { evidence });
      log(`== the release run failed only because an enforced static tool did not run: ${said(tools)}; running the cloud tests once more (#1700)`);
    }
  }
}

/**
 * Into main, an enforced crapper's coverage build and gate, with no slack (#974); into a train branch neither: the
 * release into main measures every car's change at once (#1227).
 * @param {{ target: string, step: (name: string, fn: () => Promise<any>) => Promise<any>, sh: Function, head: string, log: (line: string) => void, held?: () => boolean, gate?: typeof crapGate }} o
 */
export async function crapStep({ target, step, sh, head, log, held = crapHeld, gate = crapGate }) {
  if (!held()) return;
  if (target !== 'main') return log("== crapper: checked at the train's release into main");
  return step('crapper on a coverage build of the tree being merged', async () => gate({ sh, head, log, release: true }));
}

/** Null when the product names none; its old place beside this script under RT_PRODUCT_FACTS=off. */
export const HOT_FILES = (() => {
  const rel = productFacts().calibrationPlace('hotFiles');
  return rel ? path.join(REPO_ROOT, rel) : null;
})();

/** It only marks an overlap. */
export function hotFiles(file = HOT_FILES) {
  if (!file) return [];
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).files.map((f) => f.path);
  } catch {
    return [];
  }
}

/** An escaped pipe stays in its cell. */
const cellsOf = (line) => line.replace(/\\\|/g, '\0').split('|').slice(1, -1).map((c) => c.replace(/\0/g, '|').trim());

const expandBraces = (t) => {
  const m = t.match(/^(.*)\{([^{}]+)\}(.*)$/);
  return m ? m[2].split(',').map((alt) => `${m[1]}${alt.trim()}${m[3]}`) : [t];
};

/** #1596: one spelling of a path, which the queue matches and the journal records alike. @param {string} t */
const spelled = (t) => t.replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/');

const FILE_WORD = /(?:^|[\s,;(])((?:[\w.-]+\/)*[\w-][\w.-]*\.(?:md|mjs|cjs|js|jsx|ts|tsx|json|sh|sql|ya?ml|css|html)|(?:[\w.-]+\/)+)(?=$|[\s,;:)])/g;

/** A bare file name stands for that name anywhere; a glob in backticks is a touch, `*.sql` included. */
export function plannedTouches(body) {
  const out = {};
  for (const { car, cell } of planRows(body)) {
    if (cell == null) continue;
    const ticked = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter((t) => /^[\w.*?][\w./@{},*?-]*$/.test(t) && /[./]/.test(t));
    const bare = [...cell.replace(/`[^`]*`/g, ' ').matchAll(FILE_WORD)].map((m) => m[1]);
    const touches = [...ticked, ...bare].flatMap(expandBraces).map(spelled).filter(Boolean);
    out[car] = [...new Set([...(out[car] ?? []), ...touches])];
  }
  return out;
}

/** #1596: the plan's touches in the queue's spelling, each once and sorted, so a reordered or repeated cell is the same plan. @param {string[]} touches */
export const normalTouches = (touches) => [...new Set(touches.map(spelled))].sort();

/** plannedTouches leaves such a car out altogether, so a check that walks its answer never sees it. */
export function rowsWithoutTouches(body) {
  return [...new Set([...planRows(body)].filter((r) => r.cell == null).map((r) => r.car))];
}

/** Null for a car whose rows have none. */
export function touchCells(body) {
  const out = {};
  for (const { car, cell } of planRows(body)) out[car] ??= cell;
  return out;
}

function* planRows(body) {
  let col = -1;
  for (const line of String(body ?? '').split('\n')) {
    if (!line.trim().startsWith('|')) {
      col = -1;
      continue;
    }
    const cells = cellsOf(line.trim());
    const car = planRow(line)?.car;
    // A car's row is never the header, whatever its cells say; a header in bold or code is the header still.
    const header = car ? -1 : cells.findIndex((c) => /^[*_`]*touches\b/i.test(c));
    if (header >= 0) {
      col = header;
      continue;
    }
    if (car) yield { car, cell: col < 0 ? null : (cells[col] ?? null) };
  }
}

const isGlob = (t) => /[*?]/.test(t);

/** Matched by hand, never a RegExp built from the plan's text (semgrep's detect-non-literal-regexp). */
const partMatches = (g, p) => {
  let gi = 0;
  let pi = 0;
  let star = -1;
  let mark = 0;
  while (pi < p.length) {
    if (gi < g.length && g[gi] === '*') {
      while (g[gi] === '*') gi++;
      star = gi;
      mark = pi;
    } else if (gi < g.length && (g[gi] === '?' || g[gi] === p[pi])) {
      gi++;
      pi++;
    } else if (star >= 0) {
      gi = star;
      pi = ++mark;
    } else return false;
  }
  while (g[gi] === '*') gi++;
  return gi === g.length;
};
const partsOf = (t) => t.replace(/\/+$/, '').split('/');

const globCovers = (gs, ps) => {
  if (!gs.length) return true;
  if (gs[0] === '**') return gs.length === 1 || ps.some((_, i) => globCovers(gs.slice(1), ps.slice(i)));
  return ps.length > 0 && partMatches(gs[0], ps[0]) && globCovers(gs.slice(1), ps.slice(1));
};

/** A last part with an extension is a file, and nothing lies under it. */
const canBeFolder = (t) => t.endsWith('/') || !/[^./][^/]*\.[^./*?]+$/.test(t);

/** Two wildcard parts are taken to meet: a held car can be let through, a missed overlap is a merge conflict later. */
const partsMeet = (as, bs, aDir = true, bDir = true) => {
  if (!as.length || !bs.length) return (!as.length && !bs.length) || (!as.length ? aDir : bDir) || [...as, ...bs].every((x) => x === '**');
  if (as[0] === '**') return partsMeet(as.slice(1), bs, aDir, bDir) || partsMeet(as, bs.slice(1), aDir, bDir);
  if (bs[0] === '**') return partsMeet(as, bs.slice(1), aDir, bDir) || partsMeet(as.slice(1), bs, aDir, bDir);
  const [a, b] = [as[0], bs[0]];
  const meet = isGlob(a) ? (isGlob(b) ? true : partMatches(a, b)) : isGlob(b) ? partMatches(b, a) : a === b;
  return meet && partsMeet(as.slice(1), bs.slice(1), aDir, bDir);
};

export function inTouch(file, touch) {
  if (isGlob(touch)) {
    const gs = partsOf(touch);
    return gs.length === 1 ? partMatches(gs[0], path.posix.basename(file)) : globCovers(gs, file.split('/'));
  }
  if (touch.endsWith('/')) return file.startsWith(touch);
  if (touch.includes('/')) return file === touch || file.startsWith(`${touch}/`);
  return path.posix.basename(file) === touch;
}

export const parseCars = (text) => String(text ?? '').split(/[\s,]+/).map((t) => Number(t.replace(/^#/, ''))).filter((n) => Number.isInteger(n) && n > 0);
/** parseCars drops them, so a command line refuses them instead of reading no allowance. */
export const unreadableCars = (text) => String(text ?? '').split(/[\s,]+/).filter(Boolean).filter((t) => !/^#?[1-9]\d*$/.test(t));

/** Its PRs' files, else its pushed branches' diff, else its planned touches; throws when the train cannot be read. */
export function movingCars({ pr = null, issue, train, target = null, sh, readStatusImpl = readStatus, body = null, host = githubHost({ sh }) }) {
  const gh = (args) => sh('gh', args);
  const cars = JSON.parse(gh(['api', `repos/{owner}/{repo}/issues/${Number(train)}/sub_issues?per_page=100`, '--jq', '[.[].number]']));
  /** @type {{ car: number, status: string, source?: string, files?: string[], touches?: string[] }[]} */
  const moving = [];
  for (const car of cars.map(Number).filter((n) => n !== issue)) {
    const status = readStatusImpl(car, { gh }).status;
    if (status === 'In Progress' || status === 'Ready for Deployment') moving.push({ car, status });
  }
  let open = null;
  let branches = null;
  let fetchedTarget = null;
  let planned = body == null ? null : plannedTouches(body);
  for (const m of moving) {
    open ??= valueOf(host.openPrs());
    const prs = open.filter((p) => p.number !== pr && (issueOfBranch(p.branch) === m.car || issueOfTitle(p.title) === m.car));
    if (prs.length) {
      m.source = prs.map((p) => `PR #${p.number}`).join(', ');
      // A renamed file's old path too, as the car asking counts both of its own.
      m.files = [...new Set(prs.flatMap((p) => valueOf(host.files(p.number))))];
      continue;
    }
    if (target) {
      branches ??= sh('git', ['ls-remote', '--heads', 'origin']).split('\n').map((l) => l.split('\t')[1]?.replace(/^refs\/heads\//, '')).filter(Boolean);
      // Every pushed branch that names the car: a fix split off or a restart touches what any of them does.
      const named = branches.filter((b) => /^(feat|fix)\//.test(b) && issueOfBranch(b) === m.car);
      // Diffed against the target as GitHub has it now: a local origin/<target> may be missing or behind.
      if (named.length && !fetchedTarget) {
        fetchedTarget = branches.includes(target) ? (sh('git', ['fetch', '-q', 'origin', `+refs/heads/${target}:refs/remotes/origin/${target}`]), 'yes') : 'missing';
      }
      if (named.length && fetchedTarget === 'yes') {
        const files = new Set();
        for (const branch of named) {
          sh('git', ['fetch', '-q', 'origin', branch]);
          // --no-renames: a rename is its old path and its new one, as a PR's files are above.
          for (const f of sh('git', ['diff', '--name-only', '--no-renames', `origin/${target}...FETCH_HEAD`]).split('\n').filter(Boolean)) files.add(f);
        }
        m.source = named.map((b) => `branch ${b}`).join(', ');
        m.files = [...files];
        continue;
      }
    }
    planned ??= plannedTouches(gh(['issue', 'view', String(train), '--json', 'body', '--jq', '.body']));
    m.source = 'its planned touches';
    m.touches = planned[m.car] ?? [];
  }
  return moving;
}

export const isRootFile = (t, root = REPO_ROOT) => !t.includes('/') && !isGlob(t) && Boolean(fs.statSync(path.join(root, t), { throwIfNoEntry: false })?.isFile());
/** A file of that name can be under the folder, and neither inTouch way round sees it; a root file is that file (#94). */
const bareAndDir = (a, b, rootFile) => !a.includes('/') && b.endsWith('/') && !rootFile(a);
function globsMeet(a, b, rootFile) {
  const [as, bs] = [partsOf(a), partsOf(b)];
  // Bare by the touch as written, not by its parts: `docs/` is one part and a folder from the root.
  const [bareA, bareB] = [!a.includes('/'), !b.includes('/')];
  if (bareA && bareB) return partsMeet(as, bs);
  if (bareA || bareB) {
    const [bare, other, os] = bareA ? [as[0], b, bs] : [bs[0], a, as];
    const last = os.at(-1);
    // Any touch that can be a folder, not only one ending in `/`.
    return rootFile(bare) ? inTouch(bare, other) : canBeFolder(other) || last === '**' || partsMeet([bare], [last]);
  }
  return partsMeet(as, bs, canBeFolder(a), canBeFolder(b));
}
export const touchesMeet = (a, b, rootFile = isRootFile) => (isGlob(a) || isGlob(b) ? globsMeet(a, b, rootFile) : inTouch(a, b) || inTouch(b, a) || bareAndDir(a, b, rootFile) || bareAndDir(b, a, rootFile));

const isHot = (item, hot) => hot.includes(item) || (!item.includes('/') && hot.some((h) => path.posix.basename(h) === item));

export const namedOverlap = (m, hot = hotFiles()) => `#${m.car} (${m.status}, ${m.source}): ${m.shared.map((f) => (isHot(f, hot) ? `${f} (hot)` : f)).join(', ')}`;

/** `held` are the overlaps not named in `allow` that share more than info (#1873); `unmatched` touches name no file of the repository and hold nothing. */
export function startCheck({ train, car, allow = [], sh, readStatusImpl = readStatus, body = null, files = null }) {
  const text = body ?? sh('gh', ['issue', 'view', String(train), '--json', 'body', '--jq', '.body']);
  const touches = (plannedTouches(text)[car] ?? []).filter((t) => !RELEASE_FILES.includes(t));
  const unmatched = files ? touches.filter((t) => !files.some((f) => inTouch(f, t))) : [];
  if (!touches.length) return { touches, unmatched, overlaps: [], allowed: [], held: [] };
  // The train branch its cars' branches are diffed against: train/<Version>.
  const version = versionToken(String(text).match(/^\s*\*\*Version(?::\*\*|\*\*\s*:)\s*(.*)$/im)?.[1]);
  const moving = movingCars({ issue: car, train, target: version ? `train/${version}` : null, sh, readStatusImpl, body: text });
  const overlaps = moving
    .map((m) => {
      const shared = m.files
        ? m.files.filter((f) => !RELEASE_FILES.includes(f) && touches.some((t) => inTouch(f, t)))
        : m.touches.flatMap((u) => touches.filter((t) => touchesMeet(t, u, files ? (f) => files.includes(f) : undefined)).map((t) => (t === u ? t : `${t} ~ ${u}`)));
      return { ...m, shared: [...new Set(shared)] };
    })
    .filter((m) => m.shared.length);
  return { touches, unmatched, overlaps, allowed: overlaps.filter((m) => allow.includes(m.car)), held: overlaps.filter((m) => !allow.includes(m.car) && holdingOf(m.shared).length) };
}

/** Throws, step "start", nothing merged, when a car in progress holds it or the train cannot be read (#1873: queue-order.mjs). */
export function touchesCheck({ pr, issue, train, target, files, allow = [], sh, readStatusImpl = readStatus, hot = hotFiles(), log = () => {}, release = releaseFiles(), host }) {
  const ours = files.filter((f) => !release.list.includes(f));
  let found;
  try {
    found = movingCars({ pr, issue, train, target, sh, readStatusImpl, host })
      .map((m) => ({ ...m, shared: ours.filter((f) => (m.files ? m.files.includes(f) : m.touches.some((t) => inTouch(f, t)))) }))
      .filter((m) => m.shared.length);
  } catch (error) {
    throw Object.assign(new Error(`the touches check could not read train #${train}'s cars (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}): nothing was released; run the queue again`), { step: 'start' });
  }
  return orderOverlaps({ pr, found, allow, named: (m) => namedOverlap(m, hot), log, count: ours.length });
}

/** The car's touches as the train's plan names them (#2087). @param {(cmd: string, args: string[]) => string} sh @param {number | null} train @param {number} car @returns {string[]} */
export const carPlanned = (sh, train, car) => plannedTouches(sh('gh', ['issue', 'view', String(train), '--json', 'body', '--jq', '.body']))[car] ?? [];

export const nextVersion = releaseVersion;

export function changelogSection(text, version) {
  const re = new RegExp(`(^|\\n)(## ${version.replace(/\./g, '\\.')} — [^\\n]*\\n[\\s\\S]*?)(?=\\n## |$)`);
  return String(text).match(re)?.[2]?.replace(/\n+$/, '\n') ?? null;
}

export function whatsNewSection(text, version) {
  const re = new RegExp(`(^|\\n)(## ${version.replace(/\./g, '\\.')}\\n[\\s\\S]*?)(?=\\n## |$)`);
  return String(text).match(re)?.[2]?.replace(/\n+$/, '\n') ?? null;
}

/** Given `date`, the day it is released: a car renumbered after a later one would keep its older date. */
export function withChangelog(targetText, section, from, to, date = null) {
  const s = section.replace(new RegExp(`^## ${from.replace(/\./g, '\\.')} — ([^\\n]*)`), (_, was) => `## ${to} — ${date ?? was}`);
  const at = targetText.indexOf(CHANGELOG_ANCHOR);
  if (at < 0) throw new Error('CHANGELOG.md has no "new entries" anchor');
  const cut = at + CHANGELOG_ANCHOR.length;
  return `${targetText.slice(0, cut)}\n${s.replace(/\n+$/, '')}\n${targetText.slice(cut)}`;
}

export function withWhatsNew(targetText, section, from, to) {
  const s = section.replace(new RegExp(`^## ${from.replace(/\./g, '\\.')}\\n`), `## ${to}\n`);
  const at = targetText.indexOf('\n-->\n');
  if (at < 0) throw new Error('the client notes file has no header comment');
  const cut = at + '\n-->\n'.length;
  return `${targetText.slice(0, cut)}\n${s.replace(/\n+$/, '')}\n${targetText.slice(cut)}`;
}

/** The car's own section comes out wherever the merge left it and goes back on top under `to`. */
export function placeNotes(text, section, from, to, sectionOf, withFn, date = null) {
  const dated = date && withFn === withChangelog ? section.replace(/^(## [^\n]* — )[^\n]*/, `$1${date}`) : section;
  if (from === to && sectionOf(text, to) === dated) return text;
  const base = text.includes(section) ? text.replace(section, '').replace(/\n{3,}/g, '\n\n') : text;
  return withFn(base, section, from, to, ...(withFn === withChangelog ? [date] : []));
}

export const releaseDay = (now = new Date(), zone = timeZone()) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

const MARK = { ours: '<<<<<<< ', base: '||||||| ', sep: '=======', theirs: '>>>>>>> ' };
/** Read without a trailing CR: git writes a CRLF file's markers with CRLF. */
const markerOf = (raw) => {
  const line = raw.replace(/\r$/, '');
  return line.startsWith(MARK.ours) ? 'ours' : line.startsWith(MARK.base) ? 'base' : line === MARK.sep ? 'sep' : line.startsWith(MARK.theirs) ? 'theirs' : null;
};
export const hasConflictMarkers = (text) => String(text).split('\n').some((l) => markerOf(l) === 'ours');

/** Both the default and diff3 styles; throws on a block with no end, or an ambiguous one. */
export function conflictBlocks(text) {
  const out = [];
  const blocks = [];
  let block = null;
  let state = 'out';
  for (const line of String(text).split('\n')) {
    if (state === 'out') {
      if (markerOf(line) === 'ours') {
        block = { ours: [], base: null, theirs: [] };
        state = 'ours';
      } else out.push(line);
      continue;
    }
    const marker = markerOf(line);
    if (state === 'ours' && marker === 'base') {
      block.base = [];
      state = 'base';
    } else if ((state === 'ours' || state === 'base') && marker === 'sep') state = 'theirs';
    else if (state === 'theirs' && marker === 'theirs') {
      out.push(...block.theirs);
      blocks.push(block);
      state = 'out';
    } else if (marker) throw new Error(`an ambiguous conflict block: a "${line.replace(/\r$/, '').slice(0, 20)}" line inside it`);
    else if (state === 'ours') block.ours.push(line);
    else if (state === 'base') block.base.push(line);
    else if (state === 'theirs') block.theirs.push(line);
  }
  if (state !== 'out') throw new Error('an unterminated conflict block');
  return { text: out.join('\n'), blocks };
}

export const resolveToTarget = (text) => conflictBlocks(text).text;

const counts = (lines) => lines.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map());

const beyond = (a, b) => {
  const left = counts(b);
  return a.filter((l) => {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    return n === 0;
  });
};

const keyOf = (line) => line.match(/^\s*"([^"]+)"\s*:/)?.[1] ?? null;

/** With a block's base side the car's change is exact; without one, a line the base already had is the target's. */
export function lostChanges(blocks, { file = '', car = null, base = null, manifest = releaseFiles().manifest } = {}) {
  const [carCount, baseCount] = [counts(car ?? []), counts(base ?? [])];
  const lost = [];
  for (const block of blocks) {
    const { ours, theirs } = block;
    if (block.base == null) {
      const added = car && base ? beyond(ours, theirs).filter((l) => (carCount.get(l) ?? 0) > (baseCount.get(l) ?? 0)) : beyond(ours, theirs);
      lost.push(...added.map((line) => ({ line, removed: false })));
      continue;
    }
    // What the car added that the target did not add as well, line for line.
    lost.push(...beyond(beyond(ours, block.base), beyond(theirs, block.base)).map((line) => ({ line, removed: false })));
    const [mine, target] = [counts(ours), counts(theirs)];
    const json = file === manifest;
    const targetKeys = new Set(theirs.filter((l) => !mine.has(l)).map(keyOf).filter(Boolean));
    const myKeys = new Set(ours.map(keyOf).filter(Boolean));
    for (const gone of beyond(block.base, ours)) {
      // In package.json a key the car still has was rewritten, not removed: its new line is counted above.
      if (json && myKeys.has(keyOf(gone))) continue;
      const kept = (target.get(gone) ?? 0) > (mine.get(gone) ?? 0);
      const rekeyed = json && keyOf(gone) != null && targetKeys.has(keyOf(gone));
      if (kept || rekeyed) lost.push({ line: gone, removed: true });
    }
  }
  return lost;
}

const rewritten = (file, release) => file === release.version || file === release.generated;

/** Any other line is the car's work, and the run stops rather than lose it without a word. */
export function putBack(file, line, own = new Set(), release = releaseFiles()) {
  if (!line.trim()) return true;
  if (rewritten(file, release)) return true;
  if (file === release.manifest) return /^\s*"version"\s*:/.test(line);
  return own.has(line);
}

/** Null `text` takes the target's whole file; throws when the target deleted a file the car changed. */
function resolveRelease(file, { text, show, target, base = null, own = new Set(), release = releaseFiles() }) {
  const lines = (t) => (t == null ? null : String(t).split('\n'));
  // What a later step puts back is no loss; a removal is named as one.
  const lost = (changes) => changes.filter((c) => !putBack(file, c.line, own, release)).map((c) => (c.removed ? `(removed) ${c.line.trim()}` : c.line));
  const ours = show('HEAD');
  if (text != null && hasConflictMarkers(text)) {
    const { text: resolved, blocks } = conflictBlocks(text);
    return { file, text: resolved, lost: lost(lostChanges(blocks, { file, car: lines(ours), base: lines(base), manifest: release.manifest })) };
  }
  const theirs = show(`origin/${target}`);
  if (theirs == null) throw new Error(`${file}: the target deleted it and the car changed it, so there is no target side to take: resolve it by hand`);
  if (ours == null) return { file, text: null, lost: rewritten(file, release) ? [] : ['(the car deleted the file)'] };
  // The whole file is one block, its base the merge base's file.
  return { file, text: null, lost: lost(lostChanges([{ ours: lines(ours), base: lines(base) ?? [], theirs: lines(theirs) }], { file, manifest: release.manifest })) };
}

/** A step's message is cut at 300 characters. */
function lostLinesRefusal(resolved, target) {
  const lost = resolved.filter((r) => r.lost.length);
  const lines = lost.flatMap((r) => r.lost);
  const sample = lines.slice(0, 2).map((l) => l.trim().slice(0, 40));
  return `the target's side would drop ${lines.length} line(s) of the car's own in ${lost.map((r) => r.file).join(', ')} (${sample.join(' | ')}${lines.length > sample.length ? ' | …' : ''}), which no later step puts back: merge origin/${target} into the car by hand, keep both sides, push, then run the queue again`;
}


/** Null for a car into a train branch: only a merge that takes a version is announced. */
export function announcement({ pr, version = null, targetBranch, targetSha, tipSha = null, files }) {
  if (isTrainBranch(targetBranch)) return null;
  // On the train line and in the system's own repository there are two next versions: a release outside a train, and the next train's.
  const free = !version ? '' : isTrainLine(version) || trainLine() === SYSTEM_LINE ? ` Next free version: ${written(next(version, { kind: 'manual' }))} (a manual release), ${written(next(version, { kind: 'train' }))} (the next train).` : ` Next free version: ${display(next(version, { kind: 'manual' }))}.`;
  // "is now" is the branch's tip: when another merge landed after this one, the two are said apart.
  const where = tipSha && tipSha !== targetSha ? `its merge commit is ${targetSha}, and ${targetBranch} is now ${tipSha}, another merge after it` : `${targetBranch} is now ${targetSha}`;
  return [
    `Release announcement: PR #${pr} merged into ${targetBranch}${version ? ` as v${written(version)}` : ''}; ${where}.${free}`,
    `Files it touched (${files.length}): ${files.join(', ')}`,
  ].join('\n');
}

/** Never cleared by the queue: a merge in progress may be someone's resolution by hand. */
export function interruptedState({ sh, exists = (f) => fs.existsSync(f), pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), waits = [1000, 2000] }) {
  let merging = false;
  try {
    merging = Boolean(sh('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).trim());
  } catch {
    // No MERGE_HEAD: no merge in progress.
  }
  if (merging) return 'a merge is in progress in this worktree, as an interrupted run leaves one: look at it (`git status`); if nobody is resolving it by hand, `git merge --abort`, then run the queue again';
  const lock = sh('git', ['rev-parse', '--git-path', 'index.lock']).trim();
  if (!lock) return null;
  // A git at work holds the lock for a moment: looked at again before it counts as a killed one's.
  for (const ms of [0, ...waits]) {
    if (ms) pause(ms);
    if (!exists(path.resolve(lock))) return null;
  }
  return `git's index lock is there (${lock}), as a git that was killed leaves it: when no git runs in this worktree, remove it, then run the queue again`;
}

/** A dry run puts the branch back where it found it; `reset --keep` refuses rather than overwrite a change. */
export async function releaseCar(opts) {
  const run = { carHead: null, made: null, pushing: false, car: null };
  const log = opts.log ?? ((l) => process.stdout.write(`${l}\n`));
  try {
    return await releaseSteps({ ...opts, run });
  } catch (error) {
    // A retry must find the PR's head checked out again, or the start check would hold it (#752).
    if (!opts.dryRun && run.carHead && !run.pushing) backToEntry({ sh: opts.sh, run, log });
    if (run.candidate && error?.merged === false) error.candidate = run.candidate;
    if (!opts.dryRun) await recordStop({ pr: opts.pr, error, recordImpl: opts.recordImpl });
    await lanesOf(opts.lanes).stop({ train: opts.train, car: run.car, pr: opts.pr, log, dryRun: opts.dryRun, error });
    throw error;
  } finally {
    if (opts.dryRun && run.carHead) leaveAsFound({ sh: opts.sh, carHead: run.carHead, log, release: opts.release });
  }
}


/** The tests a car skips: its held candidate unchanged on an unmoved target (#1981), else an earlier green run (#1780). */
const skipOf = async (authority, o, earlier) => (await authority?.tested(o)) ?? earlier();

/** Where a run ends before its push: a dry run, or a merge held for the owner (#1981); null goes on to the merge. */
async function beforeMerge({ dryRun, authority, pr, target, head, testedTarget, prHead, run, sh, host, log, version, files, train, touches, skipped }) {
  const overlapsAllowed = touches?.allowed ?? [];
  if (dryRun) {
    log(`== dry run: would push ${head.slice(0, 8)}, merge PR #${pr} into ${target}${version ? ` as v${written(version)}` : ''}`);
    return { pr, version, head, files, dryRun: true, overlapsAllowed };
  }
  const held = await authority?.park({ pr, target, head, testedTarget, prHead, run, sh, host, log });
  return held ? { pr, version, head, files, held, train, overlapsAllowed, testsSkipped: skipped } : null;
}

async function releaseSteps({ pr, target = 'main', train = null, dryRun = false, allowOverlap = [], sh, readFile = (f) => fs.readFileSync(f, 'utf8'), writeFile = (f, t) => fs.writeFileSync(f, t), log = (l) => process.stdout.write(`${l}\n`), releaseDate = releaseDay, readStatusImpl = readStatus, sleep, clock, headWaitMs = HEAD_WAIT_MS, headPollMs = HEAD_POLL_MS, run = { carHead: null, made: null, pushing: false, car: null }, release = releaseFiles(), localTests = !config().cloud, lastRun = null, recordImpl, reviews = null, releaseReview, redChecks, doneIds, lockedTests, tripwire, go, authority, tag = tagRelease, publish = null, mainStartImpl = mainStart, crapHeldImpl = crapHeld, testSourceImpl, ciClock, host = githubHost({ sh }), lanes }) {
  const step = async (name, fn) => {
    log(`== ${name}`);
    try {
      return await fn();
    } catch (error) {
      const why = String(error?.message ?? error).split('\n')[0].slice(0, 300);
      throw Object.assign(new Error(`${name}: ${why}`), { step: name, merged: error?.merged ?? false, version: error?.version ?? null, sha: error?.sha ?? null, copy: error?.copy ?? null, evidence: error?.evidence ?? null });
    }
  };
  const today = target === 'main';
  // Said as that, before the dirty check reads it as uncommitted work.
  const interrupted = interruptedState({ sh });
  if (interrupted) throw Object.assign(new Error(interrupted), { step: 'start' });
  // Only the car's own commits are released: anything uncommitted would ride into main.
  const dirtyAtStart = sh('git', ['status', '--porcelain']).trim();
  if (dirtyAtStart) throw Object.assign(new Error(`the worktree has uncommitted changes: commit or move them first\n${dirtyAtStart}`), { step: 'start' });
  const carHead = (run.carHead = sh('git', ['rev-parse', 'HEAD']).trim());
  const prHead = prAtHead({ pr, sh, carHead, host });
  const releaseHold = releaseHoldOf({ today, branch: prHead.branch, train, pr, check: releaseReview, red: redChecks, body: () => sh('gh', ['issue', 'view', String(train), '--json', 'body', '--jq', '.body']), host, clock: ciClock, log });
  const { copyUpdate = null, carVersion = null } = today ? mainStartImpl({ sh, target, head: carHead, release, readFile, log }) : {};
  const versioned = today && !copyUpdate;
  await goHold({ target, train, go, log });
  await releaseHold.start(carHead);
  // Into a train branch a car carries no version and no notes, only its fragment.
  let touches = null;
  if (!today) {
    if (!train) throw Object.assign(new Error(`a car into ${target} is checked against its train's other cars: give --train <the train issue> (#704)`), { step: 'start' });
    run.car = knownCar(prHead, { pr, train });
    sh('git', ['fetch', 'origin', target]);
    const base = sh('git', ['merge-base', carHead, `origin/${target}`]).trim();
    const status = sh('git', ['diff', '--name-status', `${base}..${carHead}`]).split('\n').filter(Boolean).map((l) => l.split('\t'));
    const changed = status.map((p) => p.at(-1));
    const versionOf = (rev) => { try { return JSON.parse(sh('git', ['show', `${rev}:${release.manifest}`])).version; } catch { return null; } };
    const carried = trainCarried({ sh, changed, release, base, head: carHead, planned: () => carPlanned(sh, train, carIssue(prHead, { pr, train })) });
    if (release.manifest && versionOf(base) !== versionOf(carHead)) carried.push(`${release.manifest} (its version)`);
    if (carried.length) throw Object.assign(new Error(`a car into ${target} carries no version and no notes, but this one changes ${carried.join(', ')}: put its note in ${noteWhere()}`), { step: 'start' });
    const issue = (run.car = carIssue(prHead, { pr, train }));
    await lanesOf(lanes).start({ train, car: issue, log, dryRun });
    // Before anything is merged or tested: a hold costs nothing. A rename touches both of its paths.
    const files = [...new Set(status.flatMap(([, ...paths]) => paths))];
    await startHolds({ reviews, doneIds, lockedTests, tripwire, pr, issue, train, head: carHead, base, files, sh, log, dryRun });
    // Its own fragment, added or changed: a deleted one, or another car's, is not its note; read after the Done-when hold's ingestion (PR #1899 C1).
    const refused = carNoteRefusal({ sh, target, issue, status, head: carHead, train });
    if (refused) throw Object.assign(new Error(refused), { step: 'start' });
    touches = touchesCheck({ pr, issue, train, target, files, allow: allowOverlap, sh, readStatusImpl, log, release, host });
  }
  const { changelog: notesFile, client: clientFile } = release;
  const carFiles = {};
  if (versioned) for (const f of [notesFile, clientFile].filter(Boolean)) carFiles[f] = readFile(f);
  // The car's own notes, which the version step puts back on top whatever a conflict did to them.
  const ownNotes = {};
  if (versioned) {
    const carThree = display(carVersion);
    ownNotes[notesFile] = new Set(changelogSection(carFiles[notesFile], carThree)?.split('\n') ?? []);
    if (clientFile) ownNotes[clientFile] = new Set(whatsNewSection(carFiles[clientFile], carThree)?.split('\n') ?? []);
  }

  await step(`bring origin/${target} in`, async () => {
    sh('git', ['fetch', 'origin', target]);
    const merged = spawnMerge(sh, target);
    if (merged.ok) return;
    // Whatever stops the merge from here is aborted, so the next run can start.
    try {
      const others = merged.conflicts.filter((f) => !release.list.includes(f));
      if (others.length) throw new Error(`conflicts outside the release files: ${others.join(', ')}`);
      // Only the conflicting hunks take the target's side; a hunk where both sides changed the same lines stops the run.
      const show = (f) => (rev) => {
        try {
          return sh('git', ['show', `${rev}:${f}`]);
        } catch {
          return null;
        }
      };
      const mergeBase = sh('git', ['merge-base', 'HEAD', `origin/${target}`]).trim();
      const resolved = merged.conflicts.map((f) => {
        let text = null;
        try {
          text = readFile(f);
        } catch {
          // Not in the worktree: the target's side, if it has one, is taken whole.
        }
        return resolveRelease(f, { text, show: show(f), target, base: show(f)(mergeBase), own: ownNotes[f], release });
      });
      if (resolved.some((r) => r.lost.length)) throw new Error(lostLinesRefusal(resolved, target));
      for (const r of resolved) {
        if (r.text != null) writeFile(r.file, r.text);
        else sh('git', ['checkout', `origin/${target}`, '--', r.file]);
        sh('git', ['add', '--', r.file]);
      }
      sh('git', ['commit', '--no-edit']);
    } catch (error) {
      try {
        sh('git', ['merge', '--abort']);
      } catch {
        throw new Error(`${String(error?.message ?? error).split('\n')[0]}; and the merge could not be aborted: run \`git merge --abort\` in this worktree`);
      }
      throw error;
    }
  });
  run.made = sh('git', ['rev-parse', 'HEAD']).trim();

  let version = null;
  if (versioned) {
    await step('take the next free version', async () => {
      const targetVersion = sh('git', ['show', `origin/${target}:${release.version}`]).trim();
      // A car that never bumped carries the version it branched from, whose notes are never the car's.
      const branchedFrom = sh('git', ['show', `${sh('git', ['merge-base', carHead, `origin/${target}`]).trim()}:${release.version}`]).trim();
      if (parse(branchedFrom) && compare(carVersion, branchedFrom) <= 0) throw new Error(`the car's ${shortName(release.version)} (${carVersion}) is not above the one it branched from (${branchedFrom}): bump it with versions.mjs write and write ${clientFile ? 'both notes' : 'its notes'} first (release.md)`);
      const carThree = display(carVersion);
      version = releaseVersion(carVersion, targetVersion);
      const shown = display(version);
      const notes = {
        changelog: changelogSection(carFiles[notesFile], carThree),
        whatsNew: clientFile ? whatsNewSection(carFiles[clientFile], carThree) : null,
      };
      if (!notes.changelog || (clientFile && !notes.whatsNew)) throw new Error(`the car has no ${shortName(!notes.changelog ? notesFile : clientFile)} section for ${carThree}: write ${clientFile ? 'both notes' : 'its notes'} first (CLAUDE.md)`);
      writeFile(notesFile, placeNotes(readFile(notesFile), notes.changelog, carThree, shown, changelogSection, withChangelog, releaseDate()));
      if (clientFile) writeFile(clientFile, placeNotes(readFile(clientFile), notes.whatsNew, carThree, shown, whatsNewSection, withWhatsNew));
      writeFile(release.version, `${written(version)}\n`);
      // Set by reading the JSON and checked as written: one that cannot be set stops here.
      if (release.manifest) {
        const text = readFile(release.manifest);
        const next = withManifestVersion(text, manifestOf(version), release.manifest);
        if (next !== text) writeFile(release.manifest, next);
      }
    });
  }

  await step('regenerate the generated files', async () => {
    // A copy update has no notes of the product to regenerate (#599).
    if (release.generate && !copyUpdate) sh(release.generate[0], release.generate.slice(1));
    // The release files only, never anything else in the tree.
    const dirty = sh('git', ['status', '--porcelain', '--', ...release.list]).trim();
    const stray = sh('git', ['status', '--porcelain']).split('\n').filter(Boolean).map((l) => l.slice(3)).filter((f) => !release.list.includes(f));
    if (stray.length) throw new Error(`files other than the release files changed: ${stray.join(', ')}`);
    if (dirty) {
      sh('git', ['add', '--', ...release.list]);
      sh('git', ['commit', '-m', `chore: release${version ? ` v${written(version)}` : ''} through the queue (#614)\n\n${coAuthorOf(train ? sh('gh', ['issue', 'view', String(train), '--json', 'body', '--jq', '.body']) : null)}`]);
    }
  });
  const head = (run.made = sh('git', ['rev-parse', 'HEAD']).trim());

  const files = sh('git', ['diff', '--name-only', `origin/${target}...HEAD`]).split('\n').filter(Boolean);
  if (copyUpdate) await step('the copy update is the copy alone', async () => copyAlone(files, copyUpdate, { sh, target }));
  await releaseHold.candidate({ head, carHead, run, dryRun, publish: () => publishHead({ sh, pr, head, run, host }) });
  const testedTarget = sh('git', ['rev-parse', `origin/${target}`]).trim();
  const skipped = dryRun ? null : await skipOf(authority, { pr, target, head, testedTarget, log }, () => skipIfPassed({ sh, target, head, carHead, lastRun, pr, log, recordImpl }));
  const cloudTests = () => step(`${localTests ? 'tests' : 'cloud tests'} on the tree being merged`, async () => {
    if (skipped || dryRun) return;
    runCloudTests({ sh, target, log });
  });
  await treeTests({ read: testSourceImpl, cloudTests, step, sh, pr, head, run, log, skipped, dryRun, clock: ciClock, host });
  if (!dryRun) {
    await viewsStep({ files, step, sh, log });
    await crapStep({ target, step, sh, head, log, held: crapHeldImpl });
  }

  const early = await beforeMerge({ dryRun, authority, pr, target, head, testedTarget, prHead, run, sh, host, log, version, files, train, touches, skipped });
  if (early) return early;
  await step('push and merge', async () => {
    // The target must still be what was tested: a push outside the queue during the cloud run would land untested.
    sh('git', ['fetch', 'origin', target]);
    if (sh('git', ['rev-parse', `origin/${target}`]).trim() !== testedTarget) throw new Error(`origin/${target} moved during the release: run the queue again`);
    // Pushed once: the CI path published it before its wait (#1194).
    if (!run.pushing) publishHead({ sh, pr, head, run, host });
    if (version) valueOf(host.setTitle(pr, retitle(valueOf(host.field(pr, 'title')), version)));
    await waitForHead({ pr, head, sh, sleep, clock, waitMs: headWaitMs, pollMs: headPollMs, log, host });
    // The target read again right before the merge: a push meanwhile never lands this car on an untested base.
    sh('git', ['fetch', 'origin', target]);
    if (sh('git', ['rev-parse', `origin/${target}`]).trim() !== testedTarget) throw new Error(`origin/${target} moved during the release: run the queue again`);
    mergeOrRead({ host, pr, head, version });
  });
  // The merge was issued: from here on a failure never says "nothing was merged".
  await step('confirm the merge', async () => {
    let state;
    try {
      state = valueOf(host.field(pr, 'state'));
    } catch (error) {
      throw Object.assign(new Error(`the merge was issued, its state unreadable (${String(error?.message ?? error).split('\n')[0]})`), { merged: 'issued', version });
    }
    if (state !== 'MERGED') throw Object.assign(new Error(`the merge was requested and PR #${pr} is ${state}`), { merged: 'issued', version });
    await authority?.merged({ pr, log });
  });
  // From here on the car IS merged: a failure says so.
  const merged = (fn) => async () => {
    try {
      return await fn();
    } catch (error) {
      throw Object.assign(error, { merged: true, version });
    }
  };
  // This PR's own merge commit, not the target's tip: another merge may land before the fetch.
  let own = '';
  let tip = null;
  const targetSha = await step('read the merged target', async () => {
    try {
      const commit = host.field(pr, 'mergeCommit');
      // Unreadable: the tip, which holds the merge.
      if (commit.ok) own = commit.value;
      sh('git', ['fetch', 'origin', target]);
      tip = sh('git', ['rev-parse', `origin/${target}`]).trim();
      return /^[0-9a-f]{40}$/.test(own) ? own : tip;
    } catch (error) {
      throw Object.assign(error, { merged: true, version, sha: /^[0-9a-f]{40}$/.test(own) ? own : null, copy: copyUpdate && { version: copyUpdate.version } });
    }
  });
  if (versioned) {
    const tagged = tag({ sh, sha: targetSha, log, exact: targetSha === own });
    if (tagged) publish?.({ tag: tagged, sh, log, train });
    await step('production serves the release', merged(async () => {
      sh('node', [`${systemPrefix()}quality/prod-verify.mjs`, '--version', display(version), '--pr', String(pr), '--sha', targetSha], { inherit: true });
    }));
  } else if (copyUpdate) await step('the copy update is verified at its merge', async () => verifyCopyMerge({ sh, version: copyUpdate.version, sha: targetSha, pr }));
  else {
    await step("the train branch's preview serves the merge", async () => {
      try {
        sh('node', [`${systemPrefix()}train/preview-verify.mjs`, '--branch', target, '--sha', targetSha, '--pr', String(pr)], { inherit: true });
      } catch (error) {
        throw Object.assign(error, { merged: true, version, sha: targetSha });
      }
    });
  }
  const note = announcement({ pr, version, targetBranch: target, targetSha, tipSha: tip, files });
  // Said in so many words, so the session reading this is not left looking for one to send.
  log(note ?? `== no announcement to send: PR #${pr} is a car merged into ${target}, and the train's status comment carries it; only a release into main is announced (#779)`);
  return { pr, version, head, targetSha, files, announcement: note, train, overlapsAllowed: touches?.allowed ?? [], testsSkipped: skipped, copyUpdate, letThrough: releaseHold.letThrough() };
}

export const retitle = (title, version) => (/^v\d+\.\d+\.\d+(\.\d+)? /.test(title) ? title.replace(/^v\d+\.\d+\.\d+(\.\d+)? /, `v${written(version)} `) : `v${written(version)} ${title}`);

/** In diff3 style, whatever the machine's git says, so each block carries its base side. */
function spawnMerge(sh, target) {
  try {
    sh('git', ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-edit', `origin/${target}`]);
    return { ok: true, conflicts: [] };
  } catch (error) {
    const conflicts = sh('git', ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
    const said = String(error?.stderr ?? error?.message ?? '').split('\n').map((l) => l.trim()).find(Boolean);
    if (!conflicts.length) throw new Error(`the merge failed without a conflict${said ? ` (${said.slice(0, 160)})` : ''}`);
    return { ok: false, conflicts };
  }
}

/** EPERM is one that runs as someone else. */
export function running(pid, kill = (p, s) => process.kill(p, s)) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** `gone` when the note names an ended process: SIGKILL never removes its note. */
export function holder(lock = LOCK, { alive = running } = {}) {
  let note;
  try {
    note = JSON.parse(fs.readFileSync(`${lock}.json`, 'utf8'));
  } catch {
    return null;
  }
  return { ...note, gone: alive(note?.pid) === false };
}

export const heldBy = (h) => (!h ? '' : h.gone ? `; its note names PR #${h.pr} (pid ${h.pid}, since ${h.since}), a run that has ended, so the note is stale and the holder unnamed` : ` by PR #${h.pr} (${h.cwd}) since ${h.since}`);

/** Every other release waits on the machine-wide lock: a call that hangs must end as a failure. */
export const CALL_LIMIT_MS = Object.freeze({
  gh: 60_000,
  merge: 180_000,
  gitNetwork: 300_000,
  git: 600_000,
  other: 300_000,
  // The cloud tests (a runner image, then a 30-min build limit) and prod-verify / preview-verify's own waits.
  inherit: 90 * 60_000,
});
export const RETRY_WAITS_MS = Object.freeze([5_000, 15_000]);

const GH_FIELDS = new Set(['-f', '-F', '--field', '--raw-field', '-X', '--method', '--input']);
/** Never a merge, a comment or any other write a second try could double. */
export function retrySafe(cmd, args) {
  if (cmd === 'git') return ['fetch', 'push', 'ls-remote'].includes(args[0]);
  if (cmd !== 'gh') return false;
  const [a, b] = args;
  if (['pr', 'issue'].includes(a)) return ['view', 'list'].includes(b);
  if (a !== 'api') return false;
  // A GraphQL query is a POST that only reads; a mutation is not.
  if (b === 'graphql') return !args.some((x) => /^query=\s*mutation\b/.test(String(x)));
  // A REST call with fields or a method is a write (gh posts once it has a field).
  return !args.some((x) => GH_FIELDS.has(x));
}

export function limitOf(cmd, args, { inherit = false } = {}) {
  if (inherit) return CALL_LIMIT_MS.inherit;
  if (cmd === 'gh') return args[0] === 'pr' && args[1] === 'merge' ? CALL_LIMIT_MS.merge : CALL_LIMIT_MS.gh;
  if (cmd === 'git') return ['fetch', 'push', 'ls-remote'].includes(args[0]) ? CALL_LIMIT_MS.gitNetwork : CALL_LIMIT_MS.git;
  return CALL_LIMIT_MS.other;
}

/** SIGKILL, never SIGTERM: a child that ignores SIGTERM would hold the machine-wide lock; it cannot ignore SIGKILL. */
export const KILL_SIGNAL = 'SIGKILL';

/**
 * The merge, its failure read back: a merge stopped at its time limit, or one whose answer was lost over either transport
 * (#2292: `indeterminate`), may still land, so it is never "nothing was merged".
 * @param {{ host: import('../lib/code-host/port.mjs').CodeHost, pr: number, head: string, version: unknown }} o
 */
export function mergeOrRead({ host, pr, head, version }) {
  try {
    valueOf(host.merge(pr, head));
  } catch (error) {
    let state = null;
    try {
      state = valueOf(host.field(pr, 'state'));
    } catch {
      throw Object.assign(new Error(`the merge answered with an error and the PR's state is unreadable (${String(error?.message ?? error).split('\n')[0]})`), { merged: 'issued', version });
    }
    if (state !== 'MERGED' && (error?.timedOut || error?.indeterminate)) throw Object.assign(new Error(`${error.message}; PR #${pr} reads ${state || 'no state'} after it`), { merged: 'issued', version });
    if (state !== 'MERGED') throw error;
  }
}

const timedOut = (error) => error?.code === 'ETIMEDOUT';
const what = (cmd, args) => [cmd, ...args.slice(0, 2)].join(' ');

/** A call not safe to repeat goes to the wrapper with no waits: a merge is never made twice. */
export function liveSh({ exec = execFileSync, spawn = spawnSync, sleep = sleepSync, waits = RETRY_WAITS_MS, log = (l) => process.stderr.write(`${l}\n`), limit = limitOf } = {}) {
  const once = (cmd, args, opts) => {
    const timeout = limit(cmd, args, opts);
    const killed = () => Object.assign(new Error(`${what(cmd, args)} did not finish within ${Math.round(timeout / 1000)} s and was stopped (#1258: nothing hangs under the release lock)`), { timedOut: true });
    if (opts.inherit && opts.log) return teed(cmd, args, { log: opts.log, timeout, killSignal: KILL_SIGNAL, spawn, sleep, killed });
    if (opts.inherit) {
      const r = spawn(cmd, args, { stdio: 'inherit', timeout, killSignal: KILL_SIGNAL });
      if (timedOut(r.error)) throw killed();
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error(`${cmd} exited ${r.status ?? r.signal}`);
      return '';
    }
    try {
      return queueExec(exec, sleep)(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, timeout, killSignal: KILL_SIGNAL, waits: retrySafe(cmd, args) ? undefined : [] });
    } catch (error) {
      if (timedOut(error)) throw Object.assign(killed(), { stderr: error.stderr });
      throw error;
    }
  };
  return (cmd, args, opts = {}) => {
    const tries = !opts.inherit && retrySafe(cmd, args) ? waits.length + 1 : 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return once(cmd, args, opts);
      } catch (error) {
        if (attempt >= tries || error?.final) throw error;
        const wait = waits[attempt - 1];
        log(`== ${what(cmd, args)} failed (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); trying again in ${wait / 1000} s`);
        sleep(wait);
      }
    }
  };
}

const realSh = liveSh();

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { pr: { type: 'string' }, target: { type: 'string', default: 'main' }, train: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, 'allow-overlap': { type: 'string', default: '' }, locked: { type: 'boolean', default: false }, wait: { type: 'string', default: '3600' } } });
  const badCars = unreadableCars(a['allow-overlap']);
  if (badCars.length) process.stderr.write(`release-queue: --allow-overlap takes car numbers, not ${badCars.map((t) => JSON.stringify(t)).join(', ')}\n`);
  if (!Number(a.pr) || badCars.length) {
    process.stderr.write('usage: release-queue.mjs --pr N [--train T] [--target main|train/0.5.x] [--allow-overlap <car>[,<car>]] [--dry-run]\n');
    process.exit(2);
  }
  if (!a.locked) {
    fs.mkdirSync(path.dirname(LOCK), { recursive: true });
    if (!probe(LOCK)) process.stdout.write(`== the release lock is held${heldBy(holder())}; waiting up to ${a.wait} s\n`);
    const [lock, ...wrapper] = lockCommand();
    const r = spawnSync(lock, [...wrapper, '-w', a.wait, '-E', '75', LOCK, process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2), '--locked'], { stdio: 'inherit' });
    if (r.status === 75) process.stdout.write('== the release lock was not free in time; nothing was released\n');
    process.exit(r.status ?? 1);
  }
  // A note left by a killed run (SIGKILL removes nothing) is said once, then replaced.
  const before = holder();
  if (before?.gone) process.stdout.write(`== a stale lock note from PR #${before.pr} (pid ${before.pid}, since ${before.since}) is replaced: that run ended without removing it\n`);
  fs.writeFileSync(`${LOCK}.json`, JSON.stringify({ pr: Number(a.pr), cwd: process.cwd(), since: new Date().toISOString(), pid: process.pid }));
  try {
    const r = await releaseCar({ pr: Number(a.pr), target: a.target, train: a.train ? Number(a.train) : null, dryRun: a['dry-run'], allowOverlap: parseCars(a['allow-overlap']), reviews: checkReviews, doneIds: checkDoneIds, lockedTests: checkLockedTests, tripwire: checkTripwire, releaseReview: checkReleaseReview, redChecks: checkRedChecks, go: (o) => checkGo({ ...o, refresh: () => realSh(...refreshCommand(o.train)) }), authority: a.train ? authorityHold({ train: Number(a.train) }) : null, publish: publishReleases, lanes: queueLanes(), sh: realSh, lastRun: carLastRun });
    if (r.held) process.exitCode = 3;
    // A comment that does not post only warns.
    if (!r.dryRun && a.train) {
      const over = r.overlapsAllowed.length ? ` Released first over its overlap with ${r.overlapsAllowed.map((m) => `#${m.car} (${m.shared.join(', ')})`).join('; ')} (\`--allow-overlap\`): that car brings it in at its own release.` : '';
      try {
        realSh('gh', ['issue', 'comment', a.train, '--body', r.held ? heldComment(r.pr, r.held) :`**Released through the queue (#614):** PR #${r.pr}${r.version ? `, v${written(r.version)}` : ''}, ${a.target} at \`${r.targetSha.slice(0, 8)}\`.${over}${r.testsSkipped ? ` The cloud run was not repeated (#1780), ${r.testsSkipped.line}.` : ''}${r.letThrough ?? ''}`]);
      } catch {
        process.stderr.write(`== ${r.held ? 'held' : 'released'}, but the train issue #${a.train} was not told\n`);
      }
    }
  } catch (error) {
    process.stderr.write(`== release stopped at ${error.message}\n`);
    const after = stopHint({ error, pr: a.pr, target: a.target });
    process.stderr.write(`== ${after}\n`);
    if (a.train && !a['dry-run']) {
      try {
        realSh('gh', ['issue', 'comment', a.train, '--body', stopComment(a.pr, error.message, after, error.evidence)]);
      } catch {
      }
    }
    process.exitCode = 1;
  } finally {
    try {
      fs.rmSync(`${LOCK}.json`, { force: true });
    } catch {
      // The note is advisory; the lock itself goes with the process.
    }
  }
}
