// @ts-check
// node lib/code-host/github/app/token.mjs, `{ file, ask }` on stdin: the process that asks GitHub for the App's token (#2959) and
// keeps it in the machine's cache, as lib/gcloud.mjs keeps its own. The token comes out on stdout, never in an argument or a log.
import fs from 'node:fs';
import path from 'node:path';
import { text } from 'node:stream/consumers';

import { errorCode } from '../../../files.mjs';
import { hold } from '../../../lock.mjs';
import { isMainModule } from '../../../settings.mjs';
import { placeOf, readApp, TIMEOUT_MS, usable } from './account.mjs';
import { mint } from './mint.mjs';

/** @typedef {import('./account.mjs').App} App */
/** @typedef {import('./account.mjs').Minted} Minted */
/** @typedef {import('../../hosts.mjs').Ask} Ask */

/** Two requests are one token's: the lock is waited for as long as another's may last, then the token is asked for without it. */
const ASKING_MS = 2 * TIMEOUT_MS;

/** @param {string} file @param {Minted} minted */
function keep(file, { token, expiresAt, ownedBy }) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.rmSync(temp, { force: true });
    fs.writeFileSync(temp, JSON.stringify({ token, expires_at: new Date(expiresAt).toISOString(), owned_by: ownedBy }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } catch (error) {
    process.stderr.write(`== github app: a token is not kept in ${path.dirname(file)} (${errorCode(error)}), so every call asks for its own\n`);
  }
}

/** The cache's token, else a new one, asked for under one lock. @param {App} app @param {Ask} ask @param {Record<string, string | undefined>} env @returns {Promise<Minted>} */
async function tokenOf(app, ask, env) {
  const file = placeOf(app, ask, env);
  let lock = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    lock = await hold(path.join(path.dirname(file), 'ask.lock'), { waitS: ASKING_MS / 1000 });
  } catch {
    // Asked for without the lock; a folder that cannot be written is said by keep().
  }
  try {
    const held = usable(file);
    if (held) return held;
    const minted = await mint(app, ask);
    keep(file, minted);
    return minted;
  } finally {
    if (lock != null) fs.closeSync(lock);
  }
}

async function main() {
  const { file, ask } = JSON.parse(await text(process.stdin));
  let said;
  try {
    said = await tokenOf(readApp(file), ask, process.env);
  } catch (error) {
    const { message, code } = /** @type {NodeJS.ErrnoException} */ (error);
    said = { refused: message, code };
  }
  process.stdout.write(JSON.stringify(said));
}

if (isMainModule(import.meta.url)) main();
