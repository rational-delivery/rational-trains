// @ts-check
// What stays a person's on GitHub whatever App is set (#2967): one list, and the login a tool of theirs needs before its first call.
import { loadSettings, NONE } from '../../settings.mjs';
import { appFile } from './app/account.mjs';

/** @typedef {Record<string, string | undefined>} Env */
/** `why` no App can make the call; `without`: what happens where `gh` has no login. @typedef {{ what: string, why: string, without: string }} Persons */

/** @public The doctor reads it. @type {Readonly<Record<'publicRelease' | 'star' | 'rehearsal' | 'systemReleases', Readonly<Persons>>>} */
export const PERSONS = Object.freeze({
  publicRelease: Object.freeze({ what: "the system's release on its public source", why: "that repository is another account's, where this App is not installed", without: "it goes on the train's manual tail with its command, and the product's own release is done" }),
  star: Object.freeze({ what: 'the star on the public source', why: 'a star is given by a person', without: 'it is not offered' }),
  rehearsal: Object.freeze({ what: 'a rehearsal of the setup or of a release', why: "it makes and deletes repositories of the person's own account", without: 'it refuses before it makes anything' }),
  systemReleases: Object.freeze({ what: "an update's reading of the system's releases", why: "they are on the public source, another account's repository", without: 'the update stops before it changes anything' }),
});

/** An environment of no App, whatever a settings file names, for a tool whose every call is the person's. @param {Env} env @returns {Env} */
export const withoutApp = (env) => ({ ...env, RT_GITHUB_APP_FILE: NONE });

/**
 * Why one of the list cannot start: an App is set, and `gh` has no login that works; else null. Without an App nothing is asked.
 * @param {keyof typeof PERSONS} which @param {{ env: Env, run: (file: string, args: string[], o: { env: NodeJS.ProcessEnv }) => { status: number | null, stderr: string } }} io @returns {string | null}
 */
export function noLogin(which, { env, run }) {
  if (!appFile(loadSettings({ env }), env)) return null;
  const r = run('gh', ['auth', 'status'], { env });
  if (r.status === 0) return null;
  const { what, why } = PERSONS[which];
  return `${what} stays a person's, whatever GitHub App is set: ${why}. gh has no login here that works (${r.stderr.trim().split('\n')[0] || `exit ${r.status}`}): gh auth login, then run it again`;
}
