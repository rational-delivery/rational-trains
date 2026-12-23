#!/usr/bin/env node
// Sets Train and Car # (the train issue is 0) for a train and its cars; --start moves that car to In Progress.
//   node rational-trains/quality/train-board.mjs --train 565 [--start 569] [--post]
// A dry run prints plan/sub-issue gaps and the label Train Guard would read the train as.
import { parseArgs } from 'node:util';

import { gcloudToken } from './journal.mjs';
import { ghJson, ghText, sleepSync } from './gh.mjs';
import { boardFields, ensureTrainOptionNamed, fieldOf, itemState, labelOf, readManual, readTrain, startFallback, trainStart, trainVersions, versionWarning } from './project-fields.mjs';
import { boardOn } from './board.mjs';
import { moveStatus } from './statuses.mjs';
import { config } from '../lib/config.mjs';
import { addField, itemsWhere, optionOf, valuesMutation, writeValues } from '../lib/code-host/github/board.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';

const PACE_MS = 1500;

export { planOrder } from './project-fields.mjs';

export function carNumbers(planned, subIssues) {
  const subs = subIssues.map(Number);
  const order = [...planned.filter((n) => subs.includes(n)), ...subs.filter((n) => !planned.includes(n))];
  return new Map(order.map((n, i) => [n, i + 1]));
}

// An unlinked car (in the table, no sub-issue) is invisible to every train tool.
export function linkGaps(planned, subIssues) {
  const subs = subIssues.map(Number);
  return { unlinked: planned.filter((n) => !subs.includes(n)), unplanned: subs.filter((n) => !planned.includes(n)) };
}

export function gapLines(train, { unlinked = [], unplanned = [] } = {}) {
  return [
    ...unlinked.map((n) => `!! #${train}: #${n} has a row in the plan table but is not a sub-issue, so no tool of the train sees it: link it (gh api -X POST repos/{owner}/{repo}/issues/${train}/sub_issues -F sub_issue_id=<#${n}'s id>)`),
    ...unplanned.map((n) => `== #${train}: #${n} is a sub-issue with no row in the plan table (a manual tail, or a row missing): its Car # follows the plan's`),
  ];
}

/** @returns {import('../lib/code-host/github/board.mjs').Write[]} */
function boardWrites({ trainFieldId, trainOptionId = null, carFieldId, carNumber = null, statusFieldId = null, statusOptionId = null }) {
  return [
    ...(trainOptionId ? [{ key: 't', fieldId: trainFieldId, type: /** @type {const} */ ('select'), value: trainOptionId }] : []),
    ...(carNumber != null ? [{ key: 'c', fieldId: carFieldId, type: /** @type {const} */ ('number'), value: carNumber }] : []),
    ...(statusFieldId && statusOptionId ? [{ key: 's', fieldId: statusFieldId, type: /** @type {const} */ ('select'), value: statusOptionId }] : []),
  ];
}

export const boardMutation = (o) => valuesMutation({ projectId: o.projectId, itemId: o.itemId, writes: boardWrites(o) });

const ownRepo = () => `${config().repoOwner}/${config().repoName}`.toLowerCase();

// `*` matches any run of characters, none included; a superset is safe, since each candidate is read again before a clear.
export const optionFilter = (fieldName, optionName) => `${fieldName.trim().toLowerCase().replace(/\s+/g, '-')}:"${optionName.replace(/["\\\u{FE0F}]/gu, '*')}"`;

function stillOnOption({ itemId, trainFieldName, optionId, gh }) {
  const item = optionOf(itemId, trainFieldName, { gh });
  return item?.content?.repository?.nameWithOwner?.toLowerCase() === ownRepo() && item.fieldValueByName?.optionId === optionId;
}

// #417: best-effort, after every write; the next --post clears what a failure leaves.
function clearUnlinked({ train, keep, projectId, trainField, carFieldId, option, gh, pace, sleep }) {
  try {
    const name = trainField.options?.find((o) => o.id === option.id)?.name ?? option.name;
    const items = itemsWhere(optionFilter(trainField.name, name), { gh }).filter((item) => item.repo.toLowerCase() === ownRepo());
    // GitHub answers a filter it does not know with an empty list, never an error.
    if (!items.some(({ number }) => keep.has(number))) process.stderr.write(`== train board: #${train}: the board's filter did not return the train's own items, so an unlinked one may be missed; the next --post tries again\n`);
    for (const { id: itemId, number } of items) {
      if (keep.has(number) || !stillOnOption({ itemId, trainFieldName: trainField.name, optionId: option.id, gh })) continue;
      writeValues({ projectId, itemId, writes: [{ key: 't', fieldId: trainField.id, type: 'select', value: null }, { key: 'c', fieldId: carFieldId, type: 'number', value: null }] }, { gh });
      process.stderr.write(`== train board: #${train}: #${number} unlinked, Train and Car # cleared\n`);
      sleep(pace);
    }
  } catch (error) {
    process.stderr.write(`== train board: #${train}: unlinked items not cleared (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); the next --post tries again\n`);
  }
}

async function startMoves(train, start, { gh, moveImpl }) {
  const move = await moveImpl(Number(start), 'In Progress', { gh, source: 'train-board', reopen: true });
  await moveImpl(Number(train), 'In Progress', { gh, from: ['Todo'], source: 'train-board' });
  return move;
}

// An unreadable store is no start, never a reason to leave the board unwritten.
async function storeStart(train, { tokenImpl, startImpl }) {
  let token;
  try {
    token = tokenImpl();
  } catch {
    token = null;
  }
  if (!token) return { token, fromStore: null };
  try {
    return { token, fromStore: await startImpl(train, { token }) };
  } catch (error) {
    process.stderr.write(`== train board: #${train}: the store could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); its label is made without it\n`);
    return { token, fromStore: null };
  }
}

function writeItems(items, { projectId, trainFieldId, optionId, carFieldId, gh, pace, sleep }) {
  for (const [n, carNumber] of items) {
    const { id: itemId, values } = itemState(n, { gh });
    const writes = boardWrites({
      trainFieldId,
      trainOptionId: values.Train === optionId ? null : optionId,
      carFieldId,
      carNumber: Number(values['Car #']) === carNumber && values['Car #'] != null ? null : carNumber,
    });
    if (writeValues({ projectId, itemId, writes }, { gh })) sleep(pace);
  }
}

export const startLine = (train, start, move) => `== #${train}: the start of #${start}: ${move.to ?? 'not moved'}${move.error ? ` (${move.error})` : ''}`;

// Never throws. The start's moves go first: the journal's start waits on no label (#2574). `trainLast`: the train issue's Train is the tick's "posted" mark, so it is written last.
export async function trainBoard(train, { post = false, start = null, gh = ghText, json = ghJson, startImpl = trainStart, versionsImpl = trainVersions, tokenImpl = gcloudToken, manualImpl = readManual, pace = PACE_MS, sleep = sleepSync, moveImpl = moveStatus, now = new Date(), trainLast = false } = {}) {
  let move = null;
  try {
    if (post && start != null) move = await startMoves(train, start, { gh, moveImpl });
    const issue = readTrain(Number(train), { gh: (args, input, opts) => JSON.stringify(json(args, input, opts)) });
    const numbers = carNumbers(issue.planned, issue.cars);
    const gaps = linkGaps(issue.planned, issue.cars);
    if (!post) {
      const read = { title: issue.title, body: issue.body, cars: issue.cars };
      const { label } = labelOf({ train: Number(train), issue: read, started: startFallback({ body: issue.body, createdAt: issue.createdAt, now }), versions: [], manual: null });
      // No store is read here: versions are unread (null), never "none" ([]).
      return { ok: true, numbers, gaps, label, warning: versionWarning({ train, issue, versions: null }) };
    }
    if (!boardOn()) return { ok: true, numbers, gaps, warning: null, board: 'off', move };
    let { projectId, fields } = boardFields({ gh });
    if (!fieldOf(fields, 'Car #')) {
      addField('Car #', 'NUMBER', { gh });
      ({ projectId, fields } = boardFields({ gh }));
    }
    const { token, fromStore } = await storeStart(train, { tokenImpl, startImpl });
    const { manual, facts = null } = await manualImpl(Number(train), { gh, token });
    const started = fromStore || startFallback({ body: issue.body, createdAt: issue.createdAt, now, facts });
    // Versions only with the store's start, or the label could flip between two runs.
    const versions = fromStore ? await versionsImpl(train, { token }) : null;
    const read = { title: issue.title, body: issue.body, cars: issue.cars };
    const option = ensureTrainOptionNamed({ projectId, fields, train: Number(train), ...labelOf({ train: Number(train), issue: read, started, versions, manual, facts }), manual, gh });
    const warning = versionWarning({ train, issue: read, versions, facts, name: option?.name });
    ({ fields } = boardFields({ gh }));
    const field = (name) => fieldOf(fields, name);
    const items = trainLast ? [...numbers, [Number(train), 0]] : [[Number(train), 0], ...numbers];
    writeItems(items, { projectId, trainFieldId: field('Train').id, optionId: option?.id ?? null, carFieldId: field('Car #').id, gh, pace, sleep });
    const keep = new Set([Number(train), ...issue.cars.map(Number)]);
    if (option) clearUnlinked({ train, keep, projectId, trainField: field('Train'), carFieldId: field('Car #').id, option, gh, pace, sleep });
    return { ok: true, numbers, gaps, warning, full: !option, move };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== train board: #${train} not updated (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason, move };
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string', multiple: true, default: [] }, start: { type: 'string' }, post: { type: 'boolean', default: false } } });
  if (!a.train.length) {
    process.stderr.write('usage: train-board.mjs --train N [--train M ...] [--start <car issue>] [--post]\n');
    process.exit(2);
  }
  for (const t of a.train) {
    const r = await trainBoard(Number(t), { post: a.post, start: a.start ? Number(a.start) : null });
    if (r.ok) console.log(`== #${t}: ${[...r.numbers].map(([n, i]) => `${i}:#${n}`).join(' ')}${a.post ? (r.board === 'off' ? " (no board: Car # is the plan's order)" : ' (on the board)') : ''}`);
    if (r.move) console.log(startLine(Number(t), Number(a.start), r.move));
    if (r.label) console.log(`== #${t} reads as: ${r.label}`);
    if (r.ok) for (const line of gapLines(Number(t), r.gaps)) console.log(line);
    if (r.warning) console.log(`!! ${r.warning}`);
  }
}
