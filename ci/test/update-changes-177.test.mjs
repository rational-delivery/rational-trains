import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatRecord } from '../copy-integrity.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, writeLedger } from '../../lib/update-migrations.mjs';
import { changesMarkdown, cumulativeChanges, installedCopy, ownRepository, releaseSource, standLines, whereItStands } from '../../train/update-changes.mjs';

const TOOL = path.join(systemRoot(), 'train/update-changes.mjs');
const SYSTEM = 'example-owner/example-system';
const ERA_SOURCE = 'example-owner/example-product';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-changes-177-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const CHANGELOG = [
  '# Changelog',
  '',
  '## 0.2.0 — 2026-11-03',
  '',
  'Breaking:',
  '',
  '- **A setting renamed** (#3): run `setup.sh --tables` by hand.',
  '',
  '- **A feature** (#4).',
  '- **Another** (#5).',
  '',
  '## 0.1.1 — 2026-11-02',
  '',
  '- **A fix** (#2).',
  '',
  '## 0.1.0 — 2026-11-01',
  '',
  '- **First** (#1).',
  '',
].join('\n');

let products = 0;
const product = ({ version, source = SYSTEM, record = true }) => {
  const root = path.join(dir, `product-${++products}`);
  fs.mkdirSync(path.join(root, 'rational-trains/lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains/lib/a.mjs'), 'export {};\n');
  if (version) fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
  if (record) fs.writeFileSync(path.join(root, 'rational-trains.copy'), formatRecord({ source, commit: 'c0ffee0', files: new Map([['rational-trains/lib/a.mjs', 'a'.repeat(64)]]) }));
  return root;
};

const github = (repo = SYSTEM) => {
  const calls = [];
  const gh = (args) => {
    const url = args.find((a) => a.startsWith('repos/'));
    calls.push(url);
    if (url === `repos/${repo}/git/matching-refs/tags/v`) return ['v0.1.0', 'v0.1.1', 'v0.2.0'].map((t) => `refs/tags/${t}`).join('\n');
    if (url === `repos/${repo}/contents/CHANGELOG.md?ref=v0.2.0`) return CHANGELOG;
    throw new Error(`gh api: HTTP 404 (${url})`);
  };
  return { gh, calls };
};

const env = (over = {}) => {
  const e = { ...process.env, ...over };
  for (const [k, v] of Object.entries(over)) if (v === undefined) delete e[k];
  return e;
};

const tree = (root) =>
  fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const file = path.join(e.parentPath, e.name);
      return `${path.relative(root, file)} ${fs.statSync(file).mtimeMs} ${fs.readFileSync(file, 'utf8')}`;
    })
    .sort();

test('#178 the installed copy reads as one of four states, a broken record as its own message', () => {
  assert.deepEqual(installedCopy(systemRoot()), { state: 'own' });
  assert.deepEqual(installedCopy(product({ version: null, record: false })), { state: 'absent' });
  assert.deepEqual(installedCopy(product({ version: '0.1.0' })), { state: 'copy', version: '0.1.0', source: SYSTEM, commit: 'c0ffee0' });
  assert.deepEqual(installedCopy(product({ version: null, source: ERA_SOURCE })), { state: 'before-releases', source: ERA_SOURCE, commit: 'c0ffee0' });
  const torn = product({ version: '5.36.0.0', source: ERA_SOURCE });
  assert.equal(installedCopy(torn).state, 'before-releases', 'a VERSION that is not x.y.z');
  fs.writeFileSync(path.join(torn, 'rational-trains.copy'), 'not a record\n');
  assert.throws(() => installedCopy(torn), /rational-trains\.copy does not open with its source and commit lines/);
});

test('#178 a copy two releases behind lists both releases, breaking first', () => {
  const g = github();
  const stand = whereItStands({ root: product({ version: '0.1.0' }), gh: g.gh, systemRepo: () => null });
  assert.deepEqual([stand.from, stand.to, stand.latest, stand.current, stand.source], ['0.1.0', '0.2.0', '0.2.0', false, SYSTEM]);
  assert.deepEqual(stand.changes.releases, ['0.1.1', '0.2.0']);
  assert.deepEqual(standLines(stand), [
    `installed 0.1.0; latest 0.2.0; target 0.2.0 (${SYSTEM})`,
    'Needs your action first',
    '  none',
    'What changed: breaking, oldest first',
    '  0.2.0 - **A setting renamed** (#3): run `setup.sh --tables` by hand.',
    'The rest, oldest first (2 releases)',
    '  0.1.1: 1 change',
    '  0.2.0: 2 changes',
  ]);
  assert.deepEqual(standLines(stand, { all: true }).slice(-3), ['  0.1.1 - **A fix** (#2).', '  0.2.0 - **A feature** (#4).', '  0.2.0 - **Another** (#5).']);
  const current = whereItStands({ root: product({ version: '0.2.0' }), gh: g.gh });
  assert.deepEqual(standLines(current), [`installed 0.2.0; latest 0.2.0; target 0.2.0 (${SYSTEM})`, 'Nothing to update: the copy is on 0.2.0 or later']);
});

test('#178 a copy recorded before the releases lists every release from 0.0.0, never as a first copy, never from its own source', () => {
  const g = github();
  const stand = whereItStands({ root: product({ version: null, source: ERA_SOURCE }), gh: g.gh, systemRepo: () => SYSTEM });
  assert.deepEqual([stand.from, stand.to, stand.source], ['0.0.0', '0.2.0', SYSTEM]);
  assert.deepEqual(stand.changes.releases, ['0.1.0', '0.1.1', '0.2.0']);
  assert.ok(g.calls.every((url) => url.startsWith(`repos/${SYSTEM}/`)), g.calls.join('\n'));
  const text = standLines(stand).join('\n');
  assert.match(text, /^installed before the system's releases \(recorded from example-owner\/example-product\); latest 0\.2\.0/);
  assert.doesNotMatch(text + changesMarkdown(stand), /first copy/);
  assert.equal(releaseSource({ copy: installedCopy(product({ version: null, source: ERA_SOURCE })), given: 'a/b', systemRepo: () => SYSTEM }), 'a/b', '--source first');
});

test('#178 an era copy with RT_SYSTEM_REPO=none and no --source exits 2 naming both, and the CLI writes nothing', () => {
  const root = product({ version: null, source: ERA_SOURCE });
  const before = tree(root);
  const r = spawnSync(process.execPath, [TOOL, '--root', root], { encoding: 'utf8', env: env({ RT_SYSTEM_REPO: 'none' }) });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /recorded from example-owner\/example-product before the system had its own releases: give --source <owner\/repo>, or RT_SYSTEM_REPO/);
  assert.deepEqual(tree(root), before);
  for (const bad of [['--to', 'main'], ['--source', 'nope'], ['--bad']]) assert.equal(spawnSync(process.execPath, [TOOL, '--root', root, ...bad], { encoding: 'utf8' }).status, 2, bad.join(' '));
});

const systemAt = (root, version) => {
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib/system-root.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(root, 'VERSION'), `${version}\n`);
  return root;
};

// protects: #949 the factory's own checkout read as a copy, or against another repository's tags
test("#949 the system's own checkout stands at what its dispatcher's worktree runs, else its ledger, against its origin's tags", () => {
  const factory = systemAt(path.join(dir, 'factory'), '0.2.0');
  spawnSync('git', ['init', '-q', factory]);
  spawnSync('git', ['-C', factory, 'remote', 'add', 'origin', `https://github.com/${SYSTEM}.git`]);
  const wt = systemAt(path.join(dir, 'factory-dispatcher'), '0.1.0');
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const at = (o = {}) => whereItStands({ root: factory, gh: github().gh, home, deployment: null, env: { DISPATCH_WORKTREE: wt }, ...o });
  const stand = at();
  assert.deepEqual([stand.copy, stand.from, stand.to, stand.source, stand.current], [{ state: 'own', version: '0.1.0', read: `run by ${wt}` }, '0.1.0', '0.2.0', SYSTEM, false]);
  assert.equal(standLines(stand)[0], `installed 0.1.0 (run by ${wt}); latest 0.2.0; target 0.2.0 (${SYSTEM})`);
  assert.deepEqual(standLines(at({ to: '0.1.0' })).at(-1), 'Nothing to update: this deployment is on 0.1.0 or later', 'a --to below reads nothing to update');
  writeLedger(ledgerFile(home, null), (l) => Object.assign(l, { migrated: '0.2.0' }));
  const ledgered = at({ env: { DISPATCH_WORKTREE: path.join(dir, 'no-dispatcher') } });
  assert.deepEqual([ledgered.copy.read, ledgered.current], ['migrated here, no dispatcher worktree', true]);
  const copy = product({ version: '0.1.0' });
  systemAt(path.join(copy, 'rational-trains'), '0.1.0');
  assert.deepEqual([ownRepository(factory), ownRepository(path.join(copy, 'rational-trains'))], [true, false], "a product's folder of the system is no repository of its own");
});

test('#178 the CLI reads through gh and changes no file', () => {
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const answers = path.join(bin, 'changelog.md');
  fs.writeFileSync(answers, CHANGELOG);
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env node\nconst a = process.argv.slice(2).join(' ');\nif (a.includes('matching-refs')) console.log('refs/tags/v0.1.1\\nrefs/tags/v0.2.0');\nelse if (a.includes('contents/CHANGELOG.md?ref=v0.2.0') && a.includes(${JSON.stringify(SYSTEM)})) process.stdout.write(require('fs').readFileSync(${JSON.stringify(answers)}, 'utf8'));\nelse { console.error('HTTP 404 ' + a); process.exit(1); }\n`,
    { mode: 0o755 },
  );
  const root = product({ version: null, source: ERA_SOURCE });
  const before = tree(root);
  const r = spawnSync(process.execPath, [TOOL, '--root', root, '--to', 'v0.2.0', '--all'], { encoding: 'utf8', env: env({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, RT_SYSTEM_REPO: SYSTEM }) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^installed before the system's releases \(recorded from example-owner\/example-product\); latest 0\.2\.0; target 0\.2\.0 \(example-owner\/example-system\)\nNeeds your action first\n {2}none\nWhat changed: breaking, oldest first\n {2}0\.2\.0 - \*\*A setting renamed\*\*/);
  assert.match(r.stdout, /The rest, oldest first \(3 releases\)\n {2}0\.1\.0 - \*\*First\*\* \(#1\)\.\n/);
  assert.deepEqual(tree(root), before);
  const gone = spawnSync(process.execPath, [TOOL, '--root', product({ version: '0.1.0', source: 'example-owner/elsewhere' })], { encoding: 'utf8', env: env({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }) });
  assert.equal(gone.status, 1, 'gh could not read: not read');
  const back = spawnSync(process.execPath, [TOOL, '--root', product({ version: '0.2.0' }), '--to', 'v0.1.1'], { encoding: 'utf8', env: env({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }) });
  assert.equal(back.status, 2, '#953: a --to below the copy is a rollback, refused here');
  assert.match(back.stderr, /^update-changes: v0\.1\.1 has no artifact to lay, .+; nothing was changed$/m);
});

test('#178 the Markdown for a PR body keeps to its cap with a count of the rest', () => {
  const stand = whereItStands({ root: product({ version: '0.1.0' }), gh: github().gh });
  const full = changesMarkdown(stand);
  assert.match(full, /^\*\*Installed:\*\* 0\.1\.0 · \*\*Latest:\*\* 0\.2\.0 · \*\*Target:\*\* 0\.2\.0 \(`example-owner\/example-system`\)\n\n### Needs your action first\n\nNone\.\n\n### What changed: breaking, oldest first\n\n- \*\*0\.2\.0\*\* \*\*A setting renamed\*\*/);
  const cut = changesMarkdown(stand, 260);
  assert.ok(cut.length <= 260, cut);
  assert.match(cut, /\n… and [1-9]\d* more\n$/);
  const many = { ...stand, changes: cumulativeChanges(CHANGELOG.replace('- **A fix** (#2).', Array.from({ length: 3000 }, (_, i) => `- **Fix ${i}** (#${i}).`).join('\n')), '0.1.0', '0.2.0') };
  assert.ok(changesMarkdown(many).length <= 60_000);
});
