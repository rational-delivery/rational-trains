import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CHANGE_KINDS, carNoteRefusal, changeKind, noteRefusal, sideOfLabels } from '../../train/queue-notes.mjs';
import { issueOfPr } from '../../lib/car-issue.mjs';
import { PR_HEAD_FIELDS, releaseCar, retrySafe } from '../../train/release-queue.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { oneSide } from '../../ci/test/fixtures/product.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';

const T = 'train/0.5.x';
const refusal = (side, brought, texts = {}, issue = 9) => noteRefusal({ target: T, issue, side, brought, textOf: (f) => texts[f] ?? '- a thing (#9)\n' });

test('a system fragment opens with its kind: breaking, feature or fix', () => {
  assert.deepEqual(CHANGE_KINDS, ['breaking', 'feature', 'fix']);
  for (const kind of CHANGE_KINDS) assert.equal(changeKind(`**Change:** ${kind}\n\n- a thing (#9)\n`), kind);
  assert.equal(changeKind('\n  **Change:** fix  \n- x\n'), 'fix');
  for (const bad of ['- a thing (#9)\n**Change:** fix\n', '**Change:** Fix\n', '**Change:** minor\n', 'Change: fix\n', '**Change:** fix, feature\n', '', null]) assert.equal(changeKind(bad), null, String(bad));
});

test("a car's side is its one side label", () => {
  assert.equal(sideOfLabels(['P2', 'rational-trains']), 'system');
  assert.equal(sideOfLabels([OLD_PRODUCT_LABEL]), 'product');
  for (const none of [[], ['P1'], [OLD_PRODUCT_LABEL, 'rational-trains'], null]) assert.equal(sideOfLabels(none), null);
});

test('the note rule: each side in its folder, three refusals naming the fix', { skip: oneSide() }, () => {
  const ok = { 'rational-trains/changelog.d/9.md': '**Change:** feature\n\n- a thing (#9)\n' };
  assert.equal(refusal('system', ['rational-trains/changelog.d/9.md'], ok), null);
  assert.equal(refusal('product', ['changelog.d/9.md']), null);
  const kinds = /`\*\*Change:\*\* <kind>`, the kind `breaking`, `feature` or `fix`/;
  const none = refusal('system', ['changelog.d/700.md']);
  assert.match(none, /^a system car \(label rational-trains\) into train\/0\.5\.x brings its note as rational-trains\/changelog\.d\/9\.md, and this one does not: add it/);
  assert.match(none, kinds);
  const wrongFolder = refusal('system', ['changelog.d/9.md']);
  assert.match(wrongFolder, /brings changelog\.d\/9\.md, the other side's folder: move it to rational-trains\/changelog\.d\/9\.md/);
  assert.match(wrongFolder, kinds);
  assert.match(refusal('system', ['rational-trains/changelog.d/9.md', 'changelog.d/9.md'], ok), /the other side's folder/);
  const kindless = refusal('system', ['rational-trains/changelog.d/9.md']);
  assert.match(kindless, /^rational-trains\/changelog\.d\/9\.md opens with no kind: /);
  assert.match(kindless, kinds);
  assert.match(kindless, /its first line reads "- a thing \(#9\)"/);
  assert.match(refusal('product', ['rational-trains/changelog.d/9.md'], ok), new RegExp(String.raw`^a product car \(label ${OLD_PRODUCT_LABEL}\) .* brings rational-trains\/changelog\.d\/9\.md, the other side's folder: move it to changelog\.d\/9\.md, with no \x60\*\*Change:\*\*\x60 line`));
  assert.equal(refusal('product', ['changelog.d/7.md']), 'a car into train/0.5.x brings its note as changelog.d/9.md, and this one does not (#605)');
});

test('no side label read: the folder decides, and a note is still required', { skip: oneSide() }, () => {
  assert.equal(refusal(null, ['changelog.d/9.md']), null);
  assert.equal(refusal(null, ['rational-trains/changelog.d/9.md'], { 'rational-trains/changelog.d/9.md': '**Change:** fix\n- x\n' }), null);
  assert.match(refusal(null, ['rational-trains/changelog.d/9.md']), /opens with no kind/);
  assert.match(refusal(null, []), /^a car into train\/0\.5\.x brings its note as changelog\.d\/9\.md, and this one does not \(#605\); no side label was read: a system car's \(rational-trains\) is rational-trains\/changelog\.d\/9\.md/);
});

test("the check over a car's diff reads its labels and its fragments at its head", { skip: oneSide() }, () => {
  const calls = [];
  const sh = (labels) => (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh') {
      if (labels === null) throw new Error('gh: unreachable');
      return trackerAnswer(args, { issues: { 9: { labels: labels.map((name) => ({ name })) } } });
    }
    return '**Change:** breaking\n- x\n';
  };
  const status = [['D', 'rational-trains/changelog.d/9.md'], ['R100', 'rational-trains/changelog.d/old.md', 'rational-trains/changelog.d/9.md']];
  assert.equal(carNoteRefusal({ sh: sh(['rational-trains']), target: T, issue: 9, status, head: 'abc' }), null);
  assert.deepEqual(calls.find((c) => c[0] === 'gh'), ['gh', 'issue', 'view', '9', '--json', 'labels', '--jq', '.labels[].name']);
  assert.deepEqual(calls.find((c) => c[0] === 'git'), ['git', 'show', 'abc:rational-trains/changelog.d/9.md']);
  assert.match(carNoteRefusal({ sh: sh(['rational-trains']), target: T, issue: 9, status: [['D', 'rational-trains/changelog.d/9.md']], head: 'abc' }), /and this one does not: add it/);
  assert.match(carNoteRefusal({ sh: sh([OLD_PRODUCT_LABEL]), target: T, issue: 9, status, head: 'abc' }), /the other side's folder/);
  assert.equal(carNoteRefusal({ sh: sh(null), target: T, issue: 9, status, head: 'abc' }), null);
});

// protects: where the system is the root, a car's note is never sent to the folder it is already in
test('at the root, every car is the system\'s: its note with its kind, the product\'s label refused for the label', () => {
  const at = (side, brought, texts = {}) => noteRefusal({ target: T, issue: 9, side, brought, textOf: (f) => texts[f] ?? '- a thing (#9)\n', prefix: '' });
  const ok = { 'changelog.d/9.md': '**Change:** fix\n\n- a thing (#9)\n' };
  assert.equal(at('system', ['changelog.d/9.md'], ok), null);
  assert.equal(at(null, ['changelog.d/9.md'], ok), null);
  assert.match(at('system', ['changelog.d/9.md']), /^changelog\.d\/9\.md opens with no kind: its first line `\*\*Change:\*\* <kind>`/);
  assert.match(at(null, ['changelog.d/9.md']), /opens with no kind/);
  assert.match(at('system', []), /^a system car \(label rational-trains\) into train\/0\.5\.x brings its note as changelog\.d\/9\.md, and this one does not: add it/);
  assert.match(at(null, []), /^a system car into train\/0\.5\.x brings its note as changelog\.d\/9\.md, and this one does not: add it/);
  for (const brought of [['changelog.d/9.md'], []]) {
    const relabel = at('product', brought, ok);
    assert.match(relabel, new RegExp(String.raw`^a car labelled ${OLD_PRODUCT_LABEL} into train\/0\.5\.x: this repository is the system, .*: label it rational-trains$`));
    assert.doesNotMatch(relabel, /move it/);
  }
  const sh = (cmd, args) => (cmd === 'gh' ? trackerAnswer(args, { issues: { 9: { labels: [{ name: OLD_PRODUCT_LABEL }] } } }) : '**Change:** fix\n- x\n');
  assert.match(carNoteRefusal({ sh, target: T, issue: 9, status: [['A', 'changelog.d/9.md']], head: 'abc', copy: false, prefix: '' }), /label it rational-trains$/);
});

// protects: a product beside the system keeps today's verdicts, whatever repository the test runs in
test('beside a product, the note rule is as before', () => {
  const nested = (side, brought, texts = {}) => noteRefusal({ target: T, issue: 9, side, brought, textOf: (f) => texts[f] ?? '- a thing (#9)\n', prefix: 'rational-trains/' });
  assert.equal(nested('product', ['changelog.d/9.md']), null);
  assert.equal(nested('system', ['rational-trains/changelog.d/9.md'], { 'rational-trains/changelog.d/9.md': '**Change:** fix\n' }), null);
  assert.match(nested('system', ['changelog.d/9.md']), /brings changelog\.d\/9\.md, the other side's folder: move it to rational-trains\/changelog\.d\/9\.md/);
  assert.match(nested('product', ['rational-trains/changelog.d/9.md']), new RegExp(String.raw`^a product car \(label ${OLD_PRODUCT_LABEL}\) .* move it to changelog\.d\/9\.md, with no \x60\*\*Change:\*\*\x60 line`));
  assert.match(nested(null, []), /; no side label was read: a system car's \(rational-trains\) is rational-trains\/changelog\.d\/9\.md/);
});

test('the release queue holds a system car at start until its note is in its folder with its kind', { skip: oneSide() }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-1747-'));
  const work = path.join(dir, 'work');
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  const before = process.cwd();
  try {
    execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
    fs.mkdirSync(work);
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');
    w('VERSION', '0.5.1.0\n');
    w('src/a.js', 'export const a = 1;\n');
    g('add', '-A');
    g('commit', '-qm', 'base');
    g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
    g('checkout', '-qb', T);
    g('push', '-q', 'origin', T);
    g('checkout', '-qb', 'feat/9-thing');
    w('src/car.js', 'export const car = 1;\n');
    w('changelog.d/9.md', '- a thing (#9)\n');
    g('add', '-A');
    g('commit', '-qm', 'car');
    let pushed = null;
    const calls = [];
    const sh = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gh') {
        if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'feat/9-thing', headRefOid: g('rev-parse', 'HEAD').trim(), title: '' });
        if (args[1] === 'view' && args.includes('headRefName')) return 'feat/9-thing\n';
        if (args[1] === 'view' && args.includes('headRefOid')) return `${pushed}\n`;
        if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
        const tracked = trackerAnswer(args, { issues: { 9: { labels: [{ name: 'P2' }, { name: 'rational-trains' }] } } });
        if (tracked !== null) return tracked;
        return '';
      }
      if (cmd === `${systemPrefix()}ci/cloud-test.sh` || cmd === 'node') return '';
      if (cmd === 'git' && args[0] === 'push') {
        pushed = g('rev-parse', 'HEAD').trim();
        return '';
      }
      return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    };
    process.chdir(work);
    const release = () => releaseCar({ pr: 11, target: T, train: 7, sh, log: () => {} });
    const held = await release().catch((e) => e);
    assert.equal(held.step, 'start');
    assert.match(held.message, /^a system car .* brings changelog\.d\/9\.md, the other side's folder: move it to rational-trains\/changelog\.d\/9\.md/);
    fs.mkdirSync(path.join(work, 'rational-trains/changelog.d'), { recursive: true });
    g('mv', 'changelog.d/9.md', 'rational-trains/changelog.d/9.md');
    g('commit', '-qm', 'moved');
    await assert.rejects(release(), /^Error: rational-trains\/changelog\.d\/9\.md opens with no kind/);
    assert.equal(calls.some((c) => c[0] === 'git' && c[1] === 'merge'), false, 'nothing merged while held');
    w('rational-trains/changelog.d/9.md', '**Change:** feature\n\n- a thing (#9)\n');
    g('commit', '-qam', 'its kind');
    const out = await release();
    assert.equal(out.version, null);
    assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === 'merge'));
  } finally {
    process.chdir(before);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the note check never runs, nor prints a placeholder, without the car's own number (#752)
test('#752 an unresolved car is refused for that, never for a missing <issue> note', () => {
  for (const prefix of ['', 'rational-trains/']) {
    for (const copy of [false, true]) {
      const said = noteRefusal({ target: T, issue: null, side: 'system', brought: ['changelog.d/4.md'], textOf: () => '**Change:** fix\n', copy, prefix });
      assert.match(said, /^a car into train\/0\.5\.x whose issue could not be resolved: its note is never checked without it/);
      assert.doesNotMatch(said, /<issue>/);
    }
  }
  assert.equal(issueOfPr({ branch: 'fix/752-queue', title: '#9 x' }), 752);
  assert.equal(issueOfPr({ branch: 'queue', title: '#752 the queue (#760)' }), 760);
  assert.equal(issueOfPr({ branch: 'queue', title: '#752 the queue reads its car' }), 752);
  assert.equal(issueOfPr({ branch: 'queue', title: 'see #752', local: 'fix/760-x' }), 760);
  assert.equal(issueOfPr({ branch: '', title: 'no car' }), null);
  assert.ok(retrySafe('gh', ['pr', 'view', '11', '--json', PR_HEAD_FIELDS]), 'liveSh tries the read again');
});

// protects: a wrong HEAD never merges, and a run that failed before its push leaves the PR's head checked out for the retry (#752)
test("#752 the queue reads the car from the PR, holds a checkout off the PR's head, and a failed run puts the head back", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-752-'));
  const work = path.join(dir, 'work');
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  const before = process.cwd();
  try {
    execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
    fs.mkdirSync(work);
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');
    w('VERSION', '0.7.5\n');
    w('src/a.js', 'export const a = 1;\n');
    g('add', '-A');
    g('commit', '-qm', 'base');
    g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
    g('checkout', '-qb', T);
    g('push', '-q', 'origin', T);
    g('checkout', '-qb', 'work-copy');
    w('src/car.js', 'export const car = 1;\n');
    w(`${systemPrefix()}changelog.d/9.md`, '**Change:** fix\n\n- a thing (#9)\n');
    g('add', '-A');
    g('commit', '-qm', 'car');
    const car = g('rev-parse', 'HEAD');
    g('checkout', '-q', T);
    w('src/train.js', 'export const train = 1;\n');
    g('add', '-A');
    g('commit', '-qm', 'another car');
    g('push', '-q', 'origin', T);
    const other = g('rev-parse', 'HEAD');
    const pr = { headRefName: 'queue-resolves-car', headRefOid: car, title: '#9 the queue reads its car from the PR' };
    let tests = () => '';
    let readPr = () => JSON.stringify(pr);
    let push = () => {
      pr.headRefOid = g('rev-parse', 'HEAD');
      return '';
    };
    const calls = [];
    const sh = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gh') {
        if (args.includes(PR_HEAD_FIELDS)) return readPr();
        if (args[1] === 'view' && args.includes('headRefName')) return `${pr.headRefName}\n`;
        if (args[1] === 'view' && args.includes('headRefOid')) return `${pr.headRefOid}\n`;
        if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
        const tracked = trackerAnswer(args, { issues: { 9: { labels: [{ name: 'rational-trains' }] } } });
        if (tracked !== null) return tracked;
        return '';
      }
      if (cmd === `${systemPrefix()}ci/cloud-test.sh`) return tests();
      if (cmd === 'node') return '';
      if (cmd === 'git' && args[0] === 'push') return push();
      if (cmd === 'git' && args[0] === 'ls-remote') return `${pr.headRefOid}\trefs/heads/queue-resolves-car\n`;
      return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    };
    process.chdir(work);
    const said = [];
    const release = () => releaseCar({ pr: 11, target: T, train: 7, sh, log: (l) => said.push(l) });
    const merged = () => calls.some((c) => c[0] === 'gh' && c[2] === 'merge');

    const off = await release().catch((e) => e);
    assert.equal(off.step, 'start');
    assert.equal(off.message, `this checkout is at ${other.slice(0, 12)} (${T}), and PR #11's head is ${car.slice(0, 12)} (queue-resolves-car): run the queue from the car's worktree at the PR's head; nothing was released`);

    g('checkout', '-q', 'work-copy');
    readPr = () => {
      throw new Error('HTTP 502: Bad Gateway\nmore');
    };
    assert.match((await release().catch((e) => e)).message, /^PR #11 could not be read \(`gh pr view 11 --json headRefName,headRefOid,title`: HTTP 502: Bad Gateway\), so neither its head nor its car is known/);
    readPr = () => JSON.stringify({ ...pr, title: 'the queue reads its car' });
    const unresolved = await release().catch((e) => e);
    assert.match(unresolved.message, /^the car's issue could not be resolved \(branch queue-resolves-car, checkout work-copy, title "the queue reads its car"\)/);
    assert.doesNotMatch(unresolved.message, /<issue>/);
    readPr = () => JSON.stringify(pr);
    assert.equal(merged(), false, 'nothing merged while held');

    tests = () => {
      throw new Error('ci/cloud-test.sh exited 1');
    };
    const red = await release().catch((e) => e);
    assert.match(red.message, /tests on the tree being merged: ci\/cloud-test\.sh exited 1/);
    assert.equal(g('rev-parse', 'HEAD'), car, "the queue's merge is undone");
    assert.ok(said.includes(`== the branch is back at ${car.slice(0, 12)}, the PR's head: the queue's own commits are undone, so the identical run can start again`));

    tests = () => {
      w('src/train.js', 'export const train = 2;\n');
      throw new Error('ci/cloud-test.sh exited 1');
    };
    await assert.rejects(release(), /exited 1/);
    assert.notEqual(g('rev-parse', 'HEAD'), car, 'a change in its way keeps the merge');
    assert.equal(fs.readFileSync(path.join(work, 'src/train.js'), 'utf8'), 'export const train = 2;\n', "the change made meanwhile is kept");
    assert.match(said.at(-1), new RegExp(`^!! the branch could not be put back at ${car.slice(0, 12)}, the PR's head \\(.*\\): it keeps the queue's commits; \`git reset --keep ${car.slice(0, 12)}\` by hand`));
    g('checkout', '-q', '--', 'src/train.js');
    g('reset', '-q', '--keep', car);

    tests = () => '';
    const pushing = push;
    push = () => {
      throw new Error('! [rejected] HEAD -> queue-resolves-car (fetch first)');
    };
    await assert.rejects(release(), /push and merge: ! \[rejected\]/);
    assert.equal(g('rev-parse', 'HEAD'), car, 'a push that did not land is undone');
    push = () => {
      pushing();
      throw new Error('git push did not finish within 300 s and was stopped');
    };
    await assert.rejects(release(), /did not finish/);
    assert.notEqual(pr.headRefOid, car);
    assert.equal(g('rev-parse', 'HEAD'), pr.headRefOid, 'a push that landed is left as it is: the PR is at it');
    push = pushing;
    const out = await release();
    assert.equal(out.version, null);
    assert.ok(merged());
    assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === 'merge' && c.includes(pr.headRefOid)));
  } finally {
    process.chdir(before);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
