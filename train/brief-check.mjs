#!/usr/bin/env node
// @ts-check
// node rational-trains/train/brief-check.mjs <brief> | --write <brief> --body <file> --car N --title T --branch B --version V
// Exit 0 clean; 1 a secret, named by shape and line, the files rewritten scrubbed; 2 no brief; 3 a self-matching wait, by line;
// 4 no text under `## Authority` or `## Rules`. --write makes work/ beside the brief and keeps a clean one in the state folder.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { hasServiceRoleKey, scrub, SECRET_FILE_TEXT, SECRET_SHAPES, SECRET_TEXT } from '../cloud-reviewer/lib/scrub.mjs';
import { stateDir } from '../lib/files.mjs';
import { loadProduct, NONE, productFact } from '../lib/product.mjs';
import { selfMatchingWait } from '../lib/self-matching.mjs';
import { fillPrompt, promptText } from '../lib/prompts.mjs';
import { isMainModule, loadSettings, primaryCheckout, REPO_ROOT } from '../lib/settings.mjs';
import { launcherOf } from './dispatch-kick.mjs';
import { autopilotAt, presentAt } from './tripwire.mjs';
import { worktreePrefix } from '../quality/sessions.mjs';
import { systemAt } from '../lib/system-at.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { managerOf } from '../ci/runner-tag.mjs';
import { declared, installsAt, JS, selection } from '../lib/seams/product-adapter.mjs';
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

const SECTIONS = Object.freeze(['Authority', 'Rules']);

/** The sections of SECTIONS a body lacks, or has with no text before the next heading of their level (#1597). @param {string} text */
function emptySections(text) {
  const lines = String(text).split('\n').map((l) => l.trimEnd());
  return SECTIONS.filter((name) => {
    const at = lines.findIndex((l) => `${l} `.startsWith(`## ${name} `));
    if (at < 0) return true;
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((l) => /^##?\s/.test(l));
    return !rest.slice(0, end < 0 ? rest.length : end).some((l) => l && !/^#+\s/.test(l));
  });
}

/** @param {string[]} empty */
const sectionLines = (empty) => [...empty.map((name) => `brief: no text under "## ${name}"`), 'brief: write the body again with the Authority and Rules of the train issue pasted under those headings, and check again.'];

/** @param {string} file @param {string[]} [alsoScrub] @returns {{ code: 0 | 1 | 2 | 3 | 4, lines: string[] }} */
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
  const empty = emptySections(text);
  if (!hits.length && empty.length) return { code: 4, lines: sectionLines(empty) };
  if (!hits.length) return { code: 0, lines: [`brief: clean (${text.replace(/\n$/, '').split('\n').length} lines)`] };
  for (const f of [file, ...alsoScrub]) fs.writeFileSync(f, scrub(fs.readFileSync(f, 'utf8')));
  return {
    code: 1,
    lines: [...hits.map((h) => `brief: line ${h.line}: ${h.shape}`), `brief: ${hits.length} secret(s); ${[file, ...alsoScrub].join(' and ')} rewritten scrubbed. Name the credential, or where it lives, never its value, and check again.`],
  };
}

/** The root lockfile's manager, or null where a prepare command stands in for a lockfile the root lacks (#456). @param {string} root @param {string | null} prepare */
function lockfileManager(root, prepare) {
  if (prepare != null && !installsAt(root, declared(), (rel) => fs.existsSync(path.join(root, rel)))) return null;
  return managerOf(root);
}

/** @param {string} worktree @param {{ installCommand: string | null, manager?: string | null, prepare: string | null }} o */
function installWords(worktree, { installCommand, manager, prepare }) {
  if (installCommand === NONE) return 'none (no install: the product installs nothing)';
  if (installCommand != null) return `${installCommand} (run in ${worktree})`;
  const pm = manager === undefined ? lockfileManager(productRoot(), prepare) : manager;
  if (pm == null) return 'none (no lockfile: the preparation below installs)';
  if (pm === 'npm') return `npm --prefix ${worktree} ci`;
  if (pm === 'pnpm') return `pnpm -C ${worktree} install`;
  return `${(selection(productRoot()).adapter ?? JS).managers[pm].install} (run in ${worktree})`;
}

/** @param {string | null | undefined} source RT_TEST_SOURCE @param {string} rt */
function testWords(source, rt) {
  const ci = source?.startsWith('ci:') ? `- the tests are the product's own CI (RT_TEST_SOURCE=${source}, #1198): push the branch and open its PR first, then run the step above, which waits for the PR head's required checks and records them where the car report and the queue read a run; never ${rt}ci/cloud-test.sh nor gcloud builds submit by hand;` : '';
  return { testStep: testStep(source, rt), testSource: ci };
}

/** @typedef {import('./tripwire.mjs').Sh} Sh */

/** @type {Sh} */
const gitHere = (cmd, args) => execFileSync(cmd, args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000 });

const TEMPLATE = 'lane/brief';

/**
 * #1571: the template as the train's branch holds it, or the release its pin names, fetched first: the conductor's checkout is stale
 * on purpose. This copy's own (`own`) only where the branch has none; throws where the branch, or that release, cannot be read.
 * pinned: the lane's worktree, cut from that branch, holds no factory until its release is laid.
 * @param {string} version @param {Sh} [sh] @returns {{ text: string, own: boolean, pinned: boolean }}
 */
function laneTemplate(version, sh = gitHere) {
  const base = `origin/train/${version}`;
  let text;
  let pinned;
  try {
    sh('git', ['fetch', '-q', 'origin']);
    const show = (/** @type {string} */ rev, /** @type {string} */ file) => presentAt(sh, rev, file);
    const at = systemAt(show, base);
    pinned = at?.kind === 'pin';
    text = pinned ? at?.text(`prompts/${TEMPLATE}.txt`) : show(base, `${systemPrefix()}prompts/${TEMPLATE}.txt`);
  } catch (error) {
    throw new Error(`${base} cannot be fetched and read (${/** @type {Error} */ (error).message.split('\n')[0]}), and this checkout's own template may be stale`);
  }
  return text == null ? { text: promptText(TEMPLATE), own: true, pinned } : { text: text.replace(/\n$/, ''), own: false, pinned };
}

/** A pin's value goes in even where the template has no slot for it, so filled() refuses the brief; a copy's fits an older template. @param {string} template @param {boolean} pinned @param {string} worktree @returns {{ lay?: string }} */
function layWords(template, pinned, worktree) {
  // With no launcher here the name is the one no other program has, so the lane stops at its lay.
  if (pinned) return { lay: `${launcherOf(os.homedir()) ?? path.join(os.homedir(), '.local', 'bin', 'rational-trains')} lay --root ${worktree}` };
  return template.includes('{{lay}}') ? { lay: '' } : {};
}

/** @param {string} template @param {Record<string, string>} values @param {string} version */
function filled(template, values, version) {
  try {
    return fillPrompt(template, values, TEMPLATE);
  } catch (error) {
    throw new Error(`${/** @type {Error} */ (error).message}: this copy of brief-check.mjs does not fit the template of origin/train/${version}; run brief-check.mjs from a worktree of origin/train/${version}`);
  }
}

/** @param {{ car: string, title: string, branch: string, version: string, body: string, work: string, template?: string, pinned?: boolean, primary?: string, appDir?: string, installCommand?: string | null, prepareCommand?: string | null, prepareOutputs?: string | null, manager?: string | null, testSource?: string | null, sh?: Sh, autopilot?: string }} o */
export function briefText({ car, title, branch, version, body, work, primary = primaryCheckout(REPO_ROOT) ?? REPO_ROOT, appDir = loadProduct().appDir, installCommand = productFact('installCommand'), prepareCommand = productFact('prepareCommand'), prepareOutputs = productFact('prepareOutputs'), manager, testSource = loadSettings().get('testSource'), sh, template, pinned = false, autopilot = autopilotAt({ base: `origin/train/${version}`, sh: sh ?? gitHere }) }) {
  const lane = template == null ? laneTemplate(version, sh) : { text: template, pinned };
  const worktree = path.join(path.dirname(primary), `${worktreePrefix()}${car}`);
  const prepare = prepareCommand == null || prepareCommand === NONE ? null : prepareCommand;
  const install = installWords(worktree, { installCommand, manager, prepare });
  const made = prepareOutputs == null || prepareOutputs === NONE ? '' : `, which makes ${prepareOutputs.split(' ').join(', ')}`;
  const preparation = prepare == null ? '' : `- the preparation after the install as ${prepare} (run in ${worktree})${made}, before any test;`;
  const values = { car, title, branch, version, worktree, ...layWords(lane.text, lane.pinned, worktree), install, preparation, ...testWords(testSource, systemPrefix()), rt: systemPrefix(), envFrom: path.join(primary, appDir, '.env'), envTo: path.join(worktree, appDir, '.env'), autopilot, work, body: body.replace(/\n+$/, '') };
  return `${filled(lane.text, values, version)}\n`;
}

const OPTIONS = /** @type {const} */ ({ write: { type: 'string' }, body: { type: 'string' }, car: { type: 'string' }, title: { type: 'string' }, branch: { type: 'string' }, version: { type: 'string' } });
const USAGE = 'usage: brief-check.mjs <brief> | --write <brief> --body <file> --car N --title T --branch B --version V';

/** @typedef {{ write: string, body: string, car: string, title: string, branch: string, version: string }} Asked */

/** The brief of the train's template, and the lane's own scratch folder beside it, kept when it is there. @param {Asked} o @param {string} body @returns {string[]} what to say of it */
function writeBrief({ write, car, title, branch, version }, body) {
  const work = path.join(path.dirname(path.resolve(write)), 'work');
  const { text: template, own, pinned } = laneTemplate(version);
  const text = briefText({ car, title, branch, version, body, work, template, pinned });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(write, text);
  return own ? [`brief: origin/train/${version} holds no lane template: this tool's own copy is used`] : [];
}

/** #1595: a reboot clears the conductor's scratchpad, never the state folder. @param {Asked} o @returns {string} */
function keepBrief({ write, body, car, version }) {
  try {
    const dir = path.join(stateDir(), 'lane-briefs', version, car);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(body, path.join(dir, 'body.md'));
    fs.copyFileSync(write, path.join(dir, 'brief.md'));
    return `brief: kept with its body in ${dir}`;
  } catch (error) {
    return `brief: no copy is kept, so a reboot would lose it (${/** @type {Error} */ (error).message})`;
  }
}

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
  if (positionals.length || !v.body || !/^\d+$/.test(v.car ?? '') || words.some((w) => !w?.trim()) || /\s/.test(String(v.branch)) || !/^\w[\w.-]*$/.test(String(v.version))) return { code: 2, lines: [USAGE] };
  let body;
  try {
    body = fs.readFileSync(v.body, 'utf8');
  } catch (error) {
    return { code: 2, lines: [`brief: the body ${v.body} cannot be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? error})`] };
  }
  if (!body.trim()) return { code: 2, lines: [`brief: the body ${v.body} is empty`] };
  const asked = /** @type {Asked} */ (v);
  let said;
  try {
    said = writeBrief(asked, body);
  } catch (error) {
    // Exit 1 is reserved for a secret found: a brief that could not be made is a 2.
    return { code: 2, lines: [`brief: ${v.write} was not written (${/** @type {Error} */ (error).message})`] };
  }
  const r = checkBrief(v.write, [v.body]);
  return { code: r.code, lines: [...said, ...r.lines, ...(r.code === 0 ? [keepBrief(asked)] : [])] };
}

if (isMainModule(import.meta.url)) {
  const r = run(process.argv.slice(2));
  for (const line of r.lines) (r.code === 2 ? process.stderr : process.stdout).write(`${line}\n`);
  process.exitCode = r.code;
}
