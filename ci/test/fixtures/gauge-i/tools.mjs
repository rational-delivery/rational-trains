// node tools.mjs <uv|protoc|pytest|ruff|mypy|bandit|mutmut> [args…]: the Python toolchain's stand-ins, in the working folder.
//   Any other name exits 127; with GAUGE_CALLS set, every call is appended to that file, one a line (#1938).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [tool, ...args] = process.argv.slice(2);
if (process.env.GAUGE_CALLS) fs.appendFileSync(process.env.GAUGE_CALLS, `${[tool, ...args].join(' ')}\n`);
const say = (line) => process.stdout.write(`${line}\n`);
const flag = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);
const xml = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

function uv() {
  if (args[0] === 'sync') {
    fs.mkdirSync('.venv', { recursive: true });
    fs.writeFileSync('.venv/made-in', `${process.cwd()}\n`);
    say('Installed 6 packages in 12ms');
    return 0;
  }
  if (args[0] !== 'run') return 2;
  if (!fs.existsSync('.venv')) {
    say('error: no virtual environment found; run `uv sync` first');
    return 2;
  }
  return spawnSync(args[1], args.slice(2), { stdio: 'inherit' }).status ?? 1;
}

function protoc() {
  const out = flag('--python_out');
  const proto = args.find((a) => a.endsWith('.proto'));
  if (!out || !proto || !fs.existsSync(proto)) return 1;
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, '__init__.py'), '');
  fs.writeFileSync(path.join(out, `${path.basename(proto, '.proto')}_pb2.py`), 'class Order:\n    def __init__(self, id="", total_cents=0):\n        self.id = id\n        self.total_cents = total_cents\n');
  return 0;
}

function pytest() {
  if (!fs.existsSync('gen/shop_pb2.py')) {
    say("E   ModuleNotFoundError: No module named 'gen'");
    return 2;
  }
  const roots = args.filter((a) => !a.startsWith('-'));
  const files = (roots.length ? roots : ['tests']).flatMap(walk).sort();
  const failing = new Set((process.env.GAUGE_FAIL ?? '').split(',').filter(Boolean));
  const props = files.filter((f) => path.basename(f) === 'conftest.py').flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/record_testsuite_property\("(\w+)", "([^"]+)"\)/g)].map(([, k, v]) => `<property name="${k}" value="${xml(v)}"/>`));
  const cases = files.filter((f) => /(^|\/)test_[^/]*\.py$/.test(f)).flatMap((file) =>
    fs.readFileSync(file, 'utf8').split('\n').flatMap((line, i) => {
      const name = /^def (test_\w+)\(/.exec(line)?.[1];
      if (!name) return [];
      const failure = failing.has(name) ? '<failure message="AssertionError">assert False</failure>' : '';
      return [{ failed: Boolean(failure), text: `<testcase classname="${file.replace(/\.py$/, '').replaceAll('/', '.')}" name="${name}" file="${file}" line="${i}" time="0.001">${failure}</testcase>` }];
    }),
  );
  const failed = cases.filter((c) => c.failed).length;
  const report = flag('--junitxml');
  if (report) {
    fs.mkdirSync(path.dirname(report), { recursive: true });
    fs.writeFileSync(report, `<?xml version="1.0" encoding="utf-8"?>\n<testsuites><testsuite name="pytest" errors="0" failures="${failed}" skipped="0" tests="${cases.length}" time="0.01"><properties>${props.join('')}</properties>\n${cases.map((c) => c.text).join('\n')}\n</testsuite></testsuites>\n`);
  }
  say(`scope: ${process.env.RT_SCOPE ?? 'not handed in'}`);
  say(`${cases.length - failed} passed${failed ? `, ${failed} failed` : ''} in 0.01s`);
  return failed ? 1 : 0;
}

function bandit() {
  const out = args[args.indexOf('-o') + 1];
  if (!args.includes('-o') || !out) return 2;
  fs.copyFileSync(path.join(here, '../seams/static/bandit.sarif'), out);
  return 1;
}

function ruff() {
  if (args[0] === 'format' && args.includes('--check')) return (say(`${python()} files already formatted`), 0);
  if (args[0] !== 'check') return 2;
  const out = flag('--output-file');
  if (out) fs.writeFileSync(out, JSON.stringify({ version: '2.1.0', runs: [{ tool: { driver: { name: 'ruff', version: '0.8.4', rules: [] } }, results: [] }] }));
  else say('All checks passed!');
  return 0;
}

/** The mutant no test of the shop catches (#2605), in app/auth.py's refresh(). */
const SURVIVES = 'return token.upper()';

/** A mutant per return of each file its invocation asks for, answered by the mutation profile (#2604). */
function mutmut() {
  const { contract, seam, adapter, source, scope, component, target, environment, channel } = JSON.parse(fs.readFileSync(process.env.RT_SEAM_INVOCATION, 'utf8'));
  const files = scope.paths ?? walk('app').filter((f) => f.endsWith('.py'));
  const mutants = files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (/^\s*return\b/.test(line) ? [{ place: `${file}:${i + 1}`, survived: line.trim() === SURVIVES }] : [])));
  const places = mutants.filter((m) => m.survived).map((m) => m.place);
  const metrics = { caught: mutants.length - places.length, survived: places.length, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: scope.mode === 'full' ? 'whole' : 'changed', complete: true, baseline: 'passed' };
  const payload = { rules: { 'mutant-survived': { count: places.length, places } }, total: places.length, metrics };
  fs.writeFileSync(process.env.RT_SEAM_RESULT, JSON.stringify({ contract, kind: 'result', seam, adapter, source, scope, component, target, environment, channel, tool: { version: '3.2.0', config: null }, state: 'passed', payload }));
  return 0;
}

const python = () => walk('app').filter((f) => f.endsWith('.py')).length;
const TOOLS = {
  uv,
  protoc,
  pytest,
  bandit,
  ruff,
  mutmut,
  mypy: () => (say(`Success: no issues found in ${python()} source files`), 0),
};
process.exitCode = TOOLS[tool]?.() ?? 127;
