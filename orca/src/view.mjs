// @ts-check
// What the Orca panel says (#2873), as plain data: panel.mjs draws it, and nothing here calls Orca.

/** What the worker tells the panel. `base` is the hub the answer came from, `hub` the one the settings name now. */
/** @typedef {{ address: string, hub: { origin: string, safe: boolean } | null, kept: boolean, base: string | null, answer: Record<string, any> | null, why: string | null }} Told */
/** @typedef {{ text: string, tone: 'neutral' | 'warning' }} Line */
/** @typedef {{ id: string, name: string, lines: Line[], at: number | null, release: string | null, page: string | null, update: string | null }} Block */

/** The ids the hub serves a page for. */
const ID = /^[a-z0-9-]+$/;

/** Built from the hub's own address: a row's `url` only says that there is a page. @param {string | null} base @param {any} d */
const pageOf = (base, d) => (base && d.url && ID.test(d.id) ? `${base}d/${d.id}/` : null);

/** Why the deployment is in its state; an obsolete one's waits say it too, with the waits it had. @param {any} d @returns {string | null} */
export const stateSaid = (d) => (d.why && String(d.waits_why ?? '').startsWith(d.why) ? d.waits_why : (d.why ?? null));

/** @param {any} t */
function trainSaid(t) {
  const name = [`🚅 #${t.issue}`, t.name, t.version && `v${t.version}`].filter(Boolean).join(' ');
  return t.cars ? `${name}: ${t.cars.done} of ${t.cars.of} cars done` : name;
}

/** @param {any} d @returns {Line[]} */
function linesOf(d) {
  const calm = (/** @type {string} */ text) => /** @type {Line} */ ({ text, tone: 'neutral' });
  const loud = (/** @type {string} */ text) => /** @type {Line} */ ({ text, tone: 'warning' });
  const lines = [];
  if (d.waits?.count > 0) lines.push(loud([`🫵 ${d.waits.count}`, d.waits.first].filter(Boolean).join(' · ')));
  if (d.train) lines.push(calm(trainSaid(d.train)));
  else if (!d.train_why) lines.push(calm('No train runs'));
  // The deployment's state on that machine, whose snapshot may read all the same.
  const state = stateSaid(d);
  if (state) lines.push(loud(`${state[0].toUpperCase()}${state.slice(1)}`));
  // One cause is each part's reason, so it is said once.
  const whys = new Set([d.snapshot_why, d.waits_why, d.train_why, d.release_why].filter((why) => why && !(d.why && why.startsWith(d.why))));
  return [...lines, ...[...whys].map((why) => loud(`Not read: ${why}`)), ...(d.stale ? [loud('This is an old reading')] : [])];
}

/** @param {any} d @param {{ base: string | null, ready: string | null }} o @returns {Block} */
function blockOf(d, { base, ready }) {
  const page = pageOf(base, d);
  // With none ready every row's `newer` is false, so the answer's own `ready` is read first.
  const release = ready && d.release?.newer ? `${d.release.runs} → ${ready}` : null;
  const at = Date.parse(d.snapshot_at);
  return { id: String(d.id), name: String(d.name ?? d.id), lines: linesOf(d), at: Number.isFinite(at) ? at : null, release, page, update: release && page && `${page}#upgrade` };
}

/** @param {Told | null} told null until the worker has answered */
export function viewOf(told) {
  const { address = '', hub = null, kept = false, base = null, answer = null, why = null } = told ?? {};
  const blocks = (answer?.deployments ?? []).filter(Boolean).map((/** @type {any} */ d) => blockOf(d, { base, ready: answer?.ready ?? null }));
  return {
    reading: !answer && !why,
    why,
    blocks: /** @type {Block[]} */ (blocks),
    install: answer !== null && blocks.length === 0,
    form: { address, origin: hub?.origin ?? null, kept, takes: hub !== null && hub.safe && !kept, refuses: hub !== null && !hub.safe && !kept },
  };
}
