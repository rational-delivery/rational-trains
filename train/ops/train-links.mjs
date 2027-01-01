#!/usr/bin/env node
// @ts-check
// node train/ops/train-links.mjs [--train N]   the ways to train N of the checkout holding the working directory, one JSON line (#1647)
//   {"deployment":…,"checkout":…,"issue":{"url","why"},"guard":{"url","why"},"attach":…,"attach_why":…}
// The tracker's addresses are built here, never in train/ops/core, which names no host; the pane and the start card (#1652) read it.

import { boards, chosenHost } from '../../lib/code-host/hosts.mjs';
import { isMain } from '../../lib/main.mjs';
import { loadConfig } from '../../lib/config.mjs';
import { checkoutRoot, loadSettings, primaryCheckout } from '../../lib/settings.mjs';
import { BoardOff, boardOn } from '../../quality/board.mjs';
import { attachLine } from '../arrival.mjs';

/** @typedef {{ url: string | null, why: string | null }} Way */
/** @typedef {import('../../lib/code-host/hosts.mjs').Adapter} Adapter */

const BOARD_PATH = /^(?:orgs|users)\/[^/\s]+\/projects\/\d+\/?$/;
/** @param {Adapter} host @param {string} url */
const isBoard = (host, url) => url.startsWith(host.origin) && BOARD_PATH.test(url.slice(host.origin.length));

/** @param {unknown} error */
const said = (error) => String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);

/** @param {() => string} build @returns {Way} */
const wayOf = (build) => {
  try {
    return { url: build(), why: null };
  } catch (error) {
    return { url: null, why: said(error) };
  }
};

/** A pane waits on no rate limit: one try, then its reason. @param {Adapter} host @returns {import('../../lib/code-host/hosts.mjs').Runner} */
const once = (host) => (args, input, opts) => host.runner(args, input, { ...opts, timeout: 15_000, waits: [], env: { ...process.env, GH_PROMPT_DISABLED: '1' } });

/**
 * Train Guard's address as GitHub gives it (an org's board and a person's differ), never built from the number alone.
 * @param {{ boardNumber: number, repoOwner: string }} cfg @param {(args: string[], input?: string, opts?: object) => string} gh @param {Adapter} host
 */
function guardUrl(cfg, gh, host) {
  const number = cfg.boardNumber;
  const owner = cfg.repoOwner;
  let url;
  try {
    url = boards.projectView({ owner, number, key: 'url' }, { gh });
  } catch (error) {
    throw new Error(`Train Guard's board ${number} of ${owner} could not be read from GitHub: ${said(error)}`);
  }
  if (!isBoard(host, url)) throw new Error(`GitHub gave board ${number} of ${owner} no board address`);
  return url;
}

/**
 * #209: RT_BOARD_NUMBER unset or none is no board, said as such, never another deployment's.
 * @param {{ cfg: { repoUrl: string, boardNumber: number, repoOwner: string }, board: boolean, deployment: string | null, checkout: string | null, train: number | null, host?: Adapter, gh?: (args: string[], input?: string, opts?: object) => string }} o
 */
export function linksOf({ cfg, board, deployment, checkout, train, host = chosenHost(), gh = once(host) }) {
  const none = { url: null, why: 'no train is named' };
  const attach = train == null ? none : wayOf(() => attachLine(train, deployment));
  return {
    deployment: deployment ?? '',
    checkout,
    issue: train == null ? none : wayOf(() => `${cfg.repoUrl}/issues/${train}`),
    guard: board ? wayOf(() => guardUrl(cfg, gh, host)) : { url: null, why: new BoardOff().message },
    attach: attach.url,
    attach_why: attach.why,
  };
}

/** No train: the deployment's ways alone, as an idle pane needs them. @param {string[]} argv @returns {number | null} */
export function trainArg(argv) {
  if (argv.length === 0) return null;
  if (argv.length === 2 && argv[0] === '--train' && /^[1-9]\d{0,8}$/.test(argv[1])) return Number(argv[1]);
  throw new Error('usage: node train/ops/train-links.mjs [--train N]');
}

if (isMain(import.meta.url)) {
  try {
    const train = trainArg(process.argv.slice(2));
    const root = checkoutRoot(process.cwd());
    const settings = loadSettings({ root });
    const cfg = loadConfig({ root, settings });
    console.log(JSON.stringify(linksOf({ cfg, board: boardOn({ settings }), deployment: settings.get('deployment') ?? null, checkout: primaryCheckout(root) ?? root, train, host: chosenHost(settings) })));
  } catch (error) {
    console.error(said(error));
    process.exit(2);
  }
}
