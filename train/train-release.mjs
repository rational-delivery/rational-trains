#!/usr/bin/env node
// node rational-trains/train/train-release.mjs --train 640 [--phase 5 | --manual] [--system [--system-bump minor|major|hotfix]] [--dry-run]
// The train's one release from a worktree of its branch: one version, one CHANGELOG entry from the fragments, the
// client's What's new, baselines lowered to the release commit's run; then release-queue.mjs takes the PR.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { NONE, placeOf, productFact, REPO_ROOT } from '../lib/product.mjs';
import { issueOfBranch, issueOfTitle } from '../lib/car-issue.mjs';
import { isCopy, releaseLines, releaseSection } from '../ci/static/ratchet.mjs';
import { COPY_FILE } from '../ci/copy-integrity.mjs';
import { heldAs } from '../lib/boundary.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { kindOf, noVersionNote, readTrain, shortNameOf } from '../quality/project-fields.mjs';
import { local } from '../quality/ride.mjs';
import { moveStatus } from '../quality/statuses.mjs';
import { planOrder } from '../quality/train-board.mjs';
import { changelogSection, withChangelog, withWhatsNew } from './release-queue.mjs';
import { releaseReviewCommand } from './queue-release-review.mjs';
import { MANIFEST, TEXTS, withTemplates } from './setup/templates.mjs';
import { TEMPLATE_DIR, TEMPLATES } from '../lib/issue-templates.mjs';
import { noVersionFile, ORCA_MANIFEST, orcaVersion, releaseFiles, shortName, withManifestVersion } from './release-files.mjs';
import { bumpSystem, compare, display, full, hasNoLine, isTrainLine, manifest, next, nextSystem, parse, SYSTEM_BUMPS, trainLine, versionToken } from './versions.mjs';
import { queueExec, sleepSync } from './gh-bounded.mjs';
import { portsOver } from './queue-ci.mjs';
import { changeKind, recordHere } from './queue-notes.mjs';
import { cumulativeChanges, HOP_NOTES, notesOn, shortOf } from './update-changes.mjs';
import { releaseBaselines } from './queue-crap.mjs';
import { tagName } from './release-tag.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { whatsNewRead } from './head-lines.mjs';
import { coAuthorOf } from './settings.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { takeOwnGit } from '../lib/code-host/own-git.mjs';
import { loadSettings, PRODUCT_FILE } from '../lib/settings.mjs';
import { stateDir } from '../lib/files.mjs';
import { grantedEnv } from '../lib/seams/validate.mjs';
import { isMain } from '../lib/main.mjs';

const RT = systemPrefix();
const FRAGMENTS = 'changelog.d';

/** The system's release files beside a product (`rational-trains/`) or at the repository's root (''). @param {string} prefix */
const systemPaths = (prefix) => Object.freeze({ fragments: `${prefix}${FRAGMENTS}`, version: `${prefix}VERSION`, manifest: `${prefix}.claude-plugin/plugin.json`, orca: `${prefix}${ORCA_MANIFEST}`, changelog: `${prefix}CHANGELOG.md`, templates: `${prefix}${MANIFEST}`, texts: `${prefix}${TEXTS}`, templateDir: `${prefix}${TEMPLATE_DIR}` });

const SYSTEM = systemPaths(RT);
const RECORD_KEY = 'RT_RELEASE_RECORD';
const OWN_CONF = `== ${PRODUCT_FILE}: left as it is: the system's own repository, whose deployment sets an update's settings itself (#2075)`;

/** The whole number is read, so a typo is never cut down to a valid version; on the per-car line a fourth digit is refused, unless `fourth`. */
export function versionLine(body, trainNumbers, { fourth = false } = {}) {
  for (const raw of String(body ?? '').split('\n')) {
    const line = raw.replace(/[*_`]/g, '').trim().match(/^Version\s*:\s*(.*)$/i)?.[1];
    // The template's placeholder is no version yet.
    if (line == null || line.startsWith('<')) continue;
    const token = versionToken(line);
    const v = token && parse(token);
    if (!v) throw new Error(`the train issue's Version line says "${line.slice(0, 40)}", which is not a version`);
    if (v[3] !== 0 && !fourth && !isTrainLine(v, trainNumbers)) throw new Error(`the train issue's Version line says ${token}: on the per-car line the fourth digit is never bumped, a reader sees the same ${display(v, trainNumbers)}`);
    return full(v);
  }
  return null;
}

export const releaseKind = (version) => (parse(version)[3] !== 0 ? 'manual' : 'train');

const KIND_WORDS = { train: 'train release', manual: 'manual release' };

/** train/<three digits> for a train release, the four for a manual one. */
export const releaseBranch = (version, kind) => `train/${kind === 'manual' ? full(version) : manifest(version)}`;

const nounOf = (body) => (kindOf(body) === 'cart' ? 'cart' : 'train');

/** A cart takes the fourth digit; any other kind the next train number; under RT_VERSION_LINE=none a cart too: #583 */
const kindRelease = (body, line = trainLine()) => (kindOf(body) === 'cart' && !hasNoLine(line) ? 'manual' : 'train');

/** Null when they agree. */
function kindRefusal({ train, body, kind, said, mainVersion, phase, line }) {
  const asked = kindRelease(body, line);
  if (kind === asked) return null;
  const would = said ?? full(next(mainVersion, { kind, phase: kind === 'train' ? phase : null, line }));
  const right = full(next(mainVersion, { kind: asked, phase: asked === 'train' ? phase : null, line }));
  if (asked === 'manual') {
    const how = said ? `its Version line says ${said}` : `it has no Version line, so it would be released as ${would}`;
    return `#${train}'s **Kind:** line says cart, but ${how}, a train release: a cart takes the fourth digit, never a train number (the next is ${right}, versions.mjs next --manual); write **Version:** ${right} on it${said ? '' : ', or pass --manual'}`;
  }
  const how = said ? `its Version line says ${said}` : `--manual asks for ${would}`;
  return `#${train}'s **Kind:** is ${kindOf(body)} (a train; a cart says **Kind:** cart), but ${how}, a manual release: a train takes the next train number, ${right}; fix the Version line, or the Kind line if this is a cart`;
}

/** Must be the next release of its own kind after main's; a kind the issue's **Kind:** line contradicts is refused. */
export function releasePlan({ train, body, mainVersion, manual = false, phase = null, line: given = /** @type {import('./versions.mjs').Line | null} */ (null) }) {
  const line = given ?? trainLine();
  if (manual && hasNoLine(line)) throw new Error('--manual asks for a fourth digit, and RT_VERSION_LINE=none has none: a cart takes the next third part, as a train does; drop --manual');
  const said = versionLine(body, line);
  const kind = said ? releaseKind(said) : manual ? 'manual' : 'train';
  if (manual && kind !== 'manual') throw new Error(`--manual, but the train issue's Version line says ${said}, a train release: a manual release takes the fourth digit (versions.mjs next --manual)`);
  if (kind === 'manual' && phase != null) throw new Error(`--phase starts a train release, and ${said ?? 'this'} is a manual release, which keeps main's phase`);
  const refusal = kindRefusal({ train, body, kind, said, mainVersion, phase, line });
  if (refusal) throw new Error(refusal);
  const expected = full(next(mainVersion, { kind, phase: kind === 'train' ? phase : null, line }));
  const version = said ?? expected;
  // No line: released all the same, but said, since Train Guard's label then has no version.
  const note = said ? null : `${noVersionNote(train)}; released as ${version}, the next ${KIND_WORDS[kind]} after main's ${mainVersion}`;
  if (compare(version, mainVersion) <= 0) throw new Error(`the train's version ${version} is not above main's ${mainVersion}`);
  if (version !== expected) throw new Error(`the train issue says ${version}, but the next ${KIND_WORDS[kind]} after main's ${mainVersion} is ${expected}: fix the Version line${kind === 'train' ? ', or pass --phase' : ''}`);
  return { version, kind, note };
}

/** The bump the root's release takes: a hotfix's where a cart's Version line names the fourth digit (#2548). */
function rootBump({ train, body, mainVersion, bump, said }) {
  const kind = kindOf(body);
  if (bump === 'hotfix' && kind !== 'cart') throw new Error(`--system-bump hotfix takes a fourth digit, and #${train}'s **Kind:** is ${kind}: a train takes the next patch, ${bumpSystem(mainVersion)}; drop it, or fix the Kind line if this is a cart`);
  return bump === 'patch' && said && parse(said)[3] ? 'hotfix' : bump;
}

/** Where the system is the repository's root the one version is the system's, a cart's too; the Version line must name it: rt#2208 */
export function rootPlan({ train, body, mainVersion, manual = false, phase = null, bump = 'patch' }) {
  if (manual || phase != null) throw new Error(`${manual ? '--manual' : '--phase'} numbers a product beside the system: where the system is the repository's root a train takes the next patch, a cart's Version line may name the next fourth digit, and the minor or major moves with --system-bump`);
  const said = versionLine(body, undefined, { fourth: kindOf(body) === 'cart' });
  const takes = rootBump({ train, body, mainVersion, bump, said });
  const version = bumpSystem(mainVersion, takes);
  if (said && compare(said, version) !== 0) throw new Error(`the train issue says ${display(said)}, but the system's next release after main's ${mainVersion} is ${version}${takes === 'patch' ? '' : ` (--system-bump ${takes})`}: fix the Version line`);
  return { version, kind: takes === 'hotfix' ? 'manual' : 'train', ...(takes !== bump && { bump: takes }), note: said ? null : `${noVersionNote(train)}; released as ${version}, the system's next after main's ${mainVersion}` };
}

export const whatsNewOf = (body) => whatsNewRead(body).text;

/** Loaded dynamically, so the system imports nothing of the product; a checkout without them refuses where they are used. */
export const OLD_TEXT_CHECK = Object.freeze(['apps/app/src/test/doctrine/allowlist.js', 'apps/app/src/test/doctrine/bannedVocabulary.js']);
/** @typedef {{ BANNED_TERMS: { term: string, why: string }[], matchesTerm: (text: string, term: string) => boolean, isAllowed: (term: string, line: string, file: string) => boolean }} OldTextCheck */
/** @type {Partial<OldTextCheck> & { error: Error | null }} */
const doctrine = await Promise.all(OLD_TEXT_CHECK.map((file) => import(new URL(`../../${file}`, import.meta.url).href))).then(
  ([allowlist, vocabulary]) => ({ isAllowed: allowlist.isAllowed, BANNED_TERMS: vocabulary.BANNED_TERMS, matchesTerm: vocabulary.matchesTerm, error: null }),
  (error) => ({ error }),
);

function oldTextCheck() {
  if (!doctrine.error) return doctrine;
  throw new Error(`the release text check's old path, the text policy's modules (${OLD_TEXT_CHECK.join(', ')}), could not be loaded (${String(doctrine.error?.message ?? doctrine.error).split('\n')[0]}): name the product's check in rational-trains.product.conf (RT_RELEASE_TEXT_CHECK: its module's path, or none)`);
}

export const WHATS_NEW = 'apps/app/src/content/whats-new.md';

/** Read as the old text check's own test reads the client notes file, so the release refuses exactly what its cloud run would fail. */
/**
 * @param {string} text @param {{ terms?: OldTextCheck['BANNED_TERMS'], matches?: OldTextCheck['matchesTerm'], allowed?: OldTextCheck['isAllowed'], file?: string }} [options]
 */
export function bannedInWhatsNew(text, { terms, matches, allowed, file = WHATS_NEW } = {}) {
  // A test passes its own allowlist.
  const own = terms && matches && allowed ? null : oldTextCheck();
  terms ??= own.BANNED_TERMS;
  matches ??= own.matchesTerm;
  allowed ??= own.isAllowed;
  const hits = [];
  for (const line of String(text ?? '').split('\n')) {
    for (const { term, why } of terms) {
      if (!matches(line, term) || allowed(term, line.trim(), file)) continue;
      const sentence = line.trim().split(/(?<=[.!?])\s+/).find((s) => matches(s, term)) ?? line.trim();
      hits.push({ term, why, sentence });
    }
  }
  return hits;
}

const TEXT_CHECK_KEY = 'RT_RELEASE_TEXT_CHECK';

/** @typedef {object} TextCheck @property {((text: string) => { term: string, sentence: string, why: string }[]) | null} check @property {string | null} by */

/** @type {Readonly<TextCheck>} */
export const DOCTRINE_TEXT_CHECK = Object.freeze({ check: (text) => bannedInWhatsNew(text), by: null });

function hitsOf(result, by) {
  const shaped = (h) => h && typeof h === 'object' && ['term', 'sentence', 'why'].every((k) => typeof h[k] === 'string');
  if (Array.isArray(result) && result.every(shaped)) return result.map(({ term, sentence, why }) => ({ term, sentence, why }));
  const what = result && typeof result.then === 'function' ? 'a promise (check must answer at once)' : Array.isArray(result) ? 'a list with an entry that is not { term, sentence, why }, each a string' : result === null ? 'null' : typeof result;
  throw new Error(`${by} (${TEXT_CHECK_KEY}) answered check(text) with ${what}, not a list of { term, sentence, why }: the release refuses rather than read it as nothing forbidden`);
}

/**
 * A module that cannot be loaded or answers anything else is refused, never read as "nothing forbidden".
 * @param {{ fact?: (key: string) => string | null, root?: string, load?: (file: string) => Promise<Record<string, unknown>> }} [options]
 * @returns {Promise<Readonly<TextCheck>>}
 */
export async function loadReleaseTextCheck({ fact = productFact, root = REPO_ROOT, load = (file) => import(pathToFileURL(file).href) } = {}) {
  const value = fact('releaseTextCheck');
  if (value == null) return DOCTRINE_TEXT_CHECK;
  if (value === NONE) return Object.freeze({ check: null, by: NONE });
  let module;
  try {
    module = await load(path.join(root, value));
  } catch (error) {
    throw new Error(`${TEXT_CHECK_KEY} names ${value}, which could not be loaded (${String(error?.message ?? error).split('\n')[0]}): the release refuses rather than check nothing`);
  }
  const fn = typeof module?.check === 'function' ? module.check : typeof module?.default === 'function' ? module.default : null;
  if (!fn) throw new Error(`${TEXT_CHECK_KEY} names ${value}, which exports neither check(text) nor a default function: the release refuses rather than check nothing`);
  return Object.freeze({ check: (text) => hitsOf(fn(text), value), by: value });
}

export function whatsNewRefusal(hits, { by = null } = {}) {
  const shown = (sentence, term) => {
    if (sentence.length <= 160) return sentence;
    const from = Math.max(0, sentence.toLowerCase().indexOf(term.toLowerCase().split(/\s+/)[0]) - 60);
    return `${from ? '…' : ''}${sentence.slice(from, from + 140)}${from + 140 < sentence.length ? '…' : ''}`;
  };
  const each = hits.map((h) => `"${h.term}" in "${shown(h.sentence, h.term)}" (${h.why})`);
  if (by) return `the train issue's What's new uses words the product's release text check forbids (${by}, ${TEXT_CHECK_KEY}): ${each.join('; ')}. Reword it on the train issue, or change what ${by} allows`;
  const [allowlist, words] = OLD_TEXT_CHECK;
  return `the train issue's What's new uses the text policy's blocked words, which ${path.basename(words, '.js')}.test.js fails in the release's cloud run: ${each.join('; ')}. Reword it on the train issue (doctrine §5), or argue an entry in ${allowlist}`;
}

/** Closes the train issue: GitHub then links the release to the train's row on Train Guard. */
export function releaseBody({ train, name, version, branch, cars, noun = 'train', kind = 'train', baselines = null, clientNotes = true, system = null, tag = null, record = null }) {
  const why = kind === 'manual' ? 'a manual release: the fourth digit, `versions.mjs next --manual`, so it takes no train number' : 'one version per train';
  return [
    `The release of ${noun} #${train}, **${name}**, as **v${version}** (${why}).`,
    '',
    `Its cars were merged into \`${branch}\` one at a time by the release queue and checked on the branch's preview; the close-out ran on this branch before production. This PR brings them to production together: the CHANGELOG entry is their fragments${clientNotes ? `, the What's new entry is the ${noun} issue's` : ''}.`,
    '',
    `Cars: ${cars.map((n) => `#${n}`).join(', ')}.`,
    '',
    ...(system ? [`Rational Trains is released with it as **${system.version}** (from ${system.from}${system.bump === 'patch' ? '' : `, a ${system.bump} bump asked for with \`--system-bump ${system.bump}\``}; its entry in \`${SYSTEM.changelog}\`), and the release queue tags the merge \`${tagName(system.version)}\`.`, ''] : []),
    ...(tag ? [`The release queue tags the merge \`${tag}\`.`, ''] : []),
    ...(baselines ? [releaseSection(baselines), ''] : []),
    ...(record?.files.length ? [`**The product's record** (\`${RECORD_KEY}\`), made at \`${record.head}\`, the head this PR releases: ${record.files.map((f) => `\`${f}\``).join(', ')}.`, ''] : []),
    `Closes #${train}`,
    '',
    `The ${noun} issue closes when this merges. Its state stays its **State:** line, and its manual tails are their own issues.`,
  ].join('\n');
}

export function fragmentOrder(files, plan) {
  const issue = (f) => Number(f.match(/(\d+)\.md$/)?.[1]);
  const placed = (f) => (plan.includes(issue(f)) ? plan.indexOf(issue(f)) : plan.length + issue(f));
  return files.filter((f) => /^\d+\.md$/.test(f)).sort((a, b) => placed(a) - placed(b));
}

/** Cut on the separators alone: a PR description quoting a git log has "Merge pull request" lines too. */
export function mergesOf(log) {
  const text = String(log ?? '');
  const out = [];
  for (const entry of text.split(text.includes('\x1e') ? '\x1e' : /\n(?=Merge )/)) {
    const fields = entry.replace(/^\s+/, '').split('\x1f');
    const sha = /^[0-9a-f]{40}$/.test(fields[0] ?? '') ? fields.shift() : null;
    const [subject = '', body = ''] = fields;
    const m = subject.match(/^Merge pull request #(\d+) from [^/\s]+\/(\S+)/);
    if (!m) continue;
    // The rest may be the PR's description, whose "(#N)" is not the car.
    const title = body.split('\n').find((l) => l.trim())?.trim() ?? '';
    out.push({ sha, pr: Number(m[1]), branch: m[2], title, issue: issueOfBranch(m[2]) ?? issueOfTitle(title) });
  }
  return out;
}

export const carsMerged = (log) => [...new Set(mergesOf(log).map((m) => m.issue).filter(Boolean))];

/** A lane that wrote "(PR #N)." before the PR existed guessed it; `merges`: every merge HEAD holds, main's merged in among them (#1838). */
export function unmergedPrs(fragments, merges) {
  const merged = new Set(merges.map((m) => m.pr));
  const out = [];
  for (const [file, text] of Object.entries(fragments)) {
    for (const line of String(text).split('\n')) {
      const pr = Number(line.match(/\bPR #(\d+)\)\.?\s*$/)?.[1]);
      if (pr && !merged.has(pr)) out.push({ file, pr });
    }
  }
  return out;
}

const bulletsOf = (/** @type {string} */ t) => t.split('\n').filter((l) => !/^\s*\*\*Change:\*\*/.test(l)).join('\n').trim();

/** A product fragment's stray kind line is the release's to drop, as the system's is: #2113 */
export function changelogEntry(shown, date, fragments) {
  const body = fragments.map(bulletsOf).filter(Boolean).join('\n');
  return `## ${shown} — ${date}\n\n${body}\n`;
}

const NO_APP_CHANGE = '- No change to the app: ';
export const systemOnlyNote = (version) => `${NO_APP_CHANGE}Rational Trains ${version} (see \`${SYSTEM.changelog}\`).`;

const BREAKING = 'Breaking:';
const grouped = (/** @type {string[]} */ breaking, /** @type {string[]} */ rest) => [breaking.length ? `${BREAKING}\n\n${breaking.join('\n')}` : null, rest.length ? rest.join('\n') : null].filter(Boolean).join('\n\n');

/** No blank line inside a breaking note: the hop's reader ends the Breaking group at one (#2541). @param {string} version @param {string} date @param {string[]} texts */
export function systemEntry(version, date, texts) {
  const breaking = texts.filter((t) => changeKind(t) === 'breaking').map((t) => bulletsOf(t).replace(/\n\s*\n/g, '\n')).filter(Boolean);
  const rest = texts.filter((t) => changeKind(t) !== 'breaking').map(bulletsOf).filter(Boolean);
  return `## ${version} — ${date}\n\n${grouped(breaking, rest)}\n`;
}

const TOP = /^[-*+]\s/;
/** Each top-level line with the lines under it. @param {string[]} lines @returns {string[][]} */
const notesOf = (lines) => lines.reduce((out, l) => (TOP.test(l) || !out.length ? out.push([l]) : out.at(-1)?.push(l), out), /** @type {string[][]} */ ([]));

/**
 * #1422, #1838: a note whose top-level line the entry holds is never added twice, the lines under it with it; a sub-bullet or
 * a continuation line is never matched alone. With `kinds` a breaking note joins the Breaking lead.
 * @param {string} section @param {string[]} texts @param {{ kinds?: boolean }} [o]
 */
export function withLateNotes(section, texts, { kinds = false } = {}) {
  const has = new Set(section.split('\n').filter((l) => TOP.test(l)).map((l) => l.trim()));
  const fresh = (/** @type {string} */ t) => notesOf(bulletsOf(t).split('\n').filter((l) => l.trim())).filter(([head]) => !TOP.test(head) || (!has.has(head.trim()) && has.add(head.trim()))).flat();
  const [head, ...parts] = section.trimEnd().split('\n\n');
  const lead = kinds && parts[0] === BREAKING ? parts.splice(0, 2)[1] : null;
  const breaking = [lead, ...texts.filter((t) => kinds && changeKind(t) === 'breaking').flatMap(fresh)].filter((l) => l != null);
  const added = texts.filter((t) => !kinds || changeKind(t) !== 'breaking').flatMap(fresh);
  const kept = parts.join('\n\n');
  const rest = [added.length && kept.startsWith(NO_APP_CHANGE) ? '' : kept, ...added].filter(Boolean);
  return `${head}\n\n${grouped(/** @type {string[]} */ (breaking), rest)}\n`;
}

/** @param {string} file @param {string} version @param {string[]} texts @param {{ readFile: (file: string) => string, kinds?: boolean }} o */
function lateEntry(file, version, texts, { readFile, kinds = false }) {
  const text = readFile(file);
  const section = changelogSection(text, version);
  if (!section) throw new Error(`${file} has no "## ${version} — " entry: the release commit's entry is gone, so the notes merged since have nowhere to go`);
  const entry = withLateNotes(section, texts, { kinds });
  return { entry, text: text.replace(section, () => entry) };
}

/**
 * #1422: the branch's own release commits of this version, oldest first, each with the fragments it removed.
 * @param {(cmd: string, args: string[]) => string} sh @param {{ version: string, train: number, side: ReturnType<typeof systemPaths>, copy: boolean }} o
 */
function priorReleases(sh, { version, train, side, copy }) {
  const dirs = [...new Set([FRAGMENTS, ...(copy ? [] : [side.fragments])])];
  const lead = `v${version} release: `;
  const ours = (s = '') => s.startsWith(lead) && Number(/^\S+ #(\d+),/.exec(s.slice(lead.length))?.[1]) === train;
  return sh('git', ['log', '--reverse', '--format=%H%x1f%s', 'origin/main..HEAD'])
    .split('\n')
    .map((l) => l.split('\x1f'))
    .filter(([sha, s]) => /^[0-9a-f]{40}$/.test(sha) && ours(s))
    .map(([sha]) => ({ sha, gathered: sh('git', ['diff', '--name-only', '--diff-filter=D', `${sha}^1`, sha, '--', ...dirs]).split('\n').filter((f) => /\/\d+\.md$/.test(f)) }));
}

const carOf = (/** @type {string} */ file) => Number(file.match(/(\d+)\.md$/)?.[1]);

/** Only the system's own repository has the templates to fingerprint (#437). @param {ReturnType<typeof systemPaths>} sys @param {string} version @param {(file: string) => string} readFile @returns {[string, string][]} */
function templateWrites(sys, version, readFile) {
  const read = (/** @type {string} */ f) => {
    try {
      return readFile(f);
    } catch {
      return null;
    }
  };
  const texts = Object.fromEntries(TEMPLATES.map((t) => [t, read(`${sys.templateDir}/${t}`)]));
  if (Object.values(texts).some((t) => t === null)) return [];
  return [[sys.templates, withTemplates(read(sys.templates), /** @type {Record<string, string>} */ (texts), version)], ...TEMPLATES.map((t) => /** @type {[string, string]} */ ([`${sys.texts}/${t}`, texts[t]]))];
}

/** A tree from before the Orca plugin (#2872) has no manifest of it. @param {ReturnType<typeof systemPaths>} sys @param {string} version @param {(file: string) => string} readFile @returns {[string, string][]} */
function orcaWrites(sys, version, readFile) {
  let text;
  try {
    text = readFile(sys.orca);
  } catch {
    return [];
  }
  return [[sys.orca, withManifestVersion(text, orcaVersion(version), sys.orca)]];
}

/** @param {string[]} paths @param {(file: string) => string} readFile @param {ReturnType<typeof systemPaths>} sys */
function kinded(paths, readFile, sys) {
  const texts = paths.map((p) => readFile(p));
  const kindless = paths.find((_, i) => !changeKind(texts[i]));
  if (kindless) throw new Error(`${kindless} opens with no kind: its first line is \`**Change:** breaking\`, \`feature\` or \`fix\` (#1747, ${sys.fragments}/README.md)`);
  return texts;
}

/** #2541: every Breaking line of a system release has its hop note, or a person's step in it would show as news. @param {string} version @param {string} entry @param {typeof HOP_NOTES} [hopNotes] */
function hopNoted(version, entry, hopNotes = HOP_NOTES) {
  const { breaking } = cumulativeChanges(entry, '0.0.0', version);
  const missing = breaking.filter((c) => !notesOn(c, hopNotes).length).map((c) => shortOf(c.line));
  if (missing.length) throw new Error(`${missing.length} Breaking line(s) of ${version} have no entry in HOP_NOTES (${RT}train/update-changes.mjs), so the upgrade screen would show a person's step as news: ${missing.join('; ')}. Add { version: '${version}', match: 'a part of the line', id, kind } for each: 'you' for a step every deployment takes, 'system' for one the update takes, else 'new' (#2541)`);
}

/**
 * A `bump` other than patch with no fragment is refused: the owner's word must not vanish.
 * @param {{ files: string[], date: string, readFile: (file: string) => string, bump?: string, sys?: ReturnType<typeof systemPaths>, hopNotes?: typeof HOP_NOTES }} o
 */
function systemRelease({ files, date, readFile, bump = 'patch', sys = SYSTEM, hopNotes }) {
  if (!files.length && bump !== 'patch') throw new Error(`--system-bump ${bump} asks for a system release, but there is no fragment in ${sys.fragments}/`);
  if (!files.length) return null;
  const paths = files.map((f) => `${sys.fragments}/${f}`);
  const texts = kinded(paths, readFile, sys);
  const from = readFile(sys.version).trim();
  const version = nextSystem(from, texts.map((t) => /** @type {string} */ (changeKind(t))), bump);
  const entry = systemEntry(version, date, texts);
  hopNoted(version, entry, hopNotes);
  const writes = [
    [sys.version, `${version}\n`],
    [sys.manifest, withManifestVersion(readFile(sys.manifest), version, sys.manifest)],
    ...orcaWrites(sys, version, readFile),
    [sys.changelog, withChangelog(readFile(sys.changelog), entry, version, version)],
    ...templateWrites(sys, version, readFile),
  ];
  return { from, version, bump, entry, paths, writes };
}

/** @param {string} what @param {string} heldBy the file this product holds the system by */
const copyRefusal = (what, heldBy) => `${what} asks for a system release, and this product holds the system as ${heldAs(heldBy)}: the system is released in its own repository, never from the ${heldBy === PIN_FILE ? 'laid release' : 'copy'}`;

/** @param {string} heldBy @param {string} folder @param {string[]} found the notes in it */
function copyLine(heldBy, folder, found) {
  const [held, whose] = heldBy === PIN_FILE ? [`the release ${PIN_FILE} names`, "that release's, never this one's"] : [`the product's copy (${COPY_FILE})`, "the copy's, never this release's"];
  return `== the system here is ${held}: no system release, and ${folder}/ is left as it is${found.length ? ` (${found.join(', ')}: ${whose})` : ''}`;
}

const namesIn = (listDir, dir) => {
  try {
    return listDir(dir);
  } catch {
    return [];
  }
};

/** #1422: what a run after the release commit refuses before anything is written. @param {Record<string, any>} o @param {string} at */
function lateRefusal({ notes, plan, issue, train, version, branch, release, readFile }, at) {
  const roster = new Set([...plan, ...(issue.cars ?? [])]);
  const strangers = notes.filter((f) => !roster.has(carOf(f)));
  if (strangers.length) throw new Error(`${strangers.join(', ')}, merged since v${version}'s release commit ${at}, names no car of #${train} (its plan table, its sub-issues): add the car to the train, or take the note out of ${branch}`);
  const written = readFile(release.version).trim();
  if (written !== version) throw new Error(`${release.version} reads ${written} on ${branch}, but v${version}'s release commit ${at} wrote ${version}: put it back first`);
}

/** A system the release commit released takes its late notes into that entry; one it did not is released now. @param {Record<string, any>} o */
function lateEntries({ readFile, release, side, oneSide, files, systemFiles, prior, shown, date, systemBump, hopNotes, log }) {
  const product = files.length ? lateEntry(release.changelog, shown, files.map((f) => readFile(`${FRAGMENTS}/${f}`)), { readFile }) : null;
  const before = oneSide || prior.some((p) => p.gathered.some((f) => f.startsWith(`${side.fragments}/`)));
  if (!before) return { product, own: null, system: systemRelease({ files: systemFiles, date, readFile, bump: systemBump, sys: side, hopNotes }) };
  if (!oneSide && systemBump !== 'patch') log(`!! --system-bump ${systemBump} is not applied: v${shown}'s release numbered Rational Trains ${readFile(side.version).trim()} already, and a late run adds to that entry with its number kept`);
  if (!systemFiles.length) return { product, own: null, system: null };
  const version = readFile(side.version).trim();
  const own = lateEntry(side.changelog, version, kinded(systemFiles.map((f) => `${side.fragments}/${f}`), readFile, side), { readFile, kinds: true });
  hopNoted(version, own.entry, hopNotes);
  // #1500: at the root the late commit is the release's too, so it writes what the release commit would.
  const root = oneSide ? [...orcaWrites(side, version, readFile), ...templateWrites(side, version, readFile)] : [];
  return { product, own, system: { version, entry: own.entry, writes: [[side.changelog, own.text], ...root] } };
}

/** #2116: null where unset or none. @param {(key: string) => string | null} [fact] */
export const recordCommand = (fact = productFact) => placeOf('releaseRecord', null, fact);

/** Its own process group, so a time-out stops the command's children with it; 124 is the time-out, as timeout(1) says it. */
const GROUP_RUN = "const{spawn}=require('node:child_process');const[c,ms]=process.argv.slice(1);const p=spawn('sh',['-c',c],{detached:true,stdio:['ignore','inherit','inherit']});const k=(s)=>{try{process.kill(-p.pid,s)}catch{}};const t=setTimeout(()=>{process.exitCode=124;k('SIGTERM');setTimeout(()=>k('SIGKILL'),2000)},+ms);p.on('exit',(code)=>{clearTimeout(t);if(process.exitCode!==124)process.exitCode=code??1})";

/**
 * The record command at `root`, its environment the adapters' base (#462) and no secret, its output to a log in the state folder.
 * @param {{ command: string, head: string, files: string[], root: string, logDir?: string, minutes?: number }} o
 * @returns {{ code: number | null, timedOut: boolean, seconds: number, minutes: number, log: string, tail: string[] }}
 */
function runRecord({ command, head, files, root, logDir = stateDir(), minutes = Number(loadSettings().get('stepCeilingMinutes')) }) {
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, `release-record-${head.slice(0, 12)}.log`);
  const ms = minutes * 60_000;
  const fd = fs.openSync(log, 'w');
  const started = Date.now();
  let run;
  try {
    run = spawnSync(process.execPath, ['-e', GROUP_RUN, command, String(ms)], { cwd: root, env: { ...grantedEnv({}, { dir: logDir }), RT_RECORD_COMMIT: head, RT_RELEASE_FILES: files.join(' ') }, stdio: ['ignore', fd, fd], timeout: ms + 30_000 });
  } finally {
    fs.closeSync(fd);
  }
  const elapsed = Date.now() - started;
  const timedOut = /** @type {NodeJS.ErrnoException | undefined} */ (run.error)?.code === 'ETIMEDOUT' || (run.status === 124 && elapsed >= ms);
  return { code: run.status, timedOut, seconds: Math.round(elapsed / 100) / 10, minutes, log, tail: fs.readFileSync(log, 'utf8').trimEnd().split('\n').slice(-20) };
}

/** RT_RELEASE_FILES: every path the release changes after the record, the notes it removes among them. @param {Record<string, any>} o @returns {string[]} */
const releaseWrites = ({ oneSide, release, system, baselines, notes }) => [...new Set([...(oneSide ? [] : release.list), ...(system?.writes ?? []).map(([f]) => f), ...(baselines.files ?? []), ...(baselines.writes ?? []).map(([f]) => f), ...notes])];

/** `git status --porcelain -z`, each path with its state; a rename's source is skipped. @param {string} text */
function statusOf(text) {
  const parts = text.split('\0').filter(Boolean);
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    out.push({ state: parts[i].slice(0, 2), file: parts[i].slice(3) });
    if (/^[RC]/.test(parts[i])) i++;
  }
  return out;
}

/** A refused record's files out again, so the next run finds the tree clean. @param {(cmd: string, args: string[]) => string} sh @param {{ state: string, file: string }[]} changed */
function undoRecord(sh, changed) {
  const isNew = (/** @type {{ state: string }} */ c) => c.state === '??' || c.state.startsWith('A');
  const tracked = changed.filter((c) => !isNew(c)).map((c) => c.file);
  const untracked = changed.filter(isNew).map((c) => c.file);
  const staged = changed.filter((c) => c.state.startsWith('A')).map((c) => c.file);
  if (staged.length) sh('git', ['reset', '-q', '--', ...staged]);
  if (tracked.length) sh('git', ['checkout', '-q', 'HEAD', '--', ...tracked]);
  if (untracked.length) sh('git', ['clean', '-fq', '--', ...untracked]);
}

/** Null where the record stands. @param {ReturnType<typeof runRecord>} r @param {string[]} files @param {string[]} banned @param {string} what */
function recordRefusal(r, files, banned, what) {
  if (r.timedOut) return `${what} timed out at RT_STEP_CEILING_MIN (${r.minutes} min) after ${r.seconds} s`;
  if (r.code !== 0) return `${what} exited ${r.code ?? 'on a signal'} after ${r.seconds} s`;
  if (!files.length) return `${what} changed nothing: a record writes its own files at the root, and the release commits them`;
  return banned.length ? `${what} changed ${banned.join(', ')}, the release's own files or its notes: a record writes its own files alone` : null;
}

/**
 * #2116: the product's record of `head`, before any release write; the files it wrote, none with no record or on a dry run.
 * @param {{ command?: string | null, head: string, allowance: string[], fragments: string[], sh: (cmd: string, args: string[]) => string, log: (line: string) => void, dryRun: boolean, run?: typeof runRecord }} o
 * @returns {string[]}
 */
function releaseRecord({ command = recordCommand(), head, allowance, fragments, sh, log, dryRun, run = runRecord }) {
  if (!command) return [];
  if (dryRun) return (log(`== would run ${RECORD_KEY} (${command}) on ${head}`), []);
  const r = run({ command, head, files: allowance, root: sh('git', ['rev-parse', '--show-toplevel']).trim() });
  const changed = statusOf(sh('git', ['status', '--porcelain', '-z', '--untracked-files=all']));
  const files = changed.map((c) => c.file);
  const banned = files.filter((f) => allowance.includes(f) || fragments.some((d) => f.startsWith(`${d}/`)));
  const why = recordRefusal(r, files, banned, `${RECORD_KEY} (${command}) at ${head}`);
  if (!why) return (log(`== the product's record (${RECORD_KEY}): ${files.join(', ')}, of ${head}`), files);
  undoRecord(sh, changed);
  if (r.code !== 0 || r.timedOut) for (const line of [`!! ${RECORD_KEY}'s last lines (${r.log}):`, ...r.tail.map((l) => `   ${l}`)]) log(line);
  throw new Error(`${why}; the release stops before any write, nothing committed${files.length ? `, the record's files taken out again (${files.join(', ')})` : ''}; its log ${r.log}`);
}

/**
 * The open release PR, else a new one: a first run whose pull request was not opened after its push left none.
 * @param {Record<string, any>} o @param {any} system @param {any} baselines @param {string[]} [recorded] @returns {string}
 */
function releasePr({ host, log, release, oneSide, train, version, branch, title, noun, name, issue, kind, prefix, head }, system, baselines, recorded = []) {
  const open = valueOf(host.prs({ state: 'open', branch, base: 'main', limit: 1, own: true }, ['url']))[0]?.url;
  if (open) return (log(`== ${open} is v${version}'s release PR already: the commit is on it`), open);
  const body = releaseBody({ train, name, version, branch, cars: issue.cars, noun, kind, baselines, clientNotes: Boolean(release.client) && !oneSide, system, tag: oneSide ? tagName(version, prefix) : null, record: { head, files: recorded } });
  return valueOf(host.openPr({ title, body, branch, base: 'main' })).url;
}

/** @param {Record<string, any>} o @param {ReturnType<typeof lateEntries>} e @param {any} baselines @param {string[]} recorded @returns {string} the PR */
function lateCommit(o, { product, own, system }, baselines, recorded) {
  const { sh, writeFile, release, oneSide, notes, train, version, branch, noun, name, coAuthor } = o;
  const writes = [...(product ? [[release.changelog, product.text]] : []), ...(system?.writes ?? []), ...(baselines.writes ?? [])];
  for (const [file, text] of writes) writeFile(file, text);
  if (release.generate && !oneSide) sh(release.generate[0], release.generate.slice(1));
  sh('git', ['rm', '-q', ...notes]);
  sh('git', ['add', '--', ...(oneSide ? [] : release.list), ...writes.map(([file]) => file), ...recorded]);
  const released = system && !own && !oneSide ? `; Rational Trains ${system.version}` : '';
  sh('git', ['commit', '-m', `v${version} release: ${noun} #${train}, ${name}; the notes merged since: ${notes.map((f) => `#${carOf(f)}`).join(', ')}${released}\n\n${coAuthor}`]);
  sh('git', ['push', 'origin', `HEAD:${branch}`]);
  return releasePr(o, released ? system : null, baselines, recorded);
}

/**
 * #2116: no note since the release commit, and the branch moved past its last one (main merged in): the record is made again at
 * the new head, in a commit of its own. Null where no record is set or nothing moved.
 * @param {Record<string, any>} o @param {string} at @param {Record<string, any>} kept
 */
function lateRecordOnly(o, at, kept) {
  const { sh, log, version, branch, dryRun, head, noun, train, name } = o;
  const command = o.record === undefined ? recordCommand() : o.record;
  if (!command || head === o.prior.at(-1).sha) return null;
  log(`== v${version}'s release commit ${at} is on ${branch}, no note was merged since, and the branch moved to ${head}: the product's record is made again`);
  const recorded = releaseRecord({ command, head, allowance: o.release.list, fragments: [FRAGMENTS, o.side.fragments], sh, log, dryRun, run: o.recordRun });
  if (dryRun) return kept;
  sh('git', ['add', '--', ...recorded]);
  sh('git', ['commit', '-m', `v${version} release: ${noun} #${train}, ${name}; the product's record of ${head.slice(0, 12)}\n\n${o.coAuthor}`]);
  sh('git', ['push', 'origin', `HEAD:${branch}`]);
  return { ...kept, url: releasePr(o, null, null, recorded) };
}

/**
 * #1422: a run after the branch's own release commit adds the notes merged since to that version's entries, in one commit: the
 * version kept, the open PR reused. @param {Record<string, any>} o
 */
function lateRelease(o) {
  const { sh, log, notes, version, branch, dryRun } = o;
  const at = o.prior[0].sha.slice(0, 8);
  const none = { version, kind: o.kind, files: o.files, whatsNew: null, branch, title: o.title, late: notes, url: /** @type {string | undefined} */ (undefined) };
  if (!notes.length) {
    const kept = { ...none, entry: null, baselines: null, system: null };
    const again = lateRecordOnly(o, at, kept);
    if (again) return again;
    log(`== v${version}'s release commit ${at} is on ${branch}, and no note was merged since: nothing to add`);
    return dryRun ? kept : { ...kept, url: releasePr(o, null, null) };
  }
  lateRefusal(o, at);
  if (o.oneSide) log(OWN_CONF);
  const e = lateEntries(o);
  const baselines = o.lowerImpl({ commit: o.head, write: false, copy: o.copy, sh, log, dryRun });
  for (const line of releaseLines(baselines)) log(line);
  const lowered = baselines.files.length ? `${baselines.files.length} baseline file(s) lowered` : 'no baseline to lower';
  log(`== v${version}: its release commit ${at} is on ${branch} already; this run adds the notes merged since, ${notes.map((f) => `#${carOf(f)} (${f})`).join(', ')}, to its entries, the version kept, the fragments then removed; ${lowered}`);
  const result = { ...none, entry: e.product?.entry ?? e.system?.entry ?? null, baselines, system: e.system };
  const recorded = releaseRecord({ command: o.record, head: o.head, allowance: releaseWrites({ ...o, system: e.system, baselines }), fragments: [FRAGMENTS, o.side.fragments], sh, log, dryRun, run: o.recordRun });
  return dryRun ? result : { ...result, url: lateCommit(o, e, baselines, recorded) };
}

/** The first release commit's texts. @param {Record<string, any>} o @returns {[string, string][]} */
function firstWrites({ oneSide, system, baselines, release, readFile, entry, shown, client, whatsNew, version, manifestText }) {
  if (oneSide) return [...system.writes, ...(baselines.writes ?? [])];
  return [
    [release.changelog, withChangelog(readFile(release.changelog), entry, shown, shown)],
    ...(client ? [[client, withWhatsNew(readFile(client), `## ${shown}\n\n${whatsNew}\n`, shown, shown)]] : []),
    [release.version, `${version}\n`],
    ...(manifestText != null ? [[/** @type {string} */ (release.manifest), manifestText]] : []),
    ...(system?.writes ?? []),
    ...(baselines.writes ?? []),
  ];
}

export function trainRelease({ train, phase = null, manual = false, dryRun = false, systemBump = 'patch', sh, host = portsOver(sh).codeHost, lowerImpl = releaseBaselines, readFile = (f) => fs.readFileSync(f, 'utf8'), writeFile = (f, t) => fs.writeFileSync(f, t), listDir = (d) => fs.readdirSync(d), readTrainImpl = (t) => readTrain(t), today = () => local(new Date().toISOString()).slice(0, 10), log = (l) => process.stdout.write(`${l}\n`), release = releaseFiles(), textCheck = DOCTRINE_TEXT_CHECK, prefix = RT, copy = isCopy(), heldBy = recordHere(), line = /** @type {import('./versions.mjs').Line | null} */ (null), ...recording }) {
  // At the root the system's notes, VERSION and CHANGELOG.md are the product's: one side, read and written once.
  const oneSide = prefix === '';
  const side = systemPaths(prefix);
  if (copy && systemBump !== 'patch') throw new Error(copyRefusal(`--system-bump ${systemBump}`, heldBy));
  if (sh('git', ['status', '--porcelain', '--untracked-files=all']).trim()) throw new Error('the worktree has uncommitted changes');
  const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  if (!/^train\//.test(branch)) throw new Error(`run this from the train branch's worktree, not ${branch}`);
  sh('git', ['fetch', 'origin', branch, 'main']);
  const head = sh('git', ['rev-parse', 'HEAD']).trim();
  if (head !== sh('git', ['rev-parse', `origin/${branch}`]).trim()) throw new Error(`HEAD is not origin/${branch}: pull the merged cars first`);

  if (!release.version) throw new Error(noVersionFile("a train's release"));
  const issue = readTrainImpl(train);
  const mainVersion = sh('git', ['show', `origin/main:${release.version}`]).trim();
  const { version, kind, note, bump } = { bump: systemBump, ...(oneSide ? rootPlan : releasePlan)({ train, body: issue.body, mainVersion, manual, phase, bump: systemBump, line }) };
  if (note) log(`!! ${note}`);
  const shown = oneSide ? version : display(version, line);
  const noun = nounOf(issue.body);
  const name = shortNameOf(issue);
  const title = `v${version} ${noun}: ${name} (#${train})`;
  const coAuthor = coAuthorOf(issue.body);
  // Before any refusal below, so a dry run early in a train shows its version.
  log(`== v${version}, the next ${KIND_WORDS[kind]} after main's ${mainVersion}: ${noun} #${train}, ${name}`);
  // Before anything is written, --dry-run included: a prefix alone let 0.5.17.2 be written on train/0.5.18.
  const wanted = releaseBranch(version, kind);
  if (branch !== wanted) throw new Error(`this is ${branch}, but v${version} is a ${KIND_WORDS[kind]}, released from ${wanted}: run this from that branch's worktree, or fix the train issue's Version line`);
  log(`== the branch ${branch} is v${version}'s, a ${KIND_WORDS[kind]}`);

  const plan = planOrder(issue.body);
  const files = oneSide ? [] : fragmentOrder(namesIn(listDir, FRAGMENTS), plan);
  const found = fragmentOrder(namesIn(listDir, side.fragments), plan);
  const systemFiles = copy ? [] : found;
  if (copy) log(copyLine(heldBy, side.fragments, found));
  const where = copy ? `${FRAGMENTS}/` : `${oneSide ? '' : `${FRAGMENTS}/ or `}${side.fragments}/`;
  const prior = priorReleases(sh, { version, train, side, copy });
  if (![...files, ...systemFiles, ...prior].length) throw new Error(`no fragments in ${where}: every car brings its note as ${FRAGMENTS}/<issue>.md${copy ? '' : `, a system car as ${side.fragments}/<issue>.md`}`);
  // Every car merged into the branch brought one; a missing one would leave it out of the entry.
  const merges = mergesOf(sh('git', ['log', '--merges', '--format=%H%x1f%s%x1f%b%x1e', `origin/main..HEAD`]));
  const merged = [...new Set(merges.map((m) => m.issue).filter(Boolean))];
  const gathered = new Set(prior.flatMap((p) => p.gathered.map((f) => path.basename(f))));
  const missing = merged.filter((n) => ![...files, ...systemFiles, ...gathered].includes(`${n}.md`));
  if (missing.length) throw new Error(`no fragment for ${missing.map((n) => `#${n}`).join(', ')}, merged into ${branch}: add ${missing.map((n) => `${FRAGMENTS}/${n}.md`).join(', ')} first${copy ? '' : ` (a system car's in ${side.fragments}/, with its kind)`}`);
  // A merge that names no car is said, never skipped in silence: its car's note may be missing.
  for (const m of merges.filter((x) => !x.issue)) {
    const brought = m.sha ? sh('git', ['diff', '--name-only', '--diff-filter=AMR', `${m.sha}^1`, m.sha, '--', `${FRAGMENTS}/`, `${side.fragments}/`]).split('\n').filter((f) => /\/\d+\.md$/.test(f)) : [];
    if (!brought.length) log(`!! PR #${m.pr} (from ${m.branch}) is merged into ${branch}, names no car (no issue in its branch, no "(#N)" ending its title) and brought no fragment: if it is a car's work, its note must be in ${FRAGMENTS}/ before the release`);
  }
  const notes = [...files.map((f) => `${FRAGMENTS}/${f}`), ...systemFiles.map((f) => `${side.fragments}/${f}`)];
  for (const u of unmergedPrs(Object.fromEntries(notes.map((f) => [f, readFile(f)])), mergesOf(sh('git', ['log', '--merges', '--format=%H%x1f%s%x1e', 'HEAD'])))) log(`!! ${u.file} names PR #${u.pr}, which is not merged into ${branch}: a number guessed before the PR existed? correct the fragment before the release`);
  const client = oneSide ? null : release.client;
  const whatsNew = client ? whatsNewOf(issue.body) : null;
  if (client && !whatsNew) throw new Error(`the train issue #${train} has no "## What's new" section yet: write it for the client first (${RT}instructions/release.md, Versioning and release notes)`);
  // Before anything is written, --dry-run included.
  const banned = whatsNew && textCheck.check ? textCheck.check(whatsNew) : [];
  if (banned.length) throw new Error(whatsNewRefusal(banned, { by: textCheck.by }));
  if (whatsNew && !textCheck.check) log(`== the What's new is not checked: ${TEXT_CHECK_KEY} is none, the product forbids no words in its release text`);

  // The baselines are lowered from the tree the queue's release run tests: an unmerged main would change the counts.
  try {
    sh('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD']);
  } catch {
    throw new Error(`origin/main is not merged into ${branch}: the release lowers the static baselines from the cloud run of this commit, and the queue tests it merged with main (#1381). Merge it first (git merge origin/main, push), run ${RT}ci/cloud-test.sh at the new head, then release`);
  }
  if (prior.length) {
    return lateRelease({ sh, host, log, readFile, writeFile, release, side, oneSide, copy, prefix, files, systemFiles, notes, prior, plan, issue, train, version, kind, branch, title, noun, name, coAuthor, shown, head, dryRun, lowerImpl, systemBump, hopNotes: recording.hopNotes, record: recording.record, recordRun: recording.recordRun, date: today() });
  }
  // Made and read back before anything is written: a manifest whose "version" cannot be set stops the release here.
  const manifestText = !dryRun && release.manifest && !oneSide ? withManifestVersion(readFile(release.manifest), manifest(version), release.manifest) : null;
  const date = today();
  const system = systemRelease({ files: systemFiles, date, readFile, bump, sys: side, hopNotes: recording.hopNotes });
  if (oneSide && system.version !== version) throw new Error(`${side.version} reads ${system.from} on ${branch} and ${mainVersion} on main: the one version is the next after main's, so put main's ${side.version} back on the branch first`);
  if (oneSide) log(OWN_CONF);
  // Never raised; throws when no run of this exact commit exists.
  const baselines = lowerImpl({ commit: head, write: false, copy, sh, log, dryRun });
  for (const line of releaseLines(baselines)) log(line);

  const entry = oneSide ? system.entry : changelogEntry(shown, date, files.length ? files.map((f) => readFile(`${FRAGMENTS}/${f}`)) : [systemOnlyNote(system?.version)]);
  const stamps = oneSide ? `${shortName(side.version)} and ${shortName(side.manifest)} ${version}, its entry in ${side.changelog}` : [`${shortName(release.version)} ${version}`, ...(release.manifest ? [`${shortName(release.manifest)} ${manifest(version)}`] : [])].join(', ');
  const sys = oneSide ? 'one side: the system is the repository' : system ? `Rational Trains ${system.from} -> ${system.version} from ${systemFiles.length} system fragment(s) (${systemFiles.join(', ')}), then removed` : 'no system fragment, Rational Trains stays as it is';
  const fragments = oneSide ? systemFiles : files;
  log(`== v${version}: ${fragments.length} fragment(s) (${fragments.join(', ')}), then removed; ${sys}; ${client ? `What's new from #${train}` : 'no client notes (RT_NOTES_CLIENT=none)'}; ${stamps}; ${baselines.files.length ? `${baselines.files.length} baseline file(s) lowered` : 'no baseline to lower'}; the PR "${title}" into main`);
  // Every text made before the record and the first write: a refusal leaves the tree clean for the next run.
  const writes = dryRun ? [] : firstWrites({ oneSide, system, baselines, release, readFile, entry, shown, client, whatsNew, version, manifestText });
  const recorded = releaseRecord({ command: recording.record, head, allowance: releaseWrites({ oneSide, release, system, baselines, notes }), fragments: [FRAGMENTS, side.fragments], sh, log, dryRun, run: recording.recordRun });
  if (dryRun) return { version, kind, files, entry, whatsNew, branch, title, baselines, system };

  for (const [file, text] of writes) writeFile(file, text);
  if (release.generate && !oneSide) sh(release.generate[0], release.generate.slice(1));
  sh('git', ['rm', '-q', ...notes]);
  sh('git', ['add', '--', ...(oneSide ? [] : release.list), ...baselines.files, ...(system ? system.writes.map(([file]) => file) : []), ...recorded]);
  sh('git', ['commit', '-m', `v${version} release: ${noun} #${train}, ${name}${system && !oneSide ? `; Rational Trains ${system.version}` : ''}\n\n${coAuthor}`]);
  sh('git', ['push', 'origin', `HEAD:${branch}`]);
  const body = releaseBody({ train, name, version, branch, cars: issue.cars, noun, kind, baselines, clientNotes: Boolean(client), system: oneSide ? null : system, tag: oneSide ? tagName(version, prefix) : null, record: { head, files: recorded } });
  const { url } = valueOf(host.openPr({ title, body, branch, base: 'main' }));
  return { version, kind, files, entry, whatsNew, branch, title, url, baselines, system };
}

/** For a hotfix outside a train: written into the tree, nothing committed. Null with no system fragment. @param {Record<string, any>} [o] @param {typeof HOP_NOTES} [hopNotes] */
export function writeSystemRelease({ dryRun = false, bump = 'patch', readFile = (f) => fs.readFileSync(f, 'utf8'), writeFile = (f, t) => fs.writeFileSync(f, t), listDir = (d) => fs.readdirSync(d), remove = (f) => fs.rmSync(f), today = () => local(new Date().toISOString()).slice(0, 10), log = (l) => process.stdout.write(`${l}\n`), copy = isCopy(), heldBy = recordHere() } = {}, hopNotes) {
  if (copy) throw new Error(copyRefusal('--system', heldBy));
  const system = systemRelease({ files: fragmentOrder(namesIn(listDir, SYSTEM.fragments), []), date: today(), readFile, bump, hopNotes });
  if (!system) {
    log(`== no fragment in ${SYSTEM.fragments}/: no system release, Rational Trains stays as it is`);
    return null;
  }
  log(`== Rational Trains ${system.from} -> ${system.version} from ${system.paths.join(', ')}: ${system.writes.map(([f]) => f).join(', ')}${dryRun ? ' (dry run: nothing written)' : ' written, the fragments removed'}`);
  if (dryRun) log(system.entry);
  else {
    for (const [file, text] of system.writes) writeFile(file, text);
    for (const p of system.paths) remove(p);
  }
  return system;
}

/** Codex reads the release PR before the queue takes it (#2117). @param {number} pr @param {number} train */
export const nextLines = (pr, train) => [`== next, from this worktree: ${releaseReviewCommand(pr, train)}`, `== then, from this worktree: node ${RT}train/release-queue.mjs --pr ${pr} --train ${train}`];

const realSh = (cmd, args, opts) => queueExec(execFileSync, sleepSync)(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...opts });

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, phase: { type: 'string' }, manual: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false }, system: { type: 'boolean', default: false }, 'system-bump': { type: 'string', default: 'patch' } } });
  if (!Number(a.train) === !a.system || !SYSTEM_BUMPS.includes(a['system-bump'])) {
    process.stderr.write(`usage: train-release.mjs --train N [--phase 5 | --manual] [--dry-run]  |  --system [--dry-run]; either with [--system-bump ${SYSTEM_BUMPS.join('|')}] (patch unless the owner asks)\n`);
    process.exit(2);
  }
  try {
    if (a.system) {
      writeSystemRelease({ dryRun: a['dry-run'], bump: a['system-bump'] });
      process.exit(0);
    }
    takeOwnGit();
    const textCheck = await loadReleaseTextCheck();
    const r = trainRelease({ train: Number(a.train), phase: a.phase ?? null, manual: a.manual, dryRun: a['dry-run'], systemBump: a['system-bump'], sh: realSh, textCheck });
    if (a['dry-run']) {
      if (r.entry) console.log(r.entry);
      if (r.system && r.system.entry !== r.entry) console.log(r.system.entry);
      if (r.whatsNew) console.log(`## ${display(r.version)}\n\n${r.whatsNew}`);
    } else if (r.url) {
      await moveStatus(Number(a.train), 'Ready for Deployment', { source: 'train-release' });
      console.log(`== ${r.url}`);
      for (const line of nextLines(Number(r.url.split('/').pop()), Number(a.train))) console.log(line);
    }
  } catch (error) {
    process.stderr.write(`train-release: ${String(error?.message ?? error).split('\n')[0]}\n`);
    process.exit(1);
  }
}
