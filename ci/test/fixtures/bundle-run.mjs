// A run elsewhere's world (#2226, #2227): the deployment's store behind a signer, a product's bundle from a checkout
// removed once packed, a read-only image root and the bootstrap started as the Job would.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './product.mjs';
import { bootstrapCommand, testEnvironment } from '../../../lib/test-executor/bundle.mjs';

const made = [];
export const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const SECRET = crypto.randomBytes(16).toString('hex');
const hmac = (method, key, expires) => crypto.createHmac('sha256', SECRET).update(`${method}\n${key}\n${expires}`).digest('hex');
export const asked = [];
const objects = new Map();
const store = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://store');
  const key = decodeURIComponent(url.pathname.slice(1));
  const [m, e, s] = ['m', 'e', 's'].map((p) => url.searchParams.get(p) ?? '');
  asked.push(`${req.method} ${key}`);
  if (m !== req.method || s !== hmac(m, key, e) || Number(e) < Date.now() / 1000) return void res.writeHead(403).end();
  if (req.method === 'GET') return void (objects.has(key) ? res.writeHead(200).end(objects.get(key)) : res.writeHead(404).end());
  const body = [];
  req.on('data', (c) => body.push(c));
  req.on('end', () => (objects.set(key, Buffer.concat(body)), res.writeHead(200).end()));
});
store.keepAliveTimeout = 0; // #2631: an idle connection closed under the caller's next request is its ECONNRESET
await new Promise((resolve) => store.listen(0, '127.0.0.1', () => resolve(undefined)));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (store.address()).port}`;

export function cleanUp() {
  store.close();
  for (const dir of made) {
    if (fs.existsSync(path.join(dir, 'app'))) fs.chmodSync(path.join(dir, 'app'), 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const bin = tmp('rt-2226-bin-');
const SIGNER_FILE = path.join(bin, 'signer.mjs');
fs.writeFileSync(SIGNER_FILE, `import crypto from 'node:crypto';
const [method, key, seconds] = process.argv.slice(2);
const e = Math.floor(Date.now() / 1000) + Number(seconds);
const s = crypto.createHmac('sha256', '${SECRET}').update(method + '\\n' + key + '\\n' + e).digest('hex');
console.log('${base}/' + encodeURIComponent(key) + '?m=' + method + '&e=' + e + '&s=' + s);
`);
export const SIGNER = `cmd:node ${SIGNER_FILE}`;

const SUITE = `import fs from 'node:fs';
const value = /^EXAMPLE_KEY=(.*)$/m.exec(fs.existsSync('.env') ? fs.readFileSync('.env', 'utf8') : '')?.[1];
console.log('suite EXAMPLE_KEY: ' + (value ?? 'none'));
console.log('suite node_modules: ' + fs.realpathSync('node_modules'));
const environs = [];
for (let pid = process.pid; pid > 1 && fs.existsSync('/proc/' + pid); pid = Number(fs.readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ')[1].split(' ')[1])) {
  try { environs.push(fs.readFileSync('/proc/' + pid + '/environ', 'utf8')); } catch {}
}
console.log('suite handles: ' + (environs.some((e) => /(^|\0)(RUN_SOURCE_GET|RUN_REPORT_PUT)=/.test(e)) || process.env.RUN_SOURCE_GET || process.env.RUN_REPORT_PUT ? 'seen' : 'none'));
const failed = value === 'example-value' ? 0 : 1;
const status = failed ? 'failed' : 'passed';
const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
fs.writeFileSync(out, JSON.stringify({ numTotalTests: 1, numPassedTests: 1 - failed, numFailedTests: failed, numPendingTests: 0, numTodoTests: 0, startTime: Date.now(), success: !failed,
  testResults: [{ name: process.cwd() + '/a.test.js', status, startTime: Date.now(), endTime: Date.now(), assertionResults: [{ fullName: 'a', status }] }] }));
process.exit(failed);
`;

export function bundled() {
  const dir = path.join(tmp('rt-2226-checkout-'), 'product');
  fs.cpSync(fileURLToPath(new URL('blank-product', import.meta.url)), dir, { recursive: true });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  for (const lane of ['ci', 'cloud-reviewer']) {
    fs.mkdirSync(path.join(dir, `rational-trains/${lane}/test`), { recursive: true });
    fs.writeFileSync(path.join(dir, `rational-trains/${lane}/test/a.test.mjs`), "import { test } from 'node:test';\ntest('a', () => {});\n");
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, scripts: { test: 'node suite.mjs' } }));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name: pkg.name, lockfileVersion: 3, requires: true, packages: { '': { name: pkg.name } } }));
  fs.writeFileSync(path.join(dir, 'suite.mjs'), SUITE);
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=example-app-env\n');
  fs.writeFileSync(path.join(dir, '.env'), 'EXAMPLE_KEY=example-value\n');
  const tgz = path.join(tmp('rt-2226-pack-'), 'source.tgz');
  const packed = spawnSync('tar', ['-czf', tgz, '--exclude=.env', '-C', dir, '.'], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const environment = testEnvironment({ checkout: dir, app: '.', secret: 'example-app-env' });
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  return { tgz, environment };
}

export function imageRoot() {
  const app = path.join(tmp('rt-2226-image-'), 'app');
  fs.mkdirSync(path.join(app, 'node_modules/fake'), { recursive: true });
  fs.writeFileSync(path.join(app, 'node_modules/fake/index.js'), '');
  fs.chmodSync(app, 0o555);
  return app;
}
export const listing = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

export function boot(env, run) {
  const [cmd, ...args] = bootstrapCommand('rational-trains/');
  const tmpdir = tmp('rt-2226-tmp-');
  const names = { PATH: process.env.PATH, HOME: tmp('rt-2226-home-'), TMPDIR: tmpdir, RUN_DIR: run, RUN_TEST_COMMAND: 'test', RUN_TEST_REPORT: 'vitest-json', RUN_SYSTEM_LANES: 'run', npm_config_update_notifier: 'false', ...env };
  const child = spawn(cmd, args, { cwd: tmp('rt-2226-cwd-'), env: names, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, out, tmpdir })));
}
