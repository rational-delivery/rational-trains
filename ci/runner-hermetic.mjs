// Usage: node ci/runner-hermetic.mjs --stage <dir> | --check <dir>
// --stage, from the product's root: the probe, the readers' source and the image profile into <dir>, apart from the image's inputs.
// --check, in the built image as any user with no network (#2219): exit 1 on any failure, each named on its own line.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { treeFiles } from '../lib/boundary.mjs';
import { loadFacts } from '../lib/product.mjs';
import { isMainModule, loadSettings } from '../lib/settings.mjs';

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The probe, with what it imports: the tree's walk #2205 fixed (lib/boundary.mjs), which the taboo scans and the covering proof read. */
export const READERS = Object.freeze(['ci/runner-hermetic.mjs']);
const PROFILE_FILE = 'profile';
const TOOLS = Object.freeze({ crapper: ['--no-coverage', '--root'], mutator: ['--scan', '--root'] });
const OFFLINE = Object.freeze({ TREE_SITTER_LANGUAGE_PACK_MANIFEST_URL: 'http://127.0.0.1:9' });

/** factory: the system's Dockerfile rendered, which installs crapper and mutator; custom: the product's own (RT_RUNNER_DOCKERFILE). @param {{ get: (key: string) => string | null }} facts */
export const profileOf = (facts) => (facts.get('runnerDockerfile') == null ? 'factory' : 'custom');

/** The relative imports `files` reach, themselves included, from the system's root. @param {readonly string[]} files @param {string} [root] */
export function closure(files, root = SOURCE) {
  const seen = new Set();
  const todo = [...files];
  while (todo.length) {
    const rel = /** @type {string} */ (todo.pop());
    if (seen.has(rel) || !fs.existsSync(path.join(root, rel))) continue;
    seen.add(rel);
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const m of text.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
  }
  return [...seen].sort();
}

/** @param {string} dir @param {'factory' | 'custom'} profile @param {string} [root] */
export function stage(dir, profile, root = SOURCE) {
  for (const rel of closure(READERS, root)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  fs.writeFileSync(path.join(dir, PROFILE_FILE), `${profile}\n`);
  // #2475: the probe's user (12345) reads it whatever the umask that staged it.
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) fs.chmodSync(path.join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : 0o644);
  fs.chmodSync(dir, 0o755);
}

const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {object} */ options = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 120_000, ...options });
const said = (/** @type {ReturnType<typeof run>} */ r) => (r.error ? r.error.message : `exit ${r.status}: ${`${r.stderr}${r.stdout}`.trim().split('\n').slice(-3).join(' / ')}`);

/** crapper and mutator over a probe file as this user, offline; only a factory image must have them. @param {string} profile */
function toolProblems(profile) {
  if (profile !== 'factory') return [];
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-hermetic-tools-'));
  fs.writeFileSync(path.join(ws, 'probe.js'), 'export const f = (a) => (a ? 1 : 2);\n');
  return Object.entries(TOOLS).flatMap(([tool, flags]) => {
    const r = run(tool, [...flags, ws, path.join(ws, 'probe.js')], { env: { ...process.env, ...OFFLINE } });
    return r.status === 0 ? [] : [`${tool} fails in a factory image, as this user with no network: ${said(r)}`];
  });
}

/** The readers over a writable copy of the source with node_modules linked to a folder, without .git and with it. @param {string} dir */
function treeProblems(dir) {
  return [false, true].flatMap((git) => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-hermetic-tree-'));
    const modules = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-hermetic-modules-'));
    fs.cpSync(dir, ws, { recursive: true });
    fs.writeFileSync(path.join(modules, 'index.js'), 'x\n');
    fs.symlinkSync(modules, path.join(ws, 'node_modules'));
    fs.writeFileSync(path.join(ws, '.gitignore'), 'node_modules/\n');
    const where = git ? 'with .git' : 'without .git';
    if (git) {
      const init = run('git', ['init', '-q', ws]);
      if (init.status !== 0) return [`git init ${where}: ${said(init)}`];
    }
    let listed;
    try {
      listed = treeFiles(ws);
    } catch (error) {
      return [`the tree's walk ${where}: ${error instanceof Error ? error.message : error}`];
    }
    // Read as the taboo scans and the covering proof read the walk's list: a folder in it is EISDIR.
    const unread = listed.filter((f) => {
      try {
        fs.readFileSync(path.join(ws, f));
        return false;
      } catch {
        return true;
      }
    });
    return unread.length ? [`the tree's walk ${where} lists what is no file: ${unread.join(', ')}`] : [];
  });
}

/** Every failure of the image's run as this user, offline: git and bash, the factory's tools, the readers. @param {string} dir the staged folder */
function check(dir) {
  const profile = fs.readFileSync(path.join(dir, PROFILE_FILE), 'utf8').trim();
  const base = [['git', '--version'], ['bash', '--version']].flatMap(([cmd, arg]) => {
    const r = run(cmd, [arg]);
    return r.status === 0 ? [] : [`${cmd} does not run: ${said(r)}`];
  });
  return [...base, ...toolProblems(profile), ...treeProblems(dir)];
}

export function main(/** @type {string[]} */ argv) {
  const [flag, dir] = argv;
  if (flag === '--stage' && dir) {
    const root = process.cwd();
    stage(path.resolve(dir), profileOf(loadFacts({ settings: loadSettings({ repoRoot: root, root }) })));
    return 0;
  }
  if (flag === '--check' && dir) {
    const problems = check(path.resolve(dir));
    for (const p of problems) console.error(`runner-hermetic: ${p}`);
    if (!problems.length) console.log(`runner-hermetic: the image runs as uid ${process.getuid?.()} offline: the tools of its profile and the tree's walk`);
    return problems.length ? 1 : 0;
  }
  console.error('usage: node ci/runner-hermetic.mjs --stage <dir> | --check <dir>');
  return 2;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
