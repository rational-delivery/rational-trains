// Only what the PR comment posts goes in, never a model's full text: free text through scrubPosted (text()),
// a commit or a link checked against its shape instead (scrubPosted would redact a commit as encoded data).
import { display } from '../train/versions.mjs';
import { scrubPosted } from '../cloud-reviewer/lib/scrub.mjs';
import { settingsColumns } from '../train/settings.mjs';
import { BILLING, HARNESS, KEY_OF_LETTER, KEY_OF_NAME, LETTERS, REVIEWER_KEYS, UNCACHED_INPUT } from '../lib/reviewers.mjs';
import { liveDetail, production, productFact } from '../lib/product.mjs';
import { carColumn, carIssueOf as carOfBranch } from '../lib/car-issue.mjs';
import { ghText } from './gh.mjs';

// deepseek_agentic and gemini_toolless are reviewers of their own: (pr, head, reviewer) is a review's key in every view.
export { BILLING, HARNESS, REVIEWER_KEYS, UNCACHED_INPUT };
const HARNESSES = ['agentic', 'toolless'];
export const harnessOf = (reviewer, said = null) => (HARNESSES.includes(said) ? said : (HARNESS[reviewer] ?? null));
// status_*: a car's Status moves on the Projects board, detail "#<car issue>".
export const STAGES = ['issue_opened', 'pr_opened', 'tests_start', 'tests_end', 'review_start', 'review_landed', 'round_recorded', 'fix_pushed', 'merged', 'live', 'production_verified', 'preview_verified', 'status_in_progress', 'status_ready', 'status_done',
  'known_issue_filed', 'known_issue_fixed',
  // The queue did not repeat a car's cloud run: the merge changed nothing and its head had passed.
  'tests_skipped',
  'handed_back',
  // #599: a copy update verified at its merge, never a release of the app.
  'copy_update_verified',
  // #956: the release queue stopped, its detail the step's closed word (train/queue-stop.mjs).
  'queue_stopped',
  // #1740: a locked test's author wrote it, the developer flagged it, the author revised or kept it.
  'test_written', 'test_flagged', 'test_revised', 'test_kept',
  // #2230: a run's launcher saw its parts refused by the quota, then every part start, or its wait expire.
  'tests_waiting', 'tests_resumed', 'tests_wait_expired',
  // #2607: the release is on the public source (quality/published.mjs).
  'published'];
const LINK_HOSTS = ['https://storage.cloud.google.com/', 'https://console.cloud.google.com/', 'https://github.com/', 'https://dash.cloudflare.com/'];

const int = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' && typeof value !== 'boolean' ? Math.round(Number(value)) : null);

// tokens_input is the whole prompt, cached included, for every reviewer; UNCACHED_INPUT's results carry only the
// uncached part (their pricing reads it), so it is fixed here, not in the result. No input at all: null, never 0.
export function inputTokens(reviewer, tokens) {
  const input = int(tokens?.input);
  const cached = int(tokens?.cached) ?? 0;
  if (input == null) {
    const miss = int(tokens?.cacheMiss);
    return miss == null ? null : miss + cached;
  }
  return UNCACHED_INPUT.includes(reviewer) ? input + cached : input;
}

/** NUMERIC goes as a string, so no float creeps in. */
const money = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value).toFixed(3) : null);
export const text = (value, max = 300) => (value == null || value === '' ? null : scrubPosted(String(value)).slice(0, max));
export const sha = (value) => (/^[0-9a-f]{7,40}$/.test(String(value ?? '')) ? String(value) : null);
/** @param {unknown} value @param {(key: string) => string | null} [fact] */
const link = (value, fact = productFact) => {
  const v = String(value ?? '');
  const own = production(fact)?.url;
  return [...LINK_HOSTS, ...(own ? [own] : [])].some((h) => v.startsWith(h)) && !/\s/.test(v) && v.length <= 500 ? v : null;
};
export const iso = (value) => {
  const t = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

const PLAN_MARKS = Object.freeze({ planLimitHit: 'plan_limit_hit', fallback: 'fallback', planCostUsd: 'plan_cost_usd' });
export const planMarks = (result) => Object.fromEntries(Object.keys(PLAN_MARKS).filter((k) => result?.[k] != null).map((k) => [k, result[k]]));
// A column only when its mark is set, so every other row still fits a table without them: rt#291
export function planColumns(marks) {
  const m = planMarks(marks);
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [PLAN_MARKS[k], k === 'planCostUsd' ? money(v) : v === true]).filter(([, v]) => v != null));
}
// The same for the run's method: a finding takes its run's. #44
export const methodColumn = (stats) => (stats?.methodologyVersion ? { methodology_version: text(stats.methodologyVersion, 40) } : {});
// #1598: a finding's key, by its shape as a commit is (scrubPosted would redact it); a legacy row has none and no column.
export const keyColumn = (key) => (/^F[0-9a-f]{15}$/.test(String(key ?? '')) ? { finding_key: String(key) } : {});

// `keys`: a fixture's own reviewers (#736); every caller of the system's writes the known ones.
export function reviewRunRows({ pr, car = null, rounds, recordedAt = new Date().toISOString(), source = 'car-report', keys = REVIEWER_KEYS }) {
  const rows = [];
  (rounds ?? []).forEach((round, index) => {
    const head = sha(round?.head);
    if (!head) return;
    for (const reviewer of keys) {
      const s = round[reviewer];
      if (!s?.ran) continue;
      rows.push({
        pr: int(pr),
        head,
        reviewer,
        recorded_at: recordedAt,
        source,
        round: index + 1,
        model: text(s.model, 100),
        effort: text(s.effort, 40),
        gate: text(s.gate),
        kept: int(s.kept),
        verified_real: int(s.real),
        verified_false: int(s.false),
        design: int(s.design),
        unchecked: int(s.unchecked),
        pending: int(s.pending),
        real_critical: int(s.realCritical),
        dropped: int(s.dropped),
        uncheckable: int(s.uncheckable),
        same_place: int(s.both),
        changed_read: int(s.changedRead),
        changed_files: int(s.changedFiles),
        seconds: int(s.seconds),
        cost_usd: money(s.costUsd),
        billing: s.billing ?? BILLING[reviewer],
        harness: harnessOf(reviewer, s.harness),
        tokens_input: inputTokens(reviewer, s.tokens),
        tokens_cached: int(s.tokens?.cached),
        tokens_output: int(s.tokens?.output),
        late: s.late === true,
        ...planColumns(s),
        ...methodColumn(s),
        ...carColumn(car),
      });
    }
  });
  return rows;
}

// A whole train's review is not a car's: train-reviews.mjs writes its rows and findings.

/** "R1G2" -> { reviewer: 'gemini', kind: 'kept' }; "SD1" -> dropped; "GS1" -> stray. */
export function idParts(id) {
  const m = String(id ?? '').match(new RegExp(`^(?:R\\d+)?([${LETTERS}])([DS])?\\d+$`));
  if (!m) return null;
  return { reviewer: KEY_OF_LETTER[m[1]], kind: m[2] === 'D' ? 'dropped' : m[2] === 'S' ? 'stray' : 'kept' };
}

// A finding outside every round is not written: no report posted it.
export function findingRows({ pr, car = null, rounds = [], late = [], recordedAt = new Date().toISOString(), source = 'car-report' }) {
  const roundOf = (head) => {
    const i = rounds.findIndex((r) => r?.head === head);
    return i >= 0 ? i + 1 : null;
  };
  const out = [];
  const seen = new Set();
  const lateIds = new Set(late.map((r) => `${sha(r.head)}:${r.id}`));
  // #1598: a late row's key is on its saved copy in the round (R1G1 is the round's G1); a row with none goes without the column.
  const keyOf = (f, round) => f.key ?? (rounds[round - 1]?.lateFindings ?? []).find((x) => `R${round}${x.id}` === f.id)?.key;
  const push = (f, head) => {
    const h = sha(head);
    const parts = idParts(f?.id);
    const round = roundOf(h);
    if (!h || !parts || !round) return;
    const key = `${h}:${f.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const reviewer = KEY_OF_NAME[f.model] ?? parts.reviewer;
    out.push({
      pr: int(pr),
      head: h,
      finding_id: f.id,
      recorded_at: recordedAt,
      source,
      round,
      reviewer,
      kind: ['kept', 'dropped', 'stray'].includes(f.kind) ? f.kind : parts.kind,
      severity: /^P[0-3]$/.test(f.severity ?? '') ? f.severity : null,
      title: text(f.title),
      place: text(f.where, 200),
      verdict: text(f.verdict || 'pending', 20),
      note: text(f.note),
      // A late row's overlaps are written as its round's ids ("R1S1" -> "S1") to join on (pr, head, finding_id);
      // another late row of the same round keeps its R<n>: that is its finding_id.
      overlap_ids: (f.also ?? []).map((x) => (lateIds.has(`${h}:${x}`) ? String(x) : String(x).replace(new RegExp(`^R\\d+(?=[${LETTERS}])`), ''))).filter((x) => idParts(x)),
      ...methodColumn(rounds[round - 1]?.[reviewer]),
      ...keyColumn(keyOf(f, round)),
      ...carColumn(car),
    });
  };
  for (const round of rounds) for (const f of round?.findings ?? []) push(f, round.head);
  for (const r of late) push(r, r.head);
  return out;
}

export function eventRow({ id, stage, ts, pr = null, car = null, branch = null, reviewer = null, head = null, detail = null, link: where = null, source, recordedAt = new Date().toISOString(), fact = productFact, keys = REVIEWER_KEYS }) {
  const when = iso(ts);
  if (!id || !STAGES.includes(stage) || !when) return null;
  return {
    event_id: String(id),
    recorded_at: recordedAt,
    source,
    ts: when,
    stage,
    pr: int(pr),
    branch: text(branch, 200),
    reviewer: keys.includes(reviewer) ? reviewer : null,
    head: sha(head),
    detail: text(detail, 200),
    link: link(where, fact),
    ...carColumn(car),
  };
}

/** A review's two events share a tag (the Cloud Run execution, or the local start time), so they pair up. */
export function reviewEvent({ stage, pr, car = null, reviewer, head, tag, ts, detail = null, link: where = null, source }) {
  return eventRow({ id: `${pr}:${stage}:${reviewer}:${head}:${tag}`, stage, ts, pr, car, reviewer, head, detail, link: where, source });
}

/** "v0.1.206.0 feat: ..." -> "0.1.206", as display() shows a version. */
export const versionOf = (title) => {
  const m = String(title ?? '').match(/^v(\d+\.\d+\.\d+(?:\.\d+)?)\b/)?.[1];
  return m ? display(m) : null;
};

// A PR closes more than its car (a follow-up, an issue its text names): the branch's issue wins.
export function carIssueOf(node) {
  const closing = node?.closingIssuesReferences?.nodes ?? [];
  const named = Number(String(node?.headRefName ?? '').match(/(?:^|\/)(\d+)-/)?.[1]);
  return closing.find((i) => i?.number === named) ?? closing.find((i) => i?.parent?.number) ?? closing[0] ?? node?.namedIssue ?? null;
}

// fix_pushed is each commit after the PR opened, at its commit time: GitHub keeps no push time for an ordinary push.
// The cap is stamped only while the PR is open, when the car report applies it; cars_latest keeps that row's (#801).
export function syncRows(node, checkRuns = [], { recordedAt = new Date().toISOString(), source = 'sync', defaults = null, ran = null, maxCodeLines = null, detailOf = liveDetail } = {}) {
  const pr = int(node?.number);
  if (!pr) throw new Error('no pull request in the answer');
  const issue = carIssueOf(node);
  const car = {
    pr,
    recorded_at: recordedAt,
    source,
    car_issue: int(issue?.number),
    train_issue: int(issue?.parent?.number),
    version: versionOf(node.title),
    title: text(node.title),
    state: text(node.state, 20),
    branch: text(node.headRefName, 200),
    head: sha(node.headRefOid),
    merge_commit: sha(node.mergeCommit?.oid),
    opened_at: iso(node.createdAt),
    merged_at: iso(node.mergedAt),
    url: link(node.url),
    ...settingsColumns({ car: int(issue?.number), carBody: issue?.body ?? null, train: int(issue?.parent?.number), trainBody: issue?.parent?.body ?? null, defaults, ran, open: !node.mergedAt }),
    ...(!node.mergedAt && int(maxCodeLines) ? { set_max_code_lines: int(maxCodeLines) } : {}),
  };
  const ev = (fields) => eventRow({ pr, car: carOfBranch({ branch: node.headRefName }), branch: node.headRefName, source, recordedAt, ...fields });
  const opened = Date.parse(node.createdAt ?? '');
  const events = [
    issue && ev({ id: `${pr}:issue_opened:${issue.number}`, stage: 'issue_opened', ts: issue.createdAt, detail: `#${issue.number}`, link: issue.url }),
    ev({ id: `${pr}:pr_opened`, stage: 'pr_opened', ts: node.createdAt, link: node.url }),
    ...(node.commits?.nodes ?? [])
      .map((n) => n?.commit)
      .filter((c) => c && Date.parse(c.committedDate) > opened)
      .map((c) => ev({ id: `${pr}:fix_pushed:${c.oid}`, stage: 'fix_pushed', ts: c.committedDate, head: c.oid })),
    node.mergedAt && ev({ id: `${pr}:merged`, stage: 'merged', ts: node.mergedAt, head: node.mergeCommit?.oid, link: node.url }),
    // A merge into a train branch gets Cloudflare's preview, not production: no live event for it.
    ...firstLive(node.mergedAt && !/^train\//.test(String(node.baseRefName ?? '')) ? checkRuns : [], node.mergeCommit?.oid).map((l) =>
      ev({ id: `${pr}:live:${l.project}`, stage: 'live', ts: l.ts, head: l.head, detail: detailOf(l.project), link: l.link }),
    ),
  ].filter(Boolean);
  return { car, events };
}

// #2157: the forge's own record of each successful push, whoever pushed, one id each: a failed push leaves none.
const PUSHED = ['push', 'force_push', 'branch_creation'];

/** @param {Record<string, any>[]} items the activity API's, as branchPushes reads them */
export const pushRecords = (items) => items.filter((a) => PUSHED.includes(a?.kind)).map((a) => ({ id: String(a.id), after: sha(a.after), at: iso(a.at) }));

/**
 * #2157: a branch's push records (pushes, force pushes, its creation), from the repository's activity; null when the
 * forge cannot say, which the counter takes as unknown.
 * @param {{ repo: string, branch: string, gh?: (args: string[]) => string }} o
 */
export function branchPushes({ repo, branch, gh = ghText }) {
  try {
    const ref = encodeURIComponent(`refs/heads/${branch}`);
    const lines = gh(['api', '--paginate', `repos/${repo}/activity?ref=${ref}&per_page=100`, '--jq', '.[] | {id, after, at: .timestamp, kind: .activity_type}']);
    return pushRecords(String(lines).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)));
  } catch {
    return null;
  }
}

// One project names its run plain `Cloudflare Pages` (#755): its project is then the link's `/pages/view/<project>/`.
/** @param {{ name?: string, details_url?: string | null }} r */
export function pagesProject(r) {
  const name = String(r?.name ?? '');
  if (name.trim() !== 'Cloudflare Pages') return name.replace(/^Cloudflare Pages:\s*/, '');
  return /\/pages\/view\/([^/?#]+)/.exec(String(r?.details_url ?? ''))?.[1] ?? name;
}

// The FIRST successful run per Pages project, of all of them (`filter=all`): a train branch cut from the release
// commit adds a later preview run on the same commit, which GitHub's default list would show instead.
export function firstLive(checkRuns, head = null) {
  const first = new Map();
  for (const r of checkRuns ?? []) {
    if (r?.app?.slug !== 'cloudflare-workers-and-pages' || r.status !== 'completed' || r.conclusion !== 'success' || !Date.parse(r.completed_at ?? '')) continue;
    const project = pagesProject(r);
    const seen = first.get(project);
    if (!seen || Date.parse(r.completed_at) < Date.parse(seen.ts)) first.set(project, { project, ts: r.completed_at, head, link: r.details_url ?? null });
  }
  return [...first.values()];
}
