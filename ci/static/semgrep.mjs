// Semgrep CE offline from the image's rules, the scan .semgrep.yml names; docs/designs/static-analysis/semgrep.md has why.
// Started from the rules' folder, so a rule's id (the baseline's key) is its registry name; --timeout 0, so no count
// depends on the machine's load.
import fs from 'node:fs';
import path from 'node:path';
import { readSwitch } from '../../lib/env-names.mjs';
import { copyPrefix, inCopy } from '../../lib/system-root.mjs';

const CONFIG_FILE = '.semgrep.yml';
/** Without the settings no rule or folder is named, so the scan does not apply. */
export const FROM_ROOT = [CONFIG_FILE];
/** Its command, in the runner image with its rules: a machine without it surveys semgrep as not applicable. */
export const FROM_PATH = ['semgrep'];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([
  { class: 'patterns', metric: '*', unit: 'findings', direction: 'lower' },
  { class: 'secrets', metric: 'secrets', unit: 'secrets', direction: 'lower' },
]);
/** Where the runner image keeps the rules; rational-trains/ci/test-runner.Dockerfile puts the same path in RT_SEMGREP_RULES. */
const RULES_DIR = '/opt/semgrep-rules';
/** The rules' folder, which the stage reads as not installed when it is not there (#745). @param {Record<string, string | undefined>} [env] */
export const FROM_DIRS = (env = process.env) => [readSwitch('SEMGREP_RULES', env) || RULES_DIR];
/** The scans beside each other, each with its rules and jobs: Semgrep's default is 85% of the cores, and Vitest has 28 of 32. */
const SCANS = [
  { name: 'code', jobs: 2, takes: (entry) => !entry.startsWith('generic/') },
  { name: 'text', jobs: 1, takes: (entry) => entry.startsWith('generic/') },
];
/** 0.75 of the slowest Vitest seen (217 s), times 1.5: the scan runs beside Vitest, so the limit costs a run no time. */
export const LIMIT_MS = 250_000;
const SECTIONS = { run: 'list', targets: 'list', off: 'map' };
/** The only errors a counted run may carry: a file Semgrep could not (wholly) parse, the same on every run. */
const PARSE_WARNINGS = ['PartialParsing', 'Syntax error', 'Lexical error', 'Other syntax error', 'AST builder error'];
/**
 * A line Semgrep 1.178 obeys as a suppression, any case: a space, then "nosem", anywhere on the finding's line, or "nosem" at
 * the start of the line above after no letter or digit. `"nosemgrep"` in quotes or `x(); //nosemgrep` is neither.
 */
const SUPPRESSION = /(?: |^[^a-zA-Z0-9]*)nosem/i;
// The allowed form names its rules, then " -- " and a reason (semgrep.md has it), and the comment's end is no reason (`-- */`).
const REASONED = /(?: |^[^a-zA-Z0-9]*)nosem(?:grep)?:\s*[\w.-]+(?:\s*,\s*[\w.-]+)*\s+--\s+(?!\*+\/|-->)\S/i;
export const BARE_SUPPRESSION = 'nosemgrep-without-reason';

const kindAt = (file) => fs.statSync(file, { throwIfNoEntry: false });
const isDir = (file) => kindAt(file)?.isDirectory() === true;

/** .semgrep.yml, a small YAML read line by line, as `{ run, targets, off: { rule: reason } }`; throws on any other line. */
function parseConfig(text) {
  const config = { run: [], targets: [], off: {} };
  const seen = new Set();
  let section = null;
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const at = `${CONFIG_FILE}:${i + 1}`;
      const line = raw.trimEnd();
      if (!line || /^\s*#/.test(line)) return;
      const head = /^([a-z]+):$/.exec(line);
      if (head) {
        if (!Object.hasOwn(SECTIONS, head[1])) throw new Error(`${at}: "${head[1]}" is not a section (the sections are ${Object.keys(SECTIONS).join(', ')})`);
        if (seen.has(head[1])) throw new Error(`${at}: the section "${head[1]}" is there twice`);
        seen.add(head[1]);
        section = head[1];
        return;
      }
      const item = /^ {2}- ([A-Za-z0-9_][A-Za-z0-9_./-]*)$/.exec(line);
      if (item && section && SECTIONS[section] === 'list') {
        if (item[1].split('/').some((part) => part === '..' || part === '.' || part === '')) throw new Error(`${at}: "${item[1]}" is not a plain path below its root`);
        if (config[section].includes(item[1])) throw new Error(`${at}: "${item[1]}" is under "${section}" twice`);
        config[section].push(item[1]);
        return;
      }
      const entry = /^ {2}([A-Za-z0-9_][A-Za-z0-9_.-]*): (".*")$/.exec(line);
      if (entry && section && SECTIONS[section] === 'map') {
        let reason;
        try {
          reason = JSON.parse(entry[2]);
        } catch {
          throw new Error(`${at}: the reason is not one double-quoted text`);
        }
        if (typeof reason !== 'string' || !reason.trim()) throw new Error(`${at}: the rule "${entry[1]}" is switched off with no reason: a rule that does not run says why, next to it`);
        if (Object.hasOwn(config[section], entry[1])) throw new Error(`${at}: the rule "${entry[1]}" is under "${section}" twice`);
        config[section][entry[1]] = reason;
        return;
      }
      throw new Error(`${at}: not a line of this file's format (a section's name, "  - a/path", or "  a.rule: \\"the reason\\"")`);
    });
  for (const name of Object.keys(SECTIONS)) if (!seen.has(name)) throw new Error(`${CONFIG_FILE} has no "${name}:" section`);
  for (const name of ['run', 'targets']) if (!config[name].length) throw new Error(`${CONFIG_FILE} names nothing under "${name}"`);
  return config;
}

/** Whether the running rules hold a switched-off name (folder with dots, then id): one that switches nothing off is refused. */
function holdsRule(rulesDir, run, name) {
  const cut = name.lastIndexOf('.');
  if (cut <= 0) return false;
  const folder = name.slice(0, cut).split('.').join('/');
  const dir = path.join(rulesDir, folder);
  if (!isDir(dir)) return false;
  const idLine = `- id: ${name.slice(cut + 1)}`;
  return fs
    .readdirSync(dir)
    .filter((file) => /\.ya?ml$/.test(file))
    .filter((file) => run.some((entry) => entry === `${folder}/${file}` || folder === entry || folder.startsWith(`${entry}/`)))
    .some((file) =>
      fs
        .readFileSync(path.join(dir, file), 'utf8')
        .split('\n')
        .some((line) => line.trim() === idLine)
    );
}

const kindOf = (error) => String(Array.isArray(error?.type) ? error.type[0] : (error?.type ?? 'unknown'));

/** The kinds of error in Semgrep's output that a counted run may not carry, as "Timeout x3, …", or '' when there is none. Kinds only: a message can quote the source. */
function blockingErrors(errors) {
  const kinds = new Map();
  for (const error of errors) {
    const kind = kindOf(error);
    if (error?.level === 'warn' && PARSE_WARNINGS.includes(kind)) continue;
    const label = `${kind}${error?.level === 'warn' ? '' : ` (${error?.level ?? 'no level'})`}`;
    kinds.set(label, (kinds.get(label) ?? 0) + 1);
  }
  return [...kinds].map(([label, n]) => `${label} x${n}`).join(', ');
}

/** The lines Semgrep obeys as a suppression that name no rule or give no reason, whether or not a finding is near. */
export function bareSuppressions(text) {
  const lines = [];
  String(text)
    .split('\n')
    .forEach((line, i) => {
      if (SUPPRESSION.test(line) && !REASONED.test(line)) lines.push(i + 1);
    });
  return lines;
}

const isOutput = (output) => output !== null && typeof output === 'object' && Array.isArray(output.results) && Array.isArray(output.errors) && Array.isArray(output.paths?.scanned);

/** The scans' JSON outputs as findings and metrics; throws when one is not a scan that can be counted. */
export function readOutputs(outputs, { rel = (file) => file, read = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  if (!Array.isArray(outputs) || !outputs.length || !outputs.every(isOutput)) throw new Error("Semgrep's output is not the JSON expected (results, errors, paths.scanned)");
  const errors = outputs.flatMap((output) => output.errors);
  const blocking = blockingErrors(errors);
  if (blocking) throw new Error(`Semgrep reported errors, so its counts cannot be trusted: ${blocking}`);
  // Every scan has the same targets, so one that read no file read nothing it was given.
  if (outputs.some((output) => !output.paths.scanned.length)) throw new Error('Semgrep scanned no file');
  const scanned = [...new Set(outputs.flatMap((output) => output.paths.scanned))].sort();
  const findings = outputs
    .flatMap((output) => output.results)
    .map((result, i) => {
      if (typeof result?.check_id !== 'string' || !result.check_id || typeof result.path !== 'string') throw new Error(`Semgrep's result ${i} has no rule or no path`);
      return { rule: result.check_id, severity: String(result.extra?.severity ?? '').toLowerCase() || undefined, file: rel(result.path), line: result.start?.line };
    });
  for (const file of scanned) {
    for (const line of bareSuppressions(read(file))) findings.push({ rule: BARE_SUPPRESSION, severity: 'error', file: rel(file), line });
  }
  const notParsed = new Set(errors.map((error) => error?.path).filter((file) => typeof file === 'string'));
  return { findings, metrics: { files: scanned.length, 'files-not-fully-parsed': notParsed.size } };
}

/**
 * The folders to scan with the copy left out: a target inside it is dropped, one that holds it excludes it; throws when none is left.
 * @param {string[]} targets @param {string | null} [copy] @returns {{ targets: string[], exclude: string[] }}
 */
export function targetsOf(targets, copy = copyPrefix()) {
  const kept = targets.filter((target) => !inCopy(target, copy));
  if (!kept.length) throw new Error(`every folder ${CONFIG_FILE} names to scan is in ${copy}, the system's copy, which a product never measures: name the product's own folders under "targets"`);
  return { targets: kept, exclude: copy && kept.some((target) => copy.startsWith(`${target}/`)) ? ['--exclude', path.posix.basename(copy)] : [] };
}

async function scan(ctx, { name, jobs, rules, off, targets, exclude, rulesDir }) {
  const out = path.join(ctx.tmp, `${name}.json`);
  const args = [
    'scan',
    ...rules.flatMap((entry) => ['--config', entry]),
    ...off.flatMap((rule) => ['--exclude-rule', rule]),
    ...exclude,
    '--project-root', ctx.root,
    '--no-git-ignore',
    '--timeout', '0',
    '--jobs', String(jobs),
    '--metrics=off',
    '--disable-version-check',
    '--quiet',
    '--json',
    '--output', out,
    ...targets.map((target) => path.join(ctx.root, target)),
  ];
  // Its settings and its log go to the tool's own folder, not to the home of whoever runs it.
  const env = { SEMGREP_SEND_METRICS: 'off', SEMGREP_ENABLE_VERSION_CHECK: '0', SEMGREP_SETTINGS_FILE: path.join(ctx.tmp, `${name}-settings.yml`), SEMGREP_LOG_FILE: path.join(ctx.tmp, `${name}.log`) };
  const { code, signal } = await ctx.exec('semgrep', args, { cwd: rulesDir, env });
  let output = null;
  try {
    output = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch {
    // No output, or not JSON: said below, with the exit status.
  }
  if (code !== 0) {
    const errors = Array.isArray(output?.errors) ? blockingErrors(output.errors) : '';
    throw new Error(`semgrep (the ${name} rules) exited ${code === null ? `on ${signal}` : code}${errors ? `: ${errors}` : ''}`);
  }
  if (output === null) throw new Error(`semgrep (the ${name} rules) left no JSON output`);
  return output;
}

const SECRETS = 'generic/secrets/';
/** The findings of its secret rules, a figure only where .semgrep.yml runs any: their folder, one above it or a rule in it. @param {string[]} run @param {{ rule: string }[]} findings */
export const secretsIn = (run, findings) => (run.some((entry) => `${entry}/`.startsWith(SECRETS) || SECRETS.startsWith(`${entry}/`)) ? { secrets: findings.filter((f) => f.rule.startsWith('generic.secrets.')).length } : {});

export async function run(ctx) {
  const config = parseConfig(fs.readFileSync(path.join(ctx.root, CONFIG_FILE), 'utf8'));
  const [rulesDir] = FROM_DIRS();
  if (!isDir(rulesDir)) throw new Error(`Semgrep's rules are not at ${rulesDir}: they are in the runner image, so its numbers come from a cloud run`);
  for (const entry of config.run) if (!kindAt(path.join(rulesDir, entry))) throw new Error(`${CONFIG_FILE} runs ${entry}, and the rules at ${rulesDir} have no such folder or file`);
  for (const target of config.targets) if (!isDir(path.join(ctx.root, target))) throw new Error(`${CONFIG_FILE} names the folder ${target} to scan, and the repository has none`);
  const off = Object.keys(config.off);
  for (const rule of off) {
    if (!holdsRule(rulesDir, config.run, rule)) throw new Error(`${CONFIG_FILE} switches off ${rule}, and the rules that run have none of that name: the entry switches nothing off`);
  }

  const scope = targetsOf(config.targets);
  const scans = SCANS.map((s) => ({ ...s, rules: config.run.filter(s.takes) })).filter((s) => s.rules.length);
  const outputs = await Promise.all(scans.map((s) => scan(ctx, { ...s, off, ...scope, rulesDir })));

  const versions = [...new Set(outputs.map((output) => output?.version))];
  if (versions.length !== 1 || typeof versions[0] !== 'string' || !versions[0]) throw new Error("Semgrep's output names no version");
  let commit = '';
  try {
    commit = fs.readFileSync(`${rulesDir}.commit`, 'utf8').trim().slice(0, 8);
  } catch {
    // Rules that say no commit: the version stands alone.
  }
  const read = readOutputs(outputs, { rel: ctx.rel });
  return { version: `${versions[0]}${commit ? `, rules ${commit}` : ''}`, ...read, metrics: { ...read.metrics, ...secretsIn(config.run, read.findings) } };
}
