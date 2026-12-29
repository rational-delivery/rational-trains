#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/update-release.mjs --from <old> --to <new> --source <owner/repo> [--move pin|copy] [--dry-run] | --lower --commit <sha>
// In update.mjs's trial, with RT_PRODUCT_ROOT=<trial>: the product's next version and both notes for the copy's update, or its rollback (#953: --to below --from),
// or its move between a pin and a committed copy at one release (#2828: --move).
// One JSON line; 0 done (a null version: no version file, or `copyUpdate: "none"`, #599), 1 refused or failed, 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { compareVersions, SOURCE } from '../ci/copy-refresh.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { BASELINE_DIR, lowerBaselines, releaseLines } from '../ci/static/ratchet.mjs';
import { REPO_ROOT } from '../lib/product.mjs';
import { isRelease } from '../lib/release.mjs';
import { systemRoot } from '../lib/system-root.mjs';
import { releaseFiles } from './release-files.mjs';
import { sideLabel } from './setup/bootstrap.mjs';
import { classify, keptLine, labelled, readManifest, staleLine, unknownLine } from './setup/templates.mjs';
import { copyUpdateNone } from './copy-update.mjs';
import { isMove, movedNote } from './move-words.mjs';
import { releaseDay, withChangelog, withWhatsNew } from './release-queue.mjs';
import { changelogEntry, loadReleaseTextCheck } from './train-release.mjs';
import { changelogBullets, cumulativeChanges } from './update-changes.mjs';
import { display, hasNoLine, next, trainLine, writeVersion, written } from './versions.mjs';

const USAGE = 'node rational-trains/train/update-release.mjs --from <old> --to <new> --source <owner/repo> [--move pin|copy] [--dry-run] | --lower --commit <sha>';
export const CLIENT_NOTE = 'Nothing you can see changes in this release: it updates the tools we use to build, test and release it.';

/**
 * @typedef {ReturnType<typeof releaseFiles>} Files
 * @typedef {{ version: string | null, shown: string | null, files: string[], baselines: boolean, templates?: string[], versionFile?: string, line?: [number, number] | 'none', copyUpdate?: 'none' }} Release `version` as the version file carries it
 */

/** Unset keys read the first product's paths, so only a version file in the tree makes one: a blank product has none. @param {{ release?: Files, root?: string }} [o] */
const hasAdapter = ({ release = releaseFiles(), root = REPO_ROOT } = {}) => Boolean(release.version && fs.existsSync(path.join(root, release.version)));

/**
 * The product's issue templates a release laid, refreshed from the new copy's (#437); a hand-edited one is kept and named.
 * @param {{ root: string, sysRoot?: string, dryRun?: boolean, writeFile?: (f: string, t: string) => void }} o @returns {{ files: string[], lines: string[] }}
 */
export function refreshTemplates({ root, sysRoot = systemRoot(), dryRun = false, writeFile = (f, t) => fs.writeFileSync(f, t) }) {
  const manifest = readManifest(sysRoot);
  if (!manifest) return { files: [], lines: [] };
  const label = sideLabel(root);
  const t = classify(root, label, manifest);
  if (!dryRun) for (const s of t.stale) writeFile(path.join(root, s.rel), labelled(manifest[path.basename(s.rel)].text, label));
  return { files: t.stale.map((s) => s.rel), lines: [...t.stale.map(staleLine), ...t.kept.map((rel) => keptLine(rel, label)), ...t.unknown.map(unknownLine)].map((l) => l.trim()) };
}

/** The first bullet of the product's note. @param {{ from: string, to: string, source: string, move?: import('./upgrade-record.mjs').Move, down: boolean }} o */
function headBullet({ from, to, source, move, down }) {
  if (move) return `- ${movedNote(move, to, source)}`;
  return `- **Rational Trains ${from} → ${to}** (\`${source}\`): the system's copy, ${down ? `rolled back to the release before ${from}, whose changes leave with it` : 'updated'}.`;
}

/**
 * Every text is made before the first write: a refusal leaves the tree as it was. `sysRoot` is the copy laid in `root`, not the running one where the installed release writes a rollback (#2556).
 * @param {{ from: string, to: string, source: string, move?: import('./upgrade-record.mjs').Move, dryRun?: boolean, root?: string, release?: Files, line?: import('./versions.mjs').Line,
 *   textCheck?: import('./train-release.mjs').TextCheck, today?: () => string, sysRoot?: string, changelog?: string, readFile?: (f: string) => string, writeFile?: (f: string, t: string) => void, none?: boolean }} o
 * @returns {Promise<Release>}
 */
export async function updateRelease({ from, to, source, move, dryRun = false, root = REPO_ROOT, release = releaseFiles(), line, textCheck, today = releaseDay, sysRoot = systemRoot(), changelog = path.join(sysRoot, 'CHANGELOG.md'), readFile = (f) => fs.readFileSync(f, 'utf8'), writeFile = (f, t) => fs.writeFileSync(f, t), none = copyUpdateNone() }) {
  const baselines = BASELINE_DIR !== null;
  /** @type {[string, string][]} */
  const writes = [];
  const t = refreshTemplates({ root, sysRoot, writeFile: (f, x) => writes.push([f, x]) });
  if (none || !hasAdapter({ release, root }) || !release.version) {
    if (!dryRun) for (const [f, x] of writes) writeFile(f, x);
    return { version: null, shown: null, files: t.files, baselines, templates: t.lines, ...(none ? { copyUpdate: /** @type {'none'} */ ('none') } : {}) };
  }
  const at = (/** @type {string} */ f) => path.join(root, f);
  const lineOf = line ?? trainLine();
  const v = next(readFile(at(release.version)).trim(), { kind: 'manual', line: lineOf });
  const shown = display(v, lineOf);
  const down = compareVersions(to, from) < 0;
  const bullets = down ? [] : changelogBullets(cumulativeChanges(readFile(changelog), from, to), source);
  const entry = changelogEntry(shown, today(), [headBullet({ from, to, source, move, down }), ...bullets]);
  writeVersion(v.join('.'), { line: lineOf, release, root, readFile, writeFile: (f, t) => writes.push([f, t]) });
  writes.push([at(release.changelog), withChangelog(readFile(at(release.changelog)), entry, shown, shown)]);
  if (release.client) {
    const check = textCheck ?? (await loadReleaseTextCheck({ root }));
    const hits = check.check ? check.check(CLIENT_NOTE) : [];
    if (hits.length) throw new Error(`the client note uses words ${check.by ?? "the text policy's blocked words"} forbids (${hits.map((h) => `"${h.term}": ${h.why}`).join('; ')}): nothing was written`);
    writes.push([at(release.client), withWhatsNew(readFile(at(release.client)), `## ${shown}\n\n${CLIENT_NOTE}\n`, shown, shown)]);
  }
  if (!dryRun) for (const [f, t] of writes) writeFile(f, t);
  return { version: written(v, lineOf), shown, files: writes.map(([f]) => path.relative(root, f)), baselines, templates: t.lines, versionFile: release.version, line: hasNoLine(lineOf) ? 'none' : lineOf };
}

/** @typedef {(o: { commit: string }) => ReturnType<typeof lowerBaselines>} Lower */

/** @param {{ commit: string, lowerImpl?: Lower }} o @returns {{ files: string[], lines: string[] }} */
function lowerUpdate({ commit, lowerImpl = /** @type {Lower} */ (lowerBaselines) }) {
  const r = lowerImpl({ commit });
  return { files: r.files, lines: releaseLines(r) };
}

if (isMain(import.meta.url)) {
  /** @type {{ from?: string, to?: string, source?: string, move?: string, 'dry-run'?: boolean, lower?: boolean, commit?: string } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { from: { type: 'string' }, to: { type: 'string' }, source: { type: 'string' }, move: { type: 'string' }, 'dry-run': { type: 'boolean' }, lower: { type: 'boolean' }, commit: { type: 'string' } } }));
  } catch {
    a = null;
  }
  const lowering = Boolean(a?.lower) && /^[0-9a-f]{40}$/.test(a?.commit ?? '');
  if (!a || (!lowering && !(isRelease(a.from) && isRelease(a.to) && SOURCE.test(a.source ?? '') && (a.move === undefined || isMove(a.move))))) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    const out = lowering ? lowerUpdate({ commit: /** @type {string} */ (a.commit) }) : await updateRelease({ from: /** @type {string} */ (a.from), to: /** @type {string} */ (a.to), source: /** @type {string} */ (a.source), move: isMove(a.move) ? a.move : undefined, dryRun: a['dry-run'], sysRoot: path.join(REPO_ROOT, systemFolderOf(REPO_ROOT)) });
    console.log(JSON.stringify(out));
  } catch (error) {
    console.error(`update-release: ${String(/** @type {Error} */ (error)?.message ?? error).trim().split('\n')[0]}`);
    process.exitCode = 1;
  }
}
