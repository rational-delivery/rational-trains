// @ts-check
// Every entry is repeatable (#561): a rename already done, or a name already gone, changes nothing.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { compareVersions } from '../ci/copy-refresh.mjs';
import { OLD_DATABASE } from '../quality/migration-ledger.mjs';
import { measuredOn } from '../quality/railgun-baseline.mjs';
import { catalog, CLAUDE_SETTINGS, pinRef, readClaudeSettings, registered, writeClaudeSettings } from '../train/setup/plugin-settings.mjs';
import { oldSwitchName, SWITCHES, switchName } from './env-names.mjs';
import { stateDir } from './files.mjs';
import { SESSIONS_RULE_SINCE, withoutSessionsPointer } from './instructions.mjs';
import { OLD_PRODUCT_LABEL } from './product.mjs';
import { PIN_FILE } from './pin.mjs';
import { isRelease, RELEASE_WORDS } from './release.mjs';
import { CLOUD_JOBS, ConfigError, ENV_FILE, isProductLabel, NONE, OLD_CLOUD_NAMES, OLD_SYSTEM_NAME, oldCloudJob, parseEnvLines, PRODUCT_FILE, PROJECT_SECTION, REGISTRY } from './settings.mjs';
import { COPY_FILE, FACTORY_REPO, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE } from './system-root.mjs';

/** A value function's answer that takes its line out. */
export const REMOVE = Symbol('remove');

/**
 * @typedef {{ deployment: string | null, cloudOff: boolean, productLabel?: string | null, noTests?: boolean, repo?: string | null, local?: Record<string, string>, project?: Record<string, string>, billing?: string | null, owners?: string | null, prefix?: string | null }} Machine  RT_DEPLOYMENT, whether RT_GCP_PROJECT is none, the label read before the update, whether RT_TEST_COMMAND is none, the product's owner/name, each moved name's value at the local level and in the product file, and #2001's facts read before the update: the billing table its views read, its goes' authors (else its owner), its worktree prefix
 * @typedef {string | ((m: Machine) => string | null)} KeptValue  a function: what unset read for this machine, null writes nothing
 * @typedef {{ renamed: [string, string][], removed: string[], kept?: [string, KeptValue][], wanted?: [string, KeptValue][], values?: [string, (value: string) => string | null | typeof REMOVE][], moved?: string[], dropped?: [string, string][], opened?: string[], bridged?: [string, string, string][] }} SettingsChange
 *   kept: a value written into the product file where it leaves the name unset, what unset read until then; wanted: the same
 *   for a value the deployment needs that unset never read; values: a value the function gives a new one for, rewritten in
 *   place in a machine file (null keeps it, REMOVE takes the line out); moved: a name the project level takes over, its
 *   local value written into the product file where it leaves the name unset, and a machine file's line taken out where it
 *   reads the product file's value, so a line that differs stays, an override; dropped: [name, value], a machine file's
 *   lines of the name taken out where its last reads value and the product file sets value too, else every line stays;
 *   opened: a name the project level may set from this release on, no value moved (#2158); a moved or opened name is taken
 *   out of the product file by a rollback below its release, its value kept at the local level (rollbackBridges); bridged: [name, value,
 *   older], a value this release brings that an older loader refuses: a rollback below it writes older in a machine file's line of
 *   that value, marked, and this entry writes the value back where a line still reads so (valueBridges, #2168)
 * @typedef {{ version: string, settings: SettingsChange, machine: string[], source?: [string, string], retry?: boolean }} Migration  source: the repository a copy's releases
 *   move from and to, its record and its plugin's marketplace with it (#1969); retry: its machine steps taken by every later run until applied (#2374)
 * @typedef {{ from: string, to: string }} Range
 * @typedef {{ names: string[], line: number, before: string[], after: string[], above: string | null, below: string | null, kept: number, redacted?: string[] }} Edit
 *   #952 G10: one run of raw rows a migration changed (a CRLF row keeps its \r), `line` where it starts in the text it wrote,
 *   `above` and `below` the unchanged rows around it (null: the file's start or end), `kept` the lines outside it that set one of `names`;
 *   #1780: `redacted` the secrets whose rows a record keeps by name alone
 * @typedef {Edit & { update: string, entry: string, file: string, at: string }} Inverse  an edit as a settings step wrote it
 * @typedef {{ update?: Range, migrated?: string, applied: Record<string, string>, history: Inverse[], broken?: string }} Ledger
 *   broken: why an existing file cannot be read, which no write goes over
 */

/** @param {string} key */
const variableOf = (key) => String(REGISTRY.find((e) => e.key === key)?.variable);
// A new install's cloud names are rt-*: an existing deployment keeps the ones its project holds, one with no project none. #609 #662
// A product with no tests keeps no nightly job's name. #872
const NIGHTLY_JOBS = Object.freeze(['coverageJob', 'trainJob']);
const CLOUD_KEPT = /** @type {[string, KeptValue][]} */ ([
  [variableOf('runnerRepository'), (/** @type {Machine} */ m) => (m.cloudOff ? null : OLD_CLOUD_NAMES.runnerRepository)],
  ...(/** @type {(keyof typeof CLOUD_JOBS)[]} */ (Object.keys(CLOUD_JOBS))).map((job) => [variableOf(job), (/** @type {Machine} */ m) => (m.cloudOff || (m.noTests && NIGHTLY_JOBS.includes(job)) ? null : oldCloudJob(m.deployment, job))]),
]);

// Unset now reads none: an installation that left them unset keeps the folders it read. #592
// The machine's folders take their rt-* names, a link left at each old one, and the wizard's push command follows. #494
// A RATIO_* switch a machine's file sets takes its RT_* name. #608
const RELEASE_0_7_18 = { version: '0.7.18', settings: { renamed: SWITCHES.map((s) => /** @type {[string, string]} */ ([oldSwitchName(s), switchName(s)])), removed: [], kept: /** @type {[string, KeptValue][]} */ ([['RT_MIGRATIONS_DIR', OLD_DATABASE.migrationsDir], ['RT_FUNCTIONS_DIR', OLD_DATABASE.functionsDir], ...CLOUD_KEPT]) }, machine: ['machine-names'] };

// RT_SYSTEM_NAME's old meaning, the system's published name, would title a deployment's pushes with it; any other name stays. #682
const RELEASE_0_7_19 = { version: '0.7.19', settings: { renamed: [], removed: [], values: /** @type {SettingsChange['values']} */ ([[variableOf('systemName'), (v) => (v === OLD_SYSTEM_NAME ? REMOVE : null)]]) }, machine: [] };

// The label every train and issue is found by, written where unset read the core's fallback, before 0.8.0 removes it. #796
export const LABEL_BRIDGE = '0.7.21';
const LABEL = 'RT_PRODUCT_LABEL';
const RELEASE_0_7_21 = { version: LABEL_BRIDGE, settings: { renamed: [], removed: [], kept: /** @type {[string, KeptValue][]} */ ([[LABEL, (m) => m.productLabel ?? null]]) }, machine: [] };

// The first deployment of the repository #1085's hand baseline was measured on, the one whose journal rows it read. #923
const baselineRepo = (/** @type {Machine} */ m) => (m.deployment == null && measuredOn(m.repo) ? /** @type {string} */ (m.repo) : null);
const RELEASE_0_7_23 = { version: '0.7.23', settings: { renamed: [], removed: [], wanted: /** @type {[string, KeptValue][]} */ ([[variableOf('railgunBaselineRepo'), baselineRepo]]) }, machine: [] };

// The tw this system linked takes the release's copy (#1184's -u); a person's own tw, or none, stays as it is. #1217
const RELEASE_0_7_29 = { version: '0.7.29', settings: { renamed: [], removed: [] }, machine: ['tw-refresh'] };

// Every machine that reads a cloud journal pulls it every 5 minutes, one entry per dataset; a local journal takes none. #1340
const RELEASE_0_7_34 = { version: '0.7.34', settings: { renamed: [], removed: [] }, machine: ['journal-pull'] };

// The product names itself once, in git; a machine's own name stays its override. #1415
export const NAME_BRIDGE = '0.7.35';
const SYSTEM_NAME_KEY = variableOf('systemName');
const RELEASE_0_7_35 = { version: NAME_BRIDGE, settings: { renamed: [], removed: [], moved: [SYSTEM_NAME_KEY] }, machine: [] };

// The factory's hand-set line of #1546 goes once the product file says the same; any other value stays its own. #1567
export const CAR_REVIEWERS_LINE = /** @type {[string, string]} */ ([variableOf('carReviewers'), 'sonnet,codex']);
const RELEASE_0_7_37 = { version: '0.7.37', settings: { renamed: [], removed: [], dropped: [CAR_REVIEWERS_LINE] }, machine: [] };

// The ledger's records written before #1780 keep their neighbours' values: redacted once. #1780
const RELEASE_0_7_45 = { version: '0.7.45', settings: { renamed: [], removed: [] }, machine: ['history-redact'] };

// The push guard in the primary checkout, as the wizard now installs it; a hook it cannot keep running stays, its line said. #1870
const RELEASE_0_7_46 = { version: '0.7.46', settings: { renamed: [], removed: [] }, machine: ['push-guard'] };

// What an existing installation read with these names unset, written before 0.8.0's cars read them; an explicit value stays. #2001
const RELEASE_0_8_0 = {
  version: '0.8.0',
  settings: {
    renamed: [],
    removed: [],
    kept: /** @type {[string, KeptValue][]} */ ([
      [variableOf('systemRepo'), NONE],
      [variableOf('worktreePrefix'), (m) => m.prefix ?? null],
      [variableOf('billingExport'), (m) => m.billing ?? null],
    ]),
    wanted: /** @type {[string, KeptValue][]} */ ([[variableOf('owners'), (m) => m.owners ?? null]]),
  },
  machine: [],
};

// The releases leave the factory for the public source: a copy recorded from the factory and its plugin's marketplace follow, once. #1969
// The public source's name then, literal: a rollback across 0.8.0 matches the exact name the move left. #2197
const SOURCE_0_8_0 = { version: '0.8.0', settings: { renamed: [], removed: [] }, machine: [], source: /** @type {[string, string]} */ ([FACTORY_REPO, 'omicron-soft/rational-trains-adlc']) };

// The Factory Center hub as the machine's service from a dispatcher worktree, after every other machine step; a hand-made unit stopped, its file kept. #2011
const HUB_0_8_0 = { version: '0.8.0', settings: { renamed: [], removed: [] }, machine: ['factory-hub'] };

// The hub's service laid where the 0.8.0 hub step was recorded applied with none and neither its record nor its unit is here. #2374
const HUB_REPAIR_0_8_5 = { version: '0.8.5', settings: { renamed: [], removed: [] }, machine: ['factory-hub-repair'], retry: true };

// The dispatcher's worktree locked against removal on a machine installed before --install locked it; its schedule only read. #2094
const LOCK_0_8_1 = { version: '0.8.1', settings: { renamed: [], removed: [] }, machine: ['dispatcher-lock'] };

// The tw this system linked takes the schedule's one reader beside it, and the release's tw that runs it. #2127
const TW_0_8_1 = { version: '0.8.1', settings: { renamed: [], removed: [] }, machine: ['tw-refresh'] };

// The public source moved to its own owner: a copy and its marketplace on the old name follow, once; RT_SYSTEM_REPO is never read here. #2197
const SOURCE_0_8_3 = { version: '0.8.3', settings: { renamed: [], removed: [] }, machine: [], source: /** @type {[string, string]} */ ([OLD_PUBLIC_SOURCES[0], PUBLIC_SOURCE]) };

// The team's keys the product file may set from now on: no value moves forward, an operator moves one by a pull request. #2158
export const LEVELS_BRIDGE = '0.8.4';
const OPENED_0_8_4 = Object.freeze(['RT_GCP_PROJECT', 'RT_DATASET', 'RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_BOARD_NUMBER', 'RT_BOARD_TEMPLATE', 'RT_SUPABASE_DEV', 'RT_SUPABASE_PROD', 'DISPATCH_CONDUCTOR_MODEL', 'DISPATCH_CONDUCTOR_EFFORT', 'DISPATCH_SUBAGENT_MODEL', 'DISPATCH_DEVELOPER_EFFORT', 'DISPATCH_IDLE_MINUTES', 'DISPATCH_STALLED_MINUTES', 'DISPATCH_NUDGE_MINUTES', 'DISPATCH_PROMPT_MINUTES', 'DISPATCH_REFUSAL_PUSH_AFTER', 'RT_HEALTH_CLEAR_READS', 'RT_HEALTH_RETELL_HOURS', 'DISPATCH_LOOP_MINUTES', 'GATE_RESERVE_PCT', 'GATE_WEEKLY_RESERVE_PCT', 'GATE_LEASE_TTL_MIN', 'GATE_UNREADABLE_PUSH_MIN', 'GH_LIMIT_WAIT_MIN', 'REVIEW_MODEL', 'REVIEW_TIMEOUT_SECONDS', 'RT_GEMINI_TIMEOUT_SECONDS', 'RT_TOOLLESS_MAX_PROMPT_TOKENS', 'RT_AGY_MODEL', 'RT_AGY_EFFORT', 'RT_SONNET_MODEL', 'RT_SONNET_TIMEOUT_SECONDS', 'RT_DEEPSEEK_MODEL', 'RT_DEEPSEEK_TIMEOUT_SECONDS', 'RT_DEEPSEEK_EFFORT', 'RT_KIMI_MODEL', 'RT_KIMI_TIMEOUT_SECONDS', 'RT_KIMI_EFFORT', 'RT_MARKET_PANEL_MODEL', 'RT_MARKET_SYNTHESIS_MODEL', 'RT_MARKET_LOCATION', 'RT_MARKET_PARALLEL', 'RT_MARKET_TIMEOUT_SECONDS', 'RT_MARKET_MAX_TEXT_CHARS', 'RT_STATIC_LIMIT_MS', 'RT_GCP_REGION', 'VITEST_WORKERS', 'RT_QUALITY_HISTORY', 'RT_TELEMETRY_URL', 'RT_TODO_LIST']);
const LEVELS_0_8_4 = { version: LEVELS_BRIDGE, settings: { renamed: [], removed: [], opened: [...OPENED_0_8_4] }, machine: [] };

// The push guard's hook rewritten to find its kept hook beside itself, so a checkout moved since its install keeps its own checks. #2163
const GUARD_0_8_4 = { version: '0.8.4', settings: { renamed: [], removed: [] }, machine: ['push-guard'] };

// RT_LOCAL_RUNNER=image,host, which no loader before 0.8.6 takes: a rollback below it writes image there, whose older meaning
// falls back to the host by itself, and the update back restores it where the operator left that line as the bridge wrote it. #2168
export const RUNNER_BRIDGE = '0.8.6';
const RUNNER_0_8_6 = { version: RUNNER_BRIDGE, settings: { renamed: [], removed: [], bridged: /** @type {[string, string, string][]} */ ([['RT_LOCAL_RUNNER', 'image,host', 'image']]) }, machine: [] };

// The nightly schedule installed here, Cloud Scheduler's jobs or the crontab line, rewritten for the test executor. #2237
const NIGHTLY_0_8_6 = { version: '0.8.6', settings: { renamed: [], removed: [] }, machine: ['nightly-schedule'] };

// Each named deployment's tick moved off the shared 4-59/20 to its own minute, crontab or launchd. #2260
const TICK_0_8_7 = { version: '0.8.7', settings: { renamed: [], removed: [] }, machine: ['tick-minute'] };

// Each deployment's journal pull recorded with its RT_JOURNAL_PULL_MIN, its dataset's one entry laid at the shortest; the tick's and the nightly's lines left alone. #2261
const PULL_0_8_7 = { version: '0.8.7', settings: { renamed: [], removed: [] }, machine: ['journal-pull'] };

// The tw this system linked, and the schedule's reader beside it, read a line that runs the launcher. #2748
const TW_0_8_11 = { version: '0.8.11', settings: { renamed: [], removed: [] }, machine: ['tw-refresh'] };

// The nightly bodies saved in Cloud Scheduler written again: from here on they lay the release a product's pin names. #2757
const NIGHTLY_0_8_11 = { version: '0.8.11', settings: { renamed: [], removed: [] }, machine: ['nightly-schedule'] };

/** @type {readonly Migration[]} */
export const MIGRATIONS = Object.freeze([RELEASE_0_7_18, RELEASE_0_7_19, RELEASE_0_7_21, RELEASE_0_7_23, RELEASE_0_7_29, RELEASE_0_7_34, RELEASE_0_7_35, RELEASE_0_7_37, RELEASE_0_7_45, RELEASE_0_7_46, RELEASE_0_8_0, SOURCE_0_8_0, HUB_0_8_0, LOCK_0_8_1, TW_0_8_1, SOURCE_0_8_3, LEVELS_0_8_4, GUARD_0_8_4, HUB_REPAIR_0_8_5, RUNNER_0_8_6, NIGHTLY_0_8_6, TICK_0_8_7, PULL_0_8_7, TW_0_8_11, NIGHTLY_0_8_11]);

const SETTING = /^(\s*(?:export\s+)?([A-Za-z_]\w*)\s*=)/;
const HIDDEN = '…';
const HASHED = /^#… [0-9a-f]{16}$/;
const SECRETS = new Set(REGISTRY.filter((e) => e.secret).flatMap((e) => [e.variable, ...(e.was ? [e.was] : [])]));

/** #1780: a row as a record's context, never its value: a setting by its name, a blank row as it is, any other by its hash. @param {string} raw */
export function contextOf(raw) {
  const setting = SETTING.exec(raw)?.[1];
  if (setting) return `${setting}${HIDDEN}`;
  return !raw.trim() || HASHED.test(raw) ? raw : `#${HIDDEN} ${createHash('sha256').update(raw).digest('hex').slice(0, 16)}`;
}

/** @param {string} raw @returns {string[]} */
const secretIn = (raw) => {
  const name = SETTING.exec(raw)?.[2];
  return name && SECRETS.has(name) ? [name] : [];
};

/**
 * #1780: a record as the ledger keeps it; a secret's own rows by name too, which no restore writes back. Run again, the same.
 * @template {Edit} T @param {T} r @returns {T}
 */
export function redact(r) {
  const own = (/** @type {string} */ raw) => (secretIn(raw).length ? contextOf(raw) : raw);
  const near = (/** @type {string | null} */ raw) => (raw === null ? null : contextOf(raw));
  const redacted = [...new Set([...(r.redacted ?? []), ...[...r.before, ...r.after].flatMap(secretIn)])];
  return { ...r, before: r.before.map(own), after: r.after.map(own), above: near(r.above), below: near(r.below), ...(redacted.length ? { redacted } : {}) };
}

/** The names whose product-file values a machine file's lines are compared with. @param {readonly Migration[]} entries */
export const projectNames = (entries) => entries.flatMap((e) => [...(e.settings.moved ?? []), ...(e.settings.dropped ?? []).map(([name]) => name)]);
/** Every deployment's on this machine (localFilesOf): a moved name is neither read from it nor taken out of it. */
export const SHARED_FILE = 'notify.env';

const REF_SOURCES = Object.freeze(['github', 'git']);

/**
 * #838, every update's settings step: a registered product's marketplace pinned at `v<version>`, its `autoUpdate: true`
 * taken out, every other key kept; null: nothing to change.
 * @param {Record<string, any> | null} value @param {import('../train/setup/plugin-settings.mjs').Catalog} cat @param {string} version
 * @returns {{ value: Record<string, any> | null, line: string } | null} value null: left as it is, the line says why
 */
export function pinPlugin(value, cat, version) {
  if (!value || !registered(value, cat)) return null;
  const entry = value.extraKnownMarketplaces[cat.marketplace];
  const kind = entry.source?.source;
  if (!REF_SOURCES.includes(kind)) return { value: null, line: `${cat.marketplace}'s source ${JSON.stringify(kind ?? null)} takes no ref, so it is left unpinned` };
  const ref = pinRef(version);
  const auto = entry.autoUpdate === true;
  if (entry.source.ref === ref && !auto) return null;
  const next = { ...entry, source: { ...entry.source, ref } };
  if (auto) delete next.autoUpdate;
  return { value: { ...value, extraKnownMarketplaces: { ...value.extraKnownMarketplaces, [cat.marketplace]: next } }, line: `${cat.marketplace} pinned at ${ref}${entry.source.ref ? ` (was ${entry.source.ref})` : ''}${auto ? ', its autoUpdate taken out' : ''}` };
}

/**
 * #1969: the source moves an update from `from` to `to` crosses, [was, now] in the order they apply: a rollback's are the
 * entries' own undone, newest first. @param {string} from @param {string} to @param {readonly Migration[]} [list] @returns {[string, string][]}
 */
export function sourceMoves(from, to, list = MIGRATIONS) {
  const down = compareVersions(to, from) < 0;
  return (down ? due(to, from, list).reverse() : due(from, to, list)).flatMap((e) => (e.source ? [/** @type {[string, string]} */ (down ? [e.source[1], e.source[0]] : [...e.source])] : []));
}

/** #1969: where `source` stands once `moves` apply; any other repository stays. @param {string} source @param {[string, string][]} moves */
export const movedSource = (source, moves) => moves.reduce((at, [was, now]) => (at.toLowerCase() === was.toLowerCase() ? now : at), source);

/**
 * #1969: a registered marketplace on GitHub moved along `moves`, its ref and every other key kept; null: nothing to change.
 * @param {Record<string, any> | null} value @param {import('../train/setup/plugin-settings.mjs').Catalog} cat @param {[string, string][]} moves
 * @returns {{ value: Record<string, any>, line: string } | null}
 */
function moveMarketplace(value, cat, moves) {
  if (!value || !registered(value, cat)) return null;
  const entry = value.extraKnownMarketplaces[cat.marketplace];
  const repo = entry.source?.source === 'github' && typeof entry.source.repo === 'string' ? entry.source.repo : null;
  const now = repo && movedSource(repo, moves);
  if (!repo || !now || now === repo) return null;
  return { value: { ...value, extraKnownMarketplaces: { ...value.extraKnownMarketplaces, [cat.marketplace]: { ...entry, source: { ...entry.source, repo: now } } } }, line: `${cat.marketplace} moved to ${now} (was ${repo})` };
}

/** The files that name a release's source, each with its line. */
const SOURCE_LINES = Object.freeze({ [COPY_FILE]: /^(source )(\S+)$/m, [PIN_FILE]: /^(RT_PIN_SOURCE=)(\S+)$/m });

/** #1969: a file's text with its source line moved along `moves`, every other line kept; null: nothing to change. @param {string} text @param {RegExp} line @param {[string, string][]} moves */
function moveLine(text, line, moves) {
  const was = line.exec(text)?.[2];
  const now = was && movedSource(was, moves);
  return !was || !now || now === was ? null : { text: text.replace(line, (_, opens) => `${opens}${now}`), line: `its source moved to ${now} (was ${was})` };
}

/**
 * #1969: the copy's record, the pin and the plugin's marketplace under `root` moved along `moves`; the files it wrote and a line each.
 * @param {string} root @param {[string, string][]} moves @returns {{ files: string[], steps: string[] }}
 */
export function moveSources(root, moves) {
  /** @type {{ files: string[], steps: string[] }} */
  const out = { files: [], steps: [] };
  if (!moves.length) return out;
  for (const [name, line] of Object.entries(SOURCE_LINES)) {
    const file = path.join(root, name);
    const moved = fs.existsSync(file) ? moveLine(fs.readFileSync(file, 'utf8'), line, moves) : null;
    if (!moved) continue;
    fs.writeFileSync(file, moved.text);
    out.files.push(name);
    out.steps.push(`${name}: ${moved.line}`);
  }
  let value = null;
  try {
    value = readClaudeSettings(root);
  } catch {
    // An unreadable settings file is the pin's line already (pinSettings), and stays as it is.
  }
  const settings = moveMarketplace(value, catalog(), moves);
  if (settings) {
    writeClaudeSettings(root, settings.value);
    out.files.push(CLAUDE_SETTINGS);
    out.steps.push(`${CLAUDE_SETTINGS}: ${settings.line}`);
  }
  return out;
}

/**
 * #2139: a rollback below SESSIONS_RULE_SINCE takes the session rules' pointer out of AGENTS.md, or the file its link names,
 * before the older release runs: that release neither reads nor lays it. Every other line, and the link, stays; a file the
 * product's git ignores is its own. `copyOnly`: under RT_COPY_UPDATE_RELEASE=none the older release's queue guards the PR, and
 * it takes no entry file a rollback changes, so the line stays and the step says so. @param {string} root
 * @param {{ from: string, to: string, ignores: (paths: string[]) => string[], copyOnly?: () => boolean }} o @returns {{ files: string[], steps: string[] }}
 */
export function sessionsBack(root, { from, to, ignores, copyOnly = () => false }) {
  const file = path.join(root, 'AGENTS.md');
  if (compareVersions(from, SESSIONS_RULE_SINCE) < 0 || compareVersions(to, SESSIONS_RULE_SINCE) >= 0 || !fs.existsSync(file)) return { files: [], steps: [] };
  const written = path.relative(fs.realpathSync(root), fs.realpathSync(file)).split(path.sep).join('/');
  const text = written.startsWith('../') || ignores([written]).length ? null : withoutSessionsPointer(fs.readFileSync(file, 'utf8'));
  if (text == null) return { files: [], steps: [] };
  if (copyOnly()) return { files: [], steps: [`${written}: the session rules' pointer kept, since ${to}'s queue takes no change to it under RT_COPY_UPDATE_RELEASE=none: take the line out by hand once the rollback has merged`] };
  fs.writeFileSync(file, text);
  return { files: [written], steps: [`${written}: the session rules' pointer taken out, which ${to} neither reads nor lays`] };
}

export const LEDGER = 'update-migrations.json';

/** @param {string} from @param {string} to @param {readonly Migration[]} [list] @returns {Migration[]} from < version ≤ to, oldest first */
export const due = (from, to, list = MIGRATIONS) =>
  list.filter((m) => compareVersions(m.version, from) > 0 && compareVersions(m.version, to) <= 0).sort((a, b) => compareVersions(a.version, b.version));

/** #2217: the machine steps a run left open, in a file beside the ledger: an older controller's ledger write keeps only the fields it knows. @param {string} ledger */
const leftFile = (ledger) => ledger.replace(/\.json$/, '.left.json');

/** @param {string} ledger @returns {Record<string, string>} */
export function readLeft(ledger) {
  try {
    return objectOf(JSON.parse(fs.readFileSync(leftFile(ledger), 'utf8'))) ?? {};
  } catch {
    return {};
  }
}

/** A step left open, or closed once applied; nothing is written for a step never left. @param {string} ledger @param {string} key @param {boolean} open */
export function keepLeft(ledger, key, open) {
  const all = readLeft(ledger);
  if (!open && !(key in all)) return;
  if (open) all[key] = new Date().toISOString();
  else delete all[key];
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const tmp = `${leftFile(ledger)}.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(all)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, leftFile(ledger));
}

/**
 * #2217: the machine steps a run left open (`readLeft`: the hub's with no user bus), from releases at or below `from`,
 * for a run up to `to` to select again, each once: its range never closes them. #2374: a `retry` entry's steps not in
 * `applied` too, left file or none. @param {{ from: string, to: string }} range
 * @param {Record<string, string>} left @param {readonly Migration[]} [list] @param {Record<string, string>} [applied] @returns {Migration[]}
 */
export const reopened = ({ from, to }, left, list = MIGRATIONS, applied = {}) =>
  compareVersions(from, to) > 0
    ? []
    : list.flatMap((m) => {
        const machine = m.machine.filter((id) => left[`${m.version} machine ${id}`] || (m.retry && !applied[`${m.version} machine ${id}`]));
        return compareVersions(m.version, from) <= 0 && machine.length ? [{ version: m.version, settings: { renamed: [], removed: [] }, machine }] : [];
      });

/** A file's lines a migration reads: a rational-trains.env's above its project part. @param {string} text @param {string} file */
export function machineLines(text, file) {
  const section = path.basename(file) === ENV_FILE ? text.split('\n').findIndex((raw) => PROJECT_SECTION.test(raw.trim())) : -1;
  return parseEnvLines(text, file, { quote: false }).filter((l) => section < 0 || l.line <= section);
}

/** @param {[string, KeptValue][]} kept @param {[string, KeptValue][]} wanted @returns {[string, KeptValue, string][]} */
const writesOf = (kept, wanted) => [...kept.map(([n, v]) => /** @type {[string, KeptValue, string]} */ ([n, v, 'unset, it read that until now'])), ...wanted.map(([n, v]) => /** @type {[string, KeptValue, string]} */ ([n, v, 'unset, a value this deployment needs']))];

/** @typedef {Map<number, { raw: string | null, name: string }>} Edits  by line; raw null: the line goes */
/** @typedef {{ name: string, value: string, line: number }[]} Lines */

/** `values` rewrites a machine file's lines alone. @template T @param {string} file @param {T[]} list */
const machineOnly = (file, list) => (path.basename(file) === PRODUCT_FILE ? [] : list);

/**
 * #2168: each line a rollback's value bridge wrote, and nobody changed since, back to the value; a machine file's alone.
 * @param {{ lines: Lines, rows: string[], file: string, bridged?: [string, string, string][], edits: Edits, changed: string[] }} o
 */
function unbridge({ lines, rows, file, bridged, edits, changed }) {
  for (const [name, value, older] of machineOnly(file, bridged ?? [])) {
    for (const l of lines.filter((x) => x.name === name && x.value === older && !edits.has(x.line))) {
      const head = SETTING.exec(rows[l.line - 1])?.[1];
      if (!head || rows[l.line - 1].slice(head.length) !== `${older}  ${bridgeMark(value)}`) continue;
      edits.set(l.line, { raw: `${head}${value}`, name });
      changed.push(`${name} → ${value}: a rollback's bridge wrote ${older} here`);
    }
  }
}

/**
 * #1415: a machine file's lines of each moved name out, where its last reads the product file's value; notify.env keeps its own.
 * @param {{ lines: Lines, file: string, moved?: string[], project?: Record<string, string>, edits: Edits, changed: string[] }} o
 */
function dropMoved({ lines, file, moved = [], project = {}, edits, changed }) {
  if ([PRODUCT_FILE, SHARED_FILE].includes(path.basename(file))) return;
  for (const name of moved) {
    const set = lines.filter((l) => l.name === name);
    if (!project[name] || set.at(-1)?.value !== project[name]) continue;
    for (const l of set.filter((x) => !edits.has(x.line))) edits.set(l.line, { raw: null, name });
    changed.push(`${name} removed: ${PRODUCT_FILE} sets the same value`);
  }
}

/** #1567: the dropped names whose last line here and the product file both read the entry's value. @param {Lines} lines @param {[string, string][]} [dropped] @param {Record<string, string>} [project] */
const droppedHere = (lines, dropped = [], project = {}) => dropped.filter(([name, value]) => project[name] === value && lines.findLast((l) => l.name === name)?.value === value).map(([name]) => name);

/**
 * #1415: each moved name the product file leaves unset, written from its local value.
 * @param {{ lines: Lines, file: string, moved?: string[], local?: Record<string, string>, edits: Edits, changed: string[], added: { raw: string, name: string }[] }} o
 */
function writeMoved({ lines, file, moved = [], local = {}, edits, changed, added }) {
  if (path.basename(file) !== PRODUCT_FILE) return;
  for (const name of moved) {
    const set = lines.filter((l) => l.name === name);
    const raw = set.at(-1)?.value || !local[name] ? null : lineFor(name, local[name]);
    if (!raw) continue;
    for (const l of set) edits.set(l.line, { raw: null, name });
    added.push({ raw, name });
    changed.push(`${name}=${local[name]} written: unset, the local level set it until now`);
  }
}

const BARE = /^[\w.,:/@%+=-]+$/;
/** `NAME=value` as a shell and parseEnvLines read it alike: bare, '…' or "…"; null where no form does. @param {string} name @param {string} value */
function lineFor(name, value) {
  const reads = (/** @type {string} */ raw) => {
    try {
      return parseEnvLines(raw, PRODUCT_FILE, { quote: false })[0]?.value === value;
    } catch {
      return false;
    }
  };
  const forms = [BARE.test(value) ? value : null, `'${value}'`, /["$`\\]/.test(value) ? null : `"${value}"`];
  return forms.flatMap((v) => (v == null ? [] : [`${name}=${v}`])).find(reads) ?? null;
}

/**
 * Each moved name's local value as the due entries before its own leave it (0.7.19 takes out the old display name), for the
 * product file's Machine.local. @param {readonly Migration[]} entries oldest first @param {(name: string) => string | null} read
 * @returns {Record<string, string>}
 */
export function movedValues(entries, read) {
  /** @type {Record<string, string>} */
  const out = {};
  entries.forEach((e, i) => {
    for (const name of e.settings.moved ?? []) {
      let value = read(name);
      for (const [n, to] of entries.slice(0, i).flatMap((x) => x.settings.values ?? [])) {
        const next = n === name && value != null ? to(value) : null;
        value = next === REMOVE ? null : (next ?? value);
      }
      if (value) out[name] = value;
    }
  });
  return out;
}

/**
 * #1415 G1, #2158: what a rollback from `from` to `to` takes out of the product file before the older loader runs, each entry it
 * rolls back that let the project level set a name (moved, opened), newest first; none forward. @param {string} from @param {string} to
 * @param {readonly Migration[]} [list] @returns {{ version: string, names: string[] }[]}
 */
export const rollbackBridges = (from, to, list = MIGRATIONS) =>
  (compareVersions(to, from) < 0 ? due(to, from, list).reverse() : []).flatMap((e) => ((names) => (names.length ? [{ version: e.version, names }] : []))([...(e.settings.moved ?? []), ...(e.settings.opened ?? [])]));

/** #2168: what a value bridge leaves on the line it wrote, read by the update back. @param {string} value */
const bridgeMark = (value) => `# rollback bridge: ${value} until the update back`;

/**
 * #2168: the values a rollback from `from` to `to` writes over in the machine's files, each of an entry it rolls back that
 * brought one its older loader refuses, newest first; none forward. @param {string} from @param {string} to
 * @param {readonly Migration[]} [list] @returns {{ version: string, name: string, value: string, older: string }[]}
 */
export const valueBridges = (from, to, list = MIGRATIONS) =>
  (compareVersions(to, from) < 0 ? due(to, from, list).reverse() : []).flatMap((e) => (e.settings.bridged ?? []).map(([name, value, older]) => ({ version: e.version, name, value, older })));

/**
 * #2168: a machine file's lines that read a bridged value, written with the older one and marked; null where none does. The
 * product file is never one: a bridged name is a machine's.
 * @param {string} text @param {string} file @param {ReturnType<typeof valueBridges>} bridges @returns {{ text: string, changed: string[] } | null}
 */
export function bridgedDown(text, file, bridges) {
  if (path.basename(file) === PRODUCT_FILE) return null;
  const rows = text.split('\n');
  /** @type {string[]} */
  const changed = [];
  for (const l of machineLines(text, file)) {
    const b = bridges.find((x) => x.name === l.name && x.value === l.value);
    const head = b && SETTING.exec(rows[l.line - 1])?.[1];
    if (!b || !head) continue;
    rows[l.line - 1] = `${head}${b.older}  ${bridgeMark(b.value)}`;
    changed.push(`${l.name}=${b.older} in place of ${b.value}, line ${l.line}, marked: the update to ${b.version} writes ${b.value} back`);
  }
  return changed.length ? { text: rows.join('\n'), changed } : null;
}

/**
 * #2168: why a rollback to `to` stops before anything is changed, an environment that sets a bridged value its older loader
 * refuses, which no file of the machine's can bridge; null where none does. @param {NodeJS.ProcessEnv} env
 * @param {ReturnType<typeof valueBridges>} bridges @param {string} to @returns {string | null}
 */
export function bridgeRefusal(env, bridges, to) {
  const b = bridges.find((x) => env[x.name]?.trim() === x.value);
  return b ? `${b.name}=${b.value} is set in the environment, and v${to}'s loader refuses it: unset it, or set ${b.name}=${b.older}, which v${to} reads, then run the rollback again; nothing was changed` : null;
}

/**
 * #1415 G1, #2158: the product file's lines of `names` out, which an older loader refuses there, the value each sets, its
 * last line's, and the names it found. @param {string} text @param {string} file @param {readonly string[]} names
 */
export function namesOut(text, file, names) {
  const lines = machineLines(text, file).filter((l) => names.includes(l.name));
  const gone = new Set(lines.map((l) => l.line));
  const values = Object.fromEntries(names.flatMap((n) => ((v) => (v ? [[n, v]] : []))(lines.findLast((l) => l.name === n)?.value)));
  return { text: text.split('\n').filter((_, i) => !gone.has(i + 1)).join('\n'), values, found: [...new Set(lines.map((l) => l.name))] };
}

/**
 * #1415 G1, #2158: the env file's text with each of `values` above its project part, where neither it nor another file of the
 * local level sets the name, so an override and every other line stay; null where nothing is written.
 * @param {string} text @param {string} file @param {{ file: string, text: string }[]} others @param {Record<string, string>} values
 * @returns {{ text: string, written: string[] } | null}
 */
export function namesIn(text, file, others, values) {
  // As the loader reads a file: its last line of a name wins, and only then is an empty value an unset one.
  const set = new Set([{ file, text }, ...others].flatMap((f) => [...new Map(machineLines(f.text, f.file).map((l) => [l.name, l.value]))].flatMap(([name, value]) => (value ? [name] : []))));
  const due = Object.entries(values).flatMap(([name, value]) => ((raw) => (raw ? [{ said: `${name}=${value}`, raw }] : []))(set.has(name) ? null : lineFor(name, value)));
  if (!due.length) return null;
  const rows = text.split('\n');
  const section = rows.findIndex((r) => PROJECT_SECTION.test(r.trim()));
  rows.splice(section >= 0 ? section : rows.at(-1) === '' ? rows.length - 1 : rows.length, 0, ...due.map((d) => d.raw));
  return { text: rows.join('\n'), written: due.map((d) => d.said) };
}

/**
 * Lines outside a rational-trains.env's project part are rewritten; every other byte is kept.
 * @param {string} text @param {string} file @param {SettingsChange} change @param {Partial<Machine>} [machine] a kept value's
 * @returns {{ text: string, changed: string[], edits: Edit[] }}
 */
export function migrateText(text, file, change, machine = {}) {
  const { renamed, removed, kept = [], wanted = [], values = [] } = change;
  const { deployment = null, cloudOff = false, productLabel = null, noTests = false, repo = null, billing, owners, prefix } = machine;
  const rows = text.split('\n');
  const lines = machineLines(text, file);
  const last = (/** @type {string} */ name) => lines.findLast((l) => l.name === name);
  /** @type {Edits} */
  const edits = new Map();
  /** @type {string[]} */
  const changed = [];
  for (const [old, now] of renamed) {
    const [was, is] = [last(old), last(now)];
    if (!was) continue;
    if (is && is.value !== was.value) throw new ConfigError(`${file}, lines ${is.line} and ${was.line}: ${now} and ${old}, its old name, are both set, to different values: keep ${now} alone, then run the update again`, now);
    for (const l of lines.filter((x) => x.name === old)) edits.set(l.line, { raw: is ? null : rows[l.line - 1].replace(/^(\s*(?:export\s+)?)\w+/, `$1${now}`), name: now });
    changed.push(`${old} → ${now}`);
  }
  for (const name of removed.filter(last)) {
    for (const l of lines.filter((x) => x.name === name)) edits.set(l.line, { raw: null, name });
    changed.push(`${name} removed`);
  }
  for (const [name, to] of machineOnly(file, values)) {
    for (const l of lines.filter((x) => x.name === name && !edits.has(x.line))) {
      const next = to(l.value);
      if (next == null || next === l.value) continue;
      if (next === REMOVE) {
        edits.set(l.line, { raw: null, name });
        changed.push(`${name} removed: a value it no longer means`);
        continue;
      }
      const raw = rows[l.line - 1];
      const at = raw.lastIndexOf(l.value);
      if (at < 0) continue;
      edits.set(l.line, { raw: `${raw.slice(0, at)}${next}${raw.slice(at + l.value.length)}`, name });
      changed.push(`${name} → ${next}`);
    }
  }
  unbridge({ lines, rows, file, bridged: change.bridged, edits, changed });
  dropMoved({ lines, file, moved: change.moved, project: machine.project, edits, changed });
  dropMoved({ lines, file, moved: droppedHere(lines, change.dropped, machine.project), project: machine.project, edits, changed });
  /** @type {{ raw: string, name: string }[]} */
  const added = [];
  for (const [name, given, why] of path.basename(file) === PRODUCT_FILE ? writesOf(kept, wanted) : []) {
    if (last(name)?.value) continue;
    const value = typeof given === 'function' ? given({ deployment, cloudOff, productLabel, noTests, repo, billing, owners, prefix }) : given;
    if (value == null) continue;
    for (const l of lines.filter((x) => x.name === name)) edits.set(l.line, { raw: null, name });
    added.push({ raw: `${name}=${value}`, name });
    changed.push(`${name}=${value} written: ${why}`);
  }
  writeMoved({ lines, file, moved: change.moved, local: machine.local, edits, changed, added });
  const out = rows.flatMap((raw, i) => {
    const edit = edits.get(i + 1);
    return edit === undefined ? [raw] : edit.raw === null ? [] : [edit.raw];
  });
  if (added.length && out.at(-1) === '') out.pop();
  const names = new Map(lines.map((l) => [l.line, l.name]));
  return { text: added.length ? `${[...out, ...added.map((a) => a.raw)].join('\n')}\n` : out.join('\n'), changed, edits: editsOf(stepsOf(rows, edits, added, names)) };
}

/** @typedef {{ was: string | null, raw: string | null, keys: (string | undefined)[], key: string | null, same: boolean }} Step  a row before and after, null where there is none */

/**
 * The rows migrateText wrote, in order, each with the row it replaced, its key and whether it is unchanged. #952 G10
 * @param {string[]} rows @param {Map<number, { raw: string | null, name: string }>} edits @param {{ raw: string, name: string }[]} added
 * @param {Map<number, string>} names a row's key, by its line @returns {Step[]}
 */
function stepsOf(rows, edits, added, names) {
  /** @type {Step[]} */
  const steps = rows.map((raw, i) => {
    const e = edits.get(i + 1);
    const was = names.get(i + 1);
    return e ? { was: raw, raw: e.raw, keys: [was, e.name], key: e.raw === null ? null : e.name, same: false } : { was: raw, raw, keys: [], key: was ?? null, same: true };
  });
  const end = steps.findLastIndex((s) => s.raw !== null);
  const inserted = added.map((a) => ({ was: null, raw: a.raw, keys: [a.name], key: a.name, same: false }));
  const blank = { was: null, raw: '', keys: [], key: null, same: false };
  // A text with no row left still reads as one empty row.
  if (!added.length) return end < 0 ? [...steps, blank] : steps;
  if (end >= 0 && steps[end].same && steps[end].raw === '') steps.splice(end, 0, ...inserted);
  else steps.push(...inserted, blank);
  return steps;
}

/** Each run of changed steps between two unchanged ones, as one edit. @param {Step[]} steps @returns {Edit[]} */
function editsOf(steps) {
  const written = steps.filter((s) => s.raw !== null);
  /** @type {Edit[]} */
  const out = [];
  for (let i = 0, line = 0; i < steps.length; ) {
    let j = i;
    while (j < steps.length && !steps[j].same) j += 1;
    if (j === i) {
      [i, line] = [i + 1, line + 1];
      continue;
    }
    const run = steps.slice(i, j);
    const after = run.flatMap((s) => (s.raw === null ? [] : [s.raw]));
    const keys = [...new Set(run.flatMap((s) => s.keys).filter((k) => k !== undefined))];
    const kept = written.filter((s, n) => (n < line || n >= line + after.length) && s.key !== null && keys.includes(s.key)).length;
    out.push({ names: keys, line: line + 1, before: run.flatMap((s) => (s.was === null ? [] : [s.was])), after, above: steps[i - 1]?.raw ?? null, below: steps[j]?.raw ?? null, kept });
    [i, line] = [j, line + after.length];
  }
  return out;
}

/** @param {string} text @param {string} file @returns {Map<number, string>} a machine line's key, by its row index */
const keysOf = (text, file) => new Map(machineLines(text, file).map((l) => [l.line - 1, l.name]));

/**
 * #952: one entry's records of one file, each put back where the file still reads what it wrote, between the rows it left
 * around it (or, its neighbours edited, where it reads so once), and only while no other line has set one of its keys since.
 * @template {Edit} T @param {string} text @param {string} file @param {T[]} records
 * @returns {{ text: string, restored: T[], left: { record: T, why: string }[] }}
 */
export function restoreText(text, file, records) {
  const rows = text.split('\n');
  const { owned, left } = placesOf(rows, keysOf(text, file), records);
  for (const f of owned.toSorted((a, b) => b.at - a.at)) rows.splice(f.at, f.record.after.length, ...f.record.before);
  return { text: rows.join('\n'), restored: owned.map((f) => f.record), left };
}

/** @template {Edit} T @param {string[]} rows @param {Map<number, string>} keys @param {T[]} records */
function placesOf(rows, keys, records) {
  const fits = (/** @type {Edit} */ r, /** @type {number} */ i) => r.after.every((raw, k) => rows[i + k] === raw);
  const near = (/** @type {string | undefined} */ row, /** @type {string} */ was) => row !== undefined && contextOf(row) === contextOf(was);
  const placed = (/** @type {Edit} */ r, /** @type {number} */ i) => (r.above === null ? i === 0 : near(rows[i - 1], r.above)) && (r.below === null ? i + r.after.length === rows.length : near(rows[i + r.after.length], r.below));
  const width = (/** @type {Edit} */ r) => Math.max(r.after.length, 1);
  const reads = records.map((r) => (r.redacted?.length ? [] : [...Array(Math.max(0, rows.length - r.after.length + 1)).keys()].filter((i) => fits(r, i))));
  const strict = records.map((r, n) => reads[n].filter((i) => placed(r, i)));
  const sure = records.flatMap((r, n) => (strict[n].length === 1 ? [[strict[n][0], strict[n][0] + width(r)]] : []));
  const free = (/** @type {Edit} */ r, /** @type {number} */ i) => !sure.some(([a, b]) => i < b && a < i + width(r));
  /** @type {{ record: T, at: number, why: string | null }[]} at -1: not found */
  const found = records.map((record, n) => {
    if (record.redacted?.length) return { record, at: -1, why: `${record.redacted.join(', ')}: a secret, whose value no record keeps, so none is written back` };
    const at = strict[n].length || !record.after.length ? strict[n] : reads[n].filter((i) => free(record, i));
    if (at.length !== 1) return { record, at: -1, why: at.length ? `${record.after.length ? 'what it wrote stands' : 'the lines around where it stood stand'} in ${at.length} places, so which one is its own is not known` : record.after.length ? 'it no longer reads as the migration left it: an edit made since' : 'the lines around where it stood changed since' };
    const others = [...keys].filter(([row, k]) => (row < at[0] || row >= at[0] + record.after.length) && record.names.includes(k)).length;
    return others === record.kept ? { record, at: at[0], why: null } : { record, at: -1, why: `${record.names.join(', ')} set on another line since` };
  });
  const clashes = (/** @type {{ record: T, at: number }} */ f) => found.some((g) => g !== f && g.at >= 0 && f.at < g.at + width(g.record) && g.at < f.at + width(f.record));
  const owned = found.filter((f) => f.at >= 0 && !clashes(f));
  const left = found.filter((f) => !owned.includes(f)).map((f) => ({ record: f.record, why: f.why ?? 'another record of the same entry claims the same lines' }));
  return { owned, left };
}

/** #1780: the first release whose restore reads a record's neighbours by name. */
const REDACT_BRIDGE = '0.7.45';
const KNOWN = new Set(REGISTRY.filter((e) => !e.secret).flatMap((e) => [e.variable, ...(e.was ? [e.was] : [])]));
/** A row whose text holds no secret: blank, a setting the registry knows as none, a comment that sets no other name. @param {string} raw */
const plain = (raw) => {
  const name = SETTING.exec(raw.replace(/^[\s#]*/, ''))?.[2];
  return name ? KNOWN.has(name) : !raw.trim() || raw.trimStart().startsWith('#');
};

/**
 * #1780 C1: each record found in its file takes its neighbours back as the file reads them where they hold no secret, so a
 * restore older than REDACT_BRIDGE, which reads them verbatim, finds its place. @template {Edit} T @param {string} text
 * @param {string} file @param {T[]} records @returns {T[]}
 */
function reanchored(text, file, records) {
  const rows = text.split('\n');
  const at = new Map(placesOf(rows, keysOf(text, file), records).owned.map((f) => [f.record, f.at]));
  const verbatim = (/** @type {string | undefined} */ row, /** @type {string | null} */ was) => (was !== null && row !== undefined && plain(row) ? row : was);
  return records.map((r) => {
    const i = at.get(r);
    return i === undefined ? r : { ...r, above: verbatim(rows[i - 1], r.above), below: verbatim(rows[i + r.after.length], r.below) };
  });
}

/** @param {string} ledger @param {string} above @returns {string | null} */
function bridgeDown(ledger, above) {
  let n = 0;
  writeLedger(ledger, (l) => {
    l.history = groupsOf(l.history).flatMap((group) => {
      let text;
      try {
        text = fs.readFileSync(group[0].file, 'utf8');
      } catch {
        return group;
      }
      const out = reanchored(text, group[0].file, group);
      n += out.filter((r, i) => JSON.stringify(r) !== JSON.stringify(group[i])).length;
      return out;
    });
  });
  return n ? `${n} record(s) kept for v${above}'s own restore, their neighbours read again as their files have them where they hold no secret` : null;
}

/**
 * Below LABEL_BRIDGE, RT_PRODUCT_FACTS=off read the fallback whatever was set.
 * @param {{ env: Record<string, string | undefined>, text: string, file: string, hidden?: string | null }} o hidden: where that off is set
 * @returns {{ label: string, from: string }}
 */
export function labelOf({ env, text, file, hidden = null }) {
  if (hidden) return { label: OLD_PRODUCT_LABEL, from: `RT_PRODUCT_FACTS=off in ${hidden}, which hid any set label` };
  const fromEnv = env[LABEL]?.trim();
  const line = machineLines(text, file).findLast((l) => l.name === LABEL);
  const found = fromEnv ? { label: fromEnv, from: `${LABEL} in the environment` } : line?.value ? { label: line.value, from: `${LABEL} in ${file}, line ${line.line}` } : { label: OLD_PRODUCT_LABEL, from: "unset, the core's fallback" };
  if (!isProductLabel(found.label)) throw new ConfigError(`${LABEL}=${JSON.stringify(found.label.slice(0, 60))}, from ${found.from}, is no side label: correct it there, then run the update again`, LABEL);
  return found;
}

/** Only a set label RT_PRODUCT_FACTS=off hid makes them differ. @param {{ label: string, from: string }} was @param {{ label: string, from: string }} now */
export function sameLabel(was, now) {
  if (was.label === now.label) return;
  throw new ConfigError(`the product's label would change from ${was.label} (${was.from}) to ${now.label} (${now.from}): from ${LABEL_BRIDGE} no switch hides it. Make them agree, ${LABEL}=${was.label} or RT_PRODUCT_FACTS on, then run the update again`, LABEL);
}

/** @param {string} home @param {string | null} deployment */
export const ledgerFile = (home, deployment) => path.join(stateDir(home, deployment), LEDGER);

/** #952: an update as its records name it. */
export const UPDATE_ID = new RegExp(`^${RELEASE_WORDS}-${RELEASE_WORDS}$`);
/** #2548: the first release whose own code reads a hotfix's fourth digit. */
const HOTFIX_SINCE = '0.8.7.1';
/** @param {string} release */
export const readsThreeParts = (release) => compareVersions(release, HOTFIX_SINCE) < 0;
const threeParts = (/** @type {string} */ v) => v.split('.').slice(0, 3).join('.');
/** In three parts: a release before HOTFIX_SINCE, rolled back to, reads its whole ledger as broken over one longer name. @param {Range} r */
export const updateId = (r) => `${threeParts(r.from)}-${threeParts(r.to)}`;
/** A range for the migration tool of the release `reader`: one before HOTFIX_SINCE gets a hotfix as the release it mends, whose steps it shares. @param {Range} r @param {string} reader @returns {string[]} */
export function rangeArgs({ from, to }, reader) {
  const read = readsThreeParts(reader) ? threeParts : String;
  return ['--from', read(from), '--to', read(to)];
}

/** @param {unknown} x */
const rowsOf = (x) => Array.isArray(x) && x.every((s) => typeof s === 'string');
/** @param {any} r */
const isInverse = (r) =>
  r !== null && typeof r === 'object' && UPDATE_ID.test(r.update) && isRelease(r.entry) && typeof r.file === 'string' && path.isAbsolute(r.file) && typeof r.at === 'string' &&
  rowsOf(r.names) && Number.isInteger(r.line) && r.line > 0 && rowsOf(r.before) && rowsOf(r.after) && r.before.length + r.after.length > 0 &&
  [r.above, r.below].every((x) => x === null || typeof x === 'string') && Number.isInteger(r.kept) && r.kept >= 0 && (r.redacted === undefined || rowsOf(r.redacted));

/**
 * A missing ledger reads as empty; an existing one that cannot be read is `broken`, its other parts read as before #952, and
 * no write goes over it, since it may hold an update's records (G9). A ledger from before #952 holds no history.
 * @param {string} file @returns {Ledger}
 */
export function readLedger(file) {
  /** @type {any} */
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    return { applied: {}, history: [], ...(code === 'ENOENT' ? {} : { broken: code ? `it cannot be read (${code})` : 'it is not JSON' }) };
  }
  if (!objectOf(j)) return { applied: {}, history: [], broken: 'it is not a JSON object' };
  const history = j.history ?? [];
  const valid = Array.isArray(history) && history.every(isInverse);
  const update = rangeIn(j.update);
  /** @type {Ledger} */
  const l = { ...(update ? { update } : {}), applied: objectOf(j.applied) ?? {}, history: valid ? history : [] };
  if (isRelease(j.migrated)) l.migrated = j.migrated;
  if (!valid) l.broken = 'its history is not a list of records this release reads';
  return l;
}

/** @param {any} x @returns {any} */
const objectOf = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : null);
/** @param {any} u @returns {Range | null} */
const rangeIn = (u) => (isRelease(u?.from) && isRelease(u?.to) ? { from: u.from, to: u.to } : null);

/** @param {string} file @param {string} broken */
export const ledgerRefused = (file, broken) => `${file}: ${broken}. It may hold the records an update's settings can be restored from, so nothing writes over it: put it right, or move it aside (its steps then run again, and nothing it recorded can be restored), then run again`;

/** Read again just before the write: the updater and its child both write it. @param {string} file @param {(l: Ledger) => void} change */
export function writeLedger(file, change) {
  const l = readLedger(file);
  if (l.broken) throw new Error(ledgerRefused(file, l.broken));
  change(l);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(l)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The update `--machine` resumes, kept until its machine step passed; null closes it. @param {string} file @param {Range | null} range */
export const keepUpdate = (file, range) =>
  writeLedger(file, (l) => {
    if (range) l.update = range;
    else delete l.update;
  });

/** The machine step passed: its range closes, and the copy it migrated to is where the next one starts. @param {string} file @param {string} version */
export const keepMigrated = (file, version) =>
  writeLedger(file, (l) => {
    delete l.update;
    l.migrated = version;
  });

/** @param {string} key an applied key, `<version> settings` or `<version> machine <id>` @param {string} version */
const newerThan = (key, version) => {
  const v = key.split(' ')[0];
  return isRelease(v) && compareVersions(v, version) > 0;
};

/** #953 G11: a rollback's machine step passed: `migrated` at its target, every entry newer than it unapplied, so the next update applies them again. @param {string} file @param {string} version */
export const keepRolledBack = (file, version) =>
  writeLedger(file, (l) => {
    delete l.update;
    l.migrated = version;
    for (const key of Object.keys(l.applied)) if (newerThan(key, version)) delete l.applied[key];
  });

/** #952: an entry's edits of one file as the ledger keeps them, recorded before the file is written. @param {{ update: string, entry: string, file: string, edits: Edit[], now?: Date }} o @returns {Inverse[]} */
export const inversesOf = ({ update, entry, file, edits, now = new Date() }) => edits.map((e) => ({ update, entry, file: path.resolve(file), ...redact(e), at: now.toISOString() }));

/** #1780: every record of the ledger redacted, written unless `dry`; how many it changed, of how many. @param {string} file @param {boolean} [dry] */
export function redactHistory(file, dry = false) {
  const count = (/** @type {Ledger} */ l) => ({ redacted: l.history.filter((r) => JSON.stringify(redact(r)) !== JSON.stringify(r)).length, of: l.history.length });
  if (dry) {
    const l = readLedger(file);
    if (l.broken) throw new Error(ledgerRefused(file, l.broken));
    return count(l);
  }
  let n = { redacted: 0, of: 0 };
  writeLedger(file, (l) => {
    n = count(l);
    l.history = l.history.map(redact);
  });
  return n;
}

/** Each run of records of one entry in one file, as a settings step wrote them. @param {Inverse[]} records @returns {Inverse[][]} */
const groupsOf = (records) =>
  records.reduce((groups, r) => {
    const last = groups.at(-1);
    if (last && last[0].entry === r.entry && last[0].file === r.file) last.push(r);
    else groups.push([r]);
    return groups;
  }, /** @type {Inverse[][]} */ ([]));

/**
 * #952: the update's records, newest first, each put back where its file still reads what it wrote; one it leaves is named.
 * The restored records and their entries' applied keys go, so the same update run again applies those entries again. `dry`:
 * the same lines, nothing written. No line shows a value: the files may hold a secret. #953 G11: `above`, a rollback's target,
 * keeps every record of an entry at or below it; a null `update`, every update's records; below REDACT_BRIDGE, reanchored (#1780 C1).
 * @param {{ ledger: string, update: string | null, above?: string, dry?: boolean }} o
 * @returns {{ ok: boolean, lines: string[], restored: string[], left: string[], why?: string }}
 */
export function restoreOwned({ ledger, update, above, dry = false }) {
  const l = readLedger(ledger);
  if (l.broken) return { ok: false, lines: [], restored: [], left: [], why: ledgerRefused(ledger, l.broken) };
  const mine = l.history.filter((r) => (update === null || r.update === update) && (above === undefined || compareVersions(r.entry, above) > 0)).reverse();
  const known = [...new Set(l.history.map((r) => r.update))];
  const what = `${update === null ? 'by any update' : `for the update ${update}`}${above === undefined ? '' : ` newer than ${above}`}`;
  const bridged = (/** @type {string[]} */ lines) => (dry || above === undefined || compareVersions(above, REDACT_BRIDGE) >= 0 ? lines : [...lines, bridgeDown(ledger, above)].flatMap((x) => x ?? []));
  if (!mine.length) return { ok: true, lines: bridged([`nothing recorded ${what} in ${ledger}${known.length ? `; it records ${known.join(', ')}` : ''}`]), restored: [], left: [] };
  /** @type {Map<string, string>} */
  const texts = new Map();
  /** @type {string[]} */
  const restored = [];
  /** @type {string[]} */
  const left = [];
  const said = (/** @type {Inverse} */ r, /** @type {string} */ what) => `${r.file}, line ${r.line}: ${r.names.join(', ')} (${r.entry}) ${what}`;
  for (const group of groupsOf(mine)) {
    const { entry, file } = group[0];
    const out = restoreIn(texts.get(file), group);
    restored.push(...out.restored.map((r) => said(r, dry ? 'would be restored' : 'restored')));
    left.push(...out.left.map((x) => said(x.record, `left: ${x.why}`)));
    if (!out.restored.length) continue;
    texts.set(file, out.text);
    if (dry) continue;
    fs.writeFileSync(file, out.text);
    forget(ledger, entry, out.restored);
  }
  return { ok: true, lines: bridged([...restored, ...left]), restored, left };
}

/** One entry's records of one file on its text as this run left it, else as read; one it cannot read leaves them all. @param {string | undefined} text @param {Inverse[]} group */
function restoreIn(text, group) {
  const { file } = group[0];
  try {
    return restoreText(text ?? fs.readFileSync(file, 'utf8'), file, group);
  } catch (error) {
    const why = /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? 'the file is gone' : `it cannot be read: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`;
    return { text: '', restored: [], left: group.map((record) => ({ record, why })) };
  }
}

/** Each restored record goes, one for one, and every applied key of its entry. @param {string} ledger @param {string} entry @param {Inverse[]} restored */
function forget(ledger, entry, restored) {
  const gone = restored.map((r) => JSON.stringify(r));
  const keep = (/** @type {Inverse} */ r) => {
    const at = gone.indexOf(JSON.stringify(r));
    if (at >= 0) gone.splice(at, 1);
    return at < 0;
  };
  writeLedger(ledger, (l) => {
    l.history = l.history.filter(keep);
    for (const key of Object.keys(l.applied)) if (key.startsWith(`${entry} `)) delete l.applied[key];
  });
}
