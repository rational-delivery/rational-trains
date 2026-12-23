// rt-jscpd: copy-paste in rational-trains/ itself, jscpd.mjs's scan by rational-trains/.jscpd.json; off in the system's own
// repository since #878, where jscpd reads the root with the same config.
import { scan } from './jscpd.mjs';
import { SYSTEM_DIR } from './ratchet.mjs';

/** @public jscpd's own (#2589), read as jscpd.mjs's is */
export { CLASSES } from './jscpd.mjs';

/** What it runs from the app's node_modules: without them it is not applicable. */
export const FROM_APP = ['jscpd'];
/** Runs only where the system is the repository's root; anywhere else it is not applicable. */
export const SYSTEM_ONLY = true;

const CONFIG = '.jscpd.json';

export async function run(ctx) {
  // In the system's folder: the config's `path` is "." and its ignores are globs over the whole path.
  const found = await scan(ctx, { command: [ctx.appBin('jscpd')], cwd: SYSTEM_DIR, config: CONFIG, hint: `run it with --config ${CONFIG} in ${SYSTEM_DIR} to see why` });
  return { version: ctx.npmVersion('jscpd'), ...found };
}
