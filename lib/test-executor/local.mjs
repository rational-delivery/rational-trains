// @ts-check
// This machine's tools as the test executor (#2221): ci/local-run.sh as it runs today, the one-run-per-machine slot its own.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { attempt } from './port.mjs';

/** @typedef {import('./port.mjs').RunSpec} RunSpec */
/** @typedef {{ checkout: string, reports: string, script?: string }} Place */

const LOCAL_RUN = fileURLToPath(new URL('../../ci/local-run.sh', import.meta.url));
const SIGNALS = /** @type {const} */ (['SIGHUP', 'SIGINT', 'SIGTERM']);

/** A run's exit, 128 and the signal's number when one ended it; a signal to this process reaches the run. @param {import('node:child_process').ChildProcess} child @returns {Promise<number>} */
export const exitOf = (child) =>
  new Promise((resolve, reject) => {
    const pass = (/** @type {NodeJS.Signals} */ s) => child.kill(s);
    const off = () => SIGNALS.forEach((s) => process.off(s, pass));
    SIGNALS.forEach((s) => process.on(s, pass));
    child.on('error', (error) => (off(), reject(error)));
    child.on('close', (code, signal) => (off(), resolve(code ?? 128 + (signal ? os.constants.signals[signal] : 0))));
  });

/**
 * local-run.sh under the run's names with the adapter's own over them.
 * @param {Place} at @param {RunSpec} spec @param {Record<string, string>} own
 */
export function localRun(at, spec, own) {
  return attempt(spec, async () => {
    const started = Date.now();
    const status = await exitOf(spawn('bash', [at.script ?? LOCAL_RUN, '--source', spec.source, '--reports', at.reports, '--run', spec.run, '--checkout', at.checkout], { env: { ...spec.env, ...own }, stdio: 'inherit' }));
    return { status, log: null, reports: `folder:${at.reports}`, seconds: { run: Math.round((Date.now() - started) / 1000), provision: 0 } };
  });
}

/** @param {Place} at @returns {import('./port.mjs').TestExecutor} */
export const localExecutor = (at) => ({
  name: 'local',
  run: (spec) => localRun(at, spec, { RUN_RUNNER: 'local', RUN_ENGINE: '', RUN_IMAGE: '', RUN_RUNNER_LOCATION: spec.env.RUN_RUNNER_LOCATION || os.hostname() }),
});
