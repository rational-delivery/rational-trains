// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODEX_UPGRADE } from '../../../cloud-reviewer/codex-train.mjs';
import { defaultLogins, onlyInFile } from '../../../lib/config.mjs';
import { ConfigError, ENV_FILE } from '../../../lib/settings.mjs';
import { MARK } from '../../deployment.mjs';
import { otherSubscription } from '../claude-accounts.mjs';
import { gitignored } from '../../../lib/settings-file.mjs';
import { AGAIN, settingsRefused } from './40-product.mjs';

export const PROBE = fileURLToPath(new URL('../key-probe.mjs', import.meta.url));
const WHY = 'one small request with the key that was found; the key is never shown, and the answer says only whether it works';
const KEY_FILES = new Set(['deepseekFile', 'kimiFile']);
export const API_KEY_VARIABLE = 'ANTHROPIC_API_KEY';
const OTHERS = Object.freeze([
  { model: 'codex', label: 'OpenAI (Codex)', variable: 'OPENAI_API_KEY', login: 'codex', install: `to have Codex review each car and each whole train on your ChatGPT plan: \`${CODEX_UPGRADE}\`, then \`codex login\`, then this wizard again` },
  { model: 'deepseek', label: 'DeepSeek', variable: 'DEEPSEEK_API_KEY', login: 'deepseekFile' },
  { model: 'kimi', label: 'Kimi', variable: null, login: 'kimiFile' },
  { model: 'gemini', label: 'Gemini', variable: 'GEMINI_API_KEY', login: null },
]);
/** Where a key was found, said as a person reads it; the facts keep it as found. @param {string} via */
const viaSaid = (via) => (/^[A-Z][A-Z0-9_]*$/.test(via) ? `\`${via}\`` : via.replace(/^RT_CLAUDE_ACCOUNTS: /, 'your list of Claude accounts: '));
const LABELS = Object.freeze({ claude: 'Claude', anthropic: 'Claude', ...Object.fromEntries(OTHERS.map((o) => [o.model, o.label])) });

/**
 * @typedef {import('../../../lib/settings.mjs').Settings} Settings
 * @typedef {import('../../../lib/config.mjs').LoginName} LoginName
 * @typedef {{ mark: string, text: string }} Line
 * @typedef {{ via?: string, why?: string, rejected?: boolean }} Presence
 */

/** Never the value: `resolve` is asked where a key is, and only that is kept. @param {Settings} settings @param {string} variable @returns {Presence} */
function present(settings, variable) {
  let found;
  try {
    found = settings.resolve(variable);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { why: settingsRefused(error), rejected: true };
  }
  if (found && found.level !== 'env' && settings.entry(variable).fromEnvironment) return { why: `${onlyInFile(variable, found.file ? path.basename(found.file) : 'a file')}: export it in your shell's profile` };
  return found ? { via: variable } : {};
}

/** @param {{ label: string, install?: string }} o @param {Presence} p */
const missingSaid = (o, p) => {
  if (p.why) return `${o.label}: missing, so it is not used: ${p.why}${p.rejected ? '' : `, ${AGAIN}`}`;
  return `${o.label}: missing, so it is not used${o.install ? `; ${o.install}` : ''}`;
};

/** The wizard's own quoting, which a step cannot import: the wizard loads the steps. @param {string} arg */
const quoted = (arg) => (/^[A-Za-z0-9_./=:@%+,-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);

/** @param {string | null} file @returns {{ lines: Line[], stop: boolean }} */
function envFileCheck(file) {
  if (!file) return { lines: [{ mark: MARK.notMine, text: `no ${ENV_FILE}: only the environment and the logins are read` }], stop: false };
  const lines = [];
  const mode = fs.statSync(file).mode & 0o777;
  if (mode & 0o077) lines.push({ mark: MARK.bad, text: `${file} is open to other users (mode ${mode.toString(8)}): chmod 600 ${file}, ${AGAIN}` });
  const [dir, base] = [path.dirname(file), path.basename(file)];
  const ignored = gitignored(dir, base);
  if (ignored === false) lines.push({ mark: MARK.bad, text: `${file} is not ignored by git, so a key in it would be committed, and nothing else is read until it is: printf '\\n%s\\n' ${quoted(base)} >> ${quoted(path.join(dir, '.gitignore'))} (and git -C ${quoted(dir)} rm --cached ${quoted(base)}, if git tracks it), ${AGAIN}` });
  if (ignored === null) lines.push({ mark: MARK.bad, text: `git cannot say whether it ignores ${file}, and nothing else is read until it can: git -C ${dir} check-ignore -v ${base} shows why, ${AGAIN}` });
  return { lines, stop: ignored !== true };
}

/** @param {Settings} settings @param {Record<LoginName, () => string | null>} logins @param {() => string | null} other @returns {{ via: string | null, test: string | null, lines: Line[] }} */
function claudeOf(settings, logins, other) {
  const token = present(settings, 'CLAUDE_CODE_OAUTH_TOKEN');
  const key = present(settings, API_KEY_VARIABLE);
  const rejected = [token, key].filter((p) => p.rejected);
  if (rejected.length) return { via: null, test: null, lines: rejected.map((p) => ({ mark: MARK.bad, text: `Claude: ${p.why}` })) };
  const own = token.via ?? logins.claude();
  let via = own;
  try {
    via ??= other();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { via: null, test: null, lines: [{ mark: MARK.bad, text: `Claude: ${settingsRefused(error)}` }] };
  }
  // The probe asks claude's default folder, so another account's subscription is offered no test.
  if (via) return { via, test: own ? 'claude' : null, lines: [{ mark: '', text: `Claude: found ✅ (${viaSaid(via)})` }, ...(key.via ? [{ mark: MARK.notMine, text: 'Claude: an API key is there too, and it is never used: your subscription runs Claude' }] : [])] };
  if (key.via) return { via: key.via, test: 'anthropic', lines: [{ mark: '', text: `Claude: found ✅ (${viaSaid(key.via)}: no subscription, so Claude runs on the API key, billed per token)` }] };
  const why = [token.why, key.why].filter(Boolean).map((w) => ` (${w})`).join('');
  return { via, test: null, lines: [{ mark: MARK.bad, text: `Claude: missing, and the trains need it${why}: claude auth login, or with no subscription put your ${API_KEY_VARIABLE} in ${ENV_FILE} yourself, ${AGAIN}` }] };
}

/** @typedef {{ lines: Line[], tests: string[] }} Held */

/** @param {typeof defaultLogins} [loginsOf] @returns {import('../wizard.mjs').Step} */
export function keysStep(loginsOf = defaultLogins) {
  // The facts hold found or missing and via alone, so #200 and the plan see no other; the lines wait here for apply.
  /** @type {WeakMap<object, Held>} */
  const held = new WeakMap();
  return {
    id: 'keys',
    title: 'Your AI keys: which models the trains can use, found or missing (a key is never shown), and one test request each on your yes',
    detect: (io) => {
      const settings = io.settings();
      const file = envFileCheck(settings.envFile());
      /** @type {Record<string, unknown>} */
      const facts = {};
      if (file.stop) {
        held.set(facts, { lines: file.lines, tests: [] });
        return facts;
      }
      const logins = loginsOf(settings, io.env, io.root);
      const claude = claudeOf(settings, logins, () => otherSubscription(io, settings));
      /** @type {Record<string, string>} */
      const via = claude.via ? { claude: claude.via } : {};
      facts.claude = claude.via ? 'found' : 'missing';
      const lines = [...file.lines, ...claude.lines];
      const tests = claude.test ? [claude.test] : [];
      for (const o of OTHERS) {
        const p = o.variable ? present(settings, o.variable) : {};
        // #334: its reader meets a rejected key before any login.
        const found = p.rejected ? null : (p.via ?? (o.login ? logins[/** @type {LoginName} */ (o.login)]() : null));
        facts[o.model] = found ? 'found' : 'missing';
        if (found) via[o.model] = found;
        if (found && (p.via || KEY_FILES.has(o.login))) tests.push(o.model);
        lines.push({ mark: p.rejected ? MARK.bad : '', text: found ? `${o.label}: found ✅ (${viaSaid(found)})` : missingSaid(o, p) });
      }
      facts.via = via;
      held.set(facts, { lines, tests });
      return facts;
    },
    questions: (facts) =>
      (held.get(facts)?.tests ?? []).map((model) => {
        const label = /** @type {Record<string, string>} */ (LABELS)[model] ?? model;
        return { id: model, text: `Check that ${label} answers, with one small request?`, default: false, why: `one request to ${label} with the key or sign-in that was found, never shown; no sends nothing`, valid: /^(?:yes|no)$/ };
      }),
    apply: (facts, answers, io) => {
      const { lines, tests } = /** @type {Held} */ (held.get(facts));
      const commands = tests
        .filter((model) => answers[model] === true || answers[model] === 'yes')
        .map((model) => ({ id: model, kind: 'yes', argv: [process.execPath, PROBE, model, ...(io.root ? ['--root', io.root] : [])], why: WHY, timeoutMs: 30_000 }));
      return { lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands };
    },
  };
}

export const step = keysStep();
