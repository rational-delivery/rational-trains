#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/deepseek-train.mjs --train <issue> (--from <sha> --to <sha> | --prs 459,460 [--to <sha>])
//        [--post <issue>] [--parallel 3] [--out <dir>] [--model <m>] [--effort <e>] [--timeout 3600] [--dry-run]
// DeepSeek with Read, Grep and Glob reviews a whole train at its close-out, beside Codex; --dry-run records nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, runMain } from '../lib/main.mjs';
import { closeoutOff, finishTrain, runTrain } from './lib/train-run.mjs';
import { trainArgs, trainStart } from './lib/train-args.mjs';
import { reviewTrainPr } from './lib/claude-train-pr.mjs';
import { childEnv, deepseekModel, DEEPSEEK_TIMEOUT_SECONDS, HARNESS, PATHS, priceAgentic } from './claude-pr.mjs';
import { cleanWith, effortDefault, ratesShown, readKey, readRates } from './lib/deepseek.mjs';
import { rateWarning } from '../quality/rates/index.mjs';
import { LETTER as LETTERS } from '../lib/reviewers.mjs';

export const REVIEWER = PATHS.deepseek.key;
export const LETTER = LETTERS[REVIEWER];
export const SOURCE = 'deepseek-train';
export const HARNESS_LINE = `_DeepSeek reads with Read, Grep and Glob (harness \`${HARNESS}\`, no shell), through its Anthropic-format endpoint, in a fresh worktree of the end state. Codex reads the same commits with a shell: the comparison is of two reviewers with tools, not of two equal harnesses._`;

/** @param {object} t @param {object} ctx @param {{ run?: Parameters<typeof reviewTrainPr>[2]['run'] }} [options] */
export const reviewPr = (t, ctx, { run } = {}) =>
  reviewTrainPr(t, ctx, {
    reviewer: REVIEWER,
    runAs: 'deepseek',
    // Its own empty home: no stored login of the operator's to be found.
    homePrefix: 'deepseek-train-',
    envOf: (home) => childEnv('deepseek', process.env, { key: ctx.key, home }),
    // Peak or off-peak by this brief's start, at DeepSeek's rates, never the CLI's own figure.
    priceOf: (ev, at) => ({ ...priceAgentic(ev, { rates: ctx.rates, at, alias: ctx.alias }), cliListCostUsd: ev.costUsd }),
    run,
  });

async function main() {
  const off = closeoutOff('deepseek');
  if (off) return void process.stdout.write(`${off}\n`);
  const { a, named } = trainArgs({ parallel: '3', model: PATHS.deepseek.model, timeout: String(DEEPSEEK_TIMEOUT_SECONDS) });
  a.effort ??= effortDefault();
  const served = deepseekModel(a.model);
  const timeoutMs = Number(a.timeout) * 1000;
  if (!(timeoutMs > 0)) throw new Error('--timeout is in seconds, per PR');
  const key = readKey();
  const { repo, train, to, dry, trainIssue } = await trainStart(a, named, ': DeepSeek with tools runs through it (#1020)');

  const out = a.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'deepseek-train-'));
  fs.mkdirSync(out, { recursive: true });
  const rates = readRates();
  const unpriced = rateWarning(served, rates, ratesShown());
  if (unpriced) process.stderr.write(`${unpriced}\n`);
  const started = Date.now();
  const results = await runTrain({ repo, to, train, out, parallel: a.parallel, review: (t, ctx) => reviewPr(t, ctx), extra: { key, alias: a.model, served, effort: a.effort, timeoutMs, rates, clean: cleanWith(key) } });
  const done = await finishTrain({
    results,
    to,
    trainIssue,
    reviewer: REVIEWER,
    source: SOURCE,
    model: served,
    effort: a.effort,
    title: `DeepSeek train review (${served}, sent as ${a.model}, ${a.effort})`,
    letter: LETTER,
    harnessLine: HARNESS_LINE,
    out,
    post: a.post,
    started,
    ...(dry ? { record: async () => ({ run: null, file: null }) } : {}),
  });
  process.stdout.write(JSON.stringify({ kind: 'deepseek-train-review', harness: HARNESS, ...(dry ? { dryRun: true } : {}), ...done }) + '\n');
}

if (isMain(import.meta.url)) runMain('deepseek-train', main);
