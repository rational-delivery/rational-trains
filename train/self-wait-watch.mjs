// The dispatcher's self-wait watch (#1586): a wait whose pgrep -f/pkill -f pattern matches its own shell, anywhere
// under a conductor's panes, said once on the train and pushed once as a block, every minute; never its command.
// It runs in a window of the train's tmux session, so it ends with the train's session.
import fs from 'node:fs';
import path from 'node:path';

import { settled } from './push-verdict.mjs';
import { sessionOf } from './arrival.mjs';
import { quote } from '../lib/command-result.mjs';
import { loopsOf, socketFor } from './conductor-pane.mjs';
import { readJson } from '../lib/files.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { utcMinute } from '../lib/time.mjs';
import { QUALITY_OFF, qualityOff } from '../quality/record.mjs';

export const WATCH_SECONDS = 60;
const WATCH_STALE_MS = 3 * WATCH_SECONDS * 1000;
export const watchFile = (c) => path.join(c.stateDir, 'self-wait-watch.json');

function writeWatch(c, value) {
  try {
    fs.mkdirSync(c.stateDir, { recursive: true });
    fs.writeFileSync(watchFile(c), JSON.stringify(value));
  } catch {
    // Unkept, a wait is said again at the next poll: noisy, never silent.
  }
}

const bodyOf = (n, loop, now) =>
  `⛔ **A wait that never ends, under #${n}'s conductor** (${utcMinute(now)}): pid ${loop.pid}, running for ${Math.floor(loop.seconds / 60)} min, in the conductor's shell or one of its lanes'. Its \`pgrep -f\`/\`pkill -f\` pattern matches the shell that runs it, so it finds itself and never ends (#1586). Its command is not repeated here, since it may carry credentials; \`${systemPrefix()}train/lane-watch.mjs --train ${n}\` names its lane and car. The session that runs it stops that task (\`TaskStop\`) and waits on a PID (\`wait <pid>\`, \`until ! kill -0 <pid>\`) or the line a script prints; the conductor asks a lane to (\`SendMessage\`). The dispatcher kills nothing.`;

const whatOf = (n, loop) => `a self-matching wait under #${n}'s conductor (pid ${loop.pid}, ${Math.floor(loop.seconds / 60)} min)`;

/** One loop said and pushed, each part not taken before; what is taken is kept. */
function tell(n, loop, was, { notify, say, now }) {
  const what = whatOf(n, loop);
  const commented = Boolean(was.commented || say(n, bodyOf(n, loop, now)));
  const pushed = Boolean(was.pushed || settled(notify(`⛔ BLOCK #${n}: ${what} never ends: its pgrep -f/pkill -f pattern matches its own shell. Its session stops that task (TaskStop) and waits on a PID.`, { kind: 'stall', severity: 'action' })));
  const step = commented && pushed ? `SAID and pushed ${what}` : `${what}: ${commented ? 'said' : 'not said'}, ${pushed ? 'pushed' : 'not pushed'} (the next poll tries again)`;
  return { mark: { commented, pushed }, step };
}

const trainsOwn = (c, n) => ((kept) => (kept?.train === n ? kept : {}))(readJson(watchFile(c), {}));

/** Each self-matching loop said (`say`, a comment on the train) and pushed once, whatever the pane does; its pid and age alone, never a kill. */
export function alertSelfWaits(c, n, { run, notify, say, dry = false, now = new Date() }) {
  const loops = loopsOf(c, run, n);
  if (loops == null) return null;
  const before = trainsOwn(c, n).said ?? {};
  const said = Object.fromEntries(loops.filter((l) => before[l.pid]).map((l) => [l.pid, before[l.pid]]));
  const due = loops.filter((l) => l.selfMatching && !(said[l.pid]?.commented && said[l.pid]?.pushed));
  if (dry) return due.map((l) => `would say and push ${whatOf(n, l)}`).join('; ') || null;
  const steps = due.map((loop) => {
    const told = tell(n, loop, said[loop.pid] ?? {}, { notify, say, now });
    said[loop.pid] = told.mark;
    return told.step;
  });
  writeWatch(c, { ...trainsOwn(c, n), train: n, said });
  return steps.join('; ') || null;
}

/** Its own window alone keeps the session open once the conductor's is gone, which would hide a dead conductor from the tick. */
function watchEnds(c, run, n, { files, replaced, pid }) {
  if (replaced) return 'another watch took over';
  if (fs.existsSync(files.paused)) return 'paused';
  if (readJson(files.lock)?.train !== n) return `the lock is not #${n}'s`;
  const panes = run(c.tmux, ['-L', socketFor(c, n), 'list-panes', '-s', '-t', `=${sessionOf(n)}`, '-F', '#{pane_pid}'], { timeout: 30_000 });
  if (panes.status !== 0) return `tmux ${sessionOf(n)} is gone`;
  return String(panes.stdout).split('\n').filter((l) => l.trim()).every((l) => Number(l) === pid) ? "the conductor's window is gone" : null;
}

/** Every minute while #n holds the lock and its tmux session lives; `files` the dispatcher's lock and pause. @returns {string} why it ended */
export function watchSelfWaits(c, n, { run, notify, say, log, files, now = () => new Date(), sleep, pid = process.pid, polls = Infinity }) {
  for (let k = 0; k < polls; k++) {
    const at = now();
    const kept = trainsOwn(c, n);
    const why = watchEnds(c, run, n, { files, replaced: k > 0 && kept.pid !== pid, pid });
    if (why) return why;
    writeWatch(c, { ...kept, train: n, pid, at: at.toISOString() });
    const said = alertSelfWaits(c, n, { run, notify, say, now: at });
    if (said) log(at, n, `self-wait watch: ${said}`);
    sleep(WATCH_SECONDS * 1000);
  }
  return `${polls} polls`;
}

/** The tick's part: a watch that polled in the last 3 minutes is left alone; else the tick reads once itself and starts one, `start` given. */
export function keepWatch(c, n, { run, notify, say, dry, now, start }) {
  const kept = readJson(watchFile(c));
  if (kept?.train === n && now.getTime() - Date.parse(kept.at ?? '') < WATCH_STALE_MS) return null;
  const said = alertSelfWaits(c, n, { run, notify, say, dry, now });
  if (dry || !start) return said;
  return [said, start(n) ? `self-wait watch started for #${n} (tmux window self-wait, every ${WATCH_SECONDS} s)` : `no self-wait watch for #${n}: its tmux window did not open`].filter(Boolean).join('; ');
}

/** The tick's own settings, never the tmux server's, which another client may have started. */
const KEPT_ENV = new Set(['HOME', 'PATH', 'USER', 'LOGNAME', 'RT_DEPLOYMENT', 'GH_REPO']);
const TICK_ONLY = new Set(['DISPATCH_TICK_LOCKED', 'DISPATCH_TICK_WAIT', 'DISPATCH_KICK']);

/** `script --watch <n>` in a window of the train's own tmux session, so it ends with that session; its output in the cron log. @returns {(n: number) => boolean} */
export const startWatch = (c, run, script) => (n) => {
  try {
    fs.mkdirSync(path.dirname(c.cronLog), { recursive: true });
  } catch {
    // tmux says it: the window starts, or the shell cannot write the log and it ends.
  }
  const env = Object.entries(c.env ?? {}).filter(([k, v]) => v != null && (KEPT_ENV.has(k) || (k.startsWith('DISPATCH_') && !TICK_ONLY.has(k))));
  if (qualityOff(c.env ?? {})) env.push([QUALITY_OFF, '1']);
  const line = `exec env ${env.map(([k, v]) => quote(`${k}=${v}`)).join(' ')} ${quote(process.execPath)} ${quote(script)} --watch ${Number(n)} >> ${quote(c.cronLog)} 2>&1`;
  return run(c.tmux, ['-L', socketFor(c, n), 'new-window', '-d', '-t', `=${sessionOf(n)}:`, '-n', 'self-wait', line], { timeout: 30_000 }).status === 0;
};
