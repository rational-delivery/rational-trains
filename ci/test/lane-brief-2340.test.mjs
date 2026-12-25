import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { NAMES_ENV } from '../../lib/test-names.mjs';
import { stateDir } from '../../lib/files.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const VERSION = '9.9.2340';
const BODY = '## Authority\nThe train grants this car its fix.\n\n## Rules\nUse only the lane test budget.\n';
const TEMPLATE = fs.readFileSync(path.join(systemRoot(), 'prompts/lane/brief.txt'), 'utf8');
const REMOTE_TEXT = 'Template from the train branch, regression 2340.';

function fixture(t, template = `${REMOTE_TEXT}\n${TEMPLATE}`) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-brief-2340-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const checkout = path.join(dir, 'product');
  const origin = path.join(dir, 'origin');
  const home = path.join(dir, 'home');
  for (const folder of [checkout, origin, home]) fs.mkdirSync(folder);
  const env = { PATH: process.env.PATH, HOME: home, ...NAMES_ENV, RT_INSTALL_COMMAND: 'none', RT_QUALITY_OFF: '1', RT_LEASES_OFF: '1', RT_LEDGER_OFF: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  git(origin, 'init', '-q', '-b', `train/${VERSION}`);
  fs.writeFileSync(path.join(origin, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_INSTALL_COMMAND=none\nRT_AUTOPILOT=full\n');
  if (template != null) {
    fs.mkdirSync(path.join(origin, 'rational-trains/prompts/lane'), { recursive: true });
    fs.writeFileSync(path.join(origin, 'rational-trains/prompts/lane/brief.txt'), template);
  }
  git(origin, 'add', 'rational-trains.product.conf', ...(template == null ? [] : ['rational-trains/prompts/lane/brief.txt']));
  git(origin, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'train fixture');
  git(checkout, 'init', '-q', '-b', 'main');
  git(checkout, 'remote', 'add', 'origin', origin);
  copySystem(path.join(checkout, 'rational-trains'), { tests: false });
  fs.copyFileSync(path.join(origin, 'rational-trains.product.conf'), path.join(checkout, 'rational-trains.product.conf'));
  const body = path.join(dir, 'body.md');
  fs.writeFileSync(body, BODY);
  const brief = (car) => path.join(dir, 'scratchpad', 'lanes', String(car), 'brief.md');
  const write = (car = 2340, version = VERSION) => spawnSync(process.execPath, [
    path.join(checkout, 'rational-trains/train/brief-check.mjs'), '--write', brief(car), '--body', body,
    '--car', String(car), '--title', 'Lane brief regression', '--branch', `fix/${car}-brief`, '--version', version,
  ], { cwd: checkout, env, encoding: 'utf8', timeout: 60_000 });
  return { dir, checkout, origin, home, git, body, brief, write, kept: (car = 2340) => path.join(stateDir(home, null), 'lane-briefs', VERSION, String(car)) };
}

// protects: a stale conductor checkout silently supplying the lane's template (integration)
test('[2340-6f6854] --write fetches the train branch and renders its changed template', (t) => {
  const f = fixture(t);
  const result = f.write();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const text = fs.readFileSync(f.brief(2340), 'utf8');
  assert.ok(text.includes(REMOTE_TEXT), 'the fresh train template must reach the brief');
  assert.ok(text.includes('car #2340'));
  assert.ok(text.endsWith(BODY));
  assert.doesNotMatch(text, /\{\{[A-Za-z][A-Za-z0-9]*\}\}/);
});

// protects: missing train refs and fetch failures silently using a stale brief template (integration)
test('[2340-8e9d8a] an unreadable train ref exits 2 and writes no brief', (t) => {
  const f = fixture(t);
  const result = f.write(2340, '9.9.missing');
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal(fs.existsSync(f.brief(2340)), false);
  assert.match(result.stdout + result.stderr, /origin\/train\/9\.9\.missing/);
});

// protects: a failed fetch reusing an existing remote tracking ref without warning (integration)
test('[2340-8e9d8a] a failed fetch refuses even when the train ref was cached', (t) => {
  const f = fixture(t);
  f.git(f.checkout, 'fetch', '-q', 'origin');
  fs.renameSync(f.origin, `${f.origin}-unavailable`);
  const result = f.write();
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal(fs.existsSync(f.brief(2340)), false);
});

// protects: a newer train template losing a slot this conductor cannot fill (integration)
test('[2340-8e9d8a] an unknown slot refuses the brief and gives the train-worktree route', (t) => {
  const f = fixture(t, `${TEMPLATE}\nNew instruction: {{futureLaneInstruction2340}}\n`);
  const result = f.write();
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal(fs.existsSync(f.brief(2340)), false);
  const output = result.stdout + result.stderr;
  assert.match(output, /futureLaneInstruction2340/);
  assert.match(output, /worktree/);
  assert.ok(output.includes(`origin/train/${VERSION}`));
});

// protects: refusing a product whose train tree does not contain the system's template (integration)
test('[2340-8e9d8a] a readable train without the template uses and reports the tool copy', (t) => {
  const f = fixture(t, null);
  const result = f.write();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(fs.readFileSync(f.brief(2340), 'utf8').includes('car #2340'));
  assert.match(result.stdout + result.stderr, /(?:tool|own|local|checkout).*(?:copy|template)|(?:copy|template).*(?:tool|own|local|checkout)/i);
});

// protects: losing the only body and brief when the conductor's scratchpad disappears (integration)
test('[2340-51d770] a successful write keeps recoverable body and brief in deployment state', (t) => {
  const f = fixture(t);
  const result = f.write();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const text = fs.readFileSync(f.brief(2340), 'utf8');
  assert.equal(fs.existsSync(path.join(f.kept(), 'body.md')), true, 'the checked body must survive outside the scratchpad');
  assert.equal(fs.readFileSync(path.join(f.kept(), 'body.md'), 'utf8'), BODY);
  assert.equal(fs.readFileSync(path.join(f.kept(), 'brief.md'), 'utf8'), text);
  assert.ok((result.stdout + result.stderr).includes(f.kept()), 'the recovery location is printed');
  fs.rmSync(path.join(f.dir, 'scratchpad'), { recursive: true });
  fs.rmSync(f.body);
  assert.equal(fs.readFileSync(path.join(f.kept(), 'body.md'), 'utf8'), BODY);
  assert.equal(fs.readFileSync(path.join(f.kept(), 'brief.md'), 'utf8'), text);
});

// protects: retaining a secret or an incomplete Authority in the durable brief archive (integration)
test('[2340-51d770] rejected bodies leave no retained body or brief', (t) => {
  const f = fixture(t);
  const token = ['gh', 'p_', 'A1'.repeat(18)].join('');
  for (const [car, body, status] of [[2340, `${BODY}The key: ${token}\n`, 1], [2341, '## Rules\nUse the budget.\n', 4]]) {
    fs.writeFileSync(f.body, body);
    const result = f.write(car);
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.equal(fs.existsSync(path.join(f.kept(car), 'body.md')), false);
    assert.equal(fs.existsSync(path.join(f.kept(car), 'brief.md')), false);
    assert.ok(!(result.stdout + result.stderr).includes(token));
  }
});

// protects: two lanes sharing mutation scripts or losing their scratch files on a rewritten brief (integration)
test('[2340-fe9051] each car gets an absolute work folder beside its brief, retained on another write', (t) => {
  const f = fixture(t);
  const folders = [];
  for (const car of [2340, 2341]) {
    const result = f.write(car);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const work = path.join(path.dirname(f.brief(car)), 'work');
    folders.push(work);
    assert.equal(fs.existsSync(work), true, 'writing the brief creates its work folder');
    assert.equal(fs.statSync(work).isDirectory(), true);
    const text = fs.readFileSync(f.brief(car), 'utf8');
    assert.ok(text.includes(work), 'the lane receives its absolute work path');
    assert.ok(!text.includes(path.join(path.dirname(f.brief(car === 2340 ? 2341 : 2340)), 'work')));
    fs.writeFileSync(path.join(work, 'mutation-index'), `owned by ${car}\n`);
    const again = f.write(car);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(fs.readFileSync(path.join(work, 'mutation-index'), 'utf8'), `owned by ${car}\n`);
  }
  assert.notEqual(folders[0], folders[1]);
});
