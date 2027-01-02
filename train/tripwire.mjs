// @ts-check
// The release queue's tripwire (#1980): a car whose diff changes CI, a migration or the merge and review policy, or adds
// a skip marker to a test, waits for the owner whatever its reviewers said, read from its diff and the journal.
import crypto from 'node:crypto';
import fs from 'node:fs';

import { compareFile, espreeAt, messageOnly, yamlCommentsOnly } from '../ci/static/comment-only.mjs';
import { portsOf, productRepo } from '../lib/code-host/hosts.mjs';
import { ciRisks, riskText } from '../lib/code-host/port.mjs';
import { isTestPath } from '../lib/paths-of-tests.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { GATE_NAMES, NONE, parseEnvLines, PRODUCT_FILE, SYSTEM_FILE } from '../lib/settings.mjs';
import { systemAt } from '../lib/system-at.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { gcloudToken, manualStepRow } from '../quality/journal.mjs';
import { qualityOff, record } from '../quality/record.mjs';
import { trainInputs } from './lease.mjs';
import { nextAddedId } from './manual-step.mjs';
import { GO_EDIT, GRANT, ownersNow, ownersSaid, PLAN, refusedAuthor } from './plan-digest.mjs';
import { TOKEN } from './queue-done-ids.mjs';
import { readJournal } from './render.mjs';
import { decisionRecord, DEFAULTS, KINDS, pathTrips, SECURITY_KEYS, SKIP, uncovered } from './tripwire-scope.mjs';

export { pathTrips, productPaths } from './tripwire-scope.mjs';

/** @typedef {(cmd: string, args: string[]) => string} Sh */
/** @typedef {import('./render.mjs').Step} Step */
/** @typedef {import('./tripwire-scope.mjs').Trip} Trip */
/** @typedef {import('../lib/code-host/port.mjs').Ci} Ci */
/** @typedef {import('../lib/code-host/port.mjs').Refusal} Refusal */

const STEP = 'Tripwire ';
/** #2167: a step the queue journalled done itself, which a later run judges again rather than reuse. */
const PASSED = /^(?:RT_AUTOPILOT=full: |passed on #\d+'s \*\*Tripwire:\*\* expected line)/;
const SHOWN = 3;
/** #2193: the product file's keys whose change still holds under RT_AUTOPILOT=full, beside a gate dropped from RT_GATES. */
const GUARDED = SECURITY_KEYS.filter((k) => k !== 'RT_GATES');
const EVERY_GATE = Object.freeze([...GATE_NAMES.gates, ...GATE_NAMES.tools, ...GATE_NAMES.system]);

const why = (/** @type {unknown} */ error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 160);

/** Where an expression that starts at `i` ends: a closing bracket of its own depth, or a comma there unless `call` (a call's arguments). @param {string} code @param {number} i @param {boolean} [call] */
function exprEnd(code, i, call = false) {
  let depth = 0;
  for (; i < code.length; i++) {
    if ('([{'.includes(code[i])) depth++;
    else if (')]}'.includes(code[i]) && depth-- === 0) return i;
    else if (code[i] === ',' && !depth && !call) return i;
  }
  return i;
}

const EVERY_SKIP = new RegExp(SKIP.source, 'g');

/** #2167, #2360: each of a line's skip markers with its condition, as written. @param {string} code the line, its strings and comments blanked @param {string} raw @returns {string[]} */
const markersOf = (code, raw) =>
  [...code.matchAll(EVERY_SKIP)].map((m) => {
    const at = m.index + m[0].length;
    const end = m[0].endsWith(':') ? exprEnd(code, at) : m[0].endsWith('(') ? exprEnd(code, at, true) + 1 : at;
    return raw.slice(m.index, end).trim();
  });

/** The markers `gone` does not hold, each one there excusing one marker and spent. @param {string[]} markers @param {string[]} gone */
const unexcused = (markers, gone) =>
  markers.filter((marker) => {
    const same = gone.indexOf(marker);
    if (same >= 0) gone.splice(same, 1);
    return same < 0;
  });

/** A file's lines at `rev`, as written and with its strings and comments blanked. @param {Sh} sh @param {string} rev @param {string | null} file */
function linesAt(sh, rev, file) {
  const raw = file ? (shownAt(sh, rev, file) ?? '') : '';
  return { raw: raw.split('\n'), code: raw.replace(TOKEN, (t) => t.replace(/[^\n]/g, ' ')).split('\n') };
}

/** @param {string | undefined} start @param {string | undefined} count */
const span = (start, count) => Array.from({ length: Number(count ?? 1) }, (_, i) => Number(start) + i);

/** @typedef {{ removed: number[], added: number[] }} Hunk */

/** Each test file's hunks, with the path its base had. @param {string} diff @returns {Map<string, { from: string | null, hunks: Hunk[] }>} */
function hunksOf(diff) {
  const byFile = new Map();
  let [from, file] = [/** @type {string | null} */ (null), /** @type {string | null} */ (null)];
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- ')) from = line === '--- /dev/null' ? null : line.slice(4).replace(/\t$/, '');
    if (line.startsWith('+++ ')) file = line === '+++ /dev/null' ? null : line.slice(4).replace(/\t$/, '');
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!file || !hunk) continue;
    const entry = byFile.get(file) ?? { from, hunks: [] };
    entry.hunks.push({ removed: span(hunk[1], hunk[2]), added: span(hunk[3], hunk[4]) });
    byFile.set(file, entry);
  }
  return byFile;
}

/**
 * Each skip marker the diff adds to a test, read at `head` with its strings and comments blanked: a fixture's says nothing.
 * A line each of whose markers and conditions its hunk removes as written changed its title or body alone (#2167, #2360).
 * @param {{ base: string, head: string, files: string[], sh: Sh }} o @returns {Trip[]}
 */
export function addedSkips({ base, head, files, sh }) {
  const tests = files.filter(isTestPath);
  if (!tests.length) return [];
  const diff = sh('git', ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-prefix', base, head, '--', ...tests]);
  return [...hunksOf(diff)].flatMap(([f, { from, hunks }]) => {
    const [now, then] = [linesAt(sh, head, f), linesAt(sh, base, from)];
    return hunks.flatMap(({ removed, added }) => {
      const gone = removed.flatMap((n) => markersOf(then.code[n - 1] ?? '', then.raw[n - 1] ?? ''));
      return added
        .filter((n) => unexcused(markersOf(now.code[n - 1] ?? '', now.raw[n - 1] ?? ''), gone).length > 0)
        .map((n) => /** @type {Trip} */ ({ kind: 'skip', path: f, line: n }));
    });
  });
}

/** @typedef {(sh: Sh) => any} Parser espree, or null where none is installed: then no change reads as cosmetic */

/** @type {Parser} */
const repoEspree = (sh) => espreeAt(sh('git', ['rev-parse', '--show-toplevel']).trim());

/**
 * #2167: a policy file or a workflow changed in its comments alone, or a policy file in its Errors' wording too.
 * @param {{ sh: Sh, file: string, base: string, head: string, parser: Parser }} o
 */
function cosmetic({ sh, file, base, head, parser }) {
  const [before, after] = [shownAt(sh, base, file), shownAt(sh, head, file)];
  if (before == null || after == null || before === after) return false;
  if (/\.ya?ml$/.test(file)) return yamlCommentsOnly(before, after);
  if (!/\.(?:js|mjs|cjs)$/.test(file)) return false;
  const espree = parser(sh);
  return Boolean(espree) && (compareFile(file, before, after, espree) === null || messageOnly(file, before, after, espree) === null);
}

/** @param {{ files: string[], kindOf: (file: string) => Trip['kind'] | null, base: string, head: string, sh: Sh, parser?: Parser }} o @returns {Trip[]} */
const tripsOf = ({ files, kindOf, base, head, sh, parser = repoEspree }) => [
  ...files.flatMap((file) => {
    const kind = kindOf(file);
    return kind && !((kind === 'policy' || kind === 'workflow') && cosmetic({ sh, file, base, head, parser })) ? [{ kind, path: file }] : [];
  }),
  ...addedSkips({ base, head, files, sh }),
];

/** Each kind with its first paths, in one line. @param {Trip[]} trips */
function reasonsOf(trips) {
  /** @type {Map<string, string[]>} */
  const by = new Map();
  for (const t of trips) by.set(KINDS[t.kind], [...(by.get(KINDS[t.kind]) ?? []), t.line ? `${t.path}:${t.line}` : t.path]);
  return [...by].map(([kind, list]) => `${kind} (${list.slice(0, SHOWN).join(', ')}${list.length > SHOWN ? ` and ${list.length - SHOWN} more` : ''})`).join('; ');
}

/** The trip's key: the car and each tripped file as `head` holds it, so a clearing covers that content alone. @param {number} car @param {Trip[]} trips @param {string} head @param {Sh} sh */
function keyOf(car, trips, head, sh) {
  const paths = [...new Set(trips.map((t) => t.path))].sort();
  const listed = sh('git', ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', head, '--', ...paths]).split('\0').filter(Boolean);
  const blobs = new Map(listed.map((e) => [e.slice(e.indexOf('\t') + 1), e.split(/\s/)[2]]));
  return crypto.createHash('sha256').update(JSON.stringify([car, paths.map((p) => [p, blobs.get(p) ?? 'gone'])])).digest('hex').slice(0, 12);
}

/**
 * The owner's word before the go: the go in force, given by an owner, approved a plan holding the car's
 * `**Tripwire:** expected` line (`effective:<car>:tripwire`) and predicting each of `trips` (#2167); else why not.
 * @param {number} car @param {Map<string, string>} inputs @param {string[] | null} owners @param {Trip[]} [trips] @returns {{ ok: boolean, said: string }}
 */
export function expectedOf(car, inputs, owners, trips = []) {
  const edit = inputs.get(GO_EDIT);
  const grant = /^digest \S+ at (\S+) by (\S+)$/.exec(String(edit ? inputs.get(`${GRANT}${edit}`) : ''));
  if (!edit || !grant) return { ok: false, said: `no go is recorded as a grant (${edit ?? 'none'}) to carry a **Tripwire:** expected line` };
  const refused = refusedAuthor(grant[2], owners);
  if (refused) return { ok: false, said: `the go of ${grant[1]} was ${refused}` };
  let plan = null;
  try {
    plan = JSON.parse(String(inputs.get(`${PLAN}${edit}`)));
  } catch {
    // An unreadable plan carries no line.
  }
  if (plan?.[`effective:${car}:tripwire`] !== 'expected') return { ok: false, said: `the go of ${grant[1]} carries no **Tripwire:** expected line on #${car}; one written since counts from a fresh go` };
  const scope = plan[`effective:${car}:tripwire_scope`];
  const left = uncovered(trips, { scope });
  // #2360: a go before the scopes and one that left an empty scope out read alike, so neither approves a trip.
  const approved = scope == null ? 'no trip, its plan recording no scope' : `the trips its plan predicted (${String(scope).slice(0, 160)})`;
  if (left.length) return { ok: false, said: `the go of ${grant[1]} approved #${car}'s **Tripwire:** expected line for ${approved}, not ${reasonsOf(left)}: a trip its plan did not predict is the owner's, or a fresh go's that predicts it (#2167)` };
  return { ok: true, said: `#${car}'s **Tripwire:** expected line, in the go of ${grant[1]} by ${grant[2]}` };
}

/** @param {Sh} sh @param {string} rev @param {string} file @returns {string | null} */
function shownAt(sh, rev, file) {
  try {
    return sh('git', ['show', `${rev}:${file}`]);
  } catch {
    return null;
  }
}

/** A settings file's values, the last of a name winning; null where it cannot be read. @param {string | null} text */
function valuesOf(text) {
  try {
    return new Map(parseEnvLines(text ?? '', PRODUCT_FILE).map((l) => [l.name, l.value]));
  } catch {
    return null;
  }
}

/** @param {string | undefined} value */
const gatesOf = (value) => (!value ? EVERY_GATE : value === NONE ? [] : value.split(' '));

/** RT_GATES's change in words: a gate dropped, or a list set where unset ran every gate and the product's own tools. @param {Map<string, string>} was @param {Map<string, string>} now @param {string} file */
function gatesRisk(was, now, file) {
  if (!was.get('RT_GATES') && now.get('RT_GATES')) return [`${file} sets RT_GATES where unset ran every gate and tool, the product's own among them`];
  const dropped = gatesOf(was.get('RT_GATES')).filter((g) => !gatesOf(now.get('RT_GATES')).includes(g));
  return dropped.length ? [`${file} drops ${dropped.join(', ')} from RT_GATES`] : [];
}

/** #2193: a settings file's security changes, in words. @param {string | null} before @param {string | null} after @param {string} [file] @returns {string[]} */
export function settingsRisks(before, after, file = PRODUCT_FILE) {
  const [was, now] = [valuesOf(before), valuesOf(after)];
  if (!was || !now) return [`${file} cannot be read on both sides`];
  return [...gatesRisk(was, now, file), ...GUARDED.filter((k) => (was.get(k) ?? '') !== (now.get(k) ?? '')).map((k) => `${file} changes ${k}`)];
}

/** #2373: a file at `rev`, null where its tree holds none; throws where the tree or the file cannot be read. @param {Sh} sh @param {string} rev @param {string} file */
export function presentAt(sh, rev, file) {
  const listed = sh('git', ['--literal-pathspecs', 'ls-tree', '--full-tree', '--name-only', rev, '--', file]);
  return listed.trim() ? sh('git', ['show', `${rev}:${file}`]) : null;
}

/** The system as `rev` holds it, by its pin, its copy or its own tree. @param {Sh} sh @param {string} rev */
const systemOf = (sh, rev) => systemAt((r, file) => presentAt(sh, r, file), rev);

/** #2373: a settings file's RT_AUTOPILOT, undefined where the file is absent or its line is missing or empty, as the settings read it; throws where it cannot be parsed. @param {string | null} text */
const modeIn = (text) => (text == null ? undefined : new Map(parseEnvLines(text, PRODUCT_FILE).map((l) => [l.name, l.value])).get('RT_AUTOPILOT') || undefined);

/**
 * #2193: RT_AUTOPILOT as the car's base holds it, its product file's over the system's defaults (its pinned release's, else
 * its tree's, else this copy's), so no car changes its own mode; soft where it is unset or not a mode. #2373: a base, a file or this
 * copy's defaults that cannot be read, or a settings file that cannot be parsed, is soft too, never this copy's full.
 * @param {{ base: string, sh: Sh, prefix?: string, systemFile?: string }} o @returns {'soft' | 'full'}
 */
export function autopilotAt({ base, sh, prefix = systemPrefix(), systemFile = SYSTEM_FILE }) {
  try {
    const defaults = () => {
      const system = systemOf(sh, base);
      return system?.pin ? system.text(DEFAULTS) : (presentAt(sh, base, `${prefix}${DEFAULTS}`) ?? fs.readFileSync(systemFile, 'utf8'));
    };
    const value = modeIn(presentAt(sh, base, PRODUCT_FILE)) ?? modeIn(defaults());
    return value === 'full' ? 'full' : 'soft';
  } catch {
    return 'soft';
  }
}

/** #2602: the owner's check decisions, as the car's base names their file, so no car moves them out of the way first. @param {Sh} sh @param {string} base */
const decisionsAt = (sh, base) => decisionRecord(valuesOf(shownAt(sh, base, PRODUCT_FILE))?.get('RT_CHECK_DECISIONS') ?? null);

/** #2761: what a changed pin, or the move to or from one, changes in the system's defaults: git holds no file of a pinned release. @param {Sh} sh @param {string} base @param {string} head */
function pinRisks(sh, base, head) {
  const read = (/** @type {string} */ rev) => {
    const text = systemOf(sh, rev)?.text(DEFAULTS);
    if (text == null) throw new Error(`${rev.slice(0, 12)} names no release that has one`);
    return text;
  };
  try {
    return settingsRisks(read(base), read(head), `the release's ${DEFAULTS}`);
  } catch (error) {
    return [`${PIN_FILE} changes the release, and its ${DEFAULTS} cannot be read on both sides (${/** @type {Error} */ (error).message})`];
  }
}

/**
 * What the CI's own policy says the changed workflow files risk, in words; one it cannot judge is a risk itself, never none (#2911).
 * @param {{ trips: Trip[], files: string[], read: (side: 'base' | 'head', file: string) => string | null, ci: Ci }} o
 */
function workflowRisks({ trips, files, read, ci }) {
  const flows = files.filter((f) => trips.some((t) => t.kind === 'workflow' && t.path === f));
  const policy = ci.policy();
  if (!policy.ok) return flows.map((f) => `${f} cannot be judged (${why(/** @type {Refusal} */ (policy).reason)})`);
  const unjudged = flows.filter((f) => !policy.value.owns(f)).map((f) => `${f} is a workflow file ${policy.value.host}'s policy does not judge`);
  return [...unjudged, ...ciRisks({ policy: policy.value, files, read }).map(riskText)];
}

/** #2193: what still holds a trip under RT_AUTOPILOT=full, in words. @param {{ trips: Trip[], base: string, head: string, sh: Sh, ci: Ci, prefix?: string }} o */
function securityOf({ trips, base, head, sh, ci, prefix = systemPrefix() }) {
  const files = [...new Set(trips.map((t) => t.path))];
  const read = (/** @type {'base' | 'head'} */ side, /** @type {string} */ file) => shownAt(sh, side === 'base' ? base : head, file);
  const pinned = files.includes(PIN_FILE);
  const settings = [PRODUCT_FILE, ...(pinned ? [] : [`${prefix}${DEFAULTS}`])].filter((f) => files.includes(f)).flatMap((f) => settingsRisks(read('base', f), read('head', f), f));
  const decisions = files.filter((f) => f === decisionsAt(sh, base)).map((f) => `${f} holds the owner's check decisions (RT_CHECK_DECISIONS)`);
  return [...settings, ...(pinned ? pinRisks(sh, base, head) : []), ...decisions, ...workflowRisks({ trips, files, read, ci })];
}

/**
 * #2193: the trip's reasons and whether it is routine: under RT_AUTOPILOT=full with no security change.
 * @param {{ trips: Trip[], base: string, head: string, sh: Sh, autopilot?: 'soft' | 'full' | null, ci: Ci, prefix?: string }} o
 */
function modeOf({ trips, base, head, sh, autopilot, ci, prefix }) {
  const full = (autopilot ?? autopilotAt({ base, sh, prefix })) === 'full';
  const security = full ? securityOf({ trips, base, head, sh, ci, prefix }) : [];
  return { routine: full && !security.length, reasons: `${reasonsOf(trips)}${security.length ? `; under RT_AUTOPILOT=full, a security change: ${security.join('; ')}` : ''}` };
}

/** @param {string[] | null} owners */
const whoOf = (owners) => (owners ? `RT_OWNERS: ${ownersSaid(owners)}` : 'RT_OWNERS is unset: whoever clears its step stands for the owner');

/** #2193: a full mode's pass, its journal line naming the trip, the car and its touches. @param {number} car @param {string} reasons @param {Map<string, string>} inputs */
const fullPass = (car, reasons, inputs) => ({ ok: true, said: 'RT_AUTOPILOT=full (no security change)', why: `RT_AUTOPILOT=full: ${reasons}; #${car}, its touches ${String(inputs.get(`plan:${car}:touches`) ?? 'unread').slice(0, 160)}` });

/** A train's journal steps from the write copy; the queue's Authority hold reads them too (#1981). @param {number} train @returns {Promise<Step[]>} */
export const journalSteps = async (train) => (await readJournal([train], { token: gcloudToken(), from: 'write' })).steps.get(train) ?? [];

/** @param {Record<string, any>[]} rows */
export const writeSteps = (rows) => record({ manual_steps: rows }, { token: gcloudToken() });

/** @typedef {(route: string, owner?: boolean) => never} Hold `owner` false: a retry, not a wait for the owner, which keeps its lane */

/** A journal read; a failed one holds the car. @template T @param {() => Promise<T>} read @param {string} what @param {Hold} hold @returns {Promise<T>} */
async function readOr(read, what, hold) {
  try {
    return await read();
  } catch (error) {
    return hold(`${what} could not be read (${why(error)}): nothing was released; run the queue again.`, false);
  }
}

/** The trip's step, read again: done passes, dropped or open holds. @param {Step} mine @param {{ reasons: string, hold: Hold, clear: (id: string) => string, log: (line: string) => void }} o */
function onStep(mine, { reasons, hold, clear, log }) {
  const said = mine.why ? ` (${mine.why})` : '';
  if (mine.status === 'done') return log(`== tripwire: ${reasons}; cleared by its step ${mine.stepId}${said}`);
  if (mine.status === 'dropped') return hold(`The owner dropped its step ${mine.stepId}${said}: it stays held, and a change to what tripped it is a new step.`);
  return hold(`Its step ${mine.stepId} is open: ${clear(mine.stepId)}.`);
}

/**
 * #2167: a pass the queue journalled for this key, judged again: null where the trip passes now too, said; else the
 * verdict of now, naming the earlier pass.
 * @template {{ ok: boolean, said: string, why?: string }} V
 * @param {Step | undefined} passed @param {V} judged @param {{ reasons: string, log: (line: string) => void }} o @returns {V | null}
 */
function judgedAgain(passed, judged, { reasons, log }) {
  if (!passed) return judged;
  if (!judged.ok) return { ...judged, said: `its step ${passed.stepId} passed it on ${String(passed.why).slice(0, 160)}, which does not hold now: ${judged.said}` };
  log(`== tripwire: ${reasons}; passed on ${judged.said}, as its step ${passed.stepId} recorded`);
  return null;
}

/** @param {Record<string, any>} row @param {(rows: Record<string, any>[]) => Promise<{ ok: boolean, error?: string }>} write @param {Hold} hold */
async function writeStep(row, write, hold) {
  let wrote;
  try {
    wrote = await write([row]);
  } catch (error) {
    wrote = { ok: false, error: why(error) };
  }
  if (!wrote.ok) hold(`Its step ${row.step_id} could not be written (${wrote.error}): nothing was released; run the queue again.`, false);
}

/**
 * The trip's new step: done on the owner's line in the go, else open.
 * @param {{ train: number, car: number, pr: number, key: string, trips: Trip[], all: Step[], expected: { ok: boolean, said: string, why?: string }, owners: string[] | null, now: string }} o
 */
function newStep({ train, car, pr, key, trips, all, expected, owners, now }) {
  const { id, ordinal } = nextAddedId(all, train);
  const kinds = [...new Set(trips.map((t) => KINDS[t.kind]))].join(', ');
  const why = expected.why ?? (expected.ok ? `passed on ${expected.said}` : null);
  const what = expected.why ? `changes ${kinds}, passed on ${expected.said}` : `waits for the owner's decision on ${kinds}`;
  return manualStepRow({ train, step: id, status: expected.ok ? 'done' : 'open', issue: train, ordinal, title: `${STEP}${key}: PR #${pr} of #${car} ${what}`, why, owner: owners?.length ? owners.join(',') : 'owner', ts: now, kind: 'decision', source: 'tripwire', recordedAt: now });
}

/** Each path's kind, by the folders the CI says its workflows are in; a list that cannot be read holds the car (#2911). @param {Ci} ci */
function kindsOver(ci) {
  const folders = ci.workflowFolders();
  if (folders.ok) return pathTrips({ folders: folders.value });
  throw Object.assign(new Error(`the tripwire cannot tell which files are the CI's workflows (${why(/** @type {Refusal} */ (folders).reason)}): nothing was released; run the queue again`), { step: 'start', tripwire: false });
}

/**
 * The queue's last start hold into a train branch (#1980): a car its diff trips passes on a step the owner cleared or on
 * the owner's line in the go, else its step opens and the car is held; a car that trips nothing reads and writes nothing.
 * Under RT_AUTOPILOT=full (#2193) a trip with no security change is journalled done and passes.
 * @param {{ car: number, train: number, pr: number, base: string, head: string, files: string[], sh: Sh, log: (line: string) => void, dryRun?: boolean,
 *   env?: NodeJS.ProcessEnv, owners?: string[] | null, kindOf?: (file: string) => Trip['kind'] | null, steps?: (train: number) => Promise<Step[]>,
 *   inputs?: (train: number) => Promise<Map<string, string>>, write?: (rows: Record<string, any>[]) => Promise<{ ok: boolean, error?: string }>, now?: string,
 *   autopilot?: 'soft' | 'full' | null, ci?: Ci, parser?: Parser, prefix?: string }} o
 */
export async function checkTripwire({ car, train, pr, base, head, files, sh, log, dryRun = false, env = process.env, owners = ownersNow(), ci = portsOf(productRepo(), { sh }).ci, kindOf = kindsOver(ci), steps = journalSteps, inputs = trainInputs, write = writeSteps, now = new Date().toISOString(), autopilot, parser, prefix }) {
  const decisions = decisionsAt(sh, base);
  const trips = tripsOf({ files, kindOf: (f) => (f === decisions ? 'policy' : kindOf(f)), base, head, sh, parser });
  if (!trips.length) return log('== tripwire: nothing in the diff trips it');
  const { routine, reasons } = modeOf({ trips, base, head, sh, autopilot, ci, prefix });
  /** @type {Hold} */
  const hold = (route, owner = true) => {
    throw Object.assign(new Error(`the tripwire holds PR #${pr} of #${car} for the owner (${whoOf(owners)}): it changes ${reasons}. ${route}`), { step: 'start', tripwire: owner });
  };
  if (qualityOff(env)) return routine ? log(`== tripwire: ${reasons}; passed on RT_AUTOPILOT=full (no security change), and no step records it: the journal is off here (RT_QUALITY_OFF=1)`) : hold("The journal is off here (RT_QUALITY_OFF=1), so no step records the owner's clearing: the owner merges it by hand.");
  const key = keyOf(car, trips, head, sh);
  const all = await readOr(() => steps(train), `Train #${train}'s steps`, hold);
  const clear = (/** @type {string} */ id) =>
    `the owner clears it with \`node ${systemPrefix()}train/manual-step.mjs --train ${train} --done ${id}\`, or a session on the owner's word in its own chat with \`… --done ${id} --key ${key} --by <owner> --said "<their words>"\` (#2302), never a conductor or a lane on its own judgement, and the queue runs again`;
  const mine = all.filter((s) => String(s.title).startsWith(`${STEP}${key}:`));
  // #2167: the owner's own word on the step stands; a pass the queue journalled is judged again, in the mode and go of now.
  const owned = mine.find((s) => !(s.status === 'done' && PASSED.test(String(s.why ?? ''))));
  if (owned) return onStep(owned, { reasons, hold, clear, log });
  const go = await readOr(() => inputs(train), `Train #${train}'s go`, hold);
  const expected = judgedAgain(mine[0], routine ? fullPass(car, reasons, go) : expectedOf(car, go, owners, trips), { reasons, log });
  if (!expected) return;
  const row = newStep({ train, car, pr, key, trips, all, expected, owners, now });
  if (!dryRun) await writeStep(row, write, hold);
  const step = dryRun ? 'a dry run writes no step' : `step ${row.step_id}`;
  if (expected.ok) return log(`== tripwire: ${reasons}; passed on ${expected.said}, journalled as ${step}`);
  return hold(dryRun ? `A run opens its step for the owner (${step}); ${expected.said}.` : `Its step ${row.step_id} is open: ${clear(row.step_id)}; ${expected.said}.`);
}
