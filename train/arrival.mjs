// A running train arrives when released (its Status Done) and its retrospective is posted; a released train with no live
// conductor that never arrives is said once.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { BEAT_STALE_MIN, beatAge, readBeat, stateDir } from './beat-file.mjs';
import { display, parse } from './versions.mjs';
import { deploymentOf, named, readJson } from '../lib/files.mjs';
import { MACHINE_NAMES, OLD_MACHINE_NAMES } from '../lib/settings.mjs';
import { boardOn } from '../quality/board.mjs';
import { gcloudToken } from '../quality/journal.mjs';
import { readManual } from '../quality/project-fields.mjs';
import { KIND_MARKS, MANUAL_MARK, TRAIN_MARK } from '../quality/train-options.mjs';
import { ago, utcMinute } from '../lib/time.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { quote } from './command-result.mjs';
import { PENDING_PUSH } from './push-verdict.mjs';

const RT = systemPrefix();

/** The first line of a train's retrospective comment. */
const RETRO = /^## Retrospective/;

export const isRetrospective = (body) => RETRO.test(String(body ?? '').split('\n')[0]);

export const statusSaid = (on = boardOn()) => (on ? 'board Status' : 'Status');

export const SIGNALS = Object.freeze({
  released: Object.freeze({
    get says() {
      return `its ${statusSaid()} is Done`;
    },
    by: '`prod-verify.mjs`, once production serves the release',
    get unblock() {
      return `run \`prod-verify.mjs\` for its release PR; it sets the ${statusSaid()} to Done once production serves it`;
    },
  }),
  retrospective: Object.freeze({ says: 'a comment opens with `## Retrospective`', by: 'its conductor, last (#662; the close-out step 8)', unblock: 'resume a session from the train issue and write its `## Retrospective`' }),
});

const reason = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 160);

/** The comments are read only for a train released. */
export function arrivalOf(t, { comments }) {
  const released = t.status === 'Done';
  const releasedAt = released ? (t.statusSince ?? null) : null;
  if (!released) return { arrived: false, released, releasedAt, retrospective: null, missing: ['released'], why: `not released yet: its ${statusSaid()} is ${t.status ?? 'unset'}, not Done` };
  let retrospective;
  try {
    retrospective = comments(t.number).some(isRetrospective);
  } catch (error) {
    return { arrived: false, released, releasedAt, retrospective: null, missing: [], why: `released, but its comments could not be read (${reason(error)})` };
  }
  if (!retrospective) return { arrived: false, released, releasedAt, retrospective, missing: ['retrospective'], why: 'released, but no comment opens with `## Retrospective` yet (#662)' };
  return { arrived: true, released, releasedAt, retrospective, missing: [], why: null };
}

/** Their own tmux server, as claude-rc has its own. */
export const SOCKET = MACHINE_NAMES.socket;
/** The socket a new conductor starts on. @param {string | null} [deployment] */
export const socketOf = (deployment = null) => named(SOCKET, deployment);
/** Every reader of a conductor's session looks on these, its own first, then the one an older dispatcher started it on (#494). @param {string | null} [deployment] */
export const socketsOf = (deployment = null) => [socketOf(deployment), named(OLD_MACHINE_NAMES.socket, deployment)];
export const sessionOf = (n) => `train-${Number(n)}`;
export const attachLine = (n, deployment = null, socket = socketOf(deployment)) => `tmux -L ${socket} attach -t ${sessionOf(n)}`;
export const LEAVE = 'leave with Ctrl+b, then d; Ctrl+C interrupts the conductor';
/** From the dispatcher's worktree (at origin/main), the deployment pinned over the shell's (empty: the first): rt#163 @param {{ worktree: string, deployment?: string | null }} c @param {number} n */
const watchLine = (c, n, prefix = RT) => `RT_DEPLOYMENT=${c.deployment ?? ''} ${quote(path.join(c.worktree, prefix, 'train/watch/train-watch'))} ${Number(n)}`;
/** @param {{ worktree: string, deployment?: string | null }} c @param {number} n */
export function watchSaid(c, n, prefix = RT) {
  const watch = watchLine(c, n, prefix);
  const attach = attachLine(n, c.deployment ?? null);
  return { watch, attach, comment: `**To watch it** (it only reads): \`${watch}\`. To type into its conductor: \`${attach}\` (${LEAVE}).`, push: `Watch: ${watch}. Attach: ${attach} (${LEAVE}).` };
}

/** `alive` null when tmux could not be asked and no fresh beat says yes; a refused deployment name is null, never the first deployment's. */
export function conductorOf(n, { now = new Date(), dir = undefined, deployment = undefined, run = spawnSync, tmux = process.env.DISPATCH_TMUX || 'tmux' } = {}) {
  let sockets;
  let beats;
  try {
    const d = deployment === undefined ? deploymentOf() : deployment;
    sockets = socketsOf(d);
    beats = dir ?? stateDir(undefined, d);
  } catch (error) {
    return { alive: null, said: `this deployment's name could not be read (${reason(error)})` };
  }
  const ask = (/** @type {string} */ socket) => run(tmux, ['-L', socket, 'has-session', '-t', `=${sessionOf(n)}`], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
  /** @type {import('node:child_process').SpawnSyncReturns<string> & { error?: NodeJS.ErrnoException }} */
  let r = ask(sockets[0]);
  if (r?.status !== 0 && !r?.error) r = ask(sockets[1]);
  const missing = r?.error?.code === 'ENOENT';
  const session = missing ? false : r?.error && r.status == null ? null : r?.status === 0;
  const age = beatAge(readBeat(n, { dir: beats }), now);
  const beat = age == null ? 'no heartbeat on record' : `its last heartbeat ${age} min ago`;
  const tmuxSaid = session === true ? `tmux \`${sessionOf(n)}\` is open` : session === false ? `tmux \`${sessionOf(n)}\` is not open${missing ? ' (no tmux here)' : ''}` : `tmux could not be asked about \`${sessionOf(n)}\` (${reason(r?.error ?? r?.stderr ?? 'no answer')})`;
  const fresh = age != null && age <= BEAT_STALE_MIN;
  return { alive: session === true || fresh ? true : session == null ? null : false, said: `${tmuxSaid}, ${beat}` };
}

export const STALL_MINUTES = 20;
export const STALL_MARK = '<!-- train-signal:stalled -->';

/** ntfy shows Markdown as typed. */
export const plain = (text) => String(text ?? '').replace(/\*\*|`/g, '');

/** The train's number first: notify.sh links the first issue named. The hint names this deployment's dispatcher worktree. */
export function stallText({ number, name, releasedAt, since, minutes, missing, conductor, deployment = undefined }) {
  const dispatcher = named(MACHINE_NAMES.dispatcher, deployment === undefined ? deploymentOf() : deployment);
  const when = releasedAt ? `its ${statusSaid()} has said Done since ${utcMinute(releasedAt)}` : `a tick first saw it released at ${utcMinute(since)}`;
  const lines = Object.entries(SIGNALS).map(([key, s]) => `- ${missing.includes(key) ? '❌' : '✅'} **${key}**: ${s.says} (${s.by})`);
  const actions = missing.map((key) => SIGNALS[key].unblock);
  const action = actions.join('; then ');
  const comment = [
    STALL_MARK,
    '### 🚧 Train signal: released, never arrived',
    '',
    `**#${number}${name ? ` (${name})` : ''} was released ${ago(minutes)} ago and has not arrived** (${when}). No conductor is alive to finish it (${conductor}), so every train behind it waits.`,
    '',
    ...lines,
    '',
    `**The one action that unblocks it:** ${action}. The dispatcher's next tick then counts it arrived; \`../${dispatcher}/${RT}train/dispatch.sh --kick ${number}\` runs that tick now.`,
    '',
    `<sub>Said once by \`${RT}train/signal.mjs --post\` (\`${RT}train/arrival.mjs\`, #1013), on the dispatcher's tick; \`docs/designs/train-dispatcher.md\` has the rules.</sub>`,
  ].join('\n');
  const push = plain(`Train signal: #${number}${name ? ` (${name})` : ''} was released ${ago(minutes)} ago and has not arrived: ${missing.map((key) => `no ${key === 'retrospective' ? '## Retrospective comment' : `${statusSaid()} Done`}`).join(' and ')}. No conductor is alive (${conductor}); every train behind it waits. To unblock: ${action}.`);
  return { comment, push };
}

/** A train's memory goes only when it is no longer released-and-not-arrived, so a conductor dying twice is one notice. */
export function stallsOf(unarrived, { saved = null, conductor, now = new Date() }) {
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  const seen = saved?.released ?? {};
  const stalls = saved?.stalls ?? {};
  const released = {};
  const notices = [];
  const said = [];
  for (const u of unarrived) {
    const n = Number(u.number);
    released[n] = seen[n] ?? new Date(t).toISOString();
    // Its comments could not be read: which signal is missing is not known, and the red line says why.
    if (!u.missing?.length) continue;
    // A time that reads as none is no reason for silence.
    const releasedAt = Number.isFinite(Date.parse(u.releasedAt ?? '')) ? u.releasedAt : null;
    const since = releasedAt ?? released[n];
    const elapsed = t - Date.parse(since);
    if (!(elapsed >= STALL_MINUTES * 60_000)) continue;
    const minutes = Math.floor(elapsed / 60_000);
    const key = `${n}:${since}`;
    if (stalls[n]?.key === key && stalls[n].notifiedAt) {
      said.push(`#${n} released ${ago(minutes)} ago and not arrived: said at ${stalls[n].notifiedAt}, not again`);
      continue;
    }
    const c = conductor(n);
    if (c.alive === true) continue;
    if (c.alive == null) {
      said.push(`#${n} released ${ago(minutes)} ago and not arrived; whether its conductor is alive cannot be told (${c.said}): nothing said`);
      continue;
    }
    notices.push({ number: n, key, ...stallText({ number: n, name: u.name, releasedAt, since, minutes, missing: u.missing, conductor: c.said }) });
  }
  const next = (delivered = new Set()) => {
    const kept = Object.fromEntries(Object.entries(stalls).filter(([n]) => released[n] != null));
    for (const x of notices) if (delivered.has(x.number)) kept[x.number] = { key: x.key, notifiedAt: new Date(t).toISOString() };
    return { released, stalls: kept };
  };
  return { notices, said, next };
}

// ` · 🫵⛏️` alone says steps remain: the push is information, not a call to act.

const ARRIVAL_FLAG = '🏁';
const EXPIRED = Symbol('the manual readings ran out of time');
export const ARRIVAL_RETRY_HOURS = 24;
export const ARRIVAL_KEEP_DAYS = 30;
/** The dispatcher kills the signal at 15 minutes: the push must not wait for an optional mark. */
const ARRIVAL_MANUAL_BUDGET_MS = 120_000;

export function arrivalLine({ number, kind = 'standard', shortName = null, version = null, cars = null, manual = null }) {
  const mark = KIND_MARKS[kind] ?? TRAIN_MARK;
  const head = [ARRIVAL_FLAG, `#${Number(number)}`, mark, ...(shortName ? [shortName] : []), 'arrived'].join(' ');
  const parts = [head];
  if (parse(version)) parts.push(`v${display(version)} live`);
  if (cars?.total > 0) parts.push(`${cars.done}/${cars.total} cars`);
  if (manual === true) parts.push(MANUAL_MARK);
  return plain(parts.join(' · '));
}

export const PUSH_OFF = 'no push channel: off, or held by the notifications level';

/** `ready` too: a train started on a tick reads `ready` there, and a short one can arrive before the next (#756). */
const ON_THE_WAY = ['ready', 'running'];

/**
 * Read `arrived` now, on the way at the tick before, no arrival saved: moved by hand (#756). With no `onTheWay` saved
 * (the first tick after the update) none is, so no past train is pushed again.
 * @param {{ number: number, state?: string | null }[]} trains @param {{ onTheWay?: unknown, arrivals?: Record<string, unknown> } | null} saved
 */
export function arrivedByHand(trains, saved) {
  const was = new Set(Array.isArray(saved?.onTheWay) ? saved.onTheWay.map(Number) : []);
  return trains.filter((t) => t.state === 'arrived' && was.has(Number(t.number)) && saved?.arrivals?.[Number(t.number)] == null);
}

/** What the next tick's `arrivedByHand` reads. @param {{ number: number, state?: string | null }[]} trains @param {{ number: number }[]} arrived */
export const onTheWay = (trains, arrived) =>
  trains
    .filter((t) => ON_THE_WAY.includes(t.state ?? '') && !arrived.includes(t))
    .map((t) => Number(t.number))
    .sort((a, b) => a - b);

/** A push said is never said again; one no channel took is retried with its first line for ARRIVAL_RETRY_HOURS. */
export function arrivalPushes(arrived, { saved = null, now = new Date() } = {}) {
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  const iso = new Date(t).toISOString();
  const memory = saved ?? {};
  const kept = {};
  const pushes = [];
  const said = [];
  for (const a of arrived) {
    const n = Number(a.number);
    const m = memory[n];
    if (m?.notifiedAt) {
      said.push(`#${n} arrives: its push was said at ${m.notifiedAt}, not again`);
      kept[n] = m;
      continue;
    }
    kept[n] = { line: (m?.provisional ? null : m?.line) ?? a.line, at: m?.at ?? iso, notifiedAt: null };
    pushes.push({ number: n, line: kept[n].line });
  }
  for (const [key, m] of Object.entries(memory)) {
    const n = Number(key);
    if (kept[n]) continue;
    if (m?.notifiedAt) {
      const when = Date.parse(m.notifiedAt);
      if (Number.isFinite(when) && t - when < ARRIVAL_KEEP_DAYS * 86_400_000) kept[n] = m;
      continue;
    }
    const at = Date.parse(m?.at ?? '');
    if (!m?.line || !Number.isFinite(at) || t - at >= ARRIVAL_RETRY_HOURS * 3_600_000) {
      said.push(`#${n}'s arrival push reached no channel for ${ARRIVAL_RETRY_HOURS} hours: dropped, never said (${m?.line ?? 'no line'})`);
      continue;
    }
    kept[n] = { line: m.line, at: m.at, notifiedAt: null };
    pushes.push({ number: n, line: m.line });
  }
  const next = (delivered = new Set()) => {
    const out = { ...kept };
    for (const p of pushes) if (delivered.has(p.number)) out[p.number] = { ...out[p.number], notifiedAt: iso };
    return out;
  };
  return { pushes, said, next };
}

/**
 * Null when it could not be told, never the mark; a journal not showing `arrived` yet still has its steps read.
 * @param {number} train @param {{ gh?: typeof import('../quality/gh.mjs').ghText, manualImpl?: typeof readManual, tokenImpl?: () => string }} [options]
 */
export async function arrivalManual(train, { gh, manualImpl = readManual, tokenImpl = gcloudToken } = {}) {
  let token;
  try {
    token = tokenImpl();
  } catch {
    token = undefined;
  }
  try {
    const r = await manualImpl(Number(train), { ...(gh ? { gh } : {}), token });
    if (r?.withheld) return r.open?.length ? true : r.unread?.length ? null : false;
    return r?.manual ?? null;
  } catch {
    return null;
  }
}

/** @typedef {(o: { train: number, gh?: any }) => Promise<{ lines?: string[] }>} CloseOut */

const CLOSE_OUT_MS = 180_000;

/**
 * close-out-close.mjs in its own process: it imports signal.mjs, which imports this file, so neither imports it (#1858).
 * @type {CloseOut}
 */
export async function closeOutChild({ train }, { run = spawnSync, script = path.join(import.meta.dirname, 'close-out-close.mjs') } = {}) {
  const r = run(process.execPath, [script, '--train', String(Number(train))], { encoding: 'utf8', timeout: CLOSE_OUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = String(r.stdout ?? '').split('\n').filter(Boolean);
  if (r.status === 0) return { lines };
  throw new Error(`close-out-close.mjs --train ${Number(train)} ${r.error ? reason(r.error) : `exited ${r.status ?? r.signal}`}: ${[...lines, ...String(r.stderr ?? '').split('\n')].filter(Boolean).at(-1) ?? 'no output'}`);
}

/** A train with no manual step closes its close-out at its arrival, as the last step's `done` does; never throws. @param {{ number: number, manual: boolean | null }[]} arrived @param {{ closeOut?: CloseOut, gh?: any }} o */
async function closeOnArrival(arrived, { closeOut, gh }) {
  const out = [];
  for (const { number, manual } of closeOut ? arrived : []) {
    if (manual !== false) continue;
    try {
      const r = await closeOut({ train: Number(number), gh });
      out.push(...(r?.lines ?? []).map((l) => `#${number} arrived with no manual step, its close-out: ${l}`));
    } catch (error) {
      out.push(`#${number} arrived with no manual step; its close-out was not closed (${reason(error)}): the depot sweep closes it`);
    }
  }
  return out;
}

export const trainArrivalLine = (t, manual, { cars = () => null } = {}) => arrivalLine({ number: t.number, kind: t.kind, shortName: t.shortName, version: t.version, cars: cars(t), manual });

/**
 * Never throws; each new arrival is saved before the manual readings, so a killed signal still leaves a push to say.
 * @param {object[] | null} arrivedTrains @param {{ post?: boolean, file?: string, notify?: (line: string) => boolean | null | 0, now?: Date, gh?: typeof import('../quality/gh.mjs').ghText, manualImpl?: typeof arrivalManual, cars?: Parameters<typeof trainArrivalLine>[2]['cars'], manualBudgetMs?: number, closeOut?: CloseOut }} [options]
 */
export async function arrivalStep(arrivedTrains, { post = false, file, notify, now = new Date(), gh, manualImpl = arrivalManual, cars = () => null, manualBudgetMs = ARRIVAL_MANUAL_BUDGET_MS, closeOut } = {}) {
  const warnings = [];
  try {
    const trains = arrivedTrains ?? [];
    const saved = post ? readJson(file) : null;
    let onDisk = saved?.arrivals ?? {};
    if (post && trains.length) {
      const iso = new Date(now instanceof Date ? now.getTime() : Date.parse(now)).toISOString();
      const early = { ...onDisk };
      for (const t of trains) early[Number(t.number)] ??= { line: trainArrivalLine(t, null, { cars }), at: iso, notifiedAt: null, provisional: true };
      if (JSON.stringify(early) !== JSON.stringify(onDisk)) {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, JSON.stringify({ ...(saved ?? {}), arrivals: early }));
          onDisk = early;
        } catch (error) {
          warnings.push(`the arrivals were not saved before their manual readings (${reason(error)}); a signal stopped now loses their push`);
        }
      }
    }
    // Once the clock has run out no further reading starts: each is sync gh calls that would block the push.
    let timer;
    let outOfTime = false;
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => ((outOfTime = true), resolve(EXPIRED)), manualBudgetMs);
    });
    const arrived = [];
    try {
      for (const t of trains) {
        let manual = outOfTime ? EXPIRED : await Promise.race([Promise.resolve().then(() => manualImpl(t.number, { gh })).catch(() => null), expired]);
        if (manual === EXPIRED) {
          warnings.push(`#${t.number}'s manual steps were not read within ${Math.round(manualBudgetMs / 1000)} s: its arrival push goes without the mark`);
          manual = null;
        }
        arrived.push({ number: t.number, line: trainArrivalLine(t, manual, { cars }), manual });
      }
    } finally {
      clearTimeout(timer);
    }
    if (!post) {
      for (const a of arrived) warnings.push(`#${a.number} arrives: --post pushes, once: ${a.line}`);
      return warnings;
    }
    const p = arrivalPushes(arrived, { saved: onDisk, now });
    warnings.push(...p.said);
    const delivered = new Set();
    for (const x of p.pushes) {
      const pushed = notify(x.line);
      if (pushed === true) {
        delivered.add(x.number);
        warnings.push(`#${x.number}'s arrival pushed: ${x.line}`);
      } else if (pushed === PENDING_PUSH) warnings.push(`#${x.number}'s arrival: handed to the running conductor to push, pending its receipt; the next tick reads it: ${x.line}`);
      else if (pushed === null) {
        delivered.add(x.number);
        warnings.push(`#${x.number}'s arrival: ${PUSH_OFF}, not pushed and not retried: ${x.line}`);
      } else warnings.push(`#${x.number}'s arrival push reached no channel; the next tick tries again: ${x.line}`);
    }
    const arrivals = p.next(delivered);
    if (JSON.stringify(arrivals) !== JSON.stringify(onDisk)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...(saved ?? {}), arrivals }));
    }
    warnings.push(...(await closeOnArrival(arrived, { closeOut, gh })));
  } catch (error) {
    warnings.push(`the arrival push step failed (${reason(error)}); the next tick tries again`);
  }
  return warnings;
}
