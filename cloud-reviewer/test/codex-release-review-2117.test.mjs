// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { refusedLine, releaseReview, resolveRelease } from '../codex-train.mjs';
import { buildDiff, buildReleaseDiff } from '../lib/diff.mjs';
import { fakeHost } from '../../lib/code-host/fake.mjs';
import { readTrainReviews, recordTrainReview, recordTrainVerdicts } from '../../quality/train-reviews.mjs';
import { releaseReviewRefusal } from '../../train/queue-release-review.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const BWRAP = path.join(HERE, 'fixtures', 'codex-bwrap-refused.jsonl');
const PROC = (/** @type {string} */ file) => (file.endsWith('apparmor_restrict_unprivileged_userns') ? '1\n' : null);
const PLAN = Object.freeze({ kind: 'chatgpt', billing: 'subscription' });
const TRAIN = 2098;
const PR = 50;
const made = /** @type {string[]} */ ([]);
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};

/** A train branch with one car merge, then its release commit and the release PR into main on the fake host. */
function released() {
  const dir = tmp('codex-release-2117-');
  git(dir, 'init', '-q', '--bare', 'origin.git');
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  write(work, { 'src/a.js': 'export const a = 1;\n', VERSION: '0.9.0\n', 'package.json': '{\n  "name": "shop",\n  "version": "0.9.0"\n}\n', 'CHANGELOG.md': '# Changelog\n\n## 0.9.0\n\n- The start.\n', 'src/notes.generated.json': '["0.9.0"]\n' });
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'base');
  git(work, 'remote', 'add', 'origin', path.join(dir, 'origin.git'));
  git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-qb', 'train/0.9.1');
  git(work, 'checkout', '-qb', 'feat/11-car');
  write(work, { 'src/a.js': 'export const a = 2;\n', 'changelog.d/11.md': '- **A car** (#11).\n' });
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'the car');
  git(work, 'checkout', '-q', 'train/0.9.1');
  git(work, 'merge', '-q', '--no-ff', 'feat/11-car', '-m', 'Merge pull request #11 from example-owner/feat/11-car', '-m', 'The car (#11)');
  const lastMerge = git(work, 'rev-parse', 'HEAD');
  write(work, { VERSION: '0.9.1\n', 'package.json': '{\n  "name": "shop",\n  "version": "0.9.1"\n}\n', 'CHANGELOG.md': '# Changelog\n\n## 0.9.1\n\n- **A car** (#11).\n\n## 0.9.0\n\n- The start.\n', 'src/notes.generated.json': '["0.9.1"]\n', 'icon.png': `\u0089PNG\r\n\u001a\n${'\u0000'.repeat(300)}` });
  git(work, 'rm', '-q', 'changelog.d/11.md');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'v0.9.1 release: train #2098');
  git(work, 'push', '-q', 'origin', 'train/0.9.1');
  const head = git(work, 'rev-parse', 'HEAD');
  const host = (/** @type {Record<string, string>} */ over = {}) => fakeHost({ prs: [{ number: PR, head, state: 'OPEN', title: 'v0.9.1: train #2098', branch: 'train/0.9.1', base: 'main', ...over }] });
  return { work, head, lastMerge, host, store: path.join(dir, 'train-2098.json') };
}

// A stand-in codex: the commands in plan.json run as succeeded, its answer written; or, given a stream, that stream.
const STAND_IN = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.readFileSync(0, 'utf8');
const plan = JSON.parse(fs.readFileSync(path.join(__dirname, 'plan.json'), 'utf8'));
if (args.includes('-o')) fs.writeFileSync(args[args.indexOf('-o') + 1], plan.answer);
if (plan.stream) process.stdout.write(fs.readFileSync(plan.stream, 'utf8'));
for (const command of plan.commands ?? []) process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command, aggregated_output: '', exit_code: 0 } }) + '\n');
`;

/** @param {{ commands?: string[], answer?: string, stream?: string }} plan @param {() => Promise<any>} fn */
async function withCodex(plan, fn) {
  const bin = tmp('codex-2117-bin-');
  fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'plan.json'), JSON.stringify({ answer: 'NO FINDINGS', ...plan }));
  const before = { PATH: process.env.PATH, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  process.env.PATH = `${bin}${path.delimiter}${before.PATH}`;
  delete process.env.OPENAI_API_KEY;
  const quiet = process.stderr.write;
  process.stderr.write = () => true;
  try {
    return await fn();
  } finally {
    process.stderr.write = quiet;
    process.env.PATH = before.PATH;
    if (before.OPENAI_API_KEY !== undefined) process.env.OPENAI_API_KEY = before.OPENAI_API_KEY;
  }
}

const READS = ['cat VERSION', 'cat package.json', 'cat CHANGELOG.md', 'cat src/notes.generated.json'];
const FINDING = ['### [P2] The manifest names the version the notes do not explain', '', 'File: package.json:3', 'Quote:', '```', '  "version": "0.9.1"', '```', '', 'Why: a reviewer stand-in.'].join('\n');

/** The issue's comments as GitHub keeps them, for finishTrain's duplicate check and its posts. */
function issue() {
  const comments = /** @type {{ url: string, body: string }[]} */ ([]);
  const ghPost = (/** @type {string[]} */ args, /** @type {string | undefined} */ body) => {
    if (args[0] === 'api') return comments.map((c) => JSON.stringify(c)).join('\n');
    comments.push({ url: `https://example.test/c#issuecomment-${comments.length + 1}`, body: String(body) });
    return comments.at(-1)?.url;
  };
  return { comments, ghPost };
}

/** The --release run as main() makes it, its record in the fixture's own file. @param {ReturnType<typeof released>} r @param {{ host?: any, post?: string | null, ghPost?: Function }} [o] */
const run = (r, o = {}) =>
  releaseReview({
    pr: PR,
    trainIssue: TRAIN,
    repo: r.work,
    host: o.host ?? r.host(),
    out: tmp('codex-2117-out-'),
    post: o.post ?? null,
    ghPost: o.ghPost,
    readStore: (/** @type {number} */ train) => readTrainReviews(train, { file: r.store }),
    extra: { model: 'gpt-6.1-sol', effort: 'high', timeoutMs: 30_000, rates: null, login: PLAN, proc: PROC, fallbackKey: () => null, notice: async () => true },
    record: (/** @type {any} */ args) => recordTrainReview({ ...args, file: r.store, recordImpl: async () => ({ ok: true }), warn: () => {} }),
  });

test('[2117-3168f0] --release reviews the train\'s last merge to the release PR\'s head in one brief, its release text in the diff, and records a codex-release run with ids C…', async () => {
  const r = released();
  const done = await withCodex({ commands: READS, answer: FINDING }, () => run(r));
  assert.deepEqual([done.to, done.prs, done.kept], [r.head, [PR], 1]);
  const prompt = fs.readFileSync(path.join(path.dirname(done.report), `pr-${PR}`, 'prompt.txt'), 'utf8');
  assert.match(prompt, new RegExp(`the release PR's head \\(${r.head.slice(0, 7)}\\)`));
  assert.match(prompt, new RegExp(`at its last car merge \\(${r.lastMerge.slice(0, 7)}\\)`));
  for (const shown of ['+0.9.1', '+  "version": "0.9.1"', '+["0.9.1"]', '+## 0.9.1', '-- **A car** (#11).']) assert.ok(prompt.includes(shown), `the release text is in the diff: ${shown}`);
  assert.ok(!prompt.includes('+export const a = 2;'), "the car's own change, read by its own review and step 1, is not");
  const store = readTrainReviews(TRAIN, { file: r.store });
  assert.equal(store.runs.length, 1);
  const [rec] = store.runs;
  assert.deepEqual([rec.source, rec.reviewer, rec.to], ['codex-release', 'codex', r.head]);
  assert.deepEqual(rec.prs.map((p) => [p.pr, p.head, p.gate, p.changedRead, p.changedFiles]), [[PR, r.head, 'PASS', 4, 4]]);
  assert.deepEqual(rec.findings.map((f) => [f.id, f.severity, f.verdict, f.where]), [['C1', 'P2', 'pending', 'package.json:3']]);
});

// protects: [2117-3168f0] a release review of a PR that is not a train's open release, or one with no car merge to start from
test('[2117-3168f0] the resolver reads the PR through the code host and refuses a closed PR, a head that is not train/… and a range with no car merge', () => {
  const r = released();
  const host = r.host();
  assert.deepEqual(resolveRelease({ pr: PR, host, repo: r.work }).train.map((t) => [t.pr, t.merge, t.base, t.open, t.release]), [[PR, r.head, r.lastMerge, true, true]]);
  assert.deepEqual(host.calls.map((c) => c.slice(0, 3)), [['view', PR], ['field', PR, 'state'], ['field', PR, 'base']]);
  assert.throws(() => resolveRelease({ pr: PR, host: r.host({ state: 'MERGED' }), repo: r.work }), /^Error: PR #50 is MERGED, not open/);
  assert.throws(() => resolveRelease({ pr: PR, host: r.host({ branch: 'fix/2117-hotfix' }), repo: r.work }), /head branch is fix\/2117-hotfix, not a train branch \(train\/…\)/);
  assert.throws(() => resolveRelease({ pr: PR, host: r.host({ base: 'train/0.9.1' }), repo: r.work }), /holds no car merge \(Merge pull request #N\) since origin\/train\/0\.9\.1/);
  assert.throws(() => resolveRelease({ pr: 404, host, repo: r.work }), /the code host refused view: no pull request #404/);
});

// protects: [2117-9c0092] a release brief that read nothing counted as a review, or the zero-read rule copied out of reviewPr
test('[2117-9c0092] a release brief that read no file fails through reviewPr\'s own gate, the refused sandbox with its cure, and the hold names that gate', async () => {
  const r = released();
  await withCodex({ stream: BWRAP }, () => run(r));
  const refused = readTrainReviews(TRAIN, { file: r.store }).runs.at(-1).prs[0].gate;
  assert.equal(refused, `FAIL (read none of the 4 changed files: ${refusedLine('bwrap: loopback: Failed RTM_NEWADDR', { read: PROC })})`);
  assert.match(String(releaseReviewRefusal({ pr: PR, train: TRAIN, head: r.head, store: readTrainReviews(TRAIN, { file: r.store }) })), /failed: FAIL \(read none of the 4 changed files: Codex's sandbox is refused .* Codex has no stand-in at the close-out \(#2100\)$/);
  await withCodex({ commands: ['pwd', 'ls -la', 'git status --short'] }, () => run(r));
  assert.equal(readTrainReviews(TRAIN, { file: r.store }).runs.at(-1).prs[0].gate, 'FAIL (reviewed without reading any file)');
  const code = (/** @type {string} */ f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.equal(code('cloud-reviewer/codex-train.mjs').split('read none of the').length - 1, 1, "the rule's words stay in readNothing alone");
  for (const f of ['train/queue-release-review.mjs', 'cloud-reviewer/lib/train-run.mjs']) assert.doesNotMatch(code(f), /read none of the|read no file|filesRead\(/, f);
});

// protects: [2117-3168f0] a posted failure at a head that suppresses the record of its retry, which the hold then never sees
test('[2117-3168f0] a posted failure at a head never stops its retry from being recorded; a posted passing run still is not recorded twice', async () => {
  const r = released();
  const { comments, ghPost } = issue();
  await withCodex({ stream: BWRAP }, () => run(r, { post: '77', ghPost }));
  const retried = await withCodex({ commands: READS, answer: FINDING }, () => run(r, { post: '77', ghPost }));
  assert.equal(retried.skipped, undefined, 'the retry is recorded');
  const again = await withCodex({ commands: READS, answer: FINDING }, () => run(r, { post: '77', ghPost }));
  assert.equal(again.skipped, comments.find((c) => c.body.endsWith(`<!-- train-review codex ${r.head} release -->`))?.url, 'the passing run, posted, is not recorded again');
  assert.deepEqual(readTrainReviews(TRAIN, { file: r.store }).runs.map((x) => [x.source, x.prs[0].gate.slice(0, 4)]), [['codex-release', 'FAIL'], ['codex-release', 'PASS']]);
  const store = () => readTrainReviews(TRAIN, { file: r.store });
  assert.match(String(releaseReviewRefusal({ pr: PR, train: TRAIN, head: r.head, store: store() })), /P0 to P2 findings not judged false, design or test: C1 \(P2, pending\)/);
  await recordTrainVerdicts({ train: TRAIN, given: [['C1', { verdict: 'false', note: 'the notes name it' }]], file: r.store, recordImpl: async () => ({ ok: true }) });
  assert.equal(releaseReviewRefusal({ pr: PR, train: TRAIN, head: r.head, store: store() }), null);
});

// protects: [2117-3168f0] a passing release review posted but not recorded on this machine, which its retry then never records
test('[2117-3168f0] a passing release review posted, whose record this machine lost, is recorded by its retry and not posted again', async () => {
  const r = released();
  const { comments, ghPost } = issue();
  await withCodex({ commands: READS }, () => run(r, { post: '77', ghPost }));
  fs.rmSync(r.store);
  const retried = await withCodex({ commands: READS }, () => run(r, { post: '77', ghPost }));
  assert.equal(retried.skipped, comments[0].url, 'the earlier post stands');
  assert.equal(comments.length, 1, 'nothing posted again');
  assert.deepEqual(readTrainReviews(TRAIN, { file: r.store }).runs.map((x) => [x.source, x.prs[0].head, x.prs[0].gate]), [['codex-release', r.head, 'PASS (no findings)']]);
  assert.equal(releaseReviewRefusal({ pr: PR, train: TRAIN, head: r.head, store: readTrainReviews(TRAIN, { file: r.store }) }), null);
});

// protects: [2117-3168f0] a release brief that filters its own release text out as noise, or a car's brief that stops filtering it
test('[2117-3168f0] the diff builder: a docs-only car shows its pages, a code car keeps its filter, a release brief shows its release text and still names a binary', () => {
  const dir = tmp('diff-2117-');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, { 'src/a.js': 'export const a = 1;\n', 'docs/page.md': '# A page\n', VERSION: '0.9.0\n', 'package.json': '{ "version": "0.9.0" }\n', 'out/x.generated.json': '[1]\n' });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  write(dir, { 'docs/page.md': '# A page, changed\n' });
  git(dir, 'commit', '-qam', 'docs only');
  const docs = git(dir, 'rev-parse', 'HEAD');
  assert.deepEqual(buildDiff(dir, base, docs).included, ['docs/page.md'], 'a docs-only car shows its page (#2108)');
  write(dir, { 'src/a.js': 'export const a = 2;\n', VERSION: '0.9.1\n' });
  git(dir, 'commit', '-qam', 'code');
  const code = git(dir, 'rev-parse', 'HEAD');
  const car = buildDiff(dir, docs, code);
  assert.deepEqual([car.included, car.skipped], [['src/a.js'], ['VERSION']], 'a code car keeps its filter');
  write(dir, { VERSION: '0.9.2\n', 'package.json': '{ "version": "0.9.2" }\n', 'out/x.generated.json': '[2]\n', 'docs/page.md': '# 0.9.2\n', 'logo.png': `\u0089PNG\r\n${'\u0000'.repeat(300)}` });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'release');
  const release = git(dir, 'rev-parse', 'HEAD');
  assert.deepEqual(buildDiff(dir, code, release).included, ['docs/page.md'], 'every file noise to a car: only the page shows (#2108)');
  const shown = buildReleaseDiff(dir, code, release);
  assert.deepEqual([shown.included.sort(), shown.skipped, shown.binary], [['VERSION', 'docs/page.md', 'out/x.generated.json', 'package.json'], ['logo.png'], []]);
});
