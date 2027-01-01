#!/usr/bin/env node
// @ts-check
// node rational-trains/move/refs.mjs [--plan F] [--save F] [--samples N] | --apply F --day YYYY-MM-DD [--journal F]
// Plans (or, on the attended move day only, writes) each moving issue's bare `#N` as `owner/repo#N`; resumable by journal.
// Exit 0 planned or all read back; 1 a write failed, or the totals differ from the map's; 2 a read, an argument or a refusal.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

import { config } from '../lib/config.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { ghText, sleepSync } from '../lib/code-host/github/gh/run.mjs';
import { ghPages } from './issues-plan.mjs';
import { issueRef, mapIssues, qualify } from './issues.mjs';
import { readIssues } from './sides.mjs';

export { qualify };

/** 450 writes an hour, under GitHub's 500. */
export const PACE_MS = 8000;

/** GitHub's longest issue body or comment, in characters. */
export const MAX_TEXT = 65536;

/** The plan holds the digest, never the text. @param {string} text */
export const digest = (text) => createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 16);

/** Changed lines (a rewrite adds no line end, so they pair up). @param {string} before @param {string} after */
export function changedLines(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  return a.flatMap((line, k) => (line === b[k] ? [] : [{ old: line, new: b[k] }]));
}

/**
 * @typedef {{ key: string, issue: number, where: 'body' | 'comment', id: number | null, count: number, numbers: number[],
 *   before: string, after: string, length: number }} Text
 * @typedef {{ number: number, title: string, state: string, labels: string[], parent: { repo: string, number: number } | null,
 *   created: string, body: string, milestone: string | null, subTotal: number, blockedBy: number }} Issue
 * @typedef {{ id: number, issue: number, body: string }} Comment
 */

/**
 * Every moving issue's text holding a bare `#N`, and the map's totals over the same read.
 * @param {{ repo: string, issues: Issue[], comments: Comment[] }} d
 */
export function refsPlan(d) {
  const m = mapIssues({
    repo: d.repo,
    issues: d.issues,
    pulls: [],
    comments: d.comments,
    deps: new Map(),
    board: null,
    target: { repo: '', readable: false, labels: [], milestones: [] },
  });
  const moves = new Set(m.order.numbers);
  const byNumber = new Map(d.issues.map((i) => [i.number, i]));
  /** @type {(Text & { lines: { old: string, new: string }[] })[]} */
  const texts = [];
  const add = (/** @type {number} */ issue, /** @type {'body' | 'comment'} */ where, /** @type {number | null} */ id, /** @type {string} */ body) => {
    const q = qualify(body, d.repo);
    if (!q.numbers.length) return;
    const key = where === 'body' ? `body:${issue}` : `comment:${id}`;
    texts.push({ key, issue, where, id, count: q.numbers.length, numbers: q.numbers, before: digest(body), after: digest(q.text), length: q.text.length, lines: changedLines(body, q.text) });
  };
  for (const n of [...moves].sort((a, b) => a - b)) add(n, 'body', null, byNumber.get(n)?.body ?? '');
  const comments = d.comments.filter((c) => moves.has(c.issue)).sort((a, b) => a.issue - b.issue || a.id - b.id);
  for (const c of comments) add(c.issue, 'comment', c.id, c.body);
  const bodies = texts.filter((t) => t.where === 'body');
  const counts = {
    moving: moves.size,
    texts: texts.length,
    refs: texts.reduce((n, t) => n + t.count, 0),
    bodies: bodies.length,
    openBodies: bodies.filter((t) => byNumber.get(t.issue)?.state === 'open').length,
    comments: texts.length - bodies.length,
    tooLong: texts.filter((t) => t.length > MAX_TEXT).length,
  };
  const map = { refs: m.refs.total, texts: m.refs.textsToEdit, bodies: m.refs.bodies, comments: m.refs.comments };
  const same = map.refs === counts.refs && map.texts === counts.texts && map.bodies === counts.bodies && map.comments === counts.comments;
  return { repo: d.repo, texts, counts, map, same };
}

/** @param {string} s */
const clip = (s, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * @param {ReturnType<typeof refsPlan>} p
 * @param {{ at: string, samples: number, predicted?: { at: string, refs: number, texts: number, moving: number } | null }} run
 */
export function planText(p, run) {
  const c = p.counts;
  const out = [`## The move's references, qualified (#1642): ${p.repo}, ${run.at.slice(0, 16).replace('T', ' ')} UTC`, ''];
  out.push('Read-only: no issue or comment was edited.', '');
  out.push(`**${c.refs} bare \`#N\` in ${c.texts} texts** of the ${c.moving} moving issues: ${c.bodies} bodies (${c.openBodies} of open issues) and ${c.comments} comments. Each becomes \`${p.repo}#N\`.`, '');
  const m = p.map;
  out.push(p.same ? `The map, on the same read: ${m.refs} in ${m.texts} texts (${m.bodies} bodies, ${m.comments} comments). The same.` : `!! The map, on the same read: ${m.refs} in ${m.texts} texts (${m.bodies} bodies, ${m.comments} comments). They differ: the rewrite and the map read text differently.`);
  if (run.predicted) {
    const x = run.predicted;
    const sign = (/** @type {number} */ n) => (n > 0 ? `+${n}` : String(n));
    out.push(`The map of ${x.at.slice(0, 16).replace('T', ' ')} UTC (--plan) predicted ${x.refs} in ${x.texts} texts, ${x.moving} moving issues; today ${sign(c.refs - x.refs)} references, ${sign(c.texts - x.texts)} texts, ${sign(c.moving - x.moving)} moving issues (what was filed, edited or relabelled since).`);
  }
  out.push('', `The writes: ${c.texts}, one every ${PACE_MS / 1000} s: about ${Math.ceil((c.texts * PACE_MS) / 60000)} minutes.`, '');
  const long = p.texts.filter((t) => t.length > MAX_TEXT);
  if (long.length) out.push(`!! ${long.length} texts would grow past GitHub's ${MAX_TEXT} characters, and their writes would be refused: ${long.map((t) => `${t.key} (${t.length})`).join(', ')}. Shorten them by hand first, or leave them as they are.`, '');
  out.push('### Each text', '', '| text | issue | references |', '|---|---|---|');
  for (const t of p.texts) out.push(`| ${t.key} | #${t.issue} | ${t.count} |`);
  const shown = p.texts.slice(0, run.samples);
  out.push('', `### Samples: the first ${shown.length} texts, each changed line before and after`, '');
  for (const t of shown) {
    out.push(`**${t.key}** (#${t.issue}, ${t.count}):`, '');
    for (const l of t.lines.slice(0, 5)) out.push(`    - ${clip(l.old)}`, `    + ${clip(l.new)}`);
    if (t.lines.length > 5) out.push(`    … and ${t.lines.length - 5} more lines`);
    out.push('');
  }
  return out.join('\n');
}

/** Digests and counts, no text. @param {ReturnType<typeof refsPlan>} p @param {string} at */
export const savedPlan = (p, at) => ({
  repo: p.repo,
  at,
  counts: p.counts,
  map: p.map,
  texts: p.texts.map((t) => ({ key: t.key, issue: t.issue, where: t.where, id: t.id, count: t.count, numbers: t.numbers, before: t.before, after: t.after, length: t.length })),
});

/**
 * Done keys with their after-digest: done only while the plan's digest matches, so a re-made plan re-reads an edit.
 * @param {string} text one JSON line per text done
 * @returns {Map<string, string>} key -> digest after
 */
export function journalKeys(text) {
  const keys = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (typeof e?.key === 'string' && typeof e?.after === 'string') keys.set(e.key, e.after);
    } catch {
      // A line cut mid-write: the text is read again, and found done if it was written.
    }
  }
  return keys;
}

/**
 * Rewrites a saved plan's texts: each read again, written, read back, recorded.
 * @param {{ repo: string, texts: Text[] }} plan
 * @param {{ gh?: (args: string[], input?: string) => string, sleep?: (ms: number) => void, log?: (line: string) => void,
 *   done?: Map<string, string>, record?: (entry: { key: string, after: string, result: string, at: string }) => void }} [io]
 */
export function applyPlan(plan, io = {}) {
  const gh = io.gh ?? ((args, input) => ghText(args, input));
  const sleep = io.sleep ?? sleepSync;
  const log = io.log ?? ((line) => process.stdout.write(`${line}\n`));
  const done = io.done ?? new Map();
  const record = io.record ?? (() => {});
  const where = (/** @type {Text} */ t) => (t.where === 'body' ? `repos/${plan.repo}/issues/${t.issue}` : `repos/${plan.repo}/issues/comments/${t.id}`);
  const read = (/** @type {Text} */ t) => String(JSON.parse(gh(['api', where(t)])).body ?? '');
  const r = { written: /** @type {string[]} */ ([]), found: /** @type {string[]} */ ([]), resumed: /** @type {string[]} */ ([]), skipped: /** @type {{ key: string, why: string }[]} */ ([]), failed: /** @type {{ key: string, why: string }[]} */ ([]) };
  const finish = (/** @type {Text} */ t, /** @type {string} */ result) => record({ key: t.key, after: t.after, result, at: new Date().toISOString() });
  // The pause comes BEFORE the read, so an edit made during it is read, not overwritten.
  let wrote = false;
  for (const t of plan.texts) {
    if (done.get(t.key) === t.after) {
      r.resumed.push(t.key);
      continue;
    }
    try {
      if (wrote) {
        sleep(PACE_MS);
        wrote = false;
      }
      const now = read(t);
      if (digest(now) === t.after) {
        finish(t, 'found done');
        r.found.push(t.key);
        log(`== ${t.key}: already qualified`);
        continue;
      }
      if (digest(now) !== t.before) {
        r.skipped.push({ key: t.key, why: 'its text changed since the plan: make the plan again' });
        log(`== ${t.key}: skipped, changed since the plan`);
        continue;
      }
      const q = qualify(now, plan.repo);
      if (digest(q.text) !== t.after || q.numbers.length !== t.count) throw new Error(`the rewrite now gives ${q.numbers.length} references, the plan ${t.count}: make the plan again with this code`);
      // A refused write is a request too: the pace counts it.
      wrote = true;
      gh(['api', '--method', 'PATCH', where(t), '--input', '-'], JSON.stringify({ body: q.text }));
      if (digest(read(t)) !== t.after) throw new Error('read back otherwise than written');
      finish(t, 'written');
      r.written.push(t.key);
      log(`== ${t.key}: ${t.count} qualified`);
    } catch (e) {
      r.failed.push({ key: t.key, why: String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 200) });
      log(`!! ${t.key}: ${r.failed.at(-1)?.why}`);
    }
  }
  return r;
}

const USAGE = 'node rational-trains/move/refs.mjs [--plan FILE] [--save FILE] [--samples N] | --apply FILE --day YYYY-MM-DD [--journal FILE]';

/** @param {string[]} argv */
export function parseArgs(argv) {
  const o = { plan: '', save: '', samples: 5, apply: '', day: '', journal: '' };
  const takes = new Set(['--plan', '--save', '--samples', '--apply', '--day', '--journal']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    if (!takes.has(a) || v === undefined || v.startsWith('--')) throw new Error(`unknown argument ${a}\n${USAGE}`);
    i += 1;
    if (a === '--samples') {
      if (!/^\d+$/.test(v)) throw new Error(`--samples takes a number, not ${v}`);
      o.samples = Number(v);
    } else o[/** @type {'plan' | 'save' | 'apply' | 'day' | 'journal'} */ (a.slice(2))] = v;
  }
  if (o.apply && (o.plan || o.save)) throw new Error(`--apply writes a saved plan; --plan and --save make one: one at a time\n${USAGE}`);
  if (!o.apply && (o.day || o.journal)) throw new Error(`--day and --journal go with --apply\n${USAGE}`);
  if (o.day && !/^\d{4}-\d{2}-\d{2}$/.test(o.day)) throw new Error(`--day takes YYYY-MM-DD, not ${o.day}`);
  return o;
}

/**
 * @param {string} repo
 * @param {(path: string) => { pages: any[] }} pages
 * @returns {Comment[]}
 */
function readComments(repo, pages = ghPages) {
  return pages(`repos/${repo}/issues/comments?per_page=100`)
    .pages.flat()
    .map((c) => ({ id: Number(c.id), issue: issueRef(c.issue_url)?.number ?? 0, body: String(c.body ?? '') }))
    .filter((c) => c.issue && c.id);
}

/**
 * @param {string[]} argv
 * @param {{ pages?: (path: string) => { pages: any[] }, gh?: (args: string[], input?: string) => string, sleep?: (ms: number) => void,
 *   repo?: string, today?: string }} [io]
 */
export function main(argv, io = {}) {
  const fail = (/** @type {unknown} */ e) => {
    process.stderr.write(`refs: ${e instanceof Error ? String(e.message).split('\n')[0] : e}\n`);
    return 2;
  };
  let o;
  let repo;
  try {
    o = parseArgs(argv);
    repo = io.repo ?? config().repo;
  } catch (e) {
    return fail(e);
  }
  if (o.apply) {
    const today = io.today ?? new Date().toISOString().slice(0, 10);
    if (!o.day) return fail(new Error('--apply rewrites issue text: it runs on the move day, attended, and needs --day with that date (UTC)'));
    if (o.day !== today) return fail(new Error(`--day ${o.day} is not today (${today}, UTC): --apply runs on the move day only`));
    let plan;
    try {
      plan = JSON.parse(fs.readFileSync(o.apply, 'utf8'));
      if (!plan?.repo || !Array.isArray(plan.texts)) throw new Error('not a plan this tool saved (no repo, no texts)');
      if (plan.repo !== repo) throw new Error(`the plan is of ${plan.repo}, this checkout's repository is ${repo}`);
    } catch (e) {
      return fail(new Error(`${o.apply}: ${e instanceof Error ? e.message : e}`));
    }
    const journal = o.journal || `${o.apply}.journal`;
    const done = journalKeys(fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : '');
    const r = applyPlan(plan, { ...(io.gh ? { gh: io.gh } : {}), ...(io.sleep ? { sleep: io.sleep } : {}), done, record: (e) => fs.appendFileSync(journal, `${JSON.stringify(e)}\n`) });
    const parts = [`${r.written.length} written and read back`, `${r.found.length} found done`, `${r.resumed.length} done in an earlier run (${journal})`];
    if (r.skipped.length) parts.push(`${r.skipped.length} skipped (changed since the plan): ${r.skipped.map((s) => s.key).join(', ')}`);
    if (r.failed.length) parts.push(`${r.failed.length} failed: ${r.failed.map((f) => `${f.key} (${f.why})`).join(', ')}`);
    process.stdout.write(`refs: of ${plan.texts.length} texts, ${parts.join('; ')}\n`);
    return r.failed.length ? 1 : 0;
  }
  let d;
  let predicted = null;
  try {
    if (o.plan) {
      const x = JSON.parse(fs.readFileSync(o.plan, 'utf8'));
      if (!x?.refs || !x?.counts) throw new Error(`${o.plan}: not a map issues-plan.mjs saved with --json (no refs, no counts)`);
      predicted = { at: String(x.at ?? ''), refs: Number(x.refs.total), texts: Number(x.refs.textsToEdit), moving: Number(x.counts.moving) };
    }
    const issues = readIssues(repo, io.pages);
    if (!issues.length) throw new Error(`${repo} listed no issues: a wrong repository, or a read that came back empty`);
    d = { repo, issues, comments: readComments(repo, io.pages) };
  } catch (e) {
    return fail(e);
  }
  const at = new Date().toISOString();
  const p = refsPlan(d);
  process.stdout.write(`${planText(p, { at, samples: o.samples, predicted })}\n`);
  if (o.save) {
    fs.writeFileSync(o.save, `${JSON.stringify(savedPlan(p, at), null, 2)}\n`);
    process.stderr.write(`== the plan is in ${o.save}: on the move day, \`--apply ${o.save} --day YYYY-MM-DD\` (that date) writes it\n`);
  }
  return p.same ? 0 : 1;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
