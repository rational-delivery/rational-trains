import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { treeFiles } from '../../lib/boundary.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const workspace = (/** @type {string} */ ignore) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2205-'));
  const modules = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2205-modules-'));
  fs.writeFileSync(path.join(modules, 'index.js'), 'x\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), ignore);
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'a\n');
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib/b.mjs'), 'b\n');
  fs.symlinkSync(modules, path.join(dir, 'node_modules'));
  fs.symlinkSync(path.join(dir, 'lib'), path.join(dir, 'lib-link'));
  fs.symlinkSync(path.join(dir, 'a.mjs'), path.join(dir, 'a-link.mjs'));
  return dir;
};

const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

// protects: [2205-75c65f] a linked node_modules or a link to any directory is never read as a file of the tree
test('[2205-75c65f] treeFiles() never returns a directory or a link to one, with .git and without', () => {
  const want = ['.gitignore', 'a-link.mjs', 'a.mjs', 'lib/b.mjs'];
  const bare = workspace('node_modules/\n');
  assert.deepEqual(treeFiles(bare).sort(), want);
  const repo = workspace('node_modules/\n');
  git(repo, ['init', '-q']);
  assert.match(git(repo, ['ls-files', '--others', '--exclude-standard']), /^node_modules$/m, 'the old line misses the link');
  assert.deepEqual(treeFiles(repo).sort(), want);
  git(repo, ['add', 'a.mjs']);
  fs.rmSync(path.join(repo, 'a.mjs'));
  assert.deepEqual(treeFiles(repo).sort(), ['.gitignore', 'lib/b.mjs'], 'a deleted file and the link left dangling by it are gone');
});

// protects: [2205-75c65f] the system's own .gitignore ignores node_modules when the image run links it in
test("[2205-75c65f] the system's .gitignore ignores a linked node_modules", () => {
  const repo = workspace(fs.readFileSync(path.join(systemRoot(), '.gitignore'), 'utf8'));
  git(repo, ['init', '-q']);
  assert.doesNotMatch(git(repo, ['ls-files', '--others', '--exclude-standard']), /^node_modules$/m);
});

// protects: [2205-42cad3] the grammars readable by every user, crapper and mutator proved at build as nobody with no download
test('[2205-42cad3] the runner image makes the grammars readable and runs both tools as a non-root user, offline', () => {
  const image = fs.readFileSync(path.join(systemRoot(), 'ci/test-runner.Dockerfile'), 'utf8');
  const step = image.slice(image.indexOf('ENV TREE_SITTER_LANGUAGE_PACK_CACHE_DIR=/opt/unclebob/grammars'), image.indexOf('rm -rf /tmp/unclebob-probe'));
  const at = (/** @type {string} */ text) => {
    const i = step.indexOf(text);
    assert.ok(i >= 0, `the grammar step has no "${text}"`);
    return i;
  };
  assert.ok(at("p.download(['javascript'") < at('chmod -R a+rX /opt/unclebob/grammars'));
  const asNobody = 'setpriv --reuid=65534 --regid=65534 --clear-groups env TREE_SITTER_LANGUAGE_PACK_MANIFEST_URL=http://127.0.0.1:9';
  assert.ok(at('chown -R 65534:65534 /tmp/unclebob-probe') < at(`${asNobody} crapper --no-coverage`));
  assert.ok(at(`${asNobody} crapper --no-coverage`) < at(`${asNobody} mutator --scan`));
});
