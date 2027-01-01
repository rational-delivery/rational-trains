// Statuses only move forward, but for a reopen (#2107), and an option is never added or edited through the API:
// re-saving the options can re-id them and clear every item's value.
// With no board the journal's status_* rows are the Status (#209): moveStatus, their one writer, reads them back from
// the write store, never the local copy (#1339), to decide a forward move. A stale read can only repeat a move, which
// timings() takes as the first In Progress and the last Ready before Done: the second exception to journal.mjs's
// "a writer never reads back its own write".
import { hostText } from './host.mjs';
import { journalStatuses, statusesSql } from './journal-statuses.mjs';
import { querySync } from './journal-sync.mjs';
import { record } from './record.mjs';
import { eventRow } from './reviews.mjs';
import { BOARD, boardFields, boardOn, fieldOf, itemState } from './board.mjs';
import { boards } from '../lib/code-host/hosts.mjs';
import { STATUS_STAGES as STAGE_OF } from './board-fields.mjs';
import { STATUS_ORDER as ORDER } from '../lib/board-names.mjs';

const { statusItemOf, writeValues } = boards;

export { STAGE_OF };
export { journalStatuses, statusesSql };
export { timings } from './board-values.mjs';
// No Status is Todo. A name not in ORDER never reaches a rank: moveStatus refuses it first.
const rank = (status) => (status == null ? 0 : ORDER.indexOf(status));
// #2107: a car started again after Ready or Done goes back to In Progress, so its lane's lease is renewed.
const REOPENS = ['Ready for Deployment', 'Done'];
const reopens = (reopen, seen, status) => reopen === true && status === 'In Progress' && REOPENS.includes(seen);
const movable = ({ reopen, from, seen, status }) => reopens(reopen, seen, status) || ((from ? from.includes(seen ?? 'Todo') : true) && rank(seen) < rank(status));

function moveEvent({ issue, status, now, source, key, car, reopen, seen }) {
  if (!reopens(reopen, seen, status)) return statusEvent({ issue, status, ts: now, source, key, car });
  process.stderr.write(`== status: #${issue} reopened: ${seen} -> In Progress\n`);
  return statusEvent({ issue, status, ts: now, source, key: `reopened:${new Date(now).toISOString()}`, car });
}

// `car`: the caller moves a car's own issue, never a train's (#2000).
export function statusEvent({ issue, status, ts, source, observed = false, key = null, car = false }) {
  const stage = STAGE_OF[status];
  if (!stage) return null;
  const when = new Date(ts).toISOString();
  // `key` names a move that happens once (prod-verify's Done of a release), so writing it again is the same row.
  return eventRow({ id: `#${Number(issue)}:${stage}:${key ?? `${observed ? 'observed:' : ''}${when}`}`, stage, ts: when, car: car === true ? Number(issue) : null, detail: `#${Number(issue)}`, source });
}

const known = new Map();

export function primeStatuses(issues, { read = querySync } = {}) {
  for (const [n, seen] of journalStatuses(issues, { read })) known.set(n, seen);
}

export function readStatus(issue, { gh = hostText, on = boardOn(), read = querySync } = {}) {
  if (!on) {
    const n = Number(issue);
    if (!known.has(n)) primeStatuses([n], { read });
    return { itemId: null, ...known.get(n) };
  }
  const node = statusItemOf(issue, { gh });
  const item = node?.projectItems?.nodes?.find((n) => n?.project?.number === BOARD.number);
  return { itemId: item?.id ?? null, status: item?.fieldValueByName?.name ?? null, updatedAt: item?.fieldValueByName?.updatedAt ?? null };
}

/** @param {any} written */
const lostRow = (written) => (written?.ok === false ? `its journal row was not written (${String(written.error ?? 'no reason given').split('\n')[0].slice(0, 160)})` : null);

const ownMoves = new Map();

const writeStoreRead = (sql) => querySync(sql, { from: 'write' });

/** The write store's Status of each issue, never the local copy's: the beat's check before a Done car's lease goes (#2107). @param {number[]} issues @returns {Record<string, string>} */
export const writtenStatuses = (issues, { read = writeStoreRead } = {}) => Object.fromEntries([...journalStatuses(issues, { read })].map(([n, seen]) => [String(n), seen.status ?? 'Todo']));

// With no board the row is the only record of the move: one not written is no move. A move this process wrote is its
// own Status: the store may not serve it yet.
async function moveInJournal(issue, status, { recordImpl, now, source, from, key, read, car, reopen }) {
  const n = Number(issue);
  const seen = ownMoves.get(n) ?? journalStatuses([n], { read }).get(n);
  if (!movable({ reopen, from, seen: seen.status, status })) return { ok: true, moved: false, from: seen.status, to: seen.status };
  const written = await recordImpl({ car_events: [moveEvent({ issue, status, now, source, key, car, reopen, seen: seen.status })] });
  const lost = lostRow(written);
  if (lost) throw new Error(lost);
  const moved = { status, updatedAt: new Date(now).toISOString() };
  known.set(n, moved);
  ownMoves.set(n, moved);
  return { ok: true, moved: true, from: seen.status, to: status };
}

async function moveOnBoard(issue, status, { gh, recordImpl, now, source, from, key, car, reopen }) {
  const seen = readStatus(issue, { gh, on: true });
  if (seen.status != null && !ORDER.includes(seen.status)) {
    const why = `its Status is "${seen.status}", which no tool sets: a person's, left as it is`;
    process.stderr.write(`!! status: #${issue} not moved to ${status}: ${why}. Set it back to one of ${ORDER.join(', ')} on the board for the tools to move it again\n`);
    return { ok: false, refused: true, error: why, from: seen.status, to: seen.status };
  }
  const events = [];
  // Records the current status at its updatedAt: the only trace of a move made by hand.
  if (seen.status && seen.updatedAt && STAGE_OF[seen.status]) events.push(statusEvent({ issue, status: seen.status, ts: seen.updatedAt, source, observed: true, car }));
  let moved = false;
  if (movable({ reopen, from, seen: seen.status, status })) {
    const { projectId, fields } = boardFields({ gh });
    const field = fieldOf(fields, 'Status');
    const option = field?.options?.find((o) => o.name === status);
    if (!option) throw new Error(`the board has no Status option "${status}"`);
    const itemId = seen.itemId ?? itemState(issue, { gh }).id;
    writeValues({ projectId, itemId, writes: [{ fieldId: field.id, type: 'select', value: option.id }] }, { gh });
    events.push(moveEvent({ issue, status, now, source, key, car, reopen, seen: seen.status }));
    moved = true;
  }
  const rows = events.filter(Boolean);
  const to = moved ? status : seen.status;
  const lost = rows.length ? lostRow(await recordImpl({ car_events: rows })) : null;
  if (!lost) return { ok: true, moved, from: seen.status, to };
  process.stderr.write(`== status: #${issue} is ${to} on the board, but ${lost}\n`);
  // With no move the row lost is only the observed one, and prod-verify's own Done row still has to go in.
  return { ok: !moved, moved, from: seen.status, to, error: lost };
}

// Never throws. A Status the tools do not know (a person's "Paused") is refused, never overwritten. `reopen`: Ready or
// Done back to In Progress only, the one backward move.
/** @param {number | string} issue @param {string} status @param {{ gh?: typeof hostText, recordImpl?: typeof record, now?: Date | string, source?: string, from?: string[] | null, key?: string | number | null, on?: boolean | null, read?: typeof querySync, car?: boolean, reopen?: boolean }} [opts] */
export async function moveStatus(issue, status, { gh = hostText, recordImpl = record, now = new Date(), source, from = null, key = null, on = null, read = writeStoreRead, car = false, reopen = false } = {}) {
  try {
    if (!STAGE_OF[status]) throw new Error(`not a status the tools set: ${status}`);
    if (!(on ?? boardOn())) return await moveInJournal(issue, status, { recordImpl, now, source, from, key, read, car, reopen });
    return await moveOnBoard(issue, status, { gh, recordImpl, now, source, from, key, car, reopen });
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== status: #${issue} not moved to ${status} (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}
