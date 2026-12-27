import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ENV_FILE, loadSettings, parseEnvFile } from '../../lib/settings.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { TODO_ON_BRANCH, todoKept, todoRead } from '../../train/ops/core/todo.mjs';
import { NOT_SET } from '../../train/ops/node/todo-source.mjs';
import { applyFile, planFile } from '../../lib/settings-file.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const PAGE = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');

// protects: a to-do list off on purpose drawn red as a failed read, or the way to turn it on lost between the read and the tab
test('[1639-99e5b1] RT_TODO_LIST none: the read is off with its command, every view carries it, and the page draws it grey ➖, never red', () => {
  const off = todoRead({ ok: true, data: { state: 'none', why: NOT_SET, place: null }, ms: 3 }, null, 'rational-trains/');
  assert.deepEqual([off.ok, off.state, off.error, off.off.line, off.off.init], [false, 'none', NOT_SET, `RT_TODO_LIST="${TODO_ON_BRANCH}"`, 'node rational-trains/train/todo-list.mjs --init']);
  const unread = todoRead({ ok: true, data: { state: 'unavailable', why: 'git: no answer' }, ms: 3 });
  assert.equal(unread.off, undefined, 'a read that failed stays a failure');
  const v = allViews({ ...structuredClone(raw), todo: off });
  assert.deepEqual([v.todo.off, v.todo_tasks.off], [off.off, off.off]);
  assert.equal(allViews({ ...structuredClone(raw), todo: unread }).todo.off, null);
  const listed = todoRead({ ok: true, data: { state: 'listed', body: '## Waits for you\n- [ ] decide\n', place: TODO_ON_BRANCH }, ms: 3 });
  assert.deepEqual([todoKept(unread, listed), todoKept(off, listed), todoKept(listed, listed), todoKept(unread, off)], [true, false, false, false], 'a failed read keeps the last good list; a list turned off replaces it');
  const PAGE_SERVER = fs.readFileSync(path.join(ROOT, 'train/ops/server.mjs'), 'utf8');
  assert.equal(PAGE_SERVER.match(/keepsTodo\((?:fresh|t)\)/g)?.length, 3, "the server's three refresh paths ask todoKept");
  assert.match(PAGE_SERVER, /const todoStale = \(\) => !S\.raw\?\.todo\?\.ok \|\| S\.raw\.todo\.destination !== todoList;[\s\S]*mode === .full. \|\| todoStale\(\) \? await todo\(\)/, 'a kept record of another place is read again');
  const pill = /const off = V\.todo\?\.off;\n\s+if \(m\.todo && off\) pills\.push\(`<span class="pill off" title="[^\n]*">➖ to-do<\/span>`\);\n\s+else if \(m\.todo\) pills\.push\(`<span class="pill \$\{m\.todo\.ok \? 'ok' : 'bad'\}"/;
  assert.match(PAGE, pill, 'off first, grey with no red dot; red only for a list that was not read');
  assert.match(PAGE, /off\(key\) \? '<b class="off"[^']*>➖ off<\/b>' : age\(read\[key\]/, "each tab's to-do ages read off, not never");
  assert.match(PAGE, /\.tabfresh \.src b\.off\{color:var\(--mute\)\}/);
  assert.match(PAGE, /T\.off \? `<div class="tdOff"[^`]*\$\{esc\(T\.off\.about\)\}[^`]*\$\{esc\(T\.off\.file\)\}[^`]*\$\{esc\(T\.off\.line\)\}[^`]*\$\{esc\(T\.off\.init\)\}[^`]*\$\{esc\(T\.off\.or\)\}/);
});

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-off-1639-')));
test.after(() => fs.rmSync(top, { recursive: true, force: true }));
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// protects: the To-do tab's instructions failing when followed: a line the loader reads otherwise, or a command that makes no list
test('[1639-520c6c] the tab explains rt/todo before a Discussion, and its line and command, followed in a fixture repository, make the list', async () => {
  const bare = path.join(top, 'origin.git');
  const product = path.join(top, 'product');
  const home = path.join(top, 'home');
  fs.mkdirSync(home);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  execFileSync('git', ['clone', '-q', bare, product], { stdio: 'ignore' });
  for (const [k, v] of [['user.name', 'product'], ['user.email', 'product@example.invalid'], ['commit.gpgsign', 'false']]) git(product, 'config', k, v);
  fs.writeFileSync(path.join(product, '.gitignore'), `${ENV_FILE}\n`);
  git(product, 'add', '.');
  git(product, 'commit', '-q', '-m', 'start');
  git(product, 'push', '-q', 'origin', 'main');
  for (const part of ['lib', 'quality', 'train', 'instructions', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(product, 'rational-trains', part), { recursive: true });

  const { systemPrefix } = await import(pathToFileURL(path.join(product, 'rational-trains', 'lib', 'system-root.mjs')).href);
  const { off } = todoRead({ ok: true, data: { state: 'none', why: NOT_SET }, ms: 0 }, null, systemPrefix({ RT_PRODUCT_ROOT: product }));
  assert.match(off.about, /one file, TODO\.md, on a branch of your own repository, rt\/todo, which is never merged into main\. Every change to it is a commit, so each version is kept/);
  assert.match(off.or, /^A GitHub Discussion's address/, 'the Discussion comes after rt/todo');
  assert.equal(off.file, ENV_FILE);

  const [[variable, value]] = Object.entries(parseEnvFile(`${off.line}\n`, ENV_FILE));
  assert.deepEqual([variable, value], ['RT_TODO_LIST', TODO_ON_BRANCH]);
  const file = path.join(product, ENV_FILE);
  applyFile(planFile({ file, level: 'local', entries: [{ variable, value }] }));
  const settings = () => loadSettings({ env: {}, root: product, localDir: null, repoRoot: product });
  assert.equal(settings().get('todoList'), TODO_ON_BRANCH, 'the writer writes it as the loader reads it');
  fs.writeFileSync(file, `${off.line}\n`);
  assert.equal(settings().get('todoList'), TODO_ON_BRANCH, 'the line pasted as shown reads the same');

  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RT_')));
  const [cmd, ...args] = off.init.split(' ');
  assert.equal(cmd, 'node');
  const r = spawnSync(process.execPath, args, { cwd: product, encoding: 'utf8', env: { ...env, HOME: home, RT_GCP_PROJECT: 'none', GIT_TERMINAL_PROMPT: '0' } });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^start rt\/todo: pushed [0-9a-f]{12} to rt\/todo$/m);
  assert.match(git(bare, 'show', 'rt/todo:TODO.md'), /^# To-do list\n/m);
  assert.equal(spawnSync('git', ['-C', bare, 'merge-base', 'main', 'rt/todo']).status, 1, 'rt/todo shares no history with main');
});
