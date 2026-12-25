// What a branch loosens over its merge base, and whether the commit that did it carries the CEO's approval (#1704, #1803): a
// baseline's count, a rule or a mode no longer held, a mutation baseline's sample (#2656), and a class's policy, limit or
// `required` in the record (#2603).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CLASS_RECORD, recordIn } from './classes.mjs';
import { count, dict, isObject, toolsIn } from './context.mjs';
import { isExcess } from './excess.mjs';
import { ASKED, entrySaid, limitFor, modeUnder, namedBy, ratchets } from './policy.mjs';
import { servedAt } from './registry.mjs';
import { config } from '../../lib/config.mjs';
import { readJson } from '../../lib/files.mjs';
import { servesMutation } from '../../lib/seams/mutation.mjs';
import { NONE, OLD_PLACES } from '../../lib/product.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';
import { PRODUCT_FILE, parseEnvLines } from '../../lib/settings.mjs';
import { copyPrefix, inCopy, productRoot, systemRoot } from '../../lib/system-root.mjs';

/**
 * `after` is null when the rule is no longer held at all (`unheld` says how). A class's raise is of the tool CLASS_RECORD, its
 * two entries in words, as a sample's are; `figures` are what it widens where a run's result settles whether it does.
 * @typedef {{ tool: string, metric: string, settledBy: 'rules' | 'metrics' }} Guess  no raise where the tool's result gives the figure there
 * @typedef {{ file: string, tool: string, rule: string, before: number | string, after: number | string | null, unheld?: string, figures?: Guess[], approved: boolean, approval: string | null, why?: 'uncommitted' | 'no trailer' }} Raise
 * @typedef {import('./policy.mjs').Served} Served
 * @typedef {import('./policy.mjs').ClassRecord} ClassRecord
 * @typedef {{ file: string | null, classes: ClassRecord }} Named  the record as a revision's product file names it
 * @typedef {{ mode: any, rules: Record<string, number>, reportOnly: Record<string, string>, sample: string | null }} Counts  `sample`: its reading's scope mode
 * @typedef {{ served: readonly Served[], record: ClassRecord, samples?: { from: string | null, to: string | null } }} By  what judges a baseline beside its mode
 * @typedef {{ tool: string, served: readonly Served[], counts: Counts }} Tool
 * @typedef {(args: string[]) => string} Git
 */

/** The commit trailer that carries a raise's approval. */
export const RAISE_TRAILER = 'Ratchet-Raise-Approved';

/**
 * Whether `url` links to a comment on an issue, PR or Discussion of the repository at `repoUrl`.
 * @param {unknown} url
 * @param {string} [repoUrl]
 */
export function isApproval(url, repoUrl = config().repoUrl) {
  const repo = String(repoUrl).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${repo}/(?:issues|pull|discussions)/\\d+#(?:issuecomment-|discussioncomment-|pullrequestreview-|discussion_r)\\d+$`, 'i').test(String(url ?? ''));
}

/** @param {string} text @returns {Counts | null} */
function countsIn(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(data)) return null;
  return { mode: data.mode, rules: dict(Object.entries(isObject(data.rules) ? data.rules : {}).filter(([, n]) => count(n))), reportOnly: isObject(data.reportOnly) ? data.reportOnly : {}, sample: typeof data.reading?.scope?.mode === 'string' ? data.reading.scope.mode : null };
}

/** The raise of a tool's mode out of enforce: every rule unheld at once, a tool with no named rule's included. */
const MODE_RULE = '(mode)';
/** Any rule its baseline does not name, allowed 0 while it is held. */
const OTHER_RULE = '(any other rule)';
/** The sample a mutation baseline was read over: a run of another kind is not compared with it, so nothing holds that run. */
const SAMPLE_RULE = '(the sample)';
/** How a raise reads whose baseline file the merge base had and no folder has now. */
const DELETED = 'deleted';

/** What the ratchet allows of a rule: its count, Infinity when it holds none of it, `none` for no file. @param {Counts | null} counts @param {string} rule @param {By} by @param {number} [none] */
function allowance(counts, rule, by, none = Infinity) {
  if (!counts) return none;
  const terms = { mode: counts.mode, ...by };
  if (rule === MODE_RULE) return modeUnder(terms) === 'enforce' ? 0 : Infinity;
  if (rule === SAMPLE_RULE) return modeUnder(terms) === 'enforce' ? sampleStep(counts.sample, by.samples) : Infinity;
  if (!ratchets(rule, terms) || Object.hasOwn(counts.reportOnly, rule)) return Infinity;
  return counts.rules[rule] ?? (isExcess(rule) ? Infinity : 0);
}

/** A sample as a step the approvals are walked by: none, which holds every run, or the merge base's is 0, the branch's 1. @param {string | null} sample @param {By['samples']} samples */
const sampleStep = (sample, samples) => (sample === null || sample === samples?.from ? 0 : sample === samples?.to ? 1 : Infinity);

/** Whether a baseline is a mutation tool's: its classes say so, or its sample is one only a mutation run takes. @param {(Counts | null)[]} sides @param {By} by */
const isMutation = (sides, { served }) => servesMutation(served) || sides.some((c) => c?.sample === 'affected');

/** @param {string} rule @param {Counts | null} base @param {Counts} now */
function unheldBy(rule, base, now) {
  if (Object.hasOwn(now.reportOnly, rule)) return 'moved under reportOnly';
  return now.mode === base?.mode ? 'removed' : `the mode, ${base?.mode} → ${now.mode}`;
}

/**
 * The link approving allowance `after` over `before`, or null: walked oldest first, a commit counts only from an
 * allowance already approved, so it never covers an earlier unapproved raise.
 * @param {{ link: string, at: number, parent: number }[]} walk  each approving commit's allowance and its parent's
 * @param {number} before
 * @param {number} after
 */
function approvalOf(walk, before, after) {
  let held = before;
  let link = null;
  let free = null;
  for (const a of walk) {
    if (a.parent === Infinity ? free === null : a.parent > held) continue;
    if (a.at === Infinity) free ??= a.link;
    else if (a.at > held) [held, link] = [a.at, a.link];
  }
  return after === Infinity ? free : after <= held ? link : null;
}

/** A fact as the settings loader reads it from a product file's text: its last line, an empty one unsetting it; null where none does. @param {string | null} text @param {string} name */
function factIn(text, name) {
  try {
    return parseEnvLines(text ?? '', PRODUCT_FILE).findLast((l) => l.name === name)?.value || null;
  } catch {
    return null;
  }
}

/** The product's baseline folder as the merge base's product file named it: null for the old place, '' for `none`. @param {string | null} text */
function productDirIn(text) {
  const value = factIn(text, 'RT_STATIC_BASELINES');
  if (value === NONE) return '';
  return value ? path.posix.normalize(value).replace(/\/+$/, '') : null;
}

/** The record as the product file `show` gives names it; one that is not there or does not read records nothing. @param {(file: string) => string | null} show @returns {Named} */
function recordAt(show) {
  const file = factIn(show(PRODUCT_FILE), CLASS_RECORD);
  if (!file || file === NONE) return { file: null, classes: {} };
  try {
    return { file, classes: recordIn(show(file) ?? '', file).classes };
  } catch {
    return { file, classes: {} };
  }
}

/** @param {Git} git @returns {(rev: string, file: string) => string | null} */
const showIn = (git) => (rev, file) => {
  try {
    return git(['show', `${rev}:${file}`]);
  } catch {
    return null;
  }
};

/** @param {string} root @returns {(file: string) => string | null} the working tree's text of a file */
const readIn = (root) => (file) => {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8');
  } catch {
    return null;
  }
};

/**
 * The branch's commits over `paths` whose trailer approves, oldest first. @param {{ git: Git, mergeBase: string, repoUrl?: string }} o @param {string[]} paths
 * @returns {{ link: string, sha: string }[]}
 */
const approvedOver = ({ git, mergeBase, repoUrl }, paths) =>
  git(['log', '--full-history', '--topo-order', '--reverse', `--format=%x1e%H%n%(trailers:key=${RAISE_TRAILER},valueonly)`, `${mergeBase}..HEAD`, '--', ...paths])
    .split('\x1e')
    .map((record) => record.split('\n').map((line) => line.trim()).filter(Boolean))
    .flatMap(([sha, ...values]) => {
      const link = sha ? values.find((v) => isApproval(v, repoUrl)) : undefined;
      return link ? [{ link, sha }] : [];
    });

/** Whether a move is approved, and why not. @param {{ before: number, after: number, committed: number, walk: Parameters<typeof approvalOf>[0] }} move @returns {Pick<Raise, 'approved' | 'approval' | 'why'>} */
function judged({ before, after, committed, walk }) {
  const uncommitted = committed < after;
  const link = uncommitted ? null : approvalOf(walk, before, after);
  return { approved: Boolean(link), approval: link, ...(link ? {} : { why: uncommitted ? 'uncommitted' : 'no trailer' }) };
}

/** The rules a baseline's change may loosen. @param {Counts | null} base @param {Counts | null} now null: the file is gone @param {By} by @returns {string[]} */
function rulesOf(base, now, by) {
  const named = Object.keys(base?.rules ?? {});
  if (now && modeUnder({ mode: now.mode, ...by }) === 'enforce') return [...new Set([...named, ...Object.keys(now.rules), ...Object.keys(now.reportOnly), ...by.served.map((c) => c.metric).filter((m) => m !== '*'), OTHER_RULE, ...(isMutation([base, now], by) ? [SAMPLE_RULE] : [])])];
  const held = now ? [] : named.filter((rule) => allowance(base, rule, by) < Infinity);
  return held.length ? held : [MODE_RULE];
}

/**
 * One baseline file's raises under the branch's own record, so that only what the file moved is judged here. @param {{ git: Git, mergeBase: string, repoUrl?: string }} o
 * @param {{ file: string, was: string | undefined, tool: string, now: Counts | null, by: By }} at `was`: where the merge base had it @returns {Raise[]}
 */
function baselineRaises(o, { file, was, tool, now, by: under }) {
  const show = showIn(o.git);
  const base = was ? countsIn(show(o.mergeBase, was) ?? '') : null;
  const by = { ...under, samples: { from: base?.sample ?? null, to: now?.sample ?? null } };
  const paths = [...new Set([file, was ?? file])];
  const countsAt = (/** @type {string} */ rev) => countsIn(paths.map((f) => show(rev, f)).find((t) => t !== null) ?? '');
  const committed = countsAt('HEAD');
  const approvals = approvedOver(o, paths).map(({ link, sha }) => ({ link, at: countsAt(sha), parent: countsAt(`${sha}^`) }));
  return rulesOf(base, now, by).flatMap((rule) => {
    const before = allowance(base, rule, by);
    const after = allowance(now, rule, by);
    if (after <= before) return [];
    const walk = approvals.map((a) => ({ link: a.link, at: allowance(a.at, rule, by), parent: allowance(a.parent, rule, by) }));
    const unheld = !now ? DELETED : after === Infinity ? unheldBy(rule, base, now) : null;
    const ends = rule === SAMPLE_RULE ? { before: base?.sample ?? 'any', after: String(now?.sample) } : { before, after: unheld ? null : after };
    return [{ file, tool, rule, ...ends, ...(unheld ? { unheld } : {}), ...judged({ before, after, committed: allowance(committed, rule, by, now ? -1 : Infinity), walk }) }];
  });
}

/** What a policy does, less of it the higher: a ratchet and a gate both hold, and are told apart by the values they permit. @type {Readonly<Record<string, number>>} */
const DOES = Object.freeze({ ratchet: 0, gate: 0, recommend: 1, report: 2, off: 3 });
const INAPPLICABLE = 4;
const label = (/** @type {string} */ tool, /** @type {string} */ metric) => `${tool} · ${metric}`;

/** Each part of a class's bar by name, the higher the looser; null for a figure a ratchet is asked to hold and its baseline does not name: a rule, held at 0, or a metric, which nothing holds. @typedef {Map<string, number | null>} Bar */

/** What a class permits of one figure a tool gives for it, by name: Infinity where it holds none, a floor negated. @param {Tool} t @param {Served} c @param {ClassRecord} record @returns {[string, number | null][]} */
function permitted({ tool, served, counts }, c, record) {
  const own = record[c.class] ?? {};
  const [figure, other] = [label(tool, c.metric), label(tool, OTHER_RULE)];
  const limit = own.policy === 'gate' ? limitFor(own.limit, c.metric) : null;
  if (limit !== null) return [[figure, c.direction === 'higher' ? -limit : limit], ...(c.metric === '*' ? /** @type {[string, number][]} */ ([[other, limit]]) : [])];
  const ratchet = (own.policy ?? ASKED[counts.mode]) === 'ratchet' && c.direction !== 'higher';
  if (c.metric !== '*') return [[figure, ratchet && !(c.metric in counts.reportOnly) ? (counts.rules[c.metric] ?? null) : Infinity]];
  const names = (/** @type {Record<string, unknown>} */ map) => Object.keys(map).filter((rule) => !isExcess(rule) && namedBy(served, rule).includes(c));
  const total = names(counts.reportOnly).length ? Infinity : names(counts.rules).reduce((n, rule) => n + counts.rules[rule], 0);
  return ratchet ? [[figure, total], [other, 0]] : [[figure, Infinity], [other, Infinity]];
}

/** What the ratchet allows of the rules no class of the tool names and of its excesses, which a class's policy moves too. @param {Tool} t @param {ClassRecord} record @returns {[string, number][]} */
const unnamed = ({ tool, served, counts }, record) =>
  [...Object.keys(counts.rules), OTHER_RULE].filter((rule) => isExcess(rule) || !namedBy(served, rule).length).map((rule) => [label(tool, rule), allowance(counts, rule, { served, record })]);

/** A class no tool with a baseline serves, judged by its record alone: each figure its limits name, and `*`. @param {string} id @param {string[]} metrics @returns {Tool} */
const noTool = (id, metrics) => ({ tool: '', counts: { mode: 'report', rules: {}, reportOnly: {}, sample: null }, served: ['*', ...metrics].map((metric) => ({ class: id, metric, unit: '', direction: ANALYSIS_CLASSES.find((c) => c.id === id)?.result.direction ?? 'lower' })) });

/**
 * A class's bar under a record, each part a number that grows as it loosens: `required`, what its policy does, and what it
 * permits of every figure its tools give. @param {string} id @param {ClassRecord} record @param {Tool[]} tools the merge base's @param {string[]} limited the figures its limits name @returns {Bar}
 */
function barOf(id, record, tools, limited) {
  const own = record[id] ?? {};
  const serving = tools.filter((t) => t.served.some((c) => c.class === id));
  const does = own.policy ? DOES[own.policy] : Math.min(DOES.report, ...serving.map((t) => DOES[ASKED[t.counts.mode]]));
  const figures = (serving.length ? serving : [noTool(id, limited)]).flatMap((t) => [...t.served.filter((c) => c.class === id).flatMap((c) => permitted(t, c, record)), ...unnamed(t, record)]);
  return new Map([['required', own.required ? 0 : 1], ['policy', own.inapplicable ? INAPPLICABLE : does], ...figures]);
}

const permits = (/** @type {number} */ n) => (n === Infinity ? 'not held' : String(Math.abs(n)));

/** A part of a bar as a number, `unnamed` where only a run can say what a ratchet holds of it. @param {Bar} bar @param {string} part @param {number} unnamed */
const partOf = (bar, part, unnamed) => ((n) => (n === null ? unnamed : (n ?? Infinity)))(bar.get(part));

/** The parts of a bar that loosened: a figure only a run can settle counts as held before and as not held after, and as itself where both sides leave it open. @param {Bar} before @param {Bar} after */
const loosened = (before, after) => [...new Set([...before.keys(), ...after.keys()])].filter((part) => !(before.get(part) === null && after.get(part) === null) && partOf(after, part, Infinity) > partOf(before, part, 0));

/** Those of `parts` a run's result settles: a ratchet let go of a metric, which it never held, or took a rule. @param {string} id @param {string[]} parts @param {{ before: Bar, after: Bar, tools: Tool[] }} at @returns {Guess[]} */
const guessed = (id, parts, { before, after, tools }) =>
  tools.flatMap((t) => t.served.filter((c) => c.class === id && parts.includes(label(t.tool, c.metric))).flatMap((c) => {
    const part = label(t.tool, c.metric);
    if (before.get(part) !== null && after.get(part) !== null) return [];
    return [{ tool: t.tool, metric: c.metric, settledBy: before.get(part) === null ? /** @type {const} */ ('metrics') : /** @type {const} */ ('rules') }];
  }));

/** The figures a class's limits name on either side. @param {(ClassRecord[string] | undefined)[]} entries @returns {string[]} */
const limitedIn = (entries) => [...new Set(entries.flatMap((own) => (isObject(own?.limit) ? Object.keys(/** @type {object} */ (own?.limit)) : [])))];

/**
 * The classes whose bar the branch's record lowers, one raise a class, each part of the bar approved or none.
 * @param {{ git: Git, mergeBase: string, repoUrl?: string }} o @param {{ was: Named, now: Named, tools: Tool[] }} at @returns {Raise[]}
 */
function recordRaises(o, { was, now, tools }) {
  const same = (/** @type {string} */ id) => JSON.stringify(was.classes[id]) === JSON.stringify(now.classes[id]);
  const moved = [...new Set([...Object.keys(was.classes), ...Object.keys(now.classes)])].filter((id) => !same(id)).sort();
  if (!moved.length) return [];
  const show = showIn(o.git);
  const at = (/** @type {string} */ rev) => recordAt((file) => show(rev, file)).classes;
  const paths = [...new Set([PRODUCT_FILE, was.file, now.file])].filter((f) => f !== null);
  const [head, approvals] = [at('HEAD'), approvedOver(o, paths).map(({ link, sha }) => ({ link, at: at(sha), parent: at(`${sha}^`) }))];
  return moved.flatMap((id) => {
    const limited = limitedIn([was, now].map((side) => side.classes[id]));
    const bar = (/** @type {ClassRecord} */ record) => barOf(id, record, tools, limited);
    const [before, after, committed] = [was.classes, now.classes, head].map(bar);
    const walk = approvals.map((a) => ({ link: a.link, at: bar(a.at), parent: bar(a.parent) }));
    const looser = loosened(before, after);
    if (!looser.length) return [];
    const ends = (/** @type {string} */ part) => ({ before: partOf(before, part, 0), after: partOf(after, part, Infinity) });
    const moves = looser.map((part) => judged({ ...ends(part), committed: partOf(committed, part, Infinity), walk: walk.map((a) => ({ link: a.link, at: partOf(a.at, part, Infinity), parent: partOf(a.parent, part, 0) })) }));
    const guesses = guessed(id, looser, { before, after, tools });
    const figures = looser.filter((part) => /^\S+ · /.test(part));
    const sure = figures.filter((part) => !guesses.some((f) => label(f.tool, f.metric) === part));
    const widened = (sure.length ? sure : figures).map((part) => `${part} ${permits(ends(part).before)} → ${permits(ends(part).after)}`);
    const said = (/** @type {ClassRecord} */ record) => entrySaid(record[id]) || 'no entry';
    return [{ file: now.file ?? String(was.file), tool: CLASS_RECORD, rule: id, before: said(was.classes), after: `${said(now.classes)}${widened.length ? ` (${widened.join(', ')})` : ''}`, ...(guesses.length && guesses.length === looser.length ? { figures: guesses } : {}), .../** @type {typeof moves[0]} */ (moves.find((m) => !m.approved) ?? moves.at(-1)) }];
  });
}

/**
 * The run's baseline folders but a copy's own, whose refresh is no move of the product's (rt#404), every folder the merge base
 * may have had one in, and `whereWas`, a tool's file there: one moved between folders is compared with itself.
 * @param {{ mergeBase: string, git: Git, root: string, baselineDirs: string | readonly string[], copy: string | null }} o
 */
export function placesOf({ mergeBase, git, root, baselineDirs, copy }) {
  const show = showIn(git);
  const rel = (/** @type {string} */ dir) => path.relative(root, dir).split(path.sep).join('/');
  const dirs = [baselineDirs].flat().map(rel).filter((dir) => !inCopy(dir, copy));
  const inside = (/** @type {string} */ dir) => dir !== '' && !dir.startsWith('..') && !path.isAbsolute(dir) && !inCopy(dir, copy);
  const wereIn = [...new Set([...dirs, productDirIn(show(mergeBase, PRODUCT_FILE)) ?? OLD_PLACES.staticBaselines])].filter(inside);
  const whereWas = (/** @type {string} */ tool, /** @type {string[]} */ first = []) => [...first, ...wereIn.map((dir) => `${dir}/${tool}.json`)].find((f) => show(mergeBase, f) !== null);
  return { dirs, wereIn, whereWas };
}

/** The baseline files among `files` the branch changed, in the folders placesOf gives. @param {string[]} files @param {string[]} dirs */
export const baselinesIn = (files, dirs) => files.filter((file) => file.endsWith('.json') && dirs.includes(path.posix.dirname(file)));

/** @param {{ mergeBase: string, git: Git, root: string }} o @returns {{ was: (file: string | undefined) => Counts | null, now: (file: string) => Counts | null }} a baseline's counts at the merge base and in the working tree */
export function countsOf({ mergeBase, git, root }) {
  const [show, read] = [showIn(git), readIn(root)];
  return { was: (file) => (file ? countsIn(show(mergeBase, file) ?? '') : null), now: (file) => countsIn(read(file) ?? '') };
}

/**
 * Everything the branch loosens over the merge base: each rule a baseline file holds above its count there, a deleted
 * file's included, and each class whose bar its record lowers (#2603), with whether it is approved. `served`: the classes
 * each tool serves (servedHere).
 * @param {{ mergeBase: string, git: Git, files: string[], root?: string, baselineDirs: string | readonly string[], repoUrl?: string, copy?: string | null, served?: Record<string, readonly Served[]> }} options
 * @returns {Raise[]}
 */
export function raisesOf({ mergeBase, git, files, root = productRoot(), baselineDirs, repoUrl, copy = copyPrefix(), served = {} }) {
  const o = { git, mergeBase, repoUrl };
  const show = showIn(git);
  const read = readIn(root);
  const [was, now] = [recordAt((file) => show(mergeBase, file)), recordAt(read)];
  const { dirs, wereIn, whereWas } = placesOf({ mergeBase, git, root, baselineDirs, copy });
  const judge = (/** @type {string} */ file, /** @type {string} */ tool, /** @type {Counts | null} */ after) => baselineRaises(o, { file, was: whereWas(tool, [file]), tool, now: after, by: { served: served[tool] ?? [], record: now.classes } });
  const changed = baselinesIn(files, dirs).flatMap((file) => {
    const after = countsIn(read(file) ?? '');
    return after ? judge(file, path.posix.basename(file, '.json'), after) : [];
  });
  const here = new Set(dirs.flatMap((dir) => toolsIn(path.join(root, dir))));
  const gone = wereIn.flatMap((dir) => git(['ls-tree', '-z', '--name-only', mergeBase, '--', `${dir}/`]).split('\0').filter((f) => path.posix.dirname(f) === dir && f.endsWith('.json'))).flatMap((file) => {
    const tool = path.posix.basename(file, '.json');
    if (here.has(tool)) return [];
    here.add(tool);
    return judge(file, tool, null);
  });
  const tools = Object.entries(served).flatMap(([tool, classes]) => {
    const file = whereWas(tool);
    const counts = file ? countsIn(show(mergeBase, file) ?? '') : null;
    return counts && counts.mode !== 'off' ? [{ tool, served: classes, counts }] : [];
  });
  return [...changed, ...gone, ...recordRaises(o, { was, now, tools })];
}

/**
 * The classes each tool serves, as the adapter a run runs says: a product's as the merge base declares it, the system's as the
 * branch has it. None where neither side of the branch names a record, which alone reads them. run.mjs imports the ratchet that imports this file, so it is loaded by its path, as it loads the adapters.
 * @param {{ mergeBase: string, git: Git, root?: string }} o @returns {Promise<Record<string, readonly Served[]>>}
 */
export async function servedHere({ mergeBase, git, root = productRoot() }) {
  const show = showIn(git);
  if (!recordAt((file) => show(mergeBase, file)).file && !recordAt(readIn(root)).file) return {};
  const { classTools } = await import(pathToFileURL(path.join(systemRoot(), 'ci', 'static', 'run.mjs')).href);
  const here = (await classTools({ root, has: null })).map((/** @type {{ tool: string, classes: readonly Served[] }} */ t) => [t.tool, t.classes]);
  return { ...Object.fromEntries(here), ...servedAt({ git, rev: mergeBase }) };
}

/** The raises a run holds: each with no approval, but one whose every figure its results settle (Guess). @param {{ raises?: Raise[] } | null} changed @param {string | undefined} reportDir @returns {Raise[]} */
export const openRaises = (changed, reportDir) =>
  (changed?.raises ?? []).filter(({ approved, figures }) => {
    if (approved === true || !figures || !reportDir) return approved !== true;
    return !figures.every(({ tool, metric, settledBy }) => {
      const { status, rules = {}, metrics = {} } = readJson(path.join(reportDir, 'static', `${tool}.json`)) ?? {};
      const where = Object.hasOwn(rules, metric) ? 'rules' : Object.hasOwn(metrics, metric) ? 'metrics' : null;
      return status === 'ok' && where === settledBy;
    });
  });

/** One tool's unapproved raises in words, and what approves them. @param {Raise[]} list */
export function raiseReason(list) {
  const { file, tool } = list[0];
  const late = (/** @type {Raise} */ r) => (r.why === 'uncommitted' ? ' (not committed)' : '');
  const trailer = `the trailer "${RAISE_TRAILER}: ` + '<the link to the approving comment>" on the commit of this branch that';
  if (tool === CLASS_RECORD) return `${file} lowers ${list.map((r) => `${r.rule}: ${r.before} → ${r.after}${late(r)}`).join('; ')} from the merge base's with no approval: a class's policy, limit or requirement is lowered only with the CEO's approval, ${trailer} lowers it`;
  const mode = (/** @type {Raise} */ r) => (r.unheld === DELETED ? 'every rule (the file deleted)' : r.unheld);
  const moves = list.map((r) => `${r.rule === MODE_RULE ? mode(r) : `${r.rule} ${r.before} → ${r.unheld ? `not held (${r.unheld})` : r.after}`}${late(r)}`).join(', ');
  return `${file} raises ${moves} over the merge base's with no approval: a raised baseline holds only with the CEO's approval, ${trailer} raises it (ratchet.mjs --update ${tool} --raise --approved <link> prints it)`;
}
