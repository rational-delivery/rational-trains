#!/usr/bin/env node
//   node rational-trains/train/grill.mjs --apply <run folder> --grill <subject> --runner "<Codex, high>" [--date <YYYY-MM-DD>]
// Applies the verified P1/P2 edits of <run folder>/verified.md and posts the one summary comment; prints the comment.
// An answer that breaks the contract (readGrill, readVerification) is refused whole, before the first write.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { config } from '../lib/config.mjs';
import { promptText } from '../lib/prompts.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { isMain, runMain } from '../cloud-reviewer/lib/main.mjs';
import { ghText } from '../quality/gh.mjs';
import { upsertComment } from './signal-post.mjs';
import { readTrain } from './signal.mjs';

export const GRILL_HEADING = '### 🔥 Grill of the plan';

/** The latest, null with none; never throws: the make-up never refuses on a comment it does not own. */
export function grillOf(gh, repo, n) {
  try {
    const bodies = gh(['api', '--paginate', `repos/${repo}/issues/${Number(n)}/comments?per_page=100`, '--jq', `.[] | select((.body // "") | startswith(${JSON.stringify(GRILL_HEADING)})) | .body | @json`]).split('\n').filter(Boolean);
    return bodies.length ? { body: JSON.parse(bodies.at(-1)) } : null;
  } catch (error) {
    return { unread: String(error?.message ?? error).split('\n')[0].slice(0, 120) };
  }
}

export function subjectOf(arg) {
  const said = String(arg ?? '').trim();
  const file = said.match(/^plan:(.+)$/)?.[1];
  if (file) return { kind: 'plan', file: path.resolve(file), name: `the plan ${path.basename(file)}`, arg: `plan:${path.resolve(file)}` };
  const m = said.match(/^(?:(train|car|discussion|issue):)?([1-9]\d*)$/);
  if (!m) throw new Error(`--grill takes <train issue>, car:<N>, discussion:<N>, issue:<N> or plan:<file>, not "${said.slice(0, 60)}"`);
  const kind = m[1] ?? 'train';
  return { kind, number: Number(m[2]), name: `${kind} #${m[2]}`, arg: `${kind}:${m[2]}` };
}

export const subjectPrompt = (subject, brief) => `${promptText(subject.kind === 'train' ? 'grill/plan' : 'grill/subject')}\n${path.resolve(brief)}\n`;
/** `refused` holds what an earlier answer in the same folder broke, handed to the session that answers again. @param {string[]} [refused] */
export const verifyPrompt = (brief, answer, refused = []) => `${promptText('grill/verify')}\n${refused.length ? `An earlier answer to this prompt was refused whole:\n${refused.map((p) => `- ${p}`).join('\n')}\nGive the whole list again, with that corrected.\n` : ''}${path.resolve(brief)}\n${path.resolve(answer)}\n`;

const isRow = (line) => line.trim().startsWith('|');

/** `end` leaves a line's \r out; `next` is the next line's start, null on the last. */
function lineAt(text, i) {
  const start = i > 0 ? text.lastIndexOf('\n', i - 1) + 1 : 0;
  const n = text.indexOf('\n', i);
  const end = n < 0 ? text.length : n;
  const line = { start, end: text[end - 1] === '\r' ? end - 1 : end, next: n < 0 ? null : n + 1 };
  return { ...line, row: isRow(text.slice(line.start, line.end)) };
}

function tableEnd(text, line) {
  let at = line;
  while (at.next != null && lineAt(text, at.next).row) at = lineAt(text, at.next);
  return at.end;
}

/** A comment the head-line readers drop (visibleLines), at the end of the edit's line; never inside a table, which planRows reads raw (#507). */
function marked(text, editEnd, date) {
  const mark = `<!-- the grill of ${date}, verified -->`;
  const line = lineAt(text, editEnd);
  if (!line.row) return `${text.slice(0, line.end)} ${mark}${text.slice(line.end)}`;
  const end = tableEnd(text, line);
  return `${text.slice(0, end)}\n${mark}${text.slice(end)}`;
}

/** Marked by any day's grill: on its own line, under its table, or in the inline form before #507. */
function holds(text, put) {
  for (let i = text.indexOf(put); i >= 0; i = text.indexOf(put, i + 1)) {
    const line = lineAt(text, i + put.length);
    const tail = text.slice(i + put.length, line.end);
    if (tail.startsWith(' (the grill of ') || tail.includes('<!-- the grill of ')) return true;
    if (line.row && text.startsWith('\n<!-- the grill of ', tableEnd(text, line))) return true;
  }
  return false;
}

const MODES = ['after', 'replace'];
const editRefusal = (mode, put) => (!MODES.includes(mode) ? `its mode is "${mode}", neither after nor replace` : put ? null : 'its text is empty');

/** Where a text put after `end` goes, and how it is set off: a row goes into its table; any other text after a row goes after the table, which a blank line would end (#507). */
function placeAfter(text, end, put) {
  const line = lineAt(text, end);
  if (text.slice(end, line.end).trim()) return { point: end, ins: ` ${put}` };
  if (line.row && isRow(put)) return { point: line.end, ins: `\n${put}` };
  return { point: line.row ? tableEnd(text, line) : line.end, ins: `\n\n${put}` };
}

/** An anchor found twice, or nowhere, or an empty text refuses the edit and leaves the text as it was. */
export function applyEdit(text, { anchor, text: added, mode = 'after' }, date) {
  const put = String(added ?? '').trim();
  const refused = editRefusal(mode, put);
  if (refused) return { text, refused };
  const at = anchor ? text.indexOf(anchor) : -1;
  if (mode === 'replace' && text.includes(put) && (at < 0 || put.includes(anchor))) return { text, done: 'already there' };
  if (at < 0) return { text, refused: 'its anchor is not in the text' };
  const end = at + anchor.length;
  const { point, ins } = placeAfter(text, end, put);
  if (mode === 'after' && (text.startsWith(ins, point) || holds(text, put))) return { text, done: 'already there' };
  if (text.indexOf(anchor, at + 1) >= 0) return { text, refused: 'its anchor occurs more than once' };
  if (mode === 'replace') return { text: marked(`${text.slice(0, at)}${put}${text.slice(end)}`, at + put.length, date), done: 'applied' };
  return { text: marked(`${text.slice(0, point)}${ins}${text.slice(point)}`, point + ins.length, date), done: 'applied' };
}

const VERIFIED = ['CONFIRMED', 'PARTLY'];
const VERDICTS = [...VERIFIED, 'REJECTED'];
const DUE = ['P1', 'P2'];
const SEVERITIES = [...DUE, 'P3'];
const upper = (v) => String(v ?? '').toUpperCase();
const normal = (f) => ({ ...f, id: upper(f?.id).trim(), verdict: upper(f?.verdict), severity: upper(f?.severity) });
const isDue = (f) => VERIFIED.includes(f.verdict) && DUE.includes(f.severity);
const applies = (f) => isDue(f) && Boolean(f.edit);
const targetOf = (f, subject) => (subject.kind === 'plan' ? 'plan' : f.edit?.on != null ? Number(f.edit.on) : subject.number);

/** The subject, and for a train or a car the cars its brief holds: a model's `on` never reaches another issue. */
function targetsOf(subject, folder) {
  if (subject.kind === 'plan') return new Set(['plan']);
  const cars = ['train', 'car'].includes(subject.kind) ? fs.readdirSync(path.join(folder, 'brief')).map((f) => Number(f.match(/^car-(\d+)\.md$/)?.[1])).filter(Boolean) : [];
  return new Set([subject.number, ...cars]);
}

/** `texts` holds each target's text by targetOf; only a verified P1/P2 changes one, and every finding gets its row. */
export function applyFindings(findings, texts, { subject, date, allowed = new Set([subject.number ?? 'plan']) }) {
  const out = { ...texts };
  const rows = findings.map(normal).map((f) => {
    const row = { id: f.id, title: f.title, tool: f.tool === true, verdict: f.verdict || 'UNREAD', severity: f.severity, applied: false };
    if (f.verdict === 'REJECTED') return { ...row, change: 'none: rejected' };
    if (!applies(f)) return { ...row, change: VERIFIED.includes(f.verdict) && !['P1', 'P2'].includes(f.severity) ? `none: ${f.severity || 'no severity'}, a known issue at most` : 'none: no verified edit' };
    const on = targetOf(f, subject);
    const where = on === 'plan' ? path.basename(subject.file) : `#${on}`;
    if (!allowed.has(on)) return { ...row, change: `not applied: ${where} is neither the subject nor a car of its brief` };
    if (typeof out[on] !== 'string') return { ...row, change: `not applied: ${where} could not be read` };
    const r = applyEdit(out[on], f.edit, date);
    if (r.refused) return { ...row, change: `not applied: ${r.refused}` };
    out[on] = r.text;
    return { ...row, applied: true, change: `${where}: ${f.verdict === 'PARTLY' ? 'reworded by the verification, ' : ''}${r.done === 'applied' ? f.change || 'edited' : 'already there'}` };
  });
  return { texts: out, rows };
}

const missedOf = (rows) => rows.filter((r) => isDue(r) && !r.applied).map((r) => r.id);
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();
const WORDS = ['GO', 'GO WITH CHANGES', 'NO GO'];
const wordAt = (said) => said?.match(/^[\W_]*(GO WITH CHANGES|NO GO|GO)\b/i)?.[1].toUpperCase() ?? null;
const FENCE = /^([ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?)(`{3,}(?!.*`)|~{3,})/;
const FENCE_END = /^([ \t>]*)(`{3,}|~{3,})\s*$/;
/** An answer with each fenced block's lines left empty: a text it quotes is no part of its contract (#2742). @param {unknown} answer */
function unfenced(answer) {
  /** @type {{ lead: string, mark: string } | null} */
  let fence = null;
  const own = (/** @type {string} */ line) => {
    const [, lead, mark] = line.match(fence ? FENCE_END : FENCE) ?? [];
    if (!fence) {
      fence = mark ? { lead, mark } : null;
      return mark ? '' : line;
    }
    // A fence quoted inside one, deeper or in a blockquote, does not close it.
    if (mark?.startsWith(fence.mark) && lead.length <= fence.lead.length + 3 && lead.includes('>') === fence.lead.includes('>')) fence = null;
    return '';
  };
  return String(answer ?? '').split('\n').map(own).join('\n');
}
/** One of WORDS, or null where the answer gives none of them. */
export const verdictWord = (answer) => wordAt(unfenced(answer).split(/^##\s*Verdict\b/im)[1]);

export function grillComment({ date, word, runner, rows }) {
  const count = (p) => rows.filter(p).length;
  const missed = missedOf(rows);
  const left = missed.length ? `${missed.length} not applied (${missed.join(', ')}), ` : '';
  const lines = rows.map((r) => `| ${cell(`${r.id} ${r.tool ? '🧰 existing tool: ' : ''}${r.title}`)} | ${r.verdict === 'REJECTED' ? 'REJECTED' : cell(`${r.verdict}, ${r.severity}`)} | ${cell(r.change)} |`);
  return [`${GRILL_HEADING}, ${date}`, '', `**Verdict:** ${word}: ${count((r) => r.applied)} verified P1/P2 applied, ${left}${count((r) => r.verdict === 'REJECTED')} rejected (${runner}).`, '', '| finding | verdict | change |', '|---|---|---|', ...(lines.length ? lines : ['| none | — | — |'])].join('\n');
}

/** A posted comment read back, older ones too: its verdict line, that line's word (null for none of WORDS), and each confirmed P1 or P2 its table left unapplied. */
export function grillResult(body) {
  const said = body.match(/^\s*\*\*Verdict:\*\*[ \t]*(.+)$/m)?.[1] ?? null;
  const rows = body.split('\n').filter(isRow).map((line) => line.split(/(?<!\\)\|/).slice(1).map((c) => c.trim()));
  // The first severity a cell names is the verification's: "PARTLY, P3 (the grill's P1)" is no P1.
  const missed = rows.filter(([, verdict, change]) => DUE.includes(upper(verdict?.match(/^\W*(?:CONFIRMED|PARTLY)\b.*?\b(P[1-3])\b/i)?.[1])) && /^(?:not applied\b|none: no verified edit)/i.test(change));
  return { said, word: wordAt(said), missed: missed.map(([finding]) => finding.match(/\bG\d+\b/)?.[0] ?? finding.slice(0, 40)) };
}

function findingsOf(answer) {
  const blocks = [...String(answer).matchAll(/```json\s*\n([\s\S]*?)```/g)];
  const list = JSON.parse(blocks.length ? blocks.at(-1)[1] : answer);
  if (!Array.isArray(list)) throw new Error('it is not a list of findings');
  return list;
}

const quoted = (v) => JSON.stringify(v.slice(0, 40));
/** A finding's own line: a heading that names its id, indented or not, or its id with a severity or an issue beside it in any other markup. */
const FINDING = /^[ \t>]*(?:#{2,6}|#[ \t])[^\n]*?\b(G\d+)\b|^[^\w\n]*(?:\d+\.[^\w\n]+)?(G\d+)\b[^\w\n]*(?:P[1-3]\b|(?<=#)\d)/gim;
const UNNAMED = /^[ \t>]*#{2,6}(?!.*\bG\d+\b).*\bP[12]\b.*$/gim;
const NONE = /^[\W_]*(?:none|no (?:P1\b[^.\n]*)?findings?)\b[ \t*_]*(?:[-–—.,:;(\n]|$)/i;
const REFUSED = (file, problems, then) => new Error(`${file} does not hold, so no issue was edited and no comment posted:\n${problems.map((p) => `- ${p}`).join('\n')}\n${then}`);

/** The grill's answer: its finding ids and its verdict's word. Findings it neither lists nor denies are refused, never read as none. */
export function readGrill(answer) {
  const word = verdictWord(answer);
  const findings = unfenced(answer).split(/^##\s*Findings\b/im).slice(1).join('\n').split(/^##\s*(?:Known issues|Smoke|Verdict)\b/im)[0];
  const ids = [...new Set([...findings.matchAll(FINDING)].map((m) => upper(m[1] ?? m[2])))];
  const problems = [...findings.matchAll(UNNAMED)].map(([line]) => `a finding with no id: ${quoted(line.trim())}`);
  if (!word) problems.push(`its "## Verdict" gives none of the allowed words: ${WORDS.join(', ')}`);
  if (!ids.length && !NONE.test(findings)) problems.push('its "## Findings" neither lists a finding ("### G1 [P1 or P2] …") nor says "None."');
  if (problems.length) throw REFUSED("the grill's answer (answer.md)", problems, 'Run the grill again, for an answer in the shape its prompt gives.');
  return { ids, word };
}

const hasText = (v) => typeof v === 'string' && v.trim() !== '';

function editProblems({ id, verdict, severity, edit }) {
  if (!hasText(edit?.anchor) || !hasText(edit.text)) return [`${id}: ${verdict} at ${severity} with no edit: it needs an "edit" with an "anchor" and a "text"`];
  return edit.mode === undefined || MODES.includes(edit.mode) ? [] : [`${id}: its edit's mode is ${quoted(String(edit.mode))}; allowed: ${MODES.join(', ')}`];
}

function rowProblems(f, ids, again) {
  if (!ids.includes(f.id)) return [`${quoted(f.id)} is no finding of the grill; its ids: ${ids.join(', ') || 'none'}`];
  const out = again ? [`${f.id}: a second row; each finding has one`] : [];
  if (!VERDICTS.includes(f.verdict)) out.push(`${f.id}: its verdict is ${quoted(f.verdict)}; allowed: ${VERDICTS.join(', ')}`);
  if (!SEVERITIES.includes(f.severity)) out.push(`${f.id}: its severity is ${quoted(f.severity)}; allowed: ${SEVERITIES.join(', ')}`);
  return isDue(f) ? [...out, ...editProblems(f)] : out;
}

/** The verification's answer against the grill's ids: each finding in one row, each word an allowed one, an edit wherever one is due. */
export function readVerification(text, ids) {
  let findings;
  try {
    findings = findingsOf(text).map(normal);
  } catch (error) {
    return { findings: [], problems: [`it is no JSON list of findings (${String(error.message).split('\n')[0].slice(0, 120)})`] };
  }
  const named = findings.map((f) => f.id);
  const lost = ids.filter((id) => !named.includes(id)).map((id) => `${id}: the grill's finding has no row`);
  return { findings, problems: [...lost, ...findings.flatMap((f, i) => rowProblems(f, ids, named.indexOf(f.id) !== i))] };
}

/** Both answers of a run, or a throw that names every item that does not hold. */
function readRun(folder, subject) {
  const read = (name) => fs.readFileSync(path.join(folder, name), 'utf8');
  const at = (name) => fs.statSync(path.join(folder, name)).mtimeMs;
  const { ids, word } = readGrill(read('answer.md'));
  const again = `node ${systemPrefix()}train/grill-brief.mjs --grill ${subject.arg} --out ${folder} --cwd WORKTREE --verify`;
  if (at('verified.md') < at('answer.md')) throw REFUSED("the verification's answer (verified.md)", ["it is older than answer.md: an earlier grill's, whose ids are not these findings'"], `Run the verification of this grill: ${again}`);
  const { findings, problems } = readVerification(read('verified.md'), ids);
  if (problems.length) throw REFUSED("the verification's answer (verified.md)", problems, 'Run grill-brief.mjs with --verify again: it hands these to the session that answers next.');
  return { findings, word };
}

const DISCUSSION = (n) => `query { repository(owner: "${config().repoOwner}", name: "${config().repoName}") { discussion(number: ${Number(n)}) { id number title body } } }`;
export function readDiscussion(n, gh = ghText) {
  const d = JSON.parse(gh(['api', 'graphql', '-f', `query=${DISCUSSION(n)}`]))?.data?.repository?.discussion;
  if (!d) throw new Error(`no Discussion #${n}`);
  return d;
}
const mutate = (gh, query, vars) => gh(['api', 'graphql', '-f', `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => ['-f', `${k}=${v}`])]);

export function subjectStore(subject, gh = ghText) {
  const isDiscussion = (on) => subject.kind === 'discussion' && on === subject.number;
  return {
    read: (on) => (on === 'plan' ? fs.readFileSync(subject.file, 'utf8') : isDiscussion(on) ? readDiscussion(on, gh).body : readTrain(on, { gh, on: false }).body ?? ''),
    write(on, text) {
      if (on === 'plan') return fs.writeFileSync(subject.file, text);
      if (!isDiscussion(on)) return gh(['issue', 'edit', String(on), '--repo', config().repo, '--body-file', '-'], text);
      mutate(gh, 'mutation($id: ID!, $body: String!) { updateDiscussion(input: {discussionId: $id, body: $body}) { discussion { number } } }', { id: readDiscussion(on, gh).id, body: text });
    },
    comment(body) {
      if (subject.kind === 'plan') return 'printed only: a plan file has no comments';
      // Keyed by its dated first line: a re-run that day edits its own comment, an older grill stays, and grillOf reads the newest.
      if (subject.kind !== 'discussion') return upsertComment(subject.number, body.split('\n')[0], body, { gh });
      mutate(gh, 'mutation($id: ID!, $body: String!) { addDiscussionComment(input: {discussionId: $id, body: $body}) { comment { id } } }', { id: readDiscussion(subject.number, gh).id, body });
      return 'posted';
    },
  };
}

export function applyRun({ folder, subject, runner, date, store }) {
  const { findings, word } = readRun(folder, subject);
  const allowed = targetsOf(subject, folder);
  const before = {};
  for (const on of new Set(findings.filter(applies).map((f) => targetOf(f, subject)).filter((on) => allowed.has(on)))) {
    try {
      before[on] = store.read(on);
    } catch {
      // Unread, its edit is refused by name in the summary.
    }
  }
  const { texts, rows } = applyFindings(findings, before, { subject, date, allowed });
  for (const [on, text] of Object.entries(texts)) if (text !== before[on]) store.write(on === 'plan' ? on : Number(on), text);
  const comment = grillComment({ date, word, runner, rows });
  return { comment, rows, posted: store.comment(comment) };
}

async function main() {
  const { values: a } = parseArgs({ options: { apply: { type: 'string' }, grill: { type: 'string' }, runner: { type: 'string' }, date: { type: 'string', default: new Date().toISOString().slice(0, 10) } } });
  if (!a.apply || !a.grill || !a.runner) throw new Error('usage: grill.mjs --apply <run folder> --grill <subject> --runner "<who grilled, at what effort>" [--date YYYY-MM-DD]');
  const subject = subjectOf(a.grill);
  const done = applyRun({ folder: path.resolve(a.apply), subject, runner: a.runner, date: a.date, store: subjectStore(subject) });
  process.stdout.write(`${done.comment}\n\n${subject.name}: the comment ${done.posted}\n`);
}

if (isMain(import.meta.url)) runMain('grill', main, { what: 'nothing posted' });
