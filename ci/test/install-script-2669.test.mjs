import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { PUBLIC_SOURCE, systemRoot } from '../../lib/system-root.mjs';
import { PLATFORMS } from '../../train/node-release.mjs';
import { assetNames, buildArtifact, INSTALLER, MANIFEST, NODE_RECORD, SUMS } from '../../train/release-artifact.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-script-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const own = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const RELEASES = `https://github.com/${PUBLIC_SOURCE}/releases`;
const LAUNCHER = "#!/bin/sh\n# @rt-launcher@\necho 'the launcher'\n";
const NODE = '24.1.2';
const SHELLS = [['dash'], ['bash', '--posix']];
const UNIX = ['sh', 'cat', 'chmod', 'cp', 'dirname', 'grep', 'gzip', 'ln', 'mkdir', 'mv', 'readlink', 'rm', 'rmdir', 'sed', 'sleep', 'sort', 'tail', 'tar'];
const which = (tool) => execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
const hasher = () => (spawnSync('sh', ['-c', 'command -v sha256sum']).status === 0 ? which('sha256sum') : null);

/** curl as the installer calls it: an address is a file under $SOURCE, and the newest release a redirect. */
const CURL = `#!/bin/sh
out='' format=''
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift 2 ;;
    -w) format=$2; shift 2 ;;
    --proto | --connect-timeout | --retry) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
printf '%s\\n' "$url" >>"$SOURCE/log"
if [ -f "$SOURCE/hook" ]; then . "$SOURCE/hook"; fi
if [ -n "$format" ]; then exec cat "$SOURCE/newest"; fi
from=$SOURCE/\${url#*://}
[ -f "$from" ] || { echo "curl: (22) 404: $url" >&2; exit 22; }
if [ -n "$out" ]; then exec cp "$from" "$out"; fi
exec cat "$from"
`;

/** A tarball of `entries`, name to text, each name as it is given; a text of null is a link. */
function tarball(entries) {
  const root = scratch('tar');
  const blocks = Object.entries(entries).flatMap(([name, text]) => {
    const body = Buffer.from(text ?? '');
    const head = Buffer.alloc(512);
    head.write(name, 0);
    head.write('0000755\0' + '0000000\0' + '0000000\0' + body.length.toString(8).padStart(11, '0') + '\0' + '00000000000\0' + '        ' + (text === null ? '2' : '0') + (text === null ? '/etc/passwd' : ''), 100);
    head.write('ustar\0' + '00', 257);
    head.write([...head].reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    return [head, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  const file = path.join(root, 'made.tar');
  fs.writeFileSync(file, Buffer.concat([...blocks, Buffer.alloc(1024)]));
  return execFileSync('gzip', ['-nc', file]);
}

/** Where the test's releases are served from: a stand-in of github.com and nodejs.org as folders. */
function source() {
  const at = scratch('source');
  const asset = (version, name) => path.join(at, `${RELEASES}/download/v${version}/${name}`.slice('https://'.length));
  const nodeAt = (name, of = NODE) => path.join(at, `nodejs.org/dist/v${of}`, name);
  /** A Node of version `of` that says it, and runs a script on the real one. */
  const nodesOf = (of) => {
    const nodes = Object.fromEntries(PLATFORMS.map((p) => [`node-v${of}-${p}.tar.gz`, tarball({ [`node-v${of}-${p}/bin/node`]: `#!/bin/sh\ncase \${1:-} in -e) exec '${process.execPath}' "$@" ;; esac\necho v${of}\n`, [`node-v${of}-${p}/bin/npm`]: null })]));
    for (const [name, bytes] of Object.entries(nodes)) write(nodeAt(name, of), bytes);
    return nodes;
  };
  const release = (version, { launcher = LAUNCHER, node = NODE } = {}) => {
    const root = scratch('system');
    const files = {
      VERSION: `${version}\n`,
      'package.json': '{ "engines": { "node": ">=24" } }\n',
      '.claude-plugin/marketplace.json': JSON.stringify({ name: 'example', plugins: [{ name: 'rational-trains', source: './' }] }),
      'bin/install.sh': own('bin/install.sh'),
      'lib/code-host/github/release-source.sh': own('lib/code-host/github/release-source.sh'),
      ...(launcher ? { 'bin/rt': launcher } : {}),
      ...(node ? { [NODE_RECORD]: JSON.stringify({ version: node, archives: Object.fromEntries(Object.entries(nodesOf(node)).map(([name, bytes]) => [name, sha256(bytes)])) }) } : {}),
    };
    for (const [rel, text] of Object.entries(files)) write(path.join(root, rel), text);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', version);
    git('tag', '-a', `v${version}`, '-m', version);
    buildArtifact({ tag: `v${version}`, out: path.dirname(asset(version, MANIFEST)), from: root });
    fs.writeFileSync(path.join(at, 'newest'), `${RELEASES}/tag/v${version}`);
    return fs.readFileSync(asset(version, INSTALLER), 'utf8');
  };
  /** The release's file changed, and the sums made to agree with it. */
  const forge = (version, name, bytes) => {
    const was = sha256(fs.readFileSync(asset(version, name)));
    fs.writeFileSync(asset(version, name), bytes);
    fs.writeFileSync(asset(version, SUMS), fs.readFileSync(asset(version, SUMS), 'utf8').replace(was, sha256(bytes)));
  };
  const log = () => (fs.existsSync(path.join(at, 'log')) ? fs.readFileSync(path.join(at, 'log'), 'utf8').trim().split('\n') : []);
  return { at, asset, nodeAt, release, forge, log };
}

/** A machine with the installer's own tools and no Node: its home, and one run of a script there. */
function machine(src, { system = 'Linux', arch = 'x86_64', libc = 'glibc', sum = 'sha256sum' } = {}) {
  const [home, tools] = [scratch('home'), scratch('tools')];
  for (const tool of UNIX) fs.symlinkSync(which(tool), path.join(tools, tool));
  const say = (text) => `#!/bin/sh\n${text}\n`;
  write(path.join(tools, 'curl'), CURL, 0o755);
  write(path.join(tools, 'uname'), say(`case $1 in -s) echo ${system} ;; -m) echo ${arch} ;; esac`), 0o755);
  write(path.join(tools, 'ldd'), say(`echo '${libc}' >&2; exit 1`), 0o755);
  const real = hasher() ? `exec ${hasher()}` : `exec ${which('shasum')} -a 256`;
  write(path.join(tools, sum), say(sum === 'shasum' ? `[ "$*" = '-a 256' ] || exit 9\n${real}` : real), 0o755);
  const run = (script, args = [], { env = {}, shell = ['sh'], file } = {}) => {
    const at = file ?? path.join(scratch('script'), INSTALLER);
    if (!file) fs.writeFileSync(at, script);
    const r = spawnSync(which(shell[0]), [...shell.slice(1), at, ...args], { env: { HOME: home, PATH: tools, SOURCE: src.at, ...env }, encoding: 'utf8', timeout: 60_000 });
    return { status: r.status, out: r.stdout.replaceAll(home, '~'), err: r.stderr.replaceAll(home, '~') };
  };
  return { home, tools, run, data: path.join(home, '.local/share/rational-trains'), bin: path.join(home, '.local/bin') };
}

/** Each entry under `root` with its kind, content and mode; its time too where asked. */
const tree = (root, times = false) =>
  Object.fromEntries(
    fs.readdirSync(root, { recursive: true }).sort().map((rel) => {
      const file = path.join(root, rel);
      const s = fs.lstatSync(file);
      const what = s.isFile() ? sha256(fs.readFileSync(file)) : s.isSymbolicLink() ? fs.readlinkSync(file) : 'folder';
      return [rel, [what, (s.mode & 0o777).toString(8), ...(times ? [s.mtimeMs] : [])].join(' ')];
    }),
  );
const V = '0.9.1';
const [COPY] = assetNames(V);
const LINUX = `node-v${NODE}-linux-x64.tar.gz`;

// protects: the one line of the install, on a machine with nothing of ours and no Node (process)
test('[2669-de6448] a clean home gets the release, its Node and the launcher, and nothing outside ~/.local', () => {
  const src = source();
  const script = src.release(V);
  const m = machine(src);
  const r = m.run(script);
  assert.deepEqual([r.status, r.err], [0, '']);
  assert.deepEqual(fs.readdirSync(m.home), ['.local']);
  assert.deepEqual(fs.readdirSync(path.join(m.home, '.local')).sort(), ['bin', 'share']);
  assert.deepEqual(fs.readdirSync(m.data).sort(), ['node', 'runtimes', 'versions']);
  assert.equal(fs.readlinkSync(path.join(m.data, 'node')), `runtimes/node-${NODE}`);
  assert.deepEqual(fs.readdirSync(path.join(m.data, 'versions')), [V]);
  assert.deepEqual(fs.readdirSync(path.join(m.data, 'runtimes')), [`node-${NODE}`]);
  assert.equal(fs.readFileSync(path.join(m.data, `versions/${V}/rational-trains/VERSION`), 'utf8'), `${V}\n`);
  assert.deepEqual(fs.readFileSync(path.join(m.data, `versions/${V}/${MANIFEST}`)), fs.readFileSync(src.asset(V, MANIFEST)));
  assert.equal(execFileSync(path.join(m.data, `runtimes/node-${NODE}/bin/node`), { encoding: 'utf8' }), `v${NODE}\n`);
  assert.deepEqual(fs.readdirSync(m.bin).sort(), ['rational-trains', 'rt']);
  for (const name of ['rt', 'rational-trains']) assert.equal(execFileSync(path.join(m.bin, name), { encoding: 'utf8' }), 'the launcher\n');
  const line = '  export PATH="$HOME/.local/bin:$PATH:$HOME/.local/share/rational-trains/node/bin"\n';
  const [ours, node] = ['~/.local/bin', '~/.local/share/rational-trains/node/bin'];
  for (const [has, missing] of [[[], `${ours} and ${node}`], [[m.bin], node], [[path.join(m.data, 'node/bin')], ours]]) {
    const said = m.run(script, [], { env: { PATH: [m.tools, ...has].join(':') } }).out;
    assert.ok(said.includes(`Not on your PATH: ${missing}. `) && said.endsWith(line), said);
  }
  assert.doesNotMatch(m.run(script, [], { env: { PATH: `${m.tools}:${m.bin}:${path.join(m.data, 'node/bin')}` } }).out, /PATH/);
});

// protects: the stable name of the Node left on an older one, moved inside the folder it leads to, or laid over a person's folder (process)
test("the link follows the newest installed release's Node, whichever release is installed last, and a folder of that name stops the install", () => {
  const src = source();
  const script = src.release(V);
  const m = machine(src);
  const link = path.join(m.data, 'node');
  assert.equal(m.run(script).status, 0);
  const next = src.release('0.9.2', { node: '24.3.0' });
  assert.match(m.run(next, ['--dry-run']).out, /link ~\/\.local\/share\/rational-trains\/node to runtimes\/node-24\.3\.0\n/);
  assert.equal(m.run(next).status, 0);
  assert.equal(fs.readlinkSync(link), 'runtimes/node-24.3.0');
  assert.deepEqual(fs.readdirSync(path.join(m.data, `runtimes/node-${NODE}`)), ['bin'], 'the old runtime holds nothing of the link');
  for (const was of [null, `runtimes/node-${NODE}`, 'runtimes/gone']) {
    fs.unlinkSync(link);
    if (was) fs.symlinkSync(was, link);
    assert.equal(m.run(next, [], { env: { RT_VERSION: V } }).status, 0);
    assert.equal(fs.readlinkSync(link), 'runtimes/node-24.3.0', `an older release's install, over ${was}`);
  }
  assert.deepEqual(fs.readdirSync(m.data).sort(), ['node', 'runtimes', 'versions']);

  const theirs = machine(src);
  write(path.join(theirs.data, 'node/kept'), 'x');
  const r = theirs.run(next);
  assert.deepEqual([r.status, r.err], [1, "install.sh: ~/.local/share/rational-trains/node is there and is not the installer's link: move it away, then run this again\n"]);
  assert.deepEqual(fs.readdirSync(theirs.data), ['node']);
});

// protects: the shell's own address of the public source drifting from the system's (integration)
test('every address the installer reads is the public source or nodejs.org, and a mirror takes the place of nodejs.org', () => {
  const src = source();
  const script = src.release(V);
  assert.equal(machine(src).run(script).status, 0);
  assert.deepEqual(src.log(), [`${RELEASES}/latest`, `${RELEASES}/download/v${V}/${SUMS}`, `${RELEASES}/download/v${V}/${MANIFEST}`, `${RELEASES}/download/v${V}/${COPY}`, `https://nodejs.org/dist/v${NODE}/${LINUX}`]);
  fs.renameSync(path.join(src.at, 'nodejs.org'), path.join(src.at, 'mirror.example'));
  const m = machine(src);
  assert.equal(m.run(script, [], { env: { RT_NODE_MIRROR: 'http://mirror.example/dist/' } }).status, 0);
  assert.ok(fs.existsSync(path.join(m.data, `runtimes/node-${NODE}/bin/node`)));
});

// protects: a changed or cut download laid as the release (process)
test('[2669-01ebc2] one changed sha256, of the copy, the manifest or Node, stops the install by its name and lays nothing', () => {
  for (const name of [COPY, MANIFEST, LINUX]) {
    const src = source();
    const script = src.release(V);
    fs.appendFileSync(name === LINUX ? src.nodeAt(name) : src.asset(V, name), 'x');
    const m = machine(src);
    const r = m.run(script);
    assert.equal(r.status, 1, name);
    assert.match(r.err, new RegExp(`^install\\.sh: ${name.replaceAll('.', '\\.')}: its sha256 is not the one \\S+ names: nothing is laid\\n$`));
    assert.deepEqual(Object.keys(tree(m.home)).filter((rel) => !['.local', '.local/share'].includes(rel)), [], name);
  }
});

// protects: a release whose own sums agree writing over a person's files (process)
test('[2669-4131ad] a tarball with an entry outside its folder, or a link in it, is refused before it is unpacked', () => {
  const good = { 'rational-trains/VERSION': `${V}\n`, 'rational-trains/bin/rt': LAUNCHER };
  for (const bad of [{ 'evil.txt': 'x' }, { 'rational-trains/../../evil.txt': 'x' }, { 'rational-trains-2/evil.txt': 'x' }, { 'rational-trains/link': null }]) {
    const src = source();
    const script = src.release(V);
    src.forge(V, COPY, tarball({ ...good, ...bad }));
    const m = machine(src);
    fs.unlinkSync(path.join(m.tools, 'tar'));
    write(path.join(m.tools, 'tar'), `#!/bin/sh\ncase $1 in -x*) echo unpacked >>"$SOURCE/unpacked" ;; esac\nexec ${which('tar')} "$@"\n`, 0o755);
    const r = m.run(script);
    assert.deepEqual([r.status, r.err], [1, `install.sh: ${COPY} is not only files and folders under rational-trains/: nothing is laid\n`], Object.keys(bad)[0]);
    assert.ok(!fs.existsSync(path.join(src.at, 'unpacked')), Object.keys(bad)[0]);
    assert.ok(!fs.existsSync(m.data));
  }
});

// protects: a look that writes, and a second run that replaces what runs now (process)
test("[2669-c80547] --dry-run names each step and writes nothing, and a second run leaves every file's time as it was", () => {
  const src = source();
  const script = src.release(V);
  const m = machine(src);
  const dry = m.run(script, ['--dry-run']);
  assert.deepEqual([dry.status, dry.err, tree(m.home)], [0, '', {}]);
  for (const step of [`${RELEASES}/download/v${V}/${COPY}`, `~/.local/share/rational-trains/versions/${V}`, `https://nodejs.org/dist/v${NODE}/${LINUX}`, `~/.local/share/rational-trains/runtimes/node-${NODE}`, `link ~/.local/share/rational-trains/node to runtimes/node-${NODE}\n`, 'write ~/.local/bin/rt\n', 'nothing was written']) assert.ok(dry.out.includes(step), step);
  assert.equal(m.run(script).status, 0);
  const before = tree(m.home, true);
  const asked = src.log().length;
  const again = m.run(script);
  assert.deepEqual([again.status, again.err, tree(m.home, true)], [0, '', before]);
  assert.match(again.out, /installed already: nothing to do/);
  assert.deepEqual(src.log().slice(asked), [`${RELEASES}/latest`]);
  fs.chmodSync(path.join(m.bin, 'rt'), 0o644);
  assert.equal(m.run(script).status, 0);
  assert.equal(fs.statSync(path.join(m.bin, 'rt')).mode & 0o777, 0o755, 'a launcher that does not start is laid again');
  const launchers = tree(m.bin, true);
  const next = src.release('0.9.2');
  assert.doesNotMatch(m.run(next, ['--dry-run']).out, /write /, 'the next release carries the same launcher');
  assert.equal(m.run(next).status, 0);
  assert.deepEqual(tree(m.bin, true), launchers);
});

// protects: a download cut in the middle running the half that came (process)
test('[2669-2de11b] the built script cut at any line, or inside its last one, runs nothing', () => {
  const src = source();
  const script = src.release(V);
  const lines = script.trimEnd().split('\n');
  const cuts = lines.map((_, i) => lines.slice(0, i).join('\n'));
  for (let i = 1; i < lines.at(-1).length; i += 1) cuts.push(`${cuts.at(lines.length - 1)}\n${lines.at(-1).slice(0, i)}`);
  const m = machine(src);
  const file = path.join(scratch('cut'), INSTALLER);
  for (const [i, cut] of cuts.entries()) {
    fs.writeFileSync(file, cut);
    assert.equal(m.run(null, [], { file }).out, '', `cut ${i}`);
  }
  assert.deepEqual([src.log(), tree(m.home)], [[], {}]);
  fs.writeFileSync(file, script.trimEnd());
  assert.equal(m.run(null, [], { file }).status, 0, 'whole, it runs');
});

// protects: Request Tracker's own rt, or a person's link of that name, lost to the install (process)
test('[2669-b3d531] an rt that is not ours stays byte for byte and rational-trains is laid beside it; ours is replaced', () => {
  const src = source();
  const script = src.release(V);
  const m = machine(src);
  write(path.join(m.bin, 'rt'), "#!/usr/bin/perl\n# Request Tracker's\n", 0o755);
  const before = tree(m.bin, true).rt;
  const r = m.run(script);
  assert.equal(r.status, 0);
  assert.match(r.out, /~\/\.local\/bin\/rt is another program and stays as it is/);
  assert.equal(tree(m.bin, true).rt, before);
  assert.equal(fs.readFileSync(path.join(m.bin, 'rational-trains'), 'utf8'), LAUNCHER);

  const linked = machine(src);
  fs.mkdirSync(linked.bin, { recursive: true });
  fs.symlinkSync('/nowhere/rt', path.join(linked.bin, 'rt'));
  assert.equal(linked.run(script).status, 0);
  assert.equal(fs.readlinkSync(path.join(linked.bin, 'rt')), '/nowhere/rt');

  const both = machine(src);
  for (const name of ['rt', 'rational-trains']) write(path.join(both.bin, name), 'theirs\n');
  assert.match(both.run(script).err, /both other programs, so the launcher has no name there: nothing is laid/);
  assert.ok(!fs.existsSync(both.data));

  const late = machine(src);
  fs.writeFileSync(path.join(src.at, 'hook'), 'case $url in *-copy.tar.gz) mkdir -p "$HOME/.local/bin"; echo theirs >"$HOME/.local/bin/rt" ;; esac\n');
  const during = late.run(script);
  fs.rmSync(path.join(src.at, 'hook'));
  assert.equal(during.status, 0);
  assert.match(during.out, /~\/\.local\/bin\/rt is another program and stays as it is/, 'one that came during the downloads');
  assert.equal(fs.readFileSync(path.join(late.bin, 'rt'), 'utf8'), 'theirs\n');
  assert.deepEqual(fs.readdirSync(late.bin).sort(), ['rational-trains', 'rt']);

  const newer = src.release('0.9.2', { launcher: `${LAUNCHER}echo newer\n` });
  assert.equal(m.run(newer).status, 0);
  assert.match(fs.readFileSync(path.join(m.bin, 'rational-trains'), 'utf8'), /newer/);
  assert.equal(m.run(newer, [], { env: { RT_VERSION: `v${V}` } }).status, 0);
  assert.match(fs.readFileSync(path.join(m.bin, 'rational-trains'), 'utf8'), /newer/, "an older release never puts its launcher over a newer one's");
});

// protects: the background check changing the launcher or a script reading more than the version (process)
test('[2669-cba5a8] --newest prints the version alone, and --release-only leaves the launcher and the Node link as they were', () => {
  const src = source();
  const script = src.release('0.9.1.2');
  const m = machine(src);
  assert.deepEqual(m.run(script, ['--newest'], { env: { RT_VERSION: '0.1.0' } }), { status: 0, out: '0.9.1.2\n', err: '' });
  assert.deepEqual(tree(m.home), {});
  const only = m.run(script, ['--release-only']);
  assert.deepEqual([only.status, fs.existsSync(m.bin), fs.readdirSync(m.data).sort()], [0, false, ['runtimes', 'versions']]);
  assert.doesNotMatch(only.out, /PATH/);

  write(path.join(m.bin, 'rt'), `${LAUNCHER}# an older one\n`, 0o755);
  fs.symlinkSync('runtimes/node-24.0.0', path.join(m.data, 'node'));
  const kept = () => [tree(m.bin, true), fs.readlinkSync(path.join(m.data, 'node'))];
  const before = kept();
  src.release('0.9.2');
  const copy = path.join(m.data, 'versions/0.9.1.2/rational-trains/bin/install.sh');
  assert.equal(m.run(null, ['--release-only'], { file: copy }).status, 0, "an installed release's own script fetches the next");
  assert.ok(fs.existsSync(path.join(m.data, 'versions/0.9.2/rational-trains/VERSION')));
  assert.deepEqual(kept(), before);

  fs.writeFileSync(path.join(src.at, 'newest'), '');
  assert.deepEqual([m.run(script, ['--newest']).status, m.run(script, ['--newest']).out], [1, '']);
  assert.deepEqual([m.run(script, ['--what']).status, m.run(script, [], { env: { RT_VERSION: '../0.9.1' } }).status], [2, 1]);
});

// protects: the one-line install stopped by an ordinary line of the person's ~/.curlrc, or one that drops the rest of that file, a proxy among it (process)
test("#2703 the newest release is read by the real curl with location in the person's ~/.curlrc, whose other lines stay in force", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.url, req.headers['x-of-the-person']]);
    if (req.url === '/releases/latest') res.writeHead(302, { location: `http://127.0.0.1:${server.address().port}/releases/tag/v0.9.1` });
    res.end('a page');
  });
  t.after(() => server.close());
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const home = scratch('curlrc');
  // The server speaks http, so the address and its scheme alone are the test's.
  const script = own('lib/code-host/github/release-source.sh').replace(/^RELEASES=.*$/m, `RELEASES=http://127.0.0.1:${server.address().port}/releases`).replace("--proto '=https'", "--proto '=http'");
  for (const line of ['location', '-L', 'location-trusted', '']) {
    fs.writeFileSync(path.join(home, '.curlrc'), `${line}\nheader = "X-Of-The-Person: yes"\n`);
    seen.length = 0;
    const { stdout } = await promisify(execFile)('sh', ['-c', `${script}\nrelease_newest`], { env: { HOME: home, PATH: process.env.PATH }, timeout: 60_000 });
    assert.deepEqual([stdout, seen], ['0.9.1\n', [['/releases/latest', 'yes']]], line);
  }
});

// protects: an install that works under one machine's sh alone (process)
test('[2669-d73033] dash and bash --posix say and lay the same, passing and refused', () => {
  const src = source();
  const script = src.release(V);
  const steps = (shell) => {
    const m = machine(src);
    const runs = [['--dry-run'], ['--release-only'], [], [], ['--newest'], ['--what']].map((args) => m.run(script, args, { shell }));
    const laid = tree(m.home);
    fs.rmSync(path.join(m.data, 'versions'), { recursive: true });
    const [file, was] = [src.asset(V, COPY), fs.readFileSync(src.asset(V, COPY))];
    fs.appendFileSync(file, 'x');
    runs.push(m.run(script, [], { shell }));
    fs.writeFileSync(file, was);
    return { runs, laid, after: tree(m.home) };
  };
  const [dash, bash] = SHELLS.map(steps);
  assert.deepEqual(dash.runs.map((r) => r.status), [0, 0, 0, 0, 0, 2, 1]);
  assert.deepEqual(bash, dash);
});

// protects: two installs writing one folder, and a killed one blocking every later one (process)
test('a second install stops at the lock of one that runs, and takes over the lock of one that is gone', () => {
  const src = source();
  const script = src.release(V);
  const m = machine(src);
  const lock = path.join(m.data, 'install.lock');
  write(path.join(lock, 'pid'), `${process.pid}\n`);
  const r = m.run(script);
  assert.deepEqual([r.status, r.err], [1, `install.sh: another install is running (process ${process.pid}, its lock ~/.local/share/rational-trains/install.lock): run this again once it ends\n`]);
  assert.deepEqual(fs.readdirSync(m.data), ['install.lock']);
  assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8'), `${process.pid}\n`);
  for (const holder of ['99999999\n', '']) {
    fs.rmSync(m.data, { recursive: true });
    write(path.join(lock, 'pid'), holder);
    write(path.join(lock, 'work/left'), 'x');
    assert.equal(m.run(script).status, 0, JSON.stringify(holder));
    assert.deepEqual(fs.readdirSync(m.data).sort(), ['node', 'runtimes', 'versions']);
  }
});

// protects: an install stopped by the person leaving its lock and half a download (process)
test('an install stopped in the middle of its download leaves nothing', () => {
  const src = source();
  const script = src.release(V);
  const m = machine(src);
  fs.writeFileSync(path.join(src.at, 'hook'), 'case $url in *-copy.tar.gz) echo half >"$out"; kill -TERM "$PPID"; exit 0 ;; esac\n');
  assert.equal(m.run(script).status, 143);
  assert.ok(!fs.existsSync(m.data));
});

// protects: a machine we do not see left with a release that cannot run there, or with no word why (process)
test('the platform decides: macOS gets its Node by shasum, musl gets none and is told, another one lays nothing', () => {
  const src = source();
  const script = src.release(V);
  const mac = machine(src, { system: 'Darwin', arch: 'arm64', sum: 'shasum' });
  assert.equal(mac.run(script).status, 0);
  assert.ok(src.log().at(-1).endsWith('-darwin-arm64.tar.gz'));
  const musl = machine(src, { libc: 'musl libc (x86_64)' });
  const r = musl.run(script);
  assert.equal(r.status, 0);
  assert.match(r.out, /no Node is laid: Node has no official build for musl, so this machine's own Node 24 runs the release/);
  assert.deepEqual([fs.readdirSync(path.join(musl.data, 'runtimes')), fs.readdirSync(path.join(musl.data, 'versions')), fs.readdirSync(musl.data).sort()], [[], [V], ['runtimes', 'versions']]);
  assert.match(r.out, /Not on your PATH: ~\/\.local\/bin\. [^\n]*\n  export PATH="\$HOME\/\.local\/bin:\$PATH"\n$/, 'with no link, the line names none');
  for (const other of [{ system: 'FreeBSD' }, { arch: 'riscv64' }]) {
    const m = machine(src, other);
    assert.deepEqual([m.run(script).status, tree(m.home)], [1, {}]);
  }
  const old = machine(src);
  const broken = tarball({ [`node-v${NODE}-linux-x64/bin/node`]: '#!/bin/sh\nexit 1\n' });
  const manifest = fs.readFileSync(src.asset(V, MANIFEST), 'utf8').replace(sha256(fs.readFileSync(src.nodeAt(LINUX))), sha256(broken));
  fs.writeFileSync(src.nodeAt(LINUX), broken);
  src.forge(V, MANIFEST, manifest);
  assert.match(old.run(script).err, new RegExp(`Node ${NODE.replaceAll('.', '\\.')} does not start on this machine: nothing is laid`));
  assert.ok(!fs.existsSync(old.data));
});

// protects: a release with no launcher or no Node record half laid, or refused where it is of use (process)
test('a release with no launcher is laid by --release-only alone, and one with no Node record says whose Node runs it', () => {
  const src = source();
  const script = src.release(V, { launcher: null, node: false });
  const m = machine(src);
  const r = m.run(script);
  assert.deepEqual([r.status, r.err], [1, `install.sh: release ${V} carries no launcher, bin/rt: nothing is laid; --release-only lays the release without it\n`]);
  assert.ok(!fs.existsSync(m.data));
  const only = m.run(script, ['--release-only']);
  assert.deepEqual([only.status, fs.readdirSync(path.join(m.data, 'versions')), fs.existsSync(m.bin)], [0, [V], false]);
  assert.match(only.out, new RegExp(`release ${V.replaceAll('.', '\\.')} names no Node for linux-x64`));
});
