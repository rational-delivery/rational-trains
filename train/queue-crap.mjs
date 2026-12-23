#!/usr/bin/env node
// node rational-trains/train/queue-crap.mjs --check --branch train/<version>|<car branch> [--commit <sha>]: the close-out's 0b (#1430), or a fix car's own reading (#1838).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { classRecord } from '../ci/static/classes.mjs';
import { CLASSES } from '../ci/static/crapper.mjs';
import { functionKey } from '../ci/static/functions.mjs';
import { modeUnder } from '../ci/static/policy.mjs';
import { baselineDirs, lowerBaselines, productBaselines, ROOT, readBaseline, updateCommand } from '../ci/static/ratchet.mjs';
import { productAdapters } from '../ci/static/registry.mjs';
import { readJson } from '../lib/files.mjs';
import { loadFacts } from '../lib/product.mjs';
import { gateOn, loadSettings } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { cloudRunCache } from './queue-skip.mjs';

const TOOL = 'crapper';
const HOLDS = 'an enforced crapper holds a car or a release only on a coverage build of the tree being merged (#883)';

/** cloud-test.sh keeps a coverage build's record apart from the branch's ordinary run. @param {string} branch */
export const coverageCache = (branch) => cloudRunCache(branch).replace(/\.json$/, '.coverage.json');

const factsIn = (/** @type {string} */ root) => loadFacts({ settings: loadSettings({ repoRoot: root }) });

/** @param {string} root @param {ReturnType<typeof loadFacts>} [facts] */
function crapBaseline(root, facts = factsIn(root)) {
  try {
    return readBaseline(baselineDirs(productBaselines(facts).dir).map((dir) => path.join(root, path.relative(ROOT, dir))), TOOL);
  } catch {
    return null;
  }
}

/**
 * Whether the tree in `root` (the queue's worktree, the target merged in) enforces crapper, by its baseline and its classes'
 * policies (#2603), and RT_GATES names it, all read from that tree now, never from facts cached before the merge (#974).
 * @param {{ root?: string, facts?: ReturnType<typeof loadFacts>, gates?: string | null }} [o]
 */
export function crapHeld({ root = process.cwd(), facts = factsIn(root), gates = facts.get('gates') } = {}) {
  const mode = gateOn(gates, TOOL) && crapBaseline(root, facts)?.mode;
  if (!mode) return false;
  const served = productAdapters({ root }).tools.get(TOOL)?.declaration?.spec.classes ?? CLASSES;
  return modeUnder({ mode, served, record: classRecord(root, facts.get('analysisClasses')).classes }) === 'enforce';
}

/** @param {Record<string, any>} record */
const crapperOf = (record) => (record.staticAnalysis?.tools ?? []).find((/** @type {any} */ t) => t?.tool === TOOL);

/** A release into main leaves no slack (#1381). @param {Record<string, any>} record */
function slackRefusal(record) {
  const below = crapperOf(record).lowerable ?? [];
  return below.length ? `crapper is below its baseline in run ${record.run}: ${below.map((/** @type {any} */ r) => `${r.rule} ${r.count} < ${r.baseline}`).join(', ')}, and a release into main leaves no slack: lower it (${updateCommand(TOOL, record.run)}) and push` : null;
}

/** @typedef {{ run: string, commit: string | null, list: string[] } | null} FunctionList the baseline's, null before its first */

/**
 * A missing list is never read as an empty one (#1430).
 * @param {Record<string, any> | null} record @param {FunctionList} base
 * @returns {{ added: any[], base: NonNullable<FunctionList> } | { unavailable: string }}
 */
export function addedFunctions(record, base) {
  const now = crapperOf(record ?? {})?.functions;
  if (!Array.isArray(now)) return { unavailable: `run ${record?.run ?? '(none)'} records no function list: it predates #1430` };
  if (!base) return { unavailable: "crapper's baseline records no function list yet: the release's lowering writes one from its coverage build" };
  const left = new Map();
  for (const k of base.list) left.set(k, (left.get(k) ?? 0) + 1);
  const added = now.filter((f) => {
    const n = left.get(functionKey(f)) ?? 0;
    left.set(functionKey(f), n - 1);
    return n <= 0;
  });
  return { added, base };
}

const placeOf = (/** @type {any} */ f) => (!f.file ? 'no one file is its module' : f.line ? `${f.file}:${f.line}` : f.lines ? `${f.file}, line ambiguous: ${f.lines.join(', ')}` : `${f.file}, line not found`);

/** @param {Record<string, any> | null} record @param {FunctionList} base */
export function addedLine(record, base) {
  const a = addedFunctions(record, base);
  if ('unavailable' in a) return `which functions over 30 are new cannot be said: ${a.unavailable}`;
  const against = `against the baseline's list from run ${a.base.run}${a.base.commit ? ` (${a.base.commit})` : ''}`;
  return a.added.length ? `new over 30 ${against}: ${a.added.map((f) => `${functionKey(f)} (${placeOf(f)}) CRAP ${f.crap}`).join('; ')}` : `no function over 30 is new ${against}`;
}

const listIn = (/** @type {string} */ root) => /** @type {FunctionList} */ (crapBaseline(root)?.functions ?? null);

/** @param {Record<string, any> | null} record @param {FunctionList} base */
const named = (record, base) => (crapperOf(record ?? {})?.state === 'ok' && crapperOf(record ?? {}).failed ? `; ${addedLine(record, base)}` : '');

/**
 * Null when the coverage build's record holds `head`; else why not. A `not applicable` or missing result never holds.
 * @param {Record<string, any> | null} record @param {string} head @param {boolean} [release] into main
 */
export function crapRefusal(record, head, release = false) {
  if (!record?.run) return 'no coverage build of the tree being merged is recorded';
  const commit = String(record.commit ?? '');
  if (!record.coverageBuild || !/^[0-9a-f]{7,40}$/.test(commit) || !String(head).startsWith(commit)) return `run ${record.run} is not a clean coverage build of ${String(head).slice(0, 8)}`;
  const tool = crapperOf(record);
  if (tool?.state !== 'ok') return `crapper ${tool?.state ?? 'has no result'} in run ${record.run}${tool?.reason ? ` (${tool.reason})` : ''}`;
  if (tool.failed) return `crapper is above its baseline in run ${record.run}: ${(tool.increases ?? []).map((/** @type {any} */ r) => `${r.rule} ${r.count} > ${r.baseline}`).join(', ') || 'a rule failed'}`;
  return release ? slackRefusal(record) : null;
}

/**
 * The head's own coverage build, reused when recorded, else taken now (`build: false`, 0b's: never); its verdict alone is
 * not asked (an instrumented test may time out), crapper's is. Throws when it does not hold. @returns {string} the run that holds it
 * @param {{ sh: Function, head: string, log: (line: string) => void, readCache?: (file: string) => any, release?: boolean, branch?: string | null, build?: boolean, base?: FunctionList }} o
 */
export function crapGate({ sh, head, log, readCache = readJson, release = false, branch = null, build = true, base = listIn(process.cwd()) }) {
  const file = coverageCache(branch ?? sh('git', ['branch', '--show-current']).trim());
  const before = readCache(file);
  const refused = crapRefusal(before, head, release);
  if (!refused) {
    log(`== CRAP: run ${before.run} already measured ${head.slice(0, 8)} within crapper's baseline; ${addedLine(before, base)}`);
    return before.run;
  }
  if (!build) throw new Error(`${refused}${named(before, base)}`);
  try {
    sh(`${systemPrefix()}ci/cloud-test.sh`, ['--coverage', 'release-queue'], { inherit: true });
  } catch (error) {
    log(`== the coverage build ended with an error (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): crapper's own result decides`);
  }
  const now = readCache(file);
  const fresh = now?.run && now.run !== before?.run;
  const why = fresh ? crapRefusal(now, head, release) : 'the coverage build left no record of its own';
  if (why) throw new Error(`${why}: ${HOLDS}${fresh ? named(now, base) : ''}`);
  log(`== CRAP: run ${now.run} measured ${head.slice(0, 8)} within crapper's baseline; ${addedLine(now, base)}`);
  return now.run;
}

const byTool = (/** @type {{ tool: string }} */ x) => x.tool === TOOL;
const byFile = (/** @type {string} */ file) => path.basename(file) === `${TOOL}.json`;

/**
 * The release's lowering, crapper's from a coverage build of `commit` (the release's own run reads it not applicable: #974).
 * A dry run takes no build: with none recorded it says so and lowers the rest.
 * @param {{ commit: string, write?: boolean, copy?: boolean, sh: Function, log: (line: string) => void, dryRun?: boolean, held?: boolean, lower?: typeof lowerBaselines, readCache?: (file: string) => any }} o
 */
export function releaseBaselines({ commit, write = false, copy, sh, log, dryRun = false, held = crapHeld(), lower = lowerBaselines, readCache = readJson }) {
  const base = lower({ commit, write, copy });
  if (!held) return base;
  const stale = dryRun ? crapRefusal(readCache(coverageCache(sh('git', ['branch', '--show-current']).trim())), commit) : null;
  if (stale) {
    log(`== CRAP: ${stale}: the release takes a coverage build of ${commit.slice(0, 8)} and lowers crapper from it`);
    return base;
  }
  const run = crapGate({ sh, head: commit, log, readCache });
  if (run === base.run) return base;
  const crap = lower({ commit, write, copy, findRunImpl: () => run });
  /** @param {'lowered' | 'above' | 'didNotRun' | 'passedOver' | 'invalid' | 'notComparable' | 'files' | 'writes'} key @param {(x: any) => boolean} own */
  const swap = (key, own) => [...(base[key] ?? []).filter((x) => !own(x)), ...(crap[key] ?? []).filter(own)];
  return {
    ...base,
    run: `${base.run} (crapper: ${run})`,
    lowered: swap('lowered', byTool),
    above: swap('above', byTool),
    didNotRun: swap('didNotRun', byTool),
    passedOver: swap('passedOver', byTool),
    invalid: swap('invalid', byTool),
    notComparable: swap('notComparable', byTool),
    files: swap('files', byFile),
    writes: swap('writes', ([file]) => byFile(file)),
  };
}

/**
 * Exits 0 passes, 1 refuses, 3 not enforced in `root`; never a build of its own.
 * @param {{ branch: string, commit: string, root?: string, log?: (line: string) => void, held?: boolean, readCache?: (file: string) => any }} o
 */
export function check({ branch, commit, root = process.cwd(), log = console.log, held = crapHeld({ root }), readCache = readJson }) {
  const train = /^train\//.test(branch);
  if (!held) {
    log(`== ${train ? '0b: ' : ''}crapper is not enforced in this tree (its baseline or RT_GATES)${train ? ': 0b may read "not needed"' : ''}`);
    return 3;
  }
  const noBuild = () => {
    throw new Error('0b takes no coverage build of its own');
  };
  try {
    const run = crapGate({ sh: noBuild, head: commit, log, readCache, branch, build: false, base: listIn(root) });
    log(train ? `== 0b passes for ${branch} at ${commit.slice(0, 12)} (run ${run}) until its head moves: a fix car or a merge from main after it takes 0b again before 2b` : `== crapper passes for ${branch} at ${commit.slice(0, 12)} (run ${run}): the train's 0b reads it again on its branch once the car merges`);
    return 0;
  } catch (error) {
    const message = String(/** @type {any} */ (error)?.message ?? error);
    log(train ? `!! 0b: ${message}: an excess is a fix car of the close-out before 2b; a stale or missing record is ${systemPrefix()}ci/coverage-worktree.sh ${branch} again` : `!! crapper on ${branch}: ${message}: a stale or missing record is ${systemPrefix()}ci/cloud-test.sh --coverage again, from the car's worktree`);
    return 1;
  }
}

/** @param {string} branch */
function tipOf(branch) {
  const git = (/** @type {string[]} */ args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    git(['fetch', '-q', 'origin']);
  } catch {
    // No origin here: the local branch is the tip.
  }
  for (const ref of [`refs/remotes/origin/${branch}^{commit}`, `${branch}^{commit}`]) {
    try {
      return git(['rev-parse', '-q', '--verify', ref]);
    } catch {
      // Not this ref: the next.
    }
  }
  return null;
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { check: { type: 'boolean', default: false }, branch: { type: 'string' }, commit: { type: 'string' } } });
  const commit = a.commit ?? (a.check && a.branch ? tipOf(a.branch) : null);
  if (!a.check || !/^(?:train\/[\w.-]+|[\w-]+\/\d+-[\w.-]+)$/.test(a.branch ?? '') || !/^[0-9a-f]{7,40}$/.test(commit ?? '')) {
    console.error(`usage: node ${systemPrefix()}train/queue-crap.mjs --check --branch train/<version>|<kind>/<car>-<slug> [--commit <sha>]${a.branch && !commit ? ` (${a.branch} names no commit here)` : ''}`);
    process.exit(64);
  }
  process.exitCode = check({ branch: a.branch, commit });
}
