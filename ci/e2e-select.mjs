#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/e2e-select.mjs [--base <ref>] [--files <a,b>]: the flows a car's change reaches, for --flows
//   printf '%s' "$findings" | node rational-trains/ci/e2e-select.mjs --record <run> --branch <b> --commit <c> --verdict <v> [--report <url>] [--url <u>] [--label <l>]
// Both keep what the car report reads in <cache>/rt-cloud-e2e[-<deployment>]/<branch>: the selection and the run.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { cacheDir } from '../lib/files.mjs';
import { loadProduct, NONE } from '../lib/product.mjs';
import { changesSince, contextOf, gitIn } from './select-tests.mjs';

const USAGE = 'node rational-trains/ci/e2e-select.mjs [--base <ref>] [--files <a,b>] | --record <run> --branch <b> --commit <c> --verdict <v> [--report <url>] [--url <u>] [--label <l>]  (findings.json on stdin)';

/** The folder both records live in. @param {Record<string, string | undefined>} [env] */
const e2eCache = (env = process.env) => cacheDir('cloud-e2e', { env });
/** A branch's name as the wrappers tag it. @param {string} branch */
export const branchTag = (branch) => String(branch).replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 100);

const ROOT_MARK = ':/';

/** The first root entry that is no clean path from the repository's root stops the selection. @param {Record<string, string[]>} covers */
function checkRootEntries(covers) {
  for (const [id, entries] of Object.entries(covers)) {
    const bad = entries.find((c) => c.startsWith(ROOT_MARK) && c.slice(ROOT_MARK.length).replace(/\/$/, '').split('/').some((part) => ['', '.', '..'].includes(part)));
    if (bad !== undefined) throw new Error(`the flow ${id} covers "${bad}": after ${ROOT_MARK} comes a path from the repository's root, with no empty, "." or ".." part`);
  }
}

/**
 * The flows `changed` (paths from the repository's root) reaches, in `covers`' order: an entry that opens with `:/` is
 * a path from the repository's root, any other one from the app's folder.
 * @param {{ changed: string[], covers: Record<string, string[]>, appDir: string, qaDir: string }} options
 * @returns {string[]}
 */
export function flowsReached({ changed, covers, appDir, qaDir }) {
  checkRootEntries(covers);
  const inApp = changed.map((f) => (appDir === '.' ? f : f.startsWith(`${appDir}/`) ? f.slice(appDir.length + 1) : null)).filter((f) => f != null);
  const reaches = (/** @type {string} */ c) => (c.startsWith(ROOT_MARK) ? changed.some((f) => f.startsWith(c.slice(ROOT_MARK.length))) : inApp.some((f) => f.startsWith(c)));
  return Object.entries(covers)
    .filter(([id, entries]) => changed.includes(path.posix.join(qaDir, 'flows', `${id}.mjs`)) || entries.some(reaches))
    .map(([id]) => id);
}

/**
 * The run as the car report reads it, from the findings.json text the build uploaded (anything, never thrown on).
 * @param {string} text
 * @param {{ run: string, branch: string, commit: string, verdict: string, report?: string | null, url?: string | null, label?: string | null, at?: string }} meta
 */
export function runRecord(text, { run, branch, commit, verdict, report = null, url = null, label = null, at = new Date().toISOString() }) {
  let f = null;
  try {
    f = JSON.parse(text);
  } catch {}
  const flows = Array.isArray(f?.flows) ? f.flows.filter((x) => x && typeof x === 'object').map((x) => ({ id: String(x.id), status: x.status === 'passed' ? 'passed' : 'failed', error: x.error ? String(x.error).split('\n')[0].slice(0, 300) : null })) : [];
  return { run, branch, commit, label, url: url || null, verdict, line: typeof f?.line === 'string' ? f.line : null, flows, report: f && report ? report : null, at };
}

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, stdin?: () => string, print?: (s: string) => void, warn?: (s: string) => void }} [io]
 */
export async function main(argv, { cwd = process.cwd(), env = process.env, stdin = () => fs.readFileSync(0, 'utf8'), print = (s) => process.stdout.write(`${s}\n`), warn = (s) => process.stderr.write(`${s}\n`) } = {}) {
  /** @type {Record<string, string | undefined>} */
  let a;
  try {
    const text = { type: /** @type {const} */ ('string') };
    ({ values: a } = /** @type {any} */ (parseArgs({ args: argv, options: { base: text, files: text, record: text, branch: text, commit: text, verdict: text, report: text, url: text, label: text } })));
    if (a.record && !(a.branch && a.commit && a.verdict)) throw new Error('--record takes --branch, --commit and --verdict');
  } catch (error) {
    warn(`${error instanceof Error ? error.message : String(error)}\nusage: ${USAGE}`);
    return 2;
  }
  const dir = e2eCache(env);
  fs.mkdirSync(dir, { recursive: true });
  if (a.record) {
    const record = runRecord(stdin(), /** @type {any} */ ({ ...a, run: a.record }));
    fs.writeFileSync(path.join(dir, `${branchTag(record.branch)}.json`), `${JSON.stringify(record, null, 2)}\n`);
    return 0;
  }
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
  const git = gitIn(root);
  const branch = git(['branch', '--show-current']).trim() || 'detached';
  const commit = `${git(['rev-parse', 'HEAD']).trim()}${git(['status', '--porcelain']).trim() ? '-dirty' : ''}`;
  /** @type {string[]} */
  let flows = [];
  let reason;
  try {
    const { appDir, qaDir } = loadProduct({ env });
    if (qaDir === NONE) reason = 'the product has no end-to-end flows (RT_QA_DIR=none)';
    else {
      let changed = a.files?.split(',').map((f) => f.trim()).filter(Boolean);
      if (!changed) {
        const base = (await contextOf({ ref: a.base, root, git }))?.base;
        if (!base?.mergeBase) throw new Error(`the base cannot be read${base?.error ? `: ${base.error}` : ''}`);
        changed = changesSince(git, base.mergeBase).map(([, file]) => file);
      }
      const { COVERS } = await import(path.resolve(root, qaDir, 'flows/index.mjs'));
      flows = flowsReached({ changed, covers: COVERS, appDir, qaDir });
      reason = flows.length ? `the change reaches ${flows.length} of ${Object.keys(COVERS).length} flows` : `the change reaches no flow's folders (${changed.length} file${changed.length === 1 ? '' : 's'})`;
    }
  } catch (error) {
    warn(`e2e: the flows could not be selected: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  fs.writeFileSync(path.join(dir, `${branchTag(branch)}.selection.json`), `${JSON.stringify({ branch, commit, flows, reason, at: new Date().toISOString() }, null, 2)}\n`);
  warn(`e2e: ${flows.length ? flows.join(', ') : 'none'} (${reason})`);
  print(flows.join(','));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
