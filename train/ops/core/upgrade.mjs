// @ts-check
/** #2209: the upgrade screen, installed → target, on update-changes.mjs --hop --json (#2208); where a release is installed, one button for the whole machine (#2677). No DOM, no node. */
import { shellWord } from './components.mjs';

/**
 * @typedef {import('../../update-changes.mjs').Hop} Hop
 * @typedef {import('./components.mjs').Stop} Stop
 * @typedef {import('./components.mjs').Part} Part
 * @typedef {{ to: string | null, state: 'running' | 'done' | 'refused', why: string | null, at: string }} Run
 * @typedef {'waiting' | Run['state']} State
 * @typedef {{ id: string, text: string, command: string | null, button: boolean, label?: string }} Step  label: a named button, its command shown to copy beside it
 * @typedef {Step & { state: State, why: string | null }} Row
 * @typedef {{ title: string, source: string | null, changelog: string | null, you: Row[], system: { id: string, text: string }[], new: { id: string, text: string, breaking: boolean }[], more: number, unread: string | null }} Upgrade
 */

export const STATE_SAID = Object.freeze({ waiting: 'waiting', running: 'running…', done: 'done', refused: 'refused' });

/** #2211: the one way to bring this machine up to date, and the parts it moves or lists. */
export const CATCH_UP = 'catch-up';
const CAUGHT = new Set(['checkout', 'server', 'mcp', 'plugin']);

/**
 * #2211, #2541: Finish update, which brings this machine to `to` (null: main's release); `command`, the copy text the node side builds with
 * its folder (#2417); `merges`: the copy's update still has a pull request to merge first.
 * @param {string} command @param {string | null} to @param {boolean} [merges] @returns {Step & { to: string | null }}
 */
export const catchUpStep = (command, to, merges = false) => ({
  id: CATCH_UP,
  text: `${merges ? 'After the pull request merges, press' : 'Press'} Finish update: it brings this checkout and the plugin to ${to ?? "main's release"} and lists each open session to reconnect; this page restarts`,
  command,
  button: true,
  label: 'Finish update',
  to,
});

const MARK = /^❌\s*/;

/** @param {string} s */
const upper = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;

/**
 * The failed activation's lines first, each refused with its line; a hop step whose command a line names takes its place.
 * @param {Stop | null} activation @param {Hop['you']} steps the hop's, those taken removed @param {(s: { id: string }) => { state: State, why: string | null }} ran
 * @returns {Row[]}
 */
function blockedBy(activation, steps, ran) {
  if (!activation) return [];
  const failed = `the activation of ${activation.version ?? 'the new release'} stopped at its step ${activation.step ?? 'unknown'}`;
  return activation.lines.map((line, i) => {
    const said = line.replace(MARK, '');
    const command = activation.commands.find((c) => line.includes(c)) ?? null;
    const at = command ? steps.findIndex((s) => s.command === command) : -1;
    const step = at < 0 ? { id: `activation:${i}`, text: `${command ? 'Run the command' : 'Do what this line says'}, then the next tick tries the activation again: ${said}`, command, button: false } : steps.splice(at, 1)[0];
    const r = ran(step);
    return { ...step, ...(r.state === 'waiting' ? { state: /** @type {State} */ ('refused'), why: at < 0 ? failed : `${failed}: ${said}` } : r) };
  });
}

/** @param {Part} p */
const partId = (p) => `part:${p.name}:${p.version ?? '-'}`;

/** @param {Part} p */
const partNews = (p) => ({ id: partId(p), text: `${upper(p.label)}${p.version ? ` runs ${p.version}` : ''}: ${p.text}` });

/** #2541: a part a person moves, said as what to do. @param {Part} p */
const partStep = (p) => ({ id: partId(p), text: `${p.version ? `Bring ${p.label} up to date, now on ${p.version}` : `Check ${p.label}`}: ${p.text}` });

/** @param {Hop | null} out @param {Stop | null} activation @param {number} parts */
const titleOf = (out, activation, parts) => (out ? `${out.from} → ${out.to}` : activation ? `${activation.version ?? 'The new release'}: its activation waits` : `${parts} part${parts === 1 ? '' : 's'} behind`);

/** @typedef {{ hop?: Hop | null, unread?: string | null, runs?: Record<string, Run>, running?: string | null, [more: string]: any }} Read GET /upgrade.json's answer, or why there was none */

/** #2541: what the page holds after an answer: one that failed or timed out says `unread` alone, so the last hop and its runs stay. @param {Read | null} was @param {Read} answer @returns {Read} */
export const readAfter = (was, answer) => ({ ...was, ...answer, hop: answer.hop ?? was?.hop ?? null });

/** #2541, #2677: whether the page reads again in seconds: while a step it shows, the machine's update or a session (#2678) runs, whatever the last answer said. @param {Read | null} read */
export const pollsOn = (read) => Boolean(read?.running) || Boolean(read?.machine && onItsWay(read.machine)) || Object.values(read?.machine?.run?.deployments ?? {}).some(inHand) || Object.values(read?.runs ?? {}).some((r) => r.state === 'running');

const NONE = Object.freeze({ you: [], system: [], new: [], more: 0, changelog: null, to: undefined });

/** #2417: a hop's or an activation's command, written for the primary checkout, behind its folder; none where the folder is not read. @param {Row} r @param {string | null | undefined} dir @returns {Row} */
const inFolder = (r, dir) => ({ ...r, command: r.command && dir ? `cd ${shellWord(dir)} && ${r.command}` : null });

/**
 * The screen, or null when nothing waits: no newer release, no activation waiting, no part behind. A button's run of this
 * hop's step gives it its state. The catch-up comes after the hop's steps while a release is out or a part it moves is behind,
 * and stands for the checkout's own row. `dir`: the primary checkout, which every command of the hop and the activation runs in.
 * @param {{ hop: Hop | null, unread?: string | null, activation?: Stop | null, parts?: Part[], runs?: Record<string, Run>, catchUp?: ReturnType<typeof catchUpStep> | null, dir?: string | null }} o
 * @returns {Upgrade | null}
 */
export function upgradeOf({ hop, unread = null, activation = null, parts = [], runs = {}, catchUp = null, dir }) {
  const out = hop && !hop.current ? hop : null;
  if (!out && !activation && !parts.length) return null;
  const h = out ?? NONE;
  const steps = [...h.you];
  /** @param {{ id: string }} s @returns {{ state: State, why: string | null }} */
  const ran = (s) => {
    const r = runs[s.id];
    return r && r.to === h.to ? { state: r.state, why: r.why } : { state: 'waiting', why: null };
  };
  const blocked = blockedBy(activation, steps, ran);
  const own = (/** @type {'you' | 'system'} */ by) => parts.filter((p) => p.by === by && !(out && p.name === 'dispatcher'));
  const caught = catchUp && (out || parts.some((p) => CAUGHT.has(p.name))) ? catchUp : null;
  const r = caught && runs[CATCH_UP];
  const catching = caught ? [{ id: caught.id, text: caught.text, command: caught.command, button: true, label: caught.label, ...(r && r.to === caught.to ? { state: r.state, why: r.why } : { state: /** @type {State} */ ('waiting'), why: null }) }] : [];
  return {
    title: titleOf(out, activation, parts.length),
    source: hop ? hop.source : null,
    changelog: h.changelog,
    you: [...[...blocked, ...steps.map((s) => ({ ...s, ...ran(s) }))].map((r) => inFolder(r, dir)), ...catching, ...own('you').filter((p) => !(caught && p.name === 'checkout')).map((p) => ({ ...partStep(p), command: p.command, button: false, state: /** @type {State} */ ('waiting'), why: null }))],
    system: [...h.system, ...own('system').map(partNews)],
    new: h.new,
    more: h.more,
    unread,
  };
}

/** #2677: the machine's own ids of POST /upgrade: rt upgrade --all, and the release it needs laid here first. */
export const ALL = 'all';
export const FETCH = 'fetch';

/**
 * @typedef {import('../../upgrade-record.mjs').Upgrade} RunRecord
 * @typedef {import('../../upgrade-record.mjs').Shown} Entry
 * @typedef {{ to: string, laid: boolean, own: string | null, run: RunRecord | null, start: { to: string, state: 'starting' | 'failed', why: string | null } | null,
 *   deployments: { id: string, version: string | null, behind: boolean }[], failure: string | null,
 *   owed: Step[], sessions: { said: string, needs: string, reconnect: boolean }[] | null, offered?: string[] }} Machine
 *   to: the newest release known here, laid: installed; own: this page's deployment; failure: why the last fetch laid nothing; owed: the steps of the hop its last run made; sessions: those on an older status MCP, null: not read; offered: the failed deployments a Claude session can take up here now (#2678)
 * @typedef {{ id: string, label: string, state: 'done' | Entry['state'] | 'ahead', said: string, url: string | null }} Stage  ahead: not begun
 * @typedef {{ id: string, from: string | null, to: string, state: Entry['state'], since: string, stages: Stage[], why: string | null, next: string | null, command: string | null, note: string | null, log: string | null, hand: boolean, session: { live: boolean, since: string, attach: string, said: string | null } | null }} Line
 *   hand: its button that hands it to a session; session: the one at work, or the last one's words
 * @typedef {{ id: string, text: string, command: string | null }} Left
 * @typedef {{ title: string, button: { id: string, label: string, busy: boolean, why: string | null, moves: { id: string, version: string | null }[] } | null, lines: Line[], finish: Row | null, left: Left[], itself: string[], reading: boolean,
 *   news: { version: string, rows: Upgrade['new'], more: number, changelog: string | null } | null, source: string | null, unread: string | null }} Screen
 */

/** The record's stages as a person follows them. @type {readonly { id: string, label: string, of: readonly (string | null)[] }[]} */
const STAGES = Object.freeze([
  { id: 'pull-request', label: 'Pull request', of: [null, 'trial', 'pull-request'] },
  { id: 'checks', label: 'Checks', of: ['checks'] },
  { id: 'merge', label: 'Merge', of: ['merge'] },
  { id: 'activation', label: 'Activation', of: ['activation'] },
  { id: 'machine', label: 'Finishing', of: ['node-link', 'journal-tables', 'journal-views', 'catch-up'] },
]);
/** The hop's steps the run does itself, and the parts Finish update moves. */
const RUN_DOES = new Set(['update', 'journal-tables', 'journal-views']);
const FINISHES = new Set(['checkout', 'plugin']);

/** Whether it waits for the owner's yes alone, and not for what a pull request needs from its owner. @param {Entry} e */
const waitsForMerge = (e) => e.state === 'waiting' && e.waits?.for === 'owner' && e.waits.what.startsWith('your merge');

/** What the stage an entry stands at says. @param {Entry} e */
function saidOf(e) {
  if (e.state === 'queued') return 'its turn comes next';
  if (e.state !== 'waiting' || !e.waits) return e.state;
  if (waitsForMerge(e)) return 'waiting for your merge';
  if (e.waits.for === 'owner') return 'waiting for you';
  return e.waits.for === 'run' ? `waiting for ${e.waits.what}` : 'waiting';
}

/** @param {Entry} e @returns {Stage[]} */
function stagesOf(e) {
  const at = e.state === 'updated' ? STAGES.length : STAGES.findIndex((s) => s.of.includes(e.stage));
  const link = e.pr ? { label: `Pull request #${e.pr.number}`, url: e.pr.url } : { url: null };
  return STAGES.map(({ id, label }, i) => {
    const own = { id, label, url: null, ...(id === 'pull-request' ? link : {}) };
    if (i !== at) return { ...own, state: i < at ? 'done' : 'ahead', said: i < at ? 'done' : '' };
    return { ...own, state: e.state, said: saidOf(e), url: waitsForMerge(e) ? (e.pr?.url ?? null) : own.url };
  });
}

/** Short of its end, with nothing of the owner's to wait for. */
const SHORT = new Set(['running', 'failed', 'stopped']);
/** Whether a session has this deployment's update in hand, which nothing else then runs (#2678): while it waits for a tick or a train too. @param {Entry | undefined} e */
export const inHand = (e) => Boolean(e?.session?.live && (SHORT.has(e.state) || e.waits?.for === 'run'));

/** @param {Entry} e @returns {Line['session']} */
function sessionOf(e) {
  if (!e.session || !(inHand(e) || (e.session.endedAt && ['failed', 'stopped'].includes(e.state)))) return null;
  const { live, since, attach, said } = e.session;
  return { live, since, attach, said };
}

/** A move's flags, as move-words.mjs has them, which this module cannot import. @type {Readonly<Record<import('../../upgrade-record.mjs').Move, string>>} */
export const MOVE_FLAGS = Object.freeze({ copy: '--unpin', pin: '--pin' });

/** @param {Entry} e */
function moveSaid(e) {
  if (e.state === 'stopped') return 'The move was cut short here. To go on with it, run:';
  if (e.state === 'failed') return 'To try the move again, run:';
  if (waitsForMerge(e)) return 'Merge the pull request, then run:';
  return e.waits?.for === 'run' ? 'The move does not go on by itself. Once that has ended, run:' : 'After that, run:';
}

/** What goes on with a begun move, which the button and the hub leave as it is (#2857). @param {string} id @param {Entry} e @param {import('../../upgrade-record.mjs').Move} move @returns {{ next: string | null, command: string | null }} */
function moveNext(id, e, move) {
  if (!['stopped', 'failed', 'waiting'].includes(e.state)) return { next: null, command: null };
  const own = `rt upgrade ${MOVE_FLAGS[move]} --deployment ${id}`;
  const first = waitsForMerge(e) || e.waits?.for === 'run' ? null : e.command;
  return first && first !== own ? { next: `Run this first, then go on with ${own}:`, command: first } : { next: moveSaid(e), command: own };
}

/** What goes on from here, and the command that does it without the button. @param {string} id @param {Entry} e @returns {{ next: string | null, command: string | null }} */
function nextOf(id, e) {
  const resume = `rt upgrade --deployment ${id}`;
  if (inHand(e)) return { next: null, command: null };
  if (e.move) return moveNext(id, e, e.move);
  if (e.state === 'stopped') return { next: 'The update was cut short here. Press the button to go on, or run:', command: resume };
  if (e.state === 'failed') return e.command && e.command !== resume ? { next: 'Run this first, then press the update button to go on:', command: e.command } : { next: 'Press the update button to try again, or run:', command: resume };
  if (e.state !== 'waiting') return { next: null, command: null };
  if (waitsForMerge(e)) return { next: 'Merge the pull request, then press the button to go on', command: null };
  if (e.waits?.for === 'run') return { next: e.by === 'person' ? 'It goes on by itself once that has ended' : 'Press the button to go on once that has ended', command: null };
  return { next: e.command === resume ? 'Then press the button to go on' : 'Do this first, then press the button to go on', command: e.command === resume ? null : e.command };
}

/**
 * #2677: a line a deployment, from the record alone. One updated to a release before the target is the last update's, told no more.
 * @param {Machine} machine @returns {Line[]}
 */
export function linesOf({ run, deployments, offered = [] }) {
  const behind = new Set(deployments.filter((d) => d.behind).map((d) => d.id));
  return Object.entries(run?.deployments ?? {}).filter(([id, e]) => e.state !== 'updated' || !behind.has(id)).map(([id, e]) => ({
    id, from: e.from, to: e.to, state: e.state, since: e.since, stages: stagesOf(e),
    why: ['waiting', 'failed'].includes(e.state) ? (e.why ?? (e.waits?.for === 'other' ? e.waits.what : null)) : null, ...nextOf(id, e), note: e.note, log: e.state === 'failed' ? e.log : null,
    hand: e.state === 'failed' && !inHand(e) && offered.includes(id), session: sessionOf(e),
  }));
}

/** The update that is on its way, its run on record or just started; null while none is. @param {Pick<Machine, 'run' | 'start'>} m @returns {{ to: string } | null} */
export const onItsWay = ({ run, start }) => (run?.live ? run : start?.state === 'starting' ? start : null);

/** The one button, or null with nothing to move. @param {Machine} m @param {Line[]} lines @param {Record<string, Run>} runs @returns {Screen['button']} */
function buttonOf(m, lines, runs) {
  const { to, laid, start } = m;
  const on = onItsWay(m);
  if (on) return { id: ALL, label: `Updating to ${on.to}…`, busy: true, why: null, moves: [] };
  const theirs = lines.filter((l) => l.session?.live).map((l) => l.id);
  const moves = m.deployments.filter((d) => d.behind && !theirs.includes(d.id)).map(({ id, version }) => ({ id, version }));
  const rest = lines.filter((l) => l.state !== 'updated');
  if (!moves.length && !rest.length) return null;
  if (laid) return { id: ALL, label: `Update to ${to}`, busy: !moves.length && rest.every((l) => theirs.includes(l.id)), why: start?.why ? `The last update did not start: ${start.why}` : null, moves };
  const fetch = runs[FETCH]?.to === to ? runs[FETCH] : null;
  const busy = fetch?.state === 'running';
  const why = fetch?.state === 'refused' ? fetch.why : m.failure;
  return { id: FETCH, label: busy ? `Fetching ${to}…` : `Fetch ${to}`, busy, why: !busy && why ? `It could not be fetched: ${why}` : null, moves };
}

/** What a person does about a part no button here moves. @param {Part} p @param {string | null} move the hub's, from a terminal @returns {Left} */
function leftOf(p, move) {
  if (p.name === 'hub' && p.version) return { id: partId(p), text: `The Factory Center's hub runs ${p.version}. Moving it ends this page's server, so run this in a terminal`, command: move };
  return { ...partStep(p), command: p.name === 'mcp' ? '/mcp' : p.command };
}

/** The parts' instructions, the sessions' each by its name and what it needs, where they are read. @param {Part[]} parts @param {Machine['sessions']} sessions @param {string | null} move @returns {Left[]} */
function partsLeft(parts, sessions, move) {
  const named = sessions && parts.some((p) => p.name === 'mcp') ? sessions : [];
  return [...parts.filter((p) => !(sessions && p.name === 'mcp')).map((p) => leftOf(p, move)), ...named.map((s) => ({ id: `session:${s.said}`, text: `The session ${s.said}: ${s.needs}`, command: s.reconnect ? '/mcp' : null }))];
}

/**
 * The parts behind once a run has ended with this page's deployment updated, or had nothing to do; none before, since the run moves
 * them. `reading`: the snapshot is older than the run's end, so what is behind is not known yet.
 * @param {Machine} m @param {Line[]} lines @param {Part[]} parts @param {string | null} at the snapshot's time @returns {{ behind: Part[], reading: boolean }}
 */
function leftBehind(m, lines, parts, at) {
  const mine = lines.find((l) => l.id === m.own);
  const owed = (mine && mine.state !== 'updated') || m.deployments.some((d) => d.id === m.own && d.behind);
  if (onItsWay(m) || owed) return { behind: [], reading: false };
  const reading = parts.length > 0 && Date.parse(at ?? '') < Date.parse(m.run?.endedAt ?? '');
  return { behind: reading ? [] : parts, reading };
}

/** Finish update, with its last run's result, while a part it moves is behind. @param {ReturnType<typeof catchUpStep> | null} catchUp @param {Part[]} behind @param {Record<string, Run>} runs @returns {Row | null} */
function finishOf(catchUp, behind, runs) {
  if (!catchUp || !behind.some((p) => FINISHES.has(p.name))) return null;
  const r = runs[CATCH_UP]?.to === catchUp.to ? runs[CATCH_UP] : null;
  return { ...catchUp, state: r?.state ?? 'waiting', why: r?.why ?? null };
}

/** What only a person does: a failed activation's lines, and the reviewed steps no run takes. @param {{ activation?: Stop | null, steps: Step[], dir: string | null | undefined }} o @returns {Left[]} */
export function stepsLeft({ activation = null, steps, dir }) {
  const waiting = { state: /** @type {State} */ ('waiting'), why: null };
  const rows = [...blockedBy(activation, [], () => waiting), ...steps.filter((s) => !RUN_DOES.has(s.id)).map((s) => ({ ...s, ...waiting }))];
  return rows.map((s) => inFolder(s, dir)).map(({ id, text, command }) => ({ id, text, command }));
}

/**
 * #2677: the screen where a release is installed: one button for every deployment here, a line for each from the run's record, and
 * then only what the run left. Null when nothing waits.
 * @param {{ machine: Machine, hop: Hop | null, unread?: string | null, activation?: Stop | null, parts?: Part[], partsAt?: string | null, runs?: Record<string, Run>, catchUp?: ReturnType<typeof catchUpStep> | null, dir?: string | null }} o
 * @returns {Screen | null}
 */
export function screenOf({ machine, hop, unread = null, activation = null, parts = [], partsAt = null, runs = {}, catchUp = null, dir }) {
  const lines = linesOf(machine);
  const button = buttonOf(machine, lines, runs);
  if (!button && !activation && !parts.length) return null;
  const on = onItsWay(machine);
  const out = hop && !hop.current ? hop : NONE;
  const { behind, reading } = leftBehind(machine, lines, parts, partsAt);
  const finish = finishOf(catchUp, behind, runs);
  const still = titleOf(null, activation, parts.length);
  return {
    title: on ? `Updating to ${on.to}` : button ? `Update to ${machine.to}` : still,
    button,
    lines,
    finish,
    left: [
      ...stepsLeft({ activation: on ? null : activation, steps: [...machine.owed, ...out.you], dir }),
      ...partsLeft(behind.filter((p) => p.by === 'you' && !(finish && FINISHES.has(p.name))), machine.sessions, catchUp?.command ?? null),
    ],
    itself: behind.filter((p) => p.by === 'system').map((p) => p.label),
    reading,
    news: out.to ? { version: out.to, rows: out.new, more: out.more, changelog: out.changelog } : null,
    source: hop && hop.source,
    unread,
  };
}
