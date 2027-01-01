#!/usr/bin/env node
// node rational-trains/train/touches.mjs --train <T> --car <car> [--allow-overlap <car>[,<car>]]   exit 0 clear, 2 HOLD, 3 unreadable
// node rational-trains/train/touches.mjs --sides --plan <file> [--labels [--train <T>]]   the side check at a train's forming
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { queueExec, sleepSync } from './gh-bounded.mjs';
import { portsOver } from './queue-ci.mjs';
import { hotFiles, namedOverlap, parseCars, plannedTouches, rowsWithoutTouches, startCheck, unreadableCars } from './release-queue.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { isMain } from '../lib/main.mjs';
import { carSide, copyEdits, heldAs, layoutOf, recordIn, SIDE_LABELS, sideOfLabel, treeFiles } from '../lib/boundary.mjs';
import { COPY_FILE } from '../ci/copy-integrity.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { REPO_ROOT } from '../lib/product.mjs';

export const EXIT = { clear: 0, held: 2, unreadable: 3, usage: 64 };

const ROOT = REPO_ROOT;
const listed = (placed) => placed.map((p) => `${p.touch} (${p.side ?? 'unplaced'})`).join(', ');

/** A train's record stays with the product, whatever its cars' sides. */
export const trainLabel = () => SIDE_LABELS.product;

/** Null when it carries exactly trainLabel(); labels that are no side are not looked at. @param {string[]} labels */
export function trainSideProblem(labels) {
  const label = trainLabel();
  const sides = (labels ?? []).filter(sideOfLabel);
  if (sides.length === 1 && sides[0] === label) return null;
  const why = `a train's record is the product's (#1641)`;
  if (!sides.length) return `no side label: it takes ${label}, ${why}`;
  if (sides.length > 1) return `both side labels: it takes ${label} alone, ${why}`;
  return `labelled ${sides[0]}: it takes ${label}, ${why}, whatever its cars' sides`;
}

/** What the side check says of touches inside rational-trains/ that no refresh makes, a hold under a pin; null for none. @param {number} car @param {string[]} edits copyEdits's @param {string | null} record */
function editLine(car, edits, record) {
  if (!edits.length) return null;
  const named = edits.map((t) => `\`${t}\``).join(', ');
  if (record === PIN_FILE) return `!! #${car}: ${named} in the folder laid from the release \`${PIN_FILE}\` names: git ignores it, so no commit carries the change; it belongs in the system's repository, and a release brings it here`;
  return `== #${car}: ${named} in the product's copy of the system without \`${COPY_FILE}\`: an edit in place, which the cloud run's copy-integrity gate fails; a refresh from the system's repository rewrites \`${COPY_FILE}\` too`;
}

/** Why the train is not formed yet, none where it may be. @param {{ held: number[], laid: number[], train: number | null, self: boolean }} o held: the cars off one side or one label; laid: those that touch the laid folder; train: the one labelled wrong */
function holdsOf({ held, laid, train, self }) {
  const cars = (/** @type {number[]} */ list) => list.map((c) => `#${c}`).join(', ');
  const parts = [];
  if (held.length) parts.push(`${cars(held)} ${held.length === 1 ? 'is' : 'are'} not on one side with one label that agrees; fix the car (${self ? 'its touches' : 'split it'}, or its label)`);
  if (laid.length) parts.push(`${cars(laid)} ${laid.length === 1 ? 'touches' : 'touch'} the laid folder; take those touches out`);
  if (train != null) parts.push(`train #${train} is not labelled ${trainLabel()} alone; fix the train issue's label`);
  return parts;
}

/** @param {{ plan: string, files: string[], labelsOf?: ((car: number) => string[]) | null, train?: number | null }} input */
export function sidesReport({ plan, files, labelsOf = null, train = null }) {
  const cars = plannedTouches(plan);
  const numbers = Object.keys(cars).map(Number);
  // A row with no touches cell is unreadable, never skipped: the queue's start check would never compare it.
  const short = rowsWithoutTouches(plan);
  if (short.length) {
    return { code: EXIT.unreadable, lines: [`sides: unreadable: ${short.map((c) => `#${c}`).join(', ')} ${short.length === 1 ? 'has a plan row' : 'have plan rows'} with no touches cell to read (a row shorter than the table's \`touches\` column, or in a table without one): fill it, \`—\` for none, and run the check again`] };
  }
  if (!numbers.length) return { code: EXIT.unreadable, lines: ['sides: unreadable: no plan table with a `touches` column and `| N | #issue` rows: nothing to check'] };
  const lines = [];
  const held = new Set();
  const copy = recordIn(files);
  const self = layoutOf(files) === 'root';
  let undecided = 0;
  for (const car of numbers) {
    const { side, touches } = carSide(cars[car], files);
    const decided = side === 'system' || side === 'product';
    if (side === 'none') undecided += 1;
    let labels = null;
    if (labelsOf) {
      try {
        labels = labelsOf(car).filter(sideOfLabel);
      } catch (error) {
        return { code: EXIT.unreadable, lines: [...lines, `sides: unreadable: #${car}'s labels could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)})`] };
      }
    }
    lines.push(`sides: #${car} ${side}${touches.length ? `: ${listed(touches)}` : ': names no touches'}${labels ? `; label ${labels.join(' + ') || 'none'}` : ''}`);
    for (const p of touches.filter((t) => !t.side)) lines.push(`== #${car}: \`${p.touch}\` is placed on no side (${p.why})`);
    const edited = editLine(car, copyEdits(cars[car], files), copy);
    if (edited) lines.push(edited);
    const outside = self ? touches.filter((t) => t.side === 'product').map((t) => `\`${t.touch}\``) : [];
    if (outside.length) {
      const [they, are] = outside.length === 1 ? ['it', 'is'] : ['they', 'are'];
      lines.push(`!! #${car}: ${outside.join(', ')} ${are} on the product's side, and this repository is the system: ${they} ${outside.length === 1 ? 'belongs' : 'belong'} in a product's repository, or ${they} ${are} written wrong`);
      held.add(car);
    } else if (side === 'both') {
      const on = (s) => touches.filter((t) => t.side === s).map((t) => t.touch).join(', ');
      lines.push(`!! #${car}: its touches land on both sides (system: ${on('system')}; product: ${on('product')}): a car that wants splitting along the boundary, never one labelled twice`);
      held.add(car);
    }
    if (labels) {
      const noSystem = copy && labels.length === 1 && labels[0] === SIDE_LABELS.system;
      // The release queue takes no product car at the root, whatever its touches: rt#385
      const noProduct = self && labels.length === 1 && labels[0] === SIDE_LABELS.product;
      const agrees = labels.length === 1 && !noSystem && !noProduct && (!decided || self || sideOfLabel(labels[0]) === side);
      const rootLabel = `, ${SIDE_LABELS.system}: this repository is the system`;
      if (!labels.length) lines.push(`!! #${car}: no side label: it takes exactly one${self ? rootLabel : `, ${SIDE_LABELS.product}${copy ? '' : ` or ${SIDE_LABELS.system}`}${decided ? ` (its touches say ${SIDE_LABELS[side]})` : ''}`}`);
      else if (labels.length > 1) lines.push(`!! #${car}: both side labels: it takes exactly one${self ? rootLabel : decided ? `, ${SIDE_LABELS[side]} by its touches` : ''}`);
      else if (noSystem) lines.push(`!! #${car}: labelled ${SIDE_LABELS.system}, and this product holds the system as ${heldAs(copy)}: there is no system side here, so it takes ${SIDE_LABELS.product}; the system's own changes are made in its repository`);
      else if (noProduct) lines.push(`!! #${car}: labelled ${SIDE_LABELS.product}, and this repository is the system: label it ${SIDE_LABELS.system} (the release queue takes no ${SIDE_LABELS.product} car here)`);
      else if (!agrees) lines.push(`!! #${car}: labelled ${labels[0]}, and its touches land on the ${side}'s side: ${SIDE_LABELS[side]}, or its touches are wrong`);
      if (!agrees) held.add(car);
    }
  }
  let trainHeld = false;
  if (labelsOf && train != null) {
    let labels;
    try {
      labels = labelsOf(train);
    } catch (error) {
      return { code: EXIT.unreadable, lines: [...lines, `sides: unreadable: train #${train}'s labels could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)})`] };
    }
    const problem = trainSideProblem(labels);
    lines.push(`sides: train #${train} ${labels.filter(sideOfLabel).join(' + ') || 'none'}`);
    if (problem) {
      lines.push(`!! train #${train}: ${problem}`);
      trainHeld = true;
    }
  }
  const laid = numbers.filter((car) => copy === PIN_FILE && copyEdits(cars[car], files).length);
  const parts = holdsOf({ held: [...held], laid, train: trainHeld ? train : null, self });
  if (parts.length) {
    lines.push(`sides: HOLD: ${parts.join('; and ')} before the train is formed`);
    return { code: EXIT.held, lines };
  }
  const tail = undecided ? `; ${undecided === 1 ? 'one car is' : `${undecided} cars are`} on no side its touches decide, and keep${undecided === 1 ? 's' : ''} the label the planner gave` : '';
  const ofTrain = labelsOf && train != null ? `; train #${train} labelled ${trainLabel()}` : '';
  lines.push(`sides: clear: ${numbers.length} car${numbers.length === 1 ? '' : 's'}, each on one side${labelsOf ? ' with one side label that agrees' : ' (labels not read: --labels reads them)'}${tail}${ofTrain}`);
  return { code: EXIT.clear, lines };
}

const live = { sh: (cmd, args, opts) => queueExec(execFileSync, sleepSync)(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, ...opts }) };

function liveLabels(car) {
  const found = valueOf(portsOver(live.sh).tracker.issue(car, ['labels']));
  if (!found) throw new Error(`the tracker has no issue #${car}`);
  return found.labels;
}

/** `journal: true` reads the Statuses from this machine's journal, as a live check does (#2711). */
export function standIn(s) {
  /** @type {((cmd: string, args: string[]) => string) & { fetched?: string }} */
  const sh = (cmd, args) => {
    if (cmd === 'git' && args[0] === 'ls-remote') return (s.branches ?? []).map((b) => `0\trefs/heads/${b}`).join('\n');
    if (cmd === 'git' && args[0] === 'fetch') {
      sh.fetched = args.at(-1);
      return '';
    }
    if (cmd === 'git' && args[0] === 'diff') return (s.diffs?.[sh.fetched] ?? []).join('\n');
    throw new Error(`the stand-in has no answer for ${cmd} ${args.join(' ')}`);
  };
  const said = (value) => ({ ok: true, value });
  const host = { openPrs: () => said((s.prs ?? []).map((p) => ({ number: p.number, title: p.title ?? '', branch: p.headRefName ?? '' }))), files: (pr) => said(s.prFiles?.[pr] ?? []) };
  const tracker = { issue: () => said({ body: s.body ?? '' }), carsOf: () => said((s.cars ?? []).map((number) => ({ number }))) };
  return { sh, host, tracker, readStatusImpl: s.journal ? undefined : (n) => ({ status: s.statuses?.[n] ?? null }) };
}

/** @param {{ train: any, car: any, allow?: any[], sh?: any, host?: any, tracker?: any, readStatusImpl?: any, hot?: any, files?: any }} o */
export function report({ train, car, allow = [], sh = live.sh, host, tracker, readStatusImpl, hot = hotFiles(), files = null }) {
  let r;
  try {
    r = startCheck({ train, car, allow, sh, host, tracker, readStatusImpl, files });
  } catch (error) {
    return { code: EXIT.unreadable, lines: [`touches: unreadable: train #${train}'s cars could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); run the gate again`] };
  }
  if (!r.touches.length) return { code: EXIT.clear, lines: [`touches: car #${car} names no touches in train #${train}'s table: nothing to compare (fill its touches column, train-lanes.md §1)`] };
  // A touch naming no file of the repository holds nothing: it may be a file the car creates.
  const lines = r.unmatched.map((t) => `touches: warning: car #${car}'s planned touch ${t} names no file in the repository (a file the car creates, or a path not written from the repository's root)`);
  lines.push(...r.overlaps.filter((m) => !r.allowed.includes(m) && !r.held.includes(m)).map((m) => `touches: info: shares with ${namedOverlap(m, hot)}; docs or a static-analysis baseline only, which a merge brings in: no hold (#1873)`));
  lines.push(...r.allowed.map((m) => `touches: shares with ${namedOverlap(m, hot)}; allowed by --allow-overlap`));
  if (r.held.length) {
    lines.push(...r.held.map((m) => `touches: shares with ${namedOverlap(m, hot)}`));
    lines.push(`touches: HOLD car #${car}: its planned touches overlap ${r.held.map((m) => `#${m.car}`).join(', ')}. It starts when they are Done, or pick another car; --allow-overlap ${r.held.map((m) => m.car).join(',')} starts it anyway (the conductor's choice, train-lanes.md §2)`);
    return { code: EXIT.held, lines };
  }
  lines.push(`touches: clear: car #${car}'s ${r.touches.length} planned touch${r.touches.length === 1 ? ' overlaps' : 'es overlap'} no car in progress${r.allowed.length ? ' but the allowed one(s)' : ''}`);
  return { code: EXIT.clear, lines };
}

if (isMain(import.meta.url)) {
  let a;
  try {
    ({ values: a } = parseArgs({ options: { train: { type: 'string' }, car: { type: 'string' }, 'allow-overlap': { type: 'string', default: '' }, 'stand-in': { type: 'string' }, sides: { type: 'boolean', default: false }, plan: { type: 'string' }, labels: { type: 'boolean', default: false } } }));
  } catch (error) {
    console.error(error.message);
    process.exit(EXIT.usage);
  }
  if (a.sides || a.plan != null || a.labels) {
    const trainOk = a.train == null || (a.labels && /^\d+$/.test(a.train) && Number(a.train) > 0);
    if (!a.sides || !a.plan || !trainOk || a.car != null || a['allow-overlap']) {
      console.error('usage: rational-trains/train/touches.mjs --sides --plan <file> [--labels [--train <T>]]');
      process.exit(EXIT.usage);
    }
    let plan;
    try {
      plan = fs.readFileSync(a.plan, 'utf8');
    } catch (error) {
      console.log(`sides: unreadable: ${a.plan} (${String(error?.message ?? error).split('\n')[0]})`);
      process.exit(EXIT.unreadable);
    }
    const stand = a['stand-in'] ? JSON.parse(fs.readFileSync(a['stand-in'], 'utf8')) : null;
    const labelsOf = !a.labels ? null : stand ? (car) => stand.labels?.[car] ?? [] : liveLabels;
    const { code, lines } = sidesReport({ plan, files: treeFiles(ROOT), labelsOf, train: a.train == null ? null : Number(a.train) });
    for (const l of lines) console.log(l);
    process.exit(code);
  }
  const train = Number(a.train);
  const car = Number(a.car);
  const badCars = unreadableCars(a['allow-overlap']);
  if (badCars.length) console.error(`touches: --allow-overlap takes car numbers, not ${badCars.map((t) => JSON.stringify(t)).join(', ')}`);
  if (!Number.isInteger(train) || train <= 0 || !Number.isInteger(car) || car <= 0 || badCars.length) {
    console.error('usage: rational-trains/train/touches.mjs --train <T> --car <car> [--allow-overlap <car>[,<car>]]');
    process.exit(EXIT.usage);
  }
  const io = a['stand-in'] ? standIn(JSON.parse(fs.readFileSync(a['stand-in'], 'utf8'))) : live;
  let files = null;
  try {
    files = treeFiles(ROOT);
  } catch {
    files = null;
  }
  const { code, lines } = report({ train, car, allow: parseCars(a['allow-overlap']), files, ...io });
  for (const l of lines) console.log(l);
  process.exit(code);
}
