#!/usr/bin/env node
//   node rational-trains/train/grill-brief.mjs --grill <train | car:N | discussion:N | issue:N | plan:file> --out <run folder> --cwd <worktree> [--model <your model>] [--verify]
// Writes <out>/brief/ and <out>/prompt.txt (with --verify, <out>/verify.txt from <out>/answer.md) and prints the command
// that runs it: Codex when it is signed in and its sandbox is not refused (#2100), otherwise a fresh read-only session of --model,
// never the calling one.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { issueHere, portsOf, productRepo, valueOf } from '../lib/code-host/hosts.mjs';
import { isModelName } from '../lib/settings.mjs';
import { systemRoot } from '../lib/system-root.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { TOOLS } from '../cloud-reviewer/claude-pr.mjs';
import { CODEX_MODEL, git, requireCodexLogin } from '../cloud-reviewer/codex-train.mjs';
import { runRow } from '../cloud-reviewer/codex-run.mjs';
import { sandboxVerdict } from '../cloud-reviewer/lib/codex-sandbox.mjs';
import { recordLate } from '../quality/record.mjs';
import { planOf } from './dispatch.mjs';
import { touchesMeet } from './release-queue.mjs';
import { formedWant, readAll } from './signal.mjs';
import { compare, parse } from './versions.mjs';
import { readDiscussion, readGrill, readVerification, subjectOf, subjectPrompt, verifyPrompt } from './grill.mjs';

const FORMED = ['draft', 'ready', 'running'];
const page = (item, kind = '') => `# ${kind}${kind && ' '}${item.number ? `#${item.number}: ` : ''}${item.title ?? ''}\n\n${item.body ?? ''}\n`;
const cited = (text) => [...new Set([...String(text).matchAll(/\bDiscussion #(\d+)/gi)].map((m) => Number(m[1])))];
const touchesOf = (body) => [...(String(body).split(/^## Touches\s*$/m)[1]?.split(/^## /m)[0] ?? '').matchAll(/`([^`\s]+)`/g)].map((m) => m[1]);

/** @param {Record<string, Function>} reads issue(n) and discussion(n) as { number, title, body }, trains() as readAll's, epics(), file(f) */
export function briefFiles(subject, reads) {
  const files = {};
  const formed = () => reads.trains().filter((t) => FORMED.includes(t.state) && t.number !== subject.number);
  let text;
  if (subject.kind === 'plan') {
    text = reads.file(subject.file);
    files['subject.md'] = `# A plan: ${path.basename(subject.file)}\n\n${text}\n`;
  } else if (subject.kind === 'discussion') {
    const d = reads.discussion(subject.number);
    text = d.body;
    files['subject.md'] = page(d, 'Discussion');
    for (const e of reads.epics()) files[`epic-${e.number}.md`] = page(e);
    for (const t of formed()) files[`train-${t.number}.md`] = page(t);
  } else {
    const issue = reads.issue(subject.number);
    text = issue.body;
    if (subject.kind === 'train') {
      const plan = planOf(issue.body, subject.number);
      files['train.md'] = page(issue);
      for (const c of plan.order) files[`car-${c}.md`] = page(reads.issue(c));
      for (const t of formed()) if (parse(plan.version) && parse(t.version) && compare(t.version, plan.version) < 0) files[`ahead-${t.number}.md`] = page(t);
    } else {
      files['subject.md'] = page(issue, subject.kind === 'car' ? 'Car' : 'Issue');
      if (subject.kind === 'car') Object.assign(files, carNeighbours(subject.number, issue.body, formed(), reads));
    }
  }
  for (const n of cited(text)) files[`decision-${n}.md`] ??= page(reads.discussion(n), 'Discussion');
  return files;
}

/** Its train, and every car of a formed train that meets it in a file: by its plan row, or its own Touches before it rides. */
function carNeighbours(car, body, trains, reads) {
  const files = {};
  const own = trains.find((t) => planOf(t.body).order.includes(car));
  if (own) files['train.md'] = page(own);
  const mine = (own && planOf(own.body).touches[car]) || touchesOf(body);
  for (const t of trains) {
    const plan = planOf(t.body);
    for (const c of plan.order.filter((x) => x !== car)) {
      const shared = mine.filter((a) => (plan.touches[c] ?? []).some((b) => touchesMeet(a, b)));
      if (shared.length) files[`car-${c}.md`] = `Shares with #${car}: ${shared.join(', ')} (train #${t.number})\n\n${page(reads.issue(c))}`;
    }
  }
  return files;
}

/** @param {{ gh?: import('../lib/code-host/hosts.mjs').Runner, tracker?: import('../lib/code-host/port.mjs').IssueTracker }} [o] */
export function trackerReads({ gh, tracker } = {}) {
  const asked = tracker ?? portsOf(productRepo(), { gh }).tracker;
  const memo = new Map();
  const issue = (n) => memo.get(n) ?? memo.set(n, issueHere(asked, n, ['number', 'title', 'body'])).get(n);
  const epics = () => valueOf(asked.issues({ state: 'open', labels: ['epic'], limit: 100 }, ['number'])).map((e) => issue(e.number));
  return { issue, discussion: (n) => readDiscussion(n, asked), trains: () => readAll({ gh, tracker, want: formedWant }).trains, epics, file: (f) => fs.readFileSync(f, 'utf8') };
}

/** Rewritten whole each run: a file left from another subject would be read as this one's. */
export function writeBrief(subject, out, reads) {
  const brief = path.join(path.resolve(out), 'brief');
  fs.rmSync(brief, { recursive: true, force: true });
  fs.mkdirSync(brief, { recursive: true });
  const files = briefFiles(subject, reads);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(brief, name), text);
  fs.writeFileSync(path.join(path.resolve(out), 'prompt.txt'), subjectPrompt(subject, brief));
  return { brief, files: Object.keys(files).sort() };
}

/** Refuses a grill's answer nobody could verify, and hands the next session what an answer given since then broke. */
export function writeVerify(out) {
  const [answer, verified, prompt] = ['answer.md', 'verified.md', 'verify.txt'].map((f) => path.join(out, f));
  if (!fs.existsSync(answer)) throw new Error(`no grill answer at ${answer}: run the grill first`);
  const { ids } = readGrill(fs.readFileSync(answer, 'utf8'));
  const given = fs.existsSync(verified) && fs.statSync(verified).mtimeMs >= fs.statSync(answer).mtimeMs;
  fs.writeFileSync(prompt, verifyPrompt(path.join(out, 'brief'), answer, given ? readVerification(fs.readFileSync(verified, 'utf8'), ids).problems : []));
  return { prompt, answer: verified };
}

export function codexSignedIn(status) {
  try {
    requireCodexLogin({ ...(status ? { status } : {}), warn: () => true });
    return true;
  } catch {
    return false;
  }
}

/** Never the calling session: Codex through its journal wrapper, or a new, unpersisted, read-only session of the caller's model. */
export function runnerOf({ subject, folder, cwd, model, codex, sandbox = null }) {
  const refused = codex && sandbox?.state === 'refused';
  if (codex && !refused) return { who: 'Codex, high', argv: [process.execPath, path.join(systemRoot(), 'cloud-reviewer', 'codex-run.mjs'), '--grill', subject.arg, '--cwd', cwd] };
  if (!isModelName(model)) throw new Error(`${refused ? "Codex's sandbox is refused here" : 'codex is not signed in'}, so the grill runs on a fresh session of your own model: name it with --model`);
  return { who: `${model}, high, a fresh session${refused ? ` (${sandbox.line})` : ''}`, argv: ['claude', '-p', '--model', model, '--effort', 'high', '--safe-mode', '--restricted', '--tools', TOOLS.join(','), '--add-dir', folder, '--strict-mcp-config', '--no-session-persistence'] };
}

/** #2100: Codex's own row for a grill its refused sandbox handed to Claude, so the journal shows why it did not run. */
export const refusedRow = ({ subject, head, model, runAt = new Date().toISOString() }) =>
  runRow({ source: 'grill', subject, head, runAt, model: CODEX_MODEL, effort: 'high', gate: `not run (Codex's sandbox is refused; the grill ran on ${model}, high)`, seconds: 0, usage: null, costUsd: null, billing: null, marks: null });

const quote = (s) => (/^[\w./:@=,+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

async function main() {
  const { values: a } = parseArgs({ options: { grill: { type: 'string' }, out: { type: 'string' }, cwd: { type: 'string' }, model: { type: 'string' }, verify: { type: 'boolean', default: false } } });
  if (!a.grill || !a.out || !a.cwd) throw new Error('usage: grill-brief.mjs --grill <subject> --out <run folder> --cwd <worktree> [--model <your model>] [--verify]');
  const subject = subjectOf(a.grill);
  const out = path.resolve(a.out);
  let prompt = path.join(out, 'prompt.txt');
  let answer = path.join(out, 'answer.md');
  if (a.verify) ({ prompt, answer } = writeVerify(out));
  else {
    fs.mkdirSync(out, { recursive: true });
    process.stdout.write(`brief: ${writeBrief(subject, out, trackerReads()).files.join(', ')}\n`);
  }
  const codex = codexSignedIn();
  const sandbox = codex ? sandboxVerdict() : null;
  const run = runnerOf({ subject, folder: out, cwd: path.resolve(a.cwd), model: a.model, codex, sandbox });
  if (sandbox?.state === 'refused' && !a.verify) await recordLate({ review_runs: [refusedRow({ subject, head: git(path.resolve(a.cwd), 'rev-parse', 'HEAD'), model: a.model })] }, { what: "the grill's Codex row" });
  process.stdout.write(`runner: ${run.who}\ncd ${quote(path.resolve(a.cwd))} && ${run.argv.map(quote).join(' ')} < ${quote(prompt)} > ${quote(answer)}\n`);
}

if (isMain(import.meta.url)) runMain('grill-brief', main, { what: 'no brief' });
