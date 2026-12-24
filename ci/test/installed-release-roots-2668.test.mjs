import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { ENV_FILE, PRODUCT_FILE } from '../../lib/settings.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { ledgerFile, readLedger } from '../../lib/update-migrations.mjs';
import { addressFile } from '../../train/ops/hub-address.mjs';
import { assetNames } from '../../train/release-artifact.mjs';
import { N, N1, SOURCE, world } from './fixtures/seamless/world.mjs';

const w = world();
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));

// One machine: the release laid as bin/install.sh lays it, in a home that is a repository with settings of its own.
const home = path.join(w.dir, 'machine');
const laid = path.join(releasesDir(home), N1);
const release = path.join(laid, SYSTEM_FOLDER);
fs.mkdirSync(laid, { recursive: true });
execFileSync('tar', ['-xzf', path.join(w.hub, `${SOURCE}.releases`, `v${N1}`, assetNames(N1)[0]), '-C', laid]);
fs.writeFileSync(path.join(home, 'crontab'), '');
fs.writeFileSync(path.join(home, ENV_FILE), 'RT_DEPLOYMENT=dotfiles\nRT_REPO_OWNER=nobody\n');
fs.writeFileSync(path.join(home, PRODUCT_FILE), 'RT_PRODUCTION_URL=https://dotfiles.example.test\n');

const shop = w.product('shop', { named: true });
const kiosk = w.product('kiosk');
shop.git(home, 'init', '-q');
// The second product is a release ahead of the first, chose the other mode and names no deployment.
execFileSync(process.execPath, [path.join(release, 'ci/copy-refresh.mjs'), '--root', kiosk.checkout, '--to', `v${N1}`, '--source', SOURCE], { env: kiosk.env, stdio: 'pipe' });
fs.appendFileSync(path.join(kiosk.checkout, PRODUCT_FILE), 'RT_AUTOPILOT=soft\n');
kiosk.git(kiosk.checkout, 'add', '-A');
kiosk.git(kiosk.checkout, 'commit', '-qm', `the copy at ${N1}`);
kiosk.git(kiosk.checkout, 'push', '-q', 'origin', 'HEAD:main');

const { DISPATCH_CHECKOUT: _checkout, DISPATCH_WORKTREE: _worktree, ...machine } = { ...shop.env, HOME: home };

/** @param {string[]} args @param {{ cwd?: string, env?: Record<string, string> }} [o] */
function run([tool, ...args], { cwd = w.dir, env = {} } = {}) {
  const r = spawnSync(process.execPath, [path.join(release, tool), ...args], { cwd, env: { ...machine, ...env }, encoding: 'utf8', timeout: 300_000 });
  return { code: r.status, out: r.stdout.trim(), text: `${r.stdout}${r.stderr}` };
}
/** @type {ReturnType<typeof run> | undefined} */
let checked;
const shopCheck = () => (checked ??= run(['train/update.mjs', '--check', '--root', shop.checkout]));
/** Every file under `dir` with its content, a repository's own folder left out. @param {string} dir */
const files = (dir) =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !path.relative(dir, e.parentPath).split(path.sep).includes('.git'))
    .map((e) => `${path.relative(dir, path.join(e.parentPath, e.name))} ${createHash('sha256').update(fs.readFileSync(path.join(e.parentPath, e.name))).digest('hex')}`).sort();
/** A script over the release's own modules. @param {string} body */
const over = (body) => ['--input-type=module', '-e', `const at = (rel) => import(${JSON.stringify(`file://${release}/`)} + rel); console.log(JSON.stringify(await (async () => { ${body} })()));`];
/** It, started in the first product. @param {string} body @param {Record<string, string>} [env] */
const script = (body, env = {}) => spawnSync(process.execPath, over(body), { cwd: shop.checkout, env: { ...machine, ...env }, encoding: 'utf8' });
/** What it answers for the product RT_PRODUCT_ROOT names. @param {string} product @param {string} body */
const answer = (product, body) => {
  const r = script(body, { RT_PRODUCT_ROOT: product });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

// protects: one release serving two products reading the first one's version, settings or deployment for the second, or writing in a live copy before its trial
test('[2668-4e453b] one installed release checks two products: each its own version, settings and deployment, and no live file changed', () => {
  const was = [shop.checkout, kiosk.checkout, release].map(files);
  const checks = [shopCheck(), run(['train/update.mjs', '--check', '--to', `v${N}`, '--root', kiosk.checkout])];
  const seen = checks.map(({ code, text }) => ({ code, installed: /^installed (\S+);/m.exec(text)?.[1], trial: /^the trial worktree: (\S+) /m.exec(text)?.[1], mode: /^ {2}autopilot: (\S+) \((.+?),/m.exec(text)?.slice(1), passed: text.includes('the trial: passed, then discarded (--check): nothing was changed') }));
  assert.deepEqual(seen, [
    { code: 0, installed: N, trial: path.join(path.dirname(shop.checkout), 'rational-trains-update-shop'), mode: ['full', 'the system level'], passed: true },
    { code: 0, installed: N1, trial: path.join(path.dirname(kiosk.checkout), 'rational-trains-update-checkout'), mode: ['soft', 'the project level'], passed: true },
  ], checks.map((c) => c.text).join('\n'));
  assert.deepEqual([shop.checkout, kiosk.checkout, release].map(files), was);
  assert.deepEqual([shop, kiosk].map((p) => p.git(p.checkout, 'status', '--porcelain')), ['', '']);
});

// protects: an installed release with no product acting on the folder it was started in, or on the folder above its own
test('[2668-76d9f6] with no product named every tool of the update refuses with both ways to name one, and writes nothing', () => {
  const was = [home, shop.checkout].map(files);
  for (const args of [['train/update.mjs', '--check'], ['train/update.mjs', '--yes'], ['train/update-changes.mjs'], ['train/update-trial.mjs', '--to', `v${N1}`], ['train/catch-up.mjs']]) {
    const r = run(args, { cwd: shop.checkout });
    const flag = args[0] === 'train/catch-up.mjs' ? '--repo' : '--root';
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, new RegExp(`^[\\w-]+: this is an installed release .*${flag} DIR, or in RT_PRODUCT_ROOT\\n$`), args.join(' '));
  }
  assert.match(script("return (await at('lib/system-root.mjs')).productRoot();").stderr, /Error: this is an installed release .*--root DIR, or in RT_PRODUCT_ROOT/);
  assert.deepEqual([home, shop.checkout].map(files), was);
});

// protects: the settings of a home that is itself a repository read as the product's
test('[2668-ebe846] a .git, a rational-trains.env and a product file in the home above the release give no setting', () => {
  const read = (/** @type {string} */ name, /** @type {Record<string, string>} */ env) => run(['lib/settings.mjs', name], { cwd: home, env });
  assert.equal(read('RT_REPO_OWNER', { RT_PRODUCT_ROOT: kiosk.checkout }).out, 'example-owner');
  assert.equal(answer(kiosk.checkout, "return (await at('lib/files.mjs')).deploymentOf();"), null);
  assert.equal(answer(kiosk.checkout, "return (await at('lib/settings.mjs')).loadSettings().get('productionUrl') ?? null;"), null);
  const none = read('RT_REPO_OWNER', {});
  assert.notEqual(none.code, 0);
  assert.match(none.text, /name the product's checkout with --root DIR, or in RT_PRODUCT_ROOT/);
});

// protects: a command printed for a person that runs the releases' folder, which the next install moves away from
test("[2668-5b306b] what an installed release prints for a person runs the product's own copy", () => {
  const check = shopCheck();
  assert.match(check.text, new RegExp(`^ {2}to update: node rational-trains/train/update\\.mjs --to v${N1.replaceAll('.', '\\.')}$`, 'm'));
  const caught = run(['train/catch-up.mjs', '--dry-run', '--repo', shop.checkout]);
  assert.match(caught.text, /plugin/, caught.text);
  for (const { text } of [check, caught]) assert.ok(!text.includes(releasesDir(home)), text);

  const printed = `
    const { systemPrefix, productRoot } = await at('lib/system-root.mjs');
    const { refreshPlan } = await at('lib/plugin-refresh.mjs');
    const { bringHub } = await at('train/catch-up.mjs');
    const running = async () => ({ pid: 1, port: 1, version: '${N}', code: 'x', supervised: false, service: null });
    const hub = await bringHub({ home: ${JSON.stringify(home)}, dryRun: false, inPage: true, primary: productRoot(), ops: { running, source: () => ({ from: null, release: null, unread: [] }) } });
    return [systemPrefix(), refreshPlan({ root: productRoot(), to: '${N1}' }).argv[0], hub.line.split('node ').at(-1)];`;
  const own = path.join(w.dir, 'system');
  assert.deepEqual(answer(shop.checkout, printed), ['rational-trains/', path.join(shop.checkout, SYSTEM_FOLDER, 'lib/plugin-refresh.mjs'), path.join(shop.checkout, SYSTEM_FOLDER, 'train/catch-up.mjs')]);
  assert.deepEqual(answer(own, printed), ['', path.join(own, 'lib/plugin-refresh.mjs'), path.join(own, 'train/catch-up.mjs')]);
});

// protects: the machine step's child, a copy's own tool, taking the product the installed release was given for the tree it lives in
test("#2668 the machine step of an installed release runs the dispatcher's copy on that copy's own tree", () => {
  kiosk.git(kiosk.wt, 'checkout', '-q', '--detach', kiosk.git(kiosk.checkout, 'rev-parse', 'HEAD'));
  const r = run(['train/update.mjs', '--machine', '--root', kiosk.checkout], { env: kiosk.env });
  assert.equal(r.code, 0, r.text);
  assert.equal(readLedger(ledgerFile(kiosk.home, null)).migrated, N1, r.text);
});

// protects: the catch-up of an installed release leaving the hub on, or moving it to, the release's code in place of the product's
test("#2668 the catch-up of an installed release hands the hub over to the product's own copy", async () => {
  const stand = path.join(w.dir, 'old-hub.mjs');
  fs.writeFileSync(stand, `import http from 'node:http';
import { addressFile, removeAddress, writeAddress } from '${path.join(release, 'train/ops/hub-address.mjs')}';
const s = http.createServer((req, res) => res.end(JSON.stringify({ pid: process.pid, version: '0.0.1', code: 'old', service: null })));
s.listen(0, '127.0.0.1', () => { writeAddress(addressFile(), { port: s.address().port, pid: process.pid }); console.log('listening'); });
process.on('SIGTERM', () => { removeAddress(addressFile(), process.pid); process.exit(0); });
`);
  const old = spawn(process.execPath, [stand], { cwd: w.dir, env: machine, stdio: ['ignore', 'pipe', 'inherit'] });
  let next = null;
  try {
    await once(old.stdout, 'data');
    // Not spawnSync: this process must reap the old hub, or the handover sees it alive. RT_PRODUCT_ROOT names the other product.
    const { stdout } = await promisify(execFile)(process.execPath, over(`
      const { bringHub, hubOps } = await at('train/catch-up.mjs');
      const { runningHub } = await at('train/ops/hub-address.mjs');
      const [home, primary] = ${JSON.stringify([home, shop.checkout])};
      const step = await bringHub({ home, dryRun: false, inPage: false, primary, ops: hubOps({ home, env: process.env, primary, deployment: 'shop' }) });
      return { step, hub: await runningHub({ home }) };`), { cwd: shop.checkout, env: { ...machine, RT_PRODUCT_ROOT: kiosk.checkout } });
    const { step, hub } = JSON.parse(stdout);
    next = hub?.pid === old.pid ? null : (hub?.pid ?? null);
    assert.deepEqual([step.ok, hub?.version, hub?.script], [true, N, path.join(shop.checkout, SYSTEM_FOLDER, 'train/ops/hub.mjs')], JSON.stringify(step));
  } finally {
    old.kill('SIGKILL');
    if (next) process.kill(next, 'SIGTERM');
    if (next) await pollUntil(() => (fs.existsSync(addressFile(home)) ? null : true), { timeoutMs: 30_000, everyMs: 50 });
  }
});

// protects: the roots of a product's copy and of the system's own checkout moved by the installed release's
test('[2668-a8fbc2] system-root.test.mjs passes as it stands, and a copy still takes no other product', () => {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const r = spawnSync(process.execPath, ['--test', fileURLToPath(new URL('system-root.test.mjs', import.meta.url))], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const other = spawnSync(process.execPath, [path.join(shop.checkout, SYSTEM_FOLDER, 'train/update.mjs'), '--check', '--root', kiosk.checkout], { cwd: shop.checkout, env: shop.env, encoding: 'utf8' });
  assert.equal(other.status, 2, other.stdout + other.stderr);
  assert.ok(other.stderr.includes(`is not ${shop.checkout}, the checkout this copy serves`), other.stderr);
});
