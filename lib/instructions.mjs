// @ts-check
// node rational-trains/lib/instructions.mjs --tokens [root]: what each role's start costs, per file.
// A missing import is an error here, because Claude Code skips it silently.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMain } from './main.mjs';
import { NONE, parseEnvLines, PRODUCT_FILE, SYSTEM_FILE } from './settings.mjs';
import { FACTORY_REPO, productRoot, systemPrefix, systemRoot } from './system-root.mjs';
import { estimateTokens } from './tokens.mjs';

// Claude Code's own limit.
const MAX_DEPTH = 5;

// Read on demand, never imported by CLAUDE.md.
export const INSTRUCTIONS = `${systemPrefix()}instructions`;
export const CONCERNS = Object.freeze(['trains', 'reviews', 'release', 'roadmap', 'cloud-tests', 'migrations', 'todo', 'sessions']);
/** @param {string} concern */
export const instructionFile = (concern) => `${INSTRUCTIONS}/${concern}.md`;

// The update installs the to-do rule's pointer from this release on: #1294
export const TODO_RULE_SINCE = '0.7.33';
const TODO_RULE = 'rational-trains/instructions/todo.md';
export const TODO_POINTER = `Every session reads [\`${TODO_RULE}\`](${TODO_RULE}), the to-do rule, before it ends or writes the to-do list: reconcile, then write (${FACTORY_REPO}#1294).`;

/**
 * The root files that make every session read `rule`: AGENTS.md's pointer, and CLAUDE.md's import of AGENTS.md;
 * only the files that change, each as its whole new text, every existing line kept.
 * @param {(rel: string) => string | null} read null for a file that is not there
 * @param {boolean} oneFile CLAUDE.md and AGENTS.md are one file (a link): the pointer alone, never an import of itself
 * @param {string} rule @param {string} pointer
 * @returns {Record<string, string>}
 */
function pointerFiles(read, oneFile, rule, pointer) {
  /** @type {Record<string, string>} */
  const out = {};
  const after = (/** @type {string | null} */ text, /** @type {string} */ line) => (text ? `${text.replace(/\n*$/, '\n')}\n${line}\n` : `${line}\n`);
  const agents = read('AGENTS.md');
  if (!agents?.includes(rule)) out['AGENTS.md'] = after(agents, pointer);
  const claude = read('CLAUDE.md');
  if (!oneFile && !importsOf(claude ?? '').some((name) => path.posix.normalize(name) === 'AGENTS.md')) out['CLAUDE.md'] = after(claude, '@AGENTS.md');
  return out;
}

/** @param {(rel: string) => string | null} read @param {boolean} [oneFile] @returns {Record<string, string>} */
export const todoRuleFiles = (read, oneFile = false) => pointerFiles(read, oneFile, TODO_RULE, TODO_POINTER);

// The update installs the session rules' pointer from this release on, and a rollback below it takes it out: #2139
export const SESSIONS_RULE_SINCE = '0.8.4';
const SESSIONS_RULE = 'rational-trains/instructions/sessions.md';
export const SESSIONS_POINTER = `Every session reads [\`${SESSIONS_RULE}\`](${SESSIONS_RULE}), the session rules, before its first change: its own worktree, a git write run alone, a long body written from a file, a SHA read and never typed (${FACTORY_REPO}#2139).`;

/** @param {(rel: string) => string | null} read @param {boolean} [oneFile] @returns {Record<string, string>} */
export const sessionsRuleFiles = (read, oneFile = false) => pointerFiles(read, oneFile, SESSIONS_RULE, SESSIONS_POINTER);

/** AGENTS.md without `pointer` as it was laid, with the blank line above it; null where no line is exactly it. @param {string | null} agents @param {string} pointer */
function withoutLine(agents, pointer) {
  const lines = agents?.split('\n') ?? [];
  const at = lines.indexOf(pointer);
  if (at < 0) return null;
  const from = at > 0 && !lines[at - 1].trim() ? at - 1 : at;
  lines.splice(from, at - from + 1);
  return lines.join('\n');
}

/** @param {string | null} agents */
export const withoutSessionsPointer = (agents) => withoutLine(agents, SESSIONS_POINTER);

/** @param {string | null} agents @returns {Record<string, string>} */
const agentsAlone = (agents) => (agents == null ? {} : { 'AGENTS.md': agents });

/** A rollback's AGENTS.md without that pointer, where it has it. @param {(rel: string) => string | null} read */
export const sessionsOutFiles = (read) => agentsAlone(withoutSessionsPointer(read('AGENTS.md')));

// A move to a pin lays this line and one back to a committed copy takes it out; a queue from before this release refuses both: #2828
export const LAY_RULE_SINCE = '0.8.13';
const LAY_RULE = '`rt lay`';
/** @public AGENTS.md's line in a pinned product, whose clone has none of the system until it is laid. */
export const LAY_POINTER = `Where \`rational-trains/\` is missing, run ${LAY_RULE} in this folder; with no \`rt\`, install it first: \`curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh\`.`;

/** @param {(rel: string) => string | null} read @param {boolean} [oneFile] @returns {Record<string, string>} */
export const layRuleFiles = (read, oneFile = false) => pointerFiles(read, oneFile, LAY_RULE, LAY_POINTER);

/** layRuleFiles for the checkout at `root`, read from its files. @param {string} root */
export const layRuleFilesAt = (root) => layRuleFiles((rel) => readAt(root, rel), oneFileAt(root));

/** @param {string | null} agents */
export const withoutLayPointer = (agents) => withoutLine(agents, LAY_POINTER);

/** @param {(rel: string) => string | null} read */
export const layOutFiles = (read) => agentsAlone(withoutLayPointer(read('AGENTS.md')));

/**
 * #1397: which of `files` the product's commits cannot carry: one its git ignores, and CLAUDE.md, whose @AGENTS.md would
 * import an ignored AGENTS.md. @param {string[]} files @param {(paths: string[]) => string[]} ignores @returns {string[]}
 */
export function uncarried(files, ignores) {
  const ignored = ignores([...files, 'AGENTS.md']);
  return ignored.includes('AGENTS.md') ? [...ignored, 'CLAUDE.md'] : ignored;
}

/** Whether CLAUDE.md and AGENTS.md at `root` are one file, a link. @param {string} root */
function oneFileAt(root) {
  const real = (/** @type {string} */ rel) => (fs.existsSync(path.join(root, rel)) ? fs.realpathSync(path.join(root, rel)) : null);
  const agents = real('AGENTS.md');
  return agents !== null && agents === real('CLAUDE.md');
}

/** todoRuleFiles for the checkout at `root`, read from its files. @param {string} root */
export const todoRuleFilesAt = (root) => todoRuleFiles((rel) => readAt(root, rel), oneFileAt(root));

/** sessionsRuleFiles for the checkout at `root`, read from its files. @param {string} root */
export const sessionsRuleFilesAt = (root) => sessionsRuleFiles((rel) => readAt(root, rel), oneFileAt(root));

// The update writes the direction's drafts and pointer from this release on: #1578
export const DIRECTION_SINCE = '0.7.40';
/** The pointer's own words: a line holding them is the pointer, replaced when the places move, removed when both are none. */
const DIRECTION_MARK = `${FACTORY_REPO}#1578`;
const PRODUCT_DRAFT = "# Product\n\nA draft, for the owner to write and approve: what exists, where it is going, and who it is for. No task lists here: the mid-term goals live in the to-do list's own section, the short-term items beside them.\n\n## What exists\n\n## Where it is going\n\n## Who it is for\n";
const PRINCIPLES_DRAFT = "# Principles\n\nA draft, for the owner to write and approve: why the work is done this way. It changes rarely; where `AGENTS.md` disagrees with it, `AGENTS.md` is fixed. Its two sections differ in strength: a product principle binds, and a conflict with one is one question to the owner; an engineering recommendation advises, and a divergence from one is explained in the car's plan and noted to the operator.\n\n## Product principles\n\n## Engineering recommendations\n\nThe general ones are the factory's skill, `rational-trains/skills/engineering-principles/SKILL.md`, read when an agent plans, grooms, grills or designs a car; this section holds this product's own, each with when it pays.\n";
export const DIRECTION_DOCS = Object.freeze([
  { name: 'product', key: 'productDoc', variable: 'RT_PRODUCT_DOC', says: 'the direction', draft: PRODUCT_DRAFT },
  { name: 'principles', key: 'principlesDoc', variable: 'RT_PRINCIPLES_DOC', says: 'the principles', draft: PRINCIPLES_DRAFT },
]);

/** @typedef {{ product: string | null, principles: string | null }} Places null: that document is none */

/** The places a deployment's settings give, none as null. @param {{ get: (key: string) => unknown }} settings @returns {Places} */
export function directionPlaces(settings) {
  const at = (/** @type {string} */ key) => {
    const v = settings.get(key);
    return typeof v === 'string' && v && v !== 'none' ? v : null;
  };
  return { product: at('productDoc'), principles: at('principlesDoc') };
}

/** AGENTS.md's line naming the documents there are; null where both are none. @param {Places} places */
export function directionPointer(places) {
  const link = (/** @type {string | null} */ at) => (at ? `[\`${at}\`](${at})` : null);
  const [product, principles] = [link(places.product), link(places.principles)];
  if (!product && !principles) return null;
  const named = [product && `the product's direction is ${product}`, principles && `its principles ${principles}`].filter(Boolean).join(' and ');
  const binding = [product && 'the direction', principles && 'a product principle'].filter(Boolean).join(' or ');
  const advisory = principles ? "; a divergence from an engineering recommendation is explained in the car's plan and noted to the operator, never a stop" : '';
  return `${named.charAt(0).toUpperCase()}${named.slice(1)}: the to-do step and \`train-groom\` check every item and car against ${product && principles ? 'both' : 'it'} as well as the to-do list; a conflict with ${binding} is one question to the owner${advisory} (${DIRECTION_MARK}, ${FACTORY_REPO}#2326).`;
}

/**
 * The drafts of the documents that are not there, and AGENTS.md's pointer where it names them not; only the files that change.
 * @param {(rel: string) => string | null} read null for a file that is not there @param {Places} places @returns {Record<string, string>}
 */
export function directionFiles(read, places) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const d of DIRECTION_DOCS) {
    const at = places[/** @type {keyof Places} */ (d.name)];
    if (at && read(at) == null) out[at] = d.draft;
  }
  const agents = withPointer(read('AGENTS.md'), places);
  if (agents != null) out['AGENTS.md'] = agents;
  return out;
}

/** AGENTS.md's new text: its pointer line replaced, taken out, or added below its own lines; null where it says this already. @param {string | null} agents @param {Places} places */
function withPointer(agents, places) {
  const pointer = directionPointer(places);
  const lines = agents?.split('\n') ?? [];
  const at = lines.findIndex((l) => l.includes(DIRECTION_MARK));
  if (at >= 0) {
    if (lines[at] === pointer) return null;
    const from = at > 0 && !lines[at - 1].trim() ? at - 1 : at;
    if (pointer) lines[at] = pointer;
    else lines.splice(from, at - from + 1);
    return lines.join('\n');
  }
  const named = [places.product, places.principles].filter((p) => p != null);
  if (!pointer || named.every((p) => agents?.includes(p))) return null;
  return agents ? `${agents.replace(/\n*$/, '\n')}\n${pointer}\n` : `${pointer}\n`;
}

// The update rewrites the direction's pointer in the words of its two strengths from this release on: #2326
export const DIRECTION_STRENGTHS_SINCE = '0.8.4';

/**
 * AGENTS.md with its marked pointer line in this release's words; nothing where it has no such line, never a line added or a
 * document drafted. @param {(rel: string) => string | null} read @param {Places} places @returns {Record<string, string>}
 */
export function strengthsFiles(read, places) {
  const agents = read('AGENTS.md');
  if (!directionPointer(places) || !agents?.split('\n').some((l) => l.includes(DIRECTION_MARK))) return {};
  const text = withPointer(agents, places);
  return text == null ? {} : { 'AGENTS.md': text };
}

/** @param {string} root @param {string} rel */
const readAt = (root, rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);

/** directionFiles for the checkout at `root`. @param {string} root @param {Places} places */
export const directionFilesAt = (root, places) => directionFiles((rel) => readAt(root, rel), places);

/** strengthsFiles for the checkout at `root`. @param {string} root @param {Places} places */
export const strengthsFilesAt = (root, places) => strengthsFiles((rel) => readAt(root, rel), places);

/** The places the system's defaults' text and the product file's give, the product's last; read without the loader. @param {string | null} defaults @param {string | null} product @returns {Places} */
export function placesOf(defaults, product) {
  const value = (/** @type {string} */ name) => {
    const set = [[defaults, SYSTEM_FILE], [product, PRODUCT_FILE]].flatMap(([text, file]) => parseEnvLines(text ?? '', String(file), { quote: false }).findLast((l) => l.name === name)?.value || []);
    const v = set.at(-1);
    return v && v !== NONE ? v : null;
  };
  return { product: value('RT_PRODUCT_DOC'), principles: value('RT_PRINCIPLES_DOC') };
}

/** placesOf for the checkout at `root`, as bootstrap and the update read it before the loader can. @param {string} root */
export const placesAt = (root) => placesOf(fs.readFileSync(SYSTEM_FILE, 'utf8'), readAt(root, PRODUCT_FILE));

/**
 * The first copy's entry files (#1294, #1578, #2139): the to-do rule's pointer, the direction's drafts and pointer, then the
 * session rules' pointer, then a pinned product's line on `rt lay` (#2830), each over the last.
 * @param {string} root @param {boolean} [sessions] false: the release laid has no sessions.md @param {boolean} [pinned]
 */
export function entryFilesAt(root, sessions = true, pinned = false) {
  const todo = todoRuleFilesAt(root);
  const direction = { ...todo, ...directionFiles((rel) => todo[rel] ?? readAt(root, rel), placesAt(root)) };
  const ruled = sessions ? { ...direction, ...sessionsRuleFiles((rel) => direction[rel] ?? readAt(root, rel), oneFileAt(root)) } : direction;
  return pinned ? { ...ruled, ...layRuleFiles((rel) => ruled[rel] ?? readAt(root, rel), oneFileAt(root)) } : ruled;
}

/**
 * Each document as its readers report it: read (its headings and text), missing, unreadable, or none; never an empty read.
 * @param {string} root @param {Places} places
 */
export function readDirection(root, places) {
  return DIRECTION_DOCS.map(({ name, variable, says }) => {
    const at = places[/** @type {keyof Places} */ (name)];
    const of = { name, variable, says, path: at };
    if (!at) return { ...of, state: 'none', why: `${variable} is none: no document is kept for ${says}`, headings: [], text: null };
    let text;
    try {
      text = fs.readFileSync(path.join(root, at), 'utf8');
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      if (code === 'ENOENT') return { ...of, state: 'missing', why: `${at} is not there: the wizard's deployment step writes a draft`, headings: [], text: null };
      return { ...of, state: 'unreadable', why: `${at} was not read: ${code ?? String(error)}`, headings: [], text: null };
    }
    const headings = [...text.matchAll(/^(#{1,3})\s+(.+?)\s*#*\s*$/gm)].map((m) => ({ level: m[1].length, text: m[2] }));
    return { ...of, state: 'read', why: null, headings, text };
  });
}

// At the root a text names the files without the folder too, as the code writes them there.
const NAMED = new RegExp(`(?:rational-trains\\/${systemPrefix() ? '' : '|(?<![\\w./-])'})instructions\\/([A-Za-z0-9_-]+\\.md)\\b`, 'g');

/** The instruction files a text names, as repository paths, each once, in order. @param {string} text @returns {string[]} */
export const namedInstructions = (text) => [...new Set([...String(text).matchAll(NAMED)].map((m) => `${INSTRUCTIONS}/${m[1]}`))];

/** `@`-imports, as written; none inside a code span or a fenced block. @param {string} text @returns {string[]} */
export function importsOf(text) {
  /** @type {string[]} */
  const out = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const bare = line.replace(/`[^`]*`/g, ' ');
    for (const m of bare.matchAll(/(?:^|\s)@([^\s]+)/g)) out.push(m[1]);
  }
  return out;
}

/** Every [text](target) that is not a web address or a bare #anchor. @param {string} text @returns {string[]} */
export const linksOf = (text) =>
  [...text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^[a-z]+:\/\//.test(t) && !t.startsWith('#'));

/** A session's entry file: the product's CLAUDE.md, else AGENTS.md, which the system's own repository starts from (#1978). @param {string} root */
export const entryOf = (root) => (fs.existsSync(path.join(root, 'CLAUDE.md')) ? 'CLAUDE.md' : 'AGENTS.md');

/**
 * The entry file and everything it imports, depth first, each once; `links` are relative to the repository root.
 * @param {string} root
 * @param {string} [entry]
 * @returns {{ files: { file: string, text: string, depth: number }[], text: string, links: string[] }}
 */
export function loadInstructions(root, entry = entryOf(root)) {
  /** @type {{ file: string, text: string, depth: number }[]} */
  const files = [];
  const seen = new Set();
  /** @param {string} file @param {number} depth */
  const visit = (file, depth) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    files.push({ file, text, depth });
    for (const name of importsOf(text)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), name));
      if (target.startsWith('../') || path.posix.isAbsolute(target)) throw new Error(`${file} imports @${name}, outside the repository`);
      if (!fs.existsSync(path.join(root, target))) throw new Error(`${file} imports @${name}, which does not exist: Claude Code would skip it without a word`);
      if (depth + 1 > MAX_DEPTH) throw new Error(`${file} imports @${name} ${depth + 1} hops from ${entry}: Claude Code stops at ${MAX_DEPTH}`);
      visit(target, depth + 1);
    }
  };
  visit(entry, 0);
  return { files, text: files.map((f) => f.text).join('\n'), links: linksFrom(files) };
}

/** @param {{ file: string, text: string }[]} files */
const linksFrom = (files) =>
  files.flatMap(({ file, text }) =>
    linksOf(text).map((target) => {
      const [p, anchor] = target.split('#');
      const at = path.posix.normalize(p.startsWith('/') ? p.slice(1) : path.posix.join(path.posix.dirname(file), p));
      return anchor ? `${at}#${anchor}` : at;
    }),
  );

/**
 * Read on top of CLAUDE.md expanded; `dispatch.mjs` builds the conductor's start prompt from this list.
 * @type {Readonly<Record<string, { says: string, reads: readonly string[] }>>}
 */
export const SETS = Object.freeze({
  app: { says: 'an ordinary session: its entry file expanded, and the session rules it reads before its first change (#2139)', reads: Object.freeze([instructionFile('sessions')]) },
  conductor: { says: "a conductor's start (the train issue it reads comes on top)", reads: Object.freeze(CONCERNS.map(instructionFile)) },
});

/**
 * CLAUDE.md expanded, then the set's own files whole and unexpanded: a file read on demand never expands its imports.
 * @param {string} root
 * @param {string} name a key of SETS
 * @returns {{ files: { file: string, text: string, depth: number }[], text: string, links: string[] }}
 */
export function loadInstructionSet(root, name) {
  const set = SETS[name];
  if (!set) throw new Error(`no instruction set "${name}": ${Object.keys(SETS).join(', ')}`);
  const files = [...loadInstructions(root).files];
  for (const file of set.reads) {
    if (files.some((f) => f.file === file)) continue;
    if (!fs.existsSync(path.join(root, file))) throw new Error(`the ${name} set reads ${file}, which does not exist`);
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const imports = importsOf(text);
    if (imports.length) throw new Error(`${file} imports @${imports[0]}: a file read on demand is read as written, so the rules behind it would never load`);
    files.push({ file, text, depth: 0 });
  }
  return { files, text: files.map((f) => f.text).join('\n'), links: linksFrom(files) };
}

/** @param {string} root @param {string} name a key of SETS @returns {{ file: string, bytes: number }[]} */
export function loadSet(root, name) {
  return loadInstructionSet(root, name).files.map(({ file }) => ({ file, bytes: fs.statSync(path.join(root, file)).size }));
}

/** @param {number} n */
const n = (n) => n.toLocaleString('en');
/** @param {{ bytes: number, tokens: number }} p */
const sized = (p) => `${n(p.bytes)} bytes, ~${n(p.tokens)} tokens`;
/** @param {string} text @param {(text: string) => number} estimate */
const measure = (text, estimate) => ({ bytes: Buffer.byteLength(text, 'utf8'), tokens: estimate(text) });
/** @param {{ bytes: number, tokens: number }[]} parts */
const total = (parts) => parts.reduce((a, p) => ({ bytes: a.bytes + p.bytes, tokens: a.tokens + p.tokens }), { bytes: 0, tokens: 0 });
const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}/';

/** @typedef {{ bytes: number, tokens: number }} Size */

/** A file as origin/main has it, which the session hook hands over; null where git cannot say. @param {string} root @param {string} file */
function mainText(root, file) {
  try {
    return execFileSync('git', ['-C', root, 'show', `origin/main:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
  } catch {
    return null;
  }
}

/** A server's module, imported and never started, or why it is unavailable. @param {string} system @param {any} server */
async function serverModule(system, server) {
  const script = (server?.args ?? []).find((/** @type {unknown} */ a) => typeof a === 'string' && a.startsWith(PLUGIN_ROOT) && a.endsWith('.mjs'))?.slice(PLUGIN_ROOT.length);
  if (!script) return { why: 'no script under the plugin root' };
  const mod = await import(pathToFileURL(path.join(system, script)).href).catch((/** @type {Error} */ e) => e);
  if (mod instanceof Error) return { why: `${script} did not load (${mod.message.split('\n')[0]})` };
  return typeof mod.INSTRUCTIONS === 'string' && Array.isArray(mod.TOOLS) ? { instructions: String(mod.INSTRUCTIONS), tools: /** @type {{ name: string, description: string, inputSchema: unknown }[]} */ (mod.TOOLS) } : { why: `${script} exports no INSTRUCTIONS and TOOLS` };
}

/**
 * #2159: the plugin's MCP servers as metadata: each one's INSTRUCTIONS and its tools' names load at every start, the tools'
 * descriptions and schemas only when a tool is looked up.
 * @param {string} system @param {{ plugin: boolean, key: string, prefix: string }} listing @param {(text: string) => number} estimate
 */
async function mcpParts(system, listing, estimate) {
  const none = { bytes: 0, tokens: 0 };
  let servers;
  try {
    servers = Object.entries(JSON.parse(fs.readFileSync(path.join(system, '.mcp.json'), 'utf8')).mcpServers ?? {});
  } catch (error) {
    return { eager: none, deferred: none, lines: [`mcp: unavailable: ${path.join(system, '.mcp.json')} was not read (${String(/** @type {Error} */ (error).message).split('\n')[0]})`] };
  }
  if (!listing.plugin) return { eager: none, deferred: none, lines: [`mcp: disabled: no settings scope here turns ${listing.key} on, so ${servers.map(([name]) => name).join(', ') || 'no server'} loads nothing`] };
  const lines = [`mcp: ${listing.key} enabled, ${servers.length} server(s) read as metadata, none started`];
  /** @type {Size[]} */
  const eager = [];
  /** @type {Size[]} */
  const deferred = [];
  for (const [name, server] of servers) {
    const read = await serverModule(system, server);
    if (!read.tools) {
      lines.push(`  ${name}: unavailable: ${read.why}`);
      continue;
    }
    const { instructions, tools } = read;
    /** @type {[string, Size, Size[]][]} */
    const parts = [
      ['instructions, eager', measure(String(instructions), estimate), eager],
      [`${tools.length} tool names, eager`, measure(tools.map((t) => `mcp__plugin_${listing.prefix}_${name}__${t.name}`).join('\n'), estimate), eager],
      [`${tools.length} tool descriptions and schemas, deferred (loaded when a tool is looked up, out of the eager total)`, measure(tools.map((t) => JSON.stringify({ description: t.description, inputSchema: t.inputSchema })).join('\n'), estimate), deferred],
    ];
    for (const [what, size, into] of parts) {
      into.push(size);
      lines.push(`  ${name}: ${what}: ${sized(size)}`);
    }
  }
  return { eager: total(eager), deferred: total(deferred), lines };
}

/**
 * The lines `--tokens` prints: each set's files, then what every start adds (#2159): the skills' descriptions as this checkout's
 * sessions list them, the session hook's output and the plugin's MCP metadata, and each set's whole start.
 * @param {string} root @param {(text: string) => number} estimate @param {{ account?: string, system?: string }} [o]
 */
export async function tokenLines(root, estimate, { account = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(process.env.HOME || os.homedir(), '.claude'), system = systemRoot() } = {}) {
  const [{ frontMatter }, { RULES, rulesText }, { sessionListing }] = await Promise.all([import('./front-matter.mjs'), import('./session-hook.mjs'), import('./plugin-settings.mjs')]);
  const out = [];
  /** @type {Record<string, { bytes: number, tokens: number }>} */
  const sets = {};
  for (const [name, set] of Object.entries(SETS)) {
    const files = loadSet(root, name).map((f) => ({ ...f, tokens: estimate(fs.readFileSync(path.join(root, f.file), 'utf8')) }));
    sets[name] = total(files);
    out.push(`${name}: ${sized(sets[name])}: ${set.says}`);
    for (const f of files) out.push(`  ${f.file}: ${sized(f)}`);
  }
  const listing = sessionListing({ account, root, system });
  const rows = listing.files.map(({ name, file }) => ({ name, ...measure(`${name}: ${frontMatter(readAt('/', file) ?? '')?.description ?? ''}`, estimate) }));
  const skills = total(rows);
  out.push(`skills: ${rows.length} listed, ${sized(skills)} at every session's start${listing.twice.length ? `; listed twice: ${listing.twice.join(', ')}: node ${systemPrefix()}train/doctor.mjs names the fix` : ''}`);
  for (const r of rows) out.push(`  ${r.name}: ${sized(r)}`);
  const parts = RULES.flatMap((file) => {
    const text = mainText(root, file) ?? readAt(root, file);
    return text == null ? [] : [{ file, text }];
  });
  const hook = measure(rulesText(root, 'it is on a branch, not main', parts) ?? '', estimate);
  out.push(`session hook: 0 bytes at a start that finds the primary checkout current or moves it (its line is the person's, not the model's); about ${sized(hook)} where the primary is not moved and origin/main's ${RULES.join(' and ')} differ`);
  const mcp = await mcpParts(system, listing, estimate);
  out.push(...mcp.lines);
  for (const [name, set] of Object.entries(sets)) {
    out.push(`whole start, ${name}: ${sized(total([set, skills, mcp.eager]))} eager (instructions ${n(set.bytes)}, skills ${n(skills.bytes)}, session hook 0, mcp ${n(mcp.eager.bytes)} bytes); ${sized(mcp.deferred)} deferred apart; up to ${n(hook.bytes)} bytes more where the session hook hands origin/main's rules`);
  }
  return out;
}

if (isMain(import.meta.url) && process.argv.includes('--tokens')) {
  const root = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? productRoot());
  for (const line of await tokenLines(root, estimateTokens)) console.log(line);
}
