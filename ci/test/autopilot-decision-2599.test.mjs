import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, loadSettings, parseEnvFile, PRODUCT_FILE, SYSTEM_FILE } from '../../lib/settings.mjs';
import { autopilotLine, autopilotState } from '../../train/autopilot.mjs';
import { checkDeployment } from '../../train/deployment.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { checkTripwire } from '../../train/tripwire.mjs';
import { pathTrips, predictTrips, scopeValue } from '../../train/tripwire-scope.mjs';
import { leftIn } from '../../train/setup/rehearsal-repos.mjs';
import { step } from '../../train/setup/steps/40-product.mjs';
import { main, quickAsks } from '../../train/setup/wizard.mjs';
import { end } from '../../train/update-run.mjs';

const TODAY = () => new Date().toISOString().slice(0, 10);
const ASK = 'train/setup/wizard.mjs --only product';
const SOFT = 'RT_OWNERS=example-owner\nRT_AUTOPILOT=soft # as it came\nRT_QA_DIR=none\n';
const DECIDED = 'RT_AUTOPILOT=soft\nRT_AUTOPILOT_DECIDED=soft 2026-12-01\n';

/** A scratch product after bootstrap, its product file `conf`. @param {import('node:test').TestContext} t @param {string} [conf] */
function product(t, conf = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-2599-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = { 'package.json': '{ "name": "shop" }', 'package-lock.json': '{}', VERSION: '0.0.0\n', 'CHANGELOG.md': '# Changelog\n\n<!-- new entries go directly below this line -->\n', [PRODUCT_FILE]: conf };
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
  return dir;
}

/** @param {string} root @param {{ env?: Record<string, string>, localDir?: string | null }} [o] */
const settingsAt = (root, { env = {}, localDir = null } = {}) => loadSettings({ env, root: null, localDir, repoRoot: root });
const conf = (/** @type {string} */ root) => fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8');
const kept = (/** @type {string} */ root) => parseEnvFile(conf(root), PRODUCT_FILE);

/** The product step, as the wizard runs it, alone or before `more`. @param {string} root @param {string[]} [args] @param {Record<string, string> | null} [answers] @param {{ more?: import('../../train/setup/wizard.mjs').Step[], over?: Record<string, unknown> }} [o] over: the io's own */
async function wizard(root, args = [], answers = null, { more = [], over = {} } = {}) {
  /** @type {string[]} */
  const said = [];
  const file = path.join(root, 'answers.json');
  if (answers) fs.writeFileSync(file, JSON.stringify(answers));
  const io = /** @type {any} */ ({ root, home: path.join(root, 'home'), env: {}, dryRun: false, tty: false, run: () => ({ status: 0, stdout: '', stderr: '' }), gh: () => assert.fail('gh was asked'), say: (/** @type {string} */ l) => said.push(l), ask: async () => false, settings: () => settingsAt(root), ...over });
  const status = await main([...(more.length ? [] : ['--only', 'product']), ...args, ...(answers ? ['--answers', file] : [])], { io, steps: [step, ...more] });
  return { status, text: said.join('\n'), last: String(said.filter((l) => /^(?:✅|⚠️|❌)/.test(l)).at(-1)) };
}

/** The plan's question on the mode, undefined where it is not asked. @param {string} root @param {string[]} [args] */
async function asked(root, args = []) {
  const [plan] = JSON.parse((await wizard(root, ['--plan', '--json', ...args])).text).steps;
  return { q: plan.questions.find((/** @type {any} */ q) => q.name === 'product.RT_AUTOPILOT'), settled: (plan.settled ?? []).find((/** @type {any} */ s) => s.name === 'product.RT_AUTOPILOT')?.by };
}

// protects: a new installation whose owner is never asked how far its trains run, or whose quick start takes full for them
test('[2599-05616e] with no RT_AUTOPILOT line the plan asks product.RT_AUTOPILOT, full by default, a consent question; a quick start asks it too', async (t) => {
  const root = product(t);
  for (const args of [[], ['--quick']]) {
    const { q } = await asked(root, args);
    assert.deepEqual([q?.default, q?.choices, q?.current], ['full', ['soft', 'full'], undefined], args.join());
    assert.match(q.text, /full, the default: Rational Trains runs as a full-cycle ADLC, the AI Factory/);
    assert.match(q.why, /^full is in effect, the factory's default, .* nobody recorded choosing it$/);
  }
  const facts = { autopilot: autopilotState(settingsAt(root)), kept: {}, changelog: {}, tests: [], runnerLock: true };
  const q = step.questions(facts, { facts: {}, steps: [] }).find((x) => x.id === 'RT_AUTOPILOT');
  assert.ok(q?.consent && quickAsks(q));
});

// protects: an inherited soft carried forward unasked, or an answer that leaves the mode without the owner's record of it
test('[2599-52954c] an inherited soft with no recorded choice is asked, naming its file; full rewrites its line in place and records the day, soft keeps it and records it', async (t) => {
  const root = product(t, SOFT);
  const { q } = await asked(root);
  assert.equal(q?.why, `your product file (${PRODUCT_FILE}) says soft, and nobody recorded choosing it`);

  const dry = await wizard(root, ['--dry-run'], { 'product.RT_AUTOPILOT': 'full' });
  assert.equal(conf(root), SOFT, 'a dry run writes nothing');
  assert.match(dry.last, new RegExp(`^✅ autopilot: full \\(the project level, rational-trains\\.product\\.conf, line 2; .* the owner chose it on ${TODAY()}\\)`));

  const full = await wizard(root, [], { 'product.RT_AUTOPILOT': 'full' });
  assert.equal(full.status, 0, full.text);
  assert.match(full.text, /^kept as you set them: 2 lines of /m);
  assert.deepEqual([conf(root).split('\n')[1], kept(root).RT_AUTOPILOT_DECIDED], ['RT_AUTOPILOT=full # as it came', `full ${TODAY()}`]);
  assert.match(full.last, /^✅ autopilot: full /);
  assert.equal((await asked(root)).q, undefined, 'asked once');

  const other = product(t, SOFT);
  const soft = await wizard(other, [], { 'product.RT_AUTOPILOT': 'soft' });
  assert.deepEqual([soft.status, kept(other).RT_AUTOPILOT, kept(other).RT_AUTOPILOT_DECIDED], [0, 'soft', `soft ${TODAY()}`], soft.text);
  assert.match(soft.last, /^✅ autopilot: soft /);
});

// protects: a skipped prompt recorded as the owner's consent, or an inherited mode flipped in silence
test('[2599-e9950c] unanswered, neither key is written and the step ends with a ⚠️ line naming the mode and --only product', async (t) => {
  for (const [text, mode] of [[SOFT, 'soft'], ['', 'full']]) {
    const root = product(t, text);
    const r = await wizard(root, [], { 'product.RT_VERSION_LINE': '1.0' });
    assert.equal(r.status, 0, r.text);
    assert.deepEqual([kept(root).RT_AUTOPILOT, kept(root).RT_AUTOPILOT_DECIDED], [text ? 'soft' : undefined, undefined]);
    assert.equal(r.text.split('\n').find((l) => l.startsWith('⚠️ autopilot: ')), r.last);
    assert.ok(r.last.startsWith(`⚠️ autopilot: ${mode} (`) && r.last.includes('no owner decision recorded') && r.last.includes(ASK), r.last);
  }
});

// protects: an owner asked again after deciding, or a decision about another mode standing for the one in effect
test('[2599-589f1a] a recorded choice of the mode in effect settles the question; one of another mode is asked', async (t) => {
  const { q, settled } = await asked(product(t, DECIDED), ['--quick']);
  assert.deepEqual([q, settled], [undefined, 'RT_AUTOPILOT=soft, chosen on 2026-12-01']);
  const byDefault = await asked(product(t, 'RT_AUTOPILOT_DECIDED=full 2026-12-01\n'));
  assert.equal(byDefault.q, undefined, "the factory's default, chosen");
  const moved = product(t, 'RT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_AUTOPILOT=soft\n');
  assert.match((await asked(moved)).q?.why, /says soft, and the recorded choice, full 2026-12-01, names another mode$/);
  await wizard(moved, [], { 'product.RT_AUTOPILOT': 'soft' });
  assert.equal(conf(moved).split('\n')[0], `RT_AUTOPILOT_DECIDED='soft ${TODAY()}'`, 'the old choice rewritten in place');
});

// protects: an answer kept from an unfinished install deciding again, unasked, after the owner changed the line by hand
test('[2599-589f1a] an answer kept from an earlier run never decides: a line changed by hand since is asked, never flipped back', async (t) => {
  const unfinished = /** @type {import('../../train/setup/wizard.mjs').Step} */ ({ id: 'later', title: 'A step left open', detect: () => ({}), questions: () => [], apply: () => ({ lines: [{ mark: '❌', text: 'left open' }], status: 1 }) });
  const answers = { 'product.RT_AUTOPILOT': 'full' };
  /** Two unfinished runs of one answers file, the second's answer settled yet kept (S1, C1); then the line changed by hand. @param {(text: string) => string} byHand */
  const changed = async (byHand) => {
    const root = product(t, SOFT);
    for (const run of [1, 2]) assert.equal((await wizard(root, [], answers, { more: [unfinished] })).status, 1, `run ${run}`);
    assert.equal(kept(root).RT_AUTOPILOT, 'full');
    fs.writeFileSync(path.join(root, PRODUCT_FILE), byHand(conf(root)));
    return root;
  };
  const softened = (/** @type {string} */ text) => text.replace('RT_AUTOPILOT=full', 'RT_AUTOPILOT=soft');
  for (const byHand of [softened, () => SOFT]) {
    const root = await changed(byHand);
    const r = await wizard(root, [], null, { more: [unfinished] });
    assert.deepEqual([kept(root).RT_AUTOPILOT, r.text.includes('⚠️ autopilot: soft ')], ['soft', true], r.text);
  }
  const root = await changed(softened);
  const typed = ['', 'soft'];
  const talk = await wizard(root, [], null, { over: { tty: true, prompt: async () => typed.shift() ?? null, ask: async () => true } });
  assert.match(talk.text, /^❌ Enter does not answer this one: type soft or full$/m, talk.text);
  assert.deepEqual([typed, kept(root).RT_AUTOPILOT_DECIDED], [[], `soft ${TODAY()}`]);
});

// protects: an owner told a mode without where it came from or what it does, or a refused read shown as full
test('[2599-5026f1] autopilotLine names the mode, its level and file, the factory default and the effect on a fix car; a refused read is soft, its refusal said', (t) => {
  const line = (/** @type {string} */ text) => autopilotLine(autopilotState(settingsAt(product(t, text))));
  assert.equal(line(SOFT), "autopilot: soft (the project level, rational-trains.product.conf, line 2; the factory's default is full; no owner decision recorded): a fix car added after the go asks the owner's fresh go, and every trip is held unless the go expected it");
  assert.match(line(''), new RegExp(`^autopilot: full \\(the system level, ${path.basename(SYSTEM_FILE).replaceAll('.', '\\.')}, line \\d+; the factory's default is full; no owner decision recorded\\): a routine fix car added after the go rides with no fresh go while the cars added and moved out stay within half of those the go approved; `));
  assert.match(line('RT_AUTOPILOT_DECIDED=full 2026-12-01\n'), /; the owner chose it on 2026-12-01\): /);
  assert.match(line('RT_AUTOPILOT=soft\nRT_AUTOPILOT_DECIDED=full 2026-12-01\n'), /; the recorded decision, full 2026-12-01, names another mode\): /);

  const broken = autopilotState(settingsAt(product(t, 'RT_AUTOPILOT=yes\nRT_AUTOPILOT_DECIDED=soft 2026-12-01\n')));
  assert.deepEqual([broken.mode, broken.valid, broken.factory], ['soft', false, 'full']);
  assert.match(autopilotLine(broken), /^autopilot: soft \(its setting cannot be read, so the stricter mode holds until it can: .*is not soft or full: "yes"/);
  const env = autopilotState(settingsAt(product(t, DECIDED), { env: { RT_AUTOPILOT: 'soft' } }));
  assert.deepEqual([env.mode, env.valid], ['soft', false], 'a refused environment counts no choice');
});

// protects: a deployment check silent on an undecided mode, or one it turns red over a mode that still runs
test("[2599-9e6d59] the deployment check's item on the mode is ✅ with a valid choice and ⚠️, never ❌, without one", async (t) => {
  const none = () => {
    throw new Error('not read here');
  };
  const item = async (/** @type {string} */ text) => {
    const root = product(t, text);
    const io = /** @type {any} */ ({ env: { HOME: root, RT_PLATFORM_STANDIN: 'linux', RT_GCP_PROJECT: 'none' }, root, home: root, codeRoot: root, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: {}, run: () => null, gh: none, query: none, secret: none, token: none, permissions: none, httpStatus: async () => 0 });
    const { lines } = await checkDeployment(io);
    return String(lines.find((l) => l.includes('how far a train runs on its own (RT_AUTOPILOT)')));
  };
  assert.match(await item(DECIDED), /^ {2}✅ .*: autopilot: soft .* the owner chose it on 2026-12-01\)/);
  for (const text of [SOFT, '', 'RT_AUTOPILOT=soft\nRT_AUTOPILOT_DECIDED=full 2026-12-01\n']) {
    const line = await item(text);
    assert.ok(line.startsWith('  ⚠️ ') && line.includes(ASK), line);
  }
});

// protects: an upgraded deployment whose inherited soft is never put to its owner; a refusal's own words buried under it
test('[2599-19ab94] an update leaves an unrecorded mode for its owner with --only product, and says a recorded one under what it did', (t) => {
  const summary = (/** @type {string} */ text, code = 0) => {
    /** @type {string[]} */
    const said = [];
    const s = { from: '0.8.8', to: '0.8.9', actions: [], changed: [], did: ['the machine: activated'], left: [], teammates: [] };
    assert.equal(end(/** @type {any} */ ({ s, env: {}, base: product(t, `${text}RT_TEST_ONE=none\n`), atRoot: false, refresh: '', stepped: null, log: (/** @type {string} */ l) => said.push(l) }), code), code);
    const at = said.indexOf('What is left for you:');
    return { did: said.slice(said.indexOf('What it did:') + 1, at), left: said.slice(at + 1), text: said.join('\n') };
  };
  const open = summary(SOFT);
  assert.deepEqual([open.did, open.left.length], [['  the machine: activated'], 1]);
  assert.match(open.left[0], /^ {2}autopilot: soft \(the project level, .*`cd \S+ && node rational-trains\/train\/setup\/wizard\.mjs --only product`$/);
  assert.deepEqual(leftIn(open.text), [], "a rehearsal leaves the owner's choice out of what is left");
  const decided = summary(DECIDED);
  assert.match(decided.did[1], /^ {2}autopilot: soft .* the owner chose it on 2026-12-01\)/);
  assert.deepEqual(decided.left, ['  nothing']);
  assert.ok(!summary(SOFT, 3).text.includes('autopilot: '), 'a stopped update says its stop alone');
});

// protects: a go given with nobody told how far the train runs, or a train held over an unrecorded mode
test("[2599-0b9224] the make-up lint says the mode in The train, ℹ️ with a recorded choice and ⚠️ without, and never makes the train not ready", (t) => {
  const plan = { order: [], depends: new Map(), touches: {} };
  const lint = (/** @type {string | null} */ text) => {
    const r = lintMakeUp({ train: 900, head: { state: 'draft', stateWord: 'draft', kind: 'standard', shortName: 'Shop', manual: 'none', version: '0.8.9' }, whatsNew: { found: true, text: 'x' }, plan, cars: {}, files: [], vehicles: [], prs: [], check: { version: { main: '0.8.8' } }, ...(text == null ? {} : { autopilotState: JSON.parse(JSON.stringify(autopilotState(settingsAt(product(t, text))))) }) });
    return { errors: r.errors, item: r.sections.find((/** @type {any} */ s) => s.name === 'The train').items.find((/** @type {any} */ i) => i.text.startsWith('autopilot: ')) };
  };
  const [without, decided, open] = [lint(null), lint(DECIDED), lint(SOFT)];
  assert.equal(without.item, undefined);
  assert.equal(decided.item.level, 'info');
  assert.deepEqual([open.item.level, open.item.text.includes('ask the owner: `node ') && open.item.text.includes(ASK)], ['warn', true]);
  assert.deepEqual([decided.errors, open.errors], [without.errors, without.errors], 'a question, never a hold');
});

// protects: a machine recording a choice for the team, or a choice with no day read as one
test('[2599-f20fe7] RT_AUTOPILOT_DECIDED is refused in the environment, in a local file, and where it is no mode and day', (t) => {
  const refused = (/** @type {() => unknown} */ read, /** @type {RegExp} */ words) => assert.throws(read, (/** @type {any} */ e) => e instanceof ConfigError && words.test(e.message));
  refused(() => settingsAt(product(t), { env: { RT_AUTOPILOT_DECIDED: 'full 2026-12-01' } }).get('autopilotDecided'), /RT_AUTOPILOT_DECIDED is set in the environment, and it is a team's key/);
  const localDir = product(t);
  fs.writeFileSync(path.join(localDir, 'dispatch.env'), 'RT_AUTOPILOT_DECIDED="full 2026-12-01"\n');
  refused(() => settingsAt(product(t), { localDir }).check(), /RT_AUTOPILOT_DECIDED is .* a setting of the project level/);
  for (const value of ['full', 'full yesterday', 'full  2026-12-01', 'maybe 2026-12-01', 'full 2026-02-30']) refused(() => settingsAt(product(t, `RT_AUTOPILOT_DECIDED=${value}\n`)).get('autopilotDecided'), /is not soft or full, one space and a day/);
  assert.equal(settingsAt(product(t, DECIDED)).get('autopilotDecided'), 'soft 2026-12-01');
});

// protects: an agent's car recording the owner's consent for them under full
test('[2599-93b6f7] under full a car that adds or changes RT_AUTOPILOT_DECIDED is held as a security change, and passes on its expected line in the go', async (t) => {
  const dir = product(t);
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  sh('git', ['init', '-q']);
  const [base, added, changed] = ['RT_AUTOPILOT=full\n', 'RT_AUTOPILOT=full\nRT_AUTOPILOT_DECIDED=full 2026-12-01\n', 'RT_AUTOPILOT=full\nRT_AUTOPILOT_DECIDED=full 2026-12-02\n'].map((text) => {
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), text);
    sh('git', ['add', '--', PRODUCT_FILE]);
    sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  });
  const where = { prefix: '', migrations: null, extra: [] };
  const run = async (/** @type {string} */ from, /** @type {string} */ to, /** @type {Map<string, string>} */ go = new Map()) => {
    /** @type {string[]} */
    const said = [];
    await checkTripwire({ car: 9, train: 7, pr: 9, base: from, head: to, files: [PRODUCT_FILE], sh, log: (l) => said.push(l), env: { RT_QUALITY_OFF: '' }, owners: null, kindOf: pathTrips(where), steps: async () => [], inputs: async () => go, write: async () => ({ ok: true }) });
    return said.join('\n');
  };
  for (const [from, to] of [[base, added], [added, changed]]) await assert.rejects(run(from, to), (/** @type {any} */ e) => e.tripwire === true && e.message.includes(`under RT_AUTOPILOT=full, a security change: ${PRODUCT_FILE} changes RT_AUTOPILOT_DECIDED`));
  const plan = { 'effective:9:tripwire': 'expected', 'effective:9:tripwire_scope': scopeValue(predictTrips({ touches: [PRODUCT_FILE], ...where })) };
  const go = new Map([['go_edit', 'E1'], ['go_grant:E1', 'digest 0f3a9c1d2e4b5a69 at 2026-12-10T10:00:00Z by example-owner'], ['go_plan:E1', JSON.stringify(plan)]]);
  assert.match(await run(base, added, go), /passed on #9's \*\*Tripwire:\*\* expected line/);
});

// protects: the settings page a reader follows without the key that records the owner's choice
test('[2599-fd6682] the settings page is current and holds the key', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const r = spawnSync(process.execPath, [path.join(root, 'lib/settings-page.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(fs.readFileSync(path.join(root, 'docs/designs/rational-trains-settings.md'), 'utf8'), /^\| `RT_AUTOPILOT_DECIDED` \| project \|/m);
});
