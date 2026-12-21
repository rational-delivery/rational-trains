#!/usr/bin/env node
// @ts-check
// node rational-trains/train/setup/board-template.mjs --owner <login> --from <board number> [--dry-run]
//   "Train Guard (template)" on <login>: that board copied with no items, its Train options cleared, public; one only (#1104)
import { parseArgs } from 'node:util';

import { isMainModule } from '../../lib/settings.mjs';
import { ghText } from '../../quality/gh.mjs';
import { boardSettings, copyBoard, ownersBoard, writeOptions } from '../../lib/code-host/github/board.mjs';
import { boardFieldsVerdict } from '../deployment.mjs';
import { BoardError, boardsOf, ghResult, madeOf, mustBoard, PLACEHOLDER, resultOf, TEMPLATE_TITLE, textOf, TRAIN_STATE_SAID } from './board.mjs';

const README = "Rational Trains' board, copied by the setup wizard into each new installation's GitHub Projects: its fields and the Train Guard view, grouped by Train and sorted by Car #. It holds no items.";
const USAGE = 'usage: node rational-trains/train/setup/board-template.mjs --owner <login> --from <board number> [--dry-run]';

/**
 * @typedef {import('./board.mjs').Gh} Gh
 * @typedef {import('./board.mjs').Board} Board
 * @typedef {import('./board.mjs').Option} Option
 */

/** @param {Option[] | undefined} options */
const placeholderOnly = (options) => options?.length === 1 && options[0].name === PLACEHOLDER.name && !options[0].description;

/** @param {Option} o */
const stateSaid = (o) => /** @type {Record<string, string>} */ (TRAIN_STATE_SAID)[o.name] ?? '';

/** No train of the source survives, by number, flags or mark (#1104 G2), and no person's name in the states' words. @param {Gh} gh @param {Board} board */
function sanitize(gh, board) {
  const train = board.fields.find((f) => f.name === 'Train');
  const states = board.fields.find((f) => f.name === 'Train state');
  const options = states?.options ?? [];
  if (train && !placeholderOnly(train.options)) writeOptions(train.id, [PLACEHOLDER], { gh: textOf(gh) });
  if (states && options.some((o) => o.description !== stateSaid(o))) writeOptions(states.id, options.map((o) => ({ ...o, description: stateSaid(o) })), { gh: textOf(gh) });
}

/** Public last, once every other check has passed (#1148). @param {Gh} gh @param {string} id */
function publish(gh, id) {
  const r = resultOf(boardSettings(gh, id, { public: true, shortDescription: 'Train Guard, for the setup wizard to copy', readme: README }));
  if (r.refused != null || !r.data) throw new BoardError(`GitHub refused the template's settings (${r.refused ?? 'no answer'})`);
}

/** @param {Board} b @returns {string[]} */
function templateFaults(b) {
  const verdict = boardFieldsVerdict(b.fields);
  const train = b.fields.find((f) => f.name === 'Train');
  return [placeholderOnly(train?.options) ? '' : 'Train options of a source train', verdict.ok ? '' : String(verdict.note)].filter(Boolean);
}

/** @param {Gh} gh @param {string} owner */
function templateOn(gh, owner) {
  const found = boardsOf(gh, owner, TEMPLATE_TITLE).filter((p) => p.title === TEMPLATE_TITLE);
  if (found.length > 1) throw new BoardError(`${owner} has ${found.length} boards titled "${TEMPLATE_TITLE}" (numbers ${found.map((p) => p.number).join(', ')}): keep one`);
  return found[0] ?? null;
}

/** @param {Gh} gh @param {string} owner @param {number} from @returns {string} */
function copied(gh, owner, from) {
  const source = resultOf(ownersBoard(gh, owner, from)).data?.repositoryOwner;
  if (!source?.projectV2?.id) throw new BoardError(`${owner}'s board ${from} is not found`);
  const copy = resultOf(copyBoard(gh, { projectId: source.projectV2.id, ownerId: source.id, title: TEMPLATE_TITLE }));
  const id = madeOf(copy)?.id;
  if (!id) throw new BoardError(`the copy was ${copy.lost ? 'not answered: run this again, which finds a copy made' : `refused (${copy.refused})`}`);
  return id;
}

/**
 * Finds the one template, or copies the board into it; a second is never made, and one found is sanitized again.
 * @param {{ gh: Gh, owner: string, from: number, dryRun: boolean, say: (line: string) => void }} o
 * @returns {Board | null} null: a dry run
 */
export function makeTemplate({ gh, owner, from, dryRun, say }) {
  const found = templateOn(gh, owner);
  if (found) say(`== ${owner}'s board ${found.number} is the template already: no second one is made`);
  else if (dryRun) say(`+ copies ${owner}'s board ${from}, with no items, to "${TEMPLATE_TITLE}"`);
  if (dryRun) return (say('+ clears its Train options to one placeholder, words the Train states plainly, makes it public'), null);
  const id = found?.id ?? copied(gh, owner, from);
  const board = mustBoard(gh, id, 'the template is not found');
  if (board.items) throw new BoardError(`the template holds ${board.items} items: remove them and run this again (nothing was changed)`);
  sanitize(gh, board);
  const faults = templateFaults(mustBoard(gh, id, 'the template is not found once sanitized'));
  if (faults.length) throw new BoardError(`the template is not clean yet: ${faults.join('; ')}`);
  publish(gh, id);
  const made = mustBoard(gh, id, 'the template is not found once public');
  if (!made.public) throw new BoardError('the template is not public yet');
  return made;
}

/** @param {string[]} argv @param {{ gh?: Gh, say?: (line: string) => void }} [o] @returns {number} */
export function main(argv, { gh = ghResult((args, input, opts) => ghText(args, input, { ...opts, timeout: 120_000 })), say = console.log } = {}) {
  const { values } = parseArgs({ args: argv, options: { owner: { type: 'string' }, from: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
  if (!values.owner || !/^[1-9]\d*$/.test(values.from ?? '')) return (say(USAGE), 64);
  try {
    const made = makeTemplate({ gh, owner: values.owner, from: Number(values.from), dryRun: Boolean(values['dry-run']), say });
    if (made) say(`RT_BOARD_TEMPLATE=${made.id}\n${made.number} ${made.url}`);
    return 0;
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    say(`board-template: ${error.message}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
