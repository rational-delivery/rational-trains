#!/usr/bin/env node
// @ts-check
//   node ci/plugin-check.mjs --export <file.tar>     the plugin as git archive ships it, from this checkout's files
//   node ci/plugin-check.mjs --artifact <file.tar>   that plugin, and this checkout's render and install tests, under the real Claude Code
// The CLI is the one package.json pins, run with an empty HOME (#2547). Exit 0 only when the plugin validated and every render
// and install test (#2866) ran and passed: what could not run is a failure with its reason, never a skip.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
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

/** One command, each run with a HOME of its own. @param {string} command @param {string} work @param {number} timeoutMs @param {Record<string, string>} [more] @returns {(args: string[]) => Ran} */
function runnerOf(command, work, timeoutMs, more = {}) {
  return (args) => {
    const home = fs.mkdtempSync(path.join(work, 'home-'));
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...more };
    const r = spawnSync(command, args, { cwd: work, env, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1e8 });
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

/**
 * What one run of tests came to. @param {Ran} r @param {{ command: string, kind: string, counts: [RegExp, RegExp], unrun?: (output: string) => string | undefined }} o
 * `counts`: all, then passed; `unrun`: a file it did not run @returns {Checked}
 */
function verdictOf(r, { command, kind, counts, unrun = () => undefined }) {
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  const [tests, passed] = counts.map((re) => Number(re.exec(output)?.[1] ?? 0));
  const missed = unrun(output);
  const why = [
    r.error && `${command} gave no verdict: ${typeof r.error === 'string' ? r.error : r.error.message}`,
    !tests && `${command} ran no test (exit ${r.status}): ${output.split('\n').at(-1) || 'it printed nothing'}`,
    missed && `${command} did not run ${TESTS}/${missed}`,
    (passed !== tests || r.status !== 0) && `${tests - passed} of ${tests} ${kind} tests fail (exit ${r.status})`,
  ].find(Boolean);
  return { why: why || null, tests, passed, output };
}

/** @param {string} tree @param {RegExp} name */
const testsIn = (tree, name) => (fs.existsSync(path.join(tree, TESTS)) ? filesIn(path.join(tree, TESTS)).filter((f) => name.test(f)) : []);
/** @param {string} kind @returns {Checked} */
const noTest = (kind) => ({ why: `no ${kind} test in ${TESTS}`, tests: 0, passed: 0, output: '' });

/** @param {(args: string[]) => Ran} run @param {string} tree @returns {Checked} */
function rendered(run, tree) {
  const files = testsIn(tree, /\.test\.tsx?$/);
  if (!files.length) return noTest('render');
  return verdictOf(run(['plugin', 'test', tree]), {
    command: 'claude plugin test',
    kind: 'render',
    counts: [/^Ran (\d+) tests? across/m, /^\s*(\d+) pass$/m],
    unrun: (output) => files.find((f) => !output.split('\n').includes(`${TESTS}/${f}:`)),
  });
}

/** The plugin installed from its marketplace (#2866): the node tests beside the render tests. @param {(args: string[]) => Ran} node @param {string} tree @returns {Checked} */
function installed(node, tree) {
  const files = testsIn(tree, /\.test\.mjs$/).map((f) => path.join(tree, TESTS, f));
  if (!files.length) return noTest('install');
  return verdictOf(node(['--test', '--test-reporter=tap', ...files]), { command: 'node --test', kind: 'install', counts: [/^# tests (\d+)$/m, /^# pass (\d+)$/m] });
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
    if (seen.why) return { ...none, ...seen };
    const views = rendered(run, tree);
    if (views.why) return views;
    const walks = installed(runnerOf(process.execPath, work, timeoutMs, { PLUGIN_CHECK_ROOT: plugin, PLUGIN_CHECK_CLI: claude }), tree);
    return { why: walks.why, tests: views.tests + walks.tests, passed: views.passed + walks.passed, output: `${views.output}\n${walks.output}` };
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
  console.log(`${output}\n${why ? `✘ plugin: ${why}` : `plugin: Claude Code loads it, and its ${tests} render and install tests pass`}`);
  const failed = why ? Math.max(1, tests - passed) : 0;
  console.log(`ℹ tests ${passed + failed}\nℹ pass ${passed}\nℹ fail ${failed}`);
  return why ? 1 : 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
