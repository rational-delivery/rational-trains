#!/usr/bin/env node
// @ts-check
// node rational-trains/train/brief-check.mjs <brief> | --write <brief> --body <file> --car N --title T --branch B --version V
// Exit 0 clean; 1 a secret, named by shape and line, the files rewritten scrubbed; 2 no brief; 3 a self-matching wait, by line.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { hasServiceRoleKey, scrub, SECRET_FILE_TEXT, SECRET_SHAPES, SECRET_TEXT } from '../cloud-reviewer/lib/scrub.mjs';
import { loadProduct, NONE, productFact } from '../lib/product.mjs';
import { selfMatchingWait } from '../lib/self-matching.mjs';
import { prompt } from '../lib/prompts.mjs';
import { isMainModule, loadSettings, primaryCheckout, REPO_ROOT } from '../lib/settings.mjs';
import { autopilotNow } from './plan-digest.mjs';
import { autopilotAt } from './tripwire.mjs';
import { worktreePrefix } from '../quality/sessions.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { managerOf } from '../ci/runner-tag.mjs';
import { testStep } from '../ci/car-evidence.mjs';

/** By index of SECRET_SHAPES: a test fails when scrub.mjs gains a shape this list does not name. */
export const SHAPE_NAMES = Object.freeze(['GitHub token', 'GitHub fine-grained token', 'sk- API key', 'npm token', 'Supabase secret key', 'npm _authToken line', 'service role key line', 'Supabase access token', 'PostHog personal key', 'secret setting line']);

// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- each source is a literal of SECRET_SHAPES in scrub.mjs: no input reaches it
const SHAPES = SECRET_SHAPES.map((source, i) => /** @type {[string, RegExp]} */ ([SHAPE_NAMES[i] ?? `secret shape ${i + 1}`, new RegExp(`^(?:${source})`)]));
const FILE_TEXT = new RegExp(SECRET_FILE_TEXT.source, 'g');

/** @param {string} found never printed */
const nameOf = (found) =>
  SHAPES.find(([, re]) => re.test(found))?.[0] ??
  (found.startsWith('-----BEGIN') ? 'private key' : found.startsWith('eyJ') ? (hasServiceRoleKey(found) ? 'service_role JWT' : 'JWT') : found.includes('service_account') ? 'service account JSON' : 'service_role marker');

/** Shape and line, never the text. @param {string} text @returns {{ line: number, shape: string }[]} */
export function findSecrets(text) {
  const source = String(text);
  /** @type {Map<string, { line: number, shape: string }>} */
  const hits = new Map();
  source.split('\n').forEach((line, i) => {
    for (const m of [...line.matchAll(SECRET_TEXT), ...line.matchAll(FILE_TEXT)]) {
      const shape = nameOf(m[0]);
      hits.set(`${i + 1} ${shape}`, { line: i + 1, shape });
    }
  });
  if (!hits.size && (scrub(source) !== source || SECRET_FILE_TEXT.test(source) || hasServiceRoleKey(source))) return [{ line: 0, shape: 'a secret across lines' }];
  return [...hits.values()];
}

const CODE_SPAN = /(`+)([^`]+?)\1/g;
const MARKER = /^\s*(?:(?:[-*+>]|\d+[.)])\s+)*/;
const FENCE = /^\s*(?:```|~~~)/;

/** Each fenced block's text, by the line it starts on. @param {string[]} lines */
function fencedBlocks(lines) {
  /** @type {{ line: number, text: string }[]} */
  const out = [];
  /** @type {{ line: number, body: string[] } | null} */
  let open = null;
  lines.forEach((l, i) => {
    if (!FENCE.test(l)) open?.body.push(l);
    else if (open) {
      out.push({ line: open.line, text: open.body.join('\n') });
      open = null;
    } else open = { line: i + 2, body: [] };
  });
  return out;
}

/** The lines that run a wait finding its own shell (lib/self-matching.mjs, #1586): a line, a code span, a fenced block. @param {string} text @returns {number[]} */
export function findSelfWaits(text) {
  const lines = String(text).split('\n');
  const found = new Set();
  lines.forEach((line, i) => {
    if ([line.replace(MARKER, ''), ...[...line.matchAll(CODE_SPAN)].map((m) => m[2])].some(selfMatchingWait)) found.add(i + 1);
  });
  for (const block of fencedBlocks(lines)) if (selfMatchingWait(block.text)) found.add(block.line);
  return [...found].sort((a, b) => a - b);
}

/** Line numbers, never the command, which may carry credentials. @param {number[]} waits */
const waitLines = (waits) => [...waits.map((n) => `brief: line ${n}: a self-matching wait (its pgrep -f/pkill -f pattern matches its own shell, so it never ends)`), `brief: ${waits.length} self-matching wait(s); write the body again to wait on a PID or the line a script prints, and check again (#1586).`];

/** @param {string} file @param {string[]} [alsoScrub] @returns {{ code: 0 | 1 | 2 | 3, lines: string[] }} */
export function checkBrief(file, alsoScrub = []) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { code: 2, lines: [`brief: ${file} cannot be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? error})`] };
  }
  if (!text.trim()) return { code: 2, lines: [`brief: ${file} is empty`] };
  const hits = findSecrets(text);
  const waits = findSelfWaits(text);
  if (!hits.length && waits.length) return { code: 3, lines: waitLines(waits) };
  if (!hits.length) return { code: 0, lines: [`brief: clean (${text.replace(/\n$/, '').split('\n').length} lines)`] };
  for (const f of [file, ...alsoScrub]) fs.writeFileSync(f, scrub(fs.readFileSync(f, 'utf8')));
  return {
    code: 1,
    lines: [...hits.map((h) => `brief: line ${h.line}: ${h.shape}`), `brief: ${hits.length} secret(s); ${[file, ...alsoScrub].join(' and ')} rewritten scrubbed. Name the credential, or where it lives, never its value, and check again.`],
  };
}

/** The root lockfile's manager, or null where a prepare command stands in for a lockfile the root lacks (#456). @param {string} root @param {string | null} prepare */
function lockfileManager(root, prepare) {
  if (prepare != null && !['pnpm-lock.yaml', 'package-lock.json'].some((rel) => fs.existsSync(path.join(root, rel)))) return null;
  return managerOf(root);
}

/** @param {string | null | undefined} source RT_TEST_SOURCE @param {string} rt */
function testWords(source, rt) {
  const ci = source?.startsWith('ci:') ? `- the tests are the product's own CI (RT_TEST_SOURCE=${source}, #1198): push the branch and open its PR first, then run the step above, which waits for the PR head's required checks and records them where the car report and the queue read a run; never ${rt}ci/cloud-test.sh nor gcloud builds submit by hand;` : '';
  return { testStep: testStep(source, rt), testSource: ci };
}

/** @typedef {import('./tripwire.mjs').Sh} Sh */

/** @type {Sh} */
const gitHere = (cmd, args) => execFileSync(cmd, args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });

/**
 * #2373: the mode the release queue reads for the train's cars, at its branch; where that branch cannot be read, this
 * checkout's, said so.
 * @param {string} version @param {Sh} [sh] @returns {string}
 */
export function trainMode(version, sh = gitHere) {
  const base = `origin/train/${version}`;
  try {
    sh('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  } catch {
    return `${autopilotNow()} (read from this checkout: ${base} cannot be read)`;
  }
  return autopilotAt({ base, sh });
}

/** @param {{ car: string, title: string, branch: string, version: string, body: string, primary?: string, appDir?: string, installCommand?: string | null, prepareCommand?: string | null, prepareOutputs?: string | null, manager?: 'pnpm' | 'npm' | null, testSource?: string | null, sh?: Sh, autopilot?: string }} o */
export function briefText({ car, title, branch, version, body, primary = primaryCheckout(REPO_ROOT) ?? REPO_ROOT, appDir = loadProduct().appDir, installCommand = productFact('installCommand'), prepareCommand = productFact('prepareCommand'), prepareOutputs = productFact('prepareOutputs'), manager, testSource = loadSettings().get('testSource'), sh, autopilot = trainMode(version, sh) }) {
  const worktree = path.join(path.dirname(primary), `${worktreePrefix()}${car}`);
  const prepare = prepareCommand == null || prepareCommand === NONE ? null : prepareCommand;
  const pm = manager !== undefined ? manager : installCommand == null ? lockfileManager(productRoot(), prepare) : 'npm';
  const byLockfile = pm == null ? 'none (no lockfile: the preparation below installs)' : pm === 'npm' ? `npm --prefix ${worktree} ci` : `pnpm -C ${worktree} install`;
  const install = installCommand === NONE ? 'none (no install: the product installs nothing)' : installCommand != null ? `${installCommand} (run in ${worktree})` : byLockfile;
  const made = prepareOutputs == null || prepareOutputs === NONE ? '' : `, which makes ${prepareOutputs.split(' ').join(', ')}`;
  const preparation = prepare == null ? '' : `- the preparation after the install as ${prepare} (run in ${worktree})${made}, before any test;`;
  const values = { car, title, branch, version, worktree, install, preparation, ...testWords(testSource, systemPrefix()), rt: systemPrefix(), envFrom: path.join(primary, appDir, '.env'), envTo: path.join(worktree, appDir, '.env'), autopilot, body: body.replace(/\n+$/, '') };
  return `${prompt('lane/brief', values)}\n`;
}

const OPTIONS = /** @type {const} */ ({ write: { type: 'string' }, body: { type: 'string' }, car: { type: 'string' }, title: { type: 'string' }, branch: { type: 'string' }, version: { type: 'string' } });
const USAGE = 'usage: brief-check.mjs <brief> | --write <brief> --body <file> --car N --title T --branch B --version V';

/** @param {string[]} argv @returns {{ code: number, lines: string[] }} */
function run(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    return { code: 2, lines: [`brief: ${/** @type {Error} */ (error).message}`, USAGE] };
  }
  const { values: v, positionals } = /** @type {{ values: Partial<Record<keyof typeof OPTIONS, string>>, positionals: string[] }} */ (parsed);
  if (!v.write) return positionals.length === 1 ? checkBrief(positionals[0]) : { code: 2, lines: [USAGE] };
  const words = [v.title, v.branch, v.version];
  if (positionals.length || !v.body || !/^\d+$/.test(v.car ?? '') || words.some((w) => !w?.trim()) || /\s/.test(`${v.branch}${v.version}`)) return { code: 2, lines: [USAGE] };
  let body;
  try {
    body = fs.readFileSync(v.body, 'utf8');
  } catch (error) {
    return { code: 2, lines: [`brief: the body ${v.body} cannot be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? error})`] };
  }
  if (!body.trim()) return { code: 2, lines: [`brief: the body ${v.body} is empty`] };
  try {
    const text = briefText({ car: String(v.car), title: String(v.title), branch: String(v.branch), version: String(v.version), body });
    fs.mkdirSync(path.dirname(v.write), { recursive: true });
    fs.writeFileSync(v.write, text);
  } catch (error) {
    // Exit 1 is reserved for a secret found: a brief that could not be made is a 2.
    return { code: 2, lines: [`brief: ${v.write} was not written (${/** @type {Error} */ (error).message})`] };
  }
  return checkBrief(v.write, [v.body]);
}

if (isMainModule(import.meta.url)) {
  const r = run(process.argv.slice(2));
  for (const line of r.lines) (r.code === 2 ? process.stderr : process.stdout).write(`${line}\n`);
  process.exitCode = r.code;
}
