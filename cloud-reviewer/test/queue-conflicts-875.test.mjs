// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { changelogSection, conflictBlocks, lostChanges, putBack, releaseCar, resolveToTarget, PR_HEAD_FIELDS } from '../../train/release-queue.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { oneSide } from '../../ci/test/fixtures/product.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';

const CHANGELOG = (entries) => `# Changelog\n\n<!-- new entries go directly below this line -->\n${entries.map((e) => `\n${e}`).join('')}`;
const WHATSNEW = (entries) => `<!--\n  rules\n-->\n${entries.map((e) => `\n${e}`).join('')}`;
const entry = (v, ...bullets) => `## ${v} — 2026-10-08\n\n${bullets.map((b) => `- ${b}\n`).join('')}`;
const wn = (v, text) => `## ${v}\n\n${text}\n`;
const pkg = (v, deps, dev = null) => {
  const list = (ds) => ds.map((d) => `    "${d.split('@')[0]}": "${d.split('@')[1] ?? '1'}"`).join(',\n');
  return `{\n  "name": "app",\n  "version": "${v}",\n  "private": true,\n  "dependencies": {\n${list(deps)}\n  }${dev ? `,\n  "devDependencies": {\n${list(dev)}\n  }` : ''}\n}\n`;
};

function repo({ style = 'merge' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-875-'));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  const read = (f) => fs.readFileSync(path.join(work, f), 'utf8');
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  g('config', 'merge.conflictStyle', style);
  w('VERSION', '0.1.10.0\n');
  w('apps/web/package.json', pkg('0.1.10', ['a']));
  w('apps/web/src/utils/changelog.generated.json', '["0.1.10"]\n');
  w('CHANGELOG.md', CHANGELOG([entry('0.1.10', 'ten')]));
  w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.10', 'Ten.')]));
  w('apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nconst v = fs.readFileSync('VERSION', 'utf8').trim().split('.').slice(0, 3).join('.');\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify([v]) + '\\n');\n");
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', 'train/0.5.x');
  g('push', '-q', 'origin', 'train/0.5.x');
  return { dir, work, g, w, read, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function commit(r, branch, files, { from = null, push = false } = {}) {
  if (from) r.g('checkout', '-qb', branch, from);
  else r.g('checkout', '-q', branch);
  for (const [f, t] of Object.entries(files)) {
    if (t == null) r.g('rm', '-q', f);
    else r.w(f, t);
  }
  r.g('add', '-A');
  r.g('commit', '-qm', `${branch}: ${Object.keys(files).join(', ')}`);
  if (push) r.g('push', '-q', 'origin', branch);
}

// gh, the cloud tests and the verify steps are stand-ins; git and node run for real, in the work tree.
function shIn(work) {
  const calls = [];
  let pushed = null;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh`) return '';
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'feat/9-dep', headRefOid: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim(), title: 'A car (#9)' });
      if (args[1] === 'view' && args.includes('title')) return 'A car (#9)\n';
      if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
      if (args[1] === 'view' && args.includes('headRefName')) return 'feat/9-dep\n';
      if (args[1] === 'view' && args.includes('headRefOid')) return `${pushed}\n`;
      const tracked = trackerAnswer(args);
      if (tracked !== null) return tracked;
      return '';
    }
    if (cmd === 'node' && /verify\.mjs$/.test(args[0])) return '';
    if (cmd === 'git' && args[0] === 'push') {
      pushed = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();
      return '';
    }
    return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  return { sh, calls };
}

const inDir = async (dir, fn) => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(before);
  }
};

const merging = (r) => {
  try {
    r.g('rev-parse', '-q', '--verify', 'MERGE_HEAD');
    return true;
  } catch {
    return false;
  }
};

test("both sides changed the same lines of package.json: the run stops and names the car's line", { skip: oneSide() }, async () => {
  for (const style of ['merge', 'diff3']) {
    const r = repo({ style });
    try {
      commit(r, 'feat/9-dep', { 'apps/web/package.json': pkg('0.1.10', ['a', 'b']), 'changelog.d/9.md': '- **A dependency** (#9).\n' }, { from: 'train/0.5.x' });
      commit(r, 'train/0.5.x', { 'apps/web/package.json': pkg('0.1.10', ['a', 'c']), 'changelog.d/8.md': '- **Another** (#8).\n' }, { push: true });
      r.g('checkout', '-q', 'feat/9-dep');
      const carHead = r.g('rev-parse', 'HEAD').trim();
      const { sh, calls } = shIn(r.work);
      await assert.rejects(
        inDir(r.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh, log: () => {} })),
        /^Error: bring origin\/train\/0\.5\.x in: the target's side would drop 1 line\(s\) of the car's own in apps\/web\/package\.json \("b": "1"\), which no later step puts back: merge origin\/train\/0\.5\.x into the car by hand/,
        style
      );
      assert.equal(calls.some((c) => c[0] === `${systemPrefix()}ci/cloud-test.sh` || (c[0] === 'gh' && c[2] === 'merge')), false, `${style}: nothing tested, nothing merged`);
      assert.equal(r.g('status', '--porcelain'), '', `${style}: the worktree is as the run found it`);
      assert.equal(merging(r), false, `${style}: the merge is aborted`);
      assert.equal(r.g('rev-parse', 'HEAD').trim(), carHead, `${style}: no merge commit is left behind`);
      assert.equal(r.read('apps/web/package.json'), pkg('0.1.10', ['a', 'b']));
      try {
        r.g('merge', '-q', '--no-edit', 'origin/train/0.5.x');
      } catch {
        r.w('apps/web/package.json', pkg('0.1.10', ['a', 'b', 'c']));
        r.g('add', '-A');
        r.g('commit', '-qm', 'merge the train branch, both dependencies kept');
      }
      const out = await inDir(r.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh, log: () => {} }));
      assert.equal(out.version, null);
      assert.equal(r.read('apps/web/package.json'), pkg('0.1.10', ['a', 'b', 'c']));
    } finally {
      r.done();
    }
  }
});

test('a re-added line and a removal the target undoes stop the run too', { skip: oneSide() }, async () => {
  const r = repo({ style: 'merge' });
  try {
    commit(r, 'train/0.5.x', { 'apps/web/package.json': pkg('0.1.10', ['a'], ['lodash']) }, { push: true });
    commit(r, 'feat/9-dep', { 'apps/web/package.json': pkg('0.1.10', ['a', 'lodash'], ['lodash']), 'changelog.d/9.md': '- **A dependency** (#9).\n' }, { from: 'train/0.5.x' });
    commit(r, 'train/0.5.x', { 'apps/web/package.json': pkg('0.1.10', ['a', 'c'], ['lodash']), 'changelog.d/8.md': '- **Another** (#8).\n' }, { push: true });
    r.g('checkout', '-q', 'feat/9-dep');
    const { sh } = shIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh, log: () => {} })), /would drop 1 line\(s\) of the car's own in apps\/web\/package\.json \("lodash": "1"\)/);
    assert.equal(r.g('status', '--porcelain'), '');
  } finally {
    r.done();
  }
  const s = repo({ style: 'merge' });
  try {
    commit(s, 'train/0.5.x', { 'apps/web/package.json': pkg('0.1.10', ['a', 'x']) }, { push: true });
    commit(s, 'feat/9-drop-x', { 'apps/web/package.json': pkg('0.1.10', ['a']), 'changelog.d/9.md': '- **Drop x** (#9).\n' }, { from: 'train/0.5.x' });
    commit(s, 'train/0.5.x', { 'apps/web/package.json': pkg('0.1.10', ['a', 'x@2']), 'changelog.d/8.md': '- **Bump x** (#8).\n' }, { push: true });
    s.g('checkout', '-q', 'feat/9-drop-x');
    const { sh } = shIn(s.work);
    await assert.rejects(inDir(s.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh, log: () => {} })), /would drop 2 line\(s\) of the car's own in apps\/web\/package\.json \("a": "1" \| \(removed\) "x": "1"\)/);
    assert.equal(s.g('status', '--porcelain'), '');
    assert.equal(s.read('apps/web/package.json'), pkg('0.1.10', ['a']));
  } finally {
    s.done();
  }
});

test("the version line and the car's own notes still resolve by themselves, a shared bullet once in each", async () => {
  const r = repo();
  try {
    commit(r, 'car', {
      VERSION: '0.1.11.0\n',
      'apps/web/package.json': pkg('0.1.11', ['a']),
      'apps/web/src/utils/changelog.generated.json': '["0.1.11"]\n',
      'CHANGELOG.md': CHANGELOG([entry('0.1.11', 'shared', 'ours'), entry('0.1.10', 'ten')]),
      'apps/web/src/content/release-notes.md': WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]),
    }, { from: 'main' });
    commit(r, 'main', {
      VERSION: '0.1.11.0\n',
      'apps/web/package.json': pkg('0.1.11', ['a']),
      'apps/web/src/utils/changelog.generated.json': '["0.1.11"]\n',
      'CHANGELOG.md': CHANGELOG([entry('0.1.11', 'shared', 'theirs'), entry('0.1.10', 'ten')]),
      'apps/web/src/content/release-notes.md': WHATSNEW([wn('0.1.11', 'Theirs.'), wn('0.1.10', 'Ten.')]),
    }, { push: true });
    r.g('checkout', '-q', 'car');
    const { sh } = shIn(r.work);
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} }));
    assert.equal(out.version, '0.1.12.0');
    const log = r.read('CHANGELOG.md');
    assert.equal(changelogSection(log, '0.1.12'), entry('0.1.12', 'shared', 'ours'));
    assert.equal(changelogSection(log, '0.1.11'), entry('0.1.11', 'shared', 'theirs'));
    assert.deepEqual([log.match(/^- ours$/gm)?.length, log.match(/^- shared$/gm)?.length], [1, 2], 'no line of the car doubled or left behind');
    assert.match(r.read('apps/web/src/content/release-notes.md'), /-->\n\n## 0\.1\.12\n\nOurs\.\n\n## 0\.1\.11\n\nTheirs\.\n/);
    assert.equal(r.read('apps/web/package.json'), pkg('0.1.12', ['a']));
  } finally {
    r.done();
  }
});

test('a release file the target deleted and the car changed stops with that said, the merge aborted', { skip: oneSide() }, async () => {
  const r = repo();
  try {
    commit(r, 'feat/9-dep', { 'apps/web/package.json': pkg('0.1.10', ['a', 'b']), 'changelog.d/9.md': '- **A dependency** (#9).\n' }, { from: 'train/0.5.x' });
    commit(r, 'train/0.5.x', { 'apps/web/package.json': null }, { push: true });
    r.g('checkout', '-q', 'feat/9-dep');
    const { sh } = shIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh, log: () => {} })), /bring origin\/train\/0\.5\.x in: apps\/web\/package\.json: the target deleted it and the car changed it, so there is no target side to take: resolve it by hand/);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(merging(r), false);
  } finally {
    r.done();
  }
});

test('the drop, what is put back, and an ambiguous block', () => {
  const lines = (lost) => lost.map((c) => (c.removed ? `(removed) ${c.line}` : c.line));
  assert.deepEqual(lines(lostChanges([{ ours: ['x', 'b', 'x'], base: ['x'], theirs: ['x', 'c'] }])), ['b', 'x']);
  assert.deepEqual(lines(lostChanges([{ ours: ['old', 'b'], base: ['old'], theirs: ['new'] }])), ['b'], 'the base line the target changed is not the car\'s');
  assert.deepEqual(lines(lostChanges([{ ours: [], base: ['kept'], theirs: ['kept', 'more'] }])), ['(removed) kept'], 'a removal the target still has is undone');
  assert.deepEqual(lines(lostChanges([{ ours: ['    "a": "1"'], base: ['    "a": "1",', '    "x": "1"'], theirs: ['    "a": "1",', '    "x": "2"'] }], { file: 'apps/web/package.json' })), ['    "a": "1"', '(removed)     "x": "1"'], 'a dependency the car removed and the target bumped');
  assert.deepEqual(lines(lostChanges([{ ours: ['    "a": "1",', '    "b": "1"'], base: ['    "a": "1"'], theirs: ['    "a": "1",', '    "c": "1"'] }], { file: 'apps/web/package.json' })), ['    "b": "1"'], 'the comma both added is no removal of the car\'s');
  assert.deepEqual(lines(lostChanges([{ ours: ['old', 'b'], base: null, theirs: ['new'] }], { car: ['old', 'b'], base: ['old'] })), ['b']);
  assert.deepEqual(lines(lostChanges([{ ours: ['dup'], base: null, theirs: ['new'] }], { car: ['dup', 'dup'], base: ['dup'] })), ['dup'], 'a line the base had elsewhere, added again by the car');
  assert.equal(putBack('apps/web/package.json', '  "version": "0.1.11",'), true);
  assert.equal(putBack('apps/web/package.json', '    "b": "1"'), false);
  assert.equal(putBack('VERSION', '0.1.11.0'), true);
  assert.equal(putBack('apps/web/src/utils/changelog.generated.json', '["0.1.11"]'), true);
  assert.equal(putBack('CHANGELOG.md', '- ours', new Set(['- ours'])), true);
  assert.equal(putBack('CHANGELOG.md', '- a fix to an older note'), false);
  assert.equal(putBack('CHANGELOG.md', '   '), true);
  const { text, blocks } = conflictBlocks('a\n<<<<<<< HEAD\nours\n||||||| base\nold\n=======\ntheirs\n>>>>>>> origin/main\nb');
  assert.deepEqual([text, blocks], ['a\ntheirs\nb', [{ ours: ['ours'], base: ['old'], theirs: ['theirs'] }]]);
  assert.deepEqual(conflictBlocks('<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> origin/main').blocks, [{ ours: ['ours'], base: null, theirs: ['theirs'] }], 'the default style has no base side');
  assert.throws(() => resolveToTarget('a\n<<<<<<< HEAD\nTitle\n=======\nmore\n=======\ntheirs\n>>>>>>> origin/main\n'), /an ambiguous conflict block: a "=======" line inside it/);
  assert.throws(() => resolveToTarget('<<<<<<< HEAD\nx\n<<<<<<< HEAD\n'), /ambiguous/);
});
