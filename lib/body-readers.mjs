// @ts-check
// node rational-trains/lib/body-readers.mjs [root]: every tool file that reads an issue body (fetches one, imports or
// defines a reader below), with how. Each must be in render-947.test.mjs's allowlist, and the count may only fall.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './main.mjs';
import { systemPrefix } from './system-root.mjs';
import { stripTypes } from './strip-types.mjs';

const RT = systemPrefix();

const READERS = Object.freeze({
  [`${RT}quality/project-fields.mjs`]: ['stateOf', 'kindOf', 'trainVersionOf', 'manualLineOf', 'manualLineDone', 'shortNameOf', 'planOrder'],
  [`${RT}train/head-lines.mjs`]: ['visibleLines', 'headLine', 'headWord', 'saidLine', 'whatsNewRead'],
  [`${RT}train/signal.mjs`]: ['headOf', 'weeklyWindowOf', 'goBoxes', 'dependsOn', 'blocksNextTrain', 'ambulanceAfterAmbulance', 'headLine', 'headWord'],
  // Re-exported there from project-fields.mjs, so importing it from train-board reads the plan table all the same.
  [`${RT}quality/train-board.mjs`]: ['planOrder'],
  [`${RT}train/watch/train-closeout.mjs`]: ['stepStates'],
  [`${RT}train/render.mjs`]: ['stepSeven'],
});

// Comment bodies are not counted: a tool editing its own comment reads its own words, not a person's.
// Nor is a fetch in the port's adapters (#2910): they hand a body on and parse none, and one that imports or defines a reader is counted.
const FETCH = [
  /--json['"`]?\s*,\s*['"`][\w,]*\bbody\b/,
  /(?:issue\(number|subIssues\(|parent\s*\{|closingIssuesReferences|issueOrPullRequest|`number title state body)[^`'\n]*\bbody\b/,
  /issues\/\$\{[^}]+\}['"`]\s*,\s*['"`]--jq['"`]\s*,\s*['"`][^'"`]*\bbody\b/,
  /\.issue\([^()]*\[[^\]]*'body'/,
];

const ADAPTERS = `${RT}lib/code-host/`;

/** @param {string} dir @returns {string[]} */
const walk = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'test' ? [] : walk(p);
        return /\.(?:mjs|m?ts)$/.test(e.name) ? [p] : [];
      })
    : [];

/**
 * How one file reads bodies ('fetch', 'reader', 'defines'), none when it does not.
 * @param {string} file from the repository root
 * @param {string} text its source
 */
function waysOf(file, text) {
  /** @type {string[]} */
  const ways = [];
  if (!file.startsWith(ADAPTERS) && FETCH.some((re) => re.test(text))) ways.push('fetch');
  const dir = path.posix.dirname(file);
  for (const [home, names] of Object.entries(READERS)) {
    if (home === file) {
      const defined = [...text.matchAll(/export (?:async )?(?:const|function) (\w+)\b/g)].map((m) => m[1]);
      if (names.some((n) => defined.includes(n))) ways.push('defines');
      continue;
    }
    const rel = path.posix.relative(dir, home);
    const spec = rel.startsWith('.') ? rel : `./${rel}`;
    const imports = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)].filter((m) => m[2] === spec);
    if (imports.some((m) => m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).some((n) => names.includes(n)))) ways.push('reader');
  }
  return [...new Set(ways)];
}

/** Every file under rational-trains/ and tools/, tests aside. @param {string} root @returns {Map<string, string[]>} */
export function bodyReaders(root) {
  const out = new Map();
  const files = [...walk(path.join(root, RT)), ...walk(path.join(root, 'tools'))].map((f) => path.relative(root, f).split(path.sep).join('/')).sort();
  for (const file of files) {
    const ways = waysOf(file, stripTypes(fs.readFileSync(path.join(root, file), 'utf8'), file));
    if (ways.length) out.set(file, ways);
  }
  return out;
}

if (isMain(import.meta.url)) {
  const found = bodyReaders(process.argv[2] ?? process.cwd());
  for (const [file, ways] of found) console.log(`${file}\t${ways.join(', ')}`);
  console.log(`${found.size} files read an issue body`);
}
