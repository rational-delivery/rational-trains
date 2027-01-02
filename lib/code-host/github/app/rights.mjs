// @ts-check
// What the system needs of a GitHub App (#2959): one table, which the tokens, the setup's manifest and the doctor read.
import { NONE } from '../../../settings.mjs';

/** @typedef {import('../../hosts.mjs').Right} Right */
/** @typedef {import('../../hosts.mjs').Rights} Rights */
/**
 * `right` the system's word and `permission` GitHub's key; `without`, on an optional one, what goes without it; `board`: an
 * organisation's alone, since no permission of an App reaches a person's board.
 * @typedef {{ right: Right, permission: string, level: 'read' | 'write', why: string, without?: string, board?: true }} Row
 */

/** @type {readonly Readonly<Row>[]} */
export const RIGHTS = Object.freeze([
  { right: 'repository', permission: 'metadata', level: 'read', why: 'finds the repository, its collaborators and the rules of its branches' },
  { right: 'issues', permission: 'issues', level: 'write', why: "files, edits and closes issues, labels them, links a train's cars and comments" },
  { right: 'prs', permission: 'pull_requests', level: 'write', why: 'opens, edits and merges pull requests' },
  { right: 'code', permission: 'contents', level: 'write', why: 'fetches and pushes branches, and writes tags and releases' },
  { right: 'statuses', permission: 'statuses', level: 'write', why: "writes a commit's status" },
  { right: 'checks', permission: 'checks', level: 'read', why: 'reads the checks a merge waits for' },
  { right: 'runs', permission: 'actions', level: 'read', why: 'reads the workflow runs and jobs behind those checks' },
  { right: 'discussions', permission: 'discussions', level: 'write', why: 'posts reports and comments on Discussions' },
  { right: 'workflows', permission: 'workflows', level: 'write', why: 'pushes and merges a change to .github/workflows/' },
  { right: 'boards', permission: 'organization_projects', level: 'write', board: true, why: "reads the organisation's board, adds items to it and sets their fields" },
  { right: 'alerts', permission: 'vulnerability_alerts', level: 'read', why: "reads Dependabot's alerts", without: "Dependabot's alerts are said as not read" },
  { right: 'runners', permission: 'administration', level: 'read', why: 'tells that no self-hosted runner online can take a queued job', without: 'a job no runner can take is waited for to the time limit' },
]);

const LEVELS = Object.freeze(['read', 'write', 'admin']);

/** The table for one deployment: the board's row only where an organisation owns its board. @param {{ board: boolean, ownedBy: 'person' | 'organization' }} of */
export const rowsFor = ({ board, ownedBy }) => RIGHTS.filter((r) => !r.board || (board && ownedBy === 'organization'));

/** What the factory's ordinary calls ask: an optional right is asked alone, by the call that needs it. @param {{ get: (key: string) => string | null }} settings @returns {Rights} */
export function ordinaryRights(settings) {
  const board = (settings.get('boardNumber') ?? NONE) !== NONE;
  return Object.fromEntries(RIGHTS.filter((r) => !r.without && (!r.board || board)).map((r) => [r.right, r.level]));
}

/**
 * The rights asked as GitHub names them, a person's board left out. None left is refused: a request that names no permission
 * is given all the App has. @param {Rights} rights @param {'person' | 'organization'} ownedBy @returns {Record<string, string>}
 */
export function permissionsOf(rights, ownedBy) {
  const asked = Object.entries(rights).map(([right, level]) => {
    const row = RIGHTS.find((r) => r.right === right);
    if (!row || !['read', 'write'].includes(level)) throw new Error(`no right is called ${right}: ${level}: they are ${RIGHTS.map((r) => r.right).join(', ')}, each read or write`);
    return { row, level };
  });
  const given = asked.filter(({ row }) => !row.board || ownedBy === 'organization');
  if (!given.length) throw new Error(asked.length ? "a person's board is out of an App's reach" : 'a token is asked for with no right named');
  return Object.fromEntries(given.map(({ row, level }) => [row.permission, level]));
}

/** Those the App was not given, `contents: write`. @param {Record<string, string>} asked @param {Record<string, string> | undefined} given */
export const lackingOf = (asked, given) => Object.entries(asked).filter(([name, level]) => LEVELS.indexOf(given?.[name] ?? '') < LEVELS.indexOf(level)).map(([name, level]) => `${name}: ${level}`);
