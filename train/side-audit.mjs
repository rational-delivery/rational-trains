#!/usr/bin/env node
// @ts-check
// node rational-trains/train/side-audit.mjs [--json]: the open issues whose side label the places they name contradict,
// records excepted; read-only. Exit 0 read (listed or none), 2 the issues could not be read.
import { namedPaths, namedSide, SIDE_LABELS, sideOfLabel, treeFiles } from '../lib/boundary.mjs';
import { REPO_ROOT } from '../lib/product.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { readOpen } from './ambulance.mjs';
import { trainTemplates } from '../move/issues-plan.mjs';
import { titlePrefixes } from '../move/issues.mjs';
import { isKnownList } from '../move/sides.mjs';

/**
 * @typedef {{ number: number, title: string, body?: string | null, labels: string[] }} Issue
 * @param {{ issues: Issue[], files: string[], trainPrefixes: string[] }} d
 * @returns {{ read: number, records: number, wrong: { number: number, title: string, label: string, side: string, paths: string[] }[] }}
 */
export function contradictions({ issues, files, trainPrefixes }) {
  const isRecord = (/** @type {Issue} */ i) => isKnownList(i.title) || trainPrefixes.some((p) => i.title.startsWith(p));
  const records = issues.filter(isRecord);
  const wrong = [];
  for (const i of issues.filter((x) => !isRecord(x))) {
    const sides = i.labels.filter(sideOfLabel);
    if (sides.length !== 1) continue;
    const text = `${i.title}\n${i.body ?? ''}`;
    const side = namedSide(text, files);
    if ((side === 'system' || side === 'product') && side !== sideOfLabel(sides[0])) wrong.push({ number: i.number, title: i.title, label: sides[0], side, paths: [...new Set(namedPaths(text).filter((p) => namedSide(p, files) === side))] });
  }
  return { read: issues.length, records: records.length, wrong: wrong.sort((a, b) => a.number - b.number) };
}

/** @param {ReturnType<typeof contradictions>} r */
export function auditText(r) {
  const head = `side audit: ${r.wrong.length ? `${r.wrong.length} open issue${r.wrong.length === 1 ? '' : 's'} labelled against the places named` : 'none'} (${r.read} open read, ${r.records} records excepted)`;
  const say = (/** @type {ReturnType<typeof contradictions>['wrong'][number]} */ w) => `- #${w.number} ${w.label}, names only the ${w.side}'s (${w.paths.slice(0, 3).join(', ')}): ${SIDE_LABELS[/** @type {'system' | 'product'} */ (w.side)]}? ${w.title.slice(0, 100)}`;
  return [head, ...r.wrong.map(say)].join('\n');
}

if (isMainModule(import.meta.url)) {
  try {
    const r = contradictions({ issues: readOpen(), files: treeFiles(REPO_ROOT), trainPrefixes: titlePrefixes(trainTemplates()) });
    process.stdout.write(`${process.argv.includes('--json') ? JSON.stringify(r) : auditText(r)}\n`);
  } catch (error) {
    process.stderr.write(`side-audit: ${String(error instanceof Error ? error.message : error).split('\n')[0]}\n`);
    process.exitCode = 2;
  }
}
