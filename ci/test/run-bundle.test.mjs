// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { asked, bin, boot, bundled, cleanUp, imageRoot, listing, SIGNER, tmp } from './fixtures/bundle-run.mjs';
import { collectReport, environmentRefusal, presign, signerOf, stageBundle, work } from '../../lib/test-executor/bundle.mjs';

after(cleanUp);

let ran;
function runOnce() {
  ran ??= (async () => {
    const { tgz, environment } = bundled();
    const reports = tmp('rt-2226-reports-');
    const staged = await stageBundle({ source: tgz, run: 'run-2226', signer: SIGNER, environment, reports: `folder:${reports}` });
    const image = imageRoot();
    const before = listing(image);
    const worker = await boot({ ...staged.env, RUN_IMAGE_APP: image, APP_ENV: 'EXAMPLE_KEY=example-value\n' }, 'run-2226');
    return { staged, environment, image, before, worker, reports, asked: [...asked] };
  })();
  return ran;
}

// protects: [2226-32c432] a run that reaches its source or puts its report by anything but its two presigned URLs, or needs the launcher's checkout, a writable /app or a .env the bundle carries
test('[2226-32c432] a source-free worker fetches its source and puts its report by presigned URLs alone, with the .env values its suite needs delivered as APP_ENV', { timeout: 180_000 }, async () => {
  const { staged, environment, image, before, worker } = await runOnce();
  assert.equal(worker.status, 0, worker.out);
  assert.deepEqual(environment, { file: '.env', names: ['EXAMPLE_KEY'], secret: 'example-app-env' }, 'the descriptor carries names, never values');
  assert.ok(!JSON.stringify(staged.env).includes('example-value'), 'no value of the .env travels in the run spec');
  assert.deepEqual((await runOnce()).asked, ['PUT run-2226/source.tgz', 'GET run-2226/source.tgz', 'PUT run-2226/report-1.tgz'], 'the launcher puts the source; the run reads it and writes only its report');
  assert.match(worker.out, /^suite EXAMPLE_KEY: example-value$/m);
  assert.match(worker.out, /^suite handles: none$/m, "the two URLs are in no environment a test can read, its ancestors' included");
  assert.ok(worker.out.includes(`suite node_modules: ${fs.realpathSync(path.join(image, 'node_modules'))}`), "the image's installed node_modules, linked");
  assert.deepEqual(listing(image), before, 'the image root is never written');
  assert.deepEqual(fs.readdirSync(worker.tmpdir).filter((n) => n.startsWith('rt-run.')), [], "the bootstrap's scratch is removed");
});

const WRITER = `import fs from 'node:fs';
const report = process.argv[process.argv.indexOf('--report') + 1];
fs.writeFileSync(process.env.WRITE_LOG, JSON.stringify({ args: process.argv.slice(2), workspace: process.env.RUN_WORKSPACE, bucket: process.env.REPORTS_BUCKET, run: process.env.RUN_DIR,
  verdict: JSON.parse(fs.readFileSync(report + '/summary.json', 'utf8')).verdict, files: fs.readdirSync(report).sort() }));
`;

// protects: [2226-4fffc7] a launcher that leaves a run elsewhere out of the journal, or gives its writer a report it did not fetch
test('[2226-4fffc7] the launcher fetches the report by its presigned GET, keeps it in the reports folder and writes the journal from it', { timeout: 180_000 }, async () => {
  const { staged, worker, reports } = await runOnce();
  assert.equal(worker.status, 0, worker.out);
  const writer = path.join(bin, 'writer.mjs');
  fs.writeFileSync(writer, WRITER);
  const log = path.join(bin, 'write.log');
  const before = asked.length;
  const got = await collectReport({ get: staged.reports[0], run: 'run-2226', reports: `folder:${reports}`, writer, env: { ...process.env, WRITE_LOG: log } });
  assert.deepEqual(got, { status: 0, uploaded: true });
  assert.deepEqual(asked.slice(before), ['GET run-2226/report-1.tgz']);
  const write = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual(write.args.filter((_, i) => i !== 1), ['--report', '--run', 'run-2226', '--uploaded', '1', '--inbox', '']);
  assert.deepEqual([write.verdict, write.run, write.bucket], ['PASSED', 'run-2226', `folder:${reports}`]);
  assert.match(write.workspace, /\/rt-run\.[^/]+\/app$/, "the run's own workspace, for the journal's paths");
  assert.ok(write.files.includes('vitest.json') && !write.files.includes('run-workspace.txt'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(reports, 'run-2226/summary.json'), 'utf8')).verdict, 'PASSED');
  const html = fs.readFileSync(path.join(reports, 'run-2226/report.html'), 'utf8');
  assert.ok(html.includes(`file://${reports}/run-2226/`) && !html.includes('/rt-run.'), "the report's links name where the launcher keeps it, never the run's scratch");
});

// protects: a run whose suite needs .env values starting without them, RUN_APP_ENV_SECRET=none taken for a delivery, a delivered .env dropped, or a launcher with no signer staging nothing silently
test('#2226 a run without the .env values its suite reads, or with no signer, is refused with the reason, nothing run', { timeout: 180_000 }, async () => {
  const { tgz, environment } = bundled();
  const staged = await stageBundle({ source: tgz, run: 'run-2226-no-env', signer: SIGNER, environment, reports: `folder:${tmp('rt-2226-reports-')}` });
  const before = asked.length;
  const worker = await boot({ ...staged.env, RUN_IMAGE_APP: imageRoot(), RUN_APP_ENV_SECRET: 'none' }, 'run-2226-no-env');
  assert.equal(worker.status, 64, worker.out);
  assert.match(worker.out, /!! the product's tests read EXAMPLE_KEY from \.env, and this run was given no \.env: deliver the secret example-app-env as APP_ENV \(#2226\)\. No test ran/);
  assert.doesNotMatch(worker.out, /suite EXAMPLE_KEY/);
  assert.deepEqual(asked.slice(before), ['GET run-2226-no-env/source.tgz'], 'no report goes up');

  const unnamed = await stageBundle({ source: tgz, run: 'run-2226-unnamed', signer: SIGNER, environment: { ...environment, names: [] }, reports: `folder:${tmp('rt-2226-reports-')}` });
  const delivered = await boot({ ...unnamed.env, RUN_IMAGE_APP: imageRoot(), APP_ENV: 'EXAMPLE_KEY=example-value\n' }, 'run-2226-unnamed');
  assert.equal(delivered.status, 0, delivered.out);
  assert.match(delivered.out, /^suite EXAMPLE_KEY: example-value$/m, "a delivered .env is written though the launcher's checkout named none");

  assert.match(environmentRefusal({ ...environment, secret: null }, 'OTHER=1\n') ?? '', /given a \.env without them: RT_APP_ENV_SECRET names no secret to deliver them from/);
  assert.equal(environmentRefusal({ file: '.env', names: [], secret: null }, undefined), null, 'a product whose tests read no .env needs none');
  assert.throws(() => signerOf({ get: () => null }), /RT_TEST_BUNDLE_SIGNER is unset: a run elsewhere takes its source and puts its report by presigned URLs/);
  assert.throws(() => presign('cmd:echo not-a-url', 'GET', 'r/source.tgz'), /RT_TEST_BUNDLE_SIGNER could not sign GET r\/source\.tgz: exit 0, no URL printed/);
});

// protects: [2466-7be1d6] a missing value named in the wrong words, or a run with no names wanted refused
test('[2466-7be1d6] environmentRefusal names the missing values and where they come from, and refuses nothing a run does not read', () => {
  assert.equal(environmentRefusal(null, undefined), null);
  assert.equal(environmentRefusal({ file: '.env', names: ['A'], secret: null }, 'export A=1\n'), null);
  assert.equal(environmentRefusal({ file: 'app/.env', names: ['A', 'B'], secret: 'app-env' }, 'A=1\n'), "the product's tests read B from app/.env, and this run was given a .env without them: deliver the secret app-env as APP_ENV (#2226). No test ran");
  assert.equal(environmentRefusal({ file: '.env', names: ['A'], secret: null }, undefined), "the product's tests read A from .env, and this run was given no .env: RT_APP_ENV_SECRET names no secret to deliver them from (#2226). No test ran");
});

const RECORDER = `import fs from 'node:fs';
const [, ws] = process.argv.slice(2);
const keys = ['HOME', 'RUN_JOURNAL', 'REPORTS_BUCKET', 'RUN_REPORT_BY', 'RUN_INSTALL_HERE', 'RUN_APP_ENV_SECRET', 'APP_ENV', 'KEPT'];
fs.writeFileSync(process.env.STANDIN_LOG, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), env: Object.fromEntries(keys.map((k) => [k, process.env[k] ?? null])), workspace: fs.readdirSync(ws).sort() }));
`;

/** A bootstrap's scratch with `src` unpacked, an image root, and a stand-in for run-tests.sh that records what it was given. @param {string[] | null} puts */
function scratch(puts) {
  const root = tmp('rt-2466-root-');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/package.json'), '{}');
  if (puts) fs.writeFileSync(path.join(root, 'puts'), puts.join(' '));
  const image = path.join(tmp('rt-2466-image-'), 'app');
  fs.mkdirSync(path.join(image, 'node_modules/fake'), { recursive: true });
  for (const name of ['package.json', 'tool.txt']) fs.writeFileSync(path.join(image, name), name);
  const recorder = path.join(bin, `${path.basename(root)}-recorder.mjs`);
  fs.writeFileSync(recorder, RECORDER);
  const standIn = path.join(bin, `${path.basename(root)}-run-tests.sh`);
  fs.writeFileSync(standIn, `node ${JSON.stringify(recorder)} "$@"\nexit "\${STANDIN_EXIT:-0}"\n`);
  return { root, image, standIn, log: path.join(bin, `${path.basename(root)}.json`) };
}

/** @param {string} key @param {string} dir */
async function fetched(key, dir) {
  const res = await fetch(presign(SIGNER, 'GET', key));
  assert.equal(res.status, 200);
  const unpacked = spawnSync('tar', ['-xzf', '-', '-C', dir], { input: Buffer.from(await res.arrayBuffer()) });
  assert.equal(unpacked.status, 0, String(unpacked.stderr));
}

// protects: [2466-7be1d6] the worker in-process: its part's PUT, the workspace and the image's links, the .env handed over, the run's own report place and exit
test("[2466-7be1d6] work runs the tests in a fresh workspace with the image's files linked, puts the part's report by its own URL and answers the run's exit", async (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const { root, image, standIn, log } = scratch([presign(SIGNER, 'PUT', 'w-2466/report-1.tgz'), presign(SIGNER, 'PUT', 'w-2466/report-2.tgz')]);
  const env = { PATH: process.env.PATH, STANDIN_LOG: log, STANDIN_EXIT: '3', KEPT: 'kept', RUN_IMAGE_APP: image, RUN_REPORTS_AT: 'folder:/reports', RUN_TEST_ENV: JSON.stringify({ file: '.env', names: ['EXAMPLE_KEY'], secret: 'app-env' }), APP_ENV: 'EXAMPLE_KEY=v\n' };
  assert.equal(await work(root, ['--part', '2/2'], env, standIn), 3);
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  const ws = seen.args[1];
  assert.deepEqual([seen.cwd, seen.args, path.relative(root, ws)], [path.join(root, 'src'), ['--workspace', ws, '--part', '2/2'], 'app']);
  assert.deepEqual(seen.workspace, ['node_modules', 'tool.txt'], "the image's files the bundle lacks are linked in, never one the source carries");
  assert.deepEqual(seen.env, { HOME: path.join(root, 'home'), RUN_JOURNAL: 'host', REPORTS_BUCKET: 'folder:/reports', RUN_REPORT_BY: 'launcher', RUN_INSTALL_HERE: '', RUN_APP_ENV_SECRET: 'app-env', APP_ENV: 'EXAMPLE_KEY=v\n', KEPT: 'kept' });
  const report = tmp('rt-2466-report-');
  await fetched('w-2466/report-2.tgz', report);
  assert.equal(fs.readFileSync(path.join(report, 'run-workspace.txt'), 'utf8'), ws);
  assert.ok(!fs.existsSync(root), "the bootstrap's scratch is removed");
  assert.equal(said.mock.callCount(), 0);
});

// protects: [2466-7be1d6] a report that did not go up passed as a green run, or a run with no .env given the secret's name
test('[2466-7be1d6] work: a report that cannot go up fails a passing run and says so; no .env given reads RUN_APP_ENV_SECRET=none and the run reports into its own folder', async (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const { root, image, standIn, log } = scratch([presign(SIGNER, 'GET', 'w-2466-up/report-1.tgz')]);
  assert.equal(await work(root, [], { PATH: process.env.PATH, STANDIN_LOG: log, RUN_IMAGE_APP: image }, standIn), 1);
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual([seen.args.slice(2), seen.env.REPORTS_BUCKET, seen.env.RUN_APP_ENV_SECRET, seen.env.APP_ENV], [[], `folder:${path.join(root, 'out')}`, 'none', null]);
  assert.deepEqual(said.mock.calls.map((c) => c.arguments[0]), ['!! the report did not go up: HTTP 403: the launcher has no report of this run']);
});

// protects: [2466-7be1d6] a run started without its part's PUT or without the .env values its suite reads
test('[2466-7be1d6] work refuses, nothing run, a part with no presigned PUT and a run missing the .env values its suite reads', async (t) => {
  const said = t.mock.method(console, 'error', () => {});
  for (const [puts, args, env, why] of /** @type {const} */ ([
    [null, [], {}, "!! the run names no presigned PUT for part 1's report (RUN_REPORT_PUT, #2226): no test ran"],
    [['http://127.0.0.1/one'], ['--part', '2/2'], {}, "!! the run names no presigned PUT for part 2's report (RUN_REPORT_PUT, #2226): no test ran"],
    [['http://127.0.0.1/one'], [], { RUN_TEST_ENV: JSON.stringify({ file: '.env', names: ['EXAMPLE_KEY'], secret: null }) }, "!! the product's tests read EXAMPLE_KEY from .env, and this run was given no .env: RT_APP_ENV_SECRET names no secret to deliver them from (#2226). No test ran"],
  ])) {
    const { root, standIn, log } = scratch(puts ? [...puts] : null);
    assert.equal(await work(root, [...args], { PATH: process.env.PATH, STANDIN_LOG: log, ...env }, standIn), 64);
    assert.equal(said.mock.calls.at(-1)?.arguments[0], why);
    assert.ok(!fs.existsSync(log), 'no test ran');
    assert.ok(!fs.existsSync(path.join(root, 'puts')), 'the URLs are not left on disk');
  }
});
