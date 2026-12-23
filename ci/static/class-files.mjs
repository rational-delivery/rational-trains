// The class matrix from the files alone (#2589), no run read: the declarations, the baselines and the operator's record, as
// the deployment check says them. A class whose tool has a baseline reads `mapped`, never measured.
import fs from 'node:fs';
import path from 'node:path';

import { classMatrix, classRecord } from './classes.mjs';
import { NOT_INSTALLED, listTools, readBaseline } from './ratchet.mjs';
import { folderOf, productAdapters } from './registry.mjs';
import { classTools } from './run.mjs';
import { loadFacts } from '../../lib/product.mjs';
import { checksOf } from '../../lib/seams/checks.mjs';
import { CLASS_STATE } from '../../lib/seams/classes.mjs';
import { NOT_GATED, gateOn } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemPrefix } from '../../lib/system-root.mjs';

/** What the files say of a tool with a baseline. @param {import('./classes.mjs').ClassTool | undefined} t @param {{ tool: string, baselineDir: string[], gates: string | null }} o @returns {import('./classes.mjs').Row} */
function rowOf(t, { tool, baselineDir, gates }) {
  let mode;
  try {
    mode = readBaseline(baselineDir, tool).mode;
  } catch (error) {
    return { tool, state: 'invalid', reason: error.message };
  }
  if (mode === 'off' || !gateOn(gates, tool)) return { tool, state: 'off', reason: mode === 'off' ? null : NOT_GATED };
  if (t?.absent) return { tool, state: 'not applicable', reason: t.absent };
  return t?.missing ? { tool, state: 'did not run', reason: `${NOT_INSTALLED}: ${t.missing}` } : { tool, state: 'mapped', reason: 'it has a baseline' };
}

/**
 * The matrix of the checkout at `root`, the record's problem and the declarations refused, whose classes nobody can read.
 * `has`: whether a command is on this machine's PATH, asked only where the runs are here; null where they are elsewhere, in
 * an image that has every tool.
 * @param {{ root: string, settings: ReturnType<typeof import('../../lib/settings.mjs').loadSettings>, has?: ((bin: string) => boolean) | null }} o
 */
export async function classesOnDisk({ root, settings, has = null }) {
  const facts = loadFacts({ settings });
  const own = systemPrefix() === '' && fs.existsSync(path.join(root, 'ci', 'static', 'run.mjs'));
  const folders = [facts.calibrationPlace('staticBaselines'), own ? 'ci/static/system-baseline' : null];
  const baselineDir = folders.flatMap((dir) => (dir && fs.existsSync(path.join(root, dir)) ? [path.join(root, dir)] : []));
  const appDir = settings.get('appDir') ?? '.';
  const checks = checksOf({ app: appDir, root, fact: facts.get });
  const adapters = productAdapters({ root, folder: folderOf(settings) });
  const refused = [...new Set([...adapters.tools.values()].flatMap((t) => (t.refused ? [t.refused] : [])))];
  const tools = await classTools({ root, adapters, appDir, systemDir: own ? '.' : SYSTEM_FOLDER, has, checks, fact: facts.get });
  const { classes: record, problem } = classRecord(root, facts.get('analysisClasses'));
  const listed = listTools(baselineDir).map((tool) => rowOf(tools.find((t) => t.tool === tool), { tool, baselineDir, gates: facts.get('gates') }));
  const declared = checks.map((c) => ({ tool: c.name, state: c.run.startsWith('absent:') ? 'not applicable' : 'mapped', reason: c.run.startsWith('absent:') ? null : 'every run runs it' }));
  return { classes: classMatrix({ tools, rows: [...listed, ...declared], record }), problem, refused };
}

const GAPS = Object.freeze([[CLASS_STATE.unmapped, 'unmapped'], [CLASS_STATE.awaiting, 'awaiting a first reading'], [CLASS_STATE.failed, 'not run here']]);

/** The deployment check's item: every class mapped or inapplicable, or those that are not, by name. @param {Parameters<typeof classesOnDisk>[0]} o @param {string} [prefix] the system's folder */
export async function classesVerdict(o, prefix = systemPrefix()) {
  const { classes, problem, refused } = await classesOnDisk(o);
  if (problem) return { ok: false, note: `RT_ANALYSIS_CLASSES refused: ${problem}` };
  const gaps = [...refused, ...GAPS.flatMap(([state, words]) => {
    const named = classes.filter((c) => c.state === state).map((c) => (state === CLASS_STATE.failed ? `${c.class} (${c.reason})` : c.class));
    return named.length ? [`${words}: ${named.join(', ')}`] : [];
  })];
  if (gaps.length) return { ok: true, warn: true, note: `${gaps.join('; ')}; node ${prefix}ci/survey.mjs measures what the tools here can, and RT_ANALYSIS_CLASSES names the classes that do not apply, each with its reason` };
  const none = classes.filter((c) => c.state === CLASS_STATE.inapplicable);
  return { ok: true, note: `${classes.length - none.length} mapped${none.length ? `, ${none.length} inapplicable (${none.map((c) => c.class).join(', ')})` : ''}` };
}
