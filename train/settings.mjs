#!/usr/bin/env node
// node rational-trains/train/settings.mjs --car <N> [--train <T> [--lanes-running K] [--table --post]] | --train <T>
//   --table [--post] | --reserves [--train <T>]     exit 0 the settings, 2 HOLD, 3 STOP, 1 unreadable, 64 usage
// A car's settings live on the car, a train's models on the train: the issue's line wins over the configuration, read
// whole and held to one allowlist, since it reaches a command line; a refused value STOPS, never a default.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { boardOn } from '../quality/board.mjs';
import { isMain } from '../lib/main.mjs';
import { DEFAULT_ROUNDS } from '../cloud-reviewer/lib/ladder.mjs';
import { head, ownLines, saidLine } from './head-lines.mjs';
import { versionToken } from './version-words.mjs';
import { config } from '../lib/config.mjs';
import { prompt } from '../lib/prompts.mjs';
import { planRow, thisRepo } from '../lib/issue-refs.mjs';
import { CAR_DEFAULT, CAR_KEYS, carReviewers, GATING_REVIEWER } from '../lib/reviewers.mjs';
import { modelLabel } from '../lib/model-label.mjs';
import { ACCOUNT_NAME, ConfigError, EFFORTS, isClaudeName, isEffort, isModelName, loadSettings, overridesOf, PRODUCT_FILE } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { boards, issueHere, portsOf, productRepo, valueOf } from '../lib/code-host/hosts.mjs';
import { hostRunner, restTracker } from './gh-bounded.mjs';

// Any other effort the CLI ignores with a warning and runs at its default, which nobody reads in a detached pane.
export { EFFORTS, isEffort, isModelName };
export const REVIEWERS = CAR_KEYS;
/** A list without it is refused. */
export { GATING_REVIEWER };

export const CAR_LINES = Object.freeze({ developerEffort: 'Developer effort', reviewEffort: 'Review effort', reviewers: 'Reviewers', runsAlone: 'Runs alone', reviewRounds: 'Review rounds', featureFlag: 'Feature flag', size: 'Size', bugFix: 'Bug fix', lockedTest: 'Locked test', tripwire: 'Tripwire' });
export const TRAIN_LINES = Object.freeze({ developerModel: 'Developer model', conductorModel: 'Conductor model', developerExecutor: 'Developer executor' });
/** #1736: who runs each car's developer, read from the train alone (#989); a Claude subagent without the line. */
const DEVELOPER_EXECUTORS = Object.freeze(['claude', 'codex']);
export const DEFAULT_EXECUTOR = 'claude';
/** The driver's own default, CODEX_MODEL of codex-train.mjs, named and never copied: the gate's command then passes no --model. */
export const CODEX_DEFAULT = 'CODEX_MODEL';
/** `model` null: the subagents' own. Codex's model_reasoning_effort has no max. `laneReserve`: the setting of a lane's share (#2597). */
const ADAPTERS = Object.freeze({
  claude: { model: null, efforts: EFFORTS, runs: () => true, laneReserve: 'gateLaneReserve' },
  codex: { model: CODEX_DEFAULT, efforts: EFFORTS.filter((e) => e !== 'max'), runs: (/** @type {string} */ m) => !isClaudeName(m), laneReserve: 'gateCodexLaneReserve' },
});
/** Its size is judged at planning (plan-lint.mjs), never at the gate. */
const GATED_LINES = Object.freeze(Object.fromEntries(Object.entries(CAR_LINES).filter(([key]) => key !== 'size')));
/** #1739: what the car is, not how it runs: gated and journalled, never printed among its settings. */
const MARKS = Object.freeze(['bugFix', 'lockedTest']);
/** #1980: the owner's word on the car, carried by the go's plan as a mark is, never one of the locked test's columns. */
const OWN_MARKS = Object.freeze([...MARKS, 'tripwire']);
const RUN_LINES = Object.freeze(Object.fromEntries(Object.entries(GATED_LINES).filter(([key]) => !OWN_MARKS.includes(key))));

function reviewersOf(text) {
  const names = text.split(',').map((name) => name.trim());
  return names.every((name) => REVIEWERS.includes(name)) && new Set(names).size === names.length && names.includes(GATING_REVIEWER) ? names : undefined;
}

/** @typedef {{ lines: number } | { large: true, reason: string }} CarSize */

/** Undefined for anything else. @param {string} said @param {string} body @returns {CarSize | undefined} */
function sizeOf(said, body) {
  const about = said.match(/^about (\d{1,6}) code lines?(?: \([^()]*\))?\.?$/);
  if (about) return { lines: Number(about[1]) };
  if (said !== 'large' && said !== 'large.') return undefined;
  const own = ownLines(body);
  const at = own.findIndex(([, text]) => head(CAR_LINES.size).test(text));
  const next = own.slice(at + 1).find(([, text]) => text.trim());
  const reason = next?.[1].trim().match(/^The reason:\s*(\S.*)$/)?.[1];
  return reason ? { large: true, reason } : undefined;
}

/** Recorded, never read from a product's registry. */
const FLAG_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A line that says one sets nothing, as no line does. */
const NO_FLAG = /^(?:none|n\/a|no)$/i;
/** As a Done-when item's `no test:` (#1509). */
const OPT_OUT_WORDS = 3;

/** `none: <why>`, spaced as one line; undefined for anything else. @param {string} said */
function optOutOf(said) {
  const why = /^none:\s*(.*?)[\s.]*$/.exec(said)?.[1].replace(/\s+/g, ' ');
  return why && why.split(' ').length >= OPT_OUT_WORDS ? `none: ${why}` : undefined;
}

const EFFORT = { read: (said) => (isEffort(said) ? said : undefined), takes: `one of ${EFFORTS.join(', ')}, as the CLI writes it` };
const MODEL = { read: (said) => (isModelName(said) ? said : undefined), takes: 'a model name as the CLI takes it (claude-opus-5-6): a letter, then letters, digits and . : @ [ ] - _, with no space' };
const VALUES = {
  developerEffort: EFFORT,
  reviewEffort: EFFORT,
  reviewers: { read: reviewersOf, takes: `a list of ${REVIEWERS.join(', ')}, each once, separated by commas, naming ${GATING_REVIEWER} (its review gates the merge)` },
  runsAlone: { read: (said) => (said === 'yes' ? true : said === 'no' ? false : undefined), takes: 'yes or no' },
  reviewRounds: { read: (said) => (said === '2' ? 2 : said === '3' ? 3 : undefined), takes: '2 or 3 (#1776; 3 with its reason under the line)' },
  featureFlag: { read: (said) => (NO_FLAG.test(said) ? null : FLAG_NAME.test(said) ? said : undefined), takes: "a feature flag's name (#1843): a lowercase letter or digit, then lowercase letters, digits and -, 64 at most; or none, n/a or no for no flag" },
  size: { read: sizeOf, takes: '`about N code lines`, N a whole number of code lines without comments and blank lines (a note in brackets may follow), or `large` with a `The reason:` line under it (#1728)' },
  bugFix: { read: (said) => (said === 'yes' ? true : said === 'no' ? null : undefined), takes: 'yes for a car that mends a defect, or no, as no line: not a fix (#1739)' },
  lockedTest: { read: optOutOf, takes: `\`none: <why>\`, the why ${OPT_OUT_WORDS} words or more: the one opt-out of a locked test (#1739, docs/designs/locked-tests.md §1)` },
  tripwire: { read: (said) => (said === 'expected' ? said : NO_FLAG.test(said) ? null : undefined), takes: "expected: the owner's word, carried by the go, that the release queue's tripwire trips on this car and lets it through (#1980); or none" },
  developerModel: MODEL,
  conductorModel: MODEL,
  developerExecutor: { read: (said) => (DEVELOPER_EXECUTORS.includes(said) ? said : undefined), takes: `${DEVELOPER_EXECUTORS.join(' or ')}: who runs each car's developer (#1736; ${DEFAULT_EXECUTOR}, a subagent, without the line)` },
  claudeAccount: { read: (said) => (ACCOUNT_NAME.test(said) ? said : undefined), takes: "an account's name as RT_CLAUDE_ACCOUNTS writes it (family): a lowercase letter, then letters, digits, _ and -, at most 20" },
};

/** Read whole, from the issue's first line of that name in its own voice (saidLine). */
function readLines(body, lines, issue) {
  const set = {};
  const refused = [];
  for (const [key, line] of Object.entries(lines)) {
    const said = saidLine(body, line);
    if (said == null) continue;
    const value = VALUES[key].read(said, body);
    if (value === undefined) refused.push({ issue, key, line, said, takes: VALUES[key].takes });
    else if (value !== null) set[key] = value;
  }
  return { set, refused };
}

export const carLines = (body, issue) => readLines(body, CAR_LINES, issue);
export const trainLines = (body, issue) => readLines(body, TRAIN_LINES, issue);
/** The dispatcher's alone, never a setting the gate prints. */
export const trainAccount = (body, issue) => readLines(body, { claudeAccount: 'Claude account' }, issue);

/** No backtick to break the code span, no bare at-mention that pings, short. */
const quoted = (said) => `\`${String(said).replace(/`/g, "'").slice(0, 80)}\``;

export const refusalText = (r) => r.text ?? `#${r.issue}'s **${r.line}:** line says ${quoted(r.said)}, which is not allowed: it takes ${r.takes}. Fix the line on #${r.issue}; nothing starts on a default in its place (#989)`;

/** A car's **Review effort:** line wins over it. A refused value throws a ConfigError. */
export const reviewEffortOf = (settings = settingsOf()) => settings.get('sonnetEffort') ?? systemDefault('sonnetEffort');
export const DEFAULT_REVIEWERS = CAR_DEFAULT;

export const ROLE_ENV = Object.freeze({ conductorModel: 'DISPATCH_CONDUCTOR_MODEL', conductorEffort: 'DISPATCH_CONDUCTOR_EFFORT', subagentModel: 'DISPATCH_SUBAGENT_MODEL', developerEffort: 'DISPATCH_DEVELOPER_EFFORT' });

export const settingsOf = (env = process.env, localDir = undefined) => loadSettings({ env, ...(localDir === undefined ? {} : { localDir }) });
const systemLevel = () => loadSettings({ env: {}, root: null, localDir: null });

/** No variable forces a subagent's effort: it inherits the conductor's unless the Agent call passes `effort`. */
const SYSTEM = systemLevel();
/** A ConfigError when the system's file has none: a default is written there and nowhere else, never the product file's (#2158). @param {string} key */
export function systemDefault(key) {
  const value = SYSTEM.atLevel(key, 'system');
  if (value == null) throw new ConfigError(`${systemPrefix()}settings.defaults.conf has no ${SYSTEM.entry(key).variable}: its default is written there, and nowhere else (#1441)`);
  return value;
}
export const ROLES = Object.freeze(
  Object.fromEntries(
    Object.keys(ROLE_ENV).map((role) => [role, systemDefault(role)]),
  ),
);

/** @param {{ level: string, file: string | null }} o */
const whereSet = (o) => (o.file ? path.basename(o.file) : 'the environment');

/**
 * #2158: one line for each team key this machine overrides, for the dispatcher's start comment; '' with none. #2357: the
 * comment is public, so it names the key, the file by its name alone and the machine, never a value (a token, a local path).
 */
const overrideLines = (settings, machine = os.hostname()) => overridesOf(settings).map((o) => `\n\n**Overridden on ${machine}** (#2158): \`${o.variable}\` is set from ${whereSet(o)}, over the team's value in \`${PRODUCT_FILE}\`; \`node ${systemPrefix()}lib/settings.mjs --show\` on that machine prints both.`).join('');

/** Synchronous and loads nothing: a dynamic import here deadlocked a top-level await (exit 13). A refused value throws. */
export function configuredRoles({ env = process.env, localDir = undefined, settings = settingsOf(env, localDir) } = {}) {
  /** @type {Record<string, string>} */
  const roles = {};
  /** @type {Record<string, string>} */
  const levels = {};
  for (const role of Object.keys(ROLE_ENV)) {
    const found = settings.resolve(role);
    roles[role] = found?.value ?? ROLES[role];
    levels[role] = found?.level ?? 'system';
  }
  const overridden = overrideLines(settings);
  return { ...roles, levels, ...(overridden ? { overridden } : {}) };
}

/** #2158: the start comment's lines for the team's keys the roles' machine overrides; '' with none. @param {{ overridden?: string }} roles */
export const overriddenSaid = (roles) => roles.overridden ?? '';

/** A ConfigError for a refused value, or for one no level has. */
function pointsOf(settings, key) {
  const found = settings.resolve(key);
  if (!found) throw new ConfigError(`${settings.entry(key).variable} has no value at any level: its default is in ${systemPrefix()}settings.defaults.conf`);
  return { value: Number(found.value), level: found.level };
}

export const reservesOf = (settings = settingsOf()) => ({ reserve: pointsOf(settings, 'gateReserve'), weekly: pointsOf(settings, 'gateWeeklyReserve') });

/** #2597: the points one running lane adds to the gate's 5-hour reserve, by who runs its developer. @param {string} executor */
function laneReserve(executor, settings) {
  const key = ADAPTERS[executor].laneReserve;
  return { ...pointsOf(settings, key), variable: settings.entry(key).variable };
}

/** Each executor's share. A refused one throws, as reservesOf's figures do. @returns {Record<string, number>} */
export const laneShares = (settings = settingsOf()) => Object.fromEntries(DEVELOPER_EXECUTORS.map((executor) => [executor, laneReserve(executor, settings).value]));

/** Null only when no level sets one (push off, #597); false when the settings could not be read, a failed attempt; never the command on stderr (a secret). @returns {string | null | false} */
export function notifyCommandOf(env = process.env) {
  try {
    return settingsOf(env).get('notifyCommand');
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`== no push: the push channel's command could not be read (${firstLine(error)})\n`);
    return false;
  }
}

export function configuredLine(env = process.env) {
  try {
    const settings = settingsOf(env);
    const { reserve, weekly } = reservesOf(settings);
    const r = configuredRoles({ settings });
    const at = (role) => `\`${r[role]}\` (${r.levels[role]})`;
    const share = (executor) => {
      const { value, level } = laneReserve(executor, settings);
      return `${value}% per running ${executor} lane (${level})`;
    };
    return `settings: reserves 5-hour ${reserve.value}% (${reserve.level}) + ${DEVELOPER_EXECUTORS.map(share).join(' or ')}, weekly ${weekly.value}% (${weekly.level}); the conductor on ${at('conductorModel')} at ${at('conductorEffort')}, its subagents on ${at('subagentModel')}, developers at ${at('developerEffort')}`;
  } catch (error) {
    if (error instanceof ConfigError) return `settings: REFUSED ${error.message}`;
    throw error;
  }
}

/** The trailer of a release commit: the release tools run in the conductor's session, so its model, the train's line over the configuration. @param {string | null} trainBody @param {Record<string, any>} [roles] */
export function coAuthorOf(trainBody, roles = configuredRoles()) {
  const model = trainLines(trainBody, null).set.conductorModel ?? roles.conductorModel;
  return ['Co-Authored-By: Claude', modelLabel(model), '<noreply@anthropic.com>'].join(' ');
}

export function defaultsOf(roles, reviewEffort = reviewEffortOf()) {
  const levels = roles.levels ? { developerEffort: roles.levels.developerEffort, developerModel: roles.levels.subagentModel, conductorModel: roles.levels.conductorModel } : {};
  return { developerEffort: roles.developerEffort, reviewEffort, reviewers: [...DEFAULT_REVIEWERS], runsAlone: false, reviewRounds: DEFAULT_ROUNDS, developerModel: roles.subagentModel, conductorModel: roles.conductorModel, levels };
}

/**
 * #1736: the developers' model by their executor: the train's line, else the executor's default (null for claude: the
 * subagents' model); a line it cannot run is refused.
 * @param {string} executor @param {string | null | undefined} said @param {number | null} train
 */
export function executorModel(executor, said, train) {
  const a = ADAPTERS[executor] ?? ADAPTERS[DEFAULT_EXECUTOR];
  if (said == null) return { model: a.model, refused: null };
  const takes = `a Codex model, since #${train}'s **${TRAIN_LINES.developerExecutor}:** line says ${executor} (the driver's CODEX_MODEL without the line): a Claude model runs no Codex developer`;
  return { model: said, refused: a.runs(said) ? null : { issue: train, key: 'developerModel', line: TRAIN_LINES.developerModel, said, takes } };
}

/** The car's effort as its executor takes it: null, or the refusal; a default it lacks names no line of the car's. */
function effortRefusal(executor, effort, { car, train }) {
  const efforts = (ADAPTERS[executor] ?? ADAPTERS[DEFAULT_EXECUTOR]).efforts;
  if (effort.value == null || efforts.includes(effort.value)) return null;
  const takes = `${efforts.join(', ')}: the levels ${executor} takes, since #${train}'s **${TRAIN_LINES.developerExecutor}:** line says ${executor}`;
  const refusal = { issue: car, key: 'developerEffort', line: CAR_LINES.developerEffort, said: effort.value, takes };
  if (effort.from != null) return refusal;
  return { ...refusal, text: `#${car} has no **${CAR_LINES.developerEffort}:** line, and the developers' default \`${effort.value}\` is none of ${takes}: give #${car} the line; nothing starts on another level in its place (#1736)` };
}

/** `refused` lists every line the allowlist refused: a start with one does not happen. */
export function resolve({ car = null, carBody = null, train = null, trainBody = null, defaults = /** @type {{ [key: string]: unknown, levels?: Record<string, string> }} */ ({}) }) {
  const own = carBody == null ? { set: {}, refused: [] } : readLines(carBody, GATED_LINES, car);
  const its = trainBody == null ? { set: {}, refused: [] } : trainLines(trainBody, train);
  /** @type {Record<string, { value: any, from: number | null, level: string | null }>} */
  const settings = {};
  for (const [lines, read, issue] of [[RUN_LINES, own.set, car], [TRAIN_LINES, its.set, train]]) {
    for (const key of Object.keys(lines)) settings[key] = key in read ? { value: read[key], from: issue, level: 'issue' } : { value: defaults[key] ?? null, from: null, level: defaults.levels?.[key] ?? null };
  }
  settings.developerExecutor.value ??= DEFAULT_EXECUTOR;
  settings.developerExecutor.level ??= 'default';
  const executor = settings.developerExecutor.value;
  const fit = executorModel(executor, its.set.developerModel, train);
  if (fit.model != null && settings.developerModel.from == null) settings.developerModel = { value: fit.model, from: null, level: `${executor} default` };
  const fits = [fit.refused, effortRefusal(executor, settings.developerEffort, { car, train })].filter((r) => r != null);
  const marks = { bugFix: own.set.bugFix === true, lockedTest: own.set.lockedTest ?? null };
  return { settings, marks, refused: [...own.refused, ...its.refused, ...fits] };
}

const WORDS = { developerEffort: 'developer effort', reviewEffort: 'review effort', reviewers: 'reviewers', runsAlone: 'runs alone', reviewRounds: 'review rounds', featureFlag: 'feature flag', developerModel: 'developer model', conductorModel: 'conductor model', developerExecutor: 'developer executor' };
const OWN_ONLY = Object.freeze(['featureFlag', ...OWN_MARKS]);
const shown = (key, value) => (value == null ? (OWN_ONLY.includes(key) ? 'none' : 'unknown') : key === 'reviewers' ? value.join(', ') : key === 'runsAlone' || key === 'bugFix' ? (value ? 'yes' : 'no') : String(value));
/**
 * `refused` for a line the allowlist refuses, which stops the car's start; `bugFix` is `no` without a line, never
 * `none`, so its row is written at the first read: the queue's sign of a station that reads it (#1739).
 * @param {string} body @param {number} issue @returns {Record<string, string>}
 */
export function carLineValues(body, issue) {
  const { set, refused } = carLines(body, issue);
  const no = new Set(refused.map((r) => r.key));
  const text = (key) => (key === 'size' ? ('lines' in set.size ? `about ${set.size.lines} code lines` : 'large') : shown(key, set[key]));
  const unset = (key) => (key === 'bugFix' ? 'no' : 'none');
  return Object.fromEntries(Object.keys(CAR_LINES).map((key) => [key, no.has(key) ? 'refused' : key in set ? text(key) : unset(key)]));
}
/** A feature flag is set by its line alone: no line is none, never an inherited flag. */
const INHERITED = Object.freeze(Object.keys({ ...RUN_LINES, ...TRAIN_LINES }).filter((key) => key !== 'featureFlag'));

/**
 * #1596: what a car with no line of its own starts on, as the gate reads it; null when the configuration cannot be
 * read, `reviewers` null when RT_CAR_REVIEWERS cannot.
 */
export function inheritedOf({ env = process.env } = {}) {
  try {
    const settings = settingsOf(env);
    const crew = carReviewers(() => settings);
    return { ...defaultsOf(configuredRoles({ settings }), reviewEffortOf(settings)), reviewers: crew.error ? null : [...crew.keys] };
  } catch (error) {
    if (error instanceof ConfigError) return null;
    throw error;
  }
}

/**
 * #1596: each setting that applies, as the gate shows it: the issue's line, else the inherited value; `refused` for a
 * line the allowlist refuses, `unread` where the body or the inherited value could not be read, never a default.
 * @param {'car' | 'train'} side @param {{ issue: number, body: string | null, inherited: Record<string, unknown> | null }} o
 * @returns {Record<string, string>}
 */
export function effectiveValues(side, { issue, body, inherited }) {
  const lines = side === 'car' ? GATED_LINES : TRAIN_LINES;
  const { set, refused } = body == null ? { set: {}, refused: [] } : readLines(body, lines, issue);
  const bad = new Set(refused.map((r) => r.key));
  const valueOf = (key) => {
    if (body == null) return 'unread';
    if (bad.has(key)) return 'refused';
    if (key in set) return shown(key, set[key]);
    // #1736: the executor and its own model depend on no configuration.
    if (key === 'developerExecutor') return DEFAULT_EXECUTOR;
    const own = key === 'developerModel' ? executorModel(set.developerExecutor ?? DEFAULT_EXECUTOR, null, issue).model : null;
    if (own != null) return own;
    if (!INHERITED.includes(key)) return shown(key, null);
    return inherited?.[key] == null ? 'unread' : shown(key, inherited[key]);
  };
  // #1739: a mark the car does not carry has no row, as in a go recorded before the marks, so that go still holds.
  return Object.fromEntries(Object.keys(lines).map((key) => [key, valueOf(key)]).filter(([key, value]) => !(OWN_MARKS.includes(key) && value === 'none')));
}

const whence = (s) => (s.from != null ? `#${s.from}'s line` : (s.level ?? 'default'));
const part = (settings, key) => `${WORDS[key]} ${shown(key, settings[key].value)} (${whence(settings[key])})`;

/** A train on claude with no line of its own reads as it did before the line (#1736). */
const trainKeys = (settings) => Object.keys(TRAIN_LINES).filter((key) => key !== 'developerExecutor' || settings[key].from != null || settings[key].value !== DEFAULT_EXECUTOR);

/**
 * #1736: a Codex car's start in place of an Agent call, a prompt so that no module of the gate names the driver's
 * (ci/covering-tests.mjs reads a file name in code as a run of it).
 * @param {{ car: number, train: number, version: string | null, model: string, effort: string }} o
 */
export const driverCommand = ({ car, train, version, model, effort }) =>
  prompt('conductor/driver', { rt: systemPrefix(), car: String(car), train: String(train), version: version ?? '<Version>', model: model === CODEX_DEFAULT ? '' : ` --model ${model}`, effort });

export function settingsLines({ car, train = null, settings, version = null }) {
  const lines = [`settings: car #${car}: ${Object.keys(RUN_LINES).map((key) => part(settings, key)).join(', ')}`];
  if (train != null) lines.push(`settings: train #${train}: ${trainKeys(settings).map((key) => part(settings, key)).join(', ')}`);
  const alone = settings.runsAlone.value ? '; no other car starts while it runs' : '';
  const effort = shown('developerEffort', settings.developerEffort.value);
  const start = train != null && settings.developerExecutor?.value === 'codex' ? `the driver for #${car} starts in place of an Agent call: ${driverCommand({ car, train, version, model: settings.developerModel.value, effort })}` : `the Agent call for #${car} passes effort: "${effort}"`;
  lines.push(`settings: ${start}; its lane reviews with claude-pr.mjs --effort ${shown('reviewEffort', settings.reviewEffort.value)} and starts ${shown('reviewers', settings.reviewers.value)} in round 1, ${shown('reviewRounds', settings.reviewRounds.value)} rounds at most${alone}`);
  return lines;
}

/** @typedef {import('../lib/code-host/hosts.mjs').Runner} Runner */
/** @typedef {import('../lib/code-host/port.mjs').IssueTracker} IssueTracker */

/** The product's ports, on the caller's own runner. @param {Runner} [gh] */
const portsHere = (gh) => portsOf(productRepo(), { gh });

/** @param {number} car @param {IssueTracker} tracker */
const linesOf = (car, tracker) => carLines(issueHere(tracker, car, ['body']).body, car);

/** A failed read or a refused line is the default, said on stderr: the stricter ladder, never a round nobody allowed. @param {number | string} pr @param {{ gh?: Runner, ports?: Pick<import('../lib/code-host/hosts.mjs').Ports, 'codeHost' | 'tracker'> }} [o] */
export function lastRoundOf(pr, { gh, ports = portsHere(gh) } = {}) {
  try {
    const car = valueOf(ports.codeHost.carOf(Number(pr)));
    if (!car) return DEFAULT_ROUNDS;
    const { set, refused } = linesOf(car, ports.tracker);
    for (const r of refused.filter((r) => r.key === 'reviewRounds')) process.stderr.write(`== ${refusalText(r)}: ${DEFAULT_ROUNDS} rounds\n`);
    return set.reviewRounds ?? DEFAULT_ROUNDS;
  } catch (error) {
    process.stderr.write(`== PR #${pr}'s review rounds not read (${String(error?.message ?? error).split('\n')[0]}): ${DEFAULT_ROUNDS}, the default\n`);
    return DEFAULT_ROUNDS;
  }
}

/**
 * Null without one or with one carLines refuses; throws when the issue cannot be read.
 * @param {number} issue
 * @param {{ gh?: Runner, tracker?: IssueTracker }} [o]
 * @returns {CarSize | null}
 */
export const carSizeOf = (issue, { gh, tracker = portsHere(gh).tracker } = {}) => linesOf(issue, tracker).set.size ?? null;

/**
 * #2096: the car's own **Reviewers:** line, null without one or with one carLines refuses; throws when the issue cannot be read.
 * @param {number} issue
 * @param {{ gh?: Runner, tracker?: IssueTracker }} [o]
 * @returns {string[] | null}
 */
export const carReviewersOf = (issue, { gh, tracker = portsHere(gh).tracker } = {}) => linesOf(issue, tracker).set.reviewers ?? null;

export const EXIT = { go: 0, unreadable: 1, hold: 2, stop: 3, usage: 64 };

/** The train's version as its head line gives it; null without one. @param {string | null} body */
const versionOf = (body) => versionToken(saidLine(body ?? '', 'Version'));
/** A Claude train's model line that the subagents' forced model is not; a Codex train's is its driver's --model. */
const missesSubagents = (settings, forced) => settings.developerExecutor.value === DEFAULT_EXECUTOR && settings.developerModel.from != null && forced !== settings.developerModel.value;

/** A Claude train's `**Developer model:**` that CLAUDE_CODE_SUBAGENT_MODEL does not match is a STOP: it would reach no car; a Codex train's reaches its driver's --model. */
export function startCheck({ car, train = null, carBody, trainBody = null, defaults, lanesRunning = 0, siblings = () => [], env = process.env }) {
  const { settings, marks, refused } = resolve({ car, carBody, train, trainBody, defaults });
  if (refused.length) return { code: EXIT.stop, lines: refused.map((r) => `settings: REFUSED ${refusalText(r)}`), settings, marks };
  const lines = settingsLines({ car, train, settings, version: versionOf(trainBody) });
  const model = settings.developerModel;
  const forced = env.CLAUDE_CODE_SUBAGENT_MODEL || null;
  if (missesSubagents(settings, forced)) {
    lines.push(`settings: REFUSED #${model.from}'s **Developer model:** line says \`${model.value}\`, but this conductor's subagents run on ${forced ? `\`${forced}\`` : 'no model it forces'} (CLAUDE_CODE_SUBAGENT_MODEL): the line has not reached this conductor, and its cars would run on another model with nothing to say so. The dispatcher starts a conductor with it; one started by hand needs CLAUDE_CODE_SUBAGENT_MODEL=${model.value}; a wrapper in DISPATCH_CLAUDE that sets the variable itself wins over the line (docs/designs/train-dispatcher.md)`);
    return { code: EXIT.stop, lines, settings, marks };
  }
  if (lanesRunning > 0 && settings.runsAlone.value) {
    lines.push(`settings: HOLD car #${car}: its **Runs alone:** line says yes and ${lanesRunning} lane${lanesRunning === 1 ? ' runs' : 's run'}: it starts when none does`);
    return { code: EXIT.hold, lines, settings, marks };
  }
  if (lanesRunning > 0) {
    const alone = siblings().filter((s) => s.number !== car && s.status === 'In Progress' && carLines(s.body, s.number).set.runsAlone === true);
    if (alone.length) {
      lines.push(`settings: HOLD car #${car}: ${alone.map((s) => `#${s.number}`).join(', ')} ${alone.length === 1 ? 'runs' : 'run'} alone (**Runs alone:** yes) and ${alone.length === 1 ? 'is' : 'are'} In Progress: no other car starts beside it; run the gate again once it is Ready for Deployment`);
      return { code: EXIT.hold, lines, settings, marks };
    }
  }
  return { code: EXIT.go, lines, settings, marks };
}

// The developer's own effort is read from its transcript (sessions.mjs developerRan): the environment cannot say whose.

const COLUMN = { developerEffort: 'developer_effort', reviewEffort: 'review_effort', reviewers: 'reviewers', runsAlone: 'runs_alone', featureFlag: 'feature_flag', developerModel: 'developer_model', conductorModel: 'conductor_model', developerExecutor: 'developer_executor' };

/**
 * #1739 §6: a fix car's arm, by its issue's parity unless it opted out; `late` when its GO did not mark it a fix (no GO
 * row is no mark); null for any other car. `go` is the marks the gate journalled with the GO, the car's own by default.
 * @param {number} car @param {{ bugFix?: boolean | null, lockedTest?: string | null }} now @param {{ bugFix?: boolean | null, lockedTest?: string | null } | null} [go]
 * @returns {string | null}
 */
export function armOf(car, now, go = now) {
  if (now.bugFix !== true) return null;
  if (go?.bugFix !== true) return 'late';
  return go.lockedTest ?? (car % 2 === 0 ? 'locked' : 'control');
}

/** A refused mark nulls both. @param {number | null} car @param {{ bugFix: boolean, lockedTest: string | null }} marks @param {Set<string>} bad */
function markColumns(car, marks, bad) {
  if (MARKS.some((key) => bad.has(key))) return { set_bug_fix: null, set_locked_test: null, byLine: [] };
  const byLine = [...(marks.bugFix ? ['bug_fix'] : []), ...(marks.lockedTest ? ['locked_test'] : [])];
  return { set_bug_fix: marks.bugFix, set_locked_test: car == null ? null : armOf(car, marks), byLine };
}

/** A refused line, or a default that could not be read, is null, never a guess. The Size line only while `open` (#1283). */
export function settingsColumns({ car = null, carBody = null, train = null, trainBody = null, defaults = null, ran = null, open = false } = {}) {
  const out = { developer_effort: ran?.developerEffort ?? null, developer_model: ran?.developerModel ?? null, developer_effort_turns: ran?.effortTurns ?? null };
  for (const key of Object.keys(COLUMN)) out[`set_${COLUMN[key]}`] = null;
  out.set_bug_fix = null;
  out.set_locked_test = null;
  out.set_by_issue = null;
  if (carBody == null) return out;
  const { settings, marks, refused } = resolve({ car, carBody, train, trainBody, defaults: defaults ?? {} });
  const bad = new Set(refused.map((r) => r.key));
  for (const key of Object.keys(COLUMN)) {
    const value = bad.has(key) ? null : settings[key].value;
    out[`set_${COLUMN[key]}`] = value == null ? null : key === 'reviewers' ? value.join(', ') : value;
  }
  const own = markColumns(car, marks, bad);
  out.set_bug_fix = own.set_bug_fix;
  out.set_locked_test = own.set_locked_test;
  out.set_by_issue = [...Object.keys(COLUMN).filter((key) => settings[key].from != null && !bad.has(key)).map((key) => COLUMN[key]), ...own.byLine].join(', ');
  if (!open) return out;
  const size = carLines(carBody, car).set.size;
  return { ...out, set_size_lines: size && 'lines' in size ? size.lines : null, set_size_captured: true };
}

/** An escaped pipe stays in its cell. */
const cellsOf = (line) => line.replace(/\\\|/g, '\0').split('|').slice(1, -1).map((c) => c.replace(/\0/g, '|').trim());
const COLUMN_HEADER = /^developer effort\b/i;
const GENERATED = /\((?:issue|default)\)\s*$/;
const levelOf = (cell) => (GENERATED.test(cell) ? null : (String(cell).match(/^[\s*_`]*(low|medium|high|xhigh|max)(?![\w-])/)?.[1] ?? null));
/** Moves with the level: never dropped in silence. */
const reasonOf = (cell) => String(cell).replace(/^[\s*_`]*(?:low|medium|high|xhigh|max)[`*_]*[\s:,;.—–-]*/, '').trim();

function withCell(line, col, cell) {
  const parts = line.replace(/\\\|/g, '\0').split('|');
  parts[col + 1] = ` ${cell} `;
  return parts.join('|').replace(/\0/g, '\\|');
}

/** A table quoted in code or a comment is not the plan: an example's row named a real issue. */
const tableLines = (body) => new Set(ownLines(body).filter(([, text, raw]) => text === raw.replace(/\r$/, '')).map(([i]) => i));

export function tableCars(body, repo = thisRepo()) {
  const out = [];
  let col = -1;
  const own = tableLines(body);
  for (const [i, line] of String(body ?? '').split('\n').entries()) {
    if (!own.has(i) || !line.trim().startsWith('|')) {
      col = -1;
      continue;
    }
    const cells = cellsOf(line.trim());
    if (cells.some((c) => COLUMN_HEADER.test(c))) {
      col = cells.findIndex((c) => COLUMN_HEADER.test(c));
      continue;
    }
    const car = planRow(line, repo)?.car;
    if (col >= 0 && car && !out.includes(car)) out.push(car);
  }
  return out;
}

/** The issue wins; a level typed in the table for a car with no line moves to that issue (`moves`), never lost. */
export function generateColumn(trainBody, bodies, { defaults, repo = thisRepo() }) {
  const lines = String(trainBody ?? '').split('\n');
  const notes = [];
  const moves = [];
  let col = -1;
  let changed = 0;
  let found = false;
  const own = tableLines(trainBody);
  lines.forEach((line, i) => {
    if (!own.has(i) || !line.trim().startsWith('|')) {
      col = -1;
      return;
    }
    const cells = cellsOf(line.trim());
    if (cells.some((c) => COLUMN_HEADER.test(c))) {
      col = cells.findIndex((c) => COLUMN_HEADER.test(c));
      found = true;
      return;
    }
    const car = planRow(line, repo)?.car;
    if (col < 0 || !car || cells[col] == null) return;
    const was = cells[col];
    const body = bodies.get(car);
    if (body == null) {
      notes.push(`#${car}: its issue could not be read; its cell is left as it was`);
      return;
    }
    const { set, refused } = carLines(body, car);
    const bad = refused.find((r) => r.key === 'developerEffort');
    const typed = levelOf(was);
    let cell;
    if (bad) {
      cell = 'refused (issue)';
      if (cell !== was) notes.push(`#${car}: ${refusalText(bad)}`);
    } else if (set.developerEffort) {
      cell = `${set.developerEffort} (issue)`;
      if (typed && typed !== set.developerEffort) notes.push(`#${car}: the table said ${quoted(was)}, #${car}'s **Developer effort:** line says ${set.developerEffort}: the issue wins (#989)`);
    } else if (typed) {
      moves.push({ car, value: typed, reason: reasonOf(was) });
      cell = `${typed} (issue)`;
      notes.push(`#${car}: the table's ${quoted(was)} moves to #${car}'s **Developer effort:** line, the setting's one home (#989)`);
    } else {
      cell = `${defaults.developerEffort} (default)`;
      // An empty cell, a dash or the template's <placeholder> said nothing to lose.
      if (was && !GENERATED.test(was) && !/^[-—–]?$/.test(was) && !/^<.*>$/.test(was)) notes.push(`#${car}: the table said ${quoted(was)}, which names no effort the CLI takes, and #${car} has no **Developer effort:** line: the car starts at the default, ${defaults.developerEffort}; a line on #${car} changes that`);
    }
    if (cell !== was) {
      lines[i] = withCell(line, col, cell);
      changed += 1;
    }
  });
  return { body: lines.join('\n'), notes, moves, changed, found };
}

/** The reason the planner typed goes on the line below: dropped, it was lost in silence. */
export const withEffortLine = (body, value, reason = '') =>
  `**${CAR_LINES.developerEffort}:** ${value}\n\n${reason ? `The plan table's reason, moved here with the level (#989): ${reason}\n\n` : ''}${String(body ?? '')}`;

const levels = (n) => `${n} level${n === 1 ? '' : 's'} moved to ${n === 1 ? 'its issue' : 'their issues'}`;
const cellsSaid = (n) => `${n} cell${n === 1 ? '' : 's'}`;

/** Each body is read again right before its write, so an edit made meanwhile is kept. */
export function table({ train, post = false, io, defaults, quiet = false }) {
  const read = io.trainAndCars(train);
  const bodies = new Map(read.cars.map((c) => [c.number, c.body]));
  for (const car of tableCars(read.body)) {
    if (bodies.has(car)) continue;
    try {
      bodies.set(car, io.body(car));
    } catch {
      bodies.set(car, null);
    }
  }
  const after = (trainBody) => ({ trainBody, cars: read.cars.map((c) => ({ ...c, body: bodies.get(c.number) ?? c.body })) });
  const first = generateColumn(read.body, bodies, { defaults });
  if (!first.found) return { lines: quiet ? [] : [`table: #${train} has no plan table with a \`developer effort\` column: nothing to generate`], wrote: 0, ...after(read.body) };
  const lines = first.notes.map((n) => `table: ${n}`);
  const agrees = `table: #${train}'s \`developer effort\` column agrees with its cars' issues`;
  if (!post) {
    if (first.changed) lines.push(`table: dry run: ${cellsSaid(first.changed)} would be rewritten and ${levels(first.moves.length)} (--post writes them)`);
    else if (!quiet) lines.push(agrees);
    return { lines, wrote: 0, ...after(read.body) };
  }
  let wrote = 0;
  let moved = 0;
  for (const m of first.moves) {
    const fresh = io.body(m.car);
    if (saidLine(fresh, CAR_LINES.developerEffort) != null) {
      bodies.set(m.car, fresh);
      continue;
    }
    const next = withEffortLine(fresh, m.value, m.reason);
    io.edit(m.car, next);
    bodies.set(m.car, next);
    wrote += 1;
    moved += 1;
  }
  const fresh = io.body(train);
  const second = generateColumn(fresh, bodies, { defaults });
  for (const n of second.notes) if (!first.notes.includes(n)) lines.push(`table: ${n}`);
  if (second.body !== fresh) {
    io.edit(train, second.body);
    wrote += 1;
  }
  if (second.changed || wrote) lines.push(`table: #${train}'s \`developer effort\` column generated from its cars' issues: ${cellsSaid(second.changed)} rewritten, ${levels(moved)}`);
  else if (!quiet) lines.push(agrees);
  return { lines, wrote, ...after(second.body) };
}

/**
 * #2293: the train's body and each car's, with its Status: the board's, in the same read, else the journal's `statuses`.
 * @param {number} train @param {{ gh?: Runner, tracker?: IssueTracker, on?: boolean, statuses?: ((issues: number[]) => Map<number, { status: string | null }>) | null }} [o]
 */
export function trainAndCars(train, { gh = hostRunner, tracker = portsHere(gh).tracker, on = boardOn(), statuses = null } = {}) {
  if (on) {
    const { issue, nodes } = boards.trainOnBoard(train, { gh });
    const statusOf = (n) => (n.projectItems?.nodes ?? []).find((i) => i?.project?.number === config().boardNumber)?.fieldValueByName?.name ?? null;
    return { body: issue.body ?? '', cars: nodes.map((n) => ({ number: n.number, body: n.body ?? '', status: statusOf(n) })) };
  }
  if (!statuses) throw new Error("no board: the cars' Status is the journal's, and no reader of it was given (liveIoOf gives one)");
  const { issue, cars } = valueOf(tracker.withCars(Number(train), ['body'], ['number', 'body']));
  const journal = statuses(cars.map((c) => c.number));
  return { body: issue.body, cars: cars.map((c) => ({ ...c, status: journal.get(c.number)?.status ?? null })) };
}

/** What `table` reads and writes, through the tracker. @param {{ tracker: IssueTracker } & Omit<Parameters<typeof trainAndCars>[1], 'tracker'>} o */
export const trackerIo = ({ tracker, ...o }) => ({
  body: (n) => issueHere(tracker, n, ['body']).body,
  trainAndCars: (train) => trainAndCars(train, { tracker, ...o }),
  edit: (n, body) => valueOf(tracker.editIssue(Number(n), { body })),
});

/** journal-statuses.mjs is loaded only with no board: the gate's own read of its settings stays this light. */
async function liveIoOf(on = boardOn()) {
  const { tracker } = portsHere();
  if (on) return trackerIo({ tracker, on });
  const { journalStatuses } = await import('../quality/journal-statuses.mjs');
  return trackerIo({ tracker, on, statuses: (issues) => journalStatuses(issues) });
}

/** A body it lacks is an issue that could not be read; an edit is written back into the file. */
function standInIo(file) {
  const load = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const body = (n) => {
    const b = load().bodies?.[String(Number(n))];
    if (b == null) throw new Error(`the stand-in has no #${n}`);
    return b;
  };
  return {
    body,
    trainAndCars: (train) => ({ body: body(train), cars: (load().cars?.[String(Number(train))] ?? []).map((c) => ({ number: c.number, status: c.status ?? null, body: load().bodies?.[String(c.number)] ?? '' })) }),
    edit(n, text) {
      const s = load();
      s.bodies[String(Number(n))] = text;
      fs.writeFileSync(file, JSON.stringify(s));
    },
    config: () => load().config ?? null,
  };
}

const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 160);
const USAGE = 'usage: ' + systemPrefix() + 'train/settings.mjs --car <N> [--train <T> [--lanes-running K] [--table --post [--place-file <file>] [--marks-file <file>]]] | --train <T> --table [--post]   [--stand-in <file.json>] | --reserves [--train <T> [--stand-in <file.json>]]';

/** Fixed where it was set, never replaced by a default. */
const refusedConfig = (error) => `settings: REFUSED ${error.message} The configuration is fixed where it was set; nothing starts on a default in its place (#1441)`;

/** The gate answers now: over REST, with no wait on a rate limit. @param {number} train */
const bodyNow = (train) => issueHere(restTracker((args, input, opts) => hostRunner(args, input, { ...opts, waits: [], timeout: 20_000 })), train, ['body']).body;

/**
 * #2597: who runs the train's lanes, for their share of the reserve; `why` when that is not known, `refused` for a line
 * the allowlist refuses.
 * @param {number | null} train @param {(train: number) => string} read
 */
function laneExecutor(train, read) {
  if (train == null) return { executor: DEFAULT_EXECUTOR, why: 'no train is named, so who runs its lanes is not known' };
  let body;
  try {
    body = read(train);
  } catch (error) {
    return { executor: DEFAULT_EXECUTOR, why: `#${train}'s **${TRAIN_LINES.developerExecutor}:** line could not be read (${firstLine(error)})` };
  }
  const { set, refused } = trainLines(body, train);
  return { executor: set.developerExecutor ?? DEFAULT_EXECUTOR, refused: refused.find((r) => r.key === 'developerExecutor') };
}

/**
 * The gate's figures on one line, then why the lanes' share is Claude's where nobody's executor was read (#2597).
 * @param {string[]} argv @param {{ train: number | null, standIn?: string, env: NodeJS.ProcessEnv }} o
 */
function reservesStep(argv, { train, standIn, env }) {
  const own = argv.filter((arg) => arg.startsWith('--')).every((arg) => /^--(?:reserves|train|stand-in)(?:=|$)/.test(arg));
  // --train said with no issue's number, or a stand-in for no train.
  if (!own || (train == null && argv.length !== 1)) return { code: EXIT.usage, lines: [USAGE] };
  try {
    const settings = settingsOf(env);
    const { reserve, weekly } = reservesOf(settings);
    // Every executor's share is read, so a refused one stops the gate whoever runs this train.
    laneShares(settings);
    const { executor, why, refused } = laneExecutor(train, standIn ? standInIo(standIn).body : bodyNow);
    if (refused) return { code: EXIT.stop, lines: [`settings: REFUSED ${refusalText(refused)}`] };
    const lane = laneReserve(executor, settings);
    return { code: EXIT.go, lines: [`${reserve.value} ${reserve.level} ${weekly.value} ${weekly.level} ${lane.value} ${executor} ${lane.level}`, ...(why ? [`the lanes' share is Claude's (${lane.variable}): ${why}`] : [])] };
  } catch (error) {
    if (error instanceof ConfigError) return { code: EXIT.stop, lines: [refusedConfig(error)] };
    throw error;
  }
}

export async function main(argv, { env = process.env } = {}) {
  let a;
  try {
    ({ values: a } = parseArgs({ args: argv, options: { car: { type: 'string' }, train: { type: 'string' }, 'lanes-running': { type: 'string', default: '0' }, table: { type: 'boolean', default: false }, post: { type: 'boolean', default: false }, 'stand-in': { type: 'string' }, 'place-file': { type: 'string' }, 'marks-file': { type: 'string' }, reserves: { type: 'boolean', default: false } } }));
  } catch (error) {
    return { code: EXIT.usage, lines: [error.message, USAGE] };
  }
  const num = (v) => (/^[1-9]\d*$/.test(String(v ?? '')) ? Number(v) : null);
  const car = num(a.car);
  const train = num(a.train);
  if (a.reserves) return reservesStep(argv, { train, standIn: a['stand-in'], env });
  const lanes = /^\d+$/.test(a['lanes-running']) ? Number(a['lanes-running']) : null;
  // The gate's step writes the column BEFORE it reads the car, so the effort it prints is the moved one.
  const gateTable = Boolean(car && a.table);
  const tableOnly = a.table && !car;
  const bad = lanes == null || (a.car != null && !car) || (a.train != null && !train) || (tableOnly ? !train : !car) || (gateTable && (!train || !a.post)) || (a.post && !a.table);
  if (bad) return { code: EXIT.usage, lines: [USAGE] };
  let io;
  let defaults;
  try {
    io = a['stand-in'] ? standInIo(a['stand-in']) : await liveIoOf();
    // Never this machine's local files.
    const settings = settingsOf(env, a['stand-in'] ? io.config() : undefined);
    defaults = defaultsOf(configuredRoles({ settings }), reviewEffortOf(settings));
  } catch (error) {
    if (error instanceof ConfigError) return { code: EXIT.stop, lines: [refusedConfig(error)] };
    throw error;
  }
  const lines = [];
  if (tableOnly) {
    try {
      const r = table({ train, post: a.post, io, defaults });
      return { code: EXIT.go, lines: [...lines, ...r.lines] };
    } catch (error) {
      return { code: EXIT.unreadable, lines: [...lines, `table: #${train} could not be read or written (${firstLine(error)}); nothing more was written`] };
    }
  }
  let carBody;
  let trainBody = null;
  let cars = [];
  try {
    if (gateTable) {
      const t = table({ train, post: true, io, defaults, quiet: true });
      lines.push(...t.lines);
      ({ trainBody, cars } = t);
    } else if (train) ({ body: trainBody, cars } = io.trainAndCars(train));
    carBody = train ? (cars.find((c) => c.number === car)?.body ?? io.body(car)) : io.body(car);
  } catch (error) {
    return { code: EXIT.unreadable, lines: [...lines, `settings: unreadable: car #${car}${train ? ` or train #${train}` : ''} could not be read${gateTable ? ', or its plan table written' : ''} (${firstLine(error)}); run the gate again`] };
  }
  const r = startCheck({ car, train, carBody, trainBody, defaults, lanesRunning: lanes, siblings: () => cars, env });
  if (a['place-file'] && trainBody != null) writePlace(a['place-file'], car, trainBody);
  writeMarks(a['marks-file'], r);
  return { code: r.code, lines: [...lines, ...r.lines] };
}

/** The gate reads no body for it; a failure is silent: the push then names the car alone. */
function writePlace(file, car, trainBody) {
  try {
    const plan = tableCars(trainBody);
    const at = plan.indexOf(car);
    if (at >= 0) fs.writeFileSync(file, JSON.stringify({ n: at + 1, total: plan.length }));
  } catch {
    // the place is a nicety of the push, never a reason for anything else to fail
  }
}

/** #1739: the car's marks as read here, for its GO row (gate-row.mjs); unwritten, the row says it did not read them. */
function writeMarks(file, { code, marks }) {
  if (!file || code === EXIT.stop) return;
  try {
    fs.writeFileSync(file, JSON.stringify({ bug_fix: marks.bugFix, locked_test: marks.lockedTest }));
  } catch {
    // the row then holds null for both: unread, never a guess
  }
}

// Not a top-level await: an import of a graph that reaches this module would wait on it for ever (exit 13).
if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    ({ code, lines }) => {
      for (const line of lines) (code === EXIT.usage ? console.error : console.log)(line);
      process.exitCode = code;
    },
    (error) => {
      console.log(`settings: unreadable: ${firstLine(error)}`);
      process.exitCode = EXIT.unreadable;
    },
  );
}
