#!/usr/bin/env node
// @ts-check
// node rational-trains/ci/pin-callers.mjs [--root DIR]: each line of a product's CI, Dockerfiles and package.json scripts that names
// rational-trains/, and whether the lay step runs before it (docs/designs/binary-install.md, "Who calls the folder from outside").
// 0 no blocker; 1 a CI call that is not proven to find the folder laid; 2 usage, or a folder git does not read.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { laySnippet } from '../lib/pin-line.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { productRoot, SYSTEM_FOLDER, systemFolderOf } from '../lib/system-root.mjs';

/** @typedef {{ i: number, n: number, indent: number, text: string }} Row  i: its place in the text read, n: its line in the file; no comment, no blank */
/** @typedef {{ row: Row, value: string, rows: Row[] }} Entry  a key's own row, its inline value and the rows under it */
/** @typedef {Map<string, Entry>} Keys */
/** @typedef {{ script: Row[], dir: string | null, shell: string, sure: boolean, late?: boolean, id?: string, waits?: string[], dollars?: string, unread?: string }} Shape  dir null: a form not read here; sure: it always runs, and its failure stops the job; late: it may run after a failure; unread: why what its shell ran before it is not known */
/** @typedef {Shape & { rows: Row[], laidAt: number }} Step  laidAt: the last row of the lay step in it, -1 for none */
/** @typedef {{ steps: Step[], oneShell: boolean }} Job  its steps in the order they run */
/** @typedef {{ jobs: Job[], filters: Row[] }} Read  filters: what only decides whether a job starts */
/** @typedef {{ file: string, line: number, why: string }} Caller */
/** @typedef {{ line: number, state: 'blocker' | 'notice' | 'ready', why: string }} Call */
/** @typedef {{ at: number, prefix: string }} Mention */
/** @typedef {{ job: Job, step: Step, row: Row }} Place */

/** The files a product calls the system from, for ci/public-paths.mjs too. */
const CALLERS = Object.freeze({
  ci: /^\.github\/(?:workflows|actions)\/|^\.gitlab-ci\.yml$|^\.circleci\/|(?:^|\/)cloudbuild[^/]*\.(?:ya?ml|json)$/,
  notice: /(?:^|\/)(?:Dockerfile[^/]*|package\.json)$/,
});
/** The folders of CALLERS that a walk with no git has to enter. */
export const CI_FOLDERS = Object.freeze(['.github/workflows', '.github/actions', '.circleci']);
/** @param {string} rel @returns {'ci' | 'notice' | null} */
export const callerKind = (rel) => (rel.endsWith('.md') ? null : CALLERS.ci.test(rel) ? 'ci' : CALLERS.notice.test(rel) ? 'notice' : null);

const LAY = laySnippet().split('\n').map((l) => l.trim());
const KEY = /^("[^"]*"|'[^']*'|[^\s"'#{-][^#]*?):(?:\s+(.*))?$/;
const LITERAL = /^\|[+-]?$/;
const STRICT = /^set -[eux]*(?:o pipefail)?$/;
const SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:ba)?sh(?:\s+-[eux]*(?:o pipefail)?)?$/;
const REUSED = /^(?:- )?(?:<<|extends):|!reference\b|(?:^|:\s+|- )[&*]\w/;
const ANCHORED = /^(?:- )*&\w/;
const OWN_FOLDER = /^(?:working[-_]?dir(?:ectory)?|cwd)$/i;
const NOT_READ = /^[{*]|^<<:/;

const FLOW = /^(?:- )?\{/;
/** What parts a step in braces into its keys; a quoted value and an expression stay whole. */
const FLOW_PARTS = /((?<=[[{:,]\s*)(?:"[^"]*"|'[^']*')|\$\{\{[^}]*\}\}|\$\{[^}]*\})|[{},]\s*/g;

/** The folder as a whole segment of a path, with its slash or without. */
const PATH = /((?:\$\{\{[^}]*\}\}|\$\{\w+\}|[^\s"'`=:;,|&<>()[\]{}])*)rational-trains(\/|(?![\w@-]|\.[\w*]|:(?!\/)))/g;
const ELSEWHERE = /^\/\/|^@|\.local\/(?:bin|share)\/|^[\w-][\w.-]*\.(?:com|dev|io|net|org)\/|(?:^|\/)repos\/[\w.-]+\/$/;
/** An action of another repository, and a repository named where one is asked for. */
const REPOSITORIES = Object.freeze([
  /(?<=^(?:- )?(?:\{(?:.*[\s,])?)?)["']?uses["']?:\s*(?!["']?\.\/)[^\s,}]+/g,
  /(?:\w*repo(?:sitory)?["']?\s*[:=]\s*|\s--repo\s+|\s-R\s+|\bgit@[\w.-]+:)["']?(?!\.)[\w.-]+\/rational-trains(?![\w./-])/gi,
]);
/** Without its slash the name is a word too: a title, a job's name, an image. */
const WORDS = /^(?:- )?["']?(?:name|run-name|id|description|if|needs|stage|image|labels?|branch(?:es)?|tags)["']?:/;
const REMOVED = /(?<![\w-])rm\s[^;&|]*$/;
const FROM_ROOT = /^(?:uses|working[-_]directory|dir|cwd):/;
const WORKSPACE = /^(?:\$\{\{\s*github\.workspace\s*\}\}|\$\{?(?:GITHUB_WORKSPACE|CI_PROJECT_DIR)\}?|\/workspace)(?=\/|$)/;
const MOVES_TREE = Object.freeze([
  /^(?:["']?uses["']?:\s*\S*checkout\S*@|checkout(?::|$))/m,
  /\bgit\s(?:[^\n;&|]*\s)?(?:checkout|clean|clone|merge|pull|rebase|reset|stash|switch)(?![\w-])/,
  /\bgh\s+(?:pr\s+checkout|repo\s+clone)\b/,
  /(?<![\w-])rm\s[^\n;&|]*rational-trains/,
  // A git builder's own args, in brackets or one a list item.
  /^(?:args:\s*\[|-)\s*["']?(?:checkout|clean|clone|merge|pull|rebase|reset|stash|switch)["']?\s*(?:[,\]]|$)/m,
]);
const MOVES_SHELL = /(?:^|[\s;&|({[,"'`])(?:cd|pushd)(?:["'`]?(?:\s*[;&|)\]},]|$)|\s+["']?[^\s"'])/m;
const AFTER_FAILURE = /\b(?:always|cancelled|failure)\(\)/;

/** What a lay step may carry: any other key may skip it, or let the job go on past its failure. */
const LAY_KEYS = Object.freeze({
  github: ['name', 'id', 'run', 'shell', 'working-directory', 'env', 'timeout-minutes'],
  circle: ['name', 'command', 'shell', 'working_directory', 'environment', 'no_output_timeout'],
  cloudBuild: ['id', 'name', 'entrypoint', 'args', 'script', 'dir', 'env', 'secretEnv', 'timeout'],
});

const unquote = (/** @type {string} */ s) => s.trim().replace(/^(["'])(.*)\1$/, '$2');

/** @param {string} text @returns {Row[]} */
function rowsOf(text) {
  return text.split(/\r?\n/).flatMap((line, i) => {
    const kept = line.replace(/('[^']*'|"[^"]*")|(?:^|\s)#.*$/g, (_, quoted) => quoted ?? '').replace(/\\[nt]/g, ' ').trim();
    return kept ? [{ i, n: i + 1, indent: line.length - line.trimStart().length, text: kept }] : [];
  });
}

/** The rows after `at` that belong to it: deeper ones, and a key's list at its own indent. @param {Row[]} rows @param {number} at @param {boolean} list */
function under(rows, at, list) {
  const { indent } = rows[at];
  const end = rows.findIndex((r, j) => j > at && (r.indent < indent || (r.indent === indent && !(list && r.text.startsWith('-')))));
  return rows.slice(at + 1, end < 0 ? rows.length : end);
}

/** @param {Row[]} [rows] @returns {Keys} */
function keysOf(rows = []) {
  const indent = Math.min(...rows.map((r) => r.indent));
  return new Map(rows.flatMap((r, at) => {
    const m = r.indent === indent ? KEY.exec(r.text) : null;
    return m ? [[unquote(m[1]), { row: r, value: unquote(m[2] ?? ''), rows: under(rows, at, true) }]] : [];
  }));
}

/** A list's items, each as its rows without the dash. @param {Row[]} [rows] @returns {Row[][]} */
function itemsOf(rows = []) {
  const indent = Math.min(...rows.map((r) => r.indent));
  return rows.flatMap((r, at) => {
    if (r.indent !== indent || !/^-(?:\s|$)/.test(r.text)) return [];
    const text = r.text.replace(/^-\s*/, '');
    return [[...(text ? [{ ...r, indent: indent + r.text.length - text.length, text }] : []), ...under(rows, at, false)]];
  });
}

/** A script's rows where its line breaks are kept, a folded one's as one row nothing matches. @param {Entry | undefined} e @returns {Row[]} */
const linesOf = (e) => (e && LITERAL.test(e.value) ? e.rows : []);
/** @param {Row[]} item */
const linesOfItem = ([first, ...more]) => (first && LITERAL.test(first.text) ? more : first ? [first] : []);
/** @param {Entry | undefined} e */
const wordsOf = (e) => [e?.value ?? '', ...(e?.rows ?? []).map((r) => r.text.replace(/^-\s+/, ''))].join(' ').split(/[\s,[\]"']+/).filter(Boolean);
/** @param {Keys} keys @param {readonly string[]} known */
const only = (keys, known) => [...keys.keys()].every((k) => known.includes(k));

/** The last row of the lay step where `script` opens with it, `set -e` and its like aside. @param {Shape} shape */
function laidAt({ script, shell, dollars = '$' }) {
  const from = script.findIndex((r) => !STRICT.test(r.text));
  const lays = from >= 0 && SHELL.test(shell) && LAY.every((l, k) => script[from + k]?.text === l.replaceAll('$', () => dollars));
  return lays ? script[from + LAY.length - 1].i : -1;
}

/** @param {Row[]} rows @param {Shape} shape @returns {Step} */
const stepOf = (rows, shape) => ({ ...shape, rows, dir: NOT_READ.test(rows[0]?.text ?? '') ? null : shape.dir, laidAt: laidAt(shape) });

/** @param {Entry | undefined} list @param {(keys: Keys) => Shape} read @returns {Job} */
const jobOf = (list, read) => ({ oneShell: false, steps: itemsOf(list?.rows).map((rows) => stepOf(rows, read(keysOf(rows)))) });

/** The rows of `keys` alone: beside a filter stand values that reach the job, a rule's variables or an input's default. @param {Row[]} rows @param {string[]} keys @returns {Row[]} */
function picked(rows, keys) {
  const all = keysOf(rows);
  return keys.flatMap((key) => {
    const e = all.get(key);
    return e ? [e.row, ...e.rows] : [];
  });
}

/** @param {Keys} top @returns {Read} */
function github(top) {
  const jobs = [...keysOf(top.get('jobs')?.rows).values()].map((j) => keysOf(j.rows));
  const read = [...jobs, keysOf(top.get('runs')?.rows)].map((job) => {
    const defaults = [job, top].map((level) => level.get('defaults'));
    const runs = defaults.map((d) => keysOf(d?.rows).get('run'));
    const own = runs.map((r) => keysOf(r?.rows));
    const inline = [...defaults, ...runs].some((e) => e?.value);
    const preset = (/** @type {string} */ key) => own.find((k) => k.has(key))?.get(key)?.value;
    return jobOf(job.get('steps'), (step) => ({
      script: linesOf(step.get('run')),
      dir: !step.has('run') ? ([...keysOf(step.get('with')?.rows).keys()].some((k) => OWN_FOLDER.test(k)) ? null : '') : (step.get('working-directory')?.value ?? (inline ? null : (preset('working-directory') ?? ''))),
      shell: step.get('shell')?.value ?? preset('shell') ?? 'bash',
      sure: only(step, LAY_KEYS.github),
      late: AFTER_FAILURE.test(wordsOf(step.get('if')).join(' ')),
    }));
  });
  return { jobs: read, filters: [...keysOf(top.get('on')?.rows).values()].flatMap((event) => picked(event.rows, ['paths', 'paths-ignore'])) };
}

const UNREAD = 'what its shell runs before its script may come from another job or file, which is not read: give the job a before_script of its own';
const SHARED = 'another job may run its script after a before_script that changes folder: give the call a job of its own, which nothing extends or refers to';
/** The names some job extends or refers to, and those that hold an anchor: only their scripts can run in another job. @param {Keys} top @returns {Set<string>} */
function sharedIn(top) {
  const all = [...top].map(([name, e]) => ({ name, rows: [e.row, ...e.rows], from: keysOf(e.rows).get('extends') }));
  const named = all.flatMap(({ rows, from }) => [...rows.filter((r) => /!reference\b|\{.*\bextends\b/.test(r.text)), ...(from ? [from.row, ...from.rows] : [])]);
  const words = named.flatMap((r) => r.text.split(/[\s,[\]{}"']+/));
  return new Set([...words, ...all.filter(({ rows }) => rows.some((r) => /(?:^|:\s+|- )&\w/.test(r.text))).map((e) => e.name)]);
}
const reused = (/** @type {Entry} */ e) => [e.row, ...e.rows].some((r) => REUSED.test(r.text));

/** Whether a job takes the defaults' before_script; null where its inherit is not read. @param {Entry | undefined} inherit */
function takesDefault(inherit) {
  if (!inherit) return true;
  if (reused(inherit)) return null;
  const flow = /(?:^|[{,\s])["']?default["']?:\s*(\[[^\]]*\]|[^\s,}]+)/.exec([inherit.value, ...inherit.rows.map((r) => r.text)].join(' '));
  const said = inherit.value ? (flow?.[1] ?? '').split(/[\s,[\]"']+/).filter(Boolean) : wordsOf(keysOf(inherit.rows).get('default'));
  if (!flow || /^(?:true|yes|on)$/i.test(said.join(' '))) return true;
  return said.includes('before_script');
}

/** The before_script a job with none of its own takes from the defaults; null where another job or file may give it one. @param {Keys} job @param {Keys} top @returns {Keys | null} */
function inherited(job, top) {
  if (job.has('extends') || [job, top].some((level) => level.has('<<')) || top.has('include')) return null;
  const takes = takesDefault(job.get('inherit'));
  if (!takes) return takes === null ? null : new Map();
  const shared = top.get('default');
  const defaults = keysOf(shared?.rows);
  if (shared?.value || defaults.has('<<')) return null;
  return defaults.has('before_script') ? defaults : top;
}

/** before_script and script are one shell; after_script is another, and runs after a failure too. @param {Keys} top @returns {Read} */
function gitlab(top) {
  const jobs = [...top].map(([name, e]) => ({ name, keys: keysOf(e.rows) }));
  const levels = [top, ...jobs.map((j) => j.keys)];
  const befores = levels.flatMap((l) => l.get('before_script') ?? []);
  const shared = befores.some((e) => MOVES_SHELL.test(textOf([e.row, ...e.rows]))) ? sharedIn(top) : new Set();
  /** @param {Keys} level @param {string} key @param {string} [unread] @returns {Step[]} */
  const step = (level, key, unread) => {
    const e = level.get(key);
    if (!e) return [];
    const script = LITERAL.test(e.value) ? e.rows : itemsOf(e.rows).flatMap(linesOfItem);
    return [stepOf([e.row, ...e.rows], { script, dir: '', shell: 'sh', sure: true, unread })];
  };
  /** @param {Keys} l @param {string} [name] @returns {Job} */
  const job = (l, name) => {
    const from = l.has('before_script') || !l.has('script') ? l : inherited(l, top);
    const before = from?.get('before_script');
    const unread = !from || (before && reused(before)) ? UNREAD : shared.has(name) ? SHARED : undefined;
    return { oneShell: true, steps: [...(from ? step(from, 'before_script') : []), ...step(l, 'script', unread)] };
  };
  return {
    jobs: [job(top), ...jobs.map((j) => job(j.keys, j.name)), ...levels.map((l) => ({ oneShell: true, steps: step(l, 'after_script') }))],
    filters: levels.flatMap((l) => [...['only', 'except'].flatMap((key) => l.get(key)?.rows ?? []), ...itemsOf(l.get('rules')?.rows).flatMap((rule) => picked(rule, ['if', 'changes', 'exists']))]),
  };
}

/** @param {Keys} top @returns {Read} */
function circle(top) {
  const jobs = ['jobs', 'commands'].flatMap((key) => [...keysOf(top.get(key)?.rows).values()].map((j) => keysOf(j.rows)));
  return {
    filters: [],
    jobs: jobs.map((job) => jobOf(job.get('steps'), (step) => {
      const run = step.get('run');
      const o = keysOf(run?.value ? [] : run?.rows);
      return {
        script: linesOf(run?.value ? run : o.get('command')),
        // A conditional or an orb's command may hold steps, and folders, of its own.
        dir: (run ? run.value.startsWith('{') : step.size > 0) ? null : (o.get('working_directory')?.value ?? ''),
        shell: o.get('shell')?.value ?? job.get('shell')?.value ?? 'sh',
        sure: step.size === 1 && only(o, LAY_KEYS.circle),
        late: o.has('when'),
      };
    })),
  };
}

/** @param {Keys} top @returns {Read} */
function cloudBuild(top) {
  const job = jobOf(top.get('steps'), (step) => {
    const [flag, text = []] = itemsOf(step.get('args')?.rows);
    const args = /^["']?-[eux]*c["']?$/.test(flag?.[0]?.text ?? '');
    return {
      script: step.has('script') ? linesOf(step.get('script')) : args ? linesOfItem(text) : [],
      // Cloud Build reads a $ of its args as its own, and a doubled one as the shell's.
      dollars: step.has('script') ? '$' : '$$',
      dir: step.get('dir')?.value ?? '',
      shell: step.has('script') ? 'sh' : (step.get('entrypoint')?.value ?? ''),
      sure: only(step, LAY_KEYS.cloudBuild),
      id: step.get('id')?.value,
      ...(step.has('waitFor') ? { waits: wordsOf(step.get('waitFor')) } : {}),
    };
  });
  return { jobs: [job], filters: [] };
}

/** A JSON value as the YAML the readers know, each line with the text it came from. @param {unknown} v @param {string} pad @param {string} head @returns {[string, string][]} */
function yamlOf(v, pad, head) {
  if (Array.isArray(v)) return [[head, ''], ...v.flatMap((x) => yamlOf(x, `${pad}  `, `${pad}  -`))];
  if (v && typeof v === 'object') return [[head, ''], ...Object.entries(v).flatMap(([k, x]) => yamlOf(x, `${pad}    `, `${pad}    ${k}:`))];
  const text = String(v);
  const from = typeof v === 'string' ? JSON.stringify(v) : '';
  return text.includes('\n') ? [[`${head} |`, from], ...text.split('\n').map((l) => /** @type {[string, string]} */ ([`${pad}      ${l}`, from]))] : [[`${head} ${text}`, from]];
}

/** The line each value of `parts` is on, each looked for after the one before it. @param {string} text @param {string[]} parts @returns {number[]} */
function placesOf(text, parts) {
  let from = 0;
  return parts.map((part) => {
    const at = part ? text.indexOf(part, from) : -1;
    if (at >= 0) from = at;
    return text.slice(0, from).split('\n').length;
  });
}

/** @param {string} text @returns {any} null where it is no JSON */
function jsonOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** @param {string} text @returns {Row[]} */
function jsonRows(text) {
  const json = jsonOf(text);
  if (!json) return rowsOf(text);
  const lines = Object.entries(json).flatMap(([k, v]) => yamlOf(v, '', `${k}:`));
  const places = placesOf(text, lines.map(([, from]) => from));
  return rowsOf(lines.map(([line]) => line).join('\n')).map((r) => ({ ...r, n: places[r.i] }));
}

/** @param {string} file @param {Row[]} rows @returns {Read} */
function readCi(file, rows) {
  if (file.endsWith('.sh')) return { jobs: [{ oneShell: true, steps: [stepOf(rows, { script: rows, dir: '', shell: 'sh', sure: true })] }], filters: [] };
  const host = file.startsWith('.github/') ? github : file.startsWith('.circleci/') ? circle : file === '.gitlab-ci.yml' ? gitlab : cloudBuild;
  return host(keysOf(rows));
}

/** Where a row names the folder: no address, no repository and no installed release. @param {string} text @returns {Mention[]} */
function mentionsIn(text) {
  const read = REPOSITORIES.reduce((s, other) => s.replace(other, (m) => ' '.repeat(m.length)), text);
  return [...read.matchAll(PATH)].flatMap((m) => {
    const [, prefix, slash] = m;
    const word = !slash && (WORDS.test(text) || REMOVED.test(text.slice(0, m.index)));
    return word || (prefix && !prefix.endsWith('/')) || ELSEWHERE.test(prefix) ? [] : [{ at: m.index, prefix }];
  });
}

/** The folder `prefix` names from `dir`, '' for the checkout's root; one it cannot follow stays as written. @param {string} dir @param {string} prefix */
function folderOf(dir, prefix) {
  const [from, to] = [dir, prefix].map((p) => p.replace(WORKSPACE, '.'));
  if (to.startsWith('/')) return to;
  const at = path.posix.join(to === prefix ? from : '', to);
  return at === '.' || at === './' ? '' : at.replace(/^\.\/|\/$/g, '');
}

/** A step on one line in braces reads as its keys, each on a line. */
const textOf = (/** @type {Row[]} */ rows) => rows.map((r) => (FLOW.test(r.text) ? r.text.replace(FLOW_PARTS, (_, whole) => whole ?? '\n') : r.text)).join('\n');

/** What undoes the lay on the way to a call that is `at` in its row; null for nothing. @param {Place} place @param {Step} lay @param {number} at */
function undone({ job, step, row }, lay, at) {
  const same = lay === step;
  const earlier = job.oneShell ? job.steps.slice(0, job.steps.indexOf(lay)).flatMap((s) => s.rows) : [];
  if (MOVES_SHELL.test(textOf(earlier))) return 'its shell changes folder before the lay step, which then lays another one';
  const tail = lay.rows.filter((r) => r.i > lay.laidAt && (!same || r.i < row.i));
  const between = job.steps.slice(job.steps.indexOf(lay) + 1, job.steps.indexOf(step)).flatMap((s) => s.rows);
  const before = [...(same ? [] : step.rows.filter((r) => r.i < row.i)), { ...row, text: row.text.slice(0, at) }];
  const way = textOf([...tail, ...between, ...before]);
  if (MOVES_TREE.some((moves) => moves.test(way))) return 'the checkout is moved or cleaned between the lay step and it';
  return MOVES_SHELL.test(textOf([...(same || job.oneShell ? [...tail, ...between] : []), ...before])) ? 'its script changes folder before it' : null;
}

/** Why `lay` does not prove that the call finds its folder laid; null where it does. @param {Place} place @param {Step} lay @param {Mention} mention @param {boolean} reuses */
function whyNot(place, lay, { at, prefix }, reuses) {
  const { step, row } = place;
  const same = lay === step;
  if (same ? step.rows.some((r) => ANCHORED.test(r.text)) : reuses) return 'the file reuses parts of its jobs, so their order is not read: put the lay step at the top of the same script';
  if (lay.unread) return lay.unread;
  if (!same && !lay.sure) return 'the lay step before it may be skipped, or fail and let the job go on';
  if (!same && step.late) return 'its step runs after a failure too, so the lay step may not have run';
  if (!same && step.waits && !step.waits.includes(lay.id ?? '')) return 'its waitFor does not name the lay step';
  if (lay.dir === null || (step.dir === null && !FROM_ROOT.test(row.text))) return 'its step is written in a form this check does not read';
  if (folderOf(lay.dir, '') !== folderOf(FROM_ROOT.test(row.text) ? '' : step.dir, prefix)) return 'the lay step before it lays another folder than the one it names';
  return undone(place, lay, at);
}

/** @param {Place} place @param {Mention} mention @param {boolean} reuses @returns {string | null} */
function blockedBy(place, mention, reuses) {
  const { job, step, row } = place;
  const lays = job.steps.slice(0, job.steps.indexOf(step) + 1).filter((s) => s.laidAt >= 0 && (s !== step || s.laidAt < row.i));
  if (!lays.length) return job.steps.some((s) => s.laidAt >= 0) ? 'the lay step comes after it' : 'no lay step comes before it in its job';
  const whys = lays.map((lay) => whyNot(place, lay, mention, reuses));
  return whys.includes(null) ? null : whys[whys.length - 1];
}

/** @param {string} file @param {string} text @returns {Call[]} */
function ciCalls(file, text) {
  const rows = file.endsWith('.json') ? jsonRows(text) : rowsOf(text);
  if (!rows.some((r) => mentionsIn(r.text).length)) return [];
  const { jobs, filters } = readCi(file, rows);
  const reuses = rows.some((r) => REUSED.test(r.text));
  const inSteps = jobs.flatMap((job) => job.steps.flatMap((step) => step.rows.map((row) => ({ row, step, job }))));
  const placed = new Map(inSteps.map((x) => [x.row.i, x]));
  const filtered = new Set(filters.map((r) => r.i));
  /** @param {Row} r @param {Mention[]} mentions @returns {Omit<Call, 'line'>} */
  const judged = (r, mentions) => {
    const at = placed.get(r.i);
    if (filtered.has(r.i)) return { state: 'notice', why: 'a filter of what starts a job: git ignores a laid folder, so it matches no change there any more' };
    if (!at) return { state: 'blocker', why: "it stands outside a job's steps, so what runs before its use is not read: name the path in the step that uses it" };
    const why = mentions.map((m) => blockedBy(at, m, reuses)).find(Boolean);
    return why ? { state: 'blocker', why } : { state: 'ready', why: 'the lay step runs before it' };
  };
  return rows.flatMap((r) => {
    const mentions = mentionsIn(placed.get(r.i)?.row.text ?? r.text);
    return mentions.length ? [{ line: r.n, ...judged(r, mentions) }] : [];
  });
}

/** @param {string} text @returns {Row[]} */
function scriptRows(text) {
  const scripts = Object.values(jsonOf(text)?.scripts ?? {}).map(String);
  const places = placesOf(text, scripts.map((s) => JSON.stringify(s)));
  return scripts.map((s, i) => ({ i, n: places[i], indent: 0, text: s }));
}

/** @param {string} file @param {string} text @returns {Call[]} */
function noticed(file, text) {
  const docker = !file.endsWith('package.json');
  const why = docker ? 'an image is built from a checkout where the folder is laid' : 'a script runs where the folder is laid; a CI job that runs it is not found by reading, so look for one';
  return (docker ? rowsOf(text) : scriptRows(text)).filter((r) => mentionsIn(r.text).length).map((r) => ({ line: r.n, state: 'notice', why }));
}

/** @param {string} root @returns {string[]} */
function tracked(root) {
  // A hook's own would answer for another repository, as in lib/pin.mjs.
  const env = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };
  return execFileSync('git', ['-C', root, 'ls-files', '-z'], { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).split('\0');
}

/**
 * Every line of a product's tracked files that calls the system from outside: a CI call with no proof that the folder is laid is a
 * blocker of the move to a pin. @param {string} root @returns {{ blockers: Caller[], notices: Caller[], ready: Caller[] }}
 */
export function callersOf(root) {
  /** @type {Record<'blocker' | 'notice' | 'ready', Caller[]>} */
  const out = { blocker: [], notice: [], ready: [] };
  for (const file of new Set(tracked(root))) {
    const kind = file.startsWith(`${SYSTEM_FOLDER}/`) ? null : callerKind(file);
    const at = path.join(root, file);
    if (!kind || !fs.statSync(at, { throwIfNoEntry: false })?.isFile()) continue;
    const text = fs.readFileSync(at, 'utf8');
    for (const { line, state, why } of kind === 'ci' ? ciCalls(file, text) : noticed(file, text)) out[state].push({ file, line, why });
  }
  return { blockers: out.blocker, notices: out.notice, ready: out.ready };
}

/** @param {string[]} argv @returns {number} */
function main(argv) {
  let root;
  try {
    root = path.resolve(parseArgs({ args: argv, options: { root: { type: 'string' } } }).values.root ?? productRoot());
  } catch (error) {
    return (console.error(`${/** @type {Error} */ (error).message}\nusage: node ${SYSTEM_FOLDER}/ci/pin-callers.mjs [--root DIR]`), 2);
  }
  if (systemFolderOf(root) === '') return (console.log(`${root} is the system's own checkout, which runs its own tree: nothing is laid there`), 0);
  let found;
  try {
    found = callersOf(root);
  } catch (error) {
    return (console.error(`pin-callers: ${root} is not read: ${String(/** @type {any} */ (error).stderr || error).trim().split('\n')[0]}`), 2);
  }
  const { blockers, notices, ready } = found;
  for (const [word, list] of /** @type {const} */ ([['blocker', blockers], ['notice', notices], ['ready', ready]])) for (const c of list) console.log(`${word.padEnd(7)}  ${c.file}:${c.line}  ${c.why}`);
  console.log(`${blockers.length} blockers, ${notices.length} notices, ${ready.length} ready in ${root}`);
  if (blockers.length) console.log(`\nThe lay step, for the checkout's root, before the first call of each job. It does nothing while the product has no pin, so add it now.\nIn a Cloud Build step's args each $ is written $$.\n\n${laySnippet()}`);
  return blockers.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
