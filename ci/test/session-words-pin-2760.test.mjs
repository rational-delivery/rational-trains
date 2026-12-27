// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SETS } from '../../lib/instructions.mjs';
import { promptText } from '../../lib/prompts.mjs';
import { COPY_FILE, releasesDir, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { worktreePrefix } from '../../quality/sessions.mjs';
import { briefText } from '../../train/brief-check.mjs';
import { conductorCommand } from '../../train/dispatch.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';

/** @typedef {import('./fixtures/laid-release.mjs').Files} Files */

const HOME = os.homedir();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-words-2760-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const TEMPLATE = promptText('lane/brief');
const WITHOUT_SLOT = TEMPLATE.replace('{{lay}}\n', '');
const RULES = SETS.conductor.reads.map((f) => `instructions/${path.basename(f)}`);
/** A release whose every rule says which release it is. @param {string} version @param {string} [template] */
const release = (version, template = TEMPLATE) => installRelease(HOME, version, { 'prompts/lane/brief.txt': `${template}\n`, ...Object.fromEntries(RULES.map((rel) => [rel, `${rel} of ${version}\n`])) });

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A checkout whose origin/main and origin/train/1.0.1 hold `files`, and whose own tree holds `here`. @param {Files} files @param {Files} [here] */
function product(files, here = {}) {
  const repo = fs.mkdtempSync(path.join(dir, 'product-'));
  git(repo, 'init', '-q', '-b', 'main');
  putAll(repo, { 'README.md': 'x\n', ...files });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'x');
  git(repo, 'branch', 'train/1.0.1');
  git(repo, 'remote', 'add', 'origin', repo);
  git(repo, 'fetch', '-q', 'origin');
  putAll(repo, here);
  return repo;
}
/** Where brief-check.mjs reads the template of a branch that pins nothing. */
const BRIEF = `${systemPrefix()}prompts/lane/brief.txt`;
const COPY = { [COPY_FILE]: 'source x\n', [`${SYSTEM_FOLDER}/VERSION`]: '0.8.9\n', [BRIEF]: `${TEMPLATE}\n` };
const OWN = { VERSION: '0.9.9\n', 'lib/system-root.mjs': 'export {};\n', [BRIEF]: `${TEMPLATE}\n` };

/** @param {string} repo */
const briefOf = (repo) => briefText({ car: '7', title: 'T', branch: 'feat/7-x', version: '1.0.1', body: 'B', primary: '/srv/work/product', appDir: '.', installCommand: 'none', manager: 'npm', work: '/srv/lanes/work', sh: (cmd, args) => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) });
const WORKTREE = `/srv/work/${worktreePrefix()}7`;
const [RT, LONG] = ['rt', 'rational-trains'].map((name) => path.join(HOME, '.local/bin', name));
const NODE = `node ${WORKTREE}/${systemPrefix()}`;

const LAUNCHER = fs.readFileSync(path.join(systemRoot(), 'bin/rt'), 'utf8');

/** The lines a lane runs before its car: from the fetch to the first node command. @param {string} brief */
function firstCommands(brief) {
  const lines = brief.split('\n');
  return lines.slice(lines.indexOf('git fetch -q origin'), lines.findIndex((l) => l.startsWith('node ')) + 1).filter((l) => /^(?:git|node|\/)/.test(l));
}
const CUT = ['git fetch -q origin', `git worktree add -b feat/7-x ${WORKTREE} origin/train/1.0.1`];
const AUTHOR = `${NODE}lib/execution-identity.mjs --author 7`;

/** @param {string} repo */
const startOf = (repo) => String(conductorCommand({ source: repo, home: HOME, checkout: '/x', claude: 'claude', roles: { conductorModel: 'm', conductorEffort: 'high', subagentModel: 's', developerEffort: 'high' } }, 9, '🟢').at(-1));

// protects: a lane whose first node command runs from a worktree with no factory in it (integration)
test("[2760-41fabc] a pinned product's brief lays the worktree after the add and before the first node command, and says what a failure is", () => {
  putAll(HOME, { '.local/bin/rt': '#!/bin/sh\n', '.local/bin/rational-trains': LAUNCHER });
  for (const file of [RT, LONG]) fs.chmodSync(file, 0o755);
  const repo = product(pinned(release('0.9.0')));
  assert.deepEqual(firstCommands(briefOf(repo)), [...CUT, `${LONG} lay --root ${WORKTREE}`, AUTHOR], 'another program has the short name');
  fs.writeFileSync(RT, LAUNCHER);
  const brief = briefOf(repo);
  assert.deepEqual(firstCommands(brief), [...CUT, `${RT} lay --root ${WORKTREE}`, AUTHOR]);
  assert.match(brief, /\nThen work only in .* An rt lay that exits other than 0 is a block, reported to the conductor, never worked around with files from another checkout\.\n/);
  assert.match(brief, /then run the rt lay command above again with --root <the scratch copy>/);
});

// protects: a product with a committed copy, or the system itself, whose lanes and conductors are sent another way (integration)
test('[2760-7bf867] over a committed copy and in the own tree the brief and the start prompt keep their commands', () => {
  for (const files of [COPY, OWN]) {
    const repo = product(files);
    const brief = briefOf(repo);
    assert.deepEqual(firstCommands(brief), [...CUT, AUTHOR]);
    assert.ok(brief.includes(`${CUT.join('\n')}\nThen work only in ${WORKTREE}.`), 'no line is left where the command would be');
    assert.ok(!brief.includes(path.dirname(RT)));
    assert.ok(startOf(repo).includes(`before the first gate, read ${SETS.conductor.reads.join(', ')}, as origin/main has them (git show origin/main:${SETS.conductor.reads[0]} and so on), never from the checkout you start in, which is stale on purpose.`));
  }
});

// protects: an older template that stops a copy's lanes, or a pinned lane started with no lay (integration)
test('[2760-6aba9f] a template with no place for the lay is filled over a copy, and refused with its remedy over a pin', () => {
  const copy = briefOf(product({ ...COPY, [BRIEF]: `${WITHOUT_SLOT}\n` }));
  assert.deepEqual(firstCommands(copy), [...CUT, AUTHOR]);
  assert.throws(() => briefOf(product(pinned(release('0.9.1', WITHOUT_SLOT)))), /no \{\{lay\}\} in it.*run brief-check\.mjs from a worktree of origin\/train\/1\.0\.1$/);
});

// protects: a conductor sent to a folder that is not there, or to the rules of the stale checkout's release (integration)
test("[2760-b384c0] a pinned product's conductor is told the folder of the release origin/main pins, which holds every rule", () => {
  const [stale, now] = ['0.9.2', '0.9.3'].map((v) => release(v));
  const started = startOf(product(pinned(now), pinned(stale)));
  const folder = /as the release 0\.9\.3 has them, .* the files are in (\/\S+)\/\), never from the checkout you start in/.exec(started)?.[1];
  assert.ok(folder, started);
  for (const rel of RULES) assert.equal(fs.readFileSync(path.join(folder, path.basename(rel)), 'utf8'), `${rel} of 0.9.3\n`);
  assert.doesNotMatch(started, /git show origin\/main:/);

  fs.appendFileSync(path.join(releasesDir(HOME), '0.9.3', SYSTEM_FOLDER, RULES[3]), 'edited\n');
  assert.throws(() => startOf(product(pinned(now))), /is not as its release has it/, 'one damaged rule is no start');
});

const LAY = /In a product with `rational-trains\.pin`, run `~\/\.local\/bin\/rt lay --root <the worktree>` next \(`~\/\.local\/bin\/rational-trains` where `rt` is another program\)\./;
/** @type {Record<string, string>} each text that shows the command and does not send its reader to run the lay, with why */
const EXEMPT = {
  'instructions/INVENTORY.md': 'a list of the rules, whose home has the sentence',
  'prompts/conductor/start.txt': "it describes the lane's brief, which has the command",
  'train/setup/templates/ambulance-train.md': "it describes the lane's brief, which has the command",
  'train/setup/templates/autopilot-train.md': "it describes the lane's brief, which has the command",
};
/** @param {string} at @returns {string[]} */
const texts = (at) => fs.readdirSync(path.join(systemRoot(), at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? texts(`${at}/${e.name}`) : /\.(?:md|txt)$/.test(e.name) ? [`${at}/${e.name}`] : []));

// protects: a skill or a rule that cuts a worktree and runs the factory it lacks (unit)
test('[2760-e7c66d] every shipped text that shows a git worktree add names the lay, or is exempt with its reason', () => {
  const showing = ['instructions', 'prompts', 'skills', 'train/setup/templates'].flatMap(texts)
    .map((rel) => ({ rel, text: fs.readFileSync(path.join(systemRoot(), rel), 'utf8').replace(/\s+/g, ' ') }))
    .filter(({ text }) => /git worktree add/.test(text));
  const silent = showing.filter(({ rel, text }) => !(LAY.test(text) || (rel === 'prompts/lane/brief.txt' && text.includes('{{lay}}')))).map(({ rel }) => rel);
  assert.deepEqual(silent.sort(), Object.keys(EXEMPT), 'name the lay after the add, or list the file in EXEMPT with why');
  assert.ok(showing.length > silent.length);
});
