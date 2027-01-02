// node cloud-reviewer/test/setup-voice-669.test.mjs --print   every person-facing string of the wizard's steps, for a copywriter to read
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isMainModule, loadSettings } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { checkDeployment, GEMINI_JOB } from '../../train/deployment.mjs';
import { machineStep } from '../../train/setup/steps/10-machine.mjs';
import { keysStep } from '../../train/setup/steps/20-keys.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { machineInstallStep } from '../../train/setup/steps/60-machine-install.mjs';
import { telemetryStep } from '../../train/setup/steps/70-telemetry.mjs';
import { checkStep, plainWords } from '../../train/setup/steps/90-check.mjs';
import { proofStep } from '../../train/setup/steps/95-proof.mjs';
import { loadSteps, main, withPlanned } from '../../train/setup/wizard.mjs';

/** A command in backticks is the person's to run, so its script path and the setting it names are allowed: #685, #684 */
const RULES = Object.freeze({
  'an issue number': /#\d+/g,
  'a setting name': /\bRT_[A-Z0-9_]+/g,
  'a script path': /[\w.~/-]*\w\.(?:mjs|sh)\b|[\w.~-]+\/[\w./-]+\.(?:js|ya?ml)\b/g,
  'a factory word': /\b(?:worktrees?|leases?|journal|Train Guard|dispatcher|loader|decision \d+)\b/gi,
});

/** Data shown as it is sent or written (the telemetry sample, a settings file's diff line) is never wording. @param {string} text */
const hitsOf = (text) => {
  const words = text.replace(/^\{$[\s\S]*?^\}$/m, '').replace(/^\s*[+-] .*$/gm, '');
  const commands = (/** @type {string} */ s) => s.replace(/`[^`]*`/g, '');
  return Object.entries(RULES).flatMap(([what, rule]) => [...(what === 'a script path' ? commands(words).replace(/https?:\/\/\S+/g, '') : what === 'a setting name' ? commands(words) : words).matchAll(rule)].map((m) => `${what}: ${m[0]}`));
};

/** The runner's lines that are a command alone: a `$` line's command, and a Next steps entry's. @param {string} line */
const wordsOf = (line) => (/^ {5}[^:]+: /.test(line) ? '' : line.replace(/^ {2}\$ .*? {3}\(/, '  ('));

const ASKED = Object.freeze({
  keys: ['claude', 'deepseek', 'kimi'],
  deployment: ['RT_DEPLOYMENT', 'RT_SYSTEM_NAME', 'journal', 'RT_GCP_PROJECT', 'RT_DATASET', 'RT_GCP_REGION', 'RT_TEST_MACHINE', 'board', 'RT_BOARD_NUMBER', 'RT_TODO_LIST', 'RT_PRODUCT_DOC', 'RT_PRINCIPLES_DOC', 'codex', 'closeout-deepseek', 'car-deepseek_agentic', 'car-kimi_agentic', 'car-gemini'],
  'github-app': ['app', 'clientId', 'key', 'replace', 'RT_OWNERS'],
  product: ['RT_PRODUCT_LABEL', 'RT_VERSION_LINE', 'RT_PRODUCTION_URL', 'RT_POSTHOG_PROJECT_ID', 'RT_COPY_UPDATE_RELEASE', 'RT_INSTALL_COMMAND', 'RT_TEST_COMMAND', 'RT_GATES', 'RT_AUTOPILOT', 'anchor'],
  plugin: ['register'],
  cloud: ['gcpAccount'],
  'machine-install': ['push', 'follows', 'busy', 'afterMove'],
  telemetry: ['sync'],
  proof: ['car'],
});

const SAID = Object.freeze({
  'remote get-url origin': 'https://github.com/acme/shop.git\n',
  'config get-value project': 'acme-shop\n',
  'jobs describe': `${GEMINI_JOB}\n`,
  'is-system-running': 'running\n',
  'gh auth status': "github.com\n  ✓ Logged in to github.com account acme (keyring)\n  - Active account: true\n  - Token scopes: 'project', 'repo'\n",
});
const NO_PROBES = Object.freeze({ metadata: () => null, gcloud: () => null, gitRemote: () => null });
const UNREAD = () => {
  throw new Error('not read here');
};

/** @param {boolean} found */
const logins = (found) => () => Object.fromEntries(['claude', 'gh', 'gcloud', 'codex', 'wrangler', 'deepseekFile', 'kimiFile', 'supabaseFile'].map((n) => [n, () => (found ? `${n}'s sign-in` : null)]));
/** The deployment check on the stand-in product, nothing it asks of GitHub or Google Cloud answered. @param {string | null} root @param {Record<string, string | undefined>} env @param {boolean} found */
const checked = (root, env, found) => checkDeployment(/** @type {any} */ ({ env, root, home: env.HOME, codeRoot: root, probes: NO_PROBES, logins: logins(found)(), gh: UNREAD, run: () => null, query: UNREAD, secret: UNREAD, token: UNREAD, permissions: UNREAD, httpStatus: async () => 0 }));
/** @type {Record<string, (found: boolean) => import('../../train/setup/wizard.mjs').Step>} */
const STAND_INS = {
  machine: (found) => machineStep({ loginsOf: /** @type {any} */ (logins(found)), wsl: () => false, node: '24.11.0', cores: () => 8, memory: () => 16 * 1024 ** 3 }),
  keys: (found) => keysStep(/** @type {any} */ (logins(found))),
  deployment: () => deploymentStep(() => ({ lines: [], status: 0 })),
  'machine-install': () => machineInstallStep({ check: async () => ({ lines: [] }) }),
  telemetry: () => telemetryStep({ fetchImpl: async () => assert.fail('nothing is sent') }),
  check: (found) => checkStep((root, env) => checked(root, env, found), () => ({ checks: [], status: 0 })),
  proof: () => proofStep({ read: () => [], check: async () => [] }),
};

/** The product as bootstrap leaves it, its system's copy a stand-in; found: everything signed in, a cloud project named. @param {boolean} found @param {(io: import('../../train/setup/wizard.mjs').Io, steps: import('../../train/setup/wizard.mjs').Step[]) => Promise<any>} use */
async function inWorld(found, use) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-voice-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-voice-home-'));
  const files = { 'package.json': JSON.stringify({ name: 'shop', scripts: { test: 'vitest run', 'test:e2e': 'playwright test' } }), VERSION: '0.1.0\n', 'CHANGELOG.md': '# Changelog\n\n## 0.1.0\n', [`${SYSTEM_FOLDER}/train/dispatch.sh`]: '', [`${SYSTEM_FOLDER}/quality/setup.sh`]: '', [`${SYSTEM_FOLDER}/quality/schema/.keep`]: '', [`${SYSTEM_FOLDER}/quality/views/.keep`]: '' };
  for (const [rel, text] of Object.entries(files)) fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }), fs.writeFileSync(path.join(root, rel), text);
  const env = { HOME: home, RT_PLATFORM_STANDIN: 'linux', ...(found ? { RT_GCP_PROJECT: 'acme-shop', RT_DATASET: 'rational_trains' } : {}) };
  /** @type {import('../../train/setup/wizard.mjs').Io} */
  const io = {
    root, home, env, dryRun: true, tty: false,
    run: (file, args) => (found ? { status: 0, stdout: Object.entries(SAID).find(([k]) => [file, ...args].join(' ').includes(k))?.[1] ?? '', stderr: '' } : { status: 1, stdout: '', stderr: '' }),
    gh: () => '[]', say: () => {}, ask: async () => false, prompt: async () => null,
    settings: (over = env) => loadSettings({ env: over, root, localDir: null, repoRoot: root, probes: NO_PROBES }),
  };
  try {
    return await use(io, (await loadSteps()).map((s) => STAND_INS[s.id]?.(found) ?? s));
  } finally {
    for (const dir of [root, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Each step's title, questions and lines, as a dry run says them; the check also as it runs, on the stand-in product. @param {boolean} found */
const voice = (found) =>
  inWorld(found, async (io, steps) => {
    /** @type {import('../../train/setup/wizard.mjs').Ctx} */
    const ctx = { facts: {}, steps: steps.map((s) => s.id), done: {} };
    const asked = [];
    for (const step of steps) asked.push({ step, facts: (ctx.facts[step.id] = (await step.detect(io, ctx)) ?? {}) });
    const said = [];
    for (const { step, facts } of asked) {
      const questions = step.questions(facts, ctx) ?? [];
      const answers = Object.fromEntries(questions.filter((q) => !q.consent).map((q) => [q.id, q.lateDefault ? null : (q.default ?? null)]));
      const outs = [await step.apply(facts, answers, io, ctx), ...(step.id === 'check' ? [await step.apply(facts, answers, { ...io, dryRun: false }, ctx)] : [])];
      for (const out of outs) if (out.planned) io = withPlanned(io, out.planned);
      said.push({ id: step.id, title: step.title, questions, lines: outs.flatMap((out) => [...out.lines.map((l) => l.text), ...(out.commands ?? []).flatMap((c) => c.why ?? [])]) });
    }
    return said;
  });

/** What the runner itself prints: a dry run with a settled answer, its refusals, and each way a command is not run or fails. @param {boolean} found */
const runner = (found) =>
  inWorld(found, async (io, steps) => {
    const said = /** @type {string[]} */ ([]);
    const heard = { ...io, say: (/** @type {string} */ line) => said.push(line) };
    const file = (/** @type {string} */ name, /** @type {string} */ text) => (fs.writeFileSync(path.join(String(io.root), name), text), path.join(String(io.root), name));
    await main(['--dry-run', '--answers', file('settled.json', JSON.stringify({ 'cloud.gcpAccount': 'someone@example.com', 'telemetry.sync': 'no' }))], { io: heard, steps });
    await main(['--only', 'nosuch'], { io: heard, steps });
    await main(['--answers', file('broken.json', '{')], { io: heard, steps });
    await main(['--answers', file('keyed.json', JSON.stringify({ 'keys.ANTHROPIC_API_KEY': 'x', 'product.RT_VERSION_LIN': '1.0' }))], { io: heard, steps });
    const kinds = /** @type {import('../../train/setup/wizard.mjs').Step} */ ({ id: 'standin', title: 'A stand-in', detect: () => ({}), questions: () => [], apply: () => ({ lines: [], status: 0, commands: ['yes', 'terminal', 'person', 'other'].map((kind) => ({ id: kind, kind, argv: ['true'], why: 'a stand-in' })) }) });
    for (const yes of [[], ['--yes', 'standin.yes']]) await main(yes, { io: { ...heard, dryRun: false, run: () => ({ status: 3, stdout: '', stderr: '' }) }, steps: [kinds] });
    return said.map(wordsOf);
  });

// protects: no title or question of the wizard names an issue, a setting, a script or a factory word, and no question id moves (#653)
test('#653 every step title and question reads plainly, and the question ids stay', async () => {
  const blank = await voice(false);
  const found = await voice(true);
  assert.deepEqual(Object.fromEntries(found.filter((s) => s.questions.length).map((s) => [s.id, s.questions.map((q) => q.id)])), ASKED);
  for (const s of [...blank, ...found]) {
    for (const text of [s.title, ...s.questions.flatMap((q) => [q.text, q.why ?? ''])]) assert.deepEqual(hitsOf(text), [], `${s.id}: ${text}`);
  }
});

// protects: the lines every step prints, the check's forwarded ones too, name no internal word (#684, #685)
test('#685 every step’s lines read plainly', async () => {
  const hits = new Map();
  for (const s of [...(await voice(false)), ...(await voice(true))]) hits.set(s.id, [...(hits.get(s.id) ?? []), ...s.lines.flatMap(hitsOf)]);
  assert.deepEqual([...hits.keys()].sort(), ['check', 'claude-access', 'cloud', 'deployment', 'github-app', 'keys', 'machine', 'machine-install', 'plugin', 'product', 'proof', 'telemetry']);
  assert.deepEqual(Object.fromEntries([...hits].filter(([, found]) => found.length)), {});
});

// protects: the runner's own lines (a settled answer, a refusal, a command not run or failed) name no internal word, and each refusal ends with its fix (#685)
test('#685 the runner’s own lines read plainly', async () => {
  for (const found of [false, true]) {
    const said = await runner(found);
    assert.deepEqual(said.flatMap(hitsOf), [], said.join('\n'));
    if (!found) assert.ok(said.some((l) => l.startsWith('➖ cloud.gcpAccount: Keep current (`RT_GCP_PROJECT=none`, ')), 'a settled answer is said, its setting as code');
    assert.ok(said.some((l) => /^ {4}❌ failed \(exit 3\), its output not shown here: run it yourself to read why, then run this step again$/.test(l)), said.join('\n'));
    const refused = said.filter((l) => l.startsWith('Nothing ran: '));
    assert.equal(refused.length, 3, said.join('\n'));
    for (const line of refused) assert.match(line, /, then run the wizard again\.$/);
  }
});

// protects: a path or a name the check prints whole keeps its words, only the prose around it said plainly (#685)
test('#685 the check’s plain words leave a path, a name and a URL as printed', () => {
  assert.equal(plainWords('/mnt/c/x/journal.db is on a Windows drive, which the journal cannot use'), "/mnt/c/x/journal.db is on a Windows drive, which the trains' records cannot use");
  assert.equal(plainWords("the dispatcher's worktree rt-dispatcher-shop: dispatch.sh --install makes it (RT_DEPLOYMENT)"), "the schedule's working copy rt-dispatcher-shop: `dispatch.sh --install` makes it");
  assert.equal(plainWords('see https://x.sh/y and file.shop; 2 leases'), 'see https://x.sh/y and file.shop; 2 claims');
});

if (isMainModule(import.meta.url) && process.argv.includes('--print')) {
  for (const s of await voice(true)) {
    console.log(`\n== ${s.id}: ${s.title}`);
    for (const q of s.questions) console.log(`? ${q.text}${q.why ? `\n  (${q.why})` : ''}`);
    for (const line of s.lines) console.log(`  ${line}`);
  }
  console.log('\n== the runner');
  for (const line of await runner(true)) console.log(line);
}
