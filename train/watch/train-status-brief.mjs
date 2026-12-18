#!/usr/bin/env node
// node rational-trains/train/watch/train-status-brief.mjs <train number> [--cols <n>] [--snapshot <file>]
// Read only: a train's live status as tagged lines (STALE, READ, NOW, FAILING, HEADER, CAR, CLOSED, CODEX, RAILGUN, BAR, DUE) for train-watch,
// from snapshot.json's status (#835), with its heartbeat laid over it. It invents no numbers.
// No GitHub read: the closed sub-issues, the diffs and the close-out reviews are the station's, in the snapshot (#1280).

import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { beatAge, beatCars, beatFresh, beatLoad } from '../beat-file.mjs';
import { barLines, fillLine } from './train-bar.mjs';
import { carFigure, carMoments, trainLine as railgunTrainLine } from './train-railgun.mjs';
import { readJson, stateDir } from '../../lib/files.mjs';
import { CLOSEOUT_REVIEWERS } from '../../lib/settings.mjs';
import { CAR_DEFAULT, CAR_DEFAULT_ERROR, LETTER, NAMES as REVIEWER_NAME, RIDE_ORDER } from '../../lib/reviewers.mjs';
import { failingLine, failingReviewers, FAILING_MARK, reviewerCell as rideCell } from '../../quality/ride.mjs';
import { nowState } from '../../quality/summary.mjs';
import { codexOf } from '../status/closeout-reviews.mjs';
import { barCarsOf, barStages, carWord, goOf, markRunning, noCarLeft, pastOf, progressFrom, reviewsFor, rideCars, stepsOf } from '../status/progress.mjs';

const DASH = '–';
const SINCE = /^<!--\s*now-since\s+(\S+)\s*-->$/;

export function nowOf(body) {
  const lines = String(body ?? '').split('\n');
  const at = lines.findIndex((l) => l.startsWith('**Now:**'));
  const line = at >= 0 ? lines[at] : lines.find((l) => l.startsWith('### Train status'));
  if (!String(body ?? '').trim()) return { now: 'Now: no car has reported yet.', since: null };
  if (!line) return { now: '(unreadable)', since: null };
  const since = at >= 0 ? (lines[at + 1] ?? '').trim().match(SINCE)?.[1] ?? null : null;
  return { now: line.replace(/\*\*|^#+\s*/g, ''), since: since && Number.isFinite(Date.parse(since)) ? since : null };
}

export function carsOf(body) {
  const lines = String(body ?? '').split('\n');
  const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
  const headerIdx = lines.findIndex((l) => /^\|\s*#\s*\|\s*car\s*\|/.test(l));
  if (headerIdx < 0) return [];
  const columns = cells(lines[headerIdx]);
  const reviewers = columns.map((c, i) => [c, i]).filter(([c]) => /k\/r\/f$/.test(c)).map(([c, i]) => [c.replace(/\s*k\/r\/f$/, ''), i]);
  const at = (name) => columns.indexOf(name);
  const cars = [];
  for (let i = headerIdx + 2; i < lines.length && lines[i].startsWith('|'); i++) {
    const row = cells(lines[i]);
    const issue = Number(row[at('car')]?.match(/\[#(\d+)\]/)?.[1]);
    if (!issue) continue;
    const krf = Object.fromEntries(reviewers.map(([name, idx]) => [name, String(row[idx] ?? DASH).replace(/\s*\/\s*/g, '/')]));
    // `running?` keeps its question mark: it is the state that says the beat is old.
    cars.push({ issue, pr: Number(row[at('PR')]?.match(/\[#(\d+)\]/)?.[1]) || null, state: String(row[at('state')] ?? '').replace(/[^A-Za-z ?]/g, '').trim() || 'todo', krf, rounds: row[at('rounds')] || DASH });
  }
  return cars;
}

/** The column named exactly so wins; else the first that starts with the name and a space. */
export function reviewerCell(krf, name) {
  if (Object.hasOwn(krf ?? {}, name)) return krf[name];
  const key = Object.keys(krf ?? {}).find((k) => k.startsWith(`${name} `));
  return key === undefined ? undefined : krf[key];
}

export { codexOf };
export { goOf, noCarLeft, reviewsFor, rideCarOf, rideOrder, stepsOf } from '../status/progress.mjs';

function nowWithBeat(now, beat, at = new Date()) {
  const held = beatCars(beat);
  // Only the text before `Next:` counts: a car named `Next: … not started` is not running.
  const said = new Set([...String(now).split('Next:')[0].matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
  if (!held.size || [...held.keys()].every((c) => said.has(c))) return now;
  const age = beatAge(beat, at);
  const ageText = age == null ? null : age < 1 ? 'just now' : `${age}m ago`;
  const named = [...held.values()].map((p) => `#${p.car}${p.lane ? ` (lane ${p.lane})` : ''}${p.status === 'Ready for Deployment' ? ' ready' : ''}`).join(', ');
  const parts = [`Now: in development: ${named}`, beatLoad(beat), ageText && `heartbeat ${ageText}`, !beatFresh(beat, at) && `STALE: no beat for ${age == null ? 'an unknown time' : `${age}m`}`];
  return `${parts.filter(Boolean).join(' · ')} — ${now.replace(/^Now:\s*/, 'reported: ')}`;
}

const NO_PROGRESS = 'progress: not read (this snapshot carries none: its next write counts it)';
const AT_CLOSE_OUT = `${DASH} (it reads the train once, at the close-out)`;

export function trainReviewPart(r, step = null, { read = true } = {}) {
  if (!r) {
    // The close-out's comments not read is not "no review posted".
    if (!read) return 'unread (the close-out issue\'s comments could not be read)';
    if (step === 'done') return "not run (the close-out's step 1 is ticked and no review was posted)";
    if (step === 'skipped') return 'not run (the close-out says step 1 is not needed)';
    return AT_CLOSE_OUT;
  }
  const unread = r.unread ?? [];
  if (r.briefs && unread.length === r.briefs && Number(r.kept) === 0) return 'failed, no usage returned';
  const said = `kept ${r.kept}, of them critical ${r.critical}${r.cost ? ` · $${r.cost}` : ''}`;
  return unread.length ? `${said} · incomplete: ${r.briefs - unread.length} of ${r.briefs} briefs read; unread: ${unread.map((n) => `#${n}`).join(', ')}` : said;
}

/** Each reviewer `on` names, in its order, then any other whose review was posted. @param {Record<string, any>} reviews */
export function trainReviewsLine(reviews = {}, { step = null, read = true, on = CLOSEOUT_REVIEWERS } = {}) {
  const shown = [...on, ...CLOSEOUT_REVIEWERS.filter((name) => !on.includes(name) && reviews[name])];
  const closeOut = shown.map((name) => reviews[name]?.closeOut).find(Boolean);
  const parts = shown.map((name) => `${REVIEWER_NAME[name]} over the whole train: ${trainReviewPart(reviews[name] ?? null, step, { read })}`);
  return `${parts.join(' · ')}${closeOut ? ` · triage on #${closeOut}` : ''}`;
}

export function snapshotHead(snap, N) {
  const t = (Array.isArray(snap?.trains) ? snap.trains : []).find((x) => Number(x?.train) === N);
  return t ? { state: String(t.state ?? '') || null, version: t.version ?? null, ...(t.go != null ? { go: String(t.go) } : {}) } : null;
}

export function snapshotReviewers(snap) {
  const list = snap?.closeout_reviewers;
  return Array.isArray(list) ? list.filter((r) => r?.on).map((r) => String(r.name)) : CLOSEOUT_REVIEWERS;
}

const figure = (cell) => /\d|✗/.test(cell ?? '');

/** #736: the status comment's line naming the reviewers that keep failing, without its mark; empty when there is none. */
export const failingOf = (body) => String(body ?? '').split('\n').find((l) => l.startsWith(FAILING_MARK))?.slice(FAILING_MARK.length).trim() ?? '';

/**
 * The setting's reviewers in its order, then any other the comment has a figure for; an unreadable setting (null): the comment's own columns.
 * @param {{ krf: Record<string, string> }[]} cars @param {readonly string[] | null} keys
 * @returns {{ label: string, column: string }[]} column: the comment's name for it
 */
function carColumns(cars, keys) {
  const inComment = [...new Set(cars.flatMap((c) => Object.keys(c.krf)))];
  const named = keys ? keys.map((k) => REVIEWER_NAME[k]) : [];
  const all = keys ? [...named, ...inComment.filter((name) => !named.includes(name) && cars.some((c) => figure(c.krf[name])))] : inComment;
  const first = (name) => name.split(' ')[0];
  return all.map((name) => ({ label: all.filter((n) => first(n) === first(name)).length > 1 ? name : first(name), column: name }));
}

// The train-level DeepSeek reads with tools: the agentic letter, as its findings' ids are: rt#421
const CLOSEOUT_LETTER = { codex: LETTER.codex, deepseek: LETTER.deepseek_agentic, claude: LETTER.claude };

/** Each posted close-out review's kept findings on this PR, `C1 L0`; `–` before any. @param {Record<string, any>} reviews */
export function closeOutCell(reviews, pr) {
  const parts = CLOSEOUT_REVIEWERS.filter((name) => pr && reviews[name]?.byPr?.has(pr)).map((name) => `${CLOSEOUT_LETTER[name]}${reviews[name].byPr.get(pr)}`);
  return parts.join(' ') || DASH;
}

/**
 * `table`, `said` and `failing` are the snapshot's (statusLines); without them the status comment's `status` is parsed.
 * #1323: `progress` is the snapshot's, null when it carries none; left out, the bar is counted from these rows.
 * @param {any} o
 */
export function briefLines({ status = '', table = null, said = null, failing = null, updatedAt = null, statusAt = null, subs = [], codex = null, deepseek = null, claude = null, readAt = new Date().toISOString(), beat = null, head = null, closeOutSteps = null, mainVersion = null, cols = 80, diffs = new Map(), moments = null, reviewsRead = true, closeoutReviewers = CLOSEOUT_REVIEWERS, carReviewers = CAR_DEFAULT_ERROR ? null : CAR_DEFAULT, progress = undefined }) {
  const read = said ?? nowOf(status);
  const titleOf = new Map(subs.map((s) => [Number(s.number), s.title]));
  const cars = table ?? carsOf(status);
  const columns = carColumns(cars, carReviewers);
  for (const s of subs) if (!cars.some((c) => c.issue === Number(s.number))) cars.push({ issue: Number(s.number), pr: null, state: s.state === 'CLOSED' ? 'closed' : 'todo', krf: {}, rounds: DASH });
  const closedIssue = new Set(subs.filter((s) => s.state === 'CLOSED').map((s) => Number(s.number)));
  const developing = markRunning(cars, { beat, closed: closedIssue, readAt });
  const live = beat ? { ...beat, inProgress: (beat.inProgress ?? []).filter((p) => developing.some((c) => c.issue === Number(p?.car))) } : null;
  const now = nowWithBeat(read.now, live, new Date(readAt));
  // It began when a beat first saw one of its cars; with no such time, none: the comment's would say something untrue.
  const firstSeen = (live?.inProgress ?? []).map((p) => p?.since).filter((t) => Number.isFinite(Date.parse(t ?? ''))).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  const since = now === read.now ? read.since : firstSeen;
  const W = { state: 8, cell: 8, rounds: 6 };
  const issueWidth = Math.max(4, ...cars.map((c) => String(c.issue).length + 1));
  // Each reviewer's column as wide as its widest cell, 8 at least.
  const cellOf = (c, col) => String(c.krf[col.column] ?? DASH);
  const cellWidth = columns.map((col) => Math.max(W.cell, col.label.length, ...cars.map((c) => cellOf(c, col).length)));
  const reviews = { codex, deepseek, claude };
  const closeOut = new Map(cars.map((c) => [c.issue, closeOutCell(reviews, c.pr)]));
  const closeOutWidth = Math.max('close-out'.length, ...[...closeOut.values()].map((v) => v.length));
  const rg = new Map(cars.map((c) => {
    const diff = c.pr ? diffs.get(c.pr) ?? null : null;
    // Moments read without this car (a stale cache after a failed read) are `unread`, never `no GO`.
    const covered = moments && (!Array.isArray(moments.issues) || moments.issues.includes(c.issue));
    const m = covered ? carMoments(moments.rows, c.issue, diff?.createdAt ?? null) : null;
    return [c.issue, { diff, moments: m, cell: carFigure({ diff, moments: m, now: readAt }).cell }];
  }));
  const rgWidth = Math.max('railgun'.length, ...[...rg.values()].map((v) => v.cell.length));
  const fields = [
    { label: 'state', w: W.state, of: (c) => c.state },
    ...columns.map((col, i) => ({ label: col.label, w: cellWidth[i], of: (c) => cellOf(c, col) })),
    { label: 'close-out', w: closeOutWidth, of: (c) => closeOut.get(c.issue) },
    { label: 'rounds', w: W.rounds, of: (c) => String(c.rounds) },
    { label: 'railgun', w: rgWidth, of: (c) => rg.get(c.issue).cell },
  ].map((f) => ({ ...f, tight: Math.max(f.label.length, ...cars.map((c) => f.of(c).length)) }));
  const titles = cars.map((c) => String(titleOf.get(c.issue) ?? '').replace(/\t/g, ' '));
  // #774: a narrow pane sheds railgun, rounds and close-out, then closes up the padding, so a title's start still fits.
  const want = Math.min(30, Math.max(0, ...titles.map((t) => t.length)));
  const layouts = [0, 1, 2, 3].map((n) => ({ sep: ' │ ', shown: fields.slice(0, fields.length - n) }));
  layouts.push({ sep: '│', shown: layouts.at(-1).shown.map((f) => ({ ...f, w: f.tight })) });
  const prefix = (l) => issueWidth + l.sep.length + l.shown.reduce((n, f) => n + f.w + l.sep.length, 0);
  const { sep, shown } = layouts.find((l) => prefix(l) + want <= cols) ?? layouts.at(-1);
  const row = (cells, title) => [...cells.map((v, i) => v.padEnd(shown[i].w)), title].join(sep);
  const out = [`READ\t${statusAt ?? readAt}`, `UPDATED\t${updatedAt ?? ''}`, `NOW\t${now}`, `SINCE\t${since ?? ''}`, `FAILING\t${failing ?? failingOf(status)}`, `HEADER\t${'car'.padEnd(issueWidth)}${sep}${row(shown.map((f) => f.label), 'title')}`];
  cars.forEach((c, i) => out.push(`CAR\t${c.state}\t${`#${c.issue}`.padEnd(issueWidth)}\t${sep}${row(shown.map((f) => f.of(c)), titles[i])}`));
  // A closed sub-issue, apart from the table's cached state (#730): the view folds it whatever that state still says.
  out.push(`CLOSED\t${[...closedIssue].sort((a, b) => a - b).join(' ')}`);
  out.push(`CODEX\t${trainReviewsLine(reviews, { step: closeOutSteps ? closeOutSteps['1'] : null, read: reviewsRead, on: closeoutReviewers })}`);
  out.push(`RAILGUN\t${railgunTrainLine(cars.map((c) => ({ issue: c.issue, closed: pastOf(c, closedIssue), merged: /^(merged|live)/i.test(c.state), ...rg.get(c.issue) })), { now: readAt, momentsRead: Boolean(moments) })}`);
  const road = progress === undefined ? progressFrom({ cars: barCarsOf(cars, closedIssue), head, go: goOf(head), steps: closeOutSteps, mainVersion, reviewsPosted: Boolean(codex || deepseek || claude) }) : progress;
  const list = road ? barStages(road) : null;
  out.push(...(list ? [...barLines(list, cols), fillLine(list, cols)] : [NO_PROGRESS]).map((line) => `BAR\t${line}`));
  return out;
}

/** A running train's snapshot is written again by the view this often; road events write every other train's (#835). */
export const SNAPSHOT_EVERY_MS = 2 * 60_000;

/** Whether the view writes the snapshot now (snapshot.mjs --now's writer): none yet, no status, or a running train's older than SNAPSHOT_EVERY_MS. @param {any} snap @param {number} N @param {string} now */
export function snapshotDue(snap, N, now) {
  if (!Array.isArray(snap?.status?.trains)) return true;
  const running = snap.status.trains.some((/** @type {any} */ t) => Number(t?.train) === N && t.state === 'running');
  const at = Date.parse(snap.status.generated_at ?? '');
  return running && !(Date.parse(now) - at < SNAPSHOT_EVERY_MS);
}

/** When snapshotDue next says yes, in epoch seconds, so a view no one looks at wakes for it (#2522); null while it never will. @param {any} snap @param {number} N @returns {number | null} */
function nextWrite(snap, N) {
  if (!Array.isArray(snap?.status?.trains)) return 0;
  if (!snap.status.trains.some((/** @type {any} */ t) => Number(t?.train) === N && t.state === 'running')) return null;
  const at = Date.parse(snap.status.generated_at ?? '');
  return Number.isNaN(at) ? 0 : Math.ceil((at + SNAPSHOT_EVERY_MS) / 1000);
}

/** Why a train has no status to draw; null when it has. @param {any} snap @param {number} N @param {string} file */
export function missingStatus(snap, N, file) {
  if (!snap || typeof snap !== 'object') return `no snapshot at ${file}: the dispatcher's tick and the conductor's heartbeat write it, snapshot.mjs --now at once`;
  if (!Array.isArray(snap.status?.trains)) return 'the snapshot carries no status (schema 1): a tick of this version writes it';
  if (!snap.status.trains.some((/** @type {any} */ t) => Number(t?.train) === N)) return `train #${N} is not in the snapshot's status, which holds the open trains, the last finished, every arrived one and a closed one still owing its tail`;
  return null;
}

/**
 * The status comment's own reading of a snapshot train: its car rows, Now: line and failing reviewers, by the comment's own functions.
 * @param {any} train a train of snapshot.status @param {{ now: string, closed?: Set<number>, configured?: readonly string[] }} o
 */
export function statusLines(train, { now, closed = new Set(), configured = CAR_DEFAULT_ERROR ? [] : CAR_DEFAULT }) {
  const { beat, rides } = rideCars(train, { now, closed });
  const keys = [...RIDE_ORDER, ...new Set(rides.flatMap((c) => Object.keys(c.reviews)).filter((k) => !RIDE_ORDER.includes(k)))];
  const shown = keys.filter((k) => configured.includes(k) || rides.some((c) => Number(c.reviews[k]?.rounds) > 0 || rideCell(c, k).startsWith('✗')));
  const table = rides.map((c) => ({
    issue: c.issue,
    pr: c.pr,
    state: carWord(c),
    krf: Object.fromEntries(shown.map((k) => [REVIEWER_NAME[k] ?? k, rideCell(c, k).replace(/\s*\/\s*/g, '/')])),
    rounds: String(Math.max(0, ...RIDE_ORDER.map((k) => Number(c.reviews[k]?.rounds) || 0)) || DASH),
  }));
  const { text, since } = nowState(rides, { now, beat });
  const account = train.heartbeat?.account ? ` Claude account: \`${train.heartbeat.account}\` (#1778).` : '';
  const said = { now: `${text}${account}`.replace(/\*\*/g, ''), since };
  return { table, said, failing: (failingLine(failingReviewers(rides, keys)) ?? '').slice(FAILING_MARK.length).trim(), subs: rides.map((c) => ({ number: c.issue, title: c.title, state: c.closed ? 'CLOSED' : 'OPEN' })), beat };
}

/** The GO and ready of each car, in the rows train-railgun.mjs carMoments reads; null where the journal was never read. @param {any} status @param {any} train */
function momentsOf(status, train) {
  if (!status?.sources?.journal?.read_at) return null;
  return { rows: (train.cars ?? []).flatMap((/** @type {any} */ c) => (c.moments ?? []).map((/** @type {any} */ m) => ({ stage: m.stage, detail: `#${c.car}`, ts: m.at }))) };
}

const LOCK_STALE_MS = 2 * 60_000;

/** One window writes the snapshot for all; a lock older than two minutes is a crashed writer's. @returns {(() => void) | null} null: another window is writing */
export function takeLock(file, now = Date.now()) {
  if (!file) return () => {};
  const lock = `${file}.lock`;
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      return () => fs.rmSync(lock, { force: true });
    } catch (error) {
      if (error?.code !== 'EEXIST') return null;
      try {
        if (now - fs.statSync(lock).mtimeMs < LOCK_STALE_MS) return null;
        fs.rmSync(lock, { force: true });
      } catch {
        // gone meanwhile: the next try takes it
      }
    }
  }
  return null;
}

/** The lines `tw` draws of train N from a snapshot that has it; the bar is the snapshot's `progress` (#1323). @param {any} snap @param {number} N @param {{ readAt: string, cols: number }} o */
export function snapshotBrief(snap, N, { readAt, cols }) {
  const status = snap.status;
  const train = status.trains.find((/** @type {any} */ t) => Number(t.train) === N);
  const closed = new Set(train.ride?.closed_sub_issues ?? []);
  const carsDone = noCarLeft(train.cars, closed);
  const { posted, read: reviewsRead } = reviewsFor(train.closeout, train.ride?.closeout_reviews, carsDone);
  const journal = status.sources?.journal;
  const stale = journal && !journal.ok && snap.journal?.ok !== false ? [`STALE\tthe journal's rows are from ${journal.read_at ?? 'no reading'}: ${journal.error ?? 'not read'}`] : [];
  const { table, said, failing, subs, beat } = statusLines(train, { now: readAt, closed });
  const diffs = new Map(train.cars.filter((/** @type {any} */ c) => c.diff).map((/** @type {any} */ c) => [Number(c.diff.pr), c.diff]));
  const head = { state: train.state, version: train.version, ...(train.go != null ? { go: String(train.go) } : {}) };
  return [...stale, ...briefLines({ table, said, failing, updatedAt: status.generated_at, statusAt: journal?.read_at ?? null, subs, ...posted, readAt, beat, head, closeOutSteps: stepsOf(train.closeout, carsDone), cols, diffs, moments: momentsOf(status, train), reviewsRead, closeoutReviewers: snapshotReviewers(snap), progress: train.progress ?? null })];
}

if (isMain(import.meta.url)) {
  const N = Number(process.argv[2]);
  const colsAt = process.argv.indexOf('--cols');
  const cols = colsAt > 0 ? Number(process.argv[colsAt + 1]) : 80;
  if (!Number.isInteger(N) || N <= 0 || !Number.isInteger(cols) || cols <= 0) {
    console.error('usage: train-status-brief.mjs <train number> [--cols <n>] [--snapshot <file>]');
    process.exit(64);
  }
  const readAt = new Date().toISOString();
  const snapAt = process.argv.indexOf('--snapshot');
  const snapshotFile = (snapAt > 0 && process.argv[snapAt + 1]) || path.join(process.env.TRAIN_WATCH_STATE_DIR || stateDir(), 'snapshot.json');
  let snap = readJson(snapshotFile, null);
  // One window writes it for all; a refused or failed write leaves the last one.
  const unlock = snapshotDue(snap, N, readAt) ? takeLock(snapshotFile) : null;
  if (unlock) {
    try {
      if (snapshotDue(readJson(snapshotFile, null), N, readAt)) {
        const { writeSnapshot } = await import('../snapshot.mjs');
        await writeSnapshot({ by: 'reader', train: N, dir: path.dirname(snapshotFile), warn: () => {} });
      }
    } finally {
      unlock();
    }
    snap = readJson(snapshotFile, null);
  }
  const due = nextWrite(snap, N);
  if (due !== null) console.log(`DUE\t${due}`);
  const missing = missingStatus(snap, N, snapshotFile);
  if (missing) {
    for (const line of [`READ\t${snap?.status?.sources?.journal?.read_at ?? ''}`, `UPDATED\t${snap?.status?.generated_at ?? ''}`, `NOW\tNow: unknown: ${missing}.`]) console.log(line);
    process.exit(0);
  }
  for (const line of snapshotBrief(snap, N, { readAt, cols })) console.log(line);
}
