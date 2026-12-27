import { createHash } from 'node:crypto';
import { attachLine, sessionOf, socketsOf } from './arrival.mjs';
import { firstLine } from '../lib/command-result.mjs';
import { readJson, trainLock } from '../lib/files.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { selfMatchingWait, waitLoop } from '../lib/self-matching.mjs';

/** Per tick (its `c`): the socket each train's session was found on, so every later read, key and close goes there. */
const found = new WeakMap();

/** The lock's socket when it names train `n` and is one of this deployment's: an older dispatcher's train keeps its own. @param {{ deployment?: string | null, stateDir?: string }} c @param {number} n */
function lockSocket(c, n) {
  try {
    const held = readJson(trainLock(/** @type {string} */ (c.stateDir)));
    return Number(held?.train) === Number(n) && socketsOf(c.deployment ?? null).includes(held.socket) ? held.socket : null;
  } catch {
    return null;
  }
}

/** Where train-N's session is: as found this tick, else the lock's, else where a new one starts. @param {{ deployment?: string | null, stateDir?: string }} c @param {number} n */
export const socketFor = (c, n) => found.get(c)?.get(Number(n)) ?? lockSocket(c, n) ?? socketsOf(c.deployment ?? null)[0];

/** @param {object} c @param {number} n @param {string} socket */
const keep = (c, n, socket) => {
  if (!found.has(c)) found.set(c, new Map());
  found.get(c).set(Number(n), socket);
};

/** Counts only below Claude's input box (promptOf): a "1. No findings" in a report is no dialog. */
const PROMPT_LINE = /Enter to confirm|Esc to cancel|\(y\/n\)|Do you want to |❯ ?\d+\.|(^|[\s│])\d\.\s+(Yes|No)\b/;

const PROMPT_TAIL = 25;
/** Reaches past PROMPT_TAIL: a long command's first lines are above it. */
const DIALOG_LINES = 40;
const BOX_STATUS_LINES = 3;

/** On each of the deployment's sockets, the lock's first; null when tmux could not be asked and no socket said yes. */
export function sessionAlive(c, run, n) {
  let unknown = false;
  for (const socket of new Set([lockSocket(c, n), ...socketsOf(c.deployment ?? null)].filter(Boolean))) {
    // `=` asks for that exact name: plain `train-70` would also match `train-708`.
    const r = run(c.tmux, ['-L', socket, 'has-session', '-t', `=${sessionOf(n)}`], { timeout: 30_000 });
    if (r.error && r.status == null) unknown = true;
    else if (r.status === 0) {
      keep(c, n, socket);
      return true;
    }
  }
  return unknown ? null : false;
}

/** #1185: Claude Code's own notice, in the pane's last lines, that the session has no login. */
const LOGGED_OUT = /Not logged in · (?:Please run|Run) \/login/;
const LOGIN_LINES = 6;

const stands = (/** @type {number} */ n) => `#${n} says \`running\` and the lock stands, so nothing else starts.`;
const back = (/** @type {number} */ n) => `move #${n} back (\`node ${systemPrefix()}train/signal.mjs --set-state ${n} ready --force\`) and clear the lock (\`${systemPrefix()}train/dispatch.sh --unlock\`)`;

/**
 * A conductor whose pane says it has no login: the tick's line, the report's words and its key's own end, or null.
 * @param {{ deployment?: string | null }} c @param {number} n @param {string} text the pane @returns {{ line: string, text: string, key: string } | null}
 */
export function loggedOutSaid(c, n, text) {
  if (!LOGGED_OUT.test(text.split('\n').filter((l) => l.trim()).slice(-LOGIN_LINES).join('\n'))) return null;
  return {
    line: '❌ the conductor is not logged in to Claude (its pane reads "Not logged in")',
    key: ':login',
    text: `**#${n}'s conductor is not logged in to Claude** (its pane reads "Not logged in", #1185). ${stands(n)} Attach (\`${attachLine(n, c.deployment)}\`), sign in with /login there and give it \`стартуй #${n}\` again; or ${back(n)} once \`node ${systemPrefix()}train/deployment.mjs --check\` reads the Claude login ✅.`,
  };
}

/**
 * A start's check once its wait is over: its session gone, or its pane without a login; null when it is up.
 * @param {any} c @param {any} run @param {number} n @param {{ made: { status: number | null }, byHand: string }} o made: tmux's answer to the start
 * @returns {{ line: string, text: string, key: string } | null}
 */
export function startFailure(c, run, n, { made, byHand }) {
  if (sessionAlive(c, run, n) !== true) {
    const why = made.status === 0 ? 'its session ended at once' : `tmux: ${firstLine(made)}`;
    return { line: `the conductor did not start (${why})`, key: '', text: `**The dispatcher could not start #${n}'s conductor** (${why}). ${stands(n)} Start the conductor by hand (\`стартуй #${n}\`${byHand}), or ${back(n)} for the next tick to try again.` };
  }
  try {
    const pane = run(c.tmux, ['-L', socketFor(c, n), 'capture-pane', '-p', '-t', `=${sessionOf(n)}:`], { timeout: 30_000 });
    return pane.status === 0 ? loggedOutSaid(c, n, pane.stdout) : null;
  } catch {
    // The session is up: a pane that cannot be read holds the start back no more than an empty one.
    return null;
  }
}

/** Only sessions named exactly `train-N`, on either socket: a person's own session there is not the dispatcher's to judge. */
export function conductorSessions(c, run) {
  const trains = new Set();
  for (const socket of socketsOf(c.deployment ?? null)) {
    const r = run(c.tmux, ['-L', socket, 'list-sessions', '-F', '#{session_name}'], { timeout: 30_000 });
    if (r.status !== 0) {
      if (r.status != null && /no server running|error connecting to/.test(r.stderr)) continue;
      return null;
    }
    for (const name of String(r.stdout).split('\n')) {
      const n = Number(name.match(/^train-([1-9]\d*)$/)?.[1]);
      // The name must come back from the number unchanged: it is what the close names.
      if (!Number.isSafeInteger(n) || sessionOf(n) !== name || trains.has(n)) continue;
      trains.add(n);
      keep(c, n, socket);
    }
  }
  return [...trains].sort((a, b) => a - b);
}

/** tmux's `window_activity` (`session_activity` moves only with a client's keys); { why } when it cannot be told. */
export function silenceOf(c, run, n, now) {
  const r = run(c.tmux, ['-L', socketFor(c, n), 'list-windows', '-t', `=${sessionOf(n)}`, '-F', '#{window_activity} #{session_attached}'], { timeout: 30_000 });
  if (r.status !== 0) return { why: `tmux could not be asked about it (${firstLine(r)})` };
  const rows = String(r.stdout).split('\n').filter((l) => l.trim());
  if (!rows.length || !rows.every((l) => /^[1-9]\d* \d+$/.test(l))) return { why: `its last output could not be read (tmux said ${JSON.stringify(String(r.stdout).trim().slice(0, 60))})` };
  const cells = rows.map((l) => l.split(' ').map(Number));
  if (!cells.flat().every(Number.isSafeInteger)) return { why: 'its last output could not be read (a time out of range)' };
  // A time ahead of `now` (the signal ran for a while since the tick began) is no silence at all.
  return { seconds: Math.max(0, Math.floor(now.getTime() / 1000) - Math.max(...cells.map(([at]) => at))), attached: cells.some(([, clients]) => clients > 0) };
}

/** Never its command line, which can carry credentials: nothing it says leaves this function. */
export function loopsOf(c, run, n) {
  const found = [];
  const read = walkPanes(c, run, n, (p) => {
    // The outermost loop names it: the shells and the sleep under it are its own.
    // selfMatching reads the command as it runs; the command itself never leaves this function.
    if (!waitLoop(p.args)) return false;
    found.push({ pid: p.pid, seconds: p.seconds, selfMatching: selfMatchingWait(p.args) });
    return true;
  });
  return read ? found : null;
}

/** `ps`'s `etime`, `[[dd-]hh:]mm:ss`, in seconds; null when it is not one. @param {string} text */
export function etimeSeconds(text) {
  const m = String(text).match(/^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/);
  return m ? ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]) : null;
}

/** The rows of `ps -A -o pid=,ppid=,etime=,args=`, the one form GNU and BSD `ps` both print. @param {string} text */
export function psRows(text) {
  return String(text)
    .split('\n')
    .flatMap((line) => {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
      const seconds = m ? etimeSeconds(m[3]) : null;
      return m && seconds != null ? [{ pid: Number(m[1]), ppid: Number(m[2]), seconds, args: m[4] }] : [];
    });
}

/** `args` stays inside the visits: it can carry credentials. */
function walkPanes(c, run, n, visit) {
  const panes = run(c.tmux, ['-L', socketFor(c, n), 'list-panes', '-s', '-t', `=${sessionOf(n)}`, '-F', '#{pane_pid}'], { timeout: 30_000 });
  if (panes.status !== 0) return false;
  const roots = String(panes.stdout)
    .split('\n')
    .map((l) => Number(l.trim()))
    .filter((p) => Number.isSafeInteger(p) && p > 0);
  if (!roots.length) return false;
  const ps = run(c.ps, ['-A', '-o', 'pid=,ppid=,etime=,args='], { timeout: 30_000 });
  if (ps.status !== 0) return false;
  const children = new Map();
  for (const p of psRows(ps.stdout)) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const seen = new Set(roots);
  const queue = [...roots];
  while (queue.length) {
    for (const p of children.get(queue.shift()) ?? []) {
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      if (!visit(p)) queue.push(p.pid);
    }
  }
  return true;
}

const DOORBELL_ARGS = /dispatch\.(?:sh|mjs)['"\\]*\s+--doorbell[=\s]+(\d+)(?!\d)/;

/** Only the pid leaves this function, never a command line. */
export function doorbellOf(c, run, n) {
  let found = null;
  const read = walkPanes(c, run, n, (p) => {
    if (!found && Number(p.args.match(DOORBELL_ARGS)?.[1]) === Number(n)) found = { pid: p.pid };
    return false;
  });
  return read ? (found ?? false) : null;
}

/** Whole: whether it ends in "?" is read before any cut. */
const cleanLine = (l) => l.replace(/^[\s│┃|]+|[\s│┃|]+$/g, '').replace(/`/g, "'");
const LINE_MAX = 120;
const shortLine = (l) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX - 1).trimEnd()}…` : l);
const BOX_TOP = /^\s*╭/;
const WORDS = /[\p{L}\p{N}]/u;

const RULE = /^\s*[─━]{8,}/;
const POINTER = /^\s*❯(\s|$)/;
const CHOICE = /^\s*❯ ?\d+\./;
const OPTION = /^[\s│┃]*\d+\.\s/;

/** -1 when line i is not Claude's own input box; a dialog takes the box's place and has no rule under its options. */
function inputBoxEnd(lines, i) {
  const l = lines[i];
  if (!POINTER.test(l)) return -1;
  const close = lines.findIndex((x, j) => j > i && RULE.test(x));
  const closed = close > i;
  if (i > 0 && RULE.test(lines[i - 1])) return closed ? close + 1 : CHOICE.test(l) && OPTION.test(lines[i + 1] ?? '') ? -1 : i + 1;
  if (!/^❯(\s|$)/.test(l) || (CHOICE.test(l) && !closed)) return -1;
  return i === 0 && closed ? close + 1 : i + 1;
}

/** Only what is below the last input box counts; the box is found on the whole capture before the tail is cut. */
export function promptOf(text) {
  const p = promptAt(text);
  return p && { line: p.line, question: p.question };
}

/** #2517: a permission's own question, under the command it shows, before any prompt-like line of that command. @param {string[]} lines @param {number} from */
function dialogAt(lines, from) {
  const asks = lines.findLastIndex((_, i) => i >= from && noUnder(lines, i));
  return asks >= 0 ? asks : lines.findIndex((l, i) => i >= from && PROMPT_LINE.test(l));
}

/** `stand` hashes the dialog's own lines, never the text: a command may carry credentials. */
export function promptAt(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  let boxEnd = 0;
  lines.forEach((l, i) => {
    const end = inputBoxEnd(lines, i);
    if (end > boxEnd) boxEnd = end;
  });
  let from = Math.max(boxEnd, lines.length - PROMPT_TAIL);
  // A draft taller than the pane leaves its `❯` line in the history: a low rule with no prompt line below is the box's.
  const lastRule = lines.findLastIndex((l) => RULE.test(l));
  if (lastRule >= lines.length - 1 - BOX_STATUS_LINES && !lines.slice(lastRule + 1).some((l) => PROMPT_LINE.test(l))) from = Math.max(from, lastRule + 1);
  const at = dialogAt(lines, from);
  if (at < 0) return null;
  const line = cleanLine(lines[at]);
  let asked = -1;
  if (!/\?$/.test(line)) {
    for (let i = at - 1; i >= Math.max(from, at - 12); i--) {
      if (/\?$/.test(cleanLine(lines[i]))) {
        asked = i;
        break;
      }
    }
  }
  let top = asked >= 0 ? asked : at;
  if (asked < 0) for (let i = at - 1; i >= Math.max(boxEnd, at - DIALOG_LINES) && !RULE.test(lines[i]) && !BOX_TOP.test(lines[i]); i--) top = i;
  const stand = createHash('sha256').update(lines.slice(top, at + 1).map(cleanLine).join('\n')).digest('hex').slice(0, 16);
  const first = lines.slice(top, at + 1).map(cleanLine).find((l) => WORDS.test(l)) ?? line;
  return { line: shortLine(line), question: asked >= 0 ? shortLine(cleanLine(lines[asked])) : null, first: shortLine(first), stand, permission: asked < 0 ? permissionIn(lines, top, at) : null };
}

const WATCH_EVERY_MS = 5000;
/** #2308: reads in a row a screen stands before it counts as a dialog; a spinner never stands. */
const STANDS = { dialog: 2, still: 3 };

/**
 * #2308: a start's screen: `ready` once the session has begun (its input box, a call of its own, a permission prompt, which
 * watchPrompt answers No), `dialog` where promptAt finds one before that, `still` for any other text, which counts only once it
 * stands; `blank` with none. A command's body is never read for a dialog's first line.
 * @param {string} text the pane
 */
export function startupState(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  const p = promptAt(text);
  if (p?.permission || lines.some((l, i) => TOOL_CALL.test(l) || inputBoxEnd(lines, i) >= 0)) return { state: 'ready' };
  if (p) return { state: 'dialog', first: p.first, key: p.question ?? p.line, stand: p.stand };
  const words = lines.map(cleanLine).filter((l) => WORDS.test(l));
  if (!words.length) return { state: 'blank' };
  return { state: 'still', first: shortLine(words[0]), key: shortLine(words[0]), stand: createHash('sha256').update(words.join('\n')).digest('hex').slice(0, 16) };
}

/**
 * #2308: the dialog watchPrompt reads: promptAt's, else the start watch's own unfamiliar screen (`before`, its record) while it stands;
 * `kept` is what its record keeps through watchPrompt's own writes.
 * @param {string} text the pane @param {any} before the question the dispatcher keeps
 */
export function standingAt(text, before) {
  const p = promptAt(text);
  if (p || !before?.startup) return p;
  const s = startupState(text);
  return s.state === 'still' && s.stand === before.stand ? { line: before.key, question: null, first: before.key, stand: s.stand, permission: null, kept: { startup: true } } : null;
}

/** A train's conductor, watched as watchStart says. @param {any} c @param {any} run @param {number} n @param {{ sleep: (ms: number) => void, from: number, until: number }} o */
export const observeStart = (c, run, n, o) => watchStart(() => run(c.tmux, ['-L', socketFor(c, n), 'capture-pane', '-p', '-t', `=${sessionOf(n)}:`], { timeout: 30_000 }), o);

/**
 * #2308: Claude's side of a start's watch, from its first check (`from` ms after the launch) to `until`: `ready` at the input box,
 * `dialog` at a screen that stands without it, else `slow`, a pane it cannot read too. `at` is when it was read, in ms after the launch.
 * @param {() => { status: number | null, stdout: string }} capture @param {{ sleep: (ms: number) => void, from: number, until: number }} o
 */
export function watchStart(capture, { sleep, from, until }) {
  let last = null;
  let count = 0;
  for (let at = from; ; at += WATCH_EVERY_MS) {
    const pane = capture();
    if (pane.status !== 0) return { applicable: true, state: 'slow', at };
    const seen = startupState(pane.stdout);
    if (seen.state === 'ready') return { applicable: true, state: 'ready', at };
    count = seen.stand && seen.stand === last?.stand ? count + 1 : 1;
    if (count >= (STANDS[seen.state] ?? Infinity)) return { applicable: true, state: 'dialog', at, first: seen.first, key: seen.key, stand: seen.stand };
    if (at + WATCH_EVERY_MS > until) return { applicable: true, state: 'slow', at };
    last = seen;
    sleep(WATCH_EVERY_MS);
  }
}

const PERMISSION_QUESTION = /^Do you want to .+\?$/;
const OPTION_LINE = /^(?:❯\s*)?(\d)\.\s+(.*)$/;
const BASH_TITLE = /^Bash command\b/i;
const PROGRAM = /^[A-Za-z][\w.+-]*$/;
/** Any other program's second word is an argument (`echo <token>`), never kept. */
const SUBCOMMANDS = new Set(['git', 'gh', 'pnpm', 'npm', 'npx', 'yarn', 'gcloud', 'gsutil', 'bq', 'docker', 'kubectl', 'supabase', 'wrangler', 'cargo', 'tmux', 'systemctl', 'crontab']);
const SUBCOMMAND = /^[a-z][a-z-]*$/;
const TOOL_TITLE = /^(?:(?:Edit|Create|Write|Read|Delete|Overwrite) file|(?:Web )?fetch|Web search|Notebook edit|Tool use)$/i;
const QUESTION_HEAD = /^(Do you want to \w+)\b(.*)\?$/;

const OPTIONS_END = (/** @type {string} */ l) => RULE.test(l) || BOX_TOP.test(l) || PERMISSION_QUESTION.test(l);

/** The "No" of the options right under "Do you want to …?" at q, however far its options wrap; null without one. @param {string[]} lines @param {number} q */
function noUnder(lines, q) {
  if (!PERMISSION_QUESTION.test(cleanLine(lines[q] ?? '')) || !OPTION_LINE.test(cleanLine(lines[q + 1] ?? ''))) return null;
  for (let i = q + 1; i < lines.length && !OPTIONS_END(cleanLine(lines[i])); i++) {
    const m = cleanLine(lines[i]).match(OPTION_LINE);
    if (m && /^No\b/.test(m[2])) return { number: m[1], esc: /\(esc\)\s*$/i.test(m[2]) };
  }
  return null;
}

/** Null unless an option right under "Do you want to …?" begins with "No"; arguments and paths are never kept. */
function permissionIn(lines, top, q) {
  const no = noUnder(lines, q);
  if (!no) return null;
  const above = lines.slice(top, q).map(cleanLine).filter((l) => l && !BOX_TOP.test(l) && !RULE.test(l));
  const title = above[0] ?? null;
  let command = null;
  if (title && BASH_TITLE.test(title)) command = programOf(above[1]);
  else if (title && TOOL_TITLE.test(title)) command = title;
  const asked = cleanLine(lines[q]);
  const head = asked.match(QUESTION_HEAD);
  return { key: no.esc ? 'Escape' : no.number, command, question: head && head[2].trim() ? `${head[1]} …?` : asked };
}

const INTERPRETERS = new Set(['node', 'bash', 'sh', 'python3']);
const SCRIPT = /^[\w./-]{1,120}\.(?:m?js|sh|py)$/;

/** @param {string | undefined} text */
function programOf(text) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean);
  const named = PROGRAM.test(words[0] ?? '') ? [words[0]] : [];
  if (named.length && ((SUBCOMMANDS.has(words[0]) && SUBCOMMAND.test(words[1] ?? '')) || (INTERPRETERS.has(words[0]) && SCRIPT.test(words[1] ?? '')))) named.push(words[1]);
  return named.length ? `${named.join(' ')}${words.length > named.length ? ' …' : ''}` : null;
}

/** Claude Code 2.1.312's line under a call the classifier refused. */
const DENIED = /^\s*⎿\s+Denied by auto mode classifier\b/;
const NO_VERDICT = /^\s*⎿\s+Not run\b/;
const NO_REASON = /^The server-side auto mode classifier judged this action dangerous \(it gave no explanation\)$/;
const TOOL_CALL = /^\s*[●⏺]\s*([A-Z][\w-]*)\((.*)$/;
const BLOCK_START = /^\s*(?:[●⏺⎿❯✻]|[─━]{8,})/;
const GROUP = /^\s+(?:Ran|Read|Searched|Listed|Wrote|Edited|Fetched)\s+\d+\s/;
const CALL_LINES = 12;

/** `reason` null for a refusal that states none; `stand` hashes the lines, never the text. @param {string} text */
export function refusalAt(text) {
  if (promptAt(text)) return null;
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  const at = lines.findLastIndex((l) => DENIED.test(l) || NO_VERDICT.test(l));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && !BLOCK_START.test(lines[end]) && !GROUP.test(lines[end])) end++;
  if (lines.slice(end).some((l) => /^\s*⎿/.test(l) || TOOL_CALL.test(l) || GROUP.test(l))) return null;
  const said = lines.slice(at, end).map((l) => l.trim().replace(/^⎿\s*/, '')).join(' ');
  const noVerdict = NO_VERDICT.test(lines[at]);
  if (noVerdict && !/auto mode's check had no usable answer/.test(said)) return null;
  const stated = noVerdict ? null : said.split('∙').slice(1).map((p) => p.trim()).filter((p) => p && !/^see\b/.test(p)).join(' ∙ ');
  let call = -1;
  for (let i = at - 1; i >= Math.max(0, at - CALL_LINES) && call < 0; i--) {
    if (TOOL_CALL.test(lines[i])) call = i;
    else if (BLOCK_START.test(lines[i]) || GROUP.test(lines[i])) break;
  }
  const head = call >= 0 ? lines[call].match(TOOL_CALL) : null;
  const command = head ? (head[1] === 'Bash' ? programOf(head[2].replace(/\)$/, '')) : head[1]) : null;
  // Joined on spaces, so the pane's width (where a long command wraps) does not change it.
  const stand = createHash('sha256')
    .update([...(call >= 0 ? lines.slice(call, at) : []), said].map((l) => l.trim()).join(' '))
    .digest('hex')
    .slice(0, 16);
  return { command, reason: stated == null || NO_REASON.test(stated) ? null : stated || 'none shown', stand };
}
