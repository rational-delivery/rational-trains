// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pollUntil, running } from '../../lib/supervise.mjs';
import { trainRoles } from '../../train/conductor-start.mjs';
import { conductorCommand } from '../../train/dispatch.mjs';
import { valuesOf } from '../../train/ingest.mjs';
import { bounded, laneFile, main as laneExec } from '../../train/lane-exec.mjs';
import { main as laneRun, parseRun } from '../../train/lane-run.mjs';
import { laneGroups, laneStop } from '../../train/lane-stop.mjs';
import { CODEX_DEFAULT, defaultsOf, driverCommand, effectiveValues, EXIT, refusalText, startCheck, trainLines } from '../../train/settings.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LANE_RUN = path.join(ROOT, 'train/lane-run.mjs');
const DEFAULTS = defaultsOf({ developerEffort: 'high', subagentModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const ROLES = { conductorModel: 'claude-opus-5-5', conductorEffort: 'high', subagentModel: 'claude-opus-5-5', developerEffort: 'high' };
const ENV = { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5' };
const CODEX_TRAIN = '**Version:** 0.7.43\n**Developer executor:** codex';
const gate = (trainBody, carBody = '**Developer effort:** high') => startCheck({ car: 1736, train: 1751, carBody, trainBody, defaults: DEFAULTS, env: ENV });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1736-'));
const recordIn = async (/** @type {string} */ registry) => (await pollUntil(() => (fs.existsSync(registry) && fs.readdirSync(registry)[0]) || null, { timeoutMs: 8000, everyMs: 20 })).value;
const pidIn = async (/** @type {string} */ file) => Number((await pollUntil(() => (fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim()) || null, { timeoutMs: 8000, everyMs: 20 })).value);
const gone = async (/** @type {number} */ pid) => (await pollUntil(() => (running(pid) ? null : true), { timeoutMs: 8000, everyMs: 50 })).timedOut === false;

// protects: [1736-a9a8cb] a train's executor line ignored, a bad one started on a default, or never recorded with the go
test('[1736-a9a8cb] settings.mjs reads **Developer executor:** (claude without it), refuses any other, and the station journals it with the go', () => {
  assert.deepEqual(trainLines(CODEX_TRAIN, 1751), { set: { developerExecutor: 'codex' }, refused: [] });
  assert.deepEqual(trainLines('', 1751), { set: {}, refused: [] });
  const bad = gate('**Developer executor:** gemini');
  assert.equal(bad.code, EXIT.stop);
  assert.match(bad.lines[0], /^settings: REFUSED #1751's \*\*Developer executor:\*\* line says `gemini`, which is not allowed: it takes claude or codex/);

  const plan = (body) => Object.fromEntries(valuesOf([{ train: 1751, models: effectiveValues('train', { issue: 1751, body, inherited: DEFAULTS }) }]).map((v) => [v.input, v.value]));
  assert.deepEqual(plan(CODEX_TRAIN), { 'plan:developer_model': CODEX_DEFAULT, 'plan:conductor_model': 'claude-opus-5-5', 'plan:developer_executor': 'codex' });
  assert.deepEqual(plan('**Developer model:** gpt-6.2-codex\n**Developer executor:** codex')['plan:developer_model'], 'gpt-6.2-codex');
  assert.deepEqual(plan(''), { 'plan:developer_model': 'claude-opus-5-5', 'plan:conductor_model': 'claude-opus-5-5', 'plan:developer_executor': 'claude' });
});

// protects: [1736-a9a8cb] a Codex car started on a Claude model or effort, or held by the Claude subagents' model check
test('[1736-a9a8cb] a Codex developer takes its model and effort through its own adapter, omitted or given, or a clear refusal', () => {
  const omitted = gate(CODEX_TRAIN);
  assert.equal(omitted.code, EXIT.go, omitted.lines.join('\n'));
  assert.equal(omitted.lines[1], "settings: train #1751: developer model CODEX_MODEL (codex default), conductor model claude-opus-5-5 (default), developer executor codex (#1751's line)");
  assert.doesNotMatch(omitted.lines[2], /--model/, "no model of its own: the driver's CODEX_MODEL, never a copy of it");

  const given = gate(`${CODEX_TRAIN}\n**Developer model:** gpt-6.2-codex`);
  assert.equal(given.code, EXIT.go, 'the Claude subagents keep their own model: no CLAUDE_CODE_SUBAGENT_MODEL check for a Codex line');
  assert.match(given.lines[2], / --model gpt-6\.2-codex --effort high /);

  const claudeModel = gate(`${CODEX_TRAIN}\n**Developer model:** claude-sonnet-5-5`);
  assert.equal(claudeModel.code, EXIT.stop);
  assert.match(claudeModel.lines[0], /line says `claude-sonnet-5-5`, which is not allowed: it takes a Codex model.*a Claude model runs no Codex developer/);

  assert.equal(gate(CODEX_TRAIN, '**Developer effort:** max').code, EXIT.stop);
  assert.match(gate(CODEX_TRAIN, '**Developer effort:** max').lines[0], /#1736's \*\*Developer effort:\*\* line says `max`.*low, medium, high, xhigh: the levels codex takes/);
  const byDefault = startCheck({ car: 1736, train: 1751, carBody: '', trainBody: CODEX_TRAIN, defaults: { ...DEFAULTS, developerEffort: 'max' }, env: ENV });
  assert.equal(byDefault.code, EXIT.stop);
  assert.match(byDefault.lines[0], /#1736 has no \*\*Developer effort:\*\* line, and the developers' default `max` is none of low, medium, high, xhigh/);

  const codex = trainRoles({ roles: ROLES }, CODEX_TRAIN, 1751);
  assert.deepEqual(codex, { roles: { ...ROLES, from: {}, account: null, developerExecutor: 'codex', developerModel: CODEX_DEFAULT }, refused: [] });
  const named = trainRoles({ roles: ROLES }, `${CODEX_TRAIN}\n**Developer model:** gpt-6.2-codex`, 1751).roles;
  assert.deepEqual([named.subagentModel, named.developerModel, named.from], ['claude-opus-5-5', 'gpt-6.2-codex', { developerModel: 1751 }]);
  assert.match(refusalText(trainRoles({ roles: ROLES }, `${CODEX_TRAIN}\n**Developer model:** opus`, 1751).refused[0]), /a Claude model runs no Codex developer/);
});

// protects: [1736-e9e023] a Codex car started by an Agent call, its driver given no brief, or its conductor's subagents moved to Codex's model
test('[1736-e9e023] with codex, the gate prints the driver under lane-run.mjs --lane and the conductor is told to start it in place of an Agent call', () => {
  const start = gate(CODEX_TRAIN).lines[2];
  const command = driverCommand({ car: 1736, train: 1751, version: '0.7.43', model: CODEX_DEFAULT, effort: 'high' });
  assert.ok(start.startsWith(`settings: the driver for #1736 starts in place of an Agent call: ${command}; its lane reviews with claude-pr.mjs --effort `), start);
  assert.match(command, /lane-run\.mjs --lane --car 1736 -- node \S*train\/lane-exec\.mjs --car 1736 --train 1751 --base origin\/train\/0\.7\.43 --executor codex --effort high --body <scratchpad>\/lanes\/1736\/body\.md --scratch <scratchpad>\/lanes\/1736\/work$/);
  assert.equal(parseRun(command.split(' ').slice(2)).lane, true);
  assert.match(gate('**Version:** 0.7.43. The release.\n**Developer executor:** codex').lines[2], / --base origin\/train\/0\.7\.43 --executor/, "the template's full stop is no part of the branch");

  const { roles } = trainRoles({ roles: ROLES }, CODEX_TRAIN, 1751);
  const args = conductorCommand({ checkout: '/x', claude: 'claude', roles }, 1751, '🟢', roles);
  assert.ok(args.includes('CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-5'), 'the conductor keeps its Claude subagents');
  const said = args.at(-1);
  assert.match(said, /#1751 has the line \*\*Developer executor:\*\* codex, so the developer of each car is the driver \S*train\/lane-exec\.mjs running Codex on the default model of the driver \(CODEX_MODEL\), not a subagent/);
  assert.match(said, /in place of the Agent call, start the command the last settings line of the gate prints, with run_in_background: node \S*train\/lane-run\.mjs --lane --car <car> -- /);
  assert.doesNotMatch(said, /'/, 'no apostrophe for the dry run to mangle');
});

// protects: [1736-e9e023] the conductor's lane brief body lost on its way to the driver, or one holding a credential handed to the executor
test('[1736-e9e023] lane-exec.mjs --body puts the brief\'s body into the turn file, and refuses a body that holds a secret', async () => {
  const dir = tmp();
  try {
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(worktree);
    const standIn = path.join(dir, 'stand-in.mjs');
    fs.writeFileSync(standIn, "import fs from 'node:fs';\nconst [, answer] = process.argv.slice(2);\nfs.readFileSync(0, 'utf8');\nfs.writeFileSync(answer, '{\"status\":\"done\",\"commit\":\"feat(#1736): x\"}');\n");
    const body = path.join(dir, 'body.md');
    const run = async () => {
      const printed = [];
      const code = await laneExec(['--turn', '--car', '1736', '--worktree', worktree, '--base', 'origin/train/0.7.43', '--executor', 'command', '--command', standIn, '--execution', 'command:test-1736', '--body', body], { env: { ...process.env, RT_QUALITY_OFF: '1' }, issue: () => ({ title: 'x', body: '**Developer effort:** high', text: 'fenced', labels: ['rational-trains'] }), branch: () => 'feat/1736-x', out: (s) => printed.push(s), write: async () => ({ ok: true }), rates: {} });
      return { code, result: JSON.parse(printed.join('')) };
    };
    fs.writeFileSync(body, 'settings: train #1751: developer executor codex\nOther lanes: #1740.\n');
    const ok = await run();
    assert.equal(ok.code, 0, JSON.stringify(ok.result));
    assert.equal(JSON.parse(fs.readFileSync(laneFile(worktree, 1), 'utf8')).brief, 'settings: train #1751: developer executor codex\nOther lanes: #1740.\n');

    fs.rmSync(laneFile(worktree, 1));
    fs.writeFileSync(body, `GH_TOKEN=ghp_${'a'.repeat(36)}\n`);
    const refused = await run();
    assert.equal(refused.code, 2);
    assert.match(refused.result.block, /^the brief's body holds a secret \(line 1: /);
    assert.equal(fs.existsSync(laneFile(worktree, 1)), false, 'no turn ran');
    assert.deepEqual(bounded(1736, 'bash', ['ci/cloud-test.sh']), [process.execPath, [LANE_RUN, '--car', '1736', '--', 'bash', 'ci/cloud-test.sh']], 'the suite and each review keep their own step ceiling');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [1736-e9e023] a lane cut at one step ceiling though each step in it stayed under its own, or a step under a lane left unbounded
test('[1736-e9e023] lane-run.mjs --lane: registered, no deadline, its bounded steps past one ceiling together while each keeps its own', async () => {
  const dir = tmp();
  try {
    const registry = path.join(dir, 'lane');
    const overrun = path.join(dir, 'overrun');
    const env = { ...process.env, HOME: dir, RT_STEP_CEILING_MIN: '45' };
    const steps = `for i in 1 2 3; do "${process.execPath}" "${LANE_RUN}" --car 4736 --timeout 3s -- sleep 0.5 || exit 9; done; "${process.execPath}" "${LANE_RUN}" --car 4736 --timeout 0.4s -- sleep 5; echo $? > "${overrun}"`;
    const notices = [];
    const started = Date.now();
    const lane = laneRun(['--lane', '--car', '4736', '--', 'sh', '-c', steps], { env, registry, stdio: 'ignore', ceilingMs: 1000, notice: (n) => notices.push(n) });
    const name = await recordIn(registry);
    const record = JSON.parse(fs.readFileSync(path.join(registry, String(name)), 'utf8'));
    assert.deepEqual([record.owner, record.deadline], ['car:4736', null]);
    assert.deepEqual(laneGroups({ registry }).map((g) => [g.car, g.ceilingMinutes, g.overdue]), [[4736, null, false]]);
    assert.equal(await lane, 0);
    assert.ok(Date.now() - started > 1000, 'the lane ran past one ceiling');
    assert.equal(fs.readFileSync(overrun, 'utf8').trim(), '124', 'a step under the lane stops at its own deadline');
    assert.deepEqual(notices, []);

    const step = await laneRun(['--car', '4736', '--', 'sh', '-c', steps.replace(`echo $? > "${overrun}"`, 'true')], { env, registry, stdio: 'ignore', ceilingMs: 1000, notice: () => null });
    assert.equal(step, 124, 'the same work as one step stops at its ceiling');
    assert.match(parseRun(['--lane', '--timeout', '1m', '--car', '1', '--', 'x']), /no --timeout/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [1736-e9e023] a stopped lane whose turn or test runs on under its own lane-run.mjs
test('[1736-e9e023] lane-stop.mjs stops a lane with every step group under it', async () => {
  const dir = tmp();
  try {
    const registry = path.join(dir, 'lane');
    const sleeper = path.join(dir, 'sleeper');
    const env = { ...process.env, HOME: dir, RT_STEP_CEILING_MIN: '45' };
    const lane = laneRun(['--lane', '--car', '4737', '--', 'sh', '-c', `"${process.execPath}" "${LANE_RUN}" --car 4737 -- sh -c 'sleep 60 & echo $! > "${sleeper}"; wait'`], { env, registry, stdio: 'ignore', notice: () => null });
    const leader = Number(String(await recordIn(registry)).replace('.json', ''));
    const pid = await pidIn(sleeper);
    assert.ok(running(pid));
    assert.equal((await laneStop({ car: 4737, pid: leader, registry, graceMs: 300, tell: () => null })).exit, 0);
    await lane;
    assert.ok(await gone(pid), `the step's sleep ${pid} outlived its lane`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [1736-bc7f60] a Claude train, with the line or without, started any other way than before the executor line
test('[1736-bc7f60] with claude or no line, the gate, the roles and the conductor start a lane as before', () => {
  const none = gate('**Version:** 0.7.43');
  const claude = gate('**Version:** 0.7.43\n**Developer executor:** claude');
  assert.equal(none.code, EXIT.go);
  assert.equal(none.lines[1], 'settings: train #1751: developer model claude-opus-5-5 (default), conductor model claude-opus-5-5 (default)');
  assert.equal(claude.lines[1], `${none.lines[1]}, developer executor claude (#1751's line)`);
  for (const r of [none, claude]) assert.match(r.lines[2], /^settings: the Agent call for #1736 passes effort: "high"; its lane reviews with claude-pr\.mjs/);
  assert.equal(gate('**Developer executor:** claude\n**Developer model:** claude-sonnet-5-5').code, EXIT.stop, "a Claude train's model line still has to reach the subagents");

  const before = trainRoles({ roles: ROLES }, '', 1751);
  assert.deepEqual(before, { roles: { ...ROLES, from: {}, account: null }, refused: [] });
  assert.deepEqual(trainRoles({ roles: ROLES }, '**Developer executor:** claude', 1751), before);
  const asBefore = conductorCommand({ checkout: '/x', claude: 'claude', roles: ROLES }, 1751, '🟢', ROLES);
  assert.deepEqual(conductorCommand({ checkout: '/x', claude: 'claude', roles: before.roles }, 1751, '🟢', before.roles), asBefore);
  assert.match(asBefore.at(-1), /The developer of each car is a subagent \(the Agent tool, isolation: "worktree"\)/);
  assert.doesNotMatch(asBefore.at(-1), /Developer executor|lane-exec/);
});
