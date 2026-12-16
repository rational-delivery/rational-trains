#!/usr/bin/env node
// @ts-check
//   node ci/needs-preflight.mjs --needs '<json>' --runner <github-hosted|self-hosted> --sha <commit> --run <run id> --attempt <n>
// A CI check's declared needs, met before its tests (#2169). Exit 0 every need met; 3 refused (a self-hosted runner lacks one,
// named in an ::error line the code host reads as "not run"); 1 a hosted runner's install failed; 64 usage.
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { guiDomain } from '../lib/launchd.mjs';
import { platformOf } from '../lib/platform.mjs';

export const REFUSED = 3;
export const TITLE = 'needs refused';
const MARK = 'rt-refusal ';
const HOSTED = 'github-hosted';
const TOOL = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const INSTALL = Object.freeze({ darwin: ['brew', 'install'] });
const USAGE = "usage: node ci/needs-preflight.mjs --needs '<json>' --runner <github-hosted|self-hosted> --sha <commit> --run <run id> --attempt <n>";

/** @typedef {{ platform?: 'linux' | 'darwin', arch?: string, tools: string[], session?: 'gui' }} Needs */
/** @typedef {{ needs: string[], why: string, sha: string, run: number, attempt: number }} Refusal */
/** @typedef {(command: string, args: string[]) => { status: number | null }} Run */
/**
 * @typedef {{ platform: () => string, arch: string, has: (tool: string) => boolean, run: Run, guiSession: () => boolean }} Machine
 */

/** The check's declaration, held to its one shape so a misspelt need never passes as met. @param {string} text @returns {Needs} */
export function parseNeeds(text) {
  const doc = JSON.parse(text);
  const known = ['platform', 'arch', 'tools', 'session'];
  const extra = Object.keys(doc ?? {}).filter((k) => !known.includes(k));
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || extra.length) throw new Error(`needs: only ${known.join(', ')} are read${extra.length ? `, not ${extra.join(', ')}` : ''}`);
  const tools = doc.tools ?? [];
  if (!Array.isArray(tools) || !tools.every((t) => typeof t === 'string' && TOOL.test(t))) throw new Error('needs: tools is a list of command names');
  if (doc.platform !== undefined && !['linux', 'darwin'].includes(doc.platform)) throw new Error('needs: platform is linux or darwin');
  if (doc.session !== undefined && doc.session !== 'gui') throw new Error('needs: session is gui');
  if (doc.arch !== undefined && typeof doc.arch !== 'string') throw new Error('needs: arch is a name, as Node gives it');
  return { ...doc, tools };
}

/** GitHub's workflow command escapes. @param {string} s */
const escaped = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** The refusal's line: GitHub keeps it as an annotation of the job's check run, the marker binding it to one commit, run and attempt. @param {Refusal} r */
export function refusalLine(r) {
  return `::error title=${TITLE}::${escaped(`${r.why} ${MARK}${JSON.stringify(r)}`)}`;
}

/**
 * The refusal an annotation carries, or null: only a failure annotation under the refusal's title whose marker parses whole.
 * @param {{ annotation_level?: string, title?: string | null, message?: string | null }} a @returns {Refusal | null}
 */
export function refusalOf(a) {
  if (a?.annotation_level !== 'failure' || a.title !== TITLE) return null;
  const at = String(a.message ?? '').lastIndexOf(MARK);
  if (at < 0) return null;
  try {
    const r = JSON.parse(String(a.message).slice(at + MARK.length));
    const whole = Array.isArray(r?.needs) && r.needs.length && typeof r.why === 'string' && typeof r.sha === 'string' && Number.isInteger(r.run) && Number.isInteger(r.attempt);
    return whole ? r : null;
  } catch {
    return null;
  }
}

/** @type {Machine} */
const realMachine = {
  platform: () => platformOf(),
  arch: process.arch,
  has: (tool) => spawnSync('/bin/sh', ['-c', 'command -v "$1" >/dev/null', 'sh', tool]).status === 0,
  run: (command, args) => spawnSync(command, args, { stdio: 'inherit' }),
  guiSession: () => spawnSync('launchctl', ['print', guiDomain()], { stdio: 'ignore' }).status === 0,
};

/**
 * A missing tool, provided on a hosted runner; else why it is not, null once it is there. An install that fails throws.
 * @param {string} tool @param {{ hosted: boolean, platform: string, machine: Machine, log: (s: string) => void }} o @returns {string | null}
 */
function provide(tool, { hosted, platform, machine, log }) {
  if (machine.has(tool)) return null;
  if (!hosted) return 'not installed, and a check installs nothing on a self-hosted runner';
  const install = /** @type {Record<string, string[]>} */ (INSTALL)[platform];
  if (!install) return `not installed, and no installer is known on ${platform}`;
  const command = [...install, tool];
  log(`needs: installing ${tool} on a hosted runner: ${command.join(' ')}`);
  if (machine.run(command[0], command.slice(1)).status !== 0 || !machine.has(tool)) throw new Error(`${command.join(' ')} failed on a hosted runner`);
  return null;
}

/**
 * Each need unmet; a hosted runner is provided its missing tools first.
 * @param {Needs} needs @param {{ hosted: boolean, machine: Machine, log: (s: string) => void }} o @returns {{ need: string, why: string }[]}
 */
export function unmet(needs, { hosted, machine, log }) {
  const out = [];
  const platform = machine.platform();
  if (needs.platform && platform !== needs.platform) out.push({ need: needs.platform, why: `this runner is ${platform}` });
  if (needs.arch && machine.arch !== needs.arch) out.push({ need: needs.arch, why: `this runner is ${machine.arch}` });
  for (const tool of needs.tools) {
    const why = provide(tool, { hosted, platform, machine, log });
    if (why) out.push({ need: tool, why });
  }
  const gui = needs.session === 'gui' && platform === 'darwin' && machine.guiSession();
  if (needs.session === 'gui' && !gui) out.push({ need: 'gui session', why: 'no gui/<uid> domain: a runner started as a system service has none' });
  return out;
}

/** @param {string[]} argv */
function argsOf(argv) {
  try {
    return parseArgs({ args: argv, options: { needs: { type: 'string' }, runner: { type: 'string' }, sha: { type: 'string' }, run: { type: 'string' }, attempt: { type: 'string' } } }).values;
  } catch {
    return null;
  }
}

/**
 * @param {string[]} argv
 * @param {{ machine?: Machine, print?: (s: string) => void, warn?: (s: string) => void }} [io]
 */
export function main(argv, { machine = realMachine, print = (s) => process.stdout.write(`${s}\n`), warn = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const a = argsOf(argv);
  const run = Number(a?.run);
  const attempt = Number(a?.attempt);
  if (!a?.needs || !a.sha || !Number.isInteger(run) || !Number.isInteger(attempt)) {
    warn(USAGE);
    return 64;
  }
  let needs;
  try {
    needs = parseNeeds(a.needs);
  } catch (error) {
    warn(`needs-preflight: ${/** @type {Error} */ (error).message}`);
    return 64;
  }
  const hosted = a.runner === HOSTED;
  let missing;
  try {
    missing = unmet(needs, { hosted, machine, log: print });
  } catch (error) {
    warn(`needs-preflight: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
  if (!missing.length) {
    print(`needs: met on this ${hosted ? 'hosted' : 'self-hosted'} runner (${[needs.platform, needs.arch, ...needs.tools, needs.session && `${needs.session} session`].filter(Boolean).join(', ')})`);
    return 0;
  }
  const why = `refused: this ${hosted ? 'hosted' : 'self-hosted'} runner lacks ${missing.map((m) => `${m.need} (${m.why})`).join('; ')}`;
  print(refusalLine({ needs: missing.map((m) => m.need), why, sha: a.sha, run, attempt }));
  return REFUSED;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
