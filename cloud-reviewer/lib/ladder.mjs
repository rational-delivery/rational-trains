export const MAX_ROUNDS = 3;
export const DEFAULT_ROUNDS = 2;

// Quoted word for word by the train-review skill, reviews.md and the train template; test/ladder.test.mjs holds them equal.
export const LADDER = [
  '| round | who reviews | when it runs | what blocks the merge | everything else |',
  '|---|---|---|---|---|',
  "| **1** | Sonnet, and whoever `RT_CAR_REVIEWERS` adds (Codex and Gemini among them) | always | verified real **P1 and P2**: fix them | P3 and \"Known issues\" lines: verify against the code, then into the train's ONE known-issues issue if they fail silently (#1159) |",
  "| **2, the last by default** | Sonnet alone | only after round 1's fixes | verified real **new P1**: fix it; a car with `**Review rounds:** 3` fixes a new P2 too, a two-round car one that is its own regression or in its subject, at its head with no new round (#2164). None found: **green light** | another P2 of a two-round car: verify, then append to the known-issues issue; P3 as round 1 |",
  "| **3**, only with `**Review rounds:** 3` | Sonnet alone | only if round 2 found and fixed a P1 or P2, and the car's issue says `**Review rounds:** 3` with its reason (#1776) | verified real **P1**, and a **P2 that is the car's own regression or in its subject**, fixed at its head with no new round (#2164) | **another P2: verify, then append to the known-issues issue; P3 as round 1** |",
  '| 4 | — | **never** | — | — |',
];

export const GEMINI_LAST_ROUND = 1;

export const NOT_RUN_BY_RULE = 'not run (round 1 only)';

export const NOT_STARTED = 'not started';
export const STARTED_NO_RESULT = 'started, no result collected';

// Not imported from lib/reviewers.mjs: the Gemini image holds cloud-reviewer/ alone. one-definition-1246.test.mjs holds the two equal.
export const ROUND_ONE_ONLY = ['codex', 'gemini', 'deepseek', 'deepseek_agentic', 'gemini_toolless', 'kimi_agentic'];

export const leftOut = (key, place) => ROUND_ONE_ONLY.includes(key) && place != null && place > GEMINI_LAST_ROUND;

export const LADDER_RULES = [
  '"New" means not reported in an earlier round: something missed earlier, or a regression the fixes caused.',
  'A stale review is not a reason for a round on its own. Only the ladder starts a round.',
  `Gemini (#774) and Codex (#1567) review round 1 only. Rounds 2 and 3 start neither, and the car report reads "${NOT_RUN_BY_RULE}" there: never a missing review, and never a reason to run a model again.`,
  'Two rounds by default (#1776). A car takes a third only with a `**Review rounds:** 3` line on its issue and the reason under it, as money code may; without it the review tools refuse round 3.',
];

// reviews.md and both copies of the train-review skill quote it; ladder.test.mjs holds them.
export const NEW_BY_KEY = "The ladder computes \"new\" from the findings' keys (#1594): a finding is new when no earlier round reported its key, and of unknown novelty when it or an earlier report has no key (a round saved before #1584). A repeat earns no further round, yet it still blocks until a session that did not write the car verifies its fix at the head (verify-findings.mjs, #1575). The car report shows each finding once, with its status and the reviewers and rounds that saw it.";

export const LAST_ROUND_NOTE = "the last round: a verified real P1 blocks, and a P2 that is the car's own regression or in its subject (#2164); another P2 goes to the known-issues issue, P3 only if it fails silently";

// #2164: a real P2's kind, which the verifier gives with its evidence; none recorded is unknown, never other.
export const P2_KINDS = ['regression', 'in-subject', 'other'];
/** @param {{ p2Kind?: string } | null | undefined} f */
export const p2KindOf = (f) => (P2_KINDS.includes(String(f?.p2Kind)) ? String(f?.p2Kind) : 'unknown');
const OWN_P2 = "a P2 that is the car's own regression or in its subject (#2164)";

export const reviewHappened = (gate, stats = null) => {
  if (gate == null || /^PASS/.test(String(gate)) || /critical/.test(String(gate))) return true;
  // A change with nothing to open (deletions only) cannot be read: reading none is then no failure.
  if (/outside the read allowlist/.test(String(gate))) return stats?.changedRead == null || Number(stats.changedRead) > 0 || readableOf(stats) === 0;
  if (/reviewed without reading any file/.test(String(gate))) return readableOf(stats) === 0;
  return false;
};

// #736: the quota marker is written only where every try is known to be a 429 (claude-pr.mjs persistent429).
export const QUOTA_MARK = '429 on every try';
export const FAILURES = Object.freeze({ balance: 'no balance', quota: 'over quota', error: 'failing' });
// #1567: a car's Codex, said in its gate where it did not run; a failing run's kind stays error (the snapshot's enum).
export const PLAN_LIMIT = 'plan limit reached, not run';
export const NO_PLAN_LOGIN = 'not run: no ChatGPT login';
/** A run its plan or its login ruled out, which running it again cannot mend. @param {unknown} gate */
export const ruledOut = (gate) => [PLAN_LIMIT, NO_PLAN_LOGIN].some((words) => String(gate ?? '').includes(words));

/** Null for a review that happened; else balance, quota or error, from the run's own gate. */
export const failureOf = (gate, stats = null) => {
  if (reviewHappened(gate, stats)) return null;
  if (/\b(?:API|HTTP) 402\b/.test(String(gate))) return 'balance';
  return String(gate).includes(QUOTA_MARK) ? 'quota' : 'error';
};

export function readableOf(stats) {
  if (!stats) return null;
  const n = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  if (n(stats.readable) != null) return n(stats.readable);
  if (Array.isArray(stats.unreadChanged) && n(stats.changedRead) != null) return n(stats.changedRead) + stats.unreadChanged.length;
  return n(stats.changedFiles);
}

// A commit only a non-gating reviewer reviewed takes no place: Sonnet's next review is still round 1. Same copy rule as ROUND_ONE_ONLY.
export const GATING = ['sonnet'];

// #1136: a thin read is still a review (its findings are triaged), but not the gating one.
const gates = (s) => Boolean(s?.ran && reviewHappened(s.gate, s) && !s.thinRead);
export const countsOnLadder = (round) => GATING.some((key) => gates(round?.[key]));
const gatingRuns = (rounds) => rounds.flatMap((r) => GATING.map((key) => r?.[key])).filter((s) => s?.ran);

/** Why no round counts; a gating run that failed is said as the review failing, never as a thin read (#1527). @param {any[]} rounds */
function uncounted(rounds) {
  const thin = gatingRuns(rounds).filter((s) => reviewHappened(s.gate, s) && s.thinRead).at(-1)?.thinRead;
  if (thin) return `no counted round: its gating review read ${thin.read} of ${thin.of} changed files (${thin.percent}%), under ${thin.minPercent}% on a car of ${thin.minFiles} or more files, so it is not the gating review (#1136)`;
  const failed = gatingRuns(rounds).filter((s) => !reviewHappened(s.gate, s)).at(-1);
  if (failed) return `no counted round: the review failed (${FAILURES[failureOf(failed.gate, failed)]}), so no gating review happened; run Sonnet again, once`;
  return "no counted round: no gating review (Sonnet's) happened on any of its commits";
}

const lastOf = (last) => Math.min(Number(last) || MAX_ROUNDS, MAX_ROUNDS);
const THIRD_WANTS = 'a third round wants a `**Review rounds:** 3` line on the car issue, with its reason';
const thirdNote = (last, wrap) => (lastOf(last) === MAX_ROUNDS ? '' : wrap(THIRD_WANTS));

export const roundLabel = (n, last = MAX_ROUNDS) => `${n} / ${lastOf(last)}`;

export const round4Refusal = (pr, files = [], last = MAX_ROUNDS) =>
  [
    `PR #${pr}: there is no round ${lastOf(last) + 1} (#600${thirdNote(last, (t) => `, #1776: ${t}`)}). Round ${lastOf(last)} is the last: only a verified real P1, or ${OWN_P2}, blocks it.`,
    'Fix it and merge without another review round; another P2 is verified and appended to the known-issues issue (known-issue.mjs), P3 only if it fails silently (#1159).',
    ...(files.length ? [`If this review ran by mistake, move its results out of the cache and post again: ${files.join(', ')}`] : []),
  ].join('\n');

export function ladderStep(round, last = MAX_ROUNDS) {
  if (round > lastOf(last)) return { round, refused: true, note: null };
  return { round, refused: false, note: round === lastOf(last) ? LAST_ROUND_NOTE : null };
}

// The whole line only: "None of the callers check it" is an item.
const NONE_LINE = /^(?:none|nothing|n\/a|none found|nothing (?:to (?:add|report)|found|else)|no (?:other |further |new )?(?:known )?(?:issues?|findings?)(?: (?:found|to report))?)\s*[.!]?$/i;
export const saysNone = (line) => NONE_LINE.test(String(line ?? '').replace(/^[*_(\s]+|[*_)\s]+$/g, ''));

/** @returns {Generator<[number, string]>} */
function* outsideFences(text) {
  let fence = null;
  for (const [i, line] of String(text ?? '').split('\n').entries()) {
    let f = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    // A backtick fence's info string has no backtick (CommonMark): "```js``` text" is inline code.
    if (f && !fence && f[1][0] === '`' && f[2].includes('`')) f = null;
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
    } else if (f) fence = f[1];
    else yield [i, line];
  }
}

export function knownIssueLines(text) {
  const out = [];
  let inside = false;
  for (const [, line] of outsideFences(text)) {
    if (/^#{1,6}\s/.test(line)) {
      inside = /^#{1,6}\s+Known issues\b/i.test(line.trim());
      continue;
    }
    if (!inside) continue;
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*\S)\s*$/);
    if (m) out.push(m[1]);
    else if (out.length && /^\s{2,}\S/.test(line)) out[out.length - 1] += ` ${line.trim()}`;
  }
  return out.filter((l) => !saysNone(l));
}

export const knownIssuesOf = (answer, gate, stats = null) => (reviewHappened(gate, stats) ? knownIssueLines(answer) : []);

export function sideNotesOf(answer) {
  const lines = String(answer ?? '').split('\n');
  for (const [i, line] of outsideFences(answer)) {
    if (/^#{1,6}\s+(?:Disputed design|Needs a test|Known issues)\b/i.test(line)) return lines.slice(i).join('\n');
  }
  return '';
}

export function startRefusal({ pr, head, rounds = [], file = null, last = MAX_ROUNDS }) {
  const all = Array.isArray(rounds) ? rounds : [];
  const before = all.filter((r) => r?.head !== head && countsOnLadder(r)).length;
  if (before < lastOf(last)) return repeatRefusal({ pr, head, all, n: before, lastRound: lastOf(last) });
  return [
    `PR #${pr}: there is no round ${lastOf(last) + 1} (#600), and ${String(head).slice(0, 7)} would be one: ${before} rounds already took their places${file ? ` (${file})` : ''}. Nothing was started, so nothing was paid for.`,
    `Round ${lastOf(last)} is the last${thirdNote(last, (t) => ` (#1776: ${t})`)}: fix its verified real P1, or ${OWN_P2}, and merge without another review round; another P2 is verified and appended to the known-issues issue (known-issue.mjs), P3 only if it fails silently (#1159).`,
  ].join('\n');
}

export function placeOf(line) {
  return String(line).match(/[\w@./-]+\.[A-Za-z]{1,6}:\d+/)?.[0] ?? '(no place named)';
}

// #1567: a late review's verified findings count as the round's own.
const findingsIn = (r) => [...(r.findings ?? []), ...(r.lateFindings ?? [])];

// A session whose agent is not known may be any agent of it: a conductor's lanes share its session (#1574).
export const couldBeSame = (a, b) => Boolean(a && b) && a.host === b.host && a.session === b.session && (!a.agent || !b.agent || a.agent === b.agent);
const shortId = (x) => `${x.host}:${String(x.session).slice(0, 8)}${x.agent ? `/${String(x.agent).slice(0, 8)}` : ''}`;

/** Why a verdict is not known to come from a session that did not write the car; null for rounds saved before #1574, which name no authors. */
function verifierHold(rounds) {
  const all = Array.isArray(rounds) ? rounds : [];
  if (!all.some((r) => Array.isArray(r?.authors))) return null;
  const authors = all.flatMap((r) => r.authors ?? []);
  // #1828: a known-issue line's verdict decides what is filed, a late review's too, so its verifier is held as a finding's is.
  const judged = all.flatMap((r, i) => [...findingsIn(r), ...(r.known ?? []), ...(r.lateKnown ?? [])].filter((f) => (f.verdict ?? 'pending') !== 'pending').map((f) => ({ id: `R${i + 1}${f.id ?? '?'}`, by: f.by ?? null })));
  const named = (list) => list.map((j) => j.id).join(', ');
  const again = 'verify it again from a session that did not write the car (verify-findings.mjs, #1574)';
  if (!judged.length) return null;
  if (!authors.length) return `the car's authors are not recorded, so no verdict is known to come from a session that did not write it: ${named(judged)}; record its developer (execution-identity.mjs --author <car>), then ${again}`;
  const unnamed = judged.filter((j) => !j.by?.session);
  if (unnamed.length) return `a verdict names no verifier: ${named(unnamed)}; ${again}`;
  const own = judged.map((j) => ({ ...j, author: authors.find((a) => couldBeSame(a, j.by)) })).filter((j) => j.author);
  if (!own.length) return null;
  return `a verdict was given by the car's own ${own[0].author.role ?? 'author'} session ${shortId(own[0].author)}: ${named(own)}; ${again}`;
}

// "?" (no severity) blocks; a real claim the quote gate could not check (dropped, stray) blocks as a kept one.
const blocksIn = (n, lastRound) => (f) => ['kept', 'dropped', 'stray'].includes(f.kind) && f.verdict === 'real' && (['P0', 'P1', '?'].includes(f.severity) || (f.severity === 'P2' && (n < lastRound || p2KindOf(f) !== 'other')));
const fixedAt = (f, head, authors) => f.fixed?.head === head && Boolean(f.fixed.by?.session) && !authors.some((a) => couldBeSame(a, f.fixed.by));

const openIds = (all, r, list, { n, head, lastRound }) => {
  const authors = all.flatMap((x) => x.authors ?? []);
  return list.filter((f) => blocksIn(n, lastRound)(f) && !fixedAt(f, head, authors)).map((f) => `R${all.indexOf(r) + 1}${f.id ?? '?'}`);
};

/** @param {Record<string, any>} r a saved report or a journal row */
const keyIn = (r) => r?.key ?? r?.finding_key ?? null;

/**
 * #1598: an unkeyed report (a legacy row) is a finding of unknown identity: never proof that a key is new, never none. Here for the Gemini image, which holds cloud-reviewer/ alone.
 * @param {Record<string, any>} report @param {Record<string, any>[]} earlier @returns {'new' | 'seen' | 'unknown'}
 */
export function noveltyOf(report, earlier) {
  const key = keyIn(report);
  if (key && earlier.some((r) => keyIn(r) === key)) return 'seen';
  return key && earlier.every(keyIn) ? 'new' : 'unknown';
}

/**
 * #1594: counted round `n`'s blockers, each with its novelty against every report of the counted rounds before it.
 * @param {any[]} all @param {number} n @param {number} lastRound @param {string | null} [without] a head whose round is not counted
 */
export function blockersOf(all, n, lastRound, without = null) {
  const counted = all.filter((r) => r?.head !== without && countsOnLadder(r));
  const r = counted[n - 1];
  if (!r) return [];
  const earlier = counted.slice(0, n - 1).flatMap((x) => [...findingsIn(x), ...(x.known ?? [])]);
  return findingsIn(r).filter(blocksIn(n, lastRound)).map((f) => ({ id: `R${all.indexOf(r) + 1}${f.id ?? '?'}`, novelty: noveltyOf(f, earlier) }));
}

// G4 of the grill (#1594): novelty decides whether a round earns the next one; a repeat still blocks until its fix is verified.
export const earnsNext = (/** @type {any[]} */ all, /** @type {number} */ n, /** @type {number} */ lastRound) => n < lastRound && blockersOf(all, n, lastRound).some((b) => b.novelty !== 'seen');
const namedIn = (/** @type {any[]} */ all, /** @type {number} */ n, /** @type {number} */ lastRound) => {
  const seen = new Set(blockersOf(all, n, lastRound).filter((b) => b.novelty === 'seen').map((b) => b.id));
  return (/** @type {string[]} */ ids) => ids.map((id) => (seen.has(id) ? `${id} (an earlier round's, not new)` : id)).join(', ');
};

/** #1594: no round after round `n` (2 or later) whose judged blockers an earlier round all reported. @param {{ pr: number, head: string, all: any[], n: number, lastRound: number }} o */
function repeatRefusal({ pr, head, all, n, lastRound }) {
  const blockers = n >= 2 ? blockersOf(all, n, lastRound, head) : [];
  const round = all.filter((r) => r?.head !== head && countsOnLadder(r))[n - 1];
  if (!blockers.length || blockers.some((b) => b.novelty !== 'seen') || findingsIn(round).some((f) => (f.verdict ?? 'pending') === 'pending')) return null;
  return [
    `PR #${pr}: round ${n + 1} would review ${String(head).slice(0, 7)}, and the ladder starts none: round ${n}'s verified real blocking findings (${blockers.map((b) => b.id).join(', ')}) were all reported in an earlier round, so none is new (#1594). Nothing was started, so nothing was paid for.`,
    'A repeat still blocks: fix it, and have a session that did not write the car verify the fix at the head (verify-findings.mjs, #1575).',
  ].join('\n');
}

/**
 * #1567: a late review's real blocker on a counted round before the last, by that round's own rule: no later round reviewed its fix.
 * @param {{ rounds?: any[], head?: string | null, lastRound?: number }} o @returns {string[]}
 */
function lateToVerify({ rounds = [], head = null, lastRound = MAX_ROUNDS }) {
  const all = Array.isArray(rounds) ? rounds : [];
  return all.filter(countsOnLadder).slice(0, -1).flatMap((r, i) => openIds(all, r, r.lateFindings ?? [], { n: i + 1, head, lastRound }));
}

/**
 * #1575: the last round's real P1s a session that did not write the car has not verified fixed at `head`, none at its own head; and lateToVerify's.
 * @param {{ rounds?: any[], head?: string | null, lastRound?: number }} o @returns {string[]}
 */
export function fixesToVerify({ rounds = [], head = null, lastRound = MAX_ROUNDS }) {
  const all = Array.isArray(rounds) ? rounds : [];
  const counted = all.filter(countsOnLadder);
  const last = counted.at(-1);
  const own = !last || last.head === head || earnsNext(all, counted.length, lastRound) ? [] : openIds(all, last, findingsIn(last), { n: counted.length, head, lastRound });
  return [...lateToVerify({ rounds: all, head, lastRound }), ...own];
}

/** @param {{ rounds?: any[], head?: string | null, lastRound?: number }} o @returns {string | null} */
export function reviewsHold({ rounds = [], head = null, lastRound = MAX_ROUNDS }) {
  const all = Array.isArray(rounds) ? rounds : [];
  const ids = (list, keep) => list.flatMap((r) => findingsIn(r).filter(keep).map((f) => `R${all.indexOf(r) + 1}${f.id ?? '?'}`));
  const counted = all.filter(countsOnLadder);
  if (!counted.length) return uncounted(all);
  const pending = ids(all, (f) => f.verdict === 'pending');
  if (pending.length) return `a finding waits for its verdict: ${pending.join(', ')}`;
  const unjudged = verifierHold(all);
  if (unjudged) return unjudged;
  const n = counted.length;
  const last = counted.at(-1);
  if (!Array.isArray(last.findings)) return `round ${n} (${String(last.head).slice(0, 7)}) kept no findings list, so it is not known clean`;
  const blocks = blocksIn(n, lastRound);
  // A real finding in a later Gemini-only round still blocks: its fix wants Sonnet's round.
  const later = ids(all.slice(all.lastIndexOf(last) + 1), blocks);
  if (later.length) return `a verified real finding after round ${n} waits for a review of its fix: ${later.join(', ')}`;
  const late = lateToVerify({ rounds: all, head, lastRound });
  if (late.length) return `a late review's verified real finding of an earlier round is not verified fixed at ${String(head).slice(0, 7)}: ${late.join(', ')}; a session that did not write the car re-reads each at this head (verify-findings.mjs, #1575)`;
  const own = ids([last], blocks);
  if (!own.length) return null;
  const named = namedIn(all, n, lastRound);
  if (earnsNext(all, n, lastRound)) return `round ${n} has a verified real blocking finding: ${named(own)}; its fix is reviewed in round ${n + 1}`;
  const unknown = kindsToGive({ rounds: all, head, lastRound });
  if (unknown.length) return `round ${n}, the last, has a verified real P2 of no known kind: ${named(unknown)}; a session that did not write the car says whether it is the car's own regression, in its subject, or other (verify-findings.mjs, #2164)`;
  const which = n < lastRound ? `round ${n}, whose blocking findings an earlier round all reported (so no round ${n + 1}, #1594), has a verified real blocking finding` : `round ${n}, the last, has a verified real ${ids([last], (f) => blocks(f) && f.severity === 'P2').length ? 'P1 or P2 of its own (#2164)' : 'P1'}`;
  if (last.head === head) return `${which} not yet fixed: ${named(own)}`;
  const unverified = fixesToVerify({ rounds: all, head, lastRound });
  return unverified.length ? `${which} not verified fixed at ${String(head).slice(0, 7)}: ${named(unverified)}; a session that did not write the car re-reads each at this head (verify-findings.mjs, #1575)` : null;
}

export const reviewsLetMerge = (o) => reviewsHold(o) === null;

/**
 * #2164: the last counted round's real P2s of no known kind, not verified fixed at `head`, which verify-findings offers for their kind.
 * @param {{ rounds?: any[], head?: string | null, lastRound?: number }} o @returns {string[]}
 */
export function kindsToGive({ rounds = [], head = null, lastRound = MAX_ROUNDS }) {
  const all = Array.isArray(rounds) ? rounds : [];
  const counted = all.filter(countsOnLadder);
  const last = counted.at(-1);
  if (!last || counted.length < lastRound) return [];
  return openIds(all, last, findingsIn(last).filter((f) => f.severity === 'P2' && p2KindOf(f) === 'unknown'), { n: counted.length, head, lastRound });
}

const sameSha = (a, b) => Boolean(a && b) && (String(a).startsWith(String(b)) || String(b).startsWith(String(a)));

/**
 * #2157: the pushes a car's branch took after the push that brought its last counted round's head, the last such push
 * by the round's recordedAt (the first one when it has none). `pushes` are the forge's records, or null when they
 * cannot be read: unknown is never 0.
 * @param {{ rounds?: any[], pushes?: { id: string | number, after: string | null, at: string | null, ok?: boolean }[] | null }} o
 * @returns {{ state: 'none' | 'unknown' | 'known', count: number | null, round: number, why?: string }}
 */
export function fixPushes({ rounds = [], pushes = null }) {
  const counted = (Array.isArray(rounds) ? rounds : []).filter(countsOnLadder);
  const last = counted.at(-1);
  if (!last) return { state: 'none', count: 0, round: 0 };
  const round = counted.length;
  if (!Array.isArray(pushes)) return { state: 'unknown', count: null, round, why: 'the push records cannot be read' };
  const ids = new Set();
  const once = pushes.filter((p) => p && p.ok !== false && p.id != null && !ids.has(String(p.id)) && ids.add(String(p.id)));
  const at = (p) => Date.parse(p.at ?? '') || 0;
  const order = once.sort((a, b) => at(a) - at(b) || Number(a.id) - Number(b.id));
  const brought = order.flatMap((p, i) => (sameSha(p.after, last.head) ? [i] : []));
  const recorded = Date.parse(last.recordedAt ?? '');
  const from = brought.filter((i) => at(order[i]) <= recorded).at(-1) ?? brought[0] ?? -1;
  if (from < 0) return { state: 'unknown', count: null, round, why: `no push record brought round ${round}'s head ${String(last.head).slice(0, 7)}` };
  return { state: 'known', count: order.length - from - 1, round };
}

/** @param {ReturnType<typeof fixPushes>} c @param {number} max RT_CAR_FIX_PUSHES_MAX */
export const loopPast = (c, max) => c.state === 'known' && Number(c.count) > max;
/** @param {number} count */
export const loopLine = (count) => `⛔ loop: ${count} pushes after the last round`;
