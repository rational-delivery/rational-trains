#!/usr/bin/env node
// @ts-check
//   node <release>/rational-trains/train/upgrade-session.mjs --deployment <id> --root <its checkout> [--check | --ended <session>]
// Hands a failed stage of rt upgrade to one Claude session in tmux, in the update's own trial (#2678). --check says whether it can;
// --ended is the session's own Stop hook, its last words in the JSON on stdin. The release the update goes to runs it.
// One JSON line, { ok, why, attach }: 0 started, or it can; 1 refused, `why` its reason; 2 usage. docs/designs/updating.md
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { ownGitEnv, ownGitWords, WORDS_TAKEN } from '../lib/code-host/own-git.mjs';
import { isMain } from '../lib/main.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { holdLock, named, upgradeLock } from '../lib/files.mjs';
import { hold, letGo, markHeld } from '../lib/lock.mjs';
import { prompt } from '../lib/prompts.mjs';
import { firstLine, runner, userBus } from '../lib/command-result.mjs';
import { inHand } from './ops/core/upgrade.mjs';
import { FIRST } from './ops/hub-address.mjs';
import { startOf } from './status/mcp-sessions.mjs';
import { leaveRepair, openRepair, ownersPaths, unfit, workspaceAt } from './update-repair.mjs';
import { runCommand } from './update-trial.mjs';
import { readUpgrade, SESSION_MARK, setSession } from './upgrade-record.mjs';
import { commandOf, outliving } from './upgrade-start.mjs';

/**
 * @typedef {import('./upgrade-record.mjs').Shown} Shown
 * @typedef {import('./update-repair.mjs').Workspace} Workspace
 * @typedef {{ ok: boolean, why: string | null, attach: string | null }} Said
 * @typedef {{ why: string, attach?: string }} Refused
 * @typedef {{ e: Shown, at: Workspace, owners: string[] }} Handed  owners: the paths closed to the session, by origin/main as it is now (#2710)
 */

const USAGE = 'usage: upgrade-session.mjs --deployment <id> --root <its checkout> [--check | --ended <session>]';
/** The resumed update runs inside one command of the session, its cloud checks and its queue with it. */
const COMMAND_MS = 4 * 60 * 60_000;
/** Another deployment's update may hold the record while a session ends. */
const END_WAIT_S = 2 * 60 * 60;
const WATCH_MS = 30_000;
const SAID_MAX = 2000;
/** What a permission rule and a shell both read as it stands. */
const PLAIN = /^\/[\w@%+=:,./-]+$/;

/** A server of their own: no train's conductor, and no person's session, is on it. @param {string} id */
const socketOf = (id) => named('rt-upgrade', id === FIRST ? null : id);
/** @param {string} id */
const sessionOf = (id) => `upgrade-${id}`;
/** @param {string} id */
const attachLine = (id) => `tmux -L ${socketOf(id)} attach -t ${sessionOf(id)}`;
/** One call to the session's own server, by its exact name. @param {string} id @param {string[]} words */
const tmuxWords = (id, [command, ...rest]) => ['-L', socketOf(id), command, '-t', `=${sessionOf(id)}`, ...rest];
/** @param {string} dir */
const real = (dir) => (fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir));

/**
 * What the session may do, as Claude Code's own rules: with nobody asked (dontAsk), what no rule here allows is refused. The refusals
 * are written out too, since a managed settings file adds its allowances to these.
 * @param {{ worktree: string, branch: string, log: string, resume: string, owners: string[] }} o @returns {{ allow: string[], deny: string[] }}
 */
function rulesOf({ worktree, branch, log, resume, owners }) {
  const own = commandsIn(worktree);
  return {
    allow: [
      `Edit(/${worktree}/**)`, `Read(/${log})`,
      ...[`cat ${log}`, `tail -n 200 ${log}`, 'git add *', 'git commit -m *', `git push origin ${branch}`, own.smoke, own.check, `${own.test} *`, resume].map((c) => `Bash(${c})`),
    ],
    deny: [
      ...[...owners, '.git'].map((p) => `Edit(/${worktree}/${p})`),
      ...['gh *', 'node *host.mjs *', 'git merge *', 'node *release-queue.mjs *', 'node *update.mjs *', '* --yes', '* --yes *'].map((c) => `Bash(${c})`),
    ],
  };
}

/** The new copy's own checks, which the session cannot change. @param {string} worktree */
const commandsIn = (worktree) => ({
  smoke: `node ${SYSTEM_DIR}/ci/system-smoke.mjs --root ${worktree}`,
  check: `node ${SYSTEM_DIR}/train/deployment.mjs --check --root ${worktree}`,
  test: `node ${SYSTEM_DIR}/train/one-test-run.mjs`,
});

/** The failed update of this id with its trial as it stands, or why no session takes it. @param {any} c @param {any} run @param {string} id @returns {Handed | Refused} */
function handed(c, run, id) {
  const record = readUpgrade(c.home);
  const e = record && Object.hasOwn(record.deployments, id) ? record.deployments[id] : null;
  if (!e) return { why: `no update of ${JSON.stringify(id.slice(0, 60))} is on record` };
  if (inHand(e) || run(c.tmux, tmuxWords(id, ['has-session']), { timeout: 30_000 }).status === 0) return { why: `a session has it already, since ${e.session?.since ?? 'an unknown time'}`, attach: attachLine(id) };
  if (e.state !== 'failed') return { why: `the update of ${id} is ${e.state}: only a failed one is handed over` };
  if ((c.deployment ?? FIRST) !== id) return { why: `${c.repo} is the checkout of ${c.deployment ?? 'the first deployment'}, not of ${id}` };
  const at = e.trial && workspaceAt({ root: c.repo, version: e.to, deployment: c.deployment });
  if (!e.trial || !at || real(at.path) !== real(e.trial.path)) return { why: `the update left no trial to repair at ${e.stage ?? 'its start'}` };
  const bad = unfit(at) ?? [at.path, e.log].filter((p) => !PLAIN.test(p)).map((p) => `${p} holds a character that a permission rule would read`)[0];
  if (bad) return { why: bad };
  const env = ownGitEnv({ env: c.env, cwd: at.primary });
  return { e, at, owners: ownersPaths(at.primary, (cmd, args, o) => runCommand(cmd, args, { ...o, env })) };
}

/** The Claude accounts that could take it: signed in, with this checkout trusted; or why none can. @param {any} c @param {any} run @param {Workspace} at @returns {Promise<{ accounts: { name: string, dir: string }[] } | Refused>} */
async function accountsFor(c, run, at) {
  if (run(c.tmux, ['-V'], { timeout: 30_000 }).status !== 0) return { why: 'tmux is not here' };
  const [{ onKey }, { accountsOf, unsetAccount }, { signedIn }, { claudeOn, openOnce, trusts }] = await Promise.all([import('./conductor-start.mjs'), import('./usage.mjs'), import('../lib/claude-login.mjs'), import('./conductor-worktree.mjs')]);
  const all = accountsOf(c.env);
  const signed = onKey(c) ? [unsetAccount(all, c.env)] : all.filter((a) => signedIn(a, { env: c.env }));
  if (!signed.length) return { why: 'no Claude account is signed in here' };
  const accounts = signed.filter((a) => [at.path, at.primary].some((dir) => trusts(c.home, a.dir, dir)));
  return accounts.length ? { accounts } : { why: `Claude Code does not trust this checkout yet: ${openOnce(claudeOn(c.home, signed[0].dir), at.primary)}` };
}

/**
 * tmux's words for the session: the conductor's own start (its login shell, its account, its model), under the rules above.
 * @param {any} c @param {string} id @param {Handed & { uuid: string, account: { name: string, dir: string } }} o @returns {Promise<string[]>}
 */
async function commandFor(c, id, { e, at, owners, uuid, account }) {
  const { envWords, KEY_HELPER, onKey, shellLine } = await import('./conductor-start.mjs');
  const resume = commandOf({ home: c.home, to: e.to, args: ['--deployment', id] }).join(' ');
  const own = commandsIn(at.path);
  const settings = {
    ...(onKey(c) ? { apiKeyHelper: KEY_HELPER } : {}),
    permissions: { ...rulesOf({ worktree: at.path, branch: at.branch, log: e.log, resume, owners }), blockWritesOutsideWorkingDirectories: true },
    env: { BASH_DEFAULT_TIMEOUT_MS: String(COMMAND_MS), BASH_MAX_TIMEOUT_MS: String(COMMAND_MS) },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: process.execPath, args: [fileURLToPath(import.meta.url), '--deployment', id, '--root', at.primary, '--ended', uuid], timeout: END_WAIT_S + 60 }] }] },
  };
  const task = prompt('upgrade/finish', { deployment: id, release: e.to, stage: String(e.stage), branch: at.branch, log: e.log, ...own, push: `git push origin ${at.branch}`, resume, owners: owners.join(', ') });
  const words = envWords(c, account);
  const git = ownGitWords({ env: c.env, cwd: at.path });
  return ['-L', socketOf(id), 'new-session', '-d', '-P', '-F', '#{pane_pid}', '-s', sessionOf(id), '-x', '200', '-y', '50', '-c', at.path, 'bash', '-lc', `${git.length ? WORDS_TAKEN : ''}${shellLine(c)}`,
    'env', ...git, ...words.unset, ...words.set, `RT_PRODUCT_ROOT=${at.path}`, `${SESSION_MARK}=${uuid}`, c.claude, '--settings', JSON.stringify(settings), '--restricted', '--strict-mcp-config', '--tools', 'Read,Edit,Write,Glob,Grep,Bash',
    '--permission-mode', 'dontAsk', '--model', c.roles.conductorModel, '--effort', c.roles.conductorEffort, '-n', `update of ${id} to ${e.to}`, '--session-id', uuid, task];
}

/** The account the conductor's own choice names, else the first that can. @param {any} c @param {any} run @param {{ name: string, dir: string }[]} accounts */
async function chosen(c, run, accounts) {
  const { choiceOf } = await import('./conductor-start.mjs');
  const best = accounts.length > 1 ? choiceOf(c, run, [])?.account?.name : null;
  return accounts.find((a) => a.name === best) ?? accounts[0];
}

/**
 * One session begun under the update's own lock, so no run and no second press is beside it; on record before the lock goes.
 * @param {any} c @param {any} run @param {string} id @returns {Promise<Said>}
 */
async function begin(c, run, id) {
  const again = handed(c, run, id);
  if ('why' in again) return refusal(again);
  const { e, at, owners } = again;
  const can = await accountsFor(c, run, at);
  if ('why' in can) return refusal(can);
  const account = await chosen(c, run, can.accounts);
  const uuid = randomUUID();
  const { prepared } = await import('./conductor-start.mjs');
  prepared(c, account, { dry: false });
  const words = await commandFor(c, id, { e, at, owners, uuid, account });
  const undo = openRepair(at);
  // A stood-in tmux (a test's) never reaches a real launcher.
  const env = { ...userBus(), XPC_SERVICE_NAME: undefined };
  const [cmd, ...args] = [...(c.env.DISPATCH_TMUX ? [] : outliving(run, { ...process.env, ...env })), c.tmux, ...words];
  const made = run(cmd, args, { timeout: 60_000, env });
  const pid = Number(String(made.stdout).trim());
  const start = made.status === 0 && Number.isInteger(pid) && pid > 0 ? startOf(pid) : null;
  if (start !== null) sleep(c.startCheckMs);
  if (start === null || startOf(pid) !== start) {
    undo();
    return refusal({ why: `the session did not start: ${made.status === 0 ? 'it ended at once' : `tmux: ${firstLine(made)}`}` });
  }
  setSession(c.home, id, { id: uuid, since: new Date().toISOString(), pid, start, attach: attachLine(id), said: null, endedAt: null });
  return { ok: true, why: null, attach: attachLine(id) };
}

/** @param {Refused} r @returns {Said} */
const refusal = ({ why, attach = undefined }) => ({ ok: false, why: scrub(why), attach: attach ?? null });

/** A screen that stands before its first turn is said, never answered (#2308). @param {any} c @param {any} run @param {string} id */
async function heldAt(c, run, id) {
  const { watchStart } = await import('./conductor-pane.mjs');
  const seen = watchStart(() => run(c.tmux, ['-L', socketOf(id), 'capture-pane', '-p', '-t', `=${sessionOf(id)}:`], { timeout: 30_000 }), { sleep, from: c.startCheckMs, until: WATCH_MS });
  return seen.state === 'dialog' ? `the session stands at a dialog ("${scrub(seen.first)}"): answer it there` : null;
}

const sleep = (/** @type {number} */ ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @param {any} c @param {string} id @param {{ check: boolean }} o @returns {Promise<Said>} */
async function handOver(c, id, { check }) {
  const run = runner;
  const now = handed(c, run, id);
  if ('why' in now) return refusal(now);
  if (check) {
    const can = await accountsFor(c, run, now.at);
    return 'why' in can ? refusal(can) : { ok: true, why: null, attach: null };
  }
  const lock = holdLock(upgradeLock(c.home));
  if (lock == null) return refusal({ why: 'an update runs on this machine: hand this one over once it has ended' });
  let said;
  try {
    markHeld(lock, { by: 'session', since: new Date().toISOString() });
    said = await begin(c, run, id);
  } finally {
    letGo(lock);
  }
  return said.ok ? { ...said, why: await heldAt(c, run, id) } : said;
}

/** What a session's end leaves in its trial and on record: with the update still short of its end, its last words beside the stage. @param {{ home: string, id: string, root: string }} o @param {Shown} e @param {any} input */
function leaves({ home, id, root }, e, input) {
  const at = workspaceAt({ root, version: e.to, deployment: id === FIRST ? null : id });
  if (at) leaveRepair(at);
  const said = scrub(String(input?.last_assistant_message ?? '')).trim().slice(0, SAID_MAX) || null;
  setSession(home, id, e.session && ['failed', 'stopped'].includes(e.state) ? { ...e.session, said, endedAt: new Date().toISOString() } : null);
}

/**
 * The session's turn is over, by its own Stop hook. A turn that waits for a command in the background is not its last. Its tmux
 * goes, unless a person is in it. @param {{ id: string, uuid: string, root: string }} o @param {any} input the hook's JSON
 */
async function ended({ id, uuid, root }, input) {
  if (input?.background_tasks?.length) return;
  const home = os.homedir();
  const lock = await hold(upgradeLock(home), { waitS: END_WAIT_S });
  if (lock == null) return;
  try {
    markHeld(lock, { by: 'session', since: new Date().toISOString() });
    const all = readUpgrade(home)?.deployments ?? {};
    const e = Object.hasOwn(all, id) ? all[id] : null;
    if (e?.session && e.session.id !== uuid) return;
    if (e?.session) leaves({ home, id, root }, e, input);
  } finally {
    letGo(lock);
  }
  const tmux = process.env.DISPATCH_TMUX || 'tmux';
  const attached = runner(tmux, ['-L', socketOf(id), 'display-message', '-p', '-t', `=${sessionOf(id)}:`, '#{session_attached}'], { timeout: 30_000 });
  if (attached.status === 0 && attached.stdout.trim() === '0') runner(tmux, tmuxWords(id, ['kill-session']), { timeout: 30_000 });
}

/** @param {string[]} argv */
function argsOf(argv) {
  try {
    const { values: a } = parseArgs({ args: argv, options: { deployment: { type: 'string' }, root: { type: 'string' }, check: { type: 'boolean' }, ended: { type: 'string' } } });
    return a.deployment === undefined || (a.ended !== undefined && (a.check || a.root === undefined)) ? null : { ...a, deployment: a.deployment };
  } catch {
    return null;
  }
}

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv) {
  const a = argsOf(argv);
  if (!a) return (console.error(USAGE), 2);
  if (a.ended !== undefined) return (await ended({ id: a.deployment, uuid: a.ended, root: String(a.root) }, JSON.parse(fs.readFileSync(0, 'utf8') || '{}')), 0);
  let said;
  try {
    // Loaded here: its imports read the product's settings, which a session's end does not need.
    const { config } = await import('./dispatch.mjs');
    said = await handOver(config(process.env), a.deployment, { check: Boolean(a.check) });
  } catch (error) {
    said = refusal({ why: String(error instanceof Error ? error.message : error).split('\n')[0] });
  }
  console.log(JSON.stringify(said));
  return said.ok ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
