// rt-tsc: TypeScript's checkJs over the system's own code by tsconfig.json, one rule per TS code (#285), and by
// tsconfig.strict.json, its codes as strict/TSnnnn (#307).
import fs from 'node:fs';
import path from 'node:path';
import { SYSTEM_DIR } from './ratchet.mjs';

/** Runs only where the system is the repository's root; anywhere else it is not applicable. No FROM_APP: a missing tsc did not run. */
export const SYSTEM_ONLY = true;
/** @public its own time limit: run.mjs reads it through import(), which knip cannot follow */
export const LIMIT_MS = 240_000;
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([{ class: 'types', metric: '*', unit: 'findings', direction: 'lower' }]);

const DIAGNOSTIC = /^(.+)\((\d+),\d+\): error (TS\d+): /;
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const posix = (file) => file.split(path.sep).join('/');

/** tsc's output as findings and files; throws on any sign it did not check the code. @param {{ code: number | null, signal: string | null, stdout: string, stderr: string }} out @param {(file: string) => string} place */
function readTsc({ code, signal, stdout, stderr }, place) {
  if (signal) throw new Error(`tsc was killed by ${signal}`);
  const lines = `${stdout}\n${stderr}`.split('\n');
  const findings = [];
  const files = new Set();
  const broken = [];
  for (const line of lines) {
    const at = DIAGNOSTIC.exec(line);
    if (at && SOURCE.test(at[1])) {
      findings.push({ rule: at[3], severity: 'error', file: place(at[1]), line: Number(at[2]) });
      files.add(at[1]);
    } else if (/\berror TS\d+:/.test(line)) broken.push(line.trim());
  }
  // Never a counted tsc/fatal: update() reads every code missing from an ok result as 0.
  if (broken.length) throw new Error(`tsc did not check the code: ${broken[0]}`);
  if (![0, 1, 2].includes(code)) throw new Error(`tsc exited ${code}: ${lines.find((l) => l.trim())?.trim() ?? 'it printed nothing'}`);
  if (code !== 0 && !findings.length) throw new Error(`tsc exited ${code} with no error in a source file: ${lines.find((l) => l.trim())?.trim() ?? 'it printed nothing'}`);
  const checked = lines.map((l) => l.trim()).filter((l) => path.isAbsolute(l) && SOURCE.test(l) && !posix(l).includes('/node_modules/'));
  if (!checked.length) throw new Error('tsc checked no source file: its list of files is empty');
  return { findings, checked, erred: [...files] };
}

const SUPPRESSION = /(?:\/\/\/?|\/\*+|^\s*\*+)\s*@ts-(?:ignore|expect-error|nocheck)/i;

/** tsc prints nothing for what these comments hide, so each is its own finding, held at 0 (#298). @param {string[]} files @param {(file: string) => string} place */
const suppressions = (files, place) =>
  files.flatMap((file) =>
    fs.readFileSync(file, 'utf8').split('\n').flatMap((text, i) => (SUPPRESSION.test(text) ? [{ rule: 'suppressed-ts', severity: 'error', file: place(file), line: i + 1 }] : [])),
  );

/** Both run, or the tool did not: a strict project missing would read as every strict/* code at 0. */
const PROJECTS = Object.freeze([
  { config: 'tsconfig.json', prefix: '', namedOnly: false },
  { config: 'tsconfig.strict.json', prefix: 'strict/', namedOnly: true },
]);

/** The files a config's include names, never those its imports pull in: #886. @param {{ code: number | null, stdout: string, stderr: string }} out @param {string} config @returns {string[]} */
export function namedFiles({ code, stdout, stderr }, config) {
  let files = null;
  try {
    files = code === 0 ? JSON.parse(stdout).files : null;
  } catch {
    files = null;
  }
  if (!Array.isArray(files) || !files.length) throw new Error(`tsc did not list the files ${config} names: ${`${stdout}\n${stderr}`.split('\n').find((l) => l.trim())?.trim() ?? 'it printed nothing'}`);
  return files;
}

export async function run(ctx) {
  if (!fs.existsSync(ctx.appBin('tsc'))) throw new Error(`tsc is not installed (${ctx.rel(ctx.appBin('tsc'))}): run npm install, which brings typescript and @types/node`);
  const place = (file) => ctx.rel(path.resolve(ctx.root, SYSTEM_DIR, file));
  const findings = [];
  const checked = new Set();
  const erred = new Set();
  for (const { config, prefix, namedOnly } of PROJECTS) {
    const out = await ctx.exec(ctx.appBin('tsc'), ['-p', config, '--noEmit', '--pretty', 'false', '--listFiles'], { cwd: SYSTEM_DIR });
    const read = readTsc(out, place);
    const named = namedOnly ? new Set(namedFiles(await ctx.exec(ctx.appBin('tsc'), ['-p', config, '--showConfig'], { cwd: SYSTEM_DIR }), config).map(place)) : null;
    const counts = (file) => !named || named.has(file);
    findings.push(...read.findings.filter((f) => counts(f.file)).map((f) => ({ ...f, rule: `${prefix}${f.rule}` })));
    for (const file of read.checked) checked.add(file);
    for (const file of read.erred) if (counts(place(file))) erred.add(place(file));
  }
  const metrics = { files: checked.size, 'files-with-errors': erred.size };
  return { version: ctx.npmVersion('typescript'), findings: [...findings, ...suppressions([...checked], place)], metrics };
}
