// @ts-check
// The requests behind a Codex run's usage (#2594). `codex exec --json` gives one total a turn (`turn.completed`), and a
// long-context price is each request's own: only the session file Codex keeps on this machine records every request.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** @typedef {{ input: number, cached: number, cacheWrite: number, output: number }} Usage */

/** @param {Record<string, number> | null | undefined} u a usage object as Codex writes it @returns {Usage} */
export const usageOf = (u) => ({ input: u?.input_tokens ?? 0, cached: u?.cached_input_tokens ?? 0, cacheWrite: u?.cache_write_input_tokens ?? 0, output: u?.output_tokens ?? 0 });
/** @param {Usage[]} list @returns {Usage} */
export const totalOf = (list) => list.reduce((a, b) => ({ input: a.input + b.input, cached: a.cached + b.cached, cacheWrite: a.cacheWrite + b.cacheWrite, output: a.output + b.output }), usageOf(null));

/** The objects of the JSON lines that hold `word`. @param {string} text @param {string} word @returns {any[]} */
const linesWith = (text, word) =>
  text.split('\n').filter((l) => l.includes(word)).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });

/** @param {string} thread @param {NodeJS.ProcessEnv} env @returns {string | null} */
function sessionText(thread, env) {
  const dir = path.join(env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex'), 'sessions');
  try {
    const file = fs.readdirSync(dir, { recursive: true }).map(String).find((f) => f.endsWith(`-${thread}.jsonl`));
    return file ? fs.readFileSync(path.join(dir, file), 'utf8') : null;
  } catch {
    return null;
  }
}

/**
 * Each request of the run whose stream this is, or null: no session file, or one whose requests do not add up to the
 * stream's own total, which then says nothing of their sizes.
 * @param {string} stdout @param {Usage} total @param {NodeJS.ProcessEnv} [env] the run's, where CODEX_HOME may be its own
 * @returns {Usage[] | null}
 */
export function requestsOf(stdout, total, env = process.env) {
  const thread = linesWith(String(stdout ?? ''), '"thread.started"').find((e) => e?.type === 'thread.started')?.thread_id;
  if (!/^[0-9a-f-]{36}$/.test(String(thread))) return null;
  const records = linesWith(sessionText(thread, env) ?? '', '"token_usage_record"').filter((e) => e?.type === 'token_usage_record' && e.payload?.usage);
  const requests = [...new Map(records.map((e, i) => [e.payload.response_id ?? i, usageOf(e.payload.usage)])).values()];
  const sum = totalOf(requests);
  return requests.length && /** @type {(keyof Usage)[]} */ (Object.keys(sum)).every((k) => sum[k] === total[k]) ? requests : null;
}
