// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { checked } from '../quality/check-views/queries.mjs';
import { SYSTEM_FOLDER } from '../lib/system-root.mjs';

const CHECKER = 'quality/check-views.mjs';
export const VIEWS_STEP = 'BigQuery dry run of the changed views and queries';

/** The system's folder in the tree being merged, never this script's (#1480). @param {string} top @param {(file: string) => boolean} [exists] */
const prefixIn = (top, exists = fs.existsSync) => (exists(path.join(top, SYSTEM_FOLDER, CHECKER)) ? `${SYSTEM_FOLDER}/` : '');

/** A file outside the system's folder is the product's, never a view or a registered query. @param {readonly string[]} files @param {string} prefix */
const sqlFiles = (files, prefix) => files.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length)).filter(checked);

/** @param {unknown} out */
const linesOf = (out) => String(out ?? '').split('\n').filter(Boolean);

/** A FAIL is BigQuery's word on the SQL; anything else holds the car, never passes it. @param {any} error */
export function stopLine(error) {
  const out = linesOf(error?.stdout);
  const fails = out.filter((l) => l.startsWith('FAIL'));
  if (error?.status === 1 && fails.length) return `BigQuery refused the car's SQL: ${fails.join('; ')}`;
  const holds = out.filter((l) => l.startsWith('HOLD'));
  return `BigQuery could not be asked, so the car is held, never passed unchecked: ${holds.length ? holds.join('; ') : String(error?.message ?? error).split('\n')[0]}`;
}

/**
 * The car's changed views and registered queries, planned on BigQuery by the merged tree's own checker; a car that
 * changes neither runs nothing.
 * @param {{ files: readonly string[], step: (name: string, fn: () => Promise<any>) => Promise<any>, sh: Function, log: (line: string) => void, exists?: (file: string) => boolean }} o
 */
export async function viewsStep({ files, step, sh, log, exists = fs.existsSync }) {
  if (![...sqlFiles(files, ''), ...sqlFiles(files, `${SYSTEM_FOLDER}/`)].length) return log('== BigQuery: the car changes no view or registered query: no dry run');
  const top = String(sh('git', ['rev-parse', '--show-toplevel'])).trim();
  const prefix = prefixIn(top, exists);
  const own = sqlFiles(files, prefix);
  if (!own.length) return log('== BigQuery: the car changes no view or registered query of the system: no dry run');
  return step(VIEWS_STEP, async () => {
    let out = '';
    try {
      out = sh('node', [path.join(top, prefix, CHECKER), '--dry-run-only', '--for', ...own], { limit: 'views' });
    } catch (error) {
      for (const line of linesOf(error?.stdout)) log(line);
      throw new Error(stopLine(error));
    }
    for (const line of linesOf(out)) log(line);
  });
}
