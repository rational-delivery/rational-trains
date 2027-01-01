import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { nextSystem } from '../../train/versions.mjs';
import { systemEntry, systemOnlyNote, trainRelease, writeSystemRelease } from '../../train/train-release.mjs';
import { releasedSystemVersion, tagName, tagRelease } from '../../train/release-tag.mjs';
import { releaseCar, PR_HEAD_FIELDS } from '../../train/release-queue.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { oneSide, productTextCheck } from '../../ci/test/fixtures/product.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';

const textCheck = await productTextCheck();

const PLUGIN = (v) => `{\n  "name": "rational-trains",\n  "version": "${v}",\n  "description": "d"\n}\n`;
const RT_CHANGELOG = '# Rational Trains changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.1.3 — 2026-10-29\n\n- before\n';
const NO_BASELINES = () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] });

function trainRepo(notes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-release-'));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  w('VERSION', '0.5.0.2\n');
  w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.5.0"\n}\n');
  w('apps/web/src/utils/changelog.generated.json', '["0.5.0.2"]\n');
  w('CHANGELOG.md', '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.5.0.2 — 2026-10-10\n\n- a hotfix\n');
  w('apps/web/src/content/release-notes.md', '<!--\n  rules\n-->\n\n## 0.5.0.2\n\nA fix.\n');
  w('apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify([fs.readFileSync('VERSION', 'utf8').trim()]) + '\\n');\n");
  w('changelog.d/README.md', 'fragments\n');
  w('rational-trains/VERSION', '0.1.3\n');
  w('rational-trains/.claude-plugin/plugin.json', PLUGIN('0.1.3'));
  w('rational-trains/CHANGELOG.md', RT_CHANGELOG);
  w('rational-trains/changelog.d/README.md', 'fragments\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', 'train/0.5.1');
  for (const [f, t] of Object.entries(notes)) w(f, t);
  g('add', '-A');
  g('commit', '-qm', 'cars');
  g('push', '-q', 'origin', 'train/0.5.1');
  return { dir, work, g, read: (f) => fs.readFileSync(path.join(work, f), 'utf8'), has: (f) => fs.existsSync(path.join(work, f)) };
}

function release(r, cars, extra = {}) {
  const calls = [];
  const lines = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh') return 'https://github.com/o/r/pull/900\n';
    return execFileSync(cmd, args, { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  const plan = `| # | car |\n|---|---|\n${cars.map((c, i) => `| ${i + 1} | #${c}: x |`).join('\n')}\n`;
  const body = `**Short name:** System\n**Version:** 0.5.1\n\n${plan}\n## What's new\n\nNothing you can see changed.\n`;
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const out = trainRelease({ train: 1751, sh, lowerImpl: NO_BASELINES, readTrainImpl: () => ({ title: 'Autopilot train: System', body, cars }), today: () => '2026-10-30', log: (l) => lines.push(l), textCheck, ...extra });
    return { out, calls, lines };
  } finally {
    process.chdir(cwd);
  }
}

test('nextSystem: the patch on every release, the minor or major only when asked', () => {
  const line = process.env.RT_VERSION_LINE;
  delete process.env.RT_VERSION_LINE;
  try {
    assert.equal(nextSystem('0.7.0', ['breaking']), '0.7.1');
    assert.equal(nextSystem('0.1.3', ['fix', 'breaking', 'feature']), '0.1.4');
    assert.equal(nextSystem('0.1.3', ['feature']), '0.1.4');
    assert.equal(nextSystem('0.1.3', ['fix'], 'patch'), '0.1.4');
    assert.equal(nextSystem('0.1.3', []), '0.1.3');
    assert.equal(nextSystem('1.4.2', ['breaking', 'feature']), '1.4.3');
    assert.equal(nextSystem('1.4.2', []), '1.4.2');
    assert.equal(nextSystem(' 0.9.9\n', ['breaking']), '0.9.10');
    assert.equal(nextSystem('0.7.3', ['fix'], 'minor'), '0.8.0');
    assert.equal(nextSystem('0.7.3', ['fix'], 'major'), '1.0.0');
    assert.equal(nextSystem('1.4.2', ['breaking'], 'minor'), '1.5.0');
    assert.equal(nextSystem('1.4.2', [], 'minor'), '1.4.2');
    for (const bad of ['0.1', '0.1.3.0', '01.2.3', 'v0.1.3', '', null]) assert.throws(() => nextSystem(bad, ['fix']), /not a system version/, String(bad));
    assert.throws(() => nextSystem('0.1.3', ['minor']), /not minor/);
    assert.throws(() => nextSystem('0.1.3', ['fix'], 'breaking'), /a system bump is patch, minor, major, hotfix, not breaking/);
  } finally {
    if (line !== undefined) process.env.RT_VERSION_LINE = line;
  }
});

test("the system's entry: breaking first, under one lead, no kind lines", () => {
  const entry = systemEntry('0.2.0', '2026-10-30', ['**Change:** fix\n\n- **A fix** (#2).\n', '**Change:** breaking\n\n- **A rename** (#1).\n', '**Change:** feature\n\n- **A thing** (#3).\n']);
  assert.equal(entry, '## 0.2.0 — 2026-10-30\n\nBreaking:\n\n- **A rename** (#1).\n\n- **A fix** (#2).\n- **A thing** (#3).\n');
  assert.equal(systemEntry('0.1.4', '2026-10-30', ['**Change:** fix\n\n- **A fix** (#2).\n']), '## 0.1.4 — 2026-10-30\n\n- **A fix** (#2).\n');
});

test("a train's release with system fragments releases the system too", { skip: oneSide() }, () => {
  const r = trainRepo({
    'changelog.d/606.md': '- **Flags** (#606).\n',
    'rational-trains/changelog.d/613.md': '**Change:** feature\n\n- **Statuses** (#613).\n',
    'rational-trains/changelog.d/614.md': '**Change:** breaking\n\n- **A renamed setting** (#614).\n',
  });
  try {
    const { out, calls, lines } = release(r, [613, 606, 614], { hopNotes: [{ version: '0.1.4', match: 'A renamed setting', id: 'x', kind: 'new' }] });
    assert.equal(out.version, '0.5.1.0');
    assert.equal(out.system.version, '0.1.4');
    assert.equal(r.read('rational-trains/VERSION'), '0.1.4\n');
    assert.equal(r.read('rational-trains/.claude-plugin/plugin.json'), PLUGIN('0.1.4'));
    assert.equal(r.read('rational-trains/CHANGELOG.md'), RT_CHANGELOG.replace('-->\n', '-->\n\n## 0.1.4 — 2026-10-30\n\nBreaking:\n\n- **A renamed setting** (#614).\n\n- **Statuses** (#613).\n'));
    assert.match(r.read('CHANGELOG.md'), /-->\n\n## 0\.5\.1\.0 — 2026-10-30\n\n- \*\*Flags\*\* \(#606\)\.\n\n## 0\.5\.0\.2/);
    assert.deepEqual(fs.readdirSync(path.join(r.work, 'rational-trains/changelog.d')), ['README.md']);
    assert.deepEqual(fs.readdirSync(path.join(r.work, 'changelog.d')), ['README.md']);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(r.g('rev-parse', 'HEAD').trim(), r.g('rev-parse', 'origin/train/0.5.1').trim());
    assert.equal(r.g('log', '-1', '--format=%s').trim(), 'v0.5.1.0 release: train #1751, System; Rational Trains 0.1.4');
    assert.ok(lines.some((l) => /^== v0\.5\.1\.0: 1 fragment\(s\) \(606\.md\), then removed; Rational Trains 0\.1\.3 -> 0\.1\.4 from 2 system fragment\(s\) \(613\.md, 614\.md\), then removed;/.test(l)), lines.join('\n'));
    const body = calls.find((c) => c[0] === 'gh').at(-1);
    assert.match(body, /\*\*v0\.5\.1\.0\*\*/);
    assert.match(body, /Rational Trains is released with it as \*\*0\.1\.4\*\* \(from 0\.1\.3; .*`rt-v0\.1\.4`/);
    assert.equal(calls.some((c) => c[0] === 'git' && c[1] === 'tag'), false, 'the release makes no tag: the queue does, at the merge');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("a train of system cars only: the first product's entry is one line naming the system's version", { skip: oneSide() }, () => {
  const r = trainRepo({ 'rational-trains/changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  try {
    const { out } = release(r, [613]);
    assert.equal(out.system.version, '0.1.4');
    assert.equal(r.read('VERSION'), '0.5.1.0\n');
    assert.match(r.read('CHANGELOG.md'), new RegExp(`-->\\n\\n## 0\\.5\\.1\\.0 — 2026-10-30\\n\\n${systemOnlyNote('0.1.4').replace(/[.*()`]/g, '\\$&')}\\n\\n## 0\\.5\\.0\\.2`));
    assert.equal(systemOnlyNote('0.1.4'), '- No change to the app: Rational Trains 0.1.4 (see `rational-trains/CHANGELOG.md`).');
    assert.equal(r.read('rational-trains/VERSION'), '0.1.4\n');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("a train's release takes the minor only when --system-bump asks for it", { skip: oneSide() }, () => {
  const r = trainRepo({ 'rational-trains/changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  try {
    const { out, calls } = release(r, [613], { systemBump: 'minor' });
    assert.equal(out.system.version, '0.2.0');
    assert.equal(r.read('rational-trains/VERSION'), '0.2.0\n');
    assert.match(calls.find((c) => c[0] === 'gh').at(-1), /as \*\*0\.2\.0\*\* \(from 0\.1\.3, a minor bump asked for with `--system-bump minor`;/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  const none = trainRepo({ 'changelog.d/606.md': '- **Flags** (#606).\n' });
  try {
    for (const dryRun of [true, false]) assert.throws(() => release(none, [606], { dryRun, systemBump: 'minor' }), /--system-bump minor asks for a system release, but there is no fragment/);
    assert.equal(none.g('status', '--porcelain'), '');
    assert.equal(none.read('VERSION'), '0.5.0.2\n');
  } finally {
    fs.rmSync(none.dir, { recursive: true, force: true });
  }
});

test('a kindless system fragment, or none at all, refuses before anything is written', { skip: oneSide() }, () => {
  const r = trainRepo({ 'changelog.d/606.md': '- **Flags** (#606).\n', 'rational-trains/changelog.d/613.md': '- **No kind** (#613).\n' });
  try {
    for (const dryRun of [true, false]) assert.throws(() => release(r, [606, 613], { dryRun }), /rational-trains\/changelog\.d\/613\.md opens with no kind/);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(r.read('rational-trains/VERSION'), '0.1.3\n');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  const empty = trainRepo({ 'src/x.js': 'x\n' });
  try {
    assert.throws(() => release(empty, [1], { dryRun: true }), /no fragments in changelog\.d\/ or rational-trains\/changelog\.d\//);
  } finally {
    fs.rmSync(empty.dir, { recursive: true, force: true });
  }
});

test("a hotfix writes the system's release by the same function", { skip: oneSide() }, () => {
  const files = {
    'rational-trains/VERSION': '0.1.3\n',
    'rational-trains/.claude-plugin/plugin.json': PLUGIN('0.1.3'),
    'rational-trains/CHANGELOG.md': RT_CHANGELOG,
    'rational-trains/changelog.d/700.md': '**Change:** fix\n\n- **A hotfix** (#700).\n',
  };
  const run = (dryRun, fragments, bump) => {
    const written = {};
    const removed = [];
    const out = writeSystemRelease({ dryRun, bump, readFile: (f) => files[f], writeFile: (f, t) => (written[f] = t), listDir: () => fragments, remove: (f) => removed.push(f), today: () => '2026-10-30', log: () => {} });
    return { out, written, removed };
  };
  const real = run(false, ['README.md', '700.md']);
  assert.equal(real.out.version, '0.1.4');
  assert.deepEqual(Object.keys(real.written).sort(), ['rational-trains/.claude-plugin/plugin.json', 'rational-trains/CHANGELOG.md', 'rational-trains/VERSION']);
  assert.match(real.written['rational-trains/CHANGELOG.md'], /-->\n\n## 0\.1\.4 — 2026-10-30\n\n- \*\*A hotfix\*\* \(#700\)\.\n\n## 0\.1\.3/);
  assert.deepEqual(real.removed, ['rational-trains/changelog.d/700.md']);
  const dry = run(true, ['700.md']);
  assert.deepEqual([dry.written, dry.removed], [{}, []]);
  assert.equal(run(false, ['README.md']).out, null);
  assert.equal(run(true, ['700.md'], 'major').out.version, '1.0.0');
});

const BESIDE = 'rational-trains/';

function tagRepo(from, to) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-tag-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, BESIDE), { recursive: true });
  fs.writeFileSync(path.join(dir, `${BESIDE}VERSION`), `${from}\n`);
  g('add', '-A');
  g('commit', '-qm', 'one');
  fs.writeFileSync(path.join(dir, `${BESIDE}VERSION`), `${to}\n`);
  fs.writeFileSync(path.join(dir, 'other'), 'x\n');
  g('add', '-A');
  g('commit', '-qm', 'two');
  const pushes = [];
  const git = (fail) => (args) => {
    if (args[0] === 'push') {
      pushes.push(args);
      if (fail) throw new Error('remote: denied');
      return '';
    }
    return g(...args);
  };
  return { dir, g, sh: (cmd, args) => g(...args), sha: g('rev-parse', 'HEAD').trim(), parent: g('rev-parse', 'HEAD^').trim(), git, pushes };
}

test('the tag: rt-v<version> at the merge that moves the system, pushed once, a failure one line', () => {
  const r = tagRepo('0.1.3', '0.2.0');
  try {
    assert.equal(tagName('0.2.0', BESIDE), 'rt-v0.2.0');
    assert.equal(releasedSystemVersion({ prefix: BESIDE, sh: r.sh, sha: r.sha }), '0.2.0');
    assert.equal(releasedSystemVersion({ prefix: BESIDE, sh: r.sh, sha: r.parent }), '0.1.3', 'a first version, with none before it, is a release too');
    const lines = [];
    assert.equal(tagRelease({ prefix: BESIDE, sh: r.sh, sha: r.sha,git: r.git(false), log: (l) => lines.push(l) }), 'rt-v0.2.0');
    assert.equal(r.g('rev-parse', 'rt-v0.2.0^{commit}').trim(), r.sha);
    assert.equal(r.g('cat-file', '-t', 'rt-v0.2.0').trim(), 'tag', 'an annotated tag');
    assert.deepEqual(r.pushes, [['push', 'origin', 'refs/tags/rt-v0.2.0']]);
    assert.deepEqual(lines, [`== the system's release 0.2.0 is tagged rt-v0.2.0 at ${r.sha.slice(0, 8)}`]);
    assert.equal(tagRelease({ prefix: BESIDE, sh: r.sh, sha: r.sha,git: r.git(false), log: () => {} }), 'rt-v0.2.0');
    const failed = [];
    const before = r.pushes.length;
    assert.equal(tagRelease({ prefix: BESIDE, sh: r.sh, sha: r.sha,git: r.git(true), log: (l) => failed.push(l) }), null);
    assert.equal(r.pushes.length - before, 1);
    assert.equal(failed.length, 1);
    assert.match(failed[0], /^!! the system's release 0\.2\.0 is merged at \w{8}, but its tag rt-v0\.2\.0 was not pushed \(remote: denied\); the release stands/);
    r.g('tag', '-f', 'rt-v0.2.0', r.parent);
    const held = [];
    assert.equal(tagRelease({ prefix: BESIDE, sh: r.sh, sha: r.sha,git: r.git(false), log: (l) => held.push(l) }), null);
    assert.match(held[0], /already tags/);
    assert.equal(r.g('rev-parse', 'rt-v0.2.0').trim(), r.parent);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  const tip = tagRepo('0.1.3', '0.2.0');
  try {
    const said = [];
    const gits = [];
    assert.equal(tagRelease({ prefix: BESIDE, sh: tip.sh, sha: tip.sha,git: (a) => gits.push(a), log: (l) => said.push(l), exact: false }), null);
    assert.deepEqual(gits, []);
    assert.equal(said.length, 1);
    assert.match(said[0], /^!! the release's own merge commit could not be read, so no system tag is made/);
  } finally {
    fs.rmSync(tip.dir, { recursive: true, force: true });
  }
  const same = tagRepo('0.1.3', '0.1.3');
  try {
    const calls = [];
    assert.equal(tagRelease({ prefix: BESIDE, sh: same.sh, sha: same.sha,git: (a) => calls.push(a), log: (l) => calls.push(l) }), null);
    assert.deepEqual(calls, [], 'no system release: no tag, nothing said');
  } finally {
    fs.rmSync(same.dir, { recursive: true, force: true });
  }
});

function queueRepo(target) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-queue-'));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  w('VERSION', '0.1.10.0\n');
  w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.10"\n}\n');
  w('apps/web/src/utils/changelog.generated.json', '["0.1.10"]\n');
  w('CHANGELOG.md', '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.1.10 — 2026-10-08\n\n- ten\n');
  w('apps/web/src/content/release-notes.md', '<!--\n  rules\n-->\n\n## 0.1.10\n\nTen.\n');
  w('apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nconst v = fs.readFileSync('VERSION', 'utf8').trim().split('.').slice(0, 3).join('.');\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify([v]) + '\\n');\n");
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  if (target !== 'main') g('push', '-q', 'origin', `main:${target}`);
  g('checkout', '-qb', 'feat/9-car');
  w('src/car.js', 'export const car = 1;\n');
  if (target === 'main') {
    w('VERSION', '0.1.11.0\n');
    w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
    w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
    w('CHANGELOG.md', '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.1.11 — 2026-10-08\n\n- ours\n\n## 0.1.10 — 2026-10-08\n\n- ten\n');
    w('apps/web/src/content/release-notes.md', '<!--\n  rules\n-->\n\n## 0.1.11\n\nOurs.\n\n## 0.1.10\n\nTen.\n');
  } else w('changelog.d/9.md', '- **A car** (#9).\n');
  g('add', '-A');
  g('commit', '-qm', 'car');
  const calls = [];
  let pushed = null;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh` || cmd === 'node') return '';
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'feat/9-car', headRefOid: g('rev-parse', 'HEAD').trim(), title: 'v0.1.11.0 feat: ours (#9)' });
      if (args[1] === 'view' && args.includes('title')) return 'v0.1.11.0 feat: ours (#9)\n';
      if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
      if (args[1] === 'view' && args.includes('headRefName')) return 'feat/9-car\n';
      if (args[1] === 'view' && args.includes('headRefOid')) return `${pushed}\n`;
      const tracked = trackerAnswer(args);
      if (tracked !== null) return tracked;
      return '';
    }
    if (cmd === 'git' && args[0] === 'push') {
      pushed = g('rev-parse', 'HEAD').trim();
      return '';
    }
    return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  return { dir, work, sh, calls };
}

test('the queue asks for the tag after a merge into main only', { skip: oneSide() }, async () => {
  for (const [target, dryRun, asked] of [['main', false, 1], ['main', true, 0], ['train/0.5.1', false, 0]]) {
    const r = queueRepo(target);
    const cwd = process.cwd();
    process.chdir(r.work);
    try {
      const tags = [];
      const tag = (o) => tags.push({ sha: o.sha, exact: o.exact, at: r.calls.length });
      await releaseCar({ pr: 9, target, train: 7, dryRun, releaseDate: () => '2026-10-08', sh: r.sh, log: () => {}, tag });
      assert.equal(tags.length, asked, `${target}${dryRun ? ' (dry run)' : ''}`);
      if (!asked) continue;
      const merge = r.calls.findIndex((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'merge');
      const prod = r.calls.findIndex((c) => c[0] === 'node' && c[1] === `${systemPrefix()}quality/prod-verify.mjs`);
      assert.ok(merge >= 0 && merge < tags[0].at && tags[0].at <= prod, 'after the merge, before production');
      assert.match(tags[0].sha, /^[0-9a-f]{40}$/);
      assert.equal(tags[0].exact, false, "the stand-in gh reads no merge commit: the tip is not the PR's own");
    } finally {
      process.chdir(cwd);
      fs.rmSync(r.dir, { recursive: true, force: true });
    }
  }
});
