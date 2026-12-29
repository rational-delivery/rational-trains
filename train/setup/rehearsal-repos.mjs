// @ts-check
// #957: the rehearsal's repositories on GitHub, each made or deleted behind one guard, and the system's N and N+1.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { compareVersions, TAG, versionAt } from '../../ci/copy-refresh.mjs';
import { releaseRepo } from '../../lib/release-names.mjs';
import { readJson } from '../../lib/files.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { REHEARSAL } from '../../lib/plugin-refresh.mjs';
import { MANIFEST } from '../../lib/plugin-version.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { readsThreeParts } from '../../lib/update-migrations.mjs';
import { supportedRange } from '../../lib/version.mjs';
import { AUTOPILOT } from '../autopilot.mjs';
import { LOCKED_ARM } from '../one-test-run.mjs';
import { MARK } from '../deployment.mjs';
import { assetNames, MANIFEST as ARTIFACT, SUMS, sumsOf } from '../release-artifact.mjs';

export const PREFIX = 'rt-rehearsal-';
export const NAME = REHEARSAL;
export const FIXTURE = path.join(systemRoot(), 'train', 'setup', 'rehearsal-product.json');

/**
 * @typedef {import('./rehearsal.mjs').Ctx} Ctx
 * @typedef {import('./rehearsal.mjs').Ran} Ran
 * @typedef {import('./rehearsal.mjs').Repo} Repo
 * @typedef {import('./rehearsal.mjs').Said} Said
 * @typedef {import('./rehearsal.mjs').Owed} Owed
 * @typedef {import('./rehearsal.mjs').Step} Step
 * @typedef {{ initial: string | null, target: string | null, candidate: string, source: string, walk?: string[], line?: boolean }} Versions walk: the bridge walk's releases (#958); line: the previous line's last read (#1983)
 */

export const WAIT = '⏳';
/** #1095: a repository the check could not delete, every functional and removal rung ✅: the owner's step, never a ❌. */
export const OWED = MARK.notMine;
const SCOPE = 'delete_repo';
const STEP = `Delete the release check's repositories (access: ${SCOPE}): `;
/** What the journal keeps of a manual step's title (quality/journal.mjs). */
const TITLE_MAX = 200;
/** A merge on GitHub stood in for, past the push guard the wizard installs in the clone: #1870 */
export const TO_MAIN = ['push', '-q', '--no-verify', 'origin', 'main'];

export const ok = (/** @type {string} */ text) => ({ mark: MARK.ok, text });
export const bad = (/** @type {string} */ text) => ({ mark: MARK.bad, text });
export const waiting = (/** @type {string} */ text, /** @type {string[]} */ lines = []) => ({ mark: WAIT, text, lines });
/** @param {Ran} r */
export const lastLine = (r) => `${r.stdout}\n${r.stderr}`.trim().split('\n').filter((l) => l.trim()).at(-1)?.trim() ?? `exit ${r.status}`;

/** `files` added, committed alone where they changed, and main pushed. @param {(args: string[]) => Ran} git @param {string[]} files @param {string} message @returns {{ fresh: boolean } | Said} */
export function carried(git, files, message) {
  const added = git(['add', '--', ...files]);
  if (added.status !== 0) return bad(`git add ${files.join(' ')}: ${lastLine(added)}`);
  const fresh = git(['diff', '--cached', '--quiet', '--', ...files]).status !== 0;
  for (const args of [...(fresh ? [['commit', '-q', '-m', message, '--', ...files]] : []), TO_MAIN]) {
    const r = git(args);
    if (r.status !== 0) return bad(`git ${args[0]} ${files.join(' ')}: ${lastLine(r)}`);
  }
  return { fresh };
}

/** An install branch pushed and merged into main, as its pull request's merge does. @param {(args: string[]) => Ran} git @param {string} branch @returns {string | null} why not */
export function toMain(git, branch) {
  for (const args of [['push', '-q', '-u', 'origin', branch], ['switch', '-q', 'main'], ['merge', '-q', '--ff-only', branch], TO_MAIN]) {
    const r = git(args);
    if (r.status !== 0) return `git ${args.slice(0, 2).join(' ')}: ${lastLine(r)}`;
  }
  return null;
}

/** Each stage once, kept in the state as it is done, so a resume goes on from the one that failed. @param {Ctx} c @param {{ done: string[] }} kept @param {[string, () => string | null][]} stages @returns {string | null} why it stopped */
export function staged(c, kept, stages) {
  for (const [id, act] of stages.filter(([id]) => !kept.done.includes(id))) {
    const why = act();
    if (why) return `${id}: ${why}`;
    kept.done.push(id);
    c.save();
  }
  return null;
}

/** The files the clone's own machine step offers to commit as the wizard's, which must reach origin/main before it offers the dispatcher. @param {any} report @returns {string[]} */
export function wizardCommits(report) {
  const steps = Array.isArray(report?.steps) ? report.steps : [];
  const argv = steps.find((/** @type {any} */ s) => s?.id === 'machine-install')?.commands?.find((/** @type {any} */ x) => String(x?.name ?? x?.id).endsWith('product-commit'))?.argv;
  const at = Array.isArray(argv) ? argv.indexOf('--') : -1;
  return at < 0 ? [] : argv.slice(at + 1).map(String);
}

/** #1813: a failed run's every line, said under its ❌ and kept in the report past a later run that passes. @param {Ctx} c @param {Repo} repo @param {Ran} r @param {string} what @returns {Said} */
export function failedWhole(c, repo, r, what) {
  const output = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => l.trim()).map((l) => l.trimEnd());
  (repo.lines ??= {})[`${what} exit ${r.status} at ${c.io.now().toISOString().slice(11, 16)}, its whole output`] = output;
  return { ...bad(`${what} exit ${r.status}: ${lastLine(r)}; its whole output below`), lines: output };
}

/** #2073: update.mjs's teammates' steps, apart from this machine's. */
export const TEAMMATES = 'What your teammates do:';

/** update.mjs's "What is left for you" lines, or `head`'s, its last summary's; never the owner's choices, which no rehearsal makes (#2599, #2598). @param {string} text @returns {string[]} */
export function leftIn(text, head = 'What is left for you:') {
  const lines = text.split('\n');
  const after = lines.slice(lines.lastIndexOf(head) + 1 || lines.length);
  const end = after.findIndex((l) => !l.startsWith('  '));
  return after.slice(0, end < 0 ? after.length : end).map((l) => l.trim()).filter((l) => l !== 'nothing' && ![AUTOPILOT, LOCKED_ARM].some((own) => l.startsWith(own)));
}

/** The deployment check's ❌ lines; null once it reads green. @param {Ran} r @returns {string | null} */
export function redOf(r) {
  const red = r.stdout.split('\n').filter((l) => l.startsWith(`  ${MARK.bad}`)).map((l) => l.trim().slice(2));
  return red.length ? `${red.length} ❌: ${red.join('; ')}` : /^\d+ ✅/m.test(r.stdout) ? null : 'no verdict';
}

/**
 * #1032: the checkout on origin/main, as a session start's hook moves it there (RT_PRIMARY_FOLLOWS_MAIN=yes), which is why
 * update.mjs leaves no pull line. @param {Ctx} c @param {string} dir @param {NodeJS.ProcessEnv} [env] @returns {string | null} why not
 */
export function pulled(c, dir, env) {
  const r = c.io.run('git', ['-C', dir, 'pull', '-q', '--ff-only', 'origin', 'main'], { env });
  return r.status === 0 ? null : `the checkout did not follow origin/main, as a session start moves it: git pull: ${lastLine(r)}`;
}

/** @param {NodeJS.ProcessEnv} env */
export const launcherIn = (env) => path.join(String(env.HOME), '.local', 'bin', 'rt');

/** The release a checkout's pin names, laid there from the machine's own releases (#2832). @param {Ctx} c @param {string} dir @param {NodeJS.ProcessEnv} [env] @returns {string | null} why not, in the lay's words */
export function laid(c, dir, env = c.io.env) {
  if (!fs.existsSync(path.join(dir, PIN_FILE))) return null;
  const r = c.io.run(launcherIn(env), ['lay', '--no-fetch'], { cwd: dir, env: { ...env, RT_VERSION: undefined } });
  return r.status === 0 ? null : `rt lay --no-fetch: ${lastLine(r)}`;
}

/** The pull, then the lay where the clone holds a pin. @param {Ctx} c @param {string} dir @param {NodeJS.ProcessEnv} [env] @returns {string | null} why not */
export const follow = (c, dir, env) => pulled(c, dir, env) ?? laid(c, dir, env);

/** @template T @param {() => T} read @returns {T | null} null: it threw */
export const tried = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};
/** @param {import('./rehearsal.mjs').State} state @param {Repo} repo */
export const urlOf = (state, repo) => `https://github.com/${state.owner}/${repo.name}.git`;
/** #1247: the candidate's head commit, which a release check records and a resume must match. @param {Ctx['io']} io @param {string} candidate */
const headOf = (io, candidate) => io.run('git', ['-C', candidate, 'rev-parse', 'HEAD']).stdout.trim();

/** @param {Ctx} c @param {string[]} args @param {string} [input] @returns {{ ok: boolean, out: string }} */
export const gh = (c, args, input) => {
  try {
    return { ok: true, out: c.io.gh(args, input) };
  } catch (error) {
    // #1095: gh's own words are on its stderr; the message's first line is only "Command failed: gh …".
    const said = String(/** @type {any} */ (error)?.stderr ?? '').trim().split('\n').map((l) => l.trim()).filter(Boolean);
    return { ok: false, out: said.length ? said.join(' ') : String(/** @type {Error} */ (error)?.message ?? error).trim().split('\n')[0] };
  }
};

/** @param {Ctx} c @param {string} system @param {string} rel @param {string[]} args @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }} o */
export const runTool = (c, system, rel, args, o) => {
  const [file, ...rest] = c.io.tool(system, rel);
  return c.io.run(file, [...rest, ...args], o);
};

/** D5: a name outside the rehearsal's own is refused before gh runs. @param {Ctx} c @param {'create' | 'delete'} act @param {string} name @param {string} [about] @returns {string | null} why not */
export function repoAct(c, act, name, about = '') {
  const full = `${c.state.owner}/${name}`;
  if (!NAME.test(name)) return `gh repo ${act} ${full}: refused, the rehearsal ${act}s only its own names, ${PREFIX}<date>-<n>`;
  const r = gh(c, ['repo', act, full, ...(act === 'create' ? ['--private', '--description', about] : ['--yes'])]);
  return r.ok ? null : `gh repo ${act} ${full}: ${r.out}`;
}

/** Over GraphQL, then over REST (#2289). */
const NOT_FOUND = /Could not resolve to a Repository|Not Found \(HTTP 404\)/;

/**
 * #1095: deleted, or already gone, as the owner deletes what was left to them; else why not, in gh's words and the scope deleting
 * takes. @param {Ctx} c @param {string} name @returns {{ why: string, text?: undefined } | { why: null, text: string }}
 */
export function deleteOf(c, name) {
  const full = `${c.state.owner}/${name}`;
  const why = repoAct(c, 'delete', name);
  if (!why) return { why: null, text: `${full} deleted from GitHub` };
  // #1247 C1: a listing misses what a token cannot see or past its limit; only GitHub's "not found" by name reads it gone.
  const seen = gh(c, ['repo', 'view', full, '--json', 'name']);
  if (!seen.ok && NOT_FOUND.test(seen.out)) return { why: null, text: `${full} is gone from GitHub, deleted by its owner` };
  return { why: why.includes(SCOPE) ? why : `${why} (deleting takes a token with the ${SCOPE} scope)` };
}

/** @param {Owed} o */
const fullOf = ({ owner, name }) => `${owner}/${name}`;

/** The repositories left for the owner to delete, the releases' after them, then what earlier checks left (#2334). @param {import('./rehearsal.mjs').State} state @returns {Owed[]} */
export const owedOf = (state) => [
  ...[...state.repos.filter((r) => r.rungs.delete?.mark === OWED), ...(state.system?.owed && !state.system.deleted ? [state.system] : [])].map(({ name }) => ({ owner: state.owner, name })),
  ...(state.left ?? []),
];

/** The owner's step for what the check could not delete. @param {Ctx} c @param {Owed[]} [owed] */
export const ownerStep = (c, owed = owedOf(c.state)) => [`gh auth refresh -s ${SCOPE}`, ...owed.map((o) => `gh repo delete ${fullOf(o)} --yes`)];

/** @param {Ctx} c @param {import('./rehearsal.mjs').System} sys @returns {number} */
export function deleteReleases(c, sys) {
  const got = deleteOf(c, sys.name);
  c.io.say(got.why ? `${OWED} ${sys.repo}, the rehearsal's releases, left for the owner to delete: ${got.why}` : `${MARK.ok} ${got.text}, the rehearsal's releases with it`);
  if (got.why) {
    sys.owed = got.why;
    return 4;
  }
  delete sys.owed;
  sys.deleted = c.io.now().toISOString();
  return 0;
}

/** #2561: the candidate's version a check was made for, and the number it was rehearsed under where that is another. @param {import('./rehearsal.mjs').System} sys */
const madeFor = (sys) => (sys.real ? `v${sys.real} as v${sys.target}` : `v${sys.target}`);
/** #2561: a given --target is matched to the number rehearsed, else the candidate's VERSION to the version it was made for. @param {import('./rehearsal.mjs').System} sys @param {string | null} target @param {string | null} version */
const sameVersion = (sys, target, version) => (target ? sys.target === target : (sys.real ?? sys.target) === version);

/**
 * #1247: a kept check resumes only for the candidate it was made for; one with no releases recorded for none.
 * @param {Ctx['io']} io @param {import('./rehearsal.mjs').State | null} kept @param {string} candidate @param {string | null} target
 */
export const rehearses = (io, kept, candidate, target) => {
  const sys = kept?.system;
  return Boolean(sys?.commit && sameVersion(sys, target, versionAt(path.join(candidate, 'VERSION'))) && sys.commit === headOf(io, candidate));
};

const NOTES = /^(?:CHANGELOG\.md|changelog\.d\/[^/]+\.md)$/;

/**
 * #1422: a kept check whose candidate moved in its notes alone since goes on; else why it cannot.
 * @param {Ctx['io']} io @param {import('./rehearsal.mjs').State} kept @param {string} candidate @param {string | null} target @returns {import('./rehearsal.mjs').Moved}
 */
export function notesMoved(io, kept, candidate, target) {
  const sys = kept.system;
  if (!sys?.commit) return { why: 'its releases are no longer recorded' };
  const version = versionAt(path.join(candidate, 'VERSION'));
  if (!sameVersion(sys, target, version)) return { why: `it rehearses ${madeFor(sys)}, and the candidate is v${target ?? version}` };
  const to = headOf(io, candidate);
  const diff = io.run('git', ['-C', candidate, 'diff', '--name-only', sys.commit, to]);
  if (diff.status !== 0) return { why: `its commit ${sys.commit.slice(0, 12)} is not read in the candidate (${lastLine(diff)})` };
  const files = diff.stdout.split('\n').filter(Boolean);
  const other = files.filter((f) => !NOTES.test(f));
  if (other.length) return { why: `the candidate changed more than its notes since ${sys.commit.slice(0, 12)}: ${other.slice(0, 5).join(', ')}${other.length > 5 ? ` and ${other.length - 5} more` : ''}` };
  if (!files.length) return { why: `the candidate is another commit, ${to.slice(0, 12)}, and its notes did not move since ${sys.commit.slice(0, 12)}` };
  return { from: sys.commit, to, files };
}

/**
 * A check that goes on records the candidate's new head; one that cannot says why, before it is settled.
 * @param {Ctx['io']} io @param {import('./rehearsal.mjs').Moved | null} moved @param {import('./rehearsal.mjs').State | null} kept @param {string} scratch
 */
export function carryOn(io, moved, kept, scratch) {
  const sys = kept?.system;
  if (!moved || !sys) return;
  if ('why' in moved) return io.say(`rehearsal: the release check in ${scratch} cannot go on for this candidate: ${moved.why}`);
  io.say(`== the candidate moved from ${moved.from.slice(0, 12)} to ${moved.to.slice(0, 12)} in its notes alone (${moved.files.join(', ')}): the check goes on, its releases built at ${(sys.built ?? moved.from).slice(0, 12)}`);
  sys.built ??= moved.from;
  sys.commit = moved.to;
}

/** #2334: a check goes on under its own owner alone, else its deletions reach another's repositories of the same names. @param {string | undefined} owner @param {import('./rehearsal.mjs').State | null} kept @returns {{ why: string } | null} */
export const otherOwner = (owner, kept) => (owner && kept?.owner && owner.toLowerCase() !== kept.owner.toLowerCase() ? { why: `its repositories are ${kept.owner}'s, and --owner is ${owner}` } : null);

/** Each deleted, or read gone, under its own owner; what still stands is said. @param {Ctx['io']} io @param {Owed[]} owed @returns {Owed[]} */
function stillOwed(io, owed) {
  const left = owed.filter(({ owner, name }) => {
    const got = deleteOf(/** @type {Ctx} */ (/** @type {unknown} */ ({ io, state: { owner } })), name);
    if (!got.why) io.say(`${MARK.ok} ${got.text}`);
    return got.why;
  });
  if (left.length) io.say(`${WAIT} left from the earlier check, still for the owner to delete: ${left.map(fullOf).join(', ')}`);
  return left;
}

/**
 * #1247: a check made for another candidate, settled before a fresh one: what it owes deleted or read gone, else handed on (#2334);
 * one still under way is refused. @param {Ctx['io']} io @param {import('./rehearsal.mjs').State} kept @param {string} scratch
 * @returns {true | Owed[]} true: refused, its line said; exit 2
 */
export function settle(io, kept, scratch) {
  const sys = kept.system;
  const was = `the release check in ${scratch} was made for another candidate (${sys ? `${madeFor(sys)} at ${sys.commit?.slice(0, 12) ?? 'an unrecorded commit'}` : 'its releases no longer recorded'})`;
  const over = kept.repos.every((r) => r.rungs.delete?.mark === MARK.ok || r.rungs.delete?.mark === OWED) && !(sys && !sys.deleted && !sys.owed);
  if (!over) return (io.say(`rehearsal: refused, nothing done: ${was} and is under way: --delete it first, or give another --scratch; then --release-check again`), true);
  return stillOwed(io, owedOf(kept));
}

/** #2334: what earlier checks left, tried once more: a fresh check takes it over, a resumed one keeps it. @param {Ctx['io']} io @param {import('./rehearsal.mjs').State | null} kept @param {string} scratch @param {boolean} anew @returns {true | Owed[]} as settle's */
export function leftBefore(io, kept, scratch, anew) {
  if (!kept) return [];
  return anew ? settle(io, kept, scratch) : stillOwed(io, kept.left ?? []);
}

/** @type {Record<number, string>} */
const OWED_AT = { 1: 'the ❌ above still stands', 4: 'every other rung is ✅' };

/** The owner's step, said at the end of a run that leaves any. @param {Ctx} c @param {number} code */
export function sayOwed(c, code) {
  const owed = owedOf(c.state);
  if (!owed.length) return;
  c.io.say(`Left for the owner to delete, from a terminal of yours (nothing of them runs on this machine; ${OWED_AT[code] ?? 'the check is not over'}), then --release-check again, which reads them gone:`);
  for (const line of ownerStep(c, owed)) c.io.say(`  ${line}`);
}

/** Each repository whole; a name with no owner is the one before its. @param {Owed[]} owed */
function stepsOf(owed) {
  /** @type {Step[]} */
  const steps = [];
  let owner = '';
  for (const o of owed) {
    const last = steps.at(-1);
    const title = `${last?.title}, ${o.owner === owner ? o.name : fullOf(o)}`;
    if (last && title.length <= TITLE_MAX) Object.assign(last, { title, names: [...last.names, fullOf(o)] });
    else steps.push({ title: `${STEP}${fullOf(o)}`, names: [fullOf(o)] });
    owner = o.owner;
  }
  return steps;
}

/** `step` in the journal, once: its train and id, where its row is there. @param {Ctx} c @param {number} train @param {Step} step */
async function written(c, train, step) {
  const known = (c.state.steps ?? []).flatMap((s) => (s.id && s.train === train ? [{ id: s.id, title: s.title }] : []));
  const r = await c.io.manualStep({ train, action: 'add', title: step.title, once: true, known });
  for (const line of r.lines) c.io.say(line);
  const id = r.wrote && /^== (\S+) added/m.exec(r.lines.join('\n'))?.[1];
  if (id) Object.assign(step, { train, id });
  c.save();
}

/**
 * #2334: what a run that is over still owes, as its train's manual steps, no repository in two of one train. A step not written is
 * said as the command that adds it, and kept: the next run asks for the same title, so a step added by that command is found.
 * @param {Ctx} c @param {string | undefined} train @param {number} code
 */
export async function recordOwed(c, train, code) {
  if (!OWED_AT[code]) return;
  const owed = owedOf(c.state);
  const kept = (c.state.steps ?? []).filter((s) => s.id || owed.some((o) => s.names.includes(fullOf(o))));
  const named = new Set(kept.filter((s) => !s.id || !train || s.train === Number(train)).flatMap((s) => s.names));
  c.state.steps = [...kept, ...stepsOf(owed.filter((o) => !named.has(fullOf(o))))];
  c.save();
  for (const step of c.state.steps.filter((s) => !s.id)) {
    if (train) await written(c, Number(train), step);
    if (step.id) continue;
    c.io.say(`The train's manual step for them is not written${train ? '' : ' without --train'}. From the system's root:`);
    c.io.say(`  node train/manual-step.mjs --train ${train ?? '<N>'} --add "${step.title}"`);
  }
}

/** @param {Ctx} c @param {number} count @param {Versions | null} versions @returns {Said} */
export function create(c, count, versions) {
  const { files, tasks } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const listed = gh(c, ['repo', 'list', c.state.owner, '--json', 'name', '--limit', '1000']);
  if (!listed.ok) return bad(`gh repo list: ${listed.out}`);
  // #672: a name is free on GitHub and in this scratch folder and the default one.
  const taken = new Set([...JSON.parse(listed.out).map((/** @type {any} */ r) => String(r.name)), ...[c.scratch, path.join(c.io.home, 'rt-rehearsal')].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d) : []))]);
  let n = 0;
  const freeName = () => {
    while (taken.has(`${PREFIX}${c.state.date}-${++n}`));
    return `${PREFIX}${c.state.date}-${n}`;
  };
  const free = Array.from({ length: count + (versions ? 1 : 0) }, freeName);
  if (versions) {
    const made = systemOf(c, /** @type {string} */ (free.pop()), versions);
    c.io.say(`${made.mark} ${made.text}`);
    if (made.mark !== MARK.ok) return made;
    if (c.state.system?.line?.from) free.push(freeName());
  }
  for (const name of free) {
    const repo = /** @type {Repo} */ ({ name, tasks: [], rungs: {} });
    const why = repoAct(c, 'create', name, 'A Rational Trains rehearsal: rehearsal.mjs --delete removes it');
    if (why) return bad(why);
    c.state.repos.push(repo);
    const dir = path.join(c.scratch, `.fixture-${repo.name}`);
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), String(text));
    }
    for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'rehearsal-product'], ['remote', 'add', 'origin', urlOf(c.state, repo)], ['push', '-q', '-u', 'origin', 'main']]) {
      const r = c.io.run('git', ['-C', dir, ...args]);
      if (r.status !== 0) return bad(`git ${args[0]} in the fixture of ${repo.name}: ${lastLine(r)}`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    for (const t of tasks) {
      const url = gh(c, ['issue', 'create', '--repo', `${c.state.owner}/${name}`, '--title', t.title, '--body-file', '-'], t.body);
      const number = Number(/\/issues\/(\d+)\s*$/.exec(url.out.trim())?.[1]);
      if (!number) return bad(`gh issue create in ${c.state.owner}/${name}: ${url.out}`);
      repo.tasks.push({ number, touches: t.touches });
    }
    repo.rungs.create = { mark: MARK.ok, at: c.io.now().toISOString(), text: `made private, the fixture pushed, ${tasks.length} tasks filed` };
    c.io.say(`${MARK.ok} ${c.state.owner}/${name}: ${repo.rungs.create.text}`);
  }
  return ok(`${free.length} repositories`);
}

/** The artifact's files in `dir`: the ones every release has, and what its own SHA256SUMS names beside them. @param {string} dir @param {string} version */
export const filesOf = (dir, version) => [...new Set([...assetNames(version), ARTIFACT, ...sumsIn(dir).keys(), SUMS])];

/** @param {string} dir */
const sumsIn = (dir) => sumsOf(tried(() => fs.readFileSync(path.join(dir, SUMS), 'utf8')) ?? '');

/** @param {string} file */
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** #1813: N+1 is the candidate's commit; its checkout's uncommitted work is said, never taken in. @param {Ctx} c @param {string} candidate @param {string} head @returns {string | undefined} */
function leftOut(c, candidate, head) {
  const changes = c.io.run('git', ['-C', candidate, 'status', '--porcelain']).stdout.split('\n').filter(Boolean).length;
  if (!changes) return undefined;
  const said = `N+1 leaves out the ${changes} uncommitted change(s) in the candidate's checkout: it is built from its commit ${head} alone`;
  c.io.say(`${MARK.warn} ${said}`);
  return said;
}

/**
 * #2561: the number N+1 is built under: a four-part version's next three-part release, where a release the check updates from
 * reads three parts and gets this code only there. @param {Ctx} c @param {string} source @param {string} version @param {string[]} starts N and the walk's
 */
export function numberFor(c, source, version, starts) {
  const [major, minor, patch, hotfix] = version.split('.');
  if (hotfix === undefined) return version;
  const last = supportedRange(version, releasedIn(c, source).versions ?? [])?.last;
  return [...starts, ...(last ? [last] : [])].some(readsThreeParts) ? `${major}.${minor}.${Number(patch) + 1}` : version;
}

/** Both released with their artifacts, which the updater, bootstrap and the marketplace read as the system's own. @param {Ctx} c @param {string} name @param {Versions} v @returns {Said} */
function releases(c, name, { initial, target, candidate, source, walk = [] }) {
  const dir = path.join(c.scratch, name);
  const out = (/** @type {string} */ version) => path.join(c.scratch, `${name}.artifacts`, `v${version}`);
  const cloned = c.io.run('git', ['clone', '-q', candidate, dir]);
  if (cloned.status !== 0) return bad(`git clone of the candidate: ${lastLine(cloned)}`);
  const head = c.io.run('git', ['-C', dir, 'rev-parse', '--short', 'HEAD']).stdout.trim();
  const uncommitted = leftOut(c, candidate, head);
  const version = target ?? versionAt(path.join(dir, 'VERSION'));
  const from = initial ?? (version && newestBefore(c, source, version));
  if (!version || !from || compareVersions(from, version) >= 0) return bad(`N and N+1 not read: N ${from ? `v${from}` : `no release of ${source} before the candidate`}, N+1 ${version ? `v${version}` : 'the candidate reads no VERSION'}; give --initial and --target, the target the later`);
  if (walk.some((v) => compareVersions(v, version) >= 0)) return bad(`the bridge walk's v${walk.join(' and v')} is not below N+1, v${version}: give --walk below it`);
  const olds = [...new Set([from, ...walk])];
  const to = target ?? numberFor(c, source, version, olds);
  const why = olds.reduce((/** @type {string | null} */ w, v) => w ?? previous(c, { version: v, source, dir, out: out(v) }), null) ?? candidateAt(c, { version: to, dir, out: out(to), head });
  if (why) return bad(why);
  const made = repoAct(c, 'create', name, "A Rational Trains rehearsal's own system releases: rehearsal.mjs --delete removes it");
  if (made) return bad(made);
  const full = `${c.state.owner}/${name}`;
  c.state.system = { name, repo: full, dir, initial: from, target: to, ...(to === version ? {} : { real: version }), commit: headOf(c.io, candidate), ...(walk.length ? { walk } : {}), uncommitted };
  const notes = [...olds.map((v) => [v, v === from ? `N, ${source}'s own release` : `bridge walk's ${source} release`]), [to, `N+1, the candidate's ${head}`]];
  const unpublished = publish(c, full, dir, notes, out);
  if (unpublished) return bad(unpublished);
  return ok(`${full}: v${from}, ${source}'s own release, its artifact verified, and v${to}, the candidate's ${head} built into one, both released with their artifacts${walk.length ? `, and the bridge walk's v${walk.join(' and v')}, each verified and released as N is` : ''}`);
}

/**
 * Each tag pushed and released with its artifact's files. @param {Ctx} c @param {string} full @param {string} dir @param {string[][]} notes each `[version, what]`
 * @param {(version: string) => string} out @returns {string | null} why not
 */
function publish(c, full, dir, notes, out) {
  for (const args of [['remote', 'set-url', 'origin', `https://github.com/${full}.git`], ['push', '-q', 'origin', 'HEAD:refs/heads/main', ...notes.map(([v]) => `refs/tags/v${v}`)]]) {
    const r = c.io.run('git', ['-C', dir, ...args]);
    if (r.status !== 0) return `git ${args[0]} of the rehearsal's releases: ${lastLine(r)}`;
  }
  for (const [version, what] of notes) {
    const r = gh(c, ['release', 'create', `v${version}`, '--repo', full, '--verify-tag', '--title', `Rational Trains ${version}`, '--notes', `The rehearsal's ${what}.`, ...filesOf(out(version), version).map((f) => path.join(out(version), f))]);
    if (!r.ok) return `gh release create v${version} in ${full}: ${r.out}`;
  }
  return null;
}

/** #1983: past it a listing may leave out the line before, so it is refused. */
export const LISTED = 1000;

/**
 * The source's published versions, or why its listing is not read whole. @param {Ctx} c @param {string} source
 * @returns {{ versions: string[], why?: undefined } | { versions?: undefined, why: string }}
 */
export function releasedIn(c, source) {
  const listed = gh(c, ['release', 'list', '--repo', source, '--exclude-drafts', '--json', 'tagName', '--limit', String(LISTED)]);
  const tags = listed.ok ? tried(() => JSON.parse(listed.out)) : null;
  if (!Array.isArray(tags)) return { why: `gh release list --repo ${source}: ${listed.ok ? 'no list read' : listed.out}` };
  if (tags.length >= LISTED) return { why: `gh release list --repo ${source} listed ${LISTED} releases, its limit: older ones are not read` };
  return { versions: tags.map((/** @type {any} */ r) => TAG.exec(String(r?.tagName))?.[1]).filter((v) => v !== undefined) };
}

/** @param {Ctx} c @param {string} source @param {string} to @returns {string | null} */
function newestBefore(c, source, to) {
  return releasedIn(c, source).versions?.filter((v) => compareVersions(v, to) < 0).sort(compareVersions).at(-1) ?? null;
}

/**
 * #1983: a release check's second path, the last release of the line before, verified and released beside N as N is; where it
 * is N, or the target declares no range, only why no repository walks it is kept. @param {Ctx} c @param {string} source @param {Said} made
 */
function lineRelease(c, source, made) {
  const sys = /** @type {import('./rehearsal.mjs').System} */ (c.state.system);
  const listed = releasedIn(c, source);
  if (listed.why) return bad(`the last of the line before is not read: ${listed.why}`);
  const line = (sys.line = lineOf(listed.versions, sys.initial, sys.target));
  if (!line.from) return made;
  const out = path.join(c.scratch, `${sys.name}.artifacts`, `v${line.from}`);
  const why = sys.walk?.includes(line.from) ? null : (previous(c, { version: line.from, source, dir: sys.dir, out }) ?? publish(c, sys.repo, sys.dir, [[line.from, `previous line's last, ${source}'s own release`]], () => out));
  return why ? bad(why) : ok(`${made.text}, and v${line.from}, the last of the line before, verified and released as N is (#1983)`);
}

/** N and N+1, and in a release check the line's last beside them. @param {Ctx} c @param {string} name @param {Versions} v */
function systemOf(c, name, v) {
  const made = releases(c, name, v);
  return made.mark === MARK.ok && v.line ? lineRelease(c, v.source, made) : made;
}

/**
 * #1983: the second path #1982's range promises into `to`, from the last release of the line before, or why no repository
 * walks it. @param {string[]} listed @param {string} from N @param {string} to @returns {import('./rehearsal.mjs').Line}
 */
export function lineOf(listed, from, to) {
  const range = supportedRange(to, listed);
  if (!range) return { why: `v${to} declares no supported range (#1982)` };
  if (!range.last) return { why: `no release of ${range.prior ?? 'the line before'} is known` };
  return range.last === from ? { same: true, why: `the release before is the last of ${range.prior}: its update is this path too` } : { from: range.last };
}

/** N: verified, downloaded as verified, its commit in the candidate's history. @param {Ctx} c @param {{ version: string, source: string, dir: string, out: string }} o @returns {string | null} why not */
function previous(c, { version, source, dir, out }) {
  const tag = `v${version}`;
  const verified = runTool(c, systemRoot(), 'train/release-artifact.mjs', ['--verify', '--tag', tag, '--repo', source], {});
  const digest = /digest sha256:([0-9a-f]{64})/.exec(verified.stdout)?.[1];
  if (verified.status !== 0 || !digest) return `${tag} of ${source}: its published artifact does not verify (${lastLine(verified)}); N is the system's own release, never a relabelled candidate`;
  fs.mkdirSync(out, { recursive: true });
  const got = gh(c, ['release', 'download', tag, '--repo', source, '--dir', out]);
  if (!got.ok) return `gh release download ${tag} of ${source}: ${got.out}`;
  const sums = sumsIn(out);
  const off = filesOf(out, version).filter((f) => f !== SUMS && (tried(() => sha256(path.join(out, f))) !== sums.get(f) || (f === ARTIFACT && sums.get(f) !== digest)));
  if (off.length) return `${tag} of ${source}, as downloaded, is not the artifact the verify read: ${off.join(', ')}`;
  const fetched = c.io.run('git', ['-C', dir, 'fetch', '-q', '--no-tags', releaseRepo(source), `+refs/tags/${tag}:refs/tags/${tag}`]);
  if (fetched.status !== 0) return `git fetch ${tag} of ${source}: ${lastLine(fetched)}`;
  const commit = c.io.run('git', ['-C', dir, 'rev-parse', `${tag}^{commit}`]).stdout.trim();
  const ours = commit === readJson(path.join(out, ARTIFACT), {})?.commit && c.io.run('git', ['-C', dir, 'merge-base', '--is-ancestor', commit, 'HEAD']).status === 0;
  return ours ? null : `a relabelled N is refused: ${tag}'s commit ${commit.slice(0, 12) || 'unread'} is not its artifact's, or not in the candidate's history`;
}

/** N+1: at its own version, else after one commit that gives it one. @param {Ctx} c @param {{ version: string, dir: string, out: string, head: string }} o @returns {string | null} why not */
function candidateAt(c, { version, dir, out, head }) {
  const git = (/** @type {string[]} */ args) => c.io.run('git', ['-C', dir, ...args]);
  const steps = [['tag', '-f', '-a', `v${version}`, '-m', `v${version}`]];
  if (versionAt(path.join(dir, 'VERSION')) !== version) {
    fs.writeFileSync(path.join(dir, 'VERSION'), `${version}\n`);
    const manifest = path.join(dir, MANIFEST);
    fs.writeFileSync(manifest, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version }, null, 2)}\n`);
    const log = path.join(dir, 'CHANGELOG.md');
    const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '# Changelog\n';
    const at = text.search(/^## /m);
    const entry = `## ${version} — ${c.state.date}\n\n- **The rehearsal's N+1**, the candidate's ${head} (#957).\n\n`;
    fs.writeFileSync(log, at < 0 ? `${text.trimEnd()}\n\n${entry}` : `${text.slice(0, at)}${entry}${text.slice(at)}`);
    steps.unshift(['add', '--', 'VERSION', MANIFEST, 'CHANGELOG.md'], ['commit', '-q', '-m', `v${version}: the rehearsal's candidate`]);
  }
  for (const args of steps) {
    const r = git(args);
    if (r.status !== 0) return `git ${args[0]} of the candidate's v${version}: ${lastLine(r)}`;
  }
  const built = runTool(c, systemRoot(), 'train/release-artifact.mjs', ['--build', '--tag', `v${version}`, '--out', out, '--from', dir], {});
  return built.status === 0 ? null : `release-artifact.mjs --build v${version} of the candidate: ${lastLine(built)}`;
}
