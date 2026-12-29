export const HINT =
  'Rational Trains is installed as a plugin: say "install Rational Trains here" (or run /rational-trains:rt-setup) to set it up in this repository.';

/** #2827: the pin is there and nothing is laid, as in a fresh clone. */
export const LAY_HINT =
  'This repository runs Rational Trains from its pin (rational-trains.pin), and its files are not laid here yet: run `rt lay`, or, with no `rt` on this machine, say "set up Rational Trains here".';

/** @param {string} dir */
const parentOf = (dir) => dir.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '') || dir.slice(0, 1);

/** @param {any} $ @param {string} cwd @returns {Promise<string | null>} */
async function rootOf($, cwd) {
  for (let dir = cwd; ; ) {
    if (await $.fs.exists(`${dir}/.git`)) return dir;
    const up = parentOf(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Every worktree of one repository shares its common git dir: the hint is once per repository, not per worktree. @param {any} $ @param {string} root @returns {Promise<string | null>} */
async function commonDir($, root) {
  const run = await $.process.run(['git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeoutMs: 5_000 });
  const dir = run.exitCode === 0 ? String(run.stdout).trim() : '';
  return dir || null;
}

/** @param {any} $ @param {{ cwd?: string, isInteractive?: boolean }} e */
export async function hint($, e) {
  if (!e?.isInteractive || !e.cwd) return;
  const root = await rootOf($, e.cwd);
  if (!root) return;
  const has = (/** @type {string} */ rel) => $.fs.exists(`${root}/${rel}`);
  if ((await has('rational-trains')) || (await has('train/setup/wizard.mjs'))) return;
  const pinned = await has('rational-trains.pin');
  if (!pinned && (await has('rational-trains.env'))) return;
  const key = `${pinned ? 'rt-lay-hint' : 'rt-setup-hint'}:${(await commonDir($, root)) ?? root}`;
  if (await $.store.get(key)) return;
  await $.store.set(key, true);
  $.ui.log(pinned ? LAY_HINT : HINT);
}
