// @ts-check
// The account a step runs as on GitHub, read from the forge and never guessed (#2344), and the code host's releases (#2908).
import fs from 'node:fs';
import path from 'node:path';

import { loadSettings } from '../../settings.mjs';
import { attempt } from '../port.mjs';
import { linesOf, orNull, whole } from './repo.mjs';
import { ownersOf } from './words.mjs';

/** @typedef {(args: string[]) => string} Gh  throws where gh fails */

/** An underscore: a managed user's login ends in its enterprise's own `_code`. An App's ends in `[bot]` (#2960). */
const LOGIN = /^[A-Za-z\d](?:[A-Za-z\d_-]*[A-Za-z\d])?(?:\[bot\])?$/;

/**
 * The account gh runs as: its id and login, and its noreply address as GitHub's email settings show it. An App wrote by an
 * owner's login before it was made (#2962). @param {Gh} gh @returns {import('../port.mjs').Account}
 */
export function releaseAccount(gh) {
  const user = JSON.parse(gh(['api', 'user']));
  if (!Number.isInteger(user?.id) || typeof user?.login !== 'string' || !LOGIN.test(user.login)) throw new Error('the forge named no account id and login');
  const account = { id: String(user.id), login: String(user.login), email: `${user.id}+${user.login}@users.noreply.github.com` };
  return user.type === 'Bot' ? { ...account, formerly: ownersOf(loadSettings().get('owners')) ?? [] } : account;
}

/** @param {ReturnType<import('./gh/once.mjs').Gh>} r @param {string} what */
function ghOut(r, what) {
  if (r.status !== 0) throw Object.assign(new Error(`gh release ${what} failed: ${r.stderr.trim().split('\n')[0]}`), { stderr: r.stderr });
  return r.stdout;
}

/** A gh from before immutable releases refuses the field, so it reads the rest, and promises nothing. @param {import('./gh/once.mjs').Gh} gh @param {string} tag @param {string[]} on */
function viewed(gh, tag, on) {
  const view = (/** @type {string} */ fields) => gh(['release', 'view', tag, ...on, '--json', fields]);
  const r = view('isDraft,isImmutable,assets,url,publishedAt');
  return JSON.parse(ghOut(/unknown json field/i.test(r.stderr) ? view('isDraft,assets,url,publishedAt') : r, 'view'));
}

/** Those of the names given that the folder holds, or lacks. @param {string} to @param {readonly string[]} files @param {boolean} held */
const inFolder = (to, files, held) => files.filter((name) => fs.existsSync(path.join(to, name)) === held);

/** gh refuses to write over a file, but not a name the release lacks where another matched: so none may be there before. @param {string} to @param {readonly string[]} files @param {string} tag @param {() => void} get */
function gotAll(to, files, tag, get) {
  const before = inFolder(to, files, true);
  if (before.length) throw new Error(`${to} already holds ${before.join(', ')}: nothing is written over`);
  get();
  const missing = inFolder(to, files, false);
  if (missing.length) throw new Error(`the release ${tag} has no file ${missing.join(', ')}`);
}

/** The releases asked for at once: gh cuts a longer list and says nothing. */
const MOST = 1000;

/** @param {import('./repo.mjs').Over} o @returns {Pick<import('../port.mjs').CodeHost, 'releases' | 'release' | 'download' | 'account' | 'createRelease' | 'editRelease'>} */
export const releaseOps = (o) => {
  const { gh, on } = o;
  return {
    releases: (repo) => attempt('releases', () => whole(JSON.parse(ghOut(gh(['release', 'list', '--repo', repo, '--json', 'tagName,isDraft', '--limit', String(MOST)]), 'list')), MOST, 'releases').map((/** @type {{ tagName: unknown, isDraft?: unknown }} */ r) => ({ tag: String(r.tagName), draft: r.isDraft === true }))),
    release: (tag) =>
      attempt('release', () => {
        const r = orNull(o, () => viewed(gh, tag, on));
        return r && { tag, draft: r.isDraft === true, url: String(r.url), publishedAt: r.publishedAt || null, immutable: r.isImmutable === true, assets: r.assets.map((/** @type {{ name: unknown }} */ a) => String(a.name)) };
      }),
    download: (tag, to, files) =>
      attempt('download', () => {
        // With no pattern gh takes every file, which none named is not.
        if (files?.length === 0) return null;
        const named = files ?? [];
        gotAll(to, named, tag, () => ghOut(gh(['release', 'download', tag, ...on, '--dir', to, ...named.flatMap((name) => ['--pattern', name])]), 'download'));
        return null;
      }),
    account: () => attempt('account', () => releaseAccount(o.run)),
    createRelease: ({ tag, title, notes, latest, files }) => attempt('createRelease', () => ({ url: linesOf(ghOut(gh(['release', 'create', tag, ...on, '--verify-tag', `--latest=${latest}`, '--title', title, '--notes', notes, ...files]), 'create')).at(-1) ?? '' })),
    editRelease: (tag, { draft, latest }) =>
      attempt('editRelease', () => {
        ghOut(gh(['release', 'edit', tag, ...on, ...(draft === false ? ['--draft=false'] : []), ...(latest ? ['--latest'] : [])]), 'edit');
        return null;
      }),
  };
};
