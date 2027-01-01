import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { linksOutOfCheckout, refuseLinksOut, withPrCheckout } from '../lib/pr-checkout.mjs';
import { checkReport, readInside } from '../lib/check-quotes.mjs';
import { runTrain } from '../lib/train-run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function checkoutWithLinks() {
  const top = tmp('symlinks-1144-');
  const secret = path.join(top, 'auth.json');
  fs.writeFileSync(secret, '{"key":"sk-secret"}\n');
  const dir = path.join(top, 'checkout');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 1;\n');
  fs.symlinkSync('a.js', path.join(dir, 'src', 'inside.js')); // inside: allowed
  fs.symlinkSync(secret, path.join(dir, 'src', 'absolute.json')); // out, by an absolute path
  fs.symlinkSync('../../auth.json', path.join(dir, 'src', 'climb.json')); // out, by a climb
  fs.symlinkSync('../../not-yet.json', path.join(dir, 'src', 'dangling.json')); // out, dangling
  fs.symlinkSync('missing.js', path.join(dir, 'src', 'dangling-inside.js')); // dangling, inside
  return { top, dir, secret, done: () => fs.rmSync(top, { recursive: true, force: true }) };
}

const FILES = ['src/a.js', 'src/inside.js', 'src/absolute.json', 'src/climb.json', 'src/dangling.json', 'src/dangling-inside.js', 'src/gone.js'];

test('#1144 linksOutOfCheckout names every link out of the checkout and no other', () => {
  const t = checkoutWithLinks();
  try {
    assert.deepEqual(linksOutOfCheckout(t.dir, FILES), [`src/absolute.json -> ${t.secret}`, 'src/climb.json -> ../../auth.json', 'src/dangling.json -> ../../not-yet.json']);
    assert.deepEqual(linksOutOfCheckout(t.dir, ['src/a.js', 'src/inside.js', 'src/dangling-inside.js']), []);
    assert.throws(() => refuseLinksOut(t.dir, FILES), /3 symbolic links out of it.*src\/absolute\.json.*src\/climb\.json.*src\/dangling\.json/);
    assert.doesNotThrow(() => refuseLinksOut(t.dir, ['src/a.js', 'src/inside.js']));
  } finally {
    t.done();
  }
});

test('#1144 a PR review checkout with a link out of it is refused, naming the link', async () => {
  const top = tmp('symlinks-1144-pr-');
  const was = { cwd: process.cwd(), path: process.env.PATH, cache: process.env.XDG_CACHE_HOME };
  try {
    const dir = path.join(top, 'repo');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 1;\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
    const base = git(dir, 'rev-parse', 'HEAD');
    fs.symlinkSync(path.join(os.homedir(), '.deepseek', 'auth.json'), path.join(dir, 'src', 'config.json'));
    fs.symlinkSync('a.js', path.join(dir, 'src', 'b.js'));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'a link');
    const head = git(dir, 'rev-parse', 'HEAD');
    assert.match(git(dir, 'ls-files', '-s', 'src/config.json'), /^120000 /, 'committed as a link');
    const origin = path.join(top, 'origin.git');
    git(top, 'init', '-q', '--bare', origin);
    git(dir, 'remote', 'add', 'origin', origin);
    git(dir, 'push', '-q', 'origin', `${base}:refs/heads/main`);
    const bin = path.join(top, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(top, 'pr.json'), JSON.stringify({ number: 7, title: 'a change', headRefOid: head, headRefName: 'a-branch', baseRefName: 'main', state: 'OPEN' }));
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncat '${path.join(top, 'pr.json')}'\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
    process.env.XDG_CACHE_HOME = path.join(top, 'cache');
    process.chdir(dir);
    let called = false;
    const out = path.join(top, 'out');
    await assert.rejects(
      withPrCheckout({ pr: 7, name: 'test', out }, async () => {
        called = true;
      }),
      (error) => {
        assert.match(error.message, /a symbolic link out of it/);
        assert.match(error.message, /src\/config\.json -> .*\.deepseek\/auth\.json/);
        assert.doesNotMatch(error.message, /src\/b\.js/, 'a link inside the checkout is not named');
        return true;
      },
    );
    assert.equal(called, false, 'no reviewer started');
    assert.equal(fs.existsSync(path.join(out, 'test-7', 'checkout')), false, 'the worktree is removed');
    assert.doesNotMatch(git(dir, 'worktree', 'list'), /test-7/, 'and unregistered');
  } finally {
    process.chdir(was.cwd);
    process.env.PATH = was.path;
    if (was.cache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = was.cache;
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('#1144 a train review checkout with a link out of it is refused', async () => {
  const top = tmp('symlinks-1144-train-');
  try {
    const dir = path.join(top, 'repo');
    fs.mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    fs.symlinkSync('/etc/hostname', path.join(dir, 'token.env'));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'a link');
    const out = path.join(top, 'out');
    fs.mkdirSync(out);
    let called = false;
    await assert.rejects(
      runTrain({ repo: dir, to: git(dir, 'rev-parse', 'HEAD'), train: [{ pr: 1 }], out, review: async () => (called = true) }),
      /a symbolic link out of it.*token\.env -> \/etc\/hostname/,
    );
    assert.equal(called, false, 'no reviewer started');
    assert.equal(fs.existsSync(path.join(out, 'checkout')), false, 'the worktree is removed');
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('#1144 the Gemini job refuses a checkout with a link out of it', () => {
  const top = tmp('symlinks-1144-gemini-');
  try {
    const dir = path.join(top, 'repo');
    fs.mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 1;\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
    const base = git(dir, 'rev-parse', 'HEAD');
    fs.symlinkSync('/etc/hostname', path.join(dir, 'token.env'));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'a link');
    const head = git(dir, 'rev-parse', 'HEAD');
    const bin = path.join(top, 'bin');
    fs.mkdirSync(bin);
    const started = path.join(top, 'started');
    fs.writeFileSync(path.join(bin, 'gemini'), `#!/bin/sh\n[ "$1" = --version ] && { echo 0.62.0; exit 0; }\ntouch '${started}'\nexit 1\n`, { mode: 0o755 });
    const r = spawnSync(process.execPath, [path.join(here, '..', 'review.mjs'), '--repo', dir, '--base', base, '--head', head, '--out', path.join(top, 'out'), '--timeout', '30'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    const result = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.match(result.gate, /^FAIL \(symbolic links out of the checkout \(#1144\): token\.env -> \/etc\/hostname\)/);
    assert.equal(fs.existsSync(started), false, 'the CLI never started');
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('#1144 readInside refuses a link, a non-file and a path out of the checkout', () => {
  const t = checkoutWithLinks();
  try {
    assert.equal(readInside(t.dir, 'src/a.js'), 'export const a = 1;\n');
    assert.throws(() => readInside(t.dir, 'src/absolute.json'), { code: 'ESYMLINK' });
    assert.throws(() => readInside(t.dir, 'src/inside.js'), { code: 'ESYMLINK' });
    assert.throws(() => readInside(t.dir, 'src'), { code: 'ENOTREG' });
    fs.mkdirSync(path.join(t.top, 'elsewhere'));
    fs.writeFileSync(path.join(t.top, 'elsewhere', 'token.js'), 'export const token = "sk-secret";\n');
    fs.symlinkSync(path.join(t.top, 'elsewhere'), path.join(t.dir, 'linked'));
    assert.throws(() => readInside(t.dir, 'linked/token.js'), { code: 'EOUTSIDE' });
  } finally {
    t.done();
  }
});

test('#1144 the quote gate never reads through a linked folder', () => {
  const t = checkoutWithLinks();
  try {
    fs.mkdirSync(path.join(t.top, 'elsewhere'));
    fs.writeFileSync(path.join(t.top, 'elsewhere', 'token.js'), 'export const token = "sk-secret-value-here";\n');
    fs.symlinkSync(path.join(t.top, 'elsewhere'), path.join(t.dir, 'linked'));
    const answer = '### [P1] A leak\nFile: linked/token.js:1\nQuote:\n```js\nexport const token = "sk-secret-value-here";\n```\nScenario: x -> y.\nFix: z.\n';
    const r = checkReport(answer, { root: t.dir, fileReads: 1, allFiles: ['src/a.js', 'linked/token.js'] });
    assert.equal(r.kept.length, 0);
    assert.match(r.dropped[0].verdict, /unreadable \(EOUTSIDE\)/);
    assert.match(r.gate, /^FAIL/);
  } finally {
    t.done();
  }
});

// fs.realpathSync collapses `b/..` as a string before it follows b; the system follows b first and climbs from where it
// lands, out of the checkout.
function nestedClimb() {
  const top = fs.realpathSync(tmp('symlinks-1587-'));
  const secret = path.join(top, 'auth.json');
  fs.writeFileSync(secret, '{"key":"sk-secret"}\n');
  const dir = path.join(top, 'checkout');
  const depth = dir.split(path.sep).filter(Boolean).length; // the ups from the checkout's root to /
  const deep = path.join(dir, ...Array.from({ length: depth }, (_, i) => `d${i}`));
  fs.mkdirSync(deep, { recursive: true });
  const rel = (f) => path.relative(dir, path.join(deep, f)).split(path.sep).join('/');
  fs.symlinkSync(Array(depth).fill('..').join('/'), path.join(deep, 'b')); // the checkout's root
  // Out by the system's reading, in by the string's: b/.. is the checkout's parent, then up to / and down to the secret.
  fs.symlinkSync(`b/${Array(depth).fill('..').join('/')}${secret}`, path.join(deep, 'climb.json'));
  fs.symlinkSync('b/../not-yet.json', path.join(deep, 'dangling.json'));
  fs.symlinkSync('loop.json', path.join(deep, 'loop.json')); // a loop: where it points cannot be told
  return { top, dir, b: rel('b'), climb: rel('climb.json'), dangling: rel('dangling.json'), loop: rel('loop.json'), done: () => fs.rmSync(top, { recursive: true, force: true }) };
}

test('#1587 C1 a link that climbs out through another link is named, as the system resolves it', () => {
  const t = nestedClimb();
  try {
    assert.equal(fs.readFileSync(path.join(t.dir, t.climb), 'utf8'), '{"key":"sk-secret"}\n');
    const found = linksOutOfCheckout(t.dir, [t.b, t.climb, t.dangling, t.loop]);
    assert.deepEqual(
      found.map((l) => l.split(' -> ')[0]),
      [t.climb, t.dangling, t.loop],
    );
    assert.deepEqual(linksOutOfCheckout(t.dir, [t.b]), [], 'b alone points at the checkout itself: inside');
    const old = checkoutWithLinks();
    try {
      assert.deepEqual(linksOutOfCheckout(old.dir, FILES), [`src/absolute.json -> ${old.secret}`, 'src/climb.json -> ../../auth.json', 'src/dangling.json -> ../../not-yet.json']);
      assert.deepEqual(linksOutOfCheckout(old.dir, ['src/a.js', 'src/inside.js', 'src/dangling-inside.js']), []);
    } finally {
      old.done();
    }
  } finally {
    t.done();
  }
});

test('#1587 A1 a critical finding citing a tracked link inside the checkout fails the gate', () => {
  const t = checkoutWithLinks();
  try {
    const answer = (sev, file = 'src/inside.js') => `### [${sev}] The constant is wrong\nFile: ${file}:1\nQuote:\n\`\`\`js\nexport const a = 1;\n\`\`\`\nScenario: x -> y.\nFix: z.\n`;
    const files = ['src/a.js', 'src/inside.js'];
    const p1 = checkReport(answer('P1'), { root: t.dir, fileReads: 1, allFiles: files });
    assert.equal(p1.kept.length, 0);
    assert.match(p1.dropped[0].verdict, /unreadable \(ESYMLINK\)/);
    assert.match(p1.gate, /^FAIL \(1 critical finding without a checkable/);
    const p2 = checkReport(answer('P2'), { root: t.dir, fileReads: 1, allFiles: files });
    assert.match(p2.dropped[0].verdict, /unreadable \(ESYMLINK\)/);
    assert.doesNotMatch(p2.gate, /^FAIL/);
    const folder = checkReport(answer('P1', 'src'), { root: t.dir, fileReads: 1, allFiles: [...files, 'src'] });
    assert.match(folder.dropped[0].verdict, /unreadable \(ENOTREG\)/);
    assert.match(folder.gate, /^FAIL/);
  } finally {
    t.done();
  }
});
