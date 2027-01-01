import { argvOf, sourceRepo } from '../lib/code-host/remotes.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { allViews, lineView } from '../train/ops/core/model.mjs';
import { starPill, starView } from '../train/ops/core/star.mjs';
import { failPending, mergeHeavy, refreshHeavy, refreshQuick } from '../train/ops/core/refresh.mjs';
import { carsBlock } from './train-cars.mjs';
import { esc, factoryOf, hubHref, nodeJson, readHub, tag } from './ui-kit.mjs';

export const PANE = 'trains-dispatcher';
/** The Telemetry pane of a plugin before #1649, closed into the Train pane on its next draw. */
export const TELEMETRY = 'trains-telemetry';
export const TICK_MS = 30_000;
export const FRESH_MS = 5_000;
const SERVER = 'trains';
const TITLE = 'Train';
/** #2422: a tab an older plugin kept (`telemetry` included) opens the one view. */
const KEPT_TABS = Object.freeze(['train', 'telemetry']);
/** #2422: the tools the Train view draws: the status, the depot's tails, health, and the board's closed trains (`paneTrain`). */
const PANE_TOOLS = Object.freeze(['status', 'depot', 'health', 'board']);

const STALE_S = 90;
/** #1875: a train no dispatcher started, said in grey, never as a missing conductor. */
export const HAND_RUN = 'run by hand: no conductor window; its heartbeat is the liveness signal';
/** trains-line.mjs's SAME.SNAPSHOT_STALE_MIN, which a hooks module cannot import (it reads files). */
const SNAPSHOT_STALE_MIN = 45;
const LINKS_RETRY_MS = 5 * 60_000;
const HUB_EVERY_MS = 60_000;
/** #1651: train/watch/ui-settings.mjs's notifications levels, the default first. */
export const LEVELS = Object.freeze(['important', 'all', 'off']);
const MD_LIMIT = 400;
const STAR_SCRIPT = 'train/ops/node/star-source.mjs';
const STAR_READ_MS = 70_000;
const THANKS_MS = 4_000;
const STAR_LABEL = '⭐ Star Rational Trains on GitHub';
const COLOR = Object.freeze({ done: '#2ea043', doing: '#d29922', todo: 'rgba(139,148,158,0.35)', unknown: 'rgba(139,148,158,0.15)', skipped: 'rgba(139,148,158,0.15)' });
const DOT = Object.freeze({ done: '●', doing: '◐', todo: '○', unknown: '·', skipped: '–' });

/** @typedef {{ url: string | null, why: string | null }} Way */
/** @typedef {{ deployment: string, checkout: string | null, issue: Way, guard: Way, attach: string | null, attach_why: string | null }} Links */
/** @typedef {{ train: number | null, data: Links | null, at: number, reading: boolean, asked: boolean, hubAt: number | null }} LinksView */
/** @typedef {{ text?: string, md?: string, color?: string, dim?: boolean }} Line */
/** @typedef {{ level: string | null, at: number, reading: boolean, unwritten: string | null, presses: number, writes: Promise<unknown> }} Bell */
/** @typedef {{ data: any, at: number, reading: boolean }} Release train/watch/release-check.mjs's reading */
/** @typedef {{ data: any, at: number, reading: boolean, pressing: boolean, thanked: boolean, gone: boolean, failed: string | null }} Star train/ops/node/star-source.mjs's reading, and the press */

/** @returns {LinksView} */
export const linksView = () => ({ train: null, data: null, at: 0, reading: false, asked: false, hubAt: null });

/** The running train, else the next formed, else the newest by number of every arrived and closed one (#1856). @param {any} line */
const paneTrain = (line) => line.running[0] ?? line.next[0] ?? [...line.arrived, ...(line.closed ?? [])].reduce((a, b) => (a && a.n > b.n ? a : b), null);

/** What waits for the person, every train's, never the to-do list's or a gate's WAIT, which lifts by itself. @param {any[]} triage */
export function waitsOf(triage) {
  const mine = (triage ?? []).filter((i) => i.kind !== 'todo' && i.wait !== 'gate' && i.train != null);
  const goSaid = new Set(mine.filter((i) => i.wait === 'go').map((i) => i.train));
  return mine.filter((i) => !(String(i.id).startsWith('go:') && goSaid.has(i.train)));
}

/** @param {any} t @param {any} d @param {any[]} waits @returns {[string, string]} */
export function badgeOf(t, d, waits) {
  if (t.state === 'closed') return ['CLOSED', 'inactive'];
  if (t.state === 'arrived') return ['ARRIVED', 'merged'];
  const mine = waits.filter((w) => w.train === t.n);
  if (mine.some((w) => w.car !== null && (w.wait === 'refused' || w.wait === 'blocked'))) return ['CAR STOPPED', 'error'];
  if (t.state === 'running' && d?.gate?.verdict === 'STOP' && d.gate.open) return ['GATE FAIL', 'error'];
  // #1875, #2307: as the band reads it (trains-line.mjs), every wait of a running train is yours, and a GitHub limit of any.
  if (mine.some((w) => t.state === 'running' || w.wait === 'limit')) return ['WAITS FOR YOU', 'warning'];
  if (t.state === 'running') return ['RUNNING', 'success'];
  if (!t.go_all) return ['WAITS FOR YOU', 'warning'];
  if (t.state === 'draft') return ['DRAFT', 'inactive'];
  // #1812: an Ambulance starts past the tails and the train ahead (signal.mjs), so neither blocks it here.
  const held = t.kind !== 'ambulance' && (t.held_by || t.waits_for != null);
  return held ? ['READY · BLOCKED', 'warning'] : ['READY', 'success'];
}

/** @param {any} r */
const roleOf = (r) => [r?.model, r?.effort].filter(Boolean).join(' ');
/** @param {any} r the train's roles */
const byOf = (r) => (r.executor && r.executor !== 'claude' ? `${r.executor} ` : '');
/** @param {any} t @param {any} d */
const subOf = (t, d) => [t.version ? `v${t.version}` : 'no version yet', d?.roles?.conductor && `conductor ${roleOf(d.roles.conductor)}`, d?.roles?.developers && `developers ${byOf(d.roles)}${roleOf(d.roles.developers)}`].filter(Boolean).join(' · ');

/** @param {any} lv */
function aliveOf(lv) {
  if (!lv || lv.level === 'idle') return '';
  if (lv.wait) return lv.wait.kind === 'release_go' ? 'waits for your go' : 'waits for you';
  const said = lv.quiet_min == null ? 'no heartbeat' : lv.quiet_min < 1 ? 'active now' : `quiet ${lv.quiet_min} min`;
  return lv.level === 'stalled' ? `stalled: ${said}` : said;
}

/** @param {any} p @param {any} lv */
const progressLine = (p, lv) => [`${p.pct}%`, `${p.done} of ${p.of} steps`, p.current && `now: ${p.current}`, aliveOf(lv)].filter(Boolean).join(' · ');

/** @param {any} g */
const tipOf = (g) => {
  const done = g.dots.filter((/** @type {string} */ x) => x === 'done').length;
  const unread = g.dots.includes('unknown') ? ', some not read' : '';
  return `${g.name}: ${done} of ${g.dots.length} done${g.count ? ` (${g.count})` : ''}${unread}${g.now ? ', now' : ''}`;
};

/** A segment per step, a group per stage with its <title>, the current one pulsing (SMIL); labels only when wide. @param {any} p @param {number} width @param {boolean} labels */
export function ribbonSvg(p, width, labels) {
  const steps = p.stages.reduce((/** @type {number} */ n, /** @type {any} */ g) => n + g.dots.length, 0);
  const [gap, stageGap, height] = [2, 8, labels ? 40 : 12];
  const seg = Math.max(2, (width - stageGap * (p.stages.length - 1) - gap * (steps - p.stages.length)) / Math.max(1, steps));
  let x = 0;
  const groups = p.stages.map((/** @type {any} */ g) => {
    const now = g.name === p.current;
    const x0 = x;
    const rects = g.dots.map((/** @type {string} */ dot) => {
      const pulse = now && dot !== 'done' ? tag('animate', { attributeName: 'opacity', values: '1;0.35;1', dur: '1.6s', repeatCount: 'indefinite' }) : '';
      const r = tag('rect', { x: x.toFixed(1), y: 0, width: seg.toFixed(1), height: 10, rx: 3, fill: COLOR[/** @type {keyof typeof COLOR} */ (dot)] ?? COLOR.unknown }, pulse);
      x += seg + gap;
      return r;
    });
    x += stageGap - gap;
    const label = labels ? tag('text', { x: ((x0 + x - stageGap) / 2).toFixed(1), y: 26, 'text-anchor': 'middle', 'font-family': 'system-ui,sans-serif', 'font-size': 10, 'font-weight': now ? 700 : 400, fill: now ? COLOR.doing : '#8b949e' }, esc(g.name)) : '';
    const hit = tag('rect', { x: x0.toFixed(1), y: -2, width: Math.max(0, x - x0).toFixed(1), height, fill: 'transparent' });
    return tag('g', {}, [tag('title', {}, esc(tipOf({ ...g, now }))), hit, ...rects, label].join(''));
  });
  return tag('svg', { xmlns: 'http://www.w3.org/2000/svg', width, height, viewBox: `0 -2 ${width} ${height}` }, groups.join(''));
}

/** A surface without Svg reads the stages as words. @param {any} p */
export const stagesText = (p) => p.stages.map((/** @type {any} */ g) => `${g.name === p.current ? '▸ ' : ''}${g.name} ${g.dots.map((/** @type {string} */ x) => DOT[/** @type {keyof typeof DOT} */ (x)] ?? DOT.unknown).join('')}`).join(' · ');

/** @param {string | null} iso */
const hms = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toTimeString().slice(0, 8) : null);
const hm = (/** @type {string | null} */ iso) => hms(iso)?.slice(0, 5) ?? 'unknown';
/** @param {string} s */
const cut = (s) => (s.length <= MD_LIMIT ? s : `${s.slice(0, MD_LIMIT - 1)}…`);

/** #1812: the amber and info findings the strip leaves out, counted, so no reading with any finding says all quiet. @param {{ amber?: number, info?: number } | undefined} counts @returns {Line[]} */
function othersLines(counts) {
  const { amber = 0, info = 0 } = counts ?? {};
  const others = [amber && `${amber} amber`, info && `${info} info`].filter(Boolean).join(', ');
  if (!others) return [];
  return [{ text: `${amber ? '🟠' : 'ℹ'} ${others}: the Factory Center's Inbox lists them`, ...(amber ? { color: 'warning' } : { dim: true }) }];
}

/** Two lines, always: what was checked or found, then what is not this deployment's (#1641). @param {any} H @returns {Line[]} */
export function healthLines(H) {
  const elsewhere = H?.ok ? H.checked.filter((/** @type {any} */ c) => c.applies === false).map((/** @type {any} */ c) => c.signal) : null;
  const second = { text: `➖ not this deployment's: ${elsewhere == null ? 'known once health is read' : elsewhere.join(', ') || 'none'}`, dim: true };
  if (!H) return [{ text: 'Health not read yet: it is read with the journal while this pane is open.', dim: true }, second];
  if (H.pending) return [{ text: 'Health: loading, read with the journal now.', dim: true }, second];
  if (!H.ok) return [{ text: `Health could not be read: ${cut(H.error ?? '')}`, color: 'warning' }, second];
  const more = othersLines(H.elsewhere);
  if (H.findings.length) return [...H.findings.map((/** @type {any} */ f) => ({ md: `🔴 ${f.what} · since ${f.since ? hm(f.since) : 'unknown'}${/^https:\/\//.test(f.link ?? '') ? ` · [open](${f.link})` : ''}` })), ...more, second];
  const checked = H.checked.filter((/** @type {any} */ c) => c.ok != null).map((/** @type {any} */ c) => c.signal);
  const unread = H.checked.filter((/** @type {any} */ c) => c.ok == null && c.applies !== false).map((/** @type {any} */ c) => c.signal);
  const said = [`checked ${checked.join(', ') || 'nothing'}`, unread.length && `not read: ${unread.join(', ')}`, hms(H.read_at)?.slice(0, 5)].filter(Boolean).join(' · ');
  if (more.length) return [{ text: `no red · ${said}`, dim: true }, ...more, second];
  return [{ text: `✓ all quiet · ${said}`, color: 'success' }, second];
}

/** #1641: the core's sentence for each queued train. @param {any[]} dispatch @returns {Line[]} */
export const queueLines = (dispatch) => dispatch.map((d) => ({ text: `${d.train == null ? d.says : `Then #${d.train}: ${d.says}`}${d.holds ? `, held by ${d.holds}` : ''}${d.unread ? `, ${d.unread} unread` : ''}`, dim: true }));

/** @param {any} m @param {string | null} error @returns {Line[]} */
export function toolLines(m, error) {
  return [
    m.status_error && { text: `The status could not be read: ${m.status_error}`, color: 'error' },
    m.pending.length && { text: `Loading: ${m.pending.join(', ')}`, dim: true },
    m.failed.length && { text: `Not read: ${m.failed.map((/** @type {any} */ f) => f.tool).join(', ')}`, dim: true },
    error && { text: `The last refresh failed: ${error}`, color: 'warning' },
  ].filter(Boolean);
}

/**
 * #1647 S1: the band's rule (trains-line.mjs staleOf, #1644): a journal read that failed or an old copy of it, or a snapshot
 * nobody wrote for two ticks, is an old reading however fresh the MCP's answer. @param {any} m @param {number} now
 */
export function oldReading(m, now) {
  const journal = (m.sources ?? []).find((/** @type {any} */ s) => s.name === 'journal');
  const at = Date.parse((journal?.ok === false ? journal.read_at : m.snapshot_at) ?? '');
  return journal?.ok === false || journal?.stale === true || !((now - at) / 60_000 <= SNAPSHOT_STALE_MIN);
}

/** The MCP's read, then the snapshot's age once it is an old reading. @param {any} m @param {number} now @returns {Line} */
export function freshLine(m, now) {
  const at = Date.parse(m.fetched_at ?? '');
  if (!Number.isFinite(at)) return { text: '⚠ not read yet', color: 'warning' };
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s > STALE_S) return { text: `⚠ stale: last read ${hms(m.fetched_at)}, ${Math.round(s / 60)} min ago`, color: 'warning' };
  if (!oldReading(m, now)) return { text: `read ${hms(m.fetched_at)} · ${s} s ago`, dim: true };
  const written = Date.parse(m.snapshot_at ?? '');
  const age = Number.isFinite(written) ? `the snapshot written ${hm(m.snapshot_at)}, ${Math.round((now - written) / 60_000)} min ago` : 'the snapshot carries no time';
  return { text: `⚠ old reading: read ${hms(m.fetched_at)}, ${age}`, color: 'warning' };
}

/** @param {any} E @param {Line} l */
function lineOf(E, l) {
  if (l.md != null) return E.Markdown ? E.Markdown({ text: l.md }) : E.Text({ children: l.md });
  return E.Text({ size: 'footnote', dimColor: !!l.dim, ...(l.color ? { color: l.color } : {}), children: l.text || ' ' });
}

/** A way that is not there says why, never a dead link. @param {any} E @param {Way | null | undefined} w @param {string} label @param {string} unread */
export const wayOf = (E, w, label, unread) => (w?.url ? E.Link({ href: w.url, label }) : E.Text({ size: 'footnote', dimColor: true, children: `${label.replace(' ↗', '')}: ${w?.why ?? unread}` }));

/** @param {LinksView} links */
export const unreadOf = (links) => (links.asked && !links.reading && !links.data ? 'train/ops/train-links.mjs could not be read' : 'not read yet');

/** @param {any} E @param {any} t @param {any} d @param {number} cols */
function ribbonOf(E, t, d, cols) {
  const p = d?.progress;
  // #1323: a snapshot written before progress: not read, never 0%.
  if (!p) return [E.Text({ size: 'footnote', dimColor: true, children: 'progress: not read (the snapshot carries none yet: its next write counts it)' })];
  const width = Math.max(180, Math.min(620, cols * 8 - 16));
  const labels = cols >= 56;
  const drawn = E.Svg ? E.Svg({ source: ribbonSvg(p, width, labels), alt: progressLine(p, null), width, height: labels ? 40 : 12, isInteractive: true }) : E.Text({ size: 'footnote', dimColor: true, children: stagesText(p) });
  const beat = d.heartbeat?.line ? [E.Text({ size: 'footnote', dimColor: true, children: `the conductor: “${cut(d.heartbeat.line)}” · ${hm(d.heartbeat.at)}` })] : [];
  const hand = t.liveness?.hand ? [lineOf(E, { text: HAND_RUN, dim: true })] : [];
  return [drawn, E.Text({ children: progressLine(p, t.liveness) }), ...hand, ...beat];
}

/** @param {any} E @param {any} t @param {LinksView} links */
function terminalOf(E, t, links) {
  const attach = links.train === t.n ? links.data?.attach : null;
  const command = attach ? (E.Code ? E.Code({ source: attach, language: 'bash' }) : E.Text({ mono: true, children: attach })) : E.Text({ size: 'footnote', dimColor: true, children: `the attach command: ${links.data?.attach_why ?? unreadOf(links)}` });
  return E.Box({ key: 'terminal', flexDirection: 'column', borderStyle: 'round', borderColor: 'subtle', paddingX: 1, children: [
    E.Text({ size: 'footnote', weight: 'semibold', children: 'Watch the conductor in a terminal' }),
    command,
    E.Text({ size: 'footnote', dimColor: true, children: 'leave with Ctrl+b, then d · or run: tw' }),
  ] });
}

/** @param {any} E @param {any[]} waits @param {number | null} n */
function waitsBox(E, waits, n) {
  const car = (/** @type {any} */ w) => (w.car && (w.wait === 'refused' || w.wait === 'blocked') ? `car #${w.car} ${w.wait}: ` : '');
  const said = (/** @type {any} */ w) => lineOf(E, { md: `• ${w.train === n ? '' : `#${w.train}: `}${car(w)}${cut(String(w.md ?? ''))}${w.action ? ` · ${w.action}` : ''}` });
  return E.Box({ key: 'waits', flexDirection: 'column', borderStyle: 'round', borderColor: 'warning', paddingX: 1, children: [E.Text({ weight: 'semibold', color: 'warning', children: 'Waits for you' }), ...waits.map(said)] });
}

/** @typedef {{ why: string, kept: string | null }} Unread the status's last read that failed, and the good reading kept from it */

/** #2010: no train is shown from a status never read, so a board's closed train never stands in for it. @param {any} views @param {Unread | null | undefined} unread */
const shownTrain = (views, unread) => (unread && views.line.meta.status_error ? null : paneTrain(views.line));

/** @param {Unread} u */
const unreadWhy = (u) => `${cut(u.why)}${u.kept ? ` · the reading of ${hms(u.kept)} is shown` : ''}`;

/** The head says an unread status, so the foot does not say it again. @param {any} m @param {Unread | null | undefined} unread */
const footMeta = (m, unread) => (unread ? { ...m, status_error: null } : m);

/** By the snapshot's own addresses (#2924). @param {any} meta @param {number} n @returns {string | null} */
const issueUrl = (meta, n) => meta.urls?.issue?.replace('{n}', String(n)) ?? null;
/** @param {any} meta @param {number} n */
function issueMd(meta, n) {
  const url = issueUrl(meta, n);
  return url ? `[#${n}](${url})` : `#${n}`;
}

/** #2309: the last tick's reading, or a move to ready's after it (trains-line.mjs freshFor). @param {any} r */
const readNow = (r) => r?.at != null && (r.at === r.last_tick || r.observed === true);

/** #2012: why the signal's reading says nothing of this train, by the status line's rule (trains-line.mjs readyOf). @param {any} r @param {number} n */
function unreadSignal(r, n) {
  if (!r?.last_tick && !readNow(r)) return 'no tick has read it yet';
  if (!readNow(r)) return `the last tick, ${hm(r.last_tick)}, did not read it`;
  if (r.train !== n) return r.train == null ? `it names no train (${r.outcome})` : `it read #${r.train}`;
  return r.first?.kind === 'unread' ? `a condition could not be read: ${cut(String(r.first.text ?? ''))}` : `its outcome is ${r.outcome}`;
}

/** @param {any} first */
const redSaid = (first) => `the signal's first red, ${first.id}: ${cut(String(first.text ?? ''))}${first.until ? ` (until ${hm(first.until)})` : ''}`;

/**
 * A condition only from a red the last tick read of this train, before the dispatcher falls silent (trains-line.mjs stateOf);
 * green never from an old reading (#1644). @param {any} r @param {number} n @param {{ now: number, old: boolean }} o @returns {[string, string]}
 */
function signalSaid(r, n, { now, old }) {
  const silent = now > Date.parse(r?.silent_after ?? '');
  const fresh = !silent && readNow(r) && r.train === n;
  const green = fresh && (r.outcome === 'green' || r.outcome === 'ambulance');
  if (green && !old) return ['🟢', `it starts at the next tick${r.next_tick ? `, ~${hm(r.next_tick)}` : ''}`];
  if (fresh && r.outcome === 'red' && r.first?.id && r.first.kind !== 'unread') return ['⏳', redSaid(r.first)];
  if (silent) return ['❔', `signal unread: the dispatcher is silent since ${hm(r.last_tick)}`];
  return ['❔', `signal unread: ${green ? 'the reading is old' : unreadSignal(r, n)}`];
}

/** #2012: what a draft or ready train waits for, its go first, then the signal's reading of it. @param {any} t @param {any} d @param {any} views @param {{ now: number, old: boolean }} o @returns {Line} */
function nextLine(t, d, views, o) {
  const on = `Next for ${issueMd(views.line.meta, t.n)}`;
  if (!t.go_all) return { md: `👉 ${on}: your go, tick its go boxes${d?.go_of ? ` (${d.go_ticked} of ${d.go_of} ticked)` : ''}` };
  if (t.state === 'draft') return { md: `👉 ${on}: its State line still reads draft, and the signal starts a ready train only` };
  const [icon, said] = signalSaid(views.line.signal?.reading, t.n, o);
  return { md: `${icon} ${on}: ${said}` };
}

/** #2012: other trains' open manual steps, drawn in the head while nothing rides or has arrived. @param {any} views @param {any} t */
const headSteps = (views, t) => (t?.state === 'running' || t?.state === 'arrived' ? [] : (views.line.manual ?? []).filter((/** @type {any} */ s) => s.train !== t?.n));

/** @param {any} s @param {any} meta @returns {Line} */
function stepLine(s, meta) {
  const url = issueUrl(meta, s.issue);
  return { md: `🔨 #${s.train}${s.id ? ` · **${s.id}**` : ''} ${cut(String(s.md ?? ''))}${url ? ` · [#${s.issue} ↗](${url})` : ''}` };
}

/** #2012: where the band and the pane live, and when the band is gone. */
export const IDLE_TIP = "The band above the prompt shows only while this product has a train formed, riding, or arrived with manual steps open. The band, this pane and the status line live in the product's sessions, not the conductor's: Remote Control does not carry them.";

/** #2210: a failed activation whole, a line per item and each command as code, with or without a train. @param {any} E @param {any} a */
function stopBox(E, a) {
  const code = (/** @type {string} */ c) => (E.Code ? E.Code({ source: c, language: 'bash' }) : E.Text({ mono: true, children: c }));
  const head = `The activation of ${a.version ?? 'the new release'} failed at its step ${a.step ?? 'unknown'}${a.train ? `: #${a.train} runs on the release before` : ''}`;
  return E.Box({ key: 'activation', flexDirection: 'column', borderStyle: 'round', borderColor: 'error', paddingX: 1, children: [
    E.Text({ weight: 'semibold', color: 'error', children: head }),
    ...(a.lines ?? []).map((/** @type {string} */ l) => E.Text({ size: 'footnote', children: l })),
    ...(a.commands ?? []).map(code),
    E.Text({ size: 'footnote', dimColor: true, children: 'Do what each line says; the next tick tries again.' }),
  ] });
}

/** No train: UNREAD while the status has not read, a failed activation, the other trains' manual steps, else IDLE with the tip. @param {any} E @param {{ title: any, badge: (b: [string, string]) => any, row: (c: any[]) => any, said: any[], steps: any[], unread: boolean, stop: boolean }} o */
function emptyHead(E, { title, badge, row, said, steps, unread, stop }) {
  if (unread) return [row([title, badge(['UNREAD', 'warning'])]), ...said, ...steps];
  if (stop) return [row([title, badge(['ACTIVATION FAILED', 'error'])]), ...steps];
  if (steps.length) return [row([title, badge(['MANUAL STEPS', 'warning'])]), ...steps];
  return [row([title, badge(['IDLE', 'inactive'])]), E.Text({ size: 'footnote', dimColor: true, children: 'No train is formed, riding or arrived.' }), E.Text({ size: 'footnote', dimColor: true, children: IDLE_TIP })];
}

/** #1644: an old reading never reads green; #2010: a status not read reads UNREAD, never IDLE. @param {any} E @param {any} views @param {any} t @param {{ cols: number, now: number, old: boolean, unread: Unread | null | undefined }} o */
function headOf(E, views, t, { cols, now, old, unread }) {
  const m = views.line.meta;
  const badge = (/** @type {[string, string]} */ [text, color]) => E.Text({ size: 'caption', weight: 'semibold', color: 'inverseText', backgroundColor: old && color === 'success' ? 'inactive' : color, children: ` ${text} ` });
  const row = (/** @type {any[]} */ children) => E.Box({ flexDirection: 'row', gap: 'sm', alignItems: 'center', flexWrap: 'wrap', children });
  const said = unread ? [E.Text({ size: 'footnote', color: 'warning', children: `The status could not be read: ${unreadWhy(unread)}` })] : [];
  const unreadBadge = /** @type {[string, string]} */ (['UNREAD', 'warning']);
  const steps = headSteps(views, t).map((/** @type {any} */ s) => lineOf(E, stepLine(s, m)));
  if (!t) return emptyHead(E, { title: E.Text({ size: 'title', weight: 'bold', children: `🚅 ${m.system_name ?? m.repo ?? 'Rational Trains'}` }), badge, row, said, steps, unread: !!unread, stop: Boolean(m.activation) });
  const d = views.details[t.n];
  const body = t.state === 'closed' ? [E.Text({ size: 'footnote', dimColor: true, children: `#${t.n} closed · nothing rides` })] : ribbonOf(E, t, d, cols);
  return [
    row([E.Text({ size: 'title', weight: 'bold', children: `${t.icon} #${t.n}${t.name ? ` ${t.name}` : ''}` }), badge(unread ? unreadBadge : badgeOf(t, d, waitsOf(views.triage)))]),
    ...said,
    E.Text({ size: 'footnote', dimColor: true, children: subOf(t, d) }),
    ...(t.state === 'draft' || t.state === 'ready' ? [lineOf(E, nextLine(t, d, views, { now, old }))] : []),
    ...body,
    ...steps,
  ];
}

/** #2310: each arrival's congratulation stands until seen, one record per deployment and train for the band and the pane. @param {string} deployment @param {number} train */
const cheerKey = (deployment, train) => `cheer:${deployment}:${train}`;
/** @typedef {{ deployment: string | null, arrivals: any[], seen: Set<string> }} Cheers */
/** @type {WeakMap<object, Cheers>} */
const CHEERS = new WeakMap();

/** The hub the band and the pane share carries their one list. @param {object} hub @returns {Cheers} */
export function cheersOf(hub) {
  if (!CHEERS.has(hub)) CHEERS.set(hub, { deployment: null, arrivals: [], seen: new Set() });
  return /** @type {Cheers} */ (CHEERS.get(hub));
}

/** A read never acknowledges: only Seen writes the record. @param {any} $ @param {object} hub @param {string | null} cwd */
export async function readCheers($, hub, cwd) {
  const got = cwd ? await nodeJson($, [`${$.plugin.root}/train/watch/trains-line.mjs`, '--arrivals', cwd], 10_000) : null;
  const c = cheersOf(hub);
  const arrivals = got && Array.isArray(got.arrivals) ? got.arrivals : [];
  const seen = await Promise.all(arrivals.map((/** @type {any} */ a) => $.store.get(cheerKey(got.deployment, a.train))));
  Object.assign(c, { deployment: got?.deployment ?? null, arrivals: arrivals.filter((/** @type {any} */ a, /** @type {number} */ i) => !seen[i] && !c.seen.has(cheerKey(got.deployment, a.train))) });
  $.ui.invalidate('ui.render');
}

/** @param {any} $ @param {object} hub @param {number} train */
export async function seeCheer($, hub, train) {
  const c = cheersOf(hub);
  if (c.deployment == null) return;
  const key = cheerKey(c.deployment, train);
  c.seen.add(key);
  c.arrivals = c.arrivals.filter((a) => a.train !== train);
  $.ui.invalidate('ui.render');
  await $.store.set(key, true);
}

/** @param {any} $ @param {any} E @param {object} hub */
export function cheerRows($, E, hub) {
  // #2547: past an import, Claude Code follows $ into a function declaration only.
  return cheersOf(hub).arrivals.map((a) =>
    E.Box({ key: `cheer-${a.train}`, flexDirection: 'row', gap: 'sm', alignItems: 'center', flexWrap: 'nowrap', children: [
      E.Text({ weight: 'semibold', wrap: 'truncate-end', children: `🎉 Congratulations: ${a.title}${a.version ? ` v${a.version}` : ''} arrived` }),
      E.Button({ key: `seen-${a.train}`, label: 'Seen', onPress: () => void seeCheer($, hub, a.train).catch(() => undefined) }),
    ] }));
}

/** The star, then the terminal while the train runs. @param {any} E @param {any} t @param {LinksView} links @param {any} star */
const topOf = (E, t, links, star) => [...(star ? [star] : []), ...(t?.state === 'running' ? [terminalOf(E, t, links)] : [])];

/**
 * The train pane, top to bottom: the title, the ribbon, the links, the star, the terminal, what waits, the cars, the queue, health,
 * a new version, freshness, the versions line.
 * @param {any} $ @param {any} E @param {{ views: any, cols: number, now: number, error: string | null, hub: import('./ui-kit.mjs').Hub, links: LinksView, bell?: any, release?: any, star?: any, unread?: Unread | null }} o
 */
export function trainPane($, E, { views, cols, now, error, hub, links, bell = null, release = null, star, unread }) {
  const t = shownTrain(views, unread);
  const m = views.line.meta;
  const inHead = new Set(headSteps(views, t).map((/** @type {any} */ s) => s.id).filter(Boolean));
  const waits = waitsOf(views.triage).filter((w) => !(w.wait === 'manual' && inHead.has(w.step_id)));
  const ways = [factoryOf($, E, hub), ...(t ? [wayOf(E, links.train === t.n ? links.data?.issue : null, `Train #${t.n} ↗`, unreadOf(links)), wayOf(E, links.data?.guard, 'Train Guard ↗', unreadOf(links))] : [])];
  return E.Box({ flexDirection: 'column', gap: 'sm', paddingX: 1, children: [
    ...headOf(E, views, t, { cols, now, old: oldReading(m, now), unread }),
    ...cheerRows($, E, hub),
    ...(m.activation ? [stopBox(E, m.activation)] : []),
    E.Box({ key: 'links', flexDirection: 'row', gap: 'md', flexWrap: 'wrap', children: ways }),
    ...topOf(E, t, links, star),
    ...(waits.length ? [waitsBox(E, waits, t?.n ?? null)] : []),
    ...(t && t.state !== 'closed' ? carsBlock($, E, views.details[t.n], { cols, issueUrl: links.train === t.n ? links.data?.issue?.url : null, hub }) : []),
    ...queueLines(views.line.signal.dispatch).map((l) => lineOf(E, l)),
    E.Box({ key: 'health', flexDirection: 'column', children: healthLines(views.health).map((l) => lineOf(E, l)) }),
    ...(release ? [release] : []),
    ...(bell ? [bell] : []),
    ...toolLines(footMeta(m, unread), error).map((l) => lineOf(E, l)),
    lineOf(E, freshLine(m, now)),
    E.Text({ size: 'footnote', mono: true, dimColor: true, wrap: 'truncate-end', children: m.versions?.line ?? 'versions: the snapshot carries no versions line yet' }),
  ] });
}

/**
 * The train's ways (train/ops/train-links.mjs) once per train, the deployment's alone with none, again after a failed read;
 * the hub's key from it where the band has given none. @param {any} $ @param {{ links: LinksView, hub: import('./ui-kit.mjs').Hub }} view @param {number | null} n @param {number} now
 */
export async function readLinks($, { links, hub }, n, now) {
  if (links.reading || (links.asked && links.train === n && (links.data || now - links.at < LINKS_RETRY_MS))) return;
  // #1647 C1: another train's ways are never drawn under this one's name while its own are read.
  Object.assign(links, { reading: true, asked: true, at: now, ...(links.train === n ? {} : { train: n, data: null }) });
  try {
    const data = await nodeJson($, [`${$.plugin.root}/train/ops/train-links.mjs`, ...(n == null ? [] : ['--train', String(n)])], 30_000);
    links.data = data && typeof data === 'object' && typeof data.deployment === 'string' ? data : null;
    if (links.data && hub.key == null) Object.assign(hub, { key: links.data.deployment, checkout: links.data.checkout });
  } finally {
    links.reading = false;
    $.ui.invalidate('ui.render');
  }
}

/** Once a minute while drawn, band or none, so the pane's Factory Center link never outlives its hub. @param {any} $ @param {{ links: LinksView, hub: import('./ui-kit.mjs').Hub }} view @param {number} now */
export async function keepHub($, { links, hub }, now) {
  if (hub.key == null || hub.starting || (links.hubAt != null && now - links.hubAt < HUB_EVERY_MS)) return;
  links.hubAt = now;
  await readHub($, hub);
}

/** #1651: the machine's level, read once a minute while drawn (a failed read too), so a change made elsewhere shows. @param {any} $ @param {Bell} bell @param {number} now */
export async function readBell($, bell, now) {
  if (bell.reading || (bell.at && now - bell.at < HUB_EVERY_MS)) return;
  const pressed = bell.presses;
  Object.assign(bell, { reading: true, at: now });
  try {
    const ui = await nodeJson($, [`${$.plugin.root}/train/watch/ui-settings.mjs`, '--json'], 10_000);
    if (pressed === bell.presses && LEVELS.includes(ui?.notifications)) bell.level = ui.notifications;
  } finally {
    bell.reading = false;
    $.ui.invalidate('ui.render');
  }
}

/** The switch writes the setting the next push reads; a write that fails says so and keeps the level shown. @param {any} $ @param {Bell} bell @param {string} level @param {number} press */
async function writeBell($, bell, level, press) {
  const ui = await nodeJson($, [`${$.plugin.root}/train/watch/ui-settings.mjs`, '--notifications', level, '--json'], 10_000);
  if (press !== bell.presses) return;
  if (ui?.notifications === level) Object.assign(bell, { level, at: await $.clock.now(), unwritten: null });
  else bell.unwritten = level;
  $.ui.invalidate('ui.render');
}

/** Presses write one at a time, in their order, so the file keeps the last. @param {any} $ @param {Bell} bell @param {string} level */
export function pressBell($, bell, level) {
  const press = (bell.presses += 1);
  bell.writes = bell.writes.then(() => writeBell($, bell, level, press)).catch(() => undefined);
  return bell.writes;
}

/** A script's JSON into its slot, read once a minute while drawn (a failed read too). @param {any} $ @param {Release | Star} slot @param {number} now @param {{ script: string, ms: number }} run */
async function readEvery($, slot, now, { script, ms }) {
  if (slot.reading || (slot.at && now - slot.at < HUB_EVERY_MS)) return;
  Object.assign(slot, { reading: true, at: now });
  try {
    const r = await nodeJson($, [`${$.plugin.root}/${script}`, '--json'], ms);
    if (r) slot.data = r;
  } finally {
    slot.reading = false;
    $.ui.invalidate('ui.render');
  }
}

/** #1654: a press stars the system's repository through the person's own tool for its host, then thanks for a few seconds, and the block is gone. @param {any} $ @param {Star} star */
export async function pressStar($, star) {
  const repo = String(star.data?.repo ?? '');
  if (star.pressing || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
  Object.assign(star, { pressing: true, failed: null });
  $.ui.invalidate('ui.render');
  try {
    const argv = argvOf(sourceRepo(repo)).star;
    const run = await $.process.run([...argv], { timeoutMs: 30_000 });
    if (run.exitCode !== 0) {
      star.failed = cut(String(run.stderr ?? '').trim()) || `${argv[0]} exited ${run.exitCode}`;
      return;
    }
    star.thanked = true;
    $.ui.invalidate('ui.render');
    void nodeJson($, [`${$.plugin.root}/${STAR_SCRIPT}`, '--json', '--now'], STAR_READ_MS).then((r) => r && (star.data = r));
    await $.clock.sleep(THANKS_MS);
    star.gone = true;
  } catch (e) {
    star.failed = cut(String(/** @type {any} */ (e)?.message ?? e));
  } finally {
    star.pressing = false;
    $.ui.invalidate('ui.render');
  }
}

/** Only where the Factory Center shows its Star pill (core/star.mjs), or a link where gh is missing or signed out. @param {any} d @param {any} health @returns {{ press: boolean, url: string } | null} */
export function starAsk(d, health) {
  const v = { ...starView({ star: d }), red: !!(health?.ok && health.findings.length) };
  if (!v.url || v.red) return null;
  if (starPill(v, false) === 'star') return { press: d.gh !== false, url: v.url };
  return d.state === 'unknown' && d.gh === false ? { press: false, url: v.url } : null;
}

/** At the top, centred, no frame (screenshot 29 is the frame rejected). @param {any} $ @param {any} E @param {Star} star @param {any} health */
export function starBox($, E, star, health) {
  const box = (/** @type {any[]} */ children) => E.Box({ key: 'star', flexDirection: 'column', alignItems: 'center', gap: 'xs', children });
  if (star.gone) return null;
  if (star.thanked) return box([E.Text({ weight: 'semibold', color: 'warning', children: '⭐ Thank you!' })]);
  const ask = starAsk(star.data, health);
  if (!ask) return null;
  const press = E.Button({ key: 'star-press', label: star.pressing ? '⭐ Starring…' : STAR_LABEL, variant: 'secondary', onPress: () => void pressStar($, star).catch(() => undefined) });
  const failed = star.failed ? [E.Text({ size: 'footnote', color: 'warning', children: `Not starred: ${star.failed}` })] : [];
  return box([ask.press ? press : E.Link({ href: ask.url, label: STAR_LABEL }), E.Text({ size: 'footnote', dimColor: true, children: 'everything runs without it, though' }), ...failed]);
}

/** #2674: the installed release a deployment is not on yet, and the way to its upgrade screen; `outside` is the plugin's release's, so it is said of a deployment on that one alone. @param {any} E @param {any} r @param {{ here: string, href: string | null }} o */
function readyBox(E, r, { here, href }) {
  const same = r.latest === r.ready;
  return E.Box({ key: 'release', flexDirection: 'column', borderStyle: 'round', borderColor: 'subtle', paddingX: 1, children: [
    E.Text({ weight: 'semibold', children: `⬆ Rational Trains ${r.ready} ready · this deployment runs ${here}` }),
    ...(same && r.summary ? [E.Text({ size: 'footnote', children: r.summary })] : []),
    ...(same && r.outside && here === r.running ? [E.Text({ size: 'footnote', color: 'warning', children: `⚠ ${r.outside}` })] : []),
    E.Text({ size: 'footnote', dimColor: true, children: 'It is on this machine; trains keep running, update between trains' }),
    ...(same && r.whatsNew ? [E.Link({ href: r.whatsNew, label: "What's new ↗" })] : []),
    href ? E.Link({ href: `${href}#upgrade`, label: 'Open the upgrade screen ↗' }) : E.Text({ size: 'footnote', dimColor: true, children: 'To update: the upgrade screen of the Factory Center, once it runs' }),
  ] });
}

/** `⬆ Rational Trains 0.7.38 is available · you run 0.7.37`. @param {any} E @param {any} r */
function availableBox(E, r) {
  const whatsNew = r.whatsNew ? E.Link({ href: r.whatsNew, label: "What's new ↗" }) : E.Text({ size: 'footnote', dimColor: true, children: "What's new: the marketplace is not on GitHub, so its changelog is not linked" });
  const update = r.update ? (E.Code ? E.Code({ source: r.update, language: 'bash' }) : E.Text({ mono: true, children: r.update })) : E.Text({ size: 'footnote', dimColor: true, children: `To update: the product pins it at ${r.pinned}, and its copy refresh moves it` });
  return E.Box({ key: 'release', flexDirection: 'column', borderStyle: 'round', borderColor: 'subtle', paddingX: 1, children: [
    E.Text({ weight: 'semibold', children: `⬆ Rational Trains ${r.latest} is available · you run ${r.running}` }),
    E.Text({ size: 'footnote', ...(r.summary ? {} : { dimColor: true }), children: r.summary ?? 'what is in it could not be read' }),
    ...(r.outside ? [E.Text({ size: 'footnote', color: 'warning', children: `⚠ ${r.outside}` })] : []),
    E.Text({ size: 'footnote', dimColor: true, children: 'Trains keep running; update between trains' }),
    whatsNew,
    update,
    ...(r.update ? [E.Text({ size: 'footnote', dimColor: true, children: 'then restart Claude' })] : []),
  ] });
}

const reaches = (/** @type {unknown} */ here, /** @type {unknown} */ v) => isRelease(here) && isRelease(v) && compareReleases(here, v) >= 0;

/**
 * Only for a newer release; offline or current, nothing. Once it is installed here it is ready, or nothing where the deployment
 * (`own`, its copy's release) is on it (#2674). @param {any} E @param {Release} rel @param {{ own?: string | null, hub?: import('./ui-kit.mjs').Hub | null }} [o]
 */
export function releaseBox(E, rel, { own = null, hub = null } = {}) {
  const r = rel.data;
  const here = own ?? r?.running;
  if (r?.ready && isRelease(here) && !reaches(here, r.ready)) return readyBox(E, r, { here, href: hub && hubHref(hub) });
  const onIt = r?.ready && reaches(here, r.latest);
  return r?.state === 'newer' && !onIt ? availableBox(E, r) : null;
}

/** `🔔 Notifications: important / all / off` at the pane's foot, always, `🔕` when off (#1651). @param {any} $ @param {any} E @param {Bell} bell */
export function bellRow($, E, bell) {
  const button = (/** @type {string} */ level) => E.Button({ key: `bell-${level}`, label: level, variant: bell.level === level ? 'primary' : 'secondary', onPress: () => void pressBell($, bell, level) });
  const said = bell.unwritten ? [E.Text({ size: 'footnote', color: 'warning', children: `not written: ${bell.unwritten}` })] : bell.level == null ? [E.Text({ size: 'footnote', dimColor: true, children: 'not read yet' })] : [];
  return E.Box({ key: 'bell', flexDirection: 'row', gap: 'sm', alignItems: 'center', flexWrap: 'wrap', children: [E.Text({ size: 'footnote', children: `${bell.level === 'off' ? '🔕' : '🔔'} Notifications:` }), ...LEVELS.map(button), ...said] });
}

/** #2010: the CLI's text in place of an answer above its limit, the answer itself saved to a file the pane cannot read. */
const TOO_LARGE = /\(([\d,]+) (characters|tokens)\) exceeds maximum allowed tokens/;
/** The tools the pane asks for its light answer (#2010): on a real product their whole answers are over the plugin call's limit. */
const LIGHT = new Set(['status', 'board', 'train_figures']);

/** The shape node/mcp-client.mjs hands the core. @param {any} r */
export function answerOf(r) {
  const text = r?.content?.find((/** @type {any} */ b) => b.type === 'text')?.text;
  if (r?.isError) return { ok: false, error: text ?? 'error' };
  if (r?.structuredContent != null) return { ok: true, data: r.structuredContent };
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    const large = TOO_LARGE.exec(String(text ?? ''));
    return { ok: false, error: large ? `too large for the plugin's call: ${large[1]} ${large[2]}` : 'the answer is not JSON' };
  }
}

/** #2010: the light board's cars back in the board's shape (train/status/board-view.mjs lightBoard); a whole board as it is. @param {any} board */
function widenBoard(board) {
  if (!board?.pane) return board;
  const { pane, ...rest } = board;
  const car = (/** @type {any} */ { values, why, ...c }) => ({
    ...c,
    values: Object.fromEntries(pane.fields.map((/** @type {string} */ f, /** @type {number} */ i) => [f, values[i]])),
    why: Object.fromEntries(pane.fields.flatMap((/** @type {string} */ f, /** @type {number} */ i) => (why[i] == null ? [] : [[f, pane.reasons[why[i]]]]))),
  });
  return { ...rest, trains: board.trains.map((/** @type {any} */ t) => ({ ...t, cars: t.cars.map(car) })) };
}

/** @param {string} name @param {any} got */
function widened(name, got) {
  if (!got.ok) return got;
  if (name === 'board') return { ...got, data: widenBoard(got.data) };
  return name === 'train_figures' && got.data?.board ? { ...got, data: { ...got.data, board: widenBoard(got.data.board) } } : got;
}

/** #2255: the light status carries the cars of the train the pane shows, `shown()`, alone. @param {string} name @param {any} args @param {number | null} shown */
const lightArgs = (name, args, shown) => (!LIGHT.has(name) ? args : { ...args, light: true, ...(name === 'status' && shown != null && { train: shown }) });

/** @param {any} $ @param {string} server @param {() => number | null} [shown] */
const toolOf = ($, server, shown = () => null) => async (/** @type {string} */ name, args = {}) => {
  const t0 = Date.now();
  try {
    return { ...widened(name, answerOf(await $.mcp.call(server, name, lightArgs(name, args, shown())))), ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, error: String(/** @type {any} */ (e)?.message ?? e), ms: Date.now() - t0 };
  }
};

/** A heavy patch, and each part as it arrives, merge into whatever record is current then, as the server's do. @param {any} $ @param {any} s @param {any} callTool @param {any} raw */
async function heavyRead($, s, callTool, raw) {
  const onPart = (/** @type {any} */ part) => {
    s.raw = mergeHeavy(s.raw, part);
    $.ui.invalidate('ui.render');
  };
  try {
    const patch = await refreshHeavy(callTool, raw, { onPart });
    s.raw = mergeHeavy(s.raw, patch);
  } catch (e) {
    s.error = String(/** @type {any} */ (e)?.message ?? e);
    failPending(s.raw, `the journal read failed: ${s.error}`);
  } finally {
    s.heavy = false;
    $.ui.invalidate('ui.render');
  }
}

/** @param {any} s */
function stop(s) {
  s.timer?.cancel();
  s.fresh?.cancel();
  Object.assign(s, { timer: null, fresh: null });
}

/**
 * #2010: a status that did not read keeps the last good one, as the heavy parts keep theirs, and says why for the head.
 * @param {any} raw @param {any} prev @returns {{ why: string, kept: string | null } | null}
 */
function keptStatus(raw, prev) {
  const got = raw.calls.status;
  if (got?.ok) return null;
  const good = prev?.calls?.status;
  if (good?.ok) raw.calls.status = { ...good, kept_from: good.kept_from ?? prev.fetched_at };
  return { why: got?.error ?? 'no answer', kept: good?.ok ? raw.calls.status.kept_from : null };
}

/**
 * #2255: the train the pane shows next asks for its cars; one the status carried head-only (the first read, a new train)
 * is asked for again at once, and a failed second read keeps the first.
 * @param {any} s @param {(name: string, args?: any) => Promise<any>} callTool
 */
async function shownCars(s, callTool) {
  if (!s.raw.calls.status?.ok) return;
  const shown = paneTrain(lineView(s.raw));
  s.train = shown?.n ?? null;
  if (!shown?.cars_unread) return;
  const again = await callTool('status');
  if (again.ok) s.raw.calls.status = again;
}

/** The journal is read only while the pane is drawn (#1275). @param {any} $ @param {any} s */
async function tick($, s) {
  if (s.busy) return;
  s.busy = true;
  try {
    const panes = (await $.ui.panes()).filter((/** @type {any} */ p) => p.id === PANE);
    if (!panes.length) stop(s);
    s.unplaced = !panes.some((/** @type {any} */ p) => p.isPlaced);
    if (s.unplaced) return;
    s.at = await $.clock.now();
    const up = await $.mcp.connect(SERVER);
    if (!up.isConnected) throw new Error(up.message);
    const callTool = toolOf($, up.server, () => s.train);
    const prev = s.raw;
    s.raw = await refreshQuick(callTool, prev, { now: s.at, reads: PANE_READS });
    await shownCars(s, callTool);
    s.unread = keptStatus(s.raw, prev);
    s.error = null;
    if (s.raw.heavy_due && !s.heavy) {
      s.heavy = true;
      void heavyRead($, s, callTool, s.raw).catch(() => undefined);
    }
  } catch (e) {
    s.error = String(/** @type {any} */ (e)?.message ?? e);
  } finally {
    s.busy = false;
    $.ui.invalidate('ui.render');
  }
}

/** #2422: the shown train's figures alone; a closed one draws none. @param {any} raw */
const figuredTrain = (raw) => {
  const t = paneTrain(lineView(raw));
  return t && t.state !== 'closed' ? t.n : null;
};
/** @type {import('../train/ops/core/refresh.mjs').Reads} */
const PANE_READS = Object.freeze({ tools: PANE_TOOLS, shown: figuredTrain });

/** A reload drops the timers, not the pane; the second only redraws, so the read's age counts on between ticks. @param {any} $ @param {any} s */
function keepFresh($, s) {
  if (s.timer) return;
  s.timer = $.clock.every(TICK_MS, () => void tick($, s));
  s.fresh = $.clock.every(FRESH_MS, () => $.ui.invalidate('ui.render'));
  void tick($, s);
}

/** #1650: one remembered pane per folder the session runs in, never another repository's. @param {any} $ */
async function keptKey($) {
  return `pane:${await $.session.cwd()}`;
}

/** #1650: the open pane outlives the session's process; `tab` stays in the record an older plugin reads. @param {any} $ @param {any} s */
function keepPane($, s) {
  s.kept = true;
  // #1731: a -p run opens no pane in the next interactive session.
  if (s.headless) return;
  void keptKey($).then((key) => $.store.set(key, { tab: 'train' })).catch(() => undefined);
}

/** #1649: every way in opens the one pane. @param {any} $ @param {any} s */
async function openPane($, s) {
  keepPane($, s);
  const placed = await $.ui.open({ id: PANE, title: TITLE });
  keepFresh($, s);
  $.ui.invalidate('ui.render');
  return { text: placed.isPlaced ? 'The Train pane is open.' : `The Train pane waits: ${placed.reason}` };
}

/** #1646: the terminal's Svg draws an empty Box, so a terminal draws the text twin. @param {any} $ @param {any} e */
const surfaceOf = ($, e) => (e.surface === 'terminal' ? { ...$.ui.resolve(e), Svg: undefined } : $.ui.resolve(e));

/** The train's ways are read once it is known, beside the drawing. @param {any} $ @param {any} E @param {{ views: any, cols: number, s: any, hub: import('./ui-kit.mjs').Hub, links: LinksView }} o */
async function paneTree($, E, { views, cols, s, hub, links }) {
  const now = await $.clock.now();
  const t = shownTrain(views, s.unread);
  void readLinks($, { links, hub }, t?.n ?? null, now).catch(() => undefined);
  void keepHub($, { links, hub }, now).catch(() => undefined);
  void readBell($, s.bell, now).catch(() => undefined);
  void readEvery($, s.release, now, { script: 'train/watch/release-check.mjs', ms: 20_000 }).catch(() => undefined);
  void readEvery($, s.star, now, { script: STAR_SCRIPT, ms: STAR_READ_MS }).catch(() => undefined);
  return trainPane($, E, { views, cols, now, error: s.error, unread: s.unread, hub, links, bell: bellRow($, E, s.bell), release: releaseBox(E, s.release, { own: views.line.meta.versions?.rt, hub }), star: starBox($, E, s.star, views.health) });
}

/** @param {any} $ @param {any} e @param {any} s @param {(E: any, views: any, cols: number) => any} treeOf */
async function drawPane($, e, s, treeOf) {
  const E = surfaceOf($, e);
  keepFresh($, s);
  // #1650: placed again, or drawn after a sleep that held the timer, reads now, never at the next tick.
  if (s.unplaced || (await $.clock.now()) - s.at > TICK_MS + FRESH_MS) void tick($, s);
  if (!s.kept) keepPane($, s);
  if (!s.raw) return E.Text({ dimColor: true, children: s.error ? `The status MCP could not be read: ${s.error}` : 'Reading the status MCP…' });
  return treeOf(E, allViews(s.raw), e.props?.bodyColumns ?? e.viewport?.columns ?? 80);
}

/** #1649 #2422: a Telemetry pane left open closes and opens Train; a refused close is said, and tried once only. @param {any} $ @param {any} e @param {any} s */
function retire($, e, s) {
  if (!s.retired && !s.retiring && s.retireError == null) {
    s.retiring = true;
    void $.ui
      .close({ id: TELEMETRY })
      .then(() => {
        s.retired = true;
        return openPane($, s);
      })
      .catch((/** @type {any} */ err) => {
        if (!s.retired) s.retireError = cut(String(err?.message ?? err));
      })
      .finally(() => {
        s.retiring = false;
        $.ui.invalidate('ui.render');
      });
  }
  const text = s.retireError == null ? "The telemetry is in the Factory Center now; the Train pane opens in this pane's place." : `This Telemetry pane could not be closed (${s.retireError}): close it, and open /trains-dispatcher`;
  return surfaceOf($, e).Text({ dimColor: s.retireError == null, ...(s.retireError == null ? {} : { color: 'warning' }), children: text });
}

/** The pane's own state: its read, its timers, whether it is remembered. */
export const paneView = () => ({ raw: null, train: /** @type {number | null} */ (null), unread: null, busy: false, heavy: false, timer: null, fresh: null, error: null, retired: false, retiring: false, retireError: null, headless: false, at: 0, unplaced: false, kept: false, release: /** @type {Release} */ ({ data: null, at: 0, reading: false }), star: /** @type {Star} */ ({ data: null, at: 0, reading: false, pressing: false, thanked: false, gone: false, failed: null }), bell: /** @type {Bell} */ ({ level: null, at: 0, reading: false, unwritten: null, presses: 0, writes: Promise.resolve() }) });

/** #1650: a new process opens the pane its last one left open; a reload finds it still open. @param {any} $ @param {any} s @param {{ isInteractive?: boolean }} e */
export async function reopenPane($, s, e) {
  if (!e.isInteractive) return;
  const tab = /** @type {any} */ (await $.store.get(await keptKey($)))?.tab;
  if (!KEPT_TABS.includes(tab)) return;
  if (!(await $.ui.panes()).some((/** @type {any} */ p) => p.id === PANE)) await openPane($, s);
}

/** @param {(event: string, ...hook: any[]) => unknown} on @param {import('./ui-kit.mjs').Hub} hub the band's, so both draw one Factory Center link @param {any} s */
export function registerPane(on, hub, s) {
  const links = linksView();
  on('command.run', { command: PANE }, async (/** @type {any} */ $) => openPane($, s));
  on('ui.render', { component: 'Pane', requestId: PANE }, async (/** @type {any} */ $, /** @type {any} */ e) => drawPane($, e, s, (E, views, cols) => paneTree($, E, { views, cols, s, hub, links })));
  on('ui.render', { component: 'Pane', requestId: TELEMETRY }, (/** @type {any} */ $, /** @type {any} */ e) => retire($, e, s));
  on('ui.close', { id: PANE }, (/** @type {any} */ $, /** @type {any} */ e, /** @type {(e: any) => Promise<unknown>} */ next) => {
    if (e.origin?.kind !== 'person') return next(e);
    s.kept = false;
    void keptKey($).then((key) => $.store.delete(key)).catch(() => undefined);
    return next(e);
  });
}

/** @param {any} $ */
export async function paneCommand($) {
  await $.command.register({ name: PANE, description: "Open the train pane beside the chat: this product's train, its stages and links, the conductor's terminal, what waits for you, health; the telemetry is the Factory Center's" });
}
