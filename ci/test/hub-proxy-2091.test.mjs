// protects: the Factory Center behind a reverse proxy (#2091): the page probes each POST, switches off only what the proxy refuses, and its view still arrives
import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { append, trainStateRow } from '../../quality/journal.mjs';
import { offLine, posted, probes, refusedReport, sendMessage } from '../../train/ops/core/messages.mjs';
import { profileFile } from '../../train/say.mjs';

const ROOT = systemRoot();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2091-'));
const PRODUCT = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2091-product-'));
const HOME = path.join(DIR, 'home');
const STATE = path.join(HOME, '.rational-trains');
const BOX = path.join(DIR, 'inbox');
const CRONTAB = path.join(DIR, 'crontab');
const PAGE = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'index.html'), 'utf8');
const ALL = ['refresh', 'say', 'restart', 'train-quality'];
const AT = '/d/first/<action>';
const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci/test/fixtures/ops/raw.json'), 'utf8'));
for (const dir of [STATE, BOX]) fs.mkdirSync(dir, { recursive: true });
Object.assign(process.env, { HOME, DISPATCH_STATE_DIR: STATE, RT_GCP_PROJECT: 'none', RT_INBOX: `folder:${BOX}`, RT_REPO_OWNER: 'example-org', RT_REPO_NAME: 'example-product' });
delete process.env.RT_QUALITY_OFF;
fs.writeFileSync(profileFile(HOME), `${JSON.stringify({ id: 'op-2091abcd' })}\n`);
fs.writeFileSync(CRONTAB, `#!${process.execPath}\n`, { mode: 0o755 });

const files = () => fs.readdirSync(BOX).filter((n) => n.endsWith('.json')).sort();

/** @type {import('node:child_process').ChildProcess} */
let hub;
let out = '';
let HUB = 0;
/** @type {http.Server[]} */
const proxies = [];

/** @param {RegExp} line */
const said = (line) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`not said in 60 s: ${line}\n${out}`)), 60_000);
  const look = () => {
    const m = line.exec(out);
    if (!m) return;
    clearTimeout(timer);
    hub.stdout?.off('data', look);
    resolve(m);
  };
  hub.stdout?.on('data', look);
  look();
});

/**
 * A proxy in front of the hub, as the operations-center page's contract writes it: Host and Origin rewritten, every
 * answer streamed; a POST `refuse` names is answered 405, or a 302 to a sign-in page.
 * @param {(url: URL) => false | '405' | 'sign-in'} refuse
 */
async function proxy(refuse) {
  const s = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://proxy.test');
    const no = req.method === 'POST' && refuse(url);
    if (url.pathname === '/sign-in') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Sign in</title>');
    if (no) {
      req.resume();
      return void (no === 'sign-in' ? res.writeHead(302, { location: '/sign-in' }).end() : res.writeHead(405, { 'content-type': 'text/plain' }).end('Method Not Allowed'));
    }
    const host = `127.0.0.1:${HUB}`;
    const up = http.request({ host: '127.0.0.1', port: HUB, method: req.method, path: req.url, headers: { ...req.headers, host, ...(req.headers.origin ? { origin: `http://${host}` } : {}) } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  await new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(null)));
  proxies.push(s);
  const site = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (s.address()).port}`;
  /** The page's fetch on the proxy's site: its relative URLs under /d/first/, the Origin a browser sends with a POST. */
  const page = (/** @type {string} */ u, /** @type {RequestInit} */ init = {}) => fetch(new URL(u, `${site}/d/first/`), { ...init, headers: { ...init.headers, origin: site } });
  return { site, page };
}

const CONTRACTS = {
  full: () => false,
  getRefresh: (/** @type {URL} */ u) => !(/^\/d\/[^/]+\/refresh$/.test(u.pathname) || (/^\/d\/[^/]+\/can-post$/.test(u.pathname) && u.searchParams.get('action') === 'refresh')) && '405',
  readOnly: () => '405',
  signIn: () => 'sign-in',
};

/** The first `view` event the page's stream brings through the proxy. @param {string} site */
async function viewThrough(site) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    const res = await fetch(`${site}/d/first/events`, { signal: ctrl.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const reader = /** @type {ReadableStreamDefaultReader<Uint8Array>} */ (res.body?.getReader());
    const decoder = new TextDecoder();
    for (let text = ''; ;) {
      const { value, done } = await reader.read();
      if (done) return null;
      text += decoder.decode(value, { stream: true });
      const data = /^event: view\ndata: (.*)\n\n/m.exec(text)?.[1];
      if (data) return JSON.parse(data);
    }
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
}

/** What the page switches off: its probes, the refused ones in a Map, as turnOff keeps them. @param {Awaited<ReturnType<typeof proxy>>['page']} page */
async function offAt(page) {
  const off = new Map((await probes(page, ALL)).filter((p) => !p.ok && p.off).map((p) => [p.action, p]));
  return { off, line: offLine(off, ALL, AT) };
}

/** A report the page sends, and the line it leaves in the hub's log, the server's copied. @param {Awaited<ReturnType<typeof proxy>>['page']} page @param {Map<string, any>} off */
async function reported(page, off) {
  assert.equal((await page(refusedReport(off))).status, 204);
  return (await said(new RegExp(`first: \\S+ (the page is served behind a proxy that refuses POST for ${[...off.keys()].join(', ')} \\(HTTP ${[...off.values()][0].status}\\))`)))[1];
}

before(async () => {
  await append('trains', [trainStateRow({ train: 7201, state: 'running', source: 'test' })], { token: 'sqlite' });
  fs.writeFileSync(path.join(STATE, 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), by: 'heartbeat', deployment: null, repo: 'example-org/example-product', status: structuredClone(raw.calls.status.data.status) }));
  fs.mkdirSync(path.join(PRODUCT, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(PRODUCT, 'rational-trains', part), { recursive: true });
  fs.writeFileSync(path.join(PRODUCT, 'rational-trains', 'train', 'snapshot.mjs'), "console.log('== snapshot: the stand-in writer');\n");
  fs.writeFileSync(path.join(PRODUCT, 'rational-trains.env'), `RT_GCP_PROJECT=none\nRT_REPO_OWNER=example-org\nRT_REPO_NAME=example-product\nRT_TODO_LIST=none\nRT_INBOX=folder:${BOX}\n`);
  const env = { ...process.env, DISPATCH_CRONTAB: CRONTAB, NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT ?? 'child', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` };
  hub = spawn(process.execPath, [path.join(PRODUCT, 'rational-trains', 'train', 'ops', 'hub.mjs'), '--product', PRODUCT, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  hub.stdout?.on('data', (d) => (out += d));
  hub.stderr?.on('data', (d) => (out += d));
  HUB = Number((await said(/Factory Center hub on http:\/\/127\.0\.0\.1:(\d+)\//))[1]);
});

after(async () => {
  await Promise.all(proxies.map((s) => new Promise((resolve) => s.close(() => resolve(null)))));
  if (hub && hub.exitCode === null && hub.signalCode === null) {
    const gone = new Promise((resolve) => hub.once('exit', resolve));
    hub.kill();
    await gone;
  }
  fs.rmSync(DIR, { recursive: true, force: true });
  // #1919: under coverage the copy stays for v8-lcov.mjs, never the stand-in, which would read as the real writer
  if (process.env.NODE_V8_COVERAGE) fs.rmSync(path.join(PRODUCT, 'rational-trains', 'train', 'snapshot.mjs'), { force: true });
  else fs.rmSync(PRODUCT, { recursive: true, force: true });
});

// protects: a full proxy that leaves an action off, a Refresh that is not the server's 202 JSON, or a Say that writes no message
test('#2091 the full proxy: every probe answers 204, nothing is off, Refresh answers 202 JSON, and Say 201 with a message in the inbox', { timeout: 180_000 }, async () => {
  const { site, page } = await proxy(CONTRACTS.full);
  assert.deepEqual((await probes(page, ALL)).map((p) => [p.action, p.ok]), ALL.map((a) => [a, true]));
  assert.equal((await offAt(page)).line, null);
  const refresh = await posted(page, 'refresh?mode=todo');
  assert.deepEqual([refresh.ok, refresh.ok && refresh.body], [true, { mode: 'todo' }], JSON.stringify(refresh));
  assert.ok(await viewThrough(site), `a view through the proxy: ${out}`);

  const was = files();
  const say = await page('say', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ train: 7201, text: 'Through the proxy.' }) });
  assert.equal(say.status, 201, await say.clone().text());
  assert.ok((await say.json()).id);
  const sent = await sendMessage(page, 7201, 'And through the page.');
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(files().filter((n) => !was.includes(n)).length, 2, 'two messages in the inbox');
});

// protects: [2091-5972c2] a probe that answers what its action would not, answers any word, or does what its action does
test('[2091-5972c2] POST can-post answers 204 for the four actions and 400 for any other word, through the same Host and Origin checks, and changes nothing', { timeout: 120_000 }, async () => {
  const child = Number((await said(/first: \S+ Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//))[1]);
  const own = `127.0.0.1:${child}`;
  const ask = (/** @type {string} */ action, /** @type {Record<string, string>} */ headers = { origin: `http://${own}` }) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: child, method: 'POST', path: `/can-post?action=${action}`, headers: { host: own, ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  const had = [files(), await (await fetch(`http://${own}/refresh`)).json()];
  assert.deepEqual(await Promise.all(ALL.map((a) => ask(a))), [204, 204, 204, 204]);
  assert.deepEqual(await Promise.all(['', 'delete', 'say,refresh', 'REFRESH'].map((a) => ask(a))), [400, 400, 400, 400]);
  assert.deepEqual([await ask('refresh', { host: 'evil.test' }), await ask('refresh', { origin: 'http://evil.test' }), await ask('say', {}), await ask('refresh', {})], [403, 403, 403, 204], "another Host, another Origin, Say with no Origin as Say refuses it; a POST with no Origin otherwise");
  const later = await (await fetch(`http://${own}/refresh`)).json();
  assert.deepEqual([files(), later.job, later.last?.started], [had[0], null, /** @type {any} */ (had[1]).last?.started], 'no message, no refresh started');
  const code = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'server.mjs'), 'utf8');
  assert.match(code, /'POST \/can-post': \(req, res, url\) => canPost\(req, url, res\),/, 'a route of ROUTES, behind the server\'s one ours() check');
});

// protects: [2091-2269af] the lab's proxy: Refresh passed, every other POST refused, so the page must switch off those three alone
test('[2091-2269af] behind a GET + refresh proxy, Refresh and Refresh all work, Say, Restart and a train\'s figures are off, and the header line names the three', { timeout: 120_000 }, async () => {
  const { site, page } = await proxy(CONTRACTS.getRefresh);
  const { off, line } = await offAt(page);
  assert.deepEqual([...off.keys()], ['say', 'restart', 'train-quality']);
  assert.equal(line, "Behind this proxy: Say, Restart and a train's figures are off (HTTP 405); Refresh works. The view updates by itself; the rest work on the machine, or once the proxy passes POST /d/first/<action>.");
  for (const mode of ['now', 'full']) {
    const p = await posted(page, `refresh?mode=${mode}`);
    assert.deepEqual([p.ok, p.ok && Object.keys(p.body).sort()], [true, ['job', 'queued']], `Refresh ${mode}: ${JSON.stringify(p)}`);
  }
  assert.deepEqual(await posted(page, 'train-quality?train=7201'), { ok: false, answered: true, off: true, status: 405, why: 'HTTP 405', body: null }, "a train's figures refused");
  assert.ok(await viewThrough(site), 'the view still arrives');
  assert.equal(await reported(page, off), 'the page is served behind a proxy that refuses POST for say, restart, train-quality (HTTP 405)');
  assert.match(PAGE, /^const SHOWN = PID == null \? \['refresh', 'say', 'train-quality', 'finding', 'upgrade'\] : \['refresh', 'say', 'restart', 'train-quality', 'finding', 'upgrade'\];$/m, 'Restart probed under the hub alone');
  assert.match(PAGE, /void probes\(\(u, i\) => fetch\(u, i\), SHOWN\)\.then\(\(all\) => turnOff\(all\.filter\(\(p\) => !p\.ok && p\.off\)\)\);/, 'the page probes once at load');
  assert.match(PAGE, /\$\('#offStrip'\)\.textContent = said \? `⚠ \$\{said\}` : '';/, 'one line in the header');
});

// protects: [2091-209e5d] a read-only proxy, by 405 or by a sign-in redirect: a page left with live buttons that do nothing, or a view that stops
test('[2091-209e5d] with every probe refused, by 405 or a 302 to an HTML page, the page shows the one "Read-only here" line, switches every action off, asks no train\'s figures, and its view still updates', { timeout: 120_000 }, async () => {
  for (const [contract, why, status] of /** @type {const} */ ([['readOnly', 'HTTP 405', 405], ['signIn', 'a redirect', 302]])) {
    const { site, page } = await proxy(CONTRACTS[contract]);
    const { off, line } = await offAt(page);
    assert.deepEqual([...off.keys()], ALL, contract);
    assert.equal(line, `Read-only here (${why}): Refresh, Say, Restart and a train's figures are off. The view updates by itself; they work on the machine, or once the proxy passes POST /d/first/<action>.`);
    const refresh = await posted(page, 'refresh?mode=now');
    assert.deepEqual([refresh.ok, !refresh.ok && refresh.status], [false, status], contract);
    assert.ok(await viewThrough(site), `${contract}: the view still arrives`);
    assert.match(await reported(page, off), new RegExp(`refuses POST for refresh, say, restart, train-quality \\(HTTP ${status}\\)$`));
  }
  assert.match(PAGE, /const setBusy = \(b\) => \{ busyNow = b; \$\('#rfAll'\)\.disabled = b \|\| OFF\.has\('refresh'\);/, 'Refresh all off');
  assert.match(PAGE, /\$\('#tabRf'\)\.disabled = busyNow \|\| !!\(jr && tab\.mode === 'full'\) \|\| OFF\.has\('refresh'\);/, 'Refresh off');
  assert.match(PAGE, /if \(OFF\.has\('say'\)\) \{ \$\('#send'\)\.disabled = true; \$\('#send'\)\.title = offSaid\(\); \}/, 'Say off');
  assert.match(PAGE, /if \(rb && OFF\.has\('restart'\)\) \{ rb\.disabled = true; rb\.title = offSaid\(\); \}/, 'Restart off');
  assert.match(PAGE, /function askFigures\(n\) \{\n {2}if \(OFF\.has\('train-quality'\) \|\| askedQ\.has\(n\)\) return;/, "no train's figures asked");
  assert.equal(PAGE.match(/train-quality\?train=/g)?.length, 1, "every ask of a train's figures goes through askFigures");
  assert.ok(PAGE.includes(`const FIGURES_OFF = "A train's figures are asked by a POST, which this proxy refuses.";`) && PAGE.match(/OFF\.has\('train-quality'\) \? /g)?.length === 2, 'the card says why');
});

// protects: [2091-95c900] a Refresh refused after a good probe leaving the buttons busy for good with nothing behind them
test('[2091-95c900] a POST /refresh answered with anything but 2xx JSON clears the busy state and switches Refresh off with the header line; a 202 JSON answer behaves as today', async () => {
  const answer = (/** @type {number} */ status, /** @type {string} */ body, /** @type {string} */ type) => async () => new Response(body, { status, headers: { 'content-type': type } });
  assert.deepEqual(await posted(answer(202, '{"job":null,"queued":null}', 'application/json; charset=utf-8'), 'refresh?mode=now'), { ok: true, body: { job: null, queued: null } });
  const cases = [
    [405, 'Method Not Allowed', 'text/plain', true],
    [405, '{"error":"Method Not Allowed"}', 'application/json', true],
    [200, '<!doctype html><title>Sign in</title>', 'text/html', true],
    [403, '', 'text/plain', true],
    [202, 'not json', 'application/json', true],
    [502, 'first: its Factory Center did not start', 'text/plain; charset=utf-8', false],
    [400, '{"error":"train is an issue number"}', 'application/json; charset=utf-8', false],
    [409, '{"refused":"#7 is arrived, not running"}', 'application/json; charset=utf-8', false],
  ];
  for (const [status, body, type, off] of cases) {
    const p = await posted(answer(Number(status), String(body), String(type)), 'refresh?mode=now');
    assert.deepEqual([p.ok, !p.ok && p.answered, !p.ok && p.status, !p.ok && p.off], [false, true, status, off], `${status} ${body}: ${off ? "the proxy's refusal" : "the server's own answer, or the moment's"}`);
  }
  const gone = await posted(async () => {
    throw new TypeError('fetch failed');
  }, 'refresh?mode=now');
  assert.deepEqual(gone, { ok: false, answered: false, off: false, status: 0, why: 'not reached (fetch failed)', body: null });
  const sayOff = await sendMessage(answer(405, '{"error":"Method Not Allowed"}', 'application/json'), 7201, 'x');
  assert.deepEqual(sayOff, { ok: false, refused: 'the server answered HTTP 405', proxy: { status: 405, why: 'HTTP 405' } }, "a proxy's JSON refusal switches Say off");
  const probed = await probes(async () => new Response('', { status: 502 }), ['refresh']);
  assert.deepEqual(probed.map((p) => [p.ok, !p.ok && p.off]), [[false, false]], 'a probe the hub answers 502 leaves its action on');

  const ask = PAGE.match(/async function askRefresh\(mode\) \{\n([^]*?)\n\}/)?.[1] ?? '';
  assert.match(ask, /const p = await posted\(\(u, i\) => fetch\(u, i\), `refresh\?mode=\$\{mode\}`\);\n {2}if \(p\.ok\) return;\n {2}setBusy\(false\);/, 'a refusal clears the busy state');
  assert.match(ask, /if \(p\.off\) turnOff\(\[\{ action: 'refresh', \.\.\.p \}\]\);\n {2}else toast\(/, "and the proxy's switches Refresh off, any other says why");
  assert.match(PAGE, /\$\('#tabRf'\)\.onclick = \(\) => \{[^]*?setBusy\(true\); asked\.quick = true;[^]*?void askRefresh\(tab\.mode\);\n\};/);
  assert.match(PAGE, /\$\('#rfAll'\)\.onclick = \(\) => \{ shut\(\); if \(OFF\.has\('refresh'\)\) return; asked\.quick = true; asked\.journal = true; void askRefresh\('full'\); \};/);
  assert.doesNotMatch(PAGE, /fetch\(`refresh|fetch\('refresh/, 'no Refresh fired without its answer read');
  const off = new Map([['refresh', { why: 'HTTP 403' }]]);
  assert.equal(offLine(off, ['refresh', 'say', 'train-quality'], '/<action>'), "Behind this proxy: Refresh is off (HTTP 403); Say and a train's figures work. The view updates by itself; the rest work on the machine, or once the proxy passes POST /<action>.");
});

// protects: [2091-b62a2a] a refusal no log records, a log flooded by every page load, or a word the server takes unchecked
test('[2091-b62a2a] GET refused-posts answers 204 and logs its line, naming the refused actions, once per run; a word not an action is 400', { timeout: 120_000 }, async () => {
  const { page } = await proxy(CONTRACTS.full);
  const line = 'the page is served behind a proxy that refuses POST for say, restart (HTTP 405)';
  for (let i = 0; i < 3; i += 1) assert.equal((await page('refused-posts?actions=say,restart&status=405')).status, 204);
  await said(new RegExp(line.replace(/[()]/g, '\\$&')));
  assert.equal((await page('refused-posts?actions=refresh&status=0')).status, 204);
  await said(/refuses POST for refresh \(a redirect, or no answer\)/);
  assert.equal(out.split(line).length - 1, 1, 'once per run');
  for (const bad of ['actions=delete&status=405', 'actions=&status=405', 'actions=say&status=x', 'actions=say&status=900']) assert.equal((await page(`refused-posts?${bad}`)).status, 400, bad);
});
