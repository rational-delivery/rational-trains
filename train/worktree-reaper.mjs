#!/usr/bin/env node
// @ts-check
// node rational-trains/train/worktree-reaper.mjs [--apply] [--checkout DIR] [--no-inventory]: finished lanes' sandboxes and
// car worktrees, removed on positive evidence alone, and only with --apply and RT_WORKTREE_REAP_HOURS above 0, at 24 h at
// most with the free space under RT_DISK_FLOOR_GB (#1842); else a dry run, with the other places by size unless --no-inventory.
// One line per worktree, then the summary, with the worktrees' bytes and the volume's free space; a dry run's last line
// names who removes them (removalLine).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { firstLine, runner } from '../lib/command-result.mjs';
import { portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { sessionAlive } from './conductor-pane.mjs';
import { placesOf, taggedLines } from './dispatch-cron.mjs';
import { readSchedule } from '../lib/schedule.mjs';
import { hostHere, hostRunner } from './gh-bounded.mjs';
import { accountsOf } from './usage.mjs';
import { bytesSaid, freeOf, inventory, partSaid, sizeOf, underFloor } from './disk.mjs';
import { repoOf } from '../lib/config.mjs';
import { conductorsDir, readJson, stateDir } from '../lib/files.mjs';
import { processCwds } from '../lib/platform.mjs';
import { ENV_FILE, isMainModule, loadSettings, primaryCheckout } from '../lib/settings.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { worktreePrefix } from '../quality/sessions.mjs';

/** Inside the tick's REAP_TIMEOUT_MS (reap-step.mjs): a worktree not judged by then waits for the next run. */
const BUDGET_MS = 90_000;
/** A dry run's age while the setting is 0: the value it is meant to be turned on at; and the age under the disk floor (#1842). */
const DRY_HOURS = 24;
/** Past the tick's limit on purpose: a removal is never cut halfway by this run; a tick that ends first leaves git to finish. */
const REMOVE_TIMEOUT_MS = 600_000;
const HOUR_MS = 3_600_000;
const FINISHED = ['arrived', 'closed'];
export const SANDBOX = /^agent-([0-9a-f]{6,64})$/;
/** The lock Claude Code puts on its own sandbox, naming the process that holds it. */
const CLAUDE_LOCK = /^claude agent agent-([0-9a-f]{6,64}) \(pid (\d+) start \d+\)$/;
const USAGE = 'usage: node rational-trains/train/worktree-reaper.mjs [--apply] [--checkout DIR] [--no-inventory]';

/**
 * @typedef {{ path: string, head: string | null, branch: string | null, locked: string | null, prunable: boolean }} Worktree
 * @typedef {{ status: number | null, stdout: string, stderr: string, error: string | null }} Result
 * @typedef {(args: string[], opts?: { timeout?: number, env?: Record<string, string> }) => Result} Git
 * @typedef {{ keep: boolean, said: string, why?: string, id?: string | null }} Verdict
 * @typedef {{ git: Git, gh: import('../lib/code-host/hosts.mjs').Runner, cwds: () => import('../lib/platform.mjs').ProcessCwd[] | null,
 *   alive: (pid: number) => boolean, accounts: () => string[], repo: () => string, clock: () => number, session: (train: number) => boolean | null,
 *   free: (dir: string) => number | null }} Reader
 */

/** @param {string} why @param {string} [said] @returns {Verdict} */
const keep = (why, said = why) => ({ keep: true, why, said });
const hoursOf = (/** @type {number} */ ms) => Math.floor(ms / HOUR_MS);
const modeOf = (/** @type {boolean} */ apply, /** @type {boolean} */ off, /** @type {number} */ hours) => (apply ? `at ${hours} h` : `${off ? 'off: ' : ''}a dry run at ${hours} h`);
const firstOf = (/** @type {any} */ error) => String(error?.message ?? error).split('\n')[0];
const real = (/** @type {string} */ p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
/** @template T @param {() => T} read @returns {() => T} */
const once = (read) => {
  /** @type {{ value: T } | null} */
  let got = null;
  return () => (got ??= { value: read() }).value;
};
/** @param {string} dir @param {boolean} [dirs] */
const entries = (dir, dirs = false) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => !dirs || d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
};
const mtimeOf = (/** @type {string} */ file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

/** `git worktree list --porcelain -z`; its first entry is the primary checkout. @param {string} text @returns {Worktree[]} */
export function worktreesOf(text) {
  /** @type {Worktree[]} */
  const list = [];
  for (const field of String(text).split('\0')) {
    const [key, ...rest] = field.split(' ');
    const value = rest.join(' ');
    const w = list.at(-1);
    if (key === 'worktree') list.push({ path: value, head: null, branch: null, locked: null, prunable: false });
    else if (!w) continue;
    else if (key === 'HEAD') w.head = value;
    else if (key === 'branch') w.branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'locked') w.locked = value;
    else if (key === 'prunable') w.prunable = true;
  }
  return list;
}

/**
 * Each sandbox's transcript under every account's projects/, with its parent session's; a missing parent anywhere is null.
 * @param {string[]} accounts @returns {Map<string, { agent: number, session: number | null }>}
 */
export function transcriptsOf(accounts) {
  /** @type {Map<string, { agent: number, session: number | null }>} */
  const found = new Map();
  for (const projects of accounts.map((a) => path.join(a, 'projects'))) {
    for (const project of entries(projects, true)) {
      for (const session of entries(path.join(projects, project), true)) {
        const sub = path.join(projects, project, session, 'subagents');
        for (const file of entries(sub)) {
          const id = /^agent-(.+)\.jsonl$/.exec(file)?.[1];
          const agent = id ? mtimeOf(path.join(sub, file)) : null;
          if (id == null || agent == null) continue;
          const parent = mtimeOf(path.join(projects, project, `${session}.jsonl`));
          const was = found.get(id);
          found.set(id, { agent: Math.max(agent, was?.agent ?? 0), session: parent == null || (was && was.session == null) ? null : Math.max(parent, was?.session ?? 0) });
        }
      }
    }
  }
  return found;
}

/** The remote's advertised HEAD and train/* tips that are in this repository; no ref is fetched or pruned. @param {Git} git @param {string} primary */
function remoteTips(git, primary) {
  const r = git(['-C', primary, 'ls-remote', 'origin', 'HEAD', 'refs/heads/train/*'], { timeout: 30_000, env: { GIT_TERMINAL_PROMPT: '0' } });
  if (r.status !== 0) return { why: `git ls-remote origin failed (${firstLine(r)})` };
  const shas = [...new Set(r.stdout.split('\n').map((l) => l.split('\t')[0].trim()).filter((s) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(s)))];
  const tips = shas.filter((s) => git(['-C', primary, 'cat-file', '-e', `${s}^{commit}`]).status === 0);
  if (tips.length) return { tips };
  return { why: shas.length ? "none of the remote's tips is in this repository (nothing here fetches)" : 'the remote advertises no HEAD and no train branch' };
}

/** @typedef {{ reader: Pick<Reader, 'git'>, primary: string, tips: () => ({ tips: string[] } | { why: string }), cwds: () => import('../lib/platform.mjs').ProcessCwd[] | null }} Guard */
/** @typedef {Guard & { reader: Reader, hours: number, now: number, transcripts: () => ({ map: Map<string, { agent: number, session: number | null }> } | { why: string }), conductors: string | null, snapshot: () => any, all: Worktree[] }} Ctx */

/** Each read once, on first need. @param {Git} git @param {string} primary @param {() => import('../lib/platform.mjs').ProcessCwd[] | null} cwds @returns {Guard} */
export const guardOf = (git, primary, cwds) => ({ reader: { git }, primary, tips: once(() => remoteTips(git, primary)), cwds: once(cwds) });

/** @param {string | null} sha @param {Guard} ctx @returns {Verdict | null} */
function unreachable(sha, ctx) {
  const t = ctx.tips();
  if ('why' in t) return keep('remote unread', t.why);
  const r = sha ? ctx.reader.git(['-C', ctx.primary, 'rev-list', '--count', sha, '--not', ...t.tips]) : null;
  const count = r?.status === 0 ? r.stdout.trim() : '';
  if (!/^\d+$/.test(count)) return keep('HEAD unread', `its HEAD could not be read against the remote (${r ? firstLine(r) : 'no HEAD'})`);
  return count === '0' ? null : keep('not on the remote', `${count} commit(s) of its HEAD are on no branch the remote advertises (HEAD, train/*)`);
}

/** @param {string} at @param {import('../lib/platform.mjs').ProcessCwd[] | null} cwds @returns {Verdict | null} */
function busy(at, cwds) {
  if (cwds == null) return keep('processes unread', "the processes' working directories could not be read");
  const inside = cwds.find((p) => p.cwd === at || p.cwd.startsWith(at + path.sep));
  return inside ? keep('a process inside', `process ${inside.pid} works inside it`) : null;
}

/** @param {string} id @param {Ctx} ctx @returns {Verdict} */
function sandboxFinished(id, ctx) {
  const all = ctx.transcripts();
  if ('why' in all) return keep('accounts unread', all.why);
  const t = all.map.get(id);
  if (!t) return keep('no transcript', `no subagents/agent-${id}.jsonl under any Claude account's projects/`);
  if (t.session == null) return keep('no session', "its parent session's transcript is not found");
  const age = ctx.now - Math.max(t.agent, t.session);
  if (age < ctx.hours * HOUR_MS) return keep('fresh', `its transcript or its session's was written ${hoursOf(age)} h ago, under ${ctx.hours} h`);
  return { keep: false, said: `its transcript and its session's last written ${hoursOf(age)} h ago`, id };
}

/** Every PR of the branch closed, the latest at least the hours ago and at this HEAD, so a reused name is no evidence. @param {string} branch @param {string | null} head @param {Ctx} ctx @returns {Verdict} */
function carFinished(branch, head, ctx) {
  /** @type {Pick<import('../lib/code-host/port.mjs').Pr, 'number' | 'state' | 'closedAt' | 'head'>[]} */
  let prs;
  try {
    prs = valueOf(portsAt(hostHere(), ctx.reader.repo(), { gh: ctx.reader.gh }).codeHost.prs({ state: 'all', branch, limit: 100 }, ['number', 'state', 'closedAt', 'head']));
  } catch (error) {
    return keep('PR unread', `its PRs could not be read (${firstOf(error)})`);
  }
  if (!prs.length) return keep('no PR', `no PR has ${branch} as its head`);
  const open = prs.find((p) => p.state !== 'MERGED' && p.state !== 'CLOSED');
  if (open) return keep('PR open', `PR #${open.number} is ${String(open.state).toLowerCase()}`);
  const closed = prs.map((p) => Date.parse(p.closedAt ?? ''));
  const last = prs[closed.indexOf(Math.max(...closed))];
  if (!last) return keep('PR unread', 'a closed PR with no close time');
  if (last.head !== head) return keep('not its PR head', `its HEAD is not PR #${last.number}'s head (${String(last.head).slice(0, 7)}): the branch may be in use again`);
  const age = ctx.now - Date.parse(String(last.closedAt));
  if (age < ctx.hours * HOUR_MS) return keep('PR recent', `its last PR closed ${hoursOf(age)} h ago, under ${ctx.hours} h`);
  return { keep: false, said: `its last PR closed ${hoursOf(age)} h ago`, id: null };
}

/**
 * The journal read by the tick's last snapshot.json lists every open train: one it lists finished, or does not list, is not open (#432).
 * @param {number} n @param {string} at @param {Ctx} ctx @returns {Verdict}
 */
function conductorFinished(n, at, ctx) {
  const inside = ctx.all.find((o) => real(o.path).startsWith(at + path.sep));
  if (inside) return keep('a worktree inside', `the worktree ${inside.path} is inside it`);
  const snap = ctx.snapshot();
  if (snap?.journal?.ok !== true || !Array.isArray(snap.trains)) return keep('state unread', "the trains' states could not be read (snapshot.json: no journal read)");
  const state = snap.trains.find((/** @type {any} */ t) => Number(t?.train) === n)?.state ?? null;
  if (state != null && !FINISHED.includes(state)) return keep('train not finished', `#${n} is ${state}`);
  const open = ctx.reader.session(n);
  if (open !== false) return keep(open ? 'session open' : 'session unread', open ? `its tmux session train-${n} is open` : `whether its tmux session train-${n} is open could not be read`);
  return { keep: false, said: `#${n} is ${state ?? 'no open train'} and no session of it runs`, id: null };
}

/** A lock keeps it, but Claude Code's own on this sandbox whose process is gone. @param {Worktree} w @param {string | null} id @param {{ reader: Pick<Reader, 'alive'> }} ctx @returns {Verdict | null} */
export function lockHeld(w, id, ctx) {
  if (w.locked == null) return null;
  const m = CLAUDE_LOCK.exec(w.locked);
  return m && m[1] === id && !ctx.reader.alive(Number(m[2])) ? null : keep('locked', `locked (${w.locked || 'no reason given'})`);
}

/**
 * What keeps a worktree whatever its age or its PR: a change, a commit on no branch the remote advertises, a process inside, or any of them unread.
 * @param {Worktree} w @param {string} at its real path @param {Guard} ctx @returns {Verdict | null}
 */
export function heldBack(w, at, ctx) {
  const status = ctx.reader.git(['--no-optional-locks', '-C', at, 'status', '--porcelain', '--ignore-submodules=none', '--untracked-files=all']);
  if (status.status !== 0) return keep('status unread', `git status: ${firstLine(status)}`);
  if (status.stdout.trim()) return keep('changes', 'a tracked change or an untracked file');
  return unreachable(w.head, ctx) ?? busy(at, ctx.cwds());
}

/** @param {Worktree} w @param {number} i @param {string} at @param {Ctx} ctx @param {Map<string, string>} kept @param {string} prefix @returns {Verdict} */
function judge(w, i, at, ctx, kept, prefix) {
  if (i === 0 || at === ctx.primary) return keep('the primary checkout');
  if (kept.has(at)) return keep(/** @type {string} */ (kept.get(at)));
  const name = path.basename(at);
  const owner = path.dirname(path.dirname(path.dirname(at)));
  const id = path.dirname(at) === path.join(owner, '.claude', 'worktrees') && (owner === ctx.primary || path.dirname(owner) === ctx.conductors) ? (SANDBOX.exec(name)?.[1] ?? null) : null;
  const car = path.dirname(at) === path.dirname(ctx.primary) && name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
  const train = path.dirname(at) === ctx.conductors && /^[1-9]\d*$/.test(name) ? Number(name) : null;
  if (!id && !car && !train) return keep('another kind', `neither a lane's sandbox (.claude/worktrees/agent-<id>) nor a car worktree (${prefix}<n>) beside the primary checkout`);
  const lock = lockHeld(w, id, ctx);
  if (lock) return lock;
  if (w.prunable) return keep('folder missing', 'its folder is missing (never pruned)');
  const finished = id ? sandboxFinished(id, ctx) : train ? conductorFinished(train, at, ctx) : w.branch ? null : keep('detached', 'its HEAD is detached: no branch, so no PR to read');
  if (finished?.keep) return finished;
  const held = heldBack(w, at, ctx);
  if (held) return held;
  const go = finished ?? carFinished(/** @type {string} */ (w.branch), w.head, ctx);
  return go.keep || w.locked == null ? go : { ...go, said: `${go.said}; its lock's process is gone` };
}

/** `git worktree remove`, never --force, a stale lock lifted only for it; then a sandbox's own branch, on the same reachability. @param {Worktree} w @param {string} at @param {string | null} id @param {Ctx} ctx @param {Worktree[]} all @returns {Verdict | string} */
function remove(w, at, id, ctx, all) {
  const held = busy(at, ctx.reader.cwds());
  if (held) return held;
  const unlocked = w.locked == null ? null : ctx.reader.git(['-C', ctx.primary, 'worktree', 'unlock', w.path]);
  if (unlocked && unlocked.status !== 0) return keep('remove refused', `git worktree unlock refused it (${firstLine(unlocked)})`);
  const r = ctx.reader.git(['-C', ctx.primary, 'worktree', 'remove', w.path], { timeout: REMOVE_TIMEOUT_MS });
  if (r.status !== 0 && unlocked) ctx.reader.git(['-C', ctx.primary, 'worktree', 'lock', '--reason', /** @type {string} */ (w.locked), w.path]);
  if (r.status !== 0) return keep('remove refused', `git worktree remove refused it (${firstLine(r)})`);
  if (!id) return '';
  const branch = `worktree-agent-${id}`;
  const tip = ctx.reader.git(['-C', ctx.primary, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`]).stdout.trim();
  if (!tip) return `; no branch ${branch}`;
  const why = all.some((o) => o !== w && o.branch === branch) ? 'checked out elsewhere' : unreachable(tip, ctx)?.said;
  if (why) return `; its branch ${branch} kept (${why})`;
  const d = ctx.reader.git(['-C', ctx.primary, 'update-ref', '-d', `refs/heads/${branch}`, tip]);
  return d.status === 0 ? `; its branch ${branch} deleted` : `; its branch ${branch} kept (${firstLine(d)})`;
}

/** The bytes of every worktree still there but the primary checkout, each once, inside the run's time. @param {Worktree[]} all @param {Set<number>} gone @param {() => boolean} spent */
function heldBy(all, gone, spent) {
  const skip = new Set(all.map((w) => real(w.path)));
  const seen = new Set();
  const sum = { bytes: 0, unread: 0, unmeasured: 0 };
  all.forEach((w, i) => {
    if (i === 0 || gone.has(i) || w.prunable) return;
    const b = spent() ? null : sizeOf(real(w.path), { spent, skip, seen });
    if (b == null) sum.unmeasured += 1;
    else Object.assign(sum, { bytes: sum.bytes + b.bytes, unread: sum.unread + b.unread });
  });
  const parts = [sum.unread ? partSaid(sum.unread) : '', sum.unmeasured ? `${sum.unmeasured} not measured (this run's time was spent)` : ''].filter(Boolean);
  return `worktrees ${bytesSaid(sum.bytes)}${parts.map((p) => `, ${p}`).join('')}`;
}

/**
 * After the judging: the worktrees' bytes, the free space read again after a removal, the dry run's inventory, a warning under the floor.
 * @param {{ all: Worktree[], removed: Set<number>, spent: () => boolean, free: () => number | null, before: number | null, apply: boolean, floor: number, places: { name: string, paths: string[] }[] }} o
 */
function diskAfter({ all, removed, spent, free, before, apply, floor, places }) {
  const held = heldBy(all, apply ? removed : new Set(), spent);
  const lines = apply ? [] : inventory(places, spent);
  const after = apply ? free() : before;
  if (after == null) return { lines, said: `${held}, free space unread` };
  if (!underFloor(floor, after)) return { lines, said: `${held}, ${bytesSaid(after)} free` };
  lines.push(`disk warning: ${bytesSaid(after)} free${apply ? ' after this run' : ''}, under the ${floor} GB floor (RT_DISK_FLOOR_GB): the gate holds every car start until there is room`);
  return { lines, said: `${held}, ${bytesSaid(after)} free, under the ${floor} GB floor` };
}

/** Under the floor the age is 24 h, unless a run that applies anyway asks for less. @param {number} floor @param {number | null} free @param {boolean} asked @param {number} hours */
const floorHolds = (floor, free, asked, hours) => underFloor(floor, free) && (!asked || hours > DRY_HOURS);

/**
 * `onFloor`: under `floor` GB free, remove at 24 h at most, as `apply` would (#1842); `places`, measured in a dry run alone.
 * @param {{ checkout: string, apply: boolean, onFloor?: boolean, floor?: number, hours: number, off?: boolean, kept?: Map<string, string>, prefix: string, reader: Reader, budgetMs?: number, conductors?: string | null, snapshot?: string | null, places?: { name: string, paths: string[] }[] }} o
 * @returns {{ lines: string[], summary: string }}
 */
export function reap({ checkout, apply: asked, onFloor = false, floor = 0, hours: set, off = false, kept = new Map(), prefix, reader, budgetMs = BUDGET_MS, conductors = null, snapshot = null, places = [] }) {
  const now = reader.clock();
  const listed = reader.git(['-C', checkout, 'worktree', 'list', '--porcelain', '-z']);
  if (listed.status !== 0) return { lines: [], summary: `worktrees: not read (git worktree list: ${firstLine(listed)})` };
  const all = worktreesOf(listed.stdout);
  const primary = real(all[0]?.path ?? checkout);
  const before = reader.free(primary);
  const floored = onFloor && floorHolds(floor, before, asked, set);
  const apply = asked || floored;
  const hours = floored ? DRY_HOURS : set;
  const transcripts = () => {
    try {
      return { map: transcriptsOf(reader.accounts()) };
    } catch (error) {
      return { why: `the Claude accounts could not be read (${firstOf(error)})` };
    }
  };
  /** @type {Ctx} */
  const ctx = { reader, primary, hours, now, tips: once(() => remoteTips(reader.git, primary)), transcripts: once(transcripts), cwds: once(reader.cwds), conductors: conductors && real(conductors), snapshot: once(() => (snapshot ? readJson(snapshot) : null)), all };
  /** @type {string[]} */
  const lines = [];
  const tally = new Map();
  const removed = new Set();
  let gone = 0;
  all.forEach((w, i) => {
    const at = real(w.path);
    const judged = reader.clock() - now > budgetMs ? keep('not reached', `not judged: this run's ${budgetMs / 1000} s were spent`) : judge(w, i, at, ctx, kept, prefix);
    const after = judged.keep || !apply ? '' : remove(w, at, judged.id ?? null, ctx, all);
    const v = typeof after === 'string' ? judged : after;
    if (v.keep) {
      tally.set(v.why, (tally.get(v.why) ?? 0) + 1);
      lines.push(`kept ${w.path}: ${v.said}`);
    } else {
      gone += 1;
      removed.add(i);
      lines.push(`${apply ? 'REMOVED' : 'removable'} ${w.path}: ${v.said}${after}`);
    }
  });
  const reasons = [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([why, n]) => `${n} ${why}`);
  const disk = diskAfter({ all, removed, spent: () => reader.clock() - now > budgetMs, free: () => reader.free(primary), before, apply, floor, places });
  lines.push(...disk.lines);
  const mode = floored ? `under the ${floor} GB floor with ${bytesSaid(Number(before))} free: at ${hours} h` : modeOf(apply, off, hours);
  return { lines, summary: `worktrees: ${gone} ${apply ? 'removed' : 'removable'}, ${all.length - gone} kept${reasons.length ? `: ${reasons.join(', ')}` : ''} (${mode}; ${disk.said})` };
}

/** @param {NodeJS.ProcessEnv} env @param {string | null} deployment @returns {Reader} */
const liveReader = (env, deployment) => ({
  session: (train) => sessionAlive({ tmux: env.DISPATCH_TMUX || 'tmux', deployment }, runner, train),
  git: (args, opts = {}) => runner('git', args, { timeout: 60_000, ...opts }),
  gh: (args, input, opts) => hostRunner(args, input, { timeout: 30_000, waits: [], ...opts }),
  cwds: () => {
    try {
      return processCwds();
    } catch {
      return null;
    }
  },
  alive: (pid) => {
    try {
      return process.kill(pid, 0);
    } catch (error) {
      return error?.code !== 'ESRCH';
    }
  },
  accounts: () => accountsOf(env).map((a) => a.dir),
  repo: () => repoOf(env),
  clock: Date.now,
  free: freeOf,
});

/** What else grows on the machine, for the dry run's inventory; an account list it cannot read leaves the transcripts out. @param {NodeJS.ProcessEnv} env @param {string} home @param {string | null} deployment @param {string} log */
function placesBeside(env, home, deployment, log) {
  const state = stateDir(home, deployment);
  const journals = entries(state).filter((n) => /\.db(?:$|[.-])/.test(n)).map((n) => path.join(state, n));
  let transcripts;
  try {
    transcripts = accountsOf(env).map((a) => path.join(a.dir, 'projects'));
  } catch {
    transcripts = [];
  }
  const all = [
    { name: "the conductors' folders", paths: [conductorsDir(home, deployment)] },
    { name: 'logs', paths: [path.dirname(log)] },
    { name: 'transcripts', paths: transcripts },
    { name: 'SQLite journals', paths: journals },
    { name: "local runs' reports", paths: [path.join(state, 'reports')] },
  ];
  return all.filter((p) => p.paths.length);
}

/**
 * A dry run's last line: who removes the worktrees it found, and the one owner's line that turns removal on (#2110).
 * @param {{ hours: number, floor?: number, scheduled: () => boolean, worktree: string, envFile: string }} o
 */
export function removalLine({ hours, floor = 0, scheduled, worktree, envFile }) {
  const turnOn = `the owner turns it on with RT_WORKTREE_REAP_HOURS=24 in ${envFile}`;
  if (hours <= 0 && !(floor > 0)) return `removal: off (RT_WORKTREE_REAP_HOURS=0): nothing removes them; ${turnOn}`;
  let on;
  try {
    on = scheduled();
  } catch (error) {
    return `removal: not known, the dispatcher's schedule could not be read (${firstOf(error)})`;
  }
  const at = (/** @type {string} */ script) => path.join(worktree, `${systemPrefix()}train/${script}`);
  if (on && hours <= 0) return `removal: the dispatcher's tick removes them only while the free space is under the ${floor} GB floor (RT_DISK_FLOOR_GB=${floor}, RT_WORKTREE_REAP_HOURS=0); ${turnOn} for any free space`;
  if (on) return `removal: the dispatcher's tick removes them (RT_WORKTREE_REAP_HOURS=${hours}); kick it with ${at('dispatch.sh')} --kick`;
  return `removal: no dispatcher's schedule on this machine, so no tick removes them; the owner runs node ${at('worktree-reaper.mjs')} --apply by hand`;
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} [env] @returns {number} */
function main(argv, env = process.env) {
  /** @type {{ apply?: boolean, checkout?: string, 'no-inventory'?: boolean }} */
  let a;
  try {
    ({ values: a } = parseArgs({ args: argv, options: { apply: { type: 'boolean', default: false }, checkout: { type: 'string' }, 'no-inventory': { type: 'boolean', default: false } } }));
  } catch {
    console.error(USAGE);
    return 2;
  }
  let set, floor, prefix, checkout, deployment;
  try {
    const settings = loadSettings({ env });
    set = Number(settings.get('worktreeReapHours') ?? 0);
    floor = Number(settings.get('diskFloorGb') ?? 0);
    deployment = settings.get('deployment') ?? null;
    prefix = worktreePrefix(deployment);
    checkout = a.checkout || env.DISPATCH_CHECKOUT || primaryCheckout(productRoot());
    if (!checkout) throw new Error(`no primary checkout found from ${productRoot()}: give --checkout`);
  } catch (error) {
    console.log(`worktrees: not read (${firstOf(error)})`);
    return 1;
  }
  const own = path.resolve(checkout);
  const home = env.HOME || os.homedir();
  const at = placesOf({ env, home, checkout: () => own });
  const kept = new Map([[real(productRoot()), "the reaper's own checkout"], [real(at.worktree), "the dispatcher's worktree"]]);
  const states = { conductors: conductorsDir(home, deployment), snapshot: path.join(stateDir(home, deployment), 'snapshot.json') };
  const places = a.apply || a['no-inventory'] ? [] : placesBeside(env, home, deployment, at.log);
  const run = reap({ checkout: own, apply: Boolean(a.apply) && set > 0, onFloor: Boolean(a.apply), floor, hours: set > 0 ? set : DRY_HOURS, off: set === 0, kept, prefix, reader: liveReader(env, deployment), places, ...states });
  const removal = a.apply ? [] : [removalLine({ hours: set, floor, scheduled: () => taggedLines(readSchedule({ home, crontab: env.DISPATCH_CRONTAB || 'crontab' }), deployment).length > 0, worktree: at.worktree, envFile: path.join(own, ENV_FILE) })];
  for (const line of [...run.lines, run.summary, ...removal]) console.log(line);
  return run.summary.startsWith('worktrees: not read') ? 1 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
