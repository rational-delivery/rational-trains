// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { GATE_NAMES, gateOn, loadSettings, PRODUCT_FILE, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { appEnvSecret, FACT_KEYS, IDENTITY_KEYS, loadFacts, OLD_APP_ENV_SECRET, OLD_DATABASE, OLD_PLACES, OLD_PRODUCT_LABEL, OLD_PRODUCTION, previewProject, production, productLabel, productLiveDetail, testLanesOf } from '../../lib/product.mjs';
import { managerOf, OLD_INSTALL_FILTERS, runnerTag } from '../runner-tag.mjs';
import { suiteOf } from '../report.mjs';
import { classRecord } from '../static/classes.mjs';
import { listTools, MODES, readBaseline } from '../static/ratchet.mjs';
import { hotFiles } from '../../train/release-queue.mjs';
import { loadReleaseFiles, OLD_RELEASE_FILES } from '../../train/release-files.mjs';
import { analyticsLanding, analyticsSource, OLD_ANALYTICS_LANDING, OLD_ANALYTICS_SOURCE, OLD_SENT_ELSEWHERE, sentElsewhere } from '../../quality/tile-check.mjs';
import { functionsDir, migrationsDir } from '../../quality/migration-ledger.mjs';
import { importRoots, OLD_IMPORT_ROOTS } from '../static/osv.mjs';
import { configFile, lintArgs } from '../static/eslint.mjs';
import { sourceOf } from '../static/knip.mjs';
import { foldersOf } from '../static/depcruise.mjs';
import { FACT_PLACEHOLDERS, OLD_REPORT_PRODUCT_FOLDERS } from '../../lib/config.mjs';
import { bannedInWhatsNew, DOCTRINE_TEXT_CHECK, loadReleaseTextCheck, OLD_TEXT_CHECK, recordCommand } from '../../train/train-release.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = productRoot();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));

const committed = ({ env = {}, repoRoot } = {}) => loadSettings({ env, root: null, localDir: null, ...(repoRoot ? { repoRoot } : {}) });
const CALIBRATION = /** @type {('hotFiles' | 'staticBaselines')[]} */ (Object.keys(OLD_PLACES));
// the first product's way back until the first product's issue 1581: the drill runs where the checkout holds what the old paths read.
const skip = notHeld(OLD_RELEASE_FILES.versionManifest, OLD_RELEASE_FILES.notesClient, ...OLD_TEXT_CHECK);

const RUN_TESTS = read(`${systemPrefix()}ci/run-tests.sh`);
const OLD_SUITE = (() => {
  const m = RUN_TESTS.match(/if \[ -z "\$suite_command" \] && \[ -z "\$suite_report" \]; then\n\s*\(cd "\$app" && (?:\$\{tests_end:\+by_end [^}]+\} )?"\$pm" run (\S+) && (?:\$\{limit\[@\]\+"\$\{limit\[@\]\}"\} )?"\$\{vitest_bin\[@\]\}" "\$\{vitest_mode\[@\]\}" "\$\{vitest_args\[@\]\}"\)/);
  assert.ok(m, "run-tests.sh's unset branch is found: its pretest, then Vitest given the run's arguments");
  const mode = RUN_TESTS.match(/^vitest_mode=\(([^)]+)\)$/m);
  assert.ok(mode, "run-tests.sh sets a full run's Vitest command");
  const bin = RUN_TESTS.match(/^\s*vitest_bin=\("\$\{exec_words\[@\]\}" (\S+)\)$/m);
  assert.ok(bin, "run-tests.sh runs Vitest by the adapter's exec words, pnpm exec for the first product");
  return { pre: m[1], exec: `${bin[1]} ${mode[1].trim()}` };
})();
const VITEST_ARGS = RUN_TESTS.match(/^vitest_args=\((.*)\)$/m)?.[1] ?? '';

// One relative import statement, in every form a test writes it: default, named (over lines too), both, namespace, or
// side effect alone.
const IMPORT = /^import\s+(?:([\w$]+)\s*(?:,\s*)?)?(?:\{([^}]*)\}|(\*)\s*as\s+[\w$]+)?\s*(?:from\s+)?'(\.[^']+)';/gm;

// A relative dynamic import: a destructured one names its bindings, any other is a namespace, `module:*`.
const DYNAMIC = /(?:(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:[\w$]+\s*\?\s*\{\}\s*:\s*)?)?(?:await\s+)?\bimport\(\s*'(\.[^']+)'\s*\)/g;

/**
 * The `module:name` pairs a module imports from under `dir`, `from` itself left out; a namespace is `module:*`.
 * @param {string} text @param {string} from @param {string} dir
 */
function importsOf(text, from, dir) {
  const out = [];
  for (const m of text.matchAll(IMPORT)) {
    const [, def, named, star, spec] = m;
    const target = path.posix.normalize(path.posix.join(from, spec));
    if (!target.startsWith(`${dir}/`) || target.startsWith(`${from}/`)) continue;
    const names = [
      ...(def ? ['default'] : []),
      ...(named ?? '')
        .split(',')
        .map((n) => n.trim().split(/\s+as\s+/)[0])
        .filter(Boolean),
      ...(star ? ['*'] : []),
    ];
    for (const name of names.length ? names : ['(side effect)']) out.push(`${target}:${name}`);
  }
  for (const m of text.matchAll(DYNAMIC)) {
    const [, named, spec] = m;
    const target = path.posix.normalize(path.posix.join(from, spec));
    if (!target.startsWith(`${dir}/`) || target.startsWith(`${from}/`)) continue;
    const names = (named ?? '')
      .split(',')
      .map((n) => n.trim().split(/\s*:\s*/)[0])
      .filter(Boolean);
    for (const name of names.length ? names : ['*']) out.push(`${target}:${name}`);
  }
  return out;
}
const importsUnder = (file, dir) => importsOf(fs.readFileSync(file, 'utf8'), path.relative(ROOT, path.dirname(file)), dir);
function laneFiles(script) {
  const body = json('package.json').scripts?.[script];
  const glob = body?.match(/'([^'*]+)\/\*([^'/]+)'$/);
  if (!glob) return null;
  const dir = path.join(ROOT, glob[1]);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(glob[2])).map((f) => path.join(dir, f)) : [];
}
const oldQaImports = (qaDir) =>
  new Set(
    fs
      .readdirSync(HERE)
      .filter((f) => f.endsWith('.test.mjs'))
      .flatMap((f) => importsUnder(path.join(HERE, f), qaDir)),
  );

const importedFiles = (rel) => [...read(rel).matchAll(/^import\s[^;]*?from\s+'(\.[^']+)';/gm)].map((m) => path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, rel)), m[1]))).sort();

const rank = (mode) => MODES.indexOf(mode);

/**
 * What one rule may count before a run fails: unlimited if not enforced or reportOnly, else its number, 0 if unnamed.
 * @param {{ mode: string, rules: Record<string, number>, reportOnly: Record<string, string> }} b @param {string} rule
 */
const allowed = (b, rule) => (b.mode !== 'enforce' || Object.hasOwn(b.reportOnly, rule) ? Infinity : (b.rules[rule] ?? 0));

/**
 * Where the old baseline holds a run tighter than the first product's: a stricter mode, or any rule either names allowed less.
 * @param {ReturnType<typeof readBaseline>} o the old @param {ReturnType<typeof readBaseline>} m the first product's
 * @returns {string[]}
 */
function stricterThan(o, m) {
  const out = [];
  if (rank(o.mode) > rank(m.mode)) out.push(`${m.tool}: mode ${o.mode} over ${m.mode}`);
  const rules = new Set([o, m].flatMap((b) => [...Object.keys(b.rules), ...Object.keys(b.reportOnly)]));
  for (const rule of [...rules].sort()) if (allowed(o, rule) < allowed(m, rule)) out.push(`${m.tool}/${rule}: ${allowed(o, rule)} under ${allowed(m, rule)}`);
  return out;
}

const RELEASE_FIELD = Object.freeze({ versionFile: 'version', versionManifest: 'manifest', notesChangelog: 'changelog', notesClient: 'client', notesGenerate: 'generate', notesGenerated: 'generated' });
const GENERATOR_PAIR = Object.freeze(['notesGenerate', 'notesGenerated']);

const ROLLBACKS = Object.freeze({
  'раннера': ['RT_PRODUCT_ADAPTER', 'RT_INSTALL_FILTERS','RT_INSTALL_COMMAND', 'RT_RUNNER_DOCKERFILE', 'RT_INSTALL_INPUTS', 'RT_PREPARE_COMMAND', 'RT_PREPARE_OUTPUTS'],
  'тестов': ['RT_TEST_COMMAND', 'RT_TEST_REPORT', 'RT_TEST_LANES', 'RT_APP_ENV_SECRET', 'RT_SWEEP_BUILD'],
  'релиза': ['RT_VERSION_FILE', 'RT_VERSION_MANIFEST', 'RT_NOTES_CHANGELOG', 'RT_NOTES_CLIENT', 'RT_NOTES_GENERATE', 'RT_NOTES_GENERATED'],
  'проверок': ['RT_RELEASE_TEXT_CHECK', 'RT_ANALYTICS_SOURCE', 'RT_ANALYTICS_LANDING', 'RT_ANALYTICS_ELSEWHERE'],
  'базы': ['RT_MIGRATIONS_DIR', 'RT_FUNCTIONS_DIR', 'RT_IMPORT_ROOTS'],
  'отчёта': ['RT_REPORT_PRODUCT_FOLDERS'],
  'выкладки': ['RT_PRODUCTION_URL', 'RT_PREVIEW_PROJECT'],
  'метки': ['RT_PRODUCT_LABEL'],
  'гейтов': ['RT_GATES'],
  'анализа': ['RT_STATIC_SOURCE', 'RT_STATIC_EXTENSIONS'],
});

/**
 * Each key's old path against the first product's value; `check(facts, settings)` is null when they agree, else the disagreement.
 * @type {Record<string, { old: string, check: (facts: ReturnType<typeof loadFacts>, settings: import('../../lib/settings.mjs').Settings) => string | null }>}
 */
const FALLBACK = {
  productAdapter: {
    old: "JS, detected by the root's lockfile (product-adapter.mjs, through runner-tag.mjs's managerOf)",
    check: (f) => {
      const value = f.get('productAdapter');
      if (value == null) return null;
      const old = managerOf(ROOT, null, null);
      let mine;
      try {
        mine = managerOf(ROOT, null, value);
      } catch (error) {
        mine = String(error.message).split('\n')[0];
      }
      return mine === old ? null : `The first product runs by its lockfile's manager (${old}), and RT_PRODUCT_ADAPTER=${value} gives ${mine}`;
    },
  },
  installFilters: {
    old: "The first product's selectors under RT_PRODUCT_FACTS=off (runner-tag.mjs's OLD_INSTALL_FILTERS, #1936)",
    check: (f, s) => {
      const mine = runnerTag({ root: ROOT, env: {}, settings: s });
      return [...OLD_INSTALL_FILTERS].sort().join(' ') === [...mine.filters].sort().join(' ') ? null : `the old path installs ${OLD_INSTALL_FILTERS.join(' ')}, the first product's runner installs ${mine.filters.join(' ')}`;
    },
  },
  installCommand: {
    old: "the install by the root's lockfile (runner-tag.mjs's managerOf)",
    check: (f) => {
      const value = f.get('installCommand');
      return value == null ? null : `The first product installs by its lockfile (${managerOf(ROOT)}), and RT_INSTALL_COMMAND=${value} would not`;
    },
  },
  runnerDockerfile: {
    old: "the system's runner image (runner-tag.mjs's DOCKERFILE)",
    check: (f) => (f.get('runnerDockerfile') == null ? null : `The first product's image is the system's, and RT_RUNNER_DOCKERFILE=${f.get('runnerDockerfile')} would build another`),
  },
  installInputs: {
    old: "the lockfile and manifests the runner's tag reads (runner-tag.mjs)",
    check: (f) => (f.get('installInputs') == null ? null : `The first product's image is made of its lockfile and manifests, and RT_INSTALL_INPUTS=${f.get('installInputs')} would name others`),
  },
  prepareCommand: {
    old: 'no preparation after the install (brief-check.mjs, run-tests.sh)',
    check: (f) => (f.get('prepareCommand') == null ? null : `The first product prepares nothing after its install, and RT_PREPARE_COMMAND=${f.get('prepareCommand')} would`),
  },
  prepareOutputs: {
    old: 'no output of a preparation checked (run-tests.sh)',
    check: (f) => (f.get('prepareOutputs') == null ? null : `The first product declares no prepared folder, and RT_PREPARE_OUTPUTS=${f.get('prepareOutputs')} would check one`),
  },
  sweepBuild: {
    old: '`pnpm run build` in the app, its build/ copied (sweep-build.sh, #1937)',
    check: (f) => {
      const value = f.get('sweepBuild');
      return value == null || value === 'build pnpm run build' ? null : `The first product's sweep builds by pnpm run build into build, and RT_SWEEP_BUILD=${value} would not`;
    },
  },
  testCommand: {
    old: `\`pnpm run ${OLD_SUITE.pre} && pnpm exec ${OLD_SUITE.exec}\` in the app (run-tests.sh, both keys unset)`,
    check: (f, s) => {
      const name = f.get('testCommand');
      if (name == null) return null;
      const scripts = json(`${s.get('appDir')}/package.json`).scripts ?? {};
      if (scripts[name] !== OLD_SUITE.exec) return `The first product's script ${name} is ${JSON.stringify(scripts[name] ?? null)}, the old path runs ${OLD_SUITE.exec}`;
      if (scripts[OLD_SUITE.pre] == null) return `the old path runs ${OLD_SUITE.pre}, which the app has no script for`;
      if (scripts[`pre${name}`] !== scripts[OLD_SUITE.pre]) return `pnpm runs pre${name} before ${name}, and it is not the old path's ${OLD_SUITE.pre}`;
      return null;
    },
  },
  testReport: {
    old: "Vitest's JSON report (run-tests.sh's vitest_args; report.mjs reads today's suite with both keys unset)",
    check: (f) => {
      const old = suiteOf({}) === null && /--reporter=json --outputFile\.json=/.test(VITEST_ARGS) ? 'vitest-json' : null;
      const suite = suiteOf({ SUITE_COMMAND: f.get('testCommand') ?? '', SUITE_REPORT: f.get('testReport') ?? '' });
      const mine = suite ? suite.report : old;
      return old && old === mine ? null : `the old path reads ${old ?? 'no report it can name'}, the first product's run reads ${mine ?? 'none'}`;
    },
  },
  ...Object.fromEntries(
    [['lint', 'the app\'s lint script'], ['formatCheck', 'the root\'s format:check script'], ['formatFix', '`pnpm run format`'], ['typecheck', 'the app\'s typecheck script']].map(([key, old]) => [
      key,
      { old, check: (f) => (f.get(key) == null ? null : `the old path runs ${old}, the first product's run ${f.get(key)}`) },
    ]),
  ),
  testLanes: {
    old: "no extra lane: the ci lane's old copies of the QA tests (rational-trains/ci/test/, until #1581)",
    check: (f, s) => {
      const qa = s.get('qaDir');
      const old = oldQaImports(qa);
      const missing = [];
      for (const { name, script } of testLanesOf(f.get('testLanes'))) {
        const files = laneFiles(script);
        if (!files?.length) return `The first product's lane ${name} runs ${script}, which names no test files`;
        for (const pair of files.flatMap((file) => importsUnder(file, qa))) if (!old.has(pair)) missing.push(pair);
      }
      if (!json('package.json').scripts?.['test:ci']) return 'there is no test:ci lane, so off runs no QA test at all';
      return missing.length ? `The first product's lane tests ${missing.join(', ')}, which no old copy tests` : null;
    },
  },
  ...Object.fromEntries(
    Object.keys(OLD_RELEASE_FILES).map((key) => [
      key,
      {
        old: `release-files.mjs's OLD_RELEASE_FILES.${key}`,
        check: (f) => {
          const field = RELEASE_FIELD[key];
          if (!field) return `no field of loadReleaseFiles() is named for ${key} in RELEASE_FIELD`;
          const given = (k) => (k === key || (GENERATOR_PAIR.includes(key) && GENERATOR_PAIR.includes(k)) ? f.get(k) : null);
          const [mine, old] = [loadReleaseFiles({ fact: given }), loadReleaseFiles({ fact: () => null })].map((r) => JSON.stringify(r[field]));
          return mine === old ? null : `the old path reads ${old}, the first product's release reads ${mine}`;
        },
      },
    ]),
  ),
  releaseRecord: {
    old: 'no record: train-release.mjs runs nothing before its writes (#2116)',
    check: (f) => (recordCommand((k) => f.get(k)) == null ? null : `the old path runs no record, the first product names ${f.get('releaseRecord')}`),
  },
  releaseTextCheck: {
    old: "train-release.mjs's inline check over the doctrine's modules (OLD_TEXT_CHECK)",
    check: (f) => {
      const module = f.get('releaseTextCheck');
      if (module == null) return null;
      if (module === 'none' || !fs.existsSync(path.join(ROOT, module))) return `The first product names ${module ?? 'nothing'}, the old path checks with ${OLD_TEXT_CHECK.join(', ')}`;
      const mine = importedFiles(module);
      return JSON.stringify(mine) === JSON.stringify([...OLD_TEXT_CHECK].sort()) ? null : `The first product's module reads ${mine.join(', ') || 'nothing'}, the old path ${OLD_TEXT_CHECK.join(', ')}`;
    },
  },
  analyticsSource: {
    old: "tile-check.mjs's OLD_ANALYTICS_SOURCE",
    check: (f) => (analyticsSource((k) => f.get(k)) === analyticsSource(() => null) ? null : `the old path reads ${OLD_ANALYTICS_SOURCE}, the first product names ${f.get('analyticsSource')}`),
  },
  migrationsDir: {
    old: `migration-ledger.mjs's OLD_DATABASE.migrationsDir, ${OLD_DATABASE.migrationsDir}`,
    check: (f) => (migrationsDir((k) => f.get(k)) === migrationsDir(() => null, true) ? null : `the old path reads ${OLD_DATABASE.migrationsDir}, the first product names ${f.get('migrationsDir')}`),
  },
  functionsDir: {
    old: `migration-ledger.mjs's OLD_DATABASE.functionsDir, ${OLD_DATABASE.functionsDir}`,
    check: (f) => (functionsDir((k) => f.get(k)) === functionsDir(() => null, true) ? null : `the old path reads ${OLD_DATABASE.functionsDir}, the first product names ${f.get('functionsDir')}`),
  },
  importRoots: {
    old: `osv.mjs's OLD_IMPORT_ROOTS, ${OLD_IMPORT_ROOTS.join(' ')}`,
    check: (f) => {
      const [mine, old] = [importRoots((k) => f.get(k)), importRoots(() => null)].map((r) => JSON.stringify(r));
      return mine === old ? null : `the old path reads ${old}, the first product names ${mine}`;
    },
  },
  analyticsLanding: {
    old: `tile-check.mjs's OLD_ANALYTICS_LANDING, ${OLD_ANALYTICS_LANDING}`,
    check: (f) => (analyticsLanding((k) => f.get(k)) === analyticsLanding(() => null) ? null : `the old path reads ${OLD_ANALYTICS_LANDING}, the first product names ${f.get('analyticsLanding')}`),
  },
  analyticsElsewhere: {
    old: "tile-check.mjs's OLD_SENT_ELSEWHERE, the two events sent from code the check does not read",
    check: (f) => {
      const [mine, old] = [sentElsewhere({ root: ROOT, fact: (k) => f.get(k) }), sentElsewhere({ root: ROOT, fact: () => null })].map((e) => JSON.stringify(Object.entries(e).sort()));
      return mine === old && old === JSON.stringify(Object.entries(OLD_SENT_ELSEWHERE).sort()) ? null : `the old path knows ${old}, the first product's file ${mine}`;
    },
  },
  reportProductFolders: {
    old: `config.mjs's OLD_REPORT_PRODUCT_FOLDERS, ${OLD_REPORT_PRODUCT_FOLDERS.join(' ')}, rendered into the weekly report's query 8`,
    check: (f) => {
      const [mine, old] = [FACT_PLACEHOLDERS.product_folders((k) => f.get(k)), FACT_PLACEHOLDERS.product_folders(() => null)];
      return mine === old ? null : `the old path renders ${old}, the first product's value ${mine}`;
    },
  },
  productionUrl: {
    old: `product.mjs's OLD_PRODUCTION, ${OLD_PRODUCTION.url} ${OLD_PRODUCTION.proof}`,
    check: (f) => {
      const [mine, old] = [production((k) => f.get(k)), production(() => null)].map((p) => JSON.stringify(p));
      return mine === old ? null : `the old path waits at ${old}, the first product's value at ${mine}`;
    },
  },
  previewProject: {
    old: `product.mjs's OLD_PRODUCTION.project, ${OLD_PRODUCTION.project}`,
    check: (f) => {
      const fact = (k) => f.get(k);
      const [mine, old] = [[previewProject(fact), productLiveDetail({ fact, deployment: null })], [previewProject(() => null), productLiveDetail({ fact: () => null, deployment: null })]].map((p) => JSON.stringify(p));
      return mine === old ? null : `the old path reads ${old}, the first product's value ${mine}`;
    },
  },
  productLabel: {
    old: `product.mjs's OLD_PRODUCT_LABEL, ${OLD_PRODUCT_LABEL}`,
    check: (f) => {
      const [mine, old] = [productLabel((k) => f.get(k)), productLabel(() => null)];
      return mine === old ? null : `the old path labels the product's issues ${old}, the first product's value ${mine}`;
    },
  },
  appEnvSecret: {
    old: `the first deployment's .env secret, ${OLD_APP_ENV_SECRET} (#1694)`,
    check: (f) => {
      const [mine, old] = [appEnvSecret((k) => f.get(k), null), appEnvSecret(() => null, null)];
      return mine === old ? null : `the old path writes ${old} into the app's .env, the first product's value ${mine}`;
    },
  },
  gates: {
    old: 'every gate and static tool (#73)',
    check: (f) => {
      const left = [...GATE_NAMES.gates, ...GATE_NAMES.tools].filter((name) => !gateOn(f.get('gates'), name));
      return left.length ? `the old path enforces every gate and tool, the first product's RT_GATES leaves out ${left.join(', ')}` : null;
    },
  },
  ...Object.fromEntries(
    ['staticSource', 'staticExtensions'].map((key) => [
      key,
      {
        old: "each static adapter's OLD_SCOPE (eslint.mjs, knip.mjs, depcruise.mjs): src, and the extensions each reads today",
        check: (f) => {
          const scope = (fact) => JSON.stringify([lintArgs(fact), sourceOf(fact), foldersOf(fact)]);
          const [mine, old] = [scope((k) => (k === key ? f.get(k) : null)), scope(() => null)];
          return mine === old ? null : `the old path reads ${old}, the first product's scope ${mine}`;
        },
      },
    ]),
  ),
  analysisClasses: {
    old: 'no record: no class is inapplicable or required (#2589)',
    check: (f) => (Object.keys(classRecord(ROOT, f.get('analysisClasses')).classes).length ? "The first product's record of the classes, which the old path never reads" : null),
  },
  eslintConfig: {
    old: "ESLint's own lookup, the app's eslint.config.*",
    check: (f) => (configFile('/app', (k) => (k === 'eslintConfig' ? f.get(k) : null)) === undefined ? null : "The first product's RT_ESLINT_CONFIG names a config the old path never reads"),
  },
  carTokenFile: {
    old: "off: a car runs as the session's own GitHub login (#1463)",
    check: (f, s) => (s.entry('carTokenFile').levels.includes('project') || f.get('carTokenFile') !== null ? "The first product's committed file turns a car's own identity on: a local step, never the product's" : null),
  },
  hotFiles: {
    old: `the queue's old registry, ${OLD_PLACES.hotFiles}`,
    check: (f) => {
      const [mine, old] = [f.calibrationPlace('hotFiles'), OLD_PLACES.hotFiles].map((rel) => (rel ? hotFiles(path.join(ROOT, rel)) : []));
      return mine.length && JSON.stringify(mine) === JSON.stringify(old) ? null : `The first product's hot files (${mine.length}) are not the old registry's (${old.length}): copy the change into ${OLD_PLACES.hotFiles} too, until #1581`;
    },
  },
  staticBaselines: {
    old: `the ratchet's old folder, ${OLD_PLACES.staticBaselines}`,
    check: (f) => {
      const rel = f.calibrationPlace('staticBaselines');
      if (!rel || !fs.existsSync(path.join(ROOT, rel))) return `The first product names ${rel ?? 'no folder'}, which is not there`;
      const [mine, old] = [rel, OLD_PLACES.staticBaselines].map((d) => path.join(ROOT, d));
      if (JSON.stringify(listTools(mine)) !== JSON.stringify(listTools(old))) return `the tools differ: ${listTools(mine).join(', ')} against the old ${listTools(old).join(', ')}`;
      const tighter = listTools(mine).flatMap((tool) => stricterThan(readBaseline(old, tool), readBaseline(mine, tool)));
      return tighter.length ? `the old baselines are stricter than the first product's: ${tighter.join('; ')}` : null;
    },
  },
};

/**
 * The keys whose old path and the first product's value disagree, with the reason, under `settings` (facts on).
 * @param {import('../../lib/settings.mjs').Settings} settings
 */
function drift(settings) {
  const facts = loadFacts({ env: {}, settings });
  const out = {};
  for (const [key, { check }] of Object.entries(FALLBACK)) {
    let why;
    try {
      why = check(facts, settings);
    } catch (error) {
      why = `its check threw: ${String(error?.message ?? error).split('\n')[0]}`;
    }
    if (why) out[key] = why;
  }
  return out;
}

function planted(variable, line) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1553-'));
  const text = read(PRODUCT_FILE)
    .split('\n')
    .map((l) => (l.startsWith(`${variable}=`) ? line : l))
    .join('\n');
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), text.includes(`\n${line}`) ? text : `${text}\n${line}\n`);
  return dir;
}

function deleted(variables) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1588-'));
  const text = read(PRODUCT_FILE)
    .split('\n')
    .filter((l) => !variables.some((v) => l.startsWith(`${v}=`)))
    .join('\n');
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), text);
  return dir;
}

test('every fact and calibration key has its fallback compared', () => {
  const registered = [...FACT_KEYS, ...CALIBRATION].sort();
  assert.deepEqual(Object.keys(FALLBACK).sort(), registered, 'FALLBACK has exactly one row per key of the switch');
  const s = committed();
  for (const key of CALIBRATION) assert.ok(s.entry(key).calibration, `${key} is calibration`);
});

// protects: with the first product's committed values every old path gives what the value gives, so the switch off runs a train as today
test("each fallback equals the first product's value", { skip }, () => {
  assert.deepEqual(drift(committed()), {});
});

test('a planted mismatch fails, naming its key', { skip }, (t) => {
  const s = committed();
  const wrong = {
    productAdapter: 'RT_PRODUCT_ADAPTER=none',
    installFilters: 'RT_INSTALL_FILTERS=@acme/app...',
    installCommand: 'RT_INSTALL_COMMAND=none',
    runnerDockerfile: 'RT_RUNNER_DOCKERFILE=rational-trains/ci/test-runner.Dockerfile',
    installInputs: 'RT_INSTALL_INPUTS=pnpm-lock.yaml',
    prepareCommand: 'RT_PREPARE_COMMAND=uv sync',
    prepareOutputs: 'RT_PREPARE_OUTPUTS=.venv',
    sweepBuild: 'RT_SWEEP_BUILD=dist npm run build',
    testCommand: 'RT_TEST_COMMAND=build',
    testReport: 'RT_TEST_REPORT=none',
    testLanes: 'RT_TEST_LANES=qa=test:no-such-lane',
    lint: 'RT_LINT=none',
    formatCheck: 'RT_FORMAT_CHECK=cmd:ruff format --check .',
    formatFix: 'RT_FORMAT_FIX=cmd:ruff format .',
    typecheck: 'RT_TYPECHECK=none',
    versionFile: 'RT_VERSION_FILE=none',
    versionManifest: 'RT_VERSION_MANIFEST=package.json',
    notesChangelog: 'RT_NOTES_CHANGELOG=NOTES.md',
    notesClient: 'RT_NOTES_CLIENT=none',
    notesGenerate: 'RT_NOTES_GENERATE=none',
    notesGenerated: 'RT_NOTES_GENERATED=changelog.json',
    releaseRecord: 'RT_RELEASE_RECORD=npm run release-gate',
    releaseTextCheck: 'RT_RELEASE_TEXT_CHECK=none',
    analyticsSource: 'RT_ANALYTICS_SOURCE=none',
    migrationsDir: 'RT_MIGRATIONS_DIR=none',
    functionsDir: 'RT_FUNCTIONS_DIR=none',
    importRoots: 'RT_IMPORT_ROOTS=supabase/functions',
    analyticsLanding: 'RT_ANALYTICS_LANDING=none',
    analyticsElsewhere: 'RT_ANALYTICS_ELSEWHERE=none',
    reportProductFolders: 'RT_REPORT_PRODUCT_FOLDERS=none',
    productionUrl: 'RT_PRODUCTION_URL=https://app.acme.example/ page',
    previewProject: 'RT_PREVIEW_PROJECT=none',
    productLabel: 'RT_PRODUCT_LABEL=example-product',
    appEnvSecret: 'RT_APP_ENV_SECRET=none',
    gates: 'RT_GATES=tests',
    staticSource: 'RT_STATIC_SOURCE=apps',
    staticExtensions: 'RT_STATIC_EXTENSIONS=.js',
    eslintConfig: 'RT_ESLINT_CONFIG=lint/eslint.config.mjs',
    hotFiles: 'RT_HOT_FILES=rational-trains/train/no-such-registry.json',
    staticBaselines: 'RT_STATIC_BASELINES=rational-trains/ci/static/system-baseline',
  };
  const project = Object.keys(FALLBACK).filter((key) => s.entry(key).levels.includes('project'));
  assert.deepEqual(Object.keys(wrong).sort(), project.sort(), 'a planted value for every key the product file holds');
  for (const [key, line] of Object.entries(wrong)) {
    const dir = planted(s.entry(key).variable, line);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    let settings;
    try {
      settings = committed({ repoRoot: dir });
      settings.get(key);
    } catch (error) {
      assert.fail(`${line} is refused by the loader (${error.message}): plant a value it takes`);
    }
    const named = Object.keys(drift(settings));
    assert.ok(named.includes(key), `${line}: ${key} is named (named: ${named.join(', ') || 'none'})`);
    const together = [new Set(['notesGenerate', 'notesGenerated']), new Set(['productAdapter', 'installFilters', 'installCommand', 'runnerDockerfile', 'installInputs'])];
    for (const other of named) if (other !== key) assert.ok(together.some((g) => g.has(key) && g.has(other)), `${line} names only ${key}, not ${other}`);
  }
  const dir = planted('RT_CAR_TOKEN_FILE', `RT_CAR_TOKEN_FILE=~/.config/${OLD_MACHINE_NAMES.dir}/car.token`);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => committed({ repoRoot: dir }).get('appDir'), /RT_CAR_TOKEN_FILE .* local level/);
});

test('«откати факт …»: each documented rollback, its lines deleted, drifts nothing', { skip }, (t) => {
  const s = committed();
  const project = FACT_KEYS.filter((key) => s.entry(key).levels.includes('project')).map((key) => s.entry(key).variable);
  assert.deepEqual(Object.values(ROLLBACKS).flat().sort(), project.sort(), 'every fact the product file holds is in one documented rollback');
  assert.deepEqual(Object.keys(RELEASE_FIELD).sort(), Object.keys(OLD_RELEASE_FILES).sort(), 'a field for every release key');
  const keyOf = (variable) => FACT_KEYS.find((key) => s.entry(key).variable === variable);
  for (const [name, variables] of [...Object.entries(ROLLBACKS), ['всех', Object.values(ROLLBACKS).flat()]]) {
    const dir = deleted(variables);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const settings = committed({ repoRoot: dir });
    for (const variable of variables) assert.equal(settings.get(keyOf(variable)) ?? null, null, `${name}: ${variable} is gone from the file`);
    assert.deepEqual(drift(settings), {}, `«откати факт ${name}»`);
  }
  const half = deleted(['RT_NOTES_GENERATE']);
  t.after(() => fs.rmSync(half, { recursive: true, force: true }));
  assert.deepEqual(Object.keys(drift(committed({ repoRoot: half }))).sort(), [...GENERATOR_PAIR].sort());
});

test('off is unset: every reader given null takes the old path compared above', { skip }, async () => {
  const off = loadFacts({ env: { RT_PRODUCT_FACTS: 'off' }, settings: committed({ env: { RT_PRODUCT_FACTS: 'off' } }) });
  const on = loadFacts({ env: {}, settings: committed() });
  assert.equal(off.on, false);
  for (const key of FACT_KEYS.filter((k) => !IDENTITY_KEYS.includes(k))) assert.equal(off.get(key), null, `${key} under off`);
  for (const key of CALIBRATION) assert.equal(off.calibrationPlace(key), OLD_PLACES[key], `${key} under off`);
  assert.deepEqual(loadReleaseFiles({ fact: (k) => off.get(k) }), loadReleaseFiles({ fact: (k) => on.get(k) }));
  const unset = loadReleaseFiles({ fact: () => null });
  assert.deepEqual([unset.version, unset.manifest, unset.changelog, unset.client], [OLD_RELEASE_FILES.versionFile, OLD_RELEASE_FILES.versionManifest, OLD_RELEASE_FILES.notesChangelog, OLD_RELEASE_FILES.notesClient]);
  const full = loadReleaseFiles({ fact: (k) => on.get(k) });
  const PAIR = ['notesGenerate', 'notesGenerated'];
  for (const key of Object.keys(OLD_RELEASE_FILES)) {
    const without = (gone) => loadReleaseFiles({ fact: (k) => (gone.includes(k) ? null : on.get(k)) });
    if (PAIR.includes(key)) assert.throws(() => without([key]), /RT_NOTES_GENERATE/, `${key} alone is refused`);
    else assert.deepEqual(without([key]), full, `${key}'s line deleted`);
  }
  assert.deepEqual(loadReleaseFiles({ fact: (k) => (PAIR.includes(k) ? null : on.get(k)) }), full, 'the pair deleted together');
  assert.equal(analyticsSource((k) => off.get(k)), OLD_ANALYTICS_SOURCE);
  const offFact = (k) => off.get(k);
  assert.deepEqual(
    [migrationsDir(offFact, true), functionsDir(offFact, true), importRoots(offFact), analyticsLanding(offFact), sentElsewhere({ root: ROOT, fact: offFact }), FACT_PLACEHOLDERS.product_folders(offFact)],
    [OLD_DATABASE.migrationsDir, OLD_DATABASE.functionsDir, [...OLD_IMPORT_ROOTS], OLD_ANALYTICS_LANDING, OLD_SENT_ELSEWHERE, '^(?:tools/qa)/'],
  );
  const tag = (env) => runnerTag({ root: ROOT, env, settings: committed({ env }) });
  const [tagOn, tagOff] = [tag({}), tag({ RT_PRODUCT_FACTS: 'off' })];
  assert.deepEqual([tagOn.filters, tagOff.filters], [[...OLD_INSTALL_FILTERS], [...OLD_INSTALL_FILTERS]], "both install the first product's selectors");
  assert.equal(tagOn.tag, tagOff.tag, 'one image either way: the drill rebuilds nothing');
  assert.equal(suiteOf({ SUITE_COMMAND: '', SUITE_REPORT: '' }), null, 'off hands the run no suite: today’s commands');
  const [checkOff, checkOn] = await Promise.all([loadReleaseTextCheck({ fact: (k) => off.get(k) }), loadReleaseTextCheck({ fact: (k) => on.get(k) })]);
  assert.equal(checkOff, DOCTRINE_TEXT_CHECK);
  const { BANNED_TERMS } = await import(pathToFileURL(path.join(ROOT, OLD_TEXT_CHECK[1])).href);
  const texts = [read(OLD_RELEASE_FILES.notesClient), '', 'Your top holdings, in one card.', ...BANNED_TERMS.map(({ term }) => `- Now with ${term} included.`)];
  for (const text of texts) assert.deepEqual(checkOn.check(text), bannedInWhatsNew(text), JSON.stringify(text.slice(0, 60)));
});

test('the comparisons read every import form and every rule of both baselines', () => {
  const text = [
    "import d, { a, b as c } from '../lib/x.mjs';",
    "import * as ns from '../lib/y.mjs';",
    "import e, * as all from '../lib/z.mjs';",
    "import {\n  f,\n  g,\n} from '../lib/w.mjs';",
    "import '../lib/side.mjs';",
    "import h from '../lib/v.mjs';",
    "import { own } from './fixtures/own.mjs';",
    "import fs from 'node:fs';",
    "import { far } from '../../elsewhere/u.mjs';",
    "  const { m, n: renamed } = await import('../flows/dyn.mjs');",
    "  const all = await import('../flows/whole.mjs');",
    "const { p } = skip ? {} : await import('../flows/guarded.mjs');",
  ].join('\n');
  assert.deepEqual(importsOf(text, 'qa/test', 'qa'), [
    'qa/lib/x.mjs:default',
    'qa/lib/x.mjs:a',
    'qa/lib/x.mjs:b',
    'qa/lib/y.mjs:*',
    'qa/lib/z.mjs:default',
    'qa/lib/z.mjs:*',
    'qa/lib/w.mjs:f',
    'qa/lib/w.mjs:g',
    'qa/lib/side.mjs:(side effect)',
    'qa/lib/v.mjs:default',
    'qa/flows/dyn.mjs:m',
    'qa/flows/dyn.mjs:n',
    'qa/flows/whole.mjs:*',
    'qa/flows/guarded.mjs:p',
  ]);

  const base = (over) => ({ tool: 't', mode: 'enforce', note: null, rules: {}, reportOnly: {}, ...over });
  const same = base({ rules: { r: 3 } });
  assert.deepEqual(stricterThan(same, same), []);
  assert.deepEqual(stricterThan(base({ rules: { r: 5 } }), base({ rules: { r: 3 } })), [], 'the old copy looser: allowed');
  assert.deepEqual(stricterThan(base({ rules: { r: 2 } }), base({ rules: { r: 3 } })), ['t/r: 2 under 3']);
  assert.deepEqual(stricterThan(base({ rules: { r: 3 } }), base({ reportOnly: { r: 'counted, not held' } })), ['t/r: 3 under Infinity']);
  assert.deepEqual(stricterThan(base({ reportOnly: { r: 'not held' } }), base({ rules: { r: 3 } })), [], 'the old copy reportOnly: looser');
  assert.deepEqual(stricterThan(base({}), base({ rules: { r: 1 } })), ['t/r: 0 under 1']);
  assert.deepEqual(stricterThan(base({ rules: { r: 3 } }), base({ mode: 'report', rules: { r: 3 } })), ['t: mode enforce over report', 't/r: 3 under Infinity']);
  assert.deepEqual(stricterThan(base({ mode: 'report' }), base({ rules: { r: 3 } })), [], 'the old copy not enforced: looser');
});
