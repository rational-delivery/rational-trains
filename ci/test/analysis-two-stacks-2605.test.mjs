// #2589's sixth criterion over its class cars: one Python product with its own tools, one installed repository with no baselines.
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { onPath } from '../static/on-path.mjs';
import { SIDE_LABELS } from '../../lib/boundary.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { checkDeployment, MARK } from '../../train/deployment.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const GAUGE = path.join(FIXTURES, 'gauge-i');
const STAND_INS = ['uv', 'protoc', 'pytest', 'ruff', 'mypy', 'bandit', 'mutmut'];
const FACTORYS = ['crapper', 'mutator', 'semgrep', 'gitleaks', 'osv-scanner'];
const EVERY = ANALYSIS_CLASSES.map((c) => c.id);
const REPO = 'example-owner/example-product';
const LIMIT_MS = 240_000;
/** Where the tools' stand-in mutmut finds the mutant no test catches. */
const SURVIVOR = 'app/auth.py:20';
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (name) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `rt-2605-${name}-`)));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value, mode = 0o644) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode }));
const commit = (dir, message) => (git(dir, 'add', '-A'), git(dir, 'commit', '-q', '-m', message), git(dir, 'rev-parse', 'HEAD'));
const by = (classes) => Object.fromEntries(classes.map((c) => [c.class, c]));
const inState = (classes, state) => classes.filter((c) => c.state === state).map((c) => c.class);

/** This machine's PATH without `names`: a folder that holds one is mirrored without it. @param {string[]} names */
const pathWithout = (names) =>
  String(process.env.PATH).split(path.delimiter).filter(Boolean).map((dir) => {
    if (!names.some((name) => onPath(name, { PATH: dir }))) return dir;
    const mirror = scratch('path');
    for (const file of fs.readdirSync(dir)) if (!names.includes(file)) fs.symlinkSync(path.join(dir, file), path.join(mirror, file));
    return mirror;
  }).join(path.delimiter);

/** @type {string} */
let bare;
/** @type {string} */
let system;
before(() => {
  bare = pathWithout([...STAND_INS, ...FACTORYS]);
  system = copySystem(path.join(scratch('system'), 'rational-trains'), { tests: false });
});

/** A PATH with each of `commands` first on it, its script given. @param {Record<string, string>} commands */
function pathWith(commands) {
  const bin = scratch('bin');
  for (const [name, script] of Object.entries(commands)) write(path.join(bin, name), `#!/bin/sh\n${script}\n`, 0o755);
  return `${bin}${path.delimiter}${bare}`;
}
const standIns = (names) => pathWith(Object.fromEntries(names.map((name) => [name, `exec '${process.execPath}' '${path.join(GAUGE, 'tools.mjs')}' ${name} "$@"`])));

/** A product's checkout with the system in it, on `main`, which its origin has too. @param {string} from @param {string} name @param {string} [conf] */
function installed(from, name, conf = '') {
  const dir = path.join(scratch(name), name);
  fs.cpSync(from, dir, { recursive: true });
  fs.cpSync(system, path.join(dir, 'rational-trains'), { recursive: true });
  fs.appendFileSync(path.join(dir, PRODUCT_FILE), conf);
  write(path.join(dir, '.gitignore'), 'rational-trains.env\n');
  write(path.join(dir, 'rational-trains.env'), `RT_GCP_PROJECT=none\nRT_REPO_OWNER=${REPO.split('/')[0]}\nRT_REPO_NAME=${REPO.split('/')[1]}\n`);
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, 'installed');
  return dir;
}
const onOrigin = (dir) => git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

/** @param {string} dir @param {string} PATH @param {string} cmd @param {string[]} args */
function inProduct(dir, PATH, cmd, args) {
  const outer = Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|RT_|XDG_|GCLOUD_|REPORTS_BUCKET$|BUILD_ID$|BQ_)/.test(k));
  const HOME = scratch('home');
  const env = { ...Object.fromEntries(outer), PATH, HOME, RT_TEST_REAL_HOME: HOME, TMPDIR: scratch('tmp'), RT_GCP_PROJECT: 'none', RT_TEST_EXECUTOR: 'local', RT_QUALITY_OFF: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const r = spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8', timeout: LIMIT_MS });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, HOME };
}

/** cloud-test.sh on this machine: its exit, its log, and the run's summary and page. @param {string} dir @param {string} PATH */
function run(dir, PATH) {
  const r = inProduct(dir, PATH, 'bash', ['rational-trains/ci/cloud-test.sh']);
  const reports = path.join(r.HOME, '.rational-trains/reports');
  const [name] = fs.existsSync(reports) ? fs.readdirSync(reports) : [];
  assert.ok(name, r.out);
  const report = path.join(reports, name);
  return { ...r, summary: json(path.join(report, 'summary.json')), html: fs.readFileSync(path.join(report, 'report.html'), 'utf8') };
}

/** The Python product on a car that changed app/auth.py, its classes mapped on main by files of its own. @param {string} name @param {object} mutation the class's record */
function shopAt(name, mutation) {
  const dir = installed(path.join(GAUGE, 'product'), name);
  fs.cpSync(path.join(GAUGE, 'classes'), dir, { recursive: true });
  const record = path.join(dir, '.rational/classes.json');
  write(record, { ...json(record), mutation });
  const conf = path.join(dir, PRODUCT_FILE);
  fs.writeFileSync(conf, `${fs.readFileSync(conf, 'utf8').replace(/^RT_GATES=.*$/m, '$& ruff mutmut').replace(/^RT_SYSTEM_LANES=run\n/m, '')}RT_ANALYSIS_CLASSES=.rational/classes.json\n`);
  const mapped = commit(dir, "the classes, by the shop's own tools");
  onOrigin(dir);
  git(dir, 'switch', '-q', '-c', 'feat/9-logout');
  fs.appendFileSync(path.join(dir, 'app/auth.py'), '\n\ndef logout(user):\n    return None\n');
  commit(dir, 'a car');
  return { dir, mapped };
}

/** @param {() => any} make */
const once = (make) => {
  let kept;
  return () => (kept ??= make());
};
const shop = once(() => shopAt('shop', { policy: 'report' }));
const reported = once(() => run(shop().dir, standIns(STAND_INS)));
const gated = once(() => run(shopAt('gated', { policy: 'gate', limit: 0 }).dir, standIns(STAND_INS)));
const failedTools = (r) => r.summary.staticAnalysis.tools.filter((t) => t.failed).map((t) => t.tool);

/** The deployment check's two items of the classes and the checks off, with the commands of `PATH` alone. @param {string} root @param {string} PATH */
async function itemsOf(root, PATH) {
  const refuse = () => assert.fail('not asked here');
  const home = scratch('home');
  const [RT_REPO_OWNER, RT_REPO_NAME] = REPO.split('/');
  const io = { env: { HOME: home, RT_GCP_PROJECT: 'none', RT_REPO_OWNER, RT_REPO_NAME }, root, home, codeRoot: root, has: (bin) => onPath(bin, { PATH }), probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gh: () => null, gcloud: () => null }, gh: refuse, run: () => null, query: async () => refuse(), secret: refuse, httpStatus: async () => 0, codexSandbox: () => ({ ok: true }) };
  const { lines } = await checkDeployment(/** @type {any} */ (io));
  const item = (name) => String(lines.find((l) => l.includes(name))).trim();
  return { classes: item('the analysis classes (RT_ANALYSIS_CLASSES)'), off: item('the checks off (RT_CHECK_DECISIONS)') };
}
const factorys = () => pathWith(Object.fromEntries(FACTORYS.map((name) => [name, 'exit 1'])));

// protects: a class only a shipped tool, or an edit of the core, can fill
test("[2605-c70bdb] the Python product's own tools measure lint, types, patterns and mutation by its own files alone, duplication is put aside with its reason, and the rest is unmapped", async () => {
  const { dir, mapped } = shop();
  const files = git(dir, 'show', '--format=', '--name-only', mapped).split('\n').sort();
  assert.deepEqual(files, ['.rational/baseline/mutmut.json', '.rational/baseline/ruff.json', '.rational/classes.json', '.rational/static/mutmut.json', '.rational/static/ruff.json', PRODUCT_FILE]);
  const r = reported();
  assert.deepEqual([r.status, r.summary.verdict, r.summary.staticAnalysis.verdict], [0, 'PASSED', 'PASSED'], r.out);
  const { classes } = r.summary.staticAnalysis;
  const c = by(classes);
  assert.deepEqual(inState(classes, 'measured'), ['mutation', 'patterns', 'lint', 'types']);
  assert.deepEqual([c.lint.reason, c.types.reason, c.patterns.reason], ['ruff: 0 findings; lint: passed, nothing counted', 'typecheck: 0 findings', 'bandit: 4 findings']);
  assert.deepEqual([c.duplication.state, c.duplication.reason], ['inapplicable', 'two small modules, nothing to copy between']);
  const rest = EVERY.filter((id) => !['mutation', 'patterns', 'lint', 'types', 'duplication'].includes(id));
  assert.deepEqual(inState(classes, 'unmapped'), rest);
  assert.match(r.out, new RegExp(`^ {3}classes: 4 measured, 7 unmapped \\(${rest.join(', ')}\\), 1 inapplicable$`, 'm'));
  const item = (await itemsOf(dir, standIns(STAND_INS))).classes;
  assert.ok(item.includes(`: unmapped: ${rest.join(', ')}; node `), item);
});

// protects: a mutant no test notices lost between the product's tool and the page a person reads
test("[2605-d92762] the seeded surviving mutant is in report.html at its file and line, and among summary.json's outcomes with the sample it is of", () => {
  const r = gated();
  const outcomes = { caught: 3, survived: 1, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'changed', complete: true, baseline: 'passed', score_pct: 75 };
  for (const one of [r, reported()]) {
    assert.deepEqual(one.summary.staticAnalysis.tools.find((t) => t.tool === 'mutmut').mutation, outcomes);
    assert.equal(by(one.summary.staticAnalysis.classes).mutation.tools[0].sample, 'changed');
    assert.match(one.html, /<tr><td>mutmut<\/td><td>the changed files<\/td><td>75%<\/td><td>3<\/td><td>1<\/td>/);
  }
  assert.match(r.html, new RegExp(`<code>mutmut · mutant-survived</code>[^]{0,200}<pre>in the files this branch changed:\n${SURVIVOR}</pre>`));
});

// protects: a survivor no policy holds counted on the page, and its place said nowhere
test('[2649-0d17b2] a surviving mutant of a class at report is on report.html at its file and line, and the run passes as before', () => {
  const r = reported();
  assert.match(r.html, new RegExp(`<p><code>mutant-survived</code>, where:</p><pre>${SURVIVOR}</pre>`));
  assert.deepEqual([r.status, r.summary.verdict, r.summary.staticAnalysis.verdict, failedTools(r)], [0, 'PASSED', 'PASSED', []], r.out);
});

// protects: a tool gone from the machine read as a class nobody mapped, or as one with nothing found
test('[2605-3ed748] with bandit off the PATH, patterns reads failed to run and names the command, in the run and in the deployment check', async () => {
  const PATH = standIns(STAND_INS.filter((name) => name !== 'bandit'));
  const r = run(shop().dir, PATH);
  const { classes } = r.summary.staticAnalysis;
  const said = 'bandit: not installed on this machine: bandit';
  assert.deepEqual([by(classes).patterns.state, by(classes).patterns.reason], ['failed to run', said], r.out);
  assert.deepEqual(inState(classes, 'measured'), ['mutation', 'lint', 'types'], 'the others as before');
  assert.match(r.out, /^ {3}classes: .*, 1 failed to run \(patterns\), /m);
  assert.match(r.out, /^ {3}bandit .*not installed on this machine: bandit/m);
  assert.ok(r.html.includes('<td>patterns</td><td class="bad">failed to run</td><td><code>bandit</code> (pinned 1.7.10): not installed on this machine: bandit</td>'));
  const item = (await itemsOf(shop().dir, PATH)).classes;
  assert.ok(item.includes(`not run here: patterns (${said})`), item);
});

// protects: the owner's gate on survivors holding nothing, or a class only reported stopping a car
test('[2605-be7474] mutation at gate with limit 0 fails the run on the survivor alone, and at report it fails nothing over the same enforced baseline', () => {
  const r = gated();
  assert.deepEqual([r.status, r.summary.verdict, r.summary.failedGates, failedTools(r)], [1, 'FAILED', ['static'], ['mutmut']], r.out);
  assert.match(r.out, /the gate of mutation allows 0/);
  assert.equal(by(r.summary.staticAnalysis.classes).mutation.failed, true);
  const free = reported();
  assert.deepEqual([free.status, free.summary.failedGates, failedTools(free), by(free.summary.staticAnalysis.classes).mutation.failed], [0, [], [], false], free.out);
});

const LINK = `https://github.com/${REPO}/issues/7#issuecomment-1`;
const UNTIL = '2999-03-01';
const REASON = 'The first cars switch them on, one by one';
const OFF = ['lint', 'format', 'typecheck', 'test count', ...EVERY.map((id) => `class:${id}`)];
/** The product as its installation left it, its proof train arrived. @param {string} name */
const blankAt = (name) => {
  const dir = installed(path.join(FIXTURES, 'blank-product'), name, '\nRT_OWNERS=example-owner\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_INSTALL_COMMAND=none\nRT_TEST_COMMAND=none\nRT_TEST_REPORT=none\nRT_CHECK_DECISIONS=decisions.json\n');
  write(path.join(dir, 'decisions.json'), []);
  onOrigin(dir);
  return dir;
};

/** A next train with nothing wrong of its own; the checks off are left for the lint to read from the product. */
const TRAIN = {
  train: 42, line: '0.5', head: { kind: 'cart', state: 'draft', stateWord: 'draft', version: '0.5.4.1', shortName: 'Next', manual: 'none' }, whatsNew: { found: true, text: 'A change.' }, lanes: 1, rehearsal: false,
  plan: { order: [41], depends: { 41: [] }, touches: { 41: [] }, cells: { 41: '—' }, noTouchesCell: [] }, subIssues: [{ number: 41, open: true }],
  cars: { 41: { title: 'A car', open: true, effort: 'high', size: { lines: 20 }, labels: [SIDE_LABELS.system, 'P1'], milestone: 'Phase 1', onBoard: true, status: 'Todo' } },
  vehicles: [], prs: [], files: [], manualSteps: [], check: { head: 'c0ffee00', stale: [], unplaced: [], version: { main: '0.5.4' } },
};

/** The make-up lint of that train by the product's own copy, the owner's comment the only thing its `gh` knows. @param {string} dir @param {{ facts?: object, args?: string[], tools?: string[] }} [o] */
function lintAt(dir, { facts = TRAIN, args = [], tools = [] } = {}) {
  const box = scratch('lint');
  write(path.join(box, 'facts.json'), facts);
  write(path.join(box, 'comment.json'), { html_url: LINK, user: { login: 'example-owner' }, author_association: 'OWNER', body: `${OFF.join(', ')}: ${REASON}. Review by ${UNTIL}.` });
  const PATH = pathWith({ gh: `case "$*" in *issues/comments/1) cat '${box}/comment.json' ;; *) exit 1 ;; esac` });
  const r = inProduct(dir, `${PATH}${path.delimiter}${standIns(tools)}`, process.execPath, ['rational-trains/train/plan-lint.mjs', '--stand-in', path.join(box, 'facts.json'), '--json', ...args]);
  const { ready, sections } = JSON.parse(r.stdout);
  return { ready, status: r.status, items: sections.flatMap((s) => s.items).filter((i) => /^(?:checks off|not on main yet)/.test(i.text) || i.level === 'error') };
}
const heldAs = (why) => `checks off with no owner decision: ${OFF.map((check) => (why ? `${check} (${why})` : check)).join(', ')}; switch each on, or record the owner's decision (`;
/** @param {ReturnType<typeof lintAt>} lint @param {string} said */
const assertHeld = ({ ready, items }, said) => {
  assert.deepEqual([ready, items.map((i) => i.level)], [false, ['error']], JSON.stringify(items));
  assert.ok(items[0].text.startsWith(said), items[0].text);
};

/** The decision over every check off, drafted by the copy and given the owner's words. @param {string} dir */
function decide(dir) {
  const drafted = inProduct(dir, bare, process.execPath, ['rational-trains/lib/seams/check-decisions.mjs', '--draft', ...OFF]);
  assert.equal(drafted.status, 0, drafted.out);
  const decision = { ...JSON.parse(drafted.stdout), reason: REASON, until: UNTIL, approved: LINK };
  write(path.join(dir, 'decisions.json'), [decision]);
  return decision;
}

// protects: [2649-76f4f3] an installed repository that measures nothing told it passed, or that a tool with nothing to read failed, and its trains started on that
test('[2605-3322aa] the installed repository says NOT MEASURED, names every class unmapped, and its next train is held until the owner decides and again after the date', async () => {
  const dir = blankAt('blank');
  const r = run(dir, bare);
  const { verdict, classes } = r.summary.staticAnalysis;
  assert.deepEqual([r.status, verdict, inState(classes, 'unmapped')], [0, 'NOT MEASURED', EVERY], r.out);
  assert.match(r.out, /^== static analysis: NOT MEASURED: no tool: no baselines \(RT_STATIC_BASELINES=none\)$/m);
  assert.doesNotMatch(r.out, /static analysis:? PASSED/);
  assert.match(r.out, new RegExp(`^ {3}classes: 12 unmapped \\(${EVERY.join(', ')}\\)$`, 'm'));

  const survey = inProduct(dir, bare, process.execPath, ['rational-trains/ci/survey.mjs']);
  const [, section] = /^## By class\n([^]*?)^###? /m.exec(survey.stdout) ?? assert.fail(survey.out);
  const rows = [...section.matchAll(/^\| ([a-z-]+) \| ([^|]+) \| (.*) \|$/gm)].filter(([, id]) => EVERY.includes(id)).map(([, id, state]) => [id, state]);
  assert.deepEqual(rows.map(([id]) => id), EVERY);
  assert.deepEqual(rows.filter(([, state]) => state !== 'unmapped'), [], 'dependency-hygiene among them, with no lockfile to read');

  const items = await itemsOf(dir, bare);
  assert.ok(items.classes.startsWith(MARK.warn) && items.classes.includes(`: unmapped: ${EVERY.join(', ')}; node `), items.classes);
  assert.ok(items.off.startsWith(MARK.warn) && EVERY.every((id) => items.off.includes(`class:${id} (unmapped: `)), items.off);

  assertHeld(lintAt(dir), heldAs(''));
  const decision = decide(dir);
  const lifted = lintAt(dir);
  assert.deepEqual([lifted.ready, lifted.items], [true, [{ level: 'info', text: `checks off by the owner's decision: ${OFF.map((check) => `${check} until ${UNTIL} (${LINK})`).join(', ')}` }]]);
  write(path.join(dir, 'decisions.json'), [{ ...decision, until: '2026-01-01' }]);
  assertHeld(lintAt(dir), heldAs('its decision ran out on 2026-01-01'));
});

// protects: a repository with no JavaScript told to wait for a reading that can never come, for the factory's binaries on its PATH
test("[2649-3be50d] [2605-3322aa] where the factory's own binaries are on the machine, coverage, complexity and mutation are unmapped with no JavaScript, and wait for a reading beside a manifest", async () => {
  const PATH = factorys();
  const js = blankAt('with-tools');
  const manifest = (await itemsOf(js, PATH)).classes;
  const read = ['mutation', 'coverage', 'complexity'];
  assert.ok(manifest.includes(`: unmapped: ${EVERY.filter((id) => !read.includes(id)).join(', ')}; awaiting a first reading: ${read.join(', ')}; node `), manifest);
  fs.rmSync(path.join(js, 'package.json'));
  const none = (await itemsOf(js, PATH)).classes;
  assert.ok(none.includes(`: unmapped: ${EVERY.join(', ')}; node `), none);
  const python = (await itemsOf(shop().dir, `${standIns(STAND_INS)}${path.delimiter}${PATH}`)).classes;
  assert.ok(/: unmapped: [^;]*coverage, complexity/.test(python) && !python.includes('awaiting'), python);
});

// protects: a yes given for an empty repository standing once it holds a Rust workspace nobody measures
test('[2605-b7a339] a Cargo workspace added after the decision asks for it again, naming each new manifest', () => {
  const dir = blankAt('rust');
  decide(dir);
  assert.equal(lintAt(dir).ready, true);
  write(path.join(dir, 'Cargo.toml'), '[workspace]\nmembers = ["crates/core"]\n');
  write(path.join(dir, 'crates/core/Cargo.toml'), '[package]\nname = "core"\nversion = "0.1.0"\n');
  commit(dir, 'a workspace');
  assertHeld(lintAt(dir), heldAs('its decision was made on another stack, without Cargo.toml, crates/core/Cargo.toml'));
});

/** The lint as the dispatcher runs it at a start, over `dir`'s HEAD as main. @param {string} dir @param {string[]} [tools] */
const lintAtStart = (dir, tools) => lintAt(dir, { facts: { ...TRAIN, check: { ...TRAIN.check, head: git(dir, 'rev-parse', 'HEAD') }, files: git(dir, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n') }, args: ['--journal'], tools });

// protects: [2659-9311b3] the lint itself started with a yes nobody merged, whatever its reading of main says
test('[2659-9311b3] the lint of a start is held by main while the decision is in the checkout alone, says so, and passes once it is merged', () => {
  const dir = blankAt('unmerged');
  commit(dir, 'no decision yet');
  decide(dir);
  const held = lintAtStart(dir);
  assert.deepEqual([held.ready, held.items.map((i) => i.level)], [false, ['error', 'info']], JSON.stringify(held.items));
  assert.ok(held.items[0].text.startsWith(heldAs('')) && held.items[1].text.startsWith(`not on main yet, so not counted: this checkout reads checks off: by the owner's decision: lint until ${UNTIL}`), JSON.stringify(held.items));
  commit(dir, 'the decision');
  const merged = lintAtStart(dir);
  assert.deepEqual([merged.ready, merged.items.map((i) => i.level)], [true, ['info']], JSON.stringify(merged.items));
});

// protects: a product's own analysers read as refused at main's commit, which would hold every start of it
test("the lint of a start reads the product's own adapters at main as in the checkout", () => {
  const { items } = lintAtStart(shop().dir, STAND_INS);
  assert.equal(items.length, 1, JSON.stringify(items));
  assert.doesNotMatch(items[0].text, /class:(?:lint|types|patterns|mutation)/);
});
