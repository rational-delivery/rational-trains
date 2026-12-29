import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { PIN_FILE } from '../../lib/pin.mjs';
import { laySnippet } from '../../lib/pin-line.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { PINNED_START_SINCE } from '../../train/setup/bootstrap-pin.mjs';
import { INSTALL_LAUNCHER } from '../../train/watch/schedule-line.mjs';
import { N, N1, SOURCE } from './fixtures/seamless/world.mjs';
import { filesIn, setupMachine } from './fixtures/setup-machine.mjs';

const OLDER = '0.8.12';
const { w, home, release, launcher, git, rtSetupOn, product, stateOf } = setupMachine({ versions: [OLDER, N, N1], install: [OLDER, N1] });
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));

/** @param {string} cwd @param {string[]} args */
const rtSetup = (cwd, ...args) => rtSetupOn({}, cwd, '--source', SOURCE, ...args);
/** @param {string} root */
const everything = (root) => [stateOf(root), filesIn(home), fs.statSync(path.join(root, '.git/info')).mode];

// protects: a product given a committed copy where its owner looks for a pin, with no word of why (process)
test('[2830-24d55f] an older release, --from and another source with no installed release each give a committed copy and say why, in the dry run too', () => {
  const cases = Object.entries({
    older: { args: ['--to', `v${OLDER}`], why: `release ${OLDER} is older than ${PINNED_START_SINCE}, the first that sets up a product on a pin`, other: `--to v${PINNED_START_SINCE} or later starts on one` },
    from: { args: ['--from', path.join(w.dir, 'system')], why: '--from fetches a release of its own, and a pin is laid from an installed one', other: 'without --from it starts on one' },
    uninstalled: { args: ['--to', `v${N}`], why: `release ${N} of ${SOURCE} is not installed on this machine, and the installer reads rational-delivery/rational-trains alone`, other: 'once it is installed, the same command starts on one' },
  });
  for (const [name, { args, why, other }] of cases) {
    const root = product(name);
    const was = everything(root);
    const first = `rt setup: this product starts on a committed copy, not on a pin, since ${why}: ${other}`;
    const dry = rtSetup(root, ...args, '--dry-run');
    assert.deepEqual([dry.code, dry.out.split('\n')[0]], [0, first], dry.text);
    assert.deepEqual(everything(root), was);

    const laid = rtSetup(root, ...args);
    assert.deepEqual([laid.code, laid.out.split('\n')[0]], [0, first], laid.text);
    assert.match(laid.out, new RegExp(`\\n  gh pr create .* It is a committed copy, not a pin, since ${why.replaceAll('.', '\\.')}\\."\\n`));
    const files = git(root, 'ls-files').split('\n');
    assert.deepEqual([COPY_FILE, `${SYSTEM_FOLDER}/VERSION`, PIN_FILE].map((rel) => files.includes(rel)), [true, true, false]);
  }
});

// protects: a pin that names a fork over the files of another source's release of the same number (process)
test("a source whose own release of that number is another one, or whose tag cannot be read, gets no pin to the installed release", () => {
  const root = product('forked');
  const fork = path.join(w.dir, 'fork');
  git(w.dir, 'clone', '-q', path.join(w.dir, 'system'), fork);
  git(fork, 'commit', '-q', '--allow-empty', '-m', 'the fork');
  git(fork, 'tag', '-f', `v${N1}`);
  git(w.dir, 'clone', '-q', '--bare', fork, path.join(w.hub, 'example-owner/fork.git'));
  for (const source of ['example-owner/fork', 'example-owner/nowhere']) {
    const r = rtSetupOn({}, root, '--source', source, '--dry-run');
    assert.equal(r.code, 0, r.text);
    assert.ok(r.out.startsWith(`rt setup: this product starts on a committed copy, not on a pin, since the release ${N1} installed on this machine is not shown to be ${source}'s, `), r.text);
  }
});

/** @param {string} root @param {string} rel @param {string} to */
function link(root, rel, to) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.symlinkSync(to, path.join(root, rel));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'a link');
}

const WORKFLOW = 'on: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: node rational-trains/ci/copy-integrity.mjs --check\n';

// protects: a pin that this machine's schedule, the next clone or CI cannot lay, found out after the merge (process)
test('[2830-8c70ff] no launcher, one from before the pin, a CI call with no lay step and a linked .gitignore are refused with the repair and --copy, nothing written', () => {
  const now = fs.readFileSync(launcher, 'utf8');
  const [plain, calling, linked] = [product('plain'), product('calling', { '.github/workflows/check.yml': WORKFLOW }), product('linked')];
  link(linked, '.gitignore', 'src/app.js');
  /** @type {[string, string | null, string[]][]} */
  const cases = [
    [plain, null, [`this machine has no rt, `, `install it with ${INSTALL_LAUNCHER}`]],
    [plain, now.replace(/^ {2}launcher=\d+$/m, '  launcher=1'), [`${launcher} is a launcher from before the pin: bring it up to date with ${INSTALL_LAUNCHER}`]],
    [calling, now, ['.github/workflows/check.yml:7 (', laySnippet()]],
    [linked, now, ['its .gitignore is a link, which git does not read', 'make it a file']],
    [calling, null, ['this machine has no rt, ', laySnippet()]],
  ];
  for (const [root, text, repair] of cases) {
    fs.rmSync(launcher, { force: true });
    if (text !== null) fs.writeFileSync(launcher, text, { mode: 0o755 });
    const was = everything(root);
    for (const more of [[], ['--dry-run']]) {
      const r = rtSetup(root, ...more);
      assert.equal(r.code, 2, r.text);
      assert.match(r.out, /^rt setup: refused, nothing written: the product cannot start on a pin yet\. .* or run it with --copy, which commits the system's files instead:\n {2}- /);
      for (const part of repair) assert.ok(r.out.includes(part), `${part}\n\n${r.text}`);
      assert.deepEqual(everything(root), was);
    }
    const copy = rtSetup(root, '--copy', '--dry-run');
    assert.equal(copy.code, 0, copy.text);
  }
  fs.writeFileSync(launcher, now, { mode: 0o755 });
  assert.equal(rtSetup(plain, '--dry-run').code, 0, 'the repair made, the same command goes on');
});

// protects: a failed run that leaves a pin, a laid folder or a changed .gitignore in somebody's checkout (process)
test('[2830-707e49] a failure at the lay, at the skills and at the commit each leaves the tree, the refs and the installed releases as they were', () => {
  const ignored = { '.gitignore': Buffer.from('caf\xe9\ndist', 'latin1') };
  const damaged = path.join(release, 'README.md');
  const whole = fs.readFileSync(damaged);
  /** @param {string} script */
  const hook = (script) => (/** @type {string} */ root) => fs.writeFileSync(path.join(root, '.git/hooks/pre-commit'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  /** @type {[string, Record<string, string | Buffer>, (root: string) => void, RegExp][]} */
  const cases = [
    ['lay', ignored, () => fs.appendFileSync(damaged, 'edited\n'), /README\.md is not as its release has it/],
    ['skills', ignored, (root) => link(root, '.claude/skills/rt-setup/SKILL.md', 'gone/SKILL.md'), /the skills were not synced: /],
    ['commit', ignored, hook('echo no >&2; exit 1'), /git commit failed: no/],
    ['tracked', ignored, hook('git add -f rational-trains/VERSION'), /the commit does not hold the pin as it was laid: a commit hook rewrote it \(\S+\/pre-commit\); .*\n {3}git tracks rational-trains\/VERSION/],
    ['rewritten', ignored, hook(`echo RT_PIN_RELEASE=v${N1} > ${PIN_FILE}; git add ${PIN_FILE}`), /a commit hook rewrote it .*\n {3}rational-trains\.pin in the commit is not as it was written/],
    ['edited', {}, hook('echo mine >> rational-trains/VERSION'), /a commit hook rewrote it [^]*rational-trains\/VERSION/],
  ];
  for (const [name, files, breaks, why] of cases) {
    const root = product(name, files);
    breaks(root);
    const was = everything(root);
    const r = rtSetup(root);
    assert.equal(r.code, 1, `${name}: ${r.text}`);
    assert.match(r.out, why);
    assert.match(r.out, /\nNothing was kept: the tree and the branch are as they were\.$/);
    assert.deepEqual(everything(root), was, name);
    fs.writeFileSync(damaged, whole);
  }
});
