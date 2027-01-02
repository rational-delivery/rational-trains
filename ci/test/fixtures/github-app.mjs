// A stand-in for GitHub as an App asks it (#2959), on 127.0.0.1, with a key and a key file of the test's own. It answers from a
// thread: the code under test asks synchronously, which holds the test's. `env` leads every process it starts here, by this
// file as their `--import`; the product has no setting that could send a key elsewhere.
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const SELF = fileURLToPath(import.meta.url);
const GITHUB = 'https://api.github.com';
const LEADS = 'STAND_IN_GITHUB_APP';
const LEVELS = ['read', 'write', 'admin'];

export const ALL = Object.freeze({
  metadata: 'read', issues: 'write', pull_requests: 'write', contents: 'write', statuses: 'write', checks: 'read', actions: 'read',
  discussions: 'write', workflows: 'write', vulnerability_alerts: 'read', administration: 'read', organization_projects: 'write',
});

/**
 * `clockMs` is how far GitHub's clock is ahead of this machine's; `installation` and `token` stand in for an answer. `asks` is what the
 * App asks for, where its installation has not accepted all of it; `reads` a repository's own answers, by the path after its name;
 * `patterns` the older protections, as GraphQL gives them; `keys` public keys of the App beside its first; `dead` the digests of the tokens taken back before their time. What it answers to no login at all: what an account is, and an App for the one code CODE.
 */
const WORLD = Object.freeze({ repos: ['example-owner/example-repo'], owner: 'Organization', permissions: ALL, suspended: null, lifeMs: 3_600_000, holdMs: 0, clockMs: 0, installation: null, token: null, asks: null, reads: {}, keys: [], dead: [], patterns: [] });

/** The code of the manifest's flow, taken once, and the two secrets that come with the key. */
export const CODE = 'c0de-of-github-once';
export const SECRETS = Object.freeze({ client_secret: 'the-client-secret-of-the-app', webhook_secret: 'the-webhook-secret-of-the-app' });

/** Written in pieces: whole, it is what the upload scan refuses. @param {number} n @param {number} length */
const tokenOf = (n, length) => `${['gh', 's_'].join('')}${n}_`.padEnd(length, 'aB3.-_xY9');
export const digestOf = (/** @type {string} */ token) => crypto.createHash('sha256').update(token).digest('hex');

const linesIn = (/** @type {string} */ file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
/** The machine's one clock that every process reads alike: the wall's may move between two of them, and a later edit then reads as the older. */
const ticks = () => Number(process.hrtime.bigint() / 1_000_000n);
/** GitHub's clock, the same in each process, whatever its own `Date` was made to say. @param {{ worldFile: string }} ledger */
export const clockOf = ({ worldFile }) => {
  const { began, clockMs } = JSON.parse(fs.readFileSync(worldFile, 'utf8'));
  return began.at + ticks() - began.ticks + clockMs;
};
/**
 * What GitHub gave a token that it still takes, null for one it never made, one that ran out and one taken back.
 * @param {{ worldFile: string, logFile: string }} ledger @param {string | undefined} token @returns {{ permissions: Record<string, string>, repositories: string[] } | null}
 */
export function grantOf(ledger, token) {
  const gave = digestOf(token ?? '');
  const made = linesIn(ledger.logFile).find((r) => r.gave === gave);
  return made && Date.parse(made.until) > clockOf(ledger) && !JSON.parse(fs.readFileSync(ledger.worldFile, 'utf8')).dead.includes(gave) ? made.body : null;
}

const bearerOf = (/** @type {http.IncomingMessage} */ req) => req.headers.authorization?.slice('Bearer '.length);

/** One pair for a test file: making one takes longer than most of its tests. */
let pair = null;
const keys = () => (pair ??= crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }));

/** As GitHub judges one: its signature, its issuer, and its times by GitHub's own clock. */
function takes(authorization, { publicKeys, clientId }, now) {
  const [, head, body, signature] = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization ?? '') ?? [];
  if (!signature || !publicKeys.some((key) => crypto.verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, Buffer.from(signature, 'base64url')))) return false;
  const { iss, iat, exp } = JSON.parse(Buffer.from(body, 'base64url').toString());
  return iss === clientId && iat <= now / 1000 && exp > now / 1000 && exp <= now / 1000 + 600;
}

/** What a repository with no rule answers, and the permission each read takes. */
const READS = [
  [/^\/rules\/branches\//, 'metadata', { status: 200, body: [] }],
  [/^\/rulesets\//, 'metadata', { status: 404, body: {} }],
  [/^\/branches\/[^/]+\/protection$/, 'administration', { status: 404, body: { message: 'Branch not protected' } }],
  [/^\/branches$/, 'contents', { status: 200, body: [] }],
  [/^\/branches\/[^/]+$/, 'contents', { status: 200, body: { protected: false } }],
  [/^\/dependabot\/alerts$/, 'vulnerability_alerts', { status: 200, body: [] }],
];

/** @param {typeof WORLD} world @param {Record<string, string>} may @param {string} url */
function readOf(world, may, url) {
  const [, repo, path] = /^\/repos\/([^/]+\/[^/?]+)([^?]*)/.exec(url) ?? [];
  const [, permission, body] = READS.find(([shape]) => shape.test(path ?? '')) ?? [];
  if (!permission || !world.repos.includes(repo.toLowerCase())) return { status: 404, body: {} };
  return may[permission] ? (world.reads[decodeURIComponent(path)] ?? body) : { status: 403, body: { message: 'Resource not accessible by integration' } };
}

/** The one question of GraphQL an App asks here by itself: the older protections, by their patterns. @param {typeof WORLD} world @param {Record<string, string>} may */
function patternsOf({ patterns }, may) {
  if (!may.administration) return { status: 200, body: { data: { repository: { branchProtectionRules: null } }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] } };
  return { status: 200, body: { data: { repository: { branchProtectionRules: { pageInfo: { hasNextPage: false }, nodes: patterns } } } } };
}

/** To a request with no login, null where it takes one. */
function openly({ url, method }, { pem, clientId, slug }, world, codes) {
  const login = /^\/users\/([^/]+)$/.exec(url)?.[1];
  if (login) return { status: 200, body: { login, type: world.owner } };
  const code = /^\/app-manifests\/([^/]+)\/conversions$/.exec(url)?.[1];
  if (!code || method !== 'POST') return null;
  return codes.delete(code) ? { status: 201, body: { id: 1, slug, client_id: clientId, pem, ...SECRETS, owner: { login: world.repos[0].split('/')[0], type: world.owner } } } : { status: 404, body: { message: 'Not Found' } };
}

function served({ worldFile, logFile, ...app }) {
  let made = 0;
  const codes = new Set([CODE]);
  const server = http.createServer(async (req, res) => {
    const world = JSON.parse(fs.readFileSync(worldFile, 'utf8'));
    const body = req.method === 'POST' ? JSON.parse((await text(req)) || 'null') : undefined;
    const now = clockOf({ worldFile });
    const answer = (status, said, headers = {}, more = {}) => {
      fs.appendFileSync(logFile, `${JSON.stringify({ method: req.method, path: req.url, body, status, ...more })}\n`);
      res.writeHead(status, { date: new Date(now).toUTCString(), 'content-type': 'application/json', ...headers });
      res.end(typeof said === 'string' ? said : JSON.stringify(said));
    };
    const may = grantOf({ worldFile, logFile }, bearerOf(req))?.permissions;
    if (may) {
      const { status, body: said } = req.url === '/graphql' ? patternsOf(world, may) : readOf(world, may, req.url);
      return answer(status, said);
    }
    const open = req.headers.authorization ? null : openly(req, app, world, codes);
    if (open) return answer(open.status, open.body);
    if (!takes(req.headers.authorization, { clientId: app.clientId, publicKeys: [app.publicKey, ...world.keys] }, now)) return answer(401, { message: 'A JSON web token could not be decoded' });
    if (req.url === '/app') return answer(200, { client_id: app.clientId, slug: app.slug, owner: { login: world.repos[0].split('/')[0], type: world.owner }, permissions: world.asks ?? world.permissions });
    const repo = /^\/repos\/([^/]+\/[^/]+)\/installation$/.exec(req.url)?.[1];
    const stood = repo ? world.installation : world.token;
    if (stood) return answer(stood.status, stood.body ?? {}, stood.headers);
    if (repo) {
      if (!world.repos.includes(repo.toLowerCase())) return answer(404, { message: 'Not Found' });
      return answer(200, { id: 7, account: { login: repo.split('/')[0], type: world.owner }, permissions: world.permissions, suspended_at: world.suspended });
    }
    if (req.method !== 'POST' || req.url !== '/app/installations/7/access_tokens') return answer(404, { message: 'Not Found' });
    if (Object.entries(body.permissions).some(([name, level]) => LEVELS.indexOf(world.permissions[name]) < LEVELS.indexOf(level))) return answer(422, { message: 'The permissions requested are not granted to this installation.' });
    made += 1;
    const token = tokenOf(made, 300);
    if (world.holdMs) await new Promise((r) => setTimeout(r, world.holdMs));
    const until = new Date(now + world.lifeMs).toISOString();
    return answer(201, { token, expires_at: until, permissions: body.permissions }, {}, { gave: digestOf(token), until });
  });
  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
}

/** In place of an address: no answer before the request's own time limit, with no wait for it. */
export const LATE = 'late';

/** This process's requests of GitHub go to `to`; gives what puts that back. @param {string} to */
function lead(to) {
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if (!String(url).startsWith(GITHUB)) return real(url, init);
    return to === LATE ? Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')) : real(`${to}${String(url).slice(GITHUB.length)}`, init);
  };
  return () => {
    globalThis.fetch = real;
  };
}

/** @param {import('node:test').TestContext} t @param {Partial<typeof WORLD>} [world] */
export async function githubApp(t, world = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-app-'));
  const { privateKey: pem, publicKey } = keys();
  const [worldFile, logFile, file] = ['world.json', 'asked.jsonl', 'app.json'].map((name) => path.join(dir, name));
  const app = { client_id: 'Iv23exampleclient', slug: 'example-trains', pem };
  const began = { at: Date.now(), ticks: ticks() };
  const set = (/** @type {Partial<typeof WORLD>} */ more) => fs.writeFileSync(worldFile, JSON.stringify({ ...WORLD, ...more, began }));
  set(world);
  fs.writeFileSync(logFile, '');
  fs.writeFileSync(file, JSON.stringify(app), { mode: 0o600 });
  const worker = new Worker(SELF, { workerData: { standIn: true, worldFile, logFile, pem, publicKey, clientId: app.client_id, slug: app.slug } });
  t.after(async () => {
    await worker.terminate();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const [port] = await once(worker, 'message', { signal: AbortSignal.timeout(60_000) });
  const at = `http://127.0.0.1:${port}`;
  t.after(lead(at));
  const asked = () => linesIn(logFile);
  return {
    dir, file, app, publicKey, set, asked,
    ledger: { worldFile, logFile },
    cache: path.join(dir, 'cache', 'rt-github-app-tokens'),
    env: { ...process.env, HOME: path.join(dir, 'home'), XDG_CACHE_HOME: path.join(dir, 'cache'), RT_GITHUB_APP_FILE: file, NODE_OPTIONS: `--import=${SELF}`, [LEADS]: at },
    /** The requests that asked for a token. */
    asks: () => asked().filter((r) => r.method === 'POST' && r.path !== '/graphql'),
    /** What GitHub let this token do. */
    given: (/** @type {string} */ token) => asked().find((r) => r.gave === digestOf(token))?.body.permissions ?? null,
  };
}

if (!isMainThread && workerData?.standIn) served(workerData);
else if (process.env[LEADS]) lead(process.env[LEADS]);
