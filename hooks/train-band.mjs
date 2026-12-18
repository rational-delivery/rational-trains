import { cheerRows, cheersOf, PANE, readCheers } from './train-pane.mjs';
import { esc, factoryOf, hubView, nodeJson, readHub, tag } from './ui-kit.mjs';

/** @typedef {{ glyph: string, tip: string }} Mark */
/** @typedef {{ deployment: string, checkout: string, train: number | null, title: string, version: string | null, where: string, badge: { text: string, color: string }, marks: Mark[], tip: string, stale: boolean }} Band */
/** @typedef {{ cwd: string | null, band: Band | null, hub: import('./ui-kit.mjs').Hub }} BandView */

/** @param {import('./ui-kit.mjs').Hub} [hub] shared with the train pane @returns {BandView} */
export const bandView = (hub = hubView()) => ({ cwd: null, band: null, hub });

/** The product's train (trains-line.mjs, the line's own reader), then its Factory Center link (#1643). @param {any} $ @param {BandView} view */
export async function readBand($, view) {
  const band = view.cwd ? await nodeJson($, [`${$.plugin.root}/train/watch/trains-line.mjs`, '--band', view.cwd], 10_000) : null;
  view.band = band && typeof band === 'object' && typeof band.title === 'string' ? band : null;
  $.ui.invalidate('ui.render');
  // #2310: beside the hub's read, never before it: a slow arrivals read holds no link.
  const cheers = readCheers($, view.hub, view.cwd).catch(() => undefined);
  if (!view.band) return void (await cheers);
  // #1731: another deployment's band never shows the last one's link while its own is read.
  if (view.hub.key !== view.band.deployment) Object.assign(view.hub, { link: hubView().link, failed: null });
  Object.assign(view.hub, { key: view.band.deployment, checkout: view.band.checkout });
  await readHub($, view.hub);
}

/** @param {number} width @param {string} tip @param {string} [glyph] */
const tipSvg = (width, tip, glyph = '') =>
  tag('svg', { xmlns: 'http://www.w3.org/2000/svg', width, height: 20, viewBox: `0 0 ${width} 20` }, [
    tag('title', {}, esc(tip)),
    tag('rect', { width, height: 20, fill: 'transparent' }),
    glyph ? tag('text', { x: width / 2, y: 15, 'text-anchor': 'middle', 'font-size': 14 }, esc(glyph)) : '',
  ].join(''));

/** The spike's measure: about 8.2 px a character of the name, an emoji's included. @param {string} text */
const nameWidth = (text) => Math.round([...text].length * 8.2 + 8);

/** A real tooltip needs an interactive Svg with its own size (150 px tall without one); a surface without Svg draws the glyph. @param {any} E @param {Mark} m */
const markOf = (E, m) => (E.Svg ? E.Svg({ source: tipSvg(22, m.tip, m.glyph), alt: m.tip, width: 22, height: 20, isInteractive: true }) : E.Text({ children: m.glyph }));

/** @param {any} E @param {string} name @param {string} tip */
function nameOf(E, name, tip) {
  const text = E.Text({ weight: 'semibold', wrap: 'truncate-end', children: name });
  if (!E.Svg) return text;
  const over = E.Box({ position: 'absolute', top: 0, left: 0, children: [E.Svg({ source: tipSvg(nameWidth(name), tip), alt: tip, width: nameWidth(name), height: 20, isInteractive: true })] });
  return E.Box({ position: 'relative', flexShrink: 1, children: [text, over] });
}

/** One row, always: the left side gives way, cut with …, and the right keeps its size. @param {any} $ @param {any} e @param {(e: any) => Promise<unknown>} next @param {BandView} view */
function drawBand($, e, next, view) {
  const b = view.band;
  const cheers = cheersOf(view.hub).arrivals.length > 0;
  if ((!b && !cheers) || e.props?.hasSurvey) return next(e);
  // #1646: the terminal's Svg draws an empty Box, so its marks go as glyphs.
  const E = e.surface === 'terminal' ? { ...$.ui.resolve(e), Svg: undefined } : $.ui.resolve(e);
  if (!cheers) return trainRow($, E, view);
  return E.Box({ key: 'band-cheers', flexDirection: 'column', children: [...cheerRows($, E, view.hub), ...(b ? [trainRow($, E, view)] : [])] });
}

/** @param {any} $ @param {any} E @param {BandView} view */
function trainRow($, E, view) {
  const b = /** @type {Band} */ (view.band);
  const row = { flexDirection: 'row', gap: 'sm', alignItems: 'center', flexWrap: 'nowrap' };
  const left = [
    E.Text({ size: 'caption', weight: 'semibold', color: 'inverseText', backgroundColor: b.badge.color, wrap: 'truncate-end', children: ` ${b.badge.text} ` }),
    nameOf(E, `${b.title}${b.version ? ` · v${b.version}` : ''}`, b.tip),
    E.Text({ dimColor: true, wrap: 'truncate-end', children: `· ${b.where}` }),
    ...b.marks.map((m) => markOf(E, m)),
  ];
  const details = E.Button({ key: 'details', label: 'Details', hotkey: 'p', onPress: () => void $.ui.open({ id: PANE, title: b.title }) });
  return E.Box({ key: 'band', ...row, justifyContent: 'space-between', children: [E.Box({ ...row, flexShrink: 1, children: left }), E.Box({ ...row, flexShrink: 0, children: [details, factoryOf($, E, view.hub)] })] });
}

/** @param {(event: string, ...hook: any[]) => unknown} on @param {BandView} view */
export function registerBand(on, view) {
  on('ui.render', { component: 'AbovePrompt' }, (/** @type {any} */ $, /** @type {any} */ e, /** @type {(e: any) => Promise<unknown>} */ next) => drawBand($, e, next, view));
}
