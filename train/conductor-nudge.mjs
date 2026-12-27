// One line typed into the pane of a conductor that the usage limit stopped, or that waits on a loop of its own (#799,
// #839, #2712); docs/designs/train-dispatcher.md has the rules. It imports nothing from dispatch.mjs.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

import { sessionOf } from './arrival.mjs';
import { heartbeatFile } from './beat-file.mjs';
import { firstLine } from '../lib/command-result.mjs';
import { loopsOf, silenceOf, socketFor, standingAt } from './conductor-pane.mjs';
import { gateFor } from './conductor-start.mjs';
import { filesOf, readJson } from './dispatch-kick.mjs';
import { windowOf } from './gate-row.mjs';
import { utcMinute } from '../lib/time.mjs';

const LIMIT_SHOWN = /hit your (session|usage|weekly) limit|usage limit reached|session limit/i;
const DIALOG_SHOWN = /Do you want to|\(y\/n\)|❯ ?1\.|Esc to cancel|Enter to confirm/;

const latest = (...times) => Math.max(...times.map((t) => Date.parse(t ?? '')).filter(Number.isFinite));

function remember(c, patch) {
  const { state } = filesOf(c);
  try {
    fs.mkdirSync(c.stateDir, { recursive: true });
    fs.writeFileSync(state, JSON.stringify({ ...(readJson(state).value ?? {}), ...patch }));
  } catch {
    // Unremembered, a nudge is sent again at the next tick, and a window's WAIT is read again there.
  }
}

/** #2712: only a usage window's WAIT is kept, at the time its answer was read (#2742); any other answer leaves what is remembered. */
function rememberWindow(c, n, gate, { dry }) {
  const said = String(gate.stdout ?? '').match(/^GATE: (WAIT) \((.*)\)$/m);
  const window = windowOf(said?.[1], said?.[2]);
  if (window && !dry) remember(c, { windowWait: { train: n, at: new Date().toISOString(), window } });
}

/** The pane without the nudge's own words, at any width. @param {string} tail @param {string} text */
const paneMark = (tail, text) => createHash('sha256').update(tail.replace(/\s+/g, '').replaceAll(text.replace(/\s+/g, ''), '')).digest('hex').slice(0, 16);

/** #2742: this launch's last nudge, once its conductor answered it or nobody can tell; null while the pane still shows what it showed then. */
function answeredNudge(c, n, { lock, tail }) {
  const nudged = readJson(filesOf(c).state).value?.nudged;
  if (nudged?.train !== n || Date.parse(nudged.at) < latest(lock?.startedAt, lock?.resumedAt)) return null;
  return nudged.pane === paneMark(tail, String(nudged.text)) ? null : nudged;
}

/** The sign of a stop, `why` for the log, `what` for the comment, `text` for the pane; null with none. */
function signOf(c, run, n, { tail, beat, lock, minutes, answered, now }) {
  const text = `продолжай #${n}: окно сбросилось`;
  const what = 'the usage windows back above the reserve';
  // Once answered, only a later WAIT or a later loop is a new stop: the message, or the conductor's own words on it, can stay in the pane.
  if (!answered && LIMIT_SHOWN.test(tail)) return { text, what, why: 'the pane shows the limit' };
  const wait = readJson(filesOf(c).state).value?.windowWait;
  // One from before this launch, its last heartbeat or the nudge it answered says nothing of this silence.
  if (wait?.train === n && Date.parse(wait.at) > latest(beat?.at, lock?.startedAt, lock?.resumedAt, answered?.at)) {
    const why = `the gate said WAIT for the ${wait.window} window at ${utcMinute(wait.at)}`;
    return { text, what: `${what} (${why}, #2712)`, why };
  }
  // A loop alive under it counts as the limit does: a `pgrep -f` can find itself.
  const loop = (loopsOf(c, run, n) ?? []).find((l) => !answered || (l.pid !== answered.loop && now.getTime() - l.seconds * 1000 > Date.parse(answered.at)));
  if (!loop) return null;
  return { loop: loop.pid, text: `продолжай #${n}: ты ждёшь в цикле (pid ${loop.pid}), а панель молчит ${minutes} мин; проверь, не ждёт ли он сам себя`, what: `a wait loop alive in its shell (pid ${loop.pid}), the gate saying GO (#839)`, why: `a wait loop in its shell (pid ${loop.pid})` };
}

/** The line and its Enter; null once both are sent, else why not. */
function type(c, run, n, text) {
  const keys = (...k) => run(c.tmux, ['-L', socketFor(c, n), 'send-keys', '-t', `=${sessionOf(n)}:`, ...k], { timeout: 30_000 });
  const typed = keys('-l', text);
  const sent = typed.status === 0 ? keys('Enter') : typed;
  return sent.status === 0 ? null : `tmux: ${firstLine(sent)}`;
}

/** The pane's last lines, or `why` nothing may be typed there: an Enter into a question would answer it for a person. */
function paneOf(c, run, n, { lock, minutes }) {
  const shown = run(c.tmux, ['-L', socketFor(c, n), 'capture-pane', '-p', '-t', `=${sessionOf(n)}:`], { timeout: 30_000 });
  if (shown.status !== 0) return { why: `#${n} not nudged: its pane could not be read (${firstLine(shown)})` };
  const tail = String(shown.stdout).split('\n').filter((l) => l.trim()).slice(-40).join('\n');
  const asked = readJson(filesOf(c).state).value?.prompt;
  const before = asked?.train === n && asked.startedAt === lock?.startedAt ? asked : null;
  if (DIALOG_SHOWN.test(tail) || standingAt(shown.stdout, before)) return { why: `#${n} silent for ${minutes} min, not nudged: its pane shows a question waiting for a person` };
  return { tail };
}

/** The silence again, right before the send: a person who attached since is not typed over. */
function heldNow(c, run, n, now) {
  if (readJson(filesOf(c).paused).exists) return 'paused during this tick';
  const s = silenceOf(c, run, n, now);
  if (s.why) return s.why;
  return s.attached || s.seconds < c.idleMinutes * 60 ? 'a person attached, or the pane wrote, during the tick' : null;
}

/** Minutes since the later of the heartbeat and the start; null while it is not stalled, or was nudged within the hour. */
function quietFor(c, n, { beat, lock, now }) {
  const quiet = Math.floor((now.getTime() - latest(beat?.at, lock?.startedAt)) / 60_000);
  if (!Number.isFinite(quiet) || quiet < c.stalledMinutes) return null;
  const nudged = readJson(filesOf(c).state).value?.nudged;
  return nudged?.train === n && now.getTime() - Date.parse(nudged.at) < c.nudgeMinutes * 60_000 ? null : quiet;
}

/**
 * Never a restart: only with nobody attached, the pane silent, the gate at GO and no question on the pane. Whatever could
 * not be read nudges nothing. The gate is asked at every tick, stalled or not, for the window's WAIT it may remember.
 * @param {any} c @param {any} run @param {number} n @param {{ dry: boolean, now: Date, say: (body: string) => unknown }} o
 */
export function nudgeStalled(c, run, n, { dry, now, say }) {
  const lock = readJson(filesOf(c).lock).value;
  const gate = gateFor(c, run, n, lock?.account, 60_000);
  rememberWindow(c, n, gate, { dry });
  const beat = readJson(heartbeatFile(n, c.beatDir)).value;
  const quiet = quietFor(c, n, { beat, lock, now });
  if (quiet == null) return null;
  const s = silenceOf(c, run, n, now);
  if (s.why) return `#${n} not nudged: ${s.why}`;
  if (s.attached || s.seconds < c.idleMinutes * 60) return null;
  const minutes = Math.floor(s.seconds / 60);
  if (gate.status !== 0) return `#${n} silent for ${minutes} min, not nudged: the gate does not say GO yet (${firstLine(gate)})`;
  const pane = paneOf(c, run, n, { lock, minutes });
  if (pane.why) return pane.why;
  const answered = answeredNudge(c, n, { lock, tail: pane.tail });
  const sign = signOf(c, run, n, { tail: pane.tail, beat, lock, minutes, answered, now });
  if (!sign) return `#${n} silent for ${minutes} min, not nudged: no sign of the usage limit`;
  const said = `(no heartbeat for ${quiet} min, silent for ${minutes} min, ${sign.why}, the gate says GO)`;
  if (dry) return `would nudge #${n}'s conductor ${said}`;
  const held = heldNow(c, run, n, now) ?? type(c, run, n, sign.text);
  if (held) return `#${n} not nudged: ${held}`;
  remember(c, { nudged: { train: n, at: now.toISOString(), text: sign.text, loop: sign.loop, pane: paneMark(pane.tail, sign.text) } });
  say(`🔔 **The dispatcher nudged #${n}'s conductor** at ${utcMinute(now)}: no heartbeat for ${quiet} min, its pane silent for ${minutes} min, ${sign.what}. It sent \`${sign.text}\` into tmux \`${sessionOf(n)}\` (#799).`);
  return `NUDGED #${n}'s conductor ${said}`;
}
