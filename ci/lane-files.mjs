// @ts-check
// A node --test reporter (#2223): one JSON line per test file, its path from the run's folder, its process's wall time and counts.
//   node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./ci/lane-files.mjs --test-reporter-destination=<file> <files>
import path from 'node:path';

/** @param {AsyncIterable<{ type: string, data: Record<string, any> }>} source */
export default async function* laneFiles(source) {
  /** @type {Map<string, { ran?: Record<string, any>, counts?: Record<string, number> }>} */
  const seen = new Map();
  const line = (/** @type {string} */ file, /** @type {{ ran?: Record<string, any>, counts?: Record<string, number> }} */ { ran, counts }) =>
    `${JSON.stringify({ path: path.relative(process.cwd(), file), passed: ran?.details?.passed === true, ms: ran?.details?.duration_ms ?? null, counts: counts ?? null })}\n`;
  for await (const { type, data } of source) {
    if (!data?.file) continue;
    const at = seen.get(data.file) ?? {};
    if (type === 'test:summary') at.counts = data.counts;
    // The file's own test, its child process from spawn to exit; a summary times its tests alone, never its imports.
    else if (type === 'test:complete' && data.nesting === 0 && path.resolve(String(data.name)) === data.file) at.ran = data;
    else continue;
    // Either comes first; a file that died before its summary is written at the end, its counts unknown.
    if (at.ran && at.counts) {
      seen.delete(data.file);
      yield line(data.file, at);
    } else seen.set(data.file, at);
  }
  for (const [file, at] of seen) if (at.ran) yield line(file, at);
}
