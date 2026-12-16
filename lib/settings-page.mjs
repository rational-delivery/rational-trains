#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/settings-page.mjs --write | --check: writes docs/designs/rational-trains-settings.md from
// the registry and committed files; --check exits 1 when it is stale, an env read is neither REGISTRY nor NOT_SETTINGS, or a
// key says not whose it is (#2158).
// The system's defaults only: a machine's or a product's value never goes on the page (#2088). Reads no file outside the repository.
import fs from 'node:fs';
import path from 'node:path';

import { oldSwitchName, SWITCHES } from './env-names.mjs';
import { ENV_FILE, isMainModule, LOCAL_FILES, MACHINE_NAMES, newCloudJob, NOT_SETTINGS, parseEnvLines, PENDING_NAMES, PRODUCT_FILE, REGISTRY, REPO_ROOT, SYSTEM_FILE } from './settings.mjs';
import { SCHEDULE, TAG } from '../train/dispatch-cron.mjs';
import { labelOf } from './launchd.mjs';
import { IMAGE_VARIABLES } from '../cloud-reviewer/lib/reviewer-settings.mjs';
import { FIELD_IDS } from '../quality/board.mjs';
import { ORDER } from '../quality/statuses.mjs';
import { SYSTEM_FOLDER, systemPrefix } from './system-root.mjs';
import { stripTypes } from './strip-types.mjs';

export const PAGE = 'docs/designs/rational-trains-settings.md';
const RT = systemPrefix().slice(0, -1) || '.';
const SYSTEM_DEFAULTS = path.relative(REPO_ROOT, SYSTEM_FILE);

/** @param {string} root @param {string} file */
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
/** A fact a committed file must still say, or the page cannot be written. @param {RegExpExecArray | null} m @param {string} what */
function must(m, what) {
  if (!m) throw new Error(`settings-page: ${what} is no longer where the page reads it: update ${RT}/lib/settings-page.mjs`);
  return m[1];
}
const code = (/** @type {string} */ s) => `\`${s}\``;
const agentHome = (/** @type {string} */ kind) => `the LaunchAgent ${code(`~/Library/LaunchAgents/${labelOf(kind)}.plist`)} (a named deployment's label ends in ${code('.<RT_DEPLOYMENT>')})`;
const agentRead = (/** @type {string} */ kind) => code(`launchctl print gui/$(id -u)/${labelOf(kind)}`);
/** A table cell: no pipe, no newline. @param {string} s */
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** The system's code a run executes: tests, fixtures and installs left out. @param {string} dir @returns {string[]} */
export function codeFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return ['test', 'fixtures', 'node_modules'].includes(d.name) ? [] : codeFiles(p);
    return /\.(?:mjs|js|cjs|m?ts|sh)$/.test(d.name) ? [p] : [];
  });
}

/** `env[<CONSTANT>]` reads as the string a `const CONSTANT = '<NAME>'` in any scanned file holds; a cast, stripped to `(process.env )`, is read through (#378). */
const JS_READ = /\b(?:process\s*\.\s*)?env\s*(?:\)\s*)?(?:\.\s*([A-Z][A-Z0-9_]*)\b|\[\s*(['"])([A-Z][A-Z0-9_]*)\2\s*\]|\[\s*([A-Z][A-Z0-9_]*)\s*\])/g;
const JS_CONSTANT = /\bconst ([A-Z][A-Z0-9_]*)\s*=\s*['"]([A-Z][A-Z0-9_]*)['"]/g;
const SH_READ = /\$\{([A-Z][A-Z0-9_]*):?[-=?+]/g;
/** lib/env-names.mjs's readSwitch('<name>') reads RT_<name>; a switch's old name reads as its new one (#608). */
const JS_SWITCH = /\breadSwitch\(\s*(['"])([A-Z][A-Z0-9_]*)\1/g;
const NEW_NAME = new Map(SWITCHES.map((s) => [oldSwitchName(s), `RT_${s}`]));
/** A shell's bare `$NAME` or `${NAME}`: the environment's only when no shell file of the system assigns NAME. */
const SH_BARE = /\$(?:\{([A-Z][A-Z0-9_]*)\}|([A-Z][A-Z0-9_]*)\b)/g;
const SH_ASSIGN = /(?:^|[\s;(&|])([A-Z][A-Z0-9_]*)=/gm;
const SH_LOOP = /\b(?:for|read)\s+(?:-[a-z]+\s+)*([A-Z][A-Z0-9_]*)\b/g;
const SH_SOURCE = /(?:^|[\s;])(?:\.|source)\s+"?([^\s"]+\.sh)\b/gm;

/**
 * Every name the code reads from the environment; an unresolved `env[<CONSTANT>]` stays as itself so the check names it.
 * @param {string} [root]
 * @returns {Map<string, string>} name -> `file:line`
 */
export function envReads(root = REPO_ROOT) {
  const files = codeFiles(path.join(root, RT)).map((file) => ({ file, text: stripTypes(fs.readFileSync(file, 'utf8'), file) }));
  const isShell = (/** @type {string} */ file) => file.endsWith('.sh');
  const shell = files.filter((f) => isShell(f.file));
  /** @type {Map<string, Set<string>>} each shell file's own assignments */
  const own = new Map(shell.map(({ file, text }) => [file, new Set([...text.matchAll(SH_ASSIGN), ...text.matchAll(SH_LOOP)].map((m) => m[1]))]));
  /** @type {Map<string, Set<string>>} the shell files each one sources, and those that source it, by file name */
  const kin = new Map(shell.map(({ file }) => [file, new Set([file])]));
  for (const { file, text } of shell) {
    for (const m of text.matchAll(SH_SOURCE)) {
      for (const other of shell.filter((f) => path.basename(f.file) === path.basename(m[1]))) {
        kin.get(file)?.add(other.file);
        kin.get(other.file)?.add(file);
      }
    }
  }
  /** @param {string} file @param {string} name */
  const assigns = (file, name) => [...(kin.get(file) ?? [])].some((f) => own.get(f)?.has(name));
  const constants = new Map(files.filter((f) => !isShell(f.file)).flatMap(({ text }) => [...text.matchAll(JS_CONSTANT)].map((m) => /** @type {[string, string]} */ ([m[1], m[2]]))));
  /** @type {Map<string, string>} */
  const seen = new Map();
  /** @param {string} name @param {string} file @param {string} text @param {number | undefined} at */
  const add = (name, file, text, at) => {
    name = NEW_NAME.get(name) ?? name;
    if (!seen.has(name)) seen.set(name, `${path.relative(root, file)}:${text.slice(0, at).split('\n').length}`);
  };
  for (const { file, text } of files) {
    if (isShell(file)) {
      for (const m of text.matchAll(SH_READ)) add(m[1], file, text, m.index);
      for (const m of text.matchAll(SH_BARE)) if (!assigns(file, m[1] ?? m[2])) add(m[1] ?? m[2], file, text, m.index);
      continue;
    }
    for (const m of text.matchAll(JS_SWITCH)) add(`RT_${m[2]}`, file, text, m.index);
    for (const m of text.matchAll(JS_READ)) add(m[1] ?? m[3] ?? constants.get(m[4]) ?? `env[${m[4]}]`, file, text, m.index);
  }
  return seen;
}

/**
 * Where the code and the two lists disagree.
 * @param {Map<string, string>} reads
 * @param {{ registry?: readonly import('./settings.mjs').Entry[], notSettings?: readonly import('./settings.mjs').NotSetting[] }} [lists]
 * @returns {string[]}
 */
export function readProblems(reads, { registry = REGISTRY, notSettings = NOT_SETTINGS } = {}) {
  const registered = new Set(registry.map((e) => e.variable));
  const notSetting = notSettings.flatMap((g) => g.names);
  const problems = [];
  for (const [name, where] of reads) {
    if (!registered.has(name) && !notSetting.includes(name)) problems.push(`${where} reads ${name} from the environment, and it is neither a registered key (REGISTRY) nor written down as not a setting (NOT_SETTINGS) in ${RT}/lib/settings.mjs: register it, or say there why it is not a setting`);
  }
  for (const name of notSetting) {
    if (registered.has(name)) problems.push(`${name} is both a registered key and written down as not a setting: one of them is wrong`);
    else if (!reads.has(name)) problems.push(`${name} is written down as not a setting, and no code reads it any more: take it out of NOT_SETTINGS`);
  }
  return problems;
}

/**
 * #2158: where the registry says not whose a key is, or says it so that a machine's value would reach every operator.
 * @param {readonly import('./settings.mjs').Entry[]} [registry] @returns {string[]}
 */
export function scopeProblems(registry = REGISTRY) {
  return registry.flatMap((e) => {
    const where = `${RT}/lib/settings.mjs: ${e.variable}`;
    if (e.scope !== 'team' && e.scope !== 'machine') return [`${where} says not whose it is: give it scope: 'team' or 'machine' (#2158)`];
    if (e.secret && (e.scope === 'team' || e.levels.includes('project'))) return [`${where} is a secret, so a machine's, never the product file's`];
    if (e.scope === 'team' && e.levels.includes('local') && !e.levels.includes('project')) return [`${where} is a team key a local file may set and the product file may not: add the project level`];
    return e.noOverride && e.scope !== 'team' ? [`${where} takes no override, which only a team key is kept from`] : [];
  });
}

/**
 * @typedef {object} Home
 * @property {string} home    where it is
 * @property {string} holds   what it holds
 * @property {string} read    the command that reads it
 * @property {string} set     the command (or the step) that sets it
 * @property {string} source  where it comes from in the repository, or "none"
 */

/**
 * The homes outside the repository, each read from the committed file that makes it.
 * @param {string} [root]
 * @param {readonly import('./settings.mjs').Entry[]} [registry]
 * @returns {Home[]}
 */
export function outsideHomes(root = REPO_ROOT, registry = REGISTRY) {
  const local = registry.filter((e) => e.levels.includes('local'));
  const names = (/** @type {(e: import('./settings.mjs').Entry) => boolean} */ pick) => local.filter(pick).map((e) => code(e.variable)).join(', ');
  const push = (/** @type {import('./settings.mjs').Entry} */ e) => e.variable.startsWith('NTFY_');
  const train = (/** @type {import('./settings.mjs').Entry} */ e) => /^(?:DISPATCH|GATE|WATCHDOG)_/.test(e.variable);

  const { dir, watchdog } = MACHINE_NAMES;
  const unit = read(root, `${RT}/train/systemd/${watchdog}.service`);
  const timer = read(root, `${RT}/train/systemd/${watchdog}.timer`);
  const unitEnv = [...unit.matchAll(/^Environment=([A-Z_][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  const every = must(/^OnUnitActiveSec=(\S+)$/m.exec(timer), "the watchdog timer's OnUnitActiveSec");

  const deploy = read(root, `${RT}/cloud-reviewer/deploy.sh`);
  const job = must(/gcloud run jobs deploy ([a-z0-9-]+)/.exec(deploy), "deploy.sh's job name");
  const jobEnv = [...must(/--set-env-vars "([^"]+)"/.exec(deploy), "deploy.sh's --set-env-vars").matchAll(/(?:^|,)([A-Z_][A-Z0-9_]*)=/g)].map((m) => m[1]);
  const jobSecrets = [...must(/--set-secrets (\S+)/.exec(deploy), "deploy.sh's --set-secrets").matchAll(/([A-Z_][A-Z0-9_]*)=([a-z0-9-]+):/g)];

  const schedulerJob = newCloudJob(null, 'coverageJob');
  const trainJob = newCloudJob(null, 'trainJob');

  const secrets = new Set();
  for (const file of fs.readdirSync(path.join(root, RT, 'ci')).filter((f) => /\.(?:ya?ml|json)$/.test(f))) {
    for (const m of read(root, `${RT}/ci/${file}`).matchAll(/secrets\/([a-z0-9-]+)\/versions/g)) secrets.add(m[1]);
  }
  for (const m of jobSecrets) secrets.add(m[2]);

  const files = systemDefaults(root, registry).filter(({ entry }) => /_FILE$/.test(entry.variable));

  const project = '<RT_GCP_PROJECT>';
  const regionKey = registry.find((e) => e.key === 'region');
  if (!regionKey) throw new Error(`settings-page: the registry has no region key: update ${RT}/lib/settings-page.mjs`);
  const region = `<${regionKey.variable}>`;
  const model = '<model>';
  const secretName = '<name>';
  return [
    {
      home: `${code(ENV_FILE)}, in the primary checkout (gitignored; a worktree with none of its own reads it)`,
      holds: `this developer's keys: the deployment's names, the services' keys, any override of a default (${local.length} keys may be set here)`,
      read: `${code(`node ${RT}/lib/settings.mjs --show`)} (each key's value and level, a secret as set or not set); ${code(`node ${RT}/lib/config.mjs --check`)} (which keys are present)`,
      set: `edit it, from ${code('rational-trains.env.example')}; then ${code(`node ${RT}/lib/settings.mjs --show`)}, which refuses a misspelt name with its line`,
      source: code('rational-trains.env.example'),
    },
    ...LOCAL_FILES.map((f) => ({
      home: code(`~/.config/${dir}/${f}`),
      holds:
        f === 'notify.env'
          ? `the push's keys: ${names(push)}; every deployment on this machine reads it (one phone, one channel)`
          : `the dispatcher's, the gate's and the watchdog's overrides: ${names(train)}; a deployment that names itself (${code('RT_DEPLOYMENT')}) reads ${code('dispatch-NAME.env')} beside it instead, NAME its name`,
      read: `${code(`node ${RT}/lib/settings.mjs --show`)} (a secret as set or not set; never ${code('cat')} it: it may hold a token)`,
      set: `edit it (one ${code('NAME=value')} a line; a name set here and in another local file is refused), then ${code('--show')}`,
      source: 'none: this machine\'s, made by hand',
    })),
    ...files.map(({ entry, value }) => ({
      home: value.startsWith('~/') ? code(value) : `${code(value)}, in the checkout (gitignored)`,
      holds: `${entry.what} (${code(entry.variable)} names it)`,
      read: /KEY|TOKEN/.test(entry.variable) ? `${code(`ls -l ${value}`)}: whether it is there and its mode; it holds a key, never printed` : code(`cat ${value}`),
      set: `write the file (by hand, or the tool its readers name), or name another one in ${code(entry.variable)} in ${code(ENV_FILE)}`,
      source: code(entry.variable),
    })),
    {
      home: `the watchdog's systemd user units, ${code(`~/.config/systemd/user/${watchdog}.service`)} and ${code('.timer')}, and the copies they run in ${code(`~/.local/lib/${dir}/`)}; on macOS, ${agentHome('watchdog')} in place of the units, made from them`,
      holds: `the service's environment: ${unitEnv.map(code).join(', ')}; the timer: every ${code(every)}`,
      read: `${code(`systemctl --user cat ${watchdog}.service ${watchdog}.timer`)} (prints the push command, which may carry a token); ${code(`systemctl --user list-timers ${watchdog}.timer`)}; on macOS, ${agentRead('watchdog')}`,
      set: `change the files in the repository, then install them again by hand (the owner's step, between trains: docs/designs/train-lanes.md, "Installing the watchdog")`,
      source: `${code(`${RT}/train/systemd/`)}, ${code(`${RT}/train/watchdog.sh`)}, ${code('watchdog.mjs')}, ${code('notify.sh')}`,
    },
    forgeVariables(),
    {
      home: `the dispatcher's crontab line; on macOS, ${agentHome('dispatcher')}`,
      holds: `the tick's schedule, ${code(SCHEDULE)}, and the worktree it runs from; tagged ${code(TAG)}; for the system's own deployment, each of ${REGISTRY.filter((e) => e.processOnly).map((e) => code(e.variable)).join(', ')} as a leading NAME=value (on macOS, in the agent's EnvironmentVariables), which --install writes from its shell's environment, else keeps (#2127)`,
      read: `${code(`crontab -l | grep '${TAG}'`)}; on macOS, ${agentRead('dispatcher')}`,
      set: `${code(`${RT}/train/dispatch.sh --install`)} (the owner's step, in manual mode; ${code('--uninstall')} takes it out)`,
      source: code(`${RT}/train/dispatch-cron.mjs`),
    },
    {
      home: `the Cloud Run job ${code(job)} (${code(region)}), its environment`,
      holds: `${jobEnv.filter((n) => !IMAGE_VARIABLES.includes(n)).map(code).join(', ')}, and from the loader each of ${IMAGE_VARIABLES.map(code).join(', ')}; ${jobSecrets.map((m) => `${code(m[1])} from the secret ${code(m[2])}`).join(', ')}`,
      read: code(`gcloud run jobs describe ${job} --project ${project} --region ${region} --format='yaml(spec.template.spec.template.spec.containers[0].env)'`),
      set: `${code(`${RT}/cloud-reviewer/deploy.sh gemini`)} (puts every value as this machine's loader resolves it); one value: ${code(`gcloud run jobs update ${job} --project ${project} --region ${region} --update-env-vars REVIEW_MODEL=${model}`)}`,
      source: `${code(`${RT}/cloud-reviewer/deploy.sh`)}, ${code(`${RT}/cloud-reviewer/lib/reviewer-settings.mjs`)}`,
    },
    {
      home: `the Cloud Scheduler jobs ${code(schedulerJob)} and ${code(trainJob)} (${code(region)}); a named deployment's are ${code(newCloudJob('<RT_DEPLOYMENT>', 'coverageJob'))} and ${code(newCloudJob('<RT_DEPLOYMENT>', 'trainJob'))}; ${code('RT_COVERAGE_JOB')} and ${code('RT_NIGHTLY_TRAIN_JOB')} name them otherwise, as an install updated from before 0.7.18 does (#609)`,
      holds: `the schedule of the daily coverage build and of the running train branch's full run (#1828), ${code('RT_NIGHTLY_CRON')} in ${code('RT_TIME_ZONE')} as they were when scheduled, and each build's body as it was then`,
      read: code(`gcloud scheduler jobs describe ${schedulerJob} --project ${project} --location ${region}`),
      set: `${code(`${RT}/ci/coverage-daily.sh schedule`)} (a change to the build's template reaches the schedule only then)`,
      source: `${code(`${RT}/ci/coverage-daily.sh`)}, ${code(`${RT}/ci/coverage-daily-build.json`)}, ${code(`${RT}/ci/nightly-train-build.json`)}`,
    },
    {
      home: 'Secret Manager',
      holds: [...secrets].sort().map(code).join(', '),
      read: `${code(`gcloud secrets versions list ${secretName} --project ${project}`)} (the versions and their dates, never a value)`,
      set: "the owner's step: a train never creates or changes a secret",
      source: 'none: the builds and the job name them',
    },
    {
      home: "the Projects board's fields",
      holds: `${Object.keys(FIELD_IDS).map(code).join(', ')}; the Status options ${ORDER.map(code).join(', ')}. Found by id, so a field renamed on the board keeps filling; a status renamed does not`,
      read: code('gh project field-list <RT_BOARD_NUMBER> --owner <RT_REPO_OWNER> --format json'),
      set: `the board's own settings (a new field: ${code('gh project field-create')}, then its id in ${code(`${RT}/quality/board.mjs`)}'s FIELD_IDS)`,
      source: `${code(`${RT}/quality/board.mjs`)}, ${code(`${RT}/quality/project-fields.mjs`)}, ${code(`${RT}/quality/statuses.mjs`)}`,
    },
  ];
}

/** #2476: fixed text, never read from the workflow, which the published tree leaves out; settings-page-990 holds it to the workflow. */
export const FORGE_RUNNER = Object.freeze({ variable: 'RT_RUNNER_MACOS_ARM64', hosted: 'macos-latest', workflow: '.github/workflows/macos-smoke.yml' });

/** #2169: a forge CI check's runner. @returns {Home} */
function forgeVariables() {
  const { variable, hosted } = FORGE_RUNNER;
  const labels = '["self-hosted","macOS","ARM64"]';
  return {
    home: "the forge's repository variables (GitHub: the repository's Settings, Secrets and variables, Actions, Variables)",
    holds: `${code(variable)}: the runner of the ${code('macos-smoke')} check, named after what it needs, not after the check: a JSON label list such as ${code(labels)}; unset, GitHub's hosted ${code(hosted)}. A runner it names that lacks a need of the check's needs block (its workflow's top-level ${code('env:')}) is refused before the tests, and the release gate reads that as not run, never red (docs/designs/macos.md)`,
    read: `${code(`gh variable get ${variable}`)} (${code('gh variable list')} lists them; a variable is not a secret)`,
    set: `${code(`gh variable set ${variable} --body '${labels}'`)}, the owner's step once the runner is registered on the repository; ${code(`gh variable delete ${variable}`)} goes back to ${code(hosted)}`,
    source: code(path.normalize(path.join(RT, FORGE_RUNNER.workflow))),
  };
}

/**
 * Each key's system default; a product file is never read (#2088).
 * @param {string} [root]
 * @param {readonly import('./settings.mjs').Entry[]} [registry]
 * @returns {{ entry: import('./settings.mjs').Entry, value: string }[]}
 */
function systemDefaults(root = REPO_ROOT, registry = REGISTRY) {
  const system = new Map(parseEnvLines(read(root, SYSTEM_DEFAULTS), SYSTEM_DEFAULTS).map((l) => [l.name, l.value]));
  return registry.filter((entry) => entry.levels.includes('system') && system.get(entry.variable)).map((entry) => ({ entry, value: /** @type {string} */ (system.get(entry.variable)) }));
}

const WHO = Object.freeze({ local: 'this developer', project: "the project's team", system: 'a release of the system' });

/** The levels a key may come from; one no machine overrides takes no environment's value (#2193). @param {import('./settings.mjs').Entry} entry */
const levelsCell = (entry) => [...(entry.noOverride ? [] : ['env']), ...entry.levels].join(', ');
/** #2158: whose a key is. @param {import('./settings.mjs').Entry} entry */
const whoseCell = (entry) => `${entry.scope}${entry.noOverride ? ', *no override*' : ''}`;

/**
 * The page's text. Pure: the same on every machine and in every deployment.
 * @param {{ root?: string, registry?: readonly import('./settings.mjs').Entry[], notSettings?: readonly import('./settings.mjs').NotSetting[] }} [input]
 * @returns {string}
 */
export function renderPage({ root = REPO_ROOT, registry = REGISTRY, notSettings = NOT_SETTINGS } = {}) {
  const defaults = systemDefaults(root, registry);
  const out = [
    '# Rational Trains settings: every key, its level and its readers',
    '',
    '> **Status:** built · **Issue:** #990',
    '',
    `<!-- Generated by \`node ${RT}/lib/settings-page.mjs --write\` from the registry in`,
    `     ${RT}/lib/settings.mjs. Do not edit: settings-page-990.test.mjs fails a stale page. -->`,
    '',
    '> **Decisions live in issues. Configuration lives in files.** A person\'s decision (a train\'s go, a car\'s',
    '> effort, its reviewers) is written in an issue, where the reasoning is. A model name, a timeout, a cap or a',
    '> schedule is a key below, in a file at one of three levels, with a validator (#990).',
    '',
    `This page is generated from the settings loader's registry (\`${RT}/lib/settings.mjs\`, #1440) and`,
    'from the committed files that make the homes outside the repository. A check fails when the page and the code',
    'disagree, and when the code reads a name from the environment that is neither a key here nor written down',
    `below as not a setting: \`node ${RT}/lib/settings-page.mjs --check\`, run by`,
    `\`${RT}/ci/test/settings-page-990.test.mjs\`. After a change to the registry, a default or a home,`,
    `\`node ${RT}/lib/settings-page.mjs --write\` writes it again. The reads it sees: in JavaScript`,
    '`process.env.<NAME>`, `env.<NAME>`, `env[<quoted NAME>]` and `env[<CONSTANT>]` (a `const` naming the',
    'variable), the same in a `.ts` or `.mts` file once Node has stripped its types (`env!.<NAME>` and a cast, `(process.env as …).<NAME>`, too); in a',
    'shell script `${<NAME>:-…}` and its kin, and a bare `$<NAME>` or `${<NAME>}` that the script, a',
    'library it sources or a script that sources it does not assign. A destructured `process.env`, an array or a',
    'name computed at runtime is not seen.',
    '',
    '**The current values are this machine\'s**, so they are not on a committed page:',
    `\`node ${RT}/lib/settings.mjs --show\` prints every key with its value and the level it came from (a`,
    `secret as set or not set, never its value), and \`node ${RT}/lib/config.mjs --check\` which keys are`,
    `present. \`node ${RT}/lib/settings.mjs <NAME>\` prints one value. A product's own values are its deployment's, so they are not here either:`,
    `they live in its product file, ${code(PRODUCT_FILE)}, which \`--show\` reads with the rest.`,
    '',
    '## The levels',
    '',
    'Each value comes from the first level that has it, and says which. A key names the levels it may come from;',
    'a name no tool reads, a key at a level it may not come from, or a value its validator refuses stops the read',
    'with the file, the line and the nearest known name. Two files of one level that both set a key are refused:',
    'one value has one home. A key a release renamed is read under its old name too, written after its own as',
    '(was …), with a notice to rename it; both names set to different values are refused (#560). A name only a',
    `newer release knows is let through unread, with a notice, while its update's \`${PENDING_NAMES}\` in the`,
    "deployment's state folder lists it, until this copy runs that release.",
    '',
    '| level | where | who changes it |',
    '|---|---|---|',
    '| `env` | the process\'s environment: any key | whoever starts the tool |',
    `| \`local\` | ${code(ENV_FILE)} at the checkout's root (gitignored), ${LOCAL_FILES.map((f) => code(`~/.config/${MACHINE_NAMES.dir}/${f}`)).join(', ')} | ${WHO.local} |`,
    `| \`project\` | ${code(PRODUCT_FILE)} (committed) | ${WHO.project} |`,
    `| \`system\` | ${code(SYSTEM_DEFAULTS)} (committed) | ${WHO.system} |`,
    '',
    '**When a key is absent**, the next level\'s value stands; with none, the key is unset and its reader says so,',
    'naming the file to set it in. **When it is wrong**, the read stops: never a default in its place.',
    '',
    `**A key moved to the \`project\` level** is set in ${code(PRODUCT_FILE)} from then on, and an open car branch's`,
    'older loader refuses that file at a level the key could not come from before: every car cut before the move',
    'refuses the merged tree until it merges the train branch (#1424, which cost a cloud run).',
    '',
    '## Whose a key is',
    '',
    'Every key says whose it is (#2158), in the last column, *whose*: **team**, it changes how a train or a review behaves, or it',
    `is a fact of the deployment every operator shares, so ${code(PRODUCT_FILE)} may set it, for every operator alike;`,
    '**machine**, a secret, a path, a login, this machine\'s capacity or a personal override, which no product file sets. A',
    'secret is always a machine\'s. A team key a local file may set, the product file may set too.',
    '',
    `**A local or environment value over the team's is said**: where a team key's value comes from ${code(ENV_FILE)}, a`,
    `local file or the environment, and ${code(PRODUCT_FILE)} sets another, \`node ${RT}/lib/settings.mjs --show\` marks its`,
    "line with both values, the doctor warns with them, and the dispatcher's start comment on the train issue, which is",
    'public, names the key, the file it is set in and the machine, never a value (#2357). A team key marked *no override*',
    "takes no local value and refuses the environment's: the product file or the system's defaults set it alone (#2193).",
    'The update moves no value into the product file: an operator moves one by a pull request, and a rollback below the',
    'release that let the product file set a key takes its line out and keeps its',
    `value in ${code(ENV_FILE)} where no local file sets one.`,
    '',
    `## Every key (${registry.length})`,
    '',
    'Marks after a key: *secret*, shown as (set) by --show, never on this page and never committed; *calibration*, measured from the project\'s own',
    'runs, not chosen; *environment only*, read by a CLI from the environment alone (a file holds it for `--check`',
    'and for a shell that exports it); *lookup*, found by a lookup when no level sets it.',
    '',
    '| key | may come from | the system\'s default | what it is | read by | whose |',
    '|---|---|---|---|---|---|',
  ];
  for (const entry of registry) {
    const marks = [entry.secret && '*secret*', entry.calibration && '*calibration*', entry.fromEnvironment && '*environment only*', entry.probe && '*lookup*'].filter(Boolean).join(', ');
    const own = defaults.find((d) => d.entry === entry);
    const value = own ? `${code(own.value)} (system)` : entry.secret ? 'none: a secret is never committed' : entry.probe ? `none: looked up (${code(entry.probe)})` : 'none';
    out.push(`| ${code(entry.variable)}${entry.was ? ` (was ${code(entry.was)})` : ''}${marks ? ` ${marks}` : ''} | ${levelsCell(entry)} | ${cell(value)} | ${cell(entry.what)} | ${cell(entry.readers.length ? entry.readers.map((r) => (r.startsWith(`${SYSTEM_FOLDER}/`) ? code(`${RT}/${r.slice(SYSTEM_FOLDER.length + 1)}`) : r)).join(', ') : 'nothing yet: named here, read by its own path')} | ${whoseCell(entry)} |`);
  }
  out.push('', '## Homes outside the repository', '', 'Invisible to a reader of the repository, so each is named here with the command to read it and the step that sets it. None of these commands is run by a train: they are a person\'s.', '');
  for (const h of outsideHomes(root, registry)) {
    out.push(`### ${h.home}`, '', `- **Holds:** ${h.holds}`, `- **Read:** ${h.read}`, `- **Set:** ${h.set}`, `- **From the repository:** ${h.source}`, '');
  }
  const total = notSettings.reduce((n, g) => n + g.names.length, 0);
  out.push(`## Read from the environment, and not settings (${total})`, '', 'No file of any level sets these, and the loader refuses one there. Each group says why.', '', `A switch, \`RT_<name>\` for each of ${SWITCHES.map((n) => code(n)).join(', ')}, is read as \`RATIO_<name>\`, its name before #608, while \`RT_<name>\` is unset, until #496 (${code(`${RT}/lib/env-names.mjs`)}).`, '', '| kind | names | why |', '|---|---|---|');
  for (const g of notSettings) out.push(`| ${g.kind} | ${g.names.map(code).join(', ')} | ${cell(g.why)} |`);
  out.push('');
  return out.join('\n');
}

/**
 * @param {string[]} argv
 * @param {{ root?: string, page?: string, log?: (s: string) => void, err?: (s: string) => void }} [io]
 */
export function main(argv, { root = REPO_ROOT, page = path.join(root, PAGE), log = console.log, err = console.error } = {}) {
  const [mode] = argv;
  if (mode !== '--write' && mode !== '--check') {
    err(`usage: node ${RT}/lib/settings-page.mjs --write | --check`);
    return 64;
  }
  const text = renderPage({ root });
  if (mode === '--write') {
    fs.writeFileSync(page, text);
    log(`settings-page: wrote ${path.relative(root, page)}`);
    return 0;
  }
  const problems = [...readProblems(envReads(root)), ...scopeProblems()];
  let on = null;
  try {
    on = fs.readFileSync(page, 'utf8');
  } catch {
    // no page: stale
  }
  if (on !== text) problems.unshift(`${path.relative(root, page)} is stale: it is not what the registry and the homes give now. Run node ${RT}/lib/settings-page.mjs --write and commit it`);
  for (const p of problems) err(`settings-page: ${p}`);
  if (!problems.length) log(`settings-page: ${path.relative(root, page)} is current, and every name the code reads from the environment is accounted for`);
  return problems.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
