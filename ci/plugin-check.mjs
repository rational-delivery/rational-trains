#!/usr/bin/env node
// @ts-check
//   node ci/plugin-check.mjs --export <file.tar>     the plugin as git archive ships it, from this checkout's files
//   node ci/plugin-check.mjs --artifact <file.tar>   that plugin, and this checkout's render tests, under the real Claude Code
// The CLI is the one package.json pins, run with an empty HOME (#2547). Exit 0 only when the plugin validated and every render
// test ran and passed: what could not run is a failure with its reason, never a skip.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { secretNamed } from '../cloud-reviewer/lib/scrub.mjs';
import { interfaceOf } from '../lib/plugin-interface.mjs';

const CLI = '@anthropic-ai/claude-code';
const TESTS = 'cloud-reviewer/test/plugin-ui';
const TIMEOUT_MS = 300_000;

/** @typedef {import('../lib/plugin-interface.mjs').Ran} Ran */
/** @typedef {{ why: string | null, tests: number, passed: number, output: string }} Checked `why`: null only when all ran and passed */

/** @param {string} root @returns {string[]} */
const filesIn = (root) =>
  fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name))).sort();

/** The files an upload carries (pack_source's rule: tracked, and untracked not ignored nor named as a secret's). @param {string} out @param {string} root */
export function exportPlugin(out, root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-export-'));
  const index = path.join(dir, 'index');
  const git = (/** @type {string[]} */ args, input = '') =>
    execFileSync('git', ['-C', root, ...args], { input, encoding: 'utf8', maxBuffer: 1e8, env: { ...process.env, GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' } });
  try {
    const own = execFileSync('git', ['-C', root, 'rev-parse', '--git-path', 'index'], { encoding: 'utf8' }).trim();
    fs.copyFileSync(path.resolve(root, own), index);
    git(['add', '-u', '.']);
    const untracked = git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter((f) => f && !secretNamed(f));
    if (untracked.length) git(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], untracked.join('\0'));
    git(['archive', '--format=tar', '-o', path.resolve(out), git(['write-tree']).trim()]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The pinned CLI by its package: never a `claude` of the PATH, a stub under the tests. @param {string} root @returns {string | null} */
export function pinnedCli(root) {
  try {
    const manifest = createRequire(path.join(root, 'package.json')).resolve(`${CLI}/package.json`);
    return path.join(path.dirname(manifest), JSON.parse(fs.readFileSync(manifest, 'utf8')).bin.claude);
  } catch {
    return null;
  }
}

/** @param {string} claude @param {string} work @param {number} timeoutMs @returns {(args: string[]) => Ran} */
function runnerOf(claude, work, timeoutMs) {
  return (args) => {
    const home = fs.mkdtempSync(path.join(work, 'home-'));
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    const r = spawnSync(claude, args, { cwd: work, env, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1e8 });
    const late = /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code === 'ETIMEDOUT';
    return late ? { ...r, error: `timed out after ${timeoutMs / 1000} s` } : r;
  };
}

/** Why the artifact is not this tree's plugin, unpacked into `plugin`; null when it is. @param {string} artifact @param {string} tree @param {string} plugin */
function unpackProblem(artifact, tree, plugin) {
  if (!fs.existsSync(artifact)) return `no exported plugin at ${artifact}: node ci/plugin-check.mjs --export ${artifact} makes it`;
  fs.mkdirSync(plugin);
  const tar = spawnSync('tar', ['-xf', artifact, '-C', plugin], { encoding: 'utf8' });
  if (tar.status !== 0) return `${artifact} does not unpack: ${tar.error?.message ?? tar.stderr.trim().split('\n')[0]}`;
  const here = (/** @type {string} */ f) => fs.statSync(path.join(tree, f), { throwIfNoEntry: false })?.isFile();
  const other = filesIn(plugin).find((f) => !here(f) || !fs.readFileSync(path.join(plugin, f)).equals(fs.readFileSync(path.join(tree, f))));
  return other ? `${artifact} is not this tree's export: ${other} differs` : null;
}

/** @param {(args: string[]) => Ran} run @param {string} plugin @param {string} tree @returns {{ why: string | null, output: string }} */
function validated(run, plugin, tree) {
  const seen = interfaceOf(run, plugin, { strict: true });
  if (seen.state !== 'loads') return { why: `claude plugin validate --strict ${seen.state === 'refused' ? 'refuses the plugin' : 'gave no verdict'}: ${seen.words}`, output: seen.text };
  const skills = filesIn(path.join(tree, 'skills')).filter((f) => path.basename(f) === 'SKILL.md').map(path.dirname).sort().join(', ');
  const listed = [...seen.text.matchAll(/^\s*❯ skills: [\w-]+:([\w-]+)$/gm)].map((m) => m[1]).sort().join(', ');
  return { why: skills === listed ? null : `this tree has the skills ${skills}, and Claude Code reads ${listed || 'none'} in the plugin`, output: seen.text };
}

/** @param {(args: string[]) => Ran} run @param {string} tree @returns {Checked} */
function rendered(run, tree) {
  const from = path.join(tree, TESTS);
  const files = fs.existsSync(from) ? filesIn(from).filter((f) => /\.test\.tsx?$/.test(f)) : [];
  if (!files.length) return { why: `no render test in ${TESTS}`, tests: 0, passed: 0, output: '' };
  const r = run(['plugin', 'test', tree]);
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  const count = (/** @type {RegExp} */ re) => Number(re.exec(output)?.[1] ?? 0);
  const [tests, passed] = [count(/^Ran (\d+) tests? across/m), count(/^\s*(\d+) pass$/m)];
  const unrun = files.find((f) => !output.split('\n').includes(`${TESTS}/${f}:`));
  const why = [
    r.error && `claude plugin test gave no verdict: ${typeof r.error === 'string' ? r.error : r.error.message}`,
    !tests && `claude plugin test ran no test (exit ${r.status}): ${output.split('\n').at(-1) || 'it printed nothing'}`,
    unrun && `claude plugin test did not run ${TESTS}/${unrun}`,
    (passed !== tests || r.status !== 0) && `${tests - passed} of ${tests} render tests fail (exit ${r.status})`,
  ].find(Boolean);
  return { why: why || null, tests, passed, output };
}

/** @param {{ artifact: string, tree: string, claude?: string | null, timeoutMs?: number }} o @returns {Checked} */
export function checkPlugin({ artifact, tree, claude = pinnedCli(tree), timeoutMs = TIMEOUT_MS }) {
  const none = { tests: 0, passed: 0, output: '' };
  if (!claude || !fs.existsSync(claude)) return { why: `no Claude Code to check with: ${claude ?? CLI} is not installed here (npm ci)`, ...none };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-check-'));
  try {
    const plugin = path.join(work, 'plugin');
    const why = unpackProblem(artifact, tree, plugin);
    if (why) return { why, ...none };
    const run = runnerOf(claude, work, timeoutMs);
    const seen = validated(run, plugin, tree);
    return seen.why ? { ...none, ...seen } : rendered(run, tree);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** @param {string[]} argv */
function main(argv) {
  const { values } = parseArgs({ args: argv, options: { export: { type: 'string' }, artifact: { type: 'string' } } });
  if (!values.export === !values.artifact) {
    console.error('usage: node ci/plugin-check.mjs --export <file.tar> | --artifact <file.tar>');
    return 64;
  }
  if (values.export) {
    exportPlugin(values.export, process.cwd());
    return 0;
  }
  const { why, tests, passed, output } = checkPlugin({ artifact: String(values.artifact), tree: process.cwd() });
  // The lane's last lines, which the run's log shows of a red one; the counts as report.mjs reads a lane's.
  console.log(`${output}\n${why ? `✘ plugin: ${why}` : `plugin: Claude Code loads it, and its ${tests} render tests pass`}`);
  const failed = why ? Math.max(1, tests - passed) : 0;
  console.log(`ℹ tests ${passed + failed}\nℹ pass ${passed}\nℹ fail ${failed}`);
  return why ? 1 : 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
