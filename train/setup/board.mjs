// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { TRAIN_STATES } from '../../quality/journal.mjs';
import { ORDER as STATUS_ORDER } from '../../quality/statuses.mjs';
import { boardRead, boardSettings, boardsNamed, copyBoard, createField, linkBoard, makeBoard, writeOptions } from '../../lib/code-host/github/board.mjs';
import { boardFieldsVerdict, FIELD_TYPES } from '../deployment.mjs';

export { ghLogin } from '../../lib/code-host/github/doctor.mjs';

/**
 * @typedef {(args: string[], input?: string, opts?: object) => { status: number | null, stdout: string, stderr: string }} Gh
 * @typedef {{ id?: string, name: string, color?: string, description?: string }} Option
 * @typedef {{ id: string, name: string, dataType: string, options?: Option[] }} Field
 * @typedef {{ id: string, number: number, url: string, title: string, public: boolean, items: number, repositories: string[], fields: Field[] }} Board
 * @typedef {{ repo: string, mark: string, via: string | null, board: { id: string, number: number } | null }} Attempt
 */

export const TEMPLATE_TITLE = 'Train Guard (template)';
export const ATTEMPT_FILE = 'board-attempt.json';
/** A single-select field keeps at least one option: this one names no train, so no train's number, flags or mark carry over. */
export const PLACEHOLDER = Object.freeze({ name: 'no train yet', color: 'GRAY', description: '' });
export const TRAIN_STATE_SAID = Object.freeze({
  draft: 'Planned, never taken by the dispatcher',
  ready: "Formed, cars linked, the owner's go ticked: in the queue",
  running: 'On the rails',
  arrived: 'Released, close-out passed, retrospective posted',
  closed: 'Done; manual tails may remain',
});
/** @type {Record<string, readonly string[]>} */
const OPTIONS = Object.freeze({ Status: STATUS_ORDER, 'Train state': TRAIN_STATES });
const str = JSON.stringify;

export class BoardError extends Error {}

/** @param {string} name */
export const boardTitle = (name) => `Train Guard: ${name}`;

/**
 * lost: no answer GitHub wrote (a timeout, a dropped connection), so a write may or may not have happened.
 * @param {Gh} gh @param {string} query @returns {{ data: any, refused: string | null, lost: boolean }}
 */
export const graphql = (gh, query) => resultOf(gh(['api', 'graphql', '-f', `query=${query}`]));

/** @param {ReturnType<Gh>} r @returns {{ data: any, refused: string | null, lost: boolean }} */
export function resultOf(r) {
  const body = bodyOf(r.stdout);
  const refused = body?.errors?.[0]?.message ?? (r.status === 0 ? null : (body?.message ?? `gh exit ${r.status}`));
  return { data: body?.data ?? null, refused, lost: body == null };
}

/** @param {string} text @returns {any} null: no JSON object */
function bodyOf(text) {
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

/** quality/gh.mjs's throwing ghText as a Gh: its answer and exit, never an exception. @param {(args: string[], input?: string, opts?: object) => string} text @returns {Gh} */
export const ghResult = (text) => (args, input, opts) => {
  try {
    return { status: 0, stdout: text(args, input, opts), stderr: '' };
  } catch (error) {
    const e = /** @type {any} */ (error);
    return { status: Number.isInteger(e?.status) ? e.status : null, stdout: String(e?.stdout ?? ''), stderr: String(e?.stderr ?? '') };
  }
};

/** @param {ReturnType<typeof graphql>} a @param {string} what */
function must(a, what) {
  if (a.refused == null && a.data) return a.data;
  throw new BoardError(`GitHub ${a.lost ? 'gave no answer' : `refused it (${a.refused})`} for ${what}`);
}

/** @param {Gh} gh @returns {(args: string[], input?: string, opts?: object) => string} */
export const textOf = (gh) => (args, input, opts) => {
  const r = gh(args, input, opts);
  if (r.status !== 0) throw new BoardError(`GitHub refused an option list (${r.stderr.trim().split('\n')[0] || `gh exit ${r.status}`})`);
  return r.stdout;
};

/** @param {any} p @returns {Board} */
const boardShape = (p) => ({ id: p.id, number: p.number, url: p.url, title: p.title, public: Boolean(p.public), items: p.items?.totalCount ?? 0, repositories: (p.repositories?.nodes ?? []).map((/** @type {any} */ r) => r.id), fields: (p.fields?.nodes ?? []).filter((/** @type {any} */ f) => f?.id) });

/** null: GitHub says there is no such board, deleted since. @param {Gh} gh @param {string} id @returns {Board | null} */
export function boardOf(gh, id) {
  const a = resultOf(boardRead(gh, id));
  if (a.data?.node?.id) return boardShape(a.data.node);
  if (a.data && a.data.node === null && /^Could not resolve to a node/.test(a.refused ?? 'Could not resolve to a node')) return null;
  return must(a, 'the board');
}

/** @param {Gh} gh @param {string} id @param {string} why @returns {Board} */
export function mustBoard(gh, id, why) {
  const board = boardOf(gh, id);
  if (!board) throw new BoardError(why);
  return board;
}

/** @param {Gh} gh @param {string} owner @param {string} search @returns {{ id: string, number: number, title: string }[]} */
export function boardsOf(gh, owner, search) {
  const d = must(resultOf(boardsNamed(gh, owner, search)), `${owner}'s boards`);
  return (d.repositoryOwner?.projectsV2?.nodes ?? []).filter((/** @type {any} */ p) => p?.id && String(p.title).includes(search));
}

/** @param {string} dir @param {string} repo @returns {Attempt | null} */
export function readAttempt(dir, repo) {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(dir, ATTEMPT_FILE), 'utf8'));
    return String(a?.repo).toLowerCase() === repo.toLowerCase() && typeof a.mark === 'string' ? a : null;
  } catch {
    return null;
  }
}

/** @param {string} dir @param {Attempt} a */
function keep(dir, a) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ATTEMPT_FILE), `${JSON.stringify(a, null, 2)}\n`, { mode: 0o600 });
  return a;
}

/** @param {string} dir */
export const dropAttempt = (dir) => fs.rmSync(path.join(dir, ATTEMPT_FILE), { force: true });

/** @param {Option[]} have @param {readonly string[]} names @returns {Option[]} */
const withOptions = (have, names) => [...names.map((n) => have.find((o) => o.name === n) ?? { name: n, description: /** @type {Record<string, string>} */ (TRAIN_STATE_SAID)[n] ?? '' }), ...have.filter((o) => !names.includes(o.name))];

/** Every field the deployment check reads, with its type and options (#1104 G4): a copied board lacks none, a made one all but Status. @param {Gh} gh @param {Board} board */
function provision(gh, board) {
  for (const [name, type] of Object.entries(FIELD_TYPES)) {
    const field = board.fields.find((f) => f.name === name);
    const wanted = OPTIONS[name] ?? [];
    if (!field) addField(gh, board.id, name, type, wanted);
    else if (field.dataType !== type) throw new BoardError(`its field ${name} is ${field.dataType}, not ${type}: \`RT_BOARD_TEMPLATE\` names another board than the trains' template`);
    else if (wanted.some((o) => !field.options?.some((x) => x.name === o))) writeOptions(field.id, withOptions(field.options ?? [], wanted), { gh: textOf(gh) });
  }
}

/** @param {Gh} gh @param {string} id @param {string} name @param {string} type @param {readonly string[]} wanted */
function addField(gh, id, name, type, wanted) {
  const options = type === 'SINGLE_SELECT' ? (wanted.length ? withOptions([], wanted) : [PLACEHOLDER]).map((o) => ({ ...o, color: 'GRAY' })) : [];
  must(resultOf(createField(gh, { projectId: id, name, type, options })), `the field ${name}`);
}

/**
 * The copy first, the board made field by field only where GitHub refuses the copy; after any failed write the owner's
 * boards are searched for the attempt's mark, so a write whose answer was lost is found, never made twice.
 * @param {Gh} gh @param {string} dir @param {Attempt} attempt @param {{ owner: string, ownerId: string, repoId: string, template: string | null, title: string }} o
 * @returns {{ attempt: Attempt, refused: string[] }}
 */
function madeBoard(gh, dir, attempt, o) {
  const earlier = attempt.via ? markedBoard(gh, o.owner, attempt.mark) : null;
  if (earlier) return { attempt: keep(dir, { ...attempt, board: { id: earlier.id, number: earlier.number } }), refused: [] };
  const refused = [];
  for (const t of writesOf(gh, o, `${o.title} (${attempt.mark})`)) {
    attempt = keep(dir, { ...attempt, via: t.via });
    const a = resultOf(t.send());
    const p = madeOf(a) ?? markedBoard(gh, o.owner, attempt.mark);
    if (p?.id) return { attempt: keep(dir, { ...attempt, board: { id: p.id, number: p.number } }), refused };
    if (a.lost) throw new BoardError("GitHub's answer was lost, and no board carries this attempt's mark yet: the next run looks for it again before it makes one");
    refused.push(`${t.via}: ${a.refused}`);
  }
  throw new BoardError(`GitHub refused the board (${refused.join('; ')})`);
}

/** @param {Gh} gh @param {string} owner @param {string} mark */
function markedBoard(gh, owner, mark) {
  const hits = boardsOf(gh, owner, mark);
  if (hits.length > 1) throw new BoardError(`${hits.length} boards carry this attempt's mark (numbers ${hits.map((h) => h.number).join(', ')}): delete all but one on GitHub`);
  return hits[0] ?? null;
}

/** The board a copy or a creation answered: its answer's one mutation's. @param {ReturnType<typeof resultOf>} a @returns {any} */
export const madeOf = (a) => Object.values(a.data ?? {})[0]?.projectV2 ?? null;

/** The copy where there is a template, then a board made from nothing. @param {Gh} gh @param {{ ownerId: string, repoId: string, template: string | null }} o @param {string} title */
function writesOf(gh, o, title) {
  const copy = { via: 'copy', send: () => copyBoard(gh, { projectId: String(o.template), ownerId: o.ownerId, title }) };
  const create = { via: 'create', send: () => makeBoard(gh, { ownerId: o.ownerId, title, repoId: o.repoId }) };
  return o.template ? [copy, create] : [create];
}

/**
 * Made whole or not at all (#1104): the attempt is kept before each write and the board's id before its link; a re-run
 * resumes that board, and makes another only once GitHub says it is gone.
 * @param {{ gh: Gh, dir: string, owner: string, name: string, template: string | null }} o
 * @returns {{ id: string, number: number, url: string, copied: boolean, refused: string[] }}
 */
export function createBoard({ gh, dir, owner, name, template }) {
  const repo = `${owner}/${name}`;
  const { ownerId, repoId } = nodesOf(gh, owner, name);
  let attempt = readAttempt(dir, repo) ?? keep(dir, { repo, mark: `setup ${crypto.randomBytes(6).toString('hex')}`, via: null, board: null });
  let board = attempt.board ? boardOf(gh, attempt.board.id) : null;
  let refused = [];
  if (!board) {
    ({ attempt, refused } = madeBoard(gh, dir, { ...attempt, board: null }, { owner, ownerId, repoId, template, title: boardTitle(name) }));
    board = mustBoard(gh, /** @type {{ id: string }} */ (attempt.board).id, 'the board made a moment ago is not found: the next run looks for it again');
  }
  const made = finished(gh, board, boardTitle(name), { repo, repoId });
  return { id: made.id, number: made.number, url: made.url, copied: attempt.via === 'copy', refused };
}

/** @param {Gh} gh @param {string} owner @param {string} name @returns {{ ownerId: string, repoId: string }} */
function nodesOf(gh, owner, name) {
  const d = must(graphql(gh, `query { repositoryOwner(login: ${str(owner)}) { id } repository(owner: ${str(owner)}, name: ${str(name)}) { id } }`), `${owner}/${name}`);
  if (!d.repositoryOwner?.id || !d.repository?.id) throw new BoardError(`GitHub found no ${d.repositoryOwner?.id ? 'repository' : 'owner'} for ${owner}/${name}`);
  return { ownerId: d.repositoryOwner.id, repoId: d.repository.id };
}

/** Named, linked, every field, read back whole. @param {Gh} gh @param {Board} board @param {string} title @param {{ repo: string, repoId: string }} o */
function finished(gh, board, title, { repo, repoId }) {
  if (board.title !== title) must(resultOf(boardSettings(gh, board.id, { title })), "the board's name");
  if (!board.repositories.includes(repoId)) must(resultOf(linkBoard(gh, board.id, repoId)), `the board's link to ${repo}`);
  provision(gh, board);
  const made = mustBoard(gh, board.id, 'the board is not found once made: the next run looks for it again');
  const verdict = boardFieldsVerdict(made.fields);
  if (!verdict.ok) throw new BoardError(`the board does not read whole yet (${verdict.note})`);
  if (!made.repositories.includes(repoId)) throw new BoardError(`the board does not read whole yet (not linked to ${repo})`);
  return made;
}
