import { harnessOf, planMarks } from '../../quality/reviews.mjs';
import { couldBeSame, failureOf, knownIssueLines, P2_KINDS, placeOf, readableOf, reviewHappened, saysNone } from './ladder.mjs';
import { BILLING, KEY_OF_NAME, LETTERS, REPORT_ORDER } from '../../lib/reviewers.mjs';
import { carriedBy, provenanceOf } from '../../lib/provenance.mjs';
import { sameText } from './scrub.mjs';

export const VERDICTS = ['real', 'false', 'design', 'test', 'unchecked'];
// #1575: a fix's record beside a real finding's `real`, never a verdict that replaces it; the e2e verdicts stay VERDICTS.
export const FIXED = 'fixed';
export const WINDOW = 15;

const sev = (s) => (/^P[0-3]$/.test(s) ? s : '?');
export const placed = (where) => /:\d+$/.test(where ?? '');
export const fileOf = (where) => where.slice(0, where.lastIndexOf(':'));
export const lineOf = (where) => Number(where.slice(where.lastIndexOf(':') + 1));
export const critical = (s) => s === 'P0' || s === 'P1';

export const REVIEWERS = REPORT_ORDER;

export const keyOf = (model) => KEY_OF_NAME[model];

// "S1=real:fixed in abc1234" -> ["S1", { verdict, note }]; "S1=real@regression:…" adds a P2's kind (#2164). xD1/xS1: dropped and
// stray critical claims, xK1: a "Known issues" line. Letters: S Sonnet, C Codex, G Gemini, D DeepSeek, A its agentic run, T Gemini toolless, K Kimi.
export function parseVerdict(arg) {
  const m = String(arg).match(new RegExp(`^((?:R\\d+)?[${LETTERS}][DSK]?\\d+)=(\\w+)(?:@(${P2_KINDS.join('|')}))?(?::(.*))?$`));
  if (!m || ![...VERDICTS, FIXED].includes(m[2]) || (m[3] && m[2] !== 'real')) throw new Error(`a verdict is <S1|C1|G1|T1|D1|A1|K1|SD1|GS1|SK1|R1G1...>=<${[...VERDICTS, FIXED].join('|')}>[@<${P2_KINDS.join('|')}>, a real P2's kind][:note], not "${arg}"`);
  return [m[1], { verdict: m[2], note: (m[4] ?? '').trim(), ...(m[3] ? { p2Kind: m[3] } : {}) }];
}

export function findingsOf(results, prefix = '') {
  const rows = [];
  for (const { model, letter: bare, key } of REVIEWERS) {
    const r = results?.[key];
    const letter = `${prefix}${bare}`;
    if (!r) continue;
    const head = r.head ?? r.merge ?? null;
    (r.kept ?? []).forEach((k, i) => rows.push({ id: `${letter}${i + 1}`, model, kind: 'kept', severity: sev(k.severity), title: k.title, where: k.where, head }));
    (r.dropped ?? []).filter((d) => critical(d.severity)).forEach((d, i) =>
      rows.push({ id: `${letter}D${i + 1}`, model, kind: 'dropped', severity: sev(d.severity), title: d.title, where: d.cited ?? '(no file named)', reason: d.verdict, head }),
    );
    (r.stray ?? []).forEach((text, i) => rows.push({ id: `${letter}S${i + 1}`, model, kind: 'stray', severity: 'P1', title: String(text).split('\n')[0].slice(0, 160), where: '(outside a finding)', head }));
  }
  for (const r of rows) {
    r.also = r.kind !== 'kept' || !placed(r.where) ? [] : rows.filter((o) => o.kind === 'kept' && o.model !== r.model && placed(o.where) && fileOf(o.where) === fileOf(r.where) && Math.abs(lineOf(o.where) - lineOf(r.where)) <= WINDOW).map((o) => o.id);
  }
  return rows;
}

// Below P2: verified like a finding before known-issue.mjs files one, but never counted or journaled as a finding.
export function knownOf(results, prefix = '') {
  const rows = [];
  for (const { model, letter, key } of REVIEWERS) {
    const r = results?.[key];
    if (!r || !reviewHappened(r.gate, r)) continue;
    const head = r.head ?? r.merge ?? null;
    (r.knownIssues ?? knownIssueLines(r.sideNotes)).filter((line) => !saysNone(line)).forEach((line, i) =>
      rows.push({ id: `${prefix}${letter}K${i + 1}`, model, kind: 'known', severity: 'P3', title: String(line).slice(0, 200), where: placeOf(line), head, also: [] }),
    );
  }
  return rows;
}

// A stored verdict applies only to its own finding (title, place, reviewed head), and one not shown now is kept.
export function applyVerdicts(rows, stored = {}, given = []) {
  const store = { ...stored };
  for (const r of rows) {
    const s = stored[r.id];
    if (s && !(sameText(s.title, r.title) && sameText(s.where, r.where) && s.head === r.head)) delete store[r.id];
  }
  for (const [id, v] of given) {
    const r = rows.find((x) => x.id === id);
    if (!r) throw new Error(`there is no ${id} in this car's report`);
    store[id] = { ...v, title: r.title, where: r.where, head: r.head, severity: r.severity };
  }
  for (const r of rows) {
    r.verdict = store[r.id]?.verdict ?? 'pending';
    r.note = store[r.id]?.note ?? '';
    for (const field of ['by', 'p2Kind', 'fixed']) {
      if (store[r.id]?.[field]) r[field] = store[r.id][field];
      else delete r[field];
    }
  }
  return store;
}

export const couldBeAuthor = (authors, by) => !by?.session || authors.some((a) => couldBeSame(a, by));
const sameFinding = (s, r) => Boolean(s && r) && sameText(s.title, r.title) && sameText(s.where, r.where) && s.head === r.head;

function earlierVerdicts(id, { toRounds, rows, stored, own }) {
  const row = rows.find((r) => r.id === id);
  const kept = row && own?.head === row.head ? [...(own.findings ?? []), ...(own.known ?? [])].find((f) => f.id === id && sameText(f.title, row.title) && sameText(f.where, row.where)) : null;
  return [toRounds.find(([t]) => t === id)?.[2].item, sameFinding(stored[id], row) ? stored[id] : null, kept];
}

/** #1615: a session that could be an author never replaces a non-author's verdict. @param {{ given: any[], toRounds: any[], rows: any[], stored: Record<string, any>, authors: any[] | null, own?: any }} o */
export function authorOverwrite({ given, toRounds, rows, stored, authors, own = null }) {
  if (!authors?.length) return;
  const verified = (was) => (was?.verdict ?? 'pending') !== 'pending' && !couldBeAuthor(authors, was.by);
  const hit = given.filter(([id, v]) => v.verdict !== FIXED && couldBeAuthor(authors, v.by) && earlierVerdicts(id, { toRounds, rows, stored, own }).some(verified)).map(([id]) => id);
  if (hit.length) throw new Error(`${hit.join(', ')}: judged by a session that did not write the car, and this session could be its author: its verdict never replaces that one (#1574): nothing recorded`);
}

// A result whose re-runs were summed with no paid total shows its list total: an overstatement, never an understatement.
export function paidOf(result) {
  if (!result) return null;
  if (result.headCostUsd != null) return result.headCostEffectiveUsd ?? result.headCostUsd;
  return result.costEffectiveUsd ?? result.costUsd ?? null;
}

// Runs on two models of one commit name both, oldest first (' + '): no discount row matches, so the sum stays at list.
export function modelOf(result) {
  if (!result) return null;
  if (Array.isArray(result.headModels) && result.headModels.length > 1) return result.headModels.join(' + ');
  return result.model ?? null;
}

// A toolless review never answered (a failed gate, no output) read none; a cut-off answer keeps its count.
export function changedReadOf(result, harness) {
  if (result?.changedRead == null) return null;
  const wrote = Number((result.usage ?? result.tokens)?.output) > 0;
  return harness === 'toolless' && !wrote && !reviewHappened(result.gate, result) ? 0 : result.changedRead;
}

export function modelStats(given, rows, model, stale = null) {
  let result = given;
  const mine = rows.filter((r) => r.model === model);
  const kept = mine.filter((r) => r.kind === 'kept');
  const count = (v) => mine.filter((r) => r.verdict === v).length;
  // A stale review describes another commit: none of its numbers count, time and cost included.
  if (stale) result = null;
  const harness = result ? harnessOf(keyOf(model), result.harness) : null;
  return {
    ran: Boolean(result),
    stale,
    model: modelOf(result),
    alias: result?.alias ?? null,
    harness,
    effort: result?.effort ?? null,
    gate: result?.gate ?? null,
    kept: kept.length,
    real: count('real'),
    false: count('false'),
    design: count('design') + count('test'),
    unchecked: count('unchecked'),
    pending: count('pending'),
    realCritical: mine.filter((r) => r.verdict === 'real' && critical(r.severity)).length,
    dropped: result?.dropped?.length ?? 0,
    uncheckable: mine.filter((r) => r.kind !== 'kept').length,
    both: kept.filter((r) => r.also.length).length,
    changedRead: changedReadOf(result, harness),
    changedFiles: result?.diffFiles ?? result?.readable ?? null,
    readable: result ? readableOf(result) : null,
    seconds: result?.seconds ?? null,
    hostSleptSeconds: result?.hostSleptSeconds ?? null,
    // Every run on this commit at the list price: the journal's cost_usd.
    costUsd: result?.headCostUsd ?? result?.costUsd ?? null,
    costEffectiveUsd: paidOf(result),
    billing: result?.billing ?? null,
    tokens: result?.usage ?? result?.tokens ?? null,
    refusedTools: result?.refusedTools ?? [],
    // From the journal's own two counts (changed_read, changed_files), so the views and the status say the same (#736).
    failed: result ? failureOf(result.gate, { changedRead: changedReadOf(result, harness), changedFiles: result.diffFiles ?? result.readable ?? null }) : null,
    ...planMarks(result),
    ...(result?.methodologyVersion ? { methodologyVersion: result.methodologyVersion } : {}),
    // The process that ran the review, kept with the round so a rewrite from another one writes it (#940).
    ...(carriedBy(result) ? { producer: carriedBy(result) } : {}),
  };
}

// A review's settings context stays on this machine: the PR comment names its digest only, and the saved round takes it back from the result (#940).
export const unposted = (s) => (s?.producer?.settings ? { ...s, producer: provenanceOf(s.producer) } : s);
export const withContext = (s, result) => (s?.producer && carriedBy(result)?.settings_digest === s.producer.settings_digest ? { ...s, producer: carriedBy(result) } : s);

export function totalsOf(rounds) {
  const per = (m) => {
    // #736: a failed run is no round, but what it cost (and its time) counts.
    const tried = rounds.filter((r) => r[m]?.ran);
    const failed = tried.filter((r) => r[m].failed);
    const ran = tried.filter((r) => !r[m].failed);
    const sum = (k, of = ran) => of.reduce((s, r) => s + (r[m][k] ?? 0), 0);
    const total = (costs) => (costs.length && costs.every((c) => c != null) ? costs.reduce((s, c) => s + c, 0) : costs.length ? null : 0);
    return { ran: ran.length > 0, rounds: ran.length, failed: failed.length, why: failed.at(-1)?.[m].failed ?? null, kept: sum('kept'), real: sum('real'), false: sum('false'), design: sum('design'), pending: sum('pending'), realCritical: sum('realCritical'), both: sum('both'), seconds: sum('seconds', tried), hostSleptSeconds: sum('hostSleptSeconds', tried), costUsd: total(tried.map((r) => r[m].costUsd ?? null)), costEffectiveUsd: total(tried.map((r) => r[m].costEffectiveUsd ?? r[m].costUsd ?? null)), bills: tried.map((r) => ({ billing: r[m].billing ?? BILLING[m], usd: r[m].costEffectiveUsd ?? r[m].costUsd ?? null })) };
  };
  return Object.fromEntries(REVIEWERS.map((r) => [r.key, per(r.key)]));
}

const SEVERITY_ORDER = ['P0', 'P1', '?', 'P2', 'P3'];
const worst = (list) => [...list].sort((a, b) => SEVERITY_ORDER.indexOf(a) - SEVERITY_ORDER.indexOf(b))[0];

/**
 * #1594: each finding key once, in the order first reported: its reports by the ids a verdict takes, the reviewers and saved rounds that saw it, and its status.
 * @param {any[]} rounds @param {{ statuses?: Record<string, any>[], head?: string | null }} [o] finding_status rows (finding-key.mjs statusRows); the PR's head
 */
export function byFinding(rounds, { statuses = [], head = null } = {}) {
  const groups = new Map();
  rounds.forEach((round, slot) => {
    const own = (f) => ({ f, id: round.head === head ? f.id : `R${slot + 1}${f.id}` });
    for (const { f, id } of [...(round.findings ?? []).map(own), ...(round.lateFindings ?? []).map((f) => ({ f, id: `R${slot + 1}${f.id}` })), ...(round.known ?? []).map(own)]) {
      const group = groups.get(f.key ?? id) ?? { key: f.key ?? null, title: f.title, where: f.where, reports: [] };
      group.reports.push({ id, model: f.model, severity: f.severity ?? '?', verdict: f.verdict ?? 'pending', slot });
      groups.set(f.key ?? id, group);
    }
  });
  return [...groups.values()].map((g) => ({
    ...g,
    severity: worst(g.reports.map((r) => r.severity)),
    models: [...new Set(g.reports.map((r) => r.model))],
    slots: [...new Set(g.reports.map((r) => r.slot))],
    status: statuses.find((s) => s.finding_key === g.key && s.status !== 'merged')?.status ?? (g.reports.some((r) => r.verdict === 'pending') ? 'pending' : 'not verified'),
  }));
}

/** @param {ReturnType<typeof byFinding>} groups @param {{ code: (text: string) => string, round: (slot: number) => string }} o */
export function byFindingLines(groups, { code, round }) {
  if (!groups.length) return [];
  return [
    '',
    '**Each finding once** (#1594): its status, and the reviewers and rounds that saw it; each report is judged by its id in the tables above.',
    '',
    '| finding | sev | status | claim | where | seen by | rounds | reports |',
    '|---|---|---|---|---|---|---|---|',
    ...groups.map((g) => `| ${g.key ? code(g.key.slice(0, 8)) : '–'} | ${g.severity} | ${g.status} | ${code(g.title)} | ${code(g.where)} | ${g.models.join(', ')} | ${g.slots.map(round).join(', ')} | ${g.reports.map((r) => r.id).join(', ')} |`),
  ];
}
