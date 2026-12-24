#!/usr/bin/env node
// node ci/ops-layout.mjs [--out DIR] [--playwright DIR]   the Factory Center's layout in Chromium, on its fixture; exit 1 on a fault or a put-back bug it misses, 2 when it cannot run (#1261)
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { ACTIONS } from '../train/ops/core/messages.mjs';
import { allViews } from '../train/ops/core/model.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPS = path.join(ROOT, 'train', 'ops');
export const FIXTURE = path.join(ROOT, 'ci', 'test', 'fixtures', 'ops', 'raw.json');
/** GET /upgrade.json's answer after a run that left a deployment in each state (#2677). */
const UPGRADE = path.join(ROOT, 'ci', 'test', 'fixtures', 'ops', 'upgrade.json');
/** The upgrade screen is no tab of its row, and is measured as one (#2677); Telemetry stays last, where the checks after the sweep read it. */
export const TABS = Object.freeze(['dispatcher', 'triage', 'todo', 'inbox', 'upgrade', 'telemetry']);
export const WIDTHS = Object.freeze([1440, 1280, 1024]);
/** At this width and below the top is one small panel, pinned whole at every scroll, at most PINNED_MAX px tall (#1537). */
export const NARROW = 1280;
export const PINNED_MAX = 260;
/** A phone, where the pinned panel is measured. */
export const PHONE = 412;
/** The narrowest phone, where every tab is measured: nothing wider than the screen, the labels, the head's copy (#1541). */
export const SMALL = 390;
/** The fixture's days of cloud tests the check adds, so a day chart has more bars than its labels fit. */
export const DAYS = 21;
/** A tab's row the check opens before it measures, its view switched first (#1381). */
/** The train whose detail the check opens on Telemetry (DETAILS), its Findings table long enough to pass under the pinned top (#1690). */
export const FINDINGS_TRAIN = 9104;
export const DETAILS = Object.freeze({ upgrade: Object.freeze({ view: '#v-upgrade', row: 'details.unews > summary', open: 'details.unews[open]' }), telemetry: Object.freeze({ view: '#v-quality', row: `tr.qrow[data-q="${FINDINGS_TRAIN}"] td:nth-child(2)`, open: 'tr.qopen' }) });
const PX = 1;
/** The hub's list as the page reads it (#1424): the page under `/d/<project>/` draws its switcher from it. */
const PROJECTS = Object.freeze({ deployments: [
  { id: 'example', name: 'Example Product Works', url: '/d/example/', running: 1, running_why: null, red: 1, red_why: null },
  { id: 'other', name: 'Other', url: '/d/other/', running: null, running_why: 'no snapshot', red: null, red_why: 'health not read yet' },
  { id: 'old', name: 'Old', url: null, why: 'its copy is older than the hub' },
], legacy: null });
const HUB_PATH = 'd/example/';
/** Each bug put back, by its own CSS or, as `from` → `to`, in the page's text: the check that passes the page must fail each one. */
export const BUGS = Object.freeze({
  'a chart card grown to its one-line label': '.minis > .mini, .minis > .mini > *, .minis > .mini > .cbox > * { min-width: auto } .minis > .mini > .mlabel { white-space: nowrap }',
  'a sticky table head 192 px down inside a scrolling frame': '.tableWrap table.t > tbody > tr > th { top: var(--toph, 0px) }',
  "#1421's peek: the header gone on a scroll down": '@media (max-width:1280px){ .topbar { top: -90px !important } }',
  'a global scrollbar-width: thin': '* { scrollbar-width: thin !important }',
  "the Dispatcher's line without the journal": Object.freeze({ from: "['MCP read', 'mcp', 300, 1800], ['journal', 'journal', 900, 3600], ", to: "['MCP read', 'mcp', 300, 1800], " }),
  'a chart grid at its 420 px minimum on a phone': '.minis.wide2 { grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)) !important }',
  "the triage lanes in one row that scrolls": '.laneTabs { flex-wrap: nowrap !important; overflow-x: auto !important }',
  'the ellipsis on every label under a bar': '.cxs.thin span { display: block !important; overflow: hidden !important; text-overflow: ellipsis !important; transform: none !important } .cxs.thin span.xh { visibility: visible !important }',
  "a wide table's head without its copy": '#stickHead { display: none !important }',
  "the reviews table's long head on a narrow card": '.ctab .rv-sh { display: none !important } .ctab .rv-lg, .ctab .rvm { display: inline !important }',
  "the outer frame's head copied over a nested table's": Object.freeze({ from: '{ hit = w; row = r; }', to: '{ hit = w; row = r; break; }' }),
  'no head copy for a table that fits its frame': Object.freeze({ from: '      const r = headOf(w);\n', to: '      if (w.scrollWidth <= w.clientWidth + 1) continue;\n      const r = headOf(w);\n' }),
  "the upgrade screen's stages in one row that never wraps": '.ustages { flex-wrap: nowrap !important } .ustage { flex: 0 0 auto !important; white-space: nowrap !important }',
  'the event stream left closed after a 503': Object.freeze({ from: ' if (es.readyState === EventSource.CLOSED) setTimeout(listen, 3000);', to: '' }),
});
/** The journal read as the server pushes it (#1537): one under way, then none. */
const JOURNAL = Object.freeze({ busy: { busy: true, why: 'a page opened', done: 3, total: 12 }, done: { busy: false } });

const spread = (/** @type {number[]} */ xs) => Math.max(...xs) - Math.min(...xs);
const px = (/** @type {number} */ n) => `${Math.round(n)} px`;

/** @typedef {{ x: number, y: number, w: number, r: number }} Box */
/** @typedef {{ box: Box, w: number, inner: number, axis: number | null }} Card */
/** @typedef {{ charts: { at: string, box: Box, cards: Card[] }[], tables: { at: string, head: number | null, first: number | null }[] }} Measures */

/** @param {Card} card @param {{ at: string, box: Box }} grid */
const cardFaults = (card, grid) => [
  ...(card.inner > card.w + PX ? [`a chart card in ${grid.at} is ${px(card.inner - card.w)} wider inside than itself`] : []),
  ...(card.box.x < grid.box.x - PX || card.box.r > grid.box.r + PX ? [`a chart card in ${grid.at} reaches past its grid`] : []),
];

/** @param {Card[]} line one row of cards, by their top @param {string} at */
function rowFaults(line, at) {
  const axes = /** @type {number[]} */ (line.map((c) => c.axis).filter((a) => a != null));
  return [
    ...(spread(line.map((c) => c.box.w)) > PX ? [`the chart cards of one row in ${at} are ${line.map((c) => px(c.box.w)).join(', ')} wide`] : []),
    ...(axes.length > 1 && spread(axes) > PX ? [`the x axes of one row in ${at} are ${px(spread(axes))} apart`] : []),
  ];
}

/** What one tab's measures break, a line each. @param {Measures} m @param {string} where @returns {string[]} */
export function layoutFaults({ charts, tables }, where) {
  const found = charts.flatMap((grid) => {
    const tops = [...new Set(grid.cards.map((c) => Math.round(c.box.y)))];
    const rows = tops.map((y) => grid.cards.filter((c) => Math.round(c.box.y) === y));
    return [...grid.cards.flatMap((c) => cardFaults(c, grid)), ...rows.flatMap((line) => rowFaults(line, grid.at))];
  });
  const heads = tables.filter((t) => t.head != null && t.first != null && t.head > t.first + PX).map((t) => `a table's head in ${t.at} ends ${px(t.head - t.first)} below its first row's top`);
  return [...found, ...heads].map((f) => `${where}: ${f}`);
}

/** The header's boxes, each as wide after a refresh as before it. @param {{ at: string, w: number }[]} before @param {{ at: string, w: number }[]} after @param {string} where */
export const headerFaults = (before, after, where) =>
  before.flatMap((b, i) => (after[i]?.at === b.at && Math.abs(after[i].w - b.w) <= PX ? [] : [`${where}: the header's ${b.at} box is ${px(b.w)} wide before a refresh, ${after[i] ? px(after[i].w) : 'gone'} after`]));

/** Runs in the page. @returns {Measures} */
function measure() {
  const box = (/** @type {Element} */ el) => {
    const b = el.getBoundingClientRect();
    return { x: b.left, y: b.top, w: b.width, r: b.right };
  };
  const shown = (/** @type {Element} */ el) => el.getClientRects().length > 0;
  const at = (/** @type {Element} */ el) => `#${el.closest('[id]')?.id ?? '?'}`;
  const view = /** @type {Element} */ (document.querySelector('.view.on'));
  const charts = [...view.querySelectorAll('.minis')].filter(shown).map((grid) => ({
    at: at(grid),
    box: box(grid),
    cards: [...grid.children].filter((c) => c.classList.contains('mini') && shown(c)).map((c) => {
      const axis = c.querySelector('.cxs, .cfoot');
      return { box: box(c), w: c.clientWidth, inner: c.scrollWidth, axis: axis ? axis.getBoundingClientRect().top : null };
    }),
  }));
  const tables = [...view.querySelectorAll('table.t')].filter(shown).map((t) => {
    const head = t.querySelector('tr > th');
    const first = [...t.querySelectorAll('tr')].find((r) => r.querySelector(':scope > td'));
    return { at: at(t), head: head ? head.getBoundingClientRect().bottom : null, first: first ? first.getBoundingClientRect().top : null };
  });
  return { charts, tables };
}

/** @typedef {{ y: number, bottom: number, toph: number, tabs: number, head: number }} Pinned */

/** What the narrow top breaks, scrolled down and then a little up: the whole panel stays, whatever the scroll. @param {{ down: Pinned, up: Pinned }} m @param {string} where @returns {string[]} */
export function pinnedFaults({ down, up }, where) {
  if (down.y < 300) return [`${where}: the page scrolls ${px(down.y)} only, so its pinned top went unmeasured`];
  return [
    ...(down.bottom > PINNED_MAX + PX ? [`the pinned top is ${px(down.bottom)} tall scrolled down, over its ${px(PINNED_MAX)}`] : []),
    ...(down.head < -PX ? [`the header scrolls ${px(-down.head)} above the page`] : []),
    ...(down.tabs < -PX ? ['the tabs scroll away'] : []),
    ...(Math.abs(up.bottom - down.bottom) > PX ? [`a scroll up changes the pinned top from ${px(down.bottom)} to ${px(up.bottom)}`] : []),
    ...[down, up].flatMap((s, i) => (Math.abs(s.toph - s.bottom) > PX ? [`scrolled ${i ? 'up' : 'down'}, the table heads and anchors sit under ${px(s.toph)} while the pinned top is ${px(s.bottom)}`] : [])),
  ].map((f) => `${where}: ${f}`);
}

/** A row that scrolls sideways never shows a scrollbar. @param {{ at: string, w: string }[]} bars @param {string} where */
export const barFaults = (bars, where) => bars.filter((b) => b.w !== 'none').map((b) => `${where}: ${b.at} shows a scrollbar (scrollbar-width: ${b.w})`);

/** @typedef {{ page: number, screen: number, lanes: { sw: number, cw: number } | null, frames: { at: string, l: number, r: number, cl: number, cr: number }[] }} Wide */

/** Nothing wider than the screen (#1541). @param {Wide} m @param {string} where @returns {string[]} */
export const wideFaults = ({ page, screen, lanes, frames }, where) => [
  ...(page > screen + PX ? [`the page is ${px(page)} wide on a ${px(screen)} screen`] : []),
  ...(lanes && lanes.sw > lanes.cw + PX ? [`the triage lanes' row scrolls, ${px(lanes.sw)} in ${px(lanes.cw)}`] : []),
  ...frames.filter((f) => f.l < f.cl - PX || f.r > f.cr + PX).map((f) => `a scrolling table in ${f.at} reaches past its card`),
].map((f) => `${where}: ${f}`);

/** @typedef {{ at: string, card: { l: number, r: number }, labels: { l: number, r: number, shown: boolean, cut: boolean }[] }} XRow */

/** The labels under the bars: whole, apart, inside their card, the newest shown, and some hidden somewhere. @param {XRow[]} rows @param {string} where @returns {string[]} */
export function labelFaults(rows, where) {
  const found = rows.flatMap(({ at, card, labels }) => {
    const shown = labels.filter((x) => x.shown);
    return [
      ...(labels.at(-1)?.shown ? [] : [`the newest bar's label in ${at} is hidden`]),
      ...(shown.some((x) => x.cut) ? [`a label under a bar in ${at} is cut`] : []),
      ...(shown.some((x, i) => i > 0 && x.l < shown[i - 1].r + PX) ? [`two labels under the bars in ${at} touch`] : []),
      ...(shown.some((x) => x.l < card.l - PX || x.r > card.r + PX) ? [`a label under a bar in ${at} runs past its card`] : []),
    ];
  });
  const thinned = rows.some((r) => r.labels.some((x) => !x.shown));
  return [...(thinned ? [] : ['no chart has more bars than its labels fit, so the labels went unmeasured']), ...found].map((f) => `${where}: ${f}`);
}

/** @typedef {{ under: { on: boolean, same: boolean, top: number | null, toph: number, off: number }, atTop: boolean }} HeadCopy */
/** @typedef {'wide' | 'fits' | 'nested'} HeadCase */

/** Each table the head's copy is measured on (#1541, #1690): what a tab lacking one is missing, and what it is. */
const HEAD_CASES = Object.freeze({
  wide: Object.freeze({ none: 'no table scrolls sideways', what: 'a wide table' }),
  fits: Object.freeze({ none: 'no table fits its frame', what: 'a table that fits its frame' }),
  nested: Object.freeze({ none: "no table sits in another's frame", what: "a table in another's frame" }),
});

/** A table's head copied under the pinned top while it passes, its own head and cells over the table's, gone at the page's top. @param {HeadCopy | null} m @param {string} where @param {HeadCase} [kind] @returns {string[]} */
export function headFaults(m, where, kind = 'wide') {
  const { none, what } = HEAD_CASES[kind];
  if (!m) return [`${where}: ${none}, so the head's copy went unmeasured`];
  const { under, atTop } = m;
  return [
    ...(under.on ? [] : [`scrolled into ${what}, no copy of its head under the pinned top`]),
    ...(under.on && !under.same ? [`scrolled into ${what}, the copy shows another table's head`] : []),
    ...(under.on && under.top != null && Math.abs(under.top - under.toph) > PX ? [`the head's copy hangs at ${px(under.top)}, the pinned top ends at ${px(under.toph)}`] : []),
    ...(under.off > PX ? [`the head's copy's cells are ${px(under.off)} off the table's`] : []),
    ...(atTop ? ["at the page's top the head's copy still shows"] : []),
  ].map((f) => `${where}: ${f}`);
}

/** The train card's reviews table on a narrow card: inside it, its last head short. @param {{ last: string, r: number, cr: number } | null} m @param {string} where @returns {string[]} */
export const reviewsFaults = (m, where) =>
  (!m
    ? ['no train card shows its reviews table, so it went unmeasured']
    : [...(m.r > m.cr + PX ? [`the train card's reviews table runs ${px(m.r - m.cr)} past its card`] : []), ...(m.last === 'per real' ? [] : [`the reviews table's last head reads "${m.last}"`])]
  ).map((f) => `${where}: ${f}`);

/** @typedef {{ says: boolean, moving: boolean, faint: number }} JournalLine */

/** The Dispatcher while the journal is read, under reduced motion, and after (#1537). @param {{ busy: JournalLine, still: JournalLine, done: JournalLine }} m @param {string} where @returns {string[]} */
export function journalFaults({ busy, still, done }, where) {
  return [
    ...(busy.says ? [] : ['the line does not say "reading the journal" while it is read']),
    ...(busy.says && !busy.moving ? ['its dots stand still while the journal is read'] : []),
    ...(still.moving ? ['its dots move under prefers-reduced-motion'] : []),
    ...(busy.faint ? [] : ['no per-car journal column is drawn faint while it is read']),
    ...(done.says || done.faint ? [`after the read, ${done.says ? '"reading the journal"' : `${done.faint} faint cells`} still there`] : []),
  ].map((f) => `${where}: ${f}`);
}

/** Runs in the page: the top scrolled down, then a little up. */
async function pinned() {
  const top = /** @type {Element} */ (document.querySelector('#top'));
  const at = async (/** @type {number} */ y) => {
    scrollTo(0, y);
    await new Promise((r) => setTimeout(r, 400));
    const q = (/** @type {string} */ s) => /** @type {Element} */ (document.querySelector(s)).getBoundingClientRect().top;
    return { y: scrollY, bottom: top.getBoundingClientRect().bottom, toph: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--toph')), tabs: q('#tabs'), head: q('header') };
  };
  const down = await at(700);
  return { down, up: await at(down.y - 200) };
}

/** Runs in the page. */
const bars = () => ['#tabs', '.laneTabs'].map((at) => ({ at, w: getComputedStyle(/** @type {Element} */ (document.querySelector(at))).scrollbarWidth }));

/** Runs in the page. @returns {Wide} */
const wide = () => {
  const lanes = document.querySelector('.view.on .laneTabs');
  const frames = [...document.querySelectorAll('.view.on .tableWrap')].filter((w) => w.getClientRects().length > 0).map((w) => {
    const b = w.getBoundingClientRect(), c = /** @type {Element} */ (w.closest('.card')).getBoundingClientRect();
    return { at: `#${w.closest('[id]')?.id}`, l: b.left, r: b.right, cl: c.left, cr: c.right };
  });
  const row = lanes?.getClientRects().length ? { sw: lanes.scrollWidth, cw: lanes.clientWidth } : null;
  return { page: document.documentElement.scrollWidth, screen: document.documentElement.clientWidth, lanes: row, frames };
};

/** Runs in the page. @returns {XRow[]} */
const labels = () =>
  [...document.querySelectorAll('.view.on .cxs')].filter((row) => row.getClientRects().length > 0).map((row) => {
    const card = /** @type {Element} */ (row.closest('.mini')).getBoundingClientRect();
    const label = (/** @type {Element} */ s) => {
      const range = document.createRange();
      range.selectNodeContents(s);
      const t = range.getBoundingClientRect(), css = getComputedStyle(s);
      return { l: t.left, r: t.right, shown: css.visibility === 'visible', cut: css.overflowX !== 'visible' && s.scrollWidth > s.clientWidth };
    };
    return { at: `#${row.closest('[id]')?.id}`, card: { l: card.left, r: card.right }, labels: [...row.children].map(label) };
  });

/** Runs in the page: the first table of its case, scrolled into, its frame a little sideways. @param {HeadCase} kind */
const intoTable = (kind) => {
  if (kind === 'nested') document.querySelectorAll('.view.on details[data-key^="fnd:"]').forEach((d) => d.setAttribute('open', ''));
  const nested = (/** @type {Element} */ w) => !!w.parentElement?.closest('.tableWrap');
  const rows = (/** @type {Element} */ w) => w.querySelectorAll(':scope > table > tbody > tr').length;
  const by = (/** @type {Element} */ w) => w.getBoundingClientRect().top - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--toph')) + 12;
  const reached = (/** @type {Element} */ w) => scrollY + by(w) <= document.documentElement.scrollHeight - innerHeight;
  const wide = (/** @type {Element} */ w) => w.scrollWidth > w.clientWidth + 1 && w.querySelectorAll('tr').length > 2;
  const fits = (/** @type {Element} */ w) => w.scrollWidth <= w.clientWidth + 1 && !nested(w) && rows(w) > 2 && reached(w);
  const inner = (/** @type {Element} */ w) => nested(w) && rows(w) > 3 && reached(w);
  const of = kind === 'wide' ? wide : kind === 'fits' ? fits : kind === 'nested' ? inner : null;
  if (!of) throw new Error(`no table case ${kind}`);
  const frame = [...document.querySelectorAll('.view.on .tableWrap')].find((w) => w.getClientRects().length > 0 && of(w));
  if (!frame) return false;
  document.querySelectorAll('[data-measured]').forEach((w) => w.removeAttribute('data-measured'));
  frame.setAttribute('data-measured', '');
  frame.scrollLeft = 120;
  scrollBy(0, by(frame));
  return true;
};

/** Runs in the page. */
const copyUnder = () => {
  const copy = document.querySelector('#stickHead');
  const on = !!copy && copy.getClientRects().length > 0;
  if (!on) return { on, same: false, top: null, toph: 0, off: 0 };
  const head = [.../** @type {Element} */ (document.querySelector('[data-measured] > table tr')).children];
  const cells = [...copy.querySelectorAll('th')];
  const same = cells.map((c) => c.textContent).join('|') === head.map((c) => c.textContent).join('|');
  const off = same ? cells.map((c, i) => Math.abs(c.getBoundingClientRect().left - head[i].getBoundingClientRect().left)) : [];
  return { on, same, top: copy.getBoundingClientRect().top, toph: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--toph')), off: Math.max(0, ...off) };
};

/** Runs in the page. */
const copyShown = () => (document.querySelector('#stickHead')?.getClientRects().length ?? 0) > 0;

/** A table's head copied under the pinned top, then the page back at its top. @param {any} page @param {HeadCase} kind @returns {Promise<HeadCopy | null>} */
async function headCopy(page, kind) {
  if (!(await page.evaluate(intoTable, kind))) return null;
  await page.waitForTimeout(300);
  const under = await page.evaluate(copyUnder);
  await page.evaluate(() => {
    /** @type {Element} */ (document.querySelector('[data-measured]')).scrollLeft = 0;
    scrollTo(0, 0);
  });
  await page.waitForTimeout(300);
  return { under, atTop: await page.evaluate(copyShown) };
}

/** Runs in the page. */
const reviews = () => {
  const head = [...document.querySelectorAll('.view.on .tr .ctab tr:first-child > th:last-child')].find((th) => th.textContent?.includes('per real'));
  if (!head) return null;
  const wrap = /** @type {Element} */ (head.closest('.ctab'));
  return { last: /** @type {HTMLElement} */ (head).innerText.trim(), r: /** @type {Element} */ (wrap.querySelector('table')).getBoundingClientRect().right, cr: /** @type {Element} */ (head.closest('.tr')).getBoundingClientRect().right };
};

/** Runs in the page. @returns {JournalLine} */
const journalLine = () => {
  const dot = document.querySelector('#tabFresh .jdots i');
  return { says: (document.querySelector('#tabFresh')?.textContent ?? '').includes('reading the journal'), moving: !!dot && getComputedStyle(dot).animationName !== 'none', faint: document.querySelectorAll('#v-line .ctab td.jw').length };
};

/** Runs in the page. */
const headerBoxes = () => [...document.querySelectorAll('header > .hid, header .hgrp')].map((el) => ({ at: el.querySelector('.hl')?.textContent ?? 'name', w: el.getBoundingClientRect().width }));

/** The fixture with DAYS days of cloud tests, the newest first as the journal gives them. @param {any} raw */
export const withDays = (raw) => ({
  ...raw,
  calls: { ...raw.calls, tests_trend: raw.calls.tests_trend ?? { ok: true, ms: 3, data: { days: Array.from({ length: DAYS }, (_, i) => ({ day: new Date(Date.UTC(2026, 10, 21 - i)).toISOString().slice(0, 10), runs: 4, passed: 3 + (i % 2), pass_rate: (3 + (i % 2)) / 4, median_wall_seconds: 300 + 10 * i, cost_usd: 1 + i / 10 })) } } },
});

/** @param {any} raw */
export const withFindings = (raw) => {
  const findings = Array.from({ length: 8 }, (_, i) => ({ car_issue: null, pr: null, round: 1, reviewer: 'sonnet', severity: i < 3 ? 'P1' : 'P2', verdict: 'real', place: `train/ops/index.html:${100 + i}`, title: `the fixture's finding ${i + 1}` }));
  const train = { ...raw.calls.train_quality?.[FINDINGS_TRAIN], findings: { ok: true, data: { findings } } };
  return { ...raw, calls: { ...raw.calls, train_quality: { ...raw.calls.train_quality, [FINDINGS_TRAIN]: train } } };
};

/** The page with a bug put back. @param {string} text @param {string | { from: string, to: string }} bug */
const withBug = (text, bug) => (typeof bug !== 'string' ? text.replace(bug.from, bug.to) : bug ? text.replace('</head>', '<style id="bug">' + bug + '</style></head>') : text);

/** #2091's probe answered as train/ops/server.mjs's canPost answers it: 204 for an action, 400 for any other word. @param {URL} url @param {http.ServerResponse} res */
const probeAnswer = (url, res) => (Object.hasOwn(ACTIONS, url.searchParams.get('action') ?? '') ? res.writeHead(204, { 'cache-control': 'no-store' }).end() : res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: `action is one of ${Object.keys(ACTIONS).join(', ')}` })));

/** The page and its core, the fixture's views pushed as the server pushes them; a refresh pushes them again, `journal` a read's state. @param {object} raw @param {string | { from: string, to: string }} [bug] @param {object} [upgrade] */
export function fixtureServer(raw, bug = '', upgrade = JSON.parse(fs.readFileSync(UPGRADE, 'utf8'))) {
  const answers = new Map([['/deployments.json', PROJECTS], ['/upgrade.json', upgrade]]);
  const clients = new Set();
  let version = 0;
  const payload = (extra = {}) => JSON.stringify({ version: ++version, at: new Date().toISOString(), views: allViews(raw), changed: [], ...extra });
  const server = http.createServer((req, res) => {
    const url = new URL(String(req.url).replace(/^\/d\/[a-z0-9-]+\//, '/'), 'http://127.0.0.1');
    const answer = answers.get(url.pathname);
    if (answer) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    if (url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`event: view\ndata: ${payload()}\n\n`);
      clients.add(res);
      return req.on('close', () => clients.delete(res));
    }
    if (req.method === 'POST' && url.pathname === '/can-post') return probeAnswer(url, res);
    if (req.method === 'POST') {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end('{}');
      const journal = JOURNAL[/** @type {'busy' | 'done'} */ (url.searchParams.get('state'))];
      if (url.pathname === '/journal' && journal) clients.forEach((c) => c.write(`event: journal\ndata: ${JSON.stringify({ ...journal, started: new Date(Date.now() - 40_000).toISOString() })}\n\n`));
      if (url.pathname === '/refresh') setTimeout(() => clients.forEach((c) => c.write(`event: view\ndata: ${payload({ refresh: { mode: 'auto', ok: true, took_ms: 1234 } })}\n\n`)), 50);
      return undefined;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (name !== 'index.html' && !/^core\/[a-z-]+\.mjs$/.test(name)) return res.writeHead(404).end('not here');
    const text = fs.readFileSync(path.join(OPS, name), 'utf8');
    res.writeHead(200, { 'content-type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' });
    return res.end(name === 'index.html' ? withBug(text, bug) : text);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const close = () => {
        server.closeAllConnections();
        server.close();
      };
      const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/`;
      resolve({ url, hub: `${url}${HUB_PATH}`, close });
    });
  });
}

/** The pinned top at a narrow width. @param {any} page @param {number} width @param {string | null} shots */
async function pinnedTop(page, width, shots) {
  const m = await page.evaluate(pinned);
  const found = pinnedFaults(m, `the top at ${width} px`);
  if (shots) {
    await page.evaluate((/** @type {number} */ y) => scrollTo(0, y), m.down.y);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, `pinned-${width}.png`) });
  }
  await page.evaluate(() => scrollTo(0, 0));
  return found;
}

/** The project list opened from the header. @param {any} page @param {number} width */
async function projectList(page, width) {
  await page.click('#prjNow');
  const list = await page.evaluate(() => {
    const b = /** @type {Element} */ (document.querySelector('#prjList')).getBoundingClientRect();
    return { l: b.left, r: b.right, w: document.documentElement.clientWidth, rows: document.querySelectorAll('#prjList .prj').length };
  });
  await page.click('#prjNow');
  return list.rows !== PROJECTS.deployments.length || list.l < -PX || list.r > list.w + PX ? [`the header at ${width} px: the project list shows ${list.rows} of ${PROJECTS.deployments.length} projects, from ${px(list.l)} to ${px(list.r)} of ${px(list.w)}`] : [];
}

/** A tab's detail opened by a click on its first row. @param {any} page @param {string} tab @param {number} width */
async function openDetail(page, tab, width) {
  const detail = DETAILS[tab];
  if (!detail) return [];
  try {
    await page.waitForSelector(`${detail.view}.on`, { timeout: 10_000 });
    await page.click(`${detail.view} ${detail.row}`);
    await page.waitForSelector(`${detail.view} ${detail.open}`, { timeout: 10_000 });
    return [];
  } catch {
    return [`#${tab} at ${width} px: no ${detail.open} opened by a click on ${detail.row}, so its details went unmeasured`];
  }
}

/** One tab at one width. @param {any} page @param {string} tab @param {number} width @param {string | null} shots */
async function tabFaults(page, tab, width, shots) {
  await page.evaluate((/** @type {string} */ t) => {
    location.hash = `#${t}`;
  }, tab);
  const found = await openDetail(page, tab, width);
  await page.waitForTimeout(900);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(100);
  found.push(...layoutFaults(await page.evaluate(measure), `#${tab} at ${width} px`), ...wideFaults(await page.evaluate(wide), `#${tab} at ${width} px`));
  if (shots) await page.screenshot({ path: path.join(shots, `${tab}-${width}.png`), fullPage: true });
  return found;
}

/** The Dispatcher across a journal read. @param {any} page @param {number} width */
async function journalRead(page, width) {
  const post = (/** @type {string} */ state) => page.evaluate((/** @type {string} */ s) => fetch(`journal?state=${s}`, { method: 'POST' }), state);
  await page.evaluate(() => {
    location.hash = '#dispatcher';
  });
  await post('busy');
  await page.waitForTimeout(400);
  const busy = await page.evaluate(journalLine);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const still = await page.evaluate(journalLine);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await post('done');
  await page.waitForTimeout(400);
  return journalFaults({ busy, still, done: await page.evaluate(journalLine) }, `the Dispatcher at ${width} px`);
}

/** The header's boxes kept across a refresh. @param {any} page @param {number} width */
async function refreshFaults(page, width) {
  const before = await page.evaluate(headerBoxes);
  await page.click('#tabRf');
  await page.waitForSelector('.toast.in', { timeout: 10_000 });
  return headerFaults(before, await page.evaluate(headerBoxes), `the header at ${width} px`);
}

/** Every tab at one width, then the header across a refresh. @param {any} browser @param {string} base @param {number} width @param {string | null} shots */
async function pageFaults(browser, base, width, shots) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const found = [];
  try {
    await page.goto(`${base}#dispatcher`);
    await page.waitForSelector('#timeline .tr', { timeout: 15_000 });
    await page.waitForSelector('#projects:not([hidden])', { timeout: 10_000 }).catch(() => found.push(`the header at ${width} px: no project switcher drawn under the hub`));
    for (const tab of TABS) found.push(...(await tabFaults(page, tab, width, shots)));
    if (width <= NARROW) found.push(...(await pinnedTop(page, width, shots)));
    found.push(...barFaults(await page.evaluate(bars), `the page at ${width} px`));
    if (width === WIDTHS[0]) found.push(...labelFaults(await page.evaluate(labels), `#telemetry at ${width} px`), ...headFaults(await headCopy(page, 'fits'), `#telemetry at ${width} px`, 'fits'), ...(await journalRead(page, width)));
    found.push(...(await projectList(page, width)));
    found.push(...(await refreshFaults(page, width)));
  } finally {
    await page.close();
  }
  return found;
}

/** The panel on a phone, pinned whole. @param {any} browser @param {string} base @param {string | null} shots */
async function phoneFaults(browser, base, shots) {
  const page = await browser.newPage({ viewport: { width: PHONE, height: 900 } });
  try {
    await page.goto(`${base}#dispatcher`);
    await page.waitForSelector('#timeline .tr', { timeout: 15_000 });
    await page.waitForTimeout(600);
    return await pinnedTop(page, PHONE, shots);
  } finally {
    await page.close();
  }
}

/** Every tab on the narrowest phone, the train card's reviews, then Telemetry's labels and a wide table's head (#1541). @param {any} browser @param {string} base @param {string | null} shots */
async function smallFaults(browser, base, shots) {
  const page = await browser.newPage({ viewport: { width: SMALL, height: 900 } });
  const found = [];
  try {
    await page.goto(`${base}#dispatcher`);
    await page.waitForSelector('#timeline .tr', { timeout: 15_000 });
    for (const tab of TABS) {
      found.push(...(await tabFaults(page, tab, SMALL, shots)));
      if (tab === 'dispatcher') found.push(...reviewsFaults(await page.evaluate(reviews), `#dispatcher at ${SMALL} px`));
    }
    found.push(...labelFaults(await page.evaluate(labels), `#telemetry at ${SMALL} px`), ...headFaults(await headCopy(page, 'wide'), `#telemetry at ${SMALL} px`));
    found.push(...headFaults(await headCopy(page, 'nested'), `#telemetry at ${SMALL} px`, 'nested'));
    return found;
  } finally {
    await page.close();
  }
}

/** A page whose server never answers says so, its lamp in sight, and asks for its event stream again (#1690). @param {{ lamp: string, line: string, asked: number }} m @param {string} where */
export const downFaults = ({ lamp, line, asked }, where) => [
  ...(lamp === 'visible' ? [] : [`${where}: the lamp is hidden while the server does not answer`]),
  ...(line.includes('does not answer') ? [] : [`${where}: the line says ${line} while the server does not answer`]),
  ...(asked > 1 ? [] : [`${where}: the event stream, closed by a 503, is never asked for again`]),
];
/** The page's wait before it opens a closed event stream again. */
export const REOPEN_MS = 3000;

/** @param {any} browser @param {string} base */
async function serverDown(browser, base) {
  const page = await browser.newPage({ viewport: { width: PHONE, height: 600 } });
  try {
    let asked = 0;
    await page.route('**/events', (/** @type {any} */ r) => {
      asked += 1;
      return r.fulfill({ status: 503, body: 'down' });
    });
    await page.goto(`${base}#dispatcher`);
    await page.waitForTimeout(1500);
    const m = await page.evaluate(() => ({ lamp: getComputedStyle(/** @type {Element} */ (document.querySelector('#lamp'))).visibility, line: getComputedStyle(/** @type {Element} */ (document.querySelector('#tabFresh')), '::before').content }));
    await page.waitForTimeout(REOPEN_MS);
    return downFaults({ ...m, asked }, `the page at ${PHONE} px with its server down`);
  } finally {
    await page.close();
  }
}

/** @param {any} browser @param {object} raw @param {string | { from: string, to: string }} bug @param {string | null} shots */
async function sweep(browser, raw, bug, shots) {
  const server = /** @type {{ hub: string, close: () => void }} */ (await fixtureServer(raw, bug));
  try {
    const found = [];
    for (const width of WIDTHS) found.push(...(await pageFaults(browser, server.hub, width, shots)));
    found.push(...(await phoneFaults(browser, server.hub, shots)), ...(await smallFaults(browser, server.hub, shots)));
    found.push(...(await serverDown(browser, server.hub)));
    return found;
  } finally {
    server.close();
  }
}

/** The page's faults, and the bugs a run with each put back did not catch. @param {{ chromium: any, out: string | null }} o */
async function check({ chromium, out }) {
  const raw = withFindings(withDays(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))));
  const browser = await chromium.launch();
  try {
    const faults = await sweep(browser, raw, '', out);
    const missed = [];
    for (const [name, bug] of Object.entries(BUGS)) if (!(await sweep(browser, raw, bug, null)).length) missed.push(name);
    return { faults, missed };
  } finally {
    await browser.close();
  }
}

/** The sweep's findings.json, which the launcher's verdict reads. @param {{ faults: string[], missed: string[] }} r */
export function findingsOf({ faults, missed }) {
  const finding = (/** @type {string} */ check, /** @type {string} */ what) => ({ severity: 'P1', check, what, pages: [], roles: [], profiles: [] });
  const findings = [...faults.map((f) => finding('layout', f)), ...missed.map((b) => finding('the check itself', `it passes a page carrying ${b}`))];
  const line = findings.length ? `${faults.length} layout fault${faults.length === 1 ? '' : 's'}, ${missed.length} bug${missed.length === 1 ? '' : 's'} not caught` : `the Factory Center's layout holds, and each bug put back fails it`;
  return { verdict: findings.length ? 'FAILED' : 'PASSED', line, profiles: [...WIDTHS, PHONE, SMALL].map((w) => `chromium ${w}`), pages: TABS.map((t) => `#${t}`), findings };
}

const esc = (/** @type {string} */ s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c);
const el = (/** @type {string} */ tag, /** @type {string} */ text) => '<' + tag + '>' + esc(text) + '</' + tag + '>';

if (isMain(import.meta.url)) {
  let values;
  try {
    ({ values } = parseArgs({ options: { out: { type: 'string' }, playwright: { type: 'string' } } }));
  } catch (error) {
    console.error(`usage: node ci/ops-layout.mjs [--out DIR] [--playwright DIR]; ${/** @type {Error} */ (error).message}`);
    process.exit(64);
  }
  let chromium;
  try {
    ({ chromium } = createRequire(values.playwright ? path.join(path.resolve(values.playwright), 'index.js') : import.meta.url)('playwright'));
  } catch (error) {
    console.error(`== the Factory Center's layout check cannot run: no playwright package (${String(/** @type {Error} */ (error).message).split('\n')[0]}); --playwright names the folder it is installed in`);
    process.exit(2);
  }
  if (!fs.existsSync(FIXTURE)) {
    console.error(`== the Factory Center's layout check cannot run: no ${path.relative(ROOT, FIXTURE)} (a copy of the system carries no test folder)`);
    process.exit(2);
  }
  const out = values.out ? path.resolve(values.out) : null;
  if (out) fs.mkdirSync(out, { recursive: true });
  let result;
  try {
    result = await check({ chromium, out });
  } catch (error) {
    console.error(`== the Factory Center's layout check could not run: ${String(/** @type {Error} */ (error).message).split('\n')[0]}`);
    process.exit(2);
  }
  const findings = findingsOf(result);
  console.log(`== Factory Center layout ${findings.verdict}: ${findings.line}`);
  for (const f of findings.findings) console.log(`   ${f.check}: ${f.what}`);
  if (out) {
    fs.writeFileSync(path.join(out, 'findings.json'), `${JSON.stringify(findings, null, 1)}\n`);
    const shots = fs.readdirSync(out).filter((f) => f.endsWith('.png')).sort();
    const report = [el('h1', `Factory Center layout: ${findings.verdict}`), el('p', findings.line), ...findings.findings.map((f) => el('li', `${f.check}: ${f.what}`)), ...shots.flatMap((f) => [el('h2', f), '<img style="max-width:100%" src="' + encodeURIComponent(f) + '">'])];
    fs.writeFileSync(path.join(out, 'report.html'), '<!doctype html><meta charset="utf-8"><title>Factory Center layout</title>' + report.join('') + '\n');
  }
  process.exit(findings.findings.length ? 1 : 0);
}
