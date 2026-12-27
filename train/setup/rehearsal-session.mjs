// @ts-check
// The plugin in a rehearsal's isolated profile as this machine's own Claude Code serves it: its installation, a session on it, its interface.
import fs from 'node:fs';
import path from 'node:path';

import { SYSTEM_DIR } from '../../ci/copy-integrity.mjs';
import { readJson } from '../../lib/files.mjs';
import { interfaceOf } from '../../lib/plugin-interface.mjs';
import { listed as pluginEntries, pluginVersion, servesHere } from '../../lib/plugin-version.mjs';
import { catalog, skillsIn } from '../../lib/plugin-settings.mjs';
import { inside } from './rehearsal-machine.mjs';
import { lastLine, tried } from './rehearsal-repos.mjs';

/** @typedef {import('./rehearsal.mjs').Ctx} Ctx */

/** @param {string} line @returns {any} */
const lineJson = (line) => tried(() => JSON.parse(line));

/** The installation serving `dir` in the profile of `env`, or why none. @param {Ctx} c @param {string} dir @param {NodeJS.ProcessEnv} env @returns {{ at: string, version: string | null } | string} */
export function installedIn(c, dir, env) {
  const { key } = catalog();
  const entries = pluginEntries(c.io.run('claude', ['plugin', 'list', '--json'], { cwd: dir, env }));
  if (typeof entries === 'string') return entries;
  const at = entries.find((e) => e?.id === key && e.enabled === true && servesHere(e, dir))?.installPath;
  if (typeof at !== 'string' || !inside(at, String(env.CLAUDE_CONFIG_DIR))) return `claude plugin list names no installation of ${key} for the clone in its isolated profile`;
  return { at, version: pluginVersion(at).version };
}

/** The folder's trust, as accepting Claude Code's dialog records it in the profile of `env`. @param {string} dir @param {NodeJS.ProcessEnv} env */
export function trust(dir, env) {
  const file = path.join(String(env.CLAUDE_CONFIG_DIR), '.claude.json');
  const was = readJson(file, {}) ?? {};
  fs.writeFileSync(file, `${JSON.stringify({ ...was, projects: { ...was.projects, [fs.realpathSync(dir)]: { hasTrustDialogAccepted: true } } })}\n`, { mode: 0o600 });
}

/**
 * #2549: why this machine's own Claude Code does not load the installed plugin's interface, which a session never says; null where it
 * does. Of two releases only the one under test is asked: no candidate can mend a published N. @param {Ctx} c @param {string} dir @param {NodeJS.ProcessEnv} env
 */
function undrawn(c, dir, env) {
  const got = installedIn(c, dir, env);
  if (typeof got === 'string') return got;
  const target = c.state.system?.target;
  if (target && got.version && got.version !== target) return null;
  const seen = interfaceOf((args) => c.io.run('claude', args, { cwd: dir, env, timeoutMs: 2 * 60_000 }), got.at);
  if (seen.state === 'loads') return null;
  return `this machine's Claude Code ${seen.state === 'refused' ? 'refuses the plugin, so no session draws its interface' : 'gives no verdict on the plugin'}: ${seen.words}`;
}

/**
 * A real session on `dir`'s trust, in the profile of `env`: the plugin loaded and each skill of the copy listed once, or why not.
 * @param {Ctx} c @param {string} dir @param {NodeJS.ProcessEnv} env @returns {{ version: string, skills: number } | string}
 */
export function sessionOf(c, dir, env) {
  const cat = catalog();
  trust(dir, env);
  const r = c.io.run('claude', ['-p', 'List your skills.', '--output-format', 'stream-json', '--verbose', '--max-turns', '1'], { cwd: dir, env, timeoutMs: 5 * 60_000 });
  const init = r.stdout.split('\n').map(lineJson).find((m) => m?.type === 'system' && m.subtype === 'init');
  if (!init) return `claude started no session (exit ${r.status}: ${lastLine(r)})`;
  const loaded = (init.plugins ?? []).find((/** @type {any} */ p) => p?.source === cat.key);
  if (!loaded) return `${cat.key} did not load in a session on the trusted folder`;
  const why = undrawn(c, dir, env);
  if (why) return why;
  const skills = skillsIn(path.join(dir, SYSTEM_DIR));
  const off = skills.map((n) => ({ n, k: (init.skills ?? []).filter((/** @type {unknown} */ s) => String(s).split(':').at(-1) === n).length })).filter((s) => s.k !== 1);
  if (!skills.length) return `the clone's ${SYSTEM_DIR}/ ships no skill`;
  if (off.length) return `not listed exactly once in the session: ${off.map((s) => `${s.n} ${s.k} times`).join(', ')}`;
  return { version: String(loaded.version ?? ''), skills: skills.length };
}
