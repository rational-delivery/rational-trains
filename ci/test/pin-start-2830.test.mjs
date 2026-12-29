import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { LAY_POINTER } from '../../lib/instructions.mjs';
import { laidCheck, sha256 } from '../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, readPin } from '../../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { INSTALL_LAUNCHER } from '../../train/watch/schedule-line.mjs';
import { N1, SOURCE } from './fixtures/seamless/world.mjs';
import { filesIn, setupMachine } from './fixtures/setup-machine.mjs';

const { w, home, release, git, rtSetupOn, clone, product, merge, stateOf } = setupMachine({ install: [N1] });
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));

const BRANCH = `${SYSTEM_FOLDER}/install-v${N1}`;
const PIN = { release: N1, manifest: sha256(fs.readFileSync(path.join(release, '../manifest.json'))), source: SOURCE };
/** What the first commit adds beside the system and the skills. */
const OWN = [
  ...['.claude/settings.json', '.gitignore', '.prettierignore', 'AGENTS.md', 'CHANGELOG.md', 'CLAUDE.md', 'VERSION', 'docs/principles.md', 'docs/product.md', 'rational-trains.product.conf'],
  ...['ambulance-train', 'autopilot-train', 'train-close-out'].map((name) => `.github/ISSUE_TEMPLATE/${name}.md`),
];
/** Two bytes that are no UTF-8, and no newline at the end. */
const IGNORED = Buffer.from('caf\xe9\ndist', 'latin1');

/** @param {string} cwd @param {string[]} args */
const rtSetup = (cwd, ...args) => rtSetupOn({}, cwd, ...args);
/** @param {string} root */
const committed = (root) => git(root, 'diff', '--name-only', 'main', 'HEAD').split('\n').sort();
/** @param {string} dir */
const skills = (dir) => filesIn(dir).map((line) => `.claude/skills/${line}`);
/** The body as the shell hands it to gh. @param {string} out */
function pullRequestBody(out) {
  const line = out.split('\n').find((l) => l.startsWith('  gh pr create ')) ?? '';
  return spawnSync('sh', ['-c', `gh() { for last; do :; done; printf %s "$last"; }\n${line}`], { encoding: 'utf8' }).stdout;
}

const shop = product('shop', { '.gitignore': IGNORED });
const machine = filesIn(home);
const first = rtSetup(shop, '--source', SOURCE);

// protects: a pinned start whose commit takes the laid files, or lacks what a clone needs to lay them (process)
test('[2830-7fb3da] rt setup in a blank product commits the pin, the ignore line, the skills and the AGENTS.md line, and no file of the system', () => {
  assert.equal(first.code, 0, first.text);
  assert.equal(git(shop, 'symbolic-ref', '--short', 'HEAD'), BRANCH);
  assert.equal(git(shop, 'rev-list', '--count', 'main..HEAD'), '1');
  const [own, synced] = [committed(shop).filter((rel) => !rel.startsWith('.claude/skills/')), committed(shop).filter((rel) => rel.startsWith('.claude/skills/'))];
  assert.deepEqual(own, [...OWN, PIN_FILE].sort());
  assert.deepEqual(synced.map((rel) => `${rel} ${sha256(fs.readFileSync(path.join(shop, rel)))}`), skills(path.join(release, 'skills')));
  assert.deepEqual(readPin(shop, { ref: 'HEAD' }), PIN);
  assert.equal(laidCheck(shop, PIN).state, 'ok');
  assert.equal(fs.readFileSync(path.join(shop, '.gitignore'), 'latin1'), `${IGNORED.toString('latin1')}\n${IGNORE_LINE}\nrational-trains.env\n.claude/worktrees/\n`);
  assert.ok(fs.readFileSync(path.join(shop, 'AGENTS.md'), 'utf8').includes(LAY_POINTER));
  assert.equal(git(shop, 'status', '--porcelain'), '');
  assert.deepEqual(filesIn(home), machine, 'the installed releases and the launcher are as they were');
});

// protects: a teammate whose clone has no rational-trains/ and no word of how to get it (process)
test("[2830-81e4da] the dry run and the pull request's body name the pin, the ignore line and what each teammate's machine needs", () => {
  const looked = product('looked-at');
  const was = [stateOf(looked), filesIn(home)];
  const dry = rtSetup(looked, '--source', SOURCE, '--dry-run');
  assert.equal(dry.code, 0, dry.text);
  assert.match(dry.out.split('\n')[0], /^rt setup: this product starts on a pin: .* With --copy /);
  assert.deepEqual([stateOf(looked), filesIn(home)], was);
  const others = `teammate's machine needs the install line once (${INSTALL_LAUNCHER}), and then, after a clone, rt lay in it, or a Claude Code session's start there.`;
  for (const text of [dry.out, pullRequestBody(first.out), first.out.split('\nNext:\n')[0]]) for (const part of [PIN_FILE, `line ${IGNORE_LINE}`, others]) assert.ok(text.includes(part), `${part}\n\n${text}`);
});

// protects: [2830-a953c7] a person on main before the pull told to stash the files the install laid, or a clone whose setup starts no wizard (process)
test('[2830-52bc7b] on main before the pull rt setup names the pull and writes nothing; after it, and in a second clone, it lays the release and starts its wizard', () => {
  git(shop, 'checkout', '-q', 'main');
  const was = stateOf(shop);
  for (const more of [[], ['--dry-run'], ['--copy']]) {
    const early = rtSetup(shop, '--source', SOURCE, ...more);
    assert.equal(early.code, 2, early.text);
    assert.match(early.out, /^rt setup: refused, nothing written: rational-trains\/ is a release that an install laid here, .* Never commit the folder: once its pull request has merged, git -C (\S+) checkout main, then git -C \1 pull --ff-only origin main, then rt setup\./);
    assert.deepEqual(stateOf(shop), was);
  }

  merge('shop', shop, BRANCH);
  git(shop, 'pull', '-q', '--ff-only', 'origin', 'main');
  const second = clone('shop', path.join(w.dir, 'second'));
  assert.ok(!fs.existsSync(path.join(second, SYSTEM_FOLDER)));
  for (const root of [shop, second]) {
    const plan = rtSetup(root, '--plan', '--json', '--quick', '--only', 'product');
    assert.equal(plan.code, 0, plan.text);
    assert.deepEqual(JSON.parse(plan.out.slice(plan.out.indexOf('{'))).steps.map((/** @type {{ id: string }} */ s) => s.id), ['product']);
    assert.equal(laidCheck(root, PIN).state, 'ok');
    assert.equal(git(root, 'status', '--porcelain'), '');
  }
});

// protects: a product that asked for its own copy and got a pin, or a commit that differs from the one it always got (process)
test('[2830-d25fa0] with --copy the first commit holds the same files as before', () => {
  const root = product('blog', { '.gitignore': IGNORED });
  const laid = rtSetup(root, '--source', SOURCE, '--copy');
  assert.equal(laid.code, 0, laid.text);
  assert.match(laid.out.split('\n')[0], /^rt setup: this product starts on a committed copy, as --copy asks: .* Without --copy it starts on a pin$/);
  const system = filesIn(path.join(release, '..', SYSTEM_FOLDER)).map((line) => `${SYSTEM_FOLDER}/${line.split(' ')[0]}`);
  assert.deepEqual(committed(root), [...OWN, COPY_FILE, `${SYSTEM_FOLDER}/LICENSE`, ...system, ...skills(path.join(release, 'skills')).map((line) => line.split(' ')[0])].sort());
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'latin1'), `${IGNORED.toString('latin1')}\nrational-trains.env\n.claude/worktrees/\n`);
  assert.ok(!fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').includes(LAY_POINTER));
  assert.equal(git(root, 'log', '-1', '--format=%s'), `Rational Trains v${N1}: the first copy (bootstrap)`);
  assert.equal(pullRequestBody(laid.out), 'The first copy of Rational Trains. Read: rational-trains.copy, rational-trains.product.conf, .claude/skills/, VERSION, CHANGELOG.md, AGENTS.md, CLAUDE.md, .gitignore.');
});
