// @ts-check
// Whether a Claude Code loads a plugin's interface (#2547): `claude plugin validate` refuses the hooks module a session would
// refuse, while `claude plugin list` shows that plugin as enabled. It needs no login.
import fs from 'node:fs';
import path from 'node:path';

/** One run of the CLI, as spawnSync gives it. @typedef {{ status: number | null, stdout?: string, stderr?: string, error?: Error | string }} Ran */

/**
 * `loads`: the CLI passed it. `refused`: the CLI refused it, or it ships no hooks module. `unread`: no verdict (no CLI, a
 * timeout, an answer not known here), never to be read as a pass. `words`: the CLI's first error, or why there is no
 * verdict; null when it loads. `file`, from the plugin's root, and `line` where the words name them. `text`: all it printed.
 * @typedef {{ state: 'loads' | 'refused' | 'unread', words: string | null, file: string | null, line: number | null, text: string }} PluginInterface
 */

const HOOKS = 'hooks/hooks.json';

/** @param {string} root @returns {boolean} */
function namesModule(root) {
  try {
    const { modules } = JSON.parse(fs.readFileSync(path.join(root, HOOKS), 'utf8'));
    return Array.isArray(modules) && modules.length > 0;
  } catch {
    return false;
  }
}

/** The first error, else the first warning (--strict fails on one), else the last line. @param {string} text */
function firstOf(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const head of [/^✘ Found \d+ errors?:/, /^⚠ Found \d+ warnings?:/]) {
    const at = lines.findIndex((l) => head.test(l));
    if (at >= 0 && lines[at + 1]) return lines[at + 1].replace(/^❯\s*/, '');
  }
  return lines.at(-1) ?? '';
}

/** @param {string} root @param {string} text the paths in it from the plugin's root */
function fromRoot(root, text) {
  const real = fs.existsSync(root) ? fs.realpathSync(root) : root;
  return [real, path.resolve(root)].reduce((t, r) => t.replaceAll(`${r}${path.sep}`, ''), text);
}

/**
 * @param {(args: string[]) => Ran} claude runs one CLI @param {string} root the plugin's folder
 * @param {{ strict?: boolean }} [o] `strict`: a warning refuses it too
 * @returns {PluginInterface}
 */
export function interfaceOf(claude, root, { strict = false } = {}) {
  const r = claude(['plugin', 'validate', ...(strict ? ['--strict'] : []), path.resolve(root)]);
  const text = fromRoot(root, `${r.stdout ?? ''}${r.stderr ?? ''}`);
  const none = { file: null, line: null, text };
  if (r.error) return { state: 'unread', words: typeof r.error === 'string' ? r.error : r.error.message, ...none };
  if (r.status === 0 && /^✔ Validation passed/m.test(text)) {
    if (namesModule(root)) return { state: 'loads', words: null, ...none };
    return { state: 'refused', words: `${HOOKS} names no hooks module: the plugin has no interface to load`, ...none, file: HOOKS };
  }
  const words = firstOf(text);
  if (r.status !== 1 || !/^✘ Validation failed/m.test(text)) return { state: 'unread', words: `exit ${r.status}: ${words || 'it printed nothing'}`, ...none };
  const at = /(?:^|: )([^:]+\.[cm]?[jt]sx?):(\d+):/.exec(words);
  return { state: 'refused', words, file: at?.[1] ?? null, line: at ? Number(at[2]) : null, text };
}
