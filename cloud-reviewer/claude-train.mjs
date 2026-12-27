#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/claude-train.mjs --train <issue> (--from <sha> --to <sha> | --prs 459,460 [--to <sha>])
//        [--post <issue>] [--parallel 2] [--out <dir>] [--model <m>] [--effort <e>] [--timeout 3600] [--dry-run]
// Claude with Read, Grep and Glob reviews a whole train at its close-out on the operator's own login; --dry-run records nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, runMain } from '../lib/main.mjs';
import { closeoutOff, finishTrain, postedBefore, postMark, runTrain } from './lib/train-run.mjs';
import { trainArgs, trainStart } from './lib/train-args.mjs';
import { reviewTrainPr } from './lib/claude-train-pr.mjs';
import { reviewerSetting } from './lib/reviewer-settings.mjs';
import { scrub } from './codex-train.mjs';
import { childEnv, HARNESS } from './claude-pr.mjs';
import { EFFORTS, isEffort, isModelName } from '../lib/settings.mjs';
import { LETTER as LETTERS } from '../lib/reviewers.mjs';

export const REVIEWER = 'claude';
export const LETTER = LETTERS[REVIEWER];
export const SOURCE = 'claude-train';
const HARNESS_LINE = `_Claude reads with Read, Grep and Glob (harness \`${HARNESS}\`, no shell), on the operator's own Claude login, in a fresh worktree of the end state. Its cost is at API prices; the run itself is on the subscription._`;

/** @param {object} t @param {object} ctx @param {{ run?: Parameters<typeof reviewTrainPr>[2]['run'] }} [options] */
const reviewPr = (t, ctx, { run } = {}) =>
  reviewTrainPr(t, ctx, { reviewer: REVIEWER, runAs: 'sonnet', envOf: () => childEnv('sonnet'), priceOf: (ev) => ({ costUsd: ev.costUsd }), clean: scrub, run });

async function main() {
  const off = closeoutOff(REVIEWER);
  if (off) return void process.stdout.write(`${off}\n`);
  // Three Opus briefs at xhigh at once eat a 5-hour window: rt#184
  const { a, named } = trainArgs({ parallel: '2' });
  a.model ??= reviewerSetting('RT_CLAUDE_TRAIN_MODEL');
  a.effort ??= reviewerSetting('RT_CLAUDE_TRAIN_EFFORT');
  a.timeout ??= reviewerSetting('RT_CLAUDE_TRAIN_TIMEOUT_SECONDS');
  if (!isModelName(a.model)) throw new Error(`--model is a model name as the CLI takes it, not ${JSON.stringify(String(a.model).slice(0, 40))}`);
  if (!isEffort(a.effort)) throw new Error(`--effort is one of ${EFFORTS.join(', ')}, not ${JSON.stringify(String(a.effort).slice(0, 40))}`);
  const timeoutMs = Number(a.timeout) * 1000;
  if (!(timeoutMs > 0)) throw new Error('--timeout is in seconds, per PR');
  const { repo, train, to, dry, trainIssue } = await trainStart(a, named);
  const earlier = a.post ? postedBefore(a.post, postMark(REVIEWER, to)) : null;
  if (earlier) return void process.stdout.write(`== ${REVIEWER} at ${to.slice(0, 7)}: posted already by an earlier start of this run (${earlier}); not run again (#1108)\n`);

  const out = a.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'claude-train-'));
  fs.mkdirSync(out, { recursive: true });
  const started = Date.now();
  const results = await runTrain({ repo, to, train, out, parallel: a.parallel, review: (t, ctx) => reviewPr(t, ctx), extra: { alias: a.model, served: a.model, effort: a.effort, timeoutMs } });
  const done = await finishTrain({
    results,
    to,
    trainIssue,
    reviewer: REVIEWER,
    source: SOURCE,
    model: a.model,
    effort: a.effort,
    title: `Claude train review (${a.model}, ${a.effort})`,
    letter: LETTER,
    harnessLine: HARNESS_LINE,
    out,
    post: a.post,
    started,
    ...(dry ? { record: async () => ({ run: null, file: null }) } : {}),
  });
  process.stdout.write(JSON.stringify({ kind: 'claude-train-review', harness: HARNESS, ...(dry ? { dryRun: true } : {}), ...done }) + '\n');
}

if (isMain(import.meta.url)) runMain('claude-train', main);
