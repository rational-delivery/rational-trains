#!/usr/bin/env node
// @ts-check
// node rational-trains/train/close-out-close.mjs (--train N | --all) [--dry-run]
// A close-out closes once its train has arrived, every numbered box is ticked or "not needed" and no journal step is open: #524
// and its arrived train closes with it: #1490
import { parseArgs } from 'node:util';

import { valueOf } from '../lib/code-host/hosts.mjs';
import { gcloudToken } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { moveStatus } from '../quality/statuses.mjs';
import { isMain } from '../lib/main.mjs';
import { hostRunner } from './gh-bounded.mjs';
import { setState } from './signal.mjs';
import { boxesFrom, closeOutHolds } from './holds.mjs';
import { bodyNow, changedMeanwhile, closeOutSteps, ingestSteps, readCloseOuts, readJournal, trackerOf, writeCloseOut } from './render.mjs';

/** @typedef {import('./render.mjs').Step} Step */
/** @typedef {import('./render.mjs').TrainRow} TrainRow */
/** @typedef {import('./render.mjs').Asked} Asked */
/** `gh` is the board's and the status's, which move beside the tracker. @typedef {{ gh: import('../lib/code-host/hosts.mjs').Runner, tracker: import('../lib/code-host/port.mjs').IssueTracker }} Over */
/** @typedef {(issue: number, status: string, opts?: any) => Promise<{ ok: boolean, moved?: boolean, error?: string }>} Move */
/** @typedef {(tables: Record<string, Record<string, any>[]>, opts?: any) => Promise<{ ok: boolean, error?: string }>} Record_ */
/** @typedef {(train: number, state: string, opts?: any) => { journal?: Promise<any> }} SetState */
/** @typedef {{ setStateImpl?: SetState, write?: (tables: Record<string, Record<string, any>[]>) => Promise<any> }} Finish */

export const CLOSED_BY = 'Every step of this close-out is done: closed by close-out-close.mjs.';

const why = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0].slice(0, 200);

/** What keeps a close-out open; none: it may close. @param {{ row: TrainRow | null, body: string, steps: Step[] }} o @returns {string[]} */
export const holdsOf = ({ row, body, steps }) => closeOutHolds({ state: row?.state ?? null, boxes: boxesFrom(closeOutSteps(body)), steps: steps ?? [] });

/** On a closed close-out whose train's move failed: the next run retries it, even once the journal says closed. @param {number} train */
export const pendingMark = (train) => `<!-- close-out-close: train #${Number(train)} not closed yet, the next run retries it -->`;

/** The move's error, or null once the State line, the journal and the board all say closed. Never throws. @param {number} train @param {Over & Finish} o */
async function moveTrain(train, { gh, tracker, setStateImpl = setState, write = record }) {
  try {
    const j = await setStateImpl(train, 'closed', { gh, tracker, write }).journal;
    return j?.ok === false ? `the journal did not record it (${j.error ?? 'no reason'})` : null;
  } catch (error) {
    const j = await /** @type {any} */ (error)?.journal;
    return `${why(error)}${j && j.ok !== false ? '' : '; the journal did not record it'}`;
  }
}

/** The close-out keeps the mark while its train is not closed. @param {{ number: number, body: string, mark: string, failed: boolean, tracker: Over['tracker'] }} o */
function markPending({ number, body, mark, failed, tracker }) {
  const want = failed ? (body.includes(mark) ? body : `${body}\n${mark}`) : body.replace(`\n${mark}`, '').replace(mark, '');
  try {
    return want === body || writeCloseOut({ number, read: body, body: want, tracker }).edited;
  } catch {
    return false;
  }
}

/**
 * Moves the train of a closed close-out to closed; a failure is marked on the close-out. Never throws.
 * @param {{ train: number, from: string, number: number, body: string } & Over & Finish} o @returns {Promise<{ ok: boolean, text: string }>}
 */
async function finishTrain({ train, from, number, body, gh, tracker, ...finish }) {
  const failed = await moveTrain(train, { gh, tracker, ...finish });
  const kept = markPending({ number, body, mark: pendingMark(train), failed: failed != null, tracker });
  if (failed == null) return { ok: true, text: `train #${train}: ${from} -> closed` };
  const next = kept ? 'the next run retries it' : `close-out #${number} could not keep the mark: signal.mjs --set-state ${train} closed`;
  return { ok: false, text: `!! train #${train} not closed: ${failed}; ${next}` };
}

/**
 * `body` is the close-out as last read or written: one that changed since is left to the next run. Never throws.
 * @param {{ number: number, row: TrainRow | null, body: string, steps: Step[], dryRun?: boolean, moveImpl?: Move } & Asked & Finish} o
 */
export async function closeIfDone({ number, row, body, steps, dryRun = false, gh = hostRunner, repo, tracker = trackerOf({ gh, repo }), moveImpl = moveStatus, ...finish }) {
  const holds = holdsOf({ row, body, steps });
  if (holds.length) return { closed: false, lines: [`#${number}: ${holds.join(', ')}`] };
  if (dryRun) return { closed: false, lines: [`#${number}: closable`] };
  try {
    if (bodyNow({ number, tracker }) !== body) return { closed: false, lines: [`!! close-out #${number} changed while it was read (a tick from the phone?): not closed, the next run decides`] };
    valueOf(tracker.closeIssue(number, 'completed', CLOSED_BY));
  } catch (error) {
    return { closed: false, lines: [`!! #${number}: not closed (${why(error)})`] };
  }
  const moved = await moveImpl(number, 'Done', { gh, source: 'close-out-close' });
  const line = `== #${number}: closed${moved.ok ? '' : `; its Status is ${moved.moved ? 'Done on the board, but' : 'not Done:'} ${moved.error}`}`;
  if (row?.state !== 'arrived') return { closed: true, lines: [line] };
  const done = await finishTrain({ train: row.train, from: row.state, number, body, gh, tracker, ...finish });
  return { closed: true, lines: done.ok ? [`${line}; ${done.text}`] : [line, done.text] };
}

/** A closed close-out whose train is still arrived, or marked as not closed yet. @param {{ open: boolean, body: string }} c @param {TrainRow | null} row */
const unfinished = (c, row) => !c.open && (row?.state === 'arrived' || (row?.state === 'closed' && c.body.includes(pendingMark(row.train))));

/** Step 7 ingested and written back (in memory under `dryRun`); null: the body changed meanwhile. @param {{ t: number, c: { number: number, body: string }, steps: Step[], dryRun: boolean, tracker: Over['tracker'], recordImpl: Record_, auth: string, now: string }} o */
async function ingested({ t, c, steps, dryRun, tracker, recordImpl, auth, now }) {
  const ing = ingestSteps({ train: t, closeOut: c.number, body: c.body, steps, now, source: 'close-out-close' });
  if (dryRun) return ing;
  if (ing.rows.manual_steps.length + ing.rows.train_events.length) {
    const wrote = await recordImpl(ing.rows, { token: auth });
    if (!wrote.ok) throw new Error(`its step 7 was not ingested (${wrote.error}); left as it is`);
  }
  return ing.body === c.body || writeCloseOut({ number: c.number, read: c.body, body: ing.body, tracker }).edited ? ing : null;
}

/** A close-out already closed, its train not yet. @param {{ t: number, c: { number: number }, row: TrainRow, ing: { body: string, steps: Step[] }, dryRun: boolean } & Over & Finish} o */
async function closeLate({ t, c, row, ing, dryRun, gh, tracker, ...finish }) {
  const holds = holdsOf({ row, body: ing.body, steps: ing.steps });
  if (holds.length) return `#${t}: not closed, its closed close-out #${c.number} holds it: ${holds.join(', ')}`;
  if (dryRun) return `#${t}: closable`;
  const done = await finishTrain({ train: t, from: row.state, number: c.number, body: ing.body, gh, tracker, ...finish });
  return done.ok ? `== #${c.number} (closed before): ${done.text}` : done.text;
}

/**
 * Ingests step 7 as `manual-step.mjs --sync` does (in memory under `dryRun`), then decides, for each open close-out
 * and each closed one whose train is not closed yet. Never throws.
 * @param {{ train?: number | null, dryRun?: boolean, token?: string | null, tokenImpl?: () => string, queryImpl?: any, recordImpl?: Record_, moveImpl?: Move, setStateImpl?: SetState, now?: string } & Asked} o
 */
export async function closeOutClose({ train = null, dryRun = false, gh = hostRunner, repo, tracker = trackerOf({ gh, repo }), token = null, tokenImpl = gcloudToken, queryImpl, recordImpl = record, moveImpl = moveStatus, setStateImpl = setState, now = new Date().toISOString() }) {
  /** @type {string[]} */
  const lines = [];
  const none = train == null ? '== no open close-out' : `== #${train} has no open close-out`;
  try {
    const all = [...readCloseOuts({ train, tracker })];
    if (!all.length) return { ok: true, lines: [none] };
    const auth = token ?? tokenImpl();
    const journal = await readJournal(all.map(([t]) => t), { token: auth, from: 'write', ...(queryImpl ? { queryImpl } : {}) });
    const work = all.filter(([t, c]) => c.open || unfinished(c, journal.trains.get(t) ?? null));
    if (!work.length) return { ok: true, lines: [none] };
    const finish = { setStateImpl, write: (/** @type {any} */ tables) => recordImpl(tables, { token: auth }) };
    let ok = true;
    for (const [t, c] of work) {
      try {
        const row = journal.trains.get(t) ?? null;
        const ing = await ingested({ t, c, steps: journal.steps.get(t) ?? [], dryRun, tracker, recordImpl, auth, now });
        if (!ing) lines.push(`!! ${changedMeanwhile(c.number)}`);
        else if (c.open) lines.push(...(await closeIfDone({ number: c.number, row, body: ing.body, steps: ing.steps, dryRun, gh, tracker, moveImpl, ...finish })).lines);
        else lines.push(await closeLate({ t, c, row: /** @type {TrainRow} */ (row), ing, dryRun, gh, tracker, ...finish }));
      } catch (error) {
        ok = false;
        lines.push(`!! #${c.number}: ${why(error)}`);
      }
    }
    return { ok, lines };
  } catch (error) {
    lines.push(`== close-outs: ${why(error)}`);
    return { ok: false, lines };
  }
}

const USAGE = 'usage: close-out-close.mjs (--train N | --all) [--dry-run]\n';

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, all: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false } } });
  const train = a.train == null ? null : Number(a.train);
  if (a.all === (train != null) || (train != null && (!Number.isInteger(train) || train <= 0))) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const r = await closeOutClose({ train, dryRun: a['dry-run'] });
  for (const l of r.lines) console.log(l);
  process.exitCode = r.ok ? 0 : 1;
}
