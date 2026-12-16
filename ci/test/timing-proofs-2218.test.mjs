import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();

const TIMING_TESTS = [
  ['ci/test/alerts-token-1420.test.mjs', "#1420 run-tests.sh: the product's install"],
  ['ci/test/lane-stop-1587.test.mjs', '[1836-788a60] lane-run stopped by TERM, INT or HUP'],
  ['ci/test/lane-stop-1587.test.mjs', '[1836-788a60] a second TERM in the grace'],
  ['ci/test/wait-for-1587.test.mjs', '#1587 --file: appears, grows, never comes'],
  ['ci/test/wait-for-1587.test.mjs', '#1823 --pr --check: a read sequence that outlives the timeout'],
  ['ci/test/supervise-1587.test.mjs', '#1587 tiedTo: a signal to the caller'],
  ['ci/test/cpu-sample-1666.test.mjs', 'the sampler writes cpu.tsv every interval'],
  ['ci/test/local-run.test.mjs', 'local-run.sh: a TERM stops the whole run'],
  ['cloud-reviewer/test/lock-macos.test.mjs', 'the CLI: -n exits with -E while another holds the file'],
  ['ci/test/hub-restart-1862.test.mjs', '[1862-355d7d] the one handover'],
  ['ci/test/test-reach.test.mjs', '#1511 the trace records what a lane test loads'],
  ['cloud-reviewer/test/settings-readers-1442.test.mjs', "[2158-c9d0fc] deploy.sh keeps the job's model"],
];

const PROOFS_BY_TIME = [
  [/(?:Date|performance)\.now\(\)\s*-/, 'an elapsed time'],
  [/\.ms\s*[<>]/, "a wait's elapsed time"],
  [/setTimeout\(\s*\w+\s*,\s*\d[\d_]*\s*\)/, 'a fixed sleep'],
  [/\bsleep\(\s*\d/, 'a fixed sleep'],
  [/Atomics\.wait\(/, 'a fixed sleep'],
];

/** The source of the test named `name` in `text`: from its call to the end of its body. @param {string} text @param {string} name */
function bodyOf(text, name) {
  const at = text.split(name).length === 2 ? text.indexOf(name) : -1;
  if (at < 0) return null;
  const start = text.lastIndexOf('test(', at);
  return text.slice(start, text.indexOf('\n});\n', at) + 4);
}

/** Each way `body` proves by time, by its words. @param {string} body */
const byTime = (body) => PROOFS_BY_TIME.filter(([pattern]) => pattern.test(body)).map(([, words]) => words);

// protects: [2218-8fac20] a timing test that passes only on a fast machine, its proof a sleep or an elapsed time
test('[2218-8fac20] none of the timing tests #2218 names asserts on a fixed sleep or on elapsed time as its proof', () => {
  for (const [file, name] of TIMING_TESTS) {
    const body = bodyOf(fs.readFileSync(path.join(ROOT, file), 'utf8'), name);
    assert.ok(body, `${file}: one test named "${name}…"`);
    assert.deepEqual(byTime(body), [], `${file}: "${name}…"`);
  }
  const planted = "test('x', async () => {\n  const began = performance.now();\n  await new Promise((r) => setTimeout(r, 500));\n  assert.ok(performance.now() - began >= 300);\n});\n";
  assert.deepEqual(byTime(String(bodyOf(planted, "'x'"))), ['an elapsed time', 'a fixed sleep'], 'the check sees what it refuses');
});
