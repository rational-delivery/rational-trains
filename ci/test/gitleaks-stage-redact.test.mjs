import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { APPROVED_FIXTURES, REDACTED_LINE, checkCommitsContext, scan, spanHash, stageCommits, writeCommits } from '../static/gitleaks.mjs';
import { holdsSecret } from '../../cloud-reviewer/lib/scrub.mjs';
import { SYSTEM_FOLDER, productRoot, systemRoot } from '../../lib/system-root.mjs';

const made = [];
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

// Built at run time, so this file holds none of the shapes the upload refuses.
const TOPIC_LINE = ["  fs.writeFileSync(path.join(home, '.config/rt-train/notify.env'), '", 'NTFY_', 'TOPIC=reader-private-topic', "\\n');"].join('');
const KEY = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
const KEY_END = ['-----END ', 'PRIVATE KEY-----'].join('');
const BODY = ['MIIBVgIBADANBgkqhkiG9w0BAQEFAASCAUAwggE8AgEAAkEAq7BFUpkGp3', 'kmf2aBsLs7HcSu0vkF5gTRrZ1vVxGwmZu8wQ1JjgJpCqHk2bodYKfEeAzN0x', 'Jx3LmNo4PqRsTuVwXyZaBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJkLmN0'];

function repo() {
  const dir = scratch('redact-2178-git-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.join(dir, path.dirname(name)), { recursive: true });
      if (text === null) fs.rmSync(path.join(dir, name));
      else fs.writeFileSync(path.join(dir, name), text);
    }
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'step']);
    return git(['rev-parse', 'HEAD']).trim();
  };
  git(['init', '-q', '-b', 'main']);
  const base = commit({ 'README.md': 'base\n' });
  return { git, commit, base };
}

function addedAndRemoved(r, file, lines) {
  const sha = r.commit({ [file]: `first\n${lines.join('\n')}\n` });
  r.commit({ [file]: 'first\n' });
  return sha;
}

const approval = (commit, file, line, texts) => ({ commit, path: file, line, sha256: spanHash(texts), reason: 'a made-up fixture of this test' });
const linesOf = (staged, sha, file) => staged.commits.find((c) => c.sha === sha).files.find((f) => f.path === file).lines;

const checkoutFile = (rel) => (rel.startsWith(`${SYSTEM_FOLDER}/`) ? path.join(systemRoot(), rel.slice(SYSTEM_FOLDER.length + 1)) : path.join(productRoot(), rel));

function pack(staged) {
  const dir = scratch('redact-2178-box-');
  for (const file of ['rational-trains/ci/lib.sh', 'rational-trains/cloud-reviewer/lib/scrub.mjs', 'rational-trains/lib/gcloud.mjs', 'rational-trains/lib/release.mjs', 'rational-trains/lib/settings.mjs', 'rational-trains/lib/env-names.mjs', 'rational-trains/lib/pin.mjs', 'rational-trains/lib/system-root.mjs']) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.copyFileSync(checkoutFile(file), path.join(dir, file));
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', '-A'], { cwd: dir });
  const tmp = scratch('redact-2178-tmp-');
  const extra = path.join(tmp, 'extra');
  fs.mkdirSync(path.join(extra, 'rational-trains/ci'), { recursive: true });
  fs.writeFileSync(path.join(extra, 'rational-trains/ci/gitleaks-commits.json'), JSON.stringify(staged));
  const run = spawnSync('bash', ['-c', '. rational-trains/ci/lib.sh; pack_source "$1" "$2"', '_', tmp, extra], { cwd: dir, encoding: 'utf8' });
  const tgz = path.join(tmp, 'source.tgz');
  return { ...run, packed: fs.existsSync(tgz) ? zlib.gunzipSync(fs.readFileSync(tgz)).toString('latin1') : null };
}

// protects: #2104's original branch uploads: its locked test's first revision is approved by commit, path, line and hash
test("[2178-b7b57c] an approved made-up fixture added and removed again is redacted in the commits file, counted, and uploaded", async () => {
  const shipped = APPROVED_FIXTURES.find((a) => a.path === 'ci/test/checks-off-readers-2104.test.mjs');
  assert.deepEqual([shipped.commit.slice(0, 8), shipped.line, shipped.sha256], ['8a1d6476', 71, spanHash([TOPIC_LINE])]);
  assert.ok(holdsSecret(TOPIC_LINE));

  const r = repo();
  const file = 'ci/test/readers.test.mjs';
  const sha = addedAndRemoved(r, file, [TOPIC_LINE, 'after']);
  const staged = stageCommits({ mergeBase: r.base, git: r.git, approvals: [approval(sha, file, 2, [TOPIC_LINE])] });
  assert.deepEqual(linesOf(staged, sha, file), [[1, 'first'], [2, REDACTED_LINE], [3, 'after']]);
  assert.equal(staged.redacted, 1);
  assert.equal(holdsSecret(JSON.stringify(staged)), false);

  const upload = pack(staged);
  assert.equal(upload.status, 0, upload.stderr);
  assert.match(upload.packed, /gitleaks-commits\.json/);
  assert.doesNotMatch(upload.packed, /reader-private-topic/);

  const ctx = { root: scratch('redact-2178-root-'), tmp: scratch('redact-2178-scan-'), rel: (f) => f, exec: async (cmd, args) => {
    if (args[0] !== 'version') fs.writeFileSync(args[args.indexOf('--report-path') + 1], '[]');
    return { code: 0, signal: null, stdout: '8.30.1\n', stderr: '' };
  } };
  fs.writeFileSync(path.join(ctx.root, '.gitleaks.toml'), '[extend]\nuseDefault = true\n');
  const read = checkCommitsContext(JSON.parse(JSON.stringify(staged)), { approvals: [approval(sha, file, 2, [TOPIC_LINE])] });
  assert.equal((await scan(ctx, read, { copy: '' })).metrics.redacted, 1);
});

// protects: the scrub's other matches block regardless of path, and stay in the commits the local scan reads
test('[2178-24da42] an unapproved match added and removed again, in a test file or not, is refused at the upload by its place', () => {
  const r = repo();
  const quoted = ['export NTFY_', 'TOPIC="reader-private-topic-quoted"'].join('');
  const added = { 'src/config.mjs': TOPIC_LINE, 'ci/test/other.test.mjs': TOPIC_LINE, 'deploy/notify.sh': quoted };
  const shas = Object.entries(added).map(([file, line]) => [file, addedAndRemoved(r, file, [line])]);
  const staged = stageCommits({ mergeBase: r.base, git: r.git, approvals: [] });
  assert.equal(staged.redacted, 0);
  for (const [file, sha] of shas) assert.deepEqual(linesOf(staged, sha, file), [[1, 'first'], [2, added[file]]]);
  assert.equal(holdsSecret(JSON.stringify(quoted)), false, 'JSON escapes the quote: only a line-by-line read finds it');
  const alone = pack({ ...staged, commits: staged.commits.filter((c) => c.sha === shas[2][1]) });
  assert.equal(alone.status, 3, alone.stderr);
  assert.match(alone.stderr, new RegExp(`${shas[2][1].slice(0, 8)}:deploy/notify\\.sh:2`));

  const upload = pack(staged);
  assert.equal(upload.status, 3);
  for (const [file, sha] of shas) assert.match(upload.stderr, new RegExp(`${sha.slice(0, 8)}:${file.replace(/\./g, '\\.')}:2`));
  assert.doesNotMatch(upload.stderr, /reader-private-topic/);

  const dir = scratch('redact-2178-commits-');
  writeCommits(staged.commits, dir);
  assert.ok(holdsSecret(fs.readFileSync(path.join(dir, shas[0][1], 'src/config.mjs'), 'utf8')), 'the local commits scan still reads the line');
});

// protects: an approval holds for its exact span only: other content, another line or a partial span is refused
test('an approval no longer matches once the content, the line or the span differs', () => {
  const r = repo();
  const file = 'ci/test/readers.test.mjs';
  const changed = TOPIC_LINE.replace('reader-private', 'reader-privatE');
  const sha = addedAndRemoved(r, file, [changed]);
  for (const approvals of [[approval(sha, file, 2, [TOPIC_LINE])], [approval(sha, file, 3, [changed])], [approval(r.base, file, 2, [changed])]]) {
    const staged = stageCommits({ mergeBase: r.base, git: r.git, approvals });
    assert.deepEqual([staged.redacted, linesOf(staged, sha, file)[1][1]], [0, changed]);
    assert.equal(pack(staged).status, 3);
  }
  assert.throws(() => stageCommits({ mergeBase: r.base, git: r.git, approvals: [{ ...approval(sha, file, 2, [changed]), reason: ' ' }] }), /not \{ commit, path, line, sha256, reason \}/);
});

// protects: a redacted line the code approves of nowhere is refused when the uploaded commits are read
test('the uploaded commits are refused when they carry a redaction no approval names', () => {
  const sha = 'b'.repeat(40);
  const data = { version: 1, commits: [{ sha, files: [{ path: 'a.js', lines: [[1, REDACTED_LINE]] }] }], cut: 0, redacted: 1 };
  assert.throws(() => checkCommitsContext(data, { approvals: [] }), /has a redaction in a\.js that no approved fixture names/);
  assert.equal(checkCommitsContext(data, { approvals: [{ commit: sha, path: 'a.js' }] }).redacted, 1);
});

// protects: an approved private key goes up as markers alone, its body and end too, terminated or not
test('an approved private key block is redacted whole, through its end or the end of the file, and its body never reaches the upload', () => {
  const r = repo();
  const block = [KEY, ...BODY, KEY_END];
  const open = [KEY, ...BODY];
  const whole = addedAndRemoved(r, 'test/keys.txt', [...block, 'after the key']);
  const tail = addedAndRemoved(r, 'test/tail.txt', open);
  const approvals = [approval(whole, 'test/keys.txt', 2, block), approval(tail, 'test/tail.txt', 2, open)];
  const staged = stageCommits({ mergeBase: r.base, git: r.git, approvals });
  assert.equal(staged.redacted, 2);
  assert.deepEqual(linesOf(staged, whole, 'test/keys.txt').map(([at, text]) => [at, text === REDACTED_LINE]), [[1, false], [2, true], [3, true], [4, true], [5, true], [6, true], [7, false]]);
  assert.deepEqual(linesOf(staged, tail, 'test/tail.txt').map(([, text]) => text === REDACTED_LINE), [false, true, true, true, true]);

  const upload = pack(staged);
  assert.equal(upload.status, 0, upload.stderr);
  for (const text of [JSON.stringify(staged), upload.packed]) for (const body of BODY) assert.ok(!text.includes(body), 'a key body line went up');

  const headerOnly = stageCommits({ mergeBase: r.base, git: r.git, approvals: [approval(whole, 'test/keys.txt', 2, [KEY]), approvals[1]] });
  assert.equal(headerOnly.redacted, 1);
  const refused = pack(headerOnly);
  assert.equal(refused.status, 3);
  assert.match(refused.stderr, new RegExp(`${whole.slice(0, 8)}:test/keys\\.txt:2`));
});
