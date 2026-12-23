#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/seams/checks.mjs --app <dir> [--root <dir>] [--out <file>]
// The app's lint, format and type checks (RT_LINT, RT_FORMAT_CHECK, RT_TYPECHECK, RT_FORMAT_FIX) as run-tests.sh runs
// them, NUL-terminated: each check's report name, then a package script's name, cmd:<command> or absent:<why>. --out
// writes each check's declaration, which report.mjs reads. Exit 1 with every problem when a declaration breaks its table.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { ConfigError, gateOn, NONE } from '../settings.mjs';
import { CMD, productFact } from '../product.mjs';
import { CLASS_STATE } from './classes.mjs';
import { lanesOf } from './lanes.mjs';
import { tableProblems } from './validate.mjs';

/** @typedef {{ check: string, name: string, declared: boolean, run: string, fix?: string, files?: string, count?: string }} Check */
const ABSENT = 'absent:';

/** Unset is the old path: the script, in the app's manifest or, for the format check, the root's. */
const CHECKS = Object.freeze([
  { check: 'lint', name: 'lint', key: 'lint', variable: 'RT_LINT', script: 'lint', root: false },
  { check: 'format', name: 'format', key: 'formatCheck', variable: 'RT_FORMAT_CHECK', script: 'format:check', root: true },
  { check: 'types', name: 'typecheck', key: 'typecheck', variable: 'RT_TYPECHECK', script: 'typecheck', root: false },
]);

/** A manifest that cannot be read is run, and fails, rather than read as absent (#1694). @param {string} file @param {string} script */
function hasScript(file, script) {
  try {
    return Boolean(JSON.parse(fs.readFileSync(file, 'utf8')).scripts?.[script]);
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT';
  }
}

/** A declaration file held to checks.schema.json's, its check the one it is named for. @param {string} file @param {string} check @param {string} variable */
function declarationOf(file, check, variable) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigError(`${variable} names ${file}, which cannot be read: ${/** @type {Error} */ (error).message}`);
  }
  const problems = tableProblems(doc, 'checks.schema.json', 'declaration');
  if (!problems.length && doc.check !== check) problems.push(`$.check: ${JSON.stringify(doc.check)}, where ${variable} declares ${check}`);
  if (!problems.length && doc.count) {
    try {
      new RegExp(doc.count); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- only compiled, to refuse a declaration whose pattern is not one
    } catch (error) {
      problems.push(`$.count: not a pattern: ${/** @type {Error} */ (error).message}`);
    }
  }
  if (problems.length) throw new ConfigError(`${file} (${variable}) breaks the checks seam's table:\n${problems.join('\n')}`);
  return doc;
}

/** The remedy a failed format check prints, the command as written (#460). @param {string | null} value */
const fixOf = (value) => (value == null ? undefined : value === NONE ? 'no fix declared (RT_FORMAT_FIX=none)' : value.startsWith(CMD) ? `run \`${value.slice(CMD.length)}\` and commit the result` : `run the package script \`${value}\` and commit the result`);

/** @param {{ app: string, root?: string, fact?: (key: string) => string | null, only?: string }} where @returns {Check[]} */
export function checksOf({ app, root = process.cwd(), fact = productFact, only }) {
  return CHECKS.filter((c) => only == null || c.check === only).map(({ check, name, key, variable, script, root: atRoot }) => {
    const value = fact(key);
    const declared = value != null;
    /** @type {Check} */
    let out;
    if (value === NONE) out = { check, name, declared, run: `absent:${variable}=none` };
    else if (value?.endsWith('.json') && !value.startsWith(CMD)) {
      const { command, ...rest } = declarationOf(path.resolve(root, value), check, variable);
      out = { ...rest, name, declared, run: `${CMD}${command}`, ...(rest.fix ? { fix: `run \`${rest.fix}\` and commit the result` } : {}) };
    } else if (value?.startsWith(CMD)) out = { check, name, declared, run: value };
    else {
      const wanted = value ?? script;
      const manifest = path.join(atRoot ? '.' : app, 'package.json');
      out = { check, name, declared, run: hasScript(path.resolve(root, manifest), wanted) ? wanted : `absent:no ${wanted} script in ${manifest}` };
    }
    const fix = check === 'format' ? (fixOf(fact('formatFix')) ?? out.fix ?? (declared ? 'no fix declared (RT_FORMAT_FIX)' : undefined)) : undefined;
    return { ...out, ...(fix ? { fix } : {}) };
  });
}

/** @typedef {{ check: string, why: string }} Off  a check the trains neither pass nor fail */
/** @typedef {{ app: string, root: string, fact: (key: string) => string | null, classes: readonly import('../../ci/static/classes.mjs').ClassState[], own: boolean }} Files */

const UNHELD = 'left out by RT_GATES, so it fails nothing';
const NODE_TEST = /\bnode\b[^|;&]*\s--test(?![\w-])/;
const PARTS = /&&|\|\||(?<!>)&(?!>)|[;|\n]/;
/** A part whose output goes to a file, which no run reads: `>log`, `1>>log`, `&>log`; `2>log` and `2>&1` leave it. */
const TO_FILE = /(?:^|[^\d>]|\b1)>>?(?![>&]|\s*\/dev\/std(?:out|err)\b)/;
const REPORTER = /--test-reporter[= ]["']?([^\s"']+)/g;
const DESTINATION = /--test-reporter-destination[= ]["']?([^\s"']+)/g;
const READ = Object.freeze([CLASS_STATE.mapped, CLASS_STATE.measured, CLASS_STATE.inapplicable]);

/** @param {string} check @param {() => string | null} said @param {string} unread @returns {Off[]} */
function offOr(check, said, unread) {
  try {
    const why = said();
    return why ? [{ check, why }] : [];
  } catch {
    return [{ check, why: unread }];
  }
}

/** Why a check of the seam's holds nothing; null where a run fails on it, or a tool with a baseline serves its class. @param {typeof CHECKS[number]} c @param {Files} at */
function seamOff({ check, name }, { app, root, fact, classes }) {
  const own = classes.find((c) => c.class === check);
  if (own?.state === CLASS_STATE.inapplicable || own?.tools.some((t) => t.tool !== name && t.state === CLASS_STATE.mapped)) return null;
  const [{ run }] = checksOf({ app, root, fact, only: check });
  if (run.startsWith(ABSENT)) return run.slice(ABSENT.length);
  return gateOn(fact('gates'), name) ? null : UNHELD;
}

/** Whether a command prints what a run counts, node --test's own summary: with no reporter named, or spec to its output. @param {string} command */
function summarises(command) {
  const [reporters, places] = [REPORTER, DESTINATION].map((flag) => [...command.matchAll(flag)].map((m) => m[1]));
  return command.split(PARTS).some((part) => NODE_TEST.test(part) && !TO_FILE.test(part)) && (!reporters.length || reporters.some((r, i) => r === 'spec' && ['stdout', 'stderr'].includes(places[i] ?? 'stdout')));
}

const FOLDER = Object.freeze(['--prefix', '--dir', '--cwd', '-C']);
/** Each runs the script in another folder than the command's, which a flag does not name as a path: not followed. */
const ELSEWHERE = Object.freeze(['-w', '--workspace', '--workspaces', '-F', '--filter', '-r', '--recursive']);
const SHORT = Object.freeze({ t: 'test', tst: 'test' });

/** npm reads its own flags on both sides of the script's name and hands on what follows `--`; pnpm and yarn hand on all after the name. @param {string} manager @param {string[]} words @returns {{ own: string[], passed: string[] }} */
function splitWords(manager, words) {
  const at = manager === 'npm' ? words.indexOf('--') : words.findIndex((w, i) => !w.startsWith('-') && !/^run(?:-script)?$/.test(w) && !FOLDER.includes(words[i - 1])) + 1;
  return at > 0 ? { own: words.slice(0, at), passed: words.slice(at).filter((w) => w !== '--') } : { own: words, passed: [] };
}

/** The package script one simple command calls, the folder it runs in and the arguments it is handed; null where it calls none. @param {string} text @param {string} dir @returns {{ name: string, at: string, passed: string[] } | null} */
function scriptCalled(text, dir) {
  const words = text.replace(/["'()]/g, ' ').trim().split(/\s+/);
  const start = words.findIndex((w) => !/^(?:\w+=.*|env|cross-env)$/.test(w));
  const manager = words[start];
  if (!['npm', 'pnpm', 'yarn'].includes(manager)) return null;
  const { own, passed } = splitWords(manager, words.slice(start + 1).flatMap((w) => (FOLDER.includes(w.split('=')[0]) ? w.split('=') : [w])));
  if (own.some((w) => ELSEWHERE.includes(w.split('=')[0]))) return null;
  const folder = own.findIndex((w) => FOLDER.includes(w));
  const [first, second] = own.filter((w, i) => !w.startsWith('-') && (folder < 0 || i !== folder + 1));
  const run = /^run(?:-script)?$/.test(first ?? '');
  const name = run || manager === 'yarn' ? (run ? second : first) : (SHORT[/** @type {keyof typeof SHORT} */ (first)] ?? first);
  return name && (run || manager !== 'npm' || name === 'test') ? { name, at: path.resolve(dir, folder < 0 ? '' : own[folder + 1]), passed } : null;
}

/** Every package script a command calls with its output left to the run, each `cd` before it followed to the end of its subshell. @param {string} command @param {string} dir */
function scriptsCalled(command, dir) {
  const folders = [dir];
  return command.split(PARTS).flatMap((part) => {
    for (const _ of part.matchAll(/\(/g)) folders.push(folders[folders.length - 1]);
    const to = /^[\s(]*cd\s+["']?([^\s"')]+)/.exec(part)?.[1];
    if (to) folders[folders.length - 1] = path.resolve(folders[folders.length - 1], to);
    const called = TO_FILE.test(part) ? null : scriptCalled(part, folders[folders.length - 1]);
    folders.length = Math.max(1, folders.length - [...part.matchAll(/\)/g)].length);
    return called ?? [];
  });
}

/** @param {string} dir @param {string} name */
const scriptIn = (dir, name) => String(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts?.[name] ?? '');

/**
 * The same of a command, or of a package script it calls, however many calls deep; a script met again is a cycle, which counts nothing.
 * @param {string} command @param {string} dir @param {Set<string>} [met] @returns {boolean}
 */
const counted = (command, dir, met = new Set()) =>
  summarises(command) ||
  scriptsCalled(command, dir).some(({ name, at, passed }) => {
    const key = `${at}\0${name}`;
    return !met.has(key) && (met.add(key), counted([scriptIn(at, name), ...passed].join(' '), at, met));
  });

/** The same of a cmd: or a package script, read from the manifest in the folder it runs in. @param {string} command @param {string} dir */
const summarised = (command, dir) => counted(command.startsWith(CMD) ? command.slice(CMD.length) : scriptIn(dir, command), dir);

/** Why no run counts the tests, as ci/report.mjs reads them: a report, else a `node --test` summary, else, with no main suite, the lanes'. @param {Files} at */
function countOff({ app, root, fact, own }) {
  const [command, report] = [fact('testCommand'), fact('testReport')];
  if (command ? command !== NONE : report !== NONE) {
    if (!gateOn(fact('gates'), 'tests')) return UNHELD;
    const unread = report ? report === NONE : command?.startsWith(CMD);
    return !unread || summarised(String(command), path.resolve(root, app)) ? null : `RT_TEST_REPORT${report ? '=none' : ' unset'}, and the suite's command prints no node --test summary to count it by`;
  }
  const lanes = lanesOf(fact('testLanes'), root).filter((l) => l.report !== NONE);
  if (own || (lanes.length && lanes.every((l) => l.report || summarised(l.script, root)))) return null;
  return `${command ? 'RT_TEST_COMMAND' : 'RT_TEST_REPORT'}=none: no suite runs, and no lane counts a test`;
}

/**
 * #2104, #2602: the checks the trains neither pass nor fail, each with why; it never throws, an unread one is off.
 * `classes`: the matrix as the files say it (ci/static/class-files.mjs); `own`: the root is the system's own, whose lanes count.
 * @param {Files} at @returns {Off[]}
 */
export function checksOff(at) {
  return [
    ...CHECKS.flatMap((c) => offOr(c.name, () => seamOff(c, at), 'its declaration cannot be read')),
    ...offOr('test count', () => countOff(at), "how the suite's result is read cannot be read"),
    ...offOr('test lanes', () => (at.fact('testLanes') && !gateOn(at.fact('gates'), 'lanes') ? UNHELD : null), 'RT_TEST_LANES cannot be read'),
    ...at.classes.filter((c) => !READ.includes(c.state)).map((c) => ({ check: `class:${c.class}`, why: `${c.state}: ${c.reason}` })),
  ];
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { app: { type: 'string' }, root: { type: 'string' }, out: { type: 'string' } } });
    if (!values.app) throw new Error('usage: checks.mjs --app <dir> [--root <dir>] [--out <file>]');
    const checks = checksOf({ app: values.app, root: values.root });
    if (values.out) fs.writeFileSync(values.out, `${JSON.stringify(checks, null, 2)}\n`);
    process.stdout.write(checks.map((c) => `${c.name}\0${c.run}\0`).join(''));
  } catch (error) {
    process.stderr.write(`checks: ${/** @type {Error} */ (error).message}\n`);
    process.exitCode = 1;
  }
}
