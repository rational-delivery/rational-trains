// @ts-check
// rt upgrade's record (#2675): the name `upgrade` in the machine's state.db, which the run that holds upgrade.lock alone writes, and
// the one reader of it for the hub, the screen and the repair session. Its schema and transitions: docs/designs/updating.md
import fs from 'node:fs';
import os from 'node:os';

import { refuseRealHome } from '../lib/files.mjs';
import { changeState, readState, stateDbFile } from '../lib/state-db.mjs';
import { startOf } from './status/mcp-sessions.mjs';

const NAME = 'upgrade';

/** The updater's own stages, as it says them, then what follows an activation. */
export const UPDATER_STAGES = Object.freeze(/** @type {const} */ (['trial', 'pull-request', 'checks', 'merge', 'activation']));
export const LATER_STAGES = Object.freeze(/** @type {const} */ (['node-link', 'journal-tables', 'journal-views', 'catch-up']));

/** In a session's environment, its own id: the run it starts is then known for its own (#2678). */
export const SESSION_MARK = 'RT_UPGRADE_SESSION';

/**
 * @typedef {typeof UPDATER_STAGES[number] | typeof LATER_STAGES[number]} Stage
 * @typedef {'queued' | 'running' | 'waiting' | 'updated' | 'failed'} State
 * @typedef {'person' | 'hub'} By
 * @typedef {'pin' | 'copy'} Move  what a run takes the product to at the release it is on (#2828)
 * @typedef {{ for: 'run' | 'owner' | 'other', what: string, train: number | null }} Waits  run: a tick, a train or a release here; owner: a merge that is the owner's
 * @typedef {{ state: State, stage: Stage | null, since: string, from: string | null, to: string, by: By, waits: Waits | null, pr: { number: number, url: string | null } | null,
 *   why: string | null, command: string | null, note: string | null, log: string, tail: string | null, trial: Trial | null, session: Session | null, move: Move | null }} Entry
 *   stage: null until one begins; since: this state and stage; from: what the journal's steps start at; by: who started the run that wrote it; note: what was left to another; move: null for an update
 * @typedef {{ path: string, branch: string }} Trial  the update's own worktree, kept by a failure a session may repair (#2678)
 * @typedef {{ id: string, since: string, pid: number, start: string | null, attach: string, said: string | null, endedAt: string | null }} Session  id: Claude's own; said: its last words
 * @typedef {{ to: string, by: By, process: { pid: number, start: string | null } | null, startedAt: string, endedAt: string | null, deployments: Record<string, Entry> }} Saved  deployments: by the hub's id
 * @typedef {Omit<Entry, 'state' | 'session'> & { state: State | 'stopped', session: Session & { live: boolean } | null }} Shown
 * @typedef {Omit<Saved, 'deployments'> & { live: boolean, deployments: Record<string, Shown> }} Upgrade
 */

/** Whether an error is readUpgrade's own, a record not read, which is never no run (#2710). @param {unknown} error */
export const isUnread = (error) => Boolean(/** @type {{ unread?: boolean } | null} */ (error)?.unread);

/** @param {string} file @returns {Saved | undefined} undefined: no run was recorded */
function savedIn(file) {
  try {
    return fs.statSync(file, { throwIfNoEntry: false }) ? /** @type {Saved | undefined} */ (readState(NAME, { file })) : undefined;
  } catch (error) {
    throw Object.assign(new Error(`the upgrade's record is not read (${file}: ${String(/** @type {Error} */ (error).message).split('\n')[0]})`, { cause: error }), { unread: true });
  }
}

/**
 * The record as it stands: `live` while its run's process is there, by its start time too, since a pid is used again; else what
 * it left queued or running reads `stopped`. A session is `live` by the same rule until it has said its last words. Null where
 * nothing was upgraded, and no file is made. Throws where it is not read (isUnread).
 * @param {string} [home] @param {(pid: number) => string | null} [start] @returns {Upgrade | null}
 */
export function readUpgrade(home = os.homedir(), start = startOf) {
  const saved = savedIn(stateDbFile(home));
  if (!saved) return null;
  const there = (/** @type {{ pid: number, start: string | null } | null | undefined} */ p) => Boolean(p) && p?.start !== null && start(/** @type {number} */ (p?.pid)) === p?.start;
  const live = there(saved.process);
  const shown = (/** @type {Entry} */ e) => ({
    ...e, state: !live && (e.state === 'queued' || e.state === 'running') ? /** @type {const} */ ('stopped') : e.state,
    trial: e.trial ?? null, move: e.move ?? null, session: e.session ? { ...e.session, live: e.session.endedAt === null && there(e.session) } : null,
  });
  return { ...saved, live, deployments: Object.fromEntries(Object.entries(saved.deployments).map(([id, e]) => [id, shown(e)])) };
}

/** A session as it is saved, from one that was read. @param {Session & { live?: boolean } | null} session @returns {Session | null} */
export function savedSession(session) {
  if (!session) return null;
  const { live: _live, ...saved } = session;
  return saved;
}

/** @param {string} home @param {(now: Saved | undefined) => Saved} change */
function changed(home, change) {
  changeState(NAME, change, { file: refuseRealHome(stateDbFile(home)), writer: 'rt upgrade' });
}

/**
 * A run begins: `queued` are its deployments with work to do, `kept` the ids whose entry another run left and this one keeps.
 * @param {string} home @param {{ to: string, by: By, queued: Record<string, Omit<Entry, 'since'>>, kept: string[], now?: Date }} o
 */
export function beginUpgrade(home, { to, by, queued, kept, now = new Date() }) {
  const at = now.toISOString();
  changed(home, (was) => ({
    to, by, process: { pid: process.pid, start: startOf(process.pid) }, startedAt: at, endedAt: null,
    deployments: {
      ...Object.fromEntries(Object.entries(was?.deployments ?? {}).filter(([id]) => kept.includes(id))),
      ...Object.fromEntries(Object.entries(queued).map(([id, e]) => [id, { ...e, since: at }])),
    },
  }));
}

/** One deployment's change, whole or not at all; `since` moves with its state or stage. @param {string} home @param {string} id @param {Omit<Entry, 'since'>} next @param {Date} [now] */
export function setEntry(home, id, next, now = new Date()) {
  changed(home, (was) => {
    if (!was) throw new Error('no run of rt upgrade is on record to change');
    const old = was.deployments[id];
    const since = old && old.state === next.state && old.stage === next.stage ? old.since : now.toISOString();
    return { ...was, deployments: { ...was.deployments, [id]: { ...next, session: savedSession(next.session), since } } };
  });
}

/** One deployment's session, every other word of its entry as it was (#2678). @param {string} home @param {string} id @param {Session | null} session */
export function setSession(home, id, session) {
  changed(home, (was) => {
    if (!was || !Object.hasOwn(was.deployments, id)) throw new Error(`no update of ${id} is on record`);
    return { ...was, deployments: { ...was.deployments, [id]: { ...was.deployments[id], session: savedSession(session) } } };
  });
}

/** @param {string} home @param {Date} [now] */
export function endUpgrade(home, now = new Date()) {
  changed(home, (was) => ({ .../** @type {Saved} */ (was), process: null, endedAt: now.toISOString() }));
}
