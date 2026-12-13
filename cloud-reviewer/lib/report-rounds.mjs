import fs from 'node:fs';
import path from 'node:path';
import { FOCUS_OF, GATING, NAMES } from '../../lib/reviewers.mjs';
import { countsOnLadder } from './ladder.mjs';
import { withSaved } from './finding-key.mjs';
import { critical, fileOf, FIXED, keyOf, lineOf, placed, REVIEWERS, WINDOW } from './report-findings.mjs';
import { readJson } from '../../lib/files.mjs';
import { carColumn } from '../../lib/car-issue.mjs';
import { sameText, scrubPosted } from './scrub.mjs';
export { sameText };

const clean = (v) => (typeof v === 'string' ? scrubPosted(v) : v);
const cleanItem = (f) => ({ ...f, title: clean(f.title), where: clean(f.where), note: clean(f.note), ...(f.fixed ? { fixed: { ...f.fixed, note: clean(f.fixed.note) } } : {}) });

/** #1593: the round's free text through scrubPosted, as every other journal writer of it; heads and ids are left as they are. */
export function scrubbedRound(round) {
  const out = { ...round };
  for (const list of ['findings', 'known', 'lateFindings', 'lateKnown', 'places']) if (Array.isArray(round[list])) out[list] = round[list].map(cleanItem);
  for (const { key } of REVIEWERS) if (round[key]?.gate != null) out[key] = { ...round[key], gate: clean(round[key].gate) };
  return out;
}

/** #1593: each saved round as its review_rounds row, the round whole in `body`; every row of one write at one recordedAt. */
export function roundRows({ pr, car = null, rounds, recordedAt, source }) {
  return rounds.map((saved, i) => {
    const round = scrubbedRound(saved);
    // Of the kept findings alone, as the schema's "Of them" says: a dropped or stray claim is none (#1707).
    const findings = (round.findings ?? []).filter((f) => f.kind === 'kept');
    // A round saved before its findings were (fillRounds) has no counts to give: NULL, never 0.
    const known = Array.isArray(round.findings);
    const count = (v) => (known ? findings.filter((f) => (f.verdict ?? 'pending') === v).length : null);
    const gate = GATING.map((key) => round[key]).find((s) => s?.ran)?.gate;
    return {
      pr,
      round: i + 1,
      rounds: rounds.length,
      head: round.head,
      recorded_at: recordedAt,
      source,
      round_at: round.recordedAt ?? null,
      reviewers: REVIEWERS.filter(({ key }) => round[key]?.ran).map(({ key }) => key),
      gate: gate == null ? null : String(gate).slice(0, 300),
      on_ladder: countsOnLadder(round),
      kept: known ? findings.length : null,
      verified_real: count('real'),
      verified_false: count('false'),
      pending: count('pending'),
      real_critical: known ? findings.filter((f) => f.verdict === 'real' && critical(f.severity)).length : null,
      body: JSON.stringify(round),
      ...carColumn(car),
    };
  });
}

// The one import of the files into the journal, which the loader runs: so it imports nothing from the loader.
const ROUNDS_FILE = /^rounds-(\d+)\.json$/;

/**
 * #1593: every rounds-<pr>.json in `dir` written as rows, a PR in `skip` or one `read()` says has rows left as it is,
 * so a second import writes nothing. A file that cannot be read as rounds is `failed`: its history is not established.
 * @param {{ dir: string, read: () => Promise<any[]>, write: (tables: object) => Promise<{ ok: boolean }>, recordedAt: string, skip?: number[] }} o
 */
export async function importRounds({ dir, read, write, recordedAt, skip = [] }) {
  const files = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((f) => ({ pr: Number(ROUNDS_FILE.exec(f)?.[1] ?? 0), f })).filter(({ pr }) => pr > 0).sort((a, b) => a.pr - b.pr);
  const have = new Set((await read()).map(Number));
  const out = { imported: [], kept: [], failed: [] };
  for (const { pr, f } of files) {
    if (have.has(pr) || skip.includes(pr)) {
      out.kept.push(pr);
      continue;
    }
    const rounds = readJson(path.join(dir, f));
    if (!Array.isArray(rounds) || rounds.some((r) => typeof r?.head !== 'string')) out.failed.push(pr);
    else if (!rounds.length) out.kept.push(pr);
    else ((await write({ review_rounds: roundRows({ pr, rounds, recordedAt, source: 'import' }) }))?.ok ? out.imported : out.failed).push(pr);
  }
  return out;
}

// A finding saved before #1576 has none: its reviewer's, general for every reviewer then.
export const focusOfModel = (model) => FOCUS_OF[keyOf(model)] ?? 'general';
/** A run's own focus where its result names one, else its registry's; none where it did not run (#1576). */
export const withFocus = (s, result, key) => ({ ...s, focus: s.ran ? (typeof result?.focus === 'string' ? result.focus : FOCUS_OF[key]) : null });

const executionText = (x) => `\`${x.host}:${String(x.session).slice(0, 8)}${x.agent ? `/${String(x.agent).slice(0, 8)}` : ''}\`${x.model ? ` on \`${String(x.model).replace(/[^\w.:@-]/g, '')}\`` : ''}`;

/** Who judged the shown findings and who wrote the car (#1574); null where nothing is judged and no car is named. */
export function verifiersLine(rows, authors) {
  const by = new Map();
  for (const r of rows.filter((x) => (x.verdict ?? 'pending') !== 'pending')) {
    const who = r.by?.session ? executionText(r.by) : 'no verifier named';
    by.set(who, [...(by.get(who) ?? []), r.id]);
  }
  if (!by.size && !authors) return null;
  const judged = by.size ? [...by].map(([who, ids]) => `${who} (${ids.join(', ')})`).join('; ') : 'no verdict yet';
  const wrote = !authors ? '' : authors.length ? ` The car's authors: ${authors.map((a) => `${executionText(a)}, ${a.role ?? 'author'}`).join('; ')}.` : " The car's authors are not recorded (`execution-identity.mjs --author <car>`).";
  return `**Verified by** (a session that did not write the car, #1574): ${judged}.${wrote}`;
}

export function roundPlaces(rows, now) {
  const current = (r) => Boolean(now[keyOf(r.model)]?.ran);
  return rows
    .filter((r) => r.kind === 'kept' && current(r))
    .map(({ id, where, model, also }) => ({ id, where, model, matched: also.some((o) => rows.some((x) => x.id === o && current(x))) }));
}

export function relinkRound(round) {
  const findings = round.findings ?? [];
  for (const f of findings) {
    f.also = f.kind !== 'kept' || !placed(f.where) ? [] : findings.filter((o) => o.kind === 'kept' && o.model !== f.model && placed(o.where) && fileOf(o.where) === fileOf(f.where) && Math.abs(lineOf(o.where) - lineOf(f.where)) <= WINDOW).map((o) => o.id);
  }
  for (const { key, model } of REVIEWERS) {
    if (!round[key]?.ran || round[key].late) continue;
    round[key] = { ...round[key], both: findings.filter((f) => f.model === model && f.kind === 'kept' && f.also.length).length };
  }
  for (const p of round.places ?? []) {
    const f = findings.find((x) => x.id === p.id && x.model === p.model);
    if (f) p.matched = f.also.length > 0;
  }
  return round;
}

// #1574: the verifier travels with its verdict, through every copy of the finding; #1598: so does its key.
export const savedFinding = ({ id, model, focus, kind, severity, title, where, verdict, note, by, p2Kind, fixed, also, key, anchor }) => ({ id, model, focus: focus ?? focusOfModel(model), kind, severity, title, where, verdict: verdict ?? 'pending', note: note ?? '', ...verifierOf({ by }), ...kindOf({ p2Kind }), ...(fixed ? { fixed } : {}), also: also ?? [], ...(key ? { key } : {}), ...(anchor ? { anchor } : {}) });
/** @param {any} x */
export const verifierOf = (x) => (x?.by ? { by: x.by } : {});
/** #2164: a real P2's kind travels with its verdict, as its verifier does. @param {any} x */
export const kindOf = (x) => (x?.p2Kind ? { p2Kind: x.p2Kind } : {});

/**
 * #1575: each `fixed` given for an earlier round's real finding records the fix, the head, verifier and time, beside its
 * `real`: on the saved round's own item, or on a late review's verdict in the store, which carries it to the late rows.
 * One for the head's own finding, or a finding not real, is refused. The other verdicts are returned.
 * @param {{ given: any[], toRounds: any[], lateRows: any[], stored: Record<string, any>, head: string, at: string }} o
 * @returns {{ judged: any[], given: any[], fixed: boolean }}
 */
export function takeFixes({ given, toRounds, lateRows, stored, head, at }) {
  const fixes = given.filter(([, v]) => v.verdict === FIXED);
  const late = (id) => lateRows.find((r) => r.id === id && stored[id]?.title === r.title && stored[id]?.where === r.where && stored[id]?.head === r.head);
  const loose = fixes.filter(([id]) => !toRounds.some(([t]) => t === id) && !late(id)).map(([id]) => id);
  if (loose.length) throw new Error(`${loose.join(', ')}: a fix is recorded for a finding of an earlier commit (R2S1=fixed), at the PR's head that fixed it, never for the head's own finding`);
  for (const [id, v] of fixes) {
    const item = toRounds.find(([t]) => t === id)?.[2].item ?? stored[id];
    if (item.verdict !== 'real') throw new Error(`${id} is ${item.verdict ?? 'pending'}, not real: only a verified real finding is verified fixed`);
    item.fixed = { head, at, note: v.note ?? '', ...verifierOf(v) };
  }
  const isFix = ([, v]) => v.verdict === FIXED;
  return { judged: toRounds.filter((t) => !isFix(t)), given: given.filter((g) => !isFix(g)), fixed: fixes.length > 0 };
}

/** #1575: verdicts given at the head the verifier read, refused once the PR moved on. @param {string | undefined} read @param {string} head */
export function headRefusal(read, head) {
  if (read && read !== head) throw new Error(`these verdicts were given at ${read.slice(0, 7)}, and the PR's head is ${head.slice(0, 7)} now: nothing recorded; verify again at the new head (verify-findings.mjs)`);
}

export const verdictText = (f) => `${f.verdict ?? 'pending'}${f.p2Kind ? ` (${f.p2Kind})` : ''}`;
export const fixedText = (f) => (f.fixed?.head ? ` · fixed at \`${String(f.fixed.head).slice(0, 7)}\`${f.fixed.by?.session ? `, verified by ${executionText(f.fixed.by)}` : ''}` : '');
/** Each round names the car's authors as they are now, those its rounds carry where this host has none (#1720); true when one changed. @param {any[]} rounds @param {any[] | null} authors */
export function keepAuthors(rounds, authors) {
  const now = authors?.length ? authors : [...new Map(rounds.flatMap((r) => r.authors ?? []).map((a) => [JSON.stringify(a), a])).values()];
  const moved = authors ? rounds.filter((r) => JSON.stringify(r.authors) !== JSON.stringify(now)) : [];
  for (const r of moved) r.authors = now;
  return moved.length > 0;
}
const sameJudgment = (a, b) => (a?.by?.id ?? null) === (b?.by?.id ?? null) && (a?.by?.model ?? null) === (b?.by?.model ?? null) && (a?.p2Kind ?? null) === (b?.p2Kind ?? null);
/**
 * A verdict given now, or one that differs, takes the fix proof of the one before with it: a re-judged P1, real again
 * included, is released only by a fix verified after it (#1605). A judgment loaded unchanged keeps its proof.
 * @param {any} f @param {any} s @param {boolean} [given]
 */
export function judgedAs(f, s, given = false) {
  if (given || f.verdict !== s.verdict || (f.note ?? '') !== (s.note ?? '') || !sameJudgment(f, s)) delete f.fixed;
  Object.assign(f, { verdict: s.verdict, note: s.note ?? '' });
  if (s.by) f.by = s.by;
  else delete f.by;
  if (s.p2Kind) f.p2Kind = s.p2Kind;
  else delete f.p2Kind;
  return f;
}

// The round keeps its own copy of each verdict: the store loses it once a later round reuses the id.
export function refreshRounds(rounds, store) {
  let changed = false;
  for (const [index, round] of rounds.entries()) {
    let moved = false;
    for (const f of [...(round.findings ?? []), ...(round.known ?? [])]) {
      const same = (s) => s && s.head === round.head && sameText(s.title, f.title) && sameText(s.where, f.where);
      // A verdict given by the R<n> id wins: it was given for this round.
      const s = [store?.[`R${index + 1}${f.id}`], store?.[f.id]].find(same);
      if (!s) continue;
      if (s.verdict !== f.verdict || (s.note ?? '') !== (f.note ?? '') || !sameJudgment(s, f)) {
        judgedAs(f, s);
        changed = true;
        moved = true;
      }
    }
    if (round.findings) {
      const before = JSON.stringify(REVIEWERS.map(({ key }) => round[key] ?? null));
      recountRound(round);
      if (moved || JSON.stringify(REVIEWERS.map(({ key }) => round[key] ?? null)) !== before) changed = true;
    }
  }
  return changed;
}

/**
 * Each store entry of a verdict the rounds hold, taken from the rounds: once the journal is their authority, a verdict
 * another host gave there is never undone by this host's older one (Codex's R1C2). Mutates and returns `store`.
 * @param {any[]} rounds @param {Record<string, any>} store
 */
export function storeOfRounds(rounds, store) {
  const take = (id, round, f, late = false) => {
    // #1719 (C2): a late finding's verdict is the store's alone, so the journal's goes in where this host holds none.
    const s = store[id] ?? (late ? { title: f.title, where: f.where, head: round.head, severity: f.severity } : null);
    if (s && s.head === round.head && sameText(s.title, f.title) && sameText(s.where, f.where)) store[id] = { ...judgedAs({ ...s }, f), ...(late && f.fixed ? { fixed: f.fixed } : {}) };
  };
  for (const [index, round] of rounds.entries()) {
    const judged = (list) => (list ?? []).filter((f) => (f.verdict ?? 'pending') !== 'pending');
    for (const f of judged([...(round.findings ?? []), ...(round.known ?? [])])) for (const id of [`R${index + 1}${f.id}`, f.id]) take(id, round, f);
    // #1719 (C4): a late review's verdict and fix live in the store by its R<n> id alone.
    for (const f of judged([...(round.lateFindings ?? []), ...(round.lateKnown ?? [])])) take(`R${index + 1}${f.id}`, round, f, true);
  }
  return store;
}

export const placesOf = (round) => round.places ?? (round.codexPlaces ?? []).map((p) => ({ ...p, model: 'Codex', matched: false }));

/**
 * #1567: a late review's findings, and its known-issue lines (#1828), saved with their verdicts and verifiers beside its round's own, which reviewsHold reads.
 * @param {{ key: string, round: any, rows: any[], known: any[], gone: any[] }} l
 */
export function keepLate(l) {
  const model = NAMES[l.key];
  const kept = (list, now) => withSaved([...(list ?? []), ...l.gone], [...(list ?? []).filter((f) => f.model !== model), ...now.map((r) => savedFinding({ ...r, id: r.id.replace(/^R\d+/, '') }))]);
  Object.assign(l.round, { lateFindings: kept(l.round.lateFindings, l.rows), lateKnown: kept(l.round.lateKnown, l.known) });
}

/**
 * #1719 (C3): the head's round rebuilt from this host's results keeps each reviewer that ran in its saved copy and not
 * here, with its stats, findings, known and places; refused where the saved copy holds no findings to keep.
 * @param {number} pr @param {any} saved @param {any} built
 */
export function withAbsent(pr, saved, built) {
  const absent = REVIEWERS.filter(({ key }) => saved?.[key]?.ran && !built[key]?.ran).map(({ key }) => key);
  if (!absent.length) return built;
  if (!Array.isArray(saved.findings)) throw new Error(`PR #${pr}'s round at ${String(built.head).slice(0, 7)} is saved with ${absent.join(', ')}'s review, whose results are not on this host and whose findings the round does not hold: post the report where it was reviewed (#1719)`);
  const theirs = (list) => (list ?? []).filter((f) => absent.includes(keyOf(f.model))).map((f) => ({ ...f }));
  const merged = { ...built, ...Object.fromEntries(absent.map((key) => [key, saved[key]])), places: [...built.places, ...theirs(placesOf(saved))], findings: [...built.findings, ...theirs(saved.findings)], known: [...built.known, ...theirs(saved.known)] };
  return relinkRound(merged);
}

/** A saved round of the head whose results are not on this host is kept, never dropped (Codex's R1C1). @param {any[]} earlier @param {string} head @param {boolean} ranNow */
export const roundsBesideHead = (earlier, head, ranNow) => (ranNow ? earlier.filter((r) => r.head !== head) : [...earlier]);

/** A post where the head's saved round has no results here would render it unreviewed (Codex's R1C1). @param {number} pr @param {{ ranNow: boolean, rounds: any[] }} car @param {string} head @param {boolean} post */
export function refuseForeignPost(pr, car, head, post) {
  if (post && !car.ranNow && car.rounds.some((r) => r.head === head)) throw new Error(`PR #${pr}'s round at ${head.slice(0, 7)} is saved, but its reviewers' results are not on this host: post the report where it was reviewed (#1597)`);
}

export function recountRound(round) {
  for (const { model, key } of REVIEWERS) {
    // A late Gemini review counts its own late rows (R1G1..), not the round's findings.
    if (!round[key]?.ran || round[key].late) continue;
    const mine = (round.findings ?? []).filter((f) => f.model === model);
    const count = (v) => mine.filter((f) => f.verdict === v).length;
    Object.assign(round[key], {
      real: count('real'),
      false: count('false'),
      design: count('design') + count('test'),
      unchecked: count('unchecked'),
      pending: count('pending'),
      realCritical: mine.filter((f) => f.verdict === 'real' && critical(f.severity)).length,
    });
  }
  return round;
}

export function pendingEarlier(rounds, head) {
  return rounds
    .map((r, i) => [r, i + 1])
    .filter(([r]) => r.head !== head)
    .flatMap(([r, slot]) => (r.findings ?? []).filter((f) => (f.verdict ?? 'pending') === 'pending').map((f) => `R${slot}${f.id}`));
}

export function savedItem(rounds, id, head) {
  const m = String(id).match(/^R(\d+)(.+)$/);
  const round = m ? rounds[Number(m[1]) - 1] : null;
  if (!round || round.head === head) return null;
  const item = [...(round.findings ?? []), ...(round.known ?? [])].find((f) => f.id === m[2]);
  return item ? { round, item, bare: m[2] } : null;
}

export function fillRounds(rounds, rows) {
  let changed = false;
  for (const round of rounds) {
    if (round.findings) continue;
    const mine = rows.filter((r) => r.head === round.head && round[keyOf(r.model)]?.ran && !round[keyOf(r.model)]?.late);
    if (!mine.length) continue;
    round.findings = mine.map((r) => savedFinding({ ...r, also: r.also.filter((id) => mine.some((x) => x.id === id)) }));
    changed = true;
  }
  return changed;
}

export function earlierHeads(view, heads, rounds = [], incomplete = () => false) {
  const order = (view.commits ?? []).map((c) => c.oid);
  const saved = new Set(rounds.filter((r) => !incomplete(r)).map((r) => r.head));
  const found = [...new Set(heads)].filter((h) => h && h !== view.headRefOid && order.includes(h) && !saved.has(h));
  return found.sort((x, y) => order.indexOf(x) - order.indexOf(y));
}

export function inCommitOrder(rounds, view) {
  const order = (view.commits ?? []).map((c) => c.oid);
  const at = (r) => (order.includes(r.head) ? order.indexOf(r.head) : order.length);
  return rounds.map((r, i) => [r, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([r]) => r);
}
