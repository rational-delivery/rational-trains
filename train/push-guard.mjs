#!/usr/bin/env node
// @ts-check
// node rational-trains/train/push-guard.mjs (--install | --uninstall) [--dry-run] [--root <dir>] | --status [--root <dir>] | pre-push [--kept <hook>] <remote> <url>
// Exit 0 pushed, installed, installed already or taken out; 1 refused, not installed or left for you; 64 usage.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { remoteOf, slugOf } from '../lib/code-host/remotes.mjs';
import { nodeCommand } from '../lib/platform.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

// A hook inherits the pusher's RT_PRODUCT_ROOT, which settings.mjs reads as it loads and may not hold this guard: #2546
if (process.argv[2] === 'pre-push') delete process.env.RT_PRODUCT_ROOT;
const { isMainModule } = await import('../lib/settings.mjs');

const SELF = fileURLToPath(import.meta.url);
export const MARKER = '# rational-trains push guard (#1503)';
const ZERO = /^0+$/;
const MAIN = /^(?:main|master)$/;
const CALLS_GUARD = /push-guard\.mjs'? pre-push/;
const PLAIN_PATH = /^[\w./-]+$/;
const OWN_NAME = /\$\{?0|BASH_SOURCE|__filename|__file__|__FILE__|import\.meta|argv\[[01]\]|PROGRAM_NAME/;
const SOURCES = /^[ \t]*(?:\.|source)[ \t]+\S/m;
/** An install before #2163 wrote the kept hook's path absolute. */
const OLD_KEPT = /^kept='([^']*)'$/m;

/** @typedef {{ localRef: string, localSha: string, remoteRef: string, remoteSha: string }} Update */
/** @typedef {{ lines: string[], isAncestor: (older: string, newer: string) => boolean, known: (sha: string) => boolean, own: boolean, rewrite?: string[] }} Push */

/** git's pre-push input, one `<local ref> <local sha> <remote ref> <remote sha>` a line. @param {string[]} lines @returns {Update[]} */
export const updates = (lines) =>
  lines
    .map((l) => l.trim().split(/\s+/))
    .filter((f) => f.length >= 4)
    .map(([localRef, localSha, remoteRef, remoteSha]) => ({ localRef, localSha, remoteRef, remoteSha }));

const branchOf = (/** @type {string} */ ref) => ref.replace(/^refs\/heads\//, '');

/** @param {Update} u @param {Omit<Push, 'lines' | 'rewrite'> & { asked: string[] }} push @returns {{ refused?: string, rewritten?: string } | null} */
function verdict(u, { isAncestor, known, own, asked }) {
  if (!u.remoteRef.startsWith('refs/heads/')) return null;
  const branch = branchOf(u.remoteRef);
  if (own && MAIN.test(branch)) return { refused: `${branch}: main changes through a pull request (a person who means it: git push --no-verify)` };
  if (ZERO.test(u.localSha) || ZERO.test(u.remoteSha)) return null;
  const unknown = !known(u.remoteSha);
  if (!unknown && isAncestor(u.remoteSha, u.localSha)) return null;
  if (asked.includes(branch) && !MAIN.test(branch)) return { rewritten: `push guard: ${branch} rewritten, as rt.pushRewrite asked` };
  // "fetch first" is git's own word for it, which a caller that retries a raced push reads (train/todo-list.mjs RACE).
  if (unknown) return { refused: `${branch} has commits this clone has not fetched (fetch first): git fetch, then merge them` };
  return { refused: `${branch}: a force-push would replace commits on the remote; merge, never rewrite pushed history` };
}

/** @param {Push} push @returns {{ refused: string[], rewritten: string[] }} */
export function judge({ lines, rewrite = [], ...facts }) {
  const asked = rewrite.map(branchOf);
  const said = updates(lines).map((u) => verdict(u, { ...facts, asked }));
  return { refused: said.flatMap((s) => s?.refused ?? []), rewritten: said.flatMap((s) => s?.rewritten ?? []) };
}

/** @param {Push} push */
export const refusals = (push) => judge(push).refused;

/** @param {string[]} args @param {string} [cwd] */
const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
/** @param {string[]} args @param {string} [cwd] */
const gitLines = (args, cwd) => {
  const r = git(args, cwd);
  return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
};

/** What git knows in the pushing checkout. @param {string} [cwd] */
export const gitFacts = (cwd) => ({
  isAncestor: (/** @type {string} */ older, /** @type {string} */ newer) => git(['merge-base', '--is-ancestor', older, newer], cwd).status === 0,
  known: (/** @type {string} */ sha) => git(['cat-file', '-e', `${sha}^{commit}`], cwd).status === 0,
});

/** A path on this machine as git reads a URL: `file://`, or no scheme and no `host:` before the first slash. @param {string} url */
const localPath = (url) => {
  if (/^file:\/\//i.test(url)) return url.replace(/^file:\/\//i, '');
  if (/^[a-z][\w+.-]*:\/\//i.test(url)) return null;
  const colon = url.indexOf(':');
  const slash = url.indexOf('/');
  return colon > 0 && (slash < 0 || colon < slash) ? null : url;
};

/** @param {string} file */
const realPath = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

/** One repository however its URL is written: one on a code host by its host, owner and name, a local one by its real path. @param {string} url @param {string} cwd */
const repoKey = (url, cwd) => {
  const trimmed = url.trim();
  const remote = remoteOf(trimmed);
  if (remote) return `${remote.host}/${slugOf(remote)}`.toLowerCase();
  const local = localPath(trimmed);
  const key = local == null ? trimmed : realPath(path.resolve(cwd, local));
  return key.replace(/\/+$/, '').replace(/\/\.git$/, '').replace(/\.git$/, '');
};

/** A checkout with no origin keeps main guarded on every remote. @param {string} url @param {string[]} origins @param {string} [cwd] */
export const ownRepository = (url, origins, cwd = process.cwd()) => origins.length === 0 || origins.some((o) => repoKey(o, cwd) === repoKey(url, cwd));

/** @param {string} text */
const quote = (text) => {
  if (text.includes("'")) throw new Error(`${text.slice(0, 120)} has a quote in it, which the hook's line cannot carry`);
  return `'${text}'`;
};

/** The line a hook git does not run from our folder adds at its top: the guard reads git's input from a copy, and the rest of the hook reads it again. */
export const callLine = (node = nodeCommand(), guard = SELF) =>
  `in=$(mktemp) || exit 1; cat > "$in"; ${quote(node)} ${quote(guard)} pre-push "$1" "$2" < "$in" || { rm -f "$in"; exit 1; }; exec < "$in"; rm -f "$in"`;

/** The kept hook is found beside the hook at run time, so a moved checkout keeps it: #2163 @param {{ node: string, installed: string, relative: string }} hook */
export function hookScript({ node, installed, relative }) {
  if (!PLAIN_PATH.test(relative)) throw new Error(`${relative.slice(0, 120)} is not a plain path`);
  return [
    '#!/bin/sh',
    `${MARKER}: push-guard.mjs --install wrote it; the pushing worktree's own guard runs, else the installing checkout's`,
    `node=${quote(node)}`,
    `installed=${quote(installed)}`,
    'kept="$(dirname "$0")/pre-push.kept"',
    'top=$(git rev-parse --show-toplevel 2>/dev/null)',
    `guard="$top/${relative}"`,
    '[ -n "$top" ] && [ -f "$guard" ] || guard=$installed',
    '[ -x "$node" ] || node=node',
    'if [ -f "$guard" ]; then exec "$node" "$guard" pre-push --kept "$kept" "$@"; fi',
    'echo "push guard: missing ($installed is gone): this push goes unchecked" >&2',
    'if [ -x "$kept" ]; then exec "$kept" "$@"; fi',
    '',
  ].join('\n');
}

const readText = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** Where git looks for this checkout's hooks, and whether core.hooksPath moved them. @param {string} cwd */
function hooksOf(cwd) {
  const common = gitLines(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd)[0];
  if (!common) return null;
  const moved = gitLines(['config', '--get', 'core.hooksPath'], cwd)[0];
  const top = gitLines(['rev-parse', '--show-toplevel'], cwd)[0] ?? cwd;
  return { dir: moved ? path.resolve(top, moved) : path.join(common, 'hooks'), moved: moved ?? null, top };
}

/**
 * #1870: the guard taken out, the hook it kept put back; only at a checkout's top level, so a folder git finds no checkout of
 * its own in never reaches one around it. A hook of yours that calls the guard is named, never edited.
 * @param {{ cwd?: string, dryRun?: boolean }} [options] @returns {{ code: number, lines: string[] }}
 */
export function uninstall({ cwd = process.cwd(), dryRun = false } = {}) {
  const hooks = hooksOf(cwd);
  if (!hooks || realPath(hooks.top) !== realPath(cwd)) return { code: 1, lines: [`push guard: nothing taken out: ${cwd} is not a git checkout's top level`] };
  const [hook, kept] = [path.join(hooks.dir, 'pre-push'), path.join(hooks.dir, 'pre-push.kept')];
  const text = readText(hook);
  if (text != null && CALLS_GUARD.test(text)) return { code: 1, lines: [`push guard: left for you: ${hook} calls the guard by the line added at its top; take it out, as no push passes it once the guard is gone`] };
  if (hooks.moved || !text?.includes(MARKER)) return { code: 0, lines: [`push guard: not installed in ${hooks.dir}, nothing to take out`] };
  const back = fs.existsSync(kept);
  if (!dryRun) {
    fs.rmSync(hook);
    if (back) fs.renameSync(kept, hook);
  }
  const would = dryRun ? 'push guard: --dry-run, nothing written: would ' : 'push guard: ';
  return { code: 0, lines: [`${would}${dryRun ? 'remove' : 'removed'} ${hook}`, ...(back ? [`${would}put ${kept} back as ${hook}`] : [])] };
}

/** @param {{ cwd?: string }} [options] @returns {{ code: number, line: string }} */
export function status({ cwd = process.cwd() } = {}) {
  const hooks = hooksOf(cwd);
  if (!hooks) return { code: 1, line: `push guard: not installed: ${cwd} is not a git checkout` };
  const text = readText(path.join(hooks.dir, 'pre-push'));
  if (text != null && !runnable(path.join(hooks.dir, 'pre-push'))) return { code: 1, line: `push guard: not installed: ${hooks.dir}/pre-push is not executable, so git skips it` };
  const keptAt = text != null && !hooks.moved && text.includes(MARKER) ? OLD_KEPT.exec(text)?.[1] : null;
  if (keptAt && realPath(path.dirname(keptAt)) !== realPath(hooks.dir)) return { code: 1, line: `push guard: installed in ${hooks.dir}, but its pre-push runs the kept hook at ${keptAt}, a place this checkout has left: node ${SELF} --install --root ${hooks.top} rewrites it` };
  if (text != null && (CALLS_GUARD.test(text) || (!hooks.moved && text.includes(MARKER)))) return { code: 0, line: `push guard: installed in ${hooks.dir}` };
  if (hooks.moved) return { code: 1, line: `push guard: not installed: core.hooksPath is ${hooks.moved}, and its pre-push does not call the guard` };
  return { code: 1, line: `push guard: not installed: ${text == null ? `no pre-push in ${hooks.dir}` : `${hooks.dir}/pre-push is another hook's`}` };
}

/** @param {{ cwd?: string, dryRun?: boolean }} [options] @returns {{ code: number, lines: string[] }} */
function install({ cwd = process.cwd(), dryRun = false } = {}) {
  const hooks = hooksOf(cwd);
  if (!hooks) return { code: 1, lines: [status({ cwd }).line] };
  if (hooks.moved) {
    const now = status({ cwd });
    return now.code === 0 ? { code: 0, lines: [now.line] } : { code: 1, lines: [`push guard: not installed: core.hooksPath is ${hooks.moved}, a folder this writes nothing into; add this line at the top of its pre-push:`, callLine()] };
  }
  const hook = path.join(hooks.dir, 'pre-push');
  const kept = path.join(hooks.dir, 'pre-push.kept');
  const script = hookScript({ node: nodeCommand(), installed: SELF, relative: `${systemPrefix()}train/push-guard.mjs` });
  const old = readText(hook);
  const keep = old != null && !old.includes(MARKER);
  if (old === script || (keep && CALLS_GUARD.test(old) && runnable(hook))) return { code: 0, lines: [`push guard: installed in ${hooks.dir} already`] };
  const risk = keep ? renameRisk(hook, old) : null;
  if (risk) return { code: 1, lines: [`push guard: not installed: ${risk}; add this line at the top of ${hook}:`, callLine()] };
  if (keep && fs.existsSync(kept)) return { code: 1, lines: [`push guard: not installed: ${hook} is another hook's and ${kept} is taken; add this line at the top of ${hook}:`, callLine()] };
  const [kp, ins] = dryRun ? ['push guard: --dry-run, nothing written: would keep', 'push guard: --dry-run, nothing written: would install in'] : ['push guard: kept', 'push guard: installed in'];
  const lines = [...(keep ? [`${kp} ${hook} as ${kept}, run after the guard's refusals pass`] : []), `${ins} ${hooks.dir}`];
  if (dryRun) return { code: 0, lines };
  fs.mkdirSync(hooks.dir, { recursive: true });
  if (keep) fs.renameSync(hook, kept);
  fs.writeFileSync(hook, script, { mode: 0o755 });
  fs.chmodSync(hook, 0o755);
  return { code: 0, lines };
}

/** Why a hook git runs would stop its work as pre-push.kept, null where it would not: #1870, #1622 L1 @param {string} hook @param {string} text @returns {string | null} */
function renameRisk(hook, text) {
  if (!runnable(hook)) return null;
  if (!text.startsWith('#!') || text.includes('\0')) return `${hook} is no script this can read, so whether it would still do its work as pre-push.kept is not known`;
  if (OWN_NAME.test(text)) return `${hook} reads the name it runs under ($0), as a hook manager that dispatches by it does (husky v4, yorkie), so as pre-push.kept it would run none of its checks`;
  if (SOURCES.test(text)) return `${hook} runs another file in its own shell, which may read the name it runs under ($0), so whether it would still run its checks as pre-push.kept is not known`;
  return null;
}

/** @param {string | null} keptAt @returns {boolean} git skips a hook that is not executable; so does this */
function runnable(keptAt) {
  if (!keptAt) return false;
  try {
    fs.accessSync(keptAt, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** @typedef {{ cwd?: string, err?: (line: string) => void }} Io */

/** @param {string[]} args @param {string} input @param {Io} [io] */
function prePush(args, input, { cwd = process.cwd(), err = console.error } = {}) {
  const withKept = args[0] === '--kept';
  const keptAt = withKept && args[1] ? path.resolve(cwd, args[1]) : null;
  const [remote = '', url = remote] = withKept ? args.slice(2) : args;
  const origins = [...gitLines(['remote', 'get-url', '--all', 'origin'], cwd), ...gitLines(['remote', 'get-url', '--push', '--all', 'origin'], cwd)];
  const { refused, rewritten } = judge({
    lines: input.split('\n'),
    own: remote === 'origin' || ownRepository(url, origins, cwd),
    rewrite: gitLines(['config', '--get-all', 'rt.pushRewrite'], cwd),
    ...gitFacts(cwd),
  });
  for (const r of refused) err(`push guard: push refused: ${r}`);
  if (refused.length) return 1;
  for (const r of rewritten) err(r);
  if (!runnable(keptAt)) return 0;
  return spawnSync(/** @type {string} */ (keptAt), [remote, url], { cwd, input, stdio: ['pipe', 'inherit', 'inherit'] }).status ?? 1;
}

const USAGE = 'usage: node rational-trains/train/push-guard.mjs (--install | --uninstall) [--dry-run] [--root <dir>] | --status [--root <dir>] | pre-push [--kept <hook>] <remote> <url>';

/** `--root`, the checkout read, else `cwd`: #1870 @param {string | undefined} verb @param {string[]} rest @param {string} cwd @returns {{ code: number, lines: string[] } | null} */
function command(verb, rest, cwd) {
  const at = rest.indexOf('--root');
  const dir = at < 0 ? cwd : rest[at + 1];
  const flags = at < 0 ? rest : rest.toSpliced(at, 2);
  if (!dir || dir.startsWith('-')) return null;
  const root = path.resolve(cwd, dir);
  if (verb === '--status' && !flags.length) {
    const s = status({ cwd: root });
    return { code: s.code, lines: [s.line] };
  }
  const act = verb === '--install' ? install : verb === '--uninstall' ? uninstall : null;
  return act && flags.every((a) => a === '--dry-run') ? act({ cwd: root, dryRun: flags.length > 0 }) : null;
}

/** @param {string[]} argv @param {Io & { stdin?: () => string, out?: (line: string) => void }} [io] */
export function main(argv, { stdin = () => fs.readFileSync(0, 'utf8'), cwd = process.cwd(), out = console.log, err = console.error } = {}) {
  const [verb, ...rest] = argv;
  if (verb === 'pre-push') return prePush(rest, stdin(), { cwd, err });
  const done = command(verb, rest, cwd);
  if (!done) {
    err(USAGE);
    return 64;
  }
  for (const l of done.lines) out(l);
  return done.code;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
