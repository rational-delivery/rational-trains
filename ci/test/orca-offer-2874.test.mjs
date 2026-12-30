import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REGISTRY } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { orcaOffer } from '../../train/orca-offer.mjs';
import { proofStep } from '../../train/setup/steps/95-proof.mjs';
import { main } from '../../train/setup/wizard.mjs';

const ROOT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-offer-2874-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
  return file;
};
const manifest = (system, version) => write(path.join(system, 'orca/orca-plugin.json'), JSON.stringify({ id: 'rational-trains', version }));

/** The answer of Orca 1.4.323, another's plugin first. */
const list = (...versions) => JSON.stringify({ ok: true, result: { plugins: [{ pluginKey: 'acme.trains', version: '99.0.0' }, ...versions.map((version) => ({ pluginKey: 'local.rational-trains', version, status: 'running', isDev: false }))] } }, null, 2);
const says = (text, code = 0) => `printf '%s\\n' '${text}'\nexit ${code}`;
const BROKEN = { fails: says(list(), 1), 'prints no JSON': says('No plugins.'), 'prints another JSON': says('{"ok":true}'), hangs: 'exec /bin/sleep 600' };

/** A folder for PATH with a stand-in of Orca that notes each call; `calls` reads them. */
function orcaOf(body, { name = 'orca', head = '#!/bin/sh' } = {}) {
  const bin = scratch('bin');
  const log = path.join(bin, 'calls');
  write(log, '');
  if (body !== null) write(path.join(bin, name), `${head}\necho "$*" >>'${log}'\n${body}\n`, 0o755);
  return { bin, calls: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

const HERE = JSON.parse(fs.readFileSync(path.join(ROOT, 'orca/orca-plugin.json'), 'utf8')).version;
const VALUES = { repoOwner: 'example-owner', repoName: 'example-repo', project: 'none', boardNumber: 'none' };
/** The setup's last step on a green check, the proof car declined. */
async function setup(orca) {
  const root = scratch('product');
  const said = [];
  const io = {
    root, home: root, env: { PATH: orca.bin }, dryRun: false, tty: false,
    run: () => ({ status: 1, stdout: '', stderr: '' }),
    gh: () => { throw new Error('no GitHub in this test'); },
    say: (line) => said.push(line),
    ask: async () => false,
    settings: () => ({ get: (k) => VALUES[k] ?? null, entry: (k) => REGISTRY.find((e) => e.key === k), atLevel: () => null }),
  };
  const code = await main(['--only', 'proof'], { io, answers: { 'proof.car': 'no' }, steps: [proofStep({ read: () => [], check: async () => [] })] });
  return { code, out: said.join('\n').replaceAll(root, '<root>'), plugin: path.join(ROOT, 'orca'), version: HERE };
}

/** The machine's PATH with no Orca of its own: a folder that holds one gives way to links to the rest of it. */
const PATH = process.env.PATH.split(path.delimiter).filter((at) => fs.existsSync(at)).map((at) => {
  const names = fs.readdirSync(at);
  const rest = names.filter((name) => name !== 'orca' && name !== 'orca-ide');
  if (rest.length === names.length) return at;
  const links = scratch('path');
  for (const name of rest) fs.symlinkSync(path.join(at, name), path.join(links, name));
  return links;
}).join(path.delimiter);

const N = '9.0.0';
/** `rt upgrade` of a machine whose one deployment is on the target already. */
async function upgrade(orca) {
  const home = scratch('home');
  const root = path.join(home, 'product');
  const system = path.join(home, '.local/share/rational-trains/versions', N, 'rational-trains');
  manifest(system, N);
  write(path.join(root, 'rational-trains/VERSION'), `${N}\n`);
  write(path.join(root, 'rational-trains/train/dispatch.sh'), '');
  write(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\nRT_GCP_PROJECT=none\n');
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  const crontab = write(path.join(scratch('cron'), 'crontab'), `#!/bin/sh\necho '4-59/20 * * * * ${root}/rational-trains/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment shop'\n`, 0o755);
  const env = { ...process.env, HOME: home, DISPATCH_CRONTAB: crontab, PATH: [orca.bin, path.dirname(crontab), PATH].join(path.delimiter), RT_VERSION: N };
  const r = spawnSync(process.execPath, [path.join(ROOT, 'train/upgrade.mjs'), '--to', `v${N}`, '--all'], { env, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.replaceAll(home, '<root>'), plugin: path.join(system, 'orca').replaceAll(home, '<root>'), version: N };
}

for (const [name, run] of Object.entries({ 'the setup': setup, 'the upgrade': upgrade })) {
  // protects: [2874-602eff] [2874-d9cfa7] a plugin nobody is told of, or one offered for ever to who has it (process)
  test(`${name} prints the install where Orca lacks the plugin or has an older one, and runs nothing but the list`, async () => {
    const none = await run(orcaOf(null));
    assert.equal(none.code, 0, none.out);
    assert.doesNotMatch(none.out, /orca plugin/i);
    for (const had of [[], ['0.8.12'], ['0.8.12+3']]) {
      const orca = orcaOf(says(list(...had)));
      const r = await run(orca);
      assert.equal(r.code, 0);
      assert.ok(r.out.includes(`orca plugin install ${r.plugin}\n`), r.out);
      assert.match(r.out, /its own settings and its own secrets.*you approve it there/);
      assert.deepEqual(orca.calls(), ['plugin list --json']);
    }
    for (const had of [[none.version], ['0.8.12', `${none.version}+1`]]) {
      const orca = orcaOf(says(list(...had)));
      assert.deepEqual(await run(orca), none);
      assert.deepEqual(orca.calls(), ['plugin list --json']);
    }
  });

  // protects: [2874-68e088] an optional plugin that reddens or holds up the command it is offered by (process)
  test(`an Orca that hangs, fails or prints no JSON changes neither the output of ${name} nor its exit`, async () => {
    const none = await run(orcaOf(null));
    for (const [how, body] of Object.entries(BROKEN)) {
      const orca = orcaOf(body);
      assert.deepEqual(await run(orca), none, how);
      assert.deepEqual(orca.calls(), ['plugin list --json'], how);
    }
  });
}

const offer = (orca, version, rest = {}) => {
  const system = scratch('a release');
  if (version) manifest(system, version);
  return { system, lines: orcaOffer({ system, env: { PATH: orca.bin }, ...rest }) };
};

// protects: a hotfix, 0.8.14+1 in Orca, read as older or newer than it is (integration)
test('a hotfix orders by its fourth part, and a version that is no release is offered nothing', () => {
  const offered = (had, here) => offer(orcaOf(says(list(had))), here).lines.length > 0;
  assert.deepEqual([['0.8.14', '0.8.14+1'], ['0.8.14+1', '0.8.14+2'], ['0.8.14+2', '0.8.15']].map(([a, b]) => [offered(a, b), offered(b, a), offered(b, b)]), Array(3).fill([true, false, false]));
  assert.equal(offered('0.8.0-dev', '0.8.14'), false);
  assert.deepEqual(offer(orcaOf(says(list())), null).lines, [], 'a release from before the plugin');
});

// protects: a command WSL's launcher refuses, or GNOME's screen reader started in place of Orca (integration)
test('Orca on Windows is offered the folder as Windows names it, Linux its own command, and the screen reader is left alone', () => {
  const bridge = orcaOf(`ORCA_BRIDGE_PS1=orca-wsl-bridge.ps1\n${says(list())}`);
  assert.deepEqual(offer(bridge, '0.8.14').lines, [], 'with no wslpath, silence');
  write(path.join(bridge.bin, 'wslpath'), `#!/bin/sh\n[ "$1" = -w ] && printf '%s\\n' '\\\\wsl.localhost\\Ubuntu\\x\\orca'\n`, 0o755);
  assert.match(offer(bridge, '0.8.14').lines[0], /in a Windows terminal: orca plugin install "\\\\wsl\.localhost\\Ubuntu\\x\\orca"$/);

  const reader = orcaOf(says(list()), { head: '#!/usr/bin/python3' });
  assert.deepEqual([offer(reader, '0.8.14').lines, reader.calls()], [[], []]);
  write(path.join(reader.bin, 'orca-ide'), `#!/bin/sh\n${says(list())}\n`, 0o755);
  const linux = offer(reader, '0.8.14');
  assert.ok(linux.lines[0].endsWith(`orca-ide plugin install '${linux.system}/orca'`), linux.lines[0]);
});
