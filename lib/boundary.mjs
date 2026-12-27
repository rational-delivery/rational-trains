#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/boundary.mjs [root]: prints every file on no side (TOP, TOOLS, HOSTED, SEAMS) and every
// PRODUCT_VALUES entry whose place no longer writes its value; exit 1 if anything. docs/designs/rational-trains-boundary.md explains them.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COPY_FILE } from '../ci/copy-integrity.mjs';
import { fileAt, LAID_MANIFEST, manifestOf, sha256 } from './laid.mjs';
import { PIN_FILE, readPin } from './pin.mjs';
import { OLD_PRODUCT_LABEL, OLD_WORKTREE_PREFIX, productLabel, REPO_ROOT } from './product.mjs';
import { filesUnder, hostPathOf, PRODUCT_SKILLS, skillOf, skillProblems, SKILLS_HOST, SKILLS_SOURCE } from './skills.mjs';
import { SYSTEM_FOLDER, systemPrefix } from './system-root.mjs';

/** @typedef {'system' | 'product' | 'host'} Side */
/** @typedef {Exclude<Side, 'host'>} Owner */
// `notUploaded` (the cloud upload lacks it) and `planned` (placed before it exists): absent is not a stale entry.

/**
 * A folder with a trailing slash; a 'host' entry's files are each in HOSTED.
 * @type {Readonly<Record<string, { side: Side, why: string, notUploaded?: boolean, planned?: boolean }>>}
 */
export const TOP = Object.freeze({
  [`${SYSTEM_FOLDER}/`]: { side: 'system', why: 'the system itself: the trains, the journal, the reviewers, the cloud runner and their names (#950), the words its roles are given, prompts/ (#1444), and its skills, skills/ (#1423)' },
  'rational-trains.env.example': { side: 'system', why: "the template of the deployment's names file: config.mjs reads rational-trains.env at the checkout's root, and the template sits where the file is made (#944)" },
  'rational-trains.product.conf': { side: 'product', why: 'what the product hands the system: its app, its QA folder, its flag registry (#950)' },
  [COPY_FILE]: { side: 'product', why: "the record of the product's committed copy of the system (ci/copy-integrity.mjs): where it stands, rational-trains/ is that copy, the product's own, with no system side and no system release there (rt#86)", planned: true },
  [PIN_FILE]: { side: 'product', why: 'the release the product runs, by its digest and source (lib/pin.mjs): where it stands, rational-trains/ is laid from that release and git ignores it, with no system side and no system release there (#2444)', planned: true },
  '.rational/': { side: 'product', why: "the product's calibration of the system, measured from its own runs, not chosen: the ratchet's baselines and the hot files (decision D12 of Discussion 1169, #1545), moved here from rational-trains/ by #1550; placed before it existed (`planned`) until #1551 found it in the tree" },
  '.github/': { side: 'host', why: 'GitHub fixes where issue templates live; each file is in HOSTED' },
  '.claude/': { side: 'host', why: "Claude Code fixes where a project's skills live; each file is in HOSTED, a skill's as the copy of its source in rational-trains/skills/ (#1423)" },
  '.gitignore': { side: 'product', why: "the repository's own ignore list" },
  '.gstack/': { side: 'product', why: "gstack's own folder in the product, a person's optional tool: the system reads nothing in it", notUploaded: true },
  '.nojekyll': { side: 'product', why: 'the GitHub Pages marker of the old site' },
  '.semgrep.yml': { side: 'product', why: "the product's Semgrep rules: the static stage runs them, the rules are about the product's code" },
  '.semgrepignore': { side: 'product', why: "what Semgrep skips in the product's code" },
  '.gitleaks.toml': { side: 'product', why: "what the secret scan lets go in the product's repository, each with its reason: the static stage's gitleaks reads it, and so does gitleaks run by hand (#673)" },
  '.gitleaksignore': { side: 'product', why: "the secret scan's history baseline: real secrets already in the repository's history, each with its issue (#673)" },
  '.prettierrc': { side: 'product', why: "how Prettier formats the product's code: `pnpm run format` and `format:check` read it (#1540)" },
  '.prettierignore': { side: 'product', why: "what Prettier leaves alone: the system's folder, release and generated files, and the files read as text, each with its reason (#1540)" },
  '.git-blame-ignore-revs': { side: 'product', why: "the commits git blame skips: the product's one Prettier reformat, so blame shows who wrote a line, not who formatted it (#1540)" },
  '.wrangler/': { side: 'product', why: "Cloudflare's cache for the app's Pages project" },
  'AGENTS.md': { side: 'product', why: "the working rules every coding agent in this repository reads; it points at the system's, which live in rational-trains/instructions/ and load on demand (#1443)" },
  'CHANGELOG.md': { side: 'product', why: "the product's release notes; the system writes each release's entry from changelog.d/" },
  'CLAUDE.md': { side: 'product', why: "Claude Code's entry to AGENTS.md and the product doctrine, and its list of the system's instruction files" },
  'CNAME': { side: 'product', why: "the old site's domain" },
  'README.md': { side: 'product', why: "the repository's front page; it points at rational-trains/README.md" },
  'VERSION': { side: 'product', why: "the product's version, which the system's release writes" },
  'apps/': { side: 'product', why: 'the app and the marketing site' },
  'changelog.d/': { side: 'product', why: "each car's release notes until its train releases: the product's words in a place the system's release reads" },
  'docs/': { side: 'product', why: "the knowledge base, one index for both sides; the system's design pages are named in rational-trains/README.md and move with it" },
  'functions/': { side: 'product', why: "the marketing site's Cloudflare Functions" },
  'osv-scanner.toml': { side: 'product', why: "the product's accepted vulnerabilities, which the static stage's OSV check reads" },
  'package.json': { side: 'product', why: "the workspace root; its test:reviewer, test:ci and test:cloud scripts run the system's lanes (SEAMS)" },
  'packages/': { side: 'product', why: "the auth e-mails' templates" },
  'pnpm-lock.yaml': { side: 'product', why: "the workspace's lockfile" },
  'pnpm-workspace.yaml': { side: 'product', why: 'the workspace; rational-trains/ is outside it and installs nothing' },
  'scripts/': { side: 'product', why: "one-off evaluations of the app's Supabase functions" },
  'services/': { side: 'product', why: "the services the app calls (the product's AI service)" },
  'supabase/': { side: 'product', why: "the app's database, migrations and Supabase functions" },
  'tools/': { side: 'product', why: "the product's own tooling; each folder is in TOOLS" },
});

/** @type {Readonly<Record<string, { side: Owner, why: string }>>} */
export const TOOLS = Object.freeze({
  'qa/': { side: 'product', why: "the app's end-to-end flows, the mobile sweep's pages and test accounts, and the server that serves a build to both: product configuration, handed to the system as RT_QA_DIR" },
});

/**
 * Placed by hand; skills' entries come from their sources (skillEntries); never the system's own workflows, which no copy carries (#339).
 * `factoryOnly`: the factory's own, which no product holds, so its absence from a product's tree is not a stale entry (#1048).
 * @type {Readonly<Record<string, { side: Owner, why: string, factoryOnly?: boolean }>>}
 */
const PLACED = Object.freeze({
  '.github/ISSUE_TEMPLATE/autopilot-train.md': { side: 'system', why: "a train's control issue: the system's data, in the one place GitHub reads templates from" },
  '.github/ISSUE_TEMPLATE/ambulance-train.md': { side: 'system', why: "an ambulance train's control issue, as above" },
  '.github/ISSUE_TEMPLATE/train-close-out.md': { side: 'system', why: "a train's close-out, as above" },
  '.github/ISSUE_TEMPLATE/bug-report.md': { side: 'system', why: "an outside person's report on the system, read as data through lib/issue-guard.mjs; the factory's own, never in a copy (#954)", factoryOnly: true },
  '.github/SECURITY.md': { side: 'system', why: "the system's security policy, where GitHub reads it: private vulnerability reporting, never a public issue; the factory's own, never in a copy (#954)", factoryOnly: true },
  '.github/ISSUE_TEMPLATE/securities.md': { side: 'product', why: "the text policy's three questions for a reader-facing issue" },
});

/** @param {string} root @returns {Record<string, { side: Owner, why: string }>} */
const skillEntries = (root) =>
  Object.fromEntries(
    filesUnder(root, SKILLS_SOURCE)
      .filter((f) => skillOf(f))
      .map((f) => [String(hostPathOf(f)), { side: /** @type {Owner} */ ('system'), why: `a tracked copy of ${f}, the skill's one source (#1423): Claude Code reads a project's skills only from ${SKILLS_HOST}` }]),
  );

/** @param {string} root @returns {Record<string, { side: Owner, why: string }>} */
const productSkillEntries = (root) =>
  Object.fromEntries(
    filesUnder(root, SKILLS_HOST)
      .filter((f) => PRODUCT_SKILLS.includes(String(skillOf(f))))
      .map((f) => [f, { side: /** @type {Owner} */ ('product'), why: "a product's own skill, named in PRODUCT_SKILLS (lib/skills.mjs): it has no source in rational-trains/skills/" }]),
  );

export const HOSTED = Object.freeze({ ...PLACED, ...skillEntries(REPO_ROOT), ...productSkillEntries(REPO_ROOT) });

// Every file outside rational-trains/ whose code (comments aside) names rational-trains/.
/** @type {Readonly<Record<string, string>>} */
export const SEAMS = Object.freeze({
  'package.json': "the system's three test lanes and the cloud run, started from the workspace root as `pnpm run ...`",
  '.semgrep.yml': "the Semgrep scan's targets name the system's four script folders, the scope tools/ had before #950",
  '.gitleaks.toml': "the secret scan lets go the made-up tokens of two of the system's own tests (ci/test/e2e.test.mjs, cloud-reviewer/test/train-dispatch.test.mjs), by path (#673)",
  'apps/app/vite.config.mjs': "the app's Vitest takes its worker count from the lanes' shared budget (train/lane-budget.mjs, #964)",
  'apps/app/src/test/flags/flagOwnership.test.js': "the flag guard: the app's test reads the context the cloud run uploads (ci/flag-context.mjs, #685)",
  'apps/app/src/test/flags/problemLoggingFlag.test.js': "the flag guard's comparison, run over one flag (ci/flag-context.mjs)",
  'apps/app/scripts/generate-db-types.mjs': 'the database types are generated only when the migration ledgers agree (quality/migration-ledger.mjs)',
  'services/oraculus/deploy.sh': "the service deploys into this deployment's project (lib/config.mjs, #944)",
  'services/oraculus/tools/check.mjs': "the service's check reads its table through the journal's seam (lib/config.mjs, quality/journal.mjs, #945)",
  'services/oraculus/tools/ensure-table.mjs': "the service's table is made through the journal's seam, as above",
  'services/oraculus/tools/try.mjs': "the service's try-out reads its rows through the journal's seam, as above",
  'tools/qa/sweep-lib.mjs': "the sweep's dev Supabase is this deployment's (lib/config.mjs, #944)",
  '.rational/hot-files.json': "data, not a call: the hot files the lanes plan around name the system's own files where cars met on them (instructions/, quality/), and the test that holds every path (#704, moved here by #1550)",
});

// The system's design pages: they move with rational-trains/, and rational-trains/README.md links them.
export const SYSTEM_DOCS = Object.freeze([
  'docs/designs/train-lanes.md',
  'docs/designs/train-dispatcher.md',
  'docs/designs/quality-metrics.md',
  'docs/designs/cloud-reviewer.md',
  'docs/designs/conductor-rules.md',
  'docs/designs/rational-trains-boundary.md',
  'docs/designs/rational-trains-settings.md',
  'docs/designs/the-move.md',
  'docs/designs/ambulance-train.md',
  // A product's static-analysis pages describe its own configs and baselines; the system keeps its own checks': rt#86
  'docs/designs/static-analysis/rt-jscpd.md',
  'docs/designs/static-analysis/rt-max-lines.md',
  'docs/designs/second-deployment.md',
  'docs/designs/market-evaluation.md',
]);

// A touch here says nothing of a car's side: counting these would call half the cars "both".
/** @type {Readonly<Record<string, string>>} */
export const SHARED = Object.freeze({
  'docs/': "one knowledge base with one index for both sides; only the system design pages (SYSTEM_DOCS) are the system's",
  'AGENTS.md': "the rules every agent reads, with the pointers to the system's instruction files",
  'CLAUDE.md': "Claude Code's entry to AGENTS.md, which lists the system's instruction files",
  'README.md': "the repository's front page, which points at both",
  'CHANGELOG.md': 'every release writes its entry here, whichever side its cars were on',
  'changelog.d/': 'every car writes its fragment here, whichever side it is on',
  'VERSION': 'every release writes it',
});

// Cut at its first wildcard: `pages/property/**` -> `pages/property/`.
/** @param {unknown} touch */
function touchPath(touch) {
  let t = String(touch ?? '').trim().replace(/^\.\//, '').replace(/^\/+/, '');
  if (/[*?[]/.test(t)) {
    const parts = t.split('/');
    const at = parts.findIndex((p) => /[*?[]/.test(p));
    t = at > 0 ? `${parts.slice(0, at).join('/')}/` : '';
  }
  return t;
}

/** @param {string} t @returns {{ side: Owner | 'shared' | null, why: string } | null} */
function rootedSide(t) {
  const parts = t.split('/');
  const top = parts.length > 1 ? `${parts[0]}/` : parts[0];
  if (top === 'docs/') {
    if (SYSTEM_DOCS.includes(t)) return { side: 'system', why: 'a system design page (SYSTEM_DOCS)' };
    return { side: 'shared', why: SHARED['docs/'] };
  }
  if (SHARED[top]) return { side: 'shared', why: SHARED[top] };
  if (top === '.github/' || top === '.claude/') {
    if (HOSTED[t]) return { side: HOSTED[t].side, why: HOSTED[t].why };
    const under = Object.entries(HOSTED).filter(([f]) => f.startsWith(t.endsWith('/') ? t : `${t}/`));
    const sides = [...new Set(under.map(([, e]) => e.side))];
    if (sides.length === 1) return { side: sides[0], why: `HOSTED lists ${under.length === 1 ? under[0][0] : `${under.length} files`} under it` };
    if (sides.length > 1) return { side: null, why: "a host's folder that holds both sides' files: name the file" };
    // A skill not written yet: the copy of a source a car will make.
    if (skillOf(t)) return { side: PRODUCT_SKILLS.includes(String(skillOf(t))) ? 'product' : 'system', why: `a skill's copy: the system's, from its source in ${SKILLS_SOURCE}, unless PRODUCT_SKILLS names it` };
    return null;
  }
  if (top === 'tools/' && parts.length > 2) return TOOLS[`${parts[1]}/`] ? { side: TOOLS[`${parts[1]}/`].side, why: TOOLS[`${parts[1]}/`].why } : null;
  const entry = TOP[top];
  return entry && entry.side !== 'host' ? { side: entry.side, why: entry.why } : null;
}

// The same name, or the same tail at a folder boundary.
/** @param {string} file @param {string} t */
const namedBy = (file, t) => (t.endsWith('/') ? `/${file}`.includes(`/${t}`) : file === t || file.endsWith(`/${t}`));

/** The file by which a tree says its rational-trains/ is a release, the pin over a copy's record left beside it; null for none. @param {string[]} files */
export const recordIn = (files) => [PIN_FILE, COPY_FILE].find((f) => files.includes(f)) ?? null;

/** What a product holds the system as, in words. @param {string | null} record recordIn's @param {(file: string) => string} [tick] */
export const heldAs = (record, tick = (f) => f) => (record === PIN_FILE ? `a release named by ${tick(PIN_FILE)}` : `a copy (${tick(COPY_FILE)})`);

/** A tree holding either record is a product that owns its rational-trains/: no touch is the system's there: rt#86 @param {string[]} files */
export const holdsCopy = (files) => recordIn(files) !== null;

/**
 * A car's touches inside rational-trains/ that no refresh makes: in a copy, the rooted ones of a car that leaves COPY_FILE alone; under
 * a pin, every one, a name or a tail of the laid folder's files too, since no commit carries it. @param {string[]} touches @param {string[]} files
 */
export function copyEdits(touches, files = []) {
  const record = recordIn(files);
  const paths = touches.map(touchPath);
  if (!record || (record === COPY_FILE && paths.includes(COPY_FILE))) return [];
  return touches.filter((_, i) => paths[i].startsWith(`${SYSTEM_FOLDER}/`) || (record === PIN_FILE && laidAlone(paths[i], files)));
}

/** Whether a name or a tail is the laid folder's alone; never one that may be a path from the root, a file the car makes there. @param {string} t @param {string[]} files */
function laidAlone(t, files) {
  if (!t || isListed(t) || (t.includes('/') && files.some((f) => f.startsWith(topOf(t))))) return false;
  const matches = files.filter((f) => namedBy(f, t));
  return matches.length > 0 && matches.every((f) => f.startsWith(`${SYSTEM_FOLDER}/`));
}

const topOf = (/** @type {string} */ t) => (t.includes('/') ? `${t.split('/')[0]}/` : t);
/** Whether the lists place it, so it is read from the root. @param {string} t */
const isListed = (t) => Boolean(TOP[topOf(t)] || TOP[t] || SHARED[topOf(t)] || SHARED[t]);

/**
 * A rooted path is placed by the lists even if it does not exist yet; a bare name by the tree files it names, all one side.
 * @param {string} touch
 * @param {string[]} files
 * @returns {{ side: 'system' | 'product' | 'shared' | null, why: string }}
 */
export function sideOf(touch, files = []) {
  const placed = listedSide(touch, files);
  if (placed.side === 'system' && holdsCopy(files)) return { side: 'product', why: `${placed.why}, and here the product's own: the tree holds ${recordIn(files)}` };
  if (placed.side !== 'shared' && layoutOf(files) === 'root' && rootSide(touch, files)) return { side: 'system', why: analyserWhy(touchPath(touch)) ?? `the system's own: this repository is the system (${OWN} at its root)` };
  return placed;
}

/** @param {string} touch @param {string[]} files @returns {{ side: 'system' | 'product' | 'shared' | null, why: string }} */
function listedSide(touch, files) {
  const t = touchPath(touch);
  if (!t) return { side: null, why: 'names no path' };
  if (isListed(t)) {
    const placed = rootedSide(t);
    return placed ?? { side: null, why: "in a host's place, and not in HOSTED: say whose it is there" };
  }
  const matches = files.filter((f) => namedBy(f, t));
  if (!matches.length) return { side: null, why: 'neither a path from the root nor the name of a file in the tree: write it from the root' };
  const sides = [...new Set(matches.map((f) => rootedSide(f)?.side ?? null))];
  if (sides.length === 1 && sides[0]) return { side: sides[0], why: `names ${matches.length === 1 ? matches[0] : `${matches.length} files`}` };
  return { side: null, why: `names ${matches.length} files on different sides (${matches.slice(0, 3).join(', ')}${matches.length > 3 ? ', …' : ''}): write it from the root` };
}

const NAMED_PATH = /(?<![\w.:/#@-])(?:[\w.-]+\/)+[\w.-]*|(?<![\w./:#@-])[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|sh|md|json|ya?ml|sql|toml|conf)\b/g;

/** `owner/repo#N` is a reference, not a path. @param {string} text @returns {string[]} */
export const namedPaths = (text) =>
  [...String(text ?? '').matchAll(NAMED_PATH)].filter((m) => String(text)[m.index + m[0].length] !== '#').map((m) => m[0].replace(/[.,;]+$/, ''));

const OWN = 'lib/boundary.mjs';

/**
 * At the root an analyser's config is the system's before the tree holds it: the owner's ruling on rt#888
 * @type {Readonly<Record<string, string>>}
 */
const ROOT_ANALYSERS = Object.freeze({
  '.semgrep.yml': "the system's Semgrep rules: in the system's own repository the factory measures itself as its own product (the owner's ruling, rt#888)",
  '.semgrepignore': "what Semgrep skips in the system's own code: in the system's own repository it is the system's (the owner's ruling, rt#888)",
});

/** @param {string | null | undefined} t */
const analyserWhy = (t) => (t && Object.hasOwn(ROOT_ANALYSERS, t) ? ROOT_ANALYSERS[t] : undefined);

/** `root`: the tree is the system's own repository, this file at its top: rt#164 @param {string[]} files @returns {'copy' | 'nested' | 'root'} */
export function layoutOf(files) {
  if (holdsCopy(files)) return 'copy';
  return files.includes(OWN) && !files.some((f) => f.startsWith(`${SYSTEM_FOLDER}/`)) ? 'root' : 'nested';
}

/** At the root, a path the tree holds, or one under a folder of its own the lists do not place, is the system's. @param {string} named @param {string[]} files */
function rootSide(named, files) {
  const t = touchPath(named);
  if (!t) return null;
  const top = t.includes('/') ? `${t.split('/')[0]}/` : '';
  const own = Boolean(analyserWhy(t)) || files.some((f) => namedBy(f, t)) || (top && !TOP[top] && files.some((f) => f.startsWith(top)));
  return own ? 'system' : null;
}

/**
 * The copy's files count as the system's here, unlike sideOf: rt#122
 * @param {string} text
 * @param {string[]} files
 * @returns {'system' | 'product' | 'both' | 'none'}
 */
export function namedSide(text, files = []) {
  const root = layoutOf(files) === 'root';
  const sides = [...new Set(namedPaths(text).map((p) => (root && rootSide(p, files)) || listedSide(p, files).side))].filter((s) => s === 'system' || s === 'product');
  return sides.length === 2 ? 'both' : sides[0] ?? 'none';
}

/**
 * Every text naming only the system's files: RT_SYSTEM_REPO, else the system's label where no copy is held: rt#122
 * At the root the system's repository is this one (rt#164), and a text naming nothing has no vote beside one that names a place: #2253
 * @param {string[]} texts
 * @param {{ files?: string[], systemRepo?: string | null }} [where]
 * @returns {{ repo: string | null, label: string }}
 */
export function itemPlace(texts, { files = [], systemRepo = null } = {}) {
  const root = layoutOf(files) === 'root';
  const sides = texts.map((t) => namedSide(t, files));
  const named = root ? sides.filter((s) => s !== 'none') : sides;
  const votes = named.length ? named : sides;
  if (!votes.every((s) => s === 'system')) return { repo: null, label: SIDE_LABELS.product };
  if (systemRepo && !root) return { repo: systemRepo, label: SIDE_LABELS.system };
  return { repo: null, label: holdsCopy(files) ? SIDE_LABELS.product : SIDE_LABELS.system };
}

/** `both`: a car that wants splitting; `none`: the planner's label stands. @param {string[]} touches @param {string[]} files */
export function carSide(touches, files = []) {
  const placed = touches.map((touch) => ({ touch, ...sideOf(touch, files) }));
  const sides = [...new Set(placed.map((p) => p.side).filter((s) => s === 'system' || s === 'product'))].sort();
  return { side: sides.length === 2 ? 'both' : sides[0] ?? 'none', touches: placed };
}

export const SYSTEM_PROMPTS = `${systemPrefix()}prompts/`;

/** @param {string} text */
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A system prompt naming a product folder or one of `words`: those reach a prompt only through RT_REVIEW_FACTS.
 * @param {string[]} files
 * @param {(file: string) => string} read
 * @param {string[]} [words]
 * @returns {string[]}
 */
export function promptProblems(files, read, words = []) {
  const dirs = Object.entries(TOP)
    .filter(([entry, e]) => e.side === 'product' && entry.endsWith('/'))
    .map(([entry]) => entry);
  const problems = [];
  for (const file of files.filter((f) => f.startsWith(SYSTEM_PROMPTS))) {
    const text = read(file);
    for (const dir of dirs) if (new RegExp(`(?:^|[^\\w./~-])${escaped(dir)}`).test(text)) problems.push(`${file}: names ${dir}, a folder of the product's (TOP): the product's facts go in its facts page (RT_REVIEW_FACTS)`);
    for (const word of words) if (word && text.includes(word)) problems.push(`${file}: says ${JSON.stringify(word.slice(0, 60))}, the product's: its facts go in its facts page (RT_REVIEW_FACTS)`);
  }
  return problems;
}

// Exactly one on every car and every issue; the product's is read when asked, never at import.
export const SIDE_LABELS = Object.freeze({
  system: 'rational-trains',
  get product() {
    return productLabel();
  },
});

/** @param {string} name @returns {'system' | 'product' | undefined} */
export const sideOfLabel = (name) => (name === SIDE_LABELS.system ? 'system' : name === SIDE_LABELS.product ? 'product' : undefined);

const ROOT = REPO_ROOT;

/** @param {string} text */
export const codeOf = (text) =>
  String(text)
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|#|\*|\/\*)/.test(line))
    .join('\n');

const CODE = /\.(?:[cm]?[jt]sx?|sh|json|ya?ml|toml)$|(?:^|\/)Dockerfile$/;
// Generated from other files: data, never a call.
const GENERATED = /\.generated\./;

/** @param {string[]} files relative, with forward slashes @param {(file: string) => string} read @returns {string[]} */
export function boundaryProblems(files, read) {
  const problems = [];
  const tops = new Set();
  const tools = new Set();
  for (const file of files) {
    const parts = file.split('/');
    tops.add(parts.length > 1 ? `${parts[0]}/` : parts[0]);
    if (parts[0] === 'tools' && parts.length > 2) tools.add(`${parts[1]}/`);
    if (parts[0] === 'tools' && parts.length === 2) problems.push(`${file}: a file at the top of tools/; put it in a folder and place the folder in TOOLS`);
    if ((parts[0] === '.github' || parts[0] === '.claude') && !file.startsWith(SKILLS_HOST) && !PLACED[file]) problems.push(`${file}: in a host's fixed place but not in HOSTED: say whose it is`);
    if (parts[0] !== SYSTEM_FOLDER && CODE.test(file) && !GENERATED.test(file) && !SEAMS[file] && codeOf(read(file)).includes(`${SYSTEM_FOLDER}/`)) {
      problems.push(`${file}: its code names rational-trains/ but it is not in SEAMS: move it into the system, or say why the product calls the system there`);
    }
  }
  for (const top of [...tops].sort()) if (!TOP[top]) problems.push(`${top}: a new top-level entry: place it in TOP (the system's files go under rational-trains/)`);
  for (const dir of [...tools].sort()) if (!TOOLS[dir]) problems.push(`tools/${dir}: a new folder of tools/: place it in TOOLS (the system's go under rational-trains/)`);
  for (const top of Object.keys(TOP)) if (!tops.has(top) && !TOP[top].notUploaded && !TOP[top].planned) problems.push(`${top}: in TOP but not in the tree: take it out of the list`);
  for (const dir of Object.keys(TOOLS)) if (!tools.has(dir)) problems.push(`tools/${dir}: in TOOLS but not in the tree: take it out of the list`);
  for (const [file, { factoryOnly }] of Object.entries(PLACED)) if (!factoryOnly && !files.includes(file)) problems.push(`${file}: in HOSTED but not in the tree: take it out of the list`);
  problems.push(...skillProblems(files, read));
  for (const file of Object.keys(SEAMS)) if (!files.includes(file)) problems.push(`${file}: in SEAMS but not in the tree: take it out of the list`);
  return problems;
}

// The first product's values still in the system's code (tests and comments aside), each with the issue that moves it; where a
// product's name is written at all is the taboo scan's (lib/taboo.mjs): #448

/** @typedef {{ values: string[], places: string[], decision: 'filed', issue: number, why: string }} ValueEntry */

/** @type {readonly ValueEntry[]} */
export const PRODUCT_VALUES = Object.freeze([
  {
    values: ['VERSION', 'CHANGELOG.md', 'whats-new.md', 'changelog.generated.json'],
    places: ['rational-trains/ci/run-tests.sh', 'rational-trains/cloud-reviewer/car-report.mjs', 'rational-trains/cloud-reviewer/lib/diff.mjs', 'rational-trains/quality/human.mjs', 'rational-trains/report/queries.sql', 'rational-trains/train/plan-check.mjs', 'rational-trains/train/plan-lint.mjs', 'rational-trains/train/release-queue.mjs', 'rational-trains/train/versions.mjs', 'rational-trains/train/watch/rt-version.mjs'],
    decision: 'filed',
    issue: 1943,
    why: "the first product's release files, read, classified or named outside release-files.mjs, which hands them in (#1548); the views cannot read a fact and need them rendered",
  },
  { values: ['Andy'], places: ['rational-trains/train/ambulance.mjs'], decision: 'filed', issue: 496, why: "OLD_LIST_NAME_496: the decision list's wording before rt#471, matched back by madeBefore and isAmbulanceMade for one release, so a re-run over an old list files no duplicate" },
  { values: ['ratio-cloud-test', 'ratio-cloud-e2e', 'ratio-quality', 'ratio-reviews'], places: ['rational-trains/lib/files.mjs'], decision: 'filed', issue: 496, why: "OLD_CACHES: the caches' names before rt-<what> (#453), read while a machine has only the old folder, for one release" },
  {
    values: ['ratio-train', 'ratio-train-watchdog', 'ratio-trains', 'ratio-dispatcher'],
    places: ['rational-trains/lib/settings.mjs', 'rational-trains/train/dispatch.sh', 'rational-trains/train/notify.sh'],
    decision: 'filed',
    issue: 496,
    why: "OLD_MACHINE_NAMES: the machine's folder, watchdog units, tmux socket and dispatcher worktree before rt-* (#494), read beside the new names for one release; the shell scripts carry their own copy",
  },
  { values: ['RATIO_'], places: ['rational-trains/lib/env-names.mjs', 'rational-trains/lib/settings-page.mjs', 'rational-trains/train/notify.sh'], decision: 'filed', issue: 496, why: "OLD_SWITCH_PREFIX: the environment switches' names before RT_* (#608), read when the new name is unset for one release; notify.sh carries its own copy, and the settings page names them" },
  {
    values: ['ratio-app', 'ratio.software', 'ratio', 'VERSION', 'CHANGELOG.md', 'whats-new.md', 'changelog.generated.json'],
    places: ['rational-trains/lib/product.mjs', 'rational-trains/quality/views/v_cars.sql', 'rational-trains/quality/views/v_dora_deploys.sql', 'rational-trains/quality/views/v_trains.sql', 'rational-trains/train/release-files.mjs', 'rational-trains/train/train-release.mjs'],
    decision: 'filed',
    issue: 1581,
    why: "OLD_PRODUCTION, OLD_RELEASE_FILES, WHATS_NEW and the views' arm for the first deployment's live: each is handed in already and kept as the old path (the boundary page's table)",
  },
]);

const VALUE_CODE = /\.(?:[cm]?[jt]sx?|sh|json|ya?ml|toml|sql)$|Dockerfile$/;
// This file is left out: naming the product is its lists' job.
const SELF = `${SYSTEM_FOLDER}/${OWN}`;
/** @param {string} file */
const isSystemCode = (file) => file.startsWith(`${SYSTEM_FOLDER}/`) && file !== SELF && !/(?:^|\/)test\//.test(file) && !/\.test\./.test(file) && VALUE_CODE.test(file);

/** Not part of a longer name unless it ends in - or _ (a prefix); a dot also as `\.`. @param {string} value */
export const valuePattern = (value) =>
  new RegExp(`(?<![\\w-])${value.replace(/[*+?^${}()|[\]\\]/g, '\\$&').replace(/\./g, '\\\\?\\.')}${/[-_]$/.test(value) ? '' : '(?![\\w-])'}`); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- value is a literal of this file (PRODUCT_VALUES, MOVED_VALUES) or a deployment name config.mjs validated, with every metacharacter escaped: no free input reaches it

/**
 * Comment lines left out (SQL's `--` too).
 * @param {string[]} files
 * @param {(file: string) => string} read
 * @param {string[]} values
 * @returns {Map<string, string[]>}
 */
function valueHits(files, read, values) {
  /** @type {[string, RegExp][]} */
  const patterns = values.map((v) => [v, valuePattern(v)]);
  /** @type {Map<string, string[]>} */
  const hits = new Map(values.map((v) => [v, []]));
  for (const file of files.filter(isSystemCode)) {
    const opener = file.endsWith('.sql') ? /^\s*(?:--|\/\*|\*)/ : /^\s*(?:\/\/|#|\*|\/\*)/;
    // Keeps the code after a block comment closed on its line (a JSDoc cast).
    const code = String(read(file))
      .split('\n')
      .map((line) => line.replace(/^\s*\/\*.*?\*\//, ''))
      .filter((line) => !opener.test(line))
      .join('\n');
    for (const [v, p] of patterns) if (p.test(code)) /** @type {string[]} */ (hits.get(v)).push(file);
  }
  return hits;
}

/**
 * @param {string[]} files
 * @param {(file: string) => string} read
 * @param {readonly ValueEntry[]} [entries]
 * @returns {string[]}
 */
export function valueProblems(files, read, entries = PRODUCT_VALUES) {
  const problems = [];
  const hits = valueHits(files, read, [...new Set(entries.flatMap((e) => e.values))]);
  for (const e of entries) {
    const label = e.values.join(', ');
    if (!(e.why?.length > 20)) problems.push(`${label}: says no why`);
    if (!Number.isInteger(e.issue)) problems.push(`${label}: filed, but names no issue`);
    for (const place of e.places) if (!e.values.some((v) => /** @type {string[]} */ (hits.get(v)).includes(place))) problems.push(`${place}: placed for ${label}, which it no longer writes: take it off the list`);
  }
  return problems;
}

// The blank-product smoke (ci/system-smoke.mjs) fails a check that prints one of these, unless BLANK_LEAKS names it.
// None may come back: each is now a key the product gives.
export const MOVED_VALUES = Object.freeze([
  { value: '0.5', key: 'RT_VERSION_LINE', issue: 1924 },
  { value: 'apps/app', key: 'RT_APP_DIR', issue: 950 },
  { value: 'Warsaw', key: 'RT_TIME_ZONE', issue: 68 },
  { value: 'RATIO', key: 'RT_SYSTEM_NAME', issue: 470 },
  { value: OLD_WORKTREE_PREFIX, key: 'RT_WORKTREE_PREFIX', issue: 1973 },
  { value: 'ratio-tools', key: 'RT_RUNNER_REPOSITORY', issue: 609 },
  { value: 'ratio-probe', key: 'RT_PROBE_JOB', issue: 609 },
  { value: 'ratio-coverage-daily', key: 'RT_COVERAGE_JOB', issue: 609 },
  { value: 'ratio-software-github-io', key: 'RT_PREVIEW_PROJECT', issue: 1640 },
]);

/** @typedef {{ check: string, values: string[], decision: 'filed', issue: number, why: string }} LeakEntry */

/** @type {readonly LeakEntry[]} */
export const BLANK_LEAKS = Object.freeze([
  { check: 'the release files', values: ['VERSION', 'apps/app', 'CHANGELOG.md', 'whats-new.md', 'changelog.generated.json'], decision: 'filed', issue: 1581, why: "OLD_RELEASE_FILES: a product that names no release file is handed the first product's, the old path until the move" },
  { check: "the product's production and previews", values: ['ratio.software', 'ratio', 'ratio-app'], decision: 'filed', issue: 1581, why: "OLD_PRODUCTION: a product that names no production or Pages project is handed the first product's, the old path until the move" },
  { check: 'the deployment check', values: [OLD_PRODUCT_LABEL], decision: 'filed', issue: 545, why: "OLD_PRODUCT_LABEL: an unset label reads the core's fallback, and the check's warning prints the line that pins it until 0.8.0 removes the fallback (#796)" },
]);

/** @param {readonly string[]} [names] the deployment's own */
export const blankValues = (names = []) => [...new Set([...MOVED_VALUES.map((m) => m.value), ...PRODUCT_VALUES.flatMap((e) => e.values), ...names])];

/** A file on disk or a link to one; never a directory or a link to one (#2205). @param {string} dir @param {string} f */
const isTreeFile = (dir, f) => {
  if (!f || f.endsWith('/')) return false;
  try {
    return fs.statSync(path.join(dir, f)).isFile();
  } catch {
    return false;
  }
};

/** The files of a pinned root's laid release, which git ignores; none where the folder is not the pin's. @param {string} dir @returns {string[]} */
function laidFiles(dir) {
  const pin = readPin(dir);
  const bytes = pin && fileAt(path.join(dir, LAID_MANIFEST));
  const manifest = bytes && sha256(bytes) === pin.manifest ? manifestOf(bytes) : null;
  return Object.keys(manifest?.files ?? {}).filter((f) => isTreeFile(dir, f));
}

/** Tracked or untracked, never ignored but for a laid release's: a pinned root lists what a committed copy would. @param {string} dir @returns {string[]} */
export function treeFiles(dir) {
  return [...new Set([...gitFiles(dir), ...laidFiles(dir)])];
}

/** The cloud upload has no .git, so it reads through an empty index of its own. @param {string} dir @returns {string[]} */
function gitFiles(dir) {
  if (fs.existsSync(path.join(dir, '.git'))) {
    const out = execFileSync('git', ['-C', dir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return out.split('\0').filter((f) => isTreeFile(dir, f));
  }
  const index = fs.mkdtempSync(path.join(os.tmpdir(), 'names-index-'));
  try {
    execFileSync('git', ['init', '-q', index], { stdio: 'ignore' });
    const out = execFileSync('git', ['--git-dir', path.join(index, '.git'), '--work-tree', dir, 'ls-files', '-z', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return out.split('\0').filter((f) => isTreeFile(dir, f));
  } finally {
    fs.rmSync(index, { recursive: true, force: true });
  }
}

const isMain = () => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const root = path.resolve(process.argv[2] ?? ROOT);
  const read = (/** @type {string} */ f) => fs.readFileSync(path.join(root, f), 'utf8');
  const files = treeFiles(root);
  const problems = [...boundaryProblems(files, read), ...valueProblems(files, read)];
  for (const p of problems) console.log(p);
  console.log(problems.length ? `${problems.length} thing${problems.length === 1 ? '' : 's'} on no side` : 'every file is on its side');
  process.exitCode = problems.length ? 1 : 0;
}
