#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/codex-pr.mjs --pr 473 [--focus "..."] [--out <dir>]
// Codex reviews one open PR's pushed head, read-only in a fresh worktree; writes <out>/pr-<N>/, prints one JSON line.
// A refusal, or a run its login, the plan's limit or a refused sandbox ruled out (#1567, #2100), exits 1 and ends with "codex-pr: no review ran (exit 1)".
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { planLogin, reviewPr, readRates, rateWarning, CODEX_MODEL } from './codex-train.mjs';
import { keepPerHead, withPrCheckout } from './lib/pr-checkout.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { sandboxVerdict } from './lib/codex-sandbox.mjs';
import { record } from '../quality/record.mjs';
import { reviewEvent } from '../quality/reviews.mjs';
import { refreshTrainStatus } from '../quality/refresh.mjs';
import { reviewsDir } from '../lib/reviewers.mjs';

/** #1567: no Platform-key fallback per car, whatever the settings hold. @param {Record<string, any>} ctx */
export const carContext = (ctx) => ({ ...ctx, perCar: true });

/** @param {{ pr: number, head: string, title: string, model: string, effort: string, gate: string, out: string, dir: string }} o */
function skipped({ pr, head, title, model, effort, gate, out, dir }) {
  const summary = { kind: 'codex-review', pr, merge: head, head, title, model, effort, gate, kept: [], dropped: [], stray: [], knownIssues: [], readable: null, changedRead: null, commands: 0, costUsd: 0, billing: 'subscription', seconds: 0 };
  fs.mkdirSync(path.join(out, `pr-${pr}`), { recursive: true });
  fs.writeFileSync(path.join(out, `pr-${pr}`, 'result.json'), JSON.stringify(summary, null, 2));
  keepPerHead(out, 'codex', pr, summary, dir);
  return { result: summary, head, out: path.join(out, `pr-${pr}`) };
}

/**
 * The run inside the PR's fresh checkout; the login is read before any review starts (#1567).
 * @param {{ pr: number, focus?: string, model?: string, effort?: string, timeout?: string }} a
 * @param {{ repo: string, view: { headRefOid: string, title: string }, base: string, out: string, checkout: string, allFiles: string[], car?: number | null }} checkedOut
 * @param {{ login?: typeof planLogin, review?: typeof reviewPr, dir?: string, journal?: boolean, write?: typeof record, sandbox?: () => import('./lib/codex-sandbox.mjs').Verdict }} [stand]
 */
export async function reviewIn(a, { repo, view: v, base, out, checkout: tree, allFiles, car = null }, { login = planLogin, review = reviewPr, dir = reviewsDir(), journal = true, write = record, sandbox = sandboxVerdict } = {}) {
  const { pr, model = CODEX_MODEL, effort = 'high', timeout = '1800' } = a;
  const event = (stage, tag, detail = null) => (journal ? write({ car_events: [reviewEvent({ stage, pr, car, reviewer: 'codex', head: v.headRefOid, tag, ts: new Date(), detail, source: 'codex-pr' })] }).then(() => refreshTrainStatus(pr)) : Promise.resolve());
  const plan = login();
  const box = plan.login ? sandbox() : null;
  const skip = plan.login ? (box?.state === 'refused' ? `not run (${box.line})` : null) : plan.skip;
  if (skip) {
    await event('review_landed', new Date().toISOString(), skip);
    return skipped({ pr, head: v.headRefOid, title: v.title, model, effort, gate: skip, out, dir });
  }
  const timeoutSeconds = Number(timeout);
  const rates = readRates();
  const unpriced = rateWarning(model, rates);
  if (unpriced) process.stderr.write(`${unpriced}\n`);
  const ctx = carContext({ repo, checkout: tree, to: v.headRefOid, out, model, effort, timeoutMs: timeoutSeconds * 1000, rates, allFiles, login: plan.login });
  const startedAt = new Date().toISOString();
  const marker = path.join(path.dirname(out), `codex-${pr}.start.json`);
  fs.writeFileSync(marker, JSON.stringify({ head: v.headRefOid, startedAt, timeoutSeconds, pid: process.pid }));
  let result;
  try {
    await event('review_start', startedAt, effort);
    result = await review({ pr, merge: v.headRefOid, base, title: v.title, open: true, focus: a.focus }, ctx);
  } finally {
    fs.writeFileSync(marker, JSON.stringify({ head: v.headRefOid, startedAt, timeoutSeconds, ended: new Date().toISOString() }));
  }
  await event('review_landed', startedAt, result.gate);
  const full = { kind: 'codex-review', model, base, head: v.headRefOid, ...result };
  keepPerHead(out, 'codex', pr, full, dir);
  return { result: full, head: v.headRefOid, out: path.join(out, `pr-${pr}`) };
}

/** @param {{ pr: number, focus?: string, out?: string, model?: string, effort?: string, timeout?: string, allowOtherHead?: boolean }} a */
const reviewCar = async (a) => await withPrCheckout({ pr: a.pr, name: 'codex', out: a.out, allowOtherHead: a.allowOtherHead }, (checkedOut) => reviewIn(a, checkedOut));

async function main() {
  const { values: a } = parseArgs({
    options: {
      pr: { type: 'string' },
      focus: { type: 'string' },
      out: { type: 'string' },
      model: { type: 'string', default: CODEX_MODEL },
      effort: { type: 'string', default: 'high' },
      timeout: { type: 'string', default: '1800' },
      'allow-other-head': { type: 'boolean', default: false },
    },
  });
  if (!a.pr) throw new Error('--pr is required');
  const { result, out } = await reviewCar({ ...a, pr: Number(a.pr), allowOtherHead: a['allow-other-head'] });
  process.stdout.write(JSON.stringify({ ...result, out }) + '\n');
  if (String(result.gate).includes('not run')) throw new Error(`${result.gate}: the car goes on Sonnet's round, and its report says so (#1567)`);
}

if (isMain(import.meta.url)) runMain('codex-pr', main);
