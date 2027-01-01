#!/usr/bin/env node
// node train/ops/server.mjs [--product DIR] [--port 8787] [--hub PID]   the Factory Center on http://127.0.0.1:<port>/, read-only (#1260) but for POST /say (#1940), POST /finding (#2207) and POST /upgrade (#2209, its catch-up #2211, the machine's update #2677, a failed one handed to a session #2678)
// Only node: builtins at the top: the product is settled before any setting module loads, as the status server does.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPES = Object.freeze({ '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' });
const QUIET_MS = 300_000;
const REBUILD_MS = 180_000;
const BODY_MAX = 65_536;
const WRITER = path.resolve(HERE, '../snapshot.mjs');

function argsOf(argv) {
  const flags = { '--product': '.', '--port': '8787', '--hub': '' };
  for (let i = 0; i < argv.length; i += 2) {
    if (!Object.hasOwn(flags, argv[i]) || !argv[i + 1]) throw new Error(`usage: node train/ops/server.mjs [--product DIR] [--port N] [--hub PID]; not ${JSON.stringify(argv[i])}`);
    flags[argv[i]] = argv[i + 1];
  }
  const port = Number(flags['--port']);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port is a port number, not ${JSON.stringify(flags['--port'])}`);
  const hub = flags['--hub'] ? Number(flags['--hub']) : null;
  if (hub !== null && !(Number.isInteger(hub) && hub > 0)) throw new Error(`--hub is the hub's process id, not ${JSON.stringify(flags['--hub'])}`);
  let root = path.resolve(flags['--product']);
  while (!fs.existsSync(path.join(root, '.git')) && path.dirname(root) !== root) root = path.dirname(root);
  return { product: fs.existsSync(path.join(root, '.git')) ? root : path.resolve(flags['--product']), port, hub };
}

const log = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const real = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
const holds = (root, dir) => {
  const rel = path.relative(real(root), real(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** A product's own copy serves it, with its own settings, as the status server hands over. */
async function handOver(product) {
  const theirs = [path.join(product, 'rational-trains', 'train', 'ops', 'server.mjs'), path.join(product, 'train', 'ops', 'server.mjs')].find((f) => fs.existsSync(f));
  if (!theirs || real(theirs) === real(fileURLToPath(import.meta.url))) {
    console.error(`${product} holds no copy of Rational Trains with the Factory Center (rational-trains/train/ops/server.mjs): install or update its copy`);
    process.exit(2);
  }
  const child = spawn(process.execPath, [theirs, ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(await new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 1))));
}

let opts;
try {
  opts = argsOf(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const PRODUCT = opts.product;
if (!holds(PRODUCT, path.resolve(HERE, '..', '..'))) await handOver(PRODUCT);
process.env.RT_PRODUCT_ROOT = PRODUCT;
/** #1862: read before the imports, so a copy updated while they load reads as behind, never as current. */
const { codeOf } = await import('./code.mjs');
const LOADED = codeOf(path.resolve(HERE, '..', '..'));
const [{ stateDir }, { loadSettings, settingsHash }, { allViews }, { failPending, mergeHeavy, readTrainQuality, refreshHeavy, refreshQuick }, { mcpClient }, { todoKept, todoRead }, { ours }, { starSource }, { GLOSSARY_URL }, { directionPlaces, readDirection }, { writeNow }, { systemPrefix }, { say, messagesOf }, { ACTIONS, recentOf }, { findingAnswer, firstLine, upgradeRuns }, { ANALYSIS_CLASSES }] = await Promise.all([
  import('../../lib/files.mjs'), import('../../lib/settings.mjs'), import('./core/model.mjs'), import('./core/refresh.mjs'), import('./node/mcp-client.mjs'), import('./core/todo.mjs'), import('./hub.mjs'), import('./node/star-source.mjs'), import('./node/glossary.mjs'), import('../../lib/instructions.mjs'), import('../status/snapshot-now.mjs'), import('../../lib/system-root.mjs'), import('../say.mjs'), import('./core/messages.mjs'), import('./node/posts.mjs'), import('../../lib/seams/validate.mjs'),
]);

let STATE = stateDir();
let SNAPSHOT = path.join(STATE, 'snapshot.json');
let RECORD = path.join(STATE, 'ops-center.json');
/** #2101: todo-list.mjs's mark of a pushed write, train/todo-list.mjs's TODO_WRITTEN. */
const WRITTEN = 'todo-written.json';
/** #2154: every value the settings give, staged whole; null, logged, where any is refused, so none of them changes. */
const readSettings = () => {
  try {
    const settings = loadSettings({ root: PRODUCT, repoRoot: PRODUCT });
    return { todoList: settings.get('todoList') ?? null, places: directionPlaces(settings), state: stateDir() };
  } catch (error) {
    log(`settings: ${error.message}`);
    return null;
  }
};
let { todoList, places } = readSettings() ?? { todoList: null, places: null };
let settingsRead = settingsHash(PRODUCT);
/** #1578: the direction and the principles beside the to-do, read now from the product's checkout; an unread one says why. */
const direction = () => (places ? readDirection(PRODUCT, places) : { error: 'the settings were not read, so neither document was' });
const mcp = mcpClient({ product: PRODUCT, log });
/** #2092: Node's words for an import that failed, as a tool whose folder was removed and made again answers. */
const IMPORT_FAILED = /Cannot find (?:module|package) /;
/** Import failures since the last ok answer; three make `broken`, which /code.json reports and the hub restarts on. */
const imports = { failed: 0, first: null, broken: null };
const watchImports = (name, answer) => {
  if (answer.ok) return Object.assign(imports, { failed: 0, first: null, broken: null });
  if (!IMPORT_FAILED.test(String(answer.error))) return;
  imports.failed += 1;
  imports.first ??= `${name}: ${String(answer.error).split('\n')[0]}`;
  if (imports.failed >= 3 && !imports.broken) log(`the status MCP failed to import ${imports.failed} times in a row: ${(imports.broken = imports.first)}`);
};
const callTool = async (name, args) => {
  const answer = await mcp.call(name, args);
  watchImports(name, answer);
  return answer;
};
const prefix = systemPrefix();
const todo = async () => todoRead(await callTool('todo'), todoList, prefix);
const keepsTodo = (t) => todoKept(t, S.raw?.todo);
const todoStale = () => !S.raw?.todo?.ok || S.raw.todo.destination !== todoList;
const stars = starSource();

const S = { raw: null, payload: null, version: 0, clients: new Set(), job: null, queued: null, last: null, hjob: null, hagain: null, deferred: null, seen: 0, debounce: null, rebuiltAt: 0, rebuildWaits: false, heavyReads: 0, rebuilding: null, snapshot: null, pending: 0, written: 0, wake: null };
const recordRead = () => {
  try {
    return JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  } catch {
    return null;
  }
};
S.raw = recordRead();

const send = (event, data) => {
  for (const res of S.clients) res.write(`event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
};
const keep = () => {
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(RECORD, JSON.stringify(S.raw));
};
const publish = (extra = {}) => {
  if (!S.raw) return;
  S.version += 1;
  S.payload = JSON.stringify({ version: S.version, at: new Date().toISOString(), views: allViews(S.raw), changed: S.raw.changed ?? [], ...extra });
  send('view', S.payload);
};
/** The star never holds a refresh: its read lands on its own, published only when it changed. */
const starRead = (star) => {
  if (!S.raw || JSON.stringify(S.raw.star) === JSON.stringify(star)) return;
  S.raw.star = star;
  S.raw.changed = [];
  keep();
  publish();
};
const keptStar = () => S.raw?.star ?? null;
/** #1862: work a request started and answered before it ends keeps the server busy, so the hub does not restart it meanwhile. */
const tracked = (work) => {
  S.pending += 1;
  return work.finally(() => {
    S.pending -= 1;
  });
};
const journalState = () => (S.hjob ? { busy: true, why: S.hjob.why, started: S.hjob.started, done: S.hjob.done, total: S.hjob.total } : { busy: false });

/** The quick phase runs one at a time; a request during one runs once after it, a full one winning. */
async function run(mode, why) {
  if (S.job) {
    S.queued = S.queued === 'full' || mode === 'full' ? 'full' : 'auto';
    return;
  }
  const snapshot = S.snapshot;
  S.snapshot = null;
  S.job = { mode, why, started: new Date().toISOString(), log: [] };
  send('busy', S.job);
  const t0 = Date.now();
  const seenTodo = S.raw?.todo;
  try {
    void stars.read(mode === 'full').then(starRead);
    const fresh = mode === 'full' || todoStale() ? await todo() : null;
    const next = await refreshQuick(callTool, S.raw, { mode, todo: keepsTodo(fresh) ? null : fresh, log: (l) => S.job.log.push(l) });
    // #2101: a to-do read that landed while this ran (a write's wake) is newer than the one it started from.
    if (S.raw && S.raw.todo !== seenTodo) next.todo = S.raw.todo;
    Object.assign(next, { server: mcp.serverInfo(), product: PRODUCT, system: path.resolve(HERE, '..', '..'), star: keptStar(), glossary: GLOSSARY_URL, direction: direction(), classes: ANALYSIS_CLASSES });
    S.raw = next;
    keep();
    S.last = { ...S.job, ok: true, took_ms: Date.now() - t0, snapshot };
    log(`refresh ${mode} (${why}) in ${S.last.took_ms} ms; moved: ${(next.changed ?? []).join(',') || '-'}`);
    if (next.heavy_due) heavy({ ...next.heavy_due, asked: mode === 'full' }, why);
    publish({ refresh: S.last, journal: journalState() });
  } catch (e) {
    S.last = { ...S.job, ok: false, error: String(e?.message ?? e), took_ms: Date.now() - t0 };
    log(`refresh failed: ${S.last.error}`);
    send('failed', S.last);
  } finally {
    S.job = null;
    const m = S.queued;
    S.queued = null;
    if (m) void run(m, 'queued');
  }
}

const slowest = (took) => [...took].sort((a, b) => b.ms - a.ms).slice(0, 3).map((c) => `${c.call} ${c.ok ? '' : 'ERR '}${c.ms} ms`).join(', ') || '-';

const joined = (a, b) => (a ? { all: a.all || b.all, trains: [...new Set([...a.trains, ...b.trains])], why: 'joined', asked: !!(a.asked || b.asked) } : b);

/** The heavy phase in the background, one at a time; a plan asked for meanwhile joins one more run after it. With no
 * page open it waits, joined, for the next page (#1331: the journal's reads cost while nobody looks); a person's Full runs. */
function heavy(plan, why) {
  if (!S.clients.size && !plan.asked) {
    if (!S.deferred) log(`journal read waits for a page (none open): ${plan.all ? 'all' : `trains ${plan.trains.join(',') || '-'}`}; ${plan.why}`);
    S.deferred = joined(S.deferred, plan);
    return;
  }
  if (S.hjob) {
    S.hagain = joined(S.hagain, plan);
    return;
  }
  const job = { why: plan.why ?? why, started: new Date().toISOString(), log: [], done: 0, total: null };
  S.hjob = job;
  const t0 = Date.now();
  const first = !S.heavyReads++;
  const took = [];
  const progress = ({ done, total }) => {
    Object.assign(job, { done, total });
    if (S.hjob === job) send('journal', journalState());
  };
  const timed = (line, call) => {
    job.log.push(line);
    if (call) took.push(call);
    if (first) log(`journal: ${line}`);
  };
  const onPart = (part) => {
    mergeHeavy(S.raw, part);
    publish({ journal: journalState() });
  };
  void refreshHeavy(callTool, { ...S.raw, heavy_due: plan }, { log: timed, progress, onPart })
    .then((patch) => {
      mergeHeavy(S.raw, patch);
      keep();
      log(`journal read (${plan.all ? 'all' : `trains ${plan.trains.join(',')}`}; ${plan.why}) in ${Date.now() - t0} ms; slowest: ${slowest(took)}`);
      S.hjob = null;
      publish({ refresh: { mode: 'journal', ok: true, took_ms: Date.now() - t0 }, journal: journalState() });
    })
    .catch((e) => {
      log(`journal read failed: ${e?.message ?? e}`);
      failPending(S.raw, `the journal read failed: ${e?.message ?? e}`);
      S.hjob = null;
      publish({ journal: { busy: false, error: String(e?.message ?? e) } });
    })
    .finally(() => {
      const p = S.hagain;
      S.hagain = null;
      if (p) heavy(p, 'joined');
    });
}

const mtime = (file = SNAPSHOT) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const writtenAt = () => mtime(path.join(STATE, WRITTEN));
/** The status server never rebuilds the snapshot (its instructions name `train/snapshot.mjs --now`): an old one is rebuilt
 * here, only while a page is open, since it reads the journal too. */
const rebuild = (why) => {
  if (!S.clients.size) {
    if (!S.rebuildWaits) log(`${why}: rebuilt when a page opens`);
    S.rebuildWaits = true;
    return;
  }
  S.rebuildWaits = false;
  S.rebuiltAt = Date.now();
  log(`${why}: train/snapshot.mjs --now`);
  spawn(process.execPath, [WRITER, '--now'], { cwd: PRODUCT, stdio: 'ignore' }).on('error', (e) => log(`snapshot: ${e.message}`));
};

/** #1846: a person's Refresh waits for the snapshot's writer, so a train moved a moment before reads its new state; one write at a time. */
function rebuildNow(why) {
  if (S.rebuilding) return S.rebuilding;
  S.rebuiltAt = Date.now();
  log(`${why}: train/snapshot.mjs --now, waited for`);
  send('busy', { mode: 'snapshot', why, started: new Date().toISOString() });
  S.rebuilding = writeNow({ writer: WRITER, cwd: PRODUCT, timeout: REBUILD_MS }).then(({ written, said }) => {
    S.rebuilding = null;
    S.seen = mtime();
    clearTimeout(S.debounce);
    if (!written) log(`snapshot not rebuilt: ${said}`);
    return { ok: written, why: said || null };
  });
  return S.rebuilding;
}

/** #2093: with no hub to restart it, a server on its own takes its changed settings itself; an unreadable file changes nothing. */
function settingsMoved() {
  const now = settingsHash(PRODUCT);
  if (now === null || now === settingsRead) return;
  settingsRead = now;
  const file = now.slice(0, now.lastIndexOf(':'));
  const next = readSettings();
  if (!next) return void log(`its settings changed (${file}) and were refused: it keeps the ones it runs on, and reads them again at their next change`);
  log(`its settings changed (${file}): the status MCP restarts, the to-do place and the direction are read again`);
  ({ todoList, places } = next);
  const moved = next.state !== STATE;
  if (moved) {
    STATE = next.state;
    [SNAPSHOT, RECORD] = [path.join(STATE, 'snapshot.json'), path.join(STATE, 'ops-center.json')];
    S.raw = recordRead();
    S.seen = mtime();
    S.written = writtenAt();
    log(`its deployment changed: it reads and keeps ${STATE} now`);
  }
  void tracked(mcp.restart('its settings changed').then(() => (moved ? run('auto', 'its deployment changed') : readTodoNow(true))));
}

/** The factory's own rhythm: its snapshot rewritten; one nobody refreshes for 5 minutes rebuilt, once per 5 minutes. */
function watch() {
  if (!opts.hub) settingsMoved();
  const m = mtime();
  if (m && m !== S.seen) {
    S.seen = m;
    clearTimeout(S.debounce);
    S.debounce = setTimeout(() => void run('auto', 'snapshot changed'), 1500);
  }
  if (m && Date.now() - m > QUIET_MS && Date.now() - S.rebuiltAt > QUIET_MS) rebuild('the snapshot is older than 5 minutes');
  const w = writtenAt();
  if (w && w !== S.written) {
    S.written = w;
    clearTimeout(S.wake);
    S.wake = setTimeout(() => void tracked(readTodoNow(true)), Math.max(0, w + 1500 - Date.now()));
  }
}

/** A person's Refresh: the snapshot rebuilt first; Now then reads everything a person sees, Full the journal's heavy reads too. */
async function now(mode) {
  S.snapshot = await rebuildNow(mode === 'full' ? 'Refresh all' : 'Refresh');
  if (mode !== 'full') {
    const t = await todo();
    if (S.raw && !keepsTodo(t)) S.raw.todo = t;
  }
  await run(mode, mode === 'full' ? 'asked' : 'Now');
}

async function readTodoNow(quiet = false) {
  if (!quiet) send('busy', { mode: 'todo', why: 'the to-do tab', started: new Date().toISOString() });
  const t = await todo();
  if (!S.raw) return;
  if (!keepsTodo(t)) S.raw.todo = t;
  S.raw.direction = direction();
  S.raw.changed = [];
  keep();
  publish({ refresh: { mode: 'todo', ok: t.ok, took_ms: t.ms } });
}

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

function events(req, res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  res.write('retry: 3000\n\n');
  if (S.payload) res.write(`event: view\ndata: ${S.payload}\n\n`);
  if (S.job) res.write(`event: busy\ndata: ${JSON.stringify(S.job)}\n\n`);
  if (S.hjob) res.write(`event: journal\ndata: ${JSON.stringify(journalState())}\n\n`);
  S.clients.add(res);
  if (S.deferred) {
    const p = S.deferred;
    S.deferred = null;
    heavy({ ...p, why: 'a page opened' }, 'a page opened');
  }
  const beat = setInterval(() => res.write(': beat\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(beat);
    S.clients.delete(res);
  });
}

function refreshAsked(url, res) {
  const asked = url.searchParams.get('mode');
  void tracked(asked === 'todo' ? readTodoNow() : now(asked === 'full' ? 'full' : 'auto'));
  json(res, 202, asked === 'todo' ? { mode: 'todo' } : { job: S.job, queued: S.queued });
}

function trainQuality(url, res) {
  const n = Number(url.searchParams.get('train'));
  if (!Number.isInteger(n) || n < 1 || !S.raw) return json(res, 400, { error: 'train is an issue number' });
  void tracked(readTrainQuality(callTool, { calls: {} }, n)).then((q) => {
    for (const k of ['train_quality', 'costs_by_train']) S.raw.calls[k] = { ...(S.raw.calls[k] ?? {}), ...(q.calls[k] ?? {}) };
    keep();
    log(`train quality #${n} read`);
    publish({ refresh: { mode: 'train', ok: true, took_ms: 0 } });
  });
  return json(res, 202, { train: n });
}

/** A JSON body of at most BODY_MAX bytes, or null. */
const bodyOf = (req) =>
  new Promise((resolve) => {
    if (!String(req.headers['content-type']).startsWith('application/json')) {
      req.resume();
      return resolve(null);
    }
    const parts = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size <= BODY_MAX) parts.push(d);
    });
    req.on('end', () => {
      try {
        resolve(size <= BODY_MAX ? JSON.parse(Buffer.concat(parts).toString('utf8')) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });

const fromPage = (req) => {
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(String(req.headers.origin).toLowerCase());
};

/** #1940: the server's one write, the owner's message through say.mjs's say(), from this page's own Origin, never from none. */
async function sayAsked(req, res) {
  if (!fromPage(req)) {
    req.resume();
    return json(res, 403, { refused: "a message is sent from this page's own address only" });
  }
  const body = await bodyOf(req);
  if (typeof body?.text !== 'string' || !Number.isInteger(body?.train)) return json(res, 400, { refused: 'the body is JSON with the train and the text: {"train": N, "text": "…"}' });
  try {
    const said = await say({ train: body.train, text: body.text, source: 'factory-center' });
    if ('refused' in said) return json(res, 409, { refused: said.refused });
    log(`message ${said.id} to #${said.train} put in the inbox; ${said.kicked}`);
    return json(res, 201, { id: said.id, train: said.train });
  } catch (error) {
    return json(res, 500, { refused: `the message was not sent (${firstLine(error)})` });
  }
}

/** #2207: a finding's Close or Reopen, of the finding as the last health read gave it, from this page's own Origin. */
async function findingAsked(req, res) {
  if (!fromPage(req)) {
    req.resume();
    return json(res, 403, { refused: "a finding is closed from this page's own address only" });
  }
  const { status, body } = await findingAnswer(await bodyOf(req), S.raw?.calls?.health, { dir: STATE, log });
  return json(res, status, body);
}

const upgrade = upgradeRuns({ product: PRODUCT, stateDir: () => STATE, hub: opts.hub, log });

async function upgradeAsked(url, res) {
  json(res, 200, await upgrade.view(url.searchParams.has('fresh')));
}

/** #2209: a button of the upgrade screen, from this page's own Origin; the request names a step's id alone, or a deployment's (#2678). */
async function stepAsked(req, res) {
  if (!fromPage(req)) {
    req.resume();
    return json(res, 403, { refused: "a step is run from this page's own address only" });
  }
  const { status, body: answer, after } = await upgrade.asked(await bodyOf(req));
  json(res, status, answer);
  await after();
}

/** #2091: an action's probe through a proxy, on the path and checks the action takes; it changes nothing. */
function canPost(req, url, res) {
  req.resume();
  const action = url.searchParams.get('action') ?? '';
  if (!Object.hasOwn(ACTIONS, action)) return json(res, 400, { error: `action is one of ${Object.keys(ACTIONS).join(', ')}` });
  if (['say', 'finding', 'upgrade'].includes(action) && !fromPage(req)) return json(res, 403, { refused: "this action is taken from this page's own address only" });
  res.writeHead(204, { 'cache-control': 'no-store' });
  return res.end();
}

const refusedSaid = new Set();
/** #2091: the page's word on the POSTs its proxy refuses, which never reach this server: its log is their record. */
function refusedPosts(url, res) {
  const actions = (url.searchParams.get('actions') ?? '').split(',');
  const status = Number(url.searchParams.get('status'));
  if (!actions.every((a) => Object.hasOwn(ACTIONS, a)) || !Number.isInteger(status) || status < 0 || status > 599) return json(res, 400, { error: `actions are of ${Object.keys(ACTIONS).join(', ')}, status an HTTP status` });
  const line = `the page is served behind a proxy that refuses POST for ${actions.join(', ')} (${status >= 100 ? `HTTP ${status}` : 'a redirect, or no answer'})`;
  if (!refusedSaid.has(line)) log(line);
  refusedSaid.add(line);
  res.writeHead(204, { 'cache-control': 'no-store' });
  return res.end();
}

/** A train's messages with their receipts, through say.mjs --status's reader; `?recent`, every train's last day of conversations (#2273). */
async function messagesAsked(url, res) {
  if (url.searchParams.has('recent')) {
    try {
      return json(res, 200, { messages: recentOf(await messagesOf({})) });
    } catch (error) {
      return json(res, 503, { error: firstLine(error) });
    }
  }
  const n = Number(url.searchParams.get('train'));
  if (!Number.isInteger(n) || n < 1) return json(res, 400, { error: 'train is an issue number' });
  try {
    return json(res, 200, { train: n, messages: await messagesOf({ train: n }) });
  } catch (error) {
    return json(res, 503, { error: firstLine(error) });
  }
}

/** The page and the core it imports, nothing else of this folder. */
function file(url, res) {
  const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (name !== 'index.html' && !/^core\/[a-z-]+\.mjs$/.test(name)) {
    res.writeHead(404);
    return res.end('not here');
  }
  fs.readFile(path.join(HERE, name), (err, buf) => {
    if (err) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(name)], 'cache-control': 'no-store' });
    return res.end(buf);
  });
}

const ROUTES = new Map(Object.entries({
  'GET /events': (req, res) => events(req, res),
  'POST /refresh': (req, res, url) => refreshAsked(url, res),
  'GET /refresh': (req, res) => json(res, 200, { job: S.job, last: S.last, journal: S.hjob ? { ...journalState(), log: S.hjob.log } : journalState() }),
  'POST /train-quality': (req, res, url) => trainQuality(url, res),
  'POST /say': (req, res) => void tracked(sayAsked(req, res)),
  'POST /finding': (req, res) => void tracked(findingAsked(req, res)),
  'POST /can-post': (req, res, url) => canPost(req, url, res),
  'GET /refused-posts': (req, res, url) => refusedPosts(url, res),
  'GET /messages.json': (req, res, url) => void tracked(messagesAsked(url, res)),
  'GET /upgrade.json': (req, res, url) => void tracked(upgradeAsked(url, res)),
  'POST /upgrade': (req, res) => void tracked(stepAsked(req, res)),
  'GET /view.json': (req, res) => (S.payload ? json(res, 200, S.payload) : json(res, 503, { error: 'no data yet' })),
  'GET /code.json': (req, res) => json(res, 200, { ...LOADED, busy: Boolean(S.job || S.rebuilding || S.hjob || S.pending || upgrade.up.running), broken: imports.broken, copy: codeOf(path.resolve(HERE, '..', '..')) }),
}));

const server = http.createServer((req, res) => {
  if (!ours(req, /** @type {import('node:net').AddressInfo} */ (server.address()).port)) {
    res.writeHead(403);
    return res.end();
  }
  const url = new URL(req.url, 'http://127.0.0.1');
  const route = ROUTES.get(`${req.method} ${url.pathname}`);
  if (route) route(req, res, url);
  else file(url, res);
});
server.listen(opts.port, '127.0.0.1', () => {
  const at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/`;
  log(`Factory Center on ${at} (product ${PRODUCT}, watching ${SNAPSHOT})`);
  S.seen = mtime();
  S.written = writtenAt();
  if (S.raw) publish();
  void run('auto', 'start');
});

setInterval(watch, 3000).unref();
setInterval(() => void run('auto', 'heavy reads ageing'), 10 * 60 * 1000).unref();
setInterval(() => void tracked(readTodoNow(true)), 5 * 60 * 1000).unref();
const stop = () => {
  mcp.stop();
  process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
/** A hub's child ends with its hub, however the hub ended (#1416). */
if (opts.hub) setInterval(() => {
  try {
    process.kill(/** @type {number} */ (opts.hub), 0);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ESRCH') return;
    log(`the hub (${opts.hub}) is gone: stopping`);
    stop();
  }
}, 3000).unref();
