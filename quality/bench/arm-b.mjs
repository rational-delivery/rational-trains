#!/usr/bin/env node
// @ts-check
//   node quality/bench/arm-b.mjs --set rtb-1|<manifest.json> --model <m> --effort <e> --runs <k> --out <dir> [--tasks <id,id>] [--timeout 3600] [--reviewers sonnet,deepseek_agentic]
// Arm B, the factory core: arm A's developer, then every per-car reviewer, the verification, the ladder's fix loop and the gate on the repository's own tests.
import fs from 'node:fs';
import path from 'node:path';

import { PATHS, claudeArgs as readOnlyArgs, readClaudeEvents } from '../../cloud-reviewer/claude-pr.mjs';
import { DEFAULT_ROUNDS, failureOf, knownIssuesOf, leftOut, reviewsHold } from '../../cloud-reviewer/lib/ladder.mjs';
import { GEMINI, reviewLocal } from '../../cloud-reviewer/lib/local-review.mjs';
import { isMain, runMain } from '../../cloud-reviewer/lib/main.mjs';
import { fence } from '../../cloud-reviewer/lib/prompt.mjs';
import { applyVerdicts, findingsOf, parseVerdict, VERDICTS } from '../../cloud-reviewer/lib/report-findings.mjs';
import { methodTexts, TRIAGE } from '../../lib/methodology.mjs';
import { carReviewers, GATING_REVIEWER, KEY_OF_LETTER } from '../../lib/reviewers.mjs';
import { agentEnv, cli, gitIn, promptOf, runArm } from './arm-a.mjs';
import { run, WORKDIR } from './container.mjs';

const ARM = 'B';
// The journal's reviewer key -> reviewLocal's reviewer: Codex has no local path and reviews the train, not a car.
/** @type {Readonly<Record<string, string>>} */
const LOCAL_PATHS = Object.freeze(Object.fromEntries([...Object.entries(PATHS).map(([name, p]) => [p.key, name]), [GEMINI, GEMINI]]));
const IDENTITY = ['-c', 'user.name=rtb', '-c', 'user.email=rtb@invalid'];

/** @param {readonly string[]} keys */
function reviewersOf(keys) {
  const unknown = keys.filter((k) => !Object.hasOwn(LOCAL_PATHS, k));
  if (unknown.length) throw new Error(`arm B's reviewers are ${Object.keys(LOCAL_PATHS).join(', ')}, not ${unknown.join(', ')}`);
  if (!keys.includes(GATING_REVIEWER)) throw new Error(`arm B's reviewers name ${GATING_REVIEWER}, whose review the ladder counts`);
  return [...keys];
}

/** @param {any} u */
const tokensOf = (u) => (u ? (Number(u.input) || 0) + (Number(u.output) || 0) : 0);

/** @param {Record<string, any>} results @param {any} row */
function textOf(results, row) {
  const r = results[KEY_OF_LETTER[row.id[0]]];
  const n = Number(row.id.match(/\d+$/)[0]) - 1;
  if (row.kind === 'kept') return r.kept[n]?.text ?? '';
  if (row.kind === 'stray') return r.stray[n] ?? '';
  return `${row.reason} (a critical claim the quote gate could not check)`;
}

/** @param {any[]} rows */
const findingsBlock = (rows) => ['<findings>', ...rows.map((r) => `### ${r.id} [${r.severity}] ${r.title} (${r.kind}, at ${r.where})\n${fence(String(r.text ?? '')).trim()}\n`), '</findings>'];

/** The conductor's triage section of the train-review skill word for word, then the findings and the answer's shape. @param {{ base: string, head: string, rows: any[] }} o */
function triagePrompt({ base, head, rows }) {
  const triage = methodTexts().find(([name]) => name === `${TRIAGE.file}#triage`)?.[1] ?? '';
  if (!triage.startsWith(TRIAGE.from)) throw new Error(`${TRIAGE.file} has no "${TRIAGE.from}" section to verify by`);
  return [
    triage.trim(),
    '',
    '---',
    `You verify the findings below, a session apart from the reviewers. The change is ${base}..${head}; the files in the current directory are at ${head}. Read the code each finding cites and judge it; change nothing.`,
    `Answer one line per finding and nothing else: <id>=<${VERDICTS.join('|')}>:<one line why>`,
    '',
    ...findingsBlock(rows),
    '',
  ].join('\n');
}

/** Each id's first verdict in the answer; an id given none stays `pending`. @param {string} answer @param {any[]} rows */
function verdictsOf(answer, rows) {
  const ids = new Set(rows.map((r) => r.id));
  /** @typedef {[string, { verdict: string, note: string }]} Given */
  /** @type {Given[]} */
  const given = [];
  for (const line of String(answer ?? '').split('\n')) {
    /** @type {Given | null} */
    let one = null;
    try {
      one = /** @type {Given} */ (parseVerdict(line.trim().replace(/^[-*`\s]+|`+$/g, '')));
    } catch {
      continue;
    }
    if (ids.has(one[0]) && !given.some(([g]) => g === one[0])) given.push(one);
  }
  applyVerdicts(rows, {}, given);
  return rows;
}

/** @param {string} issue @param {any[]} rows */
const fixPrompt = (issue, rows) =>
  [promptOf(issue), 'A review of your working tree found the problems below, each verified against the code. Fix them; the working tree is still your answer.', '', ...findingsBlock(rows), ''].join('\n');

/** The set's public recipe in the task's container: the repository's own tests, never a hidden one. @param {string} docker @param {string} name @param {any} recipe */
async function runRecipe(docker, name, recipe) {
  const env = Object.entries(recipe.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const limit = Number(recipe.timeout_sec) || 1800;
  const r = await run(docker, ['exec', '-w', recipe.cwd ?? WORKDIR, ...env, name, 'timeout', '-k', '10', String(limit), 'bash', '-lc', recipe.command], { timeoutSec: limit + 60 });
  return { command: recipe.command, exit: r.code, seconds: r.seconds, tail: r.all.slice(-2000) };
}

/** @param {any} r a reviewLocal result, or a stand-in for one that threw */
const reviewSummary = (r) => ({
  model: r.model ?? null,
  effort: r.effort ?? null,
  methodology_version: r.methodologyVersion ?? null,
  gate: r.gate,
  failure: failureOf(r.gate, r),
  readable: r.readable ?? null,
  changed_read: r.changedRead ?? null,
  known_issues: knownIssuesOf(r.answer, r.gate, r),
  cost_usd: r.costUsd ?? null,
  seconds: r.seconds ?? null,
});

/** @param {any} round */
const onLadder = (round) => {
  const s = round.reviews[GATING_REVIEWER];
  // #2164: the arm has no car issue to give a P2 its kind, so it keeps the ladder its runs were measured on.
  return { head: round.head, findings: round.findings.map((/** @type {any} */ f) => ({ p2Kind: 'other', ...f })), [GATING_REVIEWER]: { ran: true, gate: s.gate, readable: s.readable, changedRead: s.changed_read } };
};

/**
 * @param {{ model: string, effort: string, reviewers: readonly string[], claude?: string, docker?: string, timeoutSec?: number, review?: typeof reviewLocal }} o
 * @returns {import('./arm-a.mjs').Arm}
 */
export function armB({ model, effort, reviewers, claude = 'claude', docker = 'docker', timeoutSec = 3600, review = reviewLocal }) {
  const keys = reviewersOf(reviewers);
  /** @type {WeakMap<object, any>} */
  const baselines = new WeakMap();
  return {
    id: ARM,
    config: { reviewers: keys, rounds: DEFAULT_ROUNDS, verification: `${TRIAGE.file}#triage`, verifier_args: readOnlyArgs({ model, effort }), gate: "the set's public recipe, in the task's container" },
    skip: (task) => (/** @type {any} */ (task).recipe ? null : `no public test recipe: ${task.abstain ?? 'the set gives none'}`),
    ready: async (ctx) => {
      const baseline = await ctx.timed('baseline', async () => {
        const ran = await runRecipe(docker, ctx.name, /** @type {any} */ (ctx.task).recipe);
        if (ran.exit === 0) await restore(ctx);
        return ran;
      });
      baselines.set(ctx, baseline);
      return baseline.exit === 0 ? null : { status: 'abstained', reason: `the public recipe fails at the base commit (exit ${baseline.exit}), so no gate can judge a patch`, patch: '', extra: { baseline } };
    },
    after: async (ctx, first) => {
      /** @type {any[]} */
      const rounds = [];
      const extra = { baseline: baselines.get(ctx), rounds, gate: /** @type {any} */ (null) };
      try {
        return await factoryCore(ctx, first, extra);
      } catch (e) {
        throw Object.assign(/** @type {Error} */ (e), { extra });
      }
    },
  };

  /** The baseline's leftovers never ride in the developer's patch: the tree goes back to `before` (#865). @param {import('./arm-a.mjs').Ctx} ctx */
  async function restore(ctx) {
    await run(docker, ['exec', ctx.name, 'chown', '-R', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, WORKDIR], { timeoutSec: 300 });
    gitIn(ctx.work, ctx.index, ['clean', '-fdq']);
    gitIn(ctx.work, ctx.index, ['checkout-index', '-a', '-f']);
    const left = ctx.take();
    if (left.trim()) throw new Error(`the baseline left a change no restore undid: ${left.match(/^diff --git a\/(\S+)/m)?.[1] ?? left.slice(0, 200)}`);
  }

  /** @param {import('./arm-a.mjs').Ctx} ctx @param {string} first @param {{ rounds: any[], gate: any }} extra @returns {Promise<import('./arm-a.mjs').Outcome>} */
  async function factoryCore(ctx, first, extra) {
    const { rounds } = extra;
    const git = (/** @type {string[]} */ args, index = /** @type {string | null} */ (ctx.index)) => gitIn(ctx.work, index, args).trim();
    const commit = (/** @type {string} */ tree, /** @type {string} */ parent, /** @type {string} */ msg) => git([...IDENTITY, 'commit-tree', '--no-gpg-sign', tree, '-p', parent, '-m', msg]);
    const keepAt = ctx.trajectory.replace(/\.trajectory\.jsonl$/, '');
    const home = path.join(path.dirname(ctx.work), 'verify-home');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    // The image's untracked files ride in the base commit, so a reviewer's diff is the patch alone.
    const base = commit(ctx.before, ctx.task.base_commit, 'rtb: the base as the image holds it');
    let patch = first;
    for (let n = 1; ; n++) {
      const head = commit(git(['write-tree']), base, `rtb: arm B, round ${n}`);
      const dir = path.join(keepAt, `r${n}`);
      const checkout = path.join(path.dirname(ctx.work), `review-r${n}`);
      git(['worktree', 'add', '--detach', '--quiet', checkout, head], null);
      /** @type {Record<string, any>} */
      const results = {};
      try {
        for (const key of keys.filter((k) => !leftOut(k, n))) {
          fs.mkdirSync(path.join(dir, key), { recursive: true });
          const save = (/** @type {string} */ file, /** @type {string} */ text) => fs.writeFileSync(path.join(dir, key, file), text);
          results[key] = await ctx.timed(`review:r${n}:${key}`, async (s) => {
            const got = await review({ cwd: checkout, base, head, reviewer: LOCAL_PATHS[key], round: n, keep: save });
            Object.assign(s, { cost_usd: got.costUsd ?? null, tokens: tokensOf(got.usage) });
            return { ...got, head };
          }).catch((e) => ({ gate: `FAIL (${e.message})`, kept: [], dropped: [], stray: [], head }));
        }
        const rows = findingsOf(results).map(({ also, ...row }) => ({ ...row, text: textOf(results, row) }));
        applyVerdicts(rows);
        rounds.push({ round: n, head, reviews: Object.fromEntries(Object.entries(results).map(([k, r]) => [k, reviewSummary(r)])), findings: rows, hold: null });
        const why = failureOf(results[GATING_REVIEWER].gate, results[GATING_REVIEWER]);
        if (why) throw new Error(`round ${n}: ${GATING_REVIEWER}'s review did not happen (${why}): ${results[GATING_REVIEWER].gate}`);
        if (rows.length) {
          await ctx.timed(`verify:r${n}`, async (s) => {
            const v = await run(claude, readOnlyArgs({ model, effort }), { cwd: checkout, env: agentEnv(home), input: triagePrompt({ base, head, rows }), timeoutSec });
            fs.writeFileSync(path.join(dir, 'verify.jsonl'), v.stdout);
            const ev = readClaudeEvents(v.stdout, checkout);
            Object.assign(s, { cost_usd: ev.costUsd, tokens: tokensOf(ev.usage) });
            if (v.timedOut || v.code !== 0 || ev.error) throw new Error(`round ${n}: the verification failed (${v.timedOut ? `past ${timeoutSec}s` : ev.error ?? `exit ${v.code}`})`);
            verdictsOf(ev.answer, rows);
          });
        }
      } finally {
        try {
          git(['worktree', 'remove', '--force', checkout], null);
        } catch {
          fs.rmSync(checkout, { recursive: true, force: true });
        }
      }
      const round = rounds.at(-1);
      const pending = round.findings.filter((/** @type {any} */ r) => r.verdict === 'pending').map((/** @type {any} */ r) => r.id);
      if (pending.length) throw new Error(`round ${n}: the verification gave no verdict for ${pending.join(', ')}`);
      round.hold = reviewsHold({ rounds: rounds.map(onLadder), head, lastRound: DEFAULT_ROUNDS });
      if (!round.hold) break;
      if (n >= DEFAULT_ROUNDS) return { status: 'abstained', reason: `round ${n}, the last, still blocks: ${round.hold}`, patch: '', extra };
      await ctx.session(`fix:r${n}`, fixPrompt(ctx.issue, round.findings.filter((/** @type {any} */ r) => r.verdict === 'real' && r.severity !== 'P3')), `${keepAt}.fix-r${n}.trajectory.jsonl`);
      patch = await ctx.timed('patch', async () => ctx.take());
      if (!patch.trim()) return { status: 'abstained', reason: `the fix after round ${n} took the whole change back`, patch: '', extra };
    }
    extra.gate = await ctx.timed('gate', async () => runRecipe(docker, ctx.name, /** @type {any} */ (ctx.task).recipe));
    if (extra.gate.exit !== 0) return { status: 'abstained', reason: `the repository's own tests fail with the patch (exit ${extra.gate.exit})`, patch: '', extra };
    return { status: 'predicted', reason: null, patch, extra };
  }
}

/** @param {Parameters<typeof runArm>[0] & { reviewers?: readonly string[] | null, review?: typeof reviewLocal }} o */
export function runArmB({ reviewers = null, review, ...o }) {
  const arm = armB({ model: o.model, effort: o.effort, reviewers: reviewers ?? carReviewers().keys, claude: o.claude, docker: o.docker, timeoutSec: o.timeoutSec, review });
  return runArm({ ...o, arm });
}

const USAGE = 'arm-b.mjs --set rtb-1|<manifest.json> --model <m> --effort <e> --runs <k> --out <dir> [--tasks <id,id>] [--timeout 3600] [--reviewers sonnet,deepseek_agentic]';

if (isMain(import.meta.url)) {
  runMain('arm-b', () => cli(USAGE, { reviewers: { type: 'string' } }, (a) => (o) => runArmB({ ...o, reviewers: a.reviewers ? String(a.reviewers).split(',').map((s) => s.trim()).filter(Boolean) : null })), { what: 'no run finished' });
}
