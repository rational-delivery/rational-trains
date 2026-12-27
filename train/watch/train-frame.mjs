#!/usr/bin/env node
// node rational-trains/train/watch/train-frame.mjs --cols <n> --rows <n> [--page <n>] < tagged lines
// Read only: lays train-watch's frame out for the terminal's width and height (#730). Tags, one per line, tab-separated:
// HEAD <kind> <text> [<short>] (kind: title, label, why, clock, conductor, versions, state), LINE <text>, RULE,
// ROW <text>, CUT <text>, TABLE, CAR <state> <issue> <text>, CLOSED <issues>, PANEW <n>, TAIL <text>. A \x1f in a LINE
// or a ROW splits it into parts kept whole where they fit; a CUT and a CAR are one row each, ellipsized (#774).

import fs from 'node:fs';
import { isMain } from '../../lib/main.mjs';

const E = '\x1b';
const RST = `${E}[0m`;
const DIM = `${E}[2m`;
const GRN = `${E}[32m`;
const YEL = `${E}[33m`;
const ESC = /\x1b(?:\[[0-9;?]*[A-Za-z]|\][^\x07]*\x07)/y;

/** @param {string} s @returns {{ esc?: string, ch?: string }[]} */
function tokens(s) {
  const out = [];
  for (let i = 0; i < s.length; ) {
    ESC.lastIndex = i;
    const m = ESC.exec(s);
    if (m) {
      out.push({ esc: m[0] });
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(s.codePointAt(i));
    out.push({ ch });
    i += ch.length;
  }
  return out;
}

export const visible = (s) => tokens(String(s)).map((t) => t.ch ?? '').join('');
const cell = (ch) => (/[‍︎️\p{Mn}]/u.test(ch) ? 0 : /\p{Emoji_Presentation}/u.test(ch) ? 2 : 1);
export const width = (s) => [...visible(s)].reduce((n, ch) => n + cell(ch), 0);
const join = (toks) => toks.map((t) => t.esc ?? t.ch).join('');
const closed = (toks) => `${join(toks)}${toks.some((t) => t.esc) ? RST : ''}`;

/** The first `cols` cells, its colours closed. */
function clip(s, cols) {
  if (width(s) <= cols) return s;
  const out = [];
  let w = 0;
  for (const t of tokens(s)) {
    if (t.ch && w + cell(t.ch) > cols) break;
    if (t.ch) w += cell(t.ch);
    out.push(t);
  }
  return closed(out);
}

const ellipsis = (s, cols) => (width(s) <= cols ? s : `${clip(s, Math.max(0, cols - 1))}…`);

/** Padding inside a row is dropped before it wraps; the leading indent is kept. */
function collapse(toks) {
  let lead = true;
  let space = false;
  return toks.filter((t) => {
    if (!t.ch) return true;
    if (t.ch !== ' ') {
      lead = false;
      space = false;
      return true;
    }
    if (lead) return true;
    const keep = !space;
    space = true;
    return keep;
  });
}

/** Rows no wider than `cols`, broken at spaces, each continuation indented and opened in the colour it was cut in. */
function wrap(text, cols, indent = '   ') {
  if (width(text) <= cols) return [text];
  const rows = [];
  let active = '';
  let cur = [];
  const fresh = (rest, act) => [...[...indent].map((ch) => ({ ch, act: '' })), ...(act ? [{ esc: act, act: '' }] : []), ...rest];
  const wOf = (list) => list.reduce((n, t) => n + (t.ch ? cell(t.ch) : 0), 0);
  for (const t of collapse(tokens(text))) {
    if (t.esc) {
      active = /^\x1b\[0?m$/.test(t.esc) ? '' : active + t.esc;
      cur.push({ ...t, act: active });
      continue;
    }
    const tok = { ...t, act: active };
    if (wOf(cur) + cell(t.ch) <= cols || wOf(cur) <= indent.length) {
      cur.push(tok);
      continue;
    }
    const floor = rows.length ? indent.length : 0;
    let at = -1;
    for (let i = cur.length - 1; i > floor; i--) if (cur[i].ch === ' ' && cur.slice(0, i).some((x) => x.ch && x.ch !== ' ')) { at = i; break; }
    const row = at < 0 ? cur : cur.slice(0, at);
    const rest = at < 0 ? [] : cur.slice(at + 1);
    while (rest[0]?.ch === ' ') rest.shift();
    rows.push(closed(row));
    cur = fresh(rest, at < 0 ? tok.act : cur[at].act);
    if (t.ch !== ' ' || rest.length) cur.push(tok);
  }
  if (cur.some((t) => t.ch && t.ch !== ' ')) rows.push(closed(cur));
  return rows;
}

/** A row whose parts are split by \x1f keeps each part whole where it can: the parts are packed three spaces apart. */
function fit(text, cols, indent = '   ') {
  const parts = String(text).split('\x1f');
  if (parts.length < 2) return wrap(text, cols, indent);
  const rows = [];
  for (const part of parts) {
    const next = rows.length ? `${rows.at(-1)}   ${part}` : part;
    if (rows.length && width(next) <= cols) rows[rows.length - 1] = next;
    else rows.push(rows.length ? `${indent}${part.replace(/^ +/, '')}` : part);
  }
  return rows.flatMap((r) => wrap(r, cols, indent));
}

/** The live state is never cut; what leaves the first line goes to the rows under it. @param {Record<string, { text: string, short?: string }>} head */
function headRows(head, cols) {
  const on = { versions: true, why: true, clock: true, conductor: true };
  let short = false;
  let name = head.title?.text ?? '';
  const has = (k) => Boolean(head[k]?.text);
  const right = () => [on.versions && has('versions') && head.versions.text, has('state') && head.state.text].filter(Boolean).join('  ');
  const left = () => {
    const when = [on.clock && has('clock') && head.clock.text, on.conductor && has('conductor') && (short && head.conductor.short ? head.conductor.short : head.conductor.text)].filter(Boolean).join(` ${DIM}·${RST} `);
    return `${name}${has('label') ? ` ${head.label.text}` : ''}${on.why && has('why') ? ` ${head.why.text}` : ''}${when ? `  ${when}` : ''}`;
  };
  const fits = () => width(left()) + (right() ? 2 + width(right()) : 0) <= cols;
  const steps = [() => (on.versions = false), () => (short = true), () => (on.why = false), () => (on.conductor = false), () => (on.clock = false)];
  for (const step of steps) {
    if (fits()) break;
    step();
  }
  if (!fits()) name = ellipsis(name, Math.max(1, cols - (has('label') ? 1 + width(head.label.text) : 0) - (right() ? 2 + width(right()) : 0)));
  const l = left();
  const r = right();
  const line = r ? `${l}${' '.repeat(Math.max(2, cols - width(l) - width(r)))}${r}` : l;
  const moved = [!on.why && has('why') && head.why.text, [!on.clock && has('clock') && head.clock.text, !on.conductor && has('conductor') && head.conductor.text].filter(Boolean).join(` ${DIM}·${RST} `), !on.versions && has('versions') && head.versions.text].filter(Boolean);
  return [clip(line, cols), ...moved.flatMap((m) => wrap(` ${m}`, cols))];
}

const MERGED = /^(merged|live)/i;
const BUSY = /^(open|running)/i;
const list = (cars) => cars.map((c) => `#${c.issue}`);
const span = (cars) => (cars.length > 2 ? `#${cars[0].issue} … #${cars.at(-1).issue}` : list(cars).join(', '));

/** Every car is drawn, folded into a summary, or on a page. @param {{ state: string, issue: number, text: string }[]} cars @param {Set<number>} closedIssues */
function tableRows(cars, closedIssues, space, cols, page = 0) {
  const rowOf = (c) => ellipsis(c.text, cols);
  if (cars.length <= space) return cars.map(rowOf);
  const merged = cars.filter((c) => MERGED.test(c.state));
  const shut = cars.filter((c) => !MERGED.test(c.state) && (closedIssues.has(c.issue) || /^closed/i.test(c.state)));
  const open = cars.filter((c) => !merged.includes(c) && !shut.includes(c));
  const unfinished = [...open.filter((c) => BUSY.test(c.state)), ...open.filter((c) => !BUSY.test(c.state))];
  const fold = (folded) => (folded.length ? [` ${GRN}${folded.length} merged ✓${RST}${DIM} (${span(folded)})${RST}`] : []);
  const summary = shut.length ? wrap(` ${DIM}${shut.length} closed, not merged: ${list(shut).join(', ')}${RST}`, cols) : [];
  const budget = space - summary.length;
  const need = unfinished.length;
  if (!need || need + (merged.length ? 1 : 0) <= budget) {
    let k = merged.length;
    while (k > 0 && need + k + (k < merged.length ? 1 : 0) > budget) k--;
    const shown = merged.slice(merged.length - k);
    return [...unfinished.map(rowOf), ...shown.map(rowOf), ...fold(merged.slice(0, merged.length - k)), ...summary];
  }
  const room = Math.max(1, budget - (merged.length ? 1 : 0) - 1);
  const pages = Math.ceil(need / room);
  const at = ((page % pages) + pages) % pages;
  const cut = unfinished.slice(at * room, (at + 1) * room);
  const said = ` ${YEL}unfinished cars ${at * room + 1}–${at * room + cut.length} of ${need}${RST}${DIM} · page ${at + 1}/${pages} · n next, p previous${RST}`;
  return [clip(said, cols), ...cut.map(rowOf), ...fold(merged), ...summary];
}

const DASH = '─';

/** Only a row reaching the pane's right edge moves; the conductor's pane is never resized (#730). */
export function relay(line, cols, paneWidth = 200) {
  const toks = tokens(line);
  const chars = toks.map((t, i) => ({ ch: t.ch, at: i })).filter((c) => c.ch);
  const vis = chars.map((c) => c.ch).join('');
  const reach = width(vis.trimEnd());
  if (reach < paneWidth - 3) return [clip(line, cols)];
  // A match's offsets count UTF-16 units, `chars` code points: an emoji before them would shift every split.
  const cp = (units) => [...vis.slice(0, units)].length;
  const ti = (units) => chars[cp(units)]?.at ?? toks.length;
  const rule = vis.match(/^(\s*)(─{3,})(.*?)(─*)\s*$/u);
  if (rule) {
    const lead = rule[1].length;
    const firstEnd = lead + rule[2].length;
    const lastStart = firstEnd + rule[3].length;
    const before = toks.slice(0, ti(lead));
    const runEsc = toks.slice(ti(lead), ti(firstEnd)).filter((t) => t.esc);
    const label = toks.slice(ti(firstEnd), ti(lastStart));
    let tail = rule[4].length;
    const tailEsc = toks.slice(ti(lastStart)).filter((t) => t.esc);
    const fixed = width(join(before)) + width(join(label));
    if (cols - fixed - tail < 2) tail = Math.min(tail, 2);
    const first = cols - fixed - tail;
    if (first < 2) return [clip(line, cols)];
    return [closed([...before, ...runEsc, { ch: DASH.repeat(first) }, ...label, ...tailEsc, { ch: DASH.repeat(tail) }])];
  }
  const gaps = [...vis.matchAll(/(?<=\S) {8,}(?=\S)/g)];
  const gap = gaps.at(-1);
  if (!gap) return [clip(line, cols)];
  const leftToks = toks.slice(0, ti(gap.index));
  const rightToks = [...toks.slice(ti(gap.index), ti(gap.index + gap[0].length)).filter((t) => t.esc), ...toks.slice(ti(gap.index + gap[0].length))];
  while (rightToks.length && rightToks.at(-1).ch === ' ') rightToks.pop();
  const l = closed(leftToks);
  const r = join(rightToks);
  if (width(l) + 2 + width(r) <= cols) return [`${l}${' '.repeat(cols - width(l) - width(r))}${r}`];
  return [clip(l, cols), `${' '.repeat(Math.max(0, cols - width(r)))}${clip(r, cols)}`];
}

/** At most `rows` rows; the pane's tail is cut before the table, the header never. @param {string} input */
function frame(input, { cols = 80, rows = 40, page = 0 } = {}) {
  /** @type {Record<string, { text: string, short?: string }>} */
  const head = {};
  const parts = [];
  const cars = [];
  const closedIssues = new Set();
  const tail = [];
  let paneWidth = 200;
  for (const raw of String(input).split('\n')) {
    const [tag, ...f] = raw.split('\t');
    if (tag === 'HEAD') head[f[0]] = { text: f[1] ?? '', short: f[2] || undefined };
    else if (tag === 'LINE' || tag === 'ROW') parts.push({ rows: fit(f.join(' '), cols) });
    else if (tag === 'CUT') parts.push({ rows: [ellipsis(f.join(' '), cols)] });
    else if (tag === 'RULE') parts.push({ rows: [`${DIM}${DASH.repeat(cols)}${RST}`] });
    else if (tag === 'TABLE') parts.push({ table: true });
    else if (tag === 'CAR') cars.push({ state: f[0] ?? '', issue: Number(f[1]), text: f.slice(2).join(' ') });
    else if (tag === 'CLOSED') for (const n of String(f[0] ?? '').split(/\s+/).filter(Boolean)) closedIssues.add(Number(n));
    else if (tag === 'PANEW' && Number(f[0]) > 0) paneWidth = Number(f[0]);
    else if (tag === 'TAIL') tail.push(f.join('\t'));
  }
  const top = headRows(head, cols);
  const fixed = top.length + parts.reduce((n, p) => n + (p.rows?.length ?? 0), 0);
  const table = cars.length ? tableRows(cars, closedIssues, Math.max(1, rows - fixed), cols, page) : [];
  const left = Math.max(0, rows - fixed - table.length);
  const laid = tail.flatMap((l) => relay(l, cols, paneWidth));
  const out = [...top, ...parts.flatMap((p) => (p.table ? table : p.rows)), ...(left ? laid.slice(-left) : [])].slice(0, rows);
  return `${E}[H${out.map((l) => `${l}${E}[K`).join('\n')}\n${E}[J`;
}

if (isMain(import.meta.url)) {
  const arg = (name, otherwise) => {
    const at = process.argv.indexOf(name);
    const n = at > 0 ? Number(process.argv[at + 1]) : otherwise;
    return Number.isInteger(n) ? n : otherwise;
  };
  process.stdout.write(frame(fs.readFileSync(0, 'utf8'), { cols: Math.max(20, arg('--cols', 79)), rows: Math.max(5, arg('--rows', 23)), page: arg('--page', 0) }));
}
