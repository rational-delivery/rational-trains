// #1655: the smoke's fake mod host.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { sourceAnswer } from '../../ci/test/fixtures/gh-answers.mjs';
import { register } from '../../hooks/trains-status.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { linkOf } from '../../train/ops/hub-address.mjs';
import { starFile, starSource } from '../../train/ops/node/star-source.mjs';
import { check } from '../../train/watch/release-check.mjs';
import { machineRoot } from '../../train/watch/ui-settings.mjs';

const ROOT = systemRoot();
const run = promisify(execFile);
export const HUB_PORT = 47_655;
export const RUNNING = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'), 'utf8')).version;
const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci/test/fixtures/ops/raw.json'), 'utf8'));
const TABLE = Object.freeze(Object.fromEntries(['Box', 'Text', 'Markdown', 'Link', 'Code', 'Button', 'Svg'].map((type) => [type, (props) => ({ type, props })])));
export const nodesOf = (n) => (n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodesOf) : [n, ...nodesOf(n.props?.children)]);
export const textOf = (n) => nodesOf(n).flatMap((x) => [x.props?.text, x.props?.label, typeof x.props?.children === 'string' ? x.props.children : null]).filter((s) => s != null).join('\n');
const ok = (data) => ({ exitCode: 0, stdout: `${JSON.stringify(data)}\n`, stderr: '' });

function mcpOf(seen) {
  const world = structuredClone(raw);
  const call = async (server, name, args = {}) => {
    seen.mcp.push(name);
    const c = world.calls[name];
    const r = c && args.train != null && !('ok' in c) ? c[args.train] : c;
    if (!r?.ok) return { isError: true, content: [{ type: 'text', text: r?.error ?? `no ${name}` }] };
    return { isError: false, content: [{ type: 'text', text: JSON.stringify(r.data) }] };
  };
  return { world, connect: async (key) => ({ isConnected: true, server: `plugin:rational-trains:${key}` }), call };
}

function ghStandIn(dir) {
  const file = path.join(dir, 'gh');
  const log = path.join(dir, 'gh.log');
  fs.writeFileSync(file, `#!${process.execPath}\nconst a = process.argv.slice(2);\nrequire('fs').appendFileSync(${JSON.stringify(log)}, a.join(' ') + '\\n');\nif (a[1].startsWith('repos/')) console.log(${JSON.stringify(sourceAnswer())});\nelse { process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1); }\n`, { mode: 0o755 });
  return { gh: file, asked: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
}

/** Invariant: the hub answers only while its address file is there, and any other address throws. */
function hubFetch(home) {
  return async (url) => {
    const u = new URL(String(url));
    if (u.hostname !== '127.0.0.1' || Number(u.port) !== HUB_PORT) throw new Error(`a network read in the smoke: ${url}`);
    if (!fs.existsSync(path.join(machineRoot(home), 'factory-hub-address.json'))) throw new Error('connection refused');
    const body = u.pathname === '/hub.json' ? { pid: process.pid } : { deployments: [{ id: 'first', state: 'ready', url: '/p/first/' }] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
}

function processOf(world, seen) {
  const releases = { tags: 0 };
  const adapter = { name: 'https://example.test/rt.git', repo: 'acme/rt', pinned: null, tags: async () => ((releases.tags += 1), `abc\trefs/tags/v${RUNNING}\nabc\trefs/tags/v99.0.0\n`), changelog: async () => '## v99.0.0\n- **The smoke walks the plugin UI**\n' };
  const star = starSource({ gh: world.gh.gh, file: starFile(world.home) });
  const scripts = {
    'train/watch/trains-line.mjs': 'spawn',
    'train/watch/ui-settings.mjs': 'spawn',
    'train/ops/hub-address.mjs': (a) => (a[0] === '--start' ? (seen.hubStarts.push(a[1]), null) : linkOf({ home: world.home, deployment: a[1] || null })),
    'train/ops/train-links.mjs': () => ({ deployment: '', checkout: world.product, issue: { url: 'https://github.com/acme/shop/issues/16', why: null }, guard: { url: null, why: 'no board' }, attach: 'tmux -L rt attach -t train-16', attach_why: null }),
    'train/watch/release-check.mjs': () => check({ pluginRoot: ROOT, home: world.home, adapter }),
    'train/ops/node/star-source.mjs': (a) => star.read(a.includes('--now')),
  };
  const answer = async (argv) => {
    if (argv[0] === 'gh') {
      seen.gh.push(argv.join(' '));
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    const script = path.relative(ROOT, argv[1]).split(path.sep).join('/');
    seen.runs.push(script);
    const how = scripts[script];
    if (!how) return { exitCode: 1, stdout: '', stderr: `not in the smoke: ${script}` };
    if (how !== 'spawn') return ok(await how(argv.slice(2)));
    const r = await run(process.execPath, argv.slice(1), { env: { ...process.env, HOME: world.home, USERPROFILE: world.home }, cwd: world.product });
    return { exitCode: 0, stdout: r.stdout, stderr: r.stderr };
  };
  return { releases, run: (argv) => world.track(answer(argv)) };
}

export function host({ store = new Map(), world: given = null } = {}) {
  const seen = { status: [], toasts: [], placed: [], opened: [], gh: [], runs: [], mcp: [], hubStarts: [], every: new Map(), commands: [] };
  const world = given ?? makeWorld();
  const hooks = new Map();
  register((event, ...rest) => hooks.set(`${event}${rest.length > 1 ? JSON.stringify(rest[0]) : ''}`, rest.at(-1)));
  const mcp = mcpOf(seen);
  const proc = processOf(world, seen);
  const panes = [];
  const $ = {
    plugin: { root: ROOT, name: 'rational-trains' },
    process: { run: proc.run },
    session: { cwd: async () => world.product },
    store: { get: async (k) => structuredClone(store.get(k)), set: async (k, v) => void store.set(k, structuredClone(v)), delete: async (k) => void store.delete(k) },
    command: { register: async (c) => void seen.commands.push(c.name) },
    clock: { now: async () => world.now, sleep: async (ms) => void (world.now += ms), every: (ms, fn) => (seen.every.set(ms, [...(seen.every.get(ms) ?? []), fn]), { cancel() {} }) },
    mcp: { connect: mcp.connect, call: mcp.call },
    ui: {
      status: (text) => void seen.status.push(text),
      toast: (text) => void seen.toasts.push(text),
      place: async (p) => (seen.placed.push(p.id), { isPlaced: true, requestId: p.id }),
      open: async (p) => (seen.opened.push(p.id), panes.splice(0, panes.length, { id: p.id, isPlaced: true }), { isPlaced: true }),
      close: async () => undefined,
      panes: async () => panes,
      invalidate() {},
      resolve: () => TABLE,
      log() {},
    },
  };
  const hook = (key) => hooks.get(key);
  const e = { surface: 'terminal', props: { bodyColumns: 120 } };
  return {
    $, seen, world, store, panes, mcp: mcp.world, releases: proc.releases,
    start: (isInteractive = true) => hook('session.start')($, { cwd: world.product, isInteractive }, async () => 'started'),
    command: (name, args = '') => hook(`command.run${JSON.stringify({ command: name })}`)($, { command: name, args }),
    band: (surface = 'terminal') => hook('ui.render{"component":"AbovePrompt"}')($, { ...e, surface }, async () => null),
    pane: (id = 'trains-dispatcher') => hook(`ui.render${JSON.stringify({ component: 'Pane', requestId: id })}`)($, { ...e, requestId: id }),
    card: (n) => hook('ui.render{"component":"Placed"}')($, { ...e, props: { id: `start-${n}`, plugin: 'rational-trains' } }, async () => null),
    tick: (ms) => {
      world.now += ms;
      for (const fn of seen.every.get(ms) ?? []) fn();
    },
  };
}

function makeWorld() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-ui-smoke-'));
  const product = path.join(home, 'shop');
  fs.mkdirSync(path.join(product, '.git'), { recursive: true });
  fs.writeFileSync(path.join(product, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
  const pending = new Set();
  const world = {
    home, product, now: Date.now(), gh: ghStandIn(home),
    track: (p) => (pending.add(p), p.finally(() => pending.delete(p))),
    snap: (status) => fs.writeFileSync(path.join(machineRoot(home), 'snapshot.json'), JSON.stringify({ at: new Date().toISOString(), status: { deployment: { repo: 'acme/shop', system_name: 'Shop' }, waiting: [], dispatch: [], ...status } })),
    settle: async () => {
      for (let quiet = 0; quiet < 3; ) {
        for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
        if (pending.size) await Promise.allSettled([...pending]);
        quiet = pending.size ? 0 : quiet + 1;
      }
    },
    fetch: hubFetch(home),
    done: () => fs.rmSync(home, { recursive: true, force: true }),
  };
  fs.mkdirSync(machineRoot(home), { recursive: true });
  return world;
}
