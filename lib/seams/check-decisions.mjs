#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/seams/check-decisions.mjs --draft <check>...   prints a decision over them, the owner's words left empty
// The checks off here (checks.mjs), each with the owner's decision that covers it (#2602): an entry of the file
// RT_CHECK_DECISIONS names, held to its review date, to the stack it was made on and to the owner's own comment.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../main.mjs';
import { chosenHost, productPorts } from '../code-host/hosts.mjs';
import { wordsOf as hostWords } from '../code-host/words.mjs';
import { loadFacts, NONE } from '../product.mjs';
import { isDay, loadSettings, REPO_ROOT } from '../settings.mjs';
import { newIn, stackOf } from '../stack.mjs';
import { systemPrefix } from '../system-root.mjs';
import { checksOff } from './checks.mjs';

/** @typedef {import('./checks.mjs').Off} Off */
/** @typedef {import('../settings.mjs').Settings} Settings */
/** @typedef {import('../code-host/port.mjs').Approvals} Approvals */
/** @typedef {{ checks: string[], reason: string, decided: string, until: string, approved: string, stack: string[] }} Decision */
/** `by`: the decision that covers it; `refused`: why the last one made on it does not; neither: none was made. @typedef {Off & { by?: { link: string, until: string }, refused?: string }} Judged */
/** `has`: classesOnDisk's, worked out where it is not given. @typedef {{ root?: string, settings?: Settings, has?: ((bin: string) => boolean) | null, host?: () => Approvals, stack?: () => string[], now?: Date }} Where */

const TOOL = `${systemPrefix()}lib/seams/check-decisions.mjs --draft`;
/** What lifts the hold. */
export const LIFT = `switch each on, or record the owner's decision (node ${TOOL}` + ' <check>)';
/** Where the owners' comments are: the product's tracker. @returns {Approvals} */
export const approvalsHere = () => productPorts().tracker;
const firstLine = (/** @type {unknown} */ error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);
const dayOf = (/** @type {Date} */ now) => now.toISOString().slice(0, 10);

/** Whether a command is on this machine, asked only where the runs are here. @param {Settings} settings */
async function hasHere(settings) {
  const [{ chosenExecutor }, { onPath }] = await Promise.all([import('../test-executor/select.mjs'), import('../../ci/static/on-path.mjs')]);
  return chosenExecutor(settings).choice === 'local' ? (/** @type {string} */ bin) => onPath(bin) : null;
}

/** Loaded when asked: the static stage refuses to load on a setting it cannot read, and a class nobody can read is off. @param {{ root: string, settings: Settings, has?: Where['has'] }} at */
async function classesAt({ root, settings, has }) {
  try {
    const { classesOnDisk } = await import('../../ci/static/class-files.mjs');
    const { classes, problem } = await classesOnDisk({ root, settings, has: has === undefined ? await hasHere(settings) : has });
    return { classes, problem };
  } catch (error) {
    return { classes: [], problem: firstLine(error) };
  }
}

/** @typedef {Where & { root: string, settings: Settings }} At */

/** @param {At} at @returns {Promise<Off[]>} */
async function offAt({ root, settings, has }) {
  const { classes, problem } = await classesAt({ root, settings, has });
  const own = systemPrefix() === '' && fs.existsSync(path.join(root, 'ci', 'static', 'run.mjs'));
  const off = checksOff({ app: settings.get('appDir') ?? '.', root, fact: loadFacts({ settings }).get, classes, own });
  return problem ? [...off, { check: 'analysis classes', why: `they cannot be read: ${problem}` }] : off;
}

/** The record's entries; one that cannot be read decides nothing and says why. @param {string} root @param {Settings} settings @returns {{ entries: Decision[], problem: string | null }} */
function recordAt(root, settings) {
  try {
    const file = settings.get('checkDecisions');
    const entries = file && file !== NONE ? JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')) : [];
    if (!Array.isArray(entries)) throw new Error(`${file} is not a list of decisions`);
    return { entries, problem: null };
  } catch (error) {
    return { entries: [], problem: `RT_CHECK_DECISIONS cannot be read: ${firstLine(error)}` };
  }
}

/** A text as its words alone; a quoted line and a hidden comment are left out: someone else's words, or nobody's, approve nothing. @param {unknown} text */
const wordsOf = (text) =>
  ` ${String(text ?? '').normalize('NFC').replace(/<!--[\s\S]*?(?:-->|$)/g, ' ').replace(/^\s*>.*$/gm, ' ').toLowerCase().replace(/[^\p{L}\p{N}:_-]+/gu, ' ').replace(/:(?= |$)/g, '').trim()} `;
const blank = (/** @type {unknown} */ text) => wordsOf(text).trim() === '';

/** Why an entry covers nothing whatever its comment says; null where the comment is left to read. @param {Decision} d @param {{ today: string, stack: () => string[] }} at */
function refusedAsWritten(d, { today, stack }) {
  if (blank(d.reason)) return 'its decision gives no reason';
  if (!isDay(String(d.decided))) return 'its decision does not say the day it was made';
  if (!isDay(String(d.until))) return 'its decision has no review date';
  if (d.until < today) return `its decision ran out on ${d.until}`;
  if (!Array.isArray(d.stack)) return 'its decision names no stack';
  const added = newIn(d.stack, stack());
  return added.length ? `its decision was made on another stack, without ${added.join(', ')}` : null;
}

/** Why the comment an entry links is not the owner's word for it; null where it is. @param {Decision} d @param {{ host: () => Approvals, words: import('../code-host/words.mjs').Words, owners: string[] | null }} at */
function refusedByComment(d, { host, words, owners }) {
  const link = String(d.approved || '(no link)');
  const got = host().approval(link);
  if (got.ok === false) return `its approval ${link} could not be read: ${firstLine(got.reason)}`;
  if (!got.value) return `its approval ${link} is not there`;
  const { author, repoOwner, text } = got.value;
  const stranger = owners || !repoOwner ? words.notOwner(author, owners ?? []) : null;
  if (stranger) return `its approval ${link} is by ${stranger}, ${owners ? `not one of RT_OWNERS (${owners.join(', ')})` : "not the repository's owner, and RT_OWNERS names none"}`;
  const said = wordsOf(text);
  const unsaid = [...d.checks.map((c) => [c, c]), [d.reason, 'its reason as written'], [d.until, `its review date ${d.until}`]].filter(([words]) => !said.includes(wordsOf(words)));
  return unsaid.length ? `its approval ${link} does not say ${unsaid.map(([, name]) => name).join(', ')}` : null;
}

/** Why an entry covers nothing, null where it stands; what cannot be read is no yes. @param {Decision} d @param {Parameters<typeof refusedAsWritten>[1] & Parameters<typeof refusedByComment>[1]} at */
function refusal(d, at) {
  try {
    return refusedAsWritten(d, at) ?? refusedByComment(d, at);
  } catch (error) {
    return `whether its decision still stands cannot be read: ${firstLine(error)}`;
  }
}

/** @template T @param {() => T} read @returns {() => T} */
function once(read) {
  /** @type {{ value: T } | null} */
  let kept = null;
  return () => (kept ??= { value: read() }).value;
}

/** @param {At} given @returns {Promise<Judged[]>} */
async function judgedAt({ root, settings, has, host = approvalsHere, stack = () => stackOf(root, settings.get('installInputs')), now = new Date() }) {
  const off = await offAt({ root, settings, has });
  const { entries, problem } = recordAt(root, settings);
  const words = hostWords(chosenHost(settings));
  const at = { today: dayOf(now), stack: once(stack), host: once(host), words, owners: words.ownersOf(settings.get('owners')) };
  /** @type {Map<Decision, string | null>} */
  const refusals = new Map();
  const refusalOf = (/** @type {Decision} */ d) => {
    if (!refusals.has(d)) refusals.set(d, refusal(d, at));
    return refusals.get(d) ?? null;
  };
  return off.map((o) => {
    const made = entries.filter((d) => Array.isArray(d?.checks) && d.checks.includes(o.check));
    const by = made.find((d) => refusalOf(d) === null);
    if (by) return { ...o, by: { link: by.approved, until: by.until } };
    const refused = made.length ? refusalOf(made[made.length - 1]) : problem;
    // A comment quotes it, and a file that cannot be read is named by its whole path: #2659
    return refused ? { ...o, refused: refused.replaceAll(root, '.') } : o;
  });
}

/**
 * Each check off with the decision that covers it, or why the last one made on it does not. It never throws, and asks the
 * code host only for a decision its own words leave standing.
 * @param {Where} [at] @returns {Promise<Judged[]>}
 */
export async function checksHere(at = {}) {
  try {
    return await judgedAt({ ...at, root: at.root ?? REPO_ROOT, settings: at.settings ?? loadSettings() });
  } catch (error) {
    return [{ check: 'every check', why: `the settings cannot be read: ${firstLine(error)}` }];
  }
}

/** The checks that hold a train's start, each with what is wrong with its decision; '' for none. @param {readonly Judged[]} off */
export const heldSaid = (off) => off.filter((o) => !o.by).map((o) => (o.refused ? `${o.check} (${o.refused})` : o.check)).join(', ');
/** The checks the owner's decisions cover, each with its date and link; '' for none. @param {readonly Judged[]} off */
export const decidedSaid = (off) => off.flatMap((o) => (o.by ? [`${o.check} until ${o.by.until} (${o.by.link})`] : [])).join(', ');
/** Both lists, each check with why it is off. @param {readonly Judged[]} off */
export function eachSaid(off) {
  const held = off.filter((o) => !o.by).map((o) => `${o.check} (${o.why}${o.refused ? `; ${o.refused}` : ''})`);
  const decided = off.flatMap((o) => (o.by ? [`${o.check} until ${o.by.until} (${o.why}; ${o.by.link})`] : []));
  return [...(held.length ? [`no owner decision: ${held.join(', ')}`] : []), ...(decided.length ? [`by the owner's decision: ${decided.join(', ')}`] : [])].join('; ');
}

/** @param {string[]} argv @param {{ at?: Where, print?: (s: string) => void, warn?: (s: string) => void }} [io] @returns {Promise<number>} */
export async function main(argv, { at = {}, print = console.log, warn = console.error } = {}) {
  const { root = REPO_ROOT, settings = loadSettings(), now = new Date() } = at;
  const { values, positionals: checks } = parseArgs({ args: argv, allowPositionals: true, options: { draft: { type: 'boolean' } } });
  if (!values.draft || !checks.length) return (warn(`usage: node ${TOOL}` + ' <check>...'), 64);
  const off = (await offAt({ root, settings, has: at.has })).map((o) => o.check);
  const unknown = checks.filter((c) => !off.includes(c));
  if (unknown.length) return (warn(`not off here: ${unknown.join(', ')} (off: ${off.join(', ') || 'none'})`), 1);
  print(JSON.stringify({ checks, reason: '', decided: dayOf(now), until: '', approved: '', stack: stackOf(root, settings.get('installInputs')) }, null, 2));
  warn(`The empty words are the owner's: a comment of theirs on this repository names ${checks.map((c) => `\`${c}\``).join(', ')}, the reason and the review date (YYYY-MM-DD). Copy the reason and the date from it, put its link in "approved", and add the entry to the list in the file RT_CHECK_DECISIONS names. Never write their words for them.`);
  return 0;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`check-decisions: ${firstLine(error)}`);
    process.exitCode = 1;
  }
}
