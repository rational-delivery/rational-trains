// @ts-check
// The setup's GitHub App step (#2966) over the stand-in of #2959's tests: no browser, no real App, every key made here. Its own
// file: the step is new, and the wizard's own tests have neither an App nor a browser.
import { REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { chosenHost } from '../../lib/code-host/hosts.mjs';
import { readApp } from '../../lib/code-host/github/app/account.mjs';
import { loadSettings, parseEnvFile } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { oneExchange } from '../../train/setup/github-app/exchange.mjs';
import { folderOf } from '../../train/setup/github-app/files.mjs';
import { undo } from '../../train/setup/github-app/undo.mjs';
import { machineStep } from '../../train/setup/steps/10-machine.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { githubAppStep, step as shipped } from '../../train/setup/steps/35-github-app.mjs';
import { fileTrain } from '../../train/setup/steps/95-proof.mjs';
import { main } from '../../train/setup/wizard.mjs';
import { ALL, CODE, githubApp, SECRETS } from './fixtures/github-app.mjs';

/** @typedef {import('../../train/setup/wizard.mjs').Io} Io */
/** @typedef {import('../../train/setup/wizard.mjs').Step} Step */
/** @typedef {Awaited<ReturnType<typeof githubApp>>} App */

const [OWNER, NAME] = REPO.split('/');
const ENV = 'rational-trains.env';
const PRODUCT = 'rational-trains.product.conf';
const PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const BOT = 'example-trains[bot]';
const KEPT = '~/.config/rt-train/github-apps/example-trains.json';
/** A page nobody answers waits ten minutes: a test that leaves one fails here, and its server ends with the file. */
const LIMIT = Object.freeze({ timeout: 30_000 });
const over = new AbortController();
after(() => over.abort());
/** Never an answer: the person's terminal waits until the browser has answered. @type {Io['prompt']} */
const WAITS = async (_question, { signal } = {}) => {
  const until = AbortSignal.any([over.signal, ...(signal ? [signal] : [])]);
  if (!until.aborted) await once(until, 'abort');
  return null;
};
const OK = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const NO = { status: 1, stdout: '', stderr: '' };

/**
 * A checkout on a machine of its own. `person` is who gh is signed in as, and `installed` whether its deployment is set up already.
 * @param {App} github @param {{ repo?: string, person?: string | null, role?: string, owners?: string, installed?: boolean, env?: string, tty?: boolean, missing?: string[] }} [o]
 */
function machine(github, { repo = REPO, person = null, role, owners, installed = true, env: more = '', tty = false, missing = [] } = {}) {
  const box = fs.mkdtempSync(path.join(github.dir, 'machine-'));
  const [root, home] = ['checkout', 'home'].map((name) => path.join(box, name));
  fs.mkdirSync(home);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  const [owner, name] = repo.split('/');
  if (installed) fs.writeFileSync(path.join(root, ENV), `RT_REPO_OWNER=${owner}\nRT_REPO_NAME=${name}\nRT_GCP_PROJECT=none\n${more}`, { mode: 0o600 });
  if (owners) fs.writeFileSync(path.join(root, PRODUCT), `RT_OWNERS=${owners}\n`);
  /** @type {Record<string, string | undefined>} */
  const env = { ...Object.fromEntries(Object.entries(github.env).filter(([name]) => !/^(?:RT_|GH_TOKEN$|GITHUB_TOKEN$)/.test(name))), HOME: home, XDG_CACHE_HOME: path.join(box, 'cache'), RT_PLATFORM_STANDIN: 'linux' };
  /** @type {string[]} */
  const said = [];
  /** @type {string[]} */
  const noted = [];
  /** @type {(Parameters<Io['prompt']>)[]} */
  const prompted = [];
  /** @type {any} */
  const io = {
    root, home, env, dryRun: false, tty,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      const line = [file, ...args].join(' ');
      if (file === 'sh') return missing.includes(String(args.at(-1))) ? NO : OK(`/usr/bin/${args.at(-1)}\n`);
      if (line.endsWith('remote get-url origin')) return OK(`https://github.com/${repo}.git\n`);
      if (line.startsWith('gh auth status')) return person ? OK(`github.com\n  ✓ Logged in to github.com account ${person} (keyring)\n  - Active account: true\n  - Token scopes: 'repo'\n`) : NO;
      if (line.includes('--get-urlmatch')) return NO;
      return file === 'systemctl' ? OK('running\n') : OK();
    },
    gh: (/** @type {string[]} */ args, /** @type {unknown} */ _input, /** @type {any} */ opts) => {
      assert.equal(opts?.as, 'person', `gh ${args.join(' ')}`);
      if (!person) throw new Error('gh is not signed in');
      if (args[1] === 'user') return JSON.stringify({ id: 7, login: person });
      if (args[1].startsWith('user/memberships/orgs/') && role) return `${role}\n`;
      throw new Error('HTTP 404');
    },
    say: (/** @type {string} */ line) => said.push(line),
    note: (/** @type {string} */ line) => noted.push(line),
    ask: async (/** @type {string} */ question) => (said.push(question), false),
    prompt: (/** @type {Parameters<Io['prompt']>} */ ...given) => (prompted.push(given), WAITS(...given)),
    settings: (over = env) => loadSettings({ env: over, root, localDir: null, repoRoot: root, probes: PROBES }),
  };
  const at = (/** @type {string} */ file) => path.join(root, file);
  return {
    root, home, env, io, said, noted, prompted,
    folder: folderOf(home),
    read: (/** @type {string} */ file) => (fs.existsSync(at(file)) ? parseEnvFile(fs.readFileSync(at(file), 'utf8'), file) : {}),
    /** What the setup could have changed: its two files and the keys kept. */
    state: () => [ENV, PRODUCT].map((file) => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8') : null)).concat(fs.existsSync(folderOf(home)) ? fs.readdirSync(folderOf(home)) : []),
    /** Everything a person or an agent is shown. */
    shown: () => [...said, ...noted].join('\n'),
    /** @param {Record<string, string>} answers @param {{ steps?: Step[], argv?: string[] }} [o] */
    run: async (answers, { steps = [step()], argv = ['--only', 'github-app'] } = {}) => {
      const file = path.join(box, 'answers.json');
      fs.writeFileSync(file, JSON.stringify(answers));
      said.length = 0;
      return main([...argv, '--answers', file], { io, steps });
    },
  };
}

/** @param {{ id: string, [more: string]: any }} f @returns {Step} */
const facts = ({ id, ...f }) => ({ id, title: id, detect: () => f, questions: () => [], apply: () => ({ lines: [], status: 0 }) });
/** The step with no look at this machine's own schedule. @param {Parameters<typeof githubAppStep>[0]} [o] */
const step = (o) => githubAppStep({ checkouts: () => [], napMs: 1, ...o });
const MADE = { 'github-app.app': 'make', 'github-app.RT_OWNERS': 'Ada' };

/** The key as the App's page gives it. @param {ReturnType<typeof machine>} m @param {string} pem */
function downloaded(m, pem) {
  fs.writeFileSync(path.join(m.home, 'key.pem'), pem);
  return { 'github-app.app': 'connect', 'github-app.clientId': 'Iv23exampleclient', 'github-app.key': '~/key.pem' };
}

/** What a browser reads of the one page: where its button posts, and what. @param {string} url */
async function opened(url) {
  const page = await (await fetch(url)).text();
  const field = (/** @type {RegExp} */ re) => String(re.exec(page)?.[1]).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const action = new URL(field(/action="([^"]*)"/));
  return { action, buttons: page.split('<button>').length - 1, state: String(action.searchParams.get('state')), manifest: JSON.parse(field(/name="manifest" value="([^"]*)"/)) };
}

/** The address GitHub sends the browser back to. @param {Awaited<ReturnType<typeof opened>>} page @param {{ code?: string, state?: string }} [o] */
const back = ({ manifest, state }, { code = CODE, state: other = state } = {}) => `${manifest.redirect_url}?code=${code}&state=${other}`;

/** A person who presses the button as soon as the address is said; gives the page and what the browser ended on. @param {ReturnType<typeof machine>} m */
function browser(m) {
  return new Promise((resolve, reject) => {
    m.io.note = (/** @type {string} */ line) => {
      m.noted.push(line);
      const url = /^ {2}(http:\/\/127\.0\.0\.1:\d+\/\S+)$/.exec(line)?.[1];
      if (url) opened(url).then(async (page) => resolve({ page, end: await fetch(back(page), { redirect: 'manual' }) })).catch(reject);
    };
  });
}

// protects: [2966-4b7e73] an App that asks for too much or sends webhooks, a key others can read, and a secret in what a person or an agent sees (process)
test('[2966-31f37b] make: one button, the permissions of the table, no webhook, and the key in a file of its owner alone', LIMIT, async (t) => {
  const github = await githubApp(t);
  const m = machine(github, { tty: true });
  const pressed = browser(m);
  assert.equal(await m.run(MADE, { argv: ['--only', 'github-app', '--json'] }), 0, m.shown());
  const { page, end } = await pressed;
  assert.deepEqual([page.buttons, page.action.origin + page.action.pathname], [1, `https://github.com/organizations/${OWNER}/settings/apps/new`]);
  const { organization_projects: _, ...permissions } = ALL;
  assert.deepEqual(page.manifest.default_permissions, permissions, 'no board, so no permission for one');
  assert.deepEqual([page.manifest.public, page.manifest.hook_attributes.active, page.manifest.default_events, page.manifest.name], [false, false, [], `${NAME} trains`]);
  assert.deepEqual([end.status, end.headers.get('location')], [303, 'https://github.com/apps/example-trains/installations/new']);

  const file = path.join(m.folder, 'example-trains.json');
  assert.deepEqual([fs.statSync(file).mode & 0o777, JSON.parse(fs.readFileSync(file, 'utf8'))], [0o600, github.app]);
  assert.equal(readApp(file).slug, 'example-trains', 'outside every checkout, as the factory reads it');
  assert.deepEqual([m.read(ENV).RT_GITHUB_APP_FILE, m.read(PRODUCT).RT_OWNERS], [KEPT, 'ada']);

  const report = JSON.parse(m.said.join('\n'));
  assert.equal(report.finished, true);
  const everything = m.shown() + m.state().join('\n') + fs.readdirSync(m.home, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'example-trains.json').map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
  for (const secret of [CODE, ...Object.values(SECRETS), github.app.pem.split('\n')[1], page.state]) assert.ok(!everything.includes(secret), 'a secret is shown or kept');
  assert.match(everything, /the trains act as example-trains\[bot\]/);
});

/** One exchange of the test's own, its page opened. @param {Partial<Parameters<typeof oneExchange>[0]>} [o] */
async function exchange(o = {}) {
  /** @type {string[]} */
  const taken = [];
  /** @type {(url: string) => void} */
  let ready = () => {};
  const url = new Promise((resolve) => (ready = resolve));
  const done = oneExchange({
    form: ({ redirect, state }) => ({ title: 'A title', text: 'A text', action: `https://example.invalid/new?state=${state}`, manifest: { redirect_url: redirect }, button: 'Go' }),
    take: async (code) => (taken.push(code), { location: 'https://example.invalid/installed' }),
    ready,
    paste: (signal) => WAITS('', { signal }),
    note: () => {},
    ...o,
  });
  done.catch(() => {});
  return { done, taken, url: await url, page: await opened(await url) };
}
const gone = (/** @type {string} */ url) => assert.rejects(fetch(url), (/** @type {any} */ e) => e.cause?.code === 'ECONNREFUSED', 'the server is gone');
const statusOf = async (/** @type {string} */ url) => (await fetch(url, { redirect: 'manual' })).status;

// protects: an App of somebody else's put in by an answer the setup never asked for, and a server left open (process)
test('[2966-accff1] another state, a second answer and a late one are refused, and the server is gone afterwards', LIMIT, async () => {
  const [held, reached] = [Promise.withResolvers(), Promise.withResolvers()];
  /** @type {string[]} */
  const taken = [];
  const one = await exchange({ take: (code) => (taken.push(code), held.promise) });
  assert.equal(await statusOf(back(one.page, { state: 'x'.repeat(one.page.state.length) })), 403);
  assert.equal(await statusOf(back(one.page, { code: '' })), 400);
  assert.equal(await statusOf(new URL('/', one.url).href), 404, 'the page is at the address the person was told alone');
  const named = http.get(one.url, { headers: { host: 'example.invalid' } });
  assert.equal((await once(named, 'response'))[0].statusCode, 403, 'a name another site gave this address');
  const first = statusOf(back(one.page));
  while (!taken.length) await new Promise(setImmediate);
  assert.equal(await statusOf(back(one.page, { code: 'another' })), 409);
  held.resolve({ location: 'https://example.invalid/installed' });
  assert.deepEqual([await first, (await one.done).location, taken], [303, 'https://example.invalid/installed', [CODE]]);
  await gone(one.url);

  const answer = Promise.withResolvers();
  const left = await exchange({ take: () => (reached.resolve(null), answer.promise) });
  const request = http.get(back(left.page)).on('error', () => {});
  await reached.promise;
  request.destroy();
  assert.equal(await statusOf(back(left.page)), 409);
  answer.resolve({ location: 'https://example.invalid/installed' });
  assert.equal((await left.done).location, 'https://example.invalid/installed', 'a browser that left before its answer ends the wait too');
  await gone(left.url);

  let now = 0;
  const late = await exchange({ limitMs: 600_000, now: () => now });
  now = 600_000;
  assert.equal(await statusOf(back(late.page)), 410);
  await assert.rejects(late.done, /no answer of GitHub came in time/);
  assert.deepEqual(late.taken, []);
  await gone(late.url);

  /** @type {string} */
  let url = '';
  await assert.rejects(oneExchange({ form: () => assert.fail('not opened'), take: async () => assert.fail('not taken'), ready: (at) => (url = at), paste: (signal) => WAITS('', { signal }), note: () => {}, limitMs: 1 }), /no answer of GitHub came in time/);
  await gone(url);

  await assert.rejects(oneExchange({ form: () => assert.fail('not opened'), take: async () => assert.fail('not taken'), ready: (at) => (url = at), paste: async () => null, note: () => {} }), /stopped, so nothing was made/);
  await gone(url);
});

// protects: a person whose browser is on another machine, or who made the App by hand, left without a way in (process)
test('[2966-f2acd3] the address pasted and a key downloaded by hand lead to the same file', LIMIT, async (t) => {
  const github = await githubApp(t);
  const m = machine(github, { tty: true });
  /** @type {(address: string) => void} */
  let pasted = () => {};
  const address = new Promise((resolve) => (pasted = resolve));
  m.io.note = (/** @type {string} */ line) => {
    m.noted.push(line);
    const url = /^ {2}(http:\S+)$/.exec(line)?.[1];
    if (url) opened(url).then((page) => pasted(back(page)));
  };
  const typed = ['not an address', 'https://example.invalid/made?code=x&state=y'];
  m.io.prompt = async (/** @type {string} */ question, /** @type {any} */ o) => (m.prompted.push([question, o]), typed.shift() ?? address);
  assert.equal(await m.run(MADE), 0, m.shown());
  const port = /^ {2}http:\/\/127\.0\.0\.1:(\d+)\//m.exec(m.shown())?.[1];
  assert.ok(m.shown().includes(`ssh -L ${port}:127.0.0.1:${port} `), 'a browser on another machine is given a way to the page');
  assert.ok(m.prompted.length === 3 && m.prompted.every(([, o]) => o?.hidden), 'what is pasted holds the code, so it is not shown');
  assert.deepEqual(m.noted.filter((l) => l.startsWith('❌')).length, 2, 'each wrong address is said');

  const by = machine(github);
  assert.equal(await by.run({ ...downloaded(by, github.app.pem), 'github-app.RT_OWNERS': 'ada' }), 0, by.shown());
  const [one, other] = [m, by].map((x) => fs.readFileSync(path.join(x.folder, 'example-trains.json'), 'utf8'));
  assert.equal(one, other);
  assert.deepEqual([m.read(ENV), m.state()], [by.read(ENV), by.state()]);
  assert.ok(!by.shown().includes(github.app.pem.split('\n')[1]));
});

// protects: a working login taken away for an App that cannot do the work (process)
test('[2966-0455f1] the setting is written only once the checks pass, and a skipped step leaves every setting as it was', LIMIT, async (t) => {
  const { pull_requests: _, ...permissions } = ALL;
  const github = await githubApp(t, { permissions });
  const m = machine(github);
  const before = m.state();
  const answers = { ...downloaded(m, github.app.pem), 'github-app.RT_OWNERS': 'ada' };
  assert.equal(await m.run(answers), 1);
  assert.match(m.shown(), /❌ the App's permissions: pull_requests: write is not given.*: add it at https:\/\/github\.com\/organizations\/example-owner\/settings\/apps\/example-trains\/permissions/);
  assert.match(m.shown(), /nothing is switched on, and the trains sign in as they did before/);
  assert.deepEqual(m.state(), before, 'no setting, no owner and no key is left behind');

  const asked = github.asked().length;
  assert.equal(await m.run({ 'github-app.app': 'skip' }), 0, m.shown());
  assert.deepEqual([m.state(), github.asked().length], [before, asked]);
  assert.equal(await m.run({ ...answers }, { argv: ['--only', 'github-app', '--dry-run'] }), 0, m.shown());
  assert.deepEqual([m.state(), github.asked().length], [before, asked], 'a dry run asks nothing and writes nothing');

  github.set({});
  assert.equal(await m.run(answers), 0, m.shown());
  assert.equal(m.read(ENV).RT_GITHUB_APP_FILE, KEPT);
});

// protects: an App that made the go, or nobody's, be taken for a person's (integration)
test("[2966-1477c8] with no person's login and no owners the step asks who they are, alone and in a full run, and never offers the App", LIMIT, async (t) => {
  const github = await githubApp(t);
  const plan = async (/** @type {ReturnType<typeof machine>} */ m, /** @type {string[]} */ argv = []) => {
    m.said.length = 0;
    assert.equal(await main(['--plan', '--json', ...argv], { io: m.io, steps: [facts({ id: 'machine', gh: { signedIn: false } }), deploymentStep(() => ({ lines: [], status: 0 })), step()] }), 0);
    return JSON.parse(m.said.join('\n')).steps.flatMap((/** @type {any} */ s) => s.questions).filter((/** @type {any} */ q) => q.name.endsWith('.RT_OWNERS'));
  };
  const m = machine(github);
  for (const argv of [[], ['--only', 'github-app']]) {
    const [q, ...more] = await plan(m, argv);
    assert.deepEqual([more, q.name, q.default, q.when], [[], 'github-app.RT_OWNERS', null, { question: 'app', is: ['reuse', 'kept', 'connect', 'make'] }]);
  }
  assert.equal(await m.run(downloaded(m, github.app.pem)), 1);
  assert.match(m.shown(), /give the GitHub logins of those people/);
  assert.equal(await m.run({ ...downloaded(m, github.app.pem), 'github-app.RT_OWNERS': BOT }), 2, "an App's account is no person");
  assert.equal(github.asked().length, 0, 'nothing is asked of GitHub before they are named');

  const has = machine(github, { env: `RT_GITHUB_APP_FILE=${github.file}\n` });
  const [q, ...more] = await plan(has);
  assert.deepEqual([more, q.name, q.default], [[], 'deployment.RT_OWNERS', null], 'an App in use already: the installation asks, and proposes nobody');
  assert.deepEqual(await plan(machine(github, { owners: 'ada' }), ['--only', 'github-app']), [], 'named already');
});

/** The machine step where everything is found but what `m` lacks. */
const MACHINE = () => machineStep({ loginsOf: /** @type {any} */ (() => ({ claude: () => 'the subscription', gcloud: () => null })), wsl: () => false, node: '24.11.0', cores: () => 8, memory: () => 16 * 1024 ** 3 });
/** A step whose reading the App changes, as the installation's own is. @param {string[]} seen @returns {Step} */
const reader = (seen) => ({ id: 'machine-install', title: 'reads the host', detect: (io) => ({ app: io.settings().get('githubAppFile') }), questions: () => [], apply: (f) => (seen.push(f.app), { lines: [], status: 0 }) });

// protects: a finished install that reads as broken for a login it no longer needs, or a real failure lost with it (process)
test('[2966-fae869] a full run that connects the App with no login of a person ends finished, and another failure stands', LIMIT, async (t) => {
  const github = await githubApp(t);
  const full = async (/** @type {{ missing?: string[], app?: boolean }} */ { missing, app = true } = {}) => {
    const m = machine(github, { installed: false, missing });
    /** @type {string[]} */
    const seen = [];
    const steps = [MACHINE(), facts({ id: 'keys', claude: 'found' }), deploymentStep(() => ({ lines: [], status: 0 })), step(), reader(seen)];
    const code = await m.run(app ? { ...downloaded(m, github.app.pem), 'github-app.RT_OWNERS': 'ada' } : {}, { steps, argv: ['--json'] });
    return { m, code, seen, report: JSON.parse(m.said.join('\n')) };
  };
  const without = await full({ app: false });
  assert.deepEqual([without.code, without.report.unfinished.map((/** @type {string} */ u) => u.split(':').slice(0, 2).join(':'))], [1, ['gh: not signed in to github.com', 'git: no credential helper for https']]);

  const { m, code, seen, report } = await full();
  assert.deepEqual([code, report.finished, report.unfinished], [0, true, []], m.said.join('\n'));
  assert.deepEqual(report.steps.map((/** @type {any} */ s) => [s.id, s.status]), [['machine', 0], ['keys', 0], ['deployment', 0], ['github-app', 0], ['machine-install', 0]]);
  assert.doesNotMatch(JSON.stringify(report), /❌|gh auth login|not signed in|no credential helper/);
  assert.match(JSON.stringify(report.steps[0]), /the factory signs in as its own GitHub App/);
  assert.deepEqual(report.next.map((/** @type {any} */ n) => n.what), ['nothing is left: read the installation again any time']);
  assert.deepEqual([seen, m.read(ENV).RT_GITHUB_APP_FILE, m.read(PRODUCT).RT_OWNERS], [[KEPT], KEPT, 'ada']);

  const broken = await full({ missing: ['tmux'] });
  assert.deepEqual([broken.code, broken.report.finished, broken.report.unfinished.length, broken.report.next.map((/** @type {any} */ n) => n.step)], [1, false, 1, ['machine']]);
  assert.match(broken.report.unfinished[0], /^tmux: missing/);
});

// protects: an App and a key made for every repository, or one account's App put on another's (process)
test('[2966-50a8f0] a second repository of the account goes on the App this machine has, and one of another account is not offered it', LIMIT, async (t) => {
  const second = `${OWNER}/second-repo`;
  const github = await githubApp(t, { repos: [REPO, second] });
  const first = machine(github, { owners: 'ada', env: `RT_GITHUB_APP_FILE=${github.file}\n` });
  const steps = [step({ checkouts: () => [first.root] })];
  const m = machine(github, { repo: second, owners: 'ada' });
  assert.equal(await main(['--plan', '--json', '--only', 'github-app'], { io: m.io, steps }), 0);
  const [q] = JSON.parse(m.said.join('\n')).steps[0].questions;
  assert.deepEqual([q.choices[0], q.default], ['reuse', 'skip']);
  assert.match(q.text, /reuse: the App example-trains, which another repository on this machine uses/);

  github.set({ repos: [REPO] });
  assert.equal(await m.run({ 'github-app.app': 'reuse' }, { steps }), 1);
  assert.match(m.shown(), /❌ the App is installed on the repository: .*: add the repository at https:\/\/github\.com\/apps\/example-trains\/installations\/new/);
  assert.equal(m.read(ENV).RT_GITHUB_APP_FILE, undefined);

  m.io.tty = true;
  m.io.note = (/** @type {string} */ line) => {
    m.noted.push(line);
    if (line.includes('/installations/new')) github.set({ repos: [REPO, second] });
  };
  assert.equal(await m.run({ 'github-app.app': 'reuse' }, { steps }), 0, m.shown());
  assert.deepEqual([m.read(ENV).RT_GITHUB_APP_FILE, fs.existsSync(m.folder)], [github.file, false], 'the same file, and no other');
  assert.ok(!github.asked().some((r) => r.path.startsWith('/app-manifests')));

  const other = machine(github, { repo: 'another-owner/a-repo', owners: 'ada' });
  assert.equal(await other.run({ 'github-app.app': 'reuse' }, { steps }), 2);
  assert.match(other.shown(), /github-app\.app: is not valid/);
  assert.equal(await other.run(downloaded(other, github.app.pem), { steps }), 1);
  assert.match(other.shown(), /the App example-trains is example-owner's, and a private App goes on its own account's repositories alone/);
});

// protects: a dry run that says yes to what the run itself refuses, or names the repository of a copied file (process)
test("a dry run over a copied settings file speaks of the corrected repository, and holds an App's answer to the one it was offered for", LIMIT, async (t) => {
  const old = `${OWNER}/older-repo`;
  const github = await githubApp(t, { repos: [REPO, old] });
  const first = machine(github, { owners: 'ada', env: `RT_GITHUB_APP_FILE=${github.file}\n` });
  const m = machine(github, { repo: old, owners: 'ada' });
  const { run } = m.io;
  m.io.run = (/** @type {string} */ file, /** @type {string[]} */ args) => (args.join(' ').endsWith('remote get-url origin') ? OK(`https://github.com/${REPO}.git\n`) : run(file, args));
  const before = m.state();
  const dry = (/** @type {string} */ app) => m.run({ 'github-app.app': app }, { steps: [facts({ id: 'machine' }), deploymentStep(() => ({ lines: [], status: 0 })), step({ checkouts: () => [first.root] })], argv: ['--dry-run'] });
  await dry('make');
  assert.match(m.shown(), new RegExp(`would make an App for ${REPO} with you`));
  assert.equal(await dry('reuse'), 1);
  assert.match(m.shown(), new RegExp(`❌ reuse was your answer for the App example-trains and ${old}, and the repository is ${REPO}: answer again, .*--only github-app. shows which Apps there are for it; nothing is switched on`));
  assert.deepEqual(m.state(), before);
});

// protects: an App made and not switched on left behind for another repository's (process)
test('a new App that did not work yet is finished by its own answer, beside the App another repository uses', LIMIT, async (t) => {
  const { checks: _, ...permissions } = ALL;
  const github = await githubApp(t, { permissions });
  const first = machine(github, { owners: 'ada', env: `RT_GITHUB_APP_FILE=${github.file}\n` });
  const steps = [step({ checkouts: () => [first.root] })];
  const m = machine(github, { owners: 'ada', tty: true });
  const pressed = browser(m);
  assert.equal(await m.run({ 'github-app.app': 'make' }, { steps }), 1);
  await pressed;
  assert.match(m.shown(), /the App is made and its key is kept in ~\/\.config\/rt-train\/github-apps\/example-trains\.json: mend what is said above, then .* and answer kept/);
  assert.equal(m.read(ENV).RT_GITHUB_APP_FILE, undefined);
  github.set({});
  m.said.length = 0;
  assert.equal(await main(['--plan', '--json', '--only', 'github-app'], { io: m.io, steps }), 0);
  assert.deepEqual(JSON.parse(m.said.join('\n')).steps[0].questions[0].choices.slice(0, 2), ['reuse', 'kept']);
  assert.equal(await m.run({ 'github-app.app': 'kept' }, { steps }), 0, m.shown());
  assert.equal(m.read(ENV).RT_GITHUB_APP_FILE, KEPT);
});

// protects: an App offered where there is none, a dead end for who may not make one, and a key passed from hand to hand (process)
test('[2966-9bd734] another host is not offered it, who may not make one is told who can, and a second machine brings a key of its own', LIMIT, async (t) => {
  const github = await githubApp(t);
  const away = machine(github);
  away.io.host = { ...chosenHost(), host: 'code.example' };
  assert.equal(await main(['--plan', '--json'], { io: away.io, steps: [shipped] }), 0);
  assert.deepEqual(JSON.parse(away.said.join('\n')).steps[0].questions, []);
  assert.equal(await away.run({}, { steps: [shipped] }), 0);
  assert.match(away.shown(), /➖ not offered: your repository is not on GitHub/);

  const before = github.asked().length;
  const member = machine(github, { person: 'bob', role: 'member', owners: 'ada', tty: true });
  const state = member.state();
  assert.equal(await member.run({ 'github-app.app': 'make' }), 0, member.shown());
  assert.match(member.shown(), /an owner of example-owner can make an App for it.*https:\/\/github\.com\/orgs\/example-owner\/people\?query=role%3Aowner.*your own login goes on working/);
  github.set({ owner: 'User' });
  const guest = machine(github, { person: 'bob', owners: 'ada', tty: true });
  assert.equal(await guest.run({ 'github-app.app': 'make' }), 0, guest.shown());
  assert.match(guest.shown(), /➖ only example-owner can make an App for a repository of example-owner, and gh is signed in here as bob/);
  assert.deepEqual([member.state(), guest.state(), [member, guest].flatMap((m) => m.noted)], [state, state, []]);
  assert.ok(github.asked().slice(before).every((r) => r.path === `/users/${OWNER}`));

  const { privateKey: pem, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  github.set({ keys: [publicKey] });
  const next = machine(github, { owners: 'ada' });
  assert.equal(await next.run(downloaded(next, pem)), 0, next.shown());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(next.folder, 'example-trains.json'), 'utf8')), { ...github.app, pem });

  const was = next.state();
  assert.equal(await next.run(downloaded(next, github.app.pem)), 1, 'another key of the App, with no yes');
  assert.match(next.shown(), /holds another key of the App example-trains already, and it is not written over without your yes/);
  assert.deepEqual([next.state(), JSON.parse(fs.readFileSync(path.join(next.folder, 'example-trains.json'), 'utf8')).pem], [was, pem]);
  assert.equal(await next.run({ ...downloaded(next, github.app.pem), 'github-app.replace': 'yes' }), 0, next.shown());
  assert.deepEqual([next.state(), JSON.parse(fs.readFileSync(path.join(next.folder, 'example-trains.json'), 'utf8')).pem], [was, github.app.pem]);
});

// protects: a person told that anyone may give a go where an App makes it nobody, and a train whose Authority names the App (integration)
test('with an App, nobody named is nobody, and the proof train names the first of those who give a go', LIMIT, async (t) => {
  const github = await githubApp(t);
  const whose = async (/** @type {string} */ env) => {
    const m = machine(github, { env });
    await m.run({}, { steps: [facts({ id: 'machine', gh: { signedIn: false } }), deploymentStep(() => ({ lines: [], status: 0 }))], argv: ['--dry-run'] });
    return /whose go a train accepts: (.*)/.exec(m.shown())?.[1];
  };
  const on = `RT_GITHUB_APP_FILE=${github.file}\n`;
  assert.match(String(await whose(on)), /^nobody, until you name them here/);
  assert.match(String(await whose('')), /^anyone, as before, .*; with an account of the trains' own on GitHub, nobody until then$/);

  const authority = (/** @type {string} */ env) => {
    const m = machine(github, { owners: 'ada,bob', env });
    /** @type {string[]} */
    const bodies = [];
    const gh = (/** @type {string[]} */ args, /** @type {unknown} */ input) => {
      if (args[0] !== 'issue') return args[1] === 'user' ? '{"id":7,"login":"carol"}' : '{"title":"Phase 1"}';
      if (args[1] === 'list') return '[]';
      bodies.push([...args, String(input)].join('\n'));
      return 'made, and no address';
    };
    const shape = /** @type {const} */ ({ short: 'S', goal: 'g', kind: 'standard', lanes: '1', later: 'l' });
    assert.throws(() => fileTrain({ settings: loadSettings({ env: { ...m.env, RT_VERSION_LINE: '0.5' }, root: m.root, localDir: null, repoRoot: m.root, probes: PROBES }), root: systemRoot(), env: m.env, versionFile: 'VERSION', gh: /** @type {any} */ (gh), git: /** @type {any} */ ((/** @type {string[]} */ args) => OK(args[0] === 'show' ? '0.5.3\n' : 'a1b2c3d\n')) }, {}, () => ({ shape, bodies: [], cars: () => [{ number: 5, title: 'A car', touches: 'x' }] })), /named no issue for/);
    return /^## Authority \((.*), <date of the go>\)$/m.exec(bodies.join('\n'))?.[1];
  };
  assert.deepEqual([authority(on), authority('')], ['ada', 'carol']);
});

// protects: an undo that leaves the App on, takes a person's line with it, or deletes a key another installation uses (integration)
test('the undo takes the setting and the kept tokens, and leaves the key, the owners and every other line', LIMIT, async (t) => {
  const github = await githubApp(t);
  const m = machine(github, { owners: 'ada' });
  const clean = [m.read(ENV), m.read(PRODUCT)];
  assert.equal(await m.run(downloaded(m, github.app.pem)), 0, m.shown());
  const tokens = path.join(String(m.env.XDG_CACHE_HOME), 'rt-github-app-tokens');
  fs.mkdirSync(tokens, { recursive: true });
  /** @type {string[]} */
  const said = [];
  assert.equal(await undo({ root: m.root, env: m.env, say: (line) => said.push(line) }), 0, said.join('\n'));
  assert.deepEqual([m.read(ENV), m.read(PRODUCT), fs.readdirSync(m.folder), fs.existsSync(tokens)], [...clean, ['example-trains.json'], false]);
  assert.match(said.join('\n'), /until you delete it there: https:\/\/github\.com\/organizations\/example-owner\/settings\/apps\/example-trains\/advanced/);
  assert.equal(await undo({ root: m.root, env: m.env, say: (line) => said.push(line) }), 0);
  assert.equal(said.at(-1), 'no GitHub App is connected here: nothing to undo');
});

// protects: an App called none, or a person who set none told that one is connected (integration)
test('the value none is no App: nothing to undo, and connecting one takes its line', LIMIT, async (t) => {
  const github = await githubApp(t);
  const m = machine(github, { owners: 'ada', env: 'RT_GITHUB_APP_FILE=none\n' });
  const before = m.state();
  /** @type {string[]} */
  const said = [];
  assert.equal(await undo({ root: m.root, env: m.env, say: (line) => said.push(line) }), 0);
  assert.deepEqual([said, m.state()], [['no GitHub App is connected here: nothing to undo'], before]);
  assert.equal(await main(['--plan', '--json', '--only', 'github-app'], { io: m.io, steps: [step()] }), 0);
  const [q] = JSON.parse(m.said.join('\n')).steps[0].questions;
  assert.deepEqual([q.current, q.choices], [undefined, ['connect', 'make', 'skip']]);
  assert.equal(await m.run({ 'github-app.app': 'skip' }), 0);
  assert.match(m.shown(), /no App: the trains use your own login/);
  assert.equal(await m.run(downloaded(m, github.app.pem)), 0, m.shown());
  assert.equal(m.read(ENV).RT_GITHUB_APP_FILE, KEPT);
});

// protects: a conversation that asks for a key's path of a person who skipped, or never asks one who connects (integration)
test('a question that waits for another answer is asked only after it, and the count follows', LIMIT, async (t) => {
  const github = await githubApp(t);
  const talk = async (/** @type {string[]} */ typed) => {
    const m = machine(github, { owners: 'ada', tty: true });
    m.io.prompt = async () => typed.shift() ?? null;
    assert.equal(await main([], { io: m.io, steps: [step()] }), 1, 'the run itself waits for a yes');
    return m.said.filter((l) => l.startsWith('Step ') || / to answer/.test(l)).map((l) => l.split(',')[0]);
  };
  assert.deepEqual(await talk(['skip']), ['1 question to answer', 'Step 1 of 1 · question 1 of 1']);
  assert.deepEqual(await talk(['connect', 'Iv23exampleclient', '~/key.pem', 'no']), ['1 question to answer', 'Step 1 of 1 · question 1 of 1', ...[2, 3, 4].map((n) => `Step 1 of 1 · question ${n} of 4`)]);
});
