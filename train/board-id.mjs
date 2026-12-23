// @ts-check
import { ghText } from '../quality/gh.mjs';
import { config } from '../lib/config.mjs';
import { boardOn } from '../quality/board.mjs';
import { projectView } from '../lib/code-host/github/board.mjs';

const BOARD_ID = /^PVT_[A-Za-z0-9_-]+$/;

/**
 * Every deployment's board is the one RT_BOARD_NUMBER names, read from GitHub: no pinned board (#470).
 * @param {{ owner: string, number: number, read: (owner: string, number: number) => string | null | undefined }} o
 * @returns {string}
 */
export function boardIdFor({ owner, number, read }) {
  const id = String(read(owner, number) ?? '').trim();
  if (!BOARD_ID.test(id)) throw new Error(`this deployment's board (RT_BOARD_NUMBER of RT_REPO_OWNER) could not be read: ${id ? 'GitHub answered with no board id' : 'no id'}`);
  return id;
}

/** @type {Map<string, string>} */
const resolvedBoards = new Map();

/** @param {{ deployment: string | null, repoOwner: string, boardNumber: number }} cfg */
const keyOf = (cfg) => `${cfg.deployment ?? ''}\n${cfg.repoOwner}\n${cfg.boardNumber}`;

/** lib/test-names.mjs's stand-in board, for its owner and number with no deployment: a test's gh is never asked for its id. @param {{ deployment: string | null, repoOwner: string, boardNumber: number }} cfg @returns {string | undefined} */
const testBoardId = (cfg) => {
  const board = /** @type {{ repoOwner: string, boardNumber: number, id: string } | undefined} */ (/** @type {any} */ (globalThis)[Symbol.for('rational-trains.test-board')]);
  return board && !cfg.deployment && cfg.repoOwner === board.repoOwner && cfg.boardNumber === board.boardNumber ? board.id : undefined;
};

/**
 * A failed read is not kept; no board is null (#70).
 * @param {{ gh?: (args: string[], input?: string, opts?: object) => string, cfg?: { deployment: string | null, repoOwner: string, boardNumber: number }, on?: boolean }} [o]
 * @returns {string | null}
 */
export function boardId({ gh = ghText, cfg = config(), on = boardOn() } = {}) {
  if (!on) return null;
  const key = keyOf(cfg);
  let id = resolvedBoards.get(key) ?? testBoardId(cfg);
  if (id == null) {
    id = boardIdFor({ owner: cfg.repoOwner, number: cfg.boardNumber, read: (owner, number) => projectView({ owner, number, key: 'id' }, { gh }) });
    resolvedBoards.set(key, id);
  }
  return id;
}

/**
 * By project node id, never number alone: another owner's project can carry the same number.
 * @param {{ project?: { id?: string, number?: number } } | null | undefined} item
 * @param {string | null} board
 * @param {{ deployment: string | null, boardNumber: number }} [cfg]
 */
export function onBoard(item, board, cfg = config()) {
  if (board == null) return false;
  const id = item?.project?.id;
  if (id != null) return id === board;
  return (cfg.deployment ?? null) == null && item?.project?.number === cfg.boardNumber;
}

/**
 * An issue read without its repository counts for the first deployment only.
 * @param {{ repository?: { nameWithOwner?: string } } | null | undefined} issue
 * @param {{ deployment: string | null, repo: string }} [cfg]
 */
export function ofThisRepo(issue, cfg = config()) {
  const name = issue?.repository?.nameWithOwner;
  if (name != null) return String(name).toLowerCase() === String(cfg.repo).toLowerCase();
  return (cfg.deployment ?? null) == null;
}
