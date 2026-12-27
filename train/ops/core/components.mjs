// @ts-check
/** #1865: what each component of an installation runs against the copy on main, judged once for the page's header, tw and the pane. No DOM, no node. */
import { hash } from './base.mjs';

/**
 * @typedef {{ name: string, label: string, version: string | null, applies: boolean, why?: string | null, differs?: boolean }} Reading
 *   applies false: this installation has no such component; differs: no version read, yet not the copy's
 * @typedef {Reading & { state: 'ok' | 'behind' | 'unreadable' | 'n/a' }} Component
 * @typedef {{ version: string | null, code: string | null }} Code
 * @typedef {{ key: string, version: string | null, sha: string | null, step: string | null, at: string | null, why: string, lines: string[], commands: string[], unfinished?: true }} Stop  unfinished: its way back failed too, so the machine is between two releases
 */

/**
 * A runner, its script (a path or a file), and its flags, each with at most one value: a version, a placeholder or a path, or
 * any word after a flag that takes one (--only machine-install), as prose after another flag is no value.
 */
const COMMAND = /\b(?:bash|sh|node|npx) [^\s,;()`'"]*[./][^\s,;()`'"]*(?: (?:--(?:only|set-state|take-job|fact|deployment|reviewer|tag|step) [\w.-]+|--?[\w-]+(?: (?:v?\d[\w.-]*|<[^>\s]+>|[\w.-]*\/[\w./-]*))?))*/g;

/** What an activation left unfinished: the line that says so, and its way back by hand. @param {any} u @param {string} said the failure's own reason, told already */
function unfinishedOf(u, said) {
  if (!u) return null;
  const at = `${u.version ?? 'a release'} (${String(u.sha ?? '?').slice(0, 8)})`;
  const why = u.why === said ? '' : ` (${u.why})`;
  return {
    line: `The way back to ${u.from?.version ?? 'the release before it'} failed too, after ${at} failed at its step ${u.step ?? 'unknown'}${why}: this machine is between the two until an activation ends.`,
    commands: Array.isArray(u.commands) ? u.commands.map(String) : [],
  };
}

/**
 * #2210: activation.json's failed activation, its reason word for word, each ❌ item a line and each command it names once, with the way
 * back of one left unfinished; null where none failed since the last that succeeded. `key` is the incident: the same failure tick after tick is one.
 * @param {any} record @returns {Stop | null}
 */
export function activationStop(record) {
  const f = record?.failed;
  if (typeof f?.why !== 'string' || !f.why.trim()) return null;
  const open = unfinishedOf(record.unfinished, f.why);
  const text = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : null);
  const lines = f.why.split(/\n|; (?=❌)/).map((/** @type {string} */ l) => l.trim()).filter(Boolean);
  const stop = { key: `${text(f.sha) ?? '?'}:${text(f.step) ?? '?'}:${hash(f.why)}`, version: text(f.version), sha: text(f.sha), step: text(f.step), at: text(f.at), why: f.why, lines, commands: [...new Set(f.why.match(COMMAND) ?? [])] };
  if (!open) return stop;
  return { ...stop, key: `${stop.key}:unfinished`, lines: [...lines, open.line], commands: [...new Set([...stop.commands, ...open.commands])], unfinished: true };
}

/** This page's server waits this long behind its copy for the hub's own restart, a minute apart (#1862), before the strip. */
export const STAYS_MS = 90_000;
export const SERVER_LABEL = "this project's Factory Center";
const HUB_LABEL = 'the hub';

/** A hub's /hub.json, or null where none answers. @param {any} hub @returns {Reading} */
export const hubReading = (hub) =>
  hub ? { name: 'hub', label: HUB_LABEL, version: typeof hub.version === 'string' ? hub.version : null, applies: true, why: 'version' in hub ? null : 'a hub older than its report of it' } : { name: 'hub', label: HUB_LABEL, version: null, applies: false, why: 'no hub answers' };

/** What the page reads now of its own server (/code.json) and of the hub (/hub.json), over the snapshot's. @param {any} served @param {any} hub @param {boolean} underHub */
export function liveReadings(served, hub, underHub) {
  /** @type {Reading[]} */
  const out = served ? [{ name: 'server', label: SERVER_LABEL, version: typeof served.version === 'string' ? served.version : null, applies: true }] : [];
  return hub || !underHub ? [...out, hub ? hubReading(hub) : { ...hubReading(null), why: 'this page is served by its own server' }] : out;
}

/** @param {Reading} r @param {string | null} reference @returns {Component['state']} */
function stateOf(r, reference) {
  if (!r.applies) return 'n/a';
  if (reference == null) return 'unreadable';
  if (r.version == null) return r.differs ? 'behind' : 'unreadable';
  return r.version === reference ? 'ok' : 'behind';
}

/** A live reading takes the place of the snapshot's of its name. @param {Reading[]} readings @param {Reading[]} live */
export function withLive(readings, live) {
  const named = new Map(live.map((r) => [r.name, r]));
  return [...readings.map((r) => named.get(r.name) ?? r), ...live.filter((r) => !readings.some((x) => x.name === r.name))];
}

const MARK = Object.freeze({ ok: '✓', behind: '⚠', unreadable: '⚠', 'n/a': '–' });

/** @param {Component} c */
function lineOf(c) {
  const why = c.why ? ` (${c.why})` : '';
  const said = c.state === 'n/a' ? `not applicable${why}` : (c.version ?? (c.state === 'behind' ? c.why : `not read${why}`));
  return `${MARK[c.state]} ${c.label}: ${said}`;
}

/**
 * The one judgement: the copy on main is the reference; an unread component is ⚠, never ✓; one not applicable is not counted.
 * @param {Reading[]} readings
 */
export function components(readings) {
  const reference = readings.find((r) => r.name === 'copy')?.version ?? null;
  const list = readings.map((r) => /** @type {Component} */ ({ ...r, state: stateOf(r, reference) }));
  const behind = list.filter((c) => c.state === 'behind' || c.state === 'unreadable').length;
  const mark = reference == null ? '⚠ the copy on main not read' : behind ? `⚠ ${behind} behind` : `✓ all on ${reference}`;
  return { reference, list, behind, mark, lines: list.map(lineOf) };
}

/** #2417: a word as a POSIX shell reads it back: bare where nothing in it is special, else single-quoted. @param {string} word */
export const shellWord = (word) => (/^[\w./@%+=:,-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

/** #2417: copy text a person pastes in any folder: the words, behind `cd <dir> &&` where they run in one. @param {string[]} argv @param {string | null} [dir] */
export const copyText = (argv, dir = null) => `${dir ? `cd ${shellWord(dir)} && ` : ''}${argv.map(shellWord).join(' ')}`;

/**
 * #2209: what moves each part to the copy on main, and who: the system on its own, or the person, by a command where one does it;
 * a command needs its folder, so the node side gives it (#2417).
 * @type {Readonly<Record<string, { by: 'you' | 'system', text: string, command: string | null }>>}
 */
export const MOVES = Object.freeze({
  checkout: { by: 'you', text: 'fast-forward it to main, in the primary checkout', command: null },
  dispatcher: { by: 'system', text: "its next tick with no train on its way activates main's release", command: null },
  server: { by: 'system', text: 'the hub restarts it on its new copy within a minute; Restart on the strip does it now', command: null },
  hub: { by: 'you', text: "as the machine's service it moves with the next activation, catch-up or rt upgrade here; one started by hand, stop it and start it again", command: null },
  watchdog: { by: 'system', text: "the dispatcher's next activation lays main's copy of it", command: null },
  mcp: { by: 'you', text: 'reconnect it (/mcp, then plugin:rational-trains:trains, Reconnect), which keeps the conversation; where the upgrade screen offers Finish update, it lists each session behind', command: null },
  plugin: { by: 'you', text: 'update it in every scope it is installed in, each in its own account and folder, then open a new session; Finish update, on the upgrade screen, does it after the checkout', command: null },
});

/** @typedef {{ name: string, label: string, version: string | null, by: 'you' | 'system', text: string, command: string | null }} Part */

/**
 * #2209: each part the mark counts behind, with what moves it; one not read says why instead. `commands`: a part's command with
 * its folder, which the node side gives (#2417). @param {Component[]} list @param {Record<string, string | null>} [commands] @returns {Part[]}
 */
export const partsBehind = (list, commands = {}) =>
  list
    .filter((c) => c.state === 'behind' || c.state === 'unreadable')
    .map((c) => {
      const move = c.state === 'behind' ? (MOVES[c.name] ?? { by: 'you', text: 'its own update', command: null }) : { by: /** @type {const} */ ('you'), text: `not read${c.why ? ` (${c.why})` : ''}`, command: null };
      return { name: c.name, label: c.label, version: c.version, ...move, ...(c.state === 'behind' && commands?.[c.name] ? { command: commands[c.name] } : {}) };
    });

/** @param {Part} p */
export const partLine = (p) => `⚠ ${p.label}${p.version ? ` on ${p.version}` : ''}: ${p.text}${p.command ? `: ${p.command}` : ''}`;

/** @param {Code} c */
const shortOf = (c) => `${c.version ?? 'no version'}${c.code ? ` (${c.code.slice(0, 8)})` : ''}`;

/** What this page's server runs beside its copy on disk, or null when they match or either is unread. @param {(Code & { copy?: Code }) | null} served */
export function serverGap(served) {
  const copy = served?.copy;
  if (!served || !copy || copy.code == null || served.code == null) return null;
  if (served.version === copy.version && served.code === copy.code) return null;
  const same = served.version === copy.version;
  return { running: same ? shortOf(served) : (served.version ?? 'no version'), copy: same ? shortOf(copy) : (copy.version ?? 'no version'), version: copy.version ?? 'its copy' };
}

/** #2210: a failed activation's strip, whole; its commands in the primary checkout `dir` (#2417). @param {Stop} activation @param {string | null | undefined} dir */
const stopStrip = (activation, dir) => ({
  key: `activation:${activation.key}${dir ? '' : ':no-folder'}`,
  text: `The activation of ${activation.version ?? 'the new release'} failed at its step ${activation.step ?? 'unknown'}; ${activation.unfinished ? 'this machine is between two releases. The next tick tries again, or run each command in turn to go back' : 'the release before it stays installed. Do what each line says, then the next tick tries again'}:`,
  button: null,
  lines: activation.lines,
  commands: dir ? activation.commands.map((c) => `cd ${shellWord(dir)} && ${c}`) : [],
  stays: /** @type {const} */ (true),
});

/**
 * The one strip due: a failed activation first, whole, while it stands (#2210); else never one this browser has shown before
 * (`seen`): this page's server still behind its copy past STAYS_MS, with the restart where a hub serves the page; else a
 * session's status MCP behind, with the upgrade screen that says what it needs (#2211), and no button. The
 * stop's commands run in the primary checkout `dir`, and none is offered to copy before it is read (#2417).
 * @param {{ gap: ReturnType<typeof serverGap>, since: number | null, now: number, hub: boolean, list: Component[], reference: string | null, seen: (key: string) => boolean, activation?: Stop | null, dir?: string | null }} o
 * @returns {{ key: string, text: string, button: string | null, lines?: string[], commands?: string[], stays?: true, upgrade?: true } | null}
 */
export function stripOf({ gap, since, now, hub, list, reference, seen, activation = null, dir }) {
  if (activation) return stopStrip(activation, dir);
  if (gap && since != null && now - since >= STAYS_MS) {
    const key = `server:${gap.running}>${gap.copy}`;
    if (!seen(key)) return { key, text: `This page's server runs ${gap.running}, its copy is ${gap.copy}${hub ? '.' : ': restart it where it runs.'}`, button: hub ? `Restart on ${gap.version}` : null };
  }
  for (const c of list.filter((x) => x.name === 'mcp' && x.state === 'behind')) {
    const key = `mcp:${c.version}>${reference}`;
    if (!seen(key)) return { key, text: `${c.label[0].toUpperCase()}${c.label.slice(1)} runs ${c.version}, the copy is ${reference}: the upgrade screen says what each session behind needs, a reconnect that keeps the conversation.`, button: null, upgrade: true };
  }
  return null;
}
