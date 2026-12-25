// node rational-trains/ci/runner-tag.mjs [--stage <dir>] [--dockerfile <file>] | --manager | --words [--prepared]: the
// product adapter's manager, or its run command, separator and exec words a line each (#1935); else the runner image's tag, a hash
// of what the install depends on (lockfile, workspace, dependency fields, Dockerfile), never scripts or versions.
// The Dockerfile's two slots are filled from the product adapter and RT_INSTALL_FILTERS, and the tag hashes THAT file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { holdsSecret, secretNamed } from '../cloud-reviewer/lib/scrub.mjs';
import { references, unpinned } from './image-pins.mjs';
import { loadFacts, NONE } from '../lib/product.mjs';
import { JS, lockfileOf, managerOf as adapterManager, selection, wordsOf } from '../lib/seams/product-adapter.mjs';
import { nodeFloor } from '../lib/runtime.mjs';
import { ConfigError, isMainModule, loadSettings, PRODUCT_FILE } from '../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../lib/system-root.mjs';

export const DOCKERFILE = `${systemPrefix()}ci/test-runner.Dockerfile`;
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'packageManager', 'pnpm', 'engines', 'name'];
// The scripts the install itself runs: a changed postinstall changes what the image holds.
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'preprepare', 'postprepare'];
const WORKSPACE_DEPS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const MANAGER_SLOT = '# runner-tag.mjs: the package manager Node does not bring, at the version the product pins (#1936)';
const INSTALL_SLOT = "# runner-tag.mjs: the product's install, by its adapter and RT_INSTALL_FILTERS (#1936)";
/** What a manager's install leaves that the image need not keep. @type {Record<string, string>} */
const CLEAN = { pnpm: 'pnpm store prune', npm: 'npm cache clean --force' };
/** The manager the image's Node brings, whatever an adapter names its scripts manager: every other is installed at its pin. */
const BROUGHT = 'npm';
// #1936: the first product's selectors under RT_PRODUCT_FACTS=off, and the note its image was built with, so its tag holds; both go with #1581.
export const OLD_INSTALL_FILTERS = Object.freeze(['@ratio/app...', '@ratio/mcp...']);
const OLD_INSTALL_NOTE = "# Only the app and what it depends on: the marketing site has no tests, and a\n# smaller image is pulled faster at the start of every run (#468). The MCP\n# Worker (apps/mcp, #1479) too: its Vitest runs in the product's\n# test:services lane.";
export const NPM_INSTALL = installRun(JS, 'npm', []);
export const NO_INSTALL = '# RT_INSTALL_COMMAND=none: the product installs nothing';
const NOTHING = 'RT_INSTALL_COMMAND is none: the runner installs nothing';

/**
 * The workspace's package folders, in pnpm-workspace.yaml's order (each pattern's matches sorted): `dir`, `dir/*`,
 * `dir/**`, and `!pattern` taken out. @param {string} root @returns {string[]} relative folders holding a package.json
 */
export function workspaceDirs(root) {
  const file = path.join(root, 'pnpm-workspace.yaml');
  if (!fs.existsSync(file)) return [];
  /** @type {string[]} */
  const patterns = [];
  const unquote = (/** @type {string} */ item) => item.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  const refuse = (/** @type {string} */ what) => {
    throw new ConfigError(`pnpm-workspace.yaml's packages: ${what}. The runner's tag reads a block list (\`- "dir/*"\`) or one flow list (\`[dir/*, other]\`), and stops rather than hash no package`);
  };
  let inPackages = false;
  let seen = false;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const key = raw.match(/^packages:\s*(.*?)\s*$/);
    if (key) {
      seen = true;
      const rest = key[1].replace(/\s+#.*$/, '');
      if (rest === '' || rest.startsWith('#')) inPackages = true;
      else if (/^\[[^\]]*\]$/.test(rest)) {
        inPackages = false;
        patterns.push(...rest.slice(1, -1).split(',').map(unquote).filter(Boolean));
      } else refuse(`${JSON.stringify(rest.slice(0, 80))} is neither`);
    } else if (/^[^\s#]/.test(raw)) {
      // Only a top-level key or value ends the list: YAML, and pnpm 10.33, read items after a top-level `# …` as the same list.
      inPackages = false;
    }
    else if (inPackages && raw.trim() && !raw.trim().startsWith('#')) {
      const m = raw.match(/^\s+-\s+(['"]?)([^'"#[\]{}]+?)\1\s*(?:#.*)?$/);
      if (!m) refuse(`the line ${JSON.stringify(raw.trim().slice(0, 80))} is not one item of the list`);
      patterns.push(m[2].trim());
    }
  }
  if (seen && !patterns.length) refuse('the list names no folder');
  const has = (rel) => fs.existsSync(path.join(root, rel, 'package.json'));
  /** @param {string} rel @param {boolean} deep @returns {string[]} */
  const below = (rel, deep) => {
    const at = path.join(root, rel);
    if (!fs.existsSync(at) || !fs.statSync(at).isDirectory()) return [];
    /** @type {string[]} */
    const out = [];
    for (const name of fs.readdirSync(at).sort()) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const child = rel ? `${rel}/${name}` : name;
      if (!fs.statSync(path.join(root, child)).isDirectory()) continue;
      if (has(child)) out.push(child);
      if (deep) out.push(...below(child, true));
    }
    return out;
  };
  /** @param {string} pattern */
  const expand = (pattern) => {
    const p = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
    if (p.endsWith('/**')) return below(p.slice(0, -3), true);
    if (p.endsWith('/*')) return below(p.slice(0, -2), false);
    if (p.includes('*')) throw new ConfigError(`pnpm-workspace.yaml names ${JSON.stringify(pattern)}: the runner's tag reads dir, dir/* and dir/** only`);
    return has(p) ? [p] : [];
  };
  const out = [];
  for (const pattern of patterns.filter((x) => !x.startsWith('!'))) for (const dir of expand(pattern)) if (!out.includes(dir)) out.push(dir);
  const excluded = new Set(patterns.filter((x) => x.startsWith('!')).flatMap((x) => expand(x.slice(1))));
  return out.filter((d) => !excluded.has(d));
}

/**
 * The system's Dockerfile with its two slots filled: the manager's own install (null: Node brings it) and the product's.
 * @param {string} text @param {string | null} block @param {string} install @returns {string}
 */
export function renderSystem(text, block, install) {
  for (const slot of [MANAGER_SLOT, INSTALL_SLOT]) {
    const found = text.split('\n').filter((l) => l === slot).length;
    if (found !== 1) throw new ConfigError(`${DOCKERFILE} has ${found} lines \`${slot}\`, and the runner's tag needs exactly one`);
  }
  return text.replace(`${MANAGER_SLOT}\n${block == null ? '\n' : ''}`, () => (block == null ? '' : `${block}\n`)).replace(INSTALL_SLOT, () => install);
}

/** A manager's install line: the adapter's words, the selectors, then its clean-up. @param {import('../lib/seams/product-adapter.mjs').Adapter} adapter @param {string} manager @param {string[]} filters */
function installRun(adapter, manager, filters) {
  const clean = CLEAN[manager] ? ` && ${CLEAN[manager]}` : '';
  return `RUN ${adapter.managers[manager].install}${filters.map((f) => ` --filter "${f}"`).join('')}${clean}`;
}

/**
 * The manager's own install where Node does not bring it: the version the root package.json pins (packageManager).
 * @param {string} root @param {string} manager @returns {string}
 */
function managerBlock(root, manager) {
  const file = path.join(root, 'package.json');
  const pin = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).packageManager : undefined;
  const m = typeof pin === 'string' ? pin.match(/^([a-z][a-z0-9-]*)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?:\+[0-9A-Za-z.]+)?$/) : null;
  if (m?.[1] !== manager) throw new ConfigError(`package.json's packageManager is ${pin == null ? 'unset' : JSON.stringify(String(pin).slice(0, 80))}: the runner's image installs ${manager} at the version the product pins there: "${manager}@" and an exact version x.y.z`);
  return `# The version the root package.json pins (packageManager).\nRUN npm install -g ${manager}@${m[2]} && ${CLEAN.npm}`;
}

/**
 * The packages pnpm itself selects for `filters`, by pnpm 10.33's selectors (checked against `pnpm ls --filter`): a `^`
 * beside `...` selects the neighbours ONLY; no exclusion but every package. A selector naming no package is refused.
 * @param {{ dir: string, pkg: any }[]} packages @param {string[]} filters @returns {Set<string>} selected folders
 */
export function pnpmSelection(packages, filters) {
  const byName = new Map(packages.filter((p) => p.pkg.name != null).map((p) => [p.pkg.name, p]));
  const byDir = new Map(packages.map((p) => [p.dir, p]));
  const depsOf = (p) => WORKSPACE_DEPS.flatMap((f) => Object.keys(p.pkg[f] ?? {})).filter((n) => byName.has(n));
  const glob = (pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  /**
   * The packages reached from `from` by one step of `step` or more: never `from` themselves unless a step reaches them.
   * @param {{ dir: string, pkg: any }[]} from @param {(p: { dir: string, pkg: any }) => { dir: string, pkg: any }[]} step
   */
  const reach = (from, step) => {
    const out = new Set();
    const todo = [...from];
    while (todo.length) {
      for (const q of step(/** @type {{ dir: string, pkg: any }} */ (todo.pop()))) {
        if (out.has(q.dir)) continue;
        out.add(q.dir);
        todo.push(q);
      }
    }
    return out;
  };
  const dependencies = (p) => depsOf(p).map((n) => byName.get(n));
  const dependents = (p) => packages.filter((q) => depsOf(q).includes(p.pkg.name));
  /** What one selector names, with its `...` neighbours. @param {string} selector @returns {Set<string>} folders */
  const named = (selector) => {
    const bare = selector.replace(/^!/, '');
    const core = bare.replace(/^\.\.\.\^?/, '').replace(/\^?\.\.\.$/, '');
    if (!core) throw new ConfigError(`RT_INSTALL_FILTERS has ${JSON.stringify(selector)}, which names no package`);
    const byPath = core.startsWith('.');
    const re = glob(byPath ? path.posix.normalize(core).replace(/\/+$/, '') || '.' : core);
    const hits = packages.filter((p) => re.test(byPath ? p.dir : (p.pkg.name ?? '')));
    if (!hits.length) throw new ConfigError(`RT_INSTALL_FILTERS has ${JSON.stringify(selector)}, and no package of the workspace (the root's package.json or pnpm-workspace.yaml's) is ${JSON.stringify(core)}: the runner would install nothing for it`);
    // `^` next to the `...`: pnpm's "exclude self".
    const self = !/^\.\.\.\^|\^\.\.\.$/.test(bare);
    const out = new Set(self ? hits.map((p) => p.dir) : []);
    // `...name`: what depends on it. `name...`: what it depends on, and with both, what its dependents depend on.
    const up = bare.startsWith('...') ? reach(hits, dependents) : new Set();
    for (const dir of up) out.add(dir);
    if (bare.endsWith('...')) for (const dir of reach([...hits, ...[...up].map((d) => /** @type {{ dir: string, pkg: any }} */ (byDir.get(d)))], dependencies)) out.add(dir);
    return out;
  };
  const including = filters.filter((f) => !f.startsWith('!'));
  const base = including.length ? new Set(including.flatMap((s) => [...named(s)])) : new Set(packages.map((p) => p.dir));
  for (const dir of filters.filter((f) => f.startsWith('!')).flatMap((f) => [...named(f)])) base.delete(dir);
  return base;
}

/**
 * The selectors the image installs: RT_INSTALL_FILTERS's, none for none or unset (the whole workspace), and the first
 * product's under RT_PRODUCT_FACTS=off; its own, in any order, are written as its image always had them.
 * @param {string | null} value @param {boolean} on whether the product's facts are read @returns {{ filters: string[], old: boolean }}
 */
function filtersOf(value, on) {
  const asked = value == null ? (on ? [] : [...OLD_INSTALL_FILTERS]) : value === NONE ? [] : value.split(' ');
  const old = asked.length === OLD_INSTALL_FILTERS.length && asked.every((f) => OLD_INSTALL_FILTERS.includes(f));
  return { filters: old ? [...OLD_INSTALL_FILTERS] : asked, old };
}

/**
 * The runner's tag and what it is made of, for the checkout at `root`.
 * @param {{ root: string, env?: Record<string, string | undefined>, settings?: import('../lib/settings.mjs').Settings }} options
 */
export function runnerTag({ root, env = process.env, settings }) {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const facts = loadFacts({ env, settings: settings ?? loadSettings({ env, repoRoot: root, root }) });
  const value = facts.get('installFilters');
  const install = facts.get('installCommand');
  const own = facts.get('runnerDockerfile');
  const inputs = facts.get('installInputs');
  const adapterValue = facts.get('productAdapter');
  if (own != null || (install != null && install !== NONE)) return imageTag({ root, read, install, own, inputs, value, adapterValue });
  if (inputs != null) throw new ConfigError(`RT_INSTALL_INPUTS is ${JSON.stringify(inputs.slice(0, 80))}, and RT_INSTALL_COMMAND is ${install ?? 'unset'}: the inputs are an install command's, so the key is left out`);
  const template = read(DOCKERFILE);
  if (install === NONE) return noInstallTag({ read, value, rendered: renderSystem(template, null, NO_INSTALL) });
  const manager = managerOf(root, install, adapterValue);
  const adapter = selection(root, adapterValue).adapter ?? JS;
  const lock = /** @type {import('../lib/seams/product-adapter.mjs').Lockfile} */ (lockfileOf(adapter, (f) => fs.existsSync(path.join(root, f)))).file;
  const block = manager === BROUGHT ? null : managerBlock(root, manager);
  if (manager !== 'pnpm') return lockTag({ root, read, value, manager, lock, said: adapter.managers[manager].install, rendered: renderSystem(template, block, installRun(adapter, manager, [])) });

  const { filters, old } = filtersOf(value, facts.on);
  const run = installRun(adapter, manager, filters);
  const rendered = renderSystem(template, block, old ? `${OLD_INSTALL_NOTE}\n${run}` : run);
  const dirs = workspaceDirs(root);
  // Every manifest is hashed and goes up, whatever the filters: the frozen lockfile names them all.
  const hashed = ['package.json', ...dirs.map((d) => `${d}/package.json`)];
  if (filters.length) pnpmSelection(hashed.map((rel) => ({ dir: path.posix.dirname(rel), pkg: JSON.parse(read(rel)) })), filters);

  const hash = crypto.createHash('sha256');
  // Only TRACKED .npmrc and .pnpmfile.cjs count and go up: an untracked .npmrc is where a personal registry token lives.
  const optional = ['.npmrc', '.pnpmfile.cjs'].filter((rel) => tracked(root, rel));
  const present = [...['pnpm-workspace.yaml'].filter((rel) => fs.existsSync(path.join(root, rel))), ...optional];
  const entry = (/** @type {string} */ rel) => `${rel}\0${present.includes(rel) ? read(rel) : '(none)'}\0`;
  hash.update(`${lock}\0${read(lock)}\0`);
  hash.update(entry('pnpm-workspace.yaml'));
  hash.update(`${DOCKERFILE}\0${rendered}\0`);
  for (const rel of ['.npmrc', '.pnpmfile.cjs']) hash.update(entry(rel));
  for (const rel of hashed) hash.update(manifestEntry(rel, JSON.parse(read(rel))));
  return { tag: hash.digest('hex').slice(0, 16), manager, filters, dockerfile: rendered, staged: [lock, ...present, ...hashed], hashed };
}

/**
 * Why every run refuses the image profile the settings declare (the runner's tag, #457, #1315); null for none declared, or one it takes.
 * @param {{ root: string, settings: import('../lib/settings.mjs').Settings }} options @returns {string | null}
 */
export function profileRefused({ root, settings }) {
  const facts = loadFacts({ settings });
  const install = facts.get('installCommand');
  if (facts.get('runnerDockerfile') == null && facts.get('installInputs') == null && (install == null || install === NONE)) return null;
  try {
    runnerTag({ root, settings });
    return null;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.message;
  }
}

/** @param {string} root @param {string} rel @returns {boolean} whether git tracks `rel` in `root` */
function tracked(root, rel) {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', rel], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** One manifest's share of the tag: its dependency fields and the scripts install runs. @param {string} rel @param {any} pkg */
const manifestEntry = (rel, pkg) => `${rel}\0${JSON.stringify([...DEP_FIELDS.map((f) => [f, pkg[f] ?? null]), ...INSTALL_SCRIPTS.map((s) => [s, pkg.scripts?.[s] ?? null])])}\0`;

/**
 * The product's package manager, the product adapter's (#1935): by the root's lockfile while RT_INSTALL_COMMAND is unset;
 * npm, which ships with Node, for none or a command of the image's profile (#457).
 * @param {string} root @param {string | null} [install] RT_INSTALL_COMMAND; null: unset
 * @param {string | null} [adapter] RT_PRODUCT_ADAPTER; null: unset, left out: the facts' @returns {string}
 */
export const managerOf = (root, install = null, adapter = undefined) => adapterManager(root, install, adapter);

/**
 * A tag by another manager's lockfile (npm's): its install of the whole package, hashed from the lockfile, its Dockerfile,
 * a tracked .npmrc and package.json.
 * @param {{ root: string, read: (rel: string) => string, value: string | null, manager: string, lock: string, said: string, rendered: string }} options
 */
function lockTag({ root, read, value, manager, lock, said, rendered }) {
  noFilters(value, `the product installs with ${manager} (${lock}): ${said} installs the whole package`);
  const pkg = JSON.parse(read('package.json'));
  if (pkg.workspaces != null) throw new ConfigError(`package.json names ${manager} workspaces, which the runner's tag does not read: it stages the root's package.json and ${lock} alone, and stops rather than build an image without the workspaces' manifests`);
  const optional = ['.npmrc'].filter((rel) => tracked(root, rel));
  const hash = crypto.createHash('sha256');
  hash.update(`${lock}\0${read(lock)}\0`);
  hash.update(`${DOCKERFILE}\0${rendered}\0`);
  hash.update(`.npmrc\0${optional.length ? read('.npmrc') : '(none)'}\0`);
  hash.update(manifestEntry('package.json', pkg));
  return { tag: hash.digest('hex').slice(0, 16), manager, filters: [], dockerfile: rendered, staged: [lock, ...optional, 'package.json'], hashed: ['package.json'] };
}

/**
 * RT_INSTALL_COMMAND=none: no install line, so only the Dockerfile and package.json's install fields make the tag.
 * @param {{ read: (rel: string) => string, value: string | null, rendered: string }} options
 */
function noInstallTag({ read, value, rendered }) {
  noFilters(value, NOTHING);
  const hash = crypto.createHash('sha256');
  hash.update(`${DOCKERFILE}\0${rendered}\0`);
  hash.update(manifestEntry('package.json', JSON.parse(read('package.json'))));
  return { tag: hash.digest('hex').slice(0, 16), manager: 'npm', filters: [], dockerfile: rendered, staged: ['package.json'], hashed: ['package.json'] };
}

/** @param {string | null} value RT_INSTALL_FILTERS @param {string} because why this install takes no selectors */
function noFilters(value, because) {
  if (value != null && value !== NONE) throw new ConfigError(`RT_INSTALL_FILTERS is ${JSON.stringify(value.slice(0, 80))}, and ${because}, so the key is none or left out`);
}

/** The declared install with RT_INSTALL_FILTERS's selectors, which only a pnpm install takes, and none unless named (#457). @param {string} install @param {string | null} value */
function withFilters(install, value) {
  const head = /^pnpm install\b/;
  if (!head.test(install)) noFilters(value, `RT_INSTALL_COMMAND (${JSON.stringify(install.slice(0, 80))}) is not a pnpm install: the selectors are pnpm's`);
  if (value == null || value === NONE) return install;
  return install.replace(head, `pnpm install${value.split(' ').map((f) => ` --filter "${f}"`).join('')}`);
}

/** What every run needs of a product's own image (#457): Node of the system's floor, git and bash, checked as it is built. */
function needs() {
  const major = Number(nodeFloor(systemRoot())?.split('.')[0] ?? 0);
  return `RUN node -e "if (+process.versions.node.split('.')[0] < ${major}) { console.error('the runner needs Node ${major} or later, and this image has ' + process.version); process.exit(1); }" && git --version && bash --version > /dev/null`;
}

/** The word a command runs, past its leading NAME=value assignments. @param {string} install @returns {string} */
const commandWord = (install) => /^(?:[A-Za-z_]\w*=(?:\\.|"[^"]*"|'[^']*'|[^\s"'\\])*\s+)*(\S*)/.exec(install)?.[1] ?? '';

/**
 * The managers a declared install needs and Node does not bring: the one its command runs, and the adapter's scripts
 * manager where the reference knows it (uv is no npm package).
 * @param {string} root @param {import('../lib/seams/product-adapter.mjs').Adapter} adapter @param {string} install @returns {string | null}
 */
function commandBlock(root, adapter, install) {
  const word = commandWord(install);
  const needed = [Object.hasOwn(adapter.managers, word) ? word : BROUGHT, Object.hasOwn(JS.managers, adapter.scripts) ? adapter.scripts : BROUGHT];
  const blocks = [...new Set(needed)].filter((m) => m !== BROUGHT).map((m) => managerBlock(root, m));
  return blocks.length ? blocks.join('\n') : null;
}

/**
 * A declared image profile (#457): the product's Dockerfile, or the system's with its install slot filled (and
 * commandBlock's managers), then the install over RT_INSTALL_INPUTS. The tag hashes that Dockerfile and the inputs'
 * bytes, and reads no lockfile.
 * @param {{ root: string, read: (rel: string) => string, install: string | null, own: string | null, inputs: string | null, value: string | null, adapterValue: string | null }} options
 */
function imageTag({ root, read, install, own, inputs, value, adapterValue }) {
  // A link is no file of the repository: its target, perhaps outside it, would go up with the build's context.
  const isFile = (/** @type {string} */ rel) => fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false })?.isFile() === true && fs.realpathSync(path.join(root, rel)) === path.join(fs.realpathSync(root), rel);
  if (install == null) throw new ConfigError(`RT_RUNNER_DOCKERFILE is ${own}, and RT_INSTALL_COMMAND is unset: an image of the product's own installs by its command, or none, never by a lockfile. Set RT_INSTALL_COMMAND in ${PRODUCT_FILE}`);
  if (own != null && !isFile(own)) throw new ConfigError(`RT_RUNNER_DOCKERFILE is ${own}, which is not a file of the repository: the runner's image is built from it`);
  const files = [...new Set(inputs?.split(' ') ?? [])].sort();
  if (install !== NONE && !files.length) throw new ConfigError(`RT_INSTALL_COMMAND is ${JSON.stringify(install.slice(0, 80))}, and RT_INSTALL_INPUTS is unset: name the files it reads in ${PRODUCT_FILE} (pyproject.toml uv.lock, say), which the runner's image is installed from and its tag made of`);
  const missing = files.find((rel) => !isFile(rel));
  if (missing) throw new ConfigError(`RT_INSTALL_INPUTS names ${missing}, which is not a file of the repository: the runner's image is installed from those files`);
  const bytes = secretFree(root, files);
  if (install === NONE) noFilters(value, NOTHING);
  const run = install === NONE ? NO_INSTALL : `RUN ${withFilters(install, value)}`;
  const adapter = selection(root, adapterValue).adapter ?? JS;
  const block = own == null ? commandBlock(root, adapter, install) : null;
  const rendered = own == null ? renderSystem(read(DOCKERFILE), block, run) : `${read(own).trimEnd()}\n\n${needs()}\nWORKDIR /app\nCOPY manifests/ ./\n${run}\n`;
  const hash = crypto.createHash('sha256').update(`Dockerfile\0${rendered}\0`);
  for (const [rel, content] of bytes) hash.update(`${rel}\0`).update(content).update('\0');
  const warnings = own == null ? [] : unpinned(references(read(own), 'dockerfile')).map((r) => `${own}:${r.line}: ${r.keyword === 'FROM' ? 'FROM ' : r.keyword}${r.image} has no digest; pin its multi-platform index (node ${systemPrefix()}ci/image-pins.mjs --resolve ${r.image})`);
  return { tag: hash.digest('hex').slice(0, 16), manager: 'npm', filters: [], dockerfile: rendered, staged: files, hashed: files, warnings };
}

/** The build uploads the inputs and the image keeps them (#1315). @param {string} root @param {string[]} files @returns {[string, Buffer][]} */
function secretFree(root, files) {
  const untracked = files.find((rel) => !tracked(root, rel));
  if (untracked) throw new ConfigError(`RT_INSTALL_INPUTS names ${untracked}, which git does not track: an untracked or ignored file is where a local token lives, and the runner's image keeps every input`);
  const named = files.find(secretNamed);
  if (named) throw new ConfigError(`RT_INSTALL_INPUTS names ${named}, a credential's file by its name (the upload's rule): the runner's image keeps every input, and never one of those`);
  const bytes = files.map((rel) => /** @type {[string, Buffer]} */ ([rel, fs.readFileSync(path.join(root, rel))]));
  const holding = bytes.find(([, content]) => holdsSecret(content.toString('latin1')));
  if (holding) throw new ConfigError(`RT_INSTALL_INPUTS names ${holding[0]}, which holds a secret's shape (the upload's scan): the runner's image keeps every input, so the secret moves out of it`);
  return bytes;
}

/** @param {string[]} argv */
/** --manager and --words. @param {string[]} argv */
function wordsCli(argv) {
  try {
    // The run's own folder, not git's: the cloud run's /app is the uploaded tree, with no repository.
    const root = process.cwd();
    const facts = loadFacts({ settings: loadSettings({ repoRoot: root, root }) });
    const [install, adapter] = [facts.get('installCommand'), facts.get('productAdapter')];
    if (argv[0] === '--manager') process.stdout.write(`${managerOf(root, install, adapter)}\n`);
    else {
      const words = wordsOf(root, { install, prepared: argv.includes('--prepared'), value: adapter });
      process.stdout.write(`${words.pm}\n${words.separator}\n${words.exec.join(' ')}\n`);
    }
    return 0;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(`runner-tag: ${error.message}`);
    return 1;
  }
}

function main(argv) {
  if (argv[0] === '--manager' || argv[0] === '--words') return wordsCli(argv);
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const arg = (flag) => {
    const at = argv.indexOf(flag);
    return at === -1 ? null : argv[at + 1];
  };
  try {
    const r = runnerTag({ root });
    // A product's image is warned about, never refused, until products have had a release to pin it (#1502).
    for (const line of r.warnings ?? []) console.error(`runner-tag: warning: ${line}`);
    const stage = arg('--stage');
    // Every manifest of the workspace goes up, whatever the filters: the frozen lockfile names them all.
    if (stage) {
      fs.mkdirSync(stage, { recursive: true });
      for (const rel of r.staged) {
        fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true });
        fs.copyFileSync(path.join(root, rel), path.join(stage, rel));
      }
    }
    const out = arg('--dockerfile');
    if (out) {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, r.dockerfile);
    }
    process.stdout.write(r.tag + '\n');
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`runner-tag: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
