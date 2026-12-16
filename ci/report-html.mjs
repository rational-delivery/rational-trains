// The pieces of report.mjs's page that stand alone: the escape every value from a run goes through, and the coverage section.
import { METRICS } from './coverage.mjs';

export const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Where a summary from LCOV came from, and its denominator in words (#1539); nothing for Vitest's own. */
function lcovSaid(source, notLoaded = []) {
  if (!source) return '';
  const lanes = source.lanes.length;
  const missing = source.not_loaded;
  const said = `From the system lanes' LCOV (${lanes} lane${lanes === 1 ? '' : 's'}, ${source.files} files, ${missing} not loaded): each per cent is of the measured files a lane loaded; a file no lane loaded counts as neither covered nor uncovered. Statements and functions are not in this LCOV.`;
  const names = notLoaded.length ? '<details><summary>' + escape(`The ${missing} measured files no lane loaded`) + '</summary><p class="mono">' + notLoaded.map(escape).join('<br>') + '</p></details>' : '';
  return '<p class="sub">' + escape(said) + '</p>' + names;
}

export function coverageSection(s, runFile) {
  if (!s.coverage) return '<h2>Coverage</h2><p class="sub">Not taken on this run.</p>';
  const cell = (f) => (f.pct === null ? '–' : `${f.pct.toFixed(1)}%`);
  const of = (f) => (f.total === null ? 'not in LCOV' : `${f.covered} / ${f.total}`);
  const link = runFile('coverage/index.html');
  return `<h2>Coverage</h2>
${lcovSaid(s.coverageSource, s.coverageNotLoaded)}
<div class="tiles">${METRICS.map((m) => `<div class="tile"><div class="v">${escape(cell(s.coverage[m]))}</div><div class="l">${escape(m)} · ${escape(of(s.coverage[m]))}</div></div>`).join('')}</div>
<table><tr><td><b>directory</b></td>${METRICS.map((m) => `<td class="n"><b>${escape(m)}</b></td>`).join('')}<td class="n"><b>files</b></td></tr>${(s.coverageDirs ?? [])
    .map((d) => `<tr><td><code>${escape(d.dir)}</code></td>${METRICS.map((m) => `<td class="n">${escape(cell(d[m]))}</td>`).join('')}<td class="n">${escape(d.files)}</td></tr>`)
    .join('')}</table>
${changedSection(s.changedCoverage)}
${link ? `<p class="sub"><a href="${escape(link)}">The full coverage report, file by file</a></p>` : ''}`;
}

export function changedSection(c) {
  if (!c) return '<p class="sub">Changed lines: not measured (no changed lines were given to this run).</p>';
  if (c.error) return `<p class="sub">Changed lines: not measured (${escape(c.error)}).</p>`;
  const cell = (f) => (f.pct === null ? 'not measured' : `${f.pct.toFixed(1)}% (${f.covered} / ${f.total})`);
  const base = `<code>${escape(String(c.base?.commit ?? '').slice(0, 8))}</code>${c.base?.from ? `, ${escape(c.base.from)}` : ''}`;
  return `<p class="sub">Changed lines against ${base}: lines ${escape(cell(c.lines))}, branches ${escape(cell(c.branches))}, in ${escape(c.files)} measured files.</p>`;
}
