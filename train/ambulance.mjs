#!/usr/bin/env node
// node rational-trains/train/ambulance.mjs collect --train <T> [--post] [--json] | apply --train <T> [--dry-run]
// The owner's decision list for an Ambulance: collect gathers blocks-trains issues, known-issues lines and Carry overs; apply
// does what the ticks say, once each. docs/designs/ambulance-train.md has the rules.
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';

import { ghText, sleepSync } from '../quality/gh.mjs';
import { boardFields, boardOn, fieldOf, itemState } from '../quality/project-fields.mjs';
import { byVersion, isRetrospective, label, readAll, readTrain, trainOf } from './signal.mjs';
import { config } from '../lib/config.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { utcMinute } from '../lib/time.mjs';
import { itemPlace, SIDE_LABELS, treeFiles } from '../lib/boundary.mjs';
import { REPO_ROOT, systemRepo as systemRepoSetting } from '../lib/product.mjs';
import { qualify } from '../move/issues.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { densityLines, densityOf } from './ambulance-density.mjs';
import { ambulanceWant, lastAmbulance, retroTrains } from './holds.mjs';

// The second is the wording before #471, matched back for one release so a re-run files no duplicate; #496 retires it.
export const LIST_NAME = "the owner's decision list", OLD_LIST_NAME_496 = "Andy's decision list";

const RT = systemPrefix();

export const MARK = '<!-- ambulance-decisions -->';
const partMark = (n) => (n === 1 ? MARK : `<!-- ambulance-decisions:${n} -->`);
const isPart = (body) => /^<!-- ambulance-decisions(?::\d+)? -->/.test(String(body ?? ''));
const COLLECTED_KINDS = ['ambulance', 'cart'];
export const BLOCKS = 'blocks-trains';
export const RETRO_SECTIONS = ['Went well', 'Went badly', 'Surprises', 'Carry over'];
export const KNOWN_TITLES = [/^Known issues from train #(\d+) \(P3\)/i, /^Train #(\d+) known issues \(P3\)/i, /^Mobile sweep for train #(\d+)\b.*\bP3\b/i, /^Shrink candidates for train #(\d+) \(P3\)/i];
const BOXES = ['fix', 'drop', 'backlog'];
const BLOCKER_BOXES = [...BOXES, 'keep red'];
// GitHub refuses a comment over 65,536 characters.
const MAX_PART = 60_000;
const MAX_TEXT = 180;
const DAY = 86_400_000, PACE_MS = 1000;
const LEFT = new Set(['undecided', 'conflict', 'invalid']);

// known-issue.mjs's systemListTitle: one list per product, no train's number: rt#164
const SYSTEM_KNOWN_TITLE = /^Known issues reported from [\w.-]+\/[\w.-]+$/;

export function knownIssuesTrain(title) {
  for (const re of KNOWN_TITLES) {
    const m = String(title ?? '').match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

const isKnownIssues = (title) => knownIssuesTrain(title) != null || SYSTEM_KNOWN_TITLE.test(String(title ?? ''));

/** CommonMark's rule: a run of backticks closes on the next run of the same length. */
export function spans(text) {
  const s = String(text ?? '');
  const runs = [...s.matchAll(/`+/g)].map((m) => ({ at: m.index, n: m[0].length }));
  const out = [];
  let pos = 0;
  for (let k = 0; k < runs.length; k++) {
    const close = runs.findIndex((r, i) => i > k && r.n === runs[k].n);
    if (close < 0) continue;
    if (runs[k].at > pos) out.push({ code: false, text: s.slice(pos, runs[k].at) });
    out.push({ code: true, text: s.slice(runs[k].at, runs[close].at + runs[close].n) });
    pos = runs[close].at + runs[close].n;
    k = close;
  }
  if (pos < s.length) out.push({ code: false, text: s.slice(pos) });
  return out;
}

// Prose that cannot act: a link shows its words, no bold (a cut could leave it open), no HTML, no @-mention.
const prose = (t) =>
  t
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/</g, '&lt;')
    .replace(/@(?=[A-Za-z0-9])/g, '@\u200b');

export function oneLine(text, max = MAX_TEXT) {
  const flat = String(text ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const out = [];
  let left = max;
  let cut = false;
  for (const s of spans(flat)) {
    const t = s.code ? s.text : prose(s.text);
    if (t.length <= left) {
      out.push(t);
      left -= t.length;
      continue;
    }
    cut = true;
    if (s.code) {
      const fence = t.match(/^`+/)[0];
      const room = left - 2 * fence.length;
      if (room > 8) out.push(`${fence}${t.slice(fence.length, fence.length + room).trimEnd()} ${fence}`);
    } else {
      out.push(t.slice(0, left).replace(/\s+\S*$/, ''));
    }
    break;
  }
  return `${out.join('').trim()}${cut ? '…' : ''}`;
}

const unwrap = (code) => code.match(/^(`+) ?([\s\S]*?) ?\1$/)?.[2] ?? code;
const asCode = (text) => {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length)) + 1);
  return /^`|`$/.test(text) ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
};
const META = /^ · (?:round [^·]*|car \d+[^·]*|a P\d|a "Known issues" line|a kept \S+ finding)(?= · |$)/;

export function knownText(text) {
  const s = String(text ?? '');
  const head = s.match(/^\*\*PR #(\d+) · (.+?) at [0-9a-f]{6,}\*\*/);
  if (!head) return s;
  let rest = s.slice(head[0].length);
  for (let m = rest.match(META); m; m = rest.match(META)) rest = rest.slice(m[0].length);
  rest = rest.replace(/^ · /, '');
  // Up to the verification note, which is never inside a code span.
  let said = '';
  for (const sp of spans(rest)) {
    const at = sp.code ? -1 : sp.text.indexOf(' · verified: ');
    said += at < 0 ? sp.text : sp.text.slice(0, at);
    if (at >= 0) break;
  }
  const parts = spans(said.trim());
  let where = null;
  if (parts[0]?.code && parts[1] && !parts[1].code && parts[1].text.startsWith(': ')) {
    where = unwrap(parts[0].text).trim();
    said = [parts[1].text.slice(2), ...parts.slice(2).map((p) => p.text)].join('');
  }
  const title = spans(said.trim());
  const words = title.length === 1 && title[0].code ? unwrap(title[0].text) : said.trim();
  return `${where && where !== '(no place named)' ? `${asCode(where)}: ` : ''}${words} (PR #${head[1]}, ${head[2]})`;
}

const hash = (text) =>
  crypto
    .createHash('sha1')
    .update(String(text ?? '').replace(/\s+/g, ' ').trim())
    .digest('hex')
    .slice(0, 6);

// HTML comments blanked out, their line breaks kept, so a line keeps its number.
const uncommented = (text) => String(text ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, (m) => m.replace(/[^\n]/g, ''));
const TASK = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/;
// A fence closes only with the same character, at least as long: a ``` inside a ```` example does not.
const closes = (f, fence) => Boolean(f) && f[1][0] === fence[0] && f[1].length >= fence.length;

/** One in a fenced block or an HTML comment is no task. */
export function openTasks(text, { ticked = false } = {}) {
  const lines = uncommented(text)
    .split('\n')
    .map((l) => l.replace(/\r$/, ''));
  const out = [];
  let fence = null;
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence || f) {
      if (!fence) fence = f[1];
      else if (closes(f, fence)) fence = null;
      current = null;
      continue;
    }
    const task = line.match(TASK);
    if (task) {
      current = task[2] === ' ' || ticked ? { line: i, indent: task[1].length, first: task[3].trim(), parts: [task[3].trim()], done: task[2] !== ' ' } : null;
      if (current) out.push(current);
      continue;
    }
    if (!current || !line.trim()) continue;
    if ((line.match(/^\s*/)[0].length ?? 0) <= current.indent) {
      current = null;
      continue;
    }
    current.parts.push(line.trim().replace(/^[-*+]\s+/, ''));
  }
  return out.map((t) => ({ line: t.line, first: t.first, text: t.parts.join('; '), ...(t.done ? { done: true } : {}) }));
}

function unfenced(lines) {
  let fence = null;
  return lines.map((line) => {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (!fence && !f) return line;
    if (!fence) fence = f[1];
    else if (closes(f, fence)) fence = null;
    return '';
  });
}

/** Its first line carrying one, an item is decided. */
export const noteOf = (applied, train) => `→ ${applied} (Ambulance #${Number(train)})`;
const NOTED = /→ .*\(Ambulance #\d+\)\s*$/;

/**
 * A box-less source is ONE item, decided as a whole: splitting its bullets would take its context lines for items.
 * @returns {{ line: number, first: string, text: string, done?: boolean, whole?: boolean }[]}
 */
export function sourceItems(text) {
  const tasks = openTasks(text);
  if (tasks.length) return tasks;
  const lines = uncommented(text)
    .split('\n')
    .map((l) => l.replace(/\r$/, ''));
  const at = lines.findIndex((l) => l.trim());
  if (at < 0 || NOTED.test(lines[at])) return [];
  // A code example's bullets and headings are no items.
  const prose = unfenced(lines);
  const ticked = prose.some((l) => /^\s*[-*+]\s+\[[xX]\]\s/.test(l));
  const numbered = prose.filter((l) => /^#{2,4}\s+\d+\.\s/.test(l)).length;
  const bullets = prose.filter((l) => /^[-*+]\s+(?!\[[ xX]\])/.test(l)).length;
  if (!numbered && (ticked || !bullets)) return [];
  const first = lines[at].trim();
  const what = numbered ? `${numbered} numbered section${numbered > 1 ? 's' : ''}` : `${bullets} bullet${bullets > 1 ? 's' : ''}`;
  return [{ line: at, first, text: `${first.replace(/^#+\s*/, '')} (${what} with no box of their own: decided as one)`, whole: true }];
}

// Only the note noteOf writes, never an arrow of the line's own.
const unnoted = (first) => String(first ?? '').replace(/\s*→ (?:car #\d+|backlog (?:[\w.-]+\/[\w.-]+)?#\d+|dropped(?::.*)?) \(Ambulance #\d+\)\s*$/, '');

/** Decided lines count too, so an applied key never passes to an open line. */
function itemLines(text) {
  const tasks = openTasks(text, { ticked: true });
  const lines = uncommented(text)
    .split('\n')
    .map((l) => l.replace(/\r$/, ''));
  const at = lines.findIndex((l) => l.trim());
  const whole = sourceItems(text).find((t) => t.whole) ?? (at >= 0 && NOTED.test(lines[at]) && !TASK.test(lines[at]) ? { line: at, first: lines[at].trim() } : null);
  const all = whole && !tasks.some((t) => t.line === whole.line) ? [...tasks, whole] : tasks;
  return all.sort((a, b) => a.line - b.line).map((t) => ({ line: t.line, first: unnoted(t.first) }));
}

export function carryOver(body) {
  const lines = String(body ?? '')
    .split('\n')
    .map((l) => l.replace(/\r$/, ''));
  if (!isRetrospective(lines[0])) return null;
  const at = lines.findIndex((l) => /^###\s+Carry over\b/i.test(l));
  if (at < 0) return { items: [], missing: true };
  const items = [];
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,3}\s/.test(line)) break;
    const top = line.match(/^[-*+]\s+(.*)$/);
    if (top) items.push([top[1].trim()]);
    else if (items.length && line.trim()) items.at(-1).push(line.trim().replace(/^[-*+]\s+/, ''));
  }
  return {
    items: items.filter((parts) => !/^none\.?$/i.test(parts.join(' ').trim())).map((parts) => ({ first: parts[0], text: parts.join('; ') })),
    missing: false,
  };
}

/** Keys are stable: `B<issue>`, `K<issue>-<hash>`, `R<train>-<hash>`, `-2` on for a second line saying the same. */
export function itemsOf({ blockers = [], known = [], retros = [] }) {
  const warnings = [];
  const sections = [
    {
      id: 'B',
      kind: 'blocker',
      heading: '`blocks-trains`: decide these first',
      items: [...blockers]
        .sort((a, b) => a.number - b.number)
        .map((b) => ({ key: `B${b.number}`, kind: 'blocker', number: b.number, link: `#${b.number}`, url: b.url, created: b.createdAt, summary: oneLine(b.title), text: b.title, labels: b.labels ?? [] })),
    },
  ];
  for (const k of [...known].sort((a, b) => a.number - b.number)) {
    const seen = new Map();
    const items = [];
    const sources = [{ id: null, url: k.url, created: k.createdAt, body: k.body }, ...(k.comments ?? [])];
    for (const s of sources) {
      const open = new Map(sourceItems(s.body).map((t) => [t.line, t]));
      for (const l of itemLines(s.body)) {
        const base = `K${k.number}-${hash(l.first)}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        const task = open.get(l.line);
        if (!task) continue;
        items.push({
          key: n > 1 ? `${base}-${n}` : base,
          kind: 'known',
          number: k.number,
          source: { issue: k.number, comment: s.id ?? null, line: task.line },
          first: task.first,
          whole: Boolean(task.whole),
          // A reference link, defined once per part: its URL is long, and the owner edits this list by hand.
          ...(s.id ? { link: `[#${k.number} (comment)][c${s.id}]`, ref: [`c${s.id}`, s.url] } : { link: `#${k.number}` }),
          url: s.url,
          created: s.created,
          summary: oneLine(knownText(task.text)),
          text: task.text,
        });
      }
    }
    if (!items.length) warnings.push(`#${k.number} has no open item left: close it`);
    else sections.push({ id: `K${k.number}`, kind: 'known', heading: `#${k.number}: ${oneLine(k.title, 120)}`, items });
  }
  for (const r of [...retros].sort((a, b) => byVersion(a.train, b.train))) {
    const seen = new Set();
    const items = [];
    for (const c of r.comments) {
      const carried = carryOver(c.body);
      if (!carried) continue;
      if (carried.missing) warnings.push(`${label(r.train)}'s retrospective (${c.url}) has no \`### Carry over\` section (#662's contract)`);
      for (const item of carried.items) {
        const key = `R${r.train.number}-${hash(item.first)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ key, kind: 'retro', number: r.train.number, link: `[retrospective][c${c.id}]`, ref: [`c${c.id}`, c.url], url: c.url, created: c.created, summary: oneLine(item.text), text: item.text });
      }
    }
    if (items.length) sections.push({ id: `R${r.train.number}`, kind: 'retro', heading: `Carry over, ${label(r.train)}`, items });
  }
  return { sections, warnings };
}

export { ambulanceWant, lastAmbulance, retroTrains } from './holds.mjs';

const ITEM = /^- `([BKR]\d+(?:-[0-9a-f]{6}(?:-\d+)?)?)` · (.*)$/;
const PENDING = /^(car|backlog) #(\d+), not (linked|on the board) yet$/;
const BOX = /^\s+- \[([ xX])\] (fix|drop|backlog|keep red)\b:?[ \t]*(.*)$/i;
const APPLIED = / · \*\*applied:\*\* ([^`]*)$/;

export function parseList(bodies) {
  const out = new Map();
  let current = null;
  for (const line of [bodies]
    .flat()
    .join('\n')
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))) {
    const m = line.match(ITEM);
    if (m) {
      // A key written twice (a stale part) is read once: its first entry.
      current = out.has(m[1]) ? { boxes: [] } : { key: m[1], line, applied: line.match(APPLIED)?.[1].trim() ?? null, boxes: [] };
      if (current.key) out.set(m[1], current);
      continue;
    }
    const b = current && line.match(BOX);
    if (b) current.boxes.push({ box: b[2].toLowerCase(), ticked: b[1] !== ' ', text: b[3].trim() });
    else if (!/^\s/.test(line)) current = null;
  }
  return out;
}

function decisionOf(entry, { blocker = false } = {}) {
  const ticked = (entry?.boxes ?? []).filter((b) => b.ticked && (blocker || b.box !== 'keep red'));
  if (!ticked.length) return { kind: 'undecided' };
  if (ticked.length > 1) return { kind: 'conflict', why: `${ticked.map((b) => b.box).join(' and ')} are all ticked` };
  const [b] = ticked;
  if ((b.box === 'drop' || b.box === 'keep red') && !b.text) return { kind: 'invalid', why: `"${b.box}" needs a reason after "${b.box}:"` };
  return { kind: b.box, text: b.text };
}

/** Never a section's for a `blocks-trains` issue, which is decided one by one. */
export function decide(item, entries) {
  const blocker = item.kind === 'blocker';
  const own = decisionOf(entries.get(item.key), { blocker });
  if (own.kind !== 'undecided' || blocker) return { ...own, from: 'item' };
  const section = decisionOf(entries.get(item.key.split('-')[0]));
  return section.kind === 'undecided' ? own : { ...section, from: 'section' };
}

const ageOf = (created, now) => `${Math.max(0, Math.floor((new Date(now) - new Date(created)) / DAY))} d`;
const boxLines = (names, entry) =>
  names.map((box) => {
    const was = entry?.boxes.find((b) => b.box === box);
    return `  - [${was?.ticked ? 'x' : ' '}] ${box}${box === 'backlog' && !was?.text ? '' : ':'}${was?.text ? ` ${was.text}` : ''}`;
  });
const FOOTER = 'Kept by `' + RT + 'train/ambulance.mjs` (#687): `collect --post` edits it in place and keeps every tick, reason and group; `apply` does what the ticks say and marks each item applied. `docs/designs/ambulance-train.md` has the rules.';

function itemBlock(item, entry, now) {
  const applied = entry?.applied ? ` · **applied:** ${entry.applied}` : '';
  return [`- \`${item.key}\` · ${item.link} · ${ageOf(item.created, now)} · ${item.summary}${applied}`, ...boxLines(item.kind === 'blocker' ? BLOCKER_BOXES : BOXES, entry)].join('\n');
}

/** Every tick, reason, group and applied mark is kept. */
export function renderList({ train, sections, entries = new Map(), refs = new Map(), last = null, warnings = [], density, now = new Date() }) {
  const items = sections.flatMap((s) => s.items);
  const keys = new Set([...items.map((i) => i.key), ...sections.map((s) => s.id)]);
  const kept = [...entries.values()].filter((e) => !keys.has(e.key) && e.applied);
  const gone = [...entries.values()].filter((e) => !keys.has(e.key) && !e.applied && e.boxes.some((b) => b.ticked) && !isSectionKey(e.key));
  const blockers = sections[0].items.length;
  const known = sections.filter((s) => s.kind === 'known');
  const retros = sections.filter((s) => s.kind === 'retro');
  const oldest = items.length ? Math.max(...items.map((i) => Number(ageOf(i.created, now).split(' ')[0]))) : 0;
  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  const head = [
    `### 🚑💉 The owner's decision list: train #${Number(train)}`,
    '',
    `**${count(items.length, 'item')}**${items.length ? `, the oldest ${count(oldest, 'day')} old` : ''}: ${count(blockers, '`blocks-trains` issue')}, ${count(known.reduce((s, x) => s + x.items.length, 0), 'open item')} in ${count(known.length, 'known-issues issue')}, ${count(retros.reduce((s, x) => s + x.items.length, 0), 'item')} carried over by ${count(retros.length, 'retrospective')}.`, ...densityLines(density),
    last
      ? `Since the last Ambulance, ${label(last)}: the retrospectives from it on, those it collected left out; the known-issues issues' open lines, whatever their age (a line it decided is ticked off).`
      : 'Since the last Ambulance: none has run yet, so everything open is here.',
    '',
    '**How to decide.** Tick one box under an item:',
    '- **fix**: it becomes a car of this train. Words after `fix:` name a group: the items of one group share one car.',
    '- **drop**: the item is closed, with the reason written after `drop:`.',
    '- **backlog**: back to the backlog, as a P3 issue of its own, in no train. Words after `backlog:` name a group: the items of one group share one backlog issue.',
    '- **keep red** (a `blocks-trains` issue only): it stays open and keeps the line red; write why after `keep red:`.',
    '',
    `The boxes under a section's heading decide every item of it with no box of its own ticked. An item left unticked waits. Every \`blocks-trains\` item must be decided, one by one, before \`apply\` does anything: \`node ${RT}train/ambulance.mjs apply --train ${Number(train)} --dry-run\` shows what it would do.`,
    ...(warnings.length ? ['', ...warnings.map((w) => `> ${oneLine(w, 300)}`)] : []),
    ...(gone.length ? ['', `> ${count(gone.length, 'decided item has', 'decided items have')} left the list since it was last collected: closed at the source, or reworded (${gone.map((e) => `\`${e.key}\``).join(', ')}).`] : []),
  ].join('\n');

  // Chunks never split an item.
  /** @typedef {{ text: string, heading?: boolean, refs?: [string, string][], section?: string }} Chunk */
  /** @type {Chunk[]} */
  const chunks = [];
  for (const s of sections) {
    const heading = [`#### ${s.heading}`];
    if (s.kind !== 'blocker' && (s.items.length > 1 || entries.get(s.id)?.boxes.some((b) => b.ticked))) heading.push('', `- \`${s.id}\` · every item below with no box of its own ticked (a \`fix:\` with no group, or a \`backlog\`: one issue for them all):`, ...boxLines(BOXES, entries.get(s.id)));
    chunks.push({ text: heading.join('\n'), heading: true });
    if (!s.items.length) chunks.push({ text: 'None open.' });
    for (const item of s.items) chunks.push({ text: itemBlock(item, entries.get(item.key), now), refs: item.ref ? [item.ref] : [], section: s.heading });
  }
  if (kept.length) {
    chunks.push({ text: '#### Applied earlier, and closed at their source since', heading: true });
    for (const e of kept) {
      const used = [...e.line.matchAll(/\]\[(c\d+)\]/g)].map((m) => m[1]).filter((id) => refs.has(id));
      const line = `${e.line.replace(APPLIED, '')} · **applied:** ${e.applied}`;
      chunks.push({ text: [line, ...boxLines(e.key.startsWith('B') ? BLOCKER_BOXES : BOXES, e)].join('\n'), refs: used.map((id) => [id, refs.get(id)]) });
    }
  }

  const foot = `\n\n<sub>${FOOTER} Collected ${utcMinute(now)}.</sub>`;
  /** @type {(Chunk | string)[][]} */
  const parts = [[head]];
  let size = head.length + foot.length;
  let defined = new Set();
  const cost = (c) => c.text.length + 2 + (c.refs ?? []).filter(([id]) => !defined.has(id)).reduce((n, [id, url]) => n + id.length + url.length + 5, 0);
  const add = (c) => {
    size += cost(c);
    for (const [id] of c.refs ?? []) defined.add(id);
    parts.at(-1).push(c);
  };
  for (const c of chunks) {
    if (size + cost(c) > MAX_PART && parts.at(-1).length > 1) {
      // A heading never ends a part: it moves on with its first item.
      const carried = /** @type {Chunk} */ (parts.at(-1).at(-1))?.heading ? parts.at(-1).pop() : c.section ? { text: `#### ${c.section} (continued)`, heading: true } : null;
      parts.push([]);
      size = foot.length + 120;
      defined = new Set();
      if (carried) add(carried);
    }
    add(c);
  }
  return parts.map((chunk, i) => {
    const text = chunk.reduce((out, c, k) => {
      const prev = chunk[k - 1];
      const loose = k > 0 && (typeof prev === 'string' || prev.heading || /** @type {Chunk} */ (c).heading);
      return `${out}${k ? (loose ? '\n\n' : '\n') : ''}${typeof c === 'string' ? c : c.text}`;
    }, '');
    const title = i ? `### 🚑💉 The owner's decision list: train #${Number(train)}, part ${i + 1} of ${parts.length}\n\n` : '';
    // A definition in another comment does not count.
    const defs = new Map(chunk.flatMap((c) => /** @type {Chunk} */ (c).refs ?? []));
    const links = defs.size ? `\n\n${[...defs].map(([id, url]) => `[${id}]: ${url}`).join('\n')}` : '';
    return `${partMark(i + 1)}\n${title}${text}${links}${foot}`;
  });
}

export const parseRefs = (bodies) => new Map([...[bodies].flat().join('\n').matchAll(/^\[(c\d+)\]: (\S+)\r?$/gm)].map((m) => [m[1], m[2]]));

const isSectionKey = (key) => /^[KR]\d+$/.test(key);

const sameList = (a, b) => String(a ?? '').replace(/\r\n/g, '\n').split('\n\n<sub>')[0] === String(b ?? '').replace(/\r\n/g, '\n').split('\n\n<sub>')[0];

const json = (gh, args, input) => JSON.parse(gh(args, input) || 'null');

function readBlockers({ gh = ghText } = {}) {
  return json(gh, ['issue', 'list', '--repo', config().repo, '--state', 'open', '--label', BLOCKS, '--limit', '100', '--json', 'number,title,url,createdAt,labels']).map((i) => ({ ...i, labels: (i.labels ?? []).map((l) => l.name) }));
}

function readComments(issue, { gh = ghText } = {}) {
  return gh(['api', '--paginate', `repos/${config().repo}/issues/${Number(issue)}/comments?per_page=100`, '--jq', '.[] | {id, url: .html_url, created: .created_at, body, login: .user.login}'])
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

export const readOpen = ({ gh = ghText } = {}) => json(gh, ['issue', 'list', '--repo', config().repo, '--state', 'open', '--limit', '1000', '--json', 'number,title,url,createdAt,body,labels']);

export function readKnown({ gh = ghText } = {}) {
  const open = readOpen({ gh });
  return open
    .filter((i) => isKnownIssues(i.title))
    .map((i) => ({ ...i, body: json(gh, ['api', `repos/${config().repo}/issues/${i.number}`, '--jq', '{body}']).body ?? '', comments: readComments(i.number, { gh }) }));
}

const me = (gh) => gh(['api', 'user', '--jq', '.login']).trim();

function readList(train, { gh = ghText, login = me(gh) } = {}) {
  const part = (body) => Number(String(body).match(/^<!-- ambulance-decisions(?::(\d+))? -->/)?.[1] ?? 1);
  return readComments(train, { gh })
    .filter((c) => c.login === login && isPart(c.body))
    .sort((a, b) => part(a.body) - part(b.body));
}

function gather(train, { gh = ghText } = {}) {
  const target = trainOf(readTrain(train, { gh }));
  if (!COLLECTED_KINDS.includes(target.kind)) throw new Error(`#${train} is no Ambulance: its **Kind:** line says ${target.kindWord ?? 'nothing'} (a decision list is for \`ambulance\` or \`cart\`)`);
  const { trains } = readAll({ gh, want: ambulanceWant(train) });
  const last = lastAmbulance(trains, train);
  const seen = new Set();
  if (last) for (const c of readList(last.number, { gh })) for (const m of String(c.body).matchAll(/#issuecomment-(\d+)/g)) seen.add(Number(m[1]));
  const retros = retroTrains(trains, train, last).map((t) => ({ train: t, comments: readComments(t.number, { gh }).filter((c) => isRetrospective(c.body) && !seen.has(Number(c.id))) }));
  return { target, last, blockers: readBlockers({ gh }), known: readKnown({ gh }), retros };
}

export function collect(train, { post = false, gh = ghText, now = new Date(), ...given } = {}) {
  const g = gather(train, { gh });
  const { sections, warnings } = itemsOf(g);
  const login = me(gh);
  const existing = readList(train, { gh, login });
  const bodies = renderList({ train, sections, entries: parseList(existing.map((c) => c.body)), refs: parseRefs(existing.map((c) => c.body)), last: g.last, warnings, density: densityOf(sections, given), now });
  const result = { train: Number(train), sections, warnings, bodies, last: g.last?.number ?? null, written: [] };
  if (!post) return result;
  bodies.forEach((body, i) => {
    const was = existing[i];
    if (was && sameList(was.body, body)) return result.written.push(`part ${i + 1} unchanged`);
    if (was) json(gh, ['api', '-X', 'PATCH', `repos/${config().repo}/issues/comments/${was.id}`, '--input', '-'], JSON.stringify({ body }));
    else json(gh, ['api', '-X', 'POST', `repos/${config().repo}/issues/${Number(train)}/comments`, '--input', '-'], JSON.stringify({ body }));
    result.written.push(`part ${i + 1} ${was ? 'edited' : 'posted'}`);
  });
  for (const extra of existing.slice(bodies.length)) {
    gh(['api', '-X', 'DELETE', `repos/${config().repo}/issues/comments/${extra.id}`]);
    result.written.push('a part no longer needed deleted');
  }
  return result;
}

/** A fix group is one car. */
export function planApply({ train, sections, entries }) {
  const steps = [];
  const left = [];
  const refusals = [];
  const groups = new Map();
  const resume = (entry, item) => {
    const pending = entry.applied?.match(PENDING);
    if (!pending) return;
    const id = `resume:${pending[2]}`;
    if (!groups.has(id)) {
      groups.set(id, { action: 'resume', what: pending[1], number: Number(pending[2]), link: pending[3] === 'linked', items: [] });
      steps.push(groups.get(id));
    }
    groups.get(id).items.push(item);
  };
  const open = new Set(sections.flatMap((s) => s.items.map((i) => i.key)));
  for (const entry of entries.values()) if (!open.has(entry.key)) resume(entry, { key: entry.key, kind: 'gone' });
  for (const section of sections) {
    for (const item of section.items) {
      const entry = entries.get(item.key);
      if (item.kind === 'blocker' && !entry) {
        refusals.push(`#${item.number} is a \`blocks-trains\` issue that is not on the list yet: collect again, and decide it`);
        continue;
      }
      const d = decide(item, entries);
      // An issue made but not yet linked or on the board resumes where it stopped, never made twice.
      if (entry?.applied) {
        resume(entry, item);
        if (item.kind === 'known') steps.push({ action: 'tick', item, note: noteOf(entry.applied === 'dropped' && d.kind === 'drop' ? `dropped: ${oneLine(d.text, 120)}` : entry.applied.replace(PENDING, '$1 #$2'), train) });
        continue;
      }
      if (LEFT.has(d.kind)) {
        left.push({ item, why: d.kind === 'undecided' ? 'undecided' : d.why });
        if (item.kind === 'blocker') refusals.push(`#${item.number} (\`blocks-trains\`) is ${d.kind === 'undecided' ? 'undecided' : `not decided: ${d.why}`}`);
        continue;
      }
      if ((d.kind === 'fix' || d.kind === 'backlog') && item.kind !== 'blocker') {
        const name = d.text.trim();
        const whose = section.kind === 'retro' ? `the carry-over of #${item.number}'s retrospective` : `the open items of #${item.number}`;
        const [id, title] = name ? [`group:${name.toLowerCase()}`, name] : d.from === 'section' ? [`section:${section.id}`, whose] : [`item:${item.key}`, ''];
        const action = d.kind === 'fix' ? 'car' : 'backlog';
        if (!groups.has(`${action}:${id}`)) {
          groups.set(`${action}:${id}`, { action, name: title, items: [] });
          steps.push(groups.get(`${action}:${id}`));
        }
        groups.get(`${action}:${id}`).items.push(item);
        continue;
      }
      steps.push({ action: item.kind === 'blocker' ? `blocker-${d.kind.replace(' ', '-')}` : d.kind, item, text: d.text });
    }
  }
  return { steps, left, refusals };
}

const plainTitle = (text, max = 90) => {
  const t = oneLine(String(text ?? '').replace(/`+/g, ''), max).replace(/&lt;/g, '<');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const quoteOf = (text) => oneLine(text, 400);
const directLink = (item) => (item.ref ? item.link.replace(/\]\[c\d+\]$/, `](${item.url})`) : item.link);

function carBody(train, step) {
  return [
    `**A car of the Ambulance train #${Number(train)}**, from ${LIST_NAME} (\`${RT}train/ambulance.mjs apply\`, #687)${step.name ? `: the owner's group "${oneLine(step.name, 80)}"` : ''}. It fixes:`,
    '',
    ...step.items.map((i) => `- \`${i.key}\` · ${directLink(i)}: ${quoteOf(knownText(i.text))}`),
    '',
    '**Done when** each item above is fixed, or shown to need nothing. Its known-issues line already points here.',
    '',
    'Not applicable for §8 unless the fix changes what a reader sees: then answer the three boxes of the product\'s text policy issue template here.',
  ].join('\n');
}

function backlogBody(train, step) {
  return [
    `**Back to the backlog**, from ${LIST_NAME} on the Ambulance train #${Number(train)} (\`${RT}train/ambulance.mjs apply\`, #687): a P3, in no train.`,
    '',
    ...step.items.map((i) => `- \`${i.key}\` · ${directLink(i)}: ${quoteOf(knownText(i.text))}`),
  ].join('\n');
}

const titleOf = (step, max) => plainTitle(step.name || knownText(step.items[0].text), max);

/** An item edited or ticked off since it was collected is not touched. */
export function tickLines(text, ticks) {
  const lines = String(text ?? '').split('\n');
  const open = sourceItems(text);
  const used = new Set();
  const done = [];
  for (const t of ticks) {
    const same = (task) => !used.has(task.line) && hash(task.first) === hash(t.first);
    const at = open.find((task) => task.line === t.line && same(task)) ?? open.find(same);
    if (!at) continue;
    used.add(at.line);
    const cr = lines[at.line].endsWith('\r') ? '\r' : '';
    const line = lines[at.line].replace(/\r$/, '');
    lines[at.line] = `${at.whole ? line : line.replace(/\[ \]/, '[x]')} ${t.note}${cr}`;
    done.push(t.key);
  }
  return { text: lines.join('\n'), done };
}

const issueNumber = (url) => Number(String(url).match(/\/issues\/(\d+)/)?.[1]);

/** A new issue is added to the board by hand, its Status set. */
function onBoard(number, { gh }) {
  const { projectId, fields } = boardFields({ gh });
  const status = fieldOf(fields, 'Status');
  const todo = status?.options?.find((o) => o.name === 'Todo')?.id;
  const { id: itemId } = itemState(number, { gh });
  if (status && todo) gh(['api', 'graphql', '-f', `query=mutation { updateProjectV2ItemFieldValue(input: { projectId: ${JSON.stringify(projectId)}, itemId: ${JSON.stringify(itemId)}, fieldId: ${JSON.stringify(status.id)}, value: { singleSelectOptionId: ${JSON.stringify(todo)} } }) { clientMutationId } }`]);
}

function linkCar(train, number, { gh }) {
  const id = gh(['api', `repos/${config().repo}/issues/${Number(number)}`, '--jq', '.id']).trim();
  gh(['api', '-X', 'POST', `repos/${config().repo}/issues/${Number(train)}/sub_issues`, '-F', `sub_issue_id=${id}`, '-F', 'replace_parent=true']);
}

/** A re-run finds what a failed list write left, rather than making a second; another repository's heads carry full references. */
export function madeBefore(train, { gh = ghText, repo = config().repo } = {}) {
  const T = Number(train);
  const own = repo === config().repo;
  const heads = [`**A car of the Ambulance train #${T}**`, ...[LIST_NAME, OLD_LIST_NAME_496].map((list) => `**Back to the backlog**, from ${list} on the Ambulance train #${T} `)].map((h) => (own ? h : qualify(h, config().repo).text));
  const search = own ? `"Ambulance train ${T}" in:body` : '"decision list on the Ambulance train" in:body';
  return json(gh, ['issue', 'list', '--repo', repo, '--state', 'all', '--author', '@me', '--search', search, '--limit', '200', '--json', 'number,body'])
    .filter((i) => heads.some((h) => String(i.body ?? '').startsWith(h)))
    .map((i) => ({ number: Number(i.number), car: String(i.body).startsWith(heads[0]), body: String(i.body), ...(own ? {} : { repo }) }));
}

const madeFor = (step, made) => made.find((m) => m.car === (step.action === 'car') && (m.repo ?? null) === (step.place?.repo ?? null) && step.items.some((i) => m.body.includes(`- \`${i.key}\` · `)))?.number ?? null;

/** A train's record stays with the product; a system car is relabelled at its forming by `touches.mjs --sides`. */
function createIssue({ title, body, milestone, gh, place = { repo: null, label: SIDE_LABELS.product } }) {
  const away = place.repo != null;
  const url = gh(['issue', 'create', '--repo', place.repo ?? config().repo, '--title', title, '--label', 'P3', '--label', place.label, ...(milestone && !away ? ['--milestone', milestone] : []), '--body-file', '-'], away ? qualify(body, config().repo).text : body).trim();
  const number = issueNumber(url);
  if (!number) throw new Error(`could not read the new issue's number from "${url}"`);
  return number;
}

export function describe(step, train) {
  const i = step.item;
  switch (step.action) {
    case 'car':
      return `fix: a car "${titleOf(step)}" for ${step.items.map((x) => x.key).join(', ')}: a sub-issue of #${train}, P3, Todo`;
    case 'drop':
      return `drop: ${i.key}${i.kind === 'known' ? ` (ticked off in #${i.number})` : ''}: "${oneLine(step.text, 120)}"`;
    case 'backlog':
      return `backlog: a P3 issue "${titleOf(step, 100)}" for ${step.items.map((x) => x.key).join(', ')}, in no train${step.place ? `, ${step.place.label}${step.place.repo ? ` in ${step.place.repo}` : ''}` : ''}`;
    case 'blocker-fix':
      return `fix: #${i.number} (\`blocks-trains\`) becomes a car of #${train}`;
    case 'blocker-drop':
      return `drop: #${i.number} (\`blocks-trains\`) closed as not planned: "${oneLine(step.text, 120)}"`;
    case 'blocker-backlog':
      return `backlog: #${i.number} loses \`blocks-trains\` and becomes a P3`;
    case 'blocker-keep-red':
      return `keep red: #${i.number} stays, with the owner's reason on it: "${oneLine(step.text, 120)}"`;
    case 'tick':
      return `tick: ${i.key} off in #${i.number} (${step.note})`;
    case 'resume':
      return `resume: ${step.what} #${step.number} for ${step.items.map((x) => x.key).join(', ')}: ${step.link ? `a sub-issue of #${train}, then ` : ''}on the board in Todo`;
    default:
      return `${step.action}: ${i?.key ?? ''}`;
  }
}

const openLines = (k) => itemsOf({ known: [k] }).sections.flatMap((s) => (s.kind === 'known' ? s.items : []));
const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

export function drained(known, steps) {
  const going = new Set(steps.flatMap((s) => s.items ?? [s.item]).filter((i) => i?.kind === 'known').map((i) => i.key));
  return known
    .filter((k) => {
      const open = openLines(k);
      return open.length > 0 && open.every((i) => going.has(i.key));
    })
    .map((k) => k.number);
}

/** Each item is marked applied as soon as it is done, so a run cut short never repeats it. */
export function apply(train, { dryRun = false, gh = ghText, now = new Date(), pace = PACE_MS, sleep = sleepSync, files = null, systemRepo = undefined } = {}) {
  const T = Number(train);
  const g = gather(T, { gh });
  const { sections, warnings } = itemsOf(g);
  const login = me(gh);
  const list = readList(T, { gh, login });
  if (!list.length) throw new Error(`#${T} has no decision list: run \`collect --train ${T} --post\` first`);
  const entries = parseList(list.map((c) => c.body));
  const refs = parseRefs(list.map((c) => c.body));
  const plan = planApply({ train: T, sections, entries });
  const backlogs = plan.steps.filter((s) => s.action === 'backlog');
  if (backlogs.length) {
    const where = { files: files ?? treeFiles(REPO_ROOT), systemRepo: systemRepo === undefined ? systemRepoSetting() : systemRepo };
    for (const s of backlogs) s.place = itemPlace(s.items.map((i) => i.text), where);
  }
  const report = { train: T, dryRun, refused: plan.refusals, left: plan.left.map((l) => `${l.item.key}: ${l.why}`), done: [], closed: [], failed: [] };
  if (plan.refusals.length) return report;
  if (dryRun) {
    report.done = plan.steps.map((s) => describe(s, T));
    report.closed = drained(g.known, plan.steps);
    return report;
  }
  const milestone = json(gh, ['issue', 'view', String(T), '--repo', config().repo, '--json', 'milestone'])?.milestone?.title ?? null;
  // Written again whenever an item is marked: what was done is on it before the next step.
  const write = () => {
    const bodies = renderList({ train: T, sections, entries, refs, last: g.last, warnings, density: densityOf(sections), now });
    bodies.forEach((body, i) => {
      const was = list[i];
      if (was && sameList(was.body, body)) return;
      const r = was ? json(gh, ['api', '-X', 'PATCH', `repos/${config().repo}/issues/comments/${was.id}`, '--input', '-'], JSON.stringify({ body })) : json(gh, ['api', '-X', 'POST', `repos/${config().repo}/issues/${T}/comments`, '--input', '-'], JSON.stringify({ body }));
      list[i] = { id: was?.id ?? r?.id, body };
    });
    // A part no longer needed goes: left, it would repeat its items' old entries.
    for (const extra of list.splice(bodies.length)) gh(['api', '-X', 'DELETE', `repos/${config().repo}/issues/comments/${extra.id}`]);
  };
  const ticks = [];
  // No backtick: APPLIED reads it back.
  const record = (items, applied) => {
    for (const item of items) {
      const e = entries.get(item.key) ?? { key: item.key, line: '', applied: null, boxes: [] };
      e.applied = applied;
      entries.set(item.key, e);
    }
  };
  const tickOff = (items, where) => {
    for (const item of items) if (item.kind === 'known') ticks.push({ item, note: noteOf(where, T) });
  };
  // Each stage recorded as it passes: the next run resumes there, never making the issue twice.
  const finish = ({ what, link, items }, number) => {
    if (link) {
      linkCar(T, number, { gh });
      record(items, `${what} #${number}, not on the board yet`);
      write();
    }
    if (boardOn()) onBoard(number, { gh });
    record(items, `${what} #${number}`);
  };
  let made = null;
  const readAway = new Set();
  for (const step of plan.steps) {
    const i = step.item;
    if (step.action === 'tick') {
      ticks.push({ item: i, note: step.note });
      continue;
    }
    try {
      if (step.action === 'car' || step.action === 'backlog') {
        const car = step.action === 'car';
        const away = step.place?.repo ?? null;
        made ??= madeBefore(T, { gh });
        if (away && !readAway.has(away) && readAway.add(away)) made.push(...madeBefore(T, { gh, repo: away }));
        const number = madeFor(step, made) ?? createIssue({ title: car ? `${titleOf(step)} (Ambulance #${T})` : step.name ? `Backlog from Ambulance #${T}: ${titleOf(step, 80)}` : titleOf(step, 100), body: car ? carBody(T, step) : backlogBody(T, step), milestone, gh, place: step.place });
        // Its source is ticked off only once the list says so: a line ticked with no mark strands the issue.
        record(step.items, away ? `backlog ${away}#${number}` : `${step.action} #${number}, not ${car ? 'linked' : 'on the board'} yet`);
        write();
        tickOff(step.items, `${step.action} ${away ?? ''}#${number}`);
        if (!away) finish({ what: step.action, link: car, items: step.items }, number);
      } else if (step.action === 'resume') {
        finish(step, step.number);
      } else if (step.action === 'drop') {
        record([i], 'dropped');
        write();
        tickOff([i], `dropped: ${oneLine(step.text, 120)}`);
      } else if (step.action === 'blocker-fix') {
        linkCar(T, i.number, { gh });
        record([i], `a car of #${T}`);
      } else if (step.action === 'blocker-drop') {
        gh(['issue', 'close', String(i.number), '--repo', config().repo, '--reason', 'not planned', '--comment', `Dropped by the owner in the decision list of the Ambulance train #${T}: ${oneLine(step.text, 400)}`]);
        record([i], 'closed as not planned');
      } else if (step.action === 'blocker-backlog') {
        const off = [BLOCKS, ...i.labels.filter((l) => l === 'P1' || l === 'P2')];
        gh(['issue', 'edit', String(i.number), '--repo', config().repo, '--remove-label', off.join(','), '--add-label', 'P3']);
        record([i], 'backlog (a P3 now)');
        write();
        gh(['issue', 'comment', String(i.number), '--repo', config().repo, '--body-file', '-'], `Back to the backlog as a P3, by ${LIST_NAME} on the Ambulance train #${T}: it no longer holds the line red.`);
      } else if (step.action === 'blocker-keep-red') {
        gh(['issue', 'comment', String(i.number), '--repo', config().repo, '--body-file', '-'], `Kept red by the owner in the decision list of the Ambulance train #${T}: ${oneLine(step.text, 400)}`);
        record([i], 'kept red');
      }
      write();
      report.done.push(describe(step, T));
    } catch (error) {
      report.failed.push(`${describe(step, T)}: ${firstLine(error)}`);
    }
    sleep(pace);
  }

  const bySource = new Map();
  for (const t of ticks) {
    const id = `${t.item.source.issue}:${t.item.source.comment ?? 'body'}`;
    if (!bySource.has(id)) bySource.set(id, { ...t.item.source, ticks: [] });
    bySource.get(id).ticks.push({ key: t.item.key, first: t.item.first, line: t.item.source.line, note: t.note });
  }
  for (const s of bySource.values()) {
    try {
      const path = s.comment ? `repos/${config().repo}/issues/comments/${s.comment}` : `repos/${config().repo}/issues/${s.issue}`;
      const { text, done } = tickLines(json(gh, ['api', path, '--jq', '{body}'])?.body ?? '', s.ticks);
      if (done.length) json(gh, ['api', '-X', 'PATCH', path, '--input', '-'], JSON.stringify({ body: text }));
      report.done.push(`ticked off in #${s.issue}${s.comment ? ' (a comment)' : ''}: ${done.join(', ') || 'none found'}`);
      sleep(pace);
    } catch (error) {
      report.failed.push(`ticking off in #${s.issue}: ${firstLine(error)}`);
    }
  }
  const touched = new Set([...bySource.values()].map((s) => s.issue));
  if (touched.size) {
    for (const k of readKnown({ gh }).filter((x) => touched.has(x.number) && !openLines(x).length)) {
      try {
        gh(['issue', 'close', String(k.number), '--repo', config().repo, '--reason', 'completed', '--comment', `Every open line was decided in the decision list of the Ambulance train #${T}; each line says where it went.`]);
        report.closed.push(k.number);
      } catch (error) {
        report.failed.push(`closing #${k.number}: ${firstLine(error)}`);
      }
    }
  }
  return report;
}

const USAGE = 'usage: ambulance.mjs collect --train <T> [--post] [--json]\n       ambulance.mjs apply --train <T> [--dry-run]\n';

if (isMain(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  let a;
  try {
    ({ values: a } = parseArgs({ args: rest, options: { train: { type: 'string' }, post: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false } } }));
  } catch (error) {
    process.stderr.write(`${String(error?.message ?? error)}\n${USAGE}`);
    process.exit(2);
  }
  if (!['collect', 'apply'].includes(command) || !/^\d+$/.test(a.train ?? '')) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  try {
    if (command === 'collect') {
      const r = collect(Number(a.train), { post: a.post });
      for (const w of r.warnings) process.stderr.write(`== ${w}\n`);
      if (a.json) console.log(JSON.stringify({ train: r.train, last: r.last, warnings: r.warnings, sections: r.sections.map((s) => ({ id: s.id, heading: s.heading, items: s.items.map(({ key, kind, url, created, summary }) => ({ key, kind, url, created, summary })) })) }));
      else if (!a.post) console.log(r.bodies.join('\n\n----- next part -----\n\n'));
      const n = r.sections.reduce((s, x) => s + x.items.length, 0);
      process.stderr.write(`== #${a.train}: ${n} items in ${r.bodies.length} part${r.bodies.length > 1 ? 's' : ''}${a.post ? ` (${r.written.join(', ')})` : ' (a dry run: --post writes it)'}\n`);
    } else {
      const r = apply(Number(a.train), { dryRun: a['dry-run'] });
      if (r.refused.length) {
        console.log(`== #${a.train}: nothing applied, the \`blocks-trains\` items come first:\n${r.refused.map((x) => `- ${x}`).join('\n')}`);
        process.exit(1);
      }
      console.log(`== #${a.train}${r.dryRun ? ' (a dry run: nothing written)' : ''}:\n${[...r.done.map((x) => `- ${x}`), ...r.closed.map((n) => `- #${n} ${r.dryRun ? 'would close' : 'closed'}: no open line left`)].join('\n') || '- nothing to do'}`);
      if (r.left.length) console.log(`== left for later (${r.left.length}):\n${r.left.map((x) => `- ${x}`).join('\n')}`);
      if (r.failed.length) {
        console.log(`== failed (${r.failed.length}):\n${r.failed.map((x) => `- ${x}`).join('\n')}`);
        process.exit(1);
      }
    }
  } catch (error) {
    process.stderr.write(`ambulance: ${String(error?.message ?? error).split('\n')[0]}\n`);
    process.exit(1);
  }
}
