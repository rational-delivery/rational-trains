// rt-max-lines: files of rational-trains/ above 800 lines of code, eslint.mjs's `max-lines` run over the system with
// rational-trains/eslint.config.mjs (inline config off); suppressed-max-lines is held at 0.
//   eslint/fatal           a file ESLint could not parse, which no rule saw:
//                          held at 0 like any rule the baseline does not name.
import { lint } from './eslint.mjs';
import { SYSTEM_DIR } from './ratchet.mjs';

/** What it runs from the app's node_modules: without them it is not applicable. */
export const FROM_APP = ['eslint'];
/** Runs only where the system is the repository's root; anywhere else it is not applicable. */
export const SYSTEM_ONLY = true;
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([{ class: 'lint', metric: 'max-lines', unit: 'findings', direction: 'lower' }]);

export async function run(ctx) {
  const { findings, files, suppressed } = await lint(ctx, { command: [ctx.appBin('eslint')], args: ['.', '--no-inline-config'], cwd: SYSTEM_DIR });
  return {
    version: ctx.npmVersion('eslint'),
    findings: [...findings, { rule: 'max-lines', count: 0 }, { rule: 'suppressed-max-lines', count: suppressed }],
    metrics: { files },
  };
}
