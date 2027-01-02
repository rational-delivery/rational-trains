// @ts-check
// #1981: the Authority box is a grant of its own. The other go boxes start the train; Authority, ticked or not, decides
// its merges: unticked, the release queue takes each car and the release to its last check and parks it for the owner.
import { ownLogin } from '../lib/code-host/words.mjs';
import { NO_HISTORY } from './go-history.mjs';
import { AUTHORITY_GRANT, ownersNow, refusedAuthor } from './plan-digest.mjs';

/** @typedef {{ name: string, ticked: boolean }} Box */
/** @typedef {{ edit?: { id: string, at?: string, by?: string | null } | null, known?: boolean, unread?: string, row?: string }} Read `row` as a go's (#2910) */

export const AUTHORITY_EDIT = 'authority_edit';

/** A parked merge's step title: its PR, and its car where it is one; the release names none. */
export const MERGE_STEP = /^Merge PR #(\d+)(?: of #(\d+))?\b/;

/** @param {number} pr @param {number | null} car @param {number} train */
export const mergeTitle = (pr, car, train) => (car ? `Merge PR #${pr} of #${car}: waits for the owner's merge` : `Merge PR #${pr}, the release of #${train}: waits for the owner's merge`);

/** @param {string} name */
export const isAuthority = (name) => /^Authority\b/i.test(String(name ?? '').trim());

/** The go: every box but Authority ticked, one at least. @param {Box[] | null | undefined} boxes */
export function goComplete(boxes) {
  const go = (boxes ?? []).filter((b) => !isAuthority(b.name));
  return go.length > 0 && go.every((b) => b.ticked);
}

/** No Authority box is no Authority. @param {Box[] | null | undefined} boxes */
export function authorityTicked(boxes) {
  const mine = (boxes ?? []).filter((b) => isAuthority(b.name));
  return mine.length > 0 && mine.every((b) => b.ticked);
}

/** The signal's words for a complete go's boxes. @param {Box[]} boxes */
export function goCount(boxes) {
  const open = boxes.filter((b) => !b.ticked).length;
  return open ? `${boxes.length - open} of ${boxes.length} boxes; Authority is unticked, so every merge waits for the owner, #1981` : `${boxes.length} box${boxes.length > 1 ? 'es' : ''}`;
}

/**
 * Authority as a tick reads it, in draft, ready and running alike; undefined for a train in any other state. A grant
 * recorded once (`kept`) is not read again while every revision since `since` leaves it as it was.
 * @param {number} train
 * @param {{ boxes: Box[] | null, state: string | null | undefined, kept: Record<string, string> | null, since: number | null, edits: (train: number, o: { known: string | null, since: number | null }) => Read }} o
 * @returns {Read | undefined}
 */
export function authorityRead(train, { boxes, state, kept, since, edits }) {
  if (!['draft', 'ready', 'running'].includes(String(state))) return undefined;
  if (!authorityTicked(boxes)) return { edit: null };
  const recorded = (/** @type {string | undefined} */ id) => id != null && kept?.[`${train}|${AUTHORITY_GRANT}${id}`] != null;
  const known = kept?.[`${train}|${AUTHORITY_EDIT}`];
  try {
    const e = edits(train, { known: recorded(known) ? String(known) : null, since });
    return e.unread || !e.edit ? e : { edit: e.edit, known: Boolean(e.known) || recorded(e.edit.id) };
  } catch (error) {
    return { unread: String(/** @type {any} */ (error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 300) };
  }
}

/** The edit in force, and its grant on the tick that first reads it, written once. @param {Read | undefined} a @returns {[string, string][]} */
export function authorityValues(a) {
  if (a === undefined) return [];
  if (a.unread || !a.edit) return [[AUTHORITY_EDIT, a.unread ? (a.row ?? 'unread') : 'none']];
  /** @type {[string, string][]} */
  const grant = a.known ? [] : [[`${AUTHORITY_GRANT}${a.edit.id}`, `at ${a.edit.at} by ${a.edit.by ?? 'unknown'}`]];
  return [[AUTHORITY_EDIT, a.edit.id], ...grant];
}

/** #2963: a box alone never hands over the merges where the factory has an account of its own, which may have ticked it. */
export const BOX_ALONE = "Authority's box is ticked, and no edit read says by whom, where the factory has an account of its own";

/**
 * Authority as the journal's rows say it now: `ok` lets the queue merge, RT_OWNERS validating who ticked it (#1979). A
 * station older than #1981 records no grant of its own: there the box's row decides, as the go it was part of did.
 * @param {Map<string, string>} inputs @param {{ owners?: string[] | null, own?: string | null }} [o] @returns {{ ok: boolean, text: string }}
 */
export function authorityOf(inputs, { owners = ownersNow(), own = ownLogin() } = {}) {
  const edit = inputs.get(AUTHORITY_EDIT);
  if (edit == null) {
    const box = [...inputs].find(([k]) => k.startsWith('go:') && isAuthority(k.slice(3)))?.[1];
    if (box === 'ticked' && own != null) return { ok: false, text: BOX_ALONE };
    if (box === 'ticked') return { ok: true, text: 'its box is ticked (a station before #1981 records no grant of its own)' };
    return { ok: false, text: box == null || box === 'none' ? 'no Authority box is recorded under Before the start' : 'Authority is unticked' };
  }
  if (edit === 'none') return { ok: false, text: 'Authority is unticked' };
  if (edit === 'unread') return { ok: false, text: "Authority's edits could not be read at the station's last tick" };
  if (edit === NO_HISTORY.row) return { ok: false, text: `Authority cannot be checked: ${NO_HISTORY.unread}` };
  const grant = /^at (\S+) by (\S+)$/.exec(inputs.get(`${AUTHORITY_GRANT}${edit}`) ?? '');
  if (!grant) return { ok: false, text: `Authority's edit ${edit} has no grant row yet: the station's next tick records it` };
  const refused = refusedAuthor(grant[2], owners);
  if (refused) return { ok: false, text: `Authority was ${refused}: one of them ticks it again` };
  return { ok: true, text: `given by @${grant[2]} at ${grant[1]}${owners ? '' : ' (RT_OWNERS is unset, so it passes whoever ticked it, #1979)'}` };
}
