// github.com as git reaches it (#2961): a proxy on 127.0.0.1 that answers each connection to it itself, over TLS with a
// certificate of its own, and serves bare repositories to whoever signs in. It keeps who did, and for what. It answers from a
// thread, since the code under test runs git synchronously; every other host is refused, so nothing leaves the machine.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

import { grantOf } from './github-app.mjs';

const SELF = fileURLToPath(import.meta.url);

/** One DER element: its tag, its length, its content. @param {number} tag @param {...Buffer} parts */
function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

/** A certificate signed by its own key: node makes none, and git is told to check none. */
function selfSigned() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sha256WithRsa = der(0x30, Buffer.from('06092a864886f70d01010b0500', 'hex'));
  const name = der(0x30, der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('github.com')))));
  const dates = der(0x30, der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('491231235959Z')));
  const body = der(0x30, der(0x02, Buffer.from([1])), sha256WithRsa, name, dates, name, publicKey.export({ type: 'spki', format: 'der' }));
  const signed = der(0x30, body, sha256WithRsa, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${signed.toString('base64')}\n-----END CERTIFICATE-----\n` };
}

/** git's own server program, its answer's headers read off the front. */
async function backend(req, res, { root, url, user, more }) {
  const env = {
    PATH: process.env.PATH, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: user, REQUEST_METHOD: req.method, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1),
    CONTENT_TYPE: req.headers['content-type'] ?? '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '', GIT_PROTOCOL: req.headers['git-protocol'] ?? '', ...more,
  };
  const child = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  // It answers a request with no body without reading, and may have ended before this is written: its answer stands.
  child.stdin.on('error', () => {});
  child.stdin.end(await buffer(req));
  const out = await buffer(child.stdout);
  const end = out.indexOf('\r\n\r\n');
  const headers = Object.fromEntries(out.subarray(0, end).toString().split('\r\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]));
  const { Status: status = '200', ...rest } = headers;
  res.writeHead(parseInt(status, 10), rest);
  res.end(out.subarray(end + 4));
}

/** What the App's stand-in lets a token do here: its repository alone, read or written as git asks, null for none. @param {object | null} ledger @param {{ repo: string, password: string, pushes: boolean }} o */
function allowed(ledger, { repo, password, pushes }) {
  const grant = grantOf(ledger, password);
  const level = grant?.repositories.includes(repo?.split('/')[1].replace(/\.git$/, '')) ? grant.permissions.contents : undefined;
  return level === 'write' || (level === 'read' && !pushes) ? { MAY_WORKFLOWS: grant.permissions.workflows ?? '' } : null;
}

function served({ root, logFile, deadFile, host, ledger }) {
  const site = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'https://github.com');
    const [user, password] = Buffer.from(/^basic (.*)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '', 'base64').toString().split(':');
    const [, repo, service] = /^\/(.+?)\/(?:info\/refs|git-(?:upload|receive)-pack)$/.exec(url.pathname) ?? [];
    const pushes = url.pathname.endsWith('git-receive-pack') || url.searchParams.get('service') === 'git-receive-pack';
    const more = ledger && password ? allowed(ledger, { repo, password, pushes }) : {};
    const taken = Boolean(password && more) && !fs.readFileSync(deadFile, 'utf8').split('\n').includes(password);
    if (password) fs.appendFileSync(logFile, `${JSON.stringify({ repo: repo ?? service ?? url.pathname, does: pushes ? 'push' : 'fetch', user, password, taken })}\n`);
    if (taken) return backend(req, res, { root, url, user, more });
    res.writeHead(401, { 'www-authenticate': 'Basic realm="GitHub"' });
    res.end();
  });
  const context = tls.createSecureContext(selfSigned());
  const proxy = http.createServer((_, res) => res.writeHead(403).end());
  proxy.on('connect', (req, socket) => {
    socket.on('error', () => socket.destroy());
    if (req.url !== `${host}:443`) {
      fs.appendFileSync(logFile, `${JSON.stringify({ elsewhere: req.url })}\n`);
      return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }
    socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
    const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: context });
    secure.on('error', () => socket.destroy());
    site.emit('connection', secure);
  });
  proxy.listen(0, '127.0.0.1', () => parentPort.postMessage(proxy.address().port));
}

/**
 * `repo` as a private repository there, or on another `host`, one commit on main. `config` is what leads a machine's git to it: lines for a HOME's
 * .gitconfig. `signedIn` is each request that came with a password, `dead` takes one back.
 * With the App's `ledger` a password is a token that stand-in gave, for the repository and the rights it was given and until it runs out;
 * a hook of the repository's reads in MAY_WORKFLOWS what it may do to a workflow.
 * @param {import('node:test').TestContext} t @param {{ repo: string, host?: string, ledger?: { worldFile: string, logFile: string } }} o
 */
export async function privateRemote(t, { repo, host = 'github.com', ledger }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'private-remote-'));
  const [root, logFile, deadFile] = ['repos', 'signed-in.jsonl', 'dead'].map((name) => path.join(dir, name));
  for (const file of [logFile, deadFile]) fs.writeFileSync(file, '');
  const bare = path.join(root, `${repo}.git`);
  const worker = new Worker(SELF, { workerData: { privateRemote: true, root, logFile, deadFile, host, ledger } });
  t.after(async () => {
    await worker.terminate();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const [port] = await once(worker, 'message', { signal: AbortSignal.timeout(60_000) });
  const said = () => fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return {
    dir, bare,
    config: `[http]\n\tproxy = http://127.0.0.1:${port}\n\tsslVerify = false\n`,
    signedIn: () => said().filter((r) => r.user),
    elsewhere: () => said().filter((r) => r.elsewhere),
    forget: () => fs.writeFileSync(logFile, ''),
    dead: (/** @type {string} */ password) => fs.appendFileSync(deadFile, `${password}\n`),
  };
}

if (!isMainThread && workerData?.privateRemote) served(workerData);
