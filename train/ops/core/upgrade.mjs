// @ts-check
/** #2209: the upgrade screen, installed → target, on update-changes.mjs --hop --json (#2208). No DOM, no node. */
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

/** #2541: whether the page reads again in seconds: while a step it shows runs, whatever the last answer said. @param {Read | null} read */
export const pollsOn = (read) => Boolean(read?.running) || Object.values(read?.runs ?? {}).some((r) => r.state === 'running');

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
