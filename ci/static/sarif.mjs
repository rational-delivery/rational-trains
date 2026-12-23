#!/usr/bin/env node
// node rational-trains/ci/static/sarif.mjs --declaration <file>, under RT_SEAM_INVOCATION and RT_SEAM_RESULT: the SARIF
// profile (#463), a product's analyser declared with spec.format sarif: its argv run on the tree, its SARIF 2.1.0 (stdout,
// or spec.sarif.output) kept raw and answered in the envelope, passed, failed or unavailable.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isObject } from './context.mjs';
import { NOT_RUN } from './registry.mjs';
import { shape } from './run.mjs';
import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { ownArgv } from '../../lib/seams/validate.mjs';

const USAGE = 'usage: node rational-trains/ci/static/sarif.mjs --declaration <file>   (under RT_SEAM_INVOCATION and RT_SEAM_RESULT)';
const MAX_OUTPUT = 256 * 1024 * 1024;
const ANSWERS = Object.freeze(['contract', 'seam', 'adapter', 'source', 'scope', 'component', 'target', 'environment', 'channel']);
const NO_RULE = '(no rule id)';
const NOT_FOUND = new Set(['pass', 'notApplicable']);

const text = (/** @type {unknown} */ v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const lastLine = (/** @type {string} */ s) => String(s ?? '').trim().split('\n').at(-1) ?? '';

/** @param {any} inv @returns {string} */
const whyFailed = (inv) => text(inv.exitCodeDescription) ?? (Array.isArray(inv.toolExecutionNotifications) ? inv.toolExecutionNotifications.map((n) => text(n?.message?.text)).find(Boolean) : null) ?? `exit ${inv.exitCode ?? inv.exitSignalName ?? 'unknown'}`;

/** #463: a suppression under review or rejected leaves its result counted. @param {any} result */
const isSuppressed = (result) => Array.isArray(result.suppressions) && result.suppressions.length > 0 && !result.suppressions.some((s) => s?.status === 'underReview' || s?.status === 'rejected');

/** @param {string} uri @returns {string} */
function fileOf(uri) {
  if (uri.startsWith('file:')) return fileURLToPath(uri);
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

/** @param {any} result @param {any} run @returns {{ file?: string, line?: number }} */
function placeOf(result, run) {
  const at = result.locations?.[0]?.physicalLocation;
  const uri = text(at?.artifactLocation?.uri) ?? text(run.artifacts?.[at?.artifactLocation?.index]?.location?.uri);
  if (!uri) return {};
  const line = at.region?.startLine;
  return { file: fileOf(uri), ...(Number.isInteger(line) && line > 0 ? { line } : {}) };
}

/** @param {any} run @returns {(result: any) => { id: string, level: string | null }} */
function rulesOf(run) {
  const list = Array.isArray(run.tool?.driver?.rules) ? run.tool.driver.rules : [];
  const byId = new Map(list.filter((r) => text(r?.id)).map((r) => [r.id, r]));
  return (result) => {
    const index = Number.isInteger(result.ruleIndex) ? result.ruleIndex : result.rule?.index;
    const id = text(result.ruleId) ?? text(result.rule?.id) ?? text(list[index]?.id);
    const meta = (id && byId.get(id)) ?? list[index];
    return { id: id ?? NO_RULE, level: text(meta?.defaultConfiguration?.level) };
  };
}

/**
 * A SARIF 2.1.0 log by the profile; throws on one that is not, never a quiet zero. No finding carries its message, which can
 * hold the secret it found (#2656).
 * @param {any} log @param {{ declared?: string[] }} [options]
 * @returns {{ version: string | null, findings: Record<string, any>[], metrics: { suppressed: number }, failed?: string }}
 */
export function normalize(log, { declared = [] } = {}) {
  if (!isObject(log) || log.version !== '2.1.0' || !Array.isArray(log.runs)) throw new Error('its output is no SARIF 2.1.0 log (a "version" of "2.1.0" and a "runs" array)');
  /** @type {Record<string, any>[]} */
  const findings = declared.map((rule) => ({ rule, count: 0 }));
  const failures = [];
  let [version, suppressed] = [/** @type {string | null} */ (null), 0];
  log.runs.forEach((run, r) => {
    if (!isObject(run)) throw new Error(`its run ${r} is not an object`);
    version ??= text(run.tool?.driver?.semanticVersion) ?? text(run.tool?.driver?.version);
    const failed = (Array.isArray(run.invocations) ? run.invocations : []).filter((inv) => inv?.executionSuccessful === false).map(whyFailed);
    failures.push(...failed);
    if (!Array.isArray(run.results) && failed.length) return;
    if (!Array.isArray(run.results)) throw new Error(`its run ${r} has no "results" array, which SARIF leaves out only where the tool did not run`);
    const ruleOf = rulesOf(run);
    run.results.forEach((result, i) => {
      if (!isObject(result)) throw new Error(`its run ${r}, result ${i} is not an object`);
      if (NOT_FOUND.has(result.kind)) return;
      if (isSuppressed(result)) suppressed += 1;
      else {
        const rule = ruleOf(result);
        findings.push({ rule: rule.id, severity: text(result.level) ?? rule.level ?? 'warning', ...placeOf(result, run) });
      }
    });
  });
  return { version, findings, metrics: { suppressed }, ...(failures.length ? { failed: [...new Set(failures)].join('; ') } : {}) };
}

/** @typedef {import('node:child_process').SpawnSyncReturns<string>} Ran */

/** @param {Ran} ran */
const said = (ran) => `exit ${ran.status ?? ran.signal}: ${lastLine(ran.stderr)}`;

/** The analyser run on the tree, and the SARIF it wrote. @param {string} file @param {Record<string, any>} decl @param {string} root @returns {{ ran: Ran, sarif: string }} */
function analysed(file, decl, root) {
  const output = decl.spec.sarif?.output ? path.join(root, decl.spec.sarif.output) : null;
  const [cmd, ...args] = ownArgv(file, decl);
  if (output) fs.rmSync(output, { force: true });
  const ran = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', maxBuffer: MAX_OUTPUT, stdio: ['ignore', output ? 'ignore' : 'pipe', 'pipe'] });
  const code = /** @type {NodeJS.ErrnoException | undefined} */ (ran.error)?.code;
  if (ran.error) throw new Error(`${cmd} ${code === 'ENOBUFS' ? `wrote more than ${MAX_OUTPUT / 1024 / 1024} MB` : `cannot be started (${code ?? ran.error.message})`}`);
  if (!output && !ran.stdout.trim()) throw new Error(`it wrote no SARIF (${said(ran)})`, { cause: NOT_RUN.noResult });
  if (!output) return { ran, sarif: ran.stdout };
  try {
    return { ran, sarif: fs.readFileSync(output, 'utf8') };
  } catch (error) {
    throw new Error(`it wrote no SARIF to ${decl.spec.sarif.output} (${/** @type {NodeJS.ErrnoException} */ (error).code ?? error}; ${said(ran)})`, { cause: NOT_RUN.noResult });
  }
}

/** @param {string} sarif @param {Ran} ran @returns {unknown} */
function parsed(sarif, ran) {
  try {
    return JSON.parse(sarif);
  } catch (error) {
    throw new Error(`its SARIF is not JSON (${/** @type {Error} */ (error).message}; ${said(ran)})`);
  }
}

/**
 * The declaration's analyser on the tree (the working folder), as the envelope's result: SARIF that reads is passed, or
 * failed where an invocation says it did not succeed; no SARIF at all is no result (#2220), its why thrown; anything else
 * is unavailable, with why.
 * @param {string} file @param {Record<string, any>} invocation @param {{ root?: string }} [options]
 */
function answer(file, invocation, { root = process.cwd() } = {}) {
  const answers = { ...Object.fromEntries(ANSWERS.map((k) => [k, invocation[k]])), kind: 'result' };
  let raw = null;
  try {
    const decl = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { ran, sarif } = analysed(file, decl, root);
    raw = `${decl.spec.tool}.sarif`;
    fs.writeFileSync(path.join(invocation.report, raw), sarif);
    const { failed, ...counted } = normalize(parsed(sarif, ran), { declared: decl.spec.sarif?.rules ?? [] });
    const { version, rules, total, metrics } = shape(counted, { root });
    return { ...answers, tool: { version: version ?? 'unknown', config: null }, state: failed ? 'failed' : 'passed', ...(failed ? { reason: `its invocation did not succeed: ${failed}` } : {}), payload: { rules, total, metrics }, raw };
  } catch (error) {
    if (/** @type {Error} */ (error)?.cause === NOT_RUN.noResult) throw error;
    return { ...answers, tool: { version: 'unknown', config: null }, state: 'unavailable', reason: text(/** @type {Error} */ (error)?.message) ?? 'no reason given', ...(raw ? { raw } : {}) };
  }
}

/** @param {string[]} argv @returns {number} the exit code */
function main(argv) {
  const [asked, answered] = [process.env.RT_SEAM_INVOCATION, process.env.RT_SEAM_RESULT];
  if (argv.length !== 2 || argv[0] !== '--declaration' || !asked || !answered) {
    console.error(USAGE);
    return 2;
  }
  let result;
  try {
    result = answer(argv[1], JSON.parse(fs.readFileSync(asked, 'utf8')));
  } catch (error) {
    if (/** @type {Error} */ (error)?.cause !== NOT_RUN.noResult) throw error;
    console.error(/** @type {Error} */ (error).message);
    return 3;
  }
  fs.writeFileSync(answered, `${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
