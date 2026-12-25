// The baselines a car lowers (#2341): a count taken on a car's tree is wrong as soon as another car merges first, so only the
// train's release lowers one, on the merged tree. Beside the raise check (raises.mjs), whose reading of a file it takes.
import path from 'node:path';

import { servedIn } from './classes.mjs';
import { isExcess } from './excess.mjs';
import { ratchets } from './policy.mjs';
import { baselinesIn, countsOf, placesOf } from './raises.mjs';
import { isProfile, servesMutation } from '../../lib/seams/mutation.mjs';

/**
 * @typedef {{ file: string, tool: string, rule: string, before: number, after: number, mode: string, sample: string | null }} Lowering  `mode`: its baseline's now; `sample`: the scope mode of the merge base's reading
 * @typedef {import('./policy.mjs').ClassRecord} ClassRecord
 * @typedef {{ tool: string, mode: string | null, state: string, metrics: any, rules: { rule: string }[] }} Judged  a tool's row in the verdict
 */

const DEPCRUISE = 'depcruise';
const ROUTE = "only the train's release lowers a baseline, on the merged tree (#2341): put the count back";
/** What a release says of a whole-code mutation baseline's slack (#2656). */
const SPARED = ', which fails no release: only a run of the whole code lowers it';

const toolOf = (/** @type {string} */ file) => path.posix.basename(file, '.json');

/** Whether a run's base is a train branch: such a run is a car's. @param {{ ref?: string | null } | null | undefined} base */
export const ontoTrain = (base) => base?.ref?.startsWith('origin/train/') === true;

/** The base a run's static analysis compared with, null for none known: the queue reuses a run only on its own target. @param {{ base?: { ref?: string | null } | null } | null | undefined} changed */
export const baseRef = (changed) => changed?.base?.ref ?? null;

/** The rules one file holds lower than the merge base's; one no longer held at all is a raise. @param {string} file @param {import('./raises.mjs').Counts | null} base @param {import('./raises.mjs').Counts | null} here @returns {Lowering[]} */
function loweredIn(file, base, here) {
  if (!base || !here) return [];
  const unheld = (/** @type {string} */ rule) => Object.hasOwn(here.reportOnly, rule) || (isExcess(rule) && !Object.hasOwn(here.rules, rule));
  return Object.entries(base.rules)
    .map(([rule, before]) => ({ file, tool: toolOf(file), rule, before, after: here.rules[rule] ?? 0, mode: here.mode, sample: base.sample }))
    .filter((l) => l.after < l.before && !unheld(l.rule));
}

/**
 * What the branch lowers below its merge base, where that base is a train branch, over the folders raisesOf reads.
 * @param {{ base: { ref: string | null, mergeBase: string }, git: (args: string[]) => string, files: string[], root: string, baselineDirs: string | readonly string[], copy: string | null }} o
 */
export function loweringsOf({ base, git, files, root, baselineDirs, copy }) {
  if (!ontoTrain(base)) return [];
  const at = { mergeBase: base.mergeBase, git, root };
  const { dirs, whereWas } = placesOf({ ...at, baselineDirs, copy });
  const { was, now } = countsOf(at);
  return baselinesIn(files, dirs).flatMap((file) => loweredIn(file, was(whereWas(toolOf(file), [file])), now(file)));
}

/** @typedef {readonly import('./policy.mjs').Served[]} Classes */
/** A mutation baseline read over the whole code, which no release lowers from a car's sample (#2656). @param {Lowering} l @param {Judged} t @param {Classes} served */
const wholeMutation = (l, t, served) => l.sample !== 'affected' && (isProfile(t.metrics) || servesMutation(served));

/** depcruise's result has a row for every rule its config names, and its baseline may hold no other. @param {Lowering} l @param {Judged} t */
const unnamedNow = (l, t) => l.tool === DEPCRUISE && l.after === 0 && !t.rules.some((r) => r.rule === l.rule);

/** Whether the release would lower it: a tool not enforced, or off, is passed over there, and so is a rule no ratchet holds, a gated one's (#2603). @param {Lowering} l @param {{ judged: readonly Judged[], reportDir: string, record: ClassRecord }} by */
function releases(l, { judged, reportDir, record }) {
  const t = judged.find((row) => row.tool === l.tool);
  if (t?.mode !== 'enforce' || t.state === 'off') return false;
  const served = servedIn(reportDir, l.tool);
  return ratchets(l.rule, { mode: l.mode, served, record }) && !wholeMutation(l, t, served) && !unnamedNow(l, t);
}

/**
 * A row that fails the run for each baseline file a car lowered, named by the file: the tool's own row stays as it was judged,
 * which the queue's CRAP gate reads.
 * @param {readonly Judged[]} judged @param {{ changed: { lowers?: Lowering[] } | null, reportDir: string, record: ClassRecord, release: boolean, survey: boolean }} o
 */
export function loweredRows(judged, { changed, reportDir, record, release, survey }) {
  if (release || survey) return [];
  const held = (changed?.lowers ?? []).filter((l) => releases(l, { judged, reportDir, record }));
  return [...new Set(held.map((l) => l.file))].map((file) => {
    const lowers = held.filter((l) => l.file === file);
    return { tool: file, mode: null, state: 'invalid', reason: `it lowers ${lowers.map((l) => `${l.rule} ${l.before} → ${l.after}`).join(', ')} below the merge base's: ${ROUTE}`, failed: true, registry: true, lowers };
  });
}

/** A row's lowerings, for the summary; nothing where it has none. @param {{ lowers?: Lowering[] }} t */
export const withLowers = ({ lowers }) => (lowers ? { lowers } : {});

/** Whether a run read the whole code's mutants, whose baseline that run alone lowers (#2656). @param {any} metrics */
const wholeRun = (metrics) => isProfile(metrics) && metrics.sample === 'whole';

/** The rules whose slack a car's `--update` leaves to the release, since the car's run would fail on it. @param {{ metrics: any, rules: any[] }} t @param {boolean} inCar @returns {any[]} */
export const leftToRelease = ({ metrics, rules }, inCar) => (inCar && !wholeRun(metrics) ? rules.filter((r) => r.held === true && r.change === 'decrease') : []);

/** What a run says after a tool's slack, and whether the command that lowers it follows: a car is given none. @param {{ metrics: any }} t @param {boolean} release @returns {{ said: string, command: boolean }} */
export function slackRoute({ metrics }, release) {
  if (wholeRun(metrics)) return { said: SPARED, command: true };
  return release ? { said: '', command: true } : { said: ": the train's release lowers it on the merged tree, never a car", command: false };
}
