#!/usr/bin/env node
// @ts-check
// node rational-trains/move/sides.mjs [--save <map.json>] | --apply <map.json>: prints (or sets) every open issue's side label.
// --apply re-reads each issue first, skips one changed since the map, and reads each write back.
// Exit 0 the map was made or every write read back; 1 a write failed or read back otherwise; 2 a read or an argument.
import fs from 'node:fs';

import { config } from '../lib/config.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { ghText, sleepSync } from '../lib/code-host/github/gh/run.mjs';
import { KNOWN_TITLES, LIST_NAME, OLD_LIST_NAME_496 } from '../train/ambulance.mjs';
import { ghPages, issueOf, pathHintsAt, trainTemplates } from './issues-plan.mjs';
import { mapIssues, SIDES, sideOf, titlePrefixes } from './issues.mjs';

/** A train's record takes the product's side. */
export const RECORD_LABEL = SIDES.product;
const SIDE_NAMES = new Set(Object.values(SIDES));
/** One issue a second: two REST writes at most each, far under 80 a minute. */
const PACE_MS = 1000;

/** ambulance.mjs's KNOWN_TITLES, and the one older sweep batch title. @param {string} title */
export const isKnownList = (title) => [...KNOWN_TITLES, /^Mobile sweep P3s from train #\d+/i].some((re) => re.test(String(title ?? '')));

const MADE = new RegExp(`^\\*\\*A car of the Ambulance train #\\d+\\*\\*|^\\*\\*Back to the backlog\\*\\*, from (?:${LIST_NAME}|${OLD_LIST_NAME_496}) on the Ambulance train #\\d+ `);
/** Whether an Ambulance's `apply` made the issue (ambulance.mjs madeBefore's heads). @param {string} body */
export const isAmbulanceMade = (body) => MADE.test(String(body ?? ''));

/**
 * @typedef {{ number: number, title: string, state: string, labels: string[], parent: { repo: string, number: number } | null,
 *   created: string, body: string, milestone?: string | null, subTotal?: number, blockedBy?: number }} Issue
 * @typedef {{ number: number, title: string, state: string, kind: 'train' | 'known-issues' | 'ambulance' | 'hint', now: string[],
 *   add: string | null, remove: string[], why: string }} Write
 * @typedef {{ number: number, title: string, state: string, now: string[], why: string, hint: string }} Question
 */

/**
 * What each issue's side labels become, and the open issues left to a person.
 * @param {{ repo: string, issues: Issue[], trainPrefixes: string[], pathHints?: { system: string[], product: string[] } }} d
 * @returns {{ writes: Write[], questions: Question[], counts: { issues: number, open: number, trains: number, openUnsided: number } }}
 */
export function sidesMap(d) {
  const prefixes = d.trainPrefixes;
  const isTrain = (/** @type {Issue} */ i) => prefixes.some((p) => i.title.startsWith(p));
  const sidesOf = (/** @type {Issue} */ i) => i.labels.filter((l) => SIDE_NAMES.has(l));
  /** @type {Write[]} */
  const writes = [];
  /** @type {Question[]} */
  const questions = [];
  const toRecord = (/** @type {Issue} */ i, /** @type {Write['kind']} */ kind, /** @type {string} */ why) => {
    const now = sidesOf(i);
    if (now.length === 1 && now[0] === RECORD_LABEL) return;
    writes.push({ number: i.number, title: i.title, state: i.state, kind, now, add: now.includes(RECORD_LABEL) ? null : RECORD_LABEL, remove: now.filter((l) => l !== RECORD_LABEL), why });
  };
  const records = new Set();
  for (const i of d.issues) {
    if (isTrain(i)) {
      records.add(i.number);
      toRecord(i, 'train', "a train issue: a train's record is the product's (#1641)");
    } else if (isKnownList(i.title)) {
      records.add(i.number);
      const s = sideOf(i.labels);
      if (i.state === 'open' || s === 'system' || s === 'both') toRecord(i, 'known-issues', "a known-issues list: a train's record is the product's (#1641)");
    }
  }
  const m = mapIssues({
    repo: d.repo,
    issues: d.issues.map((i) => ({ milestone: null, subTotal: 0, blockedBy: 0, ...i })),
    pulls: [],
    comments: [],
    deps: new Map(),
    board: null,
    target: { repo: '', readable: false, labels: [], milestones: [] },
    trainPrefixes: prefixes,
    pathHints: d.pathHints,
  });
  const byNumber = new Map(d.issues.map((i) => [i.number, i]));
  for (const u of m.unsided) {
    if (u.state !== 'open' || records.has(u.number)) continue;
    const i = /** @type {Issue} */ (byNumber.get(u.number));
    const now = sidesOf(i);
    if (u.side === 'none' && isAmbulanceMade(i.body)) {
      writes.push({ number: u.number, title: u.title, state: u.state, kind: 'ambulance', now, add: RECORD_LABEL, remove: [], why: `${u.why}; made by an Ambulance from a train's record, which ambulance.mjs labels the product's (#1641)` });
    } else if (u.side === 'none' && (u.lean === 'system' || u.lean === 'product')) {
      writes.push({ number: u.number, title: u.title, state: u.state, kind: 'hint', now, add: SIDES[u.lean], remove: [], why: `${u.why}; ${u.hint}` });
    } else questions.push({ number: u.number, title: u.title, state: u.state, now, why: u.why, hint: u.hint || 'no hint' });
  }
  writes.sort((a, b) => a.number - b.number);
  questions.sort((a, b) => a.number - b.number);
  const open = d.issues.filter((i) => i.state === 'open');
  return {
    writes,
    questions,
    counts: { issues: d.issues.length, open: open.length, trains: d.issues.filter(isTrain).length, openUnsided: open.filter((i) => sideOf(i.labels) === 'none').length },
  };
}

/** @param {string} s */
const cell = (s, n = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * @param {ReturnType<typeof sidesMap>} m
 * @param {{ repo: string, at: string }} run
 */
function mapText(m, run) {
  const out = [`## The move's sides (#1641): ${run.repo}, ${run.at}`, ''];
  const c = m.counts;
  out.push(`${c.issues} issues read (${c.open} open, ${c.openUnsided} of them with no side label); ${c.trains} train issues. **${m.writes.length} to label**, ${m.questions.length} for a person.`, '');
  const by = (/** @type {string} */ k) => m.writes.filter((w) => w.kind === k);
  const say = (/** @type {Write} */ w) => `| #${w.number} | ${cell(w.title)} | ${w.state} | ${w.now.join(' + ') || 'none'} | ${w.add ?? '—'} | ${w.remove.join(', ') || '—'} | ${cell(w.why, 120)} |`;
  const head = ['| issue | title | state | side now | adds | removes | why |', '|---|---|---|---|---|---|---|'];
  for (const [kind, title] of [
    ['train', 'Train issues (control issues and close-outs)'],
    ['known-issues', 'Known-issues lists'],
    ['ambulance', 'Open issues an Ambulance made, with no side'],
    ['hint',"Open issues with no side, by #1601's hint"],
  ]) {
    const ws = by(kind);
    out.push(`### ${title}: ${ws.length}`, '', ...(ws.length ? [...head, ...ws.map(say)] : ['none']), '');
  }
  out.push(`### For a person: ${m.questions.length}`, '', 'Open issues whose hint leans nowhere, or both ways, and open issues with both side labels. Nothing is written for them.', '');
  if (m.questions.length) out.push('| issue | title | side now | why | hint |', '|---|---|---|---|---|', ...m.questions.map((q) => `| #${q.number} | ${cell(q.title)} | ${q.now.join(' + ') || 'none'} | ${cell(q.why, 80)} | ${cell(q.hint, 100)} |`));
  else out.push('none');
  return out.join('\n');
}

/** Every issue, open and closed, no pull request. @param {string} repo @param {(path: string) => { pages: any[] }} pages */
export function readIssues(repo, pages = ghPages) {
  return pages(`repos/${repo}/issues?state=all&per_page=100`)
    .pages.flat()
    .filter((i) => !i.pull_request)
    .map(issueOf);
}

/**
 * Sets a saved map's labels, each issue read again first, then read back.
 * @param {{ repo: string, writes: Write[] }} map
 * @param {{ gh?: (args: string[]) => string, sleep?: (ms: number) => void, log?: (line: string) => void }} [io]
 * @returns {{ done: number[], skipped: { number: number, why: string }[], failed: { number: number, why: string }[] }}
 */
export function applyMap(map, { gh = (args) => ghText(args), sleep = sleepSync, log = (line) => process.stdout.write(`${line}\n`) } = {}) {
  const sidesNow = (/** @type {number} */ n) =>
    JSON.parse(gh(['api', `repos/${map.repo}/issues/${n}`]))
      .labels.map((/** @type {any} */ l) => (typeof l === 'string' ? l : l.name))
      .filter((/** @type {string} */ l) => SIDE_NAMES.has(l));
  const same = (/** @type {string[]} */ a, /** @type {string[]} */ b) => [...a].sort().join(',') === [...b].sort().join(',');
  const done = [];
  const skipped = [];
  const failed = [];
  map.writes.forEach((w, k) => {
    if (k) sleep(PACE_MS);
    try {
      const now = sidesNow(w.number);
      if (!same(now, w.now)) {
        skipped.push({ number: w.number, why: `its side labels are ${now.join(' + ') || 'none'} now, ${w.now.join(' + ') || 'none'} in the map: make the map again` });
        log(`== #${w.number}: skipped, changed since the map`);
        return;
      }
      if (w.add) gh(['api', '--method', 'POST', `repos/${map.repo}/issues/${w.number}/labels`, '-f', `labels[]=${w.add}`]);
      for (const r of w.remove) gh(['api', '--method', 'DELETE', `repos/${map.repo}/issues/${w.number}/labels/${encodeURIComponent(r)}`]);
      const after = sidesNow(w.number);
      const want = [...w.now.filter((l) => !w.remove.includes(l) && l !== w.add), ...(w.add ? [w.add] : [])];
      if (!same(after, want)) {
        failed.push({ number: w.number, why: `read back ${after.join(' + ') || 'none'}, not ${want.join(' + ')}` });
        log(`!! #${w.number}: read back ${after.join(' + ') || 'none'}`);
        return;
      }
      done.push(w.number);
      log(`== #${w.number}: ${want.join(' + ')}`);
    } catch (e) {
      failed.push({ number: w.number, why: String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 200) });
      log(`!! #${w.number}: ${failed.at(-1)?.why}`);
    }
  });
  return { done, skipped, failed };
}

const USAGE = 'node rational-trains/move/sides.mjs [--save <map.json>] | --apply <map.json>';

/** @param {string[]} argv */
export function parseArgs(argv) {
  const o = { save: '', apply: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if ((a === '--save' || a === '--apply') && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) o[a.slice(2) === 'save' ? 'save' : 'apply'] = argv[(i += 1)];
    else throw new Error(`unknown argument ${a}\n${USAGE}`);
  }
  if (o.save && o.apply) throw new Error(`--save makes a map and --apply sets one: one at a time\n${USAGE}`);
  return o;
}

/**
 * @param {string[]} argv
 * @param {{ pages?: (path: string) => { pages: any[] }, gh?: (args: string[]) => string, sleep?: (ms: number) => void, hints?: () => any, repo?: string }} [io]
 */
export function main(argv, io = {}) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`sides: ${e instanceof Error ? e.message : e}\n`);
    return 2;
  }
  if (o.apply) {
    let map;
    try {
      map = JSON.parse(fs.readFileSync(o.apply, 'utf8'));
      if (!map?.repo || !Array.isArray(map.writes)) throw new Error('not a map this tool saved (no repo, no writes)');
    } catch (e) {
      process.stderr.write(`sides: ${o.apply}: ${e instanceof Error ? e.message.split('\n')[0] : e}\n`);
      return 2;
    }
    const r = applyMap(map, { ...(io.gh ? { gh: io.gh } : {}), ...(io.sleep ? { sleep: io.sleep } : {}) });
    process.stdout.write(`sides: ${r.done.length} of ${map.writes.length} set and read back${r.skipped.length ? `; ${r.skipped.length} skipped (changed since the map): ${r.skipped.map((s) => `#${s.number}`).join(', ')}` : ''}${r.failed.length ? `; ${r.failed.length} failed: ${r.failed.map((f) => `#${f.number} (${f.why})`).join(', ')}` : ''}\n`);
    return r.failed.length ? 1 : 0;
  }
  let issues;
  let repo;
  try {
    repo = io.repo ?? config().repo;
    issues = readIssues(repo, io.pages);
    if (!issues.length) throw new Error(`${repo} listed no issues: a wrong repository, or a read that came back empty`);
  } catch (e) {
    process.stderr.write(`sides: ${e instanceof Error ? String(e.message).split('\n')[0] : e}\n`);
    return 2;
  }
  const at = new Date().toISOString();
  const m = sidesMap({ repo, issues, trainPrefixes: titlePrefixes(trainTemplates()), pathHints: (io.hints ?? (() => pathHintsAt()))() });
  process.stdout.write(`${mapText(m, { repo, at })}\n`);
  if (o.save) {
    fs.writeFileSync(o.save, `${JSON.stringify({ repo, at, writes: m.writes, questions: m.questions }, null, 2)}\n`);
    process.stderr.write(`== the map is in ${o.save}: \`--apply ${o.save}\` sets it\n`);
  }
  return 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
