// The app's lint and type check as run-tests.sh left them in a report folder (#460): checks.json, <name>.txt, <name>.status.
import fs from 'node:fs';
import path from 'node:path';

export const plain = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '');
export const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};
export const status = (v) => (v === undefined || v === null || !/^\d+$/.test(String(v).trim()) ? null : Number(v));

/** An app stage's status, `absent` when the app has no such script: neither pass nor fail. */
const stageOf = (statusText) => (String(statusText ?? '').trim() === 'absent' ? { present: false, status: null } : { status: status(statusText) });

/** A declared check's stage (#460): its files one a line where it names them, else unknown (null). */
export function declaredStage(statusText, text, c) {
  const raw = plain(text).split(/\r?\n/);
  const lines = raw.map((l) => l.trim()).filter(Boolean);
  const count = c.count ? new RegExp(c.count) : null; // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- the product's own declared pattern over its own check's output
  const counted = count ? raw.filter((l) => l.trim() && count.test(l)).length : null;
  const stage = stageOf(statusText);
  // A failed check whose pattern matched nothing counted nothing: its errors are unknown, never 0 (#1256).
  return { present: true, ...stage, declared: true, errors: counted === 0 && stage.status !== 0 ? null : counted, files: c.files === 'lines' ? [...new Set(lines)] : null, unparsed: [] };
}

/** @returns {{ name: string, declared: boolean, fix?: string, files?: string, count?: string }[]} */
function readChecks(file) {
  try {
    const list = JSON.parse(readText(file) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** A check's status as its file holds it; undefined where the run left none. @param {string} dir @param {string} name */
const statusIn = (dir, name) => (fs.existsSync(path.join(dir, `${name}.status`)) ? readText(path.join(dir, `${name}.status`)) : undefined);

/**
 * The checks run-tests.sh resolved (#460); one not declared, or a run from before them, is read as ESLint and tsc.
 * @param {string} dir @param {{ lint?: string, typecheck?: string }} [statuses] as the run hands them in, else its files'
 */
export function appChecks(dir, statuses = { lint: statusIn(dir, 'lint'), typecheck: statusIn(dir, 'typecheck') }) {
  const checks = readChecks(path.join(dir, 'checks.json'));
  const declared = Object.fromEntries(checks.filter((c) => c.declared).map((c) => [c.name, c]));
  const [lintText, typecheckText] = ['lint', 'typecheck'].map((name) => readText(path.join(dir, `${name}.txt`)));
  const counts = lintText.match(/(\d+) problems? \((\d+) errors?, (\d+) warnings?\)/);
  const lint = declared.lint ? declaredStage(statuses.lint, lintText, declared.lint) : { ...stageOf(statuses.lint), errors: Number(counts?.[2] ?? 0), warnings: Number(counts?.[3] ?? 0) };
  // An error in a `// @ts-check` file (or any .ts file) fails the run, as a lint error does.
  const typecheck = declared.typecheck ? declaredStage(statuses.typecheck, typecheckText, declared.typecheck) : { ...stageOf(statuses.typecheck), errors: (typecheckText.match(/error TS\d+/g) ?? []).length };
  return { checks, declared, lint, typecheck, lintText, typecheckText };
}
