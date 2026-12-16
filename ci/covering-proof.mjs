// @ts-check
// The covering tests' proof on a checkout (#1230): one-module changes, each with a car's note, select under a set share.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { treeFiles } from '../lib/boundary.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { coveringTests, laneTests } from './covering-tests.mjs';
import { readReach } from './reach-map.mjs';
import { gitIn } from './select-tests.mjs';

/** One-module changes outside SETUP's closure, each in a folder of its own. */
export const REPRESENTATIVE = Object.freeze(['train/car-result.mjs', 'quality/plan-share.mjs', 'cloud-reviewer/codex-pr.mjs', 'market/panel.mjs', 'hooks/trains-status.mjs', 'report/charts.mjs']);

/** @param {number} share */
function checkShare(share) {
  if (!(share > 0 && share < 1)) throw new Error(`--fallback-share takes a share strictly between 0 and 1, not ${share}`);
}

/**
 * Each module's covering tests with the note's beside them, against `share` of the tree's lane tests. The note is added to
 * the tree when it has none. With a reach map (#1512), each row's `mapped` is the selection with it, which `below` then reads.
 * @param {{ files: string[], read: import('./covering-tests.mjs').Read, share: number, modules?: readonly string[], prefix?: string, reach?: import('./covering-tests.mjs').Reach | { none: string } }} options
 */
export function proveSelection({ files, read, share, modules = REPRESENTATIVE, prefix = systemPrefix(), reach }) {
  checkShare(share);
  const note = `${prefix}changelog.d/0.md`;
  const tree = files.includes(note) ? files : [...files, note];
  /** @type {import('./covering-tests.mjs').Read} */
  const readTree = (f) => (f === note && !files.includes(note) ? "**Change:** fix\n\n- A car's note.\n" : read(f));
  const map = reach && 'tests' in reach ? { ...reach, added: new Set([...reach.added, note]) } : undefined;
  const pick = (/** @type {string} */ file, /** @type {typeof map} */ withMap = undefined) => coveringTests({ file, suite: 'system', files: tree, read: readTree, prefix, reach: withMap });
  const total = laneTests(tree, prefix).length;
  const noted = pick(note);
  const notedMapped = map && pick(note, map);
  return {
    share,
    total,
    reach: !reach ? null : map ? `the map of ${map.commit.slice(0, 8)}, ${map.tests.size} lane tests, ${map.differ.length} files changed since` : `no map (${'none' in reach ? reach.none : ''})`,
    rows: modules.map((m) => {
      const own = pick(`${prefix}${m}`);
      const selected = new Set([...own.paths, ...noted.paths]).size;
      const mapped = map && notedMapped ? new Set([...pick(`${prefix}${m}`, map).paths, ...notedMapped.paths]).size : null;
      return { module: `${prefix}${m}`, note, selected, mapped, below: (mapped ?? selected) < share * total, reasons: [`${own.scope}: ${own.reason}`, `${noted.scope}: ${noted.reason}`] };
    }),
  };
}

const count = (/** @type {number} */ n, /** @type {number} */ total) => `${n} of ${total} (${((100 * n) / total).toFixed(1)}%)`;

/** @param {ReturnType<typeof proveSelection>} proof */
export const proofLines = ({ share, total, reach, rows }) => [
  `threshold: under ${share} of ${total} lane test files, ${Math.ceil(share * total)}`,
  ...(reach ? [`reach: ${reach}`] : []),
  ...rows.map((r) => `${r.below ? 'below' : 'OVER'}: ${r.module} with ${r.note}, ${r.mapped == null ? count(r.selected, total) : `${count(r.mapped, total)} with the map, ${count(r.selected, total)} without`}; ${r.reasons.join('; ')}`),
];

// Usage: node ci/covering-proof.mjs --fallback-share <between 0 and 1> [--module <path in the system's folder>]... [--root <checkout>] [--reach <map>]
if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { 'fallback-share': { type: 'string' }, module: { type: 'string', multiple: true }, root: { type: 'string' }, reach: { type: 'string' } } });
    const share = Number(values['fallback-share'] ?? Number.NaN);
    checkShare(share);
    const root = path.resolve(values.root ?? productRoot());
    const read = (/** @type {string} */ f) => (fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(path.join(root, f), 'utf8') : null);
    const reach = values.reach ? readReach({ file: path.resolve(values.reach), git: gitIn(root) }) : undefined;
    const proof = proveSelection({ files: treeFiles(root), read, share, modules: values.module ?? REPRESENTATIVE, reach });
    for (const line of proofLines(proof)) console.log(line);
    process.exitCode = proof.rows.every((r) => r.below) ? 0 : 1;
  } catch (error) {
    console.error(`covering-proof: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
