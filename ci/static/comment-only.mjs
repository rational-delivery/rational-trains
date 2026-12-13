#!/usr/bin/env node
// @ts-check
// node rational-trains/ci/static/comment-only.mjs --base <ref>: whether the branch changed only comments since its merge
// base with <ref>. Exit 0 and `comments only: N files`; 1 and the first difference; 2 when it cannot tell.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { loadProduct } from '../../lib/product.mjs';
import { stripTypes, TYPED } from '../../lib/strip-types.mjs';

const JS = /\.(js|mjs|cjs|jsx|ts|mts)$/;
const LINES = /** @type {Record<string, 'sh' | 'sql'>} */ ({ '.sh': 'sh', '.sql': 'sql' });
/** A comment a tool reads: its removal or move is a code change. */
const DIRECTIVE = /^[\s*]*(?:eslint|globals?\s|@ts-|\/\s*<reference|istanbul\s|c8\s|v8\s|prettier-ignore|@(?:vitest|jest)-environment|@jsx|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|@vite-ignore|webpack[A-Z]|nosemgrep|jscpd:|knip)/;
/** A directive that acts on the next line or its own: how far it stands above its code counts too. */
const LINE_SCOPED = /-line\b|@ts-ignore|@ts-expect-error|prettier-ignore|ignore next|nosemgrep/;
/** Acts below itself even when it trails code. */
const NEXT_LINE = /-next-line\b|@ts-ignore|@ts-expect-error|prettier-ignore|ignore next/;
const POSITIONS =new Set(['start', 'end', 'loc', 'range', 'tokens', 'comments']);
const HEREDOC = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([\w.-]+))(?=[\s;|&)<>]|$)/;
const DOLLAR_TAG = /^\$(?:[A-Za-z_]\w*)?\$/;
const STATUS = /** @type {Record<string, string>} */ ({ A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'changed type' });

/**
 * espree from the product's app (its own, or its ESLint's), else from the repository's root, as the system's own repository has.
 * @param {string} root @param {string} appDir
 * @returns {{ espree: any, from: string, file: string }}
 */
export function findEspree(root, appDir) {
  for (const dir of new Set([appDir, '.'])) {
    const found = espreeIn(root, dir);
    if (found) return found;
  }
  throw new Error(`espree is installed neither in ${appDir} (nor its eslint) nor at the repository root: install the app, or add espree to the root package.json's devDependencies`);
}

/** @param {string} root @param {string} dir @returns {{ espree: any, from: string, file: string } | null} */
function espreeIn(root, dir) {
  const req = createRequire(path.join(root, dir, 'package.json'));
  for (const via of ['', 'eslint']) {
    try {
      const from = via ? createRequire(req.resolve(via)) : req;
      const file = from.resolve('espree');
      const espree = from(file);
      return { espree, file, from: `espree ${espree.version} from ${dir === '.' ? 'the repository root' : dir}${via ? ' via eslint' : ''}` };
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  return null;
}

/**
 * The first place two lists differ, or null.
 * @template T @param {T[]} a @param {T[]} b @param {(x: T) => string} show @param {(x: T) => string} where
 */
function firstDiff(a, b, show, where) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== undefined && b[i] !== undefined && show(a[i]) === show(b[i])) continue;
    const at = b[i] ?? a[i];
    return `${where(at)}: ${a[i] === undefined ? 'nothing' : show(a[i])} became ${b[i] === undefined ? 'nothing' : show(b[i])}`;
  }
  return null;
}

/** @param {any} ast */
function directives(ast) {
  let t = 0;
  return ast.comments.flatMap((/** @type {any} */ c) => {
    while (t < ast.tokens.length && ast.tokens[t].range[0] < c.range[0]) t++;
    if (c.type !== 'Hashbang' && !DIRECTIVE.test(c.value)) return [];
    const text = c.type === 'Hashbang' ? `#!${c.value}` : c.value.replace(/\s--\s[\s\S]*$/, '').replace(/\s+/g, ' ').trim();
    const sameLine = t > 0 && ast.tokens[t - 1].loc.end.line === c.loc.start.line;
    const counted = NEXT_LINE.test(text) || (LINE_SCOPED.test(text) && !sameLine);
    const gap = counted && t < ast.tokens.length ? ` ${ast.tokens[t].loc.start.line - c.loc.end.line} lines above` : ' before';
    return [{ line: c.loc.start.line, text: `${JSON.stringify(text)}${gap} token ${t}${sameLine ? ', on the line of the one before' : ''}` }];
  });
}

/** @param {any} ast */
const program = (ast) => JSON.stringify(ast, (k, v) => (POSITIONS.has(k) ? undefined : typeof v === 'bigint' ? `${v}n` : v));
const showToken = (/** @type {any} */ t) => `${t.type} ${JSON.stringify(t.value)}`;
const lineOf = (/** @type {any} */ x) => `line ${x.loc?.start.line ?? x.line}`;

/**
 * A typed file's tokens and comments as written: the stripped text's, which reads `n! / 2` as a division, beside those of
 * the erased types at their own places, and whether a line break stands beside each erased one. Never the stripped text's alone: rt#306
 * @param {string} text @param {string} js the same text stripped, as long @param {any} espree @param {object} options
 */
function typedTokens(text, js, espree, options) {
  if (js.length !== text.length) throw new Error('Node stripped it to a text of another length, so its places do not hold');
  const erased = Array.from({ length: text.length }, (_, i) => (text[i] !== js[i] || text[i] === '\n' || text[i] === '\r' ? text[i] : ' ')).join('');
  const code = espree.tokenize(js, options);
  const types = espree.tokenize(erased, options);
  const byPlace = (/** @type {any} */ x, /** @type {any} */ y) => x.range[0] - y.range[0];
  const tokens = [...code, ...types].sort(byPlace);
  const typed = new Set(types);
  // TypeScript reads a line break beside its types (`readonly` then a line break is a member of its own): rt#384
  const breaks = tokens.slice(1).flatMap((t, i) => {
    if (!typed.has(t) && !typed.has(tokens[i])) return [];
    const broken = /[\n\r\u2028\u2029]/.test(text.slice(tokens[i].range[1], t.range[0]));
    return [{ line: tokens[i].loc.end.line, text: `${broken ? 'a line break' : 'no line break'} before ${showToken(t)}, token ${i + 1}` }];
  });
  return Object.assign(tokens, { comments: [...code.comments, ...types.comments].sort(byPlace), breaks });
}

/** @param {string} file @param {string} before @param {string} after @param {any} espree */
function compareJs(file, before, after, espree) {
  let failed = '';
  for (const jsx of file.endsWith('.jsx') ? [true] : file.endsWith('.js') ? [false, true] : [false]) {
    const options = { ecmaVersion: 'latest', sourceType: file.endsWith('.cjs') ? 'commonjs' : 'module', ecmaFeatures: { jsx }, tokens: true, comment: true, loc: true, range: true };
    const read = (/** @type {string} */ text, /** @type {string} */ which) => {
      let step = 'parse';
      try {
        if (!TYPED.test(file)) {
          const ast = espree.parse(text, options);
          return { tokens: ast.tokens, comments: ast.comments, breaks: [], ast };
        }
        step = 'strip';
        const js = stripTypes(text, file);
        step = 'tokenize';
        const tokens = typedTokens(text, js, espree, options);
        step = 'parse once stripped';
        return { tokens, comments: tokens.comments, breaks: tokens.breaks, ast: espree.parse(js, options) };
      } catch (error) {
        failed = step === 'strip' ? `${which}: ${error.message}` : `${which}${TYPED.test(file) ? ` of ${file}` : ''} does not ${step} (line ${error.lineNumber}): ${error.message}`;
        return null;
      }
    };
    const a = read(before, 'the base version');
    const b = a && read(after, 'the new version');
    if (!a || !b) continue;
    return (
      firstDiff(a.tokens, b.tokens, showToken, lineOf) ??
      firstDiff(a.breaks, b.breaks, (d) => d.text, lineOf) ??
      firstDiff(directives(a), directives(b), (d) => d.text, lineOf) ??
      (program(a.ast) === program(b.ast) ? null : 'the same tokens parse to another program: a line break moved where one matters (after return, throw, yield, before ++, inside a removed block comment)')
    );
  }
  return failed;
}

/**
 * Scans one shell line, keeping `st` across lines; returns where a comment starts, or the line's length.
 * @param {string} raw @param {any} st
 */
function scanSh(raw, st) {
  let wordStart = true;
  for (let i = 0; i < raw.length; i++) {
    const past = quotedOrEscaped(raw, i, st);
    if (past >= 0) {
      wordStart = wordStart && past === i;
      i = past;
      continue;
    }
    const c = raw[i];
    if (c === '#' && wordStart && !st.stack.length) return i;
    const next = raw[i + 1] ?? '';
    i = c === '<' && next === '<' && st.stack.at(-1) !== '"' ? heredocAt(raw, i, st) : i + nestSh(c, next, st.stack);
    if (i < 0) return raw.length;
    wordStart = !st.stack.length && ' \t;|&'.includes(c);
  }
  return raw.length;
}

/** Inside '…' or $'…', or at a backslash; -1 for a character nestSh reads. @param {string} raw @param {number} i @param {any} st */
function quotedOrEscaped(raw, i, st) {
  const top = st.stack.at(-1);
  const c = raw[i];
  if (top === "'" || (top === "$'" && c !== '\\')) {
    if (c === "'") st.stack.pop();
    return i;
  }
  if (c !== '\\') return -1;
  if (i === raw.length - 1) st.continued = true;
  return i + 1;
}

const SH_OPENS = new Set(['"', "'", '(', '`']);
const SH_CLOSES = /** @type {Record<string, string[]>} */ ({ ')': ['(', '$('], '}': ['${'], '`': ['`'] });

/** @param {string} c @param {string} next @param {string[]} s @returns {number} the characters it takes past c */
function nestSh(c, next, s) {
  const top = s.at(-1);
  if (c === '$' && (next === '(' || next === '{' || (next === "'" && top !== '"'))) {
    s.push(c + next);
    return 1;
  }
  if (top === '"') {
    if (c === '"') s.pop();
    else if (c === '`') s.push(c);
  } else if (top !== undefined && SH_CLOSES[c]?.includes(top)) s.pop();
  else if (SH_OPENS.has(c)) s.push(c);
  return 0;
}

/** -1 where the line turns opaque: a heredoc nested, or one it cannot read. @param {string} raw @param {number} i @param {any} st */
function heredocAt(raw, i, st) {
  if (raw[i + 2] === '<') return i + 2;
  const m = st.stack.length ? null : HEREDOC.exec(raw.slice(i));
  if (!m) {
    st.opaque = true;
    return -1;
  }
  st.heredocs.push({ word: m[2] ?? m[3] ?? m[4], strip: m[1] === '-' });
  return i + m[0].length - 1;
}

/** @param {string} raw @param {any} st */
function scanSql(raw, st) {
  for (let i = 0; i < raw.length; i++) {
    const at = st.stack.length ? sqlInside(raw, i, st.stack) : sqlOutside(raw, i, st.stack);
    if (at < 0) return i;
    i = at;
  }
  return raw.length;
}

/** In a block comment, a dollar-quoted body or a string. @param {string} raw @param {number} i @param {string[]} s */
function sqlInside(raw, i, s) {
  const top = /** @type {string} */ (s.at(-1));
  const c = raw[i];
  if (top === '/*') return sqlComment(raw.slice(i, i + 2), i, s);
  if (top.startsWith('$')) {
    if (!raw.startsWith(top, i)) return i;
    s.pop();
    return i + top.length - 1;
  }
  if (top === "E'" && c === '\\') return i + 1;
  if (c !== top.at(-1)) return i;
  if (raw[i + 1] === c) return i + 1;
  s.pop();
  return i;
}

/** @param {string} two @param {number} i @param {string[]} s */
function sqlComment(two, i, s) {
  if (two === '/*') s.push(two);
  else if (two === '*/') s.pop();
  else return i;
  return i + 1;
}

/** -1 where a `--` comment starts. @param {string} raw @param {number} i @param {string[]} s */
function sqlOutside(raw, i, s) {
  const c = raw[i];
  const two = raw.slice(i, i + 2);
  if (two === '--') return -1;
  if (two === '/*') return sqlComment(two, i, s);
  if (c === '$' && !/[\w$]/.test(raw[i - 1] ?? '') && DOLLAR_TAG.test(raw.slice(i))) {
    const tag = /** @type {RegExpExecArray} */ (DOLLAR_TAG.exec(raw.slice(i)))[0];
    s.push(tag);
    return i + tag.length - 1;
  }
  if (c === "'") s.push(/[Ee]/.test(raw[i - 1] ?? '') && !/[\w$]/.test(raw[i - 2] ?? '') ? "E'" : c);
  else if (c === '"') s.push(c);
  return i;
}

/**
 * A shell or SQL file's code lines; a line inside a string, a `${…}`, a heredoc or a continuation is kept whole: ambiguous is code.
 * @param {'sh' | 'sql'} lang @param {string} text
 * @returns {Array<{ line: number, text: string }>}
 */
export function codeLines(lang, text) {
  const st = { stack: /** @type {string[]} */ ([]), continued: false, opaque: false, heredocs: /** @type {Array<{ word: string, strip: boolean }>} */ ([]), body: /** @type {{ word: string, strip: boolean } | null} */ (null) };
  const out = [];
  for (const [n, raw] of text.split('\n').entries()) {
    const kept = st.body ? bodyLine(raw, st) : lineCode(lang, raw, n, st);
    if (kept !== null) out.push({ line: n + 1, text: kept });
  }
  return out;
}

/** @param {string} raw @param {any} st */
function bodyLine(raw, st) {
  if ((st.body.strip ? raw.replace(/^\t+/, '') : raw) === st.body.word) st.body = st.heredocs.shift() ?? null;
  return raw;
}

/** @param {'sh' | 'sql'} lang @param {string} raw @param {number} n @param {any} st @returns {string | null} */
function lineCode(lang, raw, n, st) {
  const whole = st.opaque || st.stack.length > 0 || st.continued || (lang === 'sh' && n === 0 && raw.startsWith('#!'));
  st.continued = false;
  const cut = st.opaque ? raw.length : (lang === 'sh' ? scanSh : scanSql)(raw, st);
  const open = st.stack.length > 0 || st.continued;
  if (st.heredocs.length && open) st.opaque = true;
  else if (st.heredocs.length) st.body = st.heredocs.shift() ?? null;
  return whole ? raw : codeOf(raw.slice(0, cut).trimStart(), open) || null;
}

/** A line's code before its comment; a trailing backslash keeps the blank after it. @param {string} code @param {boolean} open */
function codeOf(code, open) {
  const trimmed = open ? code : code.replace(/[ \t]+$/, '');
  return /(^|[^\\])(\\\\)*\\$/.test(trimmed) && trimmed.length < code.length ? code.slice(0, trimmed.length + 1) : trimmed;
}

/**
 * Null when the two versions of `file` differ only in comments, else the first difference.
 * @param {string} file @param {string} before @param {string} after @param {any} espree
 */
export function compareFile(file, before, after, espree) {
  if (JS.test(file)) return compareJs(file, before, after, espree);
  const lang = LINES[path.extname(file)];
  if (!lang) return 'not a file whose comments this check reads (.js .mjs .cjs .jsx .ts .mts .sh .sql)';
  return firstDiff(codeLines(lang, before), codeLines(lang, after), (l) => JSON.stringify(l.text), lineOf);
}

/** #2167: an Error's message, its string parts blanked wherever they stand in it. @param {any} node */
function blankWords(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') Object.assign(node, { value: '', raw: "''" });
  else if (node?.type === 'TemplateLiteral') for (const q of node.quasis) q.value = { raw: '', cooked: '' };
  else if (node?.type === 'BinaryExpression' && node.operator === '+') for (const side of [node.left, node.right]) blankWords(side);
}

/** @param {any} node */
function blankMessages(node) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'NewExpression' && node.callee?.type === 'Identifier' && /Error$/.test(node.callee.name)) blankWords(node.arguments[0]);
  for (const [k, v] of Object.entries(node)) if (!POSITIONS.has(k)) for (const child of Array.isArray(v) ? v : [v]) blankMessages(child);
}

/**
 * #2167: null when two versions of a JavaScript file differ only in comments and in the words of the messages its
 * Errors carry, its directives unmoved; else the first difference.
 * @param {string} file @param {string} before @param {string} after @param {any} espree
 */
export function messageOnly(file, before, after, espree) {
  if (!/\.(?:js|mjs|cjs)$/.test(file)) return 'not a JavaScript file whose messages this check reads (.js .mjs .cjs)';
  const options = { ecmaVersion: 'latest', sourceType: file.endsWith('.cjs') ? 'commonjs' : 'module', tokens: true, comment: true, loc: true, range: true };
  let a;
  let b;
  try {
    [a, b] = [espree.parse(before, options), espree.parse(after, options)];
  } catch (error) {
    return `it does not parse (${/** @type {Error} */ (error).message})`;
  }
  const moved = firstDiff(directives(a), directives(b), (d) => d.text, lineOf);
  if (moved) return moved;
  for (const ast of [a, b]) blankMessages(ast);
  return program(a) === program(b) ? null : 'it changes more than comments and the words of its Errors';
}

/** How many of `quote` a line holds, an escaped `\\"` or a doubled `''` aside. @param {string} raw @param {string} quote */
const quotesIn = (raw, quote) => (quote === '"' ? raw.replace(/\\./g, '') : raw.replace(/''/g, '')).split(quote).length - 1;

/**
 * #2167: a workflow's lines but its whole-line comments; a block scalar (`run: |`) kept whole, a script's comment being
 * its own, and so is a line while a quote stands open. A stray quote keeps the comments after it as content.
 * @param {string} text
 */
function yamlCode(text) {
  const out = [];
  let block = -1;
  let open = '';
  for (const raw of text.split('\n')) {
    const indent = raw.length - raw.trimStart().length;
    if (open || (block >= 0 && (!raw.trim() || indent > block))) {
      out.push(raw);
      if (open && quotesIn(raw, open) % 2) open = '';
      continue;
    }
    block = -1;
    if (/^\s*#/.test(raw)) continue;
    out.push(raw);
    if (/(?::|^\s*-)\s*[|>][-+0-9]*\s*(?:#.*)?$/.test(raw)) block = indent;
    else open = ['"', "'"].find((q) => quotesIn(raw, q) % 2) ?? '';
  }
  return out.join('\n');
}

/** #2167: whether two versions of a workflow differ only in their whole-line comments. @param {string} before @param {string} after */
export const yamlCommentsOnly = (before, after) => yamlCode(before) === yamlCode(after);

/** #2167: espree as the comment-only check finds it under `root`; null where it is not installed. @param {string} root */
export function espreeAt(root) {
  try {
    return findEspree(root, appDirOf(root)).espree;
  } catch {
    return null;
  }
}

/**
 * Every file HEAD changed since its merge base with `base`, checked in git's order until the first that fails.
 * @param {{ root: string, base: string, espree: any }} options
 * @returns {{ files: number, failure: string | null }}
 */
function commentOnly({ root, base, espree }) {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const sha = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`).trim();
  const parts = git('diff', '--raw', '-z', '--no-abbrev', '--find-renames', git('merge-base', sha, 'HEAD').trim(), 'HEAD').split('\0');
  let files = 0;
  for (let i = 0; i + 1 < parts.length; ) {
    const [m1, m2, s1, s2, status] = parts[i].slice(1).split(' ');
    const file = parts[i + (/^[RC]/.test(status) ? 2 : 1)];
    i += /^[RC]/.test(status) ? 3 : 2;
    if (status !== 'M') return { files, failure: `${file}: ${STATUS[status[0]] ?? status}` };
    if (m1 !== m2 || !m1.startsWith('100')) return { files, failure: `${file}: mode ${m1} became ${m2}` };
    const why = compareFile(file, git('cat-file', 'blob', s1), git('cat-file', 'blob', s2), espree);
    if (why) return { files, failure: `${file}: ${why}` };
    files += 1;
  }
  return { files, failure: null };
}

/** @param {string} root */
function appDirOf(root) {
  try {
    return loadProduct({ root }).appDir;
  } catch {
    return '.';
  }
}

if (isMain(import.meta.url)) {
  const at = process.argv.indexOf('--base');
  const base = at < 0 ? undefined : process.argv[at + 1];
  if (!base || base.startsWith('-')) {
    console.error('usage: comment-only.mjs --base <ref>');
    process.exit(2);
  }
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const { espree, from } = findEspree(root, appDirOf(root));
    const { files, failure } = commentOnly({ root, base, espree });
    console.log(failure ? `not comments only: ${failure}` : `comments only: ${files} files (${from})`);
    process.exitCode = failure ? 1 : 0;
  } catch (error) {
    console.error(`comment-only: ${/** @type {Error} */ (error).message}`);
    process.exitCode = 2;
  }
}
