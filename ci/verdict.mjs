//   printf '%s' "$findings" | node rational-trains/ci/verdict.mjs sweep|e2e <verdict file>
// Always prints a verdict line and writes a verdict, so the wrapper goes on: unreadable findings are NO-REPORT, which fails.
import fs from 'node:fs';
import { isMain } from '../lib/main.mjs';

const LABEL = { sweep: 'SWEEP', e2e: 'E2E' };
const list = (x) => (Array.isArray(x) ? x : []);
const names = (x) => list(x).filter(Boolean).join(', ');
// A finding that is not an object is left out, not dereferenced.
const shown = (x) => Boolean(x) && typeof x === 'object' && x.severity !== 'P3';

/** What the findings need for a line: the lists a run of that kind always writes. */
const NEEDS = {
  sweep: ['profiles', 'pages', 'findings'],
  e2e: ['flows', 'findings'],
};

/** { verdict, lines } for one run's findings.json text, `kind` 'sweep' or 'e2e'; never throws on the file's contents. */
export function verdictOf(kind, text) {
  const label = LABEL[kind];
  if (!label) throw new Error(`no such run kind: ${kind} (sweep or e2e)`);
  let f;
  try {
    f = JSON.parse(text);
  } catch {
    return { verdict: 'NO-REPORT', lines: [`== ${label}: no findings.json arrived`] };
  }
  if (!f || typeof f !== 'object' || Array.isArray(f)) return { verdict: 'NO-REPORT', lines: [`== ${label}: findings.json is not an object`] };
  const missing = NEEDS[kind].filter((key) => !Array.isArray(f[key]));
  if (typeof f.verdict !== 'string' || !f.verdict) missing.unshift('verdict');
  if (missing.length) return { verdict: 'NO-REPORT', lines: [`== ${label}: findings.json has no ${missing.join(', ')}${typeof f.verdict === 'string' && f.verdict ? ` (it says ${f.verdict})` : ''}`] };

  const lines = [];
  if (kind === 'sweep') {
    lines.push(`== SWEEP ${f.verdict}: ${f.line ?? ''} (${f.profiles.length} profiles, ${f.pages.length} pages)`);
    for (const x of f.findings.filter(shown)) lines.push(`   ${x.severity} ${x.check}: ${x.what}${x.size ? ` (smallest ${x.size})` : ''} [${names(x.pages)}; ${names(x.roles)}; ${names(x.profiles)}]`);
  } else {
    lines.push(`== E2E ${f.verdict}: ${f.line ?? ''} (${f.profile ?? 'no profile'})`);
    for (const x of f.flows) lines.push(`   ${x?.status === 'passed' ? 'passed' : 'FAILED'} ${x?.id}${x?.error ? `: ${x.error}` : ''}`);
    lines.push(`   rows: ${f.rows}`);
    for (const x of f.findings.filter(shown)) lines.push(`   ${x.severity} ${x.check}: ${x.what}${x.size ? ` (smallest ${x.size})` : ''}${names(x.flows) ? ` [${names(x.flows)}]` : ''}`);
    for (const x of list(f.leftOut)) lines.push(`   left out ${x?.id}: ${x?.why}`);
  }
  return { verdict: f.verdict, lines };
}

if (isMain(import.meta.url)) {
  const [kind, out] = process.argv.slice(2);
  if (!LABEL[kind] || !out) {
    process.stderr.write('usage: node rational-trains/ci/verdict.mjs sweep|e2e <verdict file>  (findings.json on stdin)\n');
    process.exit(64);
  }
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (text += d)).on('end', () => {
    const { verdict, lines } = verdictOf(kind, text);
    fs.writeFileSync(out, verdict);
    for (const line of lines) console.log(line);
  });
}
