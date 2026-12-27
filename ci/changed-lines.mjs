//   node rational-trains/ci/changed-lines.mjs --flag-context <file> --out <file>   (cloud-test.sh --coverage)
//   node rational-trains/ci/changed-lines.mjs --diff <file> --base <commit> --from <words> --out <file>   (the nightly)
// The lines a coverage build's tree changed against its base, for changedCoverage (without them the figures are NULL), and
// the paths it changed, for mutator (#744).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { isMain } from '../lib/main.mjs';

/** @type {Record<string, number>} */
const ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** A path as git writes it, C-quoted with octal bytes when it holds a non-ASCII or special character (core.quotePath). */
export function unquote(/** @type {string} */ name) {
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name;
  const bytes = [];
  const chars = [...name.slice(1, -1)];
  for (let i = 0; i < chars.length; i += 1) {
    const [c, next] = [chars[i], chars[i + 1] ?? ''];
    if (c !== '\\') {
      bytes.push(...Buffer.from(c));
    } else if (/[0-7]/.test(next)) {
      bytes.push(parseInt(chars.slice(i + 1, i + 4).join(''), 8));
      i += 3;
    } else {
      bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** A `+++ ` header's path in the new tree: git ends a name that holds a space with a tab. @param {string} line */
const newPath = (line) => unquote(line.slice(4).replace(/\t$/, '')).replace(/^b\//, '');

/** `git diff --unified=0` as each file's added or changed line ranges in the new file, [first, last]. */
export function parseDiff(text) {
  /** @type {Record<string, [number, number][]>} */
  const files = {};
  let file = null;
  let header = false;
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('diff --git ')) [file, header] = [null, true];
    else if (header && line.startsWith('+++ ')) file = line === '+++ /dev/null' ? null : newPath(line);
    else if (line.startsWith('@@ ')) {
      header = false;
      const m = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
      const count = m?.[2] === undefined ? 1 : Number(m[2]);
      if (file && m && count > 0) (files[file] ??= []).push([Number(m[1]), Number(m[1]) + count - 1]);
    }
  }
  return files;
}

/** Every file of the new tree a diff touches, one that only lost lines and a rename's destination included (#744). */
export function diffPaths(text) {
  const paths = new Set();
  let header = false;
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('diff --git ')) header = true;
    else if (line.startsWith('@@ ')) header = false;
    else if (header && line.startsWith('+++ ') && line !== '+++ /dev/null') paths.add(newPath(line));
    else if (header && /^(?:rename|copy) to /.test(line)) paths.add(unquote(line.replace(/^(?:rename|copy) to /, '')));
  }
  return [...paths].sort();
}

const DIFF = ['diff', '--unified=0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

/** The working tree's changed lines and paths against `mergeBase`, an untracked file's every line included. */
function workingTree({ mergeBase, git }) {
  const root = git(['rev-parse', '--show-toplevel']).trim();
  const diff = git([...DIFF, mergeBase, '--']);
  const files = parseDiff(diff);
  const paths = new Set(diffPaths(diff));
  for (const file of git(['ls-files', '-z', '--others', '--exclude-standard', '--full-name', root]).split('\0').filter(Boolean)) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    files[file] = [[1, text.split('\n').length - (text.endsWith('\n') ? 1 : 0)]];
    paths.add(file);
  }
  return { files, paths: [...paths].sort() };
}

const gitHere = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const why = (error) => String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 200);

/** The context for a wrapper's run, from the flag guard's context (its base); `{ version, error }` without one. */
export function fromFlagContext(flagContext, { git = gitHere } = {}) {
  const base = flagContext?.base;
  if (!base?.mergeBase) return { version: 1, error: `no merge base to compare with${base?.error ? ` (${base.error})` : ''}` };
  try {
    return { version: 1, base: { commit: base.mergeBase, ref: base.ref ?? null, from: base.from ?? null }, ...workingTree({ mergeBase: base.mergeBase, git }) };
  } catch (error) {
    return { version: 1, error: why(error) };
  }
}

/** The context for the nightly, from its clone step's diff and base; `{ version, error }` without a base. */
export function fromDiff(text, { base, from }) {
  if (!base) return { version: 1, error: 'no base: the clone holds no commit before this one' };
  return { version: 1, base: { commit: base, ref: 'main', from: from || null }, files: parseDiff(text), paths: diffPaths(text) };
}

if (isMain(import.meta.url)) {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i < 0 ? undefined : process.argv[i + 1];
  };
  const out = arg('--out');
  /** @type {{ version: number, error?: string, base?: { commit: string, ref: string | null, from: string | null }, files?: object, paths?: string[] }} */
  let context;
  if (arg('--diff') !== undefined) {
    let text = '';
    try {
      text = fs.readFileSync(arg('--diff'), 'utf8');
    } catch {}
    context = fromDiff(text, { base: String(arg('--base') ?? '').trim(), from: arg('--from') });
  } else {
    let flagContext = null;
    try {
      flagContext = JSON.parse(fs.readFileSync(arg('--flag-context'), 'utf8'));
    } catch {}
    context = fromFlagContext(flagContext);
  }
  fs.writeFileSync(out, `${JSON.stringify(context)}\n`);
  const files = Object.keys(context.files ?? {}).length;
  console.log(context.error ? `== changed lines: none (${context.error})` : `== changed lines: ${files} files against ${context.base.commit.slice(0, 8)} (${context.base.from ?? context.base.ref})`);
  if (context.error) process.exitCode = 1;
}
