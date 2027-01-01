// @ts-check
// One gh call as its status and output, never a throw.
import { ghRun } from './run.mjs';

/** @typedef {(args: string[]) => { status: number | null, stdout: string, stderr: string }} Gh */

/** Through the wrapper, which waits out a rate limit (#1736). @type {Gh} */
export const ghOnce = (args) => {
  try {
    return { status: 0, stdout: ghRun(args, { timeout: 600_000, killSignal: 'SIGKILL' }), stderr: '' };
  } catch (error) {
    const e = /** @type {{ status?: number | null, stderr?: string, message?: string }} */ (error);
    return { status: e.status ?? 1, stdout: '', stderr: String(e.stderr || e.message || error) };
  }
};
