#!/usr/bin/env node
// @ts-check
// node rational-trains/ci/system-smoke.mjs [--root DIR] [--out <file>]: whether the system starts in the product's runner
// image, where a named deployment's run skips the system's lanes; exit 0 all passed, 1 one failed, 2 usage.
// A root with no rational-trains/ is a product the system is brought to: blankSmoke runs there with only PATH; with a
// rational-trains.pin its release is not laid, which fails. The system's own root (the factory's checkout, an activation's
// candidate of it: #933) runs the checks in place.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { BLANK_LEAKS, blankValues, valuePattern } from '../lib/boundary.mjs';
import { loadConfig } from '../lib/config.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { FACT_KEYS } from '../lib/product.mjs';
import { loadSettings, parseEnvLines, PRODUCT_FILE, REGISTRY, REPO_ROOT as ROOT } from '../lib/settings.mjs';
import { FACTORY_REPO, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, SYSTEM_FOLDER, systemFolderOf, systemPrefix, systemRoot } from '../lib/system-root.mjs';

export { systemFolderOf };

const USAGE = `node ${systemPrefix()}ci/system-smoke.mjs [--root DIR] [--out <file>]`;
const HELD = `${SYSTEM_FOLDER}/`;
const TIMEOUT_MS = 60_000;
const MAX_DETAIL = 2000;
/** deployment.mjs's MARK.bad: the lines of its check that failed. */
export const FAILED_MARK = '❌';
/** A stack trace: a check that threw is broken, whatever names its message carries. */
const STACK = /^\s+at .+:\d+:\d+\)?$/m;

/**
 * @typedef {{ name: string, run?: string[], import?: string, print?: string[], expect?: { status: number, stderr?: RegExp } }} Check
 * @typedef {{ name: string, ok: boolean, detail: string, note?: string, facts?: string[] }} Result
 * @typedef {{ status: number | null, signal: NodeJS.Signals | null, error?: Error, stdout: string, stderr: string }} Out
 * @typedef {{ variable: string, how: 'given' | 'missing' | 'old path', what: string, by?: string }} Question
 */

/** @param {string} rel @returns {Check} */
const importCheck = (rel) => ({ name: `imports ${rel}`, import: rel });

/**
 * An import runs in its own child with its URL in the code, never in argv: an entry point's isMain reads argv[1].
 * @param {Check} check @param {string} root @returns {string[]}
 */
const commandOf = (check, root) => {
  if (!check.import) return check.run ?? [];
  const url = JSON.stringify(pathToFileURL(path.join(root, check.import)).href);
  const print = (check.print ?? []).map((f) => `console.log(JSON.stringify(await m[${JSON.stringify(f)}]()));`).join('');
  return [process.execPath, '--input-type=module', '-e', `const m = await import(${url});${print}`];
};

/** The checks of a checkout whose system is at `prefix`, `rational-trains/` or ''. @param {string} prefix @returns {readonly Check[]} */
const checksAt = (prefix) =>
  Object.freeze([
    { name: 'the settings loader reads every setting', run: [process.execPath, `${prefix}lib/settings.mjs`, '--show'] },
    { name: "the product's file reads", run: [process.execPath, `${prefix}lib/product.mjs`, '--show'] },
    importCheck(`${prefix}train/dispatch.mjs`),
    importCheck(`${prefix}train/release-queue.mjs`),
    importCheck(`${prefix}cloud-reviewer/car-report.mjs`),
    { name: 'gate.sh parses', run: ['bash', '-n', `${prefix}train/gate.sh`] },
    { name: 'gate.sh --help', run: ['bash', `${prefix}train/gate.sh`, '--help'], expect: { status: 64, stderr: /^usage: / } },
  ]);

export const CHECKS = checksAt(HELD);

/** The system's read paths, run against a product the system is brought to; their names key BLANK_LEAKS. */
export const READ_CHECKS = Object.freeze([
  { name: 'the deployment check', run: [process.execPath, `${HELD}train/deployment.mjs`, '--check'] },
  { name: 'the next train version, nothing released yet', run: [process.execPath, `${HELD}train/versions.mjs`, 'next', '--train', '--from', '0.0.0'] },
  { name: 'the release files', import: `${HELD}train/release-files.mjs`, print: ['releaseFiles'] },
  { name: "the product's production and previews", import: `${HELD}lib/product.mjs`, print: ['production', 'previewProject'] },
  { name: 'the gates a cloud run enforces', import: `${HELD}ci/report.mjs`, print: ['gatesInEffect'] },
]);

/** @param {Check} check @param {string} root @param {NodeJS.ProcessEnv} env @param {number} timeoutMs @returns {Out} */
function runCheck(check, root, env, timeoutMs) {
  const run = commandOf(check, root);
  const out = spawnSync(run[0], run.slice(1), { cwd: root, env, encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: out.status, signal: out.signal, error: out.error, stdout: out.stdout ?? '', stderr: out.stderr ?? '' };
}

/** @param {Check} check @param {Out} out */
const works = (check, out) => {
  const want = check.expect ?? { status: 0 };
  return out.status === want.status && (!want.stderr || want.stderr.test(out.stderr));
};
/** @param {Out} out */
const whyNot = (out) => `${out.error ? out.error.message : out.signal ? `stopped by ${out.signal}` : `exit ${out.status}`}: ${out.stderr.trim().slice(-MAX_DETAIL)}`;

/**
 * Runs every check from `root`.
 * @param {{ root?: string, checks?: readonly Check[], env?: NodeJS.ProcessEnv, timeoutMs?: number }} [options]
 * @returns {Result[]}
 */
export function smoke({ root = ROOT, checks = CHECKS, env = process.env, timeoutMs = TIMEOUT_MS } = {}) {
  return checks.map((check) => {
    const out = runCheck(check, root, env, timeoutMs);
    const ok = works(check, out);
    return { name: check.name, ok, detail: ok ? '' : whyNot(out) };
  });
}

/**
 * One check of a blank product: it works or names the facts it lacks (no stack), and prints no first-product value BLANK_LEAKS does not name.
 * @param {Check} check @param {Out} out
 * @param {{ scratch: string, values: readonly string[], unset: (variable: string) => boolean }} blank
 * @returns {Result}
 */
export function judge(check, out, { scratch, values, unset }) {
  // The public source's old names first: the factory's name is their prefix.
  const text = [...OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, FACTORY_REPO].reduce((t, name) => t.split(name).join('<system>'), `${out.stdout}\n${out.stderr}`.split(scratch).join('<scratch>'));
  const leaks = BLANK_LEAKS.filter((l) => l.check === check.name);
  const seen = values.filter((v) => valuePattern(v).test(text));
  const unknown = seen.filter((v) => !leaks.some((l) => l.values.includes(v)));
  const failed = [out.stderr, ...out.stdout.split('\n').filter((l) => l.includes(FAILED_MARK))].join('\n');
  const facts = [...new Set(failed.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? [])].filter(unset);
  const ran = works(check, out);
  const named = !ran && Boolean(out.status) && !STACK.test(text) && facts.length > 0;
  const notes = [
    ...(named ? [`fails naming ${facts.join(', ')}`] : []),
    ...leaks.filter((l) => l.values.some((v) => seen.includes(v))).map((l) => `${l.decision === 'filed' ? `known leak, #${l.issue}` : 'kept'}: ${l.values.filter((v) => seen.includes(v)).join(', ')}`),
  ];
  const detail = unknown.length ? `prints ${unknown.join(', ')}: the first deployment's, and BLANK_LEAKS (${systemPrefix()}lib/boundary.mjs) does not name it for this check` : ran || named ? '' : whyNot(out);
  return { name: check.name, ok: !detail, detail, ...(notes.length ? { note: notes.join('; ') } : {}), facts: named ? facts : [] };
}

/** This deployment's own project, dataset and repository, where config.mjs resolves them. */
function deploymentNames(env = process.env) {
  const c = loadConfig({ env });
  return /** @type {const} */ (['project', 'dataset', 'repoOwner', 'repoName']).flatMap((key) => {
    try {
      return c[key].length >= 4 ? [c[key]] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The smoke against a product without the system: both copied to scratch, run with PATH and a scratch HOME alone; and the facts it had to give.
 * @param {{ product: string, system?: string | null, names?: readonly string[], timeoutMs?: number }} options
 * @returns {{ results: Result[], questions: Question[] }}
 */
export function blankSmoke({ product, system = null, names = deploymentNames(), timeoutMs = TIMEOUT_MS }) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-blank-'));
  try {
    const root = path.join(scratch, 'product');
    const home = path.join(scratch, 'home');
    fs.cpSync(product, root, { recursive: true });
    fs.cpSync(system ? path.join(system, SYSTEM_FOLDER) : systemRoot(), path.join(root, SYSTEM_FOLDER), { recursive: true, filter: (src) => !src.split(path.sep).some((part) => part === 'node_modules' || part === '.git') });
    fs.mkdirSync(home);
    const env = { PATH: process.env.PATH ?? '', HOME: home, CLOUDSDK_CONFIG: path.join(home, '.gcloud'), CLOUDSDK_CORE_CHECK_GCE_METADATA: 'false', GCE_METADATA_HOST: 'metadata.invalid' };
    const none = () => null;
    const settings = loadSettings({ env, root, repoRoot: root, localDir: null, probes: { metadata: none, gcloud: none, gitRemote: none } });
    /** @param {string} variable */
    const unset = (variable) => REGISTRY.some((e) => e.variable === variable && settings.get(e.key) == null);
    const file = path.join(root, PRODUCT_FILE);
    const given = fs.existsSync(file) ? parseEnvLines(fs.readFileSync(file, 'utf8'), PRODUCT_FILE).filter((l) => l.value !== '') : [];
    // A value the product's own file gives is its own, not a leak: rd's RT_VERSION_LINE=0.5 prints 0.5.0.0.
    const givenValues = given.map((l) => l.value).join('\n');
    const values = blankValues(names).filter((v) => !valuePattern(v).test(givenValues));
    const results = [...CHECKS, ...READ_CHECKS].map((check) => judge(check, runCheck(check, root, env, timeoutMs), { scratch, values, unset }));
    /** @type {Map<string, Question>} */
    const questions = new Map();
    /** @param {string} variable @param {Question['how']} how @param {string} [by] */
    const ask = (variable, how, by) => {
      const entry = REGISTRY.find((e) => e.variable === variable);
      if (entry && !questions.has(variable)) questions.set(variable, { variable, how, what: entry.what.split('; ')[0], ...(by ? { by } : {}) });
    };
    for (const l of given) ask(l.name, 'given');
    for (const r of results) for (const f of r.facts ?? []) ask(f, 'missing', r.name);
    for (const key of FACT_KEYS) if (settings.get(key) == null) ask(settings.entry(key).variable, 'old path');
    return { results, questions: [...questions.values()] };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** @type {Result} */
const NOT_LAID = Object.freeze({ name: 'the pinned release is laid', ok: false, detail: `${HELD} is not laid: rt lay` });

/** The checks that fit what `root` holds; a pin counts by its presence alone, a malformed one too. @param {string} root @returns {{ results: Result[], questions?: Question[] }} */
function smokeOf(root) {
  if (systemFolderOf(root) === '') return { results: smoke({ root, checks: checksAt('') }) };
  if (fs.existsSync(path.join(root, SYSTEM_FOLDER))) return { results: smoke({ root }) };
  return fs.existsSync(path.join(root, PIN_FILE)) ? { results: [NOT_LAID] } : blankSmoke({ product: root });
}

/** @param {Result[]} results @returns {string[]} */
const smokeLines = (results) => results.map((r) => (r.ok ? `ok      ${r.name}${r.note ? ` (${r.note})` : ''}` : `FAILED  ${r.name} (${r.detail})`));

/** @param {Question[]} questions @returns {string[]} */
const questionLines = (questions) => [
  "the facts this product had to give, in order (the wizard's questions, #1082):",
  ...questions.map((q) => `  ${q.how.padEnd(9)} ${q.variable}: ${q.what}${q.how === 'missing' ? ` (${q.by})` : q.how === 'old path' ? " (unset: its reader's old path, until #1581)" : ''}`),
];

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  /** @type {Record<string, string>} */
  const flags = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--root', '--out'].includes(args[i]) || !args[i + 1]) {
      console.error(USAGE);
      process.exit(2);
    }
    flags[args[i].slice(2)] = args[i + 1];
  }
  const root = flags.root ? path.resolve(flags.root) : ROOT;
  if (!fs.existsSync(root)) {
    console.error(`${USAGE}\n${root}: no such folder`);
    process.exit(2);
  }
  const { results, questions } = smokeOf(root);
  for (const line of smokeLines(results)) console.log(line);
  if (questions) for (const line of questionLines(questions)) console.log(line);
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  if (flags.out) fs.writeFileSync(flags.out, JSON.stringify({ checks: results.length, failed, ...(questions ? { questions } : {}) }));
  console.log(failed.length ? `system smoke: FAILED, ${failed.length} of ${results.length} checks` : `system smoke: ok, ${results.length} checks`);
  process.exit(failed.length ? 1 : 0);
}
