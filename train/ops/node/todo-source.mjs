// A Discussion's to-do list, read-only through its tracker, for the one place reader (readPlace, train/todo-list.mjs) the CLI and the status MCP share.
// node todo-source.mjs <{ owner, repo, number, url, tool }>: that one read, its answer or why there is none as JSON.
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { portsOf, productHost, valueOf } from '../../../lib/code-host/hosts.mjs';
import { isMainModule } from '../../../lib/settings.mjs';

export const NOT_SET = 'no to-do list is set for this deployment: RT_TODO_LIST names one';
const GIT_ELSEWHERE = 'a list in git is read by train/todo-list.mjs (readPlace), never through gh';

/** RT_TODO_LIST's Discussion, as the settings loader validated it; null for unset, none or a git place. @param {string | null | undefined} value */
export function todoPlace(value) {
  if (!value || value === 'none' || value.startsWith('git ')) return null;
  const [owner, repo, kind, number] = new URL(value).pathname.slice(1).split('/');
  return kind === 'discussions' ? { owner, repo, number: Number(number), url: value } : null;
}

const LIMITS = Object.freeze({ encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
/** Shorter than the whole read's, so that one that is late is said as such. */
const CALL_MS = 45_000;

/** The tracker's read through the host's runner, with no wait at a limit: the caller's own time is shorter. A call the host refused is why there is no discussion, where the tracker reads a 404 as none. @param {{ owner: string, repo: string, number: number, url: string, tool?: string }} place */
function discussionOf({ owner, repo, number, url, tool }) {
  const ref = { host: new URL(url).host, owner, name: repo };
  const own = tool ? { run: (/** @type {string} */ _, /** @type {string[]} */ args, /** @type {object} */ o) => execFileSync(tool, args, o) } : {};
  const { runner } = productHost(ref);
  let refused;
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {object | undefined} */ opts) => {
    try {
      return runner(args, input, { ...opts, ...own, timeout: CALL_MS, waits: [] });
    } catch (error) {
      refused = error;
      throw error;
    }
  };
  const found = valueOf(portsOf(ref, { gh }).tracker.discussion(number));
  if (!found && refused) throw refused;
  return found;
}

/** In a process of its own (#2960): the runner holds the one that calls it, and the status server answers others meanwhile. @param {{ owner: string, repo: string, number: number, url: string }} place @param {string} [tool] */
async function discussionAt(place, tool) {
  const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify({ ...place, tool })], LIMITS);
  const { data, error } = JSON.parse(stdout);
  if (error) throw new Error(error);
  return data;
}

/**
 * @param {string | null | undefined} destination RT_TODO_LIST's value
 * @param {{ gh?: string }} [o] the host's own tool in another place
 * @returns {Promise<{ ok: boolean, destination: string | null, source?: string, data?: any, error?: string, ms: number, read_at: string }>}
 */
export async function readTodo(destination, { gh } = {}) {
  const place = todoPlace(destination);
  const t0 = Date.now();
  const done = (r) => ({ destination: destination ?? null, ...r, ms: Date.now() - t0, read_at: new Date().toISOString() });
  if (!place) return done({ ok: false, error: destination?.startsWith('git ') ? GIT_ELSEWHERE : NOT_SET });
  try {
    const d = await discussionAt(place, gh);
    return done(d ? { ok: true, source: 'a GitHub Discussion', data: d } : { ok: false, error: 'no discussion in the answer' });
  } catch (error) {
    return done({ ok: false, error: String(error.stderr || error.message).slice(0, 300) });
  }
}

if (isMainModule(import.meta.url)) {
  let said;
  try {
    said = { data: discussionOf(JSON.parse(process.argv[2])) };
  } catch (/** @type {any} */ error) {
    said = { error: String(error.stderr || error.message) };
  }
  process.stdout.write(JSON.stringify(said));
}
