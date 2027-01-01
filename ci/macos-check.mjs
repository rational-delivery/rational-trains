#!/usr/bin/env node
// @ts-check
// node ci/macos-check.mjs [--help]: the one Mac acceptance run (#193), from a clean checkout of the train branch; its report goes on #193.
// Exit 0 every stage PASS or SKIP, 1 a FAIL, 2 the cleanup FAIL, 3 not macOS (before any stage), 64 usage.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { childEnv } from '../cloud-reviewer/claude-pr.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { serviceOf, signedIn } from '../lib/claude-login.mjs';
import { chosenHost } from '../lib/code-host/hosts.mjs';
import { OBSOLETE_FILE } from '../lib/deployment-obsolete.mjs';
import { stateDir } from '../lib/files.mjs';
import { contentsOf, sha256 } from '../lib/laid.mjs';
import { agentFile, agentState, guiDomain, LABEL_PREFIX, labelOf, loadAgent, readAgent, renderAgent, unloadAgent } from '../lib/launchd.mjs';
import { moveLaid } from '../lib/lay-worktree.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../lib/pin.mjs';
import { jobEnv, kernelOf, REFUSED } from '../lib/platform.mjs';
import { isMainModule, MACHINE_NAMES, OLD_MACHINE_NAMES } from '../lib/settings.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { runner } from '../lib/command-result.mjs';
import { asLaunchd } from '../train/dispatch-cron.mjs';
import { afterTick } from '../train/schedule-move.mjs';
import { accountsOf, defaultAccount } from '../train/usage.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const USAGE = 'usage: node ci/macos-check.mjs   (macOS 13+, a logged-in desktop session, a clean checkout; about 15 minutes)';
const GUARDED = Object.freeze(['.rational-trains', `.config/${MACHINE_NAMES.dir}`, `.config/${OLD_MACHINE_NAMES.dir}`, '.gstack', 'Library/LaunchAgents']);
/** A shell's own dispatcher, gate or settings names would point a child at the real checkout, state or logs. */
const MOVES_A_PLACE = /^(?:DISPATCH_|RT_|RATIO_|GATE_|WATCHDOG_|TRAIN_WATCH_)/;
const GIT_ID = { GIT_AUTHOR_NAME: 'rtcheck', GIT_AUTHOR_EMAIL: 'rtcheck@localhost', GIT_COMMITTER_NAME: 'rtcheck', GIT_COMMITTER_EMAIL: 'rtcheck@localhost' };
/** launchd-macos.test.mjs's throwaway label, `smoke-<its pid>`, which the tests stage cannot know. */
const SMOKE = `${LABEL_PREFIX}.smoke-`;
const isSmoke = (/** @type {string} */ label) => label.startsWith(SMOKE) && /^\d+$/.test(label.slice(SMOKE.length));
const NOT_YET = [
  'Not checked before 0.7.13: Google Cloud bring-up (#201); the wizard\'s own machine install and folder trust (#202); telemetry (#204, #205);',
  'Claude through an API key (#206); the proof car, a full train and a release on a real GitHub repository (#207, #208); the push to a phone;',
  'a real night (sleep, the Login Items switch after a restart, a checkout in a protected folder over hours); a tick that starts a conductor.',
];

const pass = (text = '') => ({ mark: 'PASS', text });
const fail = (/** @type {string} */ text) => ({ mark: 'FAIL', text });
const skip = (/** @type {string} */ text) => ({ mark: 'SKIP', text });
const firstLine = (/** @type {unknown} */ e) => String(e instanceof Error ? e.message : e).trim().split('\n')[0];
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const mark = (/** @type {boolean} */ ok) => (ok ? '✓' : '✗');

/** Names, sizes and modification times under the guarded folders. @param {string} home */
function snapshot(home) {
  const seen = new Map();
  const walk = (/** @type {string} */ p) => {
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!s) return;
    seen.set(p, `${s.size} ${s.mtimeMs}`);
    if (s.isDirectory()) for (const name of fs.readdirSync(p)) walk(path.join(p, name));
  };
  for (const dir of GUARDED) walk(path.join(home, dir));
  return seen;
}

/** @param {Map<string, string>} a @param {Map<string, string>} b */
const changed = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p) !== b.get(p)).sort();

/** @param {number | undefined} pid @param {NodeJS.Signals | 0} signal */
function group(pid, signal) {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** @param {{ env: NodeJS.ProcessEnv, home: string, pid: number, tmp: string }} o */
export function contextOf({ env, home, pid, tmp }) {
  const scratch = fs.mkdtempSync(path.join(tmp, `rtcheck-${pid}-`));
  const [gcloud, tmux] = [path.join(scratch, 'gcloud'), path.join(scratch, 'tmux')];
  const own = new RegExp(`^${LABEL_PREFIX.replace(/\./g, '\\.')}\\.(?:(?:dispatcher|watchdog)\\.rtcheck|rtcheck-usage)-${pid}$`);
  const ctx = {
    pid, home, scratch, own, dep: `rtcheck-${pid}`, scratchHome: path.join(scratch, 'home'), tmux, stopped: false,
    labels: new Set(), groups: new Set(), facts: /** @type {Record<string, string>} */ ({}), smokeBefore: /** @type {Set<string> | null} */ (null),
    env: /** @type {NodeJS.ProcessEnv} */ ({ ...Object.fromEntries(Object.entries(env).filter(([k]) => !MOVES_A_PLACE.test(k))), ...GIT_ID, RT_GCP_PROJECT: 'none', CLOUDSDK_CONFIG: gcloud, TMUX_TMPDIR: tmux, GIT_TERMINAL_PROMPT: '0' }),
    /** Only a label of this run is ever loaded, kicked or booted out. @param {string} label */
    claim(label) {
      if (!own.test(label)) throw new Error(`${label} is not this run's label`);
      ctx.labels.add(label);
      return label;
    },
  };
  for (const dir of [ctx.scratchHome, gcloud, tmux]) fs.mkdirSync(dir, { recursive: true });
  return ctx;
}
/** @typedef {ReturnType<typeof contextOf>} Ctx */
/** @typedef {{ status: number | null, out: string, err: string }} Ran */

/** Detached, so the cleanup ends the child's whole process group. @param {Ctx} ctx @param {string} command @param {string[]} args @returns {Promise<Ran>} */
function run(ctx, command, args, { cwd = ROOT, env = {}, timeoutMs = 600_000, clean = false, always = false } = {}) {
  return new Promise((resolve) => {
    if (ctx.stopped && !always) return resolve({ status: null, out: '', err: 'interrupted' });
    const child = spawn(command, args, { cwd, env: clean ? env : { ...ctx.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (child.pid) ctx.groups.add(child.pid);
    let [out, err] = ['', ''];
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => group(child.pid, 'SIGKILL'), timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ status: null, out, err: e.message });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      if (!group(child.pid, 0)) ctx.groups.delete(child.pid);
      resolve({ status, out, err });
    });
  });
}

/** @param {Ctx} ctx */
const listed = async (ctx) => (await run(ctx, 'launchctl', ['list'], { always: true })).out.split('\n').map((l) => l.trim().split(/\s+/).pop() ?? '');

/** @param {string} what @param {Promise<Ran>} ran */
async function must(what, ran) {
  const r = await ran;
  if (r.status !== 0) throw new Error(`${what}: ${firstLine(r.err || r.out) || `exit ${r.status}`}`);
  return r;
}

/** @param {string} file */
const sizeOf = (file) => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;

/** What `file` gained past `from` bytes within a minute, once it holds `wanted`. @param {Ctx} ctx @param {string} file @param {number} from */
async function grown(ctx, file, from, wanted = /[^]/) {
  for (const end = Date.now() + 60_000; Date.now() < end && !ctx.stopped; await sleep(1000)) {
    const text = sizeOf(file) > from ? fs.readFileSync(file).subarray(from).toString('utf8') : '';
    if (wanted.test(text)) return text;
  }
  return '';
}

/** @param {Ctx} ctx */
async function machine(ctx) {
  const out = async (/** @type {string} */ c, /** @type {string[]} */ a) => (await run(ctx, c, a)).out.trim();
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = /** @type {{ v: string }} */ (new DatabaseSync(':memory:').prepare('SELECT sqlite_version() AS v').get()).v;
  const macos = await out('sw_vers', ['-productVersion']);
  const bash = /version (\S+)/.exec(await out('/bin/bash', ['--version']))?.[1] ?? '?';
  Object.assign(ctx.facts, { macos, sqlite, bash, arch: await out('uname', ['-m']), sha: await out('git', ['rev-parse', '--short=7', 'HEAD']), branch: await out('git', ['rev-parse', '--abbrev-ref', 'HEAD']) });
  if (!(Number(macos.split('.')[0]) >= 13)) return fail(`macOS ${macos || '?'}: 13 or newer is needed`);
  const missing = [];
  for (const [tool, flag] of [['git', '--version'], ['gh', '--version'], ['tmux', '-V'], ['curl', '--version'], ['claude', '--version']]) if ((await run(ctx, tool, [flag])).status !== 0) missing.push(tool);
  if (missing.length) return fail(`missing: ${missing.join(', ')}`);
  return (await out('git', ['status', '--porcelain'])) ? fail('the checkout has local changes: run it from a clean one') : pass();
}

/** Under /bin/bash 3.2 and the system's BSD tools: Homebrew's bash and coreutils are off the PATH. @param {Ctx} ctx */
async function tests(ctx) {
  const bin = path.join(ctx.scratch, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync('/bin/bash', path.join(bin, 'bash'));
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const tool of ['tmux', 'gh', 'claude']) {
    const at = String(ctx.env.PATH ?? '').split(':').map((d) => path.join(d, tool)).find((p) => fs.existsSync(p));
    if (at) fs.symlinkSync(at, path.join(bin, tool));
  }
  const files = (await run(ctx, 'git', ['ls-files', '*-macos.test.mjs'])).out.split('\n').filter(Boolean);
  const names = pathToFileURL(path.join(ROOT, 'lib/test-names.mjs')).href;
  ctx.smokeBefore = new Set((await listed(ctx)).filter(isSmoke));
  const r = await run(ctx, process.execPath, ['--import', names, '--test', '--test-reporter=tap', ...files, 'ci/test/macos-portability.test.mjs'], { env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, RT_TEST_REAL_TOOLS: 'launchctl' } });
  const n = (/** @type {string} */ k) => r.out.match(new RegExp(`^# ${k} (\\d+)$`, 'm'))?.[1] ?? '?';
  const counts = `${n('pass')} passed, ${n('fail')} failed, ${n('skipped')} skipped`;
  const failed = [...r.out.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  return r.status === 0 ? pass(counts) : fail(`${counts}: ${failed.join('; ') || firstLine(r.err)}`);
}

/** A shell's GATE_USAGE_URL would point the usage read at a stand-in (#314). @param {Ctx} ctx */
export const loginEnv = (ctx) => ({ ...ctx.env, GATE_USAGE_CACHE: path.join(ctx.scratch, 'usage-cache.json'), GATE_USAGE_ROWS_FILE: path.join(ctx.scratch, 'usage-rows.jsonl') });

/** The real HOME, read only: Keychain attributes and exit codes, the usage read with its cache and rows in the scratch folder. @param {Ctx} ctx */
async function login(ctx) {
  const env = loginEnv(ctx);
  const found = async (/** @type {{ dir: string }} */ a) => (await run(ctx, 'security', ['find-generic-password', '-s', serviceOf(a, env)])).status === 0;
  const main = defaultAccount(env);
  const others = accountsOf(env).filter((a) => path.resolve(a.dir) !== path.resolve(main.dir));
  const okNamed = (await Promise.all(others.map(found))).filter(Boolean).length;
  const named = others.length ? `${mark(okNamed === others.length)} ${okNamed} of ${others.length}` : 'SKIP no named account';
  const def = signedIn(main, { env }) && (await found(main));
  const usage = path.join(ROOT, 'train/usage.mjs');
  const windowLine = (/** @type {string} */ t) => /\S/.test(t) && !t.trimStart().startsWith('?');
  const t0 = Date.now();
  const terminal = windowLine((await run(ctx, process.execPath, [usage], { env })).out);
  const asked = Date.now() - t0 > 5000 ? ' (asked)' : '';
  const label = ctx.claim(`${LABEL_PREFIX}.rtcheck-usage-${ctx.pid}`);
  const log = path.join(ctx.scratch, 'usage-agent.log');
  const agentEnv = { ...jobEnv({ home: ctx.home, platform: 'darwin' }), HOME: ctx.home, RT_GCP_PROJECT: 'none', GATE_USAGE_CACHE: path.join(ctx.scratch, 'agent-cache.json'), GATE_USAGE_ROWS_FILE: env.GATE_USAGE_ROWS_FILE };
  loadAgent({ home: ctx.scratch, label, text: renderAgent({ label, program: [process.execPath, usage], env: agentEnv, interval: 86400, log }) });
  await run(ctx, 'launchctl', ['kickstart', `${guiDomain()}/${label}`]);
  const agent = windowLine(await grown(ctx, log, 0));
  const reply = await run(ctx, 'claude', ['-p', 'Reply with the word ok', '--max-turns', '1'], { env: childEnv('sonnet', ctx.env), clean: true, timeoutMs: 180_000 });
  const said = reply.status === 0 && /\bok\b/i.test(reply.out);
  const text = `default ${mark(def)} · named: ${named} · usage: terminal ${mark(terminal)}${asked}, agent ${mark(agent)} · claude -p ${mark(said)}`;
  return def && terminal && agent && said && okNamed === others.length ? pass(text) : fail(text);
}

/** @param {string} text @returns {Record<string, string[]>} */
function groupsOf(text) {
  const groups = /** @type {Record<string, string[]>} */ ({});
  let at = '';
  for (const line of text.split('\n')) if (/^\S/.test(line)) at = line.trim();
  else if (line.trim()) (groups[at] ??= []).push(line.trim());
  return groups;
}

/** @param {Ctx} ctx */
const productOf = (ctx) => path.join(ctx.scratch, 'product');

/** Bootstrap leaves the product on its install branch, and `agents` clones its main, which must carry the dispatcher. @param {Ctx} ctx @param {string} product @param {string} branch */
export async function onMain(ctx, product, branch) {
  const git = (/** @type {string[]} */ ...args) => run(ctx, 'git', ['-C', product, ...args], { env: { HOME: ctx.scratchHome } });
  await must('the switch to main', git('switch', '-q', 'main'));
  await must('the fast-forward', git('merge', '-q', '--ff-only', branch));
  await must('origin/main', git('update-ref', 'refs/remotes/origin/main', 'HEAD'));
}

/** The FAIL text, with bootstrap's own last line: its refusal or the step that failed. @param {string} branch @param {string} out */
export function noOneCommit(branch, out) {
  const last = out.split('\n').filter((line) => line.startsWith('bootstrap: ')).at(-1);
  return `bootstrap: no one commit on ${branch}${last ? `; ${last}` : ''}`;
}

/** What the wizard wrote, committed on main and origin/main, where the check and `agents`' clone read it. @param {Ctx} ctx @param {string} product */
async function wizardOnMain(ctx, product) {
  const git = (/** @type {string[]} */ ...args) => run(ctx, 'git', ['-C', product, ...args], { env: { HOME: ctx.scratchHome } });
  await must("the wizard's files", git('add', '-A'));
  await must("the wizard's commit", git('commit', '-qm', "rtcheck: the wizard's files"));
  await must('origin/main', git('update-ref', 'refs/remotes/origin/main', 'HEAD'));
}

/** The group's mark, with each item that failed. @param {string[]} items */
function groupSaid(items) {
  const bad = items.filter((l) => l.startsWith('❌'));
  const ok = items.length > 0 && !bad.length;
  return { ok, text: ok ? '✓' : `✗ (${bad.join(' · ') || 'no item read'})` };
}

/** #198's bootstrap from a bare clone tagged at HEAD, then #194's wizard by an answers file, into a scratch product. @param {Ctx} ctx */
async function install(ctx) {
  const tag = `v${fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim()}`;
  const [bare, product, env] = [path.join(ctx.scratch, 'system.git'), productOf(ctx), { HOME: ctx.scratchHome }];
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => run(ctx, 'git', ['-C', cwd, ...args], { env });
  const node = (/** @type {string} */ script, /** @type {string[]} */ ...args) => run(ctx, process.execPath, [path.join(product, 'rational-trains', script), ...args], { env, cwd: product });
  await must('the bare clone', run(ctx, 'git', ['clone', '-q', '--bare', ROOT, bare], { env }));
  await must('the tag', git(bare, 'tag', '-f', tag, 'HEAD'));
  fs.mkdirSync(product);
  fs.writeFileSync(path.join(product, 'package.json'), `${JSON.stringify({ name: ctx.dep, private: true, scripts: { test: 'node --test' } }, null, 2)}\n`);
  fs.writeFileSync(path.join(product, 'one.test.mjs'), "import { test } from 'node:test';\ntest('one', () => {});\n");
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'rtcheck'], ['remote', 'add', 'origin', chosenHost().web(`rtcheck/${ctx.dep}`).clone]]) await must(`git ${args[0]}`, git(product, ...args));
  const boot = await run(ctx, process.execPath, [path.join(ROOT, 'train/setup/bootstrap.mjs'), '--root', product, '--to', tag, '--from', bare], { env });
  const branch = `rational-trains/install-${tag}`;
  const one = (await git(product, 'rev-list', '--count', `main..${branch}`)).out.trim() === '1';
  if (!one) return fail(noOneCommit(branch, boot.out));
  if ((await node('ci/copy-integrity.mjs', '--check', '--root', product)).status !== 0) return fail('bootstrap: copy-integrity.mjs --check failed');
  await onMain(ctx, product, branch);
  const plan = JSON.parse((await must('the wizard plan', node('train/setup/wizard.mjs', '--root', product, '--plan', '--json'))).out);
  const answers = /** @type {Record<string, string>} */ ({});
  for (const q of plan.steps.flatMap((/** @type {{ questions: any[] }} */ s) => s.questions)) {
    if (q.name === 'deployment.RT_DEPLOYMENT') answers[q.name] = ctx.dep;
    else if (q.name === 'deployment.journal') answers[q.name] = 'local';
    else if (typeof q.default === 'boolean') answers[q.name] = 'no';
  }
  const file = path.join(ctx.scratch, 'answers.json');
  fs.writeFileSync(file, JSON.stringify(answers));
  const wizard = (await node('train/setup/wizard.mjs', '--root', product, '--answers', file)).status;
  if (wizard === 0 || wizard === 1) await wizardOnMain(ctx, product);
  const local = /^RT_GCP_PROJECT=none$/m.test(fs.readFileSync(path.join(product, 'rational-trains.env'), 'utf8'));
  const groups = groupsOf((await node('train/deployment.mjs', '--check', '--root', product)).out);
  const productFile = groupSaid(groups["The product's file"] ?? []);
  const text = `bootstrap ✓ · wizard ${mark(wizard === 0 || wizard === 1)} · local ${mark(local)} · "The product's file" ${productFile.text} · "This machine": ${(groups['This machine'] ?? []).join(' · ')}`;
  return (wizard === 0 || wizard === 1) && local && productFile.ok ? pass(text) : fail(text);
}

/** A tick's own line, past what the lay and the launcher say. */
const STAMPED = /^\S+Z \| .*$/m;
/** The lines that say no tick ran: rt tick's failure, dispatch.sh's refusal, either's skip. */
const NO_TICK = /\| (?:FAILED: rt tick|refused|skipped|tick: skipped)[:,]/;
/** No release has it, so the launcher runs the scratch product's own system. */
const MADE_UP = '999.0.0';

/** The product's system as an installed release, and its next commit, which pins that. @param {Ctx} ctx @param {string} product */
async function pinProduct(ctx, product) {
  const git = (/** @type {string[]} */ ...args) => must(`git ${args[0]}`, run(ctx, 'git', ['-C', product, ...args], { env: { HOME: ctx.scratchHome } }));
  const at = path.join(releasesDir(ctx.scratchHome), MADE_UP);
  fs.cpSync(path.join(product, SYSTEM_FOLDER), path.join(at, SYSTEM_FOLDER), { recursive: true });
  fs.writeFileSync(path.join(at, SYSTEM_FOLDER, 'VERSION'), `${MADE_UP}\n`);
  const manifest = `${JSON.stringify({ version: MADE_UP, commit: 'rtcheck', files: Object.fromEntries(contentsOf(at)) })}\n`;
  fs.writeFileSync(path.join(at, 'manifest.json'), manifest);
  await git('rm', '-r', '-q', '--cached', SYSTEM_FOLDER);
  fs.writeFileSync(path.join(product, PIN_FILE), pinText({ release: MADE_UP, manifest: sha256(manifest), source: PUBLIC_SOURCE }));
  fs.appendFileSync(path.join(product, '.gitignore'), `\n${IGNORE_LINE}\n`);
  await git('add', PIN_FILE, '.gitignore');
  await git('commit', '-qm', 'rtcheck: the pin');
  return (await git('rev-parse', 'HEAD')).out.trim();
}

/** #2765: the installed agent moved to the launcher's program once its tick has ended, kicked once: whether it moved, and the tick's line. @param {Ctx} ctx @param {string} product */
export async function pinnedAgent(ctx, product) {
  const [home, label] = [ctx.scratchHome, labelOf('dispatcher', ctx.dep)];
  const env = { ...ctx.env, HOME: home, RT_DEPLOYMENT: ctx.dep };
  const asked = (/** @type {string} */ command, /** @type {string[]} */ args, /** @type {{ env?: Record<string, string> }} */ o = {}) => runner(command, args, { ...o, env: /** @type {Record<string, string>} */ ({ ...env, ...o.env }) });
  const agent = () => readAgent(fs.readFileSync(agentFile(home, label), 'utf8'));
  const had = agent();
  if (!had?.log) throw new Error(`${label} is not read as --install writes it`);
  const worktree = path.resolve(had.program[0], '../../..');
  const rt = path.join(home, '.local/bin/rt');
  fs.mkdirSync(path.dirname(rt), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'bin/rt'), rt);
  fs.chmodSync(rt, 0o755);
  moveLaid(worktree, await pinProduct(ctx, product), (args) => asked('git', ['-C', worktree, ...args]), { home, env, log: () => {} });

  const settled = () => afterTick({ home, deployment: ctx.dep, worktree, env, run: asked, waitMs: 60_000 });
  const said = settled();
  const now = agent();
  const kept = JSON.stringify({ ...now, program: had.program }) === JSON.stringify(had);
  const moved = kept && now?.program.join('\n') === [rt, 'tick', '--checkout', worktree].join('\n') && agentState({ label, run: asLaunchd(asked) }).loaded;
  if (!moved) return { moved, tick: '', why: typeof said === 'string' ? said : (said?.left ?? 'nothing to move') };
  const from = sizeOf(had.log);
  await run(ctx, 'launchctl', ['kickstart', `${guiDomain()}/${label}`]);
  const tick = (await grown(ctx, had.log, from, STAMPED)).match(STAMPED)?.[0] ?? '';
  // The job lays the primary checkout after its tick, which the uninstall runs from.
  settled();
  return { moved, tick, why: '' };
}

/** The rung's verdict on it. @param {Awaited<ReturnType<typeof pinnedAgent>>} r */
export function pinnedSaid({ moved, tick, why }) {
  const ok = moved && tick !== '' && !NO_TICK.test(tick);
  return { ok, text: `pinned: rt tick ${mark(moved)}, ${ok ? 'one tick logged' : 'no tick'} (${(tick || why || 'none in 60 s').slice(0, 200)})` };
}

/** #191's two LaunchAgents for the scratch deployment, under a scratch HOME: loaded, one tick, one more by the launcher, unloaded. @param {Ctx} ctx @param {{ pinned?: typeof pinnedAgent }} [o] */
async function agents(ctx, { pinned: step = pinnedAgent } = {}) {
  const [product, origin, env] = [productOf(ctx), path.join(ctx.scratch, 'origin.git'), { HOME: ctx.scratchHome, RT_DEPLOYMENT: ctx.dep }];
  await must('the scratch origin', run(ctx, 'git', ['clone', '-q', '--bare', product, origin], { env }));
  await must('the scratch origin', run(ctx, 'git', ['-C', product, 'remote', 'set-url', 'origin', origin], { env }));
  const sys = path.join(product, 'rational-trains');
  const dispatch = (/** @type {string} */ flag) => run(ctx, '/bin/bash', [path.join(sys, 'train/dispatch.sh'), flag], { env, cwd: product });
  const [label, watchdog] = [ctx.claim(labelOf('dispatcher', ctx.dep)), ctx.claim(labelOf('watchdog', ctx.dep))];
  await must('dispatch.sh --install', dispatch('--install'));
  const plist = agentFile(ctx.scratchHome, label);
  const named = (await dispatch('--status')).out.split('\n').some((l) => l.startsWith(`== installed: LaunchAgent ${label} (loaded`));
  const lint = (await run(ctx, 'plutil', ['-lint', plist])).status === 0;
  const state = agentState({ label });
  const log = String(readAgent(fs.readFileSync(plist, 'utf8'))?.log);
  const before = sizeOf(log);
  await run(ctx, 'launchctl', ['kickstart', `${guiDomain()}/${label}`]);
  const tick = firstLine(await grown(ctx, log, before));
  await must('machine.mjs --watchdog', run(ctx, process.execPath, [path.join(sys, 'train/machine.mjs'), '--watchdog'], { env, cwd: product }));
  const watched = agentState({ label: watchdog }).loaded;
  const listed = (await run(ctx, process.execPath, [path.join(sys, 'train/dispatch.mjs'), '--schedule'], { env, cwd: product })).out.includes(`deployment ${ctx.dep}`);
  const pinned = pinnedSaid(await step(ctx, product));
  await must('dispatch.sh --uninstall', dispatch('--uninstall'));
  unloadAgent({ home: ctx.scratchHome, label: watchdog });
  const gone = !agentState({ label }).loaded && !agentState({ label: watchdog }).loaded;
  const ok = named && lint && state.loaded && !state.disabled && Boolean(tick) && watched && listed && pinned.ok && gone;
  const text = `dispatcher ${mark(named && lint && state.loaded && !state.disabled)} loaded, ${tick ? `one tick logged ("${tick.slice(0, 120)}")` : 'no tick in 60 s'} · watchdog ${mark(watched)} loaded · schedule ${mark(listed)} · ${pinned.text} · both unloaded ${mark(gone)}`;
  return ok ? pass(text) : fail(text);
}

/** A curl that reads this release's files from `files` and passes every other address to the system's own. @param {string} files @param {string} tag */
const shelfCurl = (files, tag) => `#!/bin/sh
from=https://github.com/${PUBLIC_SOURCE}/releases/download/${tag}/
case " $*" in *" $from"*) ;; *) exec /usr/bin/curl "$@" ;; esac
out=''
while [ $# -gt 0 ]; do
  case $1 in -o) out=$2; shift ;; "$from"*) name=\${1#"$from"} ;; esac
  shift
done
if [ -n "$out" ]; then exec cp '${files}'/"$name" "$out"; fi
exec cat '${files}'/"$name"
`;

/**
 * #2680: this checkout's own release, built and installed from a local folder into a home of its own; its Node is the one it names,
 * from nodejs.org, and none is on the PATH. @param {Ctx} ctx
 * @param {{ root?: string, tools?: string, more?: Record<string, string> }} [o] root: the repository the release is built of; tools: the system's own PATH; more: names the install is given
 */
export async function release(ctx, { root = ROOT, tools = '/usr/bin:/bin:/usr/sbin:/sbin', more = {} } = {}) {
  const tag = `v${fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim()}`;
  const at = (/** @type {string[]} */ ...rel) => path.join(fs.realpathSync(ctx.scratch), 'release', ...rel);
  const [home, files, bin, bare, ran] = [at('home'), at('files'), at('bin'), at('system.git'), at('nodes.log')];
  for (const dir of [home, bin]) fs.mkdirSync(dir, { recursive: true });
  await must('the bare clone', run(ctx, 'git', ['clone', '-q', '--bare', root, bare]));
  await must('the tag', run(ctx, 'git', ['-C', bare, 'tag', '-f', tag, 'HEAD']));
  await must('the build', run(ctx, process.execPath, [path.join(ROOT, 'train/release-artifact.mjs'), '--build', '--tag', tag, '--out', files, '--repo', PUBLIC_SOURCE, '--from', bare]));
  fs.writeFileSync(path.join(bin, 'curl'), shelfCurl(files, tag), { mode: 0o755 });
  fs.writeFileSync(at('noted.mjs'), `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(ran)}, process.execPath + '\\n');\n`);
  const PATH = `${bin}:${tools}`;
  const alone = (/** @type {string[]} */ [command, ...args], /** @type {Record<string, string>} */ env = {}) => run(ctx, command, args, { cwd: home, clean: true, env: { HOME: home, PATH, RT_DEPLOYMENT: ctx.dep, ...env } });
  if ((await alone(['/bin/sh', '-c', 'command -v node'])).status === 0) return fail(`a Node is on ${PATH}, so this proves nothing`);

  await must('the install', alone(['/bin/sh', '-c', 'cat "$0" | sh', path.join(files, 'install.sh')], { RT_VERSION: tag, ...more }));
  const data = path.join(home, '.local/share/rational-trains');
  const system = path.join(data, 'versions', tag.slice(1), SYSTEM_FOLDER);
  const installed = fs.realpathSync(path.join(data, 'node/bin/node'));
  const said = await must('rt version', alone([path.join(home, '.local/bin/rt'), 'version']));
  const version = said.out.includes(`release   ${tag.slice(1)} `) && said.out.includes(installed);

  /** Reached: it answered, and every Node that ran is the installed one. @param {string[]} words @param {Record<string, string>} env @param {RegExp} answer */
  const reached = async (words, env, answer) => {
    fs.writeFileSync(ran, '');
    const r = await alone(words, { NODE_OPTIONS: `--import=${at('noted.mjs')}`, ...env });
    const nodes = [...new Set(fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean))];
    return r.status === 0 && answer.test(r.out) && nodes.length === 1 && nodes[0] === installed;
  };
  // An installed release lives in no product: the mark ends its tick at the first line dispatch.mjs would write.
  const state = stateDir(home, ctx.dep);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, OBSOLETE_FILE), '{}\n');
  const jobs = await must("the schedule's PATH", alone(['/bin/sh', path.join(system, 'bin/rt-node'), path.join(system, 'lib/platform.mjs'), '--path']));
  const tick = await reached(['/bin/bash', path.join(system, 'train/dispatch.sh'), '--tick'], { PATH: jobs.out.trim() }, /tick: skipped, this deployment is obsolete/);
  const { command, args } = JSON.parse(fs.readFileSync(path.join(system, '.mcp.json'), 'utf8')).mcpServers.trains;
  const words = args.map((/** @type {string} */ a) => a.replace('${CLAUDE_PLUGIN_ROOT}', system).replace('${CLAUDE_PROJECT_DIR}', root));
  const hello = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rtcheck', version: '1' } } });
  const mcp = await reached(['/bin/sh', '-c', 'hello=$1; shift; printf "%s\\n" "$hello" | "$@"', 'sh', hello, command, ...words], {}, /"serverInfo"/);
  const text = `${tag} installed ✓ · Node ${path.basename(path.dirname(path.dirname(installed)))} · rt version ${mark(version)} · on it alone: the tick ${mark(tick)}, the MCP server ${mark(mcp)}`;
  return version && tick && mcp ? pass(text) : fail(text);
}

export const STAGES = Object.freeze([
  { name: 'machine', run: machine },
  { name: 'tests', run: tests, needs: ['machine'] },
  { name: 'login', run: login, needs: ['machine'] },
  { name: 'install', run: install, needs: ['machine'] },
  { name: 'agents', run: agents, needs: ['machine', 'install'] },
  { name: 'release', run: (ctx) => release(ctx), needs: ['machine'] },
  { name: 'local', run: async () => skip("#208's rehearsal (0.7.13): this car passed 250 lines"), needs: ['machine', 'install'] },
]);

/** @param {Ctx} ctx @param {readonly { name: string, run: (ctx: Ctx) => Promise<{ mark: string, text: string }>, needs?: string[] }[]} stages */
async function runStages(ctx, stages) {
  const failed = new Set();
  const results = [];
  for (const stage of stages) {
    const blocked = (stage.needs ?? []).find((n) => failed.has(n));
    let r = ctx.stopped ? fail('interrupted') : blocked ? skip(`${blocked} failed`) : null;
    if (!r) {
      process.stderr.write(`== ${stage.name}\n`);
      try {
        r = await stage.run(ctx);
      } catch (error) {
        r = fail(firstLine(error));
      }
      if (ctx.stopped) r = fail('interrupted');
    }
    if (r.mark === 'FAIL') failed.add(stage.name);
    results.push({ name: stage.name, ...r });
  }
  return results;
}

/** Every label of this run booted out, its process groups and scratch tmux servers ended, the scratch removed, the guard compared. @param {Ctx} ctx @param {Map<string, string>} before */
async function cleanup(ctx, before) {
  const domain = guiDomain();
  const loaded = async () => (await listed(ctx)).filter((l) => ctx.own.test(l) || (isSmoke(l) && ctx.smokeBefore?.has(l) === false));
  const labels = [...new Set([...ctx.labels, ...(await loaded())])].sort();
  for (const label of labels) await run(ctx, 'launchctl', ['bootout', `${domain}/${label}`], { always: true });
  for (const pid of ctx.groups) group(pid, 'SIGKILL');
  const sockets = path.join(ctx.tmux, `tmux-${process.getuid?.()}`);
  for (const name of fs.existsSync(sockets) ? fs.readdirSync(sockets) : []) await run(ctx, 'tmux', ['-S', path.join(sockets, name), 'kill-server'], { always: true });
  fs.rmSync(ctx.scratch, { recursive: true, force: true });
  const left = await loaded();
  const touched = changed(before, snapshot(ctx.home));
  const problems = [
    ...left.map((l) => `${l} still loaded: launchctl bootout ${domain}/${l}`),
    ...(fs.existsSync(ctx.scratch) ? [`the scratch folder: rm -rf ${ctx.scratch}`] : []),
    ...touched.map((p) => `guard: ${p} changed`),
  ];
  const line = problems.length ? `cleanup: FAIL ${problems.join('; ')}` : `cleanup: PASS (${labels.length} agents booted out, 0 loaded; scratch removed; guard: ${GUARDED.length} folders unchanged)`;
  return { ok: !problems.length, labels, line };
}

/** Secrets by their shapes, then the scratch and the home folders by name. @param {Ctx} ctx @param {string} text */
function sanitised(ctx, text) {
  const real = fs.existsSync(ctx.scratch) ? fs.realpathSync(ctx.scratch) : ctx.scratch;
  const names = /** @type {[string, string][]} */ ([[real, '<scratch>'], [ctx.scratch, '<scratch>'], [ctx.home, '~']]).sort((a, b) => b[0].length - a[0].length);
  return names.reduce((t, [from, to]) => t.split(from).join(to), scrub(text));
}

/** @param {string[]} argv @param {{ kernel?: string, env?: NodeJS.ProcessEnv, home?: string, tmp?: string, pid?: number, stages?: typeof STAGES, say?: (line: string) => void }} [o] */
export async function main(argv, { kernel = kernelOf(), env = process.env, home = os.homedir(), tmp = os.tmpdir(), pid = process.pid, stages = STAGES, say = console.log } = {}) {
  if (argv.length === 1 && argv[0] === '--help') return (say(USAGE), 0);
  if (argv.length) return (console.error(USAGE), 64);
  if (kernel !== 'darwin') return (console.error(`macos-check: runs on macOS only, and this is ${kernel}: nothing was run`), REFUSED);
  const before = snapshot(home);
  const ctx = contextOf({ env, home, pid, tmp });
  const stop = () => {
    ctx.stopped = true;
    for (const p of ctx.groups) group(p, 'SIGTERM');
  };
  process.on('SIGINT', stop).on('SIGTERM', stop);
  let results = [];
  let done;
  try {
    results = await runStages(ctx, stages);
  } finally {
    done = await cleanup(ctx, before);
    process.off('SIGINT', stop).off('SIGTERM', stop);
  }
  const f = ctx.facts;
  const lines = [
    `rt macos-check · system ${f.sha ?? '?'} (${f.branch ?? '?'}) · macOS ${f.macos ?? '?'} (${f.arch ?? '?'}) · node ${process.version} · sqlite ${f.sqlite ?? '?'} · /bin/bash ${f.bash ?? '?'}`,
    ...results.map((r) => `${r.mark.padEnd(5)} ${r.name.padEnd(9)} ${r.text}`.trimEnd()),
    `labels: ${done.labels.join(', ') || 'none'}`,
    done.line,
    '',
    ...NOT_YET,
  ];
  for (const line of lines) say(sanitised(ctx, line));
  return !done.ok ? 2 : results.some((r) => r.mark === 'FAIL') ? 1 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
