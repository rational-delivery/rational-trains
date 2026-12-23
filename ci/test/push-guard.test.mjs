import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemPrefix } from '../../lib/system-root.mjs';
import { callLine, hookScript, judge, main, MARKER, ownRepository, refusals, updates } from '../../train/push-guard.mjs';

const GUARD = fileURLToPath(new URL('../../train/push-guard.mjs', import.meta.url));
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1503-'));
after(() => fs.rmSync(box, { recursive: true, force: true }));

// Not frozen: under NODE_V8_COVERAGE, spawnSync adds that key to the env it is handed (#1672).
const ENV = { PATH: process.env.PATH, HOME: box, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(box, 'no-global-config') });
const run = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: ENV });
const g = (cwd, ...args) => {
  const r = run(cwd, args);
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** The guard's command line, run in process so coverage sees it (#1672): its exit, and what it printed. */
const guard = (cwd, ...argv) => {
  const said = { stdout: '', stderr: '' };
  const status = main(argv, { cwd, stdin: () => '', out: (l) => (said.stdout += `${l}\n`), err: (l) => (said.stderr += `${l}\n`) });
  return { status, ...said };
};
const write = (file, text, mode = 0o755) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
};

let n = 0;
/** A clone of a fresh bare remote holding main, the guard installed in it unless told otherwise. */
function checkout({ install = true } = {}) {
  n += 1;
  const bare = path.join(box, `remote-${n}.git`);
  const work = path.join(box, `work-${n}`);
  g(box, 'init', '-q', '--bare', '-b', 'main', bare);
  g(box, 'init', '-q', '-b', 'main', work);
  g(work, 'commit', '-q', '--allow-empty', '-m', 'one');
  g(work, 'remote', 'add', 'origin', bare);
  g(work, 'push', '-q', 'origin', 'main');
  if (install) assert.equal(guard(work, '--install').status, 0);
  const remoteSha = (ref) => run(bare, ['rev-parse', '--verify', '-q', ref]).stdout.trim();
  return { bare, work, remoteSha, hooks: path.join(work, '.git', 'hooks') };
}

const push = (work, ...args) => run(work, ['push', ...args]);
const refusedWith = (r, said) => {
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, said);
};

// protects: new branches, fast-forwards, tags, train branches and a car branch's deletion go through untouched
test('#1503 what the guard lets through', () => {
  const { work, remoteSha } = checkout();
  g(work, 'switch', '-q', '-c', 'feat/1-x');
  g(work, 'commit', '-q', '--allow-empty', '-m', 'two');
  for (const args of [['origin', 'feat/1-x'], ['origin', 'HEAD:train/0.1.0']]) assert.equal(push(work, ...args).status, 0, args.join(' '));
  g(work, 'commit', '-q', '--allow-empty', '-m', 'three');
  for (const args of [['origin', 'feat/1-x'], ['origin', 'HEAD:train/0.1.0']]) {
    const r = push(work, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /push guard/);
  }
  assert.equal(remoteSha('train/0.1.0'), g(work, 'rev-parse', 'HEAD'));
  g(work, 'tag', 'v1');
  assert.equal(push(work, 'origin', 'v1').status, 0);
  assert.equal(push(work, 'origin', '--delete', 'feat/1-x').status, 0);
  assert.equal(remoteSha('feat/1-x'), '');
});

// protects: a rewrite of pushed history, a push over unfetched commits, and main or master of our own repository are refused
test('#1503 what the guard refuses, and a second repository whose main is not ours', () => {
  const { work, bare, remoteSha } = checkout();
  g(work, 'switch', '-q', '-c', 'feat/2-y');
  g(work, 'commit', '-q', '--allow-empty', '-m', 'two');
  g(work, 'push', '-q', 'origin', 'feat/2-y');
  const before = remoteSha('feat/2-y');
  g(work, 'commit', '-q', '--amend', '--allow-empty', '-m', 'two, amended');
  refusedWith(push(work, '--force', 'origin', 'feat/2-y'), /push guard: push refused: feat\/2-y: a force-push would replace commits on the remote; merge, never rewrite pushed history/);
  assert.equal(remoteSha('feat/2-y'), before, 'the remote kept its commits');

  const other = path.join(box, `other-${n}`);
  g(box, 'clone', '-q', '-b', 'feat/2-y', bare, other);
  g(other, 'commit', '-q', '--allow-empty', '-m', 'from elsewhere');
  g(other, 'push', '-q', 'origin', 'feat/2-y');
  for (const force of [[], ['--force']]) {
    const r = push(work, ...force, 'origin', 'feat/2-y');
    refusedWith(r, /push guard: push refused: feat\/2-y has commits this clone has not fetched \(fetch first\): git fetch, then merge them/);
  }

  g(work, 'switch', '-q', 'main');
  g(work, 'commit', '-q', '--allow-empty', '-m', 'straight to main');
  refusedWith(push(work, 'origin', 'main'), /push guard: push refused: main: main changes through a pull request \(a person who means it: git push --no-verify\)/);
  refusedWith(push(work, 'origin', 'main:master'), /push refused: master: main changes through a pull request/);
  refusedWith(push(work, 'origin', '--delete', 'main'), /push refused: main: main changes/);
  assert.equal(push(work, '--no-verify', 'origin', 'HEAD~1:refs/heads/master').status, 0, 'by hand, on purpose');
  refusedWith(push(work, 'origin', '--delete', 'master'), /push refused: master: main changes/);
  for (const same of [path.relative(work, bare), `file://${bare}/`]) refusedWith(push(work, same, 'main'), /push refused: main: main changes/);

  const mirror = path.join(box, `mirror-${n}.git`);
  g(box, 'init', '-q', '--bare', '-b', 'main', mirror);
  g(work, 'remote', 'add', 'mirror', mirror);
  const r = push(work, 'mirror', 'main');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /push guard/);
});

// protects: the one opt-in rewrites the branch it names, never another and never main
test('#1503 rt.pushRewrite lets that one branch be rewritten', () => {
  const { work, remoteSha } = checkout();
  for (const b of ['feat/3-z', 'feat/4-w']) {
    g(work, 'switch', '-q', '-c', b, 'main');
    g(work, 'commit', '-q', '--allow-empty', '-m', b);
    g(work, 'push', '-q', 'origin', b);
    g(work, 'commit', '-q', '--amend', '--allow-empty', '-m', `${b}, amended`);
  }
  const rewrite = (branch, ...args) => run(work, ['-c', `rt.pushRewrite=${branch}`, 'push', ...args]);
  const ok = rewrite('feat/3-z', '--force-with-lease', 'origin', 'feat/3-z');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stderr, /push guard: feat\/3-z rewritten, as rt\.pushRewrite asked/);
  assert.equal(remoteSha('feat/3-z'), g(work, 'rev-parse', 'feat/3-z'));
  refusedWith(rewrite('feat/3-z', '--force-with-lease', 'origin', 'feat/4-w'), /push refused: feat\/4-w: a force-push/);
  g(work, 'switch', '-q', 'main');
  g(work, 'commit', '-q', '--amend', '--allow-empty', '-m', 'one, amended');
  refusedWith(rewrite('main', '--force', 'origin', 'main'), /push refused: main: main changes through a pull request/);
});

// protects: the rule itself, as the hook and the car identity both read it
test('#1503 the rule, in process', () => {
  const sha = (c) => c.repeat(40);
  const facts = { isAncestor: (a, b) => a === sha('a') && b === sha('b'), known: (s) => s !== sha('f') };
  const line = (ref, local, remote) => `refs/heads/x ${local} ${ref} ${remote}`;
  assert.deepEqual(updates(['', 'too short', line('refs/heads/x', sha('b'), sha('a'))]), [{ localRef: 'refs/heads/x', localSha: sha('b'), remoteRef: 'refs/heads/x', remoteSha: sha('a') }]);
  assert.deepEqual(refusals({ lines: [line('refs/heads/feat/1-x', sha('b'), sha('a')), line('refs/heads/feat/1-x', sha('b'), sha('0')), line('refs/tags/v1', sha('c'), sha('a'))], own: true, ...facts }), []);
  assert.equal(refusals({ lines: [line('refs/heads/main', sha('b'), sha('a'))], own: false, ...facts }).length, 0, "another repository's main");
  assert.equal(refusals({ lines: [line('refs/heads/main', sha('0'), sha('a'))], own: true, ...facts }).length, 1);
  const forced = judge({ lines: [line('refs/heads/feat/1-x', sha('c'), sha('a')), line('refs/heads/master', sha('c'), sha('a'))], own: false, rewrite: ['refs/heads/feat/1-x', 'master'], ...facts });
  assert.deepEqual(forced.rewritten, ['push guard: feat/1-x rewritten, as rt.pushRewrite asked']);
  assert.deepEqual(forced.refused, ['master: a force-push would replace commits on the remote; merge, never rewrite pushed history'], 'master is never rewritten, on any remote');
  assert.match(refusals({ lines: [line('refs/heads/feat/1-x', sha('b'), sha('f'))], own: true, ...facts })[0], /fetch first/, "train/todo-list.mjs's RACE reads it as a raced push");
  assert.equal(ownRepository('git@github.com:Example-Owner/Repo.git', ['https://github.com/example-owner/repo']), true);
  assert.equal(ownRepository('file:///tmp/a.git/', ['/tmp/a']), true);
  assert.equal(ownRepository('https://github.com/example-owner/wiki.git', ['https://github.com/example-owner/repo.git']), false);
  assert.equal(ownRepository('/tmp/anything', []), true, 'no origin: main stays guarded everywhere');
  assert.equal(ownRepository('../remote.git', ['/srv/remote.git'], '/srv/work'), true, 'a relative path, resolved against the pushing checkout');
  assert.equal(ownRepository('/srv/remote/.git', ['file:///srv/remote'], '/'), true);
  assert.equal(ownRepository('host:srv/remote.git', ['/srv/remote.git'], '/'), false, 'host:path is another machine');
});

// protects: [1814-48389b] --install writes once, keeps a hook that was there, stays out of core.hooksPath, and reads its own advice followed as installed
test('#1503 --install, --status, and the hook that was there before', () => {
  const plain = checkout({ install: false });
  const dir = path.join(plain.work, '.git', 'hooks');
  assert.match(guard(plain.work, '--status').stdout, new RegExp(`^push guard: not installed: no pre-push in ${dir}\n$`));
  const dry = guard(plain.work, '--install', '--dry-run');
  assert.equal(dry.stdout, `push guard: --dry-run, nothing written: would install in ${dir}\n`);
  assert.ok(!fs.existsSync(path.join(dir, 'pre-push')));
  assert.equal(guard(plain.work, '--install').stdout, `push guard: installed in ${dir}\n`);
  const written = fs.readFileSync(path.join(dir, 'pre-push'), 'utf8');
  assert.equal(guard(plain.work, '--install').stdout, `push guard: installed in ${dir} already\n`);
  assert.equal(fs.readFileSync(path.join(dir, 'pre-push'), 'utf8'), written, 'twice is a no-op');
  const st = guard(plain.work, '--status');
  assert.deepEqual([st.status, st.stdout], [0, `push guard: installed in ${dir}\n`]);

  const tree = path.join(box, `tree-${n}`);
  g(plain.work, 'worktree', 'add', '-q', '-b', 'feat/5-v', tree);
  assert.equal(guard(tree, '--status').stdout, `push guard: installed in ${dir}\n`, "a worktree shares its checkout's hooks");
  g(tree, 'commit', '-q', '--allow-empty', '-m', 'v');
  g(tree, 'push', '-q', 'origin', 'feat/5-v');
  g(tree, 'commit', '-q', '--amend', '--allow-empty', '-m', 'v, amended');
  refusedWith(push(tree, '--force', 'origin', 'feat/5-v'), /push refused: feat\/5-v: a force-push/);
  const own = path.join(tree, `${systemPrefix()}train/push-guard.mjs`);
  const ran = path.join(box, `own-guard-ran-${n}`);
  write(own, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(' '));\n`, 0o644);
  assert.equal(push(tree, '--force', 'origin', 'feat/5-v').status, 0, "the worktree's own guard ran, not the installing checkout's");
  assert.match(fs.readFileSync(ran, 'utf8'), new RegExp(`^pre-push --kept ${dir}/pre-push.kept origin `));

  const foreign = checkout({ install: false });
  const fdir = path.join(foreign.work, '.git', 'hooks');
  const got = path.join(box, `foreign-got-${n}`);
  const theirs = `#!/bin/sh\ncat > '${got}'\necho "their hook: $1" >&2\n`;
  write(path.join(fdir, 'pre-push'), theirs);
  assert.match(guard(foreign.work, '--status').stdout, /not installed: .*pre-push is another hook's/);
  assert.deepEqual(guard(foreign.work, '--install').stdout.split('\n'), [`push guard: kept ${fdir}/pre-push as ${fdir}/pre-push.kept, run after the guard's refusals pass`, `push guard: installed in ${fdir}`, '']);
  assert.equal(fs.readFileSync(path.join(fdir, 'pre-push.kept'), 'utf8'), theirs);
  g(foreign.work, 'switch', '-q', '-c', 'feat/6-u');
  g(foreign.work, 'commit', '-q', '--allow-empty', '-m', 'u');
  const r = push(foreign.work, 'origin', 'feat/6-u');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /their hook: origin/);
  assert.match(fs.readFileSync(got, 'utf8'), /^refs\/heads\/feat\/6-u [0-9a-f]{40} refs\/heads\/feat\/6-u 0{40}\n$/);
  fs.rmSync(got);
  g(foreign.work, 'switch', '-q', 'main');
  g(foreign.work, 'commit', '-q', '--allow-empty', '-m', 'to main');
  refusedWith(push(foreign.work, 'origin', 'main'), /push refused: main/);
  assert.ok(!fs.existsSync(got), 'a refused push never reaches their hook');

  fs.writeFileSync(path.join(fdir, 'pre-push'), theirs);
  const taken = guard(foreign.work, '--install');
  assert.equal(taken.status, 1);
  assert.match(taken.stdout, /^push guard: not installed: .*pre-push is another hook's and .*pre-push\.kept is taken; add this line at the top of .*pre-push:\nin=\$\(mktemp\) .*'.+push-guard\.mjs' pre-push "\$1" "\$2" < "\$in" .*exec < "\$in"; rm -f "\$in"\n$/);
  assert.equal(fs.readFileSync(path.join(fdir, 'pre-push'), 'utf8'), theirs, 'written over nothing');
  write(path.join(fdir, 'pre-push'), `#!/bin/sh\n${taken.stdout.split('\n')[1]}\n${theirs.slice('#!/bin/sh\n'.length)}`, 0o644);
  assert.deepEqual([guard(foreign.work, '--status').stdout, guard(foreign.work, '--install').status], [`push guard: not installed: ${fdir}/pre-push is not executable, so git skips it\n`, 1], 'a line git never runs is no guard');
  fs.chmodSync(path.join(fdir, 'pre-push'), 0o755);
  assert.deepEqual([guard(foreign.work, '--status').stdout, guard(foreign.work, '--install').stdout], [`push guard: installed in ${fdir}\n`, `push guard: installed in ${fdir} already\n`], "the tool's own advice, followed, reads as installed");

  const husky = checkout({ install: false });
  const tracked = path.join(husky.work, '.githooks');
  write(path.join(tracked, 'pre-push'), '#!/bin/sh\nexit 0\n');
  g(husky.work, 'config', 'core.hooksPath', '.githooks');
  const moved = guard(husky.work, '--install');
  assert.equal(moved.status, 1);
  assert.match(moved.stdout, /^push guard: not installed: core\.hooksPath is \.githooks, a folder this writes nothing into; add this line at the top of its pre-push:\n/);
  assert.equal(fs.readFileSync(path.join(tracked, 'pre-push'), 'utf8'), '#!/bin/sh\nexit 0\n');
  assert.ok(!fs.existsSync(path.join(husky.work, '.git', 'hooks', 'pre-push')));
  assert.match(guard(husky.work, '--status').stdout, /^push guard: not installed: core\.hooksPath is \.githooks, and its pre-push does not call the guard\n$/);
  const theirsGot = path.join(box, `husky-got-${n}`);
  write(path.join(tracked, 'pre-push'), `#!/bin/sh\n${moved.stdout.split('\n')[1]}\ncat > '${theirsGot}'\n`);
  assert.equal(guard(husky.work, '--status').stdout, `push guard: installed in ${tracked}\n`);
  g(husky.work, 'switch', '-q', '-c', 'feat/7-t');
  g(husky.work, 'commit', '-q', '--allow-empty', '-m', 't');
  assert.equal(push(husky.work, 'origin', 'feat/7-t').status, 0);
  assert.match(fs.readFileSync(theirsGot, 'utf8'), /^refs\/heads\/feat\/7-t [0-9a-f]{40} refs\/heads\/feat\/7-t 0{40}\n$/, 'the rest of their hook reads the same input after the line');
  fs.rmSync(theirsGot);
  refusedWith(push(husky.work, 'origin', 'feat/7-t:main'), /push guard: push refused: main/);
  assert.ok(!fs.existsSync(theirsGot));
});

// protects: the hook is POSIX sh with no bash or GNU-only construct, and lets a push through, saying so, when no guard is left
test('#1503 the hook script: /bin/sh, and a guard gone missing', () => {
  const { work, hooks } = checkout({ install: false });
  const kept = path.join(hooks, 'pre-push.kept');
  const script = hookScript({ node: '/nowhere/node', installed: path.join(box, 'gone', 'push-guard.mjs'), relative: 'rational-trains/train/push-guard.mjs' });
  assert.ok(script.startsWith(`#!/bin/sh\n${MARKER}`));
  for (const bashism of [/\[\[/, /\bfunction\b/, /\blocal\b/, /\$'/, /==/, /\bsource\b/, /<<</, /\$\{[^}]*(?:\/\/|:[0-9])/, /\breadlink\b|\brealpath\b|\bsed\b|\bawk\b/]) assert.doesNotMatch(script, bashism);
  for (const sh of ['sh', 'dash']) {
    const syntax = spawnSync(sh, ['-n'], { input: script, encoding: 'utf8' });
    if (syntax.error) continue;
    assert.equal(syntax.status, 0, `${sh} -n: ${syntax.stderr}`);
  }
  write(path.join(hooks, 'pre-push'), script);
  write(kept, '#!/bin/sh\necho "kept hook ran" >&2\n');
  g(work, 'commit', '-q', '--allow-empty', '-m', 'unchecked');
  const r = push(work, 'origin', 'main');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /push guard: missing \(.*gone\/push-guard\.mjs is gone\): this push goes unchecked/);
  assert.match(r.stderr, /kept hook ran/);
  assert.throws(() => hookScript({ node: '/n', installed: '/i', relative: 'a b/$x' }), /not a plain path/);
  assert.throws(() => hookScript({ node: "/it's", installed: '/i', relative: 'a' }), /has a quote in it/);
});

// protects: the update's push where the hook names the installing checkout's guard, outside the root the push runs as
test('#2546 the guard judges a push whose RT_PRODUCT_ROOT does not hold it, by its added line and by the hook of an older copy', () => {
  for (const line of [`#!/bin/sh\n${callLine(process.execPath, GUARD)}\n`, hookScript({ node: process.execPath, installed: GUARD, relative: 'rational-trains/train/push-guard.mjs' })]) {
    const { work, remoteSha } = checkout({ install: false });
    write(path.join(work, 'hooks', 'pre-push'), line);
    g(work, 'config', 'core.hooksPath', 'hooks');
    g(work, 'commit', '-q', '--allow-empty', '-m', 'two');
    const pushAs = (ref) => spawnSync('git', ['push', 'origin', `HEAD:${ref}`], { cwd: work, encoding: 'utf8', env: { ...ENV, RT_PRODUCT_ROOT: work } });
    const passed = pushAs('refs/heads/rational-trains/v9.9.9');
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(remoteSha('refs/heads/rational-trains/v9.9.9'), g(work, 'rev-parse', 'HEAD'));
    refusedWith(pushAs('refs/heads/main'), /main changes through a pull request/);
  }
});

// protects: the hook's entry, in process: a refusal stops before the kept hook, a rewrite goes on to it, and it gets git's input and its exit counts
test('#1672 pre-push in process: refused, rewritten, another repository, and the kept hook run or skipped', () => {
  const { work, bare } = checkout({ install: false });
  const one = g(work, 'rev-parse', 'HEAD');
  g(work, 'commit', '-q', '--allow-empty', '-m', 'two');
  const two = g(work, 'rev-parse', 'HEAD');
  const prePush = (stdin, ...args) => {
    const r = { stdout: '', stderr: '' };
    const status = main(['pre-push', ...args], { cwd: work, stdin: () => stdin, out: (l) => (r.stdout += `${l}\n`), err: (l) => (r.stderr += `${l}\n`) });
    return { status, ...r };
  };
  const toMain = `refs/heads/main ${two} refs/heads/main ${one}\n`;
  const rewound = `refs/heads/feat/8-s ${one} refs/heads/feat/8-s ${two}\n`;
  const got = path.join(box, `kept-got-${n}`);
  const kept = path.join(box, `kept-${n}`);
  write(kept, `#!/bin/sh\ncat > '${got}'\necho "$1 $2" >> '${got}'\nexit 3\n`);

  assert.deepEqual(prePush(toMain, '--kept', kept, 'origin', bare), { status: 1, stdout: '', stderr: 'push guard: push refused: main: main changes through a pull request (a person who means it: git push --no-verify)\n' });
  assert.equal(prePush(toMain, 'elsewhere', bare).status, 1, "origin's URL under another name is still ours");
  assert.ok(!fs.existsSync(got), 'a refused push never reaches the kept hook');
  assert.equal(prePush(toMain, 'mirror', path.join(box, 'mirror-of-nothing.git')).status, 0, "another repository's main");
  assert.match(prePush(rewound, 'origin', bare).stderr, /push refused: feat\/8-s: a force-push/);

  g(work, 'config', 'rt.pushRewrite', 'feat/8-s');
  const r = prePush(rewound, '--kept', kept, 'origin', bare);
  assert.deepEqual([r.status, r.stderr], [3, 'push guard: feat/8-s rewritten, as rt.pushRewrite asked\n'], "the kept hook's exit is the push's");
  assert.equal(fs.readFileSync(got, 'utf8'), `${rewound}origin ${bare}\n`);
  fs.chmodSync(kept, 0o644);
  assert.equal(prePush(rewound, '--kept', kept, 'origin', bare).status, 0, 'a kept hook that is not executable is skipped, as git skips it');
  assert.equal(prePush(rewound, '--kept', path.join(box, 'no-such-hook'), 'origin', bare).status, 0);

  for (const argv of [[], ['--status', 'extra'], ['--install', '--force']]) assert.deepEqual(guard(work, ...argv), { status: 64, stdout: '', stderr: 'usage: node rational-trains/train/push-guard.mjs (--install | --uninstall) [--dry-run] [--root <dir>] | --status [--root <dir>] | pre-push [--kept <hook>] <remote> <url>\n' });
  const outside = guard(box, '--install');
  assert.deepEqual([outside.status, outside.stdout], [1, `push guard: not installed: ${box} is not a git checkout\n`]);
  const cli = spawnSync(process.execPath, [GUARD, '--status'], { cwd: work, encoding: 'utf8', env: ENV });
  assert.deepEqual([cli.status, cli.stdout], [1, `push guard: not installed: no pre-push in ${path.join(work, '.git', 'hooks')}\n`]);
});

/** A checkout of the guard with a hook of its own kept, its push checked by both. */
function guardedWithKept() {
  const c = checkout({ install: false });
  write(path.join(c.hooks, 'pre-push'), '#!/bin/sh\necho "kept hook ran: $1" >&2\n');
  assert.equal(guard(c.work, '--install').status, 0);
  return c;
}
const moveTo = (work, name) => {
  const to = path.join(box, name);
  fs.renameSync(work, to);
  return { work: to, hooks: path.join(to, '.git', 'hooks') };
};

// protects: [2163-dea913] a checkout moved to another folder still runs its kept pre-push hook after the guard's refusals pass
test('[2163-dea913] a moved checkout runs its kept pre-push hook, and a refused push still never reaches it', () => {
  const moved = moveTo(guardedWithKept().work, `moved-${n}`);
  g(moved.work, 'switch', '-q', '-c', 'feat/9-m');
  g(moved.work, 'commit', '-q', '--allow-empty', '-m', 'm');
  const r = push(moved.work, 'origin', 'feat/9-m');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /kept hook ran: origin/);
  g(moved.work, 'switch', '-q', 'main');
  g(moved.work, 'commit', '-q', '--allow-empty', '-m', 'to main');
  const refused = push(moved.work, 'origin', 'main');
  refusedWith(refused, /push refused: main/);
  assert.doesNotMatch(refused.stderr, /kept hook ran/);
  assert.equal(guard(moved.work, '--status').stdout, `push guard: installed in ${moved.hooks}\n`);
});

// protects: [2163-eb6012] --status names an older install's absolute kept= line the checkout has left, and the --install that mends it
test('[2163-eb6012] --status names a stale absolute kept= line and the command that mends it, which keeps pre-push.kept', () => {
  const c = guardedWithKept();
  const hook = path.join(c.hooks, 'pre-push');
  const old = fs.readFileSync(hook, 'utf8').replace(/^kept=.*$/m, `kept='${c.hooks}/pre-push.kept'`);
  write(hook, old);
  assert.equal(guard(c.work, '--status').stdout, `push guard: installed in ${c.hooks}\n`, 'an older hook still in its place runs its kept hook');
  const moved = moveTo(c.work, `stale-${n}`);
  const st = guard(moved.work, '--status');
  assert.deepEqual([st.status, st.stdout], [1, `push guard: installed in ${moved.hooks}, but its pre-push runs the kept hook at ${c.hooks}/pre-push.kept, a place this checkout has left: node ${GUARD} --install --root ${moved.work} rewrites it\n`]);
  assert.equal(guard(moved.work, '--install', '--root', moved.work).stdout, `push guard: installed in ${moved.hooks}\n`);
  assert.equal(guard(moved.work, '--status').status, 0);
  assert.equal(fs.readFileSync(path.join(moved.hooks, 'pre-push.kept'), 'utf8'), '#!/bin/sh\necho "kept hook ran: $1" >&2\n');
  g(moved.work, 'switch', '-q', '-c', 'feat/10-k');
  g(moved.work, 'commit', '-q', '--allow-empty', '-m', 'k');
  assert.match(push(moved.work, 'origin', 'feat/10-k').stderr, /kept hook ran: origin/);
});
