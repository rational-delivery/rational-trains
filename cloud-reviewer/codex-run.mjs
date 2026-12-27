#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/codex-run.mjs (--grill <train | car:N | discussion:N | issue:N | plan:file> | --review) [--cwd <checkout>] [--model <m>]
//        [--effort high] [--out <dir>] [--timeout 1800] < prompt.txt
// A grill or an ad-hoc Codex review, read-only in --cwd: prints the answer, writes one review_runs row. Exit 1 when it failed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { CODEX_MODEL, costSaid, git, rateWarning, readEvents, readNothing, readRates, refusalOf, requireCodexLogin, runCodex, scrub } from './codex-train.mjs';
import { sandboxVerdict } from './lib/codex-sandbox.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { record, recordLate } from '../quality/record.mjs';
import { harnessOf, inputTokens, methodColumn, planColumns, sha, text } from '../quality/reviews.mjs';
import { subjectOf } from '../train/grill.mjs';
import { carColumn } from '../lib/car-issue.mjs';

const int = (v) => (Number.isFinite(Number(v)) && v != null ? Math.round(Number(v)) : null);

// round and pr NULL, train_run_at its own start: review_runs_latest keeps two runs on one commit apart (rt#292).
// Only a train's number is a train_issue; any other subject is named in gate, after its FAIL if any: rt#328.
export function runRow({ source, train = null, subject = train == null ? null : subjectOf(train), head, runAt, recordedAt = new Date().toISOString(), model, effort, gate, seconds, usage, costUsd, billing, marks, methodologyVersion = null }) {
  return {
    pr: null,
    head: sha(head),
    reviewer: 'codex',
    recorded_at: recordedAt,
    source,
    round: null,
    model: text(model, 100),
    effort: text(effort, 40),
    gate: text(subject && subject.kind !== 'train' ? [gate, `on ${subject.name}`].filter(Boolean).join(' ') : gate),
    seconds: int(seconds),
    cost_usd: costUsd == null ? null : Number(costUsd).toFixed(3),
    billing: billing ?? null,
    harness: harnessOf('codex'),
    tokens_input: inputTokens('codex', usage),
    tokens_cached: int(usage?.cached),
    tokens_output: int(usage?.output),
    late: false,
    train_issue: source === 'grill' && subject?.kind === 'train' ? subject.number : null,
    train_run_at: runAt,
    ...planColumns(marks ?? {}),
    ...methodColumn({ methodologyVersion }),
    ...carColumn(subject?.kind === 'car' ? subject.number : null),
  };
}

/** The files a content read can name: tracked and untracked, an export with no commit too (#2100). @param {string} cwd @returns {string[]} */
export function workspaceFiles(cwd) {
  try {
    return execFileSync('git', ['-C', cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * The files a prompt hands Codex by absolute path, one to a line (a grill's brief folder, a verify's answer), each one under
 * `cwd` as the workspace names it. @param {string} prompt @param {string} cwd @returns {string[]}
 */
export function promptFiles(prompt, cwd) {
  const under = path.resolve(cwd) + path.sep;
  const named = String(prompt ?? '').split('\n').map((l) => l.trim()).filter((l) => path.isAbsolute(l));
  return named.flatMap((p) => {
    try {
      return fs.statSync(p).isDirectory() ? fs.readdirSync(p, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [p];
    } catch {
      return [];
    }
  }).map((f) => (f.startsWith(under) ? f.slice(under.length) : f));
}

/** A refusal this run saw, kept for the next caller, which then skips the probe (#2100). @param {{ state: 'refused', refusal: string }} seen */
const rememberRefusal = (seen) => void sandboxVerdict({ fresh: true, probe: () => seen });

/**
 * Why the run counts as reading nothing, or null; a refused sandbox is kept for the next caller.
 * @param {{ stdout: string }} run @param {string[]} commands @param {{ cwd: string, prompt: string, proc?: (file: string) => string | null, remember?: typeof rememberRefusal }} o
 */
function readNone(run, commands, { cwd, prompt, proc, remember = rememberRefusal }) {
  const refusal = refusalOf(run.stdout);
  if (refusal) remember({ state: 'refused', refusal });
  return readNothing({ commands, files: [...workspaceFiles(cwd), ...promptFiles(prompt, cwd)], root: cwd, stdout: run.stdout, proc });
}

// The prompt is the caller's (a grill's words, or any text on stdin): only a caller that built it with the shared review
// method names that method's version; otherwise the row stays NULL, never a guess (#797).
export async function codexRun({ source, train = null, subject = train == null ? null : subjectOf(train), prompt, methodologyVersion = null, cwd, head = git(cwd, 'rev-parse', 'HEAD'), model = CODEX_MODEL, effort = 'high', timeoutMs = 1_800_000, out, login, rates, fallbackKey = null, notice = null, recordImpl = record, sandbox = {} }) {
  const runAt = new Date().toISOString();
  const started = Date.now();
  const ctx = { checkout: cwd, model, effort, timeoutMs, rates, login, fallbackKey, notice };
  const { run, marks, billing, notFound } = await runCodex(prompt, { ctx, out, what: source === 'grill' ? `the grill of ${subject?.name}` : 'the review' });
  fs.writeFileSync(path.join(out, 'events.jsonl'), scrub(run.stdout));
  const ev = readEvents(run.stdout);
  let answer = ev.last;
  try {
    answer = fs.readFileSync(path.join(out, 'answer.md'), 'utf8');
  } catch {
    // No file: the stream's last message is the answer.
  }
  answer = scrub(answer).trim();
  const nothing = readNone(run, ev.commands, { cwd, prompt, ...sandbox });
  const ran = [run.error && `could not run codex: ${run.error}`, run.signal ? `killed by ${run.signal}` : run.code ? `exit ${run.code}` : null, answer ? null : 'empty answer', notFound ? 'model_not_found' : null];
  const why = (marks?.planLimitHit && !marks.fallback ? ["the plan's limit is reached, no fallback key", ...ran.slice(2)] : [...ran, nothing]).filter(Boolean).join(', ');
  const row = runRow({ source, subject, head, runAt, model, effort, gate: why ? `FAIL (${why})` : null, seconds: (Date.now() - started) / 1000, usage: ev.usage, costUsd: costSaid(`the ${source}`, run.stdout, ctx), billing, marks, methodologyVersion });
  const written = await recordLate({ review_runs: [row] }, { what: `the ${source}'s row`, recordImpl });
  return { answer, failed: Boolean(why), row, written };
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      grill: { type: 'string' },
      review: { type: 'boolean', default: false },
      cwd: { type: 'string', default: process.cwd() },
      model: { type: 'string', default: CODEX_MODEL },
      effort: { type: 'string', default: 'high' },
      out: { type: 'string' },
      timeout: { type: 'string', default: '1800' },
    },
  });
  if ((a.grill != null) === a.review) throw new Error('name one: --grill <the subject it grills> or --review');
  const subject = a.grill == null ? null : subjectOf(a.grill);
  const prompt = fs.readFileSync(0, 'utf8');
  if (!prompt.trim()) throw new Error('no prompt: it is read from stdin (< prompt.txt)');
  const login = requireCodexLogin();
  const rates = readRates();
  const unpriced = rateWarning(a.model, rates);
  if (unpriced) process.stderr.write(`${unpriced}\n`);
  const out = a.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'codex-run-'));
  fs.mkdirSync(out, { recursive: true });
  const done = await codexRun({ source: a.review ? 'review' : 'grill', subject, prompt, cwd: path.resolve(a.cwd), model: a.model, effort: a.effort, timeoutMs: Number(a.timeout) * 1000, out, login, rates });
  process.stdout.write(`${done.answer}\n`);
  if (done.failed) throw new Error(`${done.row.gate}; its events are in ${out}`);
}

if (isMain(import.meta.url)) runMain('codex-run', main, { what: 'no answer' });
