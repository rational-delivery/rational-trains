// Imported first: the made-up names, before the code it tests.
import { FAKE, NAMES_ENV, STUBS } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { treeFiles } from '../../lib/boundary.mjs';
import * as config from '../../lib/config.mjs';
import * as envNames from '../../lib/env-names.mjs';
import * as settings from '../../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { boardId } from '../../train/board-id.mjs';
import { coveringTests } from '../covering-tests.mjs';

const BOARD = 'PVT_kwDOexampleboard2';
const hrefOf = (/** @type {string} */ rel) => pathToFileURL(path.join(systemRoot(), rel)).href;
const cfgOf = (/** @type {Record<string, string>} */ env = {}) => config.loadConfig({ env: { ...NAMES_ENV, ...env }, root: null });
const noGh = (/** @type {string[]} */ args) => assert.fail(`gh called: ${args.join(' ')}`);

const root = productRoot();
const prefix = systemPrefix();
const files = treeFiles(root);
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(root, f), 'utf8');
/** Whether the selector runs every lane test for `rel` because the setup imports it. @param {string} rel */
const bySetup = (rel) => coveringTests({ file: `${prefix}${rel}`, suite: 'system', files, read, prefix }).reason === `${prefix}${rel} is in ${prefix}lib/test-names.mjs's imports, which every lane test runs first`;

// protects: the one list every lane test loads and every car's run is full for stays at five small files
test("[2609-a59470] the setup's import closure, as the selector reads it, is itself, env-names.mjs and system-root.mjs with the two it reads the pin by", () => {
  const modules = files.filter((f) => f.startsWith(prefix) && f.endsWith('.mjs') && !f.includes('/test/')).map((f) => f.slice(prefix.length));
  assert.ok(modules.length > 400, `${modules.length} modules of the system`);
  assert.deepEqual(modules.filter(bySetup).toSorted(), ['lib/env-names.mjs', 'lib/pin.mjs', 'lib/release.mjs', 'lib/system-root.mjs', 'lib/test-names.mjs']);
});

// protects: a change to the core is judged by the tests that reach it, never by the setup
test('[2609-ce4bd8] the settings, the config, gh and the board are not in the setup, env-names.mjs still is', () => {
  for (const rel of ['lib/settings.mjs', 'lib/config.mjs', 'lib/code-host/github/gh/run.mjs', 'train/board-id.mjs']) {
    assert.ok(files.includes(`${prefix}${rel}`), rel);
    assert.equal(bySetup(rel), false, rel);
  }
  assert.equal(bySetup('lib/env-names.mjs'), true);
});

// protects: a ninth name in KEYS, or one renamed, reaching a test from the real environment
test("[2609-a50315] the setup's names are KEYS' eight variables, each with FAKE's value", () => {
  const { KEYS } = config;
  assert.deepEqual(Object.keys(FAKE).toSorted(), Object.keys(KEYS).toSorted());
  assert.deepEqual({ ...NAMES_ENV }, Object.fromEntries(Object.entries(KEYS).map(([key, spec]) => [spec.variable, FAKE[/** @type {keyof typeof FAKE} */ (key)]])));
  assert.equal(Object.keys(NAMES_ENV).length, 8);
});

// protects: a test's gh asked for the stand-in board, and any other board, or a run outside the tests, given it
test("[2609-764a0f] boardId() gives the setup's board for its owner and number alone, and asks gh for any other", () => {
  assert.equal(boardId({ gh: noGh }), BOARD, 'the config of the made-up names');
  assert.equal(boardId({ gh: noGh, cfg: cfgOf() }), BOARD);
  for (const [i, env] of [{ RT_REPO_OWNER: 'other-owner' }, { RT_BOARD_NUMBER: '3' }, { RT_DEPLOYMENT: 'second-2609' }].entries()) {
    /** @type {string[][]} */
    const asked = [];
    assert.equal(boardId({ gh: (args) => (asked.push(args), `PVT_other${i}\n`), cfg: cfgOf(env) }), `PVT_other${i}`, JSON.stringify(env));
    assert.equal(asked.length, 1, JSON.stringify(env));
  }
  const code = `const { boardId } = await import(${JSON.stringify(hrefOf('train/board-id.mjs'))}); console.log(boardId({ gh: () => 'PVT_real', on: true, cfg: { deployment: null, repoOwner: ${JSON.stringify(FAKE.repoOwner)}, boardNumber: ${FAKE.boardNumber} } }));`;
  const outside = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(outside.stdout, 'PVT_real\n', `a process without the setup asks gh: ${outside.stderr}`);
});

// protects: a caller's instanceof, and every env file and checkout read as before the three moved
test('[2609-e9c3cb] ConfigError is one class, and the parser and the checkout root read from settings.mjs as before', () => {
  const { ConfigError, parseEnvFile, checkoutRoot } = settings;
  assert.ok(ConfigError === envNames.ConfigError && ConfigError === config.ConfigError);
  const text = ['# a note', '', 'A=1', 'export B = two words  # said', "C='it # stays'", 'D="q"  # after', 'E=   # empty', 'F=#x', 'G=a=b\r', 'A=2'].join('\n');
  assert.deepEqual(parseEnvFile(text), { A: '2', B: 'two words', C: 'it # stays', D: 'q', E: '', F: '#x', G: 'a=b' });
  const refused = (/** @type {() => unknown} */ run, /** @type {string} */ message) =>
    assert.throws(run, (/** @type {any} */ e) => e instanceof ConfigError && e.name === 'ConfigError' && e.variable === null && e.message === message);
  refused(() => parseEnvFile('A=1\nnot a line'), 'rational-trains.env, line 2: not a NAME=value line: "not a line"');
  refused(() => parseEnvFile('A="open', 'x.env'), 'x.env, line 1: a quoted value must close its quote once, with at most a # comment after it: "A=\\"open"');
  refused(() => settings.parseEnvLines('KEY secret', 'x.env', { quote: false }), 'x.env, line 1: not a NAME=value line (its text is not shown: the file may hold a secret)');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-setup-2609-'));
  try {
    const deep = path.join(dir, 'primary/a/b');
    const linked = path.join(dir, 'linked/c');
    for (const d of [deep, linked, path.join(dir, 'primary/.git')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(dir, 'linked/.git'), 'gitdir: elsewhere\n');
    assert.deepEqual([checkoutRoot(deep), checkoutRoot(linked)], [path.join(dir, 'primary'), path.join(dir, 'linked')], 'a .git folder, a .git file');
    assert.equal(checkoutRoot(path.parse(dir).root), null, 'no checkout above');
    assert.equal(checkoutRoot(), checkoutRoot(path.join(systemRoot(), 'lib')), 'by default, the one that holds lib/');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** What a test file run in a person's environment sees; its own imports are `lines`. @param {string} dir @param {string[]} lines @param {string[]} flags */
function seenBy(dir, lines, flags) {
  const person = path.join(dir, 'person');
  const tools = path.join(dir, 'tools');
  const out = path.join(dir, 'seen.json');
  fs.mkdirSync(path.join(person, '.config/rt-train'), { recursive: true });
  fs.mkdirSync(tools, { recursive: true });
  fs.writeFileSync(path.join(person, '.config/rt-train/dispatch.env'), 'NOT_A_NAME=1\n');
  fs.writeFileSync(path.join(tools, 'gh'), '#!/bin/sh\necho the real gh\n', { mode: 0o755 });
  const file = path.join(dir, 'one.test.mjs');
  fs.writeFileSync(
    file,
    [
      ...lines,
      "import { test } from 'node:test';",
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      "import os from 'node:os';",
      "test('seen', async () => {",
      "  const gh = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' });",
      `  const { config } = await import(${JSON.stringify(hrefOf('lib/config.mjs'))});`,
      `  const { loadSettings } = await import(${JSON.stringify(hrefOf('lib/settings.mjs'))});`,
      '  loadSettings().check();',
      `  fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ env: process.env, home: os.homedir(), made: fs.existsSync(os.homedir()), gh: gh.stdout + gh.stderr, repo: config().repo, deployment: config().deployment }));`,
      '});',
      '',
    ].join('\n'),
  );
  const env = { ...process.env, HOME: person, PATH: [tools, process.env.PATH?.split(path.delimiter).filter((p) => p !== STUBS).join(path.delimiter)].join(path.delimiter), XDG_CONFIG_HOME: path.join(person, '.config'), GH_CONFIG_DIR: person, RT_REPO_OWNER: 'real-owner', RT_DEPLOYMENT: 'real-deployment' };
  for (const name of [settings.TEST_REAL_HOME, settings.TEST_CHECKOUT, 'NODE_TEST_CONTEXT', 'RT_TEST_REAL_TOOLS']) delete env[name];
  const run = spawnSync(process.execPath, ['--test', ...flags, file], { cwd: dir, encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return { person, seen: JSON.parse(fs.readFileSync(out, 'utf8')) };
}

// protects: a lane test that would write into the person's HOME, read their settings or call their gh, whatever it imports first
test('[2609-b4e498] a test sees the made-up names, its own HOME and the stubs first on PATH, with the setup alone or the core before it', () => {
  const setup = `import ${JSON.stringify(hrefOf('lib/test-names.mjs'))};`;
  const core = ['lib/config.mjs', 'lib/settings.mjs', 'lib/code-host/github/gh/run.mjs', 'train/board-id.mjs'].map((f) => `import ${JSON.stringify(hrefOf(f))};`);
  const lane = ['--import', hrefOf('lib/test-names.mjs')];
  /** @type {[string, string[], string[]][]} */
  const runs = [
    ['the setup alone, by its own import', [setup], []],
    ['the core first, in a lane', core, lane],
    ['the core first, then the setup, outside a lane', [...core, setup], []],
  ];
  for (const [why, lines, flags] of runs) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-setup-2609-'));
    try {
      const { person, seen } = seenBy(dir, lines, flags);
      assert.deepEqual(Object.fromEntries(Object.keys(NAMES_ENV).map((name) => [name, seen.env[name]])), { ...NAMES_ENV }, why);
      assert.deepEqual([seen.repo, seen.deployment], [`${FAKE.repoOwner}/${FAKE.repoName}`, null], `${why}: the core reads the made-up names`);
      assert.ok(seen.home !== person && path.dirname(seen.home) === os.tmpdir() && path.basename(seen.home).startsWith('rt-test-home-'), `${why}: ${seen.home}`);
      assert.deepEqual([seen.env.HOME, seen.env[settings.TEST_REAL_HOME], seen.made, fs.existsSync(seen.home)], [seen.home, seen.home, true, false], `${why}: made for it, gone after it`);
      assert.deepEqual([seen.env.XDG_CONFIG_HOME, seen.env.GH_CONFIG_DIR], [undefined, undefined], why);
      assert.equal(seen.env.PATH.split(path.delimiter)[0], STUBS, why);
      assert.match(seen.gh, /^gh: a test stub /, why);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
