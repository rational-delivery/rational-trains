#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/verify-findings.mjs --pr <PR> --model <a model> [--post]
// A fresh read-only session judges each finding no session but the car's authors has judged; car-report records its
// verdicts under that session's identity (#1574).
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { config } from '../lib/config.mjs';
import { readJson } from '../lib/files.mjs';
import { guarded, readIssue } from '../lib/issue-guard.mjs';
import { authorsOf, EXPLICIT } from '../lib/execution-identity.mjs';
import { prompt } from '../lib/prompts.mjs';
import { isModelName } from '../lib/settings.mjs';
import { ghText } from '../quality/gh.mjs';
import { collaboratorsOf } from '../train/night-hazards.mjs';
import { issueOfBranch, issueOfTitle } from '../train/release-queue.mjs';
import { lastRoundOf } from '../train/settings.mjs';
import { buildCar, reviewFiles, saveEarlierRounds } from './car-report.mjs';
import { childEnv, runClaude, TOOLS } from './claude-pr.mjs';
import { couldBeSame, fixesToVerify, kindsToGive, P2_KINDS } from './lib/ladder.mjs';
import { isMain, runMain } from './lib/main.mjs';
import { fileOf, FIXED, keyOf, placed, VERDICTS } from './lib/report-findings.mjs';
import { cachedRounds, roundsOrRefuse } from './lib/round-loader.mjs';
import { scrub } from './lib/scrub.mjs';
import { recordRounds, roundsInJournal } from './lib/rounds-import.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = 30 * 60_000;

/** Each finding and known-issue line the report shows, by the id car-report takes, that waits for a verdict or was judged by an author, or is one of `kinds` (#2164); and each of `fixes` (#1575), marked `fix`. */
export function toJudge(car, head, authors, { saved = [], fixes = [], kinds = [] } = {}) {
  const judged = (x) => (x.verdict ?? 'pending') === 'pending' || !x.by?.session || authors.some((a) => couldBeSame(a, x.by)) || kinds.includes(x.slotId ?? x.id);
  const open = (x) => judged(x) || fixes.includes(x.id);
  const at = saved.findIndex((x) => x.head === head) + 1;
  const now = [...car.rows, ...car.known].filter((r) => car.now[keyOf(r.model)]?.ran).map((r) => ({ ...r, bare: r.id, ...(at ? { slotId: `R${at}${r.id}` } : {}) }));
  const late = car.late.flatMap((l) => [...l.rows, ...l.known]).map((r) => ({ ...r, bare: r.id.replace(/^R\d+/, '') }));
  const earlier = car.rounds
    .filter((r) => r.head !== head)
    .flatMap((r) => {
      const slot = saved.findIndex((x) => x.head === r.head) + 1;
      return slot ? [...(r.findings ?? []), ...(r.known ?? [])].map((f) => ({ ...f, id: `R${slot}${f.id}`, bare: f.id, head: r.head })) : [];
    });
  return [...now, ...late, ...earlier].filter(open).map((x) => (judged(x) ? x : { ...x, fix: true }));
}

/** The reviewer's own words for a kept finding, from its result at the commit it reviewed; empty where none is kept. */
export function textOf(x, files) {
  const m = String(x.bare).match(/^[A-Z](\d+)$/);
  if (!m || x.kind !== 'kept') return '';
  const key = keyOf(x.model);
  const result = [files.byHead(key, x.head), files.latest[key]].map((f) => readJson(f)).find((r) => r && (r.head ?? r.merge) === x.head);
  return String(result?.kept?.[Number(m[1]) - 1]?.text ?? '');
}

const fixLine = (x, head) => `Verified real at ${String(x.head).slice(0, 7)}: is it fixed at ${head.slice(0, 7)}, this checkout? Answer fixed or real.`;
export const entryOf = (x, files, head) => [`### ${x.id} · ${x.model} · ${x.severity} · \`${x.where}\` · reviewed at ${String(x.head).slice(0, 7)}`, x.title, x.fix ? fixLine(x, head) : '', textOf(x, files)].filter(Boolean).join('\n\n');

function asList(raw) {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? { list: value } : { why: 'not a list' };
  } catch (e) {
    return { why: (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ') };
  }
}

/** The verdict list: its last fenced block, else the outermost `[ … ]` from the first `[` that parses (#1626: a note quoting a fence ends the fenced match inside a string). */
function verdictList(text) {
  const fenced = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].at(-1)?.[1];
  const block = fenced === undefined ? { why: 'none' } : asList(fenced);
  if (block.list) return block.list;
  const end = text.lastIndexOf(']');
  let outer = '';
  for (let i = text.indexOf('['); i >= 0 && i < end; i = text.indexOf('[', i + 1)) {
    const tried = asList(text.slice(i, end + 1));
    if (tried.list) return tried.list;
    outer ||= tried.why;
  }
  throw new Error(`the verifier's answer gives no list: its last fenced block: ${block.why}; its outermost [ … ]: ${outer || 'none'}`);
}

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** car-report's --verdict arguments from the session's answer: an id not asked about, or a verdict it does not take, is left out; a fix's `real` changes nothing; a real P2 of `p2s` takes its kind and evidence (#2164). */
export function answerOf(text, ids, fixes = [], { p2s = [], kinds = P2_KINDS } = {}) {
  const list = verdictList(String(text ?? ''));
  return list
    .filter((v) => ids.includes(v?.id) && (fixes.includes(v.id) ? v.verdict === FIXED : VERDICTS.includes(v?.verdict)))
    .map((v) => {
      const kind = v.verdict === 'real' && p2s.includes(v.id) && kinds.includes(v.kind) ? v.kind : null;
      const note = [oneLine(v.note).slice(0, 300), kind && oneLine(v.evidence) ? `${kind}: ${oneLine(v.evidence).slice(0, 300)}` : ''].filter(Boolean).join(' · ');
      return `${v.id}=${v.verdict}${kind ? `@${kind}` : ''}${note ? `:${note}` : ''}`;
    });
}

const DIFF_MAX = 80_000;
const HELD = 'no kind is "other" in this run, so a P2 you cannot place takes no kind and stays held for a later run.';
/** The files the asked P2s name, whose diff the verifier reads past DIFF_MAX. @param {any[]} items */
const asked = (items) => [...new Set(items.filter((x) => x.severity === 'P2' && !x.fix && placed(x.where)).map((x) => fileOf(x.where)))];

/**
 * #2164: the prompt's part that asks a real P2's kind, with the car's issue and its diff, and the kinds this run takes: never
 * `other` from a diff cut or not whole, or an issue not read (#2358), which would let an own regression past it go to the known-issues issue. Empty where no P2 is asked.
 * @param {any[]} items @param {(files: string[]) => { subject: string, base: string, diff: string, read: boolean, issueRead?: boolean }} read
 */
export function kindsPart(items, read) {
  if (!items.some((x) => x.severity === 'P2' && !x.fix)) return { text: '', kinds: P2_KINDS };
  const { subject, base, diff, read: whole, issueRead = true } = read(asked(items));
  const cut = diff.length > DIFF_MAX;
  const shown = cut ? `${diff.slice(0, DIFF_MAX)}\n… (cut at ${DIFF_MAX} characters)` : diff;
  const gaps = [...(whole && !cut ? [] : ['this diff is not whole']), ...(issueRead ? [] : ["the car's issue was not read"])];
  const kinds = gaps.length ? P2_KINDS.filter((k) => k !== 'other') : P2_KINDS;
  const note = gaps.length ? `\n\n${gaps.join(' and ').replace(/^t/, 'T')}: ${HELD}` : '';
  return { text: prompt('verify/p2-kind', { subject: scrub(subject), base, diff: `${scrub(shown)}${note}` }), kinds };
}

/** Why this checkout cannot stand for the PR's head, which the verifier is told it reads; null when it can. */
export function checkoutRefusal({ head, at, dirty }) {
  if (at !== head) return `this checkout is at ${String(at).slice(0, 7)}, not the PR's head ${String(head).slice(0, 7)}: run it from the car's worktree at its head`;
  return dirty ? `this checkout has changes not committed (${String(dirty).split('\n')[0].trim()}): the verifier would read them as the PR's` : null;
}

/** The verdicts whose id still names the finding the session judged: one a rebuilt round moved to another finding is left out. */
export function stillJudged(verdicts, before, after) {
  const key = (x) => (x ? `${x.head}\0${x.title}\0${x.where}` : null);
  const now = new Map(after.map((x) => [x.id, key(x)]));
  return verdicts.filter((v) => {
    const id = v.slice(0, v.indexOf('='));
    return now.get(id) === key(before.find((x) => x.id === id));
  });
}

/** The model that wrote most of the answer, as the CLI reports it; the asked one where it reports none. */
export const modelOfRun = (out, asked) => Object.entries(out?.modelUsage ?? {}).sort((a, b) => (b[1]?.outputTokens ?? 0) - (a[1]?.outputTokens ?? 0))[0]?.[0] ?? asked;

/** @param {string[]} args @returns {{ pr: number, model: string, post: boolean }} */
export function argsOf(args) {
  const { values: a } = parseArgs({ args, options: { pr: { type: 'string' }, model: { type: 'string' }, post: { type: 'boolean', default: false } } });
  if (!/^[1-9]\d*$/.test(a.pr ?? '') || !isModelName(a.model)) throw new Error('usage: verify-findings.mjs --pr <PR> --model <a model> [--post]');
  return { pr: Number(a.pr), model: String(a.model), post: Boolean(a.post) };
}

/** The car's authors, by the car its branch or title names; refused where it names none or none is recorded. */
export function authorsOfPr(pr, view, read = authorsOf) {
  const issue = issueOfBranch(view.headRefName) ?? issueOfTitle(view.title);
  if (!issue) throw new Error(`PR #${pr} names no car in its branch or title, so the car's authors cannot be read`);
  const authors = read(issue);
  if (!authors.length) throw new Error(`car #${issue}'s authors are not recorded: its developer runs execution-identity.mjs --author ${issue} first`);
  return authors;
}

const gitOut = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();

/**
 * #2164: the car's issue, each part fenced as data by issue-guard, and its whole diff against the PR's base; past DIFF_MAX the
 * diff of `files` where it names any, `read` false as not whole (#2358). `issueRead` false where the issue or its comments failed.
 */
function subjectOf(view, files, git = gitOut, gh = (/** @type {string[]} */ args) => ghText(args)) {
  const base = `origin/${view.baseRefName}`;
  const issue = Number(issueOfBranch(view.headRefName) ?? issueOfTitle(view.title));
  const said = (what, e) => `(${what} could not be read: ${String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 200)})`;
  let subject;
  let issueRead = true;
  try {
    const repo = config().repo;
    subject = guarded({ repo, number: issue, ...readIssue(gh, repo, issue), collaborators: collaboratorsOf(gh, repo) });
  } catch (e) {
    subject = said(`car #${issue}'s issue`, e);
    issueRead = false;
  }
  try {
    const whole = git('diff', `${base}...HEAD`);
    const fits = whole.length <= DIFF_MAX;
    return { subject, base, diff: fits || !files.length ? whole : git('diff', `${base}...HEAD`, '--', ...files), read: fits, issueRead };
  } catch (e) {
    return { subject, base, diff: said('the diff', e), read: false, issueRead };
  }
}
export function assertCheckout(head, git = gitOut) {
  const refused = checkoutRefusal({ head, at: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain') });
  if (refused) throw new Error(refused);
}

/** The session's JSON answer; refused where it gave none or failed. */
export function sessionOut(run) {
  let out;
  try {
    out = JSON.parse(run.stdout);
  } catch {
    throw new Error(`the verifier's session gave no answer (${run.error ?? run.signal ?? `exit ${run.code}`}): ${String(run.stderr).split('\n')[0].slice(0, 200)}`);
  }
  if (out?.is_error) throw new Error(`the verifier's session failed: ${String(out.result).slice(0, 200)}`);
  return out;
}

export const sessionArgs = (session, model) => ['-p', '--session-id', session, '--model', model, '--effort', 'high', '--safe-mode', '--restricted', '--tools', TOOLS.join(','), '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'];

/** The verdicts that still name what the session judged, once the report is rebuilt; the rest said on `say`. */
export function verdictsOf(out, items, after, { say = (line) => process.stderr.write(line), kinds = P2_KINDS } = {}) {
  const answered = answerOf(out.result, items.map((x) => x.id), items.filter((x) => x.fix).map((x) => x.id), { p2s: items.filter((x) => x.severity === 'P2' && !x.fix).map((x) => x.id), kinds });
  const verdicts = stillJudged(answered, items, after);
  if (verdicts.length < answered.length) say(`== verify-findings: ${answered.length - verdicts.length} verdict(s) left out: their id names another finding now\n`);
  return verdicts;
}

export const reportArgs = ({ pr, head, verdicts, post }) => [path.join(HERE, 'car-report.mjs'), '--pr', String(pr), '--at-head', head, ...verdicts.flatMap((v) => ['--verdict', v]), ...(post ? ['--post'] : [])];

/** The cache, which judgeable's load filled: a second load would drop the rounds saveEarlierRounds saved. @param {{ pr: number, view: any, authors: any[], last: number }} o */
function itemsOf({ pr, view, authors, last }) {
  const car = buildCar({ pr, view });
  const saved = cachedRounds(pr);
  const at = { rounds: saved, head: view.headRefOid, lastRound: last };
  return toJudge(car, view.headRefOid, authors, { saved, fixes: fixesToVerify(at), kinds: kindsToGive(at) });
}

/**
 * The loader first (#1597): the journal's rounds, once it is their authority, into the cache; then the rounds car-report
 * would save first, so an R<n> id names the same finding in both (#1574), and into the journal too (#1719, C5).
 * @param {Parameters<typeof itemsOf>[0]} car @param {typeof roundsOrRefuse} [load] @param {typeof recordRounds} [recordImpl]
 */
export async function judgeable(car, load = roundsOrRefuse, recordImpl = recordRounds) {
  const loaded = await load(car.pr);
  const recovered = saveEarlierRounds({ pr: car.pr, view: car.view, last: car.last });
  await roundsInJournal(car.pr, { changed: false, rounds: cachedRounds(car.pr) }, { post: false, from: loaded?.from, recovered: recovered.length > 0, recordImpl, carIssue: carIssueOf({ branch: car.view?.headRefName }) });
  return itemsOf(car);
}

async function main() {
  const { pr, model: asked, post } = argsOf(process.argv.slice(2));
  const view = JSON.parse(ghText(['pr', 'view', String(pr), '--json', 'headRefName,headRefOid,baseRefName,title,commits']));
  const car = { pr, view, authors: authorsOfPr(pr, view), last: lastRoundOf(pr) };
  assertCheckout(view.headRefOid);
  const items = await judgeable(car);
  if (!items.length) return void process.stdout.write(`verify-findings: PR #${pr} has nothing to judge\n`);
  const files = reviewFiles(pr);
  const part = kindsPart(items, (paths) => subjectOf(view, paths));
  const text = prompt('verify/findings', { pr: String(pr), head: view.headRefOid.slice(0, 7), findings: items.map((x) => entryOf(x, files, view.headRefOid)).join('\n\n'), kinds: part.text });
  const session = randomUUID();
  process.stderr.write(`== verify-findings: ${items.length} to judge (${items.map((x) => x.id).join(', ')}) by a fresh session, claude-code:${session}\n`);
  const out = sessionOut(await runClaude(text, { reviewer: 'sonnet', cwd: process.cwd(), args: sessionArgs(session, asked), env: childEnv('sonnet'), timeoutMs: TIMEOUT_MS }));
  const verdicts = verdictsOf(out, items, itemsOf(car), { kinds: part.kinds });
  const model = modelOfRun(out, asked);
  process.stderr.write(`== verify-findings: claude-code:${session} on ${model} judged ${verdicts.length} of ${items.length}\n`);
  const env = { ...process.env, [EXPLICIT]: `claude-code:${session}`, RT_EXECUTION_MODEL: model };
  process.exitCode = spawnSync(process.execPath, reportArgs({ pr, head: view.headRefOid, verdicts, post }), { stdio: 'inherit', env }).status ?? 1;
}

if (isMain(import.meta.url)) runMain('verify-findings', main, { what: 'no verdict given' });
