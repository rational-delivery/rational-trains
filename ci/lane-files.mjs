// @ts-check
// A node --test reporter (#2223): one JSON line per test file, its path from the run's folder, its process's wall time and counts.
// Beside it, for a lane stopped before its end (#2810, ci/unfinished.mjs): a line `started` as the runner takes the file, and one
// `ended` as its process ends where its counts are still to come, the runner holding them back behind an earlier file.
//   node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./ci/lane-files.mjs --test-reporter-destination=<file> <files>
import path from 'node:path';

const relative = (/** @type {string} */ file) => path.relative(process.cwd(), file);
/** The runner's own test of a whole file, never a test in it. @param {Record<string, any>} data */
const ofFile = (data) => data.nesting === 0 && path.resolve(String(data.name)) === data.file;

/** An event's `started` or `ended` line; a file the stop itself ended had not ended. @param {string} type @param {Record<string, any>} data @param {{ counts?: Record<string, number> }} at */
function* marks(type, data, { counts }) {
  const { passed, error } = data.details ?? {};
  if (type === 'test:dequeue' && ofFile(data)) yield `${JSON.stringify({ path: relative(data.file), started: true })}\n`;
  if (type === 'test:complete' && ofFile(data) && !counts && !['SIGTERM', 'SIGKILL'].includes(error?.signal)) yield `${JSON.stringify({ path: relative(data.file), passed: passed === true, ended: true })}\n`;
}

/** @param {AsyncIterable<{ type: string, data: Record<string, any> }>} source */
export default async function* laneFiles(source) {
  /** @type {Map<string, { ran?: Record<string, any>, counts?: Record<string, number> }>} */
  const seen = new Map();
  const line = (/** @type {string} */ file, /** @type {{ ran?: Record<string, any>, counts?: Record<string, number> }} */ { ran, counts }) =>
    `${JSON.stringify({ path: relative(file), passed: ran?.details?.passed === true, ms: ran?.details?.duration_ms ?? null, counts: counts ?? null })}\n`;
  for await (const { type, data } of source) {
    if (!data?.file) continue;
    const at = seen.get(data.file) ?? {};
    yield* marks(type, data, at);
    if (type === 'test:summary') at.counts = data.counts;
    // The file's own test, its child process from spawn to exit; a summary times its tests alone, never its imports.
    else if (type === 'test:complete' && ofFile(data)) at.ran = data;
    else continue;
    // Either comes first; a file that died before its summary is written at the end, its counts unknown.
    if (at.ran && at.counts) {
      seen.delete(data.file);
      yield line(data.file, at);
    } else seen.set(data.file, at);
  }
  for (const [file, at] of seen) if (at.ran) yield line(file, at);
}
