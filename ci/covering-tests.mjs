// @ts-check
// The tests that can notice a source file change, mutator's per file (#744), and the affected selector's guards (#750).
import path from 'node:path';

import { systemPrefix } from '../lib/system-root.mjs';

export const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const MODULE = /\.[cm]?[jt]sx?$/;
/** A config is never handed over: Vitest's forceRerunTriggers would make the related run the whole suite. */
const CONFIG = /(?:^|\/)[^/]*\.config\.[^/]+$/;
/** Code that reads what the import graph does not show: fs, a child process, a glob, a URL, a snapshot, `?raw`, a computed import. */
export const READS_FILES =
  /['"`](?:node:)?(?:fs|fs\/promises|child_process)['"`]|\b(?:read\w*Sync|readFile|readdir|opendir\w*|createReadStream|existsSync|l?statSync|globSync|toMatchSnapshot|toMatchFileSnapshot|toThrowErrorMatchingSnapshot)\b|\bimport\.meta\.(?:glob|url)\b|['"`](?:glob|fast-glob|tinyglobby|globby)['"`]|\b(?:from|import)\s*\(?\s*['"`][^'"`\n]*\?[^'"`\n]*['"`]|\b(?:import|require)\(\s*(?:(?!['"`)]|\.\.\.)|`[^`]*\$\{|['"`][^'"`\n]*['"`]\s*\+)/;
const RELATIVE = /\b(?:from|import|require)\s*\(?\s*['"`](\.{1,2}\/[^'"`\n?]*)['"`]/g;
const EXTENSIONS = ['.mjs', '.js', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'];
const SCRIPT = /\.(?:sh|bash)$/;
const BARE = /(?:^|\/)[^./]+$/;
const TEST_SIDE = /(?:^|\/)test\//;
const COMMENT_LINE = /^[ \t]*(?:\/\/|\/\*|\*).*$/gm;
const COMPUTED_IMPORT = /\b(?:import|require)\(\s*(?:(?!['"`)]|\.\.\.)|`[^`]*\$\{|['"`][^'"`\n]*['"`]\s*\+)/;
/** What a test reaches with no name to follow: a folder listed, a glob, git's list or grep, a file name built at run time. */
const UNNAMED = /\b(?:readdir\w*|opendir\w*|globSync|ls-files)\b|['"`](?:glob|fast-glob|tinyglobby|globby|grep)['"`]|import\.meta\.glob\b|\$\{[^}]*\}[\w.-]*\.(?:[cm]?[jt]sx?|sh)\b|\+\s*['"`]\.(?:[cm]?[jt]sx?|sh)['"`]/;
const FRAGMENT_DIR = /\bchangelog\\?\.d\b/;
const NOTE = /^changelog\.d\/\d+\.md$/;
const LANE = /^(?:ci|cloud-reviewer)\/test\/[^/]+\.test\.mjs$/;
/** Every lane test runs it first (`node --test --import`), whatever it imports itself. */
const SETUP = 'lib/test-names.mjs';
/** Core modules whose names lead no test to a file: the registry's readers are data, and stops.mjs starts lane-block.mjs never under a test (rt#2609). */
const NAMES_ONLY = Object.freeze(['lib/settings.mjs', 'lib/stops.mjs']);

/** @typedef {(file: string) => string | null} Read */

/** @param {string} file @param {string} prefix */
const isLane = (file, prefix) => file.startsWith(prefix) && LANE.test(file.slice(prefix.length));
/** The system's lane tests, `ci/test/*.test.mjs` and `cloud-reviewer/test/*.test.mjs`, among `files`. @param {string[]} files @param {string} prefix */
export const laneTests = (files, prefix) => files.filter((f) => isLane(f, prefix));
/** @typedef {{ suite: 'system' | 'app', scope: 'covering' | 'full', reason: string, paths: string[], reach?: { skipped: string[], unbounded: number } }} Covering */
/** @typedef {{ path: string, suite: string, component?: string | null, target?: string | null, files: string[], dirs: string[], exit: number | null, bounded: boolean }} ReachEntry */
/**
 * A reach map as a car's run reads it (#1512): its entries by their path from the system's root; `differ` the files that differ
 * between its commit and the head, `added` those added or removed there or by the car, both from the repository's root.
 * @typedef {{ commit: string, tests: Map<string, ReachEntry>, differ: string[], added: Set<string> }} Reach
 */

/**
 * A glob of the test settings (testGlobList's): one with a `/` tests the path from the app's folder, one without the name.
 * @param {string} glob
 * @returns {{ glob: string, test: (file: string, fromApp: string | null) => boolean }}
 */
export function globTest(glob) {
  const parts = glob.split('/');
  const last = parts.length - 1;
  const part = (/** @type {string} */ p) => p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*').replaceAll('?', '[^/]');
  const source = parts.map((p, i) => (p === '**' ? (i === last ? '.*' : '(?:[^/]+/)*') : part(p) + (i === last ? '' : '/'))).join('');
  const re = new RegExp(`^${source}$`); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- a glob testGlobList let through: parts of [A-Za-z0-9_.@?*-], every metacharacter but * and ? escaped
  return { glob, test: last ? (_file, fromApp) => fromApp != null && re.test(fromApp) : (file) => re.test(path.posix.basename(file)) };
}

/** `file` from the app's folder; null outside it. @param {string} appDir @param {string} file */
export const fromApp = (appDir, file) => (appDir === '.' ? file : file.startsWith(`${appDir}/`) ? file.slice(appDir.length + 1) : null);

/**
 * What every affected run hands `vitest related` beside the change: the app's modules the always globs name, and each module
 * that reads files (the app's tests among them, a helper outside the app too; a config, and a test outside the app, never).
 * @param {{ files: string[], read: Read, appDir: string, globs?: string[] }} tree `files` from the repository's root; `read` null for a missing one
 */
export function guardedModules({ files, read, appDir, globs = [] }) {
  const named = globs.map(globTest);
  return files.filter((f) => {
    if (!MODULE.test(f)) return false;
    const text = read(f);
    if (text == null) return false;
    const inApp = fromApp(appDir, f);
    if (inApp != null && named.some((g) => g.test(f, inApp))) return true;
    const test = TEST_FILE.test(f);
    return (inApp != null ? test || !CONFIG.test(f) : !test && !CONFIG.test(f)) && READS_FILES.test(text);
  });
}

/** The module a relative specifier names, as Node or Vitest finds it; null for none in the tree. @param {string} from @param {string} spec @param {Set<string>} has */
function resolve(from, spec, has) {
  const base = path.posix.join(path.posix.dirname(from), spec).replace(/\/$/, '');
  const stem = base.replace(/\.[cm]?js$/, '');
  const candidates = [base, ...EXTENSIONS.map((e) => base + e), ...EXTENSIONS.map((e) => stem + e), ...EXTENSIONS.map((e) => `${base}/index${e}`)];
  return candidates.find((c) => has.has(c)) ?? null;
}

/** @param {Map<string, Set<string>>} edges @param {string} key @param {string} value */
const add = (edges, key, value) => {
  if (key === value) return;
  if (!edges.has(key)) edges.set(key, new Set());
  edges.get(key)?.add(value);
};

/** Every file `seeds` lead to over `edges`, the seeds too. @param {Map<string, Set<string>>} edges @param {string[]} seeds */
function closure(edges, seeds) {
  const seen = new Set(seeds);
  for (const f of seen) for (const next of edges.get(f) ?? []) seen.add(next);
  return seen;
}

/** Relative imports, comment lines left out, each edge in both directions. @param {Map<string, string>} code @param {Set<string>} has */
function importGraph(code, has) {
  /** @type {Map<string, Set<string>>} */
  const imports = new Map();
  /** @type {Map<string, Set<string>>} */
  const importedBy = new Map();
  /** @type {Set<string>} */
  const unresolved = new Set();
  for (const [f, body] of code) {
    for (const [, spec] of MODULE.test(f) ? body.matchAll(RELATIVE) : []) {
      const to = resolve(f, spec, has);
      if (to) {
        add(imports, f, to);
        add(importedBy, to, f);
      } else unresolved.add(f);
    }
  }
  return { imports, importedBy, unresolved };
}

/**
 * Into `reachedBy`: the files `f` names by file name; for a computed import, the files below its folder it names by stem or folder.
 * @param {string} f @param {string} body @param {{ byName: Map<string, string[]>, runnable: string[] }} tree @param {Map<string, Set<string>>} reachedBy
 */
function addNamed(f, body, { byName, runnable }, reachedBy) {
  const tokens = new Set(body.split(/[^\w.-]+/));
  for (const t of tokens) for (const to of byName.get(t) ?? []) add(reachedBy, to, f);
  if (!MODULE.test(f) || !COMPUTED_IMPORT.test(body)) return;
  const dir = path.posix.dirname(f);
  for (const to of runnable.filter((r) => dir === '.' || r.startsWith(`${dir}/`))) {
    const parts = (dir === '.' ? to : to.slice(dir.length + 1)).split('/');
    const stem = (parts.pop() ?? '').replace(/\..*$/, '');
    if (tokens.has(stem) || parts.some((p) => tokens.has(p))) add(reachedBy, to, f);
  }
}

/**
 * The system's tree as its lane tests run it. `reachedBy` (to → from): relative imports, comment lines left out, and the files
 * a test-side module, a script or code that reads files names (addNamed: a CLI spawned, a source read), SETUP's own modules and
 * NAMES_ONLY apart. `setup`: SETUP's import closure, null when SETUP or an import in it does not resolve. `unbounded`: the lane tests
 * importing a test-side module that lists folders or builds a file's name, which any file can reach.
 * @param {string[]} files @param {Read} text @param {string} prefix @param {(file: string) => boolean} lane
 */
function systemGraph(files, text, prefix, lane) {
  const has = new Set(files);
  const runnable = files.filter((f) => text(f) != null && (MODULE.test(f) || SCRIPT.test(f) || (BARE.test(f) && Boolean(text(f)?.startsWith('#!')))));
  /** @type {Map<string, string[]>} */
  const byName = new Map();
  for (const f of runnable) byName.set(path.posix.basename(f), [...(byName.get(path.posix.basename(f)) ?? []), f]);
  /** @type {Map<string, string>} */
  const code = new Map(runnable.map((f) => [f, (text(f) ?? '').replace(COMMENT_LINE, '')]));
  const { imports, importedBy, unresolved } = importGraph(code, has);
  const reachedBy = new Map([...importedBy].map(([to, from]) => [to, new Set(from)]));
  const setupFile = `${prefix}${SETUP}`;
  const setup = closure(imports, [setupFile]);
  const unfollowed = new Set([...setup, ...NAMES_ONLY.map((f) => `${prefix}${f}`)]);
  for (const [f, body] of code) {
    // The setup reads the stand-ins it names, NAMES_ONLY reads none it names: a test reading those builds their names itself.
    if (!unfollowed.has(f) && (!MODULE.test(f) || TEST_SIDE.test(f) || READS_FILES.test(body))) addNamed(f, body, { byName, runnable }, reachedBy);
  }
  const listing = [...code].filter(([f, body]) => TEST_SIDE.test(f) && MODULE.test(f) && (UNNAMED.test(body) || COMPUTED_IMPORT.test(body))).map(([f]) => f);
  return {
    reachedBy,
    imports,
    code,
    setupFile,
    setup: has.has(setupFile) && ![...setup].some((f) => unresolved.has(f)) ? setup : null,
    unbounded: new Set([...closure(importedBy, listing)].filter(lane)),
  };
}

/** One graph per tree and reader: mutator and the proof ask for many files of one tree. @type {WeakMap<string[], { read: Read, prefix: string, graph: ReturnType<typeof systemGraph> }>} */
const graphs = new WeakMap();

/**
 * The tests that can notice `file` change. The system's: every lane test that reaches it by an import, by a name its file
 * reading or a script runs, or through SETUP, which every lane test runs first; and every unbounded one (systemGraph). A file
 * in SETUP's closure is full; so is a closure that cannot be resolved. A car's fragment, `changelog.d/<n>.md`, maps to the
 * tests of the modules that name its folder, full when none does. The app's: `vitest related` on the file with the guarded
 * modules beside it. `paths` is the system's test files (each one on full), or the app's paths for one `vitest related` (none
 * on full: the whole suite). Any doubt is full, as the affected scope is. With `reach`, an unbounded test the map clears
 * (clearable) and `file` does not reach is left out, and `reach` says which.
 * @param {{ file: string, suite: 'system' | 'app', files: string[], read: Read, appDir?: string, always?: string[], triggers?: string[], prefix?: string, reach?: Reach }} options
 * @returns {Covering}
 */
export function coveringTests({ file, suite, files, read, appDir = '.', always = [], triggers = [], prefix = systemPrefix(), reach }) {
  /** @type {Map<string, string | null>} */
  const texts = new Map();
  /** @type {Read} */
  const text = (f) => {
    if (!texts.has(f)) texts.set(f, read(f));
    return texts.get(f) ?? null;
  };
  const lane = (/** @type {string} */ f) => isLane(f, prefix);
  const suiteOf = () => (suite === 'system' ? files.filter(lane) : []);
  const full = (/** @type {string} */ reason) => /** @type {Covering} */ ({ suite, scope: 'full', reason, paths: suiteOf() });
  const hit = triggers.map(globTest).find((t) => t.test(file, fromApp(appDir, file)));
  if (hit) return full(`${file} changed, and ${hit.glob} makes a run full`);
  if (!files.includes(file) || text(file) == null) return full(`${file} is not in the tree`);
  const fragment = suite === 'system' && file.startsWith(prefix) && NOTE.test(file.slice(prefix.length));
  if (!MODULE.test(file) && !fragment) return full(`${file} is not a module: a test reads it, which no import shows`);
  if (CONFIG.test(file)) return full(`${file} is a config: a tool reads it, which no import shows`);
  if (suite === 'app') {
    return { suite, scope: 'covering', reason: 'vitest related on it and the guarded modules', paths: [...new Set([file, ...guardedModules({ files, read: text, appDir, globs: always })])] };
  }
  if (!file.startsWith(prefix)) return full(`${file} is outside the system: its tests read the product's files, which no import shows`);
  const known = graphs.get(files);
  const graph = known?.read === read && known.prefix === prefix ? known.graph : systemGraph(files, text, prefix, lane);
  graphs.set(files, { read, prefix, graph });
  const picked = systemPicks(file, fragment, graph, prefix);
  if (typeof picked === 'string') return full(picked);
  return { suite, ...narrowed({ reach, graph, prefix, file, picked, lanes: files.filter(lane) }) };
}

/**
 * The covering lane tests of a picked system file: what reaches it and the unbounded ones, less those `reach` skips.
 * @param {{ reach?: Reach, graph: ReturnType<typeof systemGraph>, prefix: string, file: string, picked: { reason: string, reached: Set<string> }, lanes: string[] }} o
 */
function narrowed({ reach, graph, prefix, file, picked, lanes }) {
  const rel = file.slice(prefix.length);
  const skipped = reach ? [...clearable(reach, graph, prefix)].filter(([t, e]) => !picked.reached.has(t) && !reaches(e, rel, reach.added.has(file))).map(([t]) => t) : [];
  const skip = new Set(skipped);
  const paths = lanes.filter((f) => picked.reached.has(f) || (graph.unbounded.has(f) && !skip.has(f)));
  const covering = { scope: /** @type {const} */ ('covering'), reason: picked.reason, paths };
  return reach ? { ...covering, reason: `${picked.reason} the reach map keeps`, reach: { skipped: skipped.toSorted(), unbounded: graph.unbounded.size } } : covering;
}

/** @param {string} p @param {string} dir */
const under = (p, dir) => dir === '.' || p === dir || p.startsWith(`${dir}/`);
/** #1511's "how it reads": one of its files, under a listed folder, or added or removed under a tested one. @param {ReachEntry} e @param {string} p @param {boolean} added */
const reaches = (e, p, added) => e.files.includes(p) || e.dirs.some((d) => under(p, d)) || (added && e.files.some((f) => under(p, f)));

/** @type {WeakMap<Reach, { graph: ReturnType<typeof systemGraph>, tests: Map<string, ReachEntry> }>} */
const clearables = new WeakMap();

/**
 * The unbounded lane tests the map may stand for: a bounded entry that exited 0, of the test's own lane and no target's, that
 * no file differing since the map's commit reaches, neither as the test, a module it or the setup imports, nor by the entry.
 * @param {Reach} reach @param {ReturnType<typeof systemGraph>} graph @param {string} prefix
 */
function clearable(reach, graph, prefix) {
  const known = clearables.get(reach);
  if (known?.graph === graph) return known.tests;
  const differ = reach.differ.map((p) => ({ p, rel: p.startsWith(prefix) ? p.slice(prefix.length) : null, added: reach.added.has(p) }));
  /** @type {Map<string, ReachEntry>} */
  const tests = new Map();
  for (const test of graph.unbounded) {
    const rel = test.slice(prefix.length);
    const e = reach.tests.get(rel);
    const suite = Object.entries(LANE_DIRS).find(([, dir]) => rel.startsWith(dir))?.[0];
    if (!e || e.bounded !== true || e.exit !== 0 || e.suite !== suite || e.component != null || e.target != null) continue;
    const own = closure(graph.imports, [test, graph.setupFile]);
    if (!differ.some((d) => own.has(d.p) || (d.rel != null && reaches(e, d.rel, d.added)))) tests.set(test, e);
  }
  clearables.set(reach, { graph, tests });
  return tests;
}

/** Above this share of the lane tests a car's lanes run whole: #1230's proof selects about half for one module and its note. */
const FALLBACK_SHARE = 0.55;
const LANE_DIRS = Object.freeze({ reviewer: 'cloud-reviewer/test/', ci: 'ci/test/' });
/** What the lanes' `*.test.ts` glob runs and LANE does not read. */
const UNREAD_LANE = /^(?:ci|cloud-reviewer)\/test\/[^/]+\.test\.ts$/;

/** @typedef {{ scope: 'full', reason: string } | { scope: 'affected', reason: string, total: number, reviewer: string[], ci: string[], reach?: { commit: string, skipped: number, kept: number } }} LaneSelection */

/** `${reason}: a, b` for each reason, at most three names each. @param {[string, string][]} picks */
function reasonsOf(picks) {
  /** @type {Map<string, string[]>} */
  const by = new Map();
  for (const [file, reason] of picks) by.set(reason, [...(by.get(reason) ?? []), file]);
  return [...by].map(([reason, named]) => `${reason}: ${named.slice(0, 3).join(', ')}${named.length > 3 ? ` and ${named.length - 3} more` : ''}`).join('; ');
}

/**
 * The system's lanes for a car's `changed` files: each one's covering tests, the changed lane tests among them. Full when
 * coveringTests is for any file, for a lane test it cannot read, for a helper that throws, or above `share` of the lane tests.
 * `reach`: the map, whose skipped unbounded tests the reason counts, or why there is none, which the reason says.
 * @param {{ changed: string[], files: string[], read: Read, prefix?: string, share?: number, reach?: Reach | { none: string } }} options
 * @returns {LaneSelection}
 */
export function laneSelection({ changed, files, read, prefix = systemPrefix(), share = FALLBACK_SHARE, reach }) {
  const full = (/** @type {string} */ reason) => /** @type {LaneSelection} */ ({ scope: 'full', reason });
  try {
    const unread = files.find((f) => f.startsWith(prefix) && UNREAD_LANE.test(f.slice(prefix.length)));
    if (unread) return full(`${unread} is a lane test the covering tests do not read`);
    const total = laneTests(files, prefix).length;
    const map = mapOf(reach);
    const picked = new Set();
    /** @type {[string, string][]} */
    const picks = [];
    /** @type {Covering[]} */
    const covers = [];
    for (const file of changed) {
      const c = coveringTests({ file, suite: 'system', files, read, prefix, reach: map });
      if (c.scope === 'full') return full(c.reason);
      for (const p of c.paths) picked.add(p);
      picks.push([file, c.reason]);
      covers.push(c);
    }
    if (picked.size > share * total) return full(`${picked.size} of the ${total} lane test files cover the change, above the ${share} share that runs them all`);
    const of = (/** @type {string} */ dir) => files.filter((f) => picked.has(f) && f.startsWith(`${prefix}${dir}`));
    return withReach({ scope: 'affected', reason: reasonsOf(picks), total, reviewer: of(LANE_DIRS.reviewer), ci: of(LANE_DIRS.ci) }, reach, covers);
  } catch (error) {
    return full(`the covering tests could not be worked out: ${error instanceof Error ? error.message : error}`);
  }
}

/** @param {Reach | { none: string } | undefined} reach */
const mapOf = (reach) => (reach && 'tests' in reach ? reach : undefined);

/**
 * The lanes with what the map did: the unbounded tests every changed file's covering tests skip, or why there was no map.
 * @param {LaneSelection & { scope: 'affected' }} lanes @param {Reach | { none: string } | undefined} reach @param {Covering[]} covers
 * @returns {LaneSelection}
 */
function withReach(lanes, reach, covers) {
  if (!reach) return lanes;
  if ('none' in reach) return { ...lanes, reason: `${lanes.reason}; reach: no map (${reach.none})` };
  const skipped = covers.reduce((left, c) => left.filter((f) => c.reach?.skipped.includes(f)), covers[0]?.reach?.skipped ?? []).length;
  const kept = (covers[0]?.reach?.unbounded ?? 0) - skipped;
  return { ...lanes, reason: `${lanes.reason}; ${skipped} unbounded tests skipped by the reach map of ${reach.commit.slice(0, 8)}`, reach: { commit: reach.commit, skipped, kept } };
}

/**
 * What reaches a system file, or why the run is full. A car's note: its readers (the files that name its folder) and what imports
 * or runs one of them directly.
 * @param {string} file @param {boolean} fragment @param {ReturnType<typeof systemGraph>} graph @param {string} prefix
 * @returns {string | { reason: string, reached: Set<string> }}
 */
function systemPicks(file, fragment, { reachedBy, code, setup, setupFile }, prefix) {
  if (!setup) return `${setupFile}, which every lane test runs first, or an import of it is not in the tree`;
  if (setup.has(file)) return `${file} is in ${setupFile}'s imports, which every lane test runs first`;
  if (!fragment) return { reason: 'the tests that import, run or read it, and every unbounded one', reached: closure(reachedBy, [file]) };
  const readers = [...code].filter(([f, body]) => f.startsWith(prefix) && FRAGMENT_DIR.test(body)).map(([f]) => f);
  if (!readers.length) return `${file} is a car's note, and no module of the system names its folder`;
  const early = readers.find((r) => setup.has(r));
  if (early) return `${file} is a car's note, and ${early}, which every lane test runs first, names its folder`;
  const reason = `the tests that read its folder or import or run one of the ${readers.length} modules that do, and every unbounded one`;
  return { reason, reached: new Set(readers.flatMap((r) => [r, ...(reachedBy.get(r) ?? [])])) };
}
