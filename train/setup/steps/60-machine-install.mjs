// @ts-check
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { claudeOn, conductorAccounts as launched, openOnce, trusts } from '../../conductor-worktree.mjs';
import { recordIn as systemRecord } from '../../../lib/boundary.mjs';
import { hostFor, portsAt, valueOf } from '../../../lib/code-host/hosts.mjs';
import { conductorsDir, installOf, stateDir } from '../../../lib/files.mjs';
import { PlatformError, platformOf, standIn, tilde } from '../../../lib/platform.mjs';
import { compareVersions } from '../../../ci/copy-refresh.mjs';
import { ConfigError, ENV_FILE, googleCloudOff, isValid, localFilesOf, MACHINE_DIR, machinePath, parseEnvLines, primaryCheckout, PRODUCT_FILE, readIfThere, REGISTRY } from '../../../lib/settings.mjs';
import { heldEntries, holdKeys, olderCopy } from '../../../lib/session-hook-install.mjs';
import { PIN_FILE } from '../../../lib/pin.mjs';
import { copyVersion } from '../../../lib/plugin-version.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { placesOf } from '../../dispatch-cron.mjs';
import { recordIn } from '../../journal-pull-schedule.mjs';
import { pullMinutes } from '../../../quality/journal.mjs';
import { HUB_UNIT, hubFiles, twPlaces, twState } from '../../machine.mjs';
import { changeWords, checkDeployment, defaultIo, MARK, notesFileOf, wizardChangesOff } from '../../deployment.mjs';
import { status as guardStatus } from '../../push-guard.mjs';
import { NOTIFY_ENV, pushChannelVerdict } from '../../push-verdict.mjs';
import { directionLaid, FACTS_BRANCH, ignoringRule } from '../../wizard-changes.mjs';
import { gateAccounts } from '../claude-accounts.mjs';
import { acceptsInbound, accountSettings, ALLOW_SINCE, autoModeBlock, FACTORY, INBOUND_LINE, knowsFactory, missingRules, readAccount, withRules } from '../claude-settings.mjs';
import { CLAUDE_SETTINGS, pluginChangeAlone, readClaudeSettings, writeClaudeSettings } from '../../../lib/plugin-settings.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';
import { AGAIN, settingsRefused, withAnchor } from './40-product.mjs';

const VARIABLE = 'WATCHDOG_NOTIFY_CMD';
const YES = /^(?:y|yes|true)$/i;
const NOTIFY_FILE = `~/${NOTIFY_ENV.join('/')}`;
const TOPIC_HOW = `in the ntfy app, subscribe to a topic name of your own that nobody can guess (20 random letters and digits, say), then put NTFY_TOPIC=<that name> into ${NOTIFY_FILE} yourself (chmod 600), ${AGAIN}; the topic is a secret: the wizard never shows it and never writes it`;

/**
 * @typedef {import('../wizard.mjs').Io} Io
 * @typedef {{ mark: string, text: string }} Line
 * @typedef {'merged' | 'unmerged' | 'open' | 'closed' | 'absent' | 'unread'} CopyState
 * @typedef {{ copy: CopyState, branch?: string, repo?: string, number?: number, mergedAs?: string }} Copy
 */

/** @param {Io} io @param {string[]} args */
const gitLine = (io, args) => {
  const r = io.run('git', ['-C', String(io.root), ...args]);
  return r.status === 0 ? r.stdout.trim() : null;
};

/** @param {string} root @returns {string | null} */
const recordOf = (root) => systemRecord([PIN_FILE, COPY_FILE].filter((f) => fs.existsSync(path.join(root, f))));
/** @param {string} root */
const recordWords = (root) => (recordOf(root) === PIN_FILE ? `the pin (${PIN_FILE})` : `the copy (${COPY_FILE})`);

/** Any merge method: the same blob on HEAD and on origin/main, else the branch's pull request (#400). @param {Io} io @returns {Copy} */
function copyState(io) {
  if (!io.root) return { copy: 'unread' };
  const record = recordOf(io.root);
  if (!record) return { copy: 'absent' };
  const mine = gitLine(io, ['rev-parse', '--verify', '-q', `HEAD:${record}`]);
  if (!mine) return { copy: 'unmerged' };
  const main = gitLine(io, ['rev-parse', '--verify', '-q', `origin/main:${record}`]);
  if (mine === main) return { copy: 'merged' };
  const last = main && gitLine(io, ['log', '-1', '--format=%H', '--', record]);
  if (last && io.run('git', ['-C', String(io.root), 'merge-base', '--is-ancestor', last, 'origin/main']).status === 0) return { copy: 'merged' };
  const branch = gitLine(io, ['symbolic-ref', '-q', '--short', 'HEAD']);
  let repo;
  try {
    const settings = io.settings();
    repo = settings.get('repoOwner') && settings.get('repoName') ? `${settings.get('repoOwner')}/${settings.get('repoName')}` : null;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { copy: 'unread' };
  }
  if (!branch?.startsWith(`${SYSTEM_FOLDER}/install-v`) || !repo) return { copy: 'unmerged' };
  let pr;
  try {
    [pr] = valueOf(portsAt(hostFor(io), repo, { gh: io.gh, env: io.env }).codeHost.prs({ state: 'all', branch, base: 'main', limit: 1 }, ['number', 'state', 'mergeCommit']));
  } catch {
    return { copy: 'unread' };
  }
  if (!pr) return { copy: 'unmerged', branch };
  if (pr.state === 'MERGED') return { copy: 'merged', branch, mergedAs: String(pr.mergeCommit ?? '').slice(0, 7) };
  return { copy: pr.state === 'OPEN' ? 'open' : pr.state === 'CLOSED' ? 'closed' : 'unread', branch, repo, number: Number(pr.number) };
}

/** @param {Io} io */
const checkoutOf = (io) => primaryCheckout(io.root) ?? String(io.root);

/** Each gate account's own .claude.json, for the checkout and the conductors' folder (#432). Throws ConfigError. @param {Io} io @param {string} checkout */
function trustOf(io, checkout) {
  const settings = io.settings();
  const accounts = gateAccounts(settings, { ...io.env, HOME: io.home });
  const conductors = conductorsDir(io.home, settings.get('deployment') ?? null);
  const untrusted = accounts.flatMap((a) => [checkout, conductors].filter((f) => !trusts(io.home, a.dir, f)).map((folder) => ({ name: a.name, command: claudeOn(io.home, a.dir), folder })));
  return { accounts: accounts.map((a) => a.name), conductors, untrusted };
}

/** The checkout's own copy, never the wizard's: --root may name another checkout. @param {string | null} root @returns {string | null} */
export function systemIn(root) {
  if (!root) return null;
  return [path.join(root, SYSTEM_FOLDER), root].find((dir) => fs.existsSync(path.join(dir, 'train', 'dispatch.sh'))) ?? null;
}

/** The command this wizard writes, the only one it writes over: #1179 @param {string | null} deployment */
const wizardCommand = (deployment) => `~/.local/lib/${MACHINE_DIR}/${deployment == null ? '' : `${deployment}/`}notify.sh`;

/** The last assignment wins, as the loader reads it. @param {string} file */
const commandSet = (file) => {
  const text = readIfThere(file);
  return text != null && Boolean(parseEnvLines(text, file, { quote: false }).filter((l) => l.name === VARIABLE).at(-1)?.value.trim());
};

const ON_MAIN = `${AGAIN}: the trains read only what is on origin/main, so their schedule is not offered until then`;
const SECOND_ROUND = 'step 2 of 3: the facts are on `main`; next, the schedule';

/** @param {Io} io @param {string} root @param {string[]} args */
const gitText = (io, root, args) => {
  const r = io.run('git', ['-C', root, ...args]);
  return r.status === 0 ? r.stdout : null;
};

/** #822 C20: each commit ahead of origin/main read against its parent, since the push publishes what the working tree took back. @param {Io} io @param {string} root @param {string} [rev] @returns {string[] | null} null: not read */
function yoursAhead(io, root, rev = 'HEAD') {
  const listed = gitText(io, root, ['log', '--format=%H%x09%P%x09%h %s', `origin/main..${rev}`]);
  if (listed == null) return null;
  const notes = notesFileOf(root);
  const now = new Set((readIfThere(path.join(root, PRODUCT_FILE)) ?? '').split('\n'));
  /** @param {string} rev @param {string} file */
  const at = (rev, file) => gitText(io, root, ['show', `${rev}:${file}`]);
  /** @param {string} sha @param {string} parent @param {string} file */
  const wizards = (sha, parent, file) => {
    const text = at(sha, file);
    if (text == null) return false;
    if (file === CLAUDE_SETTINGS) return pluginChangeAlone(text, at(parent, file));
    if (file === notes) return withAnchor(at(parent, file) ?? '') === text;
    const laid = directionLaid(root, (rel) => at(parent, rel))[file];
    if (laid != null) return laid === text;
    const before = new Set((at(parent, file) ?? '').split('\n'));
    return file === PRODUCT_FILE && text.split('\n').every((line) => before.has(line) || now.has(line));
  };
  return listed.split('\n').filter(Boolean).flatMap((line) => {
    const [sha, parents, named] = line.split('\t');
    const [parent, ...more] = parents.split(' ').filter(Boolean);
    const files = parent && !more.length ? gitText(io, root, ['diff', '--name-only', '-z', parent, sha]) : null;
    return files != null && files.split('\0').filter(Boolean).every((file) => wizards(sha, parent, file)) ? [] : [named];
  });
}

/** @param {string} file */
const besides = (file) => (file === CLAUDE_SETTINGS ? "plugin's entries" : "wizard's");

/** The wizard's own changes reach origin/main before the dispatcher is offered; another change in those files stays the person's (#592). @param {Io} io @returns {{ lines: Line[], commands: import('../wizard.mjs').Command[] }} */
export function onMain(io) {
  const root = String(io.root);
  const off = wizardChangesOff((args) => gitText(io, root, args), root);
  if (off == null) return { lines: [{ mark: MARK.bad, text: `whether the wizard's files are on origin/main could not be read: git -C ${root} fetch origin, ${ON_MAIN}` }], commands: [] };
  if (!off.length) return { lines: [{ mark: MARK.ok, text: `the wizard's files (${PRODUCT_FILE}, the notes' anchor) are on origin/main` }], commands: [] };
  const theirs = off.filter((o) => o.state === 'uncommitted' && o.file === notesFileOf(root) && withAnchor(o.main ?? '') !== readIfThere(path.join(root, o.file)));
  const commit = off.filter((o) => o.state === 'uncommitted' && !theirs.includes(o)).map((o) => o.file);
  const branch = gitText(io, root, ['symbolic-ref', '-q', '--short', 'HEAD'])?.trim();
  /** @type {Line[]} */
  const lines = [{ mark: MARK.bad, text: `not on origin/main yet: ${off.map((o) => `${o.file} (${changeWords(o)})`).join(', ')}; ${branch ? 'the commands below carry the wizard\'s changes alone' : `HEAD is detached: git -C ${root} checkout main`}, ${ON_MAIN}` }];
  for (const o of theirs) lines.push({ mark: MARK.bad, text: `${o.file} holds changes of yours beside the wizard's anchor, which the commands below leave out: git -C ${root} commit -m '<your message>' -- ${o.file}, ${AGAIN}` });
  for (const o of off.filter((o) => o.state === 'yours')) lines.push({ mark: MARK.bad, text: `${o.file} holds changes of yours beside the ${besides(o.file)}, which the commands below leave out: commit it yourself (git -C ${root} commit -m '<your message>' -- ${o.file}) and bring it to origin/main, ${AGAIN}` });
  for (const o of off.filter((o) => o.state === 'ignored')) lines.push({ mark: MARK.bad, text: `git ignores ${o.file} (${o.rule}), so no commit carries it to origin/main: change that rule, ${AGAIN}` });
  if (!branch) return { lines, commands: [] };
  /** @type {import('../wizard.mjs').Command[]} */
  const commands = commit.length ? [{ id: 'product-commit', kind: 'yes', argv: ['git', '-C', root, 'commit', '-m', "Rational Trains: the wizard's facts", '--', ...commit], why: `${commit.join(' and ')} alone, nothing else staged or changed` }] : [];
  if (!commit.length && !off.some((o) => o.state === 'unpushed')) return { lines, commands };
  if (branch !== 'main') return resumed(io, root, branch, { lines, commands });
  const ahead = yoursAhead(io, root);
  const guarded = guardStatus({ cwd: root }).code === 0;
  if (ahead?.length !== 0) return { lines: [...lines, aheadLine(root, ahead, guarded)], commands };
  const unpushed = off.filter((o) => o.state === 'unpushed').map((o) => o.file);
  if (guarded) return { lines, commands: throughBranch(io, root, { files: [...commit, ...unpushed], commit: commands, ahead: aheadOf(io, root, 'HEAD') }) };
  commands.push({ id: 'product-push', kind: 'yes', argv: ['git', '-C', root, 'push', 'origin', 'main'], why: 'a main that takes no push refuses it: then push a branch and open a pull request into main' });
  return { lines, commands };
}

/** @param {string} root @param {string[] | null} ahead null: not read @param {boolean} guarded @returns {Line} */
const aheadLine = (root, ahead, guarded) => ({
  mark: MARK.bad,
  text: ahead ? `main holds commits of yours that origin/main lacks (${ahead.join('; ')}), and no push is offered, which would publish them: ${guarded ? '' : `git -C ${root} push origin main yourself, or `}a branch with a pull request into main, ${AGAIN}` : `which commits main holds ahead of origin/main could not be read, so no push is offered: git -C ${root} fetch origin, ${AGAIN}`,
});

/** @param {Io} io @param {string} root @param {string} rev */
const aheadOf = (io, root, rev) => Number(gitText(io, root, ['rev-list', '--count', `origin/main..${rev}`]) ?? 0) > 0;

/** @param {string} root @param {string} branch @returns {import('../wizard.mjs').Command} */
const mainBack = (root, branch) => ({ id: 'product-main', kind: 'yes', argv: ['git', '-C', root, 'branch', '-f', 'main', 'origin/main'], why: `main back to origin/main: its commits of the wizard's ride ${branch}` });

/**
 * #1950: a facts branch an interrupted run left takes main back to origin/main before its push, once main's commits ahead are the
 * wizard's alone and the branch holds every one of them; otherwise main stays as it is, and the line says why.
 * @param {Io} io @param {string} root @param {string} branch @param {{ lines: Line[], commands: import('../wizard.mjs').Command[] }} o
 */
function resumed(io, root, branch, { lines, commands }) {
  const push = { id: 'product-push', kind: 'yes', argv: ['git', '-C', root, 'push', '-u', 'origin', branch], why: `then open its pull request into main and merge it (any merge method)` };
  if (!branch.startsWith(FACTS_BRANCH) || !aheadOf(io, root, 'main')) return { lines, commands: [...commands, push] };
  const ahead = yoursAhead(io, root, 'main');
  const held = gitText(io, root, ['merge-base', '--is-ancestor', 'main', 'HEAD']) != null;
  const why = ahead == null ? 'which commits it holds ahead of origin/main could not be read' : ahead.length ? `it holds commits of yours that origin/main lacks (${ahead.join('; ')})` : held ? null : `it holds commits that ${branch} lacks`;
  const said = why ? [{ mark: MARK.bad, text: `main is left as it is, not taken back to origin/main: ${why}, so a squash or rebase merge of ${branch} leaves main unable to fast-forward: ${ahead == null ? `git -C ${root} fetch origin` : 'move them to a branch of your own'}, ${AGAIN}` }] : [];
  return { lines: [...lines, ...said], commands: [...commands, ...(why ? [] : [mainBack(root, branch)]), push].map((c, i) => (i ? { ...c, chained: true } : c)) };
}

/** @param {Io} io @returns {string | null} owner/name */
function repoOf(io) {
  try {
    const s = io.settings();
    return s.get('repoOwner') && s.get('repoName') ? `${s.get('repoOwner')}/${s.get('repoName')}` : null;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return null;
  }
}

const GUARDED = 'main takes no push while the push guard is installed';

/**
 * #1870: the wizard's files on a branch of their own and its pull request, each command after the branch's only once the one
 * before it ran. Named by what they hold on origin/main as fetched, so a retry names the same and a later change another; main's
 * own commits of the wizard's ride it, and main goes back to origin/main, so any merge method reaches it as a fast-forward.
 * #1950: a branch of that name is taken again only where its tip is HEAD, else the next free name, so an earlier run's commits stay.
 * @param {Io} io @param {string} root @param {{ files: string[], commit: import('../wizard.mjs').Command[], ahead: boolean }} o
 * @returns {import('../wizard.mjs').Command[]}
 */
function throughBranch(io, root, { files, commit, ahead }) {
  const held = [gitText(io, root, ['rev-parse', 'origin/main']) ?? '', ...files.toSorted().map((f) => `${f}\0${readIfThere(path.join(root, f)) ?? ''}`)].join('\0');
  const named = `${FACTS_BRANCH}${createHash('sha256').update(held).digest('hex').slice(0, 8)}`;
  const head = gitText(io, root, ['rev-parse', 'HEAD'])?.trim();
  const tipOf = (/** @type {string} */ b) => gitText(io, root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`])?.trim() ?? null;
  let branch = named;
  for (let n = 2; ![null, head].includes(tipOf(branch)); n += 1) branch = `${named}-${n}`;
  const repo = repoOf(io);
  const body = `The setup wizard's own files (${files.join(', ')}), alone: ${GUARDED}.`;
  /** @type {import('../wizard.mjs').Command[]} */
  const after = [
    ...commit,
    ...(ahead ? [mainBack(root, branch)] : []),
    { id: 'product-push', kind: 'yes', argv: ['git', '-C', root, 'push', '-u', 'origin', branch], why: repo ? 'then its pull request into main' : 'then open its pull request into main on GitHub' },
    ...(repo ? [{ id: 'product-pr', kind: 'yes', argv: hostFor(io).setup.commands.openPr({ repo, base: 'main', branch, title: "Rational Trains: the wizard's facts", body }), why: `merge it on GitHub (any merge method), ${AGAIN}` }] : []),
  ];
  const switched = tipOf(branch) == null ? ['switch', '-c', branch] : ['switch', branch];
  return [{ id: 'product-branch', kind: 'yes', argv: ['git', '-C', root, ...switched], why: `${GUARDED}: a branch of its own for the wizard's files, every other change of yours left as it is` }, ...after.map((c) => ({ ...c, chained: true }))];
}

/** The checkout's own push-guard.mjs on the primary checkout, null from a copy that has none. @param {Io} io @param {string | null} system @param {string[]} args */
function guardRun(io, system, args) {
  const guard = system && path.join(system, 'train', 'push-guard.mjs');
  if (!guard || !fs.existsSync(guard)) return null;
  const r = io.run(process.execPath, [guard, ...args, '--root', checkoutOf(io)]);
  return { said: r.stdout.trim().split('\n').filter(Boolean), why: r.stderr.trim().split('\n')[0] || `exit ${r.status}`, ok: r.status === 0, command: `node ${guard} ${args.join(' ')} --root ${checkoutOf(io)}` };
}

/** #1870: the push guard installed with the schedule, a dry run's by its --dry-run; a hook it keeps away from names the line to add. @param {Io} io @param {string | null} system @returns {Line[]} */
function guardLines(io, system) {
  const r = guardRun(io, system, ['--install', ...(io.dryRun ? ['--dry-run'] : [])]);
  if (!r) return [];
  if (r.ok) return r.said.map((text) => ({ mark: io.dryRun ? MARK.notMine : MARK.ok, text }));
  const [first, ...rest] = r.said.length ? r.said : [`push guard: not installed (${r.why}): \`${r.command}\`, ${AGAIN}`];
  return [{ mark: MARK.bad, text: first }, ...rest.map((text) => ({ mark: '', text }))];
}

/** @param {Io} io @param {string | null} system @returns {Line[]} */
function guardBack(io, system) {
  const r = guardRun(io, system, ['--status']);
  return r ? [{ mark: r.ok ? MARK.ok : MARK.bad, text: r.said[0] ?? `push guard: not read (${r.why}): \`${r.command}\`` }] : [];
}

/**
 * #2156: the factory's allow rules into the product's settings before its files go to main, every other rule and key kept; the
 * system's own root, and a file git ignores, are left. @param {Io} io @returns {Line[]}
 */
export function allowLines(io) {
  const root = String(io.root);
  const copy = copyVersion(root)?.version;
  if (!copy || compareVersions(copy, ALLOW_SINCE) < 0) return [];
  let before, after;
  try {
    before = readClaudeSettings(root);
    after = withRules(before);
  } catch (error) {
    return [{ mark: MARK.bad, text: `${/** @type {Error} */ (error).message}, ${AGAIN}` }];
  }
  if (!after) return [{ mark: MARK.ok, text: `the factory's allow rules: in ${CLAUDE_SETTINGS}` }];
  const rule = ignoringRule(gitText(io, root, ['check-ignore', '-v', '--', CLAUDE_SETTINGS]));
  if (rule) return [{ mark: MARK.notMine, text: `the factory's allow rules: not written, since git ignores ${CLAUDE_SETTINGS} (${rule}) and they would never reach your trains` }];
  const added = missingRules(before);
  const said = [{ mark: io.dryRun ? MARK.notMine : MARK.ok, text: `${io.dryRun ? 'would write' : 'wrote'} the factory's ${added.length} allow rule(s) into ${CLAUDE_SETTINGS}, every other rule and key kept, so the trains' own read-only commands run without a prompt:` }, ...added.map((r) => ({ mark: '', text: `  + ${r}` }))];
  if (io.dryRun) return said;
  writeClaudeSettings(root, after);
  const known = before ? null : io.run('git', ['-C', root, 'add', '--intent-to-add', '--', CLAUDE_SETTINGS]);
  return known && known.status !== 0 ? [...said, { mark: MARK.bad, text: `git did not take ${CLAUDE_SETTINGS} as a new file, so no commit below carries it: git -C ${root} add --intent-to-add -- ${CLAUDE_SETTINGS}, ${AGAIN}` }] : said;
}

/**
 * #2156: auto mode's lines naming the factory in each conductor account's own settings, read only: the classifier reads them from
 * there alone, never from a product's settings, and no session writes an account's settings, so they are the operator's to add.
 * @param {Io} io @returns {Line[]}
 */
export function autoModeLines(io) {
  const accounts = conductorAccounts(io);
  if (!accounts) return [];
  const lacking = accounts.filter((a) => !knowsFactory(readAccount(accountSettings(a.dir))));
  if (!lacking.length) return [{ mark: MARK.ok, text: `auto mode knows the factory: the lines naming ${FACTORY} in ${accounts.map((a) => where(io, a)).join(', ')}` }];
  return [
    { mark: MARK.notMine, text: `auto mode's lines for the factory, your own step, which no session takes: add them to "autoMode": { "environment": [...] } in ${lacking.map((a) => where(io, a)).join(' and ')}, after "$defaults" (or in a session of that account: /permissions, its Auto mode tab); auto mode reads them from an account's own settings alone, never from ${CLAUDE_SETTINGS}, and without them it refuses the trains' releases and reviews as unsanctioned:` },
    { mark: '', text: autoModeBlock().join('\n') },
  ];
}

/** The conductors' accounts, null where the settings name none readable. @param {Io} io @returns {{ name: string, dir: string }[] | null} */
function conductorAccounts(io) {
  try {
    return gateAccounts(io.settings(), { ...io.env, HOME: io.home });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return null;
  }
}

/** @param {Io} io @param {{ name: string, dir: string }} a */
const where = (io, a) => `${tilde(accountSettings(a.dir), io.home)} (${a.name})`;

/** #2377: the line each conductor account's own settings lack for the announcements, read only, as rt-setup hands it over. @param {Io} io @returns {Line[]} */
export function inboundLines(io) {
  const lacking = launched(conductorAccounts(io) ?? [], { ...io.env, HOME: io.home }, io.home).filter((a) => !acceptsInbound(readAccount(accountSettings(a.dir))));
  if (!lacking.length) return [];
  return [{ mark: MARK.notMine, text: `the conductors' announcements, your own step, which no session takes: add the line ${INBOUND_LINE} to ${lacking.map((a) => where(io, a)).join(' and ')}; without it an announcement to a conductor, which runs without a person, expires unread after 5 minutes` }];
}

/** @param {{ conductors: string, accounts: string[], untrusted: { name: string, command: string, folder: string }[] }} trust @param {string} checkout @returns {Line[]} */
function trustLines(trust, checkout) {
  if (!trust.untrusted.length) return [{ mark: MARK.ok, text: `Claude Code trusts your product's folder and the trains' (${trust.conductors})${trust.accounts.length > 1 ? `, in every account (${trust.accounts.join(', ')})` : ''}` }];
  const made = fs.existsSync(trust.conductors);
  const asked = trust.untrusted.filter((a) => made || a.folder === checkout);
  const later = asked.length < trust.untrusted.length ? [{ mark: MARK.notMine, text: `the trust of the trains' folder (${trust.conductors}) is asked once this step's run has made it, not in a dry run` }] : [];
  return [...asked.map((a) => {
    const ours = a.folder === checkout;
    const who = trust.accounts.length === 1 && a.command === 'claude' ? 'Claude Code' : `Claude Code's account ${a.name}`;
    return { mark: MARK.bad, text: `${who} does not trust ${ours ? "your product's folder" : "the trains' folder"} yet: ${openOnce(a.command, a.folder)}, ${AGAIN}; ${ours ? "a train works there when its account does not trust the trains' folder" : 'each train works there'}` };
  }), ...later];
}

/** @param {string[]} lines @returns {Line[]} */
export function machineLines(lines) {
  let group = '';
  return lines.slice(1).flatMap((line) => {
    if (!line.startsWith(' ')) {
      group = line;
      return [];
    }
    const [mark, ...rest] = [...line.trim()];
    return group === 'This machine' ? [{ mark, text: rest.join('').trimStart() }] : [];
  });
}

/** Only once the crontab names this deployment's checkout, whose origin/main holds the skills: #425 @param {string | null} system @param {boolean} installed @param {Io} io @returns {Line[]} */
export function pointerLines(system, installed, io) {
  const script = system && path.join(system, 'lib', 'skills.mjs');
  if (!script || !fs.existsSync(script)) return [];
  if (!installed) return [{ mark: MARK.notMine, text: "skill pointers: none written, as the schedule is not installed; its first run writes them" }];
  const r = io.run(process.execPath, [script, '--pointers', ...(io.dryRun ? ['--dry-run'] : [])]);
  const last = r.stdout.trim().split('\n').at(-1) ?? '';
  return [{ mark: r.status === 0 ? MARK.ok : MARK.bad, text: r.status === 0 ? last : `skill pointers: not written (${last || r.stderr.trim().split('\n')[0] || `exit ${r.status}`}): \`node ${script} --pointers\`, ${AGAIN}` }];
}

const valid = (/** @type {string} */ variable) => (/** @type {string} */ v) => isValid(/** @type {import('../../../lib/settings.mjs').Entry} */ (REGISTRY.find((e) => e.variable === variable)), v);
const WORDS = 'a program and its arguments, separated by single spaces, with no quotes, pipes, $ or semicolons';
export const HOOK_QUESTIONS = Object.freeze([
  { id: 'follows', variable: 'RT_PRIMARY_FOLLOWS_MAIN', default: 'yes', valid: /^(?:yes|no)$/, essential: true, text: "When a Claude Code session starts here, bring this folder up to date with main on GitHub, when it is safe (on main, no file changed, not in use), so no session works from old rules? (recommended)", why: `written to ${ENV_FILE}; yes adds one entry to the settings of each of your Claude Code accounts` },
  { id: 'busy', variable: 'RT_PRIMARY_BUSY_COMMAND', default: 'none', valid: valid('RT_PRIMARY_BUSY_COMMAND'), text: `Is there a command that tells whether this folder is in use, so it is never updated under you? It runs here before each update, and its success means "in use" (a check that your dev server runs, say). Give it as ${WORDS}; or none`, why: `written to ${ENV_FILE}, unless ${PRODUCT_FILE} holds it` },
  { id: 'afterMove', variable: 'RT_PRIMARY_AFTER_MOVE_COMMAND', default: 'none', valid: valid('RT_PRIMARY_AFTER_MOVE_COMMAND'), text: `A command to run here in the background after each update (your product's install, say), as ${WORDS}; or none`, why: `its output goes to a log file on this machine; written to ${ENV_FILE}, unless ${PRODUCT_FILE} holds it` },
]);

/** A file's diff is data, one line each, as the deployment step shows it. @param {string[]} diff @returns {Line[]} */
const diffLines = (diff) => diff.map((d) => ({ mark: '', text: `  ${d}` }));

/** A held value is the operator's newest answer, ahead of the files it waits to be written to: #533 @param {{ held?: string | null, local: string | null, project: string | null }} at */
const hookValue = (at) => at.held ?? at.local ?? at.project ?? null;

/** Asked once, as telemetry is: again only with --only machine-install, the push too where the wizard wrote its command (#1179). @param {any} facts @param {import('../wizard.mjs').Ctx} [ctx] @returns {Record<string, string>} */
function settled(facts, ctx) {
  const only = ctx?.steps?.join() === 'machine-install';
  const push = facts.pushWritten ? 'the push command this wizard wrote: `--only machine-install` asks again' : "this installation's own push command, which the wizard never changes";
  const hook = facts.hook && !only ? HOOK_QUESTIONS.flatMap((q) => (hookValue(facts.hook[q.variable]) == null ? [] : [[q.id, `${q.variable}=${hookValue(facts.hook[q.variable])}${facts.hook[q.variable].held == null ? '' : ", held for the schedule's next run"}`]])) : [];
  return Object.fromEntries([...(facts.pushOn && !(only && facts.pushWritten) ? [['push', push]] : []), ...hook]);
}

/**
 * Each answer where its key lives (the env file, or the product file that alone holds it), then the checkout's own installer: #428.
 * The env file's answers wait for the dispatcher's tick while its copy is older, and the installer with them: #533
 * @param {any} facts @param {Record<string, unknown>} answers @param {Io} io @param {string | null} system @returns {Line[]}
 */
export function hookLines(facts, answers, io, system) {
  if (!facts.hook) return [];
  /** @type {Line[]} */
  const lines = [];
  /** @type {Map<string, { variable: string, value: string }[]>} */
  const byFile = new Map();
  for (const q of HOOK_QUESTIONS.filter((x) => Object.hasOwn(answers, x.id))) {
    const at = facts.hook[q.variable];
    if (String(answers[q.id]) === (at.local ?? at.project)) continue;
    const file = path.join(String(io.root), at.local == null && at.project != null ? PRODUCT_FILE : ENV_FILE);
    byFile.set(file, [...(byFile.get(file) ?? []), { variable: q.variable, value: String(answers[q.id]) }]);
  }
  const envFile = path.join(String(io.root), ENV_FILE);
  let held = false;
  /** @type {{ variable: string, value: string }[]} */
  let kept = [];
  try {
    const places = placesOf({ env: io.env, home: io.home, checkout: () => checkoutOf(io), deployment: io.settings().get('deployment') ?? null });
    const older = olderCopy(systemIn(places.worktree), system);
    const answered = new Set(HOOK_QUESTIONS.filter((q) => Object.hasOwn(answers, q.id)).map((q) => q.variable));
    kept = heldEntries(places.stateDir).filter((e) => !answered.has(e.variable) && e.value !== facts.hook[e.variable]?.local);
    const toEnv = [...kept, ...(byFile.get(envFile) ?? [])];
    const holding = older ? toEnv : [];
    if (older) byFile.delete(envFile);
    else if (toEnv.length) byFile.set(envFile, toEnv);
    if (holding.length) {
      held = true;
      const plan = planFile({ file: envFile, level: 'local', entries: holding });
      if (!io.dryRun) holdKeys(places.stateDir, { file: envFile, entries: holding });
      lines.push({ mark: io.dryRun ? MARK.notMine : MARK.ok, text: `${io.dryRun ? 'would hold' : 'held'} for the schedule's next run, whose copy of the system (${older}) is older and would refuse them: that run writes them to ${ENV_FILE} and installs the session hook:` }, ...diffLines(plan.diff));
    }
    for (const [file, entries] of byFile) {
      const plan = planFile({ file, level: path.basename(file) === PRODUCT_FILE ? 'project' : 'local', entries });
      if (!io.dryRun) applyFile(plan);
      lines.push({ mark: io.dryRun ? MARK.notMine : MARK.ok, text: `${io.dryRun ? 'would write' : 'written to'} ${path.basename(file)}:` }, ...diffLines(plan.diff));
    }
    if (!holding.length && !io.dryRun) holdKeys(places.stateDir, null);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return [...lines, { mark: MARK.bad, text: settingsRefused(error) }];
  }
  if (held) return lines;
  const script = system && path.join(system, 'lib', 'session-hook-install.mjs');
  if (!script || !fs.existsSync(script)) return lines;
  const follows = String(answers.follows ?? kept.find((e) => e.variable === 'RT_PRIMARY_FOLLOWS_MAIN')?.value ?? facts.hook.RT_PRIMARY_FOLLOWS_MAIN.local ?? 'no') === 'yes' ? 'yes' : 'no';
  const r = io.run(process.execPath, [script, '--install', '--repo', checkoutOf(io), '--follows', follows, ...(io.dryRun ? ['--dry-run'] : [])]);
  const last = r.stdout.trim().split('\n').at(-1) ?? '';
  return [...lines, { mark: r.status === 0 ? MARK.ok : MARK.bad, text: r.status === 0 ? last : `session hook: not installed (${last || r.stderr.trim().split('\n')[0] || `exit ${r.status}`}): \`node ${script} --install\`, ${AGAIN}` }];
}

/** #732: offered until installed, so asked once; the person's own ~/bin/tw is named, never touched. @param {string} system @param {string} home @param {import('../wizard.mjs').Command[]} commands @returns {Line[]} */
function twLines(system, home, commands) {
  const state = twState({ from: system, home });
  const p = twPlaces(home);
  const own = fs.existsSync(p.own) ? [{ mark: MARK.notMine, text: `${p.own} is your own and is never touched: it can go, as tw finds every deployment here by itself` }] : [];
  if (state === 'none') return [];
  if (state === 'current') return [{ mark: MARK.ok, text: `tw, every deployment's train-watch in one dashboard: installed as ${p.link}` }, ...own];
  if (state === 'foreign') return [{ mark: MARK.notMine, text: `tw: ${p.link} is not this system's, so it is not linked there: \`node ${path.join(system, 'train', 'machine.mjs')} --tw\` installs its copy, ${p.copy}` }, ...own];
  commands.push({ id: 'tw', kind: 'yes', argv: [process.execPath, path.join(system, 'train', 'machine.mjs'), '--tw'], why: `tw, every deployment's train-watch on this machine in one dashboard: a copy of the machine's own in ${path.dirname(p.copy)}, linked as ${p.link}; the last uninstall here removes it` });
  return own;
}

/**
 * #2011: the Factory Center hub as this machine's service, offered until its unit or LaunchAgent is there. An offer the person runs,
 * never the wizard's command: it stops a hub that runs and waits for the new one to serve, which no step should hold the install on.
 * @param {string} system @param {string} home @returns {Line[]}
 */
function hubLines(system, home) {
  if (!fs.existsSync(path.join(system, 'train', 'systemd', HUB_UNIT))) return [];
  const [service] = hubFiles({ home });
  if (fs.existsSync(service)) return [{ mark: MARK.ok, text: `the Factory Center hub: this machine's service (${service}), restarted on each update's code` }];
  return [{ mark: MARK.notMine, text: `the Factory Center hub is not this machine's service yet: \`node ${path.join(system, 'train', 'machine.mjs')} --hub\` makes it one, from the dispatcher's worktree, on the running hub's address, started again on each update's code; the last uninstall here removes it` }];
}

/**
 * #1340: the journal's pull where the journal is BigQuery, or where a record of it stays to be taken out; none from a copy
 * that has no installer. @param {Io} io @param {string} system @returns {import('../wizard.mjs').Command[]}
 */
function pullCommand(io, system) {
  const script = path.join(system, 'train', 'journal-pull-schedule.mjs');
  if (!fs.existsSync(script)) return [];
  let off;
  let recorded;
  let every;
  try {
    const settings = io.settings();
    off = googleCloudOff(settings);
    every = pullMinutes(settings);
    recorded = recordIn(stateDir(io.home, settings.get('deployment') ?? null)) != null;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return [];
  }
  if (off && !recorded) return [];
  const why = off ? "the journal's pull taken out, as the journal is local now (RT_GCP_PROJECT=none)" : `the journal's pull from BigQuery every ${every} minutes, one per dataset on this machine: a crontab line on Linux, a LaunchAgent on macOS`;
  return [{ id: 'journal-pull', kind: 'terminal', argv: [process.execPath, script, off ? '--remove' : '--install'], why }];
}

/** @param {string} branch @param {Io} io */
function mergedBack(branch, io) {
  const now = copyState(io);
  const merged = now.copy === 'merged';
  const as = now.mergedAs ? ` as ${now.mergedAs}` : '';
  const said = merged ? `the install pull request of ${branch} merged${as}: run this step again, which offers the way back to main first, then its next round` : `the install pull request of ${branch} is not merged yet: merge it on GitHub by the method your repository takes, ${AGAIN}`;
  return { lines: [{ mark: '', text: 'after the commands, read back:' }, { mark: merged ? MARK.ok : MARK.bad, text: said }], status: 1, commands: [] };
}

/** @param {{ check?: (root: string | null) => Promise<{ lines: string[] }> }} [o] @returns {import('../wizard.mjs').Step} */
export function machineInstallStep({ check = (root) => checkDeployment(defaultIo({ root })) } = {}) {
  /** @type {WeakMap<object, Line[]>} */
  const held = new WeakMap();
  /** @type {WeakSet<object>} */
  const waiting = new WeakSet();
  /** @type {WeakSet<object>} */
  const merging = new WeakSet();
  return {
    id: 'machine-install',
    title: "This machine's install: the system's files on main, the schedule that starts your trains and the watchdog that guards it, notices to your phone (optional), and Claude Code's trust of the folders",
    detect: (io, ctx) => {
      try {
        platformOf(standIn(io.env));
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
        return { refused: `OS: ${error.message}` };
      }
      const copy = copyState(io);
      if (copy.copy !== 'merged' && copy.copy !== 'absent') return copy;
      const notify = readIfThere(machinePath(io.home, 'notify.env'));
      try {
        const s = io.settings();
        const name = s.get('deployment') ?? null;
        const held = new Map(heldEntries(placesOf({ env: io.env, home: io.home, checkout: () => checkoutOf(io), deployment: name }).stateDir).map((e) => [e.variable, e.value]));
        const hook = Object.fromEntries(HOOK_QUESTIONS.map((q) => [q.variable, { local: s.atLevel(q.variable, 'local'), project: s.atLevel(q.variable, 'project'), held: held.get(q.variable) ?? null }]));
        const d = /** @type {any} */ (ctx?.facts?.deployment);
        // The deployment step writes a new installation's name after this detect: until then the machine's files read are another's. #733
        const ours = d == null || d.refused != null || d.unnamed === true || (d.deployment != null && d.deployment === name);
        const push = machinePath(io.home, localFilesOf(name)[0]);
        const text = ours ? readIfThere(push) : null;
        const last = text == null ? null : (parseEnvLines(text, push, { quote: false }).findLast((l) => l.name === VARIABLE)?.value.trim() ?? null);
        const pushOn = ours && Boolean(s.atLevel('notifyCommand', 'local')?.trim());
        const removed = installOf(io.home, name)?.removed != null || d?.other != null;
        const pushIn = last ? `~/.config/${path.basename(path.dirname(push))}/${path.basename(push)}` : null;
        return { ...copy, ...trustOf(io, checkoutOf(io)), topic: pushChannelVerdict(notify).ok === true, pushOn, pushNo: last === '', pushWritten: pushOn && last === wizardCommand(name), pushIn, fresh: !ours || removed, hook };
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        return { ...copy, settings: settingsRefused(error) };
      }
    },
    questions: (facts, ctx) => {
      const done = settled(facts, ctx);
      const follows = facts.hook?.RT_PRIMARY_FOLLOWS_MAIN;
      // A no is written as an empty push command (#726); before it, a run that answered the session hook answered the push too (#687), unless the name starts again: #733
      const declined = facts.pushNo === true || (!facts.fresh && follows != null && (follows.held ?? follows.local) != null);
      return [
        { id: 'push', text: "Send the trains' notices to your phone? (recommended)", default: 'yes', ...(facts.pushWritten ? { current: 'yes' } : declined ? { current: 'no' } : {}), why: 'optional: without it nothing is sent, and the check marks both phone items ➖', valid: /^(?:y|yes|n|no|true|false)$/i, essential: true },
        ...(facts.hook
          ? HOOK_QUESTIONS.map(({ variable, ...q }) => {
              const now = hookValue(facts.hook[variable]);
              return { ...q, default: now ?? q.default, ...(now == null ? {} : { current: now }) };
            })
          : []),
      ].filter((q) => !Object.hasOwn(done, q.id));
    },
    settled,
    apply: (facts, answers, io) => {
      /** @type {Line[]} */
      const lines = [];
      const ok = (/** @type {string} */ text) => lines.push({ mark: MARK.ok, text });
      const bad = (/** @type {string} */ text) => lines.push({ mark: MARK.bad, text });
      const none = (/** @type {string} */ text) => lines.push({ mark: MARK.notMine, text });
      const done = () => ({ lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands });
      /** @type {import('../wizard.mjs').Command[]} */
      const commands = [];
      const until = 'the trains start from main, so nothing below is offered until then';
      const root = String(io.root);
      const record = recordWords(root);
      if (facts.refused) bad(facts.refused);
      else if (facts.copy === 'unmerged') bad(`${record} is not on origin/main yet: merge the install pull request, then git -C ${root} fetch origin, ${AGAIN}; ${until}`);
      else if (facts.copy === 'open') {
        bad(`${record} is not on main yet, as the install pull request of ${facts.branch} is open: ${hostFor(io).setup.commands.mergeSaid(facts.number)} (any merge method), or the command below on your yes, ${AGAIN}; ${until}`);
        commands.push({ id: 'install-merge', kind: 'yes', argv: hostFor(io).setup.commands.mergePr(facts.repo, facts.number), why: 'the install pull request, merged into main with a merge commit: a repository that takes none refuses it, then merge it on GitHub by its own method', timeoutMs: 120_000 });
        merging.add(facts);
      }
      else if (facts.copy === 'closed') bad(`${record} is not on main, as the install pull request of ${facts.branch} was closed unmerged: ${hostFor(io).setup.commands.mergeSaid(facts.number, true)}, ${AGAIN}; ${until}`);
      else if (facts.copy === 'unread') bad(`whether ${record} is on origin/main could not be read: git -C ${root} fetch origin, ${AGAIN}; ${until}`);
      else if (facts.settings) bad(facts.settings);
      if (lines.length) return done();
      if (facts.copy === 'absent') none(`no ${COPY_FILE}: the system's own checkout, so no copy to wait for`);
      else ok(facts.mergedAs ? `${record} is on main: the install pull request of ${facts.branch} merged as ${facts.mergedAs}` : `${record} is on origin/main`);
      lines.push(...allowLines(io));
      const shared = onMain(io);
      lines.push(...shared.lines);
      if (shared.lines.some((l) => l.mark === MARK.bad)) {
        commands.push(...shared.commands);
        waiting.add(facts);
        return done();
      }

      const checkout = checkoutOf(io);
      let trust;
      try {
        // Read again: on a first install the deployment step writes RT_DEPLOYMENT after this step's detect. #555
        trust = trustOf(io, checkout);
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        bad(settingsRefused(error));
        return done();
      }
      if (!io.dryRun) fs.mkdirSync(trust.conductors, { recursive: true });
      // #1105: the trust is asked last, and never of a folder a dry run has not made
      const trusted = () => lines.push(...autoModeLines(io), ...inboundLines(io), ...trustLines(trust, checkout));

      const system = systemIn(io.root);
      const why = 'the crontab line and the systemd instance on Linux, the LaunchAgents on macOS';
      if (!system) bad(`this folder holds no copy of the system to install the schedule and the watchdog from: git -C ${checkout} pull, ${AGAIN}`);
      else {
        commands.push({ id: 'dispatcher', kind: 'terminal', argv: [path.join(system, 'train', 'dispatch.sh'), '--install'], why: `the schedule that starts your trains: ${why}` });
        commands.push({ id: 'watchdog', kind: 'terminal', argv: [process.execPath, path.join(system, 'train', 'machine.mjs'), '--watchdog'], why: `the watchdog that guards the schedule, and its timer: ${why}` });
        commands.push(...pullCommand(io, system));
        lines.push(...twLines(system, io.home, commands), ...hubLines(system, io.home));
      }
      lines.push(...hookLines(facts, answers, io, system), ...guardLines(io, system));

      // Another deployment's topic in notify.env is not this one's answer. #661
      // Only --only machine-install asks again, and only of the command this wizard wrote: #1179
      const reopened = facts.pushWritten === true && Object.hasOwn(answers, 'push');
      if (facts.pushOn && !reopened) ok(facts.pushWritten ? `the push: on, not asked: the push command this wizard wrote, in ${facts.pushIn}, which \`--only machine-install\` asks again, so the check reads its items` : `the push: on, not asked: this installation has its own push command already, in ${facts.pushIn ?? `another of this machine's settings files (${ENV_FILE} or ~/.config/${MACHINE_DIR}/)`}, kept as it is (the wizard turns off only the one it wrote), so the check reads its items`);
      const declined = (!facts.pushOn || reopened) && !YES.test(String(answers.push ?? 'yes'));
      let deployment;
      let elsewhere;
      try {
        const settings = io.settings();
        deployment = settings.get('deployment') ?? null;
        elsewhere = Boolean(settings.atLevel('notifyCommand', 'local')?.trim());
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        bad(settingsRefused(error));
        return done();
      }
      const name = localFilesOf(deployment)[0];
      // Where the loader reads it: the folder's old name while only it has the file (#494).
      const file = machinePath(io.home, name);
      const dir = path.dirname(file);
      if (declined) {
        // The watchdog's unit names notify.sh whatever the answer: this empty line is the no its copy reads, #726
        const at = `~/.config/${path.basename(dir)}/${name}`;
        const ends = `${reopened ? ', over the push command this wizard wrote' : ''}, so the watchdog sends nothing to your phone either, and the check reads both push items ➖`;
        try {
          const plan = planFile({ file, level: 'local', entries: [{ variable: VARIABLE, value: '', builtValue: true }] });
          if (io.dryRun) none(`the push: no, which would be written to ${at} as an empty push command${ends} (a dry run):`), lines.push(...diffLines(plan.diff));
          else {
            if (plan.changed) {
              fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
              applyFile(plan);
            }
            none(`the push: no, written to ${at} as an empty push command${ends}`);
          }
        } catch (error) {
          if (!(error instanceof ConfigError)) throw error;
          bad(settingsRefused(error));
        }
        trusted();
        held.set(facts, lines);
        return done();
      }
      if (facts.topic) ok(`the push channel: NTFY_TOPIC in ${NOTIFY_FILE}`);
      else bad(`the push channel: ${TOPIC_HOW}`);
      try {
        if (commandSet(file)) ok(`the push command: already set in ~/.config/${path.basename(dir)}/${name}, kept as it is`);
        // One value has one home among the local files (lib/settings.mjs): a second one would stop every load.
        else if (elsewhere) ok(`the push command: already set in another of this machine's settings files (${ENV_FILE} or ~/.config/${MACHINE_DIR}/), kept there`);
        else {
          const plan = planFile({ file, level: 'local', entries: [{ variable: VARIABLE, value: wizardCommand(deployment), builtValue: true }] });
          if (io.dryRun) none(`the push command, the watchdog's own push script, would be written to ~/.config/${path.basename(dir)}/${name} (a dry run):`), lines.push(...diffLines(plan.diff));
          else {
            fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
            applyFile(plan);
            ok(`the push command written to ~/.config/${path.basename(dir)}/${name}: the watchdog's own push script, so the schedule pushes too`);
          }
        }
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        bad(settingsRefused(error));
      }
      trusted();
      commands.push({ id: 'notify-test', kind: 'yes', argv: [path.join(io.home, '.local', 'lib', MACHINE_DIR, ...(deployment == null ? [] : [deployment]), 'notify.sh'), '--test'], why: 'one test push to your phone, through the installed copy' });
      held.set(facts, lines);
      return done();
    },
    after: async (facts, io) => {
      if (merging.has(facts)) return mergedBack(facts.branch, io);
      if (waiting.has(facts)) {
        const again = onMain(io).lines;
        const on = again.every((l) => l.mark === MARK.ok);
        return { lines: [{ mark: '', text: 'after the commands, read back:' }, ...again, ...(on ? [{ mark: MARK.notMine, text: `${SECOND_ROUND}, which this step offers when you run it again` }] : [])], status: 1, commands: [], ...(on ? { stage: SECOND_ROUND } : {}) };
      }
      const system = systemIn(io.root);
      const status = system ? io.run(path.join(system, 'train', 'dispatch.sh'), ['--status']) : null;
      const installed = status?.status === 0 && /^== installed:/m.test(status.stdout);
      const back = [
        { mark: '', text: 'after the commands, read back:' },
        { mark: installed ? MARK.ok : MARK.bad, text: installed || !system ? `the schedule: ${installed ? 'installed' : 'not installed'}` : `the schedule: not installed (its output is not shown): \`${path.join(system, 'train', 'dispatch.sh')} --install\` in your own terminal, ${AGAIN}` },
        ...pointerLines(system, installed, io),
        ...(system && twState({ from: system, home: io.home }) === 'stale' ? [{ mark: MARK.notMine, text: `tw: not installed: \`node ${path.join(system, 'train', 'machine.mjs')} --tw\`, when you want it` }] : []),
        ...machineLines((await check(io.root)).lines),
        ...guardBack(io, system),
        ...(held.get(facts) ?? []).filter((l) => l.mark === MARK.bad),
      ];
      return { lines: back, status: back.some((l) => l.mark === MARK.bad) ? 1 : 0, commands: [] };
    },
  };
}

export const step = machineInstallStep();
