#!/usr/bin/env node
// Sets or clears the `· 🫵⛏️ ·` mark on Train options (all, or --train), ingesting each close-out's step 7 first.
//   node rational-trains/quality/train-marks.mjs [--train N ...] [--post]
// Without --post it prints the Markdown table of what it would do.
import { parseArgs } from 'node:util';

import { gcloudToken } from './journal.mjs';
import { hostText } from './host.mjs';
import { boardOn } from './board.mjs';
import { journalIndex, staleNote } from '../train/signal-journal.mjs';
import { boardFields, fieldOf, hasMark, labelHasVersion, numberOf, readManual, readTrain, readTrainOptions, renameTrainOptions, sameName, trainFacts, UNRECORDED, unrecordedLineNote, versionOfTrain, versionWarning, withMark } from './project-fields.mjs';
import { record } from './record.mjs';
import { changedMeanwhile, ingestSteps, openSteps, readCloseOuts, readJournal, unansweredOf, writeCloseOut } from '../train/render.mjs';
import { isMain } from '../lib/main.mjs';
import { kindNote, outsideKinds } from '../train/step-kind.mjs';

const RULES = { line: 'Manual line', car: 'manual car', migration: 'migration', function: 'Supabase function', step: 'manual step' };

// Throws when the options cannot be read surely.
export async function trainMarks({ trains = null, post = false, gh = hostText, tokenImpl = gcloudToken, manualImpl = readManual, readTrainImpl = readTrain, journalImpl = readJournal, closeOutsImpl = readCloseOuts, recordImpl = record, indexImpl = journalIndex, now = new Date().toISOString() } = {}) {
  const on = boardOn();
  const { described, index } = on ? { described: boardOptions({ gh }), index: null } : standInsOf(trains, indexImpl);
  let token;
  try {
    token = tokenImpl();
  } catch {
    token = null;
  }
  const wanted = trains?.length ? new Set(trains.map(Number)) : null;
  const chosen = described.map((o) => [o, numberOf(o)]).filter(([, t]) => Number.isFinite(t) && (!wanted || wanted.has(t)));
  let journal = null;
  try {
    journal = await journalImpl(chosen.map(([, t]) => t), { token, from: 'write' });
  } catch {
    journal = null;
  }
  let closeOuts = null;
  try {
    closeOuts = closeOutsImpl({ gh });
  } catch {
    closeOuts = null;
  }
  const rows = [];
  const ingestWarnings = [];
  for (const [option, train] of chosen) {
    let issue = null;
    try {
      issue = readTrainImpl(train, { gh });
    } catch {
      issue = null;
    }
    let steps = journal ? journal.steps.get(train) ?? [] : null;
    const closeOut = closeOuts?.get(train) ?? null;
    let ingested = null;
    if (closeOut && journal?.trains.has(train)) {
      const ing = ingestSteps({ train, closeOut: closeOut.number, body: closeOut.body, steps, now, source: 'train-marks' });
      const writes = ing.rows.manual_steps.length + ing.rows.train_events.length;
      ingested = { closeOut: closeOut.number, added: ing.added, ticked: ing.ticked, rendered: ing.body !== closeOut.body, wrote: false };
      if (!post) steps = ing.steps;
      else {
        const wrote = writes ? await recordImpl(ing.rows, { token }) : { ok: true };
        if (!wrote.ok) ingestWarnings.push(`#${train}: close-out #${closeOut.number}'s step 7 was not ingested (${wrote.error}); its mark reads the journal as it was`);
        else {
          steps = ing.steps;
          ingested.wrote = writes > 0;
          if (ing.body !== closeOut.body) {
            try {
              const w = writeCloseOut({ number: closeOut.number, read: closeOut.body, body: ing.body, gh });
              if (!w.edited) ingestWarnings.push(`#${train}: ${changedMeanwhile(closeOut.number)}`);
            } catch (error) {
              ingestWarnings.push(`#${train}: close-out #${closeOut.number}'s step 7 was not rendered (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); the rows are written, the next run renders it`);
            }
          }
        }
      }
    }
    const unanswered = closeOut && journal ? unansweredOf({ train, closeOut: closeOut.number, body: closeOut.body, steps }) : null;
    const given = journal ? { trains: journal.trains, steps: new Map([[train, steps]]) } : null;
    const reading = await manualImpl(train, { gh, token, issue, journal: given });
    const marked = reading.manual == null || !on ? option.name : withMark(option.name, reading.manual);
    const name = sameName(marked, option.name) ? option.name : marked;
    const facts = reading.facts ?? null;
    const unrecorded = unrecordedLineNote({ train, issue, facts, steps });
    const kinds = (steps ?? []).filter(outsideKinds).map((s) => `#${train}: ${kindNote(s)}`);
    rows.push({ train, id: option.id, old: option.name, name, had: hasMark(option.name), ...reading, ingested, warning: on ? labelWarning({ train, issue, name: option.name, facts }) : null, unanswered, unrecorded, kinds, ...(on ? {} : { board: 'off' }) });
  }
  const changed = rows.filter((r) => r.name !== r.old);
  let wrote = false;
  if (post && changed.length) {
    // Re-read right before the one write: the list from the start is minutes old and would undo a rename meanwhile.
    const mark = new Map(changed.map((r) => [r.id, r.manual]));
    wrote = renameTrainOptions((o) => (mark.has(o.id) ? withMark(o.name, mark.get(o.id) === true) : null), { gh }).size > 0;
  }
  return { rows, changed, wrote, warnings: [staleNote(index), ...rows.flatMap((r) => [r.warning, r.unanswered, r.unrecorded, ...r.kinds]), ...ingestWarnings].filter(Boolean), ...(on ? {} : { board: 'off' }) };
}

function boardOptions({ gh }) {
  const { fields } = boardFields({ gh });
  const field = fieldOf(fields, 'Train');
  if (!field) throw new Error('the board has no Train field');
  return readTrainOptions(field, { gh }).described;
}

/** The trains named, else every unclosed train of the journal's index, which says how old its copy is (#1336). */
function standInsOf(trains, indexImpl) {
  if (trains?.length) return { described: standIns(trains), index: null };
  const index = indexImpl();
  return { described: standIns(index.filter((r) => r.state !== 'closed').map((r) => r.train_issue)), index };
}

/** With no board each train stands as the option numberOf reads, never renamed. */
const standIns = (trains) => [...new Set(trains.map(Number))].map((n) => ({ id: null, name: `· #${n} ·`, description: `train #${n}` }));

export function labelWarning({ train, issue, name, facts = null }) {
  if (!issue || labelHasVersion(name)) return null;
  const missing = versionWarning({ train, issue, versions: [], facts });
  if (missing) return missing;
  const known = facts ?? trainFacts({ train, issue });
  const state = known.state;
  const version = versionOfTrain({ issue, versions: [], facts: known });
  return state && state !== 'draft' && version ? `#${Number(train)}: the label has no version, while its Version line gives ${version}: relabel it with train-board.mjs --train ${Number(train)} --post` : null;
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

const stepText = (o) => `${RULES[o.rule] ?? o.rule} ${o.rule === 'line' ? `"${o.what}"` : o.what}`;

export const doneText = (o) => (o.rule === 'step' && o.step?.status === 'dropped' ? `${RULES.step} ${o.step.stepId} dropped${o.step.why ? `: ${o.step.why}` : ''}` : stepText(o));

function openText(r) {
  const steps = [...r.open, ...(r.done ?? [])].filter((o) => o.rule === 'step' && o.step).map((o) => o.step);
  return [...r.open.filter((o) => o.rule !== 'step').map(stepText), ...openSteps(steps)];
}

export function markTable(rows) {
  const lines = ['| train | rules hit | open steps | done | label |', '|---|---|---|---|---|'];
  for (const r of rows) {
    const rules = [...new Set(r.open.map((o) => RULES[o.rule] ?? o.rule))];
    // An unrecorded Manual line is the warnings' (unrecordedLineNote), never "not read".
    const said = r.unread.filter((u) => !u.startsWith(UNRECORDED));
    const unread = said.length ? `; not read: ${said.join(', ')}${r.manual == null ? ' (the mark stays as it is)' : ''}` : '';
    const ingest = r.ingested && (r.ingested.added || r.ingested.ticked || r.ingested.rendered) ? `; close-out #${r.ingested.closeOut}: ${r.ingested.added} step(s) from step 7, ${r.ingested.ticked} tick(s)${r.ingested.wrote ? ' ingested' : ' to ingest (--post writes them)'}` : '';
    const open = openText(r);
    const withheld = r.withheld ? `the mark is withheld: the train is ${r.withheld}, not arrived` : '';
    const label = r.board === 'off' ? `no board: the mark would be ${r.manual == null ? 'unknown' : r.manual ? 'on' : 'off'}${withheld ? ` (${withheld})` : ''}` : r.name === r.old ? `\`${cell(r.old)}\` (unchanged${withheld ? `; ${withheld}` : ''})` : `\`${cell(r.old)}\` → \`${cell(r.name)}\`${withheld ? ` (${withheld})` : ''}`;
    lines.push(`| #${r.train} | ${rules.length ? cell(rules.join(', ')) : '—'} | ${open.length ? cell(open.join('; ')) : 'none'}${cell(unread)}${cell(ingest)} | ${(r.done ?? []).length ? cell(r.done.map(doneText).join('; ')) : '—'} | ${label} |`);
  }
  return lines.join('\n');
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string', multiple: true, default: [] }, post: { type: 'boolean', default: false } } });
  const trains = a.train.map(Number);
  if (trains.some((t) => !Number.isInteger(t) || t <= 0)) {
    process.stderr.write('usage: train-marks.mjs [--train N ...] [--post]\n');
    process.exit(2);
  }
  try {
    const r = await trainMarks({ trains, post: a.post });
    const { rows, changed, wrote, warnings } = r;
    console.log(markTable(rows));
    const off = `\n== ${rows.length} train(s) read; no board: no option relabelled`;
    console.log(r.board === 'off' ? off : `\n== ${changed.length} of ${rows.length} train option(s) ${a.post ? (wrote ? 'relabelled, in one write' : 'to relabel: none, nothing written') : 'would be relabelled (dry run; --post writes)'}`);
    for (const w of warnings) console.log(`!! ${w}`);
  } catch (error) {
    process.stderr.write(`== train marks: nothing written (${String(error?.message ?? error).split('\n')[0].slice(0, 200)})\n`);
    process.exit(1);
  }
}
