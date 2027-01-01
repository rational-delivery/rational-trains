import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SECRET_FILE_TEXT, SECRET_SETTINGS, SECRET_SHAPES, SECRET_TEXT, hasServiceRoleKey, scrub } from '../lib/scrub.mjs';
import { REGISTRY } from '../../lib/settings.mjs';
import { briefText, checkBrief, findSecrets, SHAPE_NAMES } from '../../train/brief-check.mjs';
import { conductorCommand } from '../../train/dispatch.mjs';
import { worktreePrefix } from '../../quality/sessions.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { BRIEF_BODY, trainRepo } from '../../ci/test/fixtures/train-repo.mjs';
import { promptText } from '../../lib/prompts.mjs';

const root = productRoot();
const SCRIPT = path.join(systemRoot(), 'train/brief-check.mjs');
const REAL = fs.readFileSync(path.join(systemRoot(), 'cloud-reviewer/test/fixtures/lane-brief-1742.md'), 'utf8');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brief-1734-'));
const TEMPLATE = promptText('lane/brief');
const LANE = { work: '/srv/lanes/work', template: TEMPLATE };

/** brief-check.mjs --write in a product of its own, whose train branch it can fetch. */
function product(version) {
  const d = dir();
  copySystem(path.join(d, 'rational-trains'), { tests: false });
  fs.writeFileSync(path.join(d, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_INSTALL_COMMAND=none\n');
  trainRepo(d, version);
  return { d, write: (args) => spawnSync(process.execPath, ['rational-trains/train/brief-check.mjs', '--write', ...args], { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: d, ...NAMES_ENV } }) };
}

// Built at run time, piece by piece: written out whole, each is what the upload scan refuses.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.${'s'.repeat(24)}`;
const TOKENS = [
  ['GitHub token', ['gh', 'p_'].join(''), 'A1'.repeat(18)],
  ['GitHub fine-grained token', ['github', '_pat_'].join(''), 'B2'.repeat(20)],
  ['sk- API key', ['sk', '-'].join(''), 'c3'.repeat(20)],
  ['npm token', ['npm', '_'].join(''), 'D4'.repeat(18)],
  ['Supabase secret key', ['sb', '_secret_'].join(''), 'e5'.repeat(10)],
  ['npm _authToken line', ['_auth', 'Token='].join(''), 'f6g7h8i9j0'],
  ['service role key line', ['SUPABASE_SERVICE', '_ROLE_KEY='].join(''), 'k1l2m3n4o5'],
  ['Supabase access token', ['sb', 'p_'].join(''), 'a1'.repeat(20)],
  ['PostHog personal key', ['ph', 'x_'].join(''), 'P7'.repeat(22)],
  ['secret setting line', ['CLOUDFLARE_API', '_TOKEN='].join(''), 'Cf'.repeat(20)],
  ['private key', ['-----BEGIN ', 'PRIVATE KEY-----'].join(''), 'MIIEv0p1q2r3s4t5'],
  ['JWT', '', jwt({ role: 'anon', ref: 'u6v7w8x9y0z1' })],
  ['service_role JWT', '', jwt({ role: ['service', '_role'].join(''), ref: 'Q2R3S4T5U6V7' })],
  ['service account JSON', `{ "type": "${['service', '_account'].join('')}" }`, null],
  ['service_role marker', `{ "role": "${['service', '_role'].join('')}" }`, null],
].map(([name, prefix, secret]) => ({ name, token: `${prefix}${secret ?? ''}`, secret }));
const leaks = (out, secret) => secret != null && [...Array(Math.max(0, secret.length - 5)).keys()].some((i) => out.includes(secret.slice(i, i + 6)));

test('#1734 every shape scrub.mjs knows is named, and found by its own name', () => {
  assert.equal(SHAPE_NAMES.length, SECRET_SHAPES.length, 'a name for every shape of SECRET_SHAPES');
  assert.deepEqual(TOKENS.slice(0, SECRET_SHAPES.length).map((t) => t.name), [...SHAPE_NAMES]);
  for (const { name, token } of TOKENS) assert.deepEqual(findSecrets(`a line\nthe key: ${token} here`), [{ line: 2, shape: name }], name);
  assert.ok(hasServiceRoleKey(TOKENS.find((t) => t.name === 'service_role JWT').token));
});

test('#1734 a real brief is clean, and left as it was', () => {
  const file = path.join(dir(), 'brief.md');
  fs.writeFileSync(file, REAL);
  const r = spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `brief: clean (${REAL.replace(/\n$/, '').split('\n').length} lines)\n`);
  assert.equal(fs.readFileSync(file, 'utf8'), REAL);
});

test('#1734 a brief with a token of each shape exits 1, names shape and line, prints none of it, and is scrubbed', () => {
  const file = path.join(dir(), 'brief.md');
  const head = REAL.split('\n').slice(0, 5);
  const text = [...head, ...TOKENS.map((t) => `- the key is ${t.token}`), ''].join('\n');
  fs.writeFileSync(file, text);
  const r = spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  const out = r.stdout + r.stderr;
  TOKENS.forEach(({ name, secret }, i) => {
    assert.ok(out.includes(`brief: line ${head.length + i + 1}: ${name}\n`), `${name} at its line: ${out}`);
    assert.ok(!leaks(out, secret), `${name}: no part of the token is printed`);
  });
  const after = fs.readFileSync(file, 'utf8');
  assert.equal(after, scrub(text));
  assert.doesNotMatch(after, SECRET_TEXT);
  assert.ok(!hasServiceRoleKey(after));
});

test('#1960 a deployment token by its setting is rejected and scrubbed from body and brief; a name alone is clean', () => {
  const registered = REGISTRY.filter((s) => s.secret).map((s) => s.variable);
  assert.deepEqual([...SECRET_SETTINGS].sort(), [...registered].sort(), "scrub.mjs's copy of the registry's secret settings");

  const value = 'Zq8_x-'.repeat(7);
  for (const name of SECRET_SETTINGS) {
    for (const line of [`${name}=${value}`, `export ${name}="${value}"`, `${name} = '${value}'`]) {
      assert.deepEqual(findSecrets(line), [{ line: 1, shape: 'secret setting line' }], line);
      assert.ok(SECRET_FILE_TEXT.test(line), `the upload scan: ${line}`);
      assert.ok(!scrub(line).includes(value), `the scrub: ${line}`);
    }
    for (const line of [`set ${name} in rational-trains.env`, `${name}=<token>`, `${name}=`, `${name}=$${name}`, `${name}=\${${name}}`, `${name}=short-one`, `RT_${name}=${value}`, `${name}\n=${value}`]) {
      assert.deepEqual(findSecrets(line), [], line);
      assert.equal(SECRET_FILE_TEXT.test(line), false, `the upload scan: ${line}`);
    }
  }

  const { d, write } = product('0.5.36.2');
  const body = path.join(d, 'body.md');
  const brief = path.join(d, 'brief.md');
  const values = ['f0e1d2c3b4'.repeat(4), 'Hj7Kl9'.repeat(7) + 'a', 'Mn3_Op-5Qr'.repeat(4)];
  const lines = [
    `SUPABASE_ACCESS_TOKEN=${['sb', 'p_'].join('')}${values[0]}`,
    `POSTHOG_PERSONAL_API_KEY=${['ph', 'x_'].join('')}${values[1]}`,
    `CLOUDFLARE_API_TOKEN=${values[2]}`,
  ];
  fs.writeFileSync(body, `${REAL}${lines.join('\n')}\nthe Cloudflare token is CLOUDFLARE_API_TOKEN in rational-trains.env\n`);
  const r = write([brief, '--body', body, '--car', '1960', '--title', 'T', '--branch', 'fix/1960-x', '--version', '0.5.36.2']);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout.match(/: secret setting line\n/g)?.length, 3, r.stdout);
  for (const v of values) assert.ok(!leaks(r.stdout + r.stderr, v), 'no part of a token is printed');
  for (const f of [body, brief]) {
    const after = fs.readFileSync(f, 'utf8');
    for (const v of values) assert.ok(!after.includes(v), `${f} keeps a token`);
    assert.ok(after.includes('the Cloudflare token is CLOUDFLARE_API_TOKEN in rational-trains.env\n'), `${f}: the name-only line stays`);
    assert.deepEqual(findSecrets(after), [], `${f} is clean once scrubbed`);
  }
});

test('#1734 a missing or empty brief exits 2', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'empty.md'), ' \n\n');
  for (const file of [path.join(d, 'none.md'), path.join(d, 'empty.md')]) {
    assert.equal(checkBrief(file).code, 2, file);
    assert.equal(spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' }).status, 2, file);
  }
  assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, 2, 'no file named');
});

test('#1734 the generated brief carries the sandbox routes and the comment rule, and no cd into a git path', () => {
  const primary = '/srv/work/example.github.io';
  const wt = `/srv/work/${worktreePrefix()}1734`;
  const brief = briefText({ car: '1734', title: 'A title', branch: 'feat/1734-x', version: '0.5.36.2', body: 'THE BODY\n', primary, appDir: 'app', manager: 'pnpm', ...LANE });
  for (const line of [
    `You are the developer of car #1734 ("A title"). Read the issue first, in full, once the worktree below is there (node ${wt}/${systemPrefix()}train/host.mjs issue view 1734)`,
    'each command run on its own from your sandbox exactly as written, with no cd before it:\ngit fetch -q origin\n',
    `\ngit worktree add -b feat/1734-x ${wt} origin/train/0.5.36.2\n`,
    `Then work only in ${wt}. Never run any other mutating git command in the sandbox.`,
    `- every git command as git -C ${wt} <command>, never after a cd;`,
    `- the install as pnpm -C ${wt} install, with no redirect to a path that names git; a log you keep goes under ${wt}/node_modules/.lane/;`,
    `- the full suite as node ${wt}/${systemPrefix()}train/lane-run.mjs --car 1734 --in ${wt} -- ${systemPrefix()}ci/cloud-test.sh, in the car's worktree:`,
    `as its own command: cp ${primary}/app/.env ${wt}/app/.env;`,
    '- a file that quotes git commands is written with the Write or Edit tool, never with a heredoc;',
    '- a copy the harness refuses (it reads "github" in a path as git) is made with the Read and Write tools',
    '- you are given no credential and you read none',
    'it is removed only after the conductor has read the release queue\'s exit.',
    'A harness refusal that names its own route (split the command, run it from the worktree) is followed once by that route.',
    'Any other refusal, and every auto mode refusal, is a stop: do not retry it in another shape; stop that path and report the refusal, its words quoted.',
    'The comment rule (#1731): comments only where the code cannot say it',
    '- every argument spelled out, never computed at runtime (no variable, no $(…))',
  ]) {
    assert.ok(brief.includes(line), `the brief: "${line}"`);
  }
  assert.ok(brief.endsWith('\n\nTHE BODY\n'), 'the body last, as given');
  assert.ok(brief.indexOf('The sandbox rule (#1534)') < brief.indexOf('The comment rule'), 'the sandbox rule first');
  for (const line of brief.split('\n').filter((l) => /(?:^|[\s;&|(])cd\s+\S/.test(l))) {
    assert.doesNotMatch(line.replace(/^.*?(?:^|[\s;&|(])cd\s+/, ''), /^\S*git/i, `a cd into a path naming git: ${line}`);
  }
  assert.match(brief, /git worktree add -b \S+ \/\S+ /, 'the worktree as an absolute path');
  assert.doesNotMatch(brief, /AGENTS\.md/, 'a product without one is sent to none');
});

// protects: [2144-f64e19] a mutation check that erases pending fixes, and a reviewer rerun past the read gate's one retry
test('#2144 the brief and the exec prompt carry the mutation check; the brief the reviewer rerun, and still checks clean', () => {
  const brief = flat(briefText({ car: '2144', title: 'A title', branch: 'feat/2144-x', version: '0.8.4', body: BRIEF_BODY, primary: '/srv/work/product', appDir: 'app', manager: 'npm', ...LANE }));
  const exec = flat(fs.readFileSync(path.join(systemRoot(), 'prompts/lane/exec.txt'), 'utf8'));
  for (const [name, text] of [['brief', brief], ['exec', exec]]) {
    for (const words of ['The mutation check (#2144)', 'an isolated copy of the exact implementation and tests under verification', 'never git archive', 'link node_modules into', 'confirm the intended test is there', 'restored from a cp backup made successfully before the mutation', 'register the cleanup only after that backup succeeds', 'restore on success, on failure and on interruption', 'a negative proof needs the intended test to run and fail as expected', 'a restoration that fails always fails the check', 'Never git checkout -- or git restore a mutated file.']) {
      assert.ok(text.includes(words), `${name}: "${words}"`);
    }
  }
  assert.ok(brief.includes('never in the worktree you edit') && brief.includes("the weekly-report skill's scratch index"), 'the brief: the copy method');
  assert.ok(brief.includes(`A reviewer's rerun (#2144): ${systemPrefix()}cloud-reviewer/claude-pr.mjs already gives an eligible Sonnet run that read too little one more run, its --focus naming the changed or unread files. Keep that retry and its limit: coverage still incomplete after it, or partial coverage that already satisfies the read gate, never starts another run.`), 'the brief: the rerun rule');
  const d = dir();
  fs.writeFileSync(path.join(d, 'brief.md'), briefText({ car: '2144', title: 'A title', branch: 'feat/2144-x', version: '0.8.4', body: BRIEF_BODY, primary: '/srv/work/product', appDir: 'app', manager: 'npm', ...LANE }));
  assert.equal(spawnSync(process.execPath, [SCRIPT, path.join(d, 'brief.md')], { encoding: 'utf8' }).status, 0, 'brief-check passes the brief');
});

// protects: every lane of an npm product told to pnpm install, and left a pnpm-lock.yaml to delete (#94 item 3)
test('#395 an npm product\'s brief installs with npm ci, by the product\'s lockfile', () => {
  const primary = '/srv/work/example-product';
  const wt = `/srv/work/${worktreePrefix()}395`;
  const brief = briefText({ car: '395', title: 'T', branch: 'fix/395-x', version: '0.7.15', body: 'B', primary, appDir: '.', manager: 'npm', ...LANE });
  assert.ok(brief.includes(`- the install as npm --prefix ${wt} ci, with no redirect`), brief);
  assert.doesNotMatch(brief, /pnpm/);
  const own = briefText({ car: '395', title: 'T', branch: 'fix/395-x', version: '0.7.15', body: 'B', primary, appDir: '.', ...LANE });
  assert.ok(own.includes(fs.existsSync(path.join(root, 'package-lock.json')) ? `npm --prefix ${wt} ci` : `pnpm -C ${wt} install`), 'unnamed, the checkout\'s own lockfile decides');
});

test('#604 RT_INSTALL_COMMAND: none is no install, a command runs in the worktree, unset keeps the lockfile\'s line', () => {
  const wt = `/srv/work/${worktreePrefix()}604`;
  const brief = (o) => briefText({ car: '604', title: 'T', branch: 'fix/604-x', version: '0.7.18', body: 'B', primary: '/srv/work/example-product', appDir: '.', ...LANE, ...o });
  const none = brief({ installCommand: 'none' });
  assert.ok(none.includes('- the install as none (no install: the product installs nothing), with no redirect'), none);
  assert.doesNotMatch(none, /npm --prefix|pnpm -C/);
  assert.ok(brief({ installCommand: 'make deps' }).includes(`- the install as make deps (run in ${wt}), with no redirect`));
  assert.ok(brief({ installCommand: null, manager: 'npm' }).includes(`- the install as npm --prefix ${wt} ci, with no redirect`));
  assert.ok(brief({ installCommand: null, manager: 'pnpm' }).includes(`- the install as pnpm -C ${wt} install, with no redirect`));
});

// protects: a product with no dependencies, so no lockfile, refused its lane brief before any test (#382 step 6)
test('#604 --write in a product with no lockfile: exit 2 naming the key, exit 0 with RT_INSTALL_COMMAND=none', () => {
  const d = dir();
  copySystem(path.join(d, 'rational-trains'), { tests: false });
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'colleague', private: true, scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(d, 'body.md'), BRIEF_BODY);
  trainRepo(d, '0.7.18');
  const conf = path.join(d, 'rational-trains.product.conf');
  const args = ['rational-trains/train/brief-check.mjs', '--write', path.join(d, 'brief.md'), '--body', path.join(d, 'body.md'), '--car', '604', '--title', 'T', '--branch', 'fix/604-x', '--version', '0.7.18'];
  const write = () => spawnSync(process.execPath, args, { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: d, ...NAMES_ENV } });
  fs.writeFileSync(conf, 'RT_APP_DIR=.\n');
  const refused = write();
  assert.equal(refused.status, 2, refused.stdout);
  assert.match(refused.stderr, /Set RT_INSTALL_COMMAND/);
  fs.writeFileSync(conf, 'RT_APP_DIR=.\nRT_INSTALL_COMMAND=none\n');
  const made = write();
  assert.equal(made.status, 0, made.stderr);
  assert.ok(fs.readFileSync(path.join(d, 'brief.md'), 'utf8').includes('- the install as none (no install: the product installs nothing)'));
});

// protects: a Python product's lane told to pnpm install, or refused its brief for want of a lockfile (#456)
test('#456 RT_PREPARE_COMMAND: a Python product\'s brief says uv sync with no lockfile asked; pnpm and npm keep their lines', () => {
  const d = dir();
  copySystem(path.join(d, 'rational-trains'), { tests: false });
  fs.writeFileSync(path.join(d, 'pyproject.toml'), '[project]\nname = "colleague"\nversion = "0.1.0"\n');
  fs.writeFileSync(path.join(d, 'body.md'), BRIEF_BODY);
  trainRepo(d, '0.7.31');
  fs.writeFileSync(path.join(d, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_PREPARE_COMMAND=uv sync\nRT_PREPARE_OUTPUTS=.venv\n');
  const args = ['rational-trains/train/brief-check.mjs', '--write', path.join(d, 'brief.md'), '--body', path.join(d, 'body.md'), '--car', '456', '--title', 'T', '--branch', 'feat/456-x', '--version', '0.7.31'];
  const made = spawnSync(process.execPath, args, { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: d, ...NAMES_ENV } });
  assert.equal(made.status, 0, made.stderr);
  const text = fs.readFileSync(path.join(d, 'brief.md'), 'utf8');
  assert.ok(text.includes('- the install as none (no lockfile: the preparation below installs), with no redirect'), text);
  assert.match(text, /\n- the preparation after the install as uv sync \(run in \/\S+456\), which makes \.venv, before any test;\n/);
  assert.doesNotMatch(text, /npm --prefix|pnpm -C/);

  const brief = (o) => briefText({ car: '456', title: 'T', branch: 'feat/456-x', version: '0.7.31', body: 'B', primary: '/srv/work/example-product', appDir: '.', installCommand: null, prepareCommand: null, prepareOutputs: null, ...LANE, ...o });
  const lane = `/srv/work/${worktreePrefix()}456`;
  for (const [manager, line] of [['pnpm', `pnpm -C ${lane} install`], ['npm', `npm --prefix ${lane} ci`]]) {
    const plain = brief({ manager });
    assert.ok(plain.includes(`- the install as ${line}, with no redirect`), plain);
    assert.doesNotMatch(plain, /preparation|\n\n- the full suite/, 'no prepare command: no line, and no blank one');
    assert.ok(brief({ manager, prepareCommand: 'make codegen' }).includes(`- the install as ${line}, with no redirect`), 'a lockfile keeps its line beside the preparation');
  }
  assert.doesNotMatch(brief({ manager: 'npm', prepareCommand: 'none', prepareOutputs: '.venv' }), /preparation/, 'none prepares nothing');
});

test('#1734 --write makes the brief from the body, and a hit leaves both files scrubbed', () => {
  const { d, write } = product('0.5.36.2');
  const body = path.join(d, 'body.md');
  const brief = path.join(d, 'lanes', '1734', 'brief.md');
  const args = [brief, '--body', body, '--car', '1734', '--title', 'A title', '--branch', 'feat/1734-x', '--version', '0.5.36.2'];
  fs.writeFileSync(body, REAL);
  const clean = write(args);
  assert.equal(clean.status, 0, clean.stderr);
  assert.ok(fs.readFileSync(brief, 'utf8').endsWith(`\n\n${REAL}`));
  const { token, secret } = TOKENS[0];
  fs.writeFileSync(body, `${REAL}the token: ${token}\n`);
  const hit = write(args);
  assert.equal(hit.status, 1, hit.stderr);
  assert.ok(!leaks(hit.stdout + hit.stderr, secret));
  for (const f of [brief, body]) assert.ok(!fs.readFileSync(f, 'utf8').includes(token), `${f} keeps the token`);
  for (const bad of [['--car', 'x'], ['--branch', 'a b'], ['--version', '../../out']]) {
    const r = write([...args, ...bad]);
    assert.equal(r.status, 2, bad.join(' '));
    assert.match(r.stderr, /^usage: brief-check\.mjs/m);
  }
});

test('#1734 the start prompt, trains.md and train-lanes.md §5 carry the write-then-check step', () => {
  const r = { conductorModel: 'm', conductorEffort: 'medium', subagentModel: 's', developerEffort: 'high' };
  const started = conductorCommand({ checkout: '/x', claude: 'claude', roles: r }, 1742, '🟢').at(-1);
  assert.match(started, /The lane brief \(#1734\): before each lane Agent call, write what only this train and car have \(.*\) to lanes\/<car>\/body\.md in your scratchpad, then run node (?:rational-trains\/)?train\/brief-check\.mjs --write <scratchpad>\/lanes\/<car>\/brief\.md --body <scratchpad>\/lanes\/<car>\/body\.md --car <car> --title <its title> --branch <its branch> --version <version>, which writes the brief from its template \(the car, the sandbox rule and its routes, the comment rule\) and checks it for secrets; start the lane only on exit 0, its prompt the text of brief\.md unchanged; on exit 1 both files are left scrubbed: write the body again without the credential \(a lane gets the name of a credential or where it lives, never its value\) and run it again\./);
  assert.ok(started.indexOf('The sandbox rule (#1534)') < started.indexOf('The lane brief (#1734)'));
  assert.doesNotMatch(started, /'/, 'no apostrophe for the dry run to mangle');

  const trains = flat(read(`${systemPrefix()}instructions/trains.md`));
  for (const words of ['**The lane brief is a file, checked before the lane starts** (#1734)', '`lanes/<car>/body.md` in its scratchpad', '`rational-trains/train/brief-check.mjs --write <scratchpad>/lanes/<car>/brief.md', '**A lane starts only on a clean check** (exit 0)']) {
    assert.ok(trains.includes(words), `trains.md: "${words}"`);
  }
  const lanes = read('docs/designs/train-lanes.md');
  const at = lanes.indexOf('\n## 5. The lane brief');
  const five = flat(lanes.slice(at, lanes.indexOf('\n## 6.', at)));
  for (const words of ['**The brief is a file, generated and checked before the lane starts** (#1734)', '`lanes/<car>/body.md` in its own scratchpad', '`rational-trains/prompts/lane/brief.txt`', 'starts the lane **only on exit 0**', 'never its text, and leaves both files rewritten through `scrub()`', '**Exit 2** is a missing or empty file', '**the comment rule** (#1731)']) {
    assert.ok(five.includes(words), `§5: "${words}"`);
  }
});

// protects: [2340-6ad8f0] a lane that starts an unbounded load outside lane-run.mjs, or a conductor that does not know what a body carries and where a lost one is (unit)
test('[2340-6ad8f0] the brief carries the load rule; the start prompt, the two headings and where a clean brief is kept', () => {
  const brief = briefText({ car: '2340', title: 'T', branch: 'fix/2340-x', version: '0.8.10', body: BRIEF_BODY, primary: '/srv/work/product', appDir: '.', manager: 'npm', ...LANE });
  const wt = `/srv/work/${worktreePrefix()}2340`;
  const rules = brief.slice(brief.indexOf('How to run commands there'), brief.indexOf('The comment rule'));
  assert.ok(rules.includes(`- a load, a loop or any command that uses more than one core or runs longer than a minute runs through node ${wt}/${systemPrefix()}train/lane-run.mjs --car 2340 --in ${wt} -- <command>, within the lane's test budget`), rules);
  assert.match(rules, /never asks for a load without a bound/);
  const r = { conductorModel: 'm', conductorEffort: 'medium', subagentModel: 's', developerEffort: 'high' };
  const started = conductorCommand({ checkout: '/x', claude: 'claude', roles: r }, 1742, '🟢').at(-1);
  assert.match(started, /The body carries the headings ## Authority and ## Rules, .*: exit 4 names the one that is missing or empty\. A clean brief is kept with its body in lane-briefs\/<version>\/<car>\/ under the state folder/);
});

// protects: [2340-fe9051] a lane given a folder and not told that the rest of the scratchpad is other lanes' (unit)
test('[2340-fe9051] the brief says that nothing of the lane goes elsewhere in the scratchpad', () => {
  const brief = briefText({ car: '2340', title: 'T', branch: 'fix/2340-x', version: '0.8.10', body: BRIEF_BODY, primary: '/srv/work/product', appDir: '.', manager: 'npm', ...LANE, work: '/srv/pad/lanes/2340/work' });
  assert.ok(brief.includes("- your scratch folder is /srv/pad/lanes/2340/work, there already and kept when the lane starts again: every script, mutation copy, scratch index and note of yours goes there, and nothing of the lane goes elsewhere in the scratchpad, neither its root nor another car's folder"));
});

// protects: [2340-51d770] a state folder that cannot be written stopping every lane, or its brief called kept (integration)
test('[2340-51d770] a clean brief whose copy cannot be kept still starts its lane, and says so', () => {
  const { d, write } = product('0.8.10');
  const body = path.join(d, 'body.md');
  fs.writeFileSync(body, BRIEF_BODY);
  const args = [path.join(d, 'brief.md'), '--body', body, '--car', '2340', '--title', 'T', '--branch', 'fix/2340-x', '--version', '0.8.10'];
  assert.match(write(args).stdout, /^brief: kept with its body in \S+\/lane-briefs\/0\.8\.10\/2340$/m);
  const kept = fs.readdirSync(d, { recursive: true }).map(String).find((f) => path.basename(f) === 'lane-briefs');
  fs.rmSync(path.join(d, kept), { recursive: true });
  fs.writeFileSync(path.join(d, kept), 'a file in its place');
  const r = write(args);
  assert.deepEqual([r.status, /^brief: no copy is kept, so a reboot would lose it \(/m.test(r.stdout)], [0, true], r.stdout + r.stderr);
});

// protects: [2340-ab4f10] a section of subheadings with text called empty, or one of headings alone called full (unit)
test('[2340-ab4f10] text under a subheading is the section\'s; subheadings alone are none', () => {
  const file = path.join(dir(), 'body.md');
  const code = (text) => (fs.writeFileSync(file, text), checkBrief(file).code);
  assert.equal(code('## Authority (the owner, 2026-12-24)\n### Merges\nyes\n## Rules\nr\n'), 0);
  assert.equal(code('## Authority\n### Merges\n## Rules\nr\n'), 4);
  assert.equal(code('## Authority of none\ny\n### Rules\nr\n'), 4);
});
