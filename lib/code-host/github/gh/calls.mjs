// @ts-check
// gh as one of the commands a caller's runner takes (#2911): what a call does, so a runner repeats only a read and gives a
// merge its own time; the runner's gh calls alone, for a reader that takes those; and the commands a message gives a person.

const FIELDS = new Set(['-f', '-F', '--field', '--raw-field', '-X', '--method', '--input']);

/** @param {readonly string[]} args */
function apiReads(args) {
  // A GraphQL query is a POST that only reads; a mutation is not.
  if (args[1] === 'graphql') return !args.some((x) => /^query=\s*mutation\b/.test(String(x)));
  // A REST call with fields or a method is a write (gh posts once it has a field).
  return !args.some((x) => FIELDS.has(x));
}

/** null: no host's command. One not known to read is a write. @param {string} cmd @param {readonly string[]} args @returns {'read' | 'write' | 'merge' | null} */
export function hostCall(cmd, args) {
  if (cmd !== 'gh') return null;
  const [noun, verb] = args;
  if (noun === 'pr' && verb === 'merge') return 'merge';
  const reads = noun === 'api' ? apiReads(args) : ['pr', 'issue'].includes(noun) && ['view', 'list'].includes(verb);
  return reads ? 'read' : 'write';
}

/** What the queue reads of a pull request at its start, in gh's `--json` names. */
export const PR_HEAD_FIELDS = 'headRefName,headRefOid,title';

/** What a message tells a person to run or to write: that read again (#752), a release's Latest mark, a failed publish's draft gone, the address a publish is made by. */
export const BY_HAND = Object.freeze({
  head: (/** @type {number} */ pr) => `gh pr view ${pr} --json ${PR_HEAD_FIELDS}`,
  latest: (/** @type {string} */ tag, /** @type {string} */ repo) => `gh release edit ${tag} --repo ${repo} --latest`,
  dropRelease: (/** @type {string} */ tag, /** @type {string} */ repo) => `gh release delete ${tag} --repo ${repo}`,
  noreply: '<ID+login@users.noreply.github.com>',
});

/** @param {(cmd: string, args: string[], opts?: any) => string} sh @returns {(args: string[], input?: string, opts?: object) => string} */
export const hostCalls = (sh) => (args, input, opts) => sh('gh', args, { ...opts, input });

/** A runner that answers a status, as one that gives the text or throws. @param {import('./once.mjs').Gh} once @returns {(args: string[]) => string} */
export const answered = (once) => (args) => {
  const { status, stdout, stderr } = once(args);
  if (status !== 0) throw Object.assign(new Error(stderr.trim().split('\n')[0] || `gh exited ${status}`), { status, stderr });
  return stdout;
};
