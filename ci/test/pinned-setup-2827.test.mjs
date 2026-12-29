import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { conductorsDir } from '../../lib/files.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { COPY_FILE } from '../../lib/system-root.mjs';
import { CLAUDE_SETTINGS, missingRules, withRules } from '../../train/setup/claude-settings.mjs';
import { step as pluginStep } from '../../train/setup/steps/45-plugin.mjs';
import { allowLines, machineInstallStep } from '../../train/setup/steps/60-machine-install.mjs';

const BRANCH = 'rational-trains/install-v0.9.1';
const SOURCE = 'example-owner/pinned-system';
const PIN = pinText({ release: '0.9.1', manifest: 'a'.repeat(64), source: SOURCE });
const COPY = 'source example-owner/copied-system\ncommit c0ffee0\n';
const RULES = `${JSON.stringify(withRules(null), null, 2)}\n`;
const SCHEDULE = ['dispatcher', 'watchdog'];

/** A made-up product on its install branch, whose origin/main lacks `record`; without one, the system's own checkout. @param {import('node:test').TestContext} t @param {{ record?: string, text?: string, rules?: string | null, pr?: string }} [o] */
function world(t, { record, text = PIN, rules = RULES, pr } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-setup-2827-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [root, home] = ['product', 'home'].map((d) => path.join(dir, d));
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  const put = (files) => {
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), body);
    }
  };
  const run = (file, args) => {
    const r = spawnSync(file, args, { encoding: 'utf8', env: { ...process.env, HOME: home, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const git = (...args) => {
    const r = run('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const system = record ? 'rational-trains/' : '';
  put({
    '.gitignore': `rational-trains.env\n${record === PIN_FILE ? '/rational-trains/\n' : ''}`,
    'rational-trains.env': 'RT_DEPLOYMENT=rd\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nRT_BOARD_NUMBER=none\nRT_GCP_PROJECT=none\n',
    'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n',
    ...(rules ? { [CLAUDE_SETTINGS]: rules } : {}),
  });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'the product');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-q', '-c', BRANCH);
  put({ [`${system}train/dispatch.sh`]: '', [`${system}train/machine.mjs`]: '', [`${system}VERSION`]: '0.9.1\n', ...(record ? { [record]: text } : {}) });
  git('add', '-A');
  git('commit', '-qm', 'the install');
  const trusted = Object.fromEntries([root, conductorsDir(home, 'rd')].map((f) => [f, { hasTrustDialogAccepted: true }]));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: trusted }));
  const env = { HOME: home, RT_PLATFORM_STANDIN: 'linux' };
  const io = {
    root, home, env, dryRun: false, tty: false, run,
    gh: () => JSON.stringify(pr ? [{ number: 7, state: pr, mergeCommit: null }] : []),
    say: () => {}, ask: async () => true, prompt: async () => '',
    settings: () => loadSettings({ env, root, localDir: null, repoRoot: root }),
  };
  /** The install reaches origin/main by `method`, and the checkout goes back to main, as the preflight has it. */
  const merge = (method) => {
    git('switch', '-q', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'another change');
    if (method === 'merge') git('merge', '-q', '--no-ff', '--no-edit', BRANCH);
    else if (method === 'squash') (git('merge', '-q', '--squash', BRANCH), git('commit', '-qm', 'squashed'));
    else git('cherry-pick', BRANCH);
    git('update-ref', 'refs/remotes/origin/main', 'main');
  };
  const step = async () => {
    const machine = machineInstallStep();
    const ctx = { facts: {}, steps: ['machine-install'] };
    const facts = await machine.detect(io, ctx);
    const out = await machine.apply(facts, { push: 'no' }, io, ctx);
    return { ids: (out.commands ?? []).map((c) => c.id), argv: (out.commands ?? []).map((c) => c.argv), status: out.status, lines: out.lines.map((l) => `${l.mark} ${l.text}`) };
  };
  return { root, io, merge, step, git };
}
const UNTIL = 'the trains start from main, so nothing below is offered until then';

// protects: a schedule started over a main that holds no pin, whose every tick then fails (integration)
test('[2827-2fcfcb] with the pin not on origin/main the machine step waits and names it; after a merge commit, a squash or a rebase it offers the schedule', async (t) => {
  for (const method of ['merge', 'squash', 'rebase']) {
    const w = world(t, { record: PIN_FILE });
    const before = await w.step();
    assert.deepEqual([before.status, before.ids], [1, []], method);
    assert.deepEqual(before.lines, [`❌ the pin (${PIN_FILE}) is not on origin/main yet: merge the install pull request, then git -C ${w.root} fetch origin, then run this step again; ${UNTIL}`]);
    w.merge(method);
    const after = await w.step();
    assert.equal(after.lines[0], `✅ the pin (${PIN_FILE}) is on origin/main`, method);
    assert.deepEqual(after.ids.slice(0, 2), SCHEDULE, `${method}: ${after.lines.join('\n')}`);
  }
  const open = await world(t, { record: PIN_FILE, pr: 'OPEN' }).step();
  assert.match(open.lines[0], /^❌ the pin \(rational-trains\.pin\) is not on main yet, as the install pull request of \S+ is open/);
  assert.deepEqual(open.ids, ['install-merge']);
});

// protects: a pinned product's trains stopped at a permission prompt, or its team sent to another system's marketplace (integration)
test("[2827-7fe212] in a pinned product the machine step adds the missing allow rules, and the plugin step names the pin's source", (t) => {
  const w = world(t, { record: PIN_FILE, rules: null });
  assert.match(allowLines(w.io)[0]?.text ?? '', /^wrote the factory's \d+ allow rule\(s\)/);
  assert.deepEqual(missingRules(JSON.parse(fs.readFileSync(path.join(w.root, CLAUDE_SETTINGS), 'utf8'))), []);

  const ctx = { facts: {}, steps: ['plugin'] };
  const facts = pluginStep.detect(w.io, ctx);
  assert.equal(facts.repo, SOURCE);
  const out = pluginStep.apply(facts, { register: 'yes' }, w.io, ctx);
  assert.equal(out.status, 0, out.lines.map((l) => l.text).join('\n'));
  assert.match(fs.readFileSync(path.join(w.root, CLAUDE_SETTINGS), 'utf8'), new RegExp(`"repo": "${SOURCE}"`));
});

// protects: a product with a committed copy, or the system's own checkout, told of a pin or left without its schedule (integration)
test("[2827-af1ca5] with a committed copy, and in the system's own checkout, the machine step's lines and commands are as before", async (t) => {
  const copied = world(t, { record: COPY_FILE, text: COPY });
  const waits = await copied.step();
  assert.deepEqual([waits.ids, waits.lines], [[], [`❌ the copy (${COPY_FILE}) is not on origin/main yet: merge the install pull request, then git -C ${copied.root} fetch origin, then run this step again; ${UNTIL}`]]);
  copied.merge('squash');
  const own = world(t);
  own.merge('squash');
  for (const [w, first, folder] of /** @type {const} */ ([
    [copied, `✅ the copy (${COPY_FILE}) is on origin/main`, 'rational-trains'],
    [own, `➖ no ${COPY_FILE}: the system's own checkout, so no copy to wait for`, ''],
  ])) {
    const { lines, argv, ids } = await w.step();
    assert.equal(lines[0], first);
    assert.equal(lines.some((l) => l.includes(PIN_FILE)), false);
    assert.equal(lines.some((l) => l.includes("the factory's allow rules: in")), Boolean(folder), "the system's own settings are never read for them");
    assert.deepEqual(ids, SCHEDULE);
    assert.deepEqual(argv, [[path.join(w.root, folder, 'train/dispatch.sh'), '--install'], [process.execPath, path.join(w.root, folder, 'train/machine.mjs'), '--watchdog']]);
  }
});
