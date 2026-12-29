// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { LAY_POINTER } from '../../lib/instructions.mjs';
import { laidCheck } from '../../lib/laid.mjs';
import { moveLaid } from '../../lib/lay-worktree.mjs';
import { IGNORE_LINE, PIN_FILE, readPin } from '../../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { trialMove } from '../../train/update-move.mjs';
import { check } from '../copy-integrity.mjs';
import { AGENTS, IGNORED, merge, mover, onMain, PIN, publish, SOFT, tick, typed } from './fixtures/pin-move.mjs';
import { forge, git, go, R3 } from './fixtures/pinned-updates.mjs';

/** @typedef {import('./fixtures/pin-move.mjs').Mover} Mover */

const R4 = '0.8.14';
const LINUX = { skip: process.platform !== 'linux' && 'the schedule is a crontab stand-in, and macOS installs a LaunchAgent' };

/** Main and both checkouts hold `release` by a pin or by a copy, whole, and the schedule runs it so. @param {Mover} p @param {string} release @param {'pin' | 'copy'} kind */
function holds(p, release, kind) {
  const pinned = kind === 'pin';
  const tree = git(p.origin, 'ls-tree', '-r', '--name-only', 'main').split('\n');
  assert.deepEqual([tree.includes(PIN_FILE), tree.includes(COPY_FILE), tree.some((f) => f.startsWith(`${SYSTEM_FOLDER}/`))], [pinned, !pinned, !pinned]);
  for (const at of [p.wt, p.repo]) {
    const pin = readPin(at);
    assert.deepEqual([git(at, 'rev-parse', 'HEAD'), git(at, 'status', '--porcelain'), check(at).state], [git(p.origin, 'rev-parse', 'main'), '', 'ok'], at);
    assert.deepEqual([pin?.release, pin && laidCheck(at, pin).state], pinned ? [release, 'ok'] : [undefined, null], at);
    assert.equal(fs.readFileSync(path.join(at, SYSTEM_FOLDER, 'VERSION'), 'utf8'), `${release}\n`);
  }
  const runs = pinned ? `${p.launcher} tick --checkout ${p.wt}` : `${p.wt}/${SYSTEM_FOLDER}/train/dispatch.sh --tick`;
  assert.ok(fs.readFileSync(p.schedule, 'utf8').includes(` ${runs} >> `), runs);
}

// protects: a product left between its copy and its pin, or one whose dispatcher no longer ticks (end to end)
test('[2829-7129bc] rt upgrade --pin ends with a pin on main, no file of the system and no record there, the release laid in both checkouts, and a tick that runs', LINUX, () => {
  const p = mover({ conf: SOFT });
  const opened = typed(p, `${PIN} --yes`);
  assert.match(opened.stdout, /^first: waiting for your merge of PR #1 .*, then rt upgrade --pin --deployment first$/m, opened.stderr);
  const open = typed(p, PIN);
  assert.deepEqual([open.status, /^first: waiting for your merge of PR #1 /m.test(open.stdout), open.stdout.includes('ready')], [0, true, false], open.stdout + open.stderr);
  merge(p, 1);
  const ended = typed(p, PIN);
  assert.deepEqual([ended.status, new RegExp(`^first: on a pin of ${R3}$`, 'm').test(ended.stdout)], [0, true], ended.stdout + ended.stderr);

  holds(p, R3, 'pin');
  assert.deepEqual(onMain(p, '.gitignore').stdout, Buffer.concat([IGNORED, Buffer.from(`\n${IGNORE_LINE}\n`)]));
  assert.deepEqual([String(onMain(p, 'AGENTS.md').stdout), String(onMain(p, 'CLAUDE.md').stdout)], [`${AGENTS}\n${LAY_POINTER}\n`, '@AGENTS.md\n']);
  assert.match(String(onMain(p, 'CHANGELOG.md').stdout), new RegExp(`^- \\*\\*Rational Trains ${R3}: the system's files leave the repository\\*\\* \\(.*\\): \`${PIN_FILE}\` names the release`, 'm'));
  assert.deepEqual([fs.existsSync(p.trial), git(p.repo, 'branch', '--list', 'rational-trains/*'), git(p.origin, 'branch', '--list', 'rational-trains/*')], [false, '', '']);
  const { status, said } = tick(p);
  assert.ok(status === 0 && /\| idle: no ready train \|/.test(said), said);
});

// protects: a moved product that the next release, or a move the other way, cannot take (integration)
test('[2829-762e61] the moved product takes the next release by rt upgrade, goes back by --unpin, and moves again by --pin', async () => {
  const p = mover();
  publish(R4);
  for (const [o, release, kind] of /** @type {const} */ ([[{ move: 'pin' }, R3, 'pin'], [{ to: `v${R4}` }, R4, 'pin'], [{ move: 'copy' }, R4, 'copy'], [{ move: 'pin' }, R4, 'pin']])) {
    const g = forge(p);
    const gh = (/** @type {string[]} */ args) => (args.some((a) => a.endsWith('/git/matching-refs/tags/v')) ? `${g.gh(args)}\nrefs/tags/v${R4}` : g.gh(args));
    const r = await go(p, { ...g, gh }, { yes: undefined, unattended: true, json: true, queue: () => (g.merge(), { status: 0 }), ...o });
    assert.equal(r.code, 0, r.text);
    moveLaid(p.repo, 'origin/main', (args) => spawnSync('git', ['-C', p.repo, ...args], { encoding: 'utf8' }), { by: ['merge', '-q', '--ff-only'], home: p.home });
    holds(p, release, kind);
  }
});

/** The move's own lay in a trial of `p` whose commit has `change`, and what git then has staged or changed beside the system. @param {Mover} p @param {(at: string) => void} change */
function laid(p, change) {
  const root = fs.mkdtempSync(path.join(p.base, 'lay-'));
  git(p.base, 'clone', '-q', p.origin, root);
  change(root);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'as the product has it');
  const move = trialMove(/** @type {any} */ ({ move: 'pin', stand: { to: R3 } }));
  const run = () => move?.lay({ root, tag: `v${R3}`, run: runCommand, env: { HOME: p.home }, log: () => {} });
  return { root, run, state: () => git(root, 'status', '--porcelain', '--', '.', `:!${SYSTEM_FOLDER}`).split('\n').map((l) => l.trim()).sort() };
}
const PINNED = [`?? ${PIN_FILE}`, `D ${COPY_FILE}`];

// protects: a product's own rules file rewritten, or written through a link that leaves its repository (integration)
test("the ignore line and the line on rt lay go where the product's own files take them, and a .gitignore git does not read is refused with nothing written", () => {
  const p = mover();
  const none = laid(p, (at) => fs.rmSync(path.join(at, '.gitignore')));
  assert.deepEqual(none.run()?.files, [COPY_FILE, '.gitignore', 'AGENTS.md', 'CLAUDE.md']);
  assert.equal(fs.readFileSync(path.join(none.root, '.gitignore'), 'utf8'), `${IGNORE_LINE}\n`);

  const there = laid(p, (at) => {
    fs.writeFileSync(path.join(at, '.gitignore'), `a\r\n${IGNORE_LINE}\r\nCLAUDE.md\r\n`);
    fs.mkdirSync(path.join(at, 'docs'));
    fs.renameSync(path.join(at, 'AGENTS.md'), path.join(at, 'docs/rules.md'));
    fs.symlinkSync('docs/rules.md', path.join(at, 'AGENTS.md'));
    git(at, 'add', '-f', SYSTEM_FOLDER);
  });
  assert.deepEqual(there.run()?.files, [COPY_FILE, 'docs/rules.md']);
  assert.deepEqual(there.state(), [...PINNED, 'M docs/rules.md'].sort());

  const link = laid(p, (at) => {
    fs.renameSync(path.join(at, '.gitignore'), path.join(at, 'ignored'));
    fs.symlinkSync('ignored', path.join(at, '.gitignore'));
  });
  assert.throws(link.run, /\.gitignore on origin\/main is a link, which git does not read/);
  assert.equal(git(link.root, 'diff', 'HEAD', '--stat'), '');
});

// protects: a copy that another machine moved to a later release meanwhile pinned back at the old one (integration)
test('a main that holds another release than the one the move was asked for is refused with nothing written', () => {
  const moved = laid(mover(), (at) => fs.writeFileSync(path.join(at, SYSTEM_FOLDER, 'VERSION'), `${R4}\n`));
  assert.throws(moved.run, new RegExp(`^Error: origin/main holds a committed copy of ${R4} now, not the committed copy of ${R3}: nothing is moved; run this again$`));
  assert.equal(git(moved.root, 'diff', 'HEAD', '--stat'), '');
});
