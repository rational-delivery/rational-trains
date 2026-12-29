// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { copyUpdateCheck, mainStart } from '../../train/copy-update.mjs';
import { OTHERS } from '../../train/pin-start.mjs';
import { readUpgrade } from '../../train/upgrade-record.mjs';
import { mover, PIN, pin, states, typed, UNPIN } from './fixtures/pin-move.mjs';
import { committed, dir, forge, git, R3 } from './fixtures/pinned-updates.mjs';

/** @typedef {import('./fixtures/pin-move.mjs').Mover} Mover */

const OFFER = `first: it holds the system as a committed copy; ${PIN} --dry-run shows its move to a pin`;
/** @param {string} stdout */
const linesOf = (stdout) => stdout.trimEnd().split('\n');

// protects: a move begun over a refusal, or on nobody's word for the machines it cannot see (process)
test('[2829-e11508] a refusal, what runs here, a no to the question, and no terminal without --yes each end the command with nothing changed', () => {
  const p = mover();
  const was = states(p);
  /** @param {string} command @param {{ answers?: string }} o @param {number} status @param {RegExp} said */
  const stops = (command, o, status, said) => {
    const r = typed(p, command, o);
    const text = r.stdout + r.stderr;
    assert.deepEqual([r.status, states(p), readUpgrade(p.home)], [status, was, null], text);
    assert.match(text, said);
    return linesOf(r.stdout);
  };
  for (const answers of ['n\n', '\n', '']) assert.equal(stops(PIN, { answers }, 2, /^Every other machine of this product is ready\? \[y\/N\] /m).filter((l) => l.startsWith('  - ')).length, OTHERS.length);
  assert.deepEqual(stops(PIN, {}, 2, /--yes says that they are$/m).filter((l) => l.startsWith('  - ')), OTHERS.map((o) => `  - ${o}`));
  for (const command of ['rt upgrade --pin --all', `${PIN} --unpin`, `${PIN} --to v${R3}`, `${PIN} --from-hub`, 'rt upgrade --deployment first --yes']) stops(command, {}, 2, /^usage: rt upgrade [\s\S]*^ +rt upgrade --pin \[--deployment <name>\] \[--yes\] \[--dry-run\]$/m);

  const lock = path.join(stateDir(p.home, null), 'dispatch-lock.json');
  fs.writeFileSync(lock, JSON.stringify({ train: 12, startedAt: '2026-12-28T08:00:00Z' }));
  stops(`${PIN} --yes`, {}, 3, /^waits {4}train #12 runs[\s\S]*^nothing was changed$/m);
  assert.match(String(stops(`${PIN} --dry-run`, {}, 3, /^ready, once nothing runs here$/m).at(-2)), /, waiting for train #12 as it stands now: its move \(trial, /);
  fs.rmSync(lock);

  committed(p, (at) => {
    fs.mkdirSync(path.join(at, '.github/workflows'), { recursive: true });
    fs.writeFileSync(path.join(at, '.github/workflows/ci.yml'), 'on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: node rational-trains/ci/copy-integrity.mjs --check\n');
    fs.appendFileSync(path.join(at, 'rational-trains/README.md'), 'An edit.\n');
  });
  was.splice(0, was.length, ...states(p));
  const refused = /^refused {2}the copy on origin\/main is not proven [\s\S]*^refused {2}the CI on origin\/main calls the system where no lay step is proven [\s\S]*^not ready: 2 refused$/m;
  stops(`${PIN} --yes`, {}, 2, refused);
  assert.match(String(stops(`${PIN} --dry-run`, {}, 2, refused).at(-1)), /^--dry-run: nothing was changed$/);
});

/** The queue's own judgement of the pull request at `head`, one more commit on it where given. @param {Mover} p @param {string} head @param {boolean} none @param {[string, string]} [more] a file, and what is added at its end */
function judged(p, head, none, more) {
  const at = fs.mkdtempSync(path.join(p.base, 'queue-'));
  git(dir, 'clone', '-q', '-b', head, p.origin, at);
  if (more) {
    fs.appendFileSync(path.join(at, more[0]), more[1]);
    git(at, 'add', '-A');
    git(at, 'commit', '-qm', 'one more');
  }
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const release = { version: 'VERSION' };
  const start = () => copyUpdateCheck({ sh, target: 'main', head, release, none, copy: () => 'rational-trains/' });
  return { start, version: () => mainStart({ sh, target: 'main', head, release, readFile: (f) => fs.readFileSync(path.join(at, f), 'utf8'), log: () => {}, check: start }).carVersion };
}

// protects: a move that the product's own queue stops, or somebody's work merged inside one, and a pull request that names no way back (integration)
test("[2829-d99429] the queue takes the move's own pull request under version and under none, and no other line or file in it; [2829-5995a0] its body opens with what other machines need, then the way back", async () => {
  const versioned = mover();
  const g = forge(versioned);
  let body = '';
  const gh = (/** @type {string[]} */ args) => (args.includes('--body') && (body = args[args.indexOf('--body') + 1]), g.gh(args));
  const r = await pin(versioned, { ...g, gh }, { queue: () => (assert.equal(judged(versioned, g.head, false).version(), '1.0.0.1'), g.merge(), { status: 0 }) });
  assert.equal(r.code, 0, r.text);
  const order = [...OTHERS.map((o) => `- ${o}`), `To go back to the committed copy: \`${UNPIN}\`.`, `**Rational Trains ${R3}: the system's files leave the repository**`, '### The trial'].map((part) => body.indexOf(part));
  assert.deepEqual([order[0], order.includes(-1), order.toSorted((a, b) => a - b)], [0, false, order], body);
  assert.ok(r.text.includes(['What your teammates do:', ...OTHERS].join('\n  ')), r.text);
  assert.doesNotMatch(typed(versioned, 'rt upgrade --deployment first').stdout, /--pin/);

  const p = mover({ conf: 'RT_COPY_UPDATE_RELEASE=none\n' });
  const h = forge(p);
  const queue = () => {
    assert.deepEqual([judged(p, h.head, true).start()?.version, h.files.filter((f) => !f.startsWith('rational-trains/'))], [R3, ['.gitignore', 'AGENTS.md', 'CLAUDE.md', 'rational-trains.copy', 'rational-trains.pin']]);
    for (const [file, text] of /** @type {[string, string][]} */ ([['more.mjs', 'export {};\n'], ['.gitignore', 'more/\n'], ['AGENTS.md', 'One more rule.\n']])) assert.throws(judged(p, h.head, true, [file, text]).start, { step: 'start', message: new RegExp(`outside the copy: ${file.replace('.', '\\.')}:`) }, file);
    return h.merge(), { status: 0 };
  };
  const none = await pin(p, h, { queue });
  assert.equal(none.code, 0, none.text);
});

// protects: a product moved by a command that nobody gave for it, or a person never told of the move (process)
test('[2829-5995a0] a plain rt upgrade of a product on a committed copy names the move once, and neither it nor --all nor the hub makes one', () => {
  const p = mover();
  const was = states(p);
  for (const [command, offers] of /** @type {[string, number][]} */ ([['rt upgrade --deployment first', 1], ['rt upgrade --all', 0], ['rt upgrade --all --from-hub', 0], ['rt upgrade --deployment first --from-hub', 0], ['rt upgrade --deployment first --dry-run', 0]])) {
    const r = typed(p, command);
    assert.deepEqual([r.status, linesOf(r.stdout).filter((l) => l === OFFER).length, linesOf(r.stdout).filter((l) => l.includes('--pin')).length, states(p)], [0, offers, offers, was], `${command}\n${r.stdout}${r.stderr}`);
  }
});
