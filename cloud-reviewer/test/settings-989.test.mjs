// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadInstructionSet } from '../../lib/instructions.mjs';

import { EFFORTS as DISPATCH_EFFORTS } from '../../train/dispatch.mjs';
import { ConfigError, EFFORTS as LOADER_EFFORTS, loadSettings, PRODUCT_FILE, SYSTEM_FILE, TEST_CHECKOUT, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { headLine, headWord, weeklyWindowOf } from '../../train/signal.mjs';
import {
  CAR_LINES,
  carLines,
  configuredLine,
  configuredRoles,
  defaultsOf,
  DEFAULT_REVIEWERS,
  EFFORTS,
  EXIT,
  generateColumn,
  isEffort,
  isModelName,
  main,
  refusalText,
  reservesOf,
  resolve,
  REVIEWERS,
  ROLES,
  settingsColumns,
  settingsLines,
  settingsOf,
  startCheck,
  table,
  tableCars,
  TRAIN_LINES,
  trainLines,
  withEffortLine,
} from '../../train/settings.mjs';
import { syncRows } from '../../quality/reviews.mjs';
import { recordLate } from '../../quality/record.mjs';
import { stored } from '../../quality/sqlite-journal.mjs';
import { tableSchema } from '../../quality/sqlite-schema.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { missingOf } from '../../quality/check-views/unchanged.mjs';
import { CAR_DEFAULT, CAR_KEYS } from '../../lib/reviewers.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const GATE = path.join(systemRoot(), 'train/gate.sh');
const SETTINGS = path.join(systemRoot(), 'train/settings.mjs');

const REJECTED = [
  ['bogus', 'effort'],
  ['High', 'effort'],
  [' xhigh', 'effort'],
  ['--dangerously-skip-permissions', 'model'],
  ['opus 5', 'model'],
  ['sonnet;rm -rf ~', 'model'],
  ['-m', 'model'],
];
const DEFAULTS = defaultsOf({ developerEffort: 'high', subagentModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const lineOf = (name, value) => `**${name}:** ${value}`;

test('#989 one allowlist, shared by dispatch.env and the issues', () => {
  assert.equal(DISPATCH_EFFORTS, EFFORTS, 'dispatch.mjs exports settings.mjs\'s list itself');
  assert.equal(EFFORTS, LOADER_EFFORTS, "settings.mjs's list is the loader's");
  assert.deepEqual([...EFFORTS], ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual([...REVIEWERS], [...CAR_KEYS], "the reviewers a car may name are the per-car keys, never a train-level one's");
  assert.equal(DEFAULT_REVIEWERS, CAR_DEFAULT, 'the default is RT_CAR_REVIEWERS (#1707)');
  assert.ok(DEFAULT_REVIEWERS.includes('sonnet') && !DEFAULT_REVIEWERS.includes('deepseek'), 'Sonnet always, the toolless DeepSeek never (#1049), whatever the product lists');
  for (const [value, kind] of REJECTED) {
    assert.equal(isEffort(value), false, `${JSON.stringify(value)} is no effort`);
    if (kind === 'model') assert.equal(isModelName(value), false, `${JSON.stringify(value)} is no model name`);
    const name = kind === 'effort' ? 'DISPATCH_DEVELOPER_EFFORT' : 'DISPATCH_SUBAGENT_MODEL';
    // The loader takes a variable trimmed, as it reads a file's value: ' xhigh' reaches the command line as `xhigh`.
    if (value.trim() !== value) assert.equal(configuredRoles({ env: { [name]: value }, localDir: null }).developerEffort, value.trim());
    else assert.throws(() => configuredRoles({ env: { [name]: value }, localDir: null }), (e) => e instanceof ConfigError && e.message.includes(`(${name})`) && e.message.includes('from ' + name + ' in the environment'), `${value}: the configuration's path refuses it too`);
  }
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'opus', 'opus[1m]']) assert.equal(isModelName(model), true, model);
});

test('#989 each rejected value, planted in an issue, is refused by name', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-989-'));
  try {
    for (const [value, kind] of REJECTED) {
      const lines = kind === 'effort' ? [CAR_LINES.developerEffort, CAR_LINES.reviewEffort] : [TRAIN_LINES.developerModel, TRAIN_LINES.conductorModel];
      for (const name of lines) {
        const body = `Some words first.\n\n${lineOf(name, value)}\n\nMore words.\n`;
        const onCar = kind === 'effort';
        const r = resolve({ car: 501, carBody: onCar ? body : '', train: 500, trainBody: onCar ? '' : body, defaults: DEFAULTS });
        if (value === ' xhigh') {
          assert.deepEqual(r.refused, []);
          assert.equal(r.settings[name === CAR_LINES.developerEffort ? 'developerEffort' : 'reviewEffort'].value, 'xhigh');
          continue;
        }
        assert.equal(r.refused.length, 1, `${name}: ${value}`);
        assert.deepEqual({ ...r.refused[0], takes: undefined }, { issue: onCar ? 501 : 500, key: Object.entries({ ...CAR_LINES, ...TRAIN_LINES }).find(([, l]) => l === name)[0], line: name, said: value, takes: undefined });
        const s = startCheck({ car: 501, train: 500, carBody: onCar ? body : '', trainBody: onCar ? '' : body, defaults: DEFAULTS, env: { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5' } });
        assert.equal(s.code, EXIT.stop, `${name}: ${value} stops`);
        assert.equal(s.lines.length, 1, 'the refusal alone: no settings line, nothing to start on');
        assert.ok(s.lines[0].startsWith(`settings: REFUSED #${onCar ? 501 : 500}'s **${name}:** line says \`${value.replace(/`/g, "'")}\`, which is not allowed: it takes `), s.lines[0]);
        assert.match(s.lines[0], /nothing starts on a default in its place \(#989\)$/);
        if (value === 'High' || value === 'sonnet;rm -rf ~' || value === 'opus 5') assert.ok(headWord(body, name), `headWord reads ${JSON.stringify(headWord(body, name))} from it`);
      }
    }
    // An invisible character before the word is no whitespace to drop: refused.
    assert.equal(carLines(`**Developer effort:** ​xhigh`, 7).refused.length, 1);
    const file = path.join(dir, 'stand-in.json');
    fs.writeFileSync(file, JSON.stringify({ bodies: { 500: '**Version:** 0.5.99', 501: lineOf(CAR_LINES.developerEffort, 'High') }, cars: { 500: [{ number: 501, status: 'Todo' }] }, config: null }));
    const out = await main(['--car', '501', '--train', '500', '--stand-in', file], { env: {} });
    assert.equal(out.code, EXIT.stop);
    assert.match(out.lines.join('\n'), /REFUSED #501's \*\*Developer effort:\*\* line says `High`/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#989 a quoted example sets nothing', () => {
  const issue989 = [
    "**A car's and a train's settings live on their own issues as head lines.**",
    '',
    '```',
    '**Developer effort:** xhigh',
    '**Review effort:** xhigh',
    '**Reviewers:** sonnet, gemini, deepseek',
    '**Runs alone:** yes',
    '```',
    '',
    'and for a train:',
    '',
    '~~~',
    '**Developer model:** claude-opus-5-5',
    '~~~',
    '    **Conductor model:** indented-as-code',
    '<!-- **Runs alone:** yes -->',
    '> **Review effort:** max',
  ].join('\n');
  assert.equal(headLine(issue989, 'Developer effort'), 'xhigh', 'headLine alone reads inside the fence: why it is not the reader');
  const r = resolve({ car: 989, carBody: issue989, train: 988, trainBody: issue989, defaults: DEFAULTS });
  assert.deepEqual(r.refused, []);
  for (const key of Object.keys(r.settings)) assert.equal(r.settings[key].from, null, `${key} is the default`);
  const said = `${issue989}\n\n**Developer effort:** medium\n**Runs alone:** yes\n**Reviewers:** sonnet,codex, gemini\n`;
  const own = carLines(said, 989);
  assert.deepEqual(own, { set: { developerEffort: 'medium', reviewers: ['sonnet', 'codex', 'gemini'], runsAlone: true }, refused: [] });
  const inList = ['- an example:', '- ```', '  **Developer effort:** xhigh', '  **Runs alone:** yes', '  ```', '1. ~~~', '   **Reviewers:** gemini', '   ~~~', ''].join('\n');
  assert.deepEqual(carLines(inList, 1), { set: {}, refused: [] });
  assert.deepEqual(trainLines('* ```\n  **Developer model:** opus 5\n  ```', 1), { set: {}, refused: [] });
  assert.equal(carLines(`${inList}**Developer effort:** low\n`, 1).set.developerEffort, 'low', 'after the closed fence, read');
  assert.equal(weeklyWindowOf('- ```\n  **Weekly window:** ignored\n  ```\n').line, null);
  assert.equal(carLines('**Developer effort:** low\n**Developer effort:** max\n', 1).set.developerEffort, 'low');
  for (const bad of ['gemini, deepseek', 'sonnet, sonnet', 'sonnet, gpt', '', 'sonnet,, gemini']) assert.equal(carLines(`**Reviewers:** ${bad}`, 1).refused.length, 1, bad);
  for (const bad of ['Yes', 'true', 'y']) assert.equal(carLines(`**Runs alone:** ${bad}`, 1).refused.length, 1, bad);
  assert.equal(trainLines('**Developer model:** claude-opus-5-5[1m]', 1).set.developerModel, 'claude-opus-5-5[1m]');
});

test('#989 #1441 the precedence: the issue, then the configuration through the loader, each with its level', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-989-env-'));
  try {
    const local = path.join(dir, '.config', OLD_MACHINE_NAMES.dir);
    const file = path.join(local, 'dispatch.env');
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(file, ['# a comment', 'DISPATCH_CLAUDE=/home/x/bin/claude-conductor', 'DISPATCH_DEVELOPER_EFFORT=medium', 'DISPATCH_SUBAGENT_MODEL="claude-opus-5-5"', 'export DISPATCH_CONDUCTOR_EFFORT=max # a note', 'WATCHDOG_NOTIFY_CMD=/x'].join('\n'));
    const fromFile = configuredRoles({ env: {}, localDir: local });
    assert.equal(fromFile.developerEffort, 'medium', 'a value set in dispatch.env wins over the default');
    assert.notEqual(ROLES.developerEffort, 'medium', 'and the default says otherwise');
    assert.equal(fromFile.conductorEffort, 'max', 'export and a trailing comment, as bash reads them');
    assert.equal(fromFile.conductorModel, ROLES.conductorModel, 'not in the file: the system\'s default');
    assert.deepEqual(fromFile.levels, { conductorModel: 'system', conductorEffort: 'local', subagentModel: 'local', developerEffort: 'local' });
    fs.writeFileSync(file, `DISPATCH_DEVELOPER_EFFORT="max" # fastest\nDISPATCH_SUBAGENT_MODEL='claude-opus-5-5'   # forced\n`);
    assert.equal(configuredRoles({ env: {}, localDir: local }).developerEffort, 'max');
    fs.writeFileSync(file, 'DISPATCH_DEVELOPER_EFFORT=medium\n');
    const own = configuredRoles({ env: { DISPATCH_DEVELOPER_EFFORT: 'low' }, localDir: local });
    assert.deepEqual([own.developerEffort, own.levels.developerEffort], ['low', 'env'], "the session's own variable");
    assert.equal(configuredRoles({ env: { DISPATCH_DEVELOPER_EFFORT: '' }, localDir: local }).developerEffort, 'medium', 'an empty variable is unset');
    const none = configuredRoles({ env: {}, localDir: null });
    assert.deepEqual({ ...none, levels: undefined }, { ...ROLES, levels: undefined }, 'ROLES');
    assert.deepEqual(Object.values(none.levels), ['system', 'system', 'system', 'system']);
    assert.equal(configuredRoles({ env: { HOME: dir } }).developerEffort, 'medium', `$HOME/.config/${OLD_MACHINE_NAMES.dir}/dispatch.env`);
    assert.equal(configuredRoles({ env: { HOME: dir, RT_TEST_REAL_HOME: dir } }).developerEffort, ROLES.developerEffort, "the test's real home: no local file");
    fs.writeFileSync(file, 'DISPATCH_DEVELOPER_EFFORT=medium\nDISPATCH_CONDUCTOR_MODEL=opus 5\n');
    assert.throws(() => configuredRoles({ env: {}, localDir: local }), (e) => e instanceof ConfigError && e.message.startsWith(`${file}, line 2: the conductor's model (DISPATCH_CONDUCTOR_MODEL) is not a model name`));
    assert.throws(() => configuredRoles({ env: { DISPATCH_CONDUCTOR_EFFORT: 'High' }, localDir: null }), /the conductor's effort \(DISPATCH_CONDUCTOR_EFFORT\) is not an effort the CLI takes .*"High", from DISPATCH_CONDUCTOR_EFFORT in the environment/);
    fs.writeFileSync(file, 'DISPATCH_DEVELOPER_EFFORT=medium\n');
    const defaults = defaultsOf(configuredRoles({ env: {}, localDir: local }));
    assert.deepEqual(defaults, { developerEffort: 'medium', reviewEffort: 'high', reviewers: [...DEFAULT_REVIEWERS], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-6', conductorModel: ROLES.conductorModel, levels: { developerEffort: 'local', developerModel: 'system', conductorModel: 'system' } });
    assert.deepEqual(settingsLines({ car: 7, train: 6, settings: resolve({ car: 7, carBody: '', train: 6, trainBody: '', defaults }).settings }).slice(0, 2), [
      `settings: car #7: developer effort medium (local), review effort high (default), reviewers ${DEFAULT_REVIEWERS.join(', ')} (default), runs alone no (default), review rounds 2 (default), feature flag none (default)`,
      `settings: train #6: developer model claude-opus-5-6 (system), conductor model ${ROLES.conductorModel} (system)`,
    ]);
    const r = resolve({ car: 7, carBody: '**Developer effort:** max\n**Review effort:** xhigh', train: 6, trainBody: '**Conductor model:** claude-opus-5-5', defaults });
    assert.deepEqual(Object.fromEntries(Object.entries(r.settings).map(([k, v]) => [k, [v.value, v.from]])), {
      developerEffort: ['max', 7],
      reviewEffort: ['xhigh', 7],
      reviewers: [[...DEFAULT_REVIEWERS], null],
      runsAlone: [false, null],
      reviewRounds: [2, null],
      featureFlag: [null, null],
      developerModel: ['claude-opus-5-6', null],
      conductorModel: ['claude-opus-5-5', 6],
      developerExecutor: ['claude', null],
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#989 the gate step: its lines, the developer model, a car that runs alone', () => {
  const env = { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5' };
  const go = startCheck({ car: 989, train: 988, carBody: '**Developer effort:** xhigh', trainBody: '', defaults: DEFAULTS, env });
  assert.equal(go.code, EXIT.go);
  assert.deepEqual(go.lines, [
    `settings: car #989: developer effort xhigh (#989's line), review effort high (default), reviewers ${DEFAULT_REVIEWERS.join(', ')} (default), runs alone no (default), review rounds 2 (default), feature flag none (default)`,
    'settings: train #988: developer model claude-opus-5-5 (default), conductor model claude-opus-5-5 (default)',
    `settings: the Agent call for #989 passes effort: "xhigh"; its lane reviews with claude-pr.mjs --effort high and starts ${DEFAULT_REVIEWERS.join(', ')} in round 1, 2 rounds at most`,
  ]);
  const model = (forced, line = '**Developer model:** claude-sonnet-5-5') => startCheck({ car: 1, train: 2, carBody: '', trainBody: line, defaults: DEFAULTS, env: forced ? { CLAUDE_CODE_SUBAGENT_MODEL: forced } : {} });
  const wrapped = model('claude-opus-5-5');
  assert.equal(wrapped.code, EXIT.stop, 'the wrapper forced another model');
  assert.match(wrapped.lines.at(-1), /^settings: REFUSED #2's \*\*Developer model:\*\* line says `claude-sonnet-5-5`, but this conductor's subagents run on `claude-opus-5-5` \(CLAUDE_CODE_SUBAGENT_MODEL\)/);
  assert.match(model(null).lines.at(-1), /run on no model it forces/);
  assert.equal(model(null).code, EXIT.stop);
  assert.equal(model('claude-sonnet-5-5').code, EXIT.go);
  assert.equal(model('anything', '').code, EXIT.go, 'no line, nothing compared');

  const alone = '**Runs alone:** yes';
  const one = startCheck({ car: 3, train: 2, carBody: alone, trainBody: '', defaults: DEFAULTS, env, lanesRunning: 1 });
  assert.equal(one.code, EXIT.hold);
  assert.equal(one.lines.at(-1), "settings: HOLD car #3: its **Runs alone:** line says yes and 1 lane runs: it starts when none does");
  assert.match(one.lines[2], /; no other car starts while it runs$/);
  assert.equal(startCheck({ car: 3, train: 2, carBody: alone, trainBody: '', defaults: DEFAULTS, env, lanesRunning: 0 }).code, EXIT.go);
  const siblings = [
    { number: 4, status: 'In Progress', body: alone },
    { number: 5, status: 'Ready for Deployment', body: alone },
    { number: 6, status: 'In Progress', body: '' },
  ];
  const beside = startCheck({ car: 7, train: 2, carBody: '', trainBody: '', defaults: DEFAULTS, env, lanesRunning: 2, siblings: () => siblings });
  assert.equal(beside.code, EXIT.hold);
  assert.match(beside.lines.at(-1), /^settings: HOLD car #7: #4 runs alone \(\*\*Runs alone:\*\* yes\) and is In Progress: no other car starts beside it/);
  assert.equal(startCheck({ car: 7, train: 2, carBody: '', trainBody: '', defaults: DEFAULTS, env, lanesRunning: 1, siblings: () => siblings.slice(1) }).code, EXIT.go, 'Ready for Deployment runs no lane');
  let asked = 0;
  assert.equal(startCheck({ car: 7, train: 2, carBody: '', trainBody: '', defaults: DEFAULTS, env, lanesRunning: 0, siblings: () => (asked += 1, siblings) }).code, EXIT.go);
  assert.equal(asked, 0, 'no lane running: a blocked car In Progress is not read');
});

test('#1728 the Size line: carLines reads it, refuses with what it takes, and the gate leaves it alone', () => {
  assert.equal(CAR_LINES.size, 'Size');
  const size = (body) => carLines(body, 1728);
  assert.deepEqual(size('**Size:** about 180 code lines'), { set: { size: { lines: 180 } }, refused: [] });
  assert.deepEqual(size('**Size:** about 1 code line').set.size, { lines: 1 });
  assert.deepEqual(size('**Size:** about 0 code lines (docs only)').set.size, { lines: 0 });
  assert.deepEqual(size('**Size:** about 40 code lines.').set.size, { lines: 40 }, '#1282 a trailing period');
  assert.deepEqual(size('**Size:** large.\n\nThe reason: x').set.size, { large: true, reason: 'x' });
  assert.deepEqual(size('**Size:** large\n\nThe reason: a codemod over 60 files.').set.size, { large: true, reason: 'a codemod over 60 files.' });
  assert.deepEqual(size('**Size:** large\n**Developer effort:** high\n\nThe reason: x').refused.map((r) => r.key), ['size'], 'the reason is under another line');
  for (const said of ['about 2-3 hundred', 'small', 'large', 'About 120 code lines', '~120 code lines', 'about 120', '120 code lines', 'about 1.5 code lines']) {
    const r = size(`**Size:** ${said}`);
    assert.deepEqual(r.set, {}, said);
    assert.deepEqual([r.refused.length, r.refused[0].line, r.refused[0].said], [1, 'Size', said], said);
    assert.match(refusalText(r.refused[0]), /it takes `about N code lines`, N a whole number of code lines without comments and blank lines .* or `large` with a `The reason:` line under it \(#1728\)/, said);
  }
  assert.deepEqual(size('```\n**Size:** small\n```'), { set: {}, refused: [] }, 'a quoted example sets nothing');
  const env = { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5' };
  const go = startCheck({ car: 1728, train: 1741, carBody: '**Developer effort:** high\n**Size:** small', trainBody: '', defaults: DEFAULTS, env });
  assert.equal(go.code, EXIT.go, go.lines.join('\n'));
  assert.ok(!go.lines.some((l) => /size/i.test(l)), go.lines.join('\n'));
  assert.ok(!('size' in resolve({ car: 1728, carBody: '**Size:** about 90 code lines', defaults: DEFAULTS }).settings));
});

const PLAN = [
  '**Version:** 0.5.19',
  '',
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  '| 1 | #863: tap targets | — | `apps/web/` | `high`: tooling | ⏳ |',
  '| 2 | #872: the benchmark | — | `apps/web/src/metrics/` | xhigh: money code | ⏳ |',
  '| 3 | #881: unknown tax | — | `streams.js` | | ⏳ |',
  '| 4 | #882: copy | — | `apps/web/src/content/` | High: a typo | ⏳ |',
  '| 5 | #883: refused | — | `x/` | high | ⏳ |',
  '| — | **cut line** (optional) | | | | |',
  '',
  'After the table.',
].join('\n');

function gate(args, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && !k.startsWith('DISPATCH_') && k !== 'CLAUDE_CODE_SUBAGENT_MODEL'));
  return spawnSync('bash', [GATE, ...args], { env: { ...base, GATE_LEFT_PCT: '50', GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', ...env }, encoding: 'utf8', timeout: 60_000 });
}
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);

test('#1707 a refused RT_CAR_REVIEWERS stops the gate', () => {
  const stop = gate(['--check'], { RT_CAR_REVIEWERS: 'sonnet,gemni', GATE_WEEKLY_LEFT_PCT: '50' });
  assert.equal(stop.status, 3, stop.stdout + stop.stderr);
  assert.match(stop.stdout, /\(RT_CAR_REVIEWERS\) is not a list of the reviewers' keys .*"sonnet,gemni", from RT_CAR_REVIEWERS in the environment/);
  assert.equal(lastLine(stop), 'GATE: STOP (settings: RT_CAR_REVIEWERS could not be read, as said above: fix the value where it is set, then run the gate again)');
  assert.equal(lastLine(gate(['--check'], { GATE_WEEKLY_LEFT_PCT: '50' })), 'GATE: GO');
});

test('#1441 the reserves and the roles, each printed with its level; a refused reserve is a STOP', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-1441-'));
  try {
    const local = path.join(home, '.config', OLD_MACHINE_NAMES.dir);
    fs.mkdirSync(local, { recursive: true });
    const r = reservesOf(settingsOf({}, null));
    assert.deepEqual(r, { reserve: { value: 10, level: 'system' }, weekly: { value: 10, level: 'system' } });
    fs.writeFileSync(path.join(local, 'dispatch.env'), 'GATE_WEEKLY_RESERVE_PCT=5\nDISPATCH_CONDUCTOR_EFFORT=medium\n');
    assert.deepEqual(reservesOf(settingsOf({ HOME: home, GATE_RESERVE_PCT: '20' })), { reserve: { value: 20, level: 'env' }, weekly: { value: 5, level: 'local' } });

    const cli = spawnSync(process.execPath, [SETTINGS, '--reserves'], { env: { PATH: process.env.PATH, HOME: home, [TEST_CHECKOUT]: process.env[TEST_CHECKOUT] }, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(cli.stdout, "10 system 5 local 5 claude system\nthe lanes' share is Claude's (GATE_LANE_RESERVE_PCT): no train is named, so who runs its lanes is not known\n");

    const check = gate(['--check', '--lanes-running', '1'], { HOME: home, GATE_WEEKLY_LEFT_PCT: '50' });
    assert.equal(check.status, 0, check.stdout + check.stderr);
    const lines = check.stdout.split('\n');
    assert.equal(lines[0], 'reserves: 5-hour 15%, weekly 5%', "train-watch's line, as it was");
    assert.equal(lines[1], 'reserves from: GATE_RESERVE_PCT 10 (system) + 5 for each of 1 running Claude lane(s) (GATE_LANE_RESERVE_PCT, system), GATE_WEEKLY_RESERVE_PCT 5 (local)');
    assert.equal(lastLine(check), 'GATE: GO');

    fs.writeFileSync(path.join(local, 'dispatch.env'), 'GATE_WEEKLY_RESERVE_PCT=5\nGATE_RESERVE_PCT=ten\n');
    const stop = gate(['--check'], { HOME: home, GATE_WEEKLY_LEFT_PCT: '50' });
    assert.equal(stop.status, 3, stop.stdout + stop.stderr);
    assert.ok(stop.stdout.startsWith(`settings: REFUSED ${path.join(local, 'dispatch.env')}, line 2: `), stop.stdout);
    assert.match(lastLine(stop), /^GATE: STOP \(settings: the gate's reserves could not be read/);
    assert.doesNotMatch(stop.stdout, /^reserves:/m, 'no reserve is typed in its place');

    fs.writeFileSync(path.join(local, 'dispatch.env'), 'GATE_WEEKLY_RESERVE_PCT=5\nDISPATCH_CONDUCTOR_EFFORT=medium\n');
    assert.equal(
      configuredLine({ HOME: home }),
      `settings: reserves 5-hour 10% (system) + 5% per running claude lane (system) or 2% per running codex lane (system), weekly 5% (local); the conductor on \`${ROLES.conductorModel}\` (system) at \`medium\` (local), its subagents on \`${ROLES.subagentModel}\` (system), developers at \`${ROLES.developerEffort}\` (system)`,
    );
    fs.writeFileSync(path.join(local, 'dispatch.env'), 'DISPATCH_CONDUCTOR_EFORT=medium\n');
    assert.match(configuredLine({ HOME: home }), /^settings: REFUSED .*dispatch\.env, line 1: DISPATCH_CONDUCTOR_EFORT, which no tool reads.*The nearest known one is DISPATCH_CONDUCTOR_EFFORT/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('#989 the gate: settings lines, STOP on a refused value, WAIT for a car that runs alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-989-'));
  try {
    const file = path.join(dir, 'stand-in.json');
    const bodies = { 988: '**Version:** 0.5.17.2', 989: '**Developer effort:** xhigh', 990: '**Developer effort:** High', 991: '**Runs alone:** yes' };
    fs.writeFileSync(file, JSON.stringify({ bodies, cars: { 988: [{ number: 989, status: 'Todo' }, { number: 990, status: 'Todo' }, { number: 991, status: 'Todo' }] }, config: null }));
    const env = { GATE_SETTINGS_STAND_IN: file, DISPATCH_DEVELOPER_EFFORT: 'high' };
    const go = gate(['--train', '988', '--car', '989'], env);
    assert.equal(go.status, 0, go.stdout + go.stderr);
    assert.match(go.stdout, /^settings: car #989: developer effort xhigh \(#989's line\),/m);
    assert.match(go.stdout, /^settings: the Agent call for #989 passes effort: "xhigh"; .*\nGATE: GO$/m);
    const stop = gate(['--train', '988', '--car', '990'], env);
    assert.equal(stop.status, 3, stop.stdout + stop.stderr);
    assert.match(stop.stdout, /^settings: REFUSED #990's \*\*Developer effort:\*\* line says `High`/m);
    assert.equal(lastLine(stop), 'GATE: STOP (settings: a line on #990 or #988 is not allowed, as said above; the car never starts on a default in its place: fix the line, then run the gate again)');
    const alone = gate(['--train', '988', '--car', '991', '--lanes-running', '1'], env);
    assert.equal(alone.status, 2, alone.stdout + alone.stderr);
    assert.match(lastLine(alone), /^GATE: WAIT \(runs alone: car #991 waits/);
    const unreadable = gate(['--train', '988', '--car', '992'], env);
    assert.equal(unreadable.status, 2);
    assert.equal(lastLine(unreadable), 'GATE: WAIT (settings unreadable: run the gate again in 5 minutes or more)');
    const plain = gate(['--train', '988', '--car', '990']);
    assert.equal(plain.status, 0, 'no stand-in under a usage stand-in: nothing read');
    assert.doesNotMatch(plain.stdout, /settings:/);
    const check = gate(['--check'], env);
    assert.equal(check.status, 0);
    assert.doesNotMatch(check.stdout, /settings:/);

    const typed = path.join(dir, 'typed.json');
    fs.writeFileSync(typed, JSON.stringify({ bodies: { 970: PLAN.replace('| 2 | #872: the benchmark | — | `apps/web/src/metrics/` | xhigh: money code |', '| 2 | #872: the benchmark | — | `apps/web/src/metrics/` | max: money code |'), 863: '', 872: 'no line yet', 881: '', 882: '', 883: '' }, cars: { 970: [863, 872, 881, 882, 883].map((number) => ({ number, status: 'Todo' })) }, config: null }));
    const first = gate(['--train', '970', '--car', '872'], { ...env, GATE_SETTINGS_STAND_IN: typed });
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /^table: #872: the table's `max: money code` moves to #872's \*\*Developer effort:\*\* line/m);
    assert.match(first.stdout, /^settings: car #872: developer effort max \(#872's line\),/m);
    assert.match(first.stdout, /^settings: the Agent call for #872 passes effort: "max";/m);
    const after = JSON.parse(fs.readFileSync(typed, 'utf8')).bodies;
    assert.equal(after[872], "**Developer effort:** max\n\nThe plan table's reason, moved here with the level (#989): money code\n\nno line yet", 'the level is the issue\'s line now, its reason under it');
    assert.match(after[970], /\| 2 \| #872: the benchmark \| — \| `apps\/web\/src\/metrics\/` \| max \(issue\) \| ⏳ \|/);
    const second = gate(['--train', '970', '--car', '863'], { ...env, GATE_SETTINGS_STAND_IN: typed });
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.doesNotMatch(second.stdout, /^table:/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('#989 the developer effort column is generated, and the issue wins', () => {
  const bodies = new Map([
    [863, '**Developer effort:** xhigh'],
    [872, 'no line yet'],
    [881, ''],
    [882, 'nothing'],
    [883, '**Developer effort:** High'],
  ]);
  assert.deepEqual(tableCars(PLAN), [863, 872, 881, 882, 883]);
  const g = generateColumn(PLAN, bodies, { defaults: DEFAULTS });
  assert.equal(g.found, true);
  assert.deepEqual(g.moves, [{ car: 872, value: 'xhigh', reason: 'money code' }], 'the reason typed beside the level moves with it');
  const rows = g.body.split('\n');
  assert.equal(rows[4], '| 1 | #863: tap targets | — | `apps/web/` | xhigh (issue) | ⏳ |');
  assert.equal(rows[5], '| 2 | #872: the benchmark | — | `apps/web/src/metrics/` | xhigh (issue) | ⏳ |');
  assert.equal(rows[6], '| 3 | #881: unknown tax | — | `streams.js` | high (default) | ⏳ |');
  assert.equal(rows[7], '| 4 | #882: copy | — | `apps/web/src/content/` | high (default) | ⏳ |');
  assert.equal(rows[8], '| 5 | #883: refused | — | `x/` | refused (issue) | ⏳ |');
  assert.deepEqual([rows[0], rows[2], rows[3], rows[9], rows[11]], [PLAN.split('\n')[0], PLAN.split('\n')[2], PLAN.split('\n')[3], PLAN.split('\n')[9], 'After the table.']);
  assert.equal(g.notes.length, 4, g.notes.join('\n'));
  assert.match(g.notes[0], /^#863: the table said `'high': tooling`, #863's \*\*Developer effort:\*\* line says xhigh: the issue wins \(#989\)$/);
  assert.match(g.notes[1], /^#872: the table's `xhigh: money code` moves to #872's \*\*Developer effort:\*\* line, the setting's one home \(#989\)$/);
  assert.match(g.notes[2], /^#882: the table said `High: a typo`, which names no effort the CLI takes, and #882 has no \*\*Developer effort:\*\* line: the car starts at the default, high/);
  assert.match(g.notes[3], /^#883: #883's \*\*Developer effort:\*\* line says `High`, which is not allowed/);
  const after = new Map(bodies).set(872, withEffortLine('no line yet', 'xhigh'));
  const again = generateColumn(g.body, after, { defaults: DEFAULTS });
  assert.deepEqual([again.body, again.moves, again.changed, again.notes], [g.body, [], 0, []]);
  assert.deepEqual(generateColumn(g.body, new Map(after).set(863, ''), { defaults: DEFAULTS }).moves, []);
  const unread = generateColumn(PLAN, new Map(bodies).set(863, null), { defaults: DEFAULTS });
  assert.equal(unread.body.split('\n')[4], PLAN.split('\n')[4]);
  assert.match(unread.notes[0], /^#863: its issue could not be read; its cell is left as it was$/);
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) {
    const filled = read(file).replace('#<n>: <title>', '#900: a car');
    const t = generateColumn(filled, new Map([[900, '']]), { defaults: DEFAULTS });
    assert.equal(t.changed, 1, `${file}: the row`);
    assert.deepEqual(t.notes, [], `${file}: its placeholder lost nothing`);
  }
  assert.equal(generateColumn('no table', new Map(), { defaults: DEFAULTS }).found, false);
  const header = '| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|';
  const quoted = ['An example:', '```', header, '| 1 | #999: example | — | x | high | ⏳ |', '```', '<!--', header, '| 1 | #998: in a comment | — | x | max | ⏳ |', '-->', '- ```', `  ${header.split('\n')[0]}`, '  | 1 | #997: in a list | — | x | low | ⏳ |', '  ```', ''].join('\n');
  assert.deepEqual(tableCars(quoted), []);
  const none = generateColumn(quoted, new Map([[999, ''], [998, ''], [997, '']]), { defaults: DEFAULTS });
  assert.deepEqual([none.found, none.body, none.moves, none.notes], [false, quoted, [], []]);
  const both = generateColumn(`${quoted}\n${PLAN}`, bodies, { defaults: DEFAULTS });
  assert.deepEqual(both.moves, g.moves, 'the real table after the quoted ones is the plan');
  assert.ok(both.body.startsWith(quoted), 'the quoted tables are left as written');
});

test('#989 the table is written: levels moved to their issues, then the train', () => {
  const store = new Map([
    [970, PLAN],
    [863, '**Developer effort:** xhigh'],
    [872, 'no line yet'],
    [881, ''],
    [882, 'nothing'],
    [883, '**Developer effort:** max'],
  ]);
  const writes = [];
  const io = {
    body: (n) => {
      if (!store.has(n)) throw new Error(`no #${n}`);
      return store.get(n);
    },
    trainAndCars: (t) => ({ body: store.get(t), cars: [863, 872, 881, 882].map((n) => ({ number: n, status: 'Todo', body: store.get(n) })) }),
    edit: (n, body) => {
      writes.push(n);
      store.set(n, body);
    },
  };
  const dry = table({ train: 970, io, defaults: DEFAULTS });
  assert.deepEqual(writes, []);
  assert.match(dry.lines.at(-1), /^table: dry run: 5 cells would be rewritten and 1 level moved to its issue \(--post writes them\)$/);
  const realBody = io.body;
  let once = true;
  io.body = (n) => {
    if (n === 970 && once) {
      once = false;
      store.set(970, `${store.get(970)}\nA line added meanwhile.`);
    }
    return realBody(n);
  };
  const posted = table({ train: 970, post: true, io, defaults: DEFAULTS });
  assert.deepEqual(writes, [872, 970], 'the car first, then the train');
  assert.equal(store.get(872), "**Developer effort:** xhigh\n\nThe plan table's reason, moved here with the level (#989): money code\n\nno line yet");
  assert.equal(carLines(store.get(872), 872).set.developerEffort, 'xhigh', 'the reason under it is no head line');
  assert.match(store.get(970), /\| 2 \| #872: the benchmark \| — \| `apps\/web\/src\/metrics\/` \| xhigh \(issue\) \| ⏳ \|/);
  assert.match(store.get(970), /\| 5 \| #883: refused \| — \| `x\/` \| max \(issue\) \| ⏳ \|/);
  assert.match(store.get(970), /A line added meanwhile\.$/);
  assert.match(posted.lines.at(-1), /^table: #970's `developer effort` column generated from its cars' issues: 5 cells rewritten, 1 level moved to its issue$/);
  writes.length = 0;
  const steady = table({ train: 970, post: true, io, defaults: DEFAULTS });
  assert.deepEqual(writes, []);
  assert.equal(steady.lines.at(-1), "table: #970's `developer effort` column agrees with its cars' issues");
  store.set(970, PLAN);
  store.set(872, 'no line yet');
  const racing = { ...io, body: (n) => (n === 872 ? '**Developer effort:** low\n\nwritten meanwhile' : store.get(n)), edit: io.edit };
  writes.length = 0;
  table({ train: 970, post: true, io: racing, defaults: DEFAULTS });
  assert.deepEqual(writes, [970], 'no write to #872');
  assert.match(store.get(970), /#872: the benchmark \| — \| `apps\/web\/src\/metrics\/` \| low \(issue\)/);
  assert.match(table({ train: 1, io: { ...io, trainAndCars: () => ({ body: 'no table', cars: [] }) }, defaults: DEFAULTS }).lines[0], /has no plan table with a `developer effort` column/);
});

test('#989 the car row: what ran, beside what the settings said', () => {
  const node = {
    number: 1026,
    title: 'feat: x (#989)',
    state: 'OPEN',
    url: 'https://github.com/example-owner/example-repo/pull/1026',
    createdAt: '2026-10-15T06:39:53Z',
    headRefName: 'feat/989-settings-on-the-issue',
    headRefOid: '0123456789abcdef0123456789abcdef01234567',
    closingIssuesReferences: { nodes: [{ number: 989, url: 'https://github.com/example-owner/example-repo/issues/989', createdAt: '2026-10-14T20:00:00Z', body: '**Developer effort:** xhigh\n**Runs alone:** yes\n**Review effort:** High', parent: { number: 988, body: '**Conductor model:** claude-opus-5-5' } }] },
    commits: { nodes: [] },
  };
  const ran = { developerEffort: 'xhigh', developerModel: 'claude-opus-5-5' };
  const { car } = syncRows(node, [], { defaults: DEFAULTS, ran });
  assert.deepEqual(
    [car.developer_effort, car.developer_model, car.set_developer_effort, car.set_review_effort, car.set_reviewers, car.set_runs_alone, car.set_developer_model, car.set_conductor_model, car.set_by_issue],
    ['xhigh', 'claude-opus-5-5', 'xhigh', null, DEFAULT_REVIEWERS.join(', '), true, 'claude-opus-5-5', 'claude-opus-5-5', 'developer_effort, runs_alone, conductor_model'],
  );
  const later = syncRows(node, [], {}).car;
  assert.deepEqual([later.developer_effort, later.set_developer_effort, later.set_reviewers, later.set_by_issue], [null, 'xhigh', null, 'developer_effort, runs_alone, conductor_model']);
  assert.deepEqual(settingsColumns({ ran }), { developer_effort: 'xhigh', developer_model: 'claude-opus-5-5', developer_effort_turns: null, set_developer_effort: null, set_review_effort: null, set_reviewers: null, set_runs_alone: null, set_feature_flag: null, set_developer_model: null, set_conductor_model: null, set_developer_executor: null, set_bug_fix: null, set_locked_test: null, set_by_issue: null });
  assert.equal(settingsColumns({ car: 1, carBody: '', defaults: DEFAULTS }).set_by_issue, '');
  const schema = JSON.parse(read(`${systemPrefix()}quality/schema/cars.json`)).map((c) => c.name);
  for (const key of Object.keys(car)) assert.ok(schema.includes(key), `cars.json has ${key}`);
  const latest = read(`${systemPrefix()}quality/views/cars_latest.sql`);
  for (const col of ['developer_effort', 'developer_model']) {
    assert.match(latest, new RegExp(`LAST_VALUE\\(IF\\(merged_at IS NULL OR source = 'transcript-repair', ${col}, NULL\\) IGNORE NULLS\\) OVER every_row AS kept_${col}`), `cars_latest keeps ${col}`);
  }
  assert.match(latest, /IF\(\(merged_at IS NULL OR source = 'transcript-repair'\) AND developer_effort_turns IS NOT NULL, STRUCT\(developer_effort AS effort, developer_model AS model, developer_effort_turns AS turns\), NULL\) IGNORE NULLS\s*\) OVER every_row AS read_row/);
  assert.match(latest, /IF\(read_row IS NULL, kept_developer_effort, read_row\.effort\) AS developer_effort,/);
  assert.match(latest, /IF\(read_row IS NULL, kept_developer_model, read_row\.model\) AS developer_model,/);
  assert.match(latest, /read_row\.turns AS developer_effort_turns/);
  const view = read(`${systemPrefix()}quality/views/v_cars.sql`);
  for (const col of ['developer_effort', 'developer_model', 'developer_effort_turns', 'set_developer_effort', 'set_review_effort', 'set_reviewers', 'set_runs_alone', 'set_feature_flag', 'set_developer_model', 'set_conductor_model', 'set_by_issue']) assert.match(view, new RegExp(`^  c\\.${col},$`, 'm'), `v_cars has ${col}`);
});

const sizeRow = (pr, body, at, merged = false) =>
  syncRows({ number: pr, title: `x (#${pr})`, state: merged ? 'MERGED' : 'OPEN', createdAt: '2026-11-18T08:00:00Z', mergedAt: merged ? '2026-11-18T12:00:00Z' : null, headRefName: `feat/${pr}-size`, closingIssuesReferences: { nodes: [{ number: pr, body, parent: null }] }, commits: { nodes: [] } }, [], { recordedAt: `2026-11-18T${at}:00Z` }).car;
const about = (n) => `**Size:** about ${n} code lines`;

// protects: an estimate a later sync or an edit of the issue replaces, or one nobody captured read as a car with no number
test('#1283 the Size line as a number: captured while the PR is open, the first row kept by cars_latest', async () => {
  const columns = (body, open = true) => settingsColumns({ car: 1283, carBody: body, defaults: DEFAULTS, open });
  const sized = (body) => [columns(body).set_size_lines, columns(body).set_size_captured];
  assert.deepEqual([sized(about(35)), sized(`${about(35)}.`), sized('**Size:** large\n\nThe reason: x'), sized(''), sized('**Size:** small')], [[35, true], [35, true], [null, true], [null, true], [null, true]]);
  assert.ok(!('set_size_captured' in columns(about(35), false)), 'after the merge: nothing captured');
  assert.ok(!('set_size_captured' in settingsColumns({ open: true })), 'no car issue read: nothing captured');

  const fromBefore = Object.fromEntries(Object.entries(sizeRow(9704, about(60), '09:00')).filter(([c]) => !c.startsWith('set_size_')));
  const rows = {
    changed: [sizeRow(9701, about(35), '09:00'), sizeRow(9701, about(50), '10:00'), sizeRow(9701, about(50), '13:00', true)],
    removed: [sizeRow(9702, about(35), '09:00'), sizeRow(9702, '', '10:00')],
    absent: [sizeRow(9703, '', '09:00'), sizeRow(9703, about(40), '10:00')],
    historical: [fromBefore, sizeRow(9704, about(60), '10:00')],
    merged: [sizeRow(9705, about(70), '13:00', true)],
  };
  assert.ok(!('set_size_captured' in rows.changed[2]) && !('set_size_captured' in rows.merged[0]), 'a merged PR captures nothing');
  const db = fixtureJournal({ rows: { cars: Object.values(rows).flat().reverse() } });
  try {
    const got = Object.fromEntries(db.query('SELECT pr, set_size_lines, set_size_captured FROM cars_latest').map((r) => [Number(r.pr), [r.set_size_lines, r.set_size_captured]]));
    assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, got[list[0].pr]])), { changed: ['35', 'true'], removed: ['35', 'true'], absent: [null, 'true'], historical: [null, null], merged: [null, null] });
  } finally {
    db.close();
  }

  const latest = read(`${systemPrefix()}quality/views/cars_latest.sql`);
  assert.match(latest, /FIRST_VALUE\(STRUCT\(set_size_lines AS lines, set_size_captured AS captured\)\) OVER every_row AS opened_size,/);
  assert.match(latest, /opened_size\.lines AS set_size_lines,\s+opened_size\.captured AS set_size_captured/);
  assert.deepEqual(missingOf('cars', new Map()).filter(([c]) => c.startsWith('set_size_')), [['set_size_lines', 'INT64'], ['set_size_captured', 'BOOL']]);

  const older = tableSchema('cars').filter((f) => !f.name.startsWith('set_size_'));
  const said = [];
  const tries = [];
  const store = async (t) => {
    tries.push(Object.keys(t.cars[0]).filter((c) => c.startsWith('set_size_')));
    try {
      stored('cars', older, t.cars[0], 0);
      return { ok: true, written: { cars: 1 } };
    } catch (error) {
      return { ok: false, error: error.message, written: {} };
    }
  };
  assert.equal((await recordLate({ cars: [rows.changed[0]] }, { what: "PR #9701's row", recordImpl: store, warn: (l) => said.push(l) })).ok, true);
  assert.deepEqual([tries, said], [[['set_size_lines', 'set_size_captured'], ['set_size_captured'], []], ["cars has no set_size_lines, set_size_captured yet (bash rational-trains/quality/setup.sh --tables adds them): PR #9701's row went without them"]]);
});

test('#989 claude-pr.mjs holds --effort and --model to the list', () => {
  for (const [args, flag] of [[['--effort', 'High'], 'effort'], [['--effort=-m'], 'effort'], [['--model', 'opus 5'], 'model']]) {
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'cloud-reviewer/claude-pr.mjs'), '--pr', '1', ...args], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`claude-pr: --${flag} is `), r.stderr);
    assert.match(r.stderr, /claude-pr: no review ran \(exit 1\)\n$/);
  }
});

test('#989 the rule is written where it is read', { skip: notHeld('CLAUDE.md') }, async () => {
  const lanes = read('docs/designs/train-lanes.md');
  const seven = lanes.slice(lanes.indexOf('## 7. Heartbeat and watchdog'), lanes.indexOf('## 8. '));
  for (const words of ['### A car\'s settings live on the car, a train\'s models on the train (#989)', '**Decisions live in issues, configuration lives in files.**', '**The model is still never chosen per car, only per train.**', '**The precedence, written down.** The issue\'s line wins.', '**The plan table\'s `developer effort`\ncolumn is generated**', '**`GATE: STOP`**', '`carLines` and `trainLines`']) {
    assert.ok(seven.includes(words), `train-lanes.md §7: ${words}`);
  }
  const claude = loadInstructionSet(root, 'conductor').text /* a conductor's start: CLAUDE.md and its imports, and the instruction files it reads, #948, #1443 */;
  assert.match(claude, /\*\*Decisions live in issues, configuration lives in files\*\*/);
  assert.match(claude, /the model is never chosen per car, only per train/);
  assert.match(claude, /1\. Codex over the whole train, before any migration: `node\n {3}rational-trains\/cloud-reviewer\/codex-train\.mjs [^`]*`; DeepSeek beside\n {3}it, `deepseek-train\.mjs --train <train issue>`/);
  assert.match(claude, /close-out\*\* \(#467\), with DeepSeek beside it \(`deepseek-train\.mjs`/);
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) {
    const text = read(file);
    assert.match(text, /<!-- Optional \(#989\): this train's models[\s\S]*\*\*Developer model:\*\* claude-opus-5-6\n\*\*Conductor model:\*\* claude-opus-5-6[\s\S]*?-->/, `${file}: the train's lines, in a comment`);
    assert.deepEqual(trainLines(text, 1), { set: {}, refused: [] }, `${file}: copied as it is, it sets no model`);
    assert.deepEqual(carLines(text, 1), { set: {}, refused: [] }, `${file}: and no car setting`);
    assert.match(text, /\*\*A value the allowlist refuses is `GATE: STOP`, exit 3\*\*/, `${file}: the gate's STOP`);
    assert.match(text, /\*\*Unless the car's issue names another level:\*\* its own `\*\*Developer effort:\*\*` line \(#989\)/, `${file}: the Models section`);
  }
  assert.match(read('.github/ISSUE_TEMPLATE/train-close-out.md'), /Each developer's effort\n {4}and model come first from `v_cars` \(#989\)/);
  assert.match(read(`${systemPrefix()}train/gate.sh`), /settings_args=\(--car "\$car"/);
  const usage = await main(['--table', '--car', '1']);
  assert.equal(usage.code, EXIT.usage);
  const cli = spawnSync(process.execPath, [SETTINGS, '--post', '--car', '1'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(cli.status, EXIT.usage, cli.stdout + cli.stderr);
});

test('#1705: RT_CLOSEOUT_REVIEWERS, claude by default (#185); a bad list refused with its file and line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-closeout-'));
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
    const load = () => loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, systemFile: SYSTEM_FILE, probes: NONE });
    assert.equal(load().get('RT_CLOSEOUT_REVIEWERS'), 'claude', "a new installation's default (#185)");
    const product = path.join(dir, PRODUCT_FILE);
    fs.writeFileSync(product, 'RT_CLOSEOUT_REVIEWERS=codex\n');
    assert.equal(load().get('closeoutReviewers'), 'codex', "a product's file sets its own");
    for (const bad of [',', 'codex,', 'codex,gemini', 'codex,codex', 'Codex']) {
      fs.writeFileSync(product, `# the close-out\nRT_CLOSEOUT_REVIEWERS=${bad}\n`);
      assert.throws(() => load().get('closeoutReviewers'), (e) => e instanceof ConfigError && e.message.startsWith(`${product}, line 2: `) && e.message.includes("is not a list of the close-out's reviewers: codex, deepseek"), bad);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
