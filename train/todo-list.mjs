#!/usr/bin/env node
// @ts-check
// node rational-trains/train/todo-list.mjs --show [--item <text>]... [--json]   |   --init
//   | --add <section> <text>   |   --tick <match> --expect <rev> --evidence <text>   |   --edit <match> --expect <rev> <text>
//   [--place <an RT_TODO_LIST value>] [--repo <checkout>]
// Exit 0 done or already so, 1 refused (nothing written), 2 failed, 64 usage.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { takeOwnGit } from '../lib/code-host/own-git.mjs';
import { HOSTS, remoteOf } from '../lib/code-host/remotes.mjs';
import { directionPlaces, readDirection } from '../lib/instructions.mjs';
import { stateDir } from '../lib/files.mjs';
import { isMainModule, loadSettings, NONE, REGISTRY, REPO_ROOT } from '../lib/settings.mjs';
import { utcMinute } from '../lib/time.mjs';
import { parseSections } from './ops/core/todo.mjs';
import { NOT_SET, readTodo } from './ops/node/todo-source.mjs';

const ATTEMPTS = 5;
const NET = Object.freeze({ env: { GIT_TERMINAL_PROMPT: '0' }, timeout: 30_000 });
const SNAP = /<!-- snapshot -->[\s\S]*?<!-- \/snapshot -->\n?/;
const SNAP_REF = 'refs/rt-todo/snapshot';
const RACE = /\[rejected\]|non-fast-forward|fetch first|cannot lock ref|failed to update ref/i;
const CONTRADICTS = /~~[^~]+~~|\bsuperseded\b|\breplaced by\b|\brejected\b|\bdropped\b|\bwon'?t do\b|отмен[её]н|замен[её]н|отказались|не делаем/i;
const MID_TERM = 'Mid-term goals';
const EMPTY = `# To-do list\n\n## How the list is kept\n\nOne item per thing, each saying why and whose. Written by \`rational-trains/train/todo-list.mjs\` alone: a push, never forced.\n\n## ${MID_TERM}\n\n## Next stage: the trains\n\n## Waits for you\n\n## Candidates for cars\n\n## Exploring (no decision yet)\n\n## On the side\n`;
const AFTER_MID_TERM = new Set(['Next stage: the trains', 'Waits for you', 'Candidates for cars', 'Exploring (no decision yet)', 'On the side']);
const NEGATES = /\b(?:no|not|never|without|nor)\b|(?<![\p{L}])(?:не|нет|никогда|без)(?![\p{L}])/iu;
const ARCHIVE_HEAD = '# To-do list: the archive\n\nDone items, moved here verbatim under their sections by the write that took them out of the list.\n';

const refusal = (why) => Object.assign(new Error(why), { refused: true });
const short = (sha) => String(sha).slice(0, 12);
const plain = (md) => String(md).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|`|~~/g, '').replace(/\s+/g, ' ').trim();
const blanked = (body) => body.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''));

/** The item's revision: its state and text, trailing spaces aside; a tick or an edit changes it. */
const revOf = (item) => createHash('sha1').update(`${item.done ? 'x' : ' '} ${item.md.split('\n').map((l) => l.trimEnd()).join('\n')}`).digest('hex').slice(0, 10);

/** The list's sections (shared with the Factory Center's parser), each item with its revision; comments hold no item. */
export function listOf(body) {
  return parseSections(blanked(body)).map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, rev: revOf(i) })) }));
}

/** @param {string} value RT_TODO_LIST's value, already validated */
export function placeOf(value) {
  if (!value || value === NONE) return { kind: 'none', value: value || null };
  if (!value.startsWith('git ')) return { kind: 'discussion', value };
  const [, remote, branch, file] = value.split(' ');
  return { kind: 'git', value, remote, branch, file };
}

/** One archive file beside the list, `TODO.md`'s `TODO.archive.md`, never one per month: #1297. */
const archiveOf =(file) => file.replace(/\.md$/, '.archive.md');

function git(repo, args, { input = undefined, env = undefined, ok = [0], timeout = undefined } = {}) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', input, env: env && { ...process.env, ...env }, maxBuffer: 64 << 20, timeout });
  if (r.error) throw /** @type {any} */ (r.error).code === 'ETIMEDOUT' ? new Error(`git ${args[0]}: no answer in ${Number(timeout) / 1000} s`) : r.error;
  if (!ok.includes(r.status)) throw Object.assign(new Error(`git ${args[0]}: ${(r.stderr || r.stdout).trim().slice(0, 400)}`), { race: RACE.test(r.stderr) });
  return r;
}
const out = (repo, args, o = {}) => git(repo, args, o).stdout.trim();

const blobAt = (repo, head, file) => (out(repo, ['ls-tree', head, '--', file]) ? git(repo, ['cat-file', 'blob', `${head}:${file}`]).stdout.replace(/\r\n?/g, '\n') : null);

/** The branch at its remote, fetched now: its commit, the list's text and its archive's, null (the archive '') where not there yet. `env`: git's, where the process's own is not (#2961). */
export function readList(repo, place, env = {}) {
  const net = { ...NET, env: { ...env, ...NET.env } };
  if (git(repo, ['ls-remote', '--exit-code', place.remote, `refs/heads/${place.branch}`], { ok: [0, 2], ...net }).status === 2) return { head: null, body: null, archive: '' };
  const ref = `refs/rt-todo/${createHash('sha1').update(place.remote).digest('hex').slice(0, 8)}/${place.branch}`;
  git(repo, ['fetch', '--quiet', '--no-tags', place.remote, `+refs/heads/${place.branch}:${ref}`], net);
  const head = out(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
  return { head, body: blobAt(repo, head, place.file), archive: blobAt(repo, head, archiveOf(place.file)) ?? '' };
}

const missingWhy = (read, place) => (read.head ? `${place.branch} has no ${place.file}: --init adds it` : `${place.branch} does not exist yet: --init creates it`);

/** The list's own page on its host; null on a host this release does not know. @param {string} repo the checkout @param {any} place a git one */
export function webOf(repo, place) {
  const r = git(repo, ['remote', 'get-url', place.remote], { ok: [0, 2] });
  const at = remoteOf(r.status === 0 ? r.stdout : place.remote);
  const host = Object.values(HOSTS).find((h) => h.host === at?.host);
  if (!at || !host) return null;
  const name = at.name.replace(/\.wiki$/, '');
  const web = host.web(`${at.owner}/${name}`);
  return name === at.name ? web.file(place.file, place.branch) : web.wiki(place.file.replace(/\.md$/, ''));
}

async function discussionOf(value, gh) {
  const r = await readTodo(value, gh ? { gh } : undefined);
  if (!r.ok) throw new Error(r.error);
  return { head: null, body: String(r.data.body ?? '').replace(/\r\n?/g, '\n'), archive: '', url: r.data.url ?? null, updated_at: r.data.updatedAt ?? null };
}

const viewOf = (ss) => ss.map(({ title, label, items }) => ({ title, label, items: items.map(({ rev, done, indent, md }) => ({ rev, done, indent, md })) }));

/**
 * #1298: --show's and the status MCP's one reader; an unread place is never an empty list.
 * @param {string} repo @param {string | null} value RT_TODO_LIST's value, already validated @param {{ gh?: string }} [o]
 */
export async function readPlace(repo, value, { gh = undefined } = {}) {
  const place = placeOf(value);
  const at = { place: place.value, kind: place.kind, head: null, url: null, updated_at: null };
  if (place.kind === 'none') return { ...at, state: 'none', why: NOT_SET };
  let read;
  try {
    read = place.kind === 'git' ? readList(repo, place) : await discussionOf(place.value, gh);
    if (place.kind === 'git' && read.head) Object.assign(read, { url: webOf(repo, place), updated_at: out(repo, ['show', '-s', '--format=%cI', read.head]) });
  } catch (e) {
    return { ...at, state: 'unavailable', why: e.message };
  }
  const where = { ...at, head: read.head, url: read.url ?? null, updated_at: read.updated_at ?? null };
  if (read.body == null) return { ...where, state: 'missing', why: missingWhy(read, place) };
  const sections = viewOf(listOf(read.body).filter((s) => s.items.length || s.line != null));
  if (read.body.trim() && !sections.length) return { ...where, state: 'malformed', why: `${place.value} holds text but no list: no "## " section and no "- [ ]" item` };
  const items = sections.reduce((n, s) => n + s.items.length, 0);
  return { ...where, state: items ? 'listed' : 'empty', why: null, body: read.body, sections, archived: viewOf(listOf(read.archive).filter((s) => s.items.length)) };
}

/** `main` and every train branch not in it, as the remote has them now. */
function branchState(repo, remote = 'origin') {
  git(repo, ['fetch', '--quiet', '--no-tags', '--prune', remote, `+refs/heads/main:${SNAP_REF}/main`, `+refs/heads/train/*:${SNAP_REF}/train/*`]);
  const main = out(repo, ['rev-parse', `${SNAP_REF}/main`]);
  const trains = out(repo, ['for-each-ref', '--format=%(refname:strip=3) %(objectname)', `${SNAP_REF}/train`]).split('\n').filter(Boolean)
    .map((line) => {
      const [branch, sha] = line.split(' ');
      return { branch, sha, ahead: Number(out(repo, ['rev-list', '--count', `${SNAP_REF}/main..${sha}`])) };
    })
    .filter((t) => t.ahead > 0);
  return { main, trains };
}

function snapshotLine({ main, trains }, now) {
  const rest = trains.length ? trains.map((t) => ` · \`${t.branch}\` \`${short(t.sha)}\` (${t.ahead} ahead)`).join('') : ' · no train branch outside it';
  return `**Snapshot** ${utcMinute(now)}: \`main\` \`${short(main)}\`${rest}`;
}

const withSnapshot = (body, line) => {
  const block = `<!-- snapshot -->\n${line}\n<!-- /snapshot -->\n`;
  return SNAP.test(body) ? body.replace(SNAP, () => block) : `${block}\n${body}`;
};

/** What moved since the list's snapshot; empty when it is current. */
function snapshotDrift(body, { main, trains }) {
  const snap = SNAP.exec(body)?.[0];
  if (!snap) return ['the list has no snapshot'];
  const was = new Map([...snap.matchAll(/`([^`\s]+)` `([0-9a-f]{7,40})`/g)].map((m) => [m[1].replace(/^origin\//, ''), m[2]]));
  const now = new Map([['main', main], ...trains.map((t) => [t.branch, t.sha])]);
  const drift = [...now].flatMap(([b, sha]) => (!was.has(b) ? [`${b} is new since it, at ${short(sha)}`] : sha.startsWith(was.get(b)) ? [] : [`${b} moved past it: ${was.get(b)} then, ${short(sha)} now`]));
  return [...drift, ...[...was.keys()].filter((b) => !now.has(b)).map((b) => `${b} is no longer outside main`)];
}

const words = (md) => new Set([...plain(md).toLowerCase().matchAll(/#\d+|\p{L}[\p{L}\p{N}-]{3,}/gu)].map((m) => m[0]));
const CITES = /(?:\b(?:after|before|once|until|unless|since|see|like|unlike|following|blocked by|waits? for|depends? on)|(?<![\p{L}])после)\s+#\d+/giu;
/** #1397: words without each `#N` the text only cites ("after #1295"), on both sides of a reconcile: only a number it is about makes a match. */
const named = (md) => words(plain(md).replace(CITES, ' '));
function likeness(a, b) {
  const common = [...a].filter((w) => b.has(w));
  if (common.some((w) => w.startsWith('#'))) return 2;
  const need = Math.min(3, a.size, b.size);
  return need && common.length >= need ? common.length / Math.min(a.size, b.size) : 0;
}

/** A session's open item against the list: already solved, overlap, contradiction (a decision against it), or new. */
export function reconcile(sections, candidate) {
  const want = named(candidate);
  const same = (md) => plain(md).toLowerCase() === plain(candidate).toLowerCase();
  const hits = sections.flatMap((s) => s.items.map((i) => ({ s, i, score: same(i.md) ? 3 : likeness(want, named(i.md)) }))).filter((x) => x.score >= 0.6);
  const tier = (x) => Math.min(x.score, 2) + (x.s.label === 'Candidates for cars' && !x.s.archived ? 0.5 : 0);
  const [best, ...rest] = hits.sort((p, q) => tier(q) - tier(p) || q.score - p.score);
  if (!best) return { candidate, verdict: 'new' };
  const verdict = CONTRADICTS.test(best.i.md) ? 'contradiction' : best.i.done ? 'already solved' : 'overlap';
  const also = rest.filter((x) => Math.min(x.score, 2) === Math.min(best.score, 2)).map((x) => ({ section: x.s.title, rev: x.i.rev }));
  return { candidate, verdict, section: best.s.title, rev: best.i.rev, item: plain(best.i.md).slice(0, 140), also };
}

/** #1578: a list from before the mid-term goals gains their section, before the first section the template puts after it; its own lines stay. */
export function withMidTerm(body) {
  const sections = listOf(body);
  if (sections.some((s) => s.label === MID_TERM)) return body;
  const lines = body.split('\n');
  const before = sections.find((s) => s.line != null && AFTER_MID_TERM.has(s.label));
  if (!before) return `${body.replace(/\n*$/, '\n')}\n## ${MID_TERM}\n`;
  lines.splice(before.line, 0, `## ${MID_TERM}`, '');
  return lines.join('\n');
}

const ADVISORY = 'Engineering recommendations';
const STRENGTHS = Object.freeze({ 'Product principles': 'binding', [ADVISORY]: 'advisory' });
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/** Each line with the heading of level one or two it falls under; a heading inside a fenced block is an example, never a section. */
function underHeadings(text) {
  let fenced = false;
  let under = '';
  return blanked(text ?? '').split('\n').map((raw) => {
    if (/^\s*(?:```|~~~)/.test(raw)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(raw);
    if (heading && heading[1].length <= 2) under = heading[2];
    return { raw, under, section: heading && heading[1].length === 2 ? heading[2] : null };
  });
}

/** #2326: the strength of each section a principles document names by its exact heading; null for one with neither, legacy and wholly binding. */
const strengthsOf = (d) => {
  const named = d.name === 'principles' ? underHeadings(d.text).flatMap((l) => (l.section && Object.hasOwn(STRENGTHS, l.section) ? [l.section] : [])) : [];
  return named.length ? Object.fromEntries(named.map((h) => [h, STRENGTHS[h]])) : null;
};

/** A document's lines without their list marks and headings, each with its strength, null in a legacy document. */
function docLines(d) {
  const sectioned = strengthsOf(d) != null;
  return underHeadings(d.text).flatMap(({ raw, under }) => {
    const line = raw.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').trim();
    return line && !line.startsWith('#') ? [{ line, strength: sectioned ? (under === ADVISORY ? 'advisory' : 'binding') : null }] : [];
  });
}

const wordsIn = (text, want) => ((got) => [...want].filter((w) => got.has(w)))(words(text));
/** The part that says the most of the words; empty where it says fewer than two. */
const most = (parts) => ((m) => (m.length >= 2 ? m : []))(parts.reduce((a, b) => (b.length > a.length ? b : a), []));
const forbids = (line, want) => most(plain(line).split(/[.;:,!?]/).map((clause) => ((at) => (at == null ? [] : wordsIn(clause.slice(at), want)))(NEGATES.exec(clause)?.index)));
/**
 * #1702: a conjunction starts a clause of the item too, so a negated one never covers what another says. #1696: a negation
 * whose scope, to the next comma or colon, says a word its topic does not (the words before it, else the piece before) clears that topic.
 */
function affirms(candidate, want) {
  const clauses = plain(candidate).split(/[.;!?]|\b(?:and|but|then)\b|(?<![\p{L}])(?:и|но|а)(?![\p{L}])/iu);
  return most(clauses.flatMap((clause) => {
    const parts = [];
    for (const piece of clause.split(/[,:]/)) {
      const m = NEGATES.exec(piece);
      if (!m) parts.push(wordsIn(piece, want));
      else {
        const before = wordsIn(piece.slice(0, m.index), want);
        const topic = before.length || !parts.length ? before : parts.pop();
        parts.push(wordsIn(piece.slice(m.index + m[0].length), want).some((w) => !topic.includes(w)) ? [] : topic);
      }
    }
    return parts;
  }));
}

/**
 * #1578: a candidate against the direction's and the principles' lines: each it touches, a contradiction where the line forbids
 * what the candidate does. #2326: under a principles document's Engineering recommendations that is a recommendation, a note
 * for the operator and never a question; a sectioned document's every verdict says its strength.
 */
export function againstDirection(docs, candidate) {
  const want = words(candidate);
  const hits = docs.filter((d) => d.state === 'read').flatMap((d) => docLines(d).map(({ line, strength }) => ({ d, line, strength, score: likeness(want, words(line)) })));
  return hits.filter((x) => x.score >= 0.6).map(({ d, line, strength }) => {
    const forbidden = forbids(line, want);
    const against = forbidden.length > 0 && affirms(candidate, new Set(forbidden)).length > 0;
    const said = plain(line).slice(0, 160);
    const of = { doc: d.path, says: d.says, line: said };
    const tag = strength ? { strength } : {};
    if (!against) return { ...of, verdict: 'touches', ...tag };
    if (strength === 'advisory') return { ...of, verdict: 'recommendation', ...tag, note: `"${plain(candidate)}" diverges from an engineering recommendation (${d.path}): "${said}". Explain the divergence in the car's plan and note it to the operator.` };
    return { ...of, verdict: 'contradiction', ...tag, question: `"${plain(candidate)}" goes against ${d.says} (${d.path}): "${said}". Drop or change the item, or change ${d.says}?` };
  });
}

/** The archive is searched only when the list has no match. */
function findItem(sections, match, archived = []) {
  const want = match.toLowerCase();
  const hit = (from) => from.flatMap((s) => s.items.filter((i) => i.rev === match || plain(i.md).toLowerCase().includes(want)));
  const listed = hit(sections);
  const hits = listed.length ? listed : hit(archived).map((i) => ({ ...i, archived: true }));
  if (hits.length === 1) return hits[0];
  throw refusal(hits.length ? `${hits.length} items match "${match}" (${hits.map((i) => i.rev).join(', ')}): name one by its rev` : `no item matches "${match}"`);
}

function expected(item, expect) {
  if (item.rev !== expect) throw refusal(`the item changed since it was read (--expect ${expect}, now ${item.rev}): --show it again and reconcile`);
}

function sectionEnd(lines, sections, s) {
  const next = sections[sections.indexOf(s) + 1]?.line ?? lines.length;
  let at = s.line;
  for (let n = s.line + 1; n < next; n += 1) if (lines[n].trim()) at = n;
  return at;
}

function addItem(lines, sections, { section, text }) {
  const want = section.toLowerCase();
  const hits = sections.filter((s) => s.line != null && (s.title.toLowerCase().startsWith(want) || s.label.toLowerCase().startsWith(want)));
  if (hits.length !== 1) throw refusal(`"${section}" names ${hits.length} sections; the list has: ${sections.filter((s) => s.line != null).map((s) => s.title).join(' | ')}`);
  const [s] = hits;
  if (s.items.some((i) => i.md.trimEnd() === text)) return { body: null, note: `already in "${s.title}"` };
  lines.splice(sectionEnd(lines, sections, s) + 1, 0, ...(s.items.length ? [] : ['']), `- [ ] ${text}`);
  return { body: lines.join('\n'), note: `add to "${s.title}"` };
}

function tickItem(lines, item, { expect, evidence }) {
  const suffix = ` **Done:** ${evidence}`;
  if (item.done && item.md.endsWith(suffix) && revOf({ done: false, md: item.md.slice(0, -suffix.length) }) === expect) return { body: null, note: 'already ticked with this evidence' };
  expected(item, expect);
  if (item.done || item.archived) throw refusal(`item ${item.rev} is ticked already${item.archived ? ', in the archive' : ''}`);
  lines[item.line] = lines[item.line].replace('- [ ]', '- [x]');
  lines[item.end] = lines[item.end].trimEnd() + suffix;
  return { body: lines.join('\n'), note: `tick ${expect}` };
}

function editItem(lines, item, { expect, text }) {
  if (item.md.trimEnd() === text) return { body: null, note: 'the item says this already' };
  expected(item, expect);
  if (item.archived) throw refusal(`item ${item.rev} is in the archive: edit it there by hand`);
  const head = /^\s*- \[[ xX]\]\s+/.exec(lines[item.line])?.[0];
  if (!head) throw refusal(`item ${item.rev} starts inside a comment: edit it by hand`);
  if (item.end > item.line) throw refusal(`item ${item.rev} runs over ${item.end - item.line + 1} lines, and --edit writes one: edit it by hand`);
  lines.splice(item.line, item.end - item.line + 1, head + text);
  return { body: lines.join('\n'), note: `edit ${expect}` };
}

/** One change on the list's text: the new text, or a null body when the list (or its archive, for a tick) says it already; a refusal otherwise. */
export function applyChange(body, change, archive = '') {
  const lines = body.split('\n');
  const sections = listOf(body);
  if (change.kind === 'add') return addItem(lines, sections, change);
  const item = findItem(sections, change.match, listOf(archive));
  return change.kind === 'tick' ? tickItem(lines, item, change) : editItem(lines, item, change);
}

/** An item's sub-items: the indented items right after it. */
function kidsOf(items, k) {
  const after = items.slice(k + 1);
  const end = after.findIndex((c) => !c.indent);
  return end < 0 ? after : after.slice(0, end);
}

/** #1397: an archived item of the same text holds the block only with each of its sub-items. */
function archiveItem(archive, { title, md, kids }, block) {
  const lines = (archive || ARCHIVE_HEAD).split('\n');
  const sections = listOf(lines.join('\n'));
  const s = sections.find((x) => x.line != null && x.title === title);
  if (s?.items.some((i, k) => !i.indent && i.md === md && kids.every((c) => kidsOf(s.items, k).some((a) => a.md === c)))) return lines.join('\n');
  if (!s) return `${lines.join('\n').replace(/\n*$/, '\n')}\n## ${title}\n\n${block.join('\n')}\n`;
  lines.splice(sectionEnd(lines, sections, s) + 1, 0, ...block);
  return lines.join('\n');
}

/** A done top-level item moves with its sub-items only when all are done; one the archive holds already is not added twice. */
export function archiveDone(body, archive) {
  const blocks = listOf(body).flatMap((s) => s.items.flatMap((i, k) => {
    if (!i.done || i.indent) return [];
    const kids = kidsOf(s.items, k);
    return kids.some((c) => !c.done) ? [] : [{ title: s.title, md: i.md, kids: kids.map((c) => c.md), from: i.line, to: (kids.at(-1) ?? i).end }];
  }));
  if (!blocks.length) return { body, archive, moved: 0 };
  const lines = body.split('\n');
  const next = blocks.reduce((a, b) => archiveItem(a, b, lines.slice(b.from, b.to + 1)), archive);
  for (const b of [...blocks].reverse()) lines.splice(b.from, b.to - b.from + 1);
  return { body: lines.join('\n'), archive: next, moved: blocks.length };
}

function planned(read, place, change) {
  if (change.kind === 'init' && read.body == null) return { body: EMPTY, note: read.head ? `add ${place.file}` : `start ${place.branch}`, moved: 0 };
  if (change.kind === 'init') return withMidTerm(read.body) === read.body ? { body: null, note: 'the list is there already' } : { body: withMidTerm(read.body), note: `add the section ${MID_TERM}`, moved: 0 };
  if (read.body == null) throw refusal(missingWhy(read, place));
  const next = applyChange(read.body, change, read.archive);
  if (next.body == null) return next;
  const swept = archiveDone(next.body, read.archive);
  return { ...swept, note: swept.moved ? `${next.note}; archive ${swept.moved}` : next.note };
}

function commitList(repo, place, { parent, files, message }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-todo-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    if (parent) git(repo, ['read-tree', parent], { env });
    for (const [file, text] of files) git(repo, ['update-index', '--add', '--cacheinfo', `100644,${out(repo, ['hash-object', '-w', '--stdin'], { input: text })},${file}`], { env });
    const tree = out(repo, ['write-tree'], { env });
    return out(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Never forced: a push the remote refuses because it moved is false, and the caller reads again. */
function pushed(repo, place, commit) {
  const r = git(repo, ['push', '--porcelain', place.remote, `${commit}:refs/heads/${place.branch}`], { ok: [0, 1] });
  if (r.status === 0) return true;
  if (RACE.test(r.stdout + r.stderr)) return false;
  throw new Error(`git push: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
}

/** #2101: the Factory Center's server watches this file in the deployment's state folder and reads the list again. */
export const TODO_WRITTEN = 'todo-written.json';

function woken(state, place, at) {
  try {
    const dir = state();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, TODO_WRITTEN), `${JSON.stringify({ at: at.toISOString(), place: place.value })}\n`);
  } catch {
    // The server's own 5-minute read still finds the item: the write stands.
  }
}

/** The change on a fresh fetch, the snapshot refreshed, pushed; a refused push or a lost ref lock reads and applies it again. */
export function writeChange(repo, place, change, { attempts = ATTEMPTS, now = () => new Date(), product = 'origin', beforePush = (_n) => {}, state = () => stateDir() } = {}) {
  for (let n = 1; n <= attempts; n += 1) {
    try {
      const read = readList(repo, place);
      const next = planned(read, place, change);
      if (next.body == null) return { ...next, pushed: false, attempts: n };
      const body = withSnapshot(next.body, snapshotLine(branchState(repo, product), now()));
      const files = [[place.file, body], ...(next.moved ? [[archiveOf(place.file), next.archive]] : [])];
      const commit = commitList(repo, place, { parent: read.head, files, message: `to-do: ${next.note}` });
      beforePush(n);
      if (pushed(repo, place, commit)) {
        woken(state, place, now());
        return { note: next.note, pushed: true, commit, attempts: n };
      }
    } catch (e) {
      if (!e.race) throw e;
    }
  }
  throw new Error(`the list kept moving: ${attempts} pushes refused, nothing written; run it again`);
}

function said(change) {
  if (change.kind === 'add') return `add to "${change.section}": - [ ] ${change.text}`;
  if (change.kind === 'tick') return `tick "${change.match}" (${change.expect}): **Done:** ${change.evidence}`;
  return change.kind === 'edit' ? `edit "${change.match}" (${change.expect}) to: ${change.text}` : 'start the list';
}

const docView = (d) => {
  const { name, variable, path: at, state, why, headings } = d;
  const strengths = state === 'read' ? strengthsOf(d) : null;
  return { name, variable, path: at, state, why, headings, ...(strengths ? { strengths } : {}) };
};
function directionLines(docs, items) {
  const strengths = (d) => ((s) => (s ? `; strengths: ${Object.entries(s).map(([h, v]) => `${h} ${v}`).join(', ')}` : ''))(strengthsOf(d));
  const doc = (d) => `- ${d.says}: ${d.path ?? 'none'}, ${d.state}${d.state === 'read' ? `: ${d.headings.map((h) => h.text).join(' · ') || 'no heading'}${strengths(d)}` : `: ${d.why}`}`;
  const asked = (x) => (x.question ? `; one question to the owner: ${x.question}` : x.note ? `; a note to the operator, never a stop: ${x.note}` : '');
  const checks = items.flatMap((c) => againstDirection(docs, c).map((x) => `- ${x.verdict}${x.strength ? ` (${x.strength})` : ''}: ${c} → ${x.says} (${x.doc}) "${x.line}"${asked(x)}`));
  return ['Direction:', ...docs.map(doc), ...(checks.length ? ['Against the direction and the principles:', ...checks] : [])];
}

async function show(repo, place, { items, json, docs }) {
  const read = await readPlace(repo, place.value);
  if (read.state === 'unavailable') throw new Error(read.why);
  if (read.state === 'missing' || read.state === 'malformed') throw refusal(read.why);
  const { sections, archived, body: text } = /** @type {{ sections: any[], archived: any[], body: string }} */ (/** @type {unknown} */ (read));
  const drift = snapshotDrift(text, branchState(repo));
  const verdicts = items.map((c) => ({ ...reconcile([...sections, ...archived.map((s) => ({ ...s, title: `${s.title}, archived`, archived: true }))], c), direction: againstDirection(docs, c) }));
  if (json) return JSON.stringify({ place: place.value, state: read.state, head: read.head, drift, sections, archived, direction: docs.map(docView), reconcile: verdicts }, null, 2);
  const head = [`The to-do list: ${place.value}${read.head ? ` at ${short(read.head)}` : ''}`, drift.length ? `Snapshot: behind: ${drift.join('; ')}` : 'Snapshot: current with main and the train branches'];
  const row = (i) => `${' '.repeat(i.indent)}- [${i.done ? 'x' : ' '}] ${i.rev}  ${plain(i.md).slice(0, 140)}`;
  const body = sections.flatMap((s) => [`## ${s.title}: ${s.items.filter((i) => !i.done).length} open, ${s.items.filter((i) => i.done).length} done`, ...s.items.map(row)]);
  const old = archived.length ? [`Archived, ${archiveOf(place.file)}:`, ...archived.flatMap((s) => [`## ${s.title}: ${s.items.length} archived`, ...s.items.map(row)])] : [];
  const alsoOf = (v) => (v.also.length ? `; also matches ${v.also.map((a) => `${a.rev} (${a.section})`).join(', ')}` : '');
  const recon = verdicts.map((v) => (v.verdict === 'new' ? `- new: ${v.candidate}` : `- ${v.verdict}: ${v.candidate} → ${v.rev} "${v.item}" (${v.section})${alsoOf(v)}`));
  return [...head, ...body, ...old, ...(recon.length ? ['Reconcile:', ...recon] : []), ...directionLines(docs, items)].join('\n');
}

function changeOf(v, positionals) {
  const text = positionals.join(' ');
  if (v.init) return { kind: 'init' };
  if (v.add) return { kind: 'add', section: v.add, text };
  if (!v.expect) throw Object.assign(new Error('--tick and --edit take --expect <rev>, the item\'s rev from --show'), { usage: true });
  return v.tick ? { kind: 'tick', match: v.tick, expect: v.expect, evidence: v.evidence } : { kind: 'edit', match: v.edit, expect: v.expect, text };
}

function usageCheck(v, positionals) {
  const modes = ['show', 'init', 'add', 'tick', 'edit'].filter((k) => v[k] != null && v[k] !== false);
  const needs = { add: 1, edit: 1 }[modes[0]] ?? 0;
  if (modes.length !== 1 || positionals.length !== needs || (v.tick && !v.evidence?.trim())) throw Object.assign(new Error('one of --show, --init, --add <section> <text>, --tick <match> --expect <rev> --evidence <text>, --edit <match> --expect <rev> <text>'), { usage: true });
  if (positionals.some((p) => /\n/.test(p) || !p.trim()) || /\n/.test(v.evidence ?? '')) throw Object.assign(new Error('an item is one line of text'), { usage: true });
}

/** @param {string | undefined} asked --place @param {string | null} value it, else the deployment's own */
function placeGiven(asked, value) {
  const entry = REGISTRY.find((e) => e.key === 'todoList');
  if (asked != null && typeof entry?.valid === 'function' && !entry.valid(asked)) throw refusal(`--place ${entry.invalid}`);
  return placeOf(value);
}

async function main(argv = process.argv.slice(2)) {
  const { values: v, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { show: { type: 'boolean' }, init: { type: 'boolean' }, json: { type: 'boolean' }, add: { type: 'string' }, tick: { type: 'string' }, edit: { type: 'string' }, expect: { type: 'string' }, evidence: { type: 'string' }, item: { type: 'string', multiple: true }, place: { type: 'string' }, repo: { type: 'string' } } });
  usageCheck(v, positionals);
  const repo = path.resolve(v.repo ?? REPO_ROOT);
  const settings = loadSettings({ root: repo, repoRoot: repo });
  const value = v.place ?? settings.get('todoList') ?? null;
  const place = placeGiven(v.place, value);
  if (place.kind === 'git') takeOwnGit({ settings, cwd: repo });
  const docs = v.show ? readDirection(repo, directionPlaces(settings)) : [];
  if (place.kind === 'none') return [`RT_TODO_LIST is ${value ?? 'unset'}: no list, nothing written.${v.show ? '' : ` The change: ${said(changeOf(v, positionals))}`}`, ...(v.show ? directionLines(docs, v.item ?? []) : [])].join('\n');
  if (v.show) return show(repo, place, { items: v.item ?? [], json: v.json, docs });
  if (place.kind !== 'git') throw refusal(`${place.value} is a Discussion, read by --show and never written: the list is written in git (a git place in RT_TODO_LIST, then --init)`);
  const r = writeChange(repo, place, changeOf(v, positionals), { state: () => stateDir(os.homedir(), settings.get('deployment') ?? null) });
  return r.pushed ? `${r.note}: pushed ${short(r.commit)} to ${place.branch}${r.attempts > 1 ? ` (re-read and re-applied, try ${r.attempts})` : ''}` : `${r.note}: nothing to write`;
}

if (isMainModule(import.meta.url)) {
  main().then(
    (text) => process.stdout.write(`${text}\n`),
    (e) => {
      process.stderr.write(`todo-list: ${e.refused ? 'refused: ' : ''}${e.message}\n`);
      process.exit(e.usage || String(e.code).startsWith('ERR_PARSE_ARGS') ? 64 : e.refused ? 1 : 2);
    },
  );
}
