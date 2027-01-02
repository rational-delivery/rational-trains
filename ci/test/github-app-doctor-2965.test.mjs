// @ts-check
// What the doctor, the deployment check, the settings' check and the machine step say of the factory's GitHub App (#2965), by the
// stand-in of #2959's tests. Its own file: the three readers share one machine here, and none of their own files has an App.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { chosenHost } from '../../lib/code-host/hosts.mjs';
import { checkSettings } from '../../lib/config.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { checkDeployment, labelsFor } from '../../train/deployment.mjs';
import { checksOf, defaultIo, runChecks } from '../../train/doctor.mjs';
import { machineStep } from '../../train/setup/steps/10-machine.mjs';
import { failedItems } from '../../train/setup/steps/90-check.mjs';
import { ALL, githubApp } from './fixtures/github-app.mjs';

const [OWNER, NAME] = REPO.split('/');
const MAIN = '/rules/branches/main';
const PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const INSTALLATION = `https://github.com/organizations/${OWNER}/settings/installations/7`;
const APP = `https://github.com/organizations/${OWNER}/settings/apps/example-trains`;
/** @typedef {Awaited<ReturnType<typeof githubApp>>} App */
/** @typedef {{ level: string, label: string, found: string, fix?: string | null }} Line */

/** A checkout whose machine has the App and no login of a person: `gh` answers its version alone. @param {App} github @param {{ app?: string | null, owners?: string, board?: string, login?: string }} [o] */
function machine(github, { app = github.file, owners = 'ada', board = 'none', login } = {}) {
  const root = fs.mkdtempSync(path.join(github.dir, 'checkout-'));
  fs.writeFileSync(path.join(root, 'rational-trains.env'), `RT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=${NAME}\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=${board}\n${app ? `RT_GITHUB_APP_FILE=${app}\n` : ''}`, { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), owners ? `RT_OWNERS=${owners}\n` : '');
  /** @type {Record<string, string | undefined>} */
  const env = { ...Object.fromEntries(Object.entries(github.env).filter(([name]) => !/^(?:RT_|GH_TOKEN$|GITHUB_TOKEN$)/.test(name))), RT_PLATFORM_STANDIN: 'linux' };
  /** @type {string[]} */
  const asked = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    const line = [cmd, ...args].join(' ');
    if (cmd === 'sh') return { status: 0, stdout: `/usr/bin/${args.at(-1)}\n`, stderr: '' };
    if (line === 'gh --version') return { status: 0, stdout: 'gh version 2.63.0\n', stderr: '' };
    if (cmd === 'gh') asked.push(line);
    if (login && line === 'gh auth status') return { status: 0, stdout: login, stderr: '' };
    if (login && line.startsWith('gh api repos/')) return { status: 0, stdout: `${REPO}\n`, stderr: '' };
    return { status: 1, stdout: '', stderr: '' };
  };
  const settings = () => loadSettings({ env, root, repoRoot: root, localDir: null, probes: PROBES });
  return { root, env, run, settings, asked };
}

/** The doctor's rows of the code host. @param {ReturnType<typeof machine>} m */
function doctorRows(m) {
  const io = defaultIo({ env: m.env, root: m.root, wsl: false, settings: m.settings, run: m.run });
  return runChecks(io, checksOf(io).filter((c) => c.source === 'code-host'));
}

/** @param {ReturnType<typeof machine>} m */
async function deploymentLines(m) {
  const refuse = () => {
    throw new Error('not read here');
  };
  /** @type {any} */
  const io = {
    env: m.env,
    root: m.root,
    home: m.env.HOME,
    codeRoot: m.root,
    probes: PROBES,
    gh: (/** @type {string[]} */ args) => {
      if (args[0] === 'label') return JSON.stringify(labelsFor().map(({ name }) => ({ name })));
      if (args.some((a) => a.includes('/milestones'))) return '{"title":"Phase 1","dueOn":null}\n';
      return args[1] === `repos/${REPO}` ? JSON.stringify({ owner: { login: OWNER, type: 'Organization' }, name: NAME, html_url: `https://github.com/${REPO}`, visibility: 'private' }) : refuse();
    },
    run: (/** @type {string} */ cmd, /** @type {string[]} */ args) => (m.asked.push(...(cmd === 'gh' ? [args.join(' ')] : [])), null),
    query: async () => refuse(),
    secret: refuse,
    httpStatus: async () => 0,
    codexSandbox: () => ({ ok: true }),
  };
  const checked = await checkDeployment(io);
  const from = checked.lines.indexOf('GitHub') + 1;
  return { checked, lines: checked.lines.slice(from, checked.lines.findIndex((l, i) => i > from && !l.startsWith(' '))).map((l) => l.trim()) };
}

/** The App's own lines. @param {App} github @param {{ world?: object, file?: string, owners?: string | null, board?: string }} [o] @returns {Line[]} */
function linesOf(github, { world = {}, file = github.file, owners = 'ada', board = 'none' } = {}) {
  github.set(world);
  const m = machine(github, { app: null, board });
  const { connected, lines } = chosenHost().setup.account?.({ env: m.env, settings: m.settings(), repo: REPO, file, owners }) ?? assert.fail('GitHub has an account of its own');
  assert.equal(connected, true);
  return lines;
}
const wrong = (/** @type {Line[]} */ lines) => lines.filter((l) => l.level !== 'ok').map((l) => [l.level, l.label, l.found, l.fix]);
const without = (/** @type {string} */ name) => Object.fromEntries(Object.entries(ALL).filter(([key]) => key !== name));

// protects: a broken App said as a healthy one, or with no word of what mends it (process)
test('[2965-32ed4e] each thing wrong with the App is a line of its own with its fix', async (t) => {
  const github = await githubApp(t);
  assert.deepEqual(wrong(linesOf(github)), []);

  const gone = path.join(github.env.HOME, 'none.json');
  assert.deepEqual(wrong(linesOf(github, { file: gone })), [['fail', "the App's key file", "the GitHub App's file ~/none.json (RT_GITHUB_APP_FILE) cannot be read (ENOENT)", "put the App's client_id, slug and pem there, mode 600"]]);

  const [clock, ...rest] = wrong(linesOf(github, { world: { clockMs: 20 * 60_000 } }));
  assert.match(clock.join(' | '), /^fail \| the App, by its key and this clock \| .*this machine's clock is 1[12]\d\d s behind GitHub's \| set it \(on Linux, sudo timedatectl set-ntp true\)$/);
  assert.deepEqual(rest, []);

  assert.deepEqual(wrong(linesOf(github, { world: { repos: ['example-owner/another'] } })), [['fail', 'the App is installed on the repository', 'the GitHub App example-trains is not installed on the repository', 'add the repository at https://github.com/apps/example-trains/installations/new']]);
  assert.deepEqual(wrong(linesOf(github, { world: { suspended: '2027-01-01T00:00:00Z' } })), [['fail', 'the App is installed on the repository', 'the GitHub App example-trains is suspended on the repository', 'the account it is installed on lifts that, in its settings under Applications']]);

  const permissions = without('pull_requests');
  const merges = 'it opens, edits and merges pull requests';
  assert.deepEqual(wrong(linesOf(github, { world: { permissions } })), [['fail', "the App's permissions", `pull_requests: write is not given; ${merges}`, `add it at ${APP}/permissions, then accept it at ${INSTALLATION}`]]);
  assert.deepEqual(wrong(linesOf(github, { world: { permissions, asks: ALL } })), [['fail', "the App's permissions", `pull_requests: write waits for a person to accept it; ${merges}`, `accept it at ${INSTALLATION}`]]);
  const [optional] = wrong(linesOf(github, { world: { permissions: without('vulnerability_alerts') } }));
  assert.deepEqual(optional.slice(0, 3), ['warn', "the App's permissions", "vulnerability_alerts: read is not given; it reads Dependabot's alerts, and without it Dependabot's alerts are said as not read"]);

  for (const owners of [null, '', ' , ']) assert.deepEqual(wrong(linesOf(github, { owners })).map(([level, label, , fix]) => [level, label, fix]), [['fail', 'who gives a go beside the App (RT_OWNERS)', 'name in RT_OWNERS, in rational-trains.product.conf, the GitHub logins whose go a train accepts']]);

  assert.equal(wrong(linesOf(github, { file: github.dir }))[0][3], "put the App's client_id, slug and pem there as JSON, mode 600");

  const renamed = path.join(github.dir, 'renamed.json');
  fs.writeFileSync(renamed, JSON.stringify({ ...github.app, slug: 'old-name' }), { mode: 0o600 });
  assert.deepEqual(wrong(linesOf(github, { file: renamed }))[0].slice(1), ['the App, by its key and this clock', 'the App has another name on GitHub than the slug in its file', 'write "example-trains" there']);
});

// protects: a machine with a working App held for a login nobody needs (process)
test('[2965-83135f] with a healthy App and no login of a person, the doctor, the deployment check, the settings and the machine step pass', async (t) => {
  const github = await githubApp(t);
  const m = machine(github);
  const { checks, status } = doctorRows(m);
  assert.deepEqual([status, checks.filter((r) => r.level !== 'ok')], [0, []]);
  assert.ok(!checks.some((r) => ['github.login', 'github.repository'].includes(r.id)));
  assert.match(checks.find((r) => r.label === "what still uses a person's login")?.found ?? '', /a star for Rational Trains' source/);

  const { lines } = await deploymentLines(m);
  assert.deepEqual(lines.filter((l) => !/^(?:✅|➖)/.test(l)), []);
  assert.ok(lines.includes('✅ the App is installed on the repository: read') && lines.includes('✅ the repository can be read'), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('gh logged in')));
  assert.deepEqual(m.asked, [], 'nothing asked gh who is signed in');

  const settings = checkSettings({ env: m.env, root: m.root, localDir: null, probes: PROBES, logins: { claude: () => 'a login', gcloud: () => null, codex: () => null } });
  assert.ok(settings.lines.includes("  set      gh logged in (or GH_TOKEN) [GH_TOKEN]: RT_GITHUB_APP_FILE (local: rational-trains.env)"), settings.lines.join('\n'));
  assert.equal(settings.status, 0);

  const step = machineStep({ loginsOf: /** @type {any} */ (() => ({ claude: () => null, gcloud: () => null })), wsl: () => false, cores: () => 8, memory: () => 32 * 1024 ** 3 });
  /** @type {any} */
  const io = { root: m.root, home: m.env.HOME, env: m.env, run: m.run, settings: m.settings };
  const facts = await step.detect(io, { facts: {}, steps: ['machine'] });
  const said = (await step.apply(/** @type {any} */ (facts), {}, io, { facts: { machine: facts }, steps: ['machine'] })).lines.filter((l) => /^gh:|credential helper/.test(l.text)).map((l) => `${l.mark} ${l.text}`);
  assert.deepEqual(said, ['✅ gh: found', '✅ gh: the factory signs in as its own GitHub App, so your login is not asked for']);
});

// protects: a check that ends in a stack trace on one wrong value a shell exports, or asks for a login beside a broken App (process)
test('a value of the App or the owners that is refused in the environment is a line, and every other item is still checked', async (t) => {
  const github = await githubApp(t);
  const exported = (/** @type {Parameters<typeof machine>[1]} */ o, /** @type {Record<string, string>} */ more) => {
    const m = machine(github, o);
    Object.assign(m.env, more);
    return m;
  };
  const noApp = await deploymentLines(exported({ app: null, owners: '' }, { RT_OWNERS: 'none' }));
  assert.match(noApp.lines[1], /^➖ the factory's own account: none/);

  const owners = (await deploymentLines(exported({}, { RT_OWNERS: 'none' }))).lines.find((l) => l.includes('who gives a go'));
  assert.equal(owners, '❌ who gives a go beside the App (RT_OWNERS): its value is refused: "none", from RT_OWNERS in the environment: correct it there');

  const file = exported({ app: null }, { RT_GITHUB_APP_FILE: 'app.json' });
  const { lines } = await deploymentLines(file);
  assert.equal(lines[0], '❌ the App\'s key file: its value is refused: "app.json", from RT_GITHUB_APP_FILE in the environment: correct it there');
  assert.ok(!lines.some((l) => l.includes('gh logged in')));
  const settings = checkSettings({ env: file.env, root: file.root, localDir: null, probes: PROBES, logins: { claude: () => 'a login', gcloud: () => null, codex: () => null } });
  assert.match(String(settings.lines.find((l) => l.includes('gh logged in'))), /^ {2}refused .*"app\.json", from RT_GITHUB_APP_FILE in the environment/);
  assert.equal(settings.status, 1);
});

// protects: a person sent to a wizard step that cannot grant a permission (process)
test("the setup's check step gives an App's failure its own fix, not a step's", async (t) => {
  const github = await githubApp(t, { permissions: without('pull_requests') });
  const { checked } = await deploymentLines(machine(github));
  assert.deepEqual(failedItems(checked).filter((f) => f.label.startsWith("the App's")), [{ label: "the App's permissions", owner: null, make: { does: `add it at ${APP}/permissions, then accept it at ${INSTALLATION}` } }]);
});

// protects: a board of a person's that the trains silently cannot write (process)
test("a person's board is said to be out of an App's reach, and an organisation's asks for its permission", async (t) => {
  const github = await githubApp(t);
  const [board, ...more] = wrong(linesOf(github, { board: '3', world: { owner: 'User', permissions: without('organization_projects') } }));
  assert.deepEqual([board.slice(0, 2), more], [['warn', "the board, by the App's reach"], []]);
  assert.match(String(board[3]), /^gh auth login -s project on this machine, or RT_BOARD_NUMBER=none$/);
  assert.deepEqual(wrong(linesOf(github, { board: '3' })), []);
  assert.match(String(wrong(linesOf(github, { board: '3', world: { permissions: without('organization_projects') } }))[0][2]), /^organization_projects: write is not given/);
});

// protects: a key, a token or a JWT in a line a person pastes into an issue (process)
test('[2965-e942f9] no line holds a token, a key or a part of one', async (t) => {
  const github = await githubApp(t);
  const broken = path.join(github.dir, 'broken.json');
  fs.writeFileSync(broken, `{"client_id":"x","slug":"y","pem":${JSON.stringify(github.app.pem.slice(0, 400))}`, { mode: 0o600 });
  const secret = `${['gh', 's_'].join('')}${'a1B2'.repeat(12)}`;
  const worlds = [{}, { clockMs: 20 * 60_000 }, { repos: ['example-owner/another'] }, { permissions: {} }, { token: { status: 201, body: { token: `${secret}\nx` } } }, { installation: { status: 500, body: { message: secret } } }, { reads: { [MAIN]: { status: 500, body: { message: secret } } } }];
  const all = [...worlds.map((world) => linesOf(github, { world })), linesOf(github, { file: broken })].flat();
  assert.ok(github.asks().some((r) => r.gave), 'a token was made on the way');
  const text = JSON.stringify(all);
  const pieces = github.app.pem.split('\n').filter((line) => line.length > 20).flatMap((line) => line.match(/.{16}/g) ?? []);
  assert.deepEqual(pieces.filter((piece) => text.includes(piece)), []);
  assert.doesNotMatch(text, /gh[a-z]_|PRIVATE KEY|eyJ|a1B2/);
});

// protects: a release that waits for an approval no App gives, found out at the merge; a false alarm on a rule the trains keep (process)
test('[2965-5893cb] a rule the App may not pass is a warning with its fix, one the trains keep is none, and one not read is said', async (t) => {
  const github = await githubApp(t);
  const rule = (/** @type {string} */ type, /** @type {object} */ parameters = {}) => ({ type, ruleset_id: 5, parameters });
  const approval = rule('pull_request', { required_approving_review_count: 1 });
  const of = (/** @type {Record<string, object>} */ reads, permissions = ALL) => wrong(linesOf(github, { world: { reads, permissions } }));
  const ok = (/** @type {unknown} */ body) => ({ status: 200, body });
  const set = (/** @type {string} */ bypass) => ok({ id: 5, name: 'guard', current_user_can_bypass: bypass });
  const fix = "in the repository's settings a person adds the App to the bypass list there, or approves and merges by hand each time";

  assert.deepEqual(of({ [MAIN]: ok([rule('deletion'), rule('non_fast_forward')]) }), []);
  assert.deepEqual(of({ [MAIN]: ok([rule('deletion'), approval]), '/rulesets/5': set('never') }), [['warn', 'the rules of main', 'the App may not pass by itself: a required approval (the ruleset "guard")', fix]]);
  for (const bypass of ['always', 'pull_requests_only']) assert.deepEqual(of({ [MAIN]: ok([approval]), '/rulesets/5': set(bypass) }), [], bypass);

  const trains = '/rules/branches/train/0.0.0';
  const pushes = ok([rule('pull_request'), rule('update'), rule('creation'), rule('required_signatures')]);
  assert.deepEqual(of({ [trains]: pushes, '/rulesets/5': set('pull_requests_only') }).map((l) => l.slice(0, 3)), [['warn', "the rules of a train's branch", 'the App may not pass by itself: a change by pull request alone (the ruleset "guard"), a restriction on who may push or merge (the ruleset "guard"), a restriction on who may make the branch (the ruleset "guard"), signed commits (the ruleset "guard")']]);
  assert.deepEqual(of({ [MAIN]: ok([rule('pull_request'), rule('creation')]) }), [], 'a release comes by a pull request, and main is there');

  assert.deepEqual(of({ [MAIN]: { status: 403, body: {} } }).map((l) => l.slice(0, 3)), [['warn', 'the rules of main', 'not read: the rulesets (HTTP 403)']]);
  const older = { '/branches/main/protection': ok({ required_pull_request_reviews: { required_approving_review_count: 1 }, restrictions: { apps: [{ slug: 'example-trains' }] }, required_signatures: { enabled: true } }), '/branches/main': ok({ protected: true }) };
  assert.equal(of(older)[0][2], "the App may not pass by itself: a required approval (the branch's protection), signed commits (the branch's protection)");
  const unread = of(older, without('administration')).filter(([, label]) => label === 'the rules of main');
  assert.deepEqual(unread.map((l) => l.slice(0, 3)), [['warn', 'the rules of main', 'not read: an older branch protection (HTTP 403)']]);
});

// protects: an older protection of the trains' branches said as none, or one that holds nothing against the App said as a fault (process)
test('an older protection of the trains is read by its pattern and on each branch, once a rule, and said as not read where it cannot be', async (t) => {
  const github = await githubApp(t);
  const of = (/** @type {object} */ world) => wrong(linesOf(github, { world })).filter(([, label]) => label === "the rules of a train's branch").map(([, , found, fix]) => [found, fix]);
  const may = { nodes: [{ actor: null }, { actor: { slug: 'example-trains' } }] };
  const reviews = { requiresApprovingReviews: true, requiredApprovingReviewCount: 0 };
  const all = { ...reviews, restrictsPushes: true, requiresCommitSignatures: true, requiresLinearHistory: true, requiresStatusChecks: true, requiredStatusCheckContexts: ['ci'] };
  const where = '(the protection of "train/**")';

  assert.deepEqual(of({ patterns: [{ pattern: 'train/**', ...all }] }), [[
    `the App may not pass by itself: ${['a change by pull request alone', 'a restriction on who may push or merge', 'signed commits', 'a linear history', 'required checks'].map((rule) => `${rule} ${where}`).join(', ')}`,
    "in the repository's settings a person adds the App to the bypass list there, or takes the rule off where there is no such list",
  ]]);
  assert.deepEqual(of({ patterns: [{ pattern: 'release/*', ...all }, { pattern: '*', ...all }, { pattern: 'train/*', ...reviews, bypassPullRequestAllowances: may, restrictsPushes: true, pushAllowances: may, requiresStatusChecks: true, requiredStatusCheckContexts: [] }] }), [], 'another name, the App let past, and checks that name none');

  const ok = (/** @type {unknown} */ body) => ({ status: 200, body });
  const checks = ok({ required_status_checks: { contexts: [], checks: [{ context: 'ci' }] } });
  const there = [['main', true], ['train/0.1.1', true], ['train/0.1.2', true], ['train/0.1.3', false], ['train/0.1.4', true, { enabled: false }]].map(([name, yes, protection]) => ({ name, protected: yes, protection }));
  const reads = { '/branches': ok(there), ...Object.fromEntries(['main', 'train/0.1.1', 'train/0.1.2', 'train/0.1.4'].map((name) => [`/branches/${name}/protection`, checks])) };
  assert.deepEqual(of({ reads }).map(([found]) => found), ['the App may not pass by itself: required checks (the protection of train/0.1.1)']);
  assert.deepEqual(of({ reads, patterns: [{ pattern: 'train/*', requiresStatusChecks: true }] }).map(([found]) => found), ['the App may not pass by itself: required checks (the protection of "train/*")']);

  for (const [world, why] of /** @type {[object, string][]} */ ([
    [{ permissions: without('administration') }, 'an older branch protection (the App has no administration: read)'],
    [{ patterns: null }, "the older protections by a name's pattern (not all given)"],
    [{ reads: { '/branches': { status: 500, body: {} } } }, 'the protected branches (HTTP 500)'],
    [{ reads: { '/branches': ok(Array(100).fill({ name: 'x', protected: true })) } }, 'the protected branches past the first 1000'],
  ])) assert.deepEqual(of(world).map(([found]) => found), [`not read: ${why}`]);
});

// protects: today's doctor changed for the many who have no App (unit)
test('[2965-d10a75] without an App every row is the one it was, and one more line says that one can be connected', async (t) => {
  const github = await githubApp(t);
  const login = "github.com\n  ✓ Logged in to github.com account acme (keyring)\n  - Active account: true\n  - Token scopes: 'repo'\n";
  const rows = (/** @type {ReturnType<typeof machine>} */ m) => doctorRows(m).checks.map((r) => [r.id, r.level, r.found, r.fix]);
  const line = ['github.account', 'ok', "none, so a person's login is used; a GitHub App can be connected (docs/designs/code-host/github-app.md)", null];
  const m = machine(github, { app: null, owners: '', login });
  assert.deepEqual(rows(m), [['github.gh', 'ok', '2.63.0', null], ['github.login', 'ok', 'with repo', null], ['github.repository', 'ok', 'read', null], line]);
  assert.deepEqual(rows(machine(github, { app: null, owners: '' })).map((r) => r.slice(0, 2)), [['github.gh', 'ok'], ['github.login', 'fail'], ['github.repository', 'fail'], ['github.account', 'ok']]);
  const { lines } = await deploymentLines(machine(github, { app: null, owners: '' }));
  assert.equal(lines[1], `➖ the factory's own account: ${line[2]}`);
  assert.match(lines[0], /gh logged in/);
  assert.deepEqual(github.asked(), []);
});

// protects: `none` taken for an App, so that no check asks for the login every call then needs (process)
test('with RT_GITHUB_APP_FILE=none over a file that names an App, each check asks for the login of a person', async (t) => {
  const github = await githubApp(t);
  const m = machine(github);
  m.env.RT_GITHUB_APP_FILE = 'none';
  assert.deepEqual(doctorRows(m).checks.map((r) => [r.id, r.level]), [['github.gh', 'ok'], ['github.login', 'fail'], ['github.repository', 'fail'], ['github.account', 'ok']]);
  assert.match((await deploymentLines(m)).lines[1], /^➖ the factory's own account: none/);
  const logins = { claude: () => 'a login', gcloud: () => null, codex: () => null };
  const settings = (/** @type {string | null} */ gh) => checkSettings({ env: m.env, root: m.root, localDir: null, probes: PROBES, logins: { ...logins, gh: () => gh } });
  assert.deepEqual([settings(null).status, settings('a login').status], [1, 0]);
  assert.doesNotMatch(String(settings('a login').lines.find((l) => l.includes('gh logged in'))), /RT_GITHUB_APP_FILE/);
  assert.deepEqual(github.asked(), []);
});
