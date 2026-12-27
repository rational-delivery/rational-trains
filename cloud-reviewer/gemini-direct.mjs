#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/gemini-direct.mjs --pr 1023 [--focus "..."] [--model <model>] [--out <dir>]
// Gemini reviews one open PR in ONE Vertex request (lib/direct.mjs), locally, beside the job's review; never gates.
// 1-6 minutes: run it in the background. A run that is no review ends "gemini-direct: no review ran (exit 1)".
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { accessToken, nodeFetch, reviewToolless, TIMEOUT_SECONDS } from './lib/direct.mjs';
import { reviewHappened } from './lib/ladder.mjs';
import { scrub } from './codex-train.mjs';
import { keepPerHead, withPrCheckout } from './lib/pr-checkout.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { record } from '../quality/record.mjs';
import { reviewEvent } from '../quality/reviews.mjs';
import { refreshTrainStatus } from '../quality/refresh.mjs';
import { runRow } from '../quality/gemini-runs.mjs';
import { config } from '../lib/config.mjs';
import { reviewerSetting } from './lib/reviewer-settings.mjs';

export const NAME = 'gemini_toolless';
// The job's model, never a literal: the shadow compares harnesses, not models.
export const DEFAULT_MODEL = reviewerSetting('REVIEW_MODEL');

export const runKey = (pr, head, startedAt) => `gemini-direct-${Number(pr)}-${String(head).slice(0, 12)}-${Date.parse(startedAt)}`;

export function noReview(summary) {
  if (reviewHappened(summary?.gate, summary)) return null;
  return `the toolless Gemini review did not review: ${summary?.gate ?? 'no gate'}. Said in the car report, and not run again`;
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      pr: { type: 'string' },
      focus: { type: 'string' },
      model: { type: 'string', default: DEFAULT_MODEL },
      out: { type: 'string' },
      timeout: { type: 'string', default: String(TIMEOUT_SECONDS) },
      'allow-other-head': { type: 'boolean', default: false },
    },
  });
  if (!a.pr) throw new Error('--pr is required');
  const pr = Number(a.pr);
  if (!Number.isInteger(pr) || pr <= 0) throw new Error('--pr is a PR number');
  const timeoutSeconds = Number(a.timeout) > 0 ? Number(a.timeout) : TIMEOUT_SECONDS;
  const summary = await withPrCheckout({ pr, name: NAME, out: a.out, allowOtherHead: a['allow-other-head'] }, async ({ view, base, out, checkout, car }) => {
    const dir = path.join(out, `pr-${pr}`);
    const head = view.headRefOid;
    const startedAt = new Date().toISOString();
    const event = (stage, detail = null) => record({ car_events: [reviewEvent({ stage, pr, car, reviewer: NAME, head, tag: startedAt, ts: new Date(), detail, source: 'gemini-direct' })] }).then(() => refreshTrainStatus(pr));
    const marker = path.join(path.dirname(out), `${NAME}-${pr}.start.json`);
    fs.writeFileSync(marker, JSON.stringify({ head, startedAt, timeoutSeconds, pid: process.pid }));
    let result;
    try {
      await event('review_start', a.model);
      result = await reviewToolless({ repo: checkout, base, head, prLine: `PR #${pr}: ${view.title}`, focus: a.focus, model: a.model, project: config().project, out: dir, timeoutMs: timeoutSeconds * 1000, getToken: () => accessToken(), fetchImpl: nodeFetch });
    } finally {
      fs.writeFileSync(marker, JSON.stringify({ head, startedAt, timeoutSeconds, ended: new Date().toISOString() }));
    }
    const full = { ...result, reviewer: NAME, pr, ...(car == null ? {} : { carIssue: car }), title: scrub(view.title), billing: 'credits', startedAt, out: dir };
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(full, null, 2));
    keepPerHead(out, NAME, pr, full);
    await record({ gemini_runs: [runRow({ execution: runKey(pr, head, startedAt), payload: full, source: 'gemini-direct', finishedAt: new Date().toISOString() })].filter(Boolean) });
    await event('review_landed', full.gate);
    return full;
  });
  process.stderr.write(`PR #${pr}: ${summary.gate}, ${summary.kept.length} kept, ${summary.seconds}s${summary.costUsd != null ? `, $${summary.costEffectiveUsd ?? summary.costUsd}` : ''}\n`);
  process.stdout.write(JSON.stringify(summary) + '\n');
  const why = noReview(summary);
  if (why) throw new Error(why);
}

if (isMain(import.meta.url)) runMain('gemini-direct', main);
