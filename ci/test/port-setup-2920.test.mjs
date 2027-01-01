// @ts-check
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { boardHome } from '../../lib/code-host/github/board.mjs';
import { chosenHost, hostFor } from '../../lib/code-host/hosts.mjs';
import { compared, listed, placesIn } from '../../lib/code-host/outside.mjs';
import { checkSettings } from '../../lib/config.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { checkDeployment } from '../../train/deployment.mjs';
import { checksOf, defaultIo as doctorIo, runChecks } from '../../train/doctor.mjs';
import { machineStep } from '../../train/setup/steps/10-machine.mjs';
import { deploymentStep, questions } from '../../train/setup/steps/30-deployment.mjs';
import { failedItems } from '../../train/setup/steps/90-check.mjs';
import { fileTrain, TEMPLATE } from '../../train/setup/steps/95-proof.mjs';
import { wizardIo } from '../../train/setup/wizard.mjs';

/** @typedef {import('../../lib/code-host/hosts.mjs').Adapter} Adapter */
/** @typedef {{ status: number | null, stdout: string, stderr: string }} Ran */

const ROOT = systemRoot();
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const no = { status: 1, stdout: '', stderr: '' };
const GITHUB = chosenHost();

/** A code host of another name and tool, with no boards. @type {Adapter} */
const OTHER = {
  ...GITHUB,
  host: 'code.example',
  origin: 'https://code.example/',
  web: (repo) => ({ ...GITHUB.web(repo), repository: `https://code.example/${repo}` }),
  needs: { name: 'Code Example', tools: ['ce'], login: { key: 'ce', label: 'ce logged in', variables: [], ask: ['/bin/true'] } },
  ports: () => ({ codeHost: fakeHost({}), ci: fakeCi({}), tracker: fakeTracker({}) }),
  runner: () => assert.fail('no call has a runner of its own here'),
  boards: null,
  setup: {
    ...GITHUB.setup,
    cli: 'Code Example CLI',
    checks: [{ id: 'other.login', label: 'ce signed in to code.example', required: true, platforms: ['any'], run: (io) => (io.run('ce', ['whoami']).status === 0 ? { level: 'ok', found: 'a person' } : { level: 'fail', found: 'nobody', fix: 'ce login' }) }],
    machine: ({ run, tool, say }) => {
      const installed = tool('ce', ['brew install ce', 'sudo apt install ce']);
      if (installed) say(run('ce', ['whoami']).status === 0, 'ce: signed in');
      return { ce: { installed } };
    },
    signIn: (io, facts) => ({ signedIn: Boolean(facts?.ce?.installed), board: false }),
    ownersLine: (raw) => `ce.${raw}`,
    commands: { ...GITHUB.setup.commands, signIn: ['ce', 'login'] },
  },
};

/** A folder of the test's own. @param {import('node:test').TestContext} t @param {Record<string, string>} [files] */
function folder(t, files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-setup-2920-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.git'));
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
  return dir;
}

/** The machine step on a Linux where every command is found but those `missing`. @param {string} home @param {{ host?: Adapter, answers?: Record<string, Ran>, missing?: string[] }} [o] */
async function machine(home, { host, answers = {}, missing = [] } = {}) {
  /** @type {string[]} */
  const ran = [];
  /** @type {any} */
  const io = {
    ...(host ? { host } : {}),
    root: home,
    home,
    env: { HOME: home, RT_PLATFORM_STANDIN: 'linux' },
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      const line = [file, ...args].join(' ');
      ran.push(line);
      if (file === 'sh') return missing.includes(String(args[3])) ? no : ok('/usr/bin/x');
      return answers[line] ?? no;
    },
    settings: () => loadSettings({ env: { HOME: home }, root: home, localDir: null, repoRoot: home }),
  };
  const step = machineStep({ host, loginsOf: /** @type {any} */ (() => ({ claude: () => null, gcloud: () => null })), wsl: () => false, cores: () => 8, memory: () => 32 * 1024 ** 3 });
  const facts = /** @type {any} */ (await step.detect(io, { facts: {}, steps: ['machine'] }));
  const { lines } = await step.apply(facts, {}, io, { facts: { machine: facts }, steps: ['machine'] });
  return { step, facts, ran, said: lines.map((l) => `${l.mark} ${l.text}`) };
}

const SCOPED = (/** @type {string} */ scopes) => ok(`github.com\n  ✓ Logged in to github.com account a (keyring)\n  - Active account: true\n${scopes}`);
const AGAIN = 'then run this step again';

// protects: a word, a mark or a command of today's GitHub changed on its way behind the host's own list (unit)
test('[2920-d41113] on GitHub the machine step, the commands a person types and the proof say the words of today', async (t) => {
  const home = folder(t);
  const linesOf = async (/** @type {Parameters<typeof machine>[1]} */ o) => (await machine(home, o)).said.filter((l) => /(?:^\S+ gh:|credential helper)/.test(l));
  assert.deepEqual(await linesOf({ missing: ['gh'] }), ['❌ gh: missing: sudo apt install gh, ' + AGAIN, `❌ git: no credential helper for https://github.com, which the first copy of Rational Trains needs: gh auth setup-git, ${AGAIN}`]);
  assert.deepEqual((await linesOf({ answers: { 'gh auth status': no } })).slice(0, 2), ['✅ gh: found', `❌ gh: not signed in to github.com: gh auth login, ${AGAIN}`]);
  assert.deepEqual((await linesOf({ answers: { 'gh auth status': SCOPED("  - Token scopes: 'gist'\n") } })).slice(1, 3), [`❌ gh: signed in, without the \`repo\` scope: gh auth refresh -s repo, ${AGAIN}`, `➖ gh: no \`project\` scope, which a board needs: gh auth refresh -s project, ${AGAIN}`]);
  assert.equal((await linesOf({ answers: { 'gh auth status': SCOPED('') } }))[1], '➖ gh: the token lists no scopes (a fine-grained token?), so `repo` is not confirmed');
  const whole = await machine(home, { answers: { 'gh auth status': SCOPED("  - Token scopes: 'repo', 'project'\n"), 'git config --get-urlmatch credential.helper https://github.com': ok('store') } });
  assert.deepEqual(whole.facts.gh, { installed: true, signedIn: true, repo: true, project: true, gitCredential: true });
  assert.match(whole.step.title, /\(Node, git, GitHub CLI, Claude Code,/);

  const { commands } = GITHUB.setup;
  assert.deepEqual(
    [commands.openPr({ repo: 'o/r', base: 'main', branch: 'b', title: 'T', body: 'B' }), commands.openPr({ repo: 'o/r', branch: 'b', title: 'T', body: 'B' }), commands.mergePr('o/r', 7), commands.viewBoard('o', 3)].map((argv) => argv.join(' ')),
    ['gh pr create --repo o/r --base main --head b --title T --body B', 'gh pr create --repo o/r --head b --title T --body B', 'gh pr merge 7 --repo o/r --merge', 'gh project view 3 --owner o --web'],
  );
  assert.deepEqual([commands.mergeSaid(7), commands.mergeSaid(7, true)], ['gh pr merge 7', 'gh pr reopen 7 && gh pr merge 7']);
  assert.deepEqual([commands.createLabel('o/r', { name: 'P1', description: 'a "word"' }), commands.createMilestone('o/r', 'Phase 1')], ['gh label create "P1" --repo o/r --description "a \\"word\\""', 'gh api repos/o/r/milestones -f title="Phase 1" --silent']);

  assert.deepEqual(boardHome((args) => args, 'o', 'r'), ['api', 'graphql', '-f', 'query=query { repositoryOwner(login: "o") { id } repository(owner: "o", name: "r") { id } }']);

  const root = folder(t);
  fs.mkdirSync(path.join(root, path.dirname(TEMPLATE)), { recursive: true });
  fs.writeFileSync(path.join(root, TEMPLATE), read(TEMPLATE));
  const settings = loadSettings({ env: { RT_REPO_OWNER: 'o', RT_REPO_NAME: 'r', RT_GCP_PROJECT: 'none', RT_VERSION_LINE: '0.5' }, root: null, localDir: null });
  const filing = (/** @type {string} */ milestones) => () =>
    fileTrain(
      {
        settings,
        root,
        env: {},
        versionFile: 'VERSION',
        git: /** @type {any} */ ((/** @type {string[]} */ args) => ok(args[0] === 'show' ? '0.5.3\n' : 'a1b2c3d\n')),
        gh: (args) => (args[0] === 'issue' ? (args[1] === 'list' ? '[]' : 'made, and no address') : args[1] === 'user' ? '{"id":7,"login":"jdoe_acme"}' : milestones),
      },
      {},
      () => ({ shape: { short: 'S', goal: 'g', kind: 'standard', lanes: '1', later: 'l' }, bodies: [], cars: ({ create }) => [{ number: create('A car', 'b'), title: 'A car', touches: 'x' }] }),
    );
  assert.throws(filing(''), /^Error: o\/r has no open milestone, and a car and its train are filed in one: `gh api repos\/o\/r\/milestones -f title=<its name>` opens one, then run this step again$/);
  assert.throws(filing('{"title":"Phase 1"}'), /^Error: gh issue create named no issue for "A car": gh auth status says why, then run this step again$/);
});

// protects: a check, a command or a word of GitHub's asked for or printed where the product is on another host (unit)
test("[2920-79d05b] with a second host the doctor and the machine step print that host's checks and ask nothing of gh", async (t) => {
  const home = folder(t);
  const seen = await machine(home, { host: OTHER, answers: { 'ce whoami': ok() } });
  assert.deepEqual(seen.said.filter((l) => / ce: /.test(l)), ['✅ ce: found', '✅ ce: signed in']);
  assert.deepEqual([seen.facts.ce, seen.facts.gh], [{ installed: true }, undefined]);
  assert.match(seen.step.title, /\(Node, git, Code Example CLI, Claude Code,/);
  assert.deepEqual([...seen.said, seen.step.title, ...seen.ran].filter((l) => /\bgh\b|github/i.test(l)), []);
  assert.ok((await machine(home, { host: OTHER, missing: ['ce'] })).said.includes(`❌ ce: missing: sudo apt install ce, ${AGAIN}`));

  /** @type {string[]} */
  const ran = [];
  const io = doctorIo({ env: { HOME: home, RT_PLATFORM_STANDIN: 'linux' }, root: home, wsl: false, host: OTHER, settings: () => /** @type {any} */ ({ get: () => null }), run: (cmd, args) => (ran.push([cmd, ...args].join(' ')), no) });
  const checks = checksOf(io).filter((c) => c.source === 'code-host');
  assert.deepEqual(runChecks(io, checks).checks.map((r) => [r.id, r.level, r.found, r.fix]), [['other.login', 'fail', 'nobody', 'ce login']]);
  assert.deepEqual(ran, ['ce whoami']);
});

// protects: the deployment step offering a board or reading who runs it from GitHub on a host with neither (unit)
test('[2920-79d05b] on a second host the deployment step offers no board, compares its logins and names its address', async (t) => {
  const root = folder(t);
  execFileSync('git', ['init', '-q', root]);
  /** @type {any} */
  const io = { host: OTHER, root, home: root, env: { HOME: root }, dryRun: true, gh: () => assert.fail('gh was asked'), settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }), run: (/** @type {string} */ file, /** @type {string[]} */ args) => (file === 'git' && args.includes('get-url') ? ok('https://github.com/acme/shop.git\n') : file === 'gh' ? assert.fail('gh was run') : no) };
  const step = deploymentStep();
  const ctx = { facts: { machine: { ce: { installed: true } } }, steps: ['deployment'] };
  const facts = /** @type {any} */ (await step.detect(io, ctx));
  assert.deepEqual([facts.board, facts.ghProject], [null, false]);
  const applied = await step.apply({ ...facts, origin: null }, {}, io, ctx);
  assert.match(applied.lines[0].text, /^your repository has no Code Example address: git remote add origin https:\/\/code\.example\/<owner>\/<name>,/);
  assert.ok(!questions(facts).some((q) => q.id === 'board'));
  const planned = await step.apply(facts, { RT_DEPLOYMENT: 'shop', RT_OWNERS: 'x' }, io, ctx);
  assert.equal(planned.planned?.RT_OWNERS, 'ce.x', planned.lines.map((l) => l.text).join('\n'));
});

// protects: the wizard ending in a stack trace, or skipping the question whose go counts, on a wrong value the shell exports (unit)
test('[2955-746b0c] a wrong board or transport the shell exports is refused in a line that names it, and right ones ask as before', async (t) => {
  const root = folder(t);
  const step = deploymentStep();
  const ctx = { facts: { machine: { gh: { signedIn: true } } }, steps: ['deployment'] };
  const of = async (/** @type {Record<string, string>} */ exported) => {
    const env = { HOME: root, ...exported };
    /** @type {any} */
    const io = { root, home: root, env, dryRun: true, gh: () => '{"id":7,"login":"ada"}', settings: () => loadSettings({ env, root, localDir: null, repoRoot: root }), run: (/** @type {string} */ file, /** @type {string[]} */ args) => (file === 'git' && args.includes('get-url') ? ok('https://github.com/acme/shop.git\n') : no) };
    const facts = /** @type {any} */ (await step.detect(io, ctx));
    return { facts, said: facts.refused ? (await step.apply(facts, {}, io, ctx)).lines.map((l) => l.text) : [] };
  };
  for (const [name, value] of [['RT_BOARD_NUMBER', '0'], ['RT_CODE_HOST_TRANSPORT', 'graphqll']]) {
    const { said } = await of({ [name]: value });
    assert.equal(said.length, 1, name);
    assert.ok(said[0].includes(name) && said[0].includes(`${name} in the environment`) && said[0].endsWith(AGAIN), said[0]);
  }
  const { facts } = await of({ RT_BOARD_NUMBER: '3', RT_CODE_HOST_TRANSPORT: 'rest' });
  assert.equal(questions(facts).find((q) => q.id === 'RT_OWNERS')?.default, 'ada');
});

// protects: the wizard's runner dropping the options it is given, so a call hangs past its limit (unit)
test('[2920-be5b65] a time limit given to io.gh reaches the call', () => {
  /** @type {unknown[][]} */
  const calls = [];
  const host = { ...OTHER, runner: (/** @type {unknown[]} */ ...given) => (calls.push(given), 'said') };
  const io = wizardIo({ root: null, host });
  assert.equal(hostFor(io), host);
  assert.equal(io.gh(['api', 'user'], 'a text', { timeout: 5 }), 'said');
  assert.deepEqual(calls, [[['api', 'user'], 'a text', { timeout: 5 }]]);
});

const PLACED = ['lib/config.mjs', 'train/doctor.mjs', 'train/deployment.mjs', 'train/machine-verdicts.mjs', 'train/setup/wizard.mjs', 'train/setup/board.mjs', 'train/setup/board-template.mjs', 'train/setup/bootstrap.mjs', ...['10-machine', '30-deployment', '40-product', '45-plugin', '60-machine-install', '90-check', '95-proof'].map((s) => `train/setup/steps/${s}.mjs`)];

// protects: a gh command, an import of the adapter or a GitHub address back in the setup or the doctor (unit)
test("[2920-82b164] none of the setup's places is outside the ports, and its file of the list is gone", () => {
  const places = placesIn(PLACED.map((rel) => ({ file: rel, rel })), read);
  assert.deepEqual(places.map((p) => [p.file, /'gcloud'/.test(p.text)]), [['lib/config.mjs', true]], "gcloud's own list of accounts alone reads as a place");
  assert.deepEqual(compared(places, listed().filter((e) => e.list === 'on-purpose.txt')).strays, []);
  assert.ok(!fs.existsSync(path.join(ROOT, 'lib/code-host/outside/setup.txt')));
});

const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };

/** The deployment check's lines on a scratch checkout, `found` the commands its scheduled jobs find. @param {string} root @param {string[]} found @param {Adapter} [host] */
async function checkLines(root, found, host) {
  const refuse = () => {
    throw new Error('not read here');
  };
  /** @type {any} */
  const io = {
    ...(host ? { host } : {}),
    env: { HOME: root, RT_PLATFORM_STANDIN: 'linux' },
    root,
    home: root,
    codeRoot: root,
    probes: NONE,
    logins: { gcloud: () => null, ...(host ? {} : { gh: () => null }) },
    gh: refuse,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      assert.notEqual(host && file, 'gh');
      return file === 'sh' && found.includes(path.basename(String(args.at(-1)))) ? `/usr/bin/${args.at(-1)}\n` : null;
    },
    query: async () => refuse(),
    secret: refuse,
    httpStatus: async () => 0,
    codexSandbox: () => ({ ok: true }),
  };
  const checked = await checkDeployment(io);
  return { ...checked, line: (/** @type {string} */ words) => checked.lines.find((l) => l.includes(words))?.trim() ?? assert.fail(checked.lines.join('\n')) };
}

// protects: a product on another host told to sign in to GitHub, or its jobs' own tool not looked for; GitHub's own need dropped (unit)
test("[2920-83167f] the settings' check and the scheduled jobs' check ask for the host's sign-in and tools, and for gh's on GitHub", async (t) => {
  const root = folder(t, { 'rational-trains.env': 'RT_REPO_OWNER=acme\nRT_REPO_NAME=shop\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n' });
  const settingsOf = (/** @type {Partial<Parameters<typeof checkSettings>[0]>} */ o) => checkSettings({ env: {}, root, localDir: null, probes: NONE, ...o });
  const others = { claude: () => 'a login', gcloud: () => null, codex: () => null };
  const other = settingsOf({ needs: OTHER.needs, logins: others });
  assert.equal(other.status, 0, other.lines.join('\n'));
  assert.ok(other.lines.includes('Code Example: set (the issues, the pull requests and the board)'), other.lines.join('\n'));
  assert.ok(other.lines.includes('  set      ce logged in: `/bin/true`'), "the host's own command answers");
  assert.ok(!other.lines.some((l) => /gh logged in|^GitHub/.test(l)));
  const github = settingsOf({ logins: { ...others, gh: () => null } });
  assert.equal(github.status, 1);
  const at = github.lines.indexOf('GitHub: missing, required (the issues, the pull requests and the board)');
  assert.equal(github.lines[at + 1], '  missing  gh logged in (or GH_TOKEN) [GH_TOKEN] (required)');
  assert.equal(settingsOf({ env: { GH_TOKEN: 'a-stand-in' }, logins: { ...others, gh: () => null } }).status, 0);

  const COMMON = ['tmux', 'git', 'node', 'claude', 'curl'];
  const away = await checkLines(root, COMMON, OTHER);
  assert.match(away.line('the commands the scheduled jobs find'), /^❌ the commands the scheduled jobs find \(tmux, git, ce, node, claude, curl\): (?!.*\bgh\b).*\bce\b/);
  assert.match(away.line('ce logged in'), /^✅ ce logged in/);
  assert.ok(!away.lines.includes('GitHub') && away.lines.includes('Code Example'));
  const here = await checkLines(root, COMMON);
  assert.match(here.line('the commands the scheduled jobs find'), /^❌ the commands the scheduled jobs find \(tmux, git, gh, node, claude, curl\): .*\bgh\b/);
  assert.equal(here.line('gh logged in'), '❌ gh logged in: gh auth login');
  assert.deepEqual(failedItems(here).find((f) => f.label === 'gh logged in')?.make, { argv: ['gh', 'auth', 'login'], does: 'signs gh in' });
  assert.ok(!failedItems(away, OTHER).some((f) => f.owner === null && !f.make && f.label.includes('repository')), "the other host's group has its step");
});
