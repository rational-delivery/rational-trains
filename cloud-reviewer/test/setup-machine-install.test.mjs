import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { conductorsDir, markRemoved, stateDir } from '../../lib/files.mjs';
import { loadSettings, stateFolder } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { TABLES } from '../../quality/journal-check.mjs';
import { installTw, twPlaces } from '../../train/machine.mjs';
import { BILLING_VIEWS, checkDeployment, KEYED_VIEWS, MARK, NO_PUSH, SYSTEM_ISSUES } from '../../train/deployment.mjs';
import { NO_BILLING_ROWS } from '../../lib/config.mjs';
import { trustedIn } from '../../train/conductor-worktree.mjs';
import { machineInstallStep, machineLines } from '../../train/setup/steps/60-machine-install.mjs';
import { KEPT_ANSWERS, main } from '../../train/setup/wizard.mjs';

const D = 'rd';
const TOPIC = 'stand-in-topic-0123456789';
const SENTINEL = 'stand-in-oauth-account-0123456789';
const PRODUCT = ['RT_APP_DIR=app', 'RT_QA_DIR=qa', 'RT_FLAG_REGISTRY=app/flags.js', 'RT_PRODUCTION_URL=https://app.example.com/ page', 'RT_PREVIEW_PROJECT=example-app', 'RT_VERSION_LINE=1.0', ''].join('\n');
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });

const BRANCH = 'rational-trains/install-v0.7.15';
const COPIES = { merged: { main: 'same', pr: null }, behind: { main: 'later', pr: null }, deleted: { main: null, pr: 'none' }, unfetched: { main: null, pr: 'MERGED' }, open: { main: null, pr: 'OPEN' }, closed: { main: null, pr: 'CLOSED' }, unmerged: { main: null, pr: 'none' }, uncommitted: { main: null, pr: null } };

/** A checkout and a home; `copy`: no rational-trains.copy, the same blob on origin/main, or the install pull request's state. @param {{ deployment?: string | null, copy?: 'absent' | keyof typeof COPIES, trust?: string | null, platform?: string, tty?: boolean, dryRun?: boolean, cloud?: boolean, system?: boolean, branch?: string }} [o] */
function machine(o = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-machine-install-')));
  const checkout = path.join(dir, 'code', 'checkout');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
  fs.mkdirSync(home);
  const deployment = o.deployment === undefined ? D : o.deployment;
  const cloud = o.cloud ? ['RT_GCP_PROJECT=example-project', 'RT_DATASET=example_dataset'] : ['RT_GCP_PROJECT=none'];
  fs.writeFileSync(path.join(checkout, 'rational-trains.env'), [...(deployment ? [`RT_DEPLOYMENT=${deployment}`] : []), 'RT_REPO_OWNER=example-owner', 'RT_REPO_NAME=example-repo', 'RT_BOARD_NUMBER=none', ...cloud, ''].join('\n'));
  fs.writeFileSync(path.join(checkout, 'rational-trains.product.conf'), PRODUCT);
  const copy = o.copy ?? 'merged';
  const head = `${o.branch ?? BRANCH}\n`;
  if (copy !== 'absent') fs.writeFileSync(path.join(checkout, 'rational-trains.copy'), 'source example/system\ncommit c0ffee0\n');
  const system = copy === 'absent' ? checkout : path.join(checkout, 'rational-trains');
  if (o.system !== false) {
    fs.mkdirSync(path.join(system, 'train'), { recursive: true });
    for (const f of ['dispatch.sh', 'machine.mjs']) fs.writeFileSync(path.join(system, 'train', f), '');
  }
  const DISPATCH = path.join(system, 'train', 'dispatch.sh');
  const conductors = o.trust === undefined ? { [conductorsDir(home, deployment)]: { hasTrustDialogAccepted: true } } : {};
  if (o.trust !== null) fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { token: SENTINEL }, projects: { [o.trust ?? checkout]: { hasTrustDialogAccepted: true, allowedTools: [SENTINEL] }, ...conductors } }));
  /** @type {string[][]} */
  const ran = [];
  /** @type {string[]} */
  const said = [];
  const io = {
    root: checkout,
    home,
    env: { HOME: home, RT_PLATFORM_STANDIN: o.platform ?? 'linux' },
    dryRun: Boolean(o.dryRun),
    tty: Boolean(o.tty),
    /** @param {string} file @param {string[]} args */
    run: (file, args) => {
      ran.push([file, ...args]);
      const on = copy === 'absent' ? null : COPIES[copy];
      const blob = String(args.at(-1)).startsWith('HEAD:') ? (copy === 'uncommitted' ? null : 'b10b') : on?.main === 'same' ? 'b10b' : on?.main === 'later' ? 'b20b' : null;
      if (file === 'git' && args.at(-1) === 'origin/main') return ok('ma1n\n');
      if (file === 'git' && args[2] === 'show') return ok(fs.readFileSync(path.join(checkout, String(args[3]).replace('origin/main:', '')), 'utf8'));
      if (file === 'git' && args[2] === 'rev-parse') return blob ? ok(`${blob}\n`) : { status: 1, stdout: '', stderr: '' };
      if (file === 'git' && args[2] === 'log') return ok('c0ffee0123456789\n');
      if (file === 'git' && args[2] === 'merge-base') return { status: on?.main === 'later' || copy === 'deleted' ? 0 : 1, stdout: '', stderr: '' };
      if (file === 'git' && args[2] === 'symbolic-ref') return ok(head);
      if (file === 'git') return assert.fail(`git ${args.slice(2).join(' ')}`);
      if (file === DISPATCH && args[0] === '--status') return ok('== installed: */5 * * * * … # #706 train dispatcher\n== not paused\n');
      return ok();
    },
    /** @param {string[]} args */
    gh: (args) => {
      ran.push(['gh', ...args]);
      const pr = copy === 'absent' ? null : COPIES[copy].pr;
      if (!pr || args.slice(0, 2).join(' ') !== 'pr list') return assert.fail(`gh ${args.join(' ')}`);
      return JSON.stringify(pr === 'none' ? [] : [{ number: 7, state: pr, mergeCommit: pr === 'MERGED' ? { oid: 'd00dfeed0123456789' } : null }]);
    },
    say: (/** @type {string} */ line) => said.push(line),
    ask: async () => true,
    prompt: async () => '',
    settings: () => loadSettings({ env: io.env, root: checkout, localDir: null, repoRoot: checkout }),
  };
  return { io, dir, checkout, home, ran, said, system, config: path.join(home, '.config', 'rt-train') };
}

/** @param {ReturnType<typeof machine>} m @param {Record<string, unknown>} [answers] @param {ReturnType<typeof machineInstallStep>} [step] */
async function applied(m, answers = { push: 'yes' }, step = machineInstallStep()) {
  const facts = await step.detect(m.io, { facts: {}, steps: ['machine-install'] });
  const out = await step.apply(facts, answers, m.io, { facts: { 'machine-install': facts }, steps: ['machine-install'] });
  return { step, facts, out, text: out.lines.map((l) => `${l.mark} ${l.text}`).join('\n') };
}

/** The deployment check on `m`'s checkout and home, every reader stood in. @param {ReturnType<typeof machine>} m @param {{ tables?: string[] }} [o] */
function checkIo(m, o = {}) {
  return {
    env: { HOME: m.home },
    root: m.checkout,
    home: m.home,
    codeRoot: m.dir,
    probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null },
    logins: { gh: () => 'gh', gcloud: () => 'gcloud' },
    gh: () => '',
    run: () => null,
    /** @param {string} sql */
    query: async (sql) => {
      if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return (o.tables ?? [...TABLES, ...KEYED_VIEWS]).map((table_name) => ({ table_name, repo: '1' }));
      if (sql.includes('INFORMATION_SCHEMA.TABLES')) return (o.exports ?? []).filter((t) => sql.includes(`.${t.split('.')[1]}.INFORMATION_SCHEMA.TABLES\` WHERE table_name = '${t.split('.')[2]}'`)).map((t) => ({ table_name: t.split('.')[2] }));
      if (sql.includes('INFORMATION_SCHEMA.VIEWS')) return BILLING_VIEWS.map((table_name) => ({ table_name, view_definition: o.billed ? `SELECT * FROM \`${o.billed}\`` : `SELECT * FROM ${NO_BILLING_ROWS}` }));
      throw new Error(`query: unexpected ${sql.slice(0, 80)}`);
    },
    secret: () => assert.fail('a secret was read'),
    httpStatus: async () => 0,
  };
}

/** @param {string[]} lines @param {string} label */
const itemOf = (lines, label) => {
  const line = lines.find((l) => l.trimStart().slice(2).trimStart().startsWith(label));
  assert.ok(line, `no line for ${label}:\n${lines.join('\n')}`);
  return { mark: line.trim().slice(0, 1), line };
};

// protects: the dispatcher's worktree cut from a main that lacks the copy, whose cron then fails every tick
test('#202 with the copy not on origin/main the step offers nothing and says why; no copy at all is the system\'s own checkout', async () => {
  for (const copy of /** @type {const} */ (['unmerged', 'uncommitted'])) {
    const m = machine({ copy });
    const { out, text } = await applied(m);
    assert.equal(out.status, 1);
    assert.deepEqual(out.commands, []);
    assert.equal(out.lines.length, 1, text);
    assert.match(text, /^❌ the copy \(rational-trains\.copy\) is not on origin\/main yet: merge the install pull request, then git -C \S+ fetch origin, then run this step again/);
    assert.ok(!fs.existsSync(m.config), 'nothing written');
  }
  const self = machine({ copy: 'absent' });
  const own = await applied(self);
  assert.match(own.text, /^➖ no rational-trains\.copy: the system's own checkout/);
  assert.deepEqual(own.out.commands?.map((c) => c.argv.at(-2)), [path.join(self.checkout, 'train', 'dispatch.sh'), path.join(self.checkout, 'train', 'machine.mjs'), path.join(self.home, '.local', 'lib', 'rt-train', D, 'notify.sh')]);
});

// protects: a squash- or rebase-merged install PR read as unmerged forever, and an open or closed one left without its next action
test('#400 the copy reads merged by its blob on origin/main or by a merged pull request; an open or a closed one says what to do', async () => {
  const merged = machine();
  const same = await applied(merged);
  assert.match(same.text, /^✅ the copy \(rational-trains\.copy\) is on origin\/main$/m);
  assert.deepEqual(merged.ran.filter((r) => r[0] === 'git' && String(r.at(-1)).endsWith('rational-trains.copy')).map((r) => r.slice(3)), [['rev-parse', '--verify', '-q', 'HEAD:rational-trains.copy'], ['rev-parse', '--verify', '-q', 'origin/main:rational-trains.copy']], 'no ancestry: any merge method');
  const behind = machine({ copy: 'behind' });
  assert.match((await applied(behind)).text, /^✅ the copy \(rational-trains\.copy\) is on origin\/main$/m, 'a checkout behind a later copy on main: its last copy commit is merged');
  assert.ok(!behind.ran.some((r) => r[0] === 'gh'));
  assert.match((await applied(machine({ copy: 'deleted' }))).text, /^❌ the copy \(rational-trains\.copy\) is not on origin\/main yet/, 'a main that lost the copy is never merged by ancestry');
  const unfetched = await applied(machine({ copy: 'unfetched' }));
  assert.match(unfetched.text, new RegExp(`^✅ the copy \\(rational-trains\\.copy\\) is on main: the install pull request of ${BRANCH} merged as d00dfee$`, 'm'));
  assert.ok(unfetched.out.commands?.some((c) => c.id === 'dispatcher'), 'the step goes on');
  const ask = machine({ copy: 'open' });
  const open = await applied(ask);
  assert.deepEqual([open.out.status, open.out.commands?.map((c) => c.id)], [1, ['install-merge']]);
  assert.match(open.text, new RegExp(`^❌ .*the install pull request of ${BRANCH} is open: gh pr merge 7 \\(any merge method\\), or the command below on your yes, then run this step again`));
  assert.deepEqual(ask.ran.find((r) => r[0] === 'gh'), ['gh', 'pr', 'list', '--repo', 'example-owner/example-repo', '--head', BRANCH, '--base', 'main', '--state', 'all', '--limit', '1', '--json', 'number,state,mergeCommit']);
  const closed = await applied(machine({ copy: 'closed' }));
  assert.equal(closed.out.status, 1);
  assert.match(closed.text, new RegExp(`^❌ .*the install pull request of ${BRANCH} was closed unmerged: gh pr reopen 7 && gh pr merge 7, then run this step again`));
});

// protects: [1816-f65965] C2=L6: a person's own branch never read as the install pull request, nor merged by its name
test('[1816-f65965] only an install branch looks up its pull request, into main, and the merge names its number', async () => {
  const own = machine({ copy: 'open', branch: 'feat/12-mine' });
  const out = await applied(own);
  assert.ok(!own.ran.some((r) => r[0] === 'gh'), 'no pull request read for a branch bootstrap did not make');
  assert.deepEqual(out.out.commands?.map((c) => c.id), []);
  assert.match(out.text, /^❌ the copy \(rational-trains\.copy\) is not on origin\/main yet/);
});

// protects: an open install pull request left as a command to type, or merged without the person's yes
test("#1178 an open install pull request is merged only on the person's yes, then read back", async () => {
  const { out } = await applied(machine({ copy: 'open' }));
  assert.deepEqual(out.commands?.map((c) => [c.id, c.kind, c.argv]), [['install-merge', 'yes', ['gh', 'pr', 'merge', '7', '--repo', 'example-owner/example-repo', '--merge']]]);
  const quiet = machine({ copy: 'open' });
  assert.equal(await main([], { io: quiet.io, steps: [machineInstallStep()] }), 1);
  assert.ok(!quiet.ran.some((r) => r[2] === 'merge'), 'nothing merged without the yes');
  assert.ok(quiet.said.some((l) => l.includes('not run: it waits for your yes (--yes machine-install.install-merge)')), quiet.said.join('\n'));
  for (const lands of [true, false]) {
    const m = machine({ copy: 'open' });
    const { gh } = m.io;
    m.io.gh = (args) => (lands && m.ran.some((r) => r[2] === 'merge') ? JSON.stringify([{ number: 7, state: 'MERGED', mergeCommit: { oid: 'd00dfeed0123456789' } }]) : gh(args));
    assert.equal(await main(['--yes', 'machine-install.install-merge'], { io: m.io, steps: [machineInstallStep()] }), 1);
    assert.ok(m.ran.some((r) => r.join(' ') === `gh pr merge 7 --repo example-owner/example-repo --merge`), m.ran.join('\n'));
    const back = lands ? `✅ the install pull request of ${BRANCH} merged as d00dfee: run this step again, which offers the way back to main first` : `❌ the install pull request of ${BRANCH} is not merged yet: merge it on GitHub`;
    assert.ok(m.said.some((l) => l.startsWith(back)), m.said.join('\n'));
  }
});

// protects: the wizard installing the schedule or the watchdog from a session, with nobody at the terminal
test('#202 on Linux and on a stand-in macOS the plan holds dispatch.sh --install and machine.mjs --watchdog as terminal commands; without a TTY none runs', async () => {
  for (const platform of ['linux', 'darwin']) {
    const m = machine({ platform });
    const { out } = await applied(m);
    assert.deepEqual(
      out.commands?.map((c) => [c.id, c.kind, c.argv]),
      [
        ['dispatcher', 'terminal', [path.join(m.checkout, 'rational-trains', 'train', 'dispatch.sh'), '--install']],
        ['watchdog', 'terminal', [process.execPath, path.join(m.checkout, 'rational-trains', 'train', 'machine.mjs'), '--watchdog']],
        ['notify-test', 'yes', [path.join(m.home, '.local', 'lib', 'rt-train', D, 'notify.sh'), '--test']],
      ],
      platform,
    );
    const quiet = machine({ platform });
    assert.equal(await main(['--confirm'], { io: quiet.io, steps: [machineInstallStep()] }), 1);
    assert.deepEqual(quiet.ran.filter((r) => r[0] !== 'git'), [], 'nothing ran');
    assert.equal(quiet.said.filter((l) => l.includes('not run: only from your own terminal')).length, 2, quiet.said.join('\n'));
    assert.ok(quiet.said.some((l) => l.includes('not run: it waits for your yes (--yes machine-install.notify-test)')));
  }
  const bare = await applied(machine({ system: false }));
  assert.match(bare.text, /❌ this folder holds no copy of the system to install the schedule and the watchdog from: git -C \S+ pull, then run this step again/);
  assert.deepEqual(bare.out.commands?.map((c) => c.id), ['notify-test'], "never the wizard's own copy for another checkout");
  const win = await applied(machine({ platform: 'win32' }));
  assert.equal(win.out.status, 1);
  assert.match(win.text, /^❌ OS: /);
});

// protects: a machine reading a cloud journal set up with no pull, or a local journal given one
test('#1340 the journal pull is a terminal command where the journal is BigQuery; a local one takes none, or the removal of one recorded', async () => {
  const cloud = machine({ cloud: true });
  const script = path.join(cloud.system, 'train', 'journal-pull-schedule.mjs');
  fs.writeFileSync(script, '');
  const pull = (await applied(cloud)).out.commands?.find((c) => c.id === 'journal-pull');
  assert.deepEqual([pull?.kind, pull?.argv], ['terminal', [process.execPath, script, '--install']]);
  const local = machine();
  fs.writeFileSync(path.join(local.system, 'train', 'journal-pull-schedule.mjs'), '');
  assert.ok(!(await applied(local)).out.commands?.some((c) => c.id === 'journal-pull'), 'nothing to pull');
  fs.mkdirSync(stateDir(local.home, D), { recursive: true });
  fs.writeFileSync(path.join(stateDir(local.home, D), 'journal-pull.json'), JSON.stringify({ dataset: 'example-project.example_dataset', repo: null, first: false, source: 's', script: 's', node: 'n' }));
  assert.equal((await applied(local)).out.commands?.find((c) => c.id === 'journal-pull')?.argv.at(-1), '--remove');
});

// protects: the wizard writing the push's topic, a secret, or any setting but the dispatcher's command
test('#202 a yes writes only WATCHDOG_NOTIFY_CMD to dispatch-<deployment>.env, mode 600; a no writes nothing, and the check reads both push items ➖', async () => {
  const yes = machine();
  const first = await applied(yes);
  const file = path.join(yes.config, `dispatch-${D}.env`);
  assert.deepEqual(fs.readdirSync(yes.config), [`dispatch-${D}.env`]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(lines, [`WATCHDOG_NOTIFY_CMD='~/.local/lib/rt-train/${D}/notify.sh'`]);
  const loader = loadSettings({ env: { RT_DEPLOYMENT: D }, root: yes.config, repoRoot: yes.config, localDir: yes.config });
  assert.equal(loader.get('notifyCommand'), `~/.local/lib/rt-train/${D}/notify.sh`);
  assert.match(first.text, /❌ the push channel: in the ntfy app, subscribe to a topic name of your own.*put NTFY_TOPIC=<that name> into ~\/\.config\/rt-train\/notify\.env yourself \(chmod 600\), then run this step again/);
  fs.writeFileSync(path.join(yes.config, 'notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  const again = await applied(yes);
  assert.match(again.text, /✅ the push channel: NTFY_TOPIC in ~\/\.config\/rt-train\/notify\.env/);
  assert.match(again.text, /✅ the push command: already set in ~\/\.config\/rt-train\/dispatch-rd\.env, kept as it is/);
  assert.ok(!again.text.includes(TOPIC));

  const unset = machine();
  fs.mkdirSync(unset.config, { recursive: true });
  fs.writeFileSync(path.join(unset.config, `dispatch-${D}.env`), 'WATCHDOG_NOTIFY_CMD=/old/notify.sh\nWATCHDOG_NOTIFY_CMD=\n');
  assert.match((await applied(unset)).text, /✅ the push command written to/, 'a later empty line unsets it, as the loader reads it');

  const theirs = machine();
  fs.appendFileSync(path.join(theirs.checkout, 'rational-trains.env'), 'WATCHDOG_NOTIFY_CMD=/opt/own/push.sh\n');
  assert.match((await applied(theirs)).text, /✅ the push command: already set in another of this machine's settings files/);
  assert.ok(!fs.existsSync(path.join(theirs.config, `dispatch-${D}.env`)), 'a second home would stop every settings load');

  const first0 = machine({ deployment: null });
  await applied(first0);
  assert.deepEqual(fs.readdirSync(first0.config), ['dispatch.env']);
  const dry = machine({ dryRun: true });
  assert.match((await applied(dry)).text, /would be written to .*\(a dry run\):\n(?:.*\n)*?\s+\+ WATCHDOG_NOTIFY_CMD=\(a secret, not shown\)$/m);
  assert.ok(!fs.existsSync(dry.config), 'a dry run writes nothing');

  const no = machine();
  const declined = await applied(no, { push: 'no' });
  assert.equal(declined.out.status, 0, declined.text);
  assert.match(declined.text, /➖ the push: no, written to ~\/\.config\/rt-train\/dispatch-rd\.env as an empty push command/);
  assert.deepEqual(declined.out.commands?.map((c) => c.id), ['dispatcher', 'watchdog']);
  assert.equal(fs.readFileSync(path.join(no.config, `dispatch-${D}.env`), 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n'), "WATCHDOG_NOTIFY_CMD=''\n", "#726: the no the installed watchdog reads, which the unit's command does not override");
  const dryNo = machine({ dryRun: true });
  assert.match((await applied(dryNo, { push: 'no' })).text, /➖ the push: no, which would be written to .*\(a dry run\)/);
  assert.ok(!fs.existsSync(dryNo.config), 'a dry run writes nothing');
  const { lines: check } = await checkDeployment(checkIo(no));
  for (const label of ['the push channel (NTFY_TOPIC)', "the dispatcher's push channel"]) {
    const { mark, line } = itemOf(check, label);
    assert.equal(mark, MARK.notMine, line);
    assert.ok(line.endsWith(`: ${NO_PUSH}`), line);
  }

  fs.mkdirSync(no.config, { recursive: true });
  fs.writeFileSync(path.join(no.config, `dispatch-${D}.env`), `WATCHDOG_NOTIFY_CMD=~/.local/lib/rt-train/${D}/notify.sh\n`);
  const half = (await checkDeployment(checkIo(no))).lines;
  assert.equal(itemOf(half, 'the push channel (NTFY_TOPIC)').mark, MARK.bad, 'a command with no topic stays ❌');
  assert.equal(itemOf(half, "the dispatcher's push channel").mark, MARK.bad, 'set but broken stays ❌');
});

// protects: a first conductor stopped at "trust this folder?" with nobody there, and the rest of ~/.claude.json read
test("#202 an untrusted checkout gives the one instruction, a trusted one (or a folder above it) ✅, and nothing else of ~/.claude.json is read", async () => {
  const none = machine({ trust: null });
  const untrusted = await applied(none);
  const told = untrusted.out.lines.filter((l) => l.text.startsWith('Claude Code'));
  const conductors = conductorsDir(none.home, D);
  assert.deepEqual(told, [
    { mark: MARK.bad, text: `Claude Code does not trust your product's folder yet: open claude in ${none.checkout} once and accept "trust this folder?", then run this step again; a train works there when its account does not trust the trains' folder` },
    { mark: MARK.bad, text: `Claude Code does not trust the trains' folder yet: open claude in ${conductors} once and accept "trust this folder?", then run this step again; each train works there` },
  ]);
  assert.ok(fs.statSync(conductors).isDirectory(), "#432: the conductors' folder is made, so it can be opened");
  assert.deepEqual(untrusted.out.lines.slice(-2), told, '#1105: the trust is asked last');
  assert.match((await applied(machine({ trust: '/elsewhere' }))).text, /❌ Claude Code does not trust/);

  const dry = machine({ trust: null, dryRun: true });
  const planned = await applied(dry);
  const later = conductorsDir(dry.home, D);
  assert.ok(!fs.existsSync(later), 'a dry run makes no folder');
  assert.deepEqual(planned.out.lines.slice(-2).map((l) => [l.mark, l.text.split(' yet:')[0]]), [
    [MARK.bad, "Claude Code does not trust your product's folder"],
    [MARK.notMine, `the trust of the trains' folder (${later}) is asked once this step's run has made it, not in a dry run`],
  ], '#1105: never a trust of a folder that is not there');

  for (const trust of [undefined, 'parent']) {
    const m = machine();
    if (trust) fs.writeFileSync(path.join(m.home, '.claude.json'), JSON.stringify({ projects: { [path.dirname(m.checkout)]: { hasTrustDialogAccepted: true }, [m.home]: { hasTrustDialogAccepted: true } } }));
    const { facts, text } = await applied(m);
    assert.match(text, /✅ Claude Code trusts your product's folder/);
    assert.ok(!JSON.stringify(facts).includes(SENTINEL) && !text.includes(SENTINEL), 'nothing else of the file reaches the facts or a line');
  }
  assert.equal(trustedIn('not json', '/a'), false);
  assert.equal(trustedIn(JSON.stringify({ projects: { '/a': { hasTrustDialogAccepted: 'yes' } } }), '/a/b'), false);
});

// protects: a first install, whose deployment is named only after this step's detect, made the first deployment's folder and its conductors started in the primary checkout
test("#555 on a first install the conductors' folder is the deployment's, made and judged in apply, and the check reads it ✅", async () => {
  const m = machine({ deployment: null, trust: undefined });
  const step = machineInstallStep();
  const facts = await step.detect(m.io, { facts: {}, steps: ['machine-install'] });
  assert.equal(facts.conductors, conductorsDir(m.home, null));
  fs.appendFileSync(path.join(m.checkout, 'rational-trains.env'), `RT_DEPLOYMENT=${D}\n`);
  const conductors = conductorsDir(m.home, D);
  fs.writeFileSync(path.join(m.home, '.claude.json'), JSON.stringify({ projects: { [m.checkout]: { hasTrustDialogAccepted: true }, [conductors]: { hasTrustDialogAccepted: true } } }));
  const out = await step.apply(facts, { push: 'no' }, m.io, { facts: { 'machine-install': facts }, steps: ['machine-install'] });
  assert.deepEqual(out.lines.filter((l) => l.text.startsWith('Claude Code')), [{ mark: MARK.ok, text: `Claude Code trusts your product's folder and the trains' (${conductors})` }]);
  assert.ok(fs.statSync(conductors).isDirectory());
  assert.ok(!fs.existsSync(conductorsDir(m.home, null)), "no other deployment's folder is made");
  assert.equal(itemOf((await checkDeployment(checkIo(m))).lines, `the conductors' folder, trusted in every Claude account (${SYSTEM_ISSUES}#432)`).mark, MARK.ok);
});

// protects: a second account's conductor stopped at "trust this folder?" while the step read ✅ from the home account alone
test('#400 with two accounts the trust is ✅ only when both trust the checkout, names the one that does not, and a broken account list is the settings ❌', async () => {
  const two = machine();
  fs.appendFileSync(path.join(two.checkout, 'rational-trains.env'), 'RT_CLAUDE_ACCOUNTS=main=~/.claude,family=~/.claude-family\n');
  const family = path.join(two.home, '.claude-family');
  fs.mkdirSync(family);
  const told = async () => (await applied(two)).out.lines.filter((l) => l.text.startsWith('Claude Code'));
  const conductors = conductorsDir(two.home, D);
  assert.deepEqual(await told(), [
    { mark: MARK.bad, text: `Claude Code's account family does not trust your product's folder yet: open CLAUDE_CONFIG_DIR=~/.claude-family claude in ${two.checkout} once and accept "trust this folder?", then run this step again; a train works there when its account does not trust the trains' folder` },
    { mark: MARK.bad, text: `Claude Code's account family does not trust the trains' folder yet: open CLAUDE_CONFIG_DIR=~/.claude-family claude in ${conductors} once and accept "trust this folder?", then run this step again; each train works there` },
  ]);
  fs.writeFileSync(path.join(family, '.claude.json'), JSON.stringify({ projects: { [two.checkout]: { hasTrustDialogAccepted: true } } }));
  assert.deepEqual((await told()).map((l) => l.text.split(' yet:')[0]), ["Claude Code's account family does not trust the trains' folder"], '#432: the checkout alone is not enough');
  fs.writeFileSync(path.join(family, '.claude.json'), JSON.stringify({ projects: { [two.checkout]: { hasTrustDialogAccepted: true }, [conductors]: { hasTrustDialogAccepted: true } } }));
  assert.deepEqual(await told(), [{ mark: MARK.ok, text: `Claude Code trusts your product's folder and the trains' (${conductors}), in every account (main, family)` }]);
  fs.rmSync(path.join(two.home, '.claude.json'));
  assert.match((await told())[0].text, /^Claude Code's account main does not trust your product's folder yet: open claude in /);

  const broken = machine();
  fs.appendFileSync(path.join(broken.checkout, 'rational-trains.env'), 'RT_CLAUDE_ACCOUNTS=main\n');
  const { out, text } = await applied(broken);
  assert.deepEqual([out.status, out.lines.length], [1, 1]);
  assert.match(text, /^❌ the settings: /);
});

// protects: another deployment's topic in notify.env overriding this one's no, so its update stops at the settings check
test("#661 another deployment's topic does not answer for this one: the push is asked, a no reads ➖, its own command is not asked again", async () => {
  const m = machine();
  fs.mkdirSync(m.config, { recursive: true });
  fs.writeFileSync(path.join(m.config, 'notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  const declined = await applied(m, { push: 'no' });
  assert.deepEqual(declined.step.questions(declined.facts, { facts: {}, steps: [] }).map((q) => q.id), ['push', 'follows', 'busy', 'afterMove']);
  assert.match(declined.text, /➖ the push: no, written to /);
  for (const label of ['the push channel (NTFY_TOPIC)', "the dispatcher's push channel"]) assert.equal(itemOf((await checkDeployment(checkIo(m))).lines, label).mark, MARK.notMine, label);

  const yes = await applied(m, { push: 'yes' });
  assert.match(yes.text, /✅ the push channel: NTFY_TOPIC in ~\/\.config\/rt-train\/notify\.env/);
  assert.match(yes.text, /✅ the push command written to ~\/\.config\/rt-train\/dispatch-rd\.env/);
  assert.deepEqual(yes.out.commands?.map((c) => c.id), ['dispatcher', 'watchdog', 'notify-test']);
  const notify = path.join(m.home, '.local', 'lib', 'rt-train', D, 'notify.sh');
  fs.mkdirSync(path.dirname(notify), { recursive: true });
  fs.writeFileSync(notify, '', { mode: 0o700 });
  for (const label of ['the push channel (NTFY_TOPIC)', "the dispatcher's push channel"]) assert.equal(itemOf((await checkDeployment(checkIo(m))).lines, label).mark, MARK.ok, label);

  const mine = machine();
  fs.appendFileSync(path.join(mine.checkout, 'rational-trains.env'), 'WATCHDOG_NOTIFY_CMD=/opt/own/push.sh\n');
  const own = await applied(mine, {});
  assert.deepEqual(own.step.questions(own.facts, { facts: {}, steps: [] }).map((q) => q.id), ['follows', 'busy', 'afterMove']);
  assert.match(own.text, /^✅ the push: on, not asked: this installation has its own push command already/m);
});

// protects: a second product's first run taking the first deployment's push command as its own (#733 L3)
test("#733 a new installation's push is asked though the first deployment has a command; the first deployment's own is not", async () => {
  const m = machine({ deployment: null });
  fs.mkdirSync(m.config, { recursive: true });
  fs.writeFileSync(path.join(m.config, 'dispatch.env'), 'WATCHDOG_NOTIFY_CMD=~/.local/lib/rt-train/notify.sh\n');
  m.io.settings = () => loadSettings({ env: m.io.env, root: m.checkout, localDir: m.config, repoRoot: m.checkout });
  const step = machineInstallStep();
  const asks = async (/** @type {any} */ deployment) => {
    const ctx = { facts: { deployment }, steps: ['deployment', 'machine-install'] };
    return step.questions(await step.detect(m.io, ctx), ctx).some((q) => q.id === 'push');
  };
  assert.equal(await asks({ deployment: D, unnamed: false, other: null }), true, 'the deployment step names it after this detect');
  assert.equal(await asks({ deployment: null, unnamed: true, other: null }), false, 'the first deployment keeps its own command');
});

// protects: a yes to the phone notices that only a hand edit of the machine's file could take back, and an operator's own command written over
test('#1179 --only machine-install asks the push again over the command the wizard wrote, and a no empties it; an own command is kept and named', async () => {
  const m = machine();
  m.io.settings = () => loadSettings({ env: m.io.env, root: m.checkout, localDir: m.config, repoRoot: m.checkout });
  const file = path.join(m.config, `dispatch-${D}.env`);
  const step = machineInstallStep({ check: async () => ({ lines: [] }) });
  const run = (/** @type {string} */ push) => main(['--only', 'machine-install'], { io: m.io, steps: [step], answers: { 'machine-install.push': push } });
  const command = () => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('WATCHDOG_NOTIFY_CMD'));
  await run('yes');
  assert.deepEqual(command(), [`WATCHDOG_NOTIFY_CMD='~/.local/lib/rt-train/${D}/notify.sh'`]);
  const facts = await step.detect(m.io, { facts: {}, steps: ['machine-install'] });
  const asked = (/** @type {string[]} */ steps) => step.questions(facts, { facts: {}, steps }).find((q) => q.id === 'push');
  assert.equal(asked(['machine-install'])?.current, 'yes');
  assert.equal(asked(['deployment', 'machine-install']), undefined, 'a full run keeps it, asked once');
  assert.match(step.settled?.(facts, { facts: {}, steps: ['deployment', 'machine-install'] }).push ?? '', /the push command this wizard wrote: `--only machine-install` asks again/);
  m.said.length = 0;
  await run('no');
  assert.deepEqual(command(), ["WATCHDOG_NOTIFY_CMD=''"]);
  assert.match(m.said.join('\n'), /➖ the push: no, written to ~\/\.config\/rt-train\/dispatch-rd\.env as an empty push command, over the push command this wizard wrote/);

  const own = machine();
  own.io.settings = () => loadSettings({ env: own.io.env, root: own.checkout, localDir: own.config, repoRoot: own.checkout });
  fs.mkdirSync(own.config, { recursive: true });
  fs.writeFileSync(path.join(own.config, `dispatch-${D}.env`), 'WATCHDOG_NOTIFY_CMD=/opt/own/push.sh\n', { mode: 0o600 });
  await main(['--only', 'machine-install'], { io: own.io, steps: [machineInstallStep({ check: async () => ({ lines: [] }) })], answers: { 'machine-install.push': 'no' } });
  assert.equal(fs.readFileSync(path.join(own.config, `dispatch-${D}.env`), 'utf8'), 'WATCHDOG_NOTIFY_CMD=/opt/own/push.sh\n');
  assert.match(own.said.join('\n'), /machine-install\.push: Keep current \(this installation's own push command, which the wizard never changes\), the answer is not used/);
  assert.match(own.said.join('\n'), /✅ the push: on, not asked: this installation has its own push command already, in ~\/\.config\/rt-train\/dispatch-rd\.env, kept as it is/);
});

// protects: #1248 the yes an unfinished run kept answering the push question --only machine-install reopens, so a no needed a hand edit
test('#1248 --only machine-install in a terminal asks the push again over a kept yes, and a no empties the command', async () => {
  const m = machine();
  m.io.settings = () => loadSettings({ env: m.io.env, root: m.checkout, localDir: m.config, repoRoot: m.checkout });
  const file = path.join(m.config, `dispatch-${D}.env`);
  const steps = [machineInstallStep({ check: async () => ({ lines: [] }) })];
  await main([], { io: m.io, steps, answers: { 'machine-install.push': 'yes' } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateFolder(m.home, D), KEPT_ANSWERS), 'utf8')).answers, { 'machine-install.push': 'yes' });
  assert.match(fs.readFileSync(file, 'utf8'), /^WATCHDOG_NOTIFY_CMD='~\/\.local\/lib\/rt-train\/rd\/notify\.sh'$/m);
  m.io.tty = true;
  const asked = [];
  m.io.prompt = async () => (asked.push(m.said.at(-3)), asked.length === 1 ? 'no' : '');
  m.said.length = 0;
  await main(['--only', 'machine-install'], { io: m.io, steps });
  assert.equal(asked[0], "Send the trains' notices to your phone? (recommended)");
  assert.match(m.said.join('\n'), /Enter keeps your last answer \(yes\)/);
  assert.match(fs.readFileSync(file, 'utf8'), /^WATCHDOG_NOTIFY_CMD=''$/m);
});

// protects: a reinstall's notices switched off by a no inferred from the hook answer the uninstall left (#733 L17)
test('#733 a reinstall under a removed name proposes yes; a no written as an empty command is offered as it is', async () => {
  const m = machine();
  fs.appendFileSync(path.join(m.checkout, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=yes\n');
  const step = machineInstallStep();
  const only = { facts: {}, steps: ['machine-install'] };
  const push = async () => step.questions(await step.detect(m.io, only), only).find((q) => q.id === 'push')?.current;
  assert.equal(await push(), 'no', '#687: the hook answered, and no command: a no');
  fs.mkdirSync(stateDir(m.home, D), { recursive: true });
  markRemoved(m.home, D);
  assert.equal(await push(), undefined, 'the uninstall took the push file, not the hook answer');
  fs.mkdirSync(m.config, { recursive: true });
  fs.writeFileSync(path.join(m.config, `dispatch-${D}.env`), "WATCHDOG_NOTIFY_CMD=''\n");
  assert.equal(await push(), 'no', "#726's written no");
});

// protects: a colleague's own project read as broken where it only lacks what decision 4 leaves out, or its cost views read as reading a bill they do not
test('#202 a named cloud deployment with no Gemini and no billing export: ➖ on both Gemini items and the billing views, ✅ on the views', async () => {
  const m = machine({ cloud: true });
  const { lines } = await checkDeployment(checkIo(m));
  assert.deepEqual(BILLING_VIEWS, ['v_costs', 'v_gemini_reconcile']);
  for (const label of ["the Gemini reviewer's token", 'the Gemini job']) assert.match(itemOf(lines, label).line, /➖ .*: RT_CAR_REVIEWERS names no Gemini$/, label);
  assert.match(itemOf(lines, "the billing export's views (v_costs, v_gemini_reconcile)").line, /➖ .*: the cost views say the cost is not read: RT_BILLING_EXPORT is unset$/);
  assert.match(itemOf(lines, 'the views key by repository').line, new RegExp(`✅ .*: all ${KEYED_VIEWS.length}$`));
});

// protects: an export the setting names but no one reads passed as read, or views of another table passed as this one's
test('#1986 the billing views item: ✅ where the export is read and the views read it, ❌ where it is not read or the views read otherwise', async () => {
  const table = 'example-project.cost_export.gcp_billing_export_v1_0A';
  const m = machine({ cloud: true });
  const at = async (/** @type {Record<string, unknown>} */ o) => {
    const io = checkIo(m, o);
    return itemOf((await checkDeployment({ ...io, env: { ...io.env, RT_BILLING_EXPORT: table } })).lines, "the billing export's views").line;
  };
  assert.match(await at({ exports: [table], billed: table }), /✅ .*: the cost views read RT_BILLING_EXPORT's table$/);
  assert.match(await at({ exports: [table] }), /❌ .*: v_costs, v_gemini_reconcile not made as RT_BILLING_EXPORT says \(reading its table\): bash .*quality\/setup\.sh --views$/);
  assert.match(await at({ exports: [] }), /❌ .*: RT_BILLING_EXPORT's table is not read \(no such table\): give it a table this account reads, or none, then bash .*quality\/setup\.sh --views$/);
});

// protects: a step that ran its commands keeping apply's verdict instead of reading the machine again
test('#202 after the commands ran: dispatch.sh --status and the check\'s "This machine" items read back, and are the verdict', async () => {
  const m = machine({ tty: true });
  const checked = { lines: ['Deployment check', 'Google Cloud', `  ${MARK.bad} gcloud logged in`, 'This machine', `  ${MARK.ok} the platform: Linux`, `  ${MARK.bad} the watchdog's timer, enabled: not enabled`] };
  const step = machineInstallStep({ check: async () => checked });
  assert.deepEqual(machineLines(checked.lines), [{ mark: MARK.ok, text: 'the platform: Linux' }, { mark: MARK.bad, text: "the watchdog's timer, enabled: not enabled" }]);
  assert.equal(await main(['--confirm', '--yes', 'machine-install.notify-test'], { io: m.io, steps: [step] }), 1);
  assert.deepEqual(m.ran.filter((r) => r[0] !== 'git').map((r) => r.slice(1).at(-1)), ['--install', '--watchdog', '--test', '--status']);
  const tail = m.said.slice(m.said.indexOf('after the commands, read back:'));
  assert.deepEqual(tail.slice(1, 4), [`${MARK.ok} the schedule: installed`, `${MARK.ok} the platform: Linux`, `${MARK.bad} the watchdog's timer, enabled: not enabled`]);
  assert.match(m.said.join('\n'), /\nNext steps:\n {2}1\. machine-install:\n {5}- the watchdog's timer, enabled: not enabled\n {5}- the push channel: /);
});

// protects: tw linked into a deployment's folder, offered again once installed, or written over a tw of the person's
test("#732 tw is a yes command until installed; then ✅ with none, a ~/.local/bin/tw of the person's is left alone, and their ~/bin/tw is named as one that can go", async () => {
  const withTw = () => {
    const m = machine();
    fs.mkdirSync(path.join(m.system, 'train', 'watch'), { recursive: true });
    fs.copyFileSync(path.join(systemRoot(), 'train', 'watch', 'tw'), path.join(m.system, 'train', 'watch', 'tw'));
    return m;
  };
  const m = withTw();
  const p = twPlaces(m.home);
  const offered = await applied(m);
  assert.deepEqual(offered.out.commands?.map((c) => c.id), ['dispatcher', 'watchdog', 'tw', 'notify-test']);
  assert.deepEqual(offered.out.commands?.find((c) => c.id === 'tw')?.argv, [process.execPath, path.join(m.system, 'train', 'machine.mjs'), '--tw']);
  const done = installTw({ from: m.system, home: m.home });
  assert.ok(done.ok, done.lines.join('\n'));
  assert.equal(p.copy, path.join(m.home, '.local', 'lib', 'rt-train', 'tw.sh'));
  assert.equal(fs.readlinkSync(p.link), p.copy);
  assert.equal(fs.statSync(p.copy).mode & 0o777, 0o755);
  assert.match(done.lines.at(-1) ?? '', /\.local\/bin is not on this PATH/);
  fs.mkdirSync(path.dirname(p.own), { recursive: true });
  fs.writeFileSync(p.own, '#!/bin/sh\n');
  const again = await applied(m);
  assert.ok(!again.out.commands?.some((c) => c.id === 'tw'));
  assert.match(again.text, new RegExp(`^${MARK.ok} tw, every deployment's train-watch in one dashboard: installed as ${p.link}$`, 'm'));
  assert.match(again.text, new RegExp(`^${MARK.notMine} ${p.own} is your own and is never touched: it can go`, 'm'));
  assert.equal(fs.readFileSync(p.own, 'utf8'), '#!/bin/sh\n');

  const theirs = withTw();
  const q = twPlaces(theirs.home);
  fs.mkdirSync(path.dirname(q.link), { recursive: true });
  fs.writeFileSync(q.link, 'mine\n');
  const left = await applied(theirs);
  assert.ok(!left.out.commands?.some((c) => c.id === 'tw'));
  assert.match(left.text, new RegExp(`^${MARK.notMine} tw: ${q.link} is not this system's, so it is not linked there`, 'm'));
  assert.ok(installTw({ from: theirs.system, home: theirs.home }).lines.some((l) => l.startsWith(`${q.link} is not this system's, so it is left as it is`)));
  assert.equal(fs.readFileSync(q.link, 'utf8'), 'mine\n');
});
