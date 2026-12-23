#!/usr/bin/env node
// node rational-trains/ci/static/declare.mjs <tool>: the module profile (#455), an adapter of this folder read as the static
// seam's declaration, printed. node … declare.mjs --run <tool> [--static-dir <dir>] [--baseline-dir <dir>], under
// RT_SEAM_INVOCATION and RT_SEAM_RESULT: the tool's turn in the stage, as run.mjs takes it, wrapped in the envelope; the
// stage's own result is the raw artifact, static/<tool>.json in the invocation's report folder. node … declare.mjs --module
// <file>, under the same two: a product's module run by the module profile (#462), its run(ctx) answered in the envelope.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { CONTEXT_FILE, readContextFile } from './context.mjs';
import { BASELINE_DIRS, judgeTool } from './ratchet.mjs';
import { configDigest } from './registry.mjs';
import { LIMIT_MS, context, declaredBy, lcovFiles, resultText, shape, stageTool, stopOnSignal } from './run.mjs';
import { onPath } from './on-path.mjs';
import { productFact } from '../../lib/product.mjs';
import { ownVersion } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const USAGE = 'usage: node rational-trains/ci/static/declare.mjs <tool> | --run <tool> [--static-dir <dir>] [--baseline-dir <dir>] | --module <file>';
/** The stage's status, as the envelope's state; `ok` is passed or failed by the ratchet's judgement. */
const STATE_OF = Object.freeze({ off: 'disabled', 'not applicable': 'not-applicable', 'did not run': 'unavailable', unavailable: 'unavailable', failed: 'failed' });
/** The answers a result copies from its invocation. */
const ANSWERS = Object.freeze(['contract', 'source', 'scope', 'component', 'target', 'environment', 'channel']);

/** @param {string} tool @param {string} staticDir */
async function adapterOf(tool, staticDir) {
  const adapter = await import(pathToFileURL(path.join(staticDir, `${tool}.mjs`)).href);
  if (typeof adapter.run !== 'function') throw new Error(`${systemPrefix()}ci/static/${tool}.mjs exports no run(ctx)`);
  return adapter;
}

/** @param {Record<string, unknown>} fields @returns {Record<string, unknown>} the fields that are set */
const setOnly = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null));

/**
 * The adapter's exports as the static seam's declaration: FROM_ROOT, FROM_PATH, FROM_APP, FROM_DIRS (read in `env`) and
 * SYSTEM_ONLY where it applies, the variables FROM_DIRS reads as `invoke.env` (#1258), LIMIT_MS, CLASSES (#2589),
 * REPORT_ONLY as `report` enforcement, and the module's own reasons.
 * @param {string} tool @param {{ staticDir?: string, baselineDir?: readonly string[] | null, env?: NodeJS.ProcessEnv }} [options]
 */
export async function declarationOf(tool, { staticDir = HERE, baselineDir = null, env = process.env } = {}) {
  const adapter = await adapterOf(tool, staticDir);
  const { reportOnly, notLocal, afterTests } = await declaredBy(tool, { staticDir });
  const own = [...(staticDir === HERE ? [] : ['--static-dir', staticDir]), ...(baselineDir ?? []).flatMap((dir) => ['--baseline-dir', dir])];
  /** @type {Set<string>} */
  const read = new Set();
  const watched = new Proxy(env, { get: (target, key) => (typeof key === 'string' && read.add(key), target[/** @type {string} */ (key)]) });
  const applicable = setOnly({ files: adapter.FROM_ROOT, onPath: adapter.FROM_PATH, packages: adapter.FROM_APP, dirs: adapter.FROM_DIRS?.(watched), systemOnly: adapter.SYSTEM_ONLY });
  return {
    contract: 1,
    kind: 'declaration',
    seam: 'static',
    adapter: { id: tool, version: ownVersion() ?? 'unreleased' },
    invoke: setOnly({ profile: 'command', argv: [process.execPath, SELF, '--run', tool, ...own], env: read.size ? [...read] : undefined }),
    enforcement: reportOnly ? 'report' : 'enforce',
    spec: setOnly({
      tool,
      format: 'findings',
      applicable: Object.keys(applicable).length ? applicable : undefined,
      limitMs: adapter.LIMIT_MS,
      classes: adapter.CLASSES,
      module: setOnly({ file: `${systemPrefix()}ci/static/${tool}.mjs`, reportOnly, notLocal, afterTests }),
    }),
  };
}

/**
 * The tool's turn in the stage on the invocation's tree (the working folder), as the envelope's result, judged with the
 * tree's branch context as runStage reads it: a removed config, an unapproved raise and a release's slack included.
 * @param {string} tool @param {Record<string, any>} invocation
 * @param {{ root?: string, staticDir?: string, baselineDir?: readonly string[], gates?: string | null, has?: (bin: string) => boolean, context?: ReturnType<typeof readContextFile>, running?: Set<() => void> | null }} [options]
 */
export async function wrapped(tool, invocation, { root = process.cwd(), staticDir = HERE, baselineDir = BASELINE_DIRS, gates = productFact('gates') ?? null, has = onPath, context = readContextFile(path.join(root, CONTEXT_FILE)), running = null } = {}) {
  const adapter = await adapterOf(tool, staticDir);
  const { afterTests } = await declaredBy(tool, { staticDir });
  const { changed, release } = context;
  const stage = { root, staticDir, baselineDir, limitMs: LIMIT_MS, running, timers: globalThis, local: false, changed, afterTests: afterTests !== null, lcov: afterTests === null ? [] : lcovFiles(invocation.report), has, gates };
  const result = await stageTool(tool, stage);
  const raw = path.join('static', `${tool}.json`);
  fs.mkdirSync(path.join(invocation.report, 'static'), { recursive: true });
  fs.writeFileSync(path.join(invocation.report, raw), resultText(result));
  const judged = judgeTool(tool, { reportDir: invocation.report, baselineDir, gates, changed, release });
  const invalid = judged.state === 'invalid';
  const state = invalid && result.status !== 'ok' ? 'unavailable' : (STATE_OF[result.status] ?? (judged.failed ? 'failed' : 'passed'));
  const reason = invalid ? judged.reason : (result.reason ?? (state === 'disabled' ? 'its baseline is off' : null));
  return {
    ...Object.fromEntries(ANSWERS.map((k) => [k, invocation[k]])),
    kind: 'result',
    seam: 'static',
    adapter: invocation.adapter,
    tool: { version: result.version ?? 'unknown', config: configDigest(adapter, root) },
    state,
    ...setOnly({ reason }),
    ...(['passed', 'failed'].includes(state) ? { payload: { rules: result.rules, total: result.total, metrics: result.metrics } } : {}),
    raw: raw.split(path.sep).join('/'),
  };
}

/**
 * A product's module on the invocation's tree, the working folder, as the envelope's result: its run(ctx) is the system's
 * adapter contract, and anything it throws is `unavailable`, with why. Run only as the module profile's command (#462).
 * @param {string} file @param {Record<string, any>} invocation @param {{ root?: string }} [options]
 */
async function moduleResult(file, invocation, { root = process.cwd() } = {}) {
  const answers = { ...Object.fromEntries(ANSWERS.map((k) => [k, invocation[k]])), kind: 'result', seam: 'static', adapter: invocation.adapter };
  const unknown = { version: 'unknown', config: null };
  let tmp = null;
  try {
    const adapter = await import(pathToFileURL(path.resolve(file)).href);
    if (typeof adapter.run !== 'function') throw new Error(`${path.basename(file)} exports no run(ctx)`);
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-module-'));
    const raw = await adapter.run({ ...context({ tool: invocation.adapter.id, root, tmp }), scope: invocation.scope });
    if (typeof raw?.notApplicable === 'string' && raw.notApplicable.trim()) return { ...answers, tool: unknown, state: 'not-applicable', reason: raw.notApplicable.trim() };
    const { version, rules, total, metrics } = shape(raw, { root });
    return { ...answers, tool: { ...unknown, version: version ?? 'unknown' }, state: 'passed', payload: { rules, total, metrics } };
  } catch (error) {
    return { ...answers, tool: unknown, state: 'unavailable', reason: String(error?.message ?? error).trim() || 'no reason given' };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** @param {string[]} argv @returns {{ tool?: string, module?: string, run: boolean, staticDir: string, baselineDir: string[] | null, wrong?: string }} */
function parsed(argv) {
  /** @type {{ tool?: string, module?: string, run: boolean, staticDir: string, baselineDir: string[] | null }} */
  const out = { run: false, staticDir: HERE, baselineDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--run') out.run = true;
    else if (argv[i] === '--module' && argv[i + 1]) out.module = argv[++i];
    else if (argv[i] === '--static-dir' && argv[i + 1]) out.staticDir = argv[++i];
    else if (argv[i] === '--baseline-dir' && argv[i + 1]) out.baselineDir = [...(out.baselineDir ?? []), argv[++i]];
    else if (!argv[i].startsWith('-') && !out.tool) out.tool = argv[i];
    else return { ...out, wrong: `not understood: ${argv[i]}` };
  }
  return out.tool || out.module ? out : { ...out, wrong: 'no tool named' };
}

/** @param {string[]} argv @returns {Promise<number>} the exit code */
async function main(argv) {
  const { tool, module, run, staticDir, baselineDir, wrong } = parsed(argv);
  if (wrong || !(tool || module)) {
    console.error(`${wrong}\n${USAGE}`);
    return 2;
  }
  if (tool && !run && !module) {
    console.log(JSON.stringify(await declarationOf(tool, { staticDir, baselineDir }), null, 2));
    return 0;
  }
  const [asked, answer] = [process.env.RT_SEAM_INVOCATION, process.env.RT_SEAM_RESULT];
  if (!asked || !answer) {
    console.error(`--run and --module read RT_SEAM_INVOCATION and write RT_SEAM_RESULT, and one is not set\n${USAGE}`);
    return 2;
  }
  const invocation = JSON.parse(fs.readFileSync(asked, 'utf8'));
  const result = module ? await moduleResult(module, invocation) : await wrapped(String(tool), invocation, { staticDir, running: stopOnSignal(), ...(baselineDir ? { baselineDir } : {}) });
  fs.writeFileSync(answer, `${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

// #1313: a product module may leave a timer open; the result is written synchronously, so the host exits on it.
if (isMain(import.meta.url)) process.exit(await main(process.argv.slice(2)));
