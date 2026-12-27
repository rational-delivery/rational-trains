#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/sweep-build.mjs --app <dir> --out <dir> --log <file> [--root <dir>]
//   node rational-trains/ci/sweep-build.mjs --resolve [--root <dir>]
// The layout sweep's build (#1937): RT_SWEEP_BUILD's command run by the shell in the app's folder, its log to --log, and
// the folder it writes copied to --out. --resolve prints the build in force as RT_SWEEP_BUILD writes it, the default
// included, for the launcher to hand on whole. Exit 1 when the build fails or leaves no folder, or the setting cannot be read.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { productFact } from '../lib/product.mjs';
import { wordsOf } from '../lib/seams/product-adapter.mjs';
import { ConfigError, NONE } from '../lib/settings.mjs';

const VARIABLE = 'RT_SWEEP_BUILD';
const DEFAULT_FOLDER = 'build';

/** @typedef {{ folder: string, command: string, from: string }} Build */

/**
 * The build RT_SWEEP_BUILD names: null for none; unset, the product adapter's run of the build script into build.
 * @param {string} root @param {{ value?: string | null, install?: string | null }} [options] @returns {Build | null}
 */
export function sweepBuildOf(root, { value = productFact('sweepBuild'), install = productFact('installCommand') } = {}) {
  if (value === NONE) return null;
  if (value) {
    const at = value.indexOf(' ');
    return { folder: value.slice(0, at), command: value.slice(at + 1), from: `${VARIABLE}=${value}` };
  }
  try {
    const { pm } = wordsOf(root, { install });
    return { folder: DEFAULT_FOLDER, command: `${pm} run build`, from: `${VARIABLE} unset: the product adapter's build script` };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    throw new ConfigError(`${VARIABLE} is unset, and the product adapter cannot run a build script: ${error.message}. Or set ${VARIABLE} to the folder and the command, or none`);
  }
}

/** The last `count` lines of a file. @param {string} file @param {number} count */
const tail = (file, count) => fs.readFileSync(file, 'utf8').split('\n').slice(-count - 1).join('\n');

/**
 * Runs the build and copies its folder; the lines to print, and the exit. @param {{ app: string, out: string, log: string, build: Build | null }} run
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runSweepBuild({ app, out, log, build }) {
  if (!build) return { status: 0, stdout: `== ${VARIABLE} is none: nothing to build\n`, stderr: '' };
  const fd = fs.openSync(log, 'w');
  const r = spawnSync('bash', ['-c', build.command], { cwd: app, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  if (r.status !== 0) return { status: 1, stdout: `${tail(log, 40)}\n`, stderr: `== the sweep's build failed: ${build.command} in ${app} (${build.from})\n` };
  const folder = path.join(app, build.folder);
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return { status: 1, stdout: '', stderr: `== the sweep's build left no ${folder}: ${build.from} names the folder it writes\n` };
  fs.cpSync(folder, out, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  return { status: 0, stdout: `== built by ${build.command} (${build.from})\n`, stderr: '' };
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { app: { type: 'string' }, out: { type: 'string' }, log: { type: 'string' }, root: { type: 'string' }, resolve: { type: 'boolean' } } });
    const root = path.resolve(values.root ?? '.');
    const resolved = values.resolve ? sweepBuildOf(root) : undefined;
    if (!values.resolve && (!values.app || !values.out || !values.log)) throw new ConfigError('usage: node rational-trains/ci/sweep-build.mjs --app <dir> --out <dir> --log <file> [--root <dir>] | --resolve [--root <dir>]');
    const r =
      resolved === undefined
        ? runSweepBuild({ app: path.resolve(root, String(values.app)), out: path.resolve(String(values.out)), log: path.resolve(String(values.log)), build: sweepBuildOf(root) })
        : { status: 0, stdout: `${resolved ? `${resolved.folder} ${resolved.command}` : NONE}\n`, stderr: '' };
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    process.exitCode = r.status;
  } catch (error) {
    if (!(error instanceof ConfigError) && !(error instanceof TypeError)) throw error;
    console.error(`sweep-build: ${error.message}`);
    process.exitCode = 1;
  }
}
