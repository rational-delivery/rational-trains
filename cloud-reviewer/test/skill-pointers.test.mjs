import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runner } from '../../train/command-result.mjs';
import { TAG, tagOf } from '../../train/dispatch-cron.mjs';
import { MARK } from '../../train/deployment.mjs';
import { pointerLines } from '../../train/setup/steps/60-machine-install.mjs';
import { configFolders, dispatcherSystems, MARKER, pointerDescription, pointerStep, writePointers } from '../../lib/skill-pointers.mjs';
import { descriptionBudget, frontMatter, POINTER_LABEL } from '../../lib/skills.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function machine() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-pointers-')));
  dirs.push(dir);
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const m = { dir, home, lines: /** @type {string[]} */ ([]), env: { ...process.env, HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude' } };
  return {
    ...m,
    /** @param {string} name @param {string} prefix @param {string | null} [deployment] */
    deployment(name, prefix, deployment = null) {
      const checkout = path.join(dir, name);
      fs.mkdirSync(checkout);
      execFileSync('git', ['init', '-q', checkout]);
      execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', `https://github.com/example-owner/${name}.git`]);
      const system = path.resolve(checkout, prefix || '.');
      fs.mkdirSync(path.join(system, 'skills'), { recursive: true });
      m.lines.push(`4-59/20 * * * * '${path.join(system, 'train', 'dispatch.sh')}' --tick >> ${dir}/cron.log 2>&1  ${tagOf(deployment)}`);
      return { checkout, system };
    },
    get schedule() {
      return `*/2 * * * * /usr/bin/true  # another job\n${m.lines.join('\n')}\n`;
    },
  };
}

/** @param {string} system @param {string} name @param {string} [description] */
function skill(system, name, description = `What ${name} does, in one line.`) {
  fs.mkdirSync(path.join(system, 'skills', name), { recursive: true });
  fs.writeFileSync(path.join(system, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nThe body.\n`);
}

const pointerOf = (/** @type {string} */ home, /** @type {string} */ name) => path.join(home, '.claude', 'skills', name, 'SKILL.md');

// protects: a pointer listed under another description, or reading a path the repository does not have
test('#425 the pointer carries the source\'s front matter and one command per deployment that ships it, named by its repository', () => {
  const m = machine();
  const product = m.deployment('product', 'rational-trains/');
  const rt = m.deployment('system', '', 'rational-trains');
  skill(product.system, 'train-groom', 'Form a train: "quoted", with a colon: and `code`.');
  skill(rt.system, 'train-groom', 'Another description the first by repository wins over.');
  skill(rt.system, 'rt-setup');
  assert.deepEqual(dispatcherSystems(m.schedule), [product.system, rt.system]);
  assert.deepEqual(dispatcherSystems(`4-59/20 * * * * '/srv/it'\\''s 100\\%/train/dispatch.sh' --tick >> /l 2>&1  ${TAG}`), ["/srv/it's 100%"]);

  const r = writePointers({ env: m.env, schedule: m.schedule });
  const groom = fs.readFileSync(pointerOf(m.home, 'train-groom'), 'utf8');
  const source = frontMatter(fs.readFileSync(path.join(product.system, 'skills/train-groom/SKILL.md'), 'utf8'));
  assert.deepEqual(frontMatter(groom), { ...source, description: pointerDescription(source?.description ?? '', descriptionBudget()) });
  assert.ok(groom.includes(MARKER));
  assert.match(groom, /ask which product's repository is meant/);
  assert.ok(groom.includes(`- example-owner/product: \`git -C ${product.checkout} fetch -q origin && git -C ${product.checkout} show origin/main:rational-trains/skills/train-groom/SKILL.md\``), groom);
  assert.ok(groom.includes(`- example-owner/system: \`git -C ${rt.checkout} fetch -q origin && git -C ${rt.checkout} show origin/main:skills/train-groom/SKILL.md\``), groom);

  const setup = fs.readFileSync(pointerOf(m.home, 'rt-setup'), 'utf8');
  assert.ok(setup.includes(`- example-owner/system: \`git -C ${rt.checkout} fetch -q origin && git -C ${rt.checkout} show origin/main:skills/rt-setup/SKILL.md\``), setup);
  assert.ok(!setup.includes('example-owner/product'));
  assert.match(setup, /4\. Only in a session with neither: read it from example-owner\/system's `origin\/main`/);
  assert.match(setup, /If the read fails, say so in one sentence and stop\./);
  assert.match(r.lines.at(-1) ?? '', /: 2 skill\(s\) of example-owner\/product, example-owner\/system in 1 folder\(s\): 2 written, 0 unchanged, 0 kept, 0 removed$/);
});

// protects: [1814-b703af] two deployments of one repository read as one product, never a question
test('#520 two deployments of one repository: the pointer names it once and asks no "which repository?"', () => {
  const m = machine();
  const one = m.deployment('twin', 'rational-trains/');
  const other = path.join(m.dir, 'twin-second');
  execFileSync('git', ['clone', '-q', one.checkout, other], { stdio: 'ignore' });
  execFileSync('git', ['-C', other, 'remote', 'set-url', 'origin', 'https://github.com/example-owner/twin.git']);
  fs.mkdirSync(path.join(other, 'rational-trains', 'skills'), { recursive: true });
  m.lines.push(`4-59/20 * * * * '${path.join(other, 'rational-trains', 'train', 'dispatch.sh')}' --tick >> ${m.dir}/cron.log 2>&1  ${tagOf('second')}`);
  skill(one.system, 'rt-setup');
  skill(path.join(other, 'rational-trains'), 'rt-setup');
  const r = writePointers({ env: m.env, schedule: m.schedule });
  const text = fs.readFileSync(pointerOf(m.home, 'rt-setup'), 'utf8');
  assert.equal(text.split('- example-owner/twin:').length, 2, text);
  assert.doesNotMatch(text, /ask which product's repository is meant/);
  assert.match(text, /4\. Only in a session with neither: read it from example-owner\/twin's `origin\/main`/);
  assert.equal(frontMatter(text)?.description, '(pointer) What rt-setup does, in one line.', '#2159: the repositories are the body\'s');
  assert.match(r.lines.at(-1) ?? '', /: 1 skill\(s\) of example-owner\/twin in 1 folder/);
});

// protects: [2159-069e02] a pointer's description over RT_SKILL_DESCRIPTION_BYTES as written, cut inside a character, or pushed over by the repositories it reads
test('[2159-069e02] each pointer description written fits the budget as UTF-8: whole at the limit, cut on a character past it, whatever the deployments', () => {
  const budget = descriptionBudget();
  const room = budget - Buffer.byteLength(POINTER_LABEL);
  const fits = 'a'.repeat(room);
  assert.equal(pointerDescription(fits, budget), `${POINTER_LABEL}${fits}`, 'at the limit, whole');
  for (const pad of [1, 2, 3, 4]) {
    const text = `${'a'.repeat(room - pad)}${'Ж'.repeat(40)}`;
    const cut = pointerDescription(text, budget);
    assert.ok(Buffer.byteLength(cut, 'utf8') <= budget && cut.endsWith('…'), `${pad}: ${Buffer.byteLength(cut, 'utf8')} bytes`);
    assert.ok(text.startsWith(cut.slice(POINTER_LABEL.length, -1)), `${pad}: whole characters of the source`);
  }

  const m = machine();
  const alpha = m.deployment('alpha', 'rational-trains/');
  const beta = m.deployment('beta-with-a-long-repository-name', '', 'beta');
  skill(alpha.system, 'train-long', `Ведёт поезд: ${'Ж'.repeat(400)}`);
  skill(beta.system, 'train-long', 'The second by repository, never listed.');
  skill(beta.system, 'train-fit', 'x'.repeat(room));
  writePointers({ env: m.env, schedule: m.schedule });
  for (const name of ['train-long', 'train-fit']) {
    const text = fs.readFileSync(pointerOf(m.home, name)).toString('utf8');
    const description = frontMatter(text)?.description ?? '';
    assert.ok(Buffer.byteLength(description, 'utf8') <= budget, `${name}: ${Buffer.byteLength(description, 'utf8')} bytes`);
    assert.doesNotMatch(description, /\uFFFD|example-owner/, name);
    assert.ok(text.includes('example-owner/beta-with-a-long-repository-name'), `${name}: the body names the repository`);
  }
  assert.equal(frontMatter(fs.readFileSync(pointerOf(m.home, 'train-fit'), 'utf8'))?.description, `${POINTER_LABEL}${'x'.repeat(room)}`);
});

// protects: a second product's session running the first product's skill, unmarked in a menu that cuts the description's end
test('#660 the pointer is labelled first, prefers the session\'s own repository, then its own copy, and reaches another product only outside both', () => {
  const m = machine();
  const first = m.deployment('first', 'rational-trains/');
  skill(first.system, 'rt-setup');
  writePointers({ env: m.env, schedule: m.schedule });
  const text = fs.readFileSync(pointerOf(m.home, 'rt-setup'), 'utf8');
  assert.match(frontMatter(text)?.description ?? '', /^\(pointer\) What rt-setup does/);
  const steps = ['2. If its `origin` is one of these', '3. Otherwise, if that repository has its own copy (`.claude/skills/rt-setup/SKILL.md`', '4. Only in a session with neither'];
  const at = steps.map((s) => text.indexOf(s));
  assert.ok(at.every((i, k) => i > 0 && (k === 0 || i > at[k - 1])), text);
  assert.match(text, /never another product's/);
});

// protects: an operator's own SKILL.md overwritten, or a dry run that writes
test('#425 a marked pointer is rewritten, an unmarked file or a linked folder is kept and named; --dry-run writes nothing', () => {
  const m = machine();
  const { system } = m.deployment('product', 'rational-trains/');
  for (const name of ['mine', 'linked', 'stale']) skill(system, name);
  const mine = pointerOf(m.home, 'mine');
  fs.mkdirSync(path.dirname(mine), { recursive: true });
  fs.writeFileSync(mine, '---\nname: mine\ndescription: the operator\'s own\n---\n');
  fs.symlinkSync(path.join(system, 'skills', 'linked'), path.join(m.home, '.claude', 'skills', 'linked'));
  fs.mkdirSync(path.dirname(pointerOf(m.home, 'stale')));
  fs.writeFileSync(pointerOf(m.home, 'stale'), `---\nname: stale\ndescription: old\n---\n${MARKER}\n`);
  const before = fs.readdirSync(path.join(m.home, '.claude', 'skills'), { recursive: true }).map(String).sort();

  const dry = writePointers({ env: m.env, schedule: m.schedule, dryRun: true });
  assert.deepEqual(fs.readdirSync(path.join(m.home, '.claude', 'skills'), { recursive: true }).map(String).sort(), before);
  assert.match(fs.readFileSync(pointerOf(m.home, 'stale'), 'utf8'), /description: old/);
  assert.ok(dry.lines.includes(`would write ${pointerOf(m.home, 'stale')}`), dry.lines.join('\n'));

  const r = writePointers({ env: m.env, schedule: m.schedule });
  assert.ok(r.lines.includes(`kept: ${mine} is not the system's pointer`), r.lines.join('\n'));
  assert.ok(r.lines.includes(`kept: ${pointerOf(m.home, 'linked')} is not the system's pointer`), r.lines.join('\n'));
  assert.match(fs.readFileSync(mine, 'utf8'), /the operator's own/);
  assert.match(fs.readFileSync(pointerOf(m.home, 'stale'), 'utf8'), /description: \(pointer\) What stale does/);
  assert.match(r.lines.at(-1) ?? '', /1 written, 0 unchanged, 2 kept, 0 removed$/);
});

// protects: a pointer left behind for a skill nothing ships, or one removed because a checkout could not be read
test('#425 a skill no longer shipped loses its marked pointer only; an unread deployment removes nothing', () => {
  const m = machine();
  const { system } = m.deployment('product', 'rational-trains/');
  skill(system, 'kept-on');
  skill(system, 'dropped');
  writePointers({ env: m.env, schedule: m.schedule });
  fs.mkdirSync(path.join(m.home, '.claude', 'skills', 'own'));
  fs.writeFileSync(path.join(m.home, '.claude', 'skills', 'own', 'SKILL.md'), '---\nname: own\ndescription: mine\n---\n');
  fs.rmSync(path.join(system, 'skills', 'dropped'), { recursive: true });

  const unread = `${m.schedule}4-59/20 * * * * ${m.dir}/gone/train/dispatch.sh --tick  ${TAG}, deployment gone\n`;
  const held = writePointers({ env: m.env, schedule: unread });
  assert.ok(fs.existsSync(pointerOf(m.home, 'dropped')));
  assert.match(held.lines.at(-1) ?? '', /1 deployment\(s\) unread, so none removed$/);

  const r = writePointers({ env: m.env, schedule: m.schedule });
  assert.ok(r.lines.includes(`removed ${path.join(m.home, '.claude', 'skills', 'dropped')}: no deployment here ships dropped`), r.lines.join('\n'));
  assert.equal(fs.existsSync(path.join(m.home, '.claude', 'skills', 'dropped')), false);
  assert.ok(fs.existsSync(path.join(m.home, '.claude', 'skills', 'own', 'SKILL.md')));
  assert.ok(fs.existsSync(pointerOf(m.home, 'kept-on')));
});

// protects: an account's Claude folder that never lists the skills
test('#425 the folders: ~/.claude and every RT_CLAUDE_ACCOUNTS folder, each once', () => {
  const m = machine();
  const env = { ...m.env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' };
  assert.deepEqual(configFolders(env), [path.join(m.home, '.claude'), path.join(m.home, '.claude-family')]);
  const { system } = m.deployment('product', 'rational-trains/');
  skill(system, 'train-review');
  const r = writePointers({ env, schedule: m.schedule });
  assert.ok(r.lines.includes(`skipped: ${path.join(m.home, '.claude-family')} is not there`), r.lines.join('\n'));
  fs.mkdirSync(path.join(m.home, '.claude-family'));
  writePointers({ env, schedule: m.schedule });
  assert.ok(fs.existsSync(path.join(m.home, '.claude-family', 'skills', 'train-review', 'SKILL.md')));
});

// protects: a new skill, an account folder made later or a deleted pointer that never reaches a session, or a tick that rewrites every 20 minutes
test('#425 the tick writes what differs on disk: the first pointers, an added or removed skill, a folder that appeared, a deleted pointer; else nothing', () => {
  const m = machine();
  const { checkout, system } = m.deployment('product', systemPrefix());
  skill(system, 'train-review');
  const family = path.join(m.home, '.claude-family');
  const c = { env: { ...m.env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' }, home: m.home, worktree: checkout, crontab: 'CRONTAB' };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (cmd === 'CRONTAB' ? { status: 0, stdout: m.schedule, stderr: '' } : runner(cmd, args, o));
  const tick = () => pointerStep(c, run, { dry: false });

  assert.match(pointerStep(c, run, { dry: true }) ?? '', /^skill pointers \(a dry run, nothing written\): 1 skill/);
  assert.equal(fs.existsSync(pointerOf(m.home, 'train-review')), false);
  assert.match(tick() ?? '', /: 1 skill\(s\) of example-owner\/product in 2 folder\(s\): 1 written/);
  assert.equal(tick(), null);

  fs.mkdirSync(family);
  assert.match(tick() ?? '', /1 written, 1 unchanged/);
  assert.ok(fs.existsSync(path.join(family, 'skills', 'train-review', 'SKILL.md')));
  fs.rmSync(pointerOf(m.home, 'train-review'));
  assert.match(tick() ?? '', /1 written, 1 unchanged/);
  assert.ok(fs.existsSync(pointerOf(m.home, 'train-review')));

  skill(system, 'train-new');
  assert.match(tick() ?? '', /2 skill\(s\).*: 2 written/);
  assert.ok(fs.existsSync(pointerOf(m.home, 'train-new')));
  fs.rmSync(path.join(system, 'skills', 'train-new'), { recursive: true });
  assert.match(tick() ?? '', /2 removed$/);
  assert.equal(fs.existsSync(pointerOf(m.home, 'train-new')), false);
  assert.equal(tick(), null);

  assert.match(pointerStep(c, () => ({ status: 1, stdout: '', stderr: 'crontab: boom', error: '' }), { dry: false }) ?? '', /^skill pointers not written \(crontab -l failed \(crontab: boom\)\); the next tick tries again$/);
});

// protects: pointers written on a fresh machine before the crontab names this deployment's checkout
test('#425 the wizard writes no pointer before the dispatcher reads back as installed, then runs --pointers once', () => {
  const system = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-pointers-wizard-')));
  dirs.push(system);
  /** @type {string[][]} */
  const ran = [];
  const io = /** @type {any} */ ({ dryRun: false, run: (/** @type {string} */ file, /** @type {string[]} */ args) => (ran.push([file, ...args]), { status: 0, stdout: 'wrote x\nskill pointers: 9 skill(s) of example-owner/product in 1 folder(s): 9 written, 0 unchanged, 0 kept, 0 removed\n', stderr: '' }) });
  assert.deepEqual(pointerLines(system, true, io), [], 'an old copy with no lib/skills.mjs says nothing');
  fs.mkdirSync(path.join(system, 'lib'));
  fs.writeFileSync(path.join(system, 'lib', 'skills.mjs'), '');

  assert.deepEqual(pointerLines(system, false, io), [{ mark: MARK.notMine, text: 'skill pointers: none written, as the schedule is not installed; its first run writes them' }]);
  assert.deepEqual(ran, []);
  assert.deepEqual(pointerLines(system, true, io), [{ mark: MARK.ok, text: 'skill pointers: 9 skill(s) of example-owner/product in 1 folder(s): 9 written, 0 unchanged, 0 kept, 0 removed' }]);
  assert.deepEqual(ran, [[process.execPath, path.join(system, 'lib', 'skills.mjs'), '--pointers']]);
});
