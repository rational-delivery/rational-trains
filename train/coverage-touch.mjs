import { systemPrefix } from '../lib/system-root.mjs';

/** What starts a coverage build, makes it run every test, and reads what it covered. */
const MACHINERY = Object.freeze(['ci/cloud-test.sh', 'ci/coverage-worktree.sh', 'ci/coverage.mjs', 'ci/lcov.mjs', 'ci/reach-map.mjs', 'ci/reach-trace.mjs', 'ci/run-scope.mjs', 'ci/run-tests.sh', 'ci/static/crapper.mjs', 'ci/static/functions.mjs', 'ci/v8-lcov.mjs']);
const TOKEN_LINE = /^[+-].*(?:NODE_V8_COVERAGE|VITEST_COVERAGE|--experimental-test-coverage|coverage\.(?:include|exclude)).*$/m;

/** One file's part of a patch: its name, and its changed lines without the header. @param {string} part */
function changeOf(part) {
  const at = part.indexOf('\n@@');
  if (at < 0) return { file: '', lines: '' };
  const head = part.slice(0, at);
  const name = head.match(/^\+\+\+ "?b\/(.+?)"?\t?$/m) ?? head.match(/^--- "?a\/(.+?)"?\t?$/m);
  return { file: name?.[1] ?? head.split('\n')[0], lines: part.slice(at) };
}

/** The first changed line that names coverage, with its file; a Markdown page's never counts. @param {string} patch @returns {string | null} */
function tokenLine(patch) {
  for (const { file, lines } of patch.split(/^diff --git /m).map(changeOf)) {
    const line = file.endsWith('.md') ? null : lines.match(TOKEN_LINE);
    if (line) return `${file}: ${line[0].slice(0, 120)}`;
  }
  return null;
}

/**
 * What in a car's diff against its target changes how the tests run under coverage: a file of the coverage machinery, or a
 * line with its file; null for a car that changes neither (#2342).
 * @param {{ sh: Function, target: string, head: string }} o @returns {string | null}
 */
export function coverageTouch({ sh, target, head }) {
  const range = `origin/${target}...${head}`;
  const files = sh('git', ['diff', '--name-only', '--no-renames', range]).split('\n');
  const machinery = MACHINERY.map((f) => `${systemPrefix()}${f}`).find((f) => files.includes(f));
  return machinery ?? tokenLine(sh('git', ['diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', range]));
}
