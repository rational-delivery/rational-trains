#!/usr/bin/env node
// node rational-trains/train/watch/train-closeout.mjs <train number> [--snapshot <file>]   read only, the close-out strip to stdout
// The close-out's boxes as snapshot.json's status carries them (#835): only as true as they are. — is not needed, ? a step the issue lacks
// (never silently read as open), or a close-out the station could not read.

import path from 'node:path';
import { isMain } from '../../lib/main.mjs';
import { readJson, stateDir } from '../../lib/files.mjs';

export const GROUPS = [
  { id: '0', name: 'checks', steps: [{ id: '0' }, { id: '0b' }, { id: '0c' }] },
  { id: '1', name: 'review', steps: [{ id: '1' }, { id: '1b' }, { id: '1c' }] },
  { id: '2', name: 'triage', steps: [{ id: '2' }] },
  // 2b builds and queues the release PR: the bar's release stage, beside main reaching the version: rt#421
  { id: '2b', name: 'release', steps: [{ id: '2b' }] },
  { id: '2c', name: 'rehearse', steps: [{ id: '2c' }] },
  { id: '3', name: 'mig', manual: true, icon: '🐘', steps: [{ id: '3' }] },
  { id: '4', name: 'fn', manual: true, icon: '⚡', steps: [{ id: '4' }] },
  { id: '5', name: 'mail', manual: true, icon: '📧', steps: [{ id: '5' }] },
  { id: '6', name: 'stats', steps: [{ id: '6' }] },
  { id: '7', name: 'steps', manual: true, icon: '🔧', steps: [{ id: '7' }] },
  { id: '8', name: 'retro', steps: [{ id: '8' }] },
];
export const MARK = { done: '●', open: '○', skipped: '—', missing: '?' };

/** A step that is not there reads `missing`. */
export function stepStates(body) {
  const states = {};
  for (const line of String(body ?? '').split('\n')) {
    const m = line.match(/^- \[( |x|X)\] \*\*(\d+[a-z]?)\. /);
    if (!m || states[m[2]]) continue;
    states[m[2]] = /\bnot needed\b/i.test(line) ? 'skipped' : m[1] === ' ' ? 'open' : 'done';
  }
  return Object.fromEntries(GROUPS.flatMap((g) => g.steps).map((s) => [s.id, states[s.id] ?? 'missing']));
}

export function strip(states) {
  const cells = GROUPS.map((g) => {
    const dots = g.steps.map((s) => MARK[states[s.id] ?? 'missing']).join('');
    const top = `${g.id} ${dots}`;
    const width = Math.max([...top].length, g.name.length) + 2;
    return { top: top + ' '.repeat(width - [...top].length), name: g.name + ' '.repeat(width - g.name.length) };
  });
  return { top: cells.map((c) => c.top).join('').trimEnd(), names: cells.map((c) => c.name).join('').trimEnd() };
}

/** A step state for every step, all `missing`: a close-out that could not be read. */
export const unknownSteps = () => stepStates('');

/** @param {number} N @param {{ state: string, issue: number | null, steps: Record<string, string> | null } | null | undefined} closeout the snapshot's */
export function closeoutLines(N, closeout) {
  if (!closeout || closeout.state === 'none') return [`NONE\tclose-out: not filed yet for train #${N} (it is filed when the train's last car is Done)`];
  if (closeout.state !== 'filed') return [`UNREAD\tclose-out: not read yet for train #${N} (the station reads it on its tick)`];
  const { top, names } = strip(closeout.steps ?? unknownSteps());
  return [`CLOSEOUT\t#${closeout.issue}`, `STRIP\t${top}`, `NAMES\t${names}`];
}

if (isMain(import.meta.url)) {
  const N = Number(process.argv[2]);
  if (!Number.isInteger(N) || N <= 0) {
    console.error('usage: train-closeout.mjs <train number> [--snapshot <file>]');
    process.exit(64);
  }
  const at = process.argv.indexOf('--snapshot');
  const file = (at > 0 && process.argv[at + 1]) || path.join(process.env.TRAIN_WATCH_STATE_DIR || stateDir(), 'snapshot.json');
  const train = readJson(file, null)?.status?.trains?.find((/** @type {any} */ t) => Number(t?.train) === N);
  if (!train) {
    console.error(`train-closeout: train #${N} is not in ${file}'s status`);
    process.exit(1);
  }
  for (const l of closeoutLines(N, train.closeout)) console.log(l);
}
