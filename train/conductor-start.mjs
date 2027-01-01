// A train's roles, Claude account and release at its conductor's start, the start after a freed lock (#1781), and a
// start by hand past a red signal (startByHand); docs/designs/train-dispatcher.md has the rules.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { attachLine, PUSH_OFF, sessionOf } from './arrival.mjs';
import { heartbeatFile } from './beat-file.mjs';
import { firstLine, quote, runner } from '../lib/command-result.mjs';
import { observeStart, sessionAlive, socketFor } from './conductor-pane.mjs';
import { launch } from './conductor-launch.mjs';
import { fillProfile } from './conductor-worktree.mjs';
import { remoteName } from './dispatch-cron.mjs';
import { doorbellCommand } from './doorbell.mjs';
import { bootIdOf } from './host-clock.mjs';
import { trainEventRow } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { readJson } from '../lib/files.mjs';
import { hostHere } from './gh-bounded.mjs';
import { ghVia, makeUpRefusal } from './plan-check.mjs';
import { CODEX_DEFAULT, DEFAULT_EXECUTOR, executorModel, settingsOf, trainAccount, trainLines } from './settings.mjs';
import { accountsOf, cacheKey, unsetAccount } from './usage.mjs';
import { signedIn } from '../lib/claude-login.mjs';
import { portsAt } from '../lib/code-host/hosts.mjs';
import { config as deployment } from '../lib/config.mjs';
import { accessName, API_KEY, claudeAccess, ownVersion } from '../lib/settings.mjs';
import { prompt } from '../lib/prompts.mjs';
import { ago, utcMinute } from '../lib/time.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

const LOADER = fileURLToPath(new URL('../lib/settings.mjs', import.meta.url));
/** RT_CLAUDE_ACCESS by the tick's own loader; a stand-in with no env is the subscription. @param {{ env?: NodeJS.ProcessEnv }} c */
const tickAccess = (c) => (c.env ? claudeAccess(settingsOf(c.env)) : 'subscription');
export const onKey = (c) => tickAccess(c) === API_KEY;
/** The loader's call as claude's key helper, never an env key: an interactive claude asks about one, and the dispatcher answers No: rt#206 */
export const KEY_HELPER = `${quote(process.execPath)} ${quote(LOADER)} ANTHROPIC_API_KEY`;
export const keyFlags = (c) => (onKey(c) ? ['--settings', JSON.stringify({ apiKeyHelper: KEY_HELPER })] : []);
/** Every provider or credential the login shell exports is dropped, config.mjs's PROVIDER_ENV: another one outranks the key helper. */
export const shellLine = (c) => (onKey(c) ? 're="^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|AWS_BEARER_TOKEN_BEDROCK)"; for v in $(compgen -e); do [[ $v =~ $re ]] && unset "$v"; done; exec "$0" "$@"' : 'exec "$0" "$@"');

/** @param {string | null | undefined} account @param {number} timeout */
export function gateFor(c, run, n, account, timeout) {
  const weekly = run(c.signal[0], [...c.signal.slice(1), '--weekly-window', String(n)], { timeout: 60_000 });
  return run(c.gate[0], [...c.gate.slice(1), ...(account ? ['--account', account] : [])], { timeout, env: { GATE_SOURCE: 'dispatcher', ...(weekly.status === 0 && weekly.stdout.trim() === 'ignored' ? { GATE_WEEKLY_RESERVE_PCT: '0' } : {}) } });
}

const USAGE = fileURLToPath(new URL('./usage.mjs', import.meta.url));

/**
 * The model is chosen per train, never per car; a refused line stops the start, never a default in its place. A Codex
 * train's **Developer model:** is its driver's, and the conductor's Claude subagents keep theirs (#1736).
 */
export function trainRoles(c, body, n) {
  const { set, refused } = trainLines(body, Number(n));
  const asked = trainAccount(body, Number(n));
  const executor = set.developerExecutor ?? DEFAULT_EXECUTOR;
  const roles = { ...c.roles, from: {}, account: asked.set.claudeAccount ?? null };
  refused.push(...asked.refused);
  if (set.conductorModel) {
    roles.conductorModel = set.conductorModel;
    roles.from.conductorModel = Number(n);
  }
  if (executor !== DEFAULT_EXECUTOR) {
    const fit = executorModel(executor, set.developerModel, Number(n));
    if (fit.refused) refused.push(fit.refused);
    Object.assign(roles, { developerExecutor: executor, developerModel: fit.model });
    if (set.developerModel) roles.from.developerModel = Number(n);
  } else if (set.developerModel) {
    roles.subagentModel = set.developerModel;
    roles.from.subagentModel = Number(n);
  }
  return { roles, refused };
}

/** @param {string} model */
const modelWords = (model) => (model === CODEX_DEFAULT ? 'the default model of the driver (CODEX_MODEL)' : model);
/** #1736: a Claude train's start prompt is the one it always was. @param {number} n */
export const executorPrompt = (n, r) => (r.developerExecutor === 'codex' ? ` ${prompt('conductor/executor', { n: String(n), rt: systemPrefix(), model: modelWords(r.developerModel), subagentModel: r.subagentModel })}` : '');
/** @param {string} line where the model came from, as the start comment says it */
export const executorSaid = (r, line) => (r.developerExecutor === 'codex' ? `, on Codex through its driver, on ${r.developerModel === CODEX_DEFAULT ? 'its default model (CODEX_MODEL)' : `\`${r.developerModel}\``}${line} (the **Developer executor:** line, #1736)` : '');

/** #1781: the release the dispatcher's worktree holds, which a conductor started now runs on; none said without that worktree. @param {string} worktree */
export function onRelease(worktree) {
  if (!fs.existsSync(worktree)) return '';
  return ` on release ${ownVersion(path.join(worktree, systemPrefix(), 'VERSION')) ?? 'unknown (no VERSION read)'}`;
}

/**
 * #1781: the tick that freed the lock starts no train; the tick it kicks activates first, with no train in the lock.
 * @param {number | undefined} freed @param {number} n @param {{ dry: boolean, kick: (why: string) => { kicked: boolean, text: string }, start: () => string }} o
 * @returns {string[]}
 */
export function startAfterLock(freed, n, { dry, kick, start }) {
  if (!freed) return [start()];
  if (dry) return [`#${n} would wait for the activation, which a tick this one kicks runs before it starts #${n} as follows (#1781)`, start()];
  const k = kick(`kicked by the tick that freed #${freed}'s lock, to run the activation before #${n} starts (#1781)`);
  return [`#${n} waits for the activation: this tick freed #${freed}'s lock, and ${k.kicked ? `the tick it kicked activates main's release, then starts #${n}` : `${k.text}, so the next tick does`} (#1781)`];
}

/** @typedef {{ name: string, dir: string }} Account */
/** @typedef {{ accounts: Account[], account: Account | null, why: string, unsigned: string[] }} Choice */

const isHome = (c, a) => cacheKey(a, c.env) == null;
const tilde = (c, dir) => (dir.startsWith(`${c.home}/`) ? `~${dir.slice(c.home.length)}` : dir);
const resumeLine = (c, a) => `${a && !isHome(c, a) ? `CLAUDE_CONFIG_DIR=${tilde(c, a.dir)} ` : ''}claude`;
/** Unset for the home's ~/.claude, never inherited: the runner drops an undefined value. @returns {Record<string, string | undefined> | null} */
export const configDirOf = (c, a) => (a ? { CLAUDE_CONFIG_DIR: isHome(c, a) ? undefined : a.dir } : null);
/** #2308: the conductor's alone: a suggestion pre-fills its input box, and one Enter sends it as the owner's. */
const LAUNCH_ENV = { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false' };
/** `unset` goes right after `env` (its options precede the assignments). @returns {{ unset: string[], set: string[] }} */
export function envWords(c, a) {
  const each = Object.entries({ ...configDirOf(c, a), ANTHROPIC_API_KEY: undefined, ...LAUNCH_ENV });
  return { unset: each.filter(([, v]) => v === undefined).flatMap(([k]) => ['-u', k]), set: each.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`) };
}

/**
 * Null unless the line's account could start it (listed, signed in).
 * @param {string} body
 * @param {number} n
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
export function lineAccount(body, n, env) {
  const asked = trainAccount(body, Number(n)).set.claudeAccount;
  if (asked == null) return null;
  try {
    if (onKey({ env })) return null;
    const accounts = accountsOf(env);
    const a = accounts.length > 1 ? accounts.find((x) => x.name === asked) : null;
    return a && signedIn(a, { env }) ? a.name : null;
  } catch {
    return null;
  }
}

/** @returns {Choice | null} */
function chooseAccount(c, run) {
  if (onKey(c)) return null;
  const accounts = accountsOf(c.env);
  if (accounts.length < 2) return null;
  const signed = accounts.filter((a) => signedIn(a, { env: c.env }));
  const unsigned = accounts.filter((a) => !signed.includes(a)).map((a) => a.name);
  if (signed.length < 2) return { accounts, account: signed[0] ?? null, why: signed.length ? 'the only one signed in' : 'none is signed in', unsigned };
  const best = run(process.execPath, [USAGE, '--best'], { timeout: 120_000, env: { RT_CLAUDE_ACCOUNTS: signed.map((a) => `${a.name}=${a.dir}`).join(','), GATE_USAGE_SOURCE: 'dispatcher' } });
  const [first = '', ...each] = String(best.stdout ?? '').trim().split('\n');
  const room = best.status === 0 ? signed.find((a) => a.name === first.trim()) : null;
  const fallback = unsetAccount(signed, c.env);
  return { accounts, account: room ?? fallback, why: `${room ? 'the most weekly window left' : `${first.replace(/^\? /, '') || firstLine(best)}: the default`}${each.length ? ` (${each.join('; ')})` : ''}`, unsigned };
}

/** @param {string[]} steps */
export function choiceOf(c, run, steps) {
  try {
    return chooseAccount(c, run);
  } catch (error) {
    steps.push(`no Claude account chosen: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
    return null;
  }
}

/** @param {Choice | null} chosen @param {string | null} asked */
export function accountOf(c, run, n, chosen, asked) {
  const on = pick(c, run, n, chosen, asked);
  return on.stop || on.wait ? on : { ...on, said: { ...accountSaid(c, on, chosen), access: `Claude access: ${accessName(tickAccess(c))}` } };
}

/** @returns {{ account?: Account | null, how?: string | null, stop?: string, wait?: string }} */
function pick(c, run, n, chosen, asked) {
  if (asked == null || onKey(c)) return { account: chosen?.account ?? null, how: chosen?.why ?? null };
  const line = `#${n}'s **Claude account:** line names \`${asked}\``;
  let accounts;
  try {
    accounts = chosen?.accounts ?? accountsOf(c.env);
  } catch (error) {
    return { stop: `${line}, and RT_CLAUDE_ACCOUNTS could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)})` };
  }
  const a = accounts.find((x) => x.name === asked);
  if (!a) return { stop: `${line}, which RT_CLAUDE_ACCOUNTS does not list (${accounts.map((x) => x.name).join(', ')})` };
  if (!signedIn(a, { env: c.env })) return { stop: `${line}, whose folder has no credentials: it is signed in by hand (docs/designs/train-dispatcher.md)` };
  const gated = (chosen?.account ?? unsetAccount(accounts, c.env)).name;
  if (a.name !== gated) {
    const gate = gateFor(c, run, n, a.name, 180_000);
    const verdict = String(gate.stdout ?? '').match(/^GATE: .*$/m)?.[0] ?? firstLine(gate);
    if (verdict !== 'GATE: GO') return { wait: `the gate for #${n}'s account \`${a.name}\` says ${verdict}` };
  }
  return { account: a, how: `#${n}'s **Claude account:** line` };
}

/** @param {{ account?: Account | null, how?: string | null }} on @param {Choice | null} chosen */
function accountSaid(c, on, chosen) {
  const a = on.account;
  const unsigned = chosen?.unsigned?.length ? `Not signed in, so never chosen: ${chosen.unsigned.map((x) => `\`${x}\``).join(', ')} (no credentials in its folder; the train dispatcher's page has the sign-in step).` : '';
  if (!a) return { step: null, lock: {}, push: '', byHand: '', comment: unsigned ? `\n\n${unsigned}` : '' };
  return {
    step: `on the Claude account ${a.name} (${on.how})`,
    lock: { account: a.name, resume: resumeLine(c, a) },
    push: `, Claude account ${a.name}`,
    byHand: ` in \`${resumeLine(c, a)}\`, its account ${a.name}`,
    comment: `\n\nOn the Claude account \`${a.name}\` (${on.how}; #1778); a conductor resumed by hand runs on it: \`${resumeLine(c, a)}\`.${unsigned ? ` ${unsigned}` : ''}`,
  };
}

/** The signed-in address in the profile Claude Code reads for that account (`oauthAccount.emailAddress`); null with its reason. */
function accountEmail(c, account) {
  const dir = account ? configDirOf(c, account)?.CLAUDE_CONFIG_DIR : c.env?.CLAUDE_CONFIG_DIR;
  const file = path.join(dir || c.home, '.claude.json');
  const shown = file.startsWith(`${c.home}/`) ? `~${file.slice(c.home.length)}` : file;
  try {
    const email = JSON.parse(fs.readFileSync(file, 'utf8'))?.oauthAccount?.emailAddress;
    return typeof email === 'string' && email ? { email, why: null } : { email: null, why: `${shown} names no signed-in account` };
  } catch (error) {
    return { email: null, why: `${shown} could not be read (${String(error?.code ?? error?.message ?? error).split('\n')[0].slice(0, 80)})` };
  }
}

/**
 * #2256: Claude's adapter for the host-neutral remote-access fact the dispatcher's lock, the snapshot and the start comment carry.
 * @param {any} c the tick's config @param {number} n @param {Account | null | undefined} account @param {string} since
 */
export function remoteAccess(c, n, account, since) {
  const { email, why } = accountEmail(c, account);
  return { host: 'claude', applicable: true, state: onKey(c) ? 'missing' : 'on', label: `Remote Control "${remoteName(n, c.deployment, c.systemName)}"`, account: email, account_why: why, remedy: "`/remote-control` in the conductor's pane", since };
}

/** The start comment's words for the fact. @param {ReturnType<typeof remoteAccess>} r */
export const remoteSaid = (r) => (r.state === 'missing' ? `no ${r.label} (an API key's session starts without it; the fix: ${r.remedy})` : `${r.label} on account ${r.account ? `\`${r.account}\`` : `not read (${r.account_why})`}`);

/** #2308: what a first start would stop on, set in the conductor's profile where it lacks it: the onboarding and its theme, Claude in Chrome's. */
export const FIRST_RUN = Object.freeze({ hasCompletedOnboarding: true, theme: 'dark', hasCompletedClaudeInChromeOnboarding: true });
const START_WATCH_MS = 55_000;

/** @param {any} c @param {Account | null | undefined} account @param {{ dry: boolean }} o */
function prepareLaunch(c, account, { dry }) {
  try {
    fillProfile(c, account ?? null, FIRST_RUN, dry);
    return { applicable: true, steps: [] };
  } catch (error) {
    const why = String(error?.message ?? error).split('\n')[0].slice(0, 160).split(`${c.home}/`).join('~/');
    return { applicable: true, steps: [`its CLI's first-run choices not settled (${why}): a first-run dialog may hold it, and the start's watch says so`] };
  }
}

/**
 * #2308: the host's launch contract, read by dispatch.mjs through neutral results: `prepare(c, account, { dry })` settles what a first
 * start would stop on ({ applicable, steps }), `observe(c, run, n, { sleep, from, until })` reads the start's screen ({ applicable,
 * state: 'ready' | 'dialog' | 'slow', at?, first?, key?, stand? }). A host with neither answers { applicable: false }.
 */
const CLAUDE_HOST = Object.freeze({ prepare: prepareLaunch, observe: observeStart });
/** `c.conductorHost` stands in for another host. */
const hostOf = (c) => c.conductorHost ?? CLAUDE_HOST;
/** The host's preparation, its steps for the start's line. @param {any} c @param {Account | null | undefined} account @param {{ dry: boolean }} o @returns {string[]} */
export const prepared = (c, account, o) => hostOf(c).prepare(c, account, o)?.steps ?? [];

const heldText = (c, n, seen) => `**#${n}'s conductor stands at a dialog at its start**${Number.isFinite(seen.at) ? ` (${Math.round(seen.at / 1000)} s after its launch)` : ''}: its pane shows "${seen.first}" and no input box, so its first turn has not begun. The dispatcher never answers it (#832): answer it in the pane (\`${attachLine(n, c.deployment, socketFor(c, n))}\`), and the conductor goes on (#2308).`;

/**
 * #2308: every launch's watch through its host, its first minute only: a dialog is reported and kept as the question its conductor
 * waits at (question-wait.mjs), a slow start is not. The step's words, or null; never throws.
 * @param {any} c @param {any} run @param {number} n
 * @param {{ sleep: (ms: number) => void, now: Date, startedAt: string, file: string, report: (key: string, text: string) => string }} o file: the dispatcher's state file; report: reportOnce's answer
 */
export function startHeld(c, run, n, { sleep, now, startedAt, file, report }) {
  let seen;
  try {
    seen = hostOf(c).observe(c, run, n, { sleep, from: c.startCheckMs ?? 0, until: c.startWatchMs ?? START_WATCH_MS });
  } catch {
    // As startFailure's pane read: a watch that cannot read holds the start back no more than a slow one.
    return null;
  }
  if (!seen?.applicable || seen.state !== 'dialog') return null;
  const reported = report(':dialog', heldText(c, n, seen));
  const asked = { train: n, startedAt, key: seen.key ?? seen.first, stand: seen.stand ?? null, seenAt: now.toISOString(), waits: true, startup: true, ...(/^reported nowhere/.test(reported) ? {} : { saidAt: now.toISOString() }) };
  try {
    fs.writeFileSync(file, JSON.stringify({ ...readJson(file), prompt: asked }));
  } catch {
    // Unkept, the tick's question watch still finds a dialog it can read.
  }
  return `HELD at a dialog at its start ("${seen.first}"); ${reported}`;
}

/** #2257: the version of the recovery record a start writes into its lock; a lock without it is resumed by a person. */
export const RECOVERY = 1;
export const RESUMED_STAGE = 'conductor_resumed';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const after = (argv, flag) => argv[argv.indexOf(flag) + 1];

/** The Claude session a start names (`--session-id`), so that a resume can name it again; a dry run draws none. @param {boolean} dry */
export const newSession = (dry) => (dry ? null : randomUUID());

/**
 * #2257: what a resume replays, the start's own words: its Claude session, its folder, its account and profile, its launch options and its boot.
 * @param {any} c @param {Account | null | undefined} account @param {string[]} args conductorCommand's tmux words, the prompt last @param {string | null | undefined} boot
 */
export function recoveryOf(c, account, args, boot) {
  if (!args.includes('--session-id')) return null;
  return { v: RECOVERY, host: 'claude', session: after(args, '--session-id'), dir: after(args, '-c'), account: account?.name ?? null, profile: account ? account.dir : c.env?.CLAUDE_CONFIG_DIR || null, inherited: account ? null : c.env?.CLAUDE_CONFIG_DIR || null, boot: boot ?? bootIdOf(), argv: args.slice(0, -1) };
}

function unfit(r) {
  if (r?.v !== RECOVERY || r.host !== 'claude') return 'its lock holds no recovery record of this version (a start before #2257)';
  const whole = UUID.test(String(r.session)) && typeof r.dir === 'string' && typeof r.boot === 'string' && r.boot && 'inherited' in r && Array.isArray(r.argv) && after(r.argv, '--session-id') === r.session && after(r.argv, '-c') === r.dir;
  return whole ? null : 'its recovery record is incomplete';
}

/**
 * #2257: the host's contract, which a cluster adapter implements too: `gone` is the conductor's session (sessionAlive here), `why`
 * says whether that loss is a host restart's, resumed, or anything else, a person's; `resume` is resumeArgs, the start's own launch.
 * @param {any} lock @param {{ boot: string | null, beat?: any, exists?: (dir: string) => boolean }} o
 * @returns {{ resume: true } | { why: string, crash?: true }}
 */
function lostWhy(lock, { boot, beat = null, exists = fs.existsSync }) {
  const r = lock.recovery;
  const bad = unfit(r) ?? (Number.isFinite(Date.parse(lock.startedAt ?? '')) ? null : 'its lock names no start');
  if (bad) return { why: bad };
  if (!boot) return { why: "this host's boot id could not be read" };
  if (lock.gone) return { why: `a tick found it gone at ${lock.gone} with the host up since its last launch: a crash` };
  if (lock.resumedBoot === boot) return { why: `it was resumed once in this boot already, at ${lock.resumedAt}`, crash: true };
  if ((lock.resumedBoot ?? r.boot) === boot) return { why: 'the host has not restarted since its start: a crash', crash: true };
  if (beat?.clock?.bootId === boot && beat.at >= (lock.resumedAt ?? lock.startedAt)) return { why: `its heartbeat of ${beat.at} was written in this boot: a conductor resumed by hand is at work` };
  if (!exists(r.dir)) return { why: `its folder ${r.dir} is gone` };
  return { resume: true };
}

/** The start's launch, its session named again (`--resume`), the resume's prompt in place of the start's. */
export const resumeArgs = (r, words) => [...r.argv.map((a, i) => (a === '--session-id' && r.argv[i + 1] === r.session ? '--resume' : a)), words];
/** @param {number} t @param {string} why the prompt's first sentence: who resumed it, and after what */
const resumeWords = (c, t, why, background) => prompt('conductor/resume', { n: String(t), why, background, doorbell: doorbellCommand(c, t) });

/** A start with no account chosen handed tmux the tick's CLAUDE_CONFIG_DIR, its login shell free to set its own: its resume hands tmux the same. */
const resumeEnv = (r) => (r.account ? null : { CLAUDE_CONFIG_DIR: r.inherited ?? undefined });

const seenAt = (c, t, lock) => Math.max(...[readJson(heartbeatFile(t, c.beatDir))?.at, lock.startedAt, lock.resumedAt].map((x) => Date.parse(x ?? '')).filter(Number.isFinite));
const keyOf = (t, lock) => `${t}:${lock.startedAt}${lock.resumedAt ? `:${lock.resumedAt}` : ''}`;

/** A beat older than the lock's start is an earlier run's. Never throws. */
export function lastSeen(c, t, lock, now) {
  const beat = readJson(heartbeatFile(t, c.beatDir));
  const at = Date.parse(beat?.at ?? '');
  const started = Date.parse(lock?.startedAt ?? '');
  if (!Number.isFinite(at) || (Number.isFinite(started) && at < started)) return `No heartbeat of this run of #${t} is on record, so it was last seen when the lock was taken.`;
  const minutes = Math.max(0, Math.floor((now.getTime() - at) / 60_000));
  const line = String(beat.line ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return `Its conductor was last seen at ${utcMinute(new Date(at))}, ${ago(minutes)} ago (its last heartbeat${line ? `: "${line}"` : ''}).`;
}

/** @typedef {{ title: (t: number) => string, ref: string, background: string, then: (t: number) => string, key: string, detail: string, push: string, line: string }} How */
/** @type {How} */
const RESTART = Object.freeze({ title: (t) => `The dispatcher resumed #${t}'s conductor after a host restart`, ref: '#2257', background: 'nothing in the background outlives a restart.', then: () => "A second loss in this boot is a person's, reported as a stale lock.", key: '', detail: '', push: 'after a host restart', line: 'after a host restart' });
/** @type {How} */
const BY_HAND = Object.freeze({ title: (t) => `#${t}'s conductor was resumed by hand, \`${systemPrefix()}train/dispatch.sh --resume-train ${t}\``, ref: '#2376', background: 'the host did not restart, so a lane or a command it started may still run, and the prompt asks it to look for them before it starts a lane again.', then: (t) => `#${t} was not moved again and the start's notice was not pushed again. A host restart from here is resumed by the tick (#2257); any other loss is reported as a stale lock again.`, key: ':hand', detail: 'by hand · ', push: 'by hand (--resume-train)', line: 'by hand' });

/** The resume's comment, journal row and push, and the tick's line. */
function resumedSaid(c, t, { lock, now, boot, seen, down, notify, journal, say, how = RESTART }) {
  const r = lock.recovery;
  const on = r.account ? `the Claude account \`${r.account}\`` : "the start's Claude profile";
  const posted = say(`🔁 **${how.title(t)}** at ${utcMinute(now)}, down ${down} min (last seen ${utcMinute(new Date(seen))}): the same Claude session \`${r.session}\` in \`${tilde(c, r.dir)}\`, on ${on}${r.profile ? ` (\`${tilde(c, r.profile)}\`)` : ''}, with its start's own options and \`--resume\` (${how.ref}). No account was chosen again and no checkout moved. Its prompt asks it to arm its doorbell and heartbeat again and to look at each lane's worktree: ${how.background} ${how.then(t)}`);
  try {
    journal(trainEventRow({ train: t, stage: RESUMED_STAGE, key: `${lock.startedAt}${how.key}:${boot}${how.key ? `:${now.toISOString()}` : ''}`, ts: now.toISOString(), detail: `${how.detail}down ${down} min · Claude session ${r.session} · tmux ${sessionOf(t)}`, source: 'dispatcher', recordedAt: now.toISOString() }));
  } catch {
    // A row that could not be made costs the resume nothing; the comment is the record.
  }
  const pushed = notify(`Train dispatcher: #${t} resumed ${how.push}, down ${down} min (its own Claude session, tmux ${sessionOf(t)}).`, { kind: 'resume' });
  const notes = [...(posted ? [] : ['the comment was not posted']), ...(pushed ? [] : [pushed === null ? PUSH_OFF : 'the push reached no channel'])];
  return [`RESUMED #${t}'s conductor ${how.line}, down ${down} min: Claude session ${r.session}, tmux ${sessionOf(t)}`, ...notes].join('; ');
}

/**
 * #2257: a running train's conductor lost to a host restart is resumed on the tick, its own session, once a boot. Every other
 * loss is the stale lock's report: `why` says why it was not resumed, `key` keys that report.
 * @param {any} c @param {(cmd: string, args: string[], o?: object) => any} run
 * @param {{ t: number, lock: any, dry: boolean, now: Date, boot?: string | null, files: { lock: string, paused: string, state: string }, notify: (m: string, about: object) => boolean | null, journal: (row: object) => void, say: (body: string) => boolean, sleep: (ms: number) => void }} o
 * @returns {{ step: string } | { why: string, key: string }}
 */
export function resumeLost(c, run, { t, lock, dry, now, boot, files, notify, journal, say, sleep }) {
  boot ??= bootIdOf();
  const lost = lostWhy(lock, { boot, beat: readJson(heartbeatFile(t, c.beatDir)) });
  const keep = (fields) => fs.writeFileSync(files.lock, `${JSON.stringify({ ...lock, ...fields })}\n`);
  if ('why' in lost) {
    try {
      if (lost.crash && !dry) keep({ gone: now.toISOString() });
    } catch {
      // Unmarked, a later boot may resume it; this tick's report still says why it was not.
    }
    return { why: `Not resumed (#2257): ${lost.why}.`, key: keyOf(t, lock) };
  }
  const r = lock.recovery;
  const seen = seenAt(c, t, lock);
  const down = Math.max(0, Math.floor((now.getTime() - seen) / 60_000));
  const args = resumeArgs(r, resumeWords(c, t, `the host restarted, and the train dispatcher resumed this session of yours after ${down} min down (#2257).`, 'Nothing you ran in the background survived the restart.'));
  if (dry) return { step: `would resume #${t}'s conductor, lost to a host restart (down ${down} min): ${[c.tmux, ...args.slice(0, -1)].map(quote).join(' ')}` };
  if (fs.existsSync(files.paused)) return { step: `#${t}'s conductor not resumed: paused during this tick` };
  return relaunch(c, run, t, { lock, args, keep, now, boot, seen, down, files, notify, journal, say, sleep });
}

/**
 * The lock first (its resume and boot; a `gone` mark lifted), then the start's launch with `--resume`; a session that does not stay up is
 * marked gone with it, so no later boot replays it either.
 * @param {any} c @param {any} run @param {number} t @param {Record<string, any>} o
 * @returns {{ step: string } | { why: string, key: string }}
 */
function relaunch(c, run, t, { lock, args, keep, now, boot, seen, down, files, notify, journal, say, sleep, how = RESTART }) {
  const resumed = { resumedAt: now.toISOString(), resumedBoot: boot, gone: undefined };
  const unkept = keepFailure(keep, resumed);
  if (unkept != null) return { why: `Not resumed (${how.ref}): its lock, which keeps one resume a boot, could not be written (${unkept}).`, key: keyOf(t, lock) };
  const made = launch(c, run, { n: t, args, timeout: 30_000, ...resumeEnvOf(lock.recovery) });
  sleep(c.startCheckMs);
  if (sessionAlive(c, run, t) !== true) return diedAtOnce(t, { lock, resumed, keep, now, how, made });
  const step = resumedSaid(c, t, { lock, now, boot, seen, down, notify, journal, say, how });
  return { step: [step, ...made.said, startHeld(c, run, t, { sleep, now, startedAt: lock.startedAt, file: files.state, report: reportBy(say, notify) })].filter(Boolean).join('; ') };
}

/** The first line of why the lock was not written, null once it was. @param {(fields: object) => void} keep @param {object} fields */
export function keepFailure(keep, fields) {
  try {
    keep(fields);
    return null;
  } catch (error) {
    return String(error?.message ?? error).split('\n')[0].slice(0, 120);
  }
}

/** @param {any} r the lock's recovery record */
export const resumeEnvOf = (r) => (resumeEnv(r) ? { env: resumeEnv(r) } : {});

/** A relaunch that did not stay up, its lock marked gone with it. @param {number} t @param {Record<string, any>} o */
export function diedAtOnce(t, { lock, resumed, keep, now, made, how = RESTART }) {
  // Unmarked, a later boot may try it once more; this report says it died.
  keepFailure(keep, { ...resumed, gone: now.toISOString() });
  return { why: `Its ${how === RESTART ? 'one resume in this boot' : 'resume by hand'}, at ${utcMinute(now)}, did not stay up (${made.status === 0 ? 'its session ended at once' : `tmux: ${firstLine(made)}`}; ${how.ref}).`, key: keyOf(t, { ...lock, ...resumed }) };
}

/** Whether the train took the comment: by the tick's own tool, or the tracker a test brings. @param {any} c @param {typeof runner} run @param {number} n @param {string} body */
const commented = (c, run, n, body) => (c.tracker ?? portsAt(hostHere(), deployment().repo, { gh: ghVia(c.gh, run) }).tracker).comment(n, body).ok;

/** A held start's report, on the train and as a push. @param {(body: string) => boolean} say @param {(m: string, about: object) => boolean | null} notify */
export const reportBy = (say, notify) => (_key, text) => ([say(`⚠️ ${text}`), notify(`Train dispatcher: ${text.replace(/\*\*|`/g, '')}`, { kind: 'report' })].some(Boolean) ? 'reported' : 'reported nowhere');

/** #2376: the stale lock's way back, named only where the lock holds a record `--resume-train` can replay. @param {number} t */
export function resumeHint(c, t, lock, boot = bootIdOf()) {
  const working = atWork(c, t, lock, boot);
  if (working) return `Its heartbeat of ${working} says a conductor resumed outside tmux is at work, so \`--resume-train\` refuses while it is`;
  return unfit(lock.recovery) ? `Resume #${t} by hand (a session reading #${t}${lock.resume ? `, started as \`${lock.resume}\`, its Claude account ${lock.account}` : ''})` : `Resume it with \`${systemPrefix()}train/dispatch.sh --resume-train ${t}\`, its own Claude session from the lock's record (#2376)`;
}

/** The heartbeat that says a conductor resumed outside tmux is at work: one after the tick marked it gone, or one of a boot after its last launch's. */
function atWork(c, t, lock, boot) {
  const beat = readJson(heartbeatFile(t, c.beatDir));
  const at = Date.parse(beat?.at ?? '');
  const gone = Date.parse(lock.gone ?? '');
  const laterBoot = Boolean(boot) && beat?.clock?.bootId === boot && (lock.resumedBoot ?? lock.recovery?.boot) !== boot && at >= Date.parse(lock.resumedAt ?? lock.startedAt ?? '');
  return Number.isFinite(at) && ((Number.isFinite(gone) && at > gone) || laterBoot) ? beat.at : null;
}

/**
 * #2376: a person's resume of a running train's dead conductor, from the recovery record its lock keeps (#2257): never a tick's, whatever
 * the mode (the owner's go, 2026-12-13). It refuses a train that is not running, a live conductor and a lock it cannot replay, each with why.
 * @param {any} c @param {number} n @param {any} d dispatch.mjs's HAND
 * @returns {Promise<{ ok: boolean, text: string }>}
 */
export async function resumeTrain(c, n, d, { run = runner, now = new Date(), notify = (m, about) => d.notifyCmd(m, { ...about, env: c.env }), sleep = d.sleep, boot = bootIdOf(), put = record } = {}) {
  const f = d.filesOf(c);
  const said = (text, ok = false) => (d.writeLog(c, d.logLine(now, n, null, 'by hand (--resume-train)', text)), { ok, text });
  const lock = readJson(f.lock);
  const refused = resumeRefusal(c, run, n, { d, lock, file: f.lock, boot });
  if (refused) return said(`not resumed: ${refused}`);
  const r = lock.recovery;
  const seen = seenAt(c, n, lock);
  const down = Math.max(0, Math.floor((now.getTime() - seen) / 60_000));
  const args = resumeArgs(r, resumeWords(c, n, `your conductor stopped, and a person resumed this session of yours with dispatch.sh --resume-train ${n} after ${down} min down (#2376).`, `The host did not restart, so a lane or a command you started may still run: before you start a lane again, look for its process group (${systemPrefix()}train/lane-watch.mjs --train ${n}) and for processes still at work in its worktree, and stop or wait for them.`));
  const rows = [];
  const keep = (fields) => fs.writeFileSync(f.lock, `${JSON.stringify({ ...lock, ...fields })}\n`);
  const say = (body) => commented(c, run, n, `${body}\n\n<sub>\`${systemPrefix()}train/dispatch.sh --resume-train\` (#2376); \`docs/designs/train-dispatcher.md\` has the rules.</sub>`);
  const out = relaunch(c, run, n, { lock, args, keep, now, boot, seen, down, files: f, notify, journal: (row) => rows.push(row), say, sleep, how: BY_HAND });
  if (rows.length) await put({ train_events: rows });
  return 'step' in out ? said(out.step, true) : said(`not resumed: ${out.why}`);
}

/** Why `--resume-train` would not resume #n, or null. @param {any} c @param {any} run @param {number} n @param {{ d: any, lock: any, file: string, boot: string | null }} o */
function resumeRefusal(c, run, n, { d, lock, file, boot }) {
  if (Number(lock?.train) !== n) return lock ? `the lock ${file} is #${lock.train}'s, not #${n}'s` : `no lock holds #${n}'s recovery record (--status shows the lock)`;
  const state = d.readTrain(c, run, n)?.state;
  if (state !== 'running') return `#${n} reads ${state ?? 'a state that could not be read'}, not running: only a running train's conductor is resumed`;
  const alive = sessionAlive(c, run, n);
  if (alive !== false) return alive ? `#${n}'s conductor is alive (tmux ${sessionOf(n)} is open), and a train has one conductor` : `tmux could not be asked about ${sessionOf(n)}`;
  const working = atWork(c, n, lock, boot);
  if (working) return `its heartbeat of ${working}, written after its conductor was lost, says a conductor resumed outside tmux is at work, and a train has one conductor`;
  const bad = lock.launched === false ? 'its start is not finished, and the next tick finishes it (#1990)' : unfit(lock.recovery) ?? (fs.existsSync(lock.recovery.dir) ? null : `its folder ${lock.recovery.dir} is gone`);
  return bad && `${bad}; resume #${n} by hand (a session reading #${n})`;
}

export const NEVER_PAST = ['G', '1'];
const item = (x) => `${x.id}. ${x.text}`;

export const pastRedComment = (n, red, now) =>
  `🚦 **Started by hand past a red signal** at ${utcMinute(now)}: \`dispatch.sh --start ${n}\` (#1873), a person's command in manual mode. Only the signal's verdict was skipped: the start was the dispatcher's own (the state, the roles, the account and its gate, the plan, the lock). Red when it started:\n\n${red.map((x) => `- ${item(x)}`).join('\n')}\n\n<sub>\`${systemPrefix()}train/dispatch.sh --start\`; \`docs/designs/train-dispatcher.md\` has when it is allowed.</sub>`;

/** #2376: `--start` on a running train whose conductor is gone names the command that resumes it. */
function deadHere(c, run, n, d) {
  const lock = readJson(d.filesOf(c).lock);
  if (Number(lock?.train) !== n || sessionAlive(c, run, n) !== false) return '';
  return d.readTrain(c, run, n)?.state === 'running' ? `; #${n} is running and its conductor is gone. ${resumeHint(c, n, lock)}` : '';
}

/** Refused unless the signal judges N red with its go ticked and no train running; then dispatch.mjs's own start(). @returns {{ ok: boolean, text: string }} */
export function startByHand(c, n, d, { run = runner, now = new Date(), notify = (m, about) => d.notifyCmd(m, { ...about, env: c.env }), sleep = d.sleep, repo = null, makeUp = (t) => makeUpRefusal(t, { spawn: run }) } = {}) {
  const steps = [];
  const said = (light, text, ok = false) => {
    const line = [text, ...steps].join('; ');
    d.writeLog(c, d.logLine(now, n, light, 'by hand (--start)', line));
    return { ok, text: line };
  };
  const f = d.filesOf(c);
  if (fs.existsSync(f.paused)) return said(null, 'not started: the dispatcher is paused (--resume first)');
  if (fs.existsSync(f.lock)) return said(null, `not started: the lock ${f.lock} is held, and one train runs at a time (--status shows it)${deadHere(c, run, n, d)}`);
  const chosen = choiceOf(c, run, steps);
  const r = run(c.signal[0], [...c.signal.slice(1), '--json'], { timeout: 15 * 60_000, env: configDirOf(c, chosen?.account) });
  let sig = null;
  try {
    sig = JSON.parse(String(r.stdout ?? '').trim().split('\n').at(-1));
  } catch {
    sig = null;
  }
  if (!sig?.outcome || sig.outcome === 'error') return said(null, `not started: the signal could not be read (${sig?.line ?? firstLine(r)})`);
  // A red Ambulance behind a red train is the signal's `also`: it may go past its own red too.
  const ambulance = sig.outcome === 'red' && sig.also?.train === n;
  if (sig.train !== n && !ambulance) return said(sig.signal, `not started: the signal judges ${sig.train == null ? 'no ready train' : `#${sig.train}`}, not #${n} (${sig.line})`);
  if (sig.outcome !== 'red') return said(sig.signal, `not started: the signal is ${sig.outcome} for #${n}, so a tick starts it (--kick for one now)`);
  const red = (ambulance ? sig.also.failing : sig.failing) ?? [];
  const held = red.filter((x) => NEVER_PAST.includes(x.id));
  if (held.length) return said(sig.signal, `not started: ${held.map(item).join('; ')} (never started past)`);
  const refused = makeUp(n);
  if (refused) return said(sig.signal, `not started: ${refused}`);
  let planOn = null;
  const step = d.start(c, run, notify, n, sig.signal, { dry: false, now, sleep, repo: () => (planOn ??= repo ?? d.planRepo(c, run, true)), chosen });
  if (!step.startsWith('STARTED')) return said(sig.signal, step);
  const posted = commented(c, run, n, pastRedComment(n, red, now));
  return said(sig.signal, `${step}; past the red: ${red.map((x) => x.id).join(', ')}${posted ? '' : ' (the comment naming them was not posted)'}`, true);
}
