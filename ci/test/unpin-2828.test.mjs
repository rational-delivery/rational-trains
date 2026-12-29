// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LAY_POINTER } from '../../lib/instructions.mjs';
import { moveLaid } from '../../lib/lay-worktree.mjs';
import { IGNORE_LINE, PIN_FILE } from '../../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { INSTALL_LAUNCHER } from '../../train/watch/schedule-line.mjs';
import { refresh } from '../copy-refresh.mjs';
import { committed, deployment, dir, forge, git, go, installed, OLD, pulled, R1, R3, read, tools, unmoved } from './fixtures/pinned-updates.mjs';
import { stubbedPath } from './fixtures/stubs.mjs';

/** @typedef {ReturnType<typeof deployment>} Deployment */

const UNPIN = 'rt upgrade --unpin --deployment first';
/** Lines a person wrote, a Windows line end, a repeated blank and a byte that is no UTF-8 among them. */
const [ABOVE, BELOW] = [Buffer.from('dist/\r\n\n\n# caf\xe9\n', 'latin1'), Buffer.from('!keep\nlast', 'latin1')];
const AGENTS = '# Mine\n\nA rule.\n';

/** A pinned product whose .gitignore and AGENTS.md hold more than the pin's own lines, its schedule a file. @param {string} version */
function product(version) {
  const p = deployment({ version });
  committed(p, (at) => {
    fs.writeFileSync(path.join(at, '.gitignore'), Buffer.concat([ABOVE, Buffer.from(`${IGNORE_LINE}\n`), BELOW]));
    fs.writeFileSync(path.join(at, 'AGENTS.md'), `${AGENTS}\n${LAY_POINTER}\n\nThe end.\n`);
  });
  pulled(p);
  fs.appendFileSync(p.envFile, 'RT_GCP_PROJECT=none\nRT_RELEASE_FETCH=off\n');
  const schedule = path.join(p.base, 'schedule');
  fs.writeFileSync(schedule, `4-59/20 * * * * ${p.wt}/${SYSTEM_FOLDER}/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher\n`);
  const crontab = path.join(p.base, 'crontab');
  fs.writeFileSync(crontab, `#!/bin/sh\nif [ "$1" = - ]; then exec cat >'${schedule}'; fi\nexec cat '${schedule}'\n`, { mode: 0o755 });
  p.env.DISPATCH_CRONTAB = crontab;
  return { ...p, schedule };
}
const onMain = (/** @type {Deployment} */ p, /** @type {string} */ file) => spawnSync('git', ['-C', p.origin, 'show', `main:${file}`]);
const integrity = (/** @type {string} */ root) => spawnSync(process.execPath, [path.join(root, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--check', '--root', root], { encoding: 'utf8' });

/** The dispatcher's own tick, by its copy, over a GitHub with an empty board. @param {Deployment} p */
function tick(p) {
  const bin = fs.mkdtempSync(path.join(p.base, 'bin-'));
  const fakes = fileURLToPath(new URL('fixtures/seamless/fakes.mjs', import.meta.url));
  const own = { gh: `[ "$1 $2" != 'project view' ] || { echo PVT_1; exit; }\nexec '${process.execPath}' '${fakes}' gh "$@"`, claude: 'echo "2.1.333 (Claude Code)"', tmux: 'echo "no server running" >&2; exit 1', curl: 'exit 0', crontab: `exec '${p.env.DISPATCH_CRONTAB}' "$@"` };
  for (const [tool, text] of Object.entries(own)) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  const env = { ...p.env, PATH: `${bin}${path.delimiter}${stubbedPath(`${path.dirname(process.execPath)}:/usr/bin:/bin`)}`, SEAMLESS_HUB: bin };
  return spawnSync(path.join(p.wt, SYSTEM_FOLDER, 'train/dispatch.sh'), ['--tick'], { cwd: p.base, env, encoding: 'utf8', timeout: 120_000 });
}

// protects: a product left between the two, or with a line of its own lost, or whose dispatcher no longer ticks (integration)
test(`[2828-8f5611] a product pinned at ${R3} ends with that release's copy and its record on main, no pin, no ignore line, every other line kept, and a tick that runs`, async () => {
  const p = product(R3);
  const g = forge(p);
  let body = '';
  const gh = (/** @type {string[]} */ args) => (args.includes('--body') && (body = args[args.indexOf('--body') + 1]), g.gh(args));
  const r = await go(p, { ...g, gh }, { move: 'copy', yes: undefined, unattended: true, json: true, queue: () => (g.merge(), { status: 0 }) });
  assert.equal(r.code, 0, r.text);
  const title = `Rational Trains ${R3}: back to a committed copy`;
  assert.deepEqual([g.title, r.out.includes(`== ${title}`), body.startsWith(`**${title}** (`)], [title, true, true], body);
  assert.doesNotMatch(r.text + body, /Rational Trains[^\n]*→/);
  assert.ok(onMain(p, PIN_FILE).status !== 0 && onMain(p, COPY_FILE).status === 0);
  assert.deepEqual(onMain(p, '.gitignore').stdout, Buffer.concat([ABOVE, BELOW]));
  assert.equal(String(onMain(p, 'AGENTS.md').stdout), `${AGENTS}\nThe end.\n`);
  assert.equal(String(onMain(p, `${SYSTEM_FOLDER}/VERSION`).stdout), `${R3}\n`);
  assert.match(String(onMain(p, 'CHANGELOG.md').stdout), new RegExp(`- \\*\\*Rational Trains ${R3}: back to a committed copy\\*\\* \\(.*\\): the system's files are in`));
  assert.deepEqual(g.files.filter((f) => !f.startsWith(`${SYSTEM_FOLDER}/`)).sort(), ['.gitignore', 'AGENTS.md', 'CHANGELOG.md', 'VERSION', COPY_FILE, PIN_FILE]);

  moveLaid(p.repo, 'origin/main', (args) => spawnSync('git', ['-C', p.repo, ...args], { encoding: 'utf8' }), { by: ['merge', '-q', '--ff-only'], home: p.home });
  for (const at of [p.wt, p.repo]) assert.deepEqual([integrity(at).status, git(at, 'status', '--porcelain')], [0, ''], at);
  assert.deepEqual([fs.existsSync(p.trial), git(p.repo, 'branch', '--list', 'rational-trains/*'), git(p.origin, 'branch', '--list', 'rational-trains/*')], [false, '', '']);
  assert.equal(JSON.parse(String(r.out.at(-1))).state, 'updated', r.text);
  const ticked = tick(p);
  assert.match(ticked.stdout + ticked.stderr + read(path.join(p.home, '.claude/logs/dispatcher.log')), /\| idle: no ready train \|/);
});

// protects: a release from before this command, whose queue refuses the line's removal and whose notes step has no words for a move (integration)
test(`at ${R1} the line on rt lay stays and the summary says so, and the notes never read ${R1} → ${R1}`, async () => {
  const p = product(R1);
  const r = await go(p, forge(p), { move: 'copy' });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`AGENTS\\.md keeps its line on \`rt lay\`, since ${R1.replaceAll('.', '\\.')}'s queue takes no change to it`));
  assert.ok(String(onMain(p, 'AGENTS.md').stdout).includes(LAY_POINTER));
  assert.match(String(onMain(p, 'CHANGELOG.md').stdout), new RegExp(`- \\*\\*Rational Trains ${R1}: back to a committed copy\\*\\* `));
  assert.equal(integrity(p.wt).status, 0);
});

/** Each step of the trial and of the change it makes, and how it fails here. @type {[string, RegExp, (p: Deployment, g: ReturnType<typeof forge>) => Record<string, any>][]} */
const FAILS = [
  ['the lay', /FAILED at laying the release/, () => ({})],
  ['the skills', /FAILED at the skills sync/, (p) => ({ run: failing(p, (tool) => tool.endsWith('lib/skills.mjs')) })],
  ['the migration', /FAILED at the settings migration/, (p) => ({ run: failing(p, (tool) => tool.endsWith('train/update-migrate.mjs')) })],
  ['the settings check', /FAILED at the settings check/, (p) => ({ run: failing(p, (tool) => tool.endsWith('train/deployment.mjs') && !fs.existsSync(path.join(p.trial, PIN_FILE))) })],
  ['the smoke', /FAILED at the smoke/, (p) => ({ broken: (/** @type {string} */ root) => root === p.trial })],
  ['the notes', /the change: FAILED \(the release step failed/, (p) => ({ run: failing(p, (tool) => tool.endsWith('train/update-release.mjs')) })],
  ['the push', /the change: FAILED \(git push failed/, (p) => ({ run: failing(p, (_, args) => args.includes('push') && args.includes('-u')) })],
  ['the pull request', /the change: FAILED \(gh pr create failed/, (_, g) => ({ gh: (/** @type {string[]} */ args) => (args[1] === 'create' ? assert.fail('GitHub is away') : g.gh(args)) })],
];
/** @param {Deployment} p @param {(tool: string, args: string[]) => boolean} breaks @returns {import('../../train/update-trial.mjs').Run} */
const failing = (p, breaks) => (cmd, args, options) => (breaks(String(args[0] ?? ''), args) ? { status: 1, stdout: '  ❌ a new thing: it is wrong\n', stderr: 'Error: broken here' } : tools(() => false)(cmd, args, options));

// protects: a move that fails and leaves a product with no system, a trial in its way or a schedule that runs nothing (integration)
test('[2828-b8afeb] a failure at each step leaves main, both checkouts and the schedule as they were, and no trial behind', async (t) => {
  const p = product(R3);
  const ignored = '.gitignore names a file of the release';
  const states = () => [unmoved(p), read(p.schedule), integrity(p.wt).stdout, integrity(p.repo).stdout, fs.existsSync(p.trial)];
  for (const [step, said, how] of FAILS) {
    await t.test(step, async () => {
      if (step === 'the lay') committed(p, (at) => fs.appendFileSync(path.join(at, '.gitignore'), `\n# ${ignored}\n${SYSTEM_FOLDER}/lib/lay.mjs\n`));
      const g = forge(p);
      const was = states();
      const r = await go(p, { ...g, gh: (args) => g.gh(args) }, { move: 'copy', yes: undefined, unattended: true, json: true, ...how(p, g) });
      assert.match(r.text, said);
      assert.deepEqual([states(), g.merged], [was, false], r.text);
      const { state, command } = JSON.parse(String(r.out.at(-1)));
      assert.deepEqual([r.code !== 0, state, command], [true, 'failed', UNPIN], r.text);
    });
    if (step === 'the lay') committed(p, (at) => git(at, 'revert', '--no-commit', 'HEAD'));
  }
});

/** `rt upgrade` as a person starts it on the machine of `p`. @param {Deployment} p @param {string} command */
const typed = (p, command) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/rt.mjs'), ...command.split(' ').slice(1)], { cwd: p.home, env: p.env, encoding: 'utf8', timeout: 120_000 });

// protects: a pinned product sent from one refusal to a command that is not there (process)
test('[2828-caf159] the refusal of a rollback below 0.8.11 and the refusal to refresh a pinned product each name the way back, which rt upgrade takes', async () => {
  const p = product(R1);
  installed(p.home, R3);
  const r = await go(p, forge(p), { to: `v${OLD}`, json: true });
  assert.equal(JSON.parse(String(r.out.at(-1))).command, UNPIN);
  assert.match(r.text, new RegExp(`first: ${UNPIN}\\n.*then this rollback again: node rational-trains/train/update\\.mjs --to v0\\.8\\.10`));
  /** @type {string[]} */
  const named = [UNPIN];
  assert.throws(() => refresh({ root: p.repo, tag: `v${R3}`, from: dir }), (/** @type {Error} */ e) => named.push(...(/rt upgrade --unpin/.exec(e.message) ?? [])) === 2);
  for (const command of named) {
    const dry = typed(p, `${command}${command === UNPIN ? '' : ' --deployment first'} --dry-run`);
    assert.deepEqual([dry.status, dry.stdout.split('\n')[0]], [0, `first: back to a committed copy, at ${R1}: its move (trial, pull-request, checks, merge, activation), the catch-up`], dry.stderr);
  }
});

// protects: a clone with no rt told to install it by a line that installs nothing
test("the line on rt lay ends with the installer's own command", () => assert.ok(LAY_POINTER.endsWith(`\`${INSTALL_LAUNCHER}\`.`)));
