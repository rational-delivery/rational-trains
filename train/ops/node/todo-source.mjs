// A Discussion's to-do list, read-only through its tracker, for the one place reader (readPlace, train/todo-list.mjs) the CLI and the status MCP share.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { portsOf, productHost, valueOf } from '../../../lib/code-host/hosts.mjs';

export const NOT_SET = 'no to-do list is set for this deployment: RT_TODO_LIST names one';
const GIT_ELSEWHERE = 'a list in git is read by train/todo-list.mjs (readPlace), never through gh';

/** RT_TODO_LIST's Discussion, as the settings loader validated it; null for unset, none or a git place. @param {string | null | undefined} value */
export function todoPlace(value) {
  if (!value || value === 'none' || value.startsWith('git ')) return null;
  const [owner, repo, kind, number] = new URL(value).pathname.slice(1).split('/');
  return kind === 'discussions' ? { owner, repo, number: Number(number), url: value } : null;
}

const LIMITS = Object.freeze({ encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });

/**
 * The tracker's read with its one call made apart: a port answers at once, and the status server answers others meanwhile.
 * @param {{ owner: string, repo: string, number: number, url: string }} place @param {string} [tool]
 */
async function discussionAt({ owner, repo, number, url }, tool) {
  const ref = { host: new URL(url).host, owner, name: repo };
  /** @type {string[]} */
  let call = [];
  const read = (/** @type {(args: string[]) => string} */ gh) => portsOf(ref, { gh }).tracker.discussion(number);
  read((args) => {
    call = args;
    throw new Error('asked below');
  });
  const { stdout } = await promisify(execFile)(tool ?? productHost(ref).needs.tools[0], call, LIMITS);
  return valueOf(read(() => String(stdout)));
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
