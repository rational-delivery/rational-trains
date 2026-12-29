// @ts-check
// The rehearsal's report, written again by every run but --delete, and a release check's two paths into N+1 (#1983).
import fs from 'node:fs';
import path from 'node:path';

import { readsThreeParts } from '../../lib/update-migrations.mjs';
import { MARK } from '../deployment.mjs';
import { OWN_MACHINE } from './rehearsal-machine.mjs';
import { heldLine } from './rehearsal-pin.mjs';
import { bad, ok, owedOf, ownerStep, WAIT, waiting } from './rehearsal-repos.mjs';

/**
 * @typedef {import('./rehearsal.mjs').Ctx} Ctx
 * @typedef {import('./rehearsal.mjs').Repo} Repo
 * @typedef {import('./rehearsal.mjs').Rung} Rung
 * @typedef {import('./rehearsal.mjs').Said} Said
 * @typedef {import('./rehearsal.mjs').State} State
 * @typedef {import('./rehearsal.mjs').System} System
 */

/** @param {Ctx} c @param {Repo} repo */
const viaOf = (c, repo) => repo.via ?? c.state.via;

/** @param {Rung} r */
const tookOf = (r) => (r.took == null ? 'its time not kept' : r.took < 60 ? `${r.took} s` : `${Math.round(r.took / 60)} min`);

/** A path's repository: its update rung's mark and time, else where it stopped. @param {Ctx} c @param {Repo} repo @returns {Said} */
function walkedBy(c, repo) {
  const r = repo.rungs.update;
  const via = `${repo.name} via ${viaOf(c, repo) === 'plugin' ? 'the plugin' : 'a checkout'}`;
  const stop = Object.entries(repo.rungs).find(([, x]) => x.mark === MARK.bad);
  if (r) return { mark: r.mark, text: `${via}, ${r.mark === MARK.ok ? tookOf(r) : r.text}` };
  return stop ? bad(`${via}, stopped at its ${stop[0]} rung before the update: ${stop[1].text}`) : waiting(`${via}, its update not run yet`);
}

/** #1983: the two paths #1982's range promises into N+1, each one line, its worst mark first. @param {Ctx} c @returns {string[]} */
export function pathsOf(c) {
  const sys = c.state.system;
  if (!c.state.check || !sys) return [];
  const one = (/** @type {string} */ name, /** @type {Said[]} */ by) => {
    const all = by.length ? by : [waiting('no repository of it made yet')];
    const mark = [MARK.bad, WAIT].find((m) => all.some((x) => x.mark === m)) ?? MARK.ok;
    return `${mark} ${name}: ${all.map((x) => x.text).join('; ')}`;
  };
  const line = sys.line ?? { why: 'not read, a check from before #1983' };
  const before = c.state.repos.filter((r) => !r.walk && !r.line).map((r) => walkedBy(c, r));
  const last = c.state.repos.filter((r) => r.line).map((r) => walkedBy(c, r));
  const to = `v${sys.target}`;
  return [
    one(`the release before, v${sys.initial} → ${to}`, before),
    line.from ? one(`the last of the line before, v${line.from} → ${to}`, last) : line.same ? one(`the last of the line before, v${sys.initial} → ${to}`, [...before, ok(String(line.why))]) : `${MARK.notMine} the last of the line before → ${to}: ${line.why}`,
  ];
}

/** #2561: the candidate's own version, the number it was rehearsed under and why; null where they are one. @param {System | undefined} sys */
export function standInOf(sys) {
  if (!sys?.real) return null;
  const older = [...new Set([sys.initial, ...(sys.walk ?? []), ...(sys.line?.from ? [sys.line.from] : [])])].filter(readsThreeParts).map((v) => `v${v}`);
  const names = [older.slice(0, -1).join(', '), older.at(-1)].filter(Boolean).join(' or ');
  return `The candidate's own version is v${sys.real}, rehearsed here as v${sys.target}, never as v${sys.real} itself: a product at ${names} reads three parts, passes over a four-part release and gets this code as the next three-part one (#2548)`;
}

/** The owners of what earlier checks left, each under a name of its own (#2334). @param {State} state */
const earlierOwners = (state) => [...new Set((state.left ?? []).map((o) => o.owner))].filter((o) => o !== state.owner).map((o, i) => [o, '<earlier owner N>'.replace('N', String(i + 1))]);

/** No value of any setting: the owners and the project by name. @param {Ctx} c @param {string} text */
const plain = (c, text) =>
  [[c.state.owner, '<owner>'], [c.project, '<project>'], ...earlierOwners(c.state)]
    .filter(([v]) => v)
    .sort(([a], [b]) => String(b).length - String(a).length)
    .reduce((t, [v, n]) => t.split(String(v)).join(String(n)), text);

/** The rehearsal's own report, never an earlier one's of the same day (#734). @param {State} state */
export const reportOf = (state) => state.report ?? `rehearsal-${state.date}.md`;

/** #1095: the owner's lines, as plain as the rest. @param {Ctx} c */
const owedReport = (c, owed = owedOf(c.state)) => (owed.length ? [`Left for the owner to delete (${owed.length}), once every other rung passed:`, '', '```', ...ownerStep(c, owed).map((l) => plain(c, l)), '```', ''] : []);

/** #1422, #1813 @param {System} sys */
const builtAt = (sys) => `${sys.built ? ` (built at ${sys.built.slice(0, 12)}; the candidate moved in its notes alone since, to ${String(sys.commit).slice(0, 12)})` : ''}${sys.uncommitted ? ` (${sys.uncommitted})` : ''}`;

/** #1983 @param {Ctx} c */
function pathsReport(c, paths = pathsOf(c)) {
  return paths.length ? [`The paths into v${c.state.system?.target} (#1983), each by its update rung, its mark and its time:`, '', ...paths.map((l) => `- ${plain(c, l)}`), ''] : [];
}

/** @param {Ctx} c @param {Repo} repo */
const channelOf = (c, repo) => `${viaOf(c, repo) === 'plugin' ? ', via the plugin' : c.state.check ? ', via a checkout' : ''}${repo.walk ? ', the bridge walk' : ''}${repo.line ? ', the last of the line before' : ''}`;

/** @param {Ctx} c @param {Repo} repo */
function repoReport(c, repo) {
  const out = [`## ${repo.name} (${repo.mode ?? 'not installed yet'}${channelOf(c, repo)})`, '', heldLine(c, repo), '', '| rung | | at | the line |', '|---|---|---|---|'];
  for (const [name, r] of Object.entries(repo.rungs)) out.push(`| ${name} | ${r.mark} | ${r.at.slice(11, 16)} | ${plain(c, r.text).replaceAll('|', '\\|')} |`);
  if (repo.rungs.machine?.mark === WAIT) out.push('', 'For your terminal:', '', '```', ...(repo.wait ?? []).map((l) => plain(c, l)), '```');
  for (const [what, lines] of Object.entries(repo.lines ?? {}).filter(([, l]) => l.length)) out.push('', `${what}:`, '', '```', ...lines.map((l) => plain(c, l)), '```');
  out.push('');
  return out;
}

/** @param {Ctx} c */
export function writeReport(c) {
  const out = [`# Rational Trains rehearsal, ${c.state.date}`, '', 'Each rung ✅, ❌ or ⏳, its time (UTC) and its line. No value of any setting is in it.', ''];
  for (const line of [c.state.untouched?.between, c.state.untouched?.line]) if (line) out.push(line, '');
  if (c.state.check) out.push(OWN_MACHINE, '');
  const sys = c.state.system;
  if (sys) out.push(`The releases: v${sys.initial}, the system's own with its artifact verified, and v${sys.target}, the candidate's${builtAt(sys)}${sys.walk ? `; the bridge walk's v${sys.walk.join(' and v')}, the system's own too` : ''}${sys.deleted ? `; their repository deleted at ${sys.deleted.slice(11, 16)}` : ''}.`, '');
  const standIn = standInOf(sys);
  if (standIn) out.push(`${standIn}.`, '');
  out.push(...owedReport(c));
  out.push(...pathsReport(c));
  for (const repo of c.state.repos) out.push(...repoReport(c, repo));
  fs.writeFileSync(path.join(c.scratch, reportOf(c.state)), `${out.join('\n')}\n`);
}
