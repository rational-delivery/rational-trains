// @ts-check
// The status server's settings generations (#2212): the copy's tools in a worker of their own, whose settings, config and
// journal modules load afresh, so a change to the settings is read whole, never beside what a module kept from before.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const UNREAD = "this product's status cannot be read: ";
const MCP_NAME = 'plugin:rational-trains:trains';

/** #2212: one settings generation's tools, in a worker with its own settings, config and journal modules. */
const WORKER = `import { parentPort, workerData } from 'node:worker_threads';
console.log = console.error;
await (async () => {
  const fail = (failed) => parentPort.postMessage({ failed });
  const load = await import(workerData.copy).then((m) => m.statusTools, (e) => fail(e.message));
  if (load === undefined) return;
  if (typeof load !== 'function') return fail(null);
  let tools;
  try { tools = await load(); } catch (e) { return fail(${JSON.stringify(UNREAD)} + e.message); }
  const asked = new Map();
  let next = 0;
  parentPort.on('message', async (m) => {
    if (m.answered) { asked.get(m.answered)?.(m); asked.delete(m.answered); return; }
    const elicit = m.elicit ? (params, ms) => new Promise((ok, no) => { next += 1; asked.set(next, (r) => (r.error ? no(new Error(r.error)) : ok(r.reply))); parentPort.postMessage({ elicit: next, call: m.call, params, ms }); }) : undefined;
    try { parentPort.postMessage({ call: m.call, answer: await tools.call(m.name, m.args, { ...m.asking, ...(elicit && { elicit }) }) }); }
    catch (e) { parentPort.postMessage({ call: m.call, error: String(e?.message ?? e) }); }
  });
  parentPort.postMessage({ ready: tools.list });
})();
`;

/** @typedef {import('./mcp-server.mjs').Tools} Tools */
/** @typedef {import('./mcp-server.mjs').Asking} Asking */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ key: string, ready: Promise<Tools['list']>, ended: () => boolean, hold: () => () => void, call: Tools['call'], retire: () => void }} Generation */

/**
 * The copy's tools in a worker of their own, under the settings of `env` and the files as they are now. A call holds it from the
 * moment it picks it and runs whole in it; retired, it ends once no call holds it. @param {string} copy @param {NodeJS.ProcessEnv} env @param {string} key @returns {Generation}
 */
export function generationOf(copy, env, key) {
  // A data: URL, not eval: the process's --import preloads run in the worker too.
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(WORKER)}`), { env: { ...env }, workerData: { copy: pathToFileURL(copy).href }, stdout: true });
  worker.stdout.pipe(process.stderr);
  /** @type {Map<number, { done: (m: Row) => void, asking: Asking }>} */
  const calls = new Map();
  let [next, holds, retired, ended] = [0, 0, false, false];
  /** @type {(m: Row) => void} */
  let started = () => {};
  const ready = new Promise((resolve, reject) => {
    started = (m) => (m.ready ? resolve(m.ready) : reject(new Error(m.failed ?? `${copy} is older than this status server: update the product's copy`)));
  });
  ready.then(() => idle(), () => worker.terminate());
  const end = (/** @type {string} */ why) => {
    ended = true;
    started({ failed: `${UNREAD}${why}` });
    for (const { done } of calls.values()) done({ error: why });
    calls.clear();
  };
  worker.on('error', (error) => end(error.message));
  worker.on('exit', (code) => end(`its worker stopped (exit ${code})`));
  worker.on('message', (/** @type {Row} */ m) => {
    if ('ready' in m || 'failed' in m) return started(m);
    const held = calls.get(m.call);
    if (!m.elicit) return held?.done(m);
    const elicit = held?.asking.elicit;
    if (!elicit) return worker.postMessage({ answered: m.elicit, error: 'this client cannot ask its person' });
    elicit(m.params, m.ms).then((reply) => worker.postMessage({ answered: m.elicit, reply }), (error) => worker.postMessage({ answered: m.elicit, error: String(error?.message ?? error) }));
  });
  const idle = () => {
    if (calls.size || holds) return;
    worker.unref();
    if (retired) worker.terminate();
  };
  return {
    key,
    ready,
    ended: () => ended,
    hold: () => {
      holds += 1;
      worker.ref();
      let held = true;
      return () => {
        if (held) [held, holds] = [false, holds - 1];
        idle();
      };
    },
    call: (name, args, asking = {}) =>
      new Promise((resolve, reject) => {
        if (ended) return reject(new Error(`${UNREAD}its worker stopped`));
        next += 1;
        const id = next;
        calls.set(id, { asking, done: (m) => { calls.delete(id); idle(); return 'error' in m ? reject(new Error(m.error)) : resolve(m.answer); } });
        worker.ref();
        const { elicit, ...plain } = asking;
        worker.postMessage({ call: id, name, args, asking: plain, elicit: Boolean(elicit) });
      }),
    retire: () => {
      retired = true;
      idle();
    },
  };
}

/** @param {string} copy @returns {string | null} */
const versionBeside = (copy) => {
  try {
    return fs.readFileSync(path.resolve(path.dirname(copy), '..', '..', 'VERSION'), 'utf8').trim() || null;
  } catch {
    return null;
  }
};

/** The line every answer carries while the server's code, `running`, is not its copy's; else null. @param {string} copy @param {string} running @param {boolean} leaves */
export function behindLine(copy, running, leaves) {
  const theirs = versionBeside(copy);
  if (!theirs || running === 'unknown' || theirs === running) return null;
  return `this status server runs ${running}, its copy is ${theirs}: ${leaves ? `it exits once no call is open, and the Factory Center starts it again on ${theirs}` : `reconnect it to load ${theirs} (/mcp, then ${MCP_NAME}, Reconnect)`}`;
}

/** #2093: the copy's settingsHash, its bytes and never its time, so a rewrite of the same bytes is no change: rational-trains.env and the product file, made, changed or removed (#2158). @param {string} root */
export async function settingsStamp(root) {
  const { settingsHash } = await import('../../lib/settings.mjs');
  return settingsHash(root);
}
