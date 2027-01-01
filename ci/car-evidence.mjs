#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/car-evidence.mjs [cloud-test.sh's arguments]
// A car's test step by RT_TEST_SOURCE (#1198): the cloud run, or the PR head's required CI checks waited for and written
// where a cloud run's record goes, the journal's row with it. Exit 0 passed; 1 not passed; 2 no test source it can read.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from '../lib/main.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { productHost } from '../lib/code-host/hosts.mjs';
import { cloudRunCache } from '../train/queue-skip.mjs';
import { cacheRecord, ciChecks, patient, testSource } from './ci-status.mjs';

const CLOUD_TEST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cloud-test.sh');

/** @typedef {import('./ci-status.mjs').CiSource} CiSource */
/** @typedef {{ number: number, head: string }} OpenPr */

/** @param {string | null | undefined} value RT_TEST_SOURCE @param {string} [rt] */
export const testStep = (value, rt = systemPrefix()) => (value?.startsWith('ci:') ? `node ${rt}ci/car-evidence.mjs` : `${rt}ci/cloud-test.sh`);

/** RT_TEST_SOURCE as set, null where the settings cannot be read. @returns {string | null} */
export function sourceSetting() {
  try {
    return loadSettings().get('testSource') ?? null;
  } catch {
    return null;
  }
}

/** @param {string} branch @param {Pick<import('../lib/code-host/hosts.mjs').Adapter, 'ownPr' | 'runner'>} [host] @returns {OpenPr | null} */
export function openPr(branch, host = productHost()) {
  try {
    const { state, number, head } = host.ownPr(host.runner, branch);
    return state === 'OPEN' ? { number, head } : null;
  } catch {
    return null;
  }
}

/** @param {string[]} args */
const gitOut = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
/** @param {{ cache: string, pr: number }} o */
const journal = async (o) => (await import('../quality/write-test-run.mjs')).writeTestRun(o);

/**
 * @param {CiSource} source
 * @param {{ git?: (args: string[]) => string, prOf?: (branch: string) => OpenPr | null, host?: import('./ci-status.mjs').Host, clock?: Parameters<typeof patient>[2], cacheOf?: (branch: string) => string, writeRun?: (o: { cache: string, pr: number }) => Promise<{ ok: boolean, runId?: string, error?: string }>, say?: (s: string) => void }} [io]
 * @returns {Promise<0 | 1>}
 */
async function collect(source, { git = gitOut, prOf = openPr, host, clock, cacheOf = cloudRunCache, writeRun = journal, say = console.log } = {}) {
  const branch = git(['branch', '--show-current']);
  const local = git(['rev-parse', 'HEAD']);
  const pr = branch ? prOf(branch) : null;
  if (!pr) {
    say(`car-evidence: no open PR for ${branch || 'a detached HEAD'}: push the branch and open its PR first, the evidence is its head's CI`);
    return 1;
  }
  if (pr.head !== local) {
    say(`car-evidence: PR #${pr.number}'s head is ${pr.head.slice(0, 7)} and this worktree is at ${local.slice(0, 7)}: push first, the evidence is the PR head's CI`);
    return 1;
  }
  const result = await patient(ciChecks(source, host), source.timeoutMinutes, clock).read(pr.head);
  const record = cacheRecord(result, branch, { host: source.host });
  const file = cacheOf(branch);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  const row = await writeRun({ cache: file, pr: pr.number });
  say(`== quality data: ${row.ok ? `${row.runId}: the run row written` : `not written (${row.error}); the reading stands`}`);
  say(`car-evidence: ${record.verdict} on ${pr.head.slice(0, 7)} (PR #${pr.number})${result.reason ? `, ${result.reason}` : ''}${record.report ? ` · ${record.report}` : ''}`);
  return result.state === 'passed' ? 0 : 1;
}

/** @param {string[]} argv */
const cloudRun = (argv) => spawnSync(CLOUD_TEST, argv, { stdio: 'inherit' }).status ?? 1;

/**
 * @param {string[]} argv
 * @param {Parameters<typeof collect>[1] & { source?: () => import('./ci-status.mjs').TestSource, cloud?: (argv: string[]) => number, warn?: (s: string) => void }} [io]
 */
export async function main(argv, { source = () => testSource(loadSettings().get('testSource')), cloud = cloudRun, warn = console.error, ...io } = {}) {
  let declared;
  try {
    declared = source();
  } catch (error) {
    warn(`car-evidence: ${/** @type {Error} */ (error).message}`);
    return 2;
  }
  if (declared.kind !== 'ci') return cloud(argv);
  if (argv.length) warn(`car-evidence: ${argv.join(' ')} left aside: the cloud run's arguments, and the test source is the product's CI`);
  return collect(declared, io);
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
