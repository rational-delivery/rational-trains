import { esc, factoryOf, tag } from './ui-kit.mjs';

const RIDING = new Set(['working', 'review', 'ready', 'blocked']);
const MOVING = new Set(['working', 'review', 'ready']);
const FILL = Object.freeze({ merged: '#8957e5', working: '#d29922', review: '#d29922', ready: '#2ea043', blocked: '#f85149', planned: 'rgba(139,148,158,0.35)' });
const MARK = Object.freeze({ done: '●', doing: '◐', todo: '○', failed: '✗' });
/** The merged table's fixed cells, in character cells; the car's title takes what is left. */
const CELL = Object.freeze({ real: 12, rnd: 4, usd: 7, pr: 6, lines: 6, rg: 6 });
/** The pane's padding, a card's border and padding, the merged table's border, in character cells. */
const PANE_PAD = 2;
const FRAME = 4;
const TABLE_FRAME = 2;

/** @param {string} s @param {number} n */
export const cutTo = (s, n) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`);

/** @typedef {{ issue: (n: number) => string | null, pull: (n: number) => string | null }} Urls */

/** The repository's addresses from the train's issue link; none read, no link. @param {string | null | undefined} issueUrl @returns {Urls} */
export function urlsOf(issueUrl) {
  const base = /^(https:\/\/[^\s]+)\/issues\/\d+$/.exec(issueUrl ?? '')?.[1] ?? null;
  return { issue: (n) => (base ? `${base}/issues/${n}` : null), pull: (n) => (base ? `${base}/pull/${n}` : null) };
}

const count = (/** @type {any[]} */ cars, /** @type {(c: any) => boolean} */ f) => cars.filter(f).length;

/** @param {any[]} cars */
export function carsLine(cars) {
  const closed = count(cars, (c) => c.state === 'closed');
  return [`Cars ${count(cars, (c) => c.state === 'merged')}/${cars.length} merged`, `${count(cars, (c) => RIDING.has(c.state))} riding`, `${count(cars, (c) => c.state === 'planned')} waiting`, closed && `${closed} closed`].filter(Boolean).join(' · ');
}

/** A segment per car coloured by its state, the moving ones pulsing, a <title> each. @param {any[]} cars @param {number} width */
export function trainSvg(cars, width) {
  const gap = 2;
  const seg = Math.max(2, (width - gap * (cars.length - 1)) / Math.max(1, cars.length));
  const parts = cars.map((c, i) => {
    const pulse = MOVING.has(c.state) ? tag('animate', { attributeName: 'opacity', values: '1;0.35;1', dur: '1.6s', repeatCount: 'indefinite' }) : '';
    const tip = [`#${c.n}${c.title ? ` ${c.title}` : ''}`, c.lane && `lane ${c.lane}`, c.state].filter(Boolean).join(' · ');
    const rect = tag('rect', { x: (i * (seg + gap)).toFixed(1), y: 0, width: seg.toFixed(1), height: 10, rx: 3, fill: FILL[/** @type {keyof typeof FILL} */ (c.state)] ?? 'rgba(139,148,158,0.15)' }, pulse);
    return tag('g', {}, `${tag('title', {}, esc(tip))}${rect}`);
  });
  return tag('svg', { xmlns: 'http://www.w3.org/2000/svg', width, height: 12, viewBox: `0 -1 ${width} 12` }, parts.join(''));
}

/** @param {any[]} cars */
const trainText = (cars) => cars.map((c) => (c.state === 'merged' ? '●' : RIDING.has(c.state) ? '◐' : '○')).join('');

/** The first merged on top. @param {any[]} cars */
export const mergedCars = (cars) => cars.filter((c) => c.state === 'merged').sort((a, b) => String(a.merged_at ?? '~').localeCompare(String(b.merged_at ?? '~')) || (a.place ?? 0) - (b.place ?? 0));

const usd = (/** @type {number} */ v) => `$${v.toFixed(2)}`;
/** @param {number[]} ns */
const named = (ns) => (ns.length > 3 ? `${ns.slice(0, 3).map((n) => `#${n}`).join(', ')} and ${ns.length - 3} more` : ns.map((n) => `#${n}`).join(', '));

/** `Merged (16) · 4 with real findings · $21.40 at API prices`; an unread or partial figure says so. @param {any} d */
export function mergedLine(d) {
  const merged = mergedCars(d.cars);
  const unread = count(merged, (c) => !c.findings);
  const real = d.findings_read ? `${count(merged, (c) => c.findings && c.findings.P1 + c.findings.P2 > 0)} with real findings${unread ? `, ${unread} not read yet` : ''}` : 'real findings not read yet';
  const p = d.merged_price;
  const price = !merged.length ? null : p?.usd != null ? `${usd(p.usd)} at API prices` : `API price unknown: ${named(p?.unpriced ?? [])} unpriced`;
  return [`Merged (${merged.length})`, merged.length ? real : null, price].filter(Boolean).join(' · ');
}

/** The columns a width takes: car and cost below 40, the four from 40, PR from 56, lines and RG l/h from 72. @param {number} cols */
export function mergedColumns(cols) {
  if (cols < 40) return ['usd'];
  return ['real', 'rnd', 'usd', ...(cols >= 56 ? ['pr'] : []), ...(cols >= 72 ? ['lines', 'rg'] : [])];
}

/** What the car's cell leaves its title. @param {number} cols @param {string[]} columns @param {number} n */
export function titleRoom(cols, columns, n) {
  const fixed = columns.reduce((s, k) => s + CELL[/** @type {keyof typeof CELL} */ (k)], 0) + columns.length;
  return Math.max(1, cols - PANE_PAD - TABLE_FRAME - fixed - `#${n} `.length);
}

/** @param {any} E @param {string} text @param {Record<string, unknown>} [o] */
const note = (E, text, o = {}) => E.Text({ size: 'footnote', wrap: 'truncate-end', ...o, children: text });
/** @param {any} E @param {string} key @param {any} child */
const cell = (E, key, child) => E.Box({ key, width: CELL[/** @type {keyof typeof CELL} */ (key)], flexShrink: 0, children: child });

/** A car's number and title, a link to its issue where the repository is known. @param {any} E @param {any} c @param {Urls} urls @param {number} room */
function carLink(E, c, urls, room) {
  const label = `#${c.n}${c.title ? ` ${cutTo(c.title, room)}` : ''}`;
  const href = urls.issue(c.n);
  return href ? E.Link({ href, label }) : note(E, label);
}

/** Real P1 red, P2 yellow, each known issue a finding went to beside it, linked only by the address its filing recorded. @param {any} E @param {any} c @param {boolean} read */
function realCell(E, c, read) {
  if (!read || !c.findings) return note(E, 'not read', { dimColor: true });
  const f = c.findings;
  const parts = [f.P1 && note(E, `${f.P1} P1`, { color: 'error' }), f.P2 && note(E, `${f.P2} P2`, { color: 'warning' }), ...f.backlog.map((/** @type {any} */ b) => (b.link ? E.Link({ href: b.link, label: `→#${b.issue}` }) : note(E, `→#${b.issue}`, { dimColor: true })))].filter(Boolean);
  return parts.length ? E.Box({ flexDirection: 'row', gap: 1, children: parts }) : note(E, '–', { dimColor: true });
}

const known = (/** @type {number | null | undefined} */ v, /** @type {(v: number) => string} */ f = String) => (v == null ? '–' : f(v));

/** @param {any} E @param {string} key @param {any} c @param {{ urls: Urls, read: boolean }} o */
function mergedCell(E, key, c, { urls, read }) {
  if (key === 'real') return realCell(E, c, read);
  if (key === 'rnd') return note(E, known(c.rounds, (r) => (r >= 2 ? `${r} ⚠` : String(r))), c.rounds >= 2 ? { color: 'warning' } : {});
  if (key === 'usd') return note(E, known(c.dev_review_usd, usd));
  if (key === 'pr') return c.pr != null && urls.pull(c.pr) ? E.Link({ href: urls.pull(c.pr), label: `#${c.pr}` }) : note(E, known(c.pr, (p) => `#${p}`));
  if (key === 'lines') return note(E, known(c.measured?.lines));
  return note(E, known(c.rg_lph));
}

const HEAD = Object.freeze({ real: 'real P1/P2', rnd: 'rnd', usd: 'API $', pr: 'PR', lines: 'lines', rg: 'RG l/h' });

/** **Merged**, purple, always open: fixed-width numeric cells, the title cut to the width by the code. @param {any} E @param {any} d @param {{ cols: number, urls: Urls }} o */
function mergedBox(E, d, { cols, urls }) {
  const columns = mergedColumns(cols);
  const row = (/** @type {string} */ key, /** @type {any[]} */ children) => E.Box({ key, flexDirection: 'row', gap: 1, children });
  const head = row('head', [E.Box({ key: 'car', flexGrow: 1, flexShrink: 1, children: note(E, 'car', { dimColor: true }) }), ...columns.map((k) => cell(E, k, note(E, HEAD[/** @type {keyof typeof HEAD} */ (k)], { dimColor: true })))]);
  const rows = mergedCars(d.cars).map((c) => row(`m${c.n}`, [E.Box({ key: 'car', flexGrow: 1, flexShrink: 1, children: carLink(E, c, urls, titleRoom(cols, columns, c.n)) }), ...columns.map((k) => cell(E, k, mergedCell(E, k, c, { urls, read: d.findings_read })))]));
  return E.Box({ key: 'merged', flexDirection: 'column', borderStyle: 'round', borderColor: 'merged', children: [E.Text({ weight: 'semibold', color: 'merged', children: mergedLine(d) }), ...(rows.length ? [head, ...rows] : [])] });
}

/** The road: `build ● tests ● 12/12 Sonnet ◐ Codex ○ gate ○`. @param {any} road */
export const roadText = (road) => road.steps.map((/** @type {any} */ s) => [s.name, MARK[/** @type {keyof typeof MARK} */ (s.mark)] ?? MARK.todo, s.count].filter(Boolean).join(' ')).join(' ');

/** `files read 4/5 · tests 12/12 passed · cost $0.18`, what is not read named once. @param {any} c */
export function figuresText(c) {
  const parts = [c.files_read != null && c.files_of ? `files read ${c.files_read}/${c.files_of}` : null, c.tests_total != null && c.tests_passed != null ? `tests ${c.tests_passed}/${c.tests_total} passed${c.tests_skipped ? `, ${c.tests_skipped} skipped` : ''}` : null, c.dev_review_usd != null ? `cost ${usd(c.dev_review_usd)}` : null];
  const unread = ['files read', 'tests', 'cost'].filter((_, i) => parts[i] == null);
  return [...parts.filter(Boolean), unread.length && `not read yet: ${unread.join(', ')}`].filter(Boolean).join(' · ');
}

/** The cars a card shows: the riding and the stopped, and the just merged whose lane still holds them. @param {any[]} cars */
export const cardCars = (cars) => [...cars.filter((c) => c.state === 'merged' && c.lane != null), ...cars.filter((c) => RIDING.has(c.state) || (c.state !== 'merged' && c.road?.queue))];

/** The badge follows the car's recorded state: a gate passed never reads MERGED (#1648). @param {any} c @returns {[string, string]} */
export function cardBadge(c) {
  if (c.state === 'merged') return ['MERGED', 'merged'];
  return c.state === 'blocked' || c.road?.queue ? ['STOPPED', 'error'] : ['WORKING', 'warning'];
}

/** @param {any} c */
const whoLine = (c) => [c.lane != null ? `lane ${c.lane}` : 'no lane', c.model, c.size?.lines != null ? `~${c.size.lines} lines` : c.measured?.lines != null ? `${c.measured.lines} lines` : null].filter(Boolean).join(' · ');

/** @param {any} E @param {any} c @param {{ cols: number, urls: Urls }} o */
function card(E, c, { cols, urls }) {
  const [word, color] = cardBadge(c);
  const room = Math.max(1, cols - PANE_PAD - FRAME - word.length - 3 - `#${c.n} `.length);
  const stop = c.road?.queue && c.state !== 'merged' ? [note(E, `the release queue stopped it${c.road.queue.step ? ` at ${c.road.queue.step}` : ''}`, { color: 'error' })] : [];
  return E.Box({ key: `card${c.n}`, flexDirection: 'column', borderStyle: 'round', borderColor: color, paddingX: 1, children: [
    E.Box({ flexDirection: 'row', gap: 1, children: [E.Text({ size: 'caption', weight: 'semibold', color: 'inverseText', backgroundColor: color, children: ` ${word} ` }), carLink(E, c, urls, room)] }),
    note(E, whoLine(c), { dimColor: true }),
    note(E, roadText(c.road), { mono: true, wrap: 'wrap' }),
    note(E, figuresText(c), { dimColor: true, wrap: 'wrap' }),
    ...stop,
  ] });
}

/** **Next**: a row per queued car, the next on top, what it waits for beside it. @param {any} E @param {any[]} cars @param {{ cols: number, urls: Urls }} o */
function nextBox(E, cars, { cols, urls }) {
  const open = new Set(cars.filter((c) => c.state !== 'merged' && c.state !== 'closed').map((c) => c.n));
  const queued = cars.filter((c) => c.state === 'planned').sort((a, b) => (a.place ?? 0) - (b.place ?? 0));
  const row = (/** @type {any} */ c) => {
    // #1731: a dependency outside the train is the gate's to read, never a wait drawn here forever.
    const waits = (c.depends ?? []).filter((/** @type {number} */ n) => open.has(n));
    const after = waits.length ? `waits for ${waits.map((/** @type {number} */ n) => `#${n}`).join(', ')}` : '';
    return E.Box({ key: `n${c.n}`, flexDirection: 'row', gap: 1, children: [carLink(E, c, urls, Math.max(1, cols - PANE_PAD - `#${c.n} `.length - after.length - 1)), ...(after ? [note(E, after, { dimColor: true })] : [])] });
  };
  return E.Box({ key: 'next', flexDirection: 'column', children: [E.Text({ weight: 'semibold', children: `Next (${queued.length})` }), ...queued.map(row)] });
}

/**
 * #1648: the cars flow upward, the summary and the train's Svg, Merged, the cards, Next, then the Factory Center line.
 * @param {any} $ @param {any} E @param {any} d the train's detail @param {{ cols: number, issueUrl: string | null | undefined, hub: import('./ui-kit.mjs').Hub }} o
 */
export function carsBlock($, E, d, { cols, issueUrl, hub }) {
  if (d?.cars_unread) return [note(E, `${d.cars_total == null ? 'Cars' : `Cars ${d.cars_done ?? '?'}/${d.cars_total} merged`} · not read in this answer`, { dimColor: true })];
  const cars = d?.cars ?? [];
  if (!cars.length) return [note(E, 'No cars in the plan yet.', { dimColor: true })];
  const urls = urlsOf(issueUrl);
  const width = Math.max(120, Math.min(620, cols * 8 - 16));
  const drawn = E.Svg ? E.Svg({ source: trainSvg(cars, width), alt: carsLine(cars), width, height: 12, isInteractive: true }) : note(E, trainText(cars), { mono: true, dimColor: true });
  return [
    E.Box({ key: 'cars', flexDirection: 'column', children: [E.Text({ weight: 'semibold', children: carsLine(cars) }), drawn] }),
    mergedBox(E, d, { cols, urls }),
    ...cardCars(cars).map((c) => card(E, c, { cols, urls })),
    ...(cars.some((/** @type {any} */ c) => c.state === 'planned') ? [nextBox(E, cars, { cols, urls })] : []),
    E.Box({ key: 'more', flexDirection: 'row', justifyContent: 'flex-end', gap: 1, flexWrap: 'wrap', children: [note(E, 'Every other figure and the charts:', { dimColor: true }), factoryOf($, E, hub)] }),
  ];
}
