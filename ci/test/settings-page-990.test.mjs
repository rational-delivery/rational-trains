import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { envReads, FORGE_RUNNER, main, outsideHomes, PAGE, readProblems, renderPage } from '../../lib/settings-page.mjs';
import { LOCAL_FILES, NOT_SETTINGS, REGISTRY } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';

const root = productRoot();
const hasWorkflows = fs.existsSync(path.join(systemRoot(), '.github/workflows'));
const noWorkflows = !hasWorkflows && 'skip: no .github/workflows, which the published tree leaves out (#2200)';
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const checkoutFile = (rel) => (rel.startsWith(`${SYSTEM_FOLDER}/`) ? path.join(systemRoot(), rel.slice(SYSTEM_FOLDER.length + 1)) : path.join(root, rel));
function cli(argv, io = {}) {
  const out = [];
  const err = [];
  const code = main(argv, { log: (s) => out.push(s), err: (s) => err.push(s), ...io });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-settings-page-'));
  const files = [
    `${systemPrefix()}settings.defaults.conf`,
    `${systemPrefix()}train/systemd/rt-train-watchdog.service`,
    `${systemPrefix()}train/systemd/rt-train-watchdog.timer`,
    `${systemPrefix()}cloud-reviewer/deploy.sh`,
    `${systemPrefix()}ci/coverage-daily.sh`,
    ...(hasWorkflows ? [`${systemPrefix()}${FORGE_RUNNER.workflow}`] : []),
    ...fs.readdirSync(path.join(systemRoot(), 'ci')).filter((f) => /\.(?:ya?ml|json)$/.test(f)).map((f) => `${systemPrefix()}ci/${f}`),
  ];
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(checkoutFile(f), path.join(dir, f));
  }
  fs.mkdirSync(path.join(dir, 'docs/designs'), { recursive: true });
  return dir;
}

test('#990 the settings page is current', () => {
  assert.equal(read(PAGE), renderPage(), `${PAGE} is stale: node rational-trains/lib/settings-page.mjs --write`);
  const r = cli(['--check']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /is current, and every name the code reads from the environment is accounted for/);
});

// protects: [2476-10bbca] a page that changes, or throws, with the workflow changed, malformed or absent, as in the published tree
test('#990 a stale page fails --check, and the page follows the registry and the committed files', () => {
  const dir = sandbox();
  try {
    assert.equal(renderPage({ root: dir }), renderPage(), 'the sandbox holds every file the page is made from');
    const page = path.join(dir, PAGE);
    assert.equal(cli(['--write'], { root: dir, page }).code, 0);
    assert.equal(fs.readFileSync(page, 'utf8'), renderPage());
    fs.appendFileSync(page, '\n| `MY_KNOB` | env | `1` | edited by hand | nothing |\n');
    const stale = cli(['--check'], { root: dir, page });
    assert.equal(stale.code, 1);
    assert.match(stale.err, /rational-trains-settings\.md is stale: .*--write and commit it/);
    fs.rmSync(page);
    assert.equal(cli(['--check'], { root: dir, page }).code, 1);
    const edit = (file, from, to) => {
      const p = path.join(dir, file);
      const text = fs.readFileSync(p, 'utf8');
      assert.ok(text.includes(from), `${file} says ${from}`);
      fs.writeFileSync(p, text.replace(from, to));
    };
    edit(`${systemPrefix()}settings.defaults.conf`, 'GATE_RESERVE_PCT=10', 'GATE_RESERVE_PCT=17');
    edit(`${systemPrefix()}settings.defaults.conf`, "RT_NIGHTLY_CRON='0 3 * * *'", "RT_NIGHTLY_CRON='30 4 * * *'");
    edit(`${systemPrefix()}settings.defaults.conf`, 'RT_GCP_REGION=europe-central2', 'RT_GCP_REGION=europe-west9');
    const changed = renderPage({ root: dir });
    assert.match(changed, /\| `GATE_RESERVE_PCT` \| env, local, project, system \| `17` \(system\) \|/);
    assert.match(changed, /\| `RT_NIGHTLY_CRON` \| env, local, project, system \| `30 4 \* \* \*` \(system\) \|/);
    assert.match(changed, /\| `RT_GCP_REGION` \| env, local, project, system \| `europe-west9` \(system\) \|/);
    assert.match(changed, /Cloud Run job `gemini-reviewer` \(`<RT_GCP_REGION>`\)/);
    const flow = path.join(dir, systemPrefix(), FORGE_RUNNER.workflow);
    fs.mkdirSync(path.dirname(flow), { recursive: true });
    for (const text of ["runs-on: ${{ vars.RT_RUNNER_MACOS_X64 && fromJSON(vars.RT_RUNNER_MACOS_X64) || 'macos-13' }}\n", 'jobs: [malformed\n', null]) {
      if (text === null) fs.rmSync(path.dirname(flow), { recursive: true });
      else fs.writeFileSync(flow, text);
      assert.equal(renderPage({ root: dir }), changed, `the workflow ${text === null ? 'absent' : `as ${JSON.stringify(text)}`} leaves the page as it was`);
    }
    edit(`${systemPrefix()}cloud-reviewer/deploy.sh`, 'gcloud run jobs deploy gemini-reviewer', 'gcloud run jobs replace gemini-reviewer');
    assert.throws(() => renderPage({ root: dir }), /deploy\.sh's job name is no longer where the page reads it/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const registry = REGISTRY.map((e) => (e.variable === 'RT_SONNET_TIMEOUT_SECONDS' ? { ...e, what: 'a changed description' } : e));
  const other = renderPage({ registry });
  assert.notEqual(other, read(PAGE));
  assert.match(other, /\| `RT_SONNET_TIMEOUT_SECONDS` \| env, local, project, system \| `1800` \(system\) \| a changed description \|/);
});

test('#990 every key is on the page with its levels, value and readers, and each reader exists', () => {
  const page = read(PAGE);
  for (const e of REGISTRY) {
    const row = page.split('\n').find((l) => l.startsWith(`| \`${e.variable}\``));
    assert.ok(row, `${e.variable} is not on the page`);
    assert.ok(row.includes(` ${[...(e.noOverride ? [] : ['env']), ...e.levels].join(', ')} `), `${e.variable}: its levels`);
    if (e.secret) assert.match(row, /none: a secret is never committed/, `${e.variable}: a secret shows no value`);
    for (const r of e.readers.filter((x) => /^rational-trains\/\S+$/.test(x))) {
      const shown = `${systemPrefix().slice(0, -1) || '.'}/${r.slice(SYSTEM_FOLDER.length + 1)}`;
      assert.ok(row.includes(shown), `${e.variable}: reader ${shown}`);
      assert.ok(fs.existsSync(checkoutFile(r)), `${e.variable} is read by ${r}, which does not exist`);
    }
  }
  assert.match(page, new RegExp(`## Every key \\(${REGISTRY.length}\\)`));
  assert.match(page, /settings\.mjs --show/, 'the page says where the current values are');
});

test('#990 every name the code reads from the environment is a key or written down as not a setting', () => {
  const reads = envReads();
  assert.ok(reads.size > 100, `the scan found the reads: ${reads.size}`);
  for (const name of ['WATCHDOG_NOTIFY_CMD', 'GATE_LEFT_PCT', 'RUN_COMMIT', 'HOME', 'REVIEW_MODEL']) assert.ok(reads.has(name), `the scan finds ${name}`);
  assert.deepEqual(readProblems(reads), []);
  for (const g of NOT_SETTINGS) {
    assert.match(g.kind, /^(platform|step|stand-in)$/);
    assert.ok(g.why.length > 30, `${g.names[0]}: says why`);
  }
  const all = NOT_SETTINGS.flatMap((g) => g.names);
  assert.equal(new Set(all).size, all.length, 'a name written down twice');
});

test('#990 the read check is red for an unaccounted read, a double entry and a stale one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-env-reads-'));
  try {
    const write = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    };
    write('rational-trains/train/knob.mjs', "const a = process.env.NEW_KNOB;\nconst b = env['QUOTED_KNOB'];\nconst c = process.env.HOME;\nexport const KNOB_NAME = 'CONST_KNOB';\nconst d = env[KNOB_NAME];\nconst e = env[UNKNOWN_CONSTANT];\n");
    write('rational-trains/ci/knob.sh', 'x="${SHELL_KNOB:-1}"\ny="${lower_local:-2}"\necho "$BARE_KNOB ${BRACED_KNOB} ${ARRAY_KNOB[0]}"\nLOCAL_X=1; echo "$LOCAL_X"\nfor ITEM in a b; do echo "$ITEM"; done\ngit clone "https://example.invalid/${REPO}.git"\n');
    write('rational-trains/ci/lib.sh', 'run() { echo "$PROJECT"; }\n');
    write('rational-trains/ci/main.sh', 'PROJECT=p\n. rational-trains/ci/lib.sh\nREPO=r\n');
    write('rational-trains/ci/test/knob.test.mjs', 'process.env.TEST_ONLY_KNOB = "1";\n');
    write('rational-trains/ci/fixtures/f.sh', 'echo "${FIXTURE_KNOB:-}"\n');
    const reads = envReads(dir);
    assert.deepEqual([...reads.keys()].sort(), ['BARE_KNOB', 'BRACED_KNOB', 'CONST_KNOB', 'HOME', 'NEW_KNOB', 'QUOTED_KNOB', 'REPO', 'SHELL_KNOB', 'env[UNKNOWN_CONSTANT]']);
    assert.equal(reads.get('SHELL_KNOB'), 'rational-trains/ci/knob.sh:1');
    assert.equal(reads.get('CONST_KNOB'), 'rational-trains/train/knob.mjs:5');
    const problems = readProblems(reads, { notSettings: [{ kind: 'platform', why: 'w', names: ['HOME', 'GONE_KNOB'] }] });
    assert.equal(problems.length, 9, problems.join('\n'));
    for (const name of ['NEW_KNOB', 'QUOTED_KNOB', 'SHELL_KNOB', 'BARE_KNOB', 'BRACED_KNOB', 'CONST_KNOB', 'REPO', 'env[UNKNOWN_CONSTANT]']) assert.ok(problems.some((p) => p.includes(`reads ${name} from the environment`)), name);
    assert.ok(problems.some((p) => /GONE_KNOB is written down as not a setting, and no code reads it any more/.test(p)));
    assert.match(readProblems(new Map([['RT_DATASET', 'x:1']]), { notSettings: [{ kind: 'step', why: 'w', names: ['RT_DATASET'] }] })[0], /RT_DATASET is both a registered key and written down as not a setting/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#990 the homes outside the repository are named, each with a read and a set', () => {
  const homes = outsideHomes();
  const page = read(PAGE);
  for (const h of homes) {
    for (const part of ['home', 'holds', 'read', 'set', 'source']) assert.ok(h[part]?.length > 3, `${h.home}: ${part}`);
    assert.ok(page.includes(`### ${h.home}`), h.home);
    assert.doesNotMatch(h.read, /\bcat [^`]*(?:\.env|auth\.json|token)/, `${h.home}: a read that prints a secret`);
  }
  const text = homes.map((h) => `${h.home} ${h.holds} ${h.read} ${h.set}`).join('\n');
  for (const f of LOCAL_FILES) assert.ok(text.includes(`~/.config/rt-train/${f}`), f);
  for (const s of ['RT_RUNNER_MACOS_ARM64', 'a JSON label list', 'hosted `macos-latest`', 'gh variable get RT_RUNNER_MACOS_ARM64', 'gh variable set RT_RUNNER_MACOS_ARM64 --body', 'gh variable delete RT_RUNNER_MACOS_ARM64', "the forge's repository variables"]) assert.ok(text.includes(s), `#2169: ${s}`);
  for (const s of ['rt-train-watchdog.service', 'crontab -l', 'gcloud run jobs describe gemini-reviewer', 'gcloud scheduler jobs describe', 'github-reviewer-token', 'ci-app-env', 'gh project field-list', '`Status`', '`Ready for Deployment`', 'dispatch.sh --install', 'deploy.sh gemini']) assert.ok(text.includes(s), s);
  const known = new Set([...REGISTRY.map((e) => e.variable), ...NOT_SETTINGS.flatMap((g) => g.names)]);
  for (const m of read(`${systemPrefix()}train/systemd/rt-train-watchdog.service`).matchAll(/^Environment=([A-Z_][A-Z0-9_]*)=/gm)) assert.ok(known.has(m[1]), `the watchdog unit sets ${m[1]}, which neither list names`);
  for (const e of REGISTRY.filter((x) => /_FILE$/.test(x.variable) && x.levels.includes('system'))) assert.ok(homes.some((h) => h.source === `\`${e.variable}\``), e.variable);
});

// protects: [2476-c546e1] the page's fixed runner variable or hosted default drifting from the workflow's
test("[2476-c546e1] the page's forge runner variable and hosted default are the ones macos-smoke runs on", { skip: noWorkflows }, () => {
  const flow = fs.readFileSync(path.join(systemRoot(), FORGE_RUNNER.workflow), 'utf8');
  const runsOn = /^ {4}runs-on: \$\{\{ vars\.(\w+) && fromJSON\(vars\.(\w+)\) \|\| '([^']+)' \}\}$/m.exec(flow);
  assert.ok(runsOn, "macos-smoke's runs-on names a variable and a hosted default");
  assert.deepEqual(runsOn.slice(1), [FORGE_RUNNER.variable, FORGE_RUNNER.variable, FORGE_RUNNER.hosted]);
});

test('#990 the page is linked, and the rule is in the always-loaded file', { skip: notHeld('docs/README.md', 'AGENTS.md') }, () => {
  assert.match(read('docs/README.md'), /\(designs\/rational-trains-settings\.md\)/);
  assert.match(read('docs/designs/rational-trains-boundary.md'), /\(rational-trains-settings\.md\)/);
  assert.match(read('AGENTS.md'), /\*\*Decisions live in issues\. Configuration lives in files\.\*\*/);
  assert.match(read('AGENTS.md'), /docs\/designs\/rational-trains-settings\.md/);
});
