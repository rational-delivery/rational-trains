// No import: the session hook's copy carries this file beside settings.mjs (session-hook-install.mjs COPIED).
// No @ts-check: a product's type check of ci/flag-context.mjs reads it (ci/public-paths.mjs).

/** The system's environment switches, each `RT_<name>` (#608). */
export const SWITCHES = Object.freeze(/** @type {const} */ (['QUALITY_OFF', 'LEDGER_OFF', 'LEASES_OFF', 'TEST_REAL_HOME', 'TEST_WORKERS', 'TRAIN', 'FLAG_BASE', 'SEMGREP_RULES', 'NOTIFY_ENV']));
/** #608: the switches' prefix before RT_, read for one release; #496 retires it. */
export const OLD_SWITCH_PREFIX = 'RATIO_';

/** @typedef {typeof SWITCHES[number]} Switch */

/** @param {Switch} name */
export const switchName = (name) => `RT_${name}`;
/** @param {Switch} name */
export const oldSwitchName = (name) => `${OLD_SWITCH_PREFIX}${name}`;

/**
 * `RT_<name>` when it is set (empty too), else `RATIO_<name>`.
 * @param {Switch} name @param {Record<string, string | undefined>} [env] @returns {string | undefined}
 */
export function readSwitch(name, env = process.env) {
  const now = env[switchName(name)];
  return now !== undefined ? now : env[oldSwitchName(name)];
}

/** What the Gemini job's image takes from its environment, which cloud-reviewer/deploy.sh fills. */
export const IMAGE_VARIABLES = Object.freeze(['REVIEW_MODEL', 'REVIEW_TIMEOUT_SECONDS', 'RT_GEMINI_CLI_LINE', 'RT_GEMINI_TIMEOUT_SECONDS', 'RT_TOOLLESS_MAX_PROMPT_TOKENS', 'RT_TIME_ZONE']);

export const ENV_FILE = 'rational-trains.env';

/** Set by lib/test-names.mjs to the real HOME, whose local files (and rational-trains.env's secrets) a test never reads. */
export const TEST_REAL_HOME = 'RT_TEST_REAL_HOME';
/** Set by lib/test-names.mjs to the checkout under test, whose rational-trains.env and its primary's no test reads (#650). */
export const TEST_CHECKOUT = 'RT_TEST_CHECKOUT';

export class ConfigError extends Error {
  /** @param {string} message @param {string | null} [variable]  the refused variable: callers tell errors apart by it */
  constructor(message, variable = null) {
    super(message);
    this.name = 'ConfigError';
    this.variable = variable;
  }
}

/**
 * An env file's lines: the subset a shell (`set -a; . file`) and systemd `EnvironmentFile=` read alike; else an error.
 * @param {string} text
 * @param {string} [file]
 * @param {{ quote?: boolean }} [options]  quote: false keeps a refused line out of the error
 * @returns {{ name: string, value: string, line: number }[]}
 */
export function parseEnvLines(text, file = ENV_FILE, { quote = true } = {}) {
  /** @param {string} raw */
  const said = (raw) => (quote ? `: ${JSON.stringify(raw.slice(0, 80))}` : ' (its text is not shown: the file may hold a secret)');
  /** @type {{ name: string, value: string, line: number }[]} */
  const out = [];
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
      if (!m) throw new ConfigError(`${file}, line ${i + 1}: not a NAME=value line${said(raw)}`);
      // `NAME=   # note` is empty, as bash reads it; `NAME=#x` is a value. Do not put `\s*` after the `=`.
      let value = /^\s+#/.test(m[2]) ? '' : m[2].trimStart();
      // No quote of its own kind inside: a value that opens a quote and is not this is an error, never cut short.
      const quoted = /^(["'])((?:(?!\1).)*)(?<!\\)\1(?:\s+#.*)?$/.exec(value);
      if (quoted) value = quoted[2];
      else if (/^["']/.test(value)) throw new ConfigError(`${file}, line ${i + 1}: a quoted value must close its quote once, with at most a # comment after it${said(raw)}`);
      else value = value.replace(/\s+#.*$/, '').trim();
      out.push({ name: m[1], value, line: i + 1 });
    });
  return out;
}

/** An env file's variables; a name set twice keeps its last value. @param {string} text @param {string} [file] @returns {Record<string, string>} */
export function parseEnvFile(text, file = ENV_FILE) {
  return Object.fromEntries(parseEnvLines(text, file).map(({ name, value }) => [name, value]));
}
