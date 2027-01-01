// @ts-check
// What GitHub's REST and gh give a reader of the system's source or of an update's pull request, for a stand-in gh (#2912).
import { PUBLIC_SOURCE } from '../../../lib/system-root.mjs';

const at = { name: 't', email: 't@t', date: '2026-11-03T09:00:00Z' };
/** A commit's every field a reader takes but its sha. */
export const COMMIT = Object.freeze({ parents: [], author: null, commit: { message: '', author: at, committer: at } });

/** @param {string} sha */
export const commitAnswer = (sha) => JSON.stringify({ sha: sha.trim(), ...COMMIT });

const [OWNER, NAME] = PUBLIC_SOURCE.split('/');
/** The system's own repository. */
export const sourceAnswer = (visibility = 'public') => JSON.stringify({ owner: { login: OWNER, type: 'Organization' }, name: NAME, html_url: `https://github.com/${PUBLIC_SOURCE}`, visibility });

/** What a branch's own pull request is asked for with. */
export const OWN_PR = 'number,state,baseRefName,headRefOid,body';
/** The pull request of the update's branch, number 7. @param {{ merged?: boolean }} g */
export const branchPr = ({ merged }) => JSON.stringify({ number: 7, state: merged ? 'MERGED' : 'OPEN', baseRefName: 'main', headRefOid: 'a'.repeat(40), body: '' });
