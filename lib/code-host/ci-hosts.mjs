// @ts-check
// The CI hosts a declaration may name (tests.schema.json's `host`), each with its adapter: no other file names one (#2909).
import { config } from '../config.mjs';
import { github, githubCi } from './github/ci.mjs';

export { github };

/** @type {ReadonlyMap<string, () => import('./port.mjs').Ci>} */
const CI_HOSTS = new Map([['github', () => githubCi({ repo: config().repo })]]);

/** The CI port of the host a declaration names. @param {string} name */
export function ciOf(name) {
  const port = CI_HOSTS.get(name);
  if (!port) throw new Error(`no CI adapter for the host ${name}`);
  return port();
}
