#!/usr/bin/env node
// @ts-check
// node rational-trains/train/setup/wizard.mjs [--plan] [--answers <file>] [--dry-run] [--only <step>] [--confirm] [--yes <ids>]
//   [--quick] [--root DIR] [--json]   the steps of steps/NN-<id>.mjs in file-name order; exit 0 finished, 1 not finished, 2 refused, 64 usage
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { readJson } from '../../lib/files.mjs';
import { checkoutRoot, ConfigError, ENV_FILE, homePath, isMainModule, loadSettings, nearest, parseRemote, REGISTRY, REPO_ROOT, stateFolder } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemPrefix } from '../../lib/system-root.mjs';
import { hostFor, portsAt, valueOf } from '../../lib/code-host/hosts.mjs';
import { ownGitEnv } from '../../lib/code-host/own-git.mjs';
import { FACTS_BRANCH } from '../wizard-changes.mjs';

export const STEPS_DIR = fileURLToPath(new URL('steps', import.meta.url));
const KINDS = Object.freeze(['yes', 'terminal', 'person']);
const BAD = '❌';
export const NO_KEY = `the wizard never takes a key: put it in ${ENV_FILE} yourself`;
const STEP_FILE = /^\d\d-([a-z][a-z0-9-]*)\.mjs$/;
export const KEPT_ANSWERS = 'setup-answers.json';
const KEY_PREFIX = /(?:^|[^A-Za-z0-9])(?:sk-|ghp_|github_pat_|AIza|gho_|ghu_|ghs_|ghr_)/;
const KEY_SHAPE = /^[A-Za-z0-9+/=]{32,}$/;
const HIDDEN = '(a secret, not shown)';
const USAGE = `usage: node ${systemPrefix()}train/setup/wizard.mjs [--plan] [--answers <file>] [--dry-run] [--only <step>] [--confirm] [--yes <ids>] [--quick] [--root DIR] [--json]`;

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} RunResult
 * @typedef {{ root: string | null, home: string, env: Record<string, string | undefined>, dryRun: boolean, tty: boolean,
 *   run: (file: string, args: string[], o?: { timeoutMs?: number, env?: Record<string, string | undefined> }) => RunResult, gh: import('../../lib/code-host/hosts.mjs').Runner, host?: import('../../lib/code-host/hosts.mjs').Adapter,
 *   say: (line: string) => void, note?: (line: string) => void, ask: (question: string) => Promise<boolean>, prompt: (question: string, o?: Prompting) => Promise<string | null>,
 *   settings: (env?: Record<string, string | undefined>) => import('../../lib/settings.mjs').Settings }} Io  note: said at once, beside the report, while a step waits for the person; prompt: null once the input ends (Ctrl+D, Ctrl+C)
 * @typedef {{ hidden?: boolean, signal?: AbortSignal }} Prompting  hidden: what is typed is not shown; signal: gives the question up
 * @typedef {{ id: string, text: string, default?: unknown, why?: string, valid?: RegExp | ((value: string) => boolean), consent?: boolean, lateDefault?: boolean, current?: string, essential?: boolean, fresh?: boolean, invalid?: string, was?: Readonly<Record<string, string>>, when?: { question: string, is: readonly string[] } }} Question  current: the value already set, which an unanswered question keeps (#687); essential: a quick start asks it too (#669); fresh: only an answer given to this run counts, never one kept from an earlier run (#2599); invalid: why `valid` refuses an answer; was: the words an answer had before, each with today's, read from a file (#2869); when: asked only where that question of the same step has one of these answers (#2966)
 * @typedef {{ id: string, kind: string, argv: string[], why?: string, timeoutMs?: number, chained?: boolean }} Command  kind: whose consent, never whose identity; every command runs as the operator's gcloud account, never RT_GCP_ACCOUNT (#523); chained: runs only once the command before it ran (#1870)
 * @typedef {{ lines: { mark: string, text: string }[], status: number, commands?: Command[], planned?: Record<string, string>, next?: { what: string, step: string | null, tool?: string[], argv?: string[], unless?: string }[], detail?: string[], stage?: string, reread?: string[] }} Applied  planned: what the step would write, read by the steps after it in a dry run (#591); next: items another step repairs, null the system's own code (#688), or the command that makes them (#723), dropped once the step's command `unless` ran (#2305); detail: a tool's own lines, kept for --json alone (#685); stage: a round done, said in place of "not finished" (#1105); reread: steps whose reading this one changed (#2966), one already run to run again, so it may only read
 * @typedef {{ step: string | null, what: string, whose: keyof typeof WHOSE, command: string }} Next
 * @typedef {{ facts: Record<string, unknown>, steps: string[], done?: Record<string, { status: number, bad: string[] }> }} Ctx
 * @typedef {{ id: string, title: string, detect: (io: Io, ctx: Ctx) => unknown, questions: (facts: any, ctx: Ctx) => Question[],
 *   settled?: (facts: any, ctx: Ctx) => Record<string, string>,
 *   apply: (facts: any, answers: Record<string, unknown>, io: Io, ctx: Ctx) => Applied | Promise<Applied>,
 *   after?: (facts: any, io: Io, ctx: Ctx) => Applied | Promise<Applied> }} Step
 */

/** @param {string} [dir] @returns {Promise<Step[]>} */
export async function loadSteps(dir = STEPS_DIR) {
  /** @type {Step[]} */
  const steps = [];
  for (const file of fs.readdirSync(dir).filter((f) => STEP_FILE.test(f)).sort()) {
    const id = /** @type {RegExpExecArray} */ (STEP_FILE.exec(file))[1];
    const step = (await import(pathToFileURL(path.join(dir, file)).href)).step;
    const whole = step?.id === id && step.title && ['detect', 'questions', 'apply'].every((f) => typeof step[f] === 'function');
    if (!whole || steps.some((s) => s.id === id)) throw new Error(`steps/${file}: exports no step { id: '${id}', title, detect, questions, apply } of its own`);
    steps.push(step);
  }
  return steps;
}

const UNSEEN = () => new Writable({ write: (_chunk, _encoding, done) => done() });

/** @param {string} question @param {Prompting} [o] @returns {Promise<string | null>} */
async function prompt(question, { hidden = false, signal } = {}) {
  // A terminal's own echo is off only while readline reads it as one, so a hidden question is asked after that.
  const rl = createInterface({ input: process.stdin, output: hidden ? UNSEEN() : process.stderr, ...(hidden && { terminal: Boolean(process.stdin.isTTY) }) });
  if (hidden) process.stderr.write(question);
  try {
    return await /** @type {Promise<string | null>} */ (
      new Promise((resolve) => {
        rl.once('close', () => resolve(null));
        rl.question(question, { signal }).then(resolve, () => resolve(null));
      })
    );
  } finally {
    rl.close();
    if (hidden) process.stderr.write('\n');
  }
}

/** @param {{ root: string | null, host?: Io['host'] }} o host: in place of the one RT_CODE_HOST names @returns {Io} */
export function wizardIo({ root, host }) {
  const env = process.env;
  /** @type {Io['settings']} */
  const settings = (over = env) => loadSettings({ env: over, root, repoRoot: root ?? REPO_ROOT });
  return {
    ...(host ? { host } : {}),
    root,
    home: os.homedir(),
    env,
    dryRun: false,
    tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    run: (file, args, { timeoutMs = 30_000, env: own } = {}) => {
      let given = own ? { ...env, ...own } : env;
      try {
        // Read at each command: a step may have connected the account since the last.
        given = ownGitEnv({ env: given, settings: () => settings(given), cwd: root ?? REPO_ROOT, unread: true });
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        if (file === 'git') return { status: 1, stdout: '', stderr: error.message };
      }
      const r = spawnSync(file, args, { encoding: 'utf8', timeout: timeoutMs, env: given, stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    gh: (args, input, opts) => hostFor({ host, settings }).runner(args, input, opts),
    say: (line) => console.log(line),
    note: (line) => console.error(line),
    ask: async (question) => /^y(es)?$/i.test((await prompt(question))?.trim() ?? ''),
    prompt,
    settings,
  };
}

/** The environment wins over a file, as the loader reads it, so a planned value fills only what it leaves unset. @param {Io} io @param {Record<string, string>} planned @returns {Io} */
export function withPlanned(io, planned) {
  const env = { ...io.env };
  for (const [name, value] of Object.entries(planned)) {
    const was = REGISTRY.find((e) => e.variable === name)?.was;
    if (!env[name]?.trim() && !(was && env[was]?.trim())) env[name] = value;
  }
  return { ...io, env, settings: (over = env) => io.settings(over) };
}

/** @param {Io} io @returns {string[]} */
const secretValues = (io) => {
  const settings = io.settings();
  return REGISTRY.filter((e) => e.secret).flatMap((e) => [io.env[e.variable], settings.atLevel(e.key, 'local')].map((v) => v?.trim() ?? '').filter(Boolean));
};
/** @param {string} text @param {string[]} secrets */
const holds = (text, secrets) => secrets.some((s) => text === s || (s.length >= 8 && text.includes(s)));
/** @param {string} text @param {string[]} secrets */
const hide = (text, secrets) => secrets.reduce((t, s) => (s.length >= 8 ? t.split(s).join(HIDDEN) : t === s ? HIDDEN : t), text);

/** A string holding a secret's value is dropped, with its key. @param {unknown} value @param {string[]} secrets @returns {unknown} */
function scrub(value, secrets) {
  if (typeof value === 'string') return holds(value, secrets) ? undefined : value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, secrets)).filter((v) => v !== undefined);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => ((v = scrub(v, secrets)) === undefined ? [] : [[k, v]])));
}

/** @param {string} name */
const entryOf = (name) => {
  const last = name.split('.').at(-1)?.toLowerCase();
  return REGISTRY.find((e) => e.variable.toLowerCase() === last || e.key.toLowerCase() === last);
};
/** @param {RegExp | ((value: string) => boolean)} valid @param {string} value */
const accepts = (valid, value) => (typeof valid === 'function' ? valid(value) : valid.test(value));
/** @param {string} name @param {string[]} names */
const nearestOf = (name, names) => {
  const near = nearest(name, /** @type {any} */ (names.map((variable) => ({ variable }))));
  return near ? `; the nearest known one is ${near.variable}` : '';
};
const looksLikeKey = (/** @type {string} */ name) => `${name}: its value looks like a key, and ${NO_KEY}`;

/** Before any step runs: a key's name, a key's prefix, or a key's shape where the registry's validator refuses it. @param {unknown} answers */
function keyRefusals(answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return ['the answers file holds no JSON object { "<step>.<question>": value }'];
  return Object.entries(answers).flatMap(([name, value]) => {
    const entry = entryOf(name);
    if (entry?.secret) return [`${name}: ${NO_KEY}`];
    if (!['string', 'number', 'boolean'].includes(typeof value)) return [`${name}: not a string, a number or true/false`];
    if (typeof value !== 'string') return [];
    if (KEY_PREFIX.test(value)) return [looksLikeKey(name)];
    return entry && KEY_SHAPE.test(value) && !homePath(value) && !accepts(entry.valid, value) ? [looksLikeKey(name)] : [];
  });
}

/** An answer to a question its step no longer asks (#441), and the settlement its step's settled() names (#537). @param {Record<string, unknown>} answers @param {Map<string, Question>} known @param {Record<string, string>} bySteps each step's settled(), by `<step>.<question>` @returns {Map<string, string>} */
function settledAnswers(answers, known, bySteps) {
  return new Map(
    Object.keys(answers).flatMap((name) => {
      const by = !known.has(name) && bySteps[name];
      return by ? [/** @type {[string, string]} */ ([name, by])] : [];
    }),
  );
}

/** #2869: each answer in the words its question had before, put into today's. @param {Record<string, unknown>} answers @param {Map<string, Question>} known */
function putIntoWords(answers, known) {
  for (const [name, value] of Object.entries(answers)) {
    const was = known.get(name)?.was;
    if (was && Object.hasOwn(was, String(value))) answers[name] = was[String(value)];
  }
}

/** Once the questions are known, before any apply. @param {Record<string, unknown>} answers @param {Map<string, Question>} known @param {Set<string>} notRun @param {Map<string, string>} [settled] */
function answerRefusals(answers, known, notRun, settled = new Map()) {
  return Object.entries(answers).flatMap(([name, value]) => {
    const question = known.get(name);
    if (!question) return notRun.has(name.split('.')[0]) || settled.has(name) ? [] : [`${name}: no such question${nearestOf(name, [...known.keys()])}`];
    if (typeof value !== 'string') return [];
    const entry = entryOf(question.id);
    const valid = question.valid ?? entry?.valid;
    if (!valid) return KEY_SHAPE.test(value) && !homePath(value) ? [looksLikeKey(name)] : [];
    return accepts(valid, value) ? [] : [`${name}: ${question.invalid ?? entry?.invalid ?? 'is not valid'} (the value is not shown)`];
  });
}

/** null: free text, asked in words (#590). @param {Question} q @returns {string[] | null} */
export function choicesOf(q) {
  const words = q.valid instanceof RegExp ? /^\^\(\?:([a-z]+(?:\|[a-z]+)+)\)\$$/.exec(q.valid.source)?.[1].split('|') : null;
  return !words ? null : words.includes('yes') && words.includes('no') ? ['yes', 'no'] : words;
}

/** @param {{ step: Step, questions: Question[] }[]} asked @returns {Map<string, Question>} by `<step>.<question>` */
const knownOf = (asked) => new Map(asked.flatMap(({ step, questions }) => questions.map((q) => /** @type {[string, Question]} */ ([`${step.id}.${q.id}`, q]))));

/** A quick start keeps a set value and a safe default; consent and a question with no default are never defaulted. @param {Question} q */
export const quickAsks = (q) => q.current == null && Boolean(q.essential || q.consent || (q.default == null && !q.lateDefault));

/** #2966: whether a question's `when` holds, by the answer its step's other question has or keeps. @param {string} name @param {Question} q @param {Map<string, Question>} known @param {Record<string, unknown>} answers */
function meant(name, q, known, answers) {
  if (!q.when) return true;
  const on = `${name.split('.')[0]}.${q.when.question}`;
  const other = known.get(on);
  return q.when.is.includes(String(answers[on] ?? other?.current ?? other?.default));
}

/**
 * A question that waits for another one still open is open too, and settled by it as the person answers.
 * @param {{ step: Step, questions: Question[] }[]} asked @param {Record<string, unknown>} answers @param {boolean} [quick]
 * @returns {{ name: string, q: Question, progress: { step: number, steps: number, question: number, questions: number } }[]}
 */
function openQuestions(asked, answers, quick = false) {
  const known = knownOf(asked);
  const asks = (/** @type {string} */ name, /** @type {Question} */ q) => !(name in answers) && (!quick || quickAsks(q));
  const waits = (/** @type {string} */ name) => known.has(name) && asks(name, /** @type {Question} */ (known.get(name)));
  const open = asked.flatMap(({ step, questions }, n) => questions.map((q) => ({ name: `${step.id}.${q.id}`, q, step: n + 1 }))).filter(({ name, q }) => asks(name, q) && (meant(name, q, known, answers) || waits(`${name.split('.')[0]}.${q.when?.question}`)));
  return open.map(({ step, ...o }, k) => ({ ...o, progress: { step, steps: asked.length, question: k + 1, questions: open.length } }));
}

/** @param {unknown} value @param {string} [key] @returns {string[]} */
const factLines = (value, key = '') =>
  value && typeof value === 'object' && !Array.isArray(value) && (!key || Object.keys(value).length)
    ? Object.entries(value).flatMap(([k, v]) => factLines(v, key ? `${key}.${k}` : k))
    : [`${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`];

/** @param {string} arg */
const quoted = (arg) => (/^[A-Za-z0-9_./=:@%+,-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);

/** Whose consent each kind of command waits for, in words; the kind itself is --json's. */
const KIND_SAID = Object.freeze({ yes: 'on your yes', terminal: 'from your own terminal', person: 'yours to run' });
/** @param {{ argv: string[], kind: string, why?: string }} c @param {string} name */
const commandLine = (c, name) => `  $ ${c.argv.map(quoted).join(' ')}   (${/** @type {Record<string, string>} */ (KIND_SAID)[c.kind] ?? c.kind}${c.kind === 'yes' ? `, --yes ${name}` : ''}${c.why ? `: ${c.why}` : ''})`;
/** A settlement that opens with a setting's line shows that line as code. @param {string} by */
const settledBy = (by) => by.replace(/^([A-Z][A-Z0-9_]*=[^\s,:;]*)/, '`$1`');
/** @param {string} name @param {string} by */
const keepLine = (name, by) => `➖ ${name}: Keep current (${settledBy(by)})`;

/** The runner alone decides; a person's command is never run. @param {Io} io @param {Command} c @param {string} name @param {{ yes: Set<string>, confirm: boolean }} o */
async function decide(io, c, name, { yes, confirm }) {
  const shown = c.argv.map(quoted).join(' ');
  if (c.kind !== 'yes' && c.kind !== 'terminal') return `${KINDS.includes(c.kind) ? '' : `${BAD} an unknown kind; `}not run: yours to run, never the wizard's`;
  if (io.dryRun) return 'not run: a dry run';
  if (c.kind === 'yes' && !yes.has(name) && !(io.tty && confirm && (await io.ask(`run ${shown}? [y/N] `)))) return `not run: it waits for your yes (--yes ${name})`;
  if (c.kind === 'terminal' && !io.tty) return 'not run: only from your own terminal: run it there yourself, or this wizard there with `--confirm`';
  if (c.kind === 'terminal' && !(confirm && (await io.ask(`run ${shown}? [y/N] `)))) return `not run: ${confirm ? 'you said no' : '`--confirm` asks you for each one'}`;
  const r = io.run(c.argv[0], c.argv.slice(1), { timeoutMs: c.timeoutMs });
  return r.status === 0 ? 'ran ✅' : `${BAD} failed (${r.status === null ? 'no exit: a timeout, or no such program' : `exit ${r.status}`}), its output not shown here: run it yourself to read why, then run this step again`;
}

const PREFLIGHT = Object.freeze(['preflight.checkout', 'preflight.pull']);
const WHOSE = Object.freeze({ yours: 'yours', terminal: 'yours, in your own terminal', wizard: "this tool's next run" });

/**
 * A left step's one command, a failed command's first, by the step's own order (#758): a person's own, the terminal's run by you, the yes commands by the next run, else the step read again.
 * @param {string | null} id null: no --only @param {string} what @param {{ name: string, kind: string, argv: string[], result: string }[]} commands @param {(args: string[]) => string} rerun @returns {Next}
 */
export function nextOf(id, what, commands, rerun) {
  const failed = commands.filter((c) => c.result.startsWith(BAD));
  const left = failed.length ? failed : commands.filter((c) => !c.result.startsWith('ran'));
  const only = id ? ['--only', id] : [];
  const person = left[0] && left[0].kind !== 'yes' && left[0].kind !== 'terminal' ? left[0] : null;
  if (person) return { step: id, what, whose: 'yours', command: person.argv.map(quoted).join(' ') };
  if (left.some((c) => c.kind === 'terminal')) return { step: id, what, whose: 'terminal', command: rerun([...only, '--confirm']) };
  const yes = left.filter((c) => c.kind === 'yes').map((c) => c.name);
  return yes.length ? { step: id, what, whose: 'wizard', command: rerun([...only, '--yes', yes.join(',')]) } : { step: id, what, whose: 'yours', command: rerun(only) };
}

/** A round a step has done leads instead of "not finished" (#1105). @param {{ unfinished: string[], stages: string[], asking: boolean, left: number, finished: string }} o */
const verdictOf = ({ unfinished, stages, asking, left, finished }) => {
  if (!unfinished.length) return finished;
  if (asking) return `not finished: ${unfinished.join('; ')}`;
  return `${stages.length ? stages.join('; ') : 'not finished'}: ${left} left, below`;
};

/** @param {Next[]} next */
const nextLines = (next) =>
  ['Next steps:', ...next.flatMap((n, i) => {
    const [one, ...more] = n.what.split('\n');
    const head = `  ${i + 1}. ${n.step ? `${n.step}: ` : ''}`;
    return [...(more.length ? [head.trimEnd(), ...[one, ...more].map((w) => `     - ${w}`)] : [`${head}${one}`]), `     ${WHOSE[n.whose]}: ${n.command}`];
  })];

/**
 * An install branch, or a facts branch with a commit past main: an empty one carries nothing a pull request merged (#1950).
 * @param {string | null} branch @param {(args: string[]) => string | null} git
 */
const leftOn = (branch, git) => Boolean(branch?.startsWith(`${SYSTEM_FOLDER}/install-v`) || (branch?.startsWith(FACTS_BRANCH) && git(['rev-list', '--count', 'main..HEAD']) !== '0'));

/** The branch's pull requests that merged into main. @template {keyof import('../../lib/code-host/port.mjs').Pr} F @param {Io} io @param {{ owner: string, name: string }} origin @param {{ branch: string | null, limit: number }} of @param {F[]} fields */
const mergedOf = (io, { owner, name }, { branch, limit }, fields) => valueOf(portsAt(hostFor(io), `${owner}/${name}`, { gh: io.gh, env: io.env }).codeHost.prs({ state: 'merged', branch: String(branch), base: 'main', limit }, fields));

/**
 * A checkout left on its install branch (#656) or the wizard's facts branch (#1870) once that pull request merged, whatever the copy's blobs say, goes back to main before any step reads.
 * The runner's own git reads, never io.run: a step's stand-in io counts every command it is handed.
 * @param {Io} io @returns {{ lines: { mark: string, text: string }[], commands: Command[] } | null} null: nothing to move
 */
function preflight(io) {
  if (!io.root) return null;
  const root = io.root;
  const git = (/** @type {string[]} */ args) => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD']);
  const pull = { id: 'pull', kind: 'yes', argv: ['git', '-C', root, 'pull', '--ff-only', 'origin', 'main'], why: 'main as origin has it, fast-forward only', timeoutMs: 120_000 };
  if (branch === 'main') {
    const lacking = unpulled(io, git);
    return lacking ? { lines: [{ mark: BAD, text: `the checkout is on main without the installation of ${lacking}, whose pull request merged into origin/main: the command below pulls it, then every step reads it` }], commands: [pull] } : null;
  }
  if (!leftOn(branch, git)) return null;
  const back = `git -C ${root} checkout main && git -C ${root} pull --ff-only origin main`;
  const stop = (/** @type {string} */ text) => ({ lines: [{ mark: BAD, text }], commands: [] });
  if (git(['merge-base', '--is-ancestor', 'HEAD', 'origin/main']) === null) {
    const origin = parseRemote(git(['config', '--get', 'remote.origin.url']));
    let prs;
    try {
      prs = origin && mergedOf(io, origin, { branch, limit: 20 }, ['number', 'head']);
    } catch {
      prs = null;
    }
    if (!Array.isArray(prs)) return stop(`the checkout is on ${branch}, and whether its pull request merged could not be read (${hostFor(io).setup.commands.signInState}; git -C ${root} fetch origin): then run the wizard again`);
    // GitHub matches --head by the branch's name alone, which a reinstall of the version reuses: #733
    const head = git(['rev-parse', 'HEAD']);
    if (!prs.some((pr) => pr.head != null && pr.head === head)) return null;
  }
  const changed = git(['status', '--porcelain', '--untracked-files=no']);
  if (changed !== '') return stop(`the checkout is on ${branch}, whose pull request merged, ${changed === null ? `and its changes could not be read (git -C ${root} status)` : `with uncommitted changes: git -C ${root} stash, then ${back}, then git -C ${root} stash pop`}; then run the wizard again`);
  const main = git(['worktree', 'list', '--porcelain'])?.split('\n\n').find((b) => b.split('\n').includes('branch refs/heads/main'));
  if (main) return stop(`the checkout is on ${branch}, whose pull request merged, and main is checked out in ${main.split('\n')[0].replace(/^worktree /, '')}: run the wizard there, after its pull --ff-only origin main`);
  return {
    lines: [{ mark: BAD, text: `the checkout is on ${branch}, whose pull request merged into main: the wizard's files would land on that branch and need a second pull request, and only a checkout on main follows your updates; the two commands below go back to main, then every step reads it` }],
    commands: [
      { id: 'checkout', kind: 'yes', argv: ['git', '-C', root, 'checkout', 'main'], why: 'no tracked file is changed' },
      pull,
    ],
  };
}

/**
 * A checkout on main whose pull has not run (#726): a local install branch whose merge origin/main holds and HEAD lacks.
 * @param {Io} io @param {(args: string[]) => string | null} git @returns {string | null} that branch, null: nothing to pull for it
 */
function unpulled(io, git) {
  const installs = git(['for-each-ref', '--format=%(refname:short)', `refs/heads/${SYSTEM_FOLDER}/install-v*`])?.split('\n').filter(Boolean) ?? [];
  if (!installs.length || git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD']) !== null) return null;
  const inHead = (/** @type {string} */ rev) => git(['merge-base', '--is-ancestor', rev, 'HEAD']) !== null;
  const origin = parseRemote(git(['config', '--get', 'remote.origin.url']));
  return (
    installs.find((branch) => {
      if (inHead(branch)) return false;
      if (git(['merge-base', '--is-ancestor', branch, 'origin/main']) !== null) return true;
      let prs;
      try {
        prs = origin && mergedOf(io, origin, { branch, limit: 1 }, ['number', 'mergeCommit']);
      } catch {
        return false;
      }
      const oid = Array.isArray(prs) ? prs[0]?.mergeCommit : null;
      return Array.isArray(prs) && prs.length > 0 && !(typeof oid === 'string' && /^[0-9a-f]{7,64}$/.test(oid) && inHead(oid));
    }) ?? null
  );
}

/** What was refused, then its one fix. @param {Io} io @param {string[]} lines @param {string} fix */
const refuse = (io, lines, fix) => {
  for (const line of lines) io.say(`${BAD} ${line}`);
  io.say(`Nothing ran: ${fix}, then run the wizard again.`);
  return 2;
};
const KEYS_FIX = `put each key in ${ENV_FILE} yourself`;

/** In the deployment's own state folder, never a session's scratch one (#758). @param {Io} io */
const keptAnswersFile = (io) => path.join(stateFolder(io.home, io.settings().get('deployment') ?? null), KEPT_ANSWERS);

/** An unfinished run's answers stay for the next run from the same checkout, under the deployment it now names; a whole finished run drops them. @param {Io} io @param {string} was @param {boolean} mine was holds this checkout's @param {Record<string, unknown>} answers @param {boolean} finished @returns {string | null} why they could not be kept */
function keepAnswers(io, was, mine, answers, finished) {
  try {
    const file = keptAnswersFile(io);
    if (mine && (file !== was || finished || !Object.keys(answers).length)) fs.rmSync(was, { force: true });
    if (finished || !Object.keys(answers).length) return null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ checkout: io.root, answers }, null, 2)}\n`, { mode: 0o600 });
    return null;
  } catch (error) {
    return String(/** @type {any} */ (error)?.code ?? error);
  }
}

/** The questions in their turn, each once what stands before it is answered: one that waits for another answer is left out. @param {ReturnType<typeof openQuestions>} open @param {(o: { name: string, q: Question }) => boolean} stands */
function* inTurn(open, stands) {
  let question = 0;
  for (const [i, o] of open.entries()) {
    if (!stands(o)) continue;
    question += 1;
    yield { ...o, question, questions: question + open.slice(i + 1).filter(stands).length };
  }
}

/**
 * Nothing is applied before every question is answered, nor for real before the person's yes to the dry run.
 * @param {Io} io @param {string[]} argv @param {{ io?: Io, steps?: Step[] }} o @param {ReturnType<typeof openQuestions>} open
 * @param {Map<string, Question>} known @param {{ name: string, by: string }[]} kept @param {(line: string) => void} say @param {number | null} quick the questions a quick start keeps unasked, null: the full setup
 * @param {Record<string, unknown>} last the last run's answers an --only conversation asks again, Enter keeping each
 */
async function converse(io, argv, o, open, known, kept, say, quick, last) {
  const keys = keyRefusals(Object.fromEntries(open.map(({ name }) => [name, ''])));
  if (keys.length) return refuse(io, keys, KEYS_FIX);
  /** @type {Record<string, string>} */
  const answers = {};
  const stands = (/** @type {{ name: string, q: Question }} */ { name, q }) => meant(name, q, known, { ...last, ...answers });
  const first = open.filter(stands);
  const keep = first.filter(({ name, q }) => q.current != null || Object.hasOwn(last, name)).length;
  const ask = first.length - keep;
  const rest = quick ? ` The other ${quick} keep their defaults or the values already set, each shown in the dry run.` : '';
  say(`${quick == null ? '' : 'Quick start: '}${ask || 'No'} question${ask === 1 ? '' : 's'} to answer${keep ? ` and ${keep} set value${keep === 1 ? '' : 's'} to keep or change` : ''}, then a dry run: nothing is written${io.dryRun ? '' : ' before your yes'}.${rest}`);
  for (const { name, by } of kept) say(`${keepLine(name, by)}, not asked`);
  for (const { name, q, progress, question, questions } of inTurn(open, stands)) {
    const choices = choicesOf(q);
    const words = choices && `${choices.slice(0, -1).join(', ')} or ${choices.at(-1)}`;
    const was = Object.hasOwn(last, name) ? String(last[name]) : null;
    const enter = was != null ? `Enter keeps your last answer (${was})` : q.current != null ? `Enter: Keep current (${q.current})` : q.default == null ? 'Enter leaves it unanswered' : `Enter keeps ${q.default}`;
    say('');
    say(`Step ${progress.step} of ${progress.steps} · question ${question} of ${questions}`);
    say(q.text);
    if (q.why) say(`  (${q.why})`);
    say(`  ${q.consent && q.current == null && was == null ? `${words ?? 'your answer'}: this one needs your own answer` : [words, enter].filter(Boolean).join('; ')}`);
    for (;;) {
      const typed = (await io.prompt('> '))?.trim();
      if (typed == null) return (io.say('Stopped: nothing ran and nothing was written.'), 1);
      const hits = typed ? (choices ?? []).filter((c) => c.startsWith(typed.toLowerCase())) : [];
      const value = hits.length === 1 ? hits[0] : typed;
      if (!value && (!q.consent || q.current != null || was != null)) break;
      const refused = value ? [...keyRefusals({ [name]: value }), ...answerRefusals({ [name]: value }, known, new Set())][0] : null;
      if (value && !refused) {
        answers[name] = value;
        break;
      }
      say(`${BAD} ${refused ? `that answer ${refused.slice(name.length + 2).replace(/^its value /, '')}` : `Enter does not answer this one: type ${words ?? 'your answer'}`}`);
    }
  }
  say('');
  const dry = await main(io.dryRun ? argv : [...argv, '--dry-run'], { ...o, io, answers, asking: !io.dryRun });
  if (io.dryRun || dry === 2) return dry;
  if (!(await io.ask('Run it now? [y/N] '))) return (io.say('Nothing ran: you said no, and nothing was written.'), 1);
  return main(argv, { ...o, io, answers });
}

/**
 * @typedef {{ plan?: boolean, answers?: string, 'dry-run'?: boolean, only?: string, confirm?: boolean, yes?: string, quick?: boolean, root?: string, json?: boolean }} Values
 * @typedef {{ io?: Io, steps?: Step[], answers?: Record<string, string>, asking?: boolean }} Options
 * @typedef {{ argv: string[], values: Values, o: Options, io: Io, answers: Record<string, unknown>, fresh: Record<string, unknown>, earlier: any, keeps: boolean, mine: boolean,
 *   keptFile: string, secrets: string[], yes: Set<string>, atRoot: string[], listed: string, say: (line: string) => void,
 *   tool: (rel: string, args: string[]) => string, rerun: (args: string[]) => string, end: (next: Next[]) => Next[] }} Run
 * @typedef {{ lines: { mark: string, text: string }[], commands: { name: string, kind: string, argv: string[], result: string }[] }} Moved
 * @typedef {{ step: Step, facts: unknown, questions: Question[], settles: Record<string, string> }} Asked
 * @typedef {{ steps: Step[], ctx: Ctx, asked: Asked[], known: Map<string, Question>, last: Record<string, unknown>, open: ReturnType<typeof openQuestions>,
 *   defaulted: { name: string, q: Question }[], kept: { name: string, by: string }[] }} Read
 * @typedef {{ status: number, bad: string[], left: string[], stage: string | null, next: (Next & { joins?: boolean })[], report: object }} Told  one step's part; joins: put with an earlier entry of its command
 * @typedef {{ io: Io, offered: Set<string>, told: Map<string, Told> }} Tally  told: by step, so that one read again takes its own place (#2966)
 * @typedef {{ stages: string[], unfinished: string[], next: Next[], report: object[] }} Summed
 */

/** @param {string[]} argv @returns {Values | null} null: usage */
function optionsOf(argv) {
  try {
    return parseArgs({ args: argv, options: { plan: { type: 'boolean' }, answers: { type: 'string' }, 'dry-run': { type: 'boolean' }, only: { type: 'string' }, confirm: { type: 'boolean' }, yes: { type: 'string' }, quick: { type: 'boolean' }, root: { type: 'string' }, json: { type: 'boolean' } } }).values;
  } catch {
    return null;
  }
}

/** @param {Io} io @param {string | undefined} file @param {Record<string, unknown>} given @returns {Record<string, unknown> | number} */
function answersFrom(io, file, given) {
  if (!file) return given;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return refuse(io, [`the answers file ${file} cannot be read as JSON (its text is not shown)`], 'write it as one JSON object, { "<step>.<question>": <answer> }');
  }
  const refused = keyRefusals(parsed);
  return refused.length ? refuse(io, refused, `take those answers out of ${file}, and ${KEYS_FIX}`) : parsed;
}

/** @param {Io} io @param {Values} values @param {string[]} secrets @param {boolean} asking */
function voiceOf(io, values, secrets, asking) {
  const atRoot = values.root ? ['--root', values.root] : [];
  const tool = (/** @type {string} */ rel, /** @type {string[]} */ args) => ['node', `${systemPrefix()}${rel}`, ...args].map(quoted).join(' ');
  const carried = [...(values.answers && io.dryRun ? ['--answers', values.answers] : []), ...atRoot];
  return {
    atRoot,
    tool,
    listed: `\`${tool('train/setup/wizard.mjs', ['--plan', ...atRoot])}\` lists every step and question`,
    yes: new Set((values.yes ?? '').split(',').map((s) => s.trim()).filter(Boolean)),
    say: (/** @type {string} */ line) => values.json || io.say(hide(line, secrets)),
    rerun: (/** @type {string[]} */ args) => tool('train/setup/wizard.mjs', [...args, ...carried]),
    end: (/** @type {Next[]} */ next) => {
      if (!values.json && !asking) for (const line of nextLines(next)) io.say(hide(line, secrets));
      return next.map((n) => ({ ...n, what: hide(n.what, secrets), command: hide(n.command, secrets) }));
    },
  };
}

/** @param {Io} io @param {string[]} argv @param {Values} values @param {Options} o @returns {Run | number} */
function runOf(io, argv, values, o) {
  const given = answersFrom(io, values.answers, o.answers ?? {});
  if (typeof given === 'number') return given;
  let secrets;
  let keptFile;
  try {
    secrets = secretValues(io);
    keptFile = keptAnswersFile(io);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return refuse(io, [`the settings: ${error.message.split('\n')[0]}`], 'correct that line');
  }
  const lastRun = readJson(keptFile);
  const mine = lastRun?.checkout === io.root;
  const earlier = mine ? lastRun.answers : null;
  const keeps = Boolean(earlier && typeof earlier === 'object' && !Array.isArray(earlier) && Object.keys(earlier).length);
  const refusedKept = keeps ? keyRefusals(earlier) : [];
  if (refusedKept.length) return refuse(io, refusedKept, `take those answers out of ${keptFile}, and ${KEYS_FIX}`);
  const answers = keeps ? { ...earlier, ...given } : given;
  return { ...voiceOf(io, values, secrets, Boolean(o.asking)), argv, values, o, io, answers, fresh: given, earlier, keeps, mine, keptFile, secrets };
}

/** @param {Run} w @param {Moved} moved @returns {number} */
function notMoved(w, moved) {
  const { io, values, secrets, rerun } = w;
  const { commands } = moved;
  const why = commands.length ? `the checkout is not on main as origin has it yet (--yes ${commands.map((c) => c.name).join(',')})` : moved.lines[0].text;
  if (!values.json) io.say(hide(`${io.dryRun ? 'a dry run: no command ran and nothing was written; ' : ''}not finished: the checkout is not on main as origin has it yet`, secrets));
  const only = values.only ? ['--only', values.only] : [];
  const given = values.answers && !io.dryRun ? ['--answers', values.answers] : [];
  const next = w.end([nextOf(null, why, commands, (args) => rerun([...only, ...args, ...given]))]);
  if (values.json) io.say(JSON.stringify({ preflight: moved, steps: [], ...(values.plan ? {} : { dryRun: io.dryRun, finished: false, unfinished: [why], next }) }, null, 2));
  return 1;
}

/** @param {Run} w @returns {Promise<Moved | null | number>} null: nothing to move; a number: the run ends with it */
async function moveToMain(w) {
  const { io, say } = w;
  const move = preflight(io);
  if (!move) return null;
  say('== preflight: the checkout goes to main as origin has it');
  for (const l of move.lines) say(`${l.mark} ${l.text}`);
  const commands = [];
  for (const c of move.commands) {
    const name = `preflight.${c.id}`;
    say(commandLine(c, name));
    const result = commands.every((r) => r.result.startsWith('ran')) ? await decide(io, c, name, { yes: w.yes, confirm: Boolean(w.values.confirm) }) : 'not run: the command before it did not run';
    say(`    ${result}`);
    commands.push({ name, kind: c.kind, argv: c.argv, result });
  }
  const on = commands.length > 0 && commands.every((r) => r.result.startsWith('ran'));
  const now = { mark: '✅', text: 'on main now, pulled: every step reads it' };
  const moved = { lines: [...move.lines, ...(on ? [now] : [])], commands };
  if (!on) return notMoved(w, moved);
  say(`${now.mark} ${now.text}`);
  return moved;
}

/** @param {Io} io @param {Step[]} steps */
async function detectAll(io, steps) {
  /** @type {Ctx} */
  const ctx = { facts: {}, steps: steps.map((s) => s.id), done: {} };
  /** @type {Asked[]} */
  const asked = [];
  /** @type {Record<string, string>} */
  const bySteps = {};
  for (const step of steps) {
    const facts = (await step.detect(io, ctx)) ?? {};
    ctx.facts[step.id] = facts;
    const settles = step.settled?.(facts, ctx) ?? {};
    asked.push({ step, facts, questions: step.questions(facts, ctx) ?? [], settles });
    for (const [id, by] of Object.entries(settles)) bySteps[`${step.id}.${id}`] = by;
  }
  return { ctx, asked, bySteps };
}

/** @param {Run} w @param {Asked[]} asked @param {Map<string, Question>} known */
function questionsOf(w, asked, known) {
  const { io, values, o, answers, keeps, earlier } = w;
  // #1248: a conversation under --only asks its step again, Enter keeping the last run's answer
  const last = values.only && io.tty && keeps && !values.answers && !o.answers && !values.json ? Object.fromEntries(Object.entries(earlier).filter(([name]) => known.has(name) && !known.get(name)?.fresh)) : {};
  const open = openQuestions(asked, Object.fromEntries(Object.entries(answers).filter(([name]) => !Object.hasOwn(last, name))), Boolean(values.quick));
  const defaulted = values.quick ? asked.flatMap(({ step, questions }) => questions.filter((q) => !(`${step.id}.${q.id}` in answers) && !quickAsks(q) && meant(`${step.id}.${q.id}`, q, known, answers)).map((q) => ({ name: `${step.id}.${q.id}`, q }))) : [];
  const kept = asked.flatMap(({ step, questions, settles }) => Object.entries(settles).filter(([id]) => !questions.some((q) => q.id === id)).map(([id, by]) => ({ name: `${step.id}.${id}`, by })));
  return { last, open, defaulted, kept };
}

/** A kept answer this run never takes: its step no longer asks the question (#822 C16), or takes only an answer given now (#2599). @param {string} name @param {Map<string, Question>} known @param {Record<string, string>} bySteps */
const outdated = (name, known, bySteps) => (known.has(name) ? known.get(name)?.fresh === true : !bySteps[name]);

/** @param {Run} w @returns {Promise<Read | number>} a number: refused */
async function readSteps(w) {
  const { io, values, o, answers, keeps, earlier, fresh, keptFile, secrets, listed } = w;
  const all = o.steps ?? (await loadSteps());
  const steps = values.only ? all.filter((s) => s.id === values.only) : all;
  if (!steps.length) return refuse(io, [`--only ${values.only}: no such step${nearestOf(String(values.only), all.map((s) => s.id))}`], listed);
  const { ctx, asked, bySteps } = await detectAll(io, steps);
  const known = knownOf(asked);
  const ran = new Set(steps.map((s) => s.id));
  // An answer given now to a question nobody asks is still refused, below.
  for (const name of keeps ? Object.keys(earlier) : []) if (!Object.hasOwn(fresh, name) && ran.has(name.split('.')[0]) && outdated(name, known, bySteps)) delete answers[name];
  [answers, earlier ?? {}].forEach((given) => putIntoWords(given, known));
  const settled = settledAnswers(answers, known, bySteps);
  const refused = answerRefusals(answers, known, new Set(all.filter((s) => !steps.includes(s)).map((s) => s.id)), settled);
  if (refused.length) return refuse(io, refused, `correct ${refused.length === 1 ? 'that answer' : 'those answers'}${keeps ? ` (${keptFile} keeps the last run's)` : ''}; ${listed}`);
  for (const [name, by] of values.json ? [] : settled) io.say(hide(`${keepLine(name, by)}, the answer is not used`, secrets));
  return { steps, ctx, asked, known, ...questionsOf(w, asked, known) };
}

/** @param {any} s a step as the plan shows it @returns {string[]} */
const planLines = (s) => [
  `${s.id}: ${s.title}`,
  ...factLines(s.facts).map((line) => `  ${line}`),
  ...(s.settled ?? []).map((/** @type {any} */ n) => `  ${keepLine(n.name, n.by)}, not asked`),
  ...(s.defaults ?? []).map((/** @type {any} */ d) => `  ➖ ${d.name}: ${JSON.stringify(d.default)}, a quick start keeps it, not asked`),
  ...s.questions.map((/** @type {any} */ q) => `  ? ${q.name}: ${q.text} (${q.current != null ? `Keep current (${q.current})` : `default ${JSON.stringify(q.default)}`}${q.why ? `: ${q.why}` : ''}; ${q.choices ? `one of ${q.choices.join(', ')}` : 'free text'})`),
];

/** @param {Run} w @param {Read} read @param {Moved | null} moved @returns {number} */
function showPlan(w, read, moved) {
  const { io, values, secrets } = w;
  const at = new Map(read.open.map(({ name, progress }) => [name, progress]));
  const shown = read.asked.map(({ step, facts, questions }) => {
    const notAsked = read.kept.filter((n) => n.name.startsWith(`${step.id}.`)).map((n) => /** @type {any} */ (scrub(n, secrets))).filter((n) => n.by != null);
    return {
      id: step.id,
      title: step.title,
      facts: scrub(facts, secrets) ?? {},
      questions: questions.filter((q) => at.has(`${step.id}.${q.id}`)).map((q) => ({ ...(/** @type {object} */ (scrub({ name: `${step.id}.${q.id}`, text: q.text, default: q.current ?? q.default ?? null, ...(q.current != null ? { current: q.current } : {}), why: q.why ?? null, choices: choicesOf(q), ...(q.when ? { when: q.when } : {}) }, secrets))), progress: at.get(`${step.id}.${q.id}`) })),
      ...(notAsked.length ? { settled: notAsked } : {}),
      ...(values.quick ? { defaults: read.defaulted.filter((d) => d.name.startsWith(`${step.id}.`)).map(({ name, q }) => scrub({ name, text: q.text, default: q.current ?? q.default ?? null }, secrets)) } : {}),
    };
  });
  if (values.json) io.say(JSON.stringify({ ...(moved ? { preflight: moved } : {}), steps: shown }, null, 2));
  for (const s of values.json ? [] : shown) for (const line of planLines(s)) io.say(line);
  return 0;
}

/** @param {Run} w @param {string} id @param {Command[]} list @param {Tally} tally */
async function runCommands(w, id, list, tally) {
  const { say, secrets } = w;
  const commands = [];
  const failed = [];
  for (const c of list) {
    const name = `${id}.${c.id}`;
    tally.offered.add(name);
    say(commandLine(c, name));
    const held = c.chained && !tally.io.dryRun && !commands.at(-1)?.result.startsWith('ran');
    const result = held ? 'not run: the command before it did not run' : await decide(tally.io, c, name, { yes: w.yes, confirm: Boolean(w.values.confirm) });
    say(`    ${result}`);
    if (result.startsWith(BAD)) failed.push(`${name} ${result.slice(BAD.length + 1)}`);
    commands.push({ name, kind: c.kind, argv: c.argv.map((a) => hide(a, secrets)), ...(c.why ? { why: hide(c.why, secrets) } : {}), result });
  }
  return { commands, failed };
}

/** @param {Run} w @param {NonNullable<Applied['next']>[number]} n */
const nextCommand = (w, n) => {
  if (n.argv) return n.argv.map(quoted).join(' ');
  if (n.tool) return w.tool(n.tool[0], [...n.tool.slice(1), ...w.atRoot]);
  return n.step ? w.rerun(['--only', n.step]) : w.tool('train/deployment.mjs', ['--check', ...w.atRoot]);
};

/** Every step's part, in the steps' order. @param {Tally} tally @returns {Summed} */
function summed({ told }) {
  const parts = [...told.values()];
  /** @type {Next[]} */
  const next = [];
  for (const { joins, ...n } of parts.flatMap((p) => p.next)) {
    const same = joins ? next.find((e) => e.step === n.step && e.command === n.command) : null;
    if (same) same.what = `${same.what}\n${n.what}`;
    else next.push(n);
  }
  return { stages: parts.flatMap((p) => p.stage ?? []), unfinished: parts.flatMap((p) => p.left), next, report: parts.map((p) => p.report) };
}

/** @param {{ mark: string, text: string }} l */
const markLine = (l) => `${l.mark ? `${l.mark} ` : ''}${l.text}`;

/**
 * @param {Run} w @param {string} id @param {{ out: Applied, again: Applied | null, commands: Moved['commands'], failed: string[] }} done @returns {Told}
 */
function toldBy(w, id, { out, again, commands, failed }) {
  const { secrets } = w;
  const ran = new Set(commands.filter((c) => c.result.startsWith('ran')).map((c) => c.name));
  // #2305: a reading again keeps the step's own next steps, but one whose command has run
  const last = { ...(again ?? out), next: [...(out.next ?? []), ...(again?.next ?? [])].filter((n) => !n.unless || !ran.has(`${id}.${n.unless}`)) };
  const bad = last.lines.filter((l) => l.mark === BAD).map((l) => hide(l.text, secrets));
  const left = [...(bad.length || !last.status ? bad : [last.stage ?? `the step ${id}`]), ...failed];
  /** @type {Told['next']} */
  const next = last.next.map((n) => ({ step: n.step ?? id, what: n.what, whose: 'yours', command: nextCommand(w, n), joins: true }));
  if (left.length && !next.length) next.push(nextOf(id, left.join('\n'), commands, w.rerun));
  const detail = [...(out.detail ?? []), ...(again?.detail ?? [])].map((l) => hide(l, secrets));
  const report = { id, status: last.status, lines: [...out.lines, ...(again?.lines ?? [])].map((l) => ({ mark: l.mark, text: hide(l.text, secrets) })), ...(detail.length ? { detail } : {}), commands };
  return { status: last.status, bad, left, stage: last.stage && left.includes(last.stage) ? last.stage : null, next, report };
}

/** @param {Run} w @param {Asked} asked @param {Ctx} ctx @param {Tally} tally @returns {Promise<string[]>} the steps to read again */
async function applyStep(w, { step, facts, questions }, ctx, tally) {
  const { answers, say } = w;
  // a consent question takes only an explicit answer, never its default: rt#362; a lateDefault one is handed null, its step resolving the default from the target it reads again: #582
  const given = Object.fromEntries(questions.filter((q) => !q.consent || Object.hasOwn(answers, `${step.id}.${q.id}`)).map((q) => [q.id, answers[`${step.id}.${q.id}`] ?? (q.lateDefault ? null : (q.current ?? q.default)) ?? null]));
  const out = await step.apply(facts, given, tally.io, ctx);
  if (tally.io.dryRun && out.planned) tally.io = withPlanned(tally.io, out.planned);
  say(`== ${step.id}: ${step.title}`);
  for (const l of out.lines) say(markLine(l));
  const { commands, failed } = await runCommands(w, step.id, out.commands ?? [], tally);
  // A step whose commands ran reads again, and that reading is its verdict: rt#201
  const again = step.after && commands.some((c) => c.result.startsWith('ran') || c.result.startsWith(`${BAD} failed`)) ? await step.after(facts, tally.io, ctx) : null;
  for (const l of again?.lines ?? []) say(markLine(l));
  const told = toldBy(w, step.id, { out, again, commands, failed });
  tally.told.set(step.id, told);
  /** @type {NonNullable<Ctx['done']>} */ (ctx.done)[step.id] = { status: told.status, bad: told.bad };
  return out.reread ?? [];
}

/** #2966: a step that changed what others read, so each of them reads again: one still to run its facts, one that ran its whole part of the report. @param {Run} w @param {Read} read @param {Tally} tally @param {string[]} ids */
async function readAgain(w, read, tally, ids) {
  for (const asked of read.asked.filter(({ step }) => ids.includes(step.id))) {
    const { step } = asked;
    asked.facts = (await step.detect(tally.io, read.ctx)) ?? {};
    read.ctx.facts[step.id] = asked.facts;
    if (!tally.told.has(step.id)) continue;
    w.say(`${step.id} is read again, in place of what it said above:`);
    await applyStep(w, asked, read.ctx, tally);
  }
}

/** @param {Run} w @param {Tally} tally @param {Summed} sum */
function closingNext(w, { offered, io }, { unfinished, next }) {
  const { values, argv, tool, rerun, atRoot } = w;
  for (const name of w.yes) {
    if (offered.has(name)) continue;
    unfinished.push(`--yes ${name}: no step returned that command`);
    next.push({ step: null, what: `--yes ${name}: no step returned that command; --plan names the steps`, whose: 'yours', command: rerun(['--plan']) });
  }
  if (unfinished.length) return;
  if (io.dryRun) next.push({ step: null, what: 'the run itself: this was a dry run', whose: 'wizard', command: tool('train/setup/wizard.mjs', argv.filter((a) => a !== '--dry-run' && a !== '--json')) });
  else if (values.only) next.push({ step: null, what: `the other steps: this run read ${values.only} alone`, whose: 'wizard', command: rerun([]) });
  else if (!next.length) next.push({ step: null, what: 'nothing is left: read the installation again any time', whose: 'yours', command: tool('train/deployment.mjs', ['--check', ...atRoot]) });
}

/** @param {Run} w @param {Tally} tally @param {Summed} sum @returns {string | null} why the answers could not be kept */
function keepFor(w, { io }, { unfinished, next }) {
  const { values, answers } = w;
  if (io.dryRun) return null;
  // #822 C15: a finished --only run drops its own step's answers, so the next --only of it asks again
  const keep = !unfinished.length && values.only ? Object.fromEntries(Object.entries(answers).filter(([name]) => name.split('.')[0] !== values.only)) : answers;
  const lost = keepAnswers(io, w.keptFile, w.mine, keep, !unfinished.length && !values.only);
  if (lost && !values.json) io.say(`${BAD} your answers could not be kept for the next run (${lost}): give it --answers <your file> again`);
  const wizard = w.tool('train/setup/wizard.mjs', []);
  if (lost && values.answers) for (const n of next) if (n.command.startsWith(wizard) && !n.command.includes(' --answers ')) n.command += ` --answers ${quoted(values.answers)}`;
  return lost;
}

/** @param {Run} w @param {Read} read @param {Moved | null} moved @returns {Promise<number>} */
async function applyAll(w, read, moved) {
  const { values, secrets, o } = w;
  /** @type {Tally} */
  const tally = { io: w.io, offered: new Set(PREFLIGHT), told: new Map() };
  for (const asked of read.asked) await readAgain(w, read, tally, await applyStep(w, asked, read.ctx, tally));
  const sum = summed(tally);
  closingNext(w, tally, sum);
  const lost = keepFor(w, tally, sum);
  const { io } = tally;
  const { unfinished, stages, next, report } = sum;
  const dry = io.dryRun ? 'a dry run: no command ran and nothing was written; ' : '';
  const clean = `no ${BAD} in ${read.steps.map((s) => s.id).join(', ')}`;
  if (!values.json) io.say(hide(`${dry}${verdictOf({ unfinished, stages, asking: Boolean(o.asking), left: next.length, finished: io.dryRun ? clean : `finished: ${clean}` })}`, secrets));
  const shown = w.end(next);
  if (values.json) io.say(JSON.stringify({ ...(moved ? { preflight: moved } : {}), steps: report, dryRun: io.dryRun, finished: !io.dryRun && !unfinished.length, unfinished, ...(lost ? { answersNotKept: lost } : {}), next: shown }, null, 2));
  return unfinished.length ? 1 : 0;
}

/** @param {string[]} argv @param {Options} [o] answers: the conversation's, checked as they were typed; asking: its own dry run, whose next step is its question @returns {Promise<number>} */
export async function main(argv, o = {}) {
  const values = optionsOf(argv);
  if (!values) {
    console.error(USAGE);
    return 64;
  }
  const io = { ...(o.io ?? wizardIo({ root: values.root ? path.resolve(values.root) : checkoutRoot() })), dryRun: Boolean(values['dry-run']) };
  const w = runOf(io, argv, values, o);
  if (typeof w === 'number') return w;
  const moved = await moveToMain(w);
  if (typeof moved === 'number') return moved;
  const read = await readSteps(w);
  if (typeof read === 'number') return read;
  if (values.plan) return showPlan(w, read, moved);
  if (io.tty && !values.answers && !o.answers && !values.json) return converse(io, argv, o, read.open, read.known, read.kept, w.say, values.quick ? read.defaulted.length : null, read.last);
  return applyAll(w, read, moved);
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
