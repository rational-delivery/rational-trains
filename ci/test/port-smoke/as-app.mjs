// The walk's world on GitHub itself (#2968): its own adapter and runners as the factory's App, which the setup's step switches on;
// gh answered by app-github.mjs, git by a private repository, and the car under its own identity. The machine has no login of a person:
// whatever asks for one is in `asked` of traps.mjs or a `person` row of `calls`.
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { takeOwnGit } from '../../../lib/code-host/own-git.mjs';
import { portsOf, productRepo, valueOf } from '../../../lib/code-host/hosts.mjs';
import { ENV_FILE, parseEnvFile } from '../../../lib/settings.mjs';
import { REPO } from '../../../lib/test-names.mjs';
import { STATUS_MARK } from '../../../quality/ride.mjs';
import { query } from '../../../quality/sqlite-journal.mjs';
import { latestSql } from '../../../train/ingest.mjs';
import { liveSh } from '../../../train/release-queue.mjs';
import { MARK as SIGNAL_MARK } from '../../../train/signal-post.mjs';
import { githubApp } from '../fixtures/github-app.mjs';
import { privateRemote } from '../fixtures/private-remote.mjs';
import { copySystem } from '../fixtures/product.mjs';
import { store } from './app-github.mjs';
import { BRANCH, mainOf, TRAIN, TRUNK } from './world.mjs';

const FLOW = '.github/workflows/ci.yml';
export const OWNERS = Object.freeze(['ada', 'bea']);
export const BOT = 'example-trains[bot]';
const ORIGIN = `https://github.com/${REPO}.git`;
const HOUR_MS = 61 * 60_000;
const [TRAPS, CLOCK, GH, APP] = ['traps.mjs', 'app-clock.mjs', 'app-github.mjs', '../fixtures/github-app.mjs'].map((name) => fileURLToPath(new URL(name, import.meta.url)));
/** What leads a process to the stand-ins, in order: the App's `fetch` goes through the traps'. */
const LEADS = [TRAPS, APP, CLOCK];

const gitAt = (/** @type {string} */ cwd) => (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A push that brings a change to a workflow which no branch here has takes that permission, as on GitHub; `log` keeps that it did. @param {string} log */
const workflowsHook = (log) => `#!/bin/sh
[ -n "$(git rev-list -n 1 "$3" --not --all -- .github/workflows)" ] || exit 0
lacks=true; [ "$MAY_WORKFLOWS" = write ] && lacks=false
echo '{"call":"git push '"$1"'","permission":"workflows","level":"write","lacks":'$lacks'}' >> '${log}'
[ $lacks = false ] || { echo 'refusing to allow a GitHub App to create or update a workflow without workflows permission' >&2; exit 1; }
`;

/** GitHub: its state, its App, and the product's repository with main and the train's branch. @param {import('node:test').TestContext} t @param {string} dir */
async function gitHub(t, dir) {
  const app = await githubApp(t);
  const remote = await privateRemote(t, { repo: REPO, ledger: app.ledger });
  const place = { state: path.join(dir, 'github.json'), log: path.join(dir, 'gh.jsonl'), ledger: app.ledger, bare: remote.bare, repo: REPO, login: BOT };
  fs.writeFileSync(place.log, '');
  fs.writeFileSync(place.state, JSON.stringify({ owners: OWNERS, next: 1, issues: {}, pulls: {}, comments: [], checks: {}, board: {}, refuse: null }));
  /** What each call needed, and what it lacked; a read of the alerts goes by no gh, so the App's stand-in has it. */
  const calls = () => [
    ...fs.readFileSync(place.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    ...app.asked().filter((r) => r.path.includes('/dependabot/')).map((r) => ({ call: `GET ${r.path}`, permission: 'vulnerability_alerts', level: 'read', lacks: r.status === 403 })),
    ...remote.signedIn().map((r) => ({ call: `git ${r.does}`, permission: 'contents', level: r.does === 'push' ? 'write' : 'read', lacks: !r.taken })),
  ];
  return { app, remote, place, calls, kept: store(place), bare: gitAt(remote.bare) };
}

/** This process's environment on a machine with no login: gh is GitHub's stand-in, and git's own helper is a trap. @param {Awaited<ReturnType<typeof gitHub>>} github @param {string} dir */
async function machine({ app, remote, place }, dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(dir, 'place.json'), JSON.stringify(place));
  // No preload of a test's is for it: it asks the App's stand-in what time it is.
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nunset NODE_OPTIONS\nexec '${process.execPath}' '${GH}' '${path.join(dir, 'place.json')}' "$@"\n`, { mode: 0o755 });
  const [home, asked] = [String(process.env.HOME), String(process.env.RT_SMOKE_ASKED)];
  fs.writeFileSync(path.join(home, '.gitconfig'), `${remote.config}[user]\n\tname = t\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[credential]\n\thelper = "!f() { echo \\"git asked a person's helper: $1\\" >> '${asked}'; }; f"\n`);
  const led = { RT_SMOKE_HERE: 'yes', RT_SMOKE_ASKED: asked, STAND_IN_GITHUB_APP: app.env.STAND_IN_GITHUB_APP, STAND_IN_CLOCK: app.ledger.worldFile };
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_REPO', 'GH_HOST', 'RT_GITHUB_APP_FILE', 'RT_GITHUB_ALERTS_TOKEN']) delete process.env[name];
  Object.assign(process.env, led, { RT_OWNERS: OWNERS.join(), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', NODE_OPTIONS: LEADS.map((file) => `--import=${file}`).join(' '), PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  await import('./app-clock.mjs');
  return { home, led };
}

/** The checkout the train works in, and its repository on GitHub. @param {Awaited<ReturnType<typeof gitHub>>} github @param {string} dir */
function product({ remote, place, bare }, dir) {
  const repo = path.join(dir, 'work');
  const git = gitAt(repo);
  const put = (/** @type {Record<string, string>} */ files, /** @type {string} */ message) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), text);
    }
    git('add', '-A');
    git('commit', '-qm', message);
  };
  gitAt(dir)('init', '-q', repo);
  put({ ...mainOf(FLOW), 'rational-trains.product.conf': `RT_AUTOPILOT=full\nRT_OWNERS=${OWNERS.join()}\n` }, 'main');
  fs.mkdirSync(path.dirname(remote.bare), { recursive: true });
  gitAt(dir)('clone', '-q', '--bare', repo, remote.bare);
  bare('branch', TRUNK, 'main');
  fs.writeFileSync(path.join(remote.bare, 'hooks', 'update'), workflowsHook(place.log), { mode: 0o755 });
  git('remote', 'add', 'origin', ORIGIN);
  return { repo, git, put };
}

/** The installation: a checkout of the product with the system in it, whose processes start as cron and a shell start one, with nothing of the factory's in their environment. @param {string} dir @param {{ remote: { bare: string }, led: Record<string, string> }} o */
function installation(dir, { remote, led }) {
  const root = path.join(dir, 'product');
  gitAt(dir)('clone', '-q', remote.bare, root);
  const git = gitAt(root);
  git('remote', 'set-url', 'origin', ORIGIN);
  fs.appendFileSync(path.join(root, '.git/info/exclude'), `rational-trains/\n${ENV_FILE}\n`);
  const [owner, name] = REPO.split('/');
  fs.writeFileSync(path.join(root, ENV_FILE), `RT_REPO_OWNER=${owner}\nRT_REPO_NAME=${name}\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\nRT_PRIMARY_FOLLOWS_MAIN=yes\n`, { mode: 0o600 });
  const system = copySystem(path.join(root, 'rational-trains'), { tests: false });
  // A car's environment is an allowlist, so a process in it is led to the stand-ins by the copy's own file of the App.
  const [account, leader] = [path.join(system, 'lib/code-host/github/app/account.mjs'), path.join(dir, 'led.mjs')];
  fs.writeFileSync(leader, `for (const [k, v] of Object.entries(${JSON.stringify(led)})) process.env[k] ??= v;\nif (!process.env.NODE_OPTIONS) for (const file of ${JSON.stringify(LEADS)}) await import(file);\n`);
  fs.writeFileSync(account, `import ${JSON.stringify(leader)};\n${fs.readFileSync(account, 'utf8')}`);
  const env = { ...Object.fromEntries(['HOME', 'PATH', 'NODE_OPTIONS', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT'].map((k) => [k, process.env[k]])), ...led };
  const ran = (/** @type {string} */ cmd, /** @type {string[]} */ args, more = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env: { ...env, ...more }, timeout: 120_000 });
  return { root, system, git, ran, run: (/** @type {string} */ tool, /** @type {string[]} */ args) => ran(process.execPath, [path.join(system, tool), ...args]) };
}

/** What a process printed, where it did what it was asked. @param {{ status: number | null, stdout: string, stderr: string }} r */
export const passed = (r) => (assert.equal(r.status, 0, `${r.stdout}${r.stderr}`), r.stdout);

/** The setup's step on the installation, with the key a person downloaded; gives the App's file as the settings then name it. @param {ReturnType<typeof installation>} station @param {{ dir: string, home: string, app: { client_id: string, pem: string } }} o */
function switchedOn(station, { dir, home, app }) {
  fs.writeFileSync(path.join(home, 'key.pem'), app.pem);
  const answers = path.join(dir, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ 'github-app.app': 'connect', 'github-app.clientId': app.client_id, 'github-app.key': '~/key.pem' }));
  passed(station.run('train/setup/wizard.mjs', ['--only', 'github-app', '--answers', answers]));
  return parseEnvFile(fs.readFileSync(path.join(station.root, ENV_FILE), 'utf8'), ENV_FILE).RT_GITHUB_APP_FILE;
}

/** A second machine's key of the same App, and its own folder of kept tokens. @param {string} dir */
function anotherKey(dir, { client_id, slug }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const file = path.join(dir, 'second-key.json');
  fs.writeFileSync(file, JSON.stringify({ client_id, slug, pem: privateKey }), { mode: 0o600 });
  return { publicKey, env: { RT_GITHUB_APP_FILE: file, XDG_CACHE_HOME: path.join(dir, 'second-cache') } };
}

/**
 * The world, its App connected. @param {import('node:test').TestContext} t what ends it with the file @param {string} dir a folder of the test's own
 */
export async function asApp(t, dir) {
  const github = await gitHub(t, dir);
  const { app, kept, bare } = github;
  const { home, led } = await machine(github, dir);
  const { repo, git, put } = product(github, dir);
  const station = installation(dir, { remote: github.remote, led });
  process.env.RT_GITHUB_APP_FILE = switchedOn(station, { dir, home, app: app.app });
  takeOwnGit({ cwd: repo });
  git('fetch', '-q', 'origin');

  const second = anotherKey(dir, app.app);
  const world = (/** @type {object} */ more) => app.set({ ...JSON.parse(fs.readFileSync(app.ledger.worldFile, 'utf8')), ...more });
  world({ keys: [second.publicKey] });
  let hours = 0;
  const ran = [];
  const live = liveSh({ waits: [] });
  const ports = portsOf(productRepo());
  const issueOf = (/** @type {number} */ n) => kept.read().issues[n];
  const tip = (/** @type {string} */ branch) => bare('rev-parse', `refs/heads/${branch}`).trim();
  const prs = () => Object.values(kept.read().pulls).map((p) => ({ ...p, head: p.head ?? tip(p.branch) }));
  /** One command of the car's agent, in its own identity. */
  const asCar = (/** @type {string[]} */ ...command) => station.run('train/car-identity.mjs', ['run', '--worktree', repo, '--', ...command]);
  const host = path.join(station.system, 'train/host.mjs');
  const boxes = (/** @type {string} */ by, /** @type {string} */ mark) => kept.edit(by, TRAIN, issueOf(TRAIN).body.replace(/^- \[[ x]\] (\*\*(?:Go|Authority)\*\*)/gm, `- [${mark}] $1`));

  return {
    github, station, second, world, asCar, host, home,
    ...{ stops: false, flow: FLOW, gh: undefined, repo, git, put, ports, ...ports, ran, issueOf, prs, tip },
    prOf: (/** @type {number} */ n) => prs().find((p) => p.number === n),
    file: (/** @type {any} */ issue) => valueOf(ports.tracker.createIssue(issue)).number,
    say: (/** @type {string} */ sha, /** @type {Record<string, string>} */ states) => kept.change((s) => void (s.checks[sha] = states)),
    sh: (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {object} */ opts) => (['git', 'gh'].includes(cmd) ? live(cmd, args, opts) : (ran.push([cmd, ...args].join(' ')), '')),
    /** An hour and a minute, for GitHub and for this machine. */
    later: () => world({ clockMs: (hours += 1) * HOUR_MS }),
    /** The token of the next call of this name is taken back as the call comes, before its time. */
    refuseNext: (/** @type {string} */ call) => kept.change((s) => void (s.refuse = call)),
    /**
     * Before it, what an owner's login wrote while there was no App. Then each owner in turn, in a browser of their own: a go, taken back,
     * and the other's, which stands. @param {() => Promise<unknown>} ingest
     */
    give: async (ingest) => {
      for (const mark of [STATUS_MARK, SIGNAL_MARK]) kept.comment(OWNERS[0], TRAIN, `${mark}\nwritten before the App`);
      const given = [];
      for (const by of OWNERS) {
        if (given.length) boxes(by, ' ');
        boxes(by, 'x');
        await ingest();
        given.push(new Map((await query(latestSql([TRAIN]).sqlite)).map((r) => [String(r.input), String(r.value)])));
      }
      return given;
    },
    push: () => passed(asCar('git', 'push', '-q', 'origin', BRANCH)),
    open: (/** @type {any} */ { branch, target, title, car, summary }) => Number(/\/pull\/(\d+)\n$/.exec(passed(asCar('node', host, 'pr', 'create', '--base', target, '--head', branch, '--title', `${title} (#${car})`, '--body', `${summary}\n\nCloses #${car}`)))?.[1]),
  };
}
