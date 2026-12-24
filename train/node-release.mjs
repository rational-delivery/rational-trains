#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/node-release.mjs --write <version>
//   node rational-trains/train/node-release.mjs --check
// The official Node a release runs on, lib/node-release.json, which the artifact's manifest carries: --write takes each platform's
// sha256 from nodejs.org, when Node is raised; no build ever reads it from there.
// 0 written, or the record is good; 1 nodejs.org not read, or the record refused; 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { readJson } from '../lib/files.mjs';
import { meets, nodeFloor } from '../lib/runtime.mjs';
import { systemRoot } from '../lib/system-root.mjs';
import { NODE_RECORD, sumsOf } from './release-artifact.mjs';

const USAGE = 'node rational-trains/train/node-release.mjs --write <version> | --check';
const VERSION = /^\d+\.\d+\.\d+$/;
const READ_MS = 30_000;
export const PLATFORMS = Object.freeze(['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64']);

/** @typedef {import('./release-artifact.mjs').NodeRelease} NodeRelease */

/** nodejs.org's own name; gzip, which every tar reads. @param {string} version @param {string} platform */
const archiveName = (version, platform) => `node-v${version}-${platform}.tar.gz`;

/** Why no release may run on the record, one line each. @param {Partial<NodeRelease> | null} record @param {string} root the tree whose engines.node it meets @returns {string[]} */
function problemsOf(record, root) {
  const version = String(record?.version);
  if (!VERSION.test(version)) return [`${NODE_RECORD} names no Node version x.y.z`];
  const floor = nodeFloor(root);
  const below = floor && !meets(version, floor) ? [`${NODE_RECORD}: Node ${version} is below package.json's engines.node, >=${floor}`] : [];
  const missing = PLATFORMS.filter((p) => !/^[0-9a-f]{64}$/.test(String(record?.archives?.[archiveName(version, p)])));
  return [...below, ...missing.map((p) => `${NODE_RECORD}: no sha256 for ${p}, ${archiveName(version, p)}`)];
}

/** @param {string} version @param {typeof fetch} get @returns {Promise<NodeRelease>} */
async function official(version, get) {
  const url = `https://nodejs.org/dist/v${version}/SHASUMS256.txt`;
  const res = await get(url, { signal: AbortSignal.timeout(READ_MS) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const sums = sumsOf(await res.text());
  const names = PLATFORMS.map((p) => archiveName(version, p)).filter((name) => sums.has(name));
  return { version, archives: Object.fromEntries(names.map((name) => [name, String(sums.get(name))])) };
}

/** @param {string[]} argv @returns {{ write?: string, check?: boolean } | null} */
function parsed(argv) {
  try {
    const { values } = parseArgs({ args: argv, options: { write: { type: 'string' }, check: { type: 'boolean' } } });
    const fits = values.write === undefined ? values.check : !values.check && VERSION.test(values.write);
    return fits ? values : null;
  } catch {
    return null;
  }
}

/** @param {string[]} argv @param {{ root?: string, get?: typeof fetch, log?: (line: string) => void, error?: (line: string) => void }} [io] @returns {Promise<number>} */
export async function main(argv, { root = systemRoot(), get = fetch, log = console.log, error = console.error } = {}) {
  const a = parsed(argv);
  if (!a) {
    error(USAGE);
    return 2;
  }
  const file = path.join(root, NODE_RECORD);
  try {
    const record = a.write ? await official(a.write, get) : readJson(file, null);
    const problems = problemsOf(record, root);
    for (const line of problems) error(`!! ${line}`);
    if (problems.length) return 1;
    if (a.write) fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
    log(`== ${NODE_RECORD}${a.write ? ' written' : ''}: Node ${record?.version}, ${PLATFORMS.join(', ')}`);
    return 0;
  } catch (e) {
    error(`!! node-release: ${/** @type {Error} */ (e).message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
