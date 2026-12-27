// @ts-check
// Which checkout's copy of the status server serves a product: its own, a linked worktree's primary checkout's (#2103), or, where
// a pin is, the laid release it names and no other (#2755). It only reads.
// Only node: builtins at the top, as in mcp-server.mjs: loading a setting settles the product root.
import fs from 'node:fs';
import path from 'node:path';

const COPY = path.join('train', 'status', 'mcp-server.mjs');
const AGAIN = 'and this server reads it at the next call, no restart needed';

/** @typedef {{ copy: string | null, why?: string, laid?: string }} Held  why: what a pinned checkout waits for; laid: the digest of the release it serves */

/** @param {string} file */
export const real = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

/** @param {string} root */
const copyOf = (root) => [path.join(root, 'rational-trains', COPY), path.join(root, COPY)].find((f) => fs.existsSync(f)) ?? null;

/** Known by the laid manifest's digest alone, since every call asks. @param {string} root @returns {Promise<Held | null>} null: no pinned product */
async function laidIn(root) {
  if (!fs.existsSync(path.join(root, 'rational-trains.pin'))) return null;
  try {
    const [{ installationOf }, { fileAt, LAID_MANIFEST, sha256 }] = await Promise.all([import('../../lib/system-root.mjs'), import('../../lib/laid.mjs')]);
    const held = installationOf(root);
    if (held?.kind !== 'pin') return null;
    const manifest = fileAt(path.join(root, LAID_MANIFEST));
    const laid = manifest && sha256(manifest);
    const copy = path.join(root, 'rational-trains', COPY);
    if (laid === held.pin.manifest && fs.existsSync(copy)) return { copy, laid };
    return { copy: null, why: `${root} is pinned to release ${held.release}, which is not laid in its rational-trains/: run \`rt lay\` there, ${AGAIN}` };
  } catch (error) {
    return { copy: null, why: `the release ${root} is pinned to is not read (${/** @type {Error} */ (error).message}): put that right and run \`rt lay\` there, ${AGAIN}` };
  }
}

/** @param {string} root @returns {Promise<Held>} */
const heldIn = async (root) => (await laidIn(root)) ?? { copy: copyOf(root) };

/** @param {string} root @param {string | null} primary */
const noCopy = (root, primary) => (primary ? `neither ${root} nor its primary checkout ${primary} holds a copy of Rational Trains (rational-trains/${COPY}): /rational-trains:rt-setup lays it; from a checkout that has one, \`node rational-trains/train/say.mjs --train <N> "<text>"\` sends a message` : `${root} holds no copy of Rational Trains yet (rational-trains/${COPY}): /rational-trains:rt-setup lays it, ${AGAIN}`);

/**
 * The root's own copy, else its primary checkout's for a linked worktree, never in a pinned one's place; `from` is the checkout it
 * serves, `why` what to say where there is none, `laid` the pinned release's digest, so its next one is told from it.
 * @param {string} root @returns {Promise<{ copy: string | null, from: string, why: string, laid?: string }>}
 */
export async function copyIn(root) {
  const own = await heldIn(root);
  if (own.copy || own.why) return { why: '', ...own, from: root };
  const found = await import('../../lib/settings.mjs').then((s) => s.primaryCheckout(root), () => null);
  const primary = found && real(found) !== root ? real(found) : null;
  const theirs = primary ? await heldIn(primary) : null;
  return { copy: theirs?.copy ?? null, from: theirs?.copy && primary ? primary : root, why: theirs?.why ?? noCopy(root, primary), laid: theirs?.laid };
}

/** @param {string} from @param {string} root */
export const servedLine = (from, root) => `${from} (this worktree, ${root}, holds no copy)`;
