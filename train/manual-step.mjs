#!/usr/bin/env node
// @ts-check
// node rational-trains/train/manual-step.mjs --train N --list | --sync | --add "<step>" [--blocks next-train] [--owner <whose>]
//   | --done <step> [--why <note>] | --drop <step> --why <text>; <step> is `1060:7.2`, `940:m1`, or `7.2`, `m1`.
//   --done <step> --key <trip key> --by <owner> --said "<their words>" [--at <ISO time>]: a tripwire hold cleared on the owner's word in chat (#2302).
// Steps are manual_steps rows, never a box read for its state; the close-out is rendered only after a write.
import { parseArgs } from 'node:util';

import { valueOf } from '../lib/code-host/hosts.mjs';
import { wordsHere } from '../lib/code-host/words.mjs';
import { gcloudToken, manualStepRow } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { AUTOPILOT_SAID } from './autopilot.mjs';
import { changedMeanwhile, ingestSteps, openSteps, placeOf, readCloseOuts, readJournal, trackerOf, writeCloseOut } from './render.mjs';
import { closeIfDone } from './close-out-close.mjs';
import { hostRunner } from './gh-bounded.mjs';
import { autopilotNow, ownersNow, ownersSaid } from './plan-digest.mjs';
import { kindNote, kindOf, outsideKinds } from './step-kind.mjs';
import { moveStatus } from '../quality/statuses.mjs';
import { isMain } from '../lib/main.mjs';

/** @typedef {import('./render.mjs').Step} Step */
/** @typedef {import('../lib/code-host/port.mjs').IssueTracker} IssueTracker */

/** Null when none, or more than one, matches. @param {Step[]} steps @param {string} ref */
export function findStep(steps, ref) {
  const r = String(ref ?? '').trim();
  if (!r) return null;
  const exact = steps.filter((s) => s.stepId === r);
  if (exact.length === 1) return exact[0];
  const tail = steps.filter((s) => s.stepId.endsWith(`:${r}`));
  return tail.length === 1 ? tail[0] : null;
}

/** @param {Step[]} steps @param {number} train */
export function nextAddedId(steps, train) {
  const prefix = `${Number(train)}:m`;
  const used = new Set(steps.map((s) => s.stepId).filter((id) => id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length))).map((id) => Number(id.slice(prefix.length))));
  let k = 1;
  while (used.has(k)) k++;
  return { id: `${Number(train)}:m${k}`, ordinal: k };
}

/** @param {{ train: number, id: string, title: string, blocks?: string | null, owner?: string | null, now: string }} o @returns {Step} */
const openStep = ({ train, id, title, blocks = null, owner = null, now }) => ({ stepId: id, train: Number(train), status: 'open', issue: Number(train), ordinal: Number(id.split(':m')[1]), title, why: null, blocks, owner, ts: now, recordedAt: now, source: 'manual-step', kind: kindOf(title, { blocks }) });

/** @typedef {{ id: string, title: string }} Known a step the caller added, which a read of the journal may not show yet */

/** @param {Step[]} steps @param {Known[]} known @param {{ train: number, now: string }} o */
const withKnown = (steps, known, o) => [...steps, ...known.filter(({ id }) => !steps.some((s) => s.stepId === id)).map((k) => openStep({ ...k, ...o }))];

/**
 * A new open step, or with `once` the open one of the same title (#2334): no row then.
 * @param {Step[]} steps @param {{ train: number, title: string | null, blocks: string | null, owner: string | null, now: string, once: boolean }} o
 */
function added(steps, { train, title, blocks, owner, now, once }) {
  if (!title) throw new Error('--add needs the step in a few words');
  const same = once ? steps.find((s) => s.status === 'open' && s.title === title) : undefined;
  if (same) return { steps, rows: [], lines: [`== ${same.stepId} added before, open: ${title}`] };
  const s = openStep({ train, id: nextAddedId(steps, train).id, title, blocks, owner, now });
  const lines = [`== ${s.stepId} added, open: ${title}`];
  if (outsideKinds(s)) lines.push(`!! ${kindNote(s)}`);
  // The row's `blocks` holds nothing: the signal never reads the journal to decide.
  if (blocks === 'next train') lines.push(`!! the journal's \`blocks\` holds no train: the signal reads the train's sub-issues. To hold the next train, file this step as a sub-issue of #${Number(train)} with \`**Blocks:** next train\` on its own line (a migration file with no ledger row holds it by itself, #1037)`);
  return { steps: [...steps, s], rows: [manualStepRow({ train, step: s.stepId, status: 'open', issue: train, ordinal: s.ordinal, title, blocks, owner, ts: now, kind: s.kind, source: 'manual-step', recordedAt: now })], lines };
}

/** #1745: at most the 240 characters the line keeps. */
export const JOURNAL_UPDATE_REFUSED = "not added: a journal update is the activation's machine step (update-migrate.mjs --machine: the journal's tables and views, the test costs' repair, the review rounds' import and activation); a destructive one takes --blocks next-train";

/** @param {string} action @param {string | null} title @param {string | null} blocks */
function refuseJournalUpdate(action, title, blocks) {
  if (action === 'add' && kindOf(title, { blocks }) === 'journal_update') throw new Error(JOURNAL_UPDATE_REFUSED);
}

/** @typedef {{ key: string, owner: string, words: string, at: string }} ChatClear */

/**
 * #2302: the word that clears a tripwire hold in chat, for the step's own trip key alone and from an owner; throws on any other.
 * @param {Step} s @param {ChatClear} chat @param {string[] | null} owners
 */
function chatWhy(s, chat, owners) {
  const key = /^Tripwire ([0-9a-f]+):/.exec(String(s.title ?? ''))?.[1];
  if (!key) throw new Error(`${s.stepId} is no tripwire hold: a word in chat clears only those`);
  if (!chat.key) throw new Error(`--key: the trip key ${key} that ${s.stepId}'s title names, so the word clears that content alone`);
  if (key !== chat.key) throw new Error(`${s.stepId} holds trip key ${key}, not ${chat.key}: what tripped changed, and the owner's word is asked for it afresh`);
  if (s.status !== 'open') throw new Error(`${s.stepId} is ${s.status}: nothing to clear`);
  const { identity, notOwner } = wordsHere();
  const who = identity(chat.owner);
  if (!who) throw new Error(`--by: "${chat.owner}" is no login`);
  const refused = notOwner(who, owners);
  if (refused) throw new Error(`${refused} is not one of RT_OWNERS (${ownersSaid(owners)}): only an owner's word clears a tripwire`);
  const words = String(chat.words ?? '').replace(/\s+/g, ' ').trim();
  if (!words) throw new Error("--said: the owner's words, quoted, are the clearing");
  const when = new Date(chat.at);
  if (!Number.isFinite(when.getTime())) throw new Error(`--at: "${chat.at}" is no time`);
  return `cleared in chat by ${who} at ${when.toISOString()}: "${words}"`;
}

/**
 * A done or dropped step's reason: `why`, or the owner's word in chat on a tripwire's done step (#2302).
 * @param {{ s: Step, action: string, why: string | null, chat: ChatClear | null | undefined, owners: string[] | null | undefined }} o
 */
function clearingWhy({ s, action, why, chat, owners }) {
  if (!chat) return why;
  if (action !== 'done') throw new Error("the owner's word in chat clears a step with --done alone");
  return chatWhy(s, chat, owners === undefined ? ownersNow() : owners);
}

/** @param {Step[]} steps */
function stepTable(steps) {
  const cell = (/** @type {unknown} */ v) => String(v ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = ['| step | status | where | title | why | when |', '|---|---|---|---|---|---|'];
  for (const s of steps) lines.push(`| \`${s.stepId}\` | ${s.status} | ${cell(placeOf(s))} | ${cell(s.title)} | ${cell(s.why)} | ${cell((s.ts ?? s.recordedAt ?? '').slice(0, 16).replace('T', ' ') || null)} |`);
  return lines.join('\n');
}

/**
 * Never throws; `lines` is what it prints, `wrote` that the step's row is in the journal, whatever failed after it.
 * @param {{ train: number, action: 'list' | 'sync' | 'add' | 'done' | 'drop', step?: string | null, title?: string | null, why?: string | null, blocks?: string | null, owner?: string | null, chat?: ChatClear | null, owners?: string[] | null, once?: boolean, known?: Known[], gh?: import('../lib/code-host/hosts.mjs').Runner, tracker?: IssueTracker, token?: string | null, tokenImpl?: () => string, queryImpl?: any, recordImpl?: (tables: Record<string, Record<string, any>[]>, opts?: any) => Promise<{ ok: boolean, error?: string }>, moveImpl?: import('./close-out-close.mjs').Move, setStateImpl?: import('./close-out-close.mjs').SetState, now?: string, autopilot?: 'soft' | 'full' }} o
 */
export async function manualStep({ train, action, step = null, title = null, why = null, blocks = null, owner = null, chat, owners, once = false, known = [], gh = hostRunner, tracker = trackerOf({ gh }), token = null, tokenImpl = gcloudToken, queryImpl, recordImpl = record, moveImpl = moveStatus, setStateImpl, now = new Date().toISOString(), autopilot }) {
  /** @type {string[]} */
  const lines = [];
  let written = false;
  try {
    refuseJournalUpdate(action, title, blocks);
    const auth = token ?? tokenImpl();
    const journal = await readJournal([train], { token: auth, from: 'write', ...(queryImpl ? { queryImpl } : {}) });
    let steps = withKnown(journal.steps.get(Number(train)) ?? [], known, { train, now });
    /** @type {Record<string, any>[]} */
    const rows = [];
    if (action === 'add') {
      const add = added(steps, { train, title, blocks, owner, now, once });
      steps = add.steps;
      rows.push(...add.rows);
      lines.push(...add.lines);
      written = !add.rows.length;
    } else if (action === 'done' || action === 'drop') {
      const s = findStep(steps, String(step));
      if (!s) throw new Error(`#${train} has no step "${step}" (or more than one matches): --list shows them`);
      if (action === 'drop' && !why) throw new Error('--drop needs --why: a dropped step says why');
      why = clearingWhy({ s, action, why, chat, owners });
      const status = action === 'done' ? 'done' : 'dropped';
      rows.push(manualStepRow({ train, step: s.stepId, status, issue: s.issue, ordinal: s.ordinal, title: s.title, why, blocks: s.blocks, owner: s.owner, ts: now, kind: s.kind, source: 'manual-step', recordedAt: now }));
      steps = steps.map((x) => (x.stepId === s.stepId ? { ...x, status, why, ts: now, recordedAt: now } : x));
      lines.push(`== ${s.stepId} ${status}${why ? `: ${why}` : ''}`);
    }
    if (rows.length) {
      const wrote = await recordImpl({ manual_steps: rows }, { token: auth });
      if (!wrote.ok) throw new Error(`the step was not written (${wrote.error})`);
      written = true;
      lines.push(...said(tracker, { train, chat, why, step: rows[0].step_id }));
    }
    const closeOut = readCloseOuts({ train, tracker }).get(Number(train)) ?? null;
    if (closeOut) {
      const ing = ingestSteps({ train, closeOut: closeOut.number, body: closeOut.body, steps, now, source: 'manual-step' });
      if (action === 'list') {
        if (ing.added || ing.ticked) lines.push(`== close-out #${closeOut.number}: ${ing.added} box(es) not in the journal yet, ${ing.ticked} tick(s) not ingested: --sync takes them`);
        if (!ing.seven.found) lines.push(`== close-out #${closeOut.number} has no step 7 box`);
      } else {
        if (ing.rows.manual_steps.length || ing.rows.train_events.length) {
          const wrote = await recordImpl(ing.rows, { token: auth });
          if (!wrote.ok) throw new Error(`close-out #${closeOut.number}'s step 7 was not ingested (${wrote.error}); its body is left as it is`);
          lines.push(`== close-out #${closeOut.number}: ${ing.added} step(s) recorded from step 7, ${ing.ticked} tick(s) ingested`);
        }
        steps = ing.steps;
        let current = ing.body === closeOut.body;
        if (!current) {
          current = writeCloseOut({ number: closeOut.number, read: closeOut.body, body: ing.body, tracker }).edited;
          lines.push(current ? `== close-out #${closeOut.number}: step 7 rendered from the journal` : `!! ${changedMeanwhile(closeOut.number)}`);
        } else if (!ing.seven.found) lines.push(`== close-out #${closeOut.number} has no step 7 box: nothing rendered`);
        if (current && closeOut.open && action !== 'sync') lines.push(...(await closeIfDone({ number: closeOut.number, row: journal.trains.get(Number(train)) ?? null, body: ing.body, steps, gh, tracker, moveImpl, setStateImpl, write: (t) => recordImpl(t, { token: auth }) })).lines);
      }
    } else lines.push(`== #${train} has no close-out yet: the steps live in the journal until it is filed`);
    if (action === 'list' || action === 'sync') {
      lines.push(`== ${AUTOPILOT_SAID[autopilot ?? autopilotNow()]}`);
      lines.push(steps.length ? stepTable(steps) : `== #${train}: no manual step recorded`);
      for (const o of openSteps(steps)) lines.push(`open: ${o}`);
      for (const s of steps.filter(outsideKinds)) lines.push(`!! ${kindNote(s)}`);
    }
    return { ok: true, lines, wrote: written };
  } catch (error) {
    lines.push(`== manual steps of #${train}: ${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 240)}`);
    return { ok: false, lines, wrote: written };
  }
}

/**
 * The chat clearing said on the train; the step's row is the record, so a comment not posted is a warning.
 * @param {IssueTracker} tracker @param {{ train: number, chat: ChatClear | null | undefined, why: string | null, step: string }} o
 */
function said(tracker, { train, chat, why, step }) {
  if (!chat) return [];
  const text = `Tripwire ${chat.key}: ${why} (step ${step}; recorded by a session on the owner's direct instruction in its own conversation, #2302).`;
  try {
    valueOf(tracker.comment(train, text));
    return [`== #${train}: ${text}`];
  } catch (error) {
    return [`!! the clearing is recorded, but not said on #${train} (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`];
  }
}

const USAGE = `usage: manual-step.mjs --train N (--list | --sync | --add "<the step>" [--blocks next-train] [--owner <whose>] | --done <step> [--why <note>] | --done <step> --key <trip key> --by <owner> --said "<their words>" [--at <time>] | --drop <step> --why <text>)\n`;

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, list: { type: 'boolean', default: false }, sync: { type: 'boolean', default: false }, add: { type: 'string' }, done: { type: 'string' }, drop: { type: 'string' }, why: { type: 'string' }, blocks: { type: 'string' }, owner: { type: 'string' }, key: { type: 'string' }, by: { type: 'string' }, said: { type: 'string' }, at: { type: 'string' } } });
  const train = Number(a.train);
  const actions = /** @type {const} */ (['list', 'sync', 'add', 'done', 'drop']).filter((k) => (k === 'list' || k === 'sync' ? a[k] : a[k] != null));
  if (!Number.isInteger(train) || train <= 0 || actions.length !== 1) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const action = actions[0];
  const chat = a.said != null || a.by != null || a.key != null ? { key: String(a.key ?? ''), owner: String(a.by ?? ''), words: String(a.said ?? ''), at: a.at ?? new Date().toISOString() } : null;
  const r = await manualStep({ train, action, step: action === 'done' ? a.done : action === 'drop' ? a.drop : null, title: a.add ?? null, why: a.why ?? null, blocks: a.blocks === 'next-train' ? 'next train' : a.blocks ?? null, owner: a.owner ?? null, chat });
  for (const l of r.lines) console.log(l);
  process.exitCode = r.ok ? 0 : 1;
}
