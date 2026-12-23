#!/usr/bin/env node
// node rational-trains/ci/static/local.mjs [--context <static context>] [--out <file>]: the static stage here before a
// cloud run's upload, judged and never written; exit 1 when the ratchet fails, 2 for usage. The cloud stays the verdict.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { BASELINE_DIRS, NOT_MEASURED, ROOT, logLines, readContextFile, verdict } from './ratchet.mjs';
import { concurrencyOf, runStage, stopOnSignal } from './run.mjs';
import { productFact } from '../../lib/product.mjs';

const USAGE = 'node rational-trains/ci/static/local.mjs [--context <static context>] [--out <file>]';

export { concurrencyOf };

/**
 * @typedef {{ verdict: string, seconds: number, ran: number, skipped: { tool: string, reason: string }[], judged: ReturnType<typeof verdict> }} LocalCheck
 */

/**
 * Runs the stage here and judges it; a tool that could not run is skipped, and raises and a release's rules stay the cloud's.
 * @param {{ root?: string, staticDir?: string, baselineDir?: string | string[], changed?: { files: string[] } | null, concurrency?: number, appDir?: string, running?: Set<() => void> | null, gates?: string | null, adapters?: import('./registry.mjs').Adapters }} [options]
 * @returns {Promise<LocalCheck>}
 */
export async function localCheck({ root = ROOT, staticDir, baselineDir = BASELINE_DIRS, changed = null, concurrency = concurrencyOf(), appDir, running = null, gates = null, adapters = undefined } = {}) {
  const started = performance.now();
  const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-local-'));
  try {
    await runStage({ root, staticDir, baselineDir, reportDir, appDir, concurrency, running, changed, local: true, log: () => {}, gates, adapters });
    // A tool not installed here is the cloud run's to judge, whatever RT_STATIC_MISSING says (#745).
    const v = verdict({ reportDir, baselineDir, changed: changed && { ...changed, raises: [] }, release: false, missing: 'warn', gates, adapters });
    // #463: a SARIF analyser unavailable here (not installed, say) is the cloud run's to judge, as a tool that did not run.
    const here = (t) => t.state !== 'did not run' && t.state !== 'unavailable';
    const ran = v.tools.filter((t) => t.state === 'ok').length;
    return {
      verdict: v.tools.some((t) => here(t) && t.failed) ? 'FAILED' : ran ? 'PASSED' : NOT_MEASURED,
      seconds: Math.round((performance.now() - started) / 100) / 10,
      ran,
      skipped: v.tools.filter((t) => !here(t)).map((t) => ({ tool: t.tool, reason: t.reason })),
      // The lowering is the cloud run's to print: its command names that run's results, and these are removed.
      judged: { ...v, classes: undefined, tools: v.tools.filter(here).map((t) => ({ ...t, lowerable: [] })) },
    };
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
}

/** @param {LocalCheck} r @returns {string[]} */
export function localLines(r) {
  const skipped = r.skipped.length ? `, ${r.skipped.length} skipped here (the cloud run judges ${r.skipped.length === 1 ? 'it' : 'them'})` : '';
  return [
    `== static here: ${r.verdict} in ${r.seconds.toFixed(1)} s: ${r.ran} ran${skipped}${r.judged.noBaselines ? `; ${r.judged.noBaselines}` : ''}`,
    ...logLines(r.judged).slice(1),
    ...r.skipped.map((s) => `   ${s.tool.padEnd(10)} skipped here: ${s.reason}`),
  ];
}

async function main(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--context', '--out'].includes(argv[i]) || argv[i + 1] === undefined) {
      console.error(`${argv[i]} is not an option here, or has no value\n${USAGE}`);
      return 2;
    }
    flags[argv[i].slice(2)] = argv[i + 1];
  }
  const r = await localCheck({ changed: flags.context ? readContextFile(path.resolve(flags.context)).changed : null, running: stopOnSignal(), gates: productFact('gates') });
  console.log(localLines(r).join('\n'));
  if (flags.out) {
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    fs.writeFileSync(flags.out, `${JSON.stringify({ verdict: r.verdict, seconds: r.seconds, ran: r.ran, skipped: r.skipped.map((s) => s.tool) })}\n`);
  }
  return r.verdict === 'FAILED' ? 1 : 0;
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? '')) process.exitCode = await main(process.argv.slice(2));
