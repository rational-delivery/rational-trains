// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// CRAP = CC² × (1 − coverage)³ + CC (docs/designs/static-analysis/crapper.md). A function of complexity 5 or less reads 30
// or under (5² + 5 = 30) with no test reaching it at all, so it is under the bar whatever the coverage build measures.
// Crapper's own reading, on the cloud run, is the check of the whole count; this one holds each of the eight by its size.
const CC_BAR = 5;

// The eight the close-out of train 0.8.7 found over CRAP 30 (#2516), with the complexity crapper read for each
// (CC 323, 11, 37, 14, 10, 9, 32 and 30, which this file's own count reproduces).
const EIGHT = [
  ['train/update.mjs', 'updateHere'],
  ['train/uninstall.mjs', 'moved'],
  ['train/uninstall.mjs', 'removal'],
  ['train/watchdog.mjs', 'pushOf'],
  ['train/conductor-start.mjs', 'relaunch'],
  ['train/activate.mjs', 'tickUndo'],
  ['train/snapshot.mjs', 'statusOf'],
  ['train/snapshot.mjs', 'trainStatus'],
];

const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'yield', 'await']);
const blanks = (/** @type {string} */ s) => s.replace(/[^\n]/g, ' ');

/**
 * `src` with its comments, strings, template text and regular expressions blanked, every other character kept in place.
 * @param {string} src
 */
function blank(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      const j = end < 0 ? src.length : end;
      out += blanks(src.slice(i, j));
      i = j;
    } else if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const j = end < 0 ? src.length : end + 2;
      out += blanks(src.slice(i, j));
      i = j;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += c + blanks(src.slice(i + 1, j)) + c;
      i = j + 1;
    } else if (c === '`') {
      let j = i + 1;
      out += '`';
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') {
          out += blanks(src.slice(j, j + 2));
          j += 2;
        } else if (src[j] === '$' && src[j + 1] === '{') {
          let k = j + 2;
          for (let depth = 1; k < src.length && depth; k += 1) depth += src[k] === '{' ? 1 : src[k] === '}' ? -1 : 0;
          out += `  ${blank(src.slice(j + 2, k - 1))} `;
          j = k;
        } else {
          out += src[j] === '\n' ? '\n' : ' ';
          j += 1;
        }
      }
      out += '`';
      i = j + 1;
    } else if (c === '/' && regexAllowed(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n' && (inClass || src[j] !== '/')) {
        if (src[j] === '\\') j += 1;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        j += 1;
      }
      j += 1;
      while (/[a-z]/.test(src[j] ?? '')) j += 1;
      out += blanks(src.slice(i, j));
      i = j;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** Whether a `/` after `before` opens a regular expression, not a division. @param {string} before */
function regexAllowed(before) {
  const tail = before.trimEnd();
  if (!tail) return true;
  const last = tail.at(-1) ?? '';
  if (/[)\]}$\w.]/.test(last) === false) return true;
  if (/[\w$]/.test(last)) return REGEX_AFTER.has(/[\w$]+$/.exec(tail)?.[0] ?? '');
  return false;
}

/** The text of `function <name>(…) {…}` in the blanked source, whole, its nested functions in it; null unless it is declared once. @param {string} code @param {string} name */
function declared(code, name) {
  const found = [...code.matchAll(new RegExp(`(?:^|[^\\w$.])(?:async\\s+)?function\\s*\\*?\\s*${name}\\s*\\(`, 'g'))];
  if (found.length !== 1) return null;
  const at = found[0].index + found[0][0].indexOf('function');
  let i = code.indexOf('(', at);
  for (let depth = 0; i < code.length; i += 1) {
    depth += code[i] === '(' ? 1 : code[i] === ')' ? -1 : 0;
    if (code[i] === ')' && !depth) break;
  }
  let j = code.indexOf('{', i);
  for (let depth = 0; j < code.length; j += 1) {
    depth += code[j] === '{' ? 1 : code[j] === '}' ? -1 : 0;
    if (code[j] === '}' && !depth) break;
  }
  return code.slice(at, j + 1);
}

/** Crapper's complexity: one, and one for each decision, `??` and `?.` among them, a nested callback charged to the function around it. @param {string} text */
function complexity(text) {
  const count = (/** @type {RegExp} */ re) => (text.match(re) ?? []).length;
  return 1 + [/\bif\b/g, /\bfor\b/g, /\bwhile\b/g, /\bcase\b/g, /\bcatch\b/g, /&&/g, /\|\|/g, /\?\?/g, /\?\./g, /(?<![?.])\?(?![.?])/g].reduce((n, re) => n + count(re), 0);
}

const read = (/** @type {string} */ rel) => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

// protects: the count measures what it says, so the eight below are read right
test('[2516-b7e04d] the complexity count reads decisions, never the text of strings, comments and regular expressions', () => {
  const sample = [
    'function sample(a, b = {}) {',
    "  // if (x) for while && ||",
    "  const s = 'if && ||' + `${a ? 1 : 2} if` + /if|&&\\//.source + a / 2;",
    '  if (a && b) return a ?? b?.c;',
    '  return a ? [1].map((x) => x || 0) : 0;',
    '}',
    'function other() { if (1) return 1; }',
  ].join('\n');
  const text = declared(blank(sample), 'sample');
  assert.equal(blank(sample).length, sample.length);
  assert.ok(text?.endsWith('}') && !text.includes('other'));
  // 1 + `?:` in the template + if + && + ?? + ?. + `?:` + ||
  assert.equal(complexity(text ?? ''), 8);
  assert.equal(declared(blank(sample), 'nothing'), null);
});

for (const [file, name] of EIGHT) {
  // protects: [2516-b7e04d] a function the close-out found over CRAP 30 left as large as it was, so the coverage build reads it over 30 again
  test(`[2516-b7e04d] ${name} (${file}) is small enough to read CRAP 30 or under with no test reaching it: complexity ${CC_BAR} or less`, () => {
    const code = blank(read(file));
    const text = declared(code, name);
    assert.ok(text, `${file} declares function ${name} once: the eight keep their names, their branches go into helpers`);
    const cc = complexity(text);
    assert.ok(cc <= CC_BAR, `${name} has complexity ${cc} (${text.split('\n').length} lines): over ${CC_BAR}, crapper reads it over 30 wherever the tests leave a path uncovered; extract its branches into named helpers`);
  });
}
