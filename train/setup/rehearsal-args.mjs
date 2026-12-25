// @ts-check
// The rehearsal's arguments and the refusals they meet before anything is made, out of rehearsal.mjs's main() #1233
import path from 'node:path';
import { parseArgs } from 'node:util';

import { compareVersions, SOURCE, TAG } from '../../ci/copy-refresh.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { MACHINE_MARK } from './rehearsal-machine.mjs';
import { otherOwner } from './rehearsal-repos.mjs';
import { BRIDGE_WALK } from './rehearsal-walk.mjs';

/**
 * @typedef {import('./rehearsal.mjs').State} State
 * @typedef {ReturnType<typeof argsOf>} Args
 * @typedef {{ initial: string | null, target: string | null, made: boolean, anew: boolean }} Plan
 */

export const VIAS = Object.freeze(['checkout', 'plugin']);
const MODES = Object.freeze(['local', 'cloud']);
export const USAGE = 'usage: node train/setup/rehearsal.mjs --create --owner <login> [--count 2] [--initial v<x.y.z> --target v<x.y.z> [--from <candidate>] [--source <owner/repo>]] | --install [--resume] [--via checkout|plugin] [--mode local,cloud] [--project <id>] [--yes proof,canary] [--from <url|path>] [--to v<x.y.z>] | --release-check [--owner <login>] [--initial v<x.y.z>] [--target v<x.y.z>] [--from <candidate>] [--source <owner/repo>] [--walk v<x.y.z>,v<x.y.z>] [--train <N>] | --delete --owner <login>; each [--scratch DIR]';

/** @param {string[]} argv */
export function argsOf(argv) {
  try {
    return parseArgs({ args: argv, options: { create: { type: 'boolean' }, install: { type: 'boolean' }, delete: { type: 'boolean' }, 'release-check': { type: 'boolean' }, resume: { type: 'boolean' }, owner: { type: 'string' }, count: { type: 'string' }, project: { type: 'string' }, yes: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, initial: { type: 'string' }, target: { type: 'string' }, source: { type: 'string' }, walk: { type: 'string' }, train: { type: 'string' }, scratch: { type: 'string' }, mode: { type: 'string' }, via: { type: 'string' }, 'file-canary': { type: 'string' }, out: { type: 'string' } } }).values;
  } catch {
    return {};
  }
}

/** @param {Args} a */
const badTrain = (a) => a.train !== undefined && !(a['release-check'] && /^[1-9]\d*$/.test(a.train));

/** @param {Args} a @param {number} count */
export const misused = (a, count) => badTrain(a) || ['create', 'install', 'delete', 'release-check'].filter((m) => a[m]).length !== 1 || ((a.create || a.delete) && !a.owner) || !Number.isInteger(count) || count < 1 || count > 5;

/** @param {string | undefined} v @returns {string | null} '' for a value that is no tag */
export const tagOf = (v) => (v === undefined ? null : (TAG.exec(v)?.[1] ?? ''));

/** @param {State | null} kept */
const underWay = (kept) => kept?.repos.some((r) => Object.keys(r.rungs).some((k) => k !== 'create'));

/** @param {string} scratch */
const inUse = (scratch) => `a rehearsal is in ${scratch} already: --delete it first, or give another --scratch`;

/** A release check's state, once made, is only resumed. @param {State | null} kept @param {string} scratch @param {Plan} plan */
function checkRefusal(kept, scratch, { made, anew }) {
  if (!made) return null;
  if (!kept.check) return inUse(scratch);
  if (!kept.created) return `the release check's --create in ${scratch} stopped: --delete it first, then --release-check again`;
  if (!anew && kept.machine !== MACHINE_MARK) return `the release check in ${scratch} is from before #1063: its rungs ran on your own machine, which a resumed check no longer reads. Delete it first, from your terminal: node ${path.join(systemRoot(), 'train', 'setup', 'rehearsal.mjs')} --delete --owner ${kept.owner || '<login>'} --scratch ${scratch}; then --release-check again`;
  return null;
}

/** Why what is kept in the scratch folder refuses this mode, or null. @param {Args} a @param {State | null} kept @param {string} scratch @param {Plan} plan */
export function stateRefusal(a, kept, scratch, plan) {
  if (a['release-check']) return checkRefusal(kept, scratch, plan);
  if (a.create && kept?.repos?.length) return inUse(scratch);
  const other = plan.made && otherOwner(a.owner, kept);
  if (other) return `the rehearsal in ${scratch} goes on for its own owner alone: ${other.why}; or give another --scratch`;
  if (!a.install) return null;
  if (!kept?.repos?.length) return `no rehearsal in ${scratch}: --create first`;
  if (!a.resume && underWay(kept)) return `the install is under way in ${scratch}: --install --resume goes on from where it stopped`;
  return null;
}

/** @param {Args} a @returns {string[]} '' for a value that is no tag */
export const walkOf = (a) => (a.walk === undefined ? [...BRIDGE_WALK] : String(a.walk).split(',').map((v) => TAG.exec(v)?.[1] ?? ''));

/** Why --initial, --target and --source refuse this mode, or null. @param {Args} a @param {Plan} plan */
export function versionRefusal(a, { initial, target }) {
  if (!a['release-check'] && (initial ?? target) !== null && (!a.create || !initial || !target || compareVersions(initial, target) >= 0)) return '--initial v<x.y.z> and --target v<x.y.z>, the target the later, go together, with --create';
  if ([initial, target].includes('') || (a.source && !SOURCE.test(a.source))) return '--initial and --target take v<x.y.z>, --source <owner/repo>';
  return null;
}

/** Why --walk, then an install's --from and --to, refuse this mode, or null. @param {Args} a @param {State | null} kept @param {string[]} walk */
export function walkRefusal(a, kept, walk) {
  if ((a.walk !== undefined && !a['release-check']) || walk.length !== 2 || walk.includes('') || compareVersions(walk[0], walk[1]) >= 0) return '--walk v<pre-bridge>,v<bridge>, the bridge the later, goes with --release-check';
  if (a.install && kept?.system && (a.from || a.to)) return `the rehearsal's own releases, v${kept.system.initial} and v${kept.system.target}, are its source and versions: no --from or --to`;
  return null;
}

/** An install's --via, kept on its state; why not, or null. @param {Args} a @param {State} kept */
function viaRefusal(a, kept) {
  if (a.via && !VIAS.includes(a.via)) return `--via takes checkout or plugin: not ${a.via}`;
  const via = kept.via ?? (underWay(kept) ? 'checkout' : null);
  if (a.via && via && a.via !== via) return `the install is under way via ${via}: --via cannot change it`;
  kept.via = /** @type {'checkout' | 'plugin'} */ (via ?? a.via ?? 'checkout');
  return null;
}

/** --mode, and an install's --mode and --project kept on its repositories; why not, or null. @param {Args} a @param {State | null} kept */
export function modeRefusal(a, kept) {
  /** @type {('local' | 'cloud')[]} */
  const asked = /** @type {any} */ (a.mode ? String(a.mode).split(',') : []);
  if (asked.some((m) => !MODES.includes(m))) return `--mode takes local or cloud, one per repository, separated by commas: not ${a.mode}`;
  if (!a.install || !kept) return null;
  const n = kept.repos.length;
  if (asked.length > 1 && asked.length !== n) return `--mode names ${asked.length} modes for ${n} repositories: one, or one per repository`;
  const modes = kept.repos.map((r, i) => r.mode ?? asked[asked.length > 1 ? i : 0] ?? 'local');
  const clash = kept.repos.findIndex((r, i) => r.mode && asked.length && r.mode !== asked[asked.length > 1 ? i : 0]);
  if (clash >= 0) return `${kept.repos[clash].name} is installed as ${kept.repos[clash].mode} already: --mode cannot change it`;
  const project = a.project ?? kept.project;
  if (modes.includes('cloud') && !project) return 'a cloud repository needs --project <id>';
  if (a.project && !modes.includes('cloud')) return `--project makes no repository a cloud one: give --mode with cloud (now ${modes.join(',')})`;
  kept.repos.forEach((r, i) => (r.mode = modes[i]));
  return viaRefusal(a, kept);
}
