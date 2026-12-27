// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

import { e2eRunRow, tableMissing, warning } from '../../quality/write-e2e-run.mjs';
import { record } from '../../quality/record.mjs';
import { writersColumns } from '../../quality/journal.mjs';
import { pendingTable } from '../../quality/check-views.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { SYSTEM_FOLDER, productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { inApp, OLD_PRODUCTION } from '../../lib/product.mjs';
import { notHeld } from './fixtures/product.mjs';

// The first product's own hosts: the QA code these tests copy from its checkout knows only those.
const PROD = OLD_PRODUCTION.url.replace(/\/$/, '');
const SITE = PROD.replace('://app.', '://');
const PREVIEW = `${OLD_PRODUCTION.project}-9sa.pages.dev`;

// The old copies of the product's QA tests, until the first product's issue 1581: they run where the checkout holds its QA folder.
const skip = notHeld('tools/qa/e2e-lib.mjs');
const { functionBlock } = skip ? {} : await import(pathToFileURL(path.join(productRoot(), inApp('src/test/utils/sourceBlock.mjs'))).href);
const { devSupabase, flowsFrom, grade, keptLine, KINDS, leftoverPath, MARKER, markedName, mayWrite, OFFLINE_NOISE, PROFILE, READ_FUNCTIONS, readOnlyDecision, reason, redactor, registryProblems, removalPath, renderReport, runTag, severityOf, STAGED_NOISE, STALE_MINUTES, stepSlug, summary, WORKER_BLOCKED, WRITER } = skip ? {} : await import('../../../tools/qa/e2e-lib.mjs');
const { deployWindow } = skip ? {} : await import('../../../tools/qa/e2e.mjs');
const { serve } = skip ? {} : await import('../../../tools/qa/serve.mjs');
const { COVERS, FLOWS, LEFT_OUT } = skip ? {} : await import('../../../tools/qa/flows/index.mjs');
const { workerInCharge } = skip ? {} : await import('../../../tools/qa/flows/second-visit.mjs');
const { STATEMENT, workbook } = skip ? {} : await import('../../../tools/qa/fixtures/xtb-statement.mjs');

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const checkoutFile = (rel) => (rel.startsWith(`${SYSTEM_FOLDER}/`) ? path.join(systemRoot(), rel.slice(SYSTEM_FOLDER.length + 1)) : path.join(root, rel));
const UID = '00000000-0000-4000-8000-000000000001';
const ROW = '00000000-0000-4000-8000-00000000000a';
const DEV = skip ? null : devSupabase();

function wrapperSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-wrapper-'));
  for (const file of ['rational-trains/ci/cloud-e2e.sh', 'rational-trains/ci/lib.sh', 'rational-trains/cloud-reviewer/lib/scrub.mjs', 'tools/qa/sweep-lib.mjs', 'tools/qa/e2e-lib.mjs', 'rational-trains/lib/config.mjs', 'rational-trains/lib/product.mjs', 'rational-trains/lib/release.mjs', 'rational-trains/lib/settings.mjs', 'rational-trains/lib/env-names.mjs', 'rational-trains/lib/pin.mjs', 'rational-trains/lib/system-root.mjs', 'rational-trains.product.conf']) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.copyFileSync(checkoutFile(file), path.join(dir, file));
  }
  for (const folder of ['tools/qa/flows', 'tools/qa/fixtures']) fs.cpSync(path.join(root, folder), path.join(dir, folder), { recursive: true });
  const bin = path.join(dir, '.bin');
  fs.mkdirSync(bin);
  const mark = path.join(dir, '.gcloud-was-called');
  fs.writeFileSync(path.join(bin, 'gcloud'), `#!/usr/bin/env bash\necho "$@" >> "${mark}"\nexit 1\n`, { mode: 0o755 });
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  const run = (...args) => spawnSync('bash', ['rational-trains/ci/cloud-e2e.sh', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  return { dir, run, called: () => fs.existsSync(mark), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('dev only: refused by the wrapper before anything is uploaded, and again by the runner', { skip }, () => {
  const box = wrapperSandbox();
  try {
    for (const url of [PROD, `${SITE}/app`, 'http://example.com', `https://${PREVIEW}.evil.com`]) {
      const r = box.run('--url', url);
      assert.equal(r.status, 64, url);
      assert.match(r.stderr, /refusing /, url);
    }
    assert.match(box.run('--url', PROD).stderr, /production/);
    const typo = box.run('--flows', 'sign-in-out,nope');
    assert.equal(typo.status, 64);
    assert.match(typo.stderr, /no such flow: nope/);
    assert.equal(box.run('--flows', `import~_URL=${PROD}`).status, 64, 'no "~": the substitution delimiter');
    assert.equal(box.called(), false, 'nothing was uploaded or submitted for a refused target');
    const ok = box.run('--url', `https://train-0-5-4.${PREVIEW}/app/x~_URL=${PROD}`, '--flows', 'sign-in-out');
    assert.notEqual(ok.status, 64);
    assert.doesNotMatch(ok.stderr, /refusing|no such flow/);
  } finally {
    box.cleanup();
  }
  const wrapper = read(`${systemPrefix()}ci/cloud-e2e.sh`);
  assert.match(wrapper, /process\.stdout\.write\(new URL\(url\)\.origin\)/);
  assert.ok(wrapper.indexOf('allowedTarget(url)') < wrapper.indexOf('pack_source "$tmp"'), 'the target is checked before the worktree is packed');
  assert.ok(wrapper.indexOf('pack_source "$tmp"') < wrapper.indexOf('gcloud beta builds submit'));
  assert.match(wrapper, /^set -euo pipefail$/m);
  for (const base of [PROD, SITE, 'http://example.com:4173', '']) {
    const r = spawnSync(process.execPath, [path.join(root, 'tools/qa/e2e.mjs'), '--base', base, '--out', path.join(os.tmpdir(), 'e2e-never')], { encoding: 'utf8', env: { ...process.env, QA_ACCOUNTS: '' } });
    assert.equal(r.status, 2, base);
    assert.match(r.stderr, /refusing|not a URL/, base);
  }
  const build = read(`${systemPrefix()}ci/cloudbuild-e2e.yaml`);
  assert.match(build, /args: \['rational-trains\/ci\/sweep-build\.sh'\]/);
  assert.match(read(`${systemPrefix()}ci/sweep-build.sh`), /envIsDev/);
  assert.match(build, /ci-qa-accounts/);
  const runner = read('tools/qa/e2e.mjs');
  assert.match(runner, /guardDecision\(url\)/);
  assert.ok(runner.indexOf('checkGuard(guard);') < runner.indexOf('password.fill(account.password)'), 'the guard is read before the password is typed');
});

test('the registry: who may write, and nothing dropped without a reason', { skip }, () => {
  assert.deepEqual(registryProblems(FLOWS), []);
  assert.equal(WRITER, 'test');
  for (const flow of FLOWS) {
    if (flow.role !== 'test') assert.equal(flow.creates, undefined, `${flow.id} runs as ${flow.role} and must create nothing`);
    assert.equal(mayWrite(flow), flow.role === 'test' && (flow.creates?.length ?? 0) > 0, flow.id);
    for (const kind of flow.creates ?? []) assert.ok(KINDS[kind], `${flow.id}: ${kind}`);
  }
  assert.ok(FLOWS.some((f) => f.role === 'rows'), 'a flow reads as dev@, so the read-only guard is exercised');
  const issue = ['sign-in-out', 'holdings', 'import', 'dividends', 'property-valuation', 'property-rent', 'valuables', 'my-ratio', 'watchlist', 'settings-theme', 'admin', 'offline', 'second-visit'];
  const ran = FLOWS.map((f) => f.id);
  const out = LEFT_OUT.map((l) => l.id);
  assert.deepEqual([...ran, ...out].sort(), [...issue].sort());
  for (const l of LEFT_OUT) assert.ok(l.why?.length > 20, `${l.id} is left out with a reason`);
  assert.equal(new Set(ran).size, ran.length);
  const run = () => {};
  const bad = (flow) => registryProblems([{ id: 'x', title: 'X', role: 'test', covers: ['src/pages/'], run, ...flow }]).join(' | ');
  assert.match(bad({ role: 'rows', creates: ['property'] }), /only test@ writes/);
  assert.match(bad({ role: 'admin', creates: ['account'] }), /only test@ writes/);
  assert.match(bad({ creates: ['profile'] }), /no such kind of row: profile/);
  assert.match(bad({ role: 'rows', worker: true }), /service worker runs as test@/);
  assert.match(bad({ role: 'admin', cache: true }), /browser's own cache runs without the wire guard/);
  assert.match(bad({ cache: true, creates: ['property'] }), /browser's own cache runs without the wire guard: as test@, creating nothing/);
  assert.equal(bad({ cache: true, worker: true }), '');
  assert.match(bad({ role: 'nobody' }), /no such role/);
  assert.match(bad({ id: 'Bad Id' }), /lower-case/);
  assert.match(bad({ browser: 'chromium' }), /says why/);
  assert.equal(bad({ browser: 'chromium', why: 'WebKit in Playwright cannot do this' }), '');
  assert.match(registryProblems([FLOWS[0], FLOWS[0]]).join(' | '), /listed twice/);
  assert.deepEqual(flowsFrom('', FLOWS).map((f) => f.id), ran);
  assert.deepEqual(flowsFrom(` ${ran[1]}, ${ran[0]} `, FLOWS).map((f) => f.id), [ran[0], ran[1]]);
  assert.throws(() => flowsFrom('nope', FLOWS), /no such flow: nope/);
  assert.throws(() => flowsFrom(`${ran[0]}~_URL=${PROD}`, FLOWS), /no such flow/);
  assert.equal(PROFILE.device, 'iPhone 15');
  assert.equal(PROFILE.browser, 'webkit');
});

test('every flow names the source folders it covers', { skip }, () => {
  for (const flow of FLOWS) {
    assert.ok(flow.covers?.length > 0, `${flow.id} names no folder`);
    assert.deepEqual(COVERS[flow.id], flow.covers);
    for (const entry of flow.covers) {
      const folder = entry.startsWith(':/') ? entry.slice(2) : inApp(entry);
      assert.ok(fs.statSync(path.join(root, folder), { throwIfNoEntry: false })?.isDirectory(), `${flow.id}: no folder ${folder}`);
    }
  }
  assert.deepEqual(Object.keys(COVERS), FLOWS.map((f) => f.id));
  const run = () => {};
  const bad = (covers) => registryProblems([{ id: 'x', title: 'X', role: 'test', run, covers }]).join(' | ');
  assert.match(bad(undefined), /x: a flow names the source folders it covers/);
  assert.match(bad([]), /x: a flow names the source folders it covers/);
  for (const c of ['pages/holdings/', 'src/pages/holdings', 'apps/web/src/pages/', 'src/../secrets/', 'src/', 'src//']) assert.match(bad([c]), /a covered folder is src\/<folder>\//, c);
  assert.equal(bad(['src/pages/holdings/', 'src/shared/domain/holdings/']), '');
});

test('dev@ never writes: the read-only guard at the wire', { skip }, () => {
  const d = (method, p, body) => readOnlyDecision(method, `${DEV}${p}`, body);
  for (const [m, p] of [['GET', '/rest/v1/holdings_transactions?select=*'], ['HEAD', '/rest/v1/properties'], ['OPTIONS', '/rest/v1/valuables'], ['GET', '/auth/v1/user'], ['GET', '/storage/v1/object/public/x.png']]) assert.equal(d(m, p), 'continue', `${m} ${p}`);
  for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) for (const t of ['properties', 'valuables', 'holdings_accounts', 'watchlist_groups', 'profiles', 'terms_acceptances']) assert.equal(d(m, `/rest/v1/${t}?id=eq.1`), 'refuse', `${m} ${t}`);
  for (const fn of READ_FUNCTIONS) assert.equal(d('POST', `/rest/v1/rpc/${fn}`), 'continue', fn);
  for (const fn of ['create_valuable', 'merge_holdings_assets', 'get_dividend_openai_key', 'anything_new']) assert.equal(d('POST', `/rest/v1/rpc/${fn}`), 'refuse', fn);
  assert.equal(d('POST', '/functions/v1/admin-users', '{"action":"list"}'), 'continue');
  assert.equal(d('POST', '/functions/v1/admin-users', '{"action":"delete","userId":"x"}'), 'refuse');
  assert.equal(d('POST', '/functions/v1/admin-users', null), 'refuse');
  for (const fn of ['holdings-price-sync', 'holdings-dividend-forecast', 'holdings-fx-backfill', 'country-inflation', 'delete-account', 'property-price-suggest']) assert.equal(d('POST', `/functions/v1/${fn}`, '{"action":"list"}'), 'refuse', fn);
  assert.equal(d('POST', '/auth/v1/token?grant_type=password'), 'continue');
  assert.equal(d('POST', '/auth/v1/logout?scope=local'), 'continue');
  assert.equal(d('PUT', '/auth/v1/user'), 'refuse');
  assert.equal(d('POST', '/auth/v1/signup'), 'refuse');
  assert.equal(d('POST', '/storage/v1/object/avatars/x.png'), 'refuse');
  assert.equal(readOnlyDecision('POST', 'https://eu.i.posthog.com/e/'), 'continue');
  // The runner puts every context that may not write behind it, and takes its service worker away: the app's
  // worker sends Supabase requests itself, where no guard in the page's way would see them.
  const runner = read('tools/qa/e2e.mjs');
  assert.match(runner, /readOnly \? \{ serviceWorkers: 'block' \} : \{\}/);
  assert.match(runner, /if \(readOnly && readOnlyDecision\(request\.method\(\), url, request\.postData\(\)\) === 'refuse'\)/);
  assert.match(runner, /const readOnly = mayWrite\(flow\) \? false : !flow\.worker;/);
  assert.match(runner, /const guarded = role !== WRITER \|\| readOnly;/);
  assert.match(runner, /check: 'read-only'/);
  assert.match(read(inApp('vite.config.mjs')), /supabase\\\.co[\s\S]{0,80}NetworkOnly/, "the app's worker still takes Supabase requests: the reason the guard blocks it");
  assert.match('Service Worker registration blocked by Playwright', WORKER_BLOCKED);
  assert.match("Service worker registration failed: TypeError: Cannot read properties of undefined (reading 'waiting')", WORKER_BLOCKED);
  assert.doesNotMatch('TypeError: undefined is not an object', WORKER_BLOCKED);
  for (const line of ['Failed to load resource: net::ERR_INTERNET_DISCONNECTED', 'Failed to preconnect to https://fonts.gstatic.com/. Error: WebKit encountered an internal error', 'no-response: no-response :: [{"url":"https://exampledevprojectref.supabase.co/rest/v1/countries?select=default_currency","error":{}}]', '/exampledevprojectref.supabase.co/rest/v1/watchlist_groups?select=id&limit=1.']) assert.match(line, OFFLINE_NOISE, line);
  for (const line of ["TypeError: null is not an object (evaluating 'a.b')", 'TypeError: Load failed', 'Minified React error #185', 'ChunkLoadError: Loading chunk 12 failed.', "Couldn't load your valuables."]) assert.doesNotMatch(line, OFFLINE_NOISE, line);
  const cut = 'TypeError: Importing a module script failed.';
  const route = 'Route failed to render: TypeError: Importing a module script failed. {componentStack: Lazy@unknown:0:0';
  assert.equal(keptLine(cut, { loaded: false, uncaught: true }), null);
  assert.equal(keptLine(route, { loaded: false }), null);
  assert.equal(keptLine(cut, { loaded: true, uncaught: true }), `uncaught: ${cut}`);
  assert.equal(keptLine(route, { loaded: true }), route);
  assert.equal(keptLine('Fetch API cannot load https://x.supabase.co/rest/v1/a due to access control checks.', { loaded: false }), null, "the sweep's rule still holds");
  assert.equal(keptLine("TypeError: undefined is not an object (evaluating 'a.b')", { loaded: false, uncaught: true }), "uncaught: TypeError: undefined is not an object (evaluating 'a.b')");
  assert.match(read('tools/qa/e2e.mjs'), /page\.on\('console'[\s\S]{0,700}?keptLine\(/);
  assert.match(read('tools/qa/e2e.mjs'), /page\.on\('pageerror'[\s\S]{0,400}?keptLine\(/);
  assert.match(read('tools/qa/e2e.mjs'), /if \(state\.offline && OFFLINE_NOISE\.test\(m\.text\(\)\)\) return void \(state\.unreached \+= 1\);/);
});

test('the second visit across a deploy: its cache, its guard and its deploy window', { skip }, async () => {
  const flow = FLOWS.find((f) => f.id === 'second-visit');
  assert.ok(flow, 'the flow is registered');
  assert.equal(FLOWS.at(-1), flow, 'last: it takes a file off the build for a moment');
  assert.deepEqual({ role: flow.role, worker: flow.worker, cache: flow.cache, signIn: flow.signIn, creates: flow.creates }, { role: 'test', worker: true, cache: true, signIn: false, creates: undefined });
  const runner = read('tools/qa/e2e.mjs');
  assert.match(runner, /guardedContext\(browser, \{ \.\.\.pw\.devices\[PROFILE\.device\] \}, \{ guard, readOnly: guarded, refused, intercept: !\(flow\.cache && role === WRITER\) \}\)/);
  assert.match(runner, /if \(u\.pathname\.startsWith\('\/assets\/'\) && state\.held\.has\(u\.pathname\.slice\('\/assets\/'\.length\)\)\) return void \(state\.withheldLines \+= 1\);/);
  assert.match(runner, /if \(!intercept\) \{\s+const watched = await browser\.newContext\(options\);\s+watched\.on\('request', \(request\) => \{\s+const url = request\.url\(\);\s+if \(guardDecision\(url\) !== 'continue'\) guard\.tripped \?\?= new URL\(url\)\.hostname;\s+\}\);\s+return watched;\s+\}/);
  assert.match(runner, /if \(state\.staged && STAGED_NOISE\.test\(m\.text\(\)\)\) return void \(state\.withheldLines \+= 1\);/);
  assert.match(read(`${systemPrefix()}ci/e2e-run.sh`), /build=\$src\/sweep-build[\s\S]*--build "\$build"/);

  for (const line of ['Failed to load resource: the server responded with a status of 404 (Not Found)', "'text/html' is not a valid JavaScript MIME type.", 'TypeError: Importing a module script failed.', 'Failed to fetch dynamically imported module: http://127.0.0.1:4173/assets/Dividends-a.js', 'Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of "text/html".', 'Route failed to render: TypeError: Importing a module script failed. {componentStack: Lazy}']) assert.match(line, STAGED_NOISE, line);
  for (const line of ["TypeError: null is not an object (evaluating 'a.b')", 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)', 'Minified React error #185', 'Failed to load resource: net::ERR_INTERNET_DISCONNECTED']) assert.doesNotMatch(line, STAGED_NOISE, line);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-deploy-'));
  const build = path.join(dir, 'build');
  let server;
  try {
    fs.mkdirSync(path.join(build, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(build, 'index.html'), '<!doctype html><html>app</html>');
    fs.writeFileSync(path.join(build, 'assets', 'Dividends-a.js'), 'export default 1;');
    fs.writeFileSync(path.join(build, 'assets', 'Holdings-b.js'), 'export default 2;');
    fs.writeFileSync(path.join(build, 'assets', 'Holdings-c.js'), 'export default 3;');
    server = await serve(build, 0);
    const at = `http://127.0.0.1:${server.address().port}`;
    const state = { held: new Set(), staged: false };
    const deploy = deployWindow(build, state);
    assert.equal(deployWindow(null, state), null, 'no build of its own (a preview): no window');
    assert.equal(deploy.chunk('Dividends-'), 'Dividends-a.js');
    assert.throws(() => deploy.chunk('Holdings-'), /has 2 chunks named Holdings-\*\.js, not one/);
    assert.throws(() => deploy.chunk('Nothing-'), /has 0 chunks/);
    deploy.withhold('Dividends-a.js');
    assert.equal(state.staged, true);
    assert.ok(state.held.has('Dividends-a.js'));
    const gone = await fetch(`${at}/assets/Dividends-a.js`);
    assert.equal(gone.status, 200);
    assert.match(gone.headers.get('content-type'), /text\/html/);
    assert.equal(await gone.text(), '<!doctype html><html>app</html>');
    fs.writeFileSync(path.join(build, 'assets', '404.html'), '<!doctype html><p>Not found.</p>');
    assert.equal((await fetch(`${at}/assets/Dividends-a.js`)).status, 404);
    deploy.release('Dividends-a.js');
    assert.equal(state.staged, false);
    assert.equal(await (await fetch(`${at}/assets/Dividends-a.js`)).text(), 'export default 1;');
    fs.writeFileSync(path.join(build, 'index.html'), '<!doctype html><script type="module" crossorigin src="/assets/index-e.js"></script>');
    fs.writeFileSync(path.join(build, 'assets', 'index-e.js'), 'import{a as b}from"./shell-s.js";const l=()=>import("./Dividends-a.js");');
    fs.writeFileSync(path.join(build, 'assets', 'shell-s.js'), 'export const a=1;');
    fs.writeFileSync(path.join(build, 'assets', 'Dashboard-d.js'), 'import{x}from"./shared-x.js";import"./shell-s.js";');
    fs.writeFileSync(path.join(build, 'assets', 'shared-x.js'), 'export const x=1;');
    fs.writeFileSync(path.join(build, 'assets', 'Dividends-a.js'), 'import{x}from"./shared-x.js";import{a}from"./shell-s.js";import"./own-z.js";import{q}from"./own-y.js";const later=()=>import("./lazy-w.js");export default 1;');
    for (const n of ['own-y.js', 'own-z.js', 'lazy-w.js']) fs.writeFileSync(path.join(build, 'assets', n), 'export const q=1;');
    assert.equal(deploy.dependency('Dividends-a.js', ['Dashboard-d.js']), 'own-y.js', 'the first in name order of its own');
    assert.equal(deploy.dependency('Dividends-a.js'), 'own-y.js');
    fs.writeFileSync(path.join(build, 'assets', 'Dashboard-d.js'), 'import"./own-y.js";import"./own-z.js";import{x}from"./shared-x.js";');
    assert.throws(() => deploy.dependency('Dividends-a.js', ['Dashboard-d.js']), /imports nothing that the app's entry and Dashboard-d\.js do not/);
    for (const n of ['index-e.js', 'shell-s.js', 'Dashboard-d.js', 'shared-x.js', 'own-y.js', 'own-z.js', 'lazy-w.js']) fs.rmSync(path.join(build, 'assets', n));
    fs.writeFileSync(path.join(build, 'assets', 'Dividends-a.js'), 'export default 1;');
    fs.writeFileSync(path.join(build, 'index.html'), '<!doctype html><html>app</html>');
    deploy.withhold('Holdings-b.js');
    deploy.withhold('Holdings-c.js');
    assert.deepEqual(deploy.restoreAll(), []);
    assert.deepEqual(fs.readdirSync(path.join(build, 'assets')).sort(), ['404.html', 'Dividends-a.js', 'Holdings-b.js', 'Holdings-c.js']);
    assert.equal(state.staged, false);
  } finally {
    server?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const refused = spawnSync(process.execPath, [path.join(root, 'tools/qa/e2e.mjs'), '--base', `https://abc.${PREVIEW}`, '--build', root, '--out', os.tmpdir()], { encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /--build is the build this machine serves at --base/);
});

test('marked rows: their names, the leftovers, the removals', { skip }, () => {
  assert.equal(MARKER, 'E2E ');
  assert.equal(markedName('ab12cd', '  import '), 'E2E ab12cd import');
  assert.throws(() => markedName('nope', 'x'), /six hex digits/);
  assert.throws(() => markedName('ab12cd', ' '), /needs a name/);
  assert.match(runTag(), /^[0-9a-f]{6}$/);
  assert.equal(runTag(() => 0.999), 'ffffff');
  assert.deepEqual(Object.keys(KINDS).sort(), ['account', 'property', 'valuable', 'watchlist']);
  assert.deepEqual(Object.values(KINDS).map((k) => k.table).sort(), ['holdings_accounts', 'properties', 'valuables', 'watchlist_groups']);
  const all = leftoverPath('property', { userId: UID });
  assert.equal(all, `/rest/v1/properties?select=id,name,created_at&user_id=eq.${UID}&name=like.E2E%20*&order=created_at.asc`);
  assert.match(leftoverPath('account', { userId: UID, tag: 'ab12cd' }), /^\/rest\/v1\/holdings_accounts\?.*user_id=eq\.[0-9a-f-]+&name=like\.E2E%20ab12cd%20\*/);
  assert.match(leftoverPath('valuable', { userId: UID, before: '2026-10-10T00:00:00.000Z' }), /&created_at=lt\.2026-10-10T00%3A00%3A00\.000Z&/);
  assert.equal(STALE_MINUTES, 30);
  assert.throws(() => leftoverPath('property', { userId: 'me' }), /no user id/);
  assert.throws(() => leftoverPath('property', { userId: UID, tag: 'x' }), /six hex digits/);
  assert.throws(() => leftoverPath('profiles', { userId: UID }), /no such kind/);
  const gone = removalPath('watchlist', { userId: UID, ids: [ROW, ROW] });
  assert.equal(gone, `/rest/v1/watchlist_groups?user_id=eq.${UID}&name=like.E2E%20*&id=in.(${ROW})`);
  for (const kind of Object.keys(KINDS)) {
    const p = removalPath(kind, { userId: UID, ids: [ROW] });
    assert.ok(p.includes('name=like.E2E%20*') && p.includes(`user_id=eq.${UID}`), kind);
  }
  assert.throws(() => removalPath('property', { userId: UID, ids: [] }), /by their ids/);
  assert.throws(() => removalPath('property', { userId: UID, ids: ['1); drop'] }), /by their ids/);
  assert.throws(() => removalPath('property', { userId: null, ids: [ROW] }), /no user id/);
  assert.throws(() => removalPath('holdings_transactions', { userId: UID, ids: [ROW] }), /no such kind/);
  const runner = read('tools/qa/e2e.mjs');
  assert.match(runner, /janitor\.leftovers\(kind, \{ before \}\)/);
  assert.match(runner, /janitor\.leftovers\(kind, \{ tag \}\)/);
  assert.match(runner, /check: 'stale-leftover'/);
  assert.match(runner, /check: 'other-run'/);
  assert.match(runner, /if \(!pathAndQuery\.startsWith\('\/rest\/v1\/'\)\) throw/);
  assert.match(runner, /fetch\(`\$\{devSupabase\(\)\}\$\{pathAndQuery\}`/);
  assert.equal(DEV, 'https://exampledevprojectref.supabase.co');
  for (const flow of FLOWS) {
    const source = read(`tools/qa/flows/${flow.id}.mjs`);
    if (flow.creates?.length) assert.match(source, /t\.name\(/, `${flow.id} names its rows with the run's marker`);
    assert.doesNotMatch(source, /\bfetch\(|supabase\.co|\.request\.|playwright/, `${flow.id} goes through the page and the runner only`);
    assert.doesNotMatch(source, /\.password\b|QA_ACCOUNTS|accounts\[/, `${flow.id} never handles an account's password`);
  }
});

test('nothing secret reaches a log or the report', { skip }, () => {
  const password = 'Corr3ct-Horse!';
  const jwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: UID, role: 'authenticated' })).toString('base64url')}.c2lnbmF0dXJlLXNpZw`;
  const redact = redactor([password, jwt, null, 'abc']);
  assert.equal(redact(`fill("${password}") failed`), 'fill("***") failed');
  assert.doesNotMatch(redact(`Authorization: Bearer ${jwt}`), /eyJ/);
  assert.doesNotMatch(redact('a token nobody listed: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N'), /eyJ/);
  assert.doesNotMatch(redact('{"access_token":"0123456789abcdef","refresh_token":"fedcba9876543210"}'), /0123456789abcdef|fedcba9876543210/);
  assert.doesNotMatch(redact('apikey=sb_publishable_0123456789'), /0123456789/);
  assert.equal(redact('abc is too short to be a secret'), 'abc is too short to be a secret');
  assert.equal(redact('GET /rest/v1/properties: 401'), 'GET /rest/v1/properties: 401');
  const error = new Error(`locator.fill: Timeout 20000ms exceeded.\nCall log:\n  - fill("${password}")\n  - waiting for getByPlaceholder(/^password$/i)`);
  assert.equal(reason(error, redact), 'locator.fill: Timeout 20000ms exceeded.');
  assert.equal(reason(new Error(`could not sign in with ${password}`), redact), 'could not sign in with ***');
  assert.ok(reason(new Error('x'.repeat(900))).length <= 240);
  const runner = read('tools/qa/e2e.mjs');
  assert.match(runner, /const secrets = Object\.values\(accounts\)\.map\(\(a\) => a\?\.password\);/);
  assert.match(runner, /secrets\.push\(session\.token, seen\.apikey\);/);
  for (const kept of [/text: redact\(text\)/, /reason\(error, redact\)/, /note: \(text\) => result\.notes\.push\(redact\(text\)\)/]) assert.match(runner, kept);
  const signIn = functionBlock(runner, 'signIn');
  assert.doesNotMatch(signIn, /screenshot/);
  assert.match(signIn, /catch \(error\) \{\s*await password\.fill\(''/, 'a sign-in that fails empties the password field before anyone photographs the page');
  assert.doesNotMatch(runner, /console\.log\([^)]*(password|token|apikey)/i);
  assert.match(runner, /parseAccounts\(process\.env\.QA_ACCOUNTS\)/);
  assert.match(read(`${systemPrefix()}ci/cloudbuild-e2e.yaml`), /secretEnv: \['QA_ACCOUNTS'\]/);
});

test('grading, the verdict and the report', { skip }, () => {
  assert.equal(severityOf({ check: 'flow' }), 'P1');
  assert.equal(severityOf({ check: 'leftover' }), 'P1');
  assert.equal(severityOf({ check: 'read-only' }), 'P1');
  assert.equal(severityOf({ check: 'stale-leftover' }), 'P2');
  assert.equal(severityOf({ check: 'other-run' }), 'P2');
  assert.equal(severityOf({ check: 'console', level: 'error' }), 'P2');
  assert.equal(severityOf({ check: 'console', level: 'warning' }), 'P3');
  assert.equal(severityOf({ check: 'tap-target', width: 21, height: 21 }), 'P2');
  assert.equal(severityOf({ check: 'tap-target', width: 43, height: 39 }), 'P3');
  assert.equal(severityOf({ check: 'tap-target', width: 45, height: 19, inline: true }), 'P3');
  assert.equal(severityOf({ check: 'http' }), 'P3');
  const tap = (flow, step, width) => ({ flow, step, check: 'tap-target', what: 'button "x": hit area under 44 px', size: `${width}×40`, width, height: 40 });
  const graded = grade([{ flow: 'a', step: 's1', check: 'console', level: 'warning', what: 'warning: w' }, { flow: 'b', step: 's2', check: 'console', level: 'warning', what: 'warning: w' }, tap('a', 's1', 40), tap('b', 's3', 30), { flow: null, step: null, check: 'stale-leftover', what: 'an earlier run left the property "E2E 000000 x"' }]);
  assert.equal(graded.length, 3);
  assert.deepEqual(graded.map((f) => f.severity), ['P2', 'P3', 'P3']);
  assert.deepEqual([graded[2].flows, graded[2].steps, graded[2].size], [['a', 'b'], ['s1', 's3'], '30×40']);
  const flow = (id, status, steps = [{ name: 'Open', ok: status === 'passed', ms: 1200, shot: `shots/${id}/01-open.png`, error: status === 'passed' ? undefined : 'not there' }]) => ({ id, title: `${id} title`, account: 'test@acme.example', writes: false, browser: 'webkit', status, steps, notes: [], error: status === 'passed' ? null : 'Open: not there', ms: 1200 });
  assert.deepEqual(summary([flow('a', 'passed'), flow('b', 'passed')], graded), { P1: 0, P2: 1, P3: 2, flowsRun: 2, flowsPassed: 2, failed: [], verdict: 'PASSED', line: '2 of 2 flows passed; P1 0, P2 1, P3 2' });
  assert.equal(summary([flow('a', 'passed'), flow('b', 'failed')], []).verdict, 'FAILED');
  assert.deepEqual(summary([flow('a', 'passed'), flow('b', 'failed')], []).failed, ['b']);
  assert.equal(summary([flow('a', 'passed')], grade([{ flow: null, step: null, check: 'leftover', what: 'the run left its property' }])).verdict, 'FAILED', 'a row left behind fails the run');
  assert.equal(summary([], []).verdict, 'FAILED', 'a run of no flow has not passed');
  const html = renderReport({ meta: { run: 'r', target: 'http://127.0.0.1:4173', branch: 'b', commit: 'c', profile: 'iphone-15 (webkit)', started: 's', tag: 'ab12cd' }, flows: [flow('a', 'passed'), flow('b', 'failed')], graded, leftOut: [{ id: 'z', why: 'cannot run here' }] });
  assert.match(html, /<h1>End-to-end flows: FAILED<\/h1>/);
  assert.match(html, /1 of 2 flows passed/);
  assert.match(html, /src="shots\/a\/01-open\.png"/);
  assert.match(html, /✗ Open/);
  assert.match(html, /<b>z<\/b>: cannot run here/);
  assert.match(html, /E2E ab12cd/);
  assert.doesNotMatch(renderReport({ meta: { run: 'r', target: 't', branch: '<b>x</b>', commit: 'c', profile: 'p', started: 's', tag: 'ab12cd' }, flows: [], graded: [] }), /<b>x<\/b>/, 'escaped');
  assert.equal(stepSlug('Reload offline: the Dashboard still shows'), 'reload-offline-the-dashboard-still-shows');
});

test("the import's statement: invented rows, a real workbook", { skip }, () => {
  assert.match(STATEMENT.filename, /^[A-Z]{3}_\d{8}_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.xlsx$/);
  assert.ok(STATEMENT.filename.startsWith(`${STATEMENT.currency}_`));
  const rowsOf = (name) => STATEMENT.sheets.find(([n]) => n === name)[1];
  const table = (name, key) => {
    const rows = rowsOf(name);
    const head = rows.findIndex((r) => r.includes(key));
    return rows.slice(head + 1).map((r) => Object.fromEntries(rows[head].map((h, i) => [h, r[i] ?? null])));
  };
  const closed = table('Closed Positions', 'Position ID').filter((r) => r.Ticker && r['Position ID'] != null);
  const open = table('Open Positions', 'Instrument/Position').filter((r) => r.Type === 'BUY');
  const cash = table('Cash Operations', 'ID').filter((r) => r.Type && !['Total', 'Stock purchase', 'Stock sell'].includes(r.Type));
  assert.equal(closed.length * 2 + open.length + cash.length, STATEMENT.transactions);
  assert.deepEqual([...new Set(open.map((r) => r.Ticker))].sort(), [...STATEMENT.held].sort());
  assert.deepEqual([...new Set([...closed, ...open, ...cash].map((r) => r.Ticker).filter(Boolean))].sort(), [...STATEMENT.tickers].sort());
  for (const type of cash.map((r) => r.Type)) assert.ok(['Deposit', 'Dividend', 'Withholding tax'].includes(type), `${type} is a cash operation the app maps`);
  const bytes = workbook(STATEMENT.sheets);
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.deepEqual(workbook(STATEMENT.sheets), bytes, 'the same rows give the same bytes');
  const XLSX = createRequire(path.join(root, inApp('package.json')))('xlsx');
  const book = XLSX.read(new Uint8Array(bytes), { type: 'array', cellDates: false });
  assert.deepEqual(book.SheetNames, ['Closed Positions', 'Open Positions', 'Cash Operations']);
  const trimmed = (rows) => rows.map((row) => {
    const out = row.map((v) => (v === '' ? null : v));
    while (out.length && out.at(-1) == null) out.pop();
    return out;
  });
  for (const [name, rows] of STATEMENT.sheets) assert.deepEqual(trimmed(XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true, defval: null })), trimmed(rows), name);
  // The flow checks the tickers are known before it imports: an unknown one would add an instrument for every reader.
  const flow = read('tools/qa/flows/import.mjs');
  assert.ok(flow.indexOf('holdings_assets?select=ticker') < flow.indexOf('setInputFiles('), 'the tickers are checked before the file is given to the app');
  assert.match(flow, /t\.check\(!unknown\.length/);
});

test("a run's row, and a table that is not there yet", async () => {
  const findings = { verdict: 'FAILED', P1: 1, P2: 2, P3: 5, leftovers: 0, staleRemoved: 2, profile: 'iphone-15 (webkit)', flows: [{ id: 'sign-in-out', status: 'passed' }, { id: 'import', status: 'failed' }, { id: 'admin', status: 'passed' }] };
  const row = e2eRunRow({ findings, run: '2026-10-10T01-30-00Z_train-0.5.4_e25802ae_e2e_ab12cd', branch: 'train/0.5.4', commit: 'e25802ae', label: 'close-out', target: 'local', status: '1', buildSeconds: '300', provisionSeconds: '50', wallSeconds: '420', report: 'https://r', recordedAt: 't' });
  assert.deepEqual([row.verdict, row.flows, row.flows_passed, row.flows_failed, row.failed, row.p1, row.p2, row.p3, row.leftovers, row.stale_removed, row.profile, row.exit_code, row.cost_usd, row.report_url, row.started_at], ['FAILED', 3, 2, 1, 'import', 1, 2, 5, 0, 2, 'iphone-15 (webkit)', 1, '0.117', 'https://r', '2026-10-10T01:30:00Z']);
  const none = e2eRunRow({ findings: null, run: 'x', status: '1', buildSeconds: '', report: 'https://r' });
  assert.deepEqual([none.verdict, none.flows, none.failed, none.leftovers, none.cost_usd, none.report_url], ['NO-REPORT', null, null, null, null, null]);
  assert.equal(e2eRunRow({ findings: { verdict: 'PASSED', flows: [{ id: 'a', status: 'passed' }] }, run: 'x' }).failed, null);
  assert.equal(e2eRunRow({ findings: { verdict: 'PASSED', findings: [] }, verdict: 'NO-REPORT', run: 'x' }).verdict, 'NO-REPORT');
  assert.equal(e2eRunRow({ findings: { verdict: 'PASSED', findings: [] }, verdict: '', run: 'x' }).verdict, 'PASSED', 'no override given: the file');
  const schema = JSON.parse(read(`${systemPrefix()}quality/schema/e2e_runs.json`));
  assert.deepEqual(Object.keys(row).sort(), writersColumns(schema).sort());
  assert.deepEqual(schema.filter((c) => c.mode === 'REQUIRED').map((c) => c.name), ['run_id', 'recorded_at']);
  const setup = read(`${systemPrefix()}quality/setup.sh`);
  assert.match(setup, /^table e2e_runs started_at branch,verdict "/m);
  assert.ok(VIEWS.includes('e2e_runs_latest'));
  assert.match(read(`${systemPrefix()}quality/views/e2e_runs_latest.sql`), /CREATE OR REPLACE VIEW `\{\{project\}\}\.\{\{dataset\}\}\.e2e_runs_latest`[\s\S]*FROM `\{\{project\}\}\.\{\{dataset\}\}\.e2e_runs`/);
  const warned = [];
  const missing = await record({ e2e_runs: [row] }, { token: 't', fetchImpl: async () => new Response('{"error":{"code":404,"message":"Not found: Table example-project:example_dataset.e2e_runs"}}', { status: 404 }), warn: (line) => warned.push(line), env: {} });
  assert.equal(missing.ok, false);
  assert.equal(warned.length, 1);
  assert.equal(tableMissing(missing.error), true);
  assert.match(warning(missing.error), /e2e_runs is not there yet \(bash rational-trains\/quality\/setup\.sh creates it\): this run was not recorded; nothing else is affected/);
  assert.equal(tableMissing('sweep_runs: 404 Not found: Table example-project:example_dataset.sweep_runs'), false);
  assert.match(warning('e2e_runs: 403 denied'), /^== quality data: not written \(e2e_runs: 403 denied\); nothing else is affected$/);
  const written = await record({ e2e_runs: [row] }, { token: 't', fetchImpl: async () => new Response('{}', { status: 200 }), warn: () => {}, env: {} });
  assert.deepEqual(written, { ok: true, written: { e2e_runs: 1 } });
  const tables = fs.readdirSync(path.join(systemRoot(), 'quality/schema')).map((f) => f.replace(/\.json$/, ''));
  assert.ok(tables.includes('e2e_runs'));
  assert.equal(pendingTable('{ "error": { "code": 404, "message": "Not found: Table example-project:example_dataset.e2e_runs was not found in location EU"', tables), 'e2e_runs');
  assert.equal(pendingTable('Not found: Table example-project:example_dataset.e2e_runz was not found', tables), null, 'a typo is not a table that waits');
  assert.equal(pendingTable('Unrecognized name: verdict at [3:8]', tables), null);
  assert.match(read(`${systemPrefix()}quality/check-views.mjs`), /if \(pending\) console\.log\(`WAIT  /);
  const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'quality/write-e2e-run.mjs'), '--run', 'x', '--status', '0'], { input: JSON.stringify(findings), encoding: 'utf8', env: { ...process.env, RT_QUALITY_OFF: '1' } });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /== quality data: e2e x: not written \(off\)/);
  const wrapper = read(`${systemPrefix()}ci/cloud-e2e.sh`);
  assert.match(wrapper, /write-e2e-run\.mjs[^\n]*\\\n[^\n]*\|\| true/);
  assert.match(wrapper, /\[ \$status -eq 0 \] && \[ "\$verdict" = "PASSED" \]\s*$/);
  assert.match(wrapper, /write-e2e-run\.mjs [^\n]*--verdict "\$verdict"/, "the journal gets the wrapper's verdict");
  assert.ok(wrapper.indexOf('verdict=$(cat "$tmp/verdict")') < wrapper.indexOf('write-e2e-run.mjs --run'), 'read before the writer runs');
  const over = spawnSync(process.execPath, [path.join(systemRoot(), 'quality/write-e2e-run.mjs'), '--run', 'x', '--verdict', 'NO-REPORT'], { input: '{"verdict":"PASSED","findings":[]}', encoding: 'utf8', env: { ...process.env, RT_QUALITY_OFF: '1' } });
  assert.equal(over.status, 0, over.stderr);
});

function flowContext(nav) {
  const page = {
    evaluate: async (fn, arg) => {
      const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
      try {
        return await fn(arg);
      } finally {
        if (saved) Object.defineProperty(globalThis, 'navigator', saved);
        else delete globalThis.navigator;
      }
    },
    waitForTimeout: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10))),
  };
  const t = {
    page,
    reloads: 0,
    reload: async () => {
      t.reloads += 1;
    },
    until: async (read, holds, message, { timeout = 20_000, every = 300 } = {}) => {
      const end = Date.now() + timeout;
      let last;
      for (;;) {
        last = await read();
        if (holds(last)) return last;
        if (Date.now() > end) throw new Error(`${message} (last seen: ${JSON.stringify(last)?.slice(0, 120)})`);
        await page.waitForTimeout(every);
      }
    },
  };
  return t;
}

test('#1004: second-visit fails, and does not hang, when the service worker never installs', { skip, timeout: 10_000 }, async () => {
  const failed = { serviceWorker: { ready: new Promise(() => {}), controller: null, getRegistration: async () => ({ installing: null, waiting: null, active: null }) } };
  await assert.rejects(workerInCharge(flowContext(failed), { timeout: 300 }), /the service worker did not install/);
  const none = { serviceWorker: { ready: new Promise(() => {}), controller: null, getRegistration: async () => undefined } };
  await assert.rejects(workerInCharge(flowContext(none), { timeout: 300 }), /the service worker did not install \(last seen: "no registration"\)/);
  const active = {};
  const installed = { serviceWorker: { ready: Promise.resolve(active), controller: active, getRegistration: async () => ({ installing: null, waiting: null, active }) } };
  const t = flowContext(installed);
  await workerInCharge(t, { timeout: 300 });
  assert.equal(t.reloads, 1, 'installed: reloaded once, and then in charge');
});
