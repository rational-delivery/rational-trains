import { REPO } from '../../lib/test-names.mjs';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { defaultsOf, startCheck } from '../../train/settings.mjs';
import { git, localInstall, stubCalls } from './lib/local-install.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const at = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const [CAR, TRAIN, VERSION, MODEL] = [9750, 9751, '0.7.43', 'gpt-6.2-codex'];
const ID = `${CAR}-a1b2c3`;
const TRAIN_BODY = `**Version:** ${VERSION}\n**Developer executor:** codex\n**Developer model:** ${MODEL}`;
const CAR_BODY = `**Developer effort:** high\n\nThe smoke's car.\n\n## Done when\n\n- [ ] [${ID}] the stand-in's change is tested`;
const TITLE = 'Smoke car on the stand-in executor';
const EDITED = '2026-11-28T09:00:00Z';
const USAGE = { input_tokens: 12_000, cached_input_tokens: 8_000, output_tokens: 900 };
const RATES = { [MODEL]: { input: 1.25, cached_input: 0.125, output: 10 } };

const install = localInstall('rt-1750-', { env: { RT_EXECUTION: null, RT_EXECUTION_MODEL: null } });
const { root, home, box, rows } = install;
const STUBS = path.join(root, 'bin');
const FORBIDDEN = path.join(root, 'forbidden-calls');
const ENV = { PATH: `${STUBS}${path.delimiter}${install.env.PATH}`, SMOKE_FORGE: path.join(root, 'forge.json'), GH_TOKEN: 'never-passed' };
const primary = path.join(root, 'primary');

const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [turnFile, answer] = process.argv.slice(2);
const input = JSON.parse(fs.readFileSync(turnFile, 'utf8'));
fs.readFileSync(0, 'utf8');
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
write('changelog.d/${CAR}.md', '**Change:** feature\\n\\n- the smoke car\\n');
write('lib/smoke.mjs', 'export const smoke = 1;\\n');
write('ci/test/smoke.test.mjs', "// protects: [${ID}] the stand-in's change\\n");
write(turnFile.replace(/json$/, 'seen'), JSON.stringify({ input, env: process.env }));
process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: ${JSON.stringify(USAGE)} }) + '\\n');
fs.writeFileSync(answer, '\`\`\`json\\n' + JSON.stringify({ status: 'done', commit: 'feat(#${CAR}): the smoke car', summary: 'the stand-in change', fixed: [], refused: [], block: null }) + '\\n\`\`\`\\n');
`;

// The forge, the issue, the reviews and their verdicts stood in: every other step is lane-exec.mjs's own.
const FORGE = `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { main } from '${at('train/lane-exec.mjs')}';
import { checkReviews } from '${at('train/queue-reviews.mjs')}';
import { recordCar } from '${at('cloud-reviewer/car-report.mjs')}';
import { syncPr } from '${at('quality/sync.mjs')}';
const s = JSON.parse(fs.readFileSync(process.env.SMOKE_FORGE, 'utf8'));
const calls = [];
let pr = null;
const rounds = [];
let head = null;
const headOf = (dir) => execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const gh = (args) => {
  calls.push(args);
  if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify(pr ? [{ number: pr.number }] : []);
  if (args[0] !== 'pr' || args[1] !== 'create') throw new Error('the stand-in forge has no answer for gh ' + args.join(' '));
  const of = (flag) => args[args.indexOf(flag) + 1];
  pr = { number: s.pr, base: of('--base'), branch: of('--head'), title: of('--title'), at: new Date().toISOString() };
  return 'https://github.com/' + s.repo + '/pull/' + s.pr + '\\n';
};
const issue = { number: s.car, url: 'https://github.com/' + s.repo + '/issues/' + s.car, createdAt: s.at, body: s.carBody, parent: { number: s.train, body: s.trainBody } };
const graph = (args) => {
  calls.push(args.slice(0, 2));
  if (args[0] === 'repo') return { owner: { login: s.repo.split('/')[0] }, name: s.repo.split('/')[1] };
  return { data: { repository: { pullRequest: { number: pr.number, title: pr.title, state: 'OPEN', url: 'https://github.com/' + s.repo + '/pull/' + pr.number, createdAt: pr.at, mergedAt: null,
    headRefName: pr.branch, headRefOid: head, baseRefName: pr.base, mergeCommit: null, closingIssuesReferences: { nodes: [issue] }, commits: { nodes: [] } } } } };
};
const steps = {
  gh,
  review: async ({ effort, worktree }) => void rounds.push({ head: headOf(worktree), recordedAt: new Date().toISOString(), sonnet: { ran: true, gate: 'PASS', model: 'claude-sonnet-5-5', effort, kept: 0, real: 0 }, findings: [], known: [], authors: [] }),
  report: async ({ pr: n, worktree }) => {
    head = headOf(worktree);
    return recordCar(n, { rounds }, { syncImpl: (p, o) => syncPr(p, { ...o, gh: graph }) });
  },
  verify: async () => null,
  rounds: () => rounds,
  holds: (o) => checkReviews({ ...o, load: async () => ({ rounds, file: s.roundsFile }), evidence: async () => null }),
};
process.exitCode = await main(process.argv.slice(2), { repo: s.primary, issue: () => ({ title: s.title, body: s.carBody, text: s.carBody, labels: ['rational-trains'] }), steps });
fs.writeFileSync(s.calls, JSON.stringify(calls));
`;

const STATION = `import { ingestInputs } from '${at('train/ingest.mjs')}';
import { doneValues } from '${at('train/done-ids.mjs')}';
import { defaultsOf, effectiveValues } from '${at('train/settings.mjs')}';
const inherited = defaultsOf({ developerEffort: 'high', subagentModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const models = effectiveValues('train', { issue: ${TRAIN}, body: ${JSON.stringify(TRAIN_BODY)}, inherited });
const { written } = await ingestInputs({ read: () => [{ train: ${TRAIN}, models, cars: [{ issue: ${CAR}, lines: doneValues(${JSON.stringify(CAR_BODY)}, ${CAR}, '${EDITED}') }] }] });
console.log(JSON.stringify(written.length));
`;

/** @type {{ gate: string, code: number | null, out: string, err: string, result: any, worktree: string }} */
let lane;

before(async () => {
  fs.mkdirSync(STUBS, { recursive: true });
  for (const name of ['codex', 'claude']) fs.writeFileSync(path.join(STUBS, name), `#!/bin/sh\necho "${name} $*" >> "${FORBIDDEN}"\nexit 1\n`, { mode: 0o755 });
  // The Done-when check reads the car's body revision (#1838, #2911): its one gh answer, every other gh call forbidden.
  fs.writeFileSync(path.join(STUBS, 'gh'), `#!/bin/sh\nif [ "$*" = "issue view ${CAR} --repo ${REPO} --json updatedAt,url" ]; then echo '${JSON.stringify({ updatedAt: EDITED, url: `https://github.com/${REPO}/issues/${CAR}` })}'; exit 0; fi\necho "gh $*" >> "${FORBIDDEN}"\nexit 1\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(home, '.config'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'codex-rates.json'), JSON.stringify(RATES));
  fs.mkdirSync(path.join(primary, 'ci'), { recursive: true });
  fs.writeFileSync(path.join(primary, 'ci', 'cloud-test.sh'), 'echo "ok 1 - the stand-in suite"\n');
  fs.writeFileSync(path.join(primary, '.gitignore'), 'node_modules/\n');
  git(primary, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(primary, 'config', k, v);
  git(primary, 'add', '-A');
  git(primary, 'commit', '-q', '-m', 'the product');
  git(root, 'init', '-q', '--bare', 'origin.git');
  git(primary, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
  git(primary, 'push', '-q', 'origin', `main:train/${VERSION}`);
  fs.writeFileSync(path.join(root, 'stand-in.mjs'), STAND_IN);
  fs.writeFileSync(path.join(root, 'forge.mjs'), FORGE);
  const forge = { repo: REPO, car: CAR, train: TRAIN, pr: 99750, title: TITLE, carBody: CAR_BODY, trainBody: TRAIN_BODY, at: '2026-11-28T08:00:00Z', primary, roundsFile: path.join(root, 'rounds.json'), calls: path.join(root, 'forge-calls.json') };
  fs.writeFileSync(ENV.SMOKE_FORGE, JSON.stringify(forge));

  assert.equal(await install.script(root, STATION, ENV), 6, "the station's tick journals the train's lines, the car's Done-when IDs and their revision");
  const defaults = defaultsOf({ developerEffort: 'high', subagentModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
  const gate = startCheck({ car: CAR, train: TRAIN, carBody: CAR_BODY, trainBody: TRAIN_BODY, defaults, env: { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5' } });
  assert.equal(gate.code, 0, gate.lines.join('\n'));
  const command = /starts in place of an Agent call: (.*?); its lane reviews/.exec(gate.lines[2])?.[1] ?? '';
  const words = command.replaceAll('<scratchpad>', root).split(' ');
  const cut = words.indexOf('--executor');
  assert.deepEqual(words.slice(cut, cut + 2), ['--executor', 'codex']);
  words.splice(cut, 2, '--executor', 'command', '--command', path.join(root, 'stand-in.mjs'));
  words[words.indexOf('train/lane-exec.mjs')] = path.join(root, 'forge.mjs');
  const body = words[words.indexOf('--body') + 1];
  fs.mkdirSync(path.dirname(body), { recursive: true });
  fs.writeFileSync(body, `settings: train #${TRAIN}: developer executor codex\n`);
  assert.equal(words[0], 'node');
  const ran = await install.node(ROOT, words.slice(1), ENV);
  lane = { gate: command, ...ran, result: JSON.parse(ran.out.trim().split('\n').at(-1) ?? 'null'), worktree: path.join(root, `smoke-wt-${CAR}`) };
});

// protects: [1750-bf7ccb] a Codex train's car that never reaches Ready on the driver, or reaches it with no identity, no cost or no hand-back journalled
test('[1750-bf7ccb] the gate\'s driver command starts the car through lane-run.mjs and lane-exec.mjs to car-result.mjs --status ready, its identity and cost journalled', async () => {
  assert.match(lane.gate, new RegExp(`^node train/lane-run\\.mjs --lane --car ${CAR} -- node train/lane-exec\\.mjs --car ${CAR} --train ${TRAIN} --base origin/train/${VERSION.replaceAll('.', '\\.')} --executor codex --model ${MODEL} --effort high --body `));
  assert.equal(lane.code, 0, `${lane.out}${lane.err}`);
  assert.match(lane.err, new RegExp(`lane-run: car #${CAR}'s lane runs as group \\d+, with no step deadline`));
  const { result } = lane;
  assert.deepEqual([result.status, result.block, result.pr, result.turns], ['ready', null, 99750, [1]]);
  const execution = result.execution;
  assert.match(execution, /^command:[0-9a-f-]{36}$/, 'the driver names the run when the conductor gives none');
  assert.equal(git(lane.worktree, 'branch', '--show-current'), 'feat/9750-smoke-car-on-the-stand');
  assert.equal(git(path.join(root, 'origin.git'), 'rev-parse', 'feat/9750-smoke-car-on-the-stand'), result.head, 'pushed by the driver');
  const seen = JSON.parse(fs.readFileSync(path.join(lane.worktree, 'node_modules/.lane/turn-1.seen'), 'utf8'));
  assert.deepEqual([seen.env.RT_EXECUTION, seen.env.RT_EXECUTION_MODEL, 'GH_TOKEN' in seen.env, seen.input.brief], [execution, MODEL, false, `settings: train #${TRAIN}: developer executor codex\n`]);

  const authors = await install.script(root, `import { authorsOf } from '${at('lib/execution-identity.mjs')}';\nconsole.log(JSON.stringify(authorsOf(${CAR})));`, ENV);
  assert.deepEqual(authors.map((a) => [a.id, a.host, a.model, a.role]), [[execution, 'command', MODEL, 'developer']]);
  const turns = rows(`SELECT execution, turn, executor, outcome, pr, train_issue, model, effort, tokens_input, tokens_cached, tokens_output, cost_usd, billing FROM turn_usage WHERE car_issue = ${CAR}`);
  assert.deepEqual(turns, [{ execution, turn: 1, executor: 'command', outcome: 'done', pr: null, train_issue: TRAIN, model: MODEL, effort: 'high', tokens_input: 12_000, tokens_cached: 8_000, tokens_output: 900, cost_usd: 0.015, billing: 'none' }]);

  const handBacks = fs.readdirSync(box).filter((f) => f.startsWith('car-result.'));
  assert.equal(handBacks.length, 1, lane.result.handBack);
  const file = JSON.parse(fs.readFileSync(path.join(box, handBacks[0]), 'utf8'));
  assert.deepEqual([file.subject.car, file.subject.pr, file.subject.head], [CAR, 99750, result.head]);
  assert.deepEqual(file.rows.car_events.map((r) => [r.stage, r.detail, r.branch]), [['handed_back', 'ready', 'feat/9750-smoke-car-on-the-stand']]);
  const forge = JSON.parse(fs.readFileSync(path.join(root, 'forge-calls.json'), 'utf8'));
  const create = forge.find((a) => a[1] === 'create');
  assert.deepEqual([create[create.indexOf('--base') + 1], create[create.indexOf('--title') + 1]], [`train/${VERSION}`, `${TITLE} (#${CAR})`]);
  assert.deepEqual(stubCalls(FORBIDDEN), [], 'no gh, Codex or Claude is started: the command executor and the stand-in forge only');
});

// protects: [1750-d68390] a car run on another executor missing from the Quality history, or shown under Claude's column
test('[1750-d68390] the Quality history shows the car under its executor, the train\'s Codex column', async () => {
  const cars = rows(`SELECT pr, car_issue, train_issue, set_developer_executor FROM cars WHERE car_issue = ${CAR}`);
  assert.deepEqual(cars.at(-1), { pr: 99750, car_issue: CAR, train_issue: TRAIN, set_developer_executor: 'codex' });
  const plan = rows(`SELECT input, value FROM train_inputs WHERE train_issue = ${TRAIN} AND input = 'plan:developer_executor'`);
  assert.deepEqual(plan, [{ input: 'plan:developer_executor', value: 'codex' }]);
  const history = await install.node(ROOT, ['quality/history.mjs'], ENV);
  assert.equal(history.code, 0, history.err);
  const section = history.out.slice(history.out.indexOf('## Lanes, by executor'));
  const table = section.split('\n').filter((l) => l.startsWith('|'));
  assert.match(table[0], new RegExp(`^\\| measure \\| \\[#${TRAIN}\\]\\([^)]*\\) Claude \\| \\[#${TRAIN}\\]\\([^)]*\\) Codex \\|$`));
  assert.equal(table[2], '| cars | 0 | 1 |');
  assert.equal(table[3].split(' | ').at(-1), '1.0 |', "the car's one review round, in the Codex column");
});
