#!/usr/bin/env node
// rational-trains/train/dispatch.sh --tick | --dry-run [<train>] [--health] | --status | --pause [reason] | --resume | --unlock
//   | --kick [<train>] [--wait] | --doorbell <train> | --watch <train> | --start <train> | --resume-train <train> | --install | --uninstall | --schedule
// Every 20 minutes from cron: the signal, and on 🟢 or 🚑 that train's conductor in tmux. It answers a permission prompt
// No, never Yes, and types nothing after it; docs/designs/train-dispatcher.md has the rules.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { attachLine, sessionOf, watchSaid } from './arrival.mjs';
import { boardOf, dependsOn, EXIT, headOf, kindRefusal, LIGHTS, notifyCmd, primeStatuses, readAll, readIssues } from './signal.mjs';
import { boards, portsAt, productRepo, valueOf, webOf } from '../lib/code-host/hosts.mjs';
import { hostHere, hostRunner } from './gh-bounded.mjs';
import { boardId } from './board-id.mjs';
import { planOrder } from '../quality/train-board.mjs';
// `config` is this file's own name for the tick's settings.
import { ownGitWords, takeOwnGit, WORDS_TAKEN } from '../lib/code-host/own-git.mjs';
import { config as deployment, repoOf } from '../lib/config.mjs';
import { carLines, configuredRoles, EFFORTS, overriddenSaid, refusalText, ROLE_ENV, ROLES, systemDefault, trainLines } from './settings.mjs';
import { accountOf, choiceOf, configDirOf, envWords, executorPrompt, executorSaid, keyFlags, lastSeen, newSession, onKey, onRelease, prepared, recoveryOf, remoteAccess, remoteSaid, resumeHint, resumeLost, resumeTrain, shellLine, startAfterLock, startByHand, startHeld, trainRoles } from './conductor-start.mjs';
import { checkPlan, ghVia, gitRepo, isStale, makeUpAtStart, notCheckedComment, planComment, planSummary } from './plan-check.mjs';
import { plannedTouches, rowsWithoutTouches, touchCells } from './release-queue.mjs';
import { headLine, lanesWhy, visibleLines, whatsNewRead } from './head-lines.mjs';
import { collaboratorsOf } from './night-hazards.mjs';
import { SOCKET } from '../lib/files.mjs';
import { utcMinute } from '../lib/time.mjs';
import { SETS } from '../lib/instructions.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { prompt } from '../lib/prompts.mjs';
import { productRoot, releasesDir, SYSTEM_FOLDER, systemPrefix } from '../lib/system-root.mjs';
import { systemAt } from '../lib/system-at.mjs';
import { presentAt } from './tripwire.mjs';
import { firstLine, quote, runner } from '../lib/command-result.mjs';
import { lockedMove } from './signal-journal.mjs';
import { agentStatus, install, masked, noSchedule, onMac, remoteName, scheduleLines, staleLine, taggedLines, uninstall } from './dispatch-cron.mjs';
import { linesOf, readSchedule } from '../lib/schedule.mjs';
import { conductorSessions, doorbellOf, loggedOutSaid, loopsOf, promptAt, promptOf, sessionAlive, silenceOf, socketFor, standingAt, startFailure } from './conductor-pane.mjs';
import { doorbell, doorbellCommand, ordinal, putReceipts, ringAndSay, ringForRetry } from './doorbell.mjs';
import { channelSaid, escalationSaid, offSaid, pushesStep, rememberPush, reportsNotTo, startNotice } from './conductor-push.mjs';
import { isHealthHold, PAUSED, underPauseLock } from './dispatch-pause.mjs';
import { trainEventRow } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { ingestLine } from './ingest.mjs';
import { autopilotNow, goSentence, kickGo } from './plan-digest.mjs';
import { startTick } from './kick-tick.mjs';
import { config, filesOf, kick, readJson } from './dispatch-kick.mjs';
import { launch } from './conductor-launch.mjs';
import { nudgeStalled } from './conductor-nudge.mjs';
import { rolesRow, writeSnapshot } from './snapshot.mjs';
import { forgetQuestion } from './question-wait.mjs';
import { heldNotice, noticeStep } from './update-changes.mjs';
import { reapStep } from './reap-step.mjs';
import { pointerStep } from '../lib/skill-pointers.mjs';
import { hookStep } from '../lib/session-hook-install.mjs';
import { conductorPlace } from './conductor-worktree.mjs';
import { isMain } from '../lib/main.mjs';
import { isFinished } from './train-states.mjs';
import { keepWatch, startWatch, watchSelfWaits } from './self-wait-watch.mjs';
import { loggedTick, retireStep } from './tick-reads.mjs';
import { exitIfObsolete } from '../lib/deployment-obsolete.mjs';
export { cronLine, installRefusal, ownLine, remoteName, staleLine, TAG, tagOf, taggedLines, withCronLine, withoutCronLine } from './dispatch-cron.mjs';
export { config, filesOf, KICK_WAIT_SECONDS, kick, kickEnv } from './dispatch-kick.mjs';

export { configuredRoles, doorbellOf, EFFORTS, lastSeen, loopsOf, promptOf, ROLE_ENV, ROLES, runner, sessionOf, SOCKET };
/** For it alone, never for another question that mentions auto mode. */
const AUTO_MODE_DIALOG = /^Teach auto mode about your environment\b/i;
export const PROMPT_MINUTES = Number(systemDefault('promptMinutes'));
export const LOOP_MINUTES = Number(systemDefault('loopMinutes'));

const OUTCOME_OF_EXIT = Object.fromEntries(Object.entries(EXIT).map(([k, v]) => [v, k]));

const sleepMs = (ms) => ms > 0 && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Line and exit code must agree, or it is `inconsistent` and starts nothing: a missed entry check exits 0 with no line. */
export function parseSignal(status, stdout) {
  const lines = String(stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const byExit = OUTCOME_OF_EXIT[status] ?? null;
  const bad = (why) => ({ outcome: 'inconsistent', train: null, light: '?', reason: `${why}: ${lines.join(' / ') || 'no line'}`.slice(0, 300) });
  if (lines.length !== 1) return bad(`exit ${status ?? 'none'} with ${lines.length} lines`);
  const [line] = lines;
  const m = line.match(/^#(\d+) (🟢|🔴|🚑) (green|red|ambulance): /u);
  if (m) {
    if (LIGHTS[m[3]] !== m[2] || byExit !== m[3]) return bad(`the line and exit ${status} disagree`);
    return { outcome: m[3], train: Number(m[1]), light: m[2], reason: line.slice(`#${m[1]} ${m[2]} `.length) };
  }
  // A busy path is the idle exit with a train running: nothing to start either.
  if (/^(idle|path busy): /.test(line) && byExit === 'idle') return { outcome: 'idle', train: null, light: 'idle', reason: line };
  if (/^signal unreadable: /.test(line) && byExit === 'error') return { outcome: 'error', train: null, light: '?', reason: line };
  return bad(`the line and exit ${status} disagree`);
}

function runSignal(c, run, { post, env = null }) {
  const r = run(c.signal[0], [...c.signal.slice(1), ...(post ? ['--post'] : [])], { timeout: 15 * 60_000, ...(env ? { env } : {}) });
  // The signal's warnings (`== …`) go on to the cron log, not to the one-line log.
  if (r.stderr) process.stderr.write(r.stderr.endsWith('\n') ? r.stderr : `${r.stderr}\n`);
  if (r.error && r.status == null) return { outcome: 'error', train: null, light: '?', reason: `signal unreadable: it did not run (${firstLine(r)})` };
  return parseSignal(r.status, r.stdout);
}

/** The `**State:**` line is the truth; `none` for no readable line, null when the issue could not be read. */
const trainState = (c, run, n) => readTrain(c, run, n)?.state ?? null;

/** The product's tracker, by the tick's own tool and time limits; `c.trainRepo` another product's (#670), `c.tracker` one that needs neither. @returns {import('../lib/code-host/port.mjs').IssueTracker} */
const trackerOf = (c, run) => c.tracker ?? portsAt(hostHere(), c.trainRepo ?? deployment().repo, { gh: ghVia(c.gh, run) }).tracker;

export function readTrain(c, run, n) {
  const r = trackerOf(c, run).issue(Number(n), ['body']);
  if (!r.ok || !r.value) return null;
  const body = r.value.body.trim();
  return { state: headOf(body).state ?? 'none', body };
}

const said = (state) => (state == null ? 'unreadable' : state === 'none' ? 'no **State:** line' : state);

/** Through a login shell for cron's missing PATH; the words are prompts/conductor/*.txt and hold no apostrophe. */
export const startedOn = (light) => (light === LIGHTS.ambulance ? '🚑' : light === LIGHTS.red ? 'red, by hand' : 'green');

/** Where the conductor reads its rules: git holds no file of a pinned release, so there they are the installed one's. @param {{ source?: string, home?: string }} c @param {readonly string[]} reads */
function rulesFrom(c, reads) {
  const inGit = `as origin/main has them (git show origin/main:${reads[0]} and so on)`;
  const cwd = c.source ?? productRoot();
  const sh = (cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  let at;
  try {
    at = systemAt((rev, file) => presentAt(sh, rev, file), 'origin/main', { home: c.home });
  } catch (error) {
    // The dispatcher's worktree is at origin/main, so with no pin there an unread main pins none.
    if (fs.existsSync(path.join(cwd, PIN_FILE))) throw error;
  }
  if (at?.kind !== 'pin') return inGit;
  // Each read throws where the release is not installed, or is damaged.
  for (const file of reads) at.text(`instructions/${path.basename(file)}`);
  return `as the release ${at.release} has them, which origin/main pins (git holds none of them: the files are in ${path.join(releasesDir(c.home), at.release, SYSTEM_FOLDER, 'instructions')}/)`;
}

export function conductorCommand(c, n, light, r = c.roles, base = null, account = null, place = null, session = null) {
  const on = startedOn(light);
  // CLAUDE.md loads none of the system's rules; read from origin/main: the primary checkout is stale on purpose.
  const reads = SETS.conductor.reads;
  const plan = base ? ` ${prompt('conductor/plan', { base: String(base), n: String(n) })}` : '';
  const carIdentity = c.carIdentity ? ` ${prompt('conductor/car-identity', { rt: systemPrefix() })}` : '';
  const values = { n: String(n), rt: systemPrefix(), light: String(light), on, conductorModel: r.conductorModel, conductorEffort: r.conductorEffort, subagentModel: r.subagentModel, developerEffort: r.developerEffort, reads: reads.join(', '), rulesFrom: rulesFrom(c, reads), doorbell: doorbellCommand(c, n), plan, carIdentity, executor: executorPrompt(n, r), autopilot: c.autopilot ?? autopilotNow(), push: channelSaid(c.env, systemPrefix()) };
  const start = prompt('conductor/start', values);
  const e = envWords(c, account);
  const git = ownGitWords({ env: c.env });
  return ['-L', c.socket, 'new-session', '-d', '-s', sessionOf(n), '-x', '200', '-y', '50', '-c', place?.dir ?? c.checkout, 'bash', '-lc', `${git.length ? WORDS_TAKEN : ''}${shellLine(c)}`, 'env', ...git, ...e.unset, `CLAUDE_CODE_SUBAGENT_MODEL=${r.subagentModel}`, ...e.set, `GH_REPO=${repoOf(c.env)}`, c.claude, ...keyFlags(c), ...(place?.flags ?? []), '--model', r.conductorModel, '--effort', r.conductorEffort, ...(onKey(c) ? [] : ['--remote-control', remoteName(n, c.deployment, c.systemName)]), '-n', `${remoteName(n, c.deployment, c.systemName)} conductor`, '--permission-mode', 'auto', ...(session ? ['--session-id', session] : []), start];
}

const lineOf = (r, role, name) => (r.from?.[role] ? ` (#${r.from[role]}'s **${name}:** line)` : '');
const rolesSaid = (r) => `the conductor on \`${r.conductorModel}\`${lineOf(r, 'conductorModel', 'Conductor model')} at \`${r.conductorEffort}\` effort, its subagents on \`${r.subagentModel}\`${lineOf(r, 'subagentModel', 'Developer model')}, developers asked for \`${r.developerEffort}\`${executorSaid(r, lineOf(r, 'developerModel', 'Developer model'))} (#832)`;
const levelsSaid = (r) => {
  const of = (role) => (r.from?.[role] ? `#${r.from[role]}'s line` : (r.levels?.[role] ?? 'system'));
  return `the conductor's model ${of('conductorModel')}, its effort ${of('conductorEffort')}, the subagents' model ${of('subagentModel')}, the developers' effort ${of('developerEffort')}`;
};

function comment(c, run, n, body) {
  return trackerOf(c, run).comment(Number(n), body).ok;
}

const FOOTER = `<sub>\`${systemPrefix()}train/dispatch.sh\` (#706); \`docs/designs/train-dispatcher.md\` has the rules.</sub>`;

/** Remembered only when a channel took it, so the next tick tries again: the comment is a channel that is always set. */
export function reportOnce(c, run, notify, key, n, text, { dry, now }) {
  const f = filesOf(c);
  const saved = readJson(f.state).value ?? {};
  if (saved.reported?.key === key) return `reported ${saved.reported.at}`;
  if (dry) return 'a tick would report it';
  const said = [comment(c, run, n, `⚠️ ${text}\n\n${FOOTER}`), notify(`Train dispatcher: ${text.replace(/\*\*|`/g, '')}`, { kind: 'report', notTo: n })];
  if (!said.some(Boolean)) return `reported nowhere (no channel took it${offSaid(said[1])}; the next tick tries again)`;
  try {
    fs.mkdirSync(c.stateDir, { recursive: true });
    fs.writeFileSync(f.state, JSON.stringify({ ...saved, reported: { key, at: now.toISOString() } }));
  } catch {
    // Unremembered, it is reported again next tick: noisy, never silent.
  }
  return 'reported';
}

export const logLine = (now, train, light, reason, action) => [now.toISOString().slice(0, 19) + 'Z', train == null ? '-' : `#${train}`, light ?? '-', reason ?? '-', action].map((x) => String(x).replace(/\s*\n\s*/g, ' ')).join(' | ');

export function writeLog(c, line) {
  try {
    fs.mkdirSync(path.dirname(c.log), { recursive: true });
    fs.appendFileSync(c.log, `${line}\n`);
  } catch (error) {
    process.stderr.write(`== ${c.log} was not written (${error.message})\n`);
  }
  return line;
}

/** A running train's lock: its conductor alive, its start not finished (#1990), resumed after a host restart (#2257), or stale. @param {any} c @param {any} run @param {any} notify @param {Record<string, any>} o */
function runningLock(c, run, notify, { t, alive, lock, dry, now, journal, boot, sleep }) {
  if (alive) return { blocked: true, running: t, startedAt: lock.startedAt ?? null, step: `#${t} is running, its conductor alive (tmux ${sessionOf(t)}): the lock holds` };
  if (lock.launched === false) return { blocked: true, step: `lock #${t} kept: #${t}'s start is not finished (no running row in the journal yet, no conductor launched); the next tick tries again` };
  const lost = resumeLost(c, run, { t, lock, dry, now, boot, sleep, journal, notify: reportsNotTo(notify, t), files: filesOf(c), say: (body) => comment(c, run, t, `${body}\n\n${FOOTER}`) });
  if ('step' in lost) return { blocked: true, step: lost.step };
  const text = `**The dispatcher's lock is stale:** #${t}'s conductor (tmux \`${sessionOf(t)}\` on \`${socketFor(c, t)}\`, started ${lock.startedAt ?? 'at an unknown time'}) is gone while #${t} is still \`running\`. ${lastSeen(c, t, lock, now)} ${lost.why} Nothing more was restarted and the lock was not replaced, so no train starts while it stands. ${resumeHint(c, t, lock, boot)}; when it has stopped for good, clear the lock with \`${systemPrefix()}train/dispatch.sh --unlock\`.`;
  const reported = reportOnce(c, run, notify, lost.key, t, text, { dry, now });
  forgetQuestion(c.stateDir, dry);
  return { blocked: true, step: `STALE lock #${t}: #${t} is running but tmux ${sessionOf(t)} is gone; ${reported}; not replaced` };
}

/** `blocked` means nothing starts this tick. */
function checkLock(c, run, notify, { dry, now, ...o }) {
  const f = filesOf(c);
  const lock = readJson(f.lock);
  if (!lock.exists) return { blocked: false, step: null };
  const t = Number(lock.value?.train);
  if (!lock.value || !Number.isInteger(t) || t <= 0) return { blocked: true, step: `the lock ${f.lock} is unreadable: nothing started (--status shows it, --unlock clears it)` };
  const alive = sessionAlive(c, run, t);
  if (alive == null) return { blocked: true, step: `lock #${t} kept: tmux could not be asked about ${sessionOf(t)}` };
  const state = trainState(c, run, t);
  if (state == null || state === 'none') return { blocked: true, step: `lock #${t} kept: #${t} has ${state == null ? 'a state that could not be read' : 'no **State:** line'}` };
  if (state === 'running') return runningLock(c, run, notify, { t, alive, lock: lock.value, dry, now, ...o });
  // A start that never moved its train (still ready) with its session open: hands off.
  if (alive && (state === 'ready' || state === 'draft')) return { blocked: true, step: `lock #${t} kept: #${t} is ${state} but tmux ${sessionOf(t)} is open` };
  if (!dry) {
    try {
      fs.unlinkSync(f.lock);
    } catch (error) {
      return { blocked: true, step: `lock #${t} could not be released (${error.message})` };
    }
  }
  return { blocked: false, freed: t, step: `lock #${t} ${dry ? 'would be released' : 'released'} (#${t} is ${state}${alive ? `; its tmux ${sessionOf(t)} is still open` : ''})` };
}

/** Only `kill-session -t =train-N`, on the socket its session was found on; whatever could not be read closes nothing. uninstall.mjs runs it too, `c.trainRepo` its product's (#670). */
export function closeFinished(c, run, { dry, now }) {
  const open = conductorSessions(c, run);
  if (open == null) return ['no conductor closed: tmux could not list the sessions'];
  const steps = [];
  for (const n of open) {
    const session = sessionOf(n);
    const state = trainState(c, run, n);
    if (!isFinished(state)) {
      // running, ready or draft: its conductor is at work, or about to be. Only what could not be judged is said.
      if (state == null || state === 'none') steps.push(`tmux ${session} left open: #${n} has ${state == null ? 'a state that could not be read' : 'no **State:** line'}`);
      continue;
    }
    // The silence is read last, right before the close: the train's state takes a network call.
    const s = silenceOf(c, run, n, now);
    if (s.why) {
      steps.push(`tmux ${session} left open: ${s.why}`);
      continue;
    }
    const minutes = Math.floor(s.seconds / 60);
    if (s.attached) {
      steps.push(`tmux ${session} left open (#${n} is ${state}, a client is attached)`);
      continue;
    }
    if (s.seconds < c.idleMinutes * 60) {
      steps.push(`tmux ${session} left open (#${n} is ${state}, its last output ${minutes} min ago: closed after ${c.idleMinutes} min of silence)`);
      continue;
    }
    if (dry) {
      steps.push(`would close tmux ${session} (#${n} is ${state}, silent for ${minutes} min)`);
      continue;
    }
    // The pause again, right before a close: one set while the signal ran stops this too.
    if (readJson(filesOf(c).paused).exists) {
      steps.push(`tmux ${session} left open: paused during this tick`);
      continue;
    }
    const killed = run(c.tmux, ['-L', socketFor(c, n), 'kill-session', '-t', `=${session}`], { timeout: 30_000 });
    steps.push(killed.status === 0 ? `CLOSED tmux ${session} (#${n} is ${state}, silent for ${minutes} min)` : `tmux ${session} not closed (tmux: ${firstLine(killed)})`);
  }
  return steps;
}

/** Said once, never a key, never a kill; never its command line, which may carry credentials. */
function watchLoop(c, run, n, { dry, now }) {
  const f = filesOf(c);
  const s = silenceOf(c, run, n, now);
  if (s.why) return null;
  const before = ((l) => (l?.train === n ? l : null))(readJson(f.state).value?.loop);
  const remember = (loop) => {
    if (dry) return;
    try {
      const saved = { ...(readJson(f.state).value ?? {}) };
      if (loop) saved.loop = loop;
      else delete saved.loop;
      fs.mkdirSync(c.stateDir, { recursive: true });
      fs.writeFileSync(f.state, JSON.stringify(saved));
    } catch {
      // Unremembered, the loop is said again next tick: noisy, never silent.
    }
  };
  // A pane at work is no stall: nothing to read, nothing to forget.
  if (s.seconds < c.loopMinutes * 60) return null;
  const loops = loopsOf(c, run, n)?.filter((l) => !l.selfMatching);
  if (loops == null) return null;
  if (!loops.length) {
    if (before) remember(null);
    return null;
  }
  const [loop] = loops;
  const minutes = Math.floor(s.seconds / 60);
  if (before?.pid === loop.pid && before.saidAt) return `#${n}'s conductor still silent on a wait loop (pid ${loop.pid}), said at ${before.saidAt}`;
  if (dry) return `would say #${n}'s conductor is silent for ${minutes} min on a wait loop (pid ${loop.pid})`;
  const body = `⏳ **#${n}'s conductor has been silent for ${minutes} min, waiting on a loop in its own shell** (${utcMinute(now)}): pid ${loop.pid}, running for ${Math.floor(loop.seconds / 60)} min. Its command is not repeated here, since it may carry credentials; on the machine, \`ps -o args= -p ${loop.pid}\` shows it.\n\nIf what it waits for has finished, the loop is the stall (#836 sat 27 minutes on one). This notice answers nothing, sends no key and kills nothing (#839); the #799 nudge may wake the conductor once the gate says GO. How to wait instead: on a PID (\`wait\`, \`kill -0 <pid>\`), a build id, or the line a script prints, never \`pgrep -f\` with a pattern from the same command (\`docs/designs/train-lanes.md\` §7).\n\n${FOOTER}`;
  if (!comment(c, run, n, body)) return `#${n}'s conductor silent for ${minutes} min on a wait loop (pid ${loop.pid}): said nowhere (the comment failed; the next tick tries again)`;
  remember({ train: n, pid: loop.pid, saidAt: now.toISOString() });
  return `SAID #${n}'s conductor is silent for ${minutes} min on a wait loop (pid ${loop.pid})`;
}

/** What the self-wait watch says and writes through: the train's comment with the footer, the dispatcher's log (#1586). */
const watchDeps = (c, run) => ({ say: (n, body) => comment(c, run, n, `${body}\n\n${FOOTER}`), log: (at, n, line) => writeLog(c, logLine(at, n, null, null, line)), files: filesOf(c) });

export const REFUSED_STAGE = 'permission_refused';

const ANSWER_SETTLE_MS = 2000;


/**
 * Answered No, never Yes, its one key only, and nothing typed after it: a lane's queued prompt can appear with its
 * pointer on "1. Yes". The reason goes to the conductor's doorbell.
 */
function answerNo(c, run, notify, n, p, { now, startedAt, minutes, sleep, journal }) {
  const f = filesOf(c);
  const s = silenceOf(c, run, n, now);
  if (s.why) return { not: `not answered No: ${s.why}` };
  if (s.attached) return { not: 'not answered No: a person is attached to the session' };
  if (readJson(f.paused).exists) return { step: `#${n}'s permission prompt not answered: paused during this tick` };
  const capture = () => run(c.tmux, ['-L', socketFor(c, n), 'capture-pane', '-p', '-t', `=${sessionOf(n)}:`], { timeout: 30_000 });
  const again = capture();
  const still = again.status === 0 ? promptAt(again.stdout) : null;
  if (!still?.permission || still.stand !== p.stand) return { step: `#${n}'s permission prompt changed during the tick: not answered, read again at the next tick` };
  const keyed = run(c.tmux, ['-L', socketFor(c, n), 'send-keys', '-t', `=${sessionOf(n)}:`, p.permission.key], { timeout: 30_000 });
  if (keyed.status !== 0) return { not: `the No could not be sent (tmux: ${firstLine(keyed)})` };
  sleep(ANSWER_SETTLE_MS);
  const after = capture();
  const left = after.status === 0 ? promptAt(after.stdout) : null;
  if (after.status !== 0) return { not: `the No was sent, and the pane could not be read after it (${firstLine(after)})` };
  if (left?.stand === p.stand) return { not: 'the No was sent, and the prompt still stands' };
  // No key after the No: another question already on the pane is the next tick's, read afresh.
  const queued = Boolean(left);

  const saved = readJson(f.state).value ?? {};
  const count = (saved.refused?.train === n && saved.refused.startedAt === startedAt ? Number(saved.refused.count) || 0 : 0) + 1;
  try {
    const next = { ...saved, refused: { train: n, startedAt, count, at: now.toISOString() } };
    delete next.prompt;
    fs.mkdirSync(c.stateDir, { recursive: true });
    fs.writeFileSync(f.state, JSON.stringify(next));
  } catch {
    // Unremembered, the next No in this run counts as a first: one push fewer, never one more No.
  }
  const what = p.permission.command ? `\`${p.permission.command}\`` : 'a command it does not name';
  const { told, note: doorbellNote } = ringAndSay(c, n, { startedAt, at: now.toISOString(), command: p.permission.command ?? null, question: p.permission.question, count }, () => doorbellOf(c, run, n));
  const pushed = count > 1 && notify(`Train dispatcher: #${n}'s conductor met another permission prompt after an earlier No in this run, and the dispatcher answered No again (the ${ordinal(count)} No in this run), for ${what.replace(/`/g, '"')}. Nothing waits for you: a Yes stays yours, a No is the dispatcher's.`, { kind: 'refused', pending: (id) => rememberPush(f.state, id, { what: `${ordinal(count)} No's push`, train: n }) });
  const body = `🚫 **The dispatcher answered No to a permission prompt** in #${n}'s pane (tmux \`${sessionOf(n)}\`, the conductor or one of its lanes) at ${utcMinute(now)}: \`${p.permission.question}\`, for ${what}, standing ${minutes} min. A Yes stays a person's act; a No is the dispatcher's (#1534). Nothing was typed after the No (#1561): Claude Code's own denial tells the session the call was refused${queued ? '; another question was already on the pane, and the next tick reads it afresh' : ''}. A lane's refused call goes back to the lane, which reports it to its conductor; a call of the conductor's own ends its turn, as that denial asks, and ${told}.\n\nThe ${ordinal(count)} No in this run of the conductor${count > 1 ? escalationSaid(pushed).said : ': no push'}. The command's arguments are not repeated here, since they may carry credentials.\n\n${FOOTER}`;
  const posted = comment(c, run, n, body);
  try {
    journal(trainEventRow({ train: n, stage: REFUSED_STAGE, key: `${startedAt ?? 'run'}:${p.stand}:${count}`, ts: now.toISOString(), detail: `${p.permission.command ?? 'a command'} · tmux ${sessionOf(n)} · No ${count} in this run`, source: 'dispatcher', recordedAt: now.toISOString() }));
  } catch {
    // A row that could not be made costs the answer nothing; the comment is the record.
  }
  const notes = ['nothing typed after it', doorbellNote, ...(queued ? ['another question already on the pane'] : []), ...(posted ? [] : ['the comment was not posted']), ...(count > 1 ? [escalationSaid(pushed).note] : [])];
  return { step: `ANSWERED No to #${n}'s permission prompt for ${what.replace(/`/g, '"')} (${minutes} min, No ${count} in this run): ${notes.join(', ')}` };
}

/** Said once and never answered, a permission prompt aside (answerNo); no key is ever sent from here. */
function watchPrompt(c, run, notify, n, { dry, now, startedAt = null, sleep = sleepMs, journal = () => {} }) {
  const f = filesOf(c);
  const shown = run(c.tmux, ['-L', socketFor(c, n), 'capture-pane', '-p', '-t', `=${sessionOf(n)}:`], { timeout: 30_000 });
  if (shown.status !== 0) return null;
  const out = loggedOutSaid(c, n, shown.stdout);
  if (out) return `${out.line}; ${reportOnce(c, run, notify, `${n}:${startedAt}${out.key}`, n, out.text, { dry, now })}`;
  const before = ((p) => (p?.train === n && p.startedAt === startedAt ? p : null))(readJson(f.state).value?.prompt);
  const remember = (prompt) => {
    if (dry) return;
    try {
      const saved = { ...(readJson(f.state).value ?? {}) };
      if (prompt) saved.prompt = prompt;
      else delete saved.prompt;
      fs.mkdirSync(c.stateDir, { recursive: true });
      fs.writeFileSync(f.state, JSON.stringify(saved));
    } catch {
      // Unremembered, a question is said again next tick: noisy, never silent.
    }
  };
  const p = standingAt(shown.stdout, before);
  if (!p) {
    if (before) remember(null);
    return null;
  }
  const key = p.question ?? p.line;
  const same = before?.key === key && before.stand === p.stand;
  if (same && before.saidAt) return `#${n}'s conductor still at a question ("${key}"), said at ${before.saidAt}`;
  const seenAt = same && Number.isFinite(Date.parse(before.seenAt)) ? before.seenAt : now.toISOString();
  const seen = { train: n, startedAt, key, stand: p.stand, seenAt, ...p.kept };
  const silence = silenceOf(c, run, n, now).seconds ?? 0;
  const stood = Math.max(silence, Math.floor((now.getTime() - Date.parse(seenAt)) / 1000));
  if (stood < c.promptMinutes * 60) {
    // Rewritten whenever the time read is not the one kept: a redrawing status line would never reach PROMPT_MINUTES.
    if (!same || seenAt !== before.seenAt) remember(seen);
    return null;
  }
  const minutes = Math.floor(stood / 60);
  const named = p.question ? `\`${p.question}\` (\`${p.line}\`)` : `\`${p.line}\``;
  // A permission prompt is answered No, never Yes; one the No could not close is said as any question.
  let not = null;
  if (p.permission) {
    const what = p.permission.command ? `"${p.permission.command}"` : 'a command it does not name';
    if (dry) return `would answer No to #${n}'s permission prompt for ${what} (${minutes} min), its one key and nothing after it`;
    const answered = answerNo(c, run, notify, n, p, { now, startedAt, minutes, sleep, journal });
    if (answered.step) return answered.step;
    not = answered.not;
  }
  if (dry) return `would say #${n}'s conductor is at a question for ${minutes} min: ${named.replace(/`/g, '"')}`;
  const autoMode = AUTO_MODE_DIALOG.test(p.question ?? '') ? ` For Claude Code's "Teach auto mode about your environment?", **Don't show again** is the lasting answer, and the owner's one machine-wide setting ([Train dispatcher](${webOf(productRepo()).file('docs/designs/train-dispatcher.md', 'main')})).` : '';
  const never = p.permission ? `the dispatcher answers a permission prompt No and never Yes (#1534), and this one is still open: ${not}` : 'the dispatcher never answers it (#832)';
  const body = `⏸️ **#${n}'s conductor is waiting at a question** (${utcMinute(now)}): its pane has shown ${named} for ${minutes} min. An unattended conductor stands there until a person answers, and ${never}. Answer it in the pane (\`${attachLine(n, c.deployment, socketFor(c, n))}\`) or from Remote Control "${remoteName(n, c.deployment, c.systemName)}".${autoMode}\n\n${FOOTER}`;
  const push = `Train dispatcher: #${n}'s conductor is waiting at a question for ${minutes} min: "${key}". ${p.permission ? `It is a permission prompt the dispatcher could not answer No (${not}).` : 'Nobody has answered it; the dispatcher never does.'}`;
  const said = [comment(c, run, n, body), notify(push, { kind: 'question' })];
  const asked = { ...seen, waits: true };
  if (!said.some(Boolean)) {
    remember(asked);
    return `#${n}'s conductor at a question for ${minutes} min ("${key}"): said nowhere (no channel took it${offSaid(said[1])}; the next tick tries again)`;
  }
  remember({ ...asked, saidAt: now.toISOString() });
  return `SAID #${n}'s conductor is at a question for ${minutes} min ("${key}"), ${p.permission ? not : 'not answered'}`;
}

/** Read here, where the dispatcher already reads the train's body: plan-check.mjs and plan-lint.mjs read none. */
export function planOf(body, train = null) {
  const depends = Object.fromEntries(dependsOn(body));
  return { train: train == null ? null : Number(train), baseline: baselineOf(body), version: headOf(body).version, touches: plannedTouches(body), order: planOrder(body), depends, cells: touchCells(body), noTouchesCell: rowsWithoutTouches(body) };
}

const CAR_FIELDS = /** @type {const} */ (['number', 'title', 'state', 'body', 'bodyRevision', 'milestone', 'labels']);

const lanesOf = (body) => Number(visibleLines(body).map(([, line]) => line.replace(/\*\*|__/g, '').match(/^\s*[-*+]\s+\[[ xX]\]\s+Lanes\s*:\s*(\d+)\b/i)?.[1]).find(Boolean)) || null;

/** Reads only; throws when the train, its cars or main cannot be read. Each call names the repository: cron starts the tick outside any checkout. */
export function makeUpOf(n, { gh = hostRunner, ports = undefined, repo, read = undefined }) {
  const boardNode = boardId({ gh });
  const { tracker, codeHost } = ports ?? portsAt(hostHere(), deployment().repo, { gh });
  const issue = valueOf(tracker.issue(Number(n), ['title', 'body', 'milestone']));
  if (!issue) throw new Error(`no issue #${n}`);
  const { body } = issue;
  const plan = planOf(body, n);
  const subs = valueOf(tracker.carsOf(Number(n), CAR_FIELDS));
  const subIssues = subs.map((s) => ({ number: s.number, open: s.state === 'OPEN' }));
  const others = plan.order.filter((c) => !subs.some((s) => s.number === c));
  const found = [...subs, ...(others.length ? valueOf(tracker.issuesOf(others, CAR_FIELDS)).map(valueOf) : [])].filter((x) => x != null);
  const numbers = [...new Set([...plan.order, ...subIssues.map((s) => s.number)])];
  const items = boardNode == null || !found.length ? null : boards.boardItems(gh, found.map((x) => x.number));
  if (boardNode == null) primeStatuses(numbers, { read });
  const cars = {};
  for (const { number: c, title, body: text, bodyRevision, state, labels, milestone } of found) {
    const lines = carLines(text, c);
    const board = boardOf({ number: c, projectItems: items?.get(c) }, boardNode, null, { read });
    cars[c] = { title, body: text, bodyRevision, open: state === 'OPEN', effort: lines.set.developerEffort ?? null, size: lines.set.size ?? null, refused: lines.refused, labels, milestone, onBoard: Boolean(board.itemId), status: board.Status ?? null };
  }
  const outside = [...new Set(Object.values(plan.depends).flat())].filter((x) => !numbers.includes(x) && x !== Number(n));
  // What changed under the cars is the start's re-read, never an item of the make-up.
  const check = checkPlan(plan, repo, { changed: false });
  return {
    train: Number(n),
    title: issue.title,
    head: { ...headOf(body), kindRefusal: kindRefusal(body, n), shortName: headLine(body, 'Short name'), manual: headLine(body, 'Manual'), refused: trainLines(body, n).refused },
    whatsNew: whatsNewRead(body),
    lanes: lanesOf(body),
    lanesWhy: lanesWhy(body),
    body,
    collaborators: collaboratorsOf(gh, deployment().repo, codeHost),
    milestone: issue.milestone,
    plan,
    subIssues,
    cars,
    outside: outside.length ? readIssues(outside, { gh, ports, board: boardNode, read }) : {},
    vehicles: readAll({ gh, tracker: ports?.tracker, board: boardNode, read }).trains.filter((t) => t.number !== Number(n)).map((t) => ({ number: t.number, state: t.state, kind: t.kind, version: t.version })),
    prs: valueOf(codeHost.prs({ state: 'open', own: true }, ['number', 'title', 'branch', 'draft'])).map(({ branch, draft, ...pr }) => ({ ...pr, headRefName: branch, isDraft: draft })),
    check,
    files: repo.files(check.head),
  };
}

/** Null with no such line, or a placeholder (`<sha>`). */
export function baselineOf(body) {
  for (const [, line] of visibleLines(body)) {
    const m = line.match(/^\s*(?:[*_]{1,2})?Baseline(?:[*_]{1,2})?\s*:(.*)$/i);
    if (!m) continue;
    const sha = m[1].match(/=\s*[`*_]*([0-9a-f]{7,40})\b/i)?.[1] ?? m[1].match(/(?:^|[\s`(])([0-9a-f]{7,40})(?=[`\s),.;]|$)/i)?.[1];
    return sha ? sha.toLowerCase() : null;
  }
  return null;
}

const planRepo = (c, run, dry, fetchFailed = null) => gitRepo({ git: (args) => run(c.git, ['-C', c.source, ...args], { timeout: 60_000 }), fetch: dry, fetchFailed });

/** A plan read from a main that was not fetched names no base. */
const fetchFailedOf = (note) => String(note ?? '').match(/\bgit fetch failed \((.*)\): ran the code at /)?.[1] ?? (/\bgit fetch failed\b/.test(String(note ?? '')) ? 'see the log' : null);

/** Never throws, never holds the train. */
export function planCheck(c, run, n, body, { dry = false, now = new Date(), repo = null } = {}) {
  try {
    const r = repo ?? planRepo(c, run, dry);
    const result = checkPlan(planOf(body, n), r, { now });
    // A main that was not fetched is said everywhere, and is no base for the train branch.
    const local = r.fetched && r.fetched !== 'yes' ? r.fetched : null;
    return { result, base: local ? null : result.head, summary: `${planSummary(result)}${local ? ` (${local})` : ''}`, comment: planComment(result, { local }), stale: isStale(result) };
  } catch (error) {
    const why = String(error?.message ?? error).split('\n')[0].slice(0, 160);
    return { result: null, base: null, summary: `plan not checked (${why.replace(/`/g, '').replace(/\|/g, '/')})`, comment: notCheckedComment(why), stale: false };
  }
}

export const makeUpOnStart = (c, run, n, { repo, read = makeUpOf }) => makeUpAtStart(n, { gh: ghVia(c.gh, run), run, repo, read, repoName: deployment().repo });

/**
 * Just before the move: a --pause during the signal's run stops this tick's start too, and a resumed start reads its
 * State line again (#2060), so an owner's move back since its first read stops it; the next lock check releases the lock.
 */
function lastStop(c, run, n, resume) {
  const p = readJson(filesOf(c).paused);
  if (p.exists) return `not started: paused during this tick${p.value?.at ? ` (since ${p.value.at}${p.value.reason ? `, ${p.value.reason}` : ''})` : ''}; nothing started`;
  const state = resume ? trainState(c, run, n) : 'running';
  return state === 'running' ? null : `not started: #${n} reads ${said(state)} now, not running: its owner moved it back while the start of ${resume.startedAt ?? 'an earlier tick'} was resumed, and nothing was launched`;
}

/** A start refused before the plan check leaves it out of `planned`, so a dry run checks that plan by itself. */
function start(c, run, notify, n, light, { dry, now, sleep, repo, planned = null, chosen = null, journal = (/** @type {unknown} */ _row) => {}, go, resume = null, boot }) {
  const f = filesOf(c);
  const train = readTrain(c, run, n);
  const state = train?.state ?? null;
  // The signal never offers a draft; checked anyway, on a fresh read. #1990: an unlaunched start finishes on `running` alone.
  if (state !== (resume ? 'running' : 'ready')) return resume ? null : `not started: #${n} reads ${said(state)}, not ready`;
  const alive = sessionAlive(c, run, n);
  if (alive !== false) return alive ? `not started: tmux ${sessionOf(n)} is already open (a conductor is never started twice)` : `not started: tmux could not be asked about ${sessionOf(n)}`;
  // A refused line stops the start, said once, and nothing is locked.
  const { roles, refused } = trainRoles(c, train.body, n);
  if (refused.length) {
    const why = refused.map(refusalText).join(' ');
    const text = `**The dispatcher did not start #${n}:** ${why}. #${n} stays \`ready\` and nothing is locked; the next tick starts it once the line is fixed.`;
    return `not started: ${refused.map((r) => `#${n}'s ${r.line} line says ${JSON.stringify(String(r.said).slice(0, 40))}, not allowed`).join('; ')}; ${reportOnce(c, run, notify, `${n}:settings:${refused.map((r) => `${r.key}=${r.said}`).join(',')}`, n, text, { dry, now })}`;
  }
  /** @type {{ account?: import('./conductor-start.mjs').Account | null, how?: string | null, stop?: string, wait?: string, said?: { access: string, step: string | null, lock: { account?: string, resume?: string }, push: string, byHand: string, comment: string } }} */
  const on = accountOf(c, run, n, chosen, roles.account);
  if (on.stop) return `not started: ${on.stop.replace(/\*\*|`/g, '')}; ${reportOnce(c, run, notify, `${n}:account:${roles.account}`, n, `**The dispatcher did not start #${n}:** ${on.stop}. #${n} stays \`ready\` and nothing is locked; the next tick starts it once the line or the account is fixed.`, { dry, now })}`;
  if (on.wait) return `not started: ${on.wait}`;
  // Before the lock: it reports, never holds the start.
  const plan = planCheck(c, run, n, train.body, { dry, now, repo: repo() });
  planned?.add(n);
  const place = conductorPlace(c, run, n, on.account, { dry, keyed: onKey(c) });
  if (place.stop) return `not started: ${place.stop}; ${reportOnce(c, run, notify, `${n}:worktree:${place.cause}`, n, `**The dispatcher did not start #${n}:** ${place.stop}. #${n} stays \`ready\` and nothing is locked; the next tick starts it once that folder is a clean, detached worktree of this repository, or is deleted, even while git still lists it (#432, #538).`, { dry, now })}`;
  const prep = prepared(c, on.account, { dry });
  let args;
  try {
    args = conductorCommand(c, n, light, roles, plan.base, on.account, place, newSession(dry));
  } catch (error) {
    // The report is a comment, which names no home path.
    const why = `its conductor's rules cannot be read (${error.message.replaceAll(`${c.home}/`, '~/')})`;
    return `not started: ${why}; ${reportOnce(c, run, notify, `${n}:rules`, n, `**The dispatcher did not start #${n}:** ${why}. No conductor was launched; the next tick starts it once that is put right.`, { dry, now })}`;
  }
  const acct = on.said;
  if (dry) return [`would ${resume ? 'finish the start of' : 'start'} #${n}: the lock, --set-state ${n} running, then ${[c.tmux, ...args].map(quote).join(' ')}`, `the roles from ${levelsSaid(roles)}`, acct.access, acct.step, plan.summary, ...place.steps, ...prep].filter(Boolean).join('; ');
  // A plan that could not be checked could not read main, which the make-up reads too.
  const madeUp = plan.result ? makeUpOnStart(c, run, n, { repo: repo() }) : null;

  const stopped = lastStop(c, run, n, resume);
  if (stopped) return stopped;

  const startedAt = now.toISOString(), remote = remoteAccess(c, n, on.account, startedAt);
  const held = `${JSON.stringify({ train: n, session: sessionOf(n), socket: c.socket, light, startedAt, ...acct.lock, remote, recovery: recoveryOf(c, on.account, args, boot) })}\n`;
  const moved = lockedMove({ file: f.lock, held, resume, n, move: () => run(c.signal[0], [...c.signal.slice(1), '--set-state', String(n), 'running'], { timeout: 5 * 60_000 }), lineNow: () => trainState(c, run, n), report: (text) => reportOnce(c, run, notify, `${n}:${startedAt}:unlaunched`, n, text, { dry, now }) });
  if (!moved.go) return moved.line;
  const notes = moved.notes;

  const made = launch(c, run, { n, args, timeout: 30_000 });
  sleep(c.startCheckMs);
  const failed = startFailure(c, run, n, { made, byHand: acct.byHand });
  if (failed) return `${failed.line}; ${reportOnce(c, run, notify, `${n}:${startedAt}${failed.key}`, n, failed.text, { dry, now })}; the lock stays`;
  if (made.status !== 0) notes.push(`tmux said ${firstLine(made)}, but the session is up`);
  notes.push(...made.said);

  // The dispatcher's own start notice: Claude Code can suppress the conductor's push in a fresh tmux session.
  const pushed = notify(`#${n} started on ${startedOn(light)}: the dispatcher started its conductor at ${utcMinute(now)} (tmux ${sessionOf(n)}, Remote Control "${remoteName(n, c.deployment, c.systemName)}"${acct.push}). ${watchSaid(c, n).push}`, { kind: 'start', pending: (id) => rememberPush(f.state, id, { what: 'start notice', train: n }) });
  const { note: pushNote, notice } = startNotice(pushed);
  if (pushNote) notes.push(pushNote);

  const posted = comment(c, run, n, `🚦 **Started by the dispatcher** at ${utcMinute(now)} on ${light}: tmux \`${sessionOf(n)}\` (\`${attachLine(n, c.deployment)}\`), ${remoteSaid(remote)}, with the prompt \`стартуй #${n}\`.${goSentence(go)} ${notice}\n\n${watchSaid(c, n).comment}\n\nBy role: ${rolesSaid(roles)}. From: ${levelsSaid(roles)}.${acct.comment}${overriddenSaid(roles)}\n\n${place.context}\n\n${plan.comment}${madeUp ? `\n\n${madeUp.comment}` : ''}\n\n${FOOTER}`);
  journal(rolesRow(n, roles, startedAt));
  if (acct.step) notes.push(acct.step);
  if (!posted) notes.push('the start comment was not posted');
  notes.push(...prep, startHeld(c, run, n, { sleep, now, startedAt, file: f.state, report: (key, text) => reportOnce(c, run, notify, `${n}:${startedAt}${key}`, n, text, { dry, now }) }));
  return [`STARTED #${n} on ${light}: tmux ${sessionOf(n)}, the lock taken, #${n} running${onRelease(c.worktree)}`, acct.access, ...notes, plan.summary, ...place.steps].filter(Boolean).join('; ');
}

/** #1990: an unlaunched start is finished first, whatever the light: its train already reads running. */
function finishStart(c, run, notify, o) {
  const owed = readJson(filesOf(c).lock).value;
  if (owed?.launched !== false) return null;
  // #1990: a session someone else opened owns the train: the lock reads launched, so the stale rule covers it.
  if (sessionAlive(c, run, Number(owed.train)) && !o.dry) fs.writeFileSync(filesOf(c).lock, `${JSON.stringify({ ...owed, launched: undefined })}\n`);
  return start(c, run, notify, Number(owed.train), owed.light, { ...o, go: null, resume: owed });
}

export const HAND = { start, writeLog, logLine, planRepo, filesOf, notifyCmd, readTrain, sleep: sleepMs };

/**
 * `dry` reads everything and writes nothing; `hold` leaves the line to its caller (#2101); `stateOf` stands in for the journal's train states (#2102).
 * @param {{ [option: string]: any, stateOf?: (n: number) => string | null, hold?: boolean }} [o]
 */
export function tick({ c = config(), run = runner, now = new Date(), dry = false, health = false, notify = (m, about) => notifyCmd(m, { ...about, env: c.env }), sleep = sleepMs, note = null, train = null, repo = null, journal = () => {}, heard = () => {}, watch = null, stateOf, hold, boot } = {}) {
  const f = filesOf(c);
  const done = (train, light, reason, steps) => {
    const line = logLine(now, train, light, reason, [...steps, ...pushesStep({ stateFile: f.state, dir: c.stateDir, dry }), ...(note ? [note] : [])].filter(Boolean).join('; ') || 'nothing to start');
    heard({ at: now.toISOString(), train, light, reason, line });
    if (!dry && !hold) writeLog(c, line);
    return line;
  };

  const paused = readJson(f.paused);
  // #948: a dry run looks past the health check's own hold, or a hold would pass every check after it; #1046 L5: the health check's past any pause.
  if (paused.exists && !(dry && (health || isHealthHold(paused.value)))) {
    const p = paused.value ?? {};
    return done(null, null, null, [`paused${p.at ? ` since ${p.at}` : ''}${p.reason ? ` (${p.reason})` : ''}: nothing done${dry ? ' (a tick would do the same)' : ''}`, heldNotice(p, { root: c.source, gh: ghVia(c.gh, run), notify, state: f.state, now, dry, home: c.home, deployment: c.deployment })]);
  }

  const steps = [];
  // Before the signal: its gate then reads that account's windows.
  const chosen = choiceOf(c, run, steps);
  // One repository a tick: a dry run that checks two trains fetches main once.
  let checked = null;
  const planOn = () => (checked ??= repo ? repo(dry) : planRepo(c, run, dry, dry ? null : fetchFailedOf(note)));
  const planned = new Set();
  steps.push(finishStart(c, run, notify, { dry, now, sleep, repo: planOn, planned, chosen, journal, boot }));
  const sig = runSignal(c, run, { post: !dry, env: configDirOf(c, chosen?.account) });
  const lock = checkLock(c, run, notify, { dry, now, journal, boot, sleep });
  if (lock.step) steps.push(lock.step);
  if (lock.running) {
    // A fault here costs the tick nothing else.
    try {
      const asked = watchPrompt(c, run, notify, lock.running, { dry, now, startedAt: lock.startedAt, sleep, journal: dry ? () => {} : journal });
      if (asked) steps.push(asked);
    } catch (error) {
      steps.push(`no prompt check: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
    }
    // A fault here costs the tick nothing else.
    try {
      steps.push(...[keepWatch(c, lock.running, { ...watchDeps(c, run), run, notify, dry, now, start: watch }), watchLoop(c, run, lock.running, { dry, now })].filter(Boolean));
    } catch (error) {
      steps.push(`no loop check: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
    }
    // It never throws.
    steps.push(...[ringForRetry(c, run, notify, lock.running, { dry, now, startedAt: lock.startedAt, files: f, say: (body) => comment(c, run, lock.running, `${body}\n\n${FOOTER}`) })].filter(Boolean));
    // Woken, not restarted; a fault here costs the tick nothing else.
    try {
      const nudged = nudgeStalled(c, run, lock.running, { dry, now, say: (body) => comment(c, run, lock.running, `${body}\n\n${FOOTER}`) });
      if (nudged) steps.push(nudged);
    } catch (error) {
      steps.push(`no nudge: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
    }
  }
  // Before the start, so a session this tick opens is never among those it looks at; nothing here may cost the start.
  try {
    steps.push(...closeFinished(c, run, { dry, now }));
  } catch (error) {
    steps.push(`no conductor closed: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
  }
  if (sig.outcome === 'green' || sig.outcome === 'ambulance') {
    steps.push(...(lock.blocked ? [`#${sig.train} not started: the lock holds`] : startAfterLock(lock.freed, sig.train, { dry, kick: (why) => kick(c, { run, train: lock.freed, start: (script, env, log) => startTick(script, { ...env, DISPATCH_KICK: why }, log) }), start: () => start(c, run, notify, sig.train, sig.light, { dry, now, sleep, repo: planOn, planned, chosen, journal, go: sig.reason, boot }) })));
  }
  // A dry run checks the plan of a train it would not start too, so a stale plan is seen before its go.
  if (dry) {
    const others = [...new Set([sig.train, train].filter((x) => x != null).map(Number))].filter((n) => !planned.has(n));
    for (const n of others) {
      const t = readTrain(c, run, n);
      steps.push(t ? `#${n}'s ${planCheck(c, run, n, t.body, { dry, now, repo: planOn() }).summary}` : `#${n}'s plan not checked: the issue could not be read`);
    }
  }
  // After the start, which a slow read must never delay.
  return done(sig.train, sig.light, sig.reason, [...steps, ...retireStep(c, { dry, now, stateOf }), noticeStep({ root: c.source, gh: ghVia(c.gh, run), notify, state: f.state, now, dry, home: c.home, deployment: c.deployment }), reapStep(c, run, { dry }), pointerStep(c, run, { dry }), hookStep(c, run, { dry })]);
}

export const TICK_FAILED = 70;

/** An unforeseen error still leaves the tick's `FAILED: …` line in dispatcher.log. */
export function runTick(options = {}) {
  const c = options.c ?? config();
  const now = options.now ?? new Date();
  // Sent by the caller after the tick: the tick itself is synchronous, and a write never decides anything in it.
  const rows = [];
  const journal = options.journal ?? ((row) => rows.push(row));
  try {
    if (options.env) {
      options.env.GH_REPO = repoOf(c.env);
      takeOwnGit({ env: options.env });
    }
    return { ok: true, line: tick({ ...options, c, now, journal }), error: null, rows };
  } catch (error) {
    const why = String(error?.message ?? error).split('\n')[0].slice(0, 160);
    const line = logLine(now, null, null, null, `FAILED: the tick stopped on an error (${why}); nothing after it ran, and ${c.cronLog} has the stack`);
    if (!options.dry && !options.hold) writeLog(c, line);
    return { ok: false, line, error, rows };
  }
}

export function pause(c, reason, { now = new Date() } = {}) {
  return underPauseLock(c.stateDir, (file) => {
    fs.writeFileSync(file, `${JSON.stringify({ at: now.toISOString(), reason: reason || null })}\n`);
    return writeLog(c, logLine(now, null, null, 'by hand', `PAUSED${reason ? `: ${reason}` : ''}`));
  });
}

export function resume(c, { now = new Date() } = {}) {
  return underPauseLock(c.stateDir, (file) => {
    if (!fs.existsSync(file)) return 'not paused';
    fs.rmSync(file, { force: true });
    return writeLog(c, logLine(now, null, null, 'by hand', 'RESUMED'));
  });
}

/** Refused while its conductor's session is open. */
export function unlock(c, run, { now = new Date() } = {}) {
  const f = filesOf(c);
  const lock = readJson(f.lock);
  if (!lock.exists) return { ok: true, text: 'no lock' };
  const t = Number(lock.value?.train);
  if (Number.isInteger(t) && t > 0 && sessionAlive(c, run, t) !== false) return { ok: false, text: `refused: tmux ${sessionOf(t)} is open (or tmux could not be asked): #${t}'s conductor may be alive` };
  fs.rmSync(f.lock, { force: true });
  const line = logLine(now, Number.isInteger(t) && t > 0 ? t : null, null, 'by hand', 'lock removed by hand (--unlock)');
  writeLog(c, line);
  return { ok: true, text: line };
}

export function status(c, run = runner) {
  const f = filesOf(c);
  const out = [];
  try {
    const tagged = taggedLines(readSchedule(c, run), c.deployment);
    out.push(tagged.length ? `== installed: ${onMac() ? agentStatus(c, run) : tagged.map(masked).join(' / ')}` : `== not installed (${onMac() ? `${noSchedule(c)}; ` : ''}the owner runs ${systemPrefix()}train/dispatch.sh --install)`);
    const stale = staleLine(c, tagged);
    if (stale) out.push(`!! ${stale}`);
  } catch (error) {
    out.push(`== the ${onMac() ? 'LaunchAgents' : 'crontab'} could not be read: ${error.message}`);
  }
  const p = readJson(f.paused);
  out.push(p.exists ? `== PAUSED since ${p.value?.at ?? '?'}${p.value?.reason ? ` (${p.value.reason})` : ''}; --resume to go on` : '== not paused');
  const lock = readJson(f.lock);
  if (!lock.exists) out.push('== no lock');
  else if (!lock.value) out.push(`== the lock ${f.lock} is unreadable`);
  else {
    const alive = sessionAlive(c, run, lock.value.train);
    out.push(`== lock: #${lock.value.train} since ${lock.value.startedAt} on ${lock.value.light ?? '?'}, tmux ${sessionOf(lock.value.train)} ${alive ? 'open' : alive === false ? 'GONE' : 'unknown'}`);
  }
  let tail = [];
  try {
    tail = linesOf(fs.readFileSync(c.log, 'utf8')).slice(-5);
  } catch {
    // No tick yet.
  }
  out.push(tail.length ? `== the last ticks (${c.log}):\n${tail.join('\n')}` : `== no tick logged yet (${c.log})`);
  return out.join('\n');
}

const USAGE = 'usage: dispatch.sh --tick | --dry-run [<train>] [--health] | --status | --pause [reason] | --resume | --unlock | --kick [<train>] [--wait] | --doorbell <train> | --watch <train> | --start <train> | --resume-train <train> | --install | --uninstall | --schedule\n';

// Run as a script, by any path: a symlink or a space in it must not turn a tick into a silent no-op.
if (isMain(import.meta.url)) {
  /** @type {{ tick?: boolean, 'dry-run'?: boolean, health?: boolean, status?: boolean, pause?: boolean, resume?: boolean, unlock?: boolean, kick?: boolean, doorbell?: boolean, watch?: boolean, start?: boolean, 'resume-train'?: boolean, install?: boolean, uninstall?: boolean, schedule?: boolean, wait?: boolean, note?: string }} */
  let a;
  let positionals, last;
  const modes = ['tick', 'dry-run', 'status', 'pause', 'resume', 'unlock', 'kick', 'doorbell', 'watch', 'start', 'resume-train', 'install', 'uninstall', 'schedule'];
  try {
    ({ values: a, positionals } = parseArgs({ allowPositionals: true, options: { ...Object.fromEntries(modes.map((m) => [m, { type: 'boolean', default: false }])), health: { type: 'boolean', default: false }, wait: { type: 'boolean', default: false }, note: { type: 'string' } } }));
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}`);
    process.exit(64);
  }
  const chosen = modes.filter((m) => a[m]);
  // --doorbell takes exactly one train: one for no train would never ring.
  const numbered = a.kick || a['dry-run'] || a.doorbell || a.watch || a.start || a['resume-train'];
  const numberBad = numbered && (positionals.length > 1 || ((a.doorbell || a.watch || a.start || a['resume-train']) && !positionals.length) || (positionals.length === 1 && !/^[1-9]\d*$/.test(positionals[0])));
  if (chosen.length !== 1 || (positionals.length && !a.pause && !numbered) || numberBad || (a.note && !a.tick) || (a.health && !a['dry-run']) || (a.wait && !a.kick)) {
    process.stderr.write(USAGE);
    process.exit(64);
  }
  const c = config();
  if (a.tick) exitIfObsolete('tick', () => c.beatDir);
  try {
    if (a.tick || a['dry-run']) {
      const r = runTick({ c, env: process.env, watch: a.tick ? startWatch(c, runner, fileURLToPath(import.meta.url)) : null, dry: a['dry-run'], health: a.health, note: [a.tick ? await ingestLine({ paused: fs.existsSync(filesOf(c).paused) }) : null, a.note].filter(Boolean).join('; ') || null, train: a['dry-run'] && positionals.length ? Number(positionals[0]) : null, heard: (t) => (last = t), hold: a.tick });
      console.log((a.tick ? await loggedTick(c, r, { log: writeLog }) : r).line);
      // record() never throws, and a failed write only warns.
      if (a.tick && r.rows.length) await record({ train_events: r.rows });
      if (a.tick) await writeSnapshot({ by: 'dispatcher', tick: { ...last, ok: r.ok, line: r.line } });
      if (!r.ok) {
        process.stderr.write(`${r.error?.stack ?? r.error}\n`);
        process.exit(a.tick ? TICK_FAILED : 1);
      }
      // #1046 C4: the light `?` is a signal not read (`error`, `inconsistent`), no passing check; its reason, on the line, names the network or not.
      if (a.health && /** @type {{ light?: string } | undefined} */ (last)?.light === '?') process.exitCode = 1;
    } else if (a.pause) console.log(pause(c, positionals.join(' ')));
    else if (a.resume) console.log(resume(c));
    else if (a.unlock) {
      const r = unlock(c, runner);
      console.log(r.text);
      process.exit(r.ok ? 0 : 1);
    } else if (a.kick || a.start || a['resume-train']) {
      if (!a.kick) takeOwnGit();
      const train = positionals.length ? Number(positionals[0]) : null;
      const r = a.kick ? kickGo(train, () => kick(c, { train, wait: a.wait }), { env: c.env }) : a.start ? startByHand(c, Number(train), HAND) : await resumeTrain(c, Number(train), HAND, { notify: reportsNotTo((m, about) => notifyCmd(m, { ...about, env: c.env }), Number(train)) });
      console.log(r.text);
      process.exit(r.ok ? 0 : 1);
    } else if (a.doorbell) {
      const n = Number(positionals[0]);
      let read = [];
      console.log(doorbell(c, n, { lock: filesOf(c).lock, onOwner: (rings) => (read = rings) }));
      for (const put of await putReceipts(c, n, read, { lock: filesOf(c).lock })) if ('error' in put) console.error(`the read receipt was not put (${put.error}): the message stays rung, not read, in the journal`);
    } else if (a.watch) console.log(`== self-wait watch #${positionals[0]} ended: ${watchSelfWaits(c, Number(positionals[0]), { ...watchDeps(c, runner), run: runner, notify: (m, about) => notifyCmd(m, { ...about, env: c.env }), sleep: sleepMs })}`);
    else if (a.install) {
      takeOwnGit();
      console.log(install(c, runner, { stateOf: (n) => trainState(c, runner, n), settings: true, activate: (await import('./activate.mjs')).activate }));
    } else if (a.uninstall) console.log(uninstall(c));
    else console.log(chosen[0] === 'schedule' ? scheduleLines(c) : status(c));
  } catch (error) {
    console.log(`== ${error.message}`);
    process.exit(1);
  }
}
