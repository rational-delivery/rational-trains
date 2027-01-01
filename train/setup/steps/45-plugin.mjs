// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { SYSTEM_DIR } from '../../../ci/copy-integrity.mjs';
import { sourceHost } from '../../../lib/code-host/hosts.mjs';
import { activationLock, holdActivation } from '../../../lib/files.mjs';
import { accountEntries, accountPlan, stillOurs, writeAccount } from '../../../lib/plugin-accounts.mjs';
import { copyVersion, POINTER_READERS_SINCE } from '../../../lib/plugin-version.mjs';
import { compareReleases } from '../../../lib/release.mjs';
import { machineDeployments } from '../../../lib/skill-pointers.mjs';
import { sourceOf, systemPrefix, systemRoot } from '../../../lib/system-root.mjs';
import { rtVersion } from '../../../lib/version.mjs';
import { MARK } from '../../deployment.mjs';
import { ignoringRule } from '../../wizard-changes.mjs';
import { DEFAULT_SOURCE, localScope } from '../bootstrap.mjs';
import { gateAccounts } from '../claude-accounts.mjs';
import { accountCommands, catalog, changeLines, CLAUDE_SETTINGS, copyRelease, enables, installedSkills, merged, OWN_REPOSITORY, pinnedSource, pluginEntries, readClaudeSettings, registered, ruledEntries, skillsIn, teammateInstall, teammateSteps, unruled, writeClaudeSettings } from '../../../lib/plugin-settings.mjs';
import { AGAIN, NO_PRODUCT } from './40-product.mjs';

/**
 * @typedef {{ refused?: string, own?: boolean, on?: boolean, enabled?: boolean, ruled?: boolean, repo?: string, local?: string | null, user?: boolean, mine?: boolean, behind?: string[] }} Facts
 *   enabled: the product's settings turn the plugin on, its marketplace named there or not; mine: the answer user was given on this machine,
 *   by the setup's record, or by hand where every account holds all it would write; behind: what keeps one plugin from serving every product of the machine
 * @typedef {import('../../../lib/plugin-settings.mjs').Catalog} Catalog
 */

/** #2869: the answers before there were three, still read. @type {Readonly<Record<string, string>>} */
const WAS = Object.freeze({ yes: 'project', no: 'skip', true: 'project', false: 'skip' });

/** #2306: Desktop's /plugin installs at user scope, with no dialog. @param {import('../wizard.mjs').Io} io @param {ReturnType<typeof catalog>} cat */
const userScope = (io, cat) => {
  try {
    const file = path.join(io.env?.CLAUDE_CONFIG_DIR || path.join(io.home, '.claude'), 'settings.json');
    return JSON.parse(fs.readFileSync(file, 'utf8'))?.enabledPlugins?.[cat.key] === true;
  } catch {
    return false;
  }
};

/** git's rule that ignores the file, as `check-ignore -v` names it; null: not ignored, or git could not say. @param {import('../wizard.mjs').Io} io @param {string} file */
const ignoreRule = (io, file) => {
  const r = io.run('git', ['-C', String(io.root), 'check-ignore', '-v', '--', file]);
  return r.status === 0 ? ignoringRule(r.stdout) : null;
};

/** @param {unknown} error */
const wordsOf = (error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 200);

/** Each account's folder once: RT_CLAUDE_ACCOUNTS, else ~/.claude. @param {import('../wizard.mjs').Io} io */
const accountsOf = (io) => [...new Set(gateAccounts(io.settings(), { ...io.env, HOME: io.home }).map((a) => a.dir))];

/** The skills an account lists from the plugin it holds, else those it will once it is installed. @param {string} account @param {string} repo @param {Catalog} cat */
function entriesFor(account, repo, cat) {
  const installed = installedSkills(account, cat.key);
  return (/** @type {import('../../../lib/plugin-settings.mjs').Json | null} */ value) => accountEntries(value, repo, installed.length ? installed : skillsIn(systemRoot()), cat);
}

/** @param {import('../wizard.mjs').Io} io @param {string} repo @param {Catalog} cat */
function answeredUser(io, repo, cat) {
  try {
    const there = accountsOf(io).filter((dir) => fs.existsSync(dir));
    return there.some((dir) => stillOurs(io.home, dir)) || (there.length > 0 && there.every((dir) => !accountPlan(dir, entriesFor(dir, repo, cat)).lines.length));
  } catch {
    return false;
  }
}

/** #2869: a release from before POINTER_READERS_SINCE keeps its own version check, so one plugin serves every product only where none is. @param {import('../wizard.mjs').Io} io @param {string} root @returns {string[]} */
function behindOf(io, root) {
  const old = (/** @type {string} */ name, /** @type {string | null | undefined} */ version) => (version && compareReleases(version, POINTER_READERS_SINCE) >= 0 ? [] : [`${name} (${version ?? 'its release is not read'})`]);
  try {
    const { deployments, unread } = machineDeployments({ env: /** @type {NodeJS.ProcessEnv} */ ({ ...io.env, HOME: io.home }), run: (file, args, o) => ({ ...io.run(file, args, { timeoutMs: o?.timeout }), error: null }) });
    return [...old('this product', copyVersion(root)?.version), ...deployments.flatMap((d) => old(d.repo, rtVersion(path.join(d.system, 'VERSION')))), ...unread];
  } catch (error) {
    return [`unread: this machine's schedule (${wordsOf(error)})`];
  }
}

/** @param {string[]} behind @param {string} [until] what stays the answer */
const notOffered = (behind, until = 'project stays the default') => `user is not offered here: one plugin of your account serves every product of this machine, so each has to run ${POINTER_READERS_SINCE} or later, and these do not, or were not read: ${behind.join('; ')}. \`rt upgrade\` updates them; until then ${until}`;

const again = () => `\`node ${systemPrefix()}train/setup/wizard.mjs --only plugin\``;
/** #871 F2, F3: what a teammate needs besides the folder's trust. @param {string} repo */
const access = (repo) => `read access to ${repo} on GitHub and git signed in to it (\`${sourceHost.setup.commands.gitSignIn}\`, or any credential helper)`;

/** #2900: Claude Code refuses a marketplace held at another release, and installs that release's plugin. @param {Catalog} cat */
const heldAlready = (cat) => `an account that already has the marketplace ${cat.marketplace} (\`claude plugin marketplace list\` names it) leaves the first command out, which Claude Code refuses at another release, and runs the second alone; where the plugin it then gets is older than ${POINTER_READERS_SINCE}, \`node ${systemPrefix()}lib/plugin-refresh.mjs --refresh\` follows`;

/** @param {import('../wizard.mjs').Io} io @returns {Facts} */
function detect(io) {
  if (!io.root) return { refused: NO_PRODUCT };
  try {
    if (fs.realpathSync(io.root) === systemRoot()) return { own: true };
    const value = readClaudeSettings(io.root);
    const cat = catalog();
    const repo = sourceOf(io.root) ?? DEFAULT_SOURCE;
    return { on: registered(value, cat), enabled: enables(value, cat), ruled: !unruled(value, skillsIn(systemRoot()), cat).length, repo, local: localScope(io.root), user: !registered(value, cat) && userScope(io, cat), mine: answeredUser(io, repo, cat), behind: behindOf(io, io.root) };
  } catch (error) {
    return { refused: `${String(/** @type {Error} */ (error).message)}, ${AGAIN}` };
  }
}

/** Registered and each skill listed once: asked again only with --only plugin. @param {Facts} f @param {import('../wizard.mjs').Ctx} ctx @returns {Record<string, string>} */
const settled = (f, ctx) => (f.own ? { register: OWN_REPOSITORY } : f.on && f.ruled && ctx.steps.join() !== 'plugin' ? { register: `the plugin is registered in ${CLAUDE_SETTINGS}, which stays; ${again()} asks again` } : {});

/** The answer in force, which a run with no terminal takes again: user where it is offered, else skip, so no registration moves by itself (#2900). @param {Facts} f @param {string[]} behind */
function inForce(f, behind) {
  if (f.on) return { current: 'project' };
  return f.mine ? { current: behind.length ? 'skip' : 'user' } : {};
}

/** @param {Facts} f @param {string[]} behind */
function whyOf(f, behind) {
  const user = "user writes the same into each account's own settings.json, with no release named";
  const kept = f.mine && !f.on;
  return `project adds the plugin's marketplace to ${CLAUDE_SETTINGS}, turns the plugin on and lists each skill once, the plugin's, every other line of the file kept; ${behind.length ? notOffered(behind, kept ? 'skip stays the answer' : undefined) : user}; skip writes nothing${kept ? ', and the plugin in your own Claude accounts stays as it is' : ''}`;
}

/** @param {Facts} f @param {import('../wizard.mjs').Ctx} ctx @returns {import('../wizard.mjs').Question[]} */
function questions(f, ctx) {
  if (f.refused || Object.keys(settled(f, ctx)).length) return [];
  const behind = f.behind ?? [];
  return [
    {
      id: 'register',
      text: `Who gets the Rational Trains plugin in Claude Code: project, everyone who opens this product; user, only you, in every product you open; or skip, nobody yet? With project it goes into your product's \`${CLAUDE_SETTINGS}\`, which your team shares once it is on main; then each teammate trusts the folder and runs two commands of their own, the marketplace's at your copy's release (\`claude plugin marketplace add ${f.repo}@v<release>\`) and \`${teammateInstall(catalog()).join(' ')}\`, with ${access(String(f.repo))}. With user, for a person who works alone, it goes into the settings of your own Claude accounts on this machine, and nothing in the product changes.`,
      default: 'project',
      ...inForce(f, behind),
      why: whyOf(f, behind),
      ...(behind.length ? { valid: /^(?:project|skip)$/, invalid: notOffered(behind) } : { valid: /^(?:project|user|skip)$/ }),
      was: WAS,
      essential: true,
    },
  ];
}

/** #1176: a skip leaves a local-scope install as it is, which reads ❌ with its repair. @param {Facts} f @returns {[string, string]} */
function declined(f) {
  if (f.local) return [`the plugin: not registered in ${CLAUDE_SETTINGS}, and ${f.local} (or ${again()}, and project)`, MARK.bad];
  return [`the plugin: ${f.on ? 'its registration stays' : 'not registered'}, ${CLAUDE_SETTINGS} left as it is${f.mine ? ', and so is the plugin in your own Claude accounts' : ''} (${again()} asks again)`, MARK.notMine];
}

/** What is still the person's in one account. @param {import('../wizard.mjs').Io} io @param {string} account @param {import('../../../lib/plugin-settings.mjs').Json} settings @param {Catalog} cat @returns {string[][]} */
function leftIn(io, account, settings, cat) {
  const own = account === path.resolve(io.home, '.claude');
  const as = own ? (io.env.CLAUDE_CONFIG_DIR?.trim() ? ['env', '-u', 'CLAUDE_CONFIG_DIR'] : []) : ['env', `CLAUDE_CONFIG_DIR=${account}`];
  return accountCommands(account, settings.extraKnownMarketplaces[cat.marketplace].source, cat).map((argv) => [...as, ...argv]);
}

/** What the answer user is to write into each account that is there, nothing written: a file that does not parse stops it here. @param {import('../wizard.mjs').Io} io @param {string} repo @param {Catalog} cat */
function plansFor(io, repo, cat) {
  const all = accountsOf(io);
  const there = all.filter((dir) => fs.existsSync(dir));
  if (!there.length) throw new Error(`no Claude account is there yet (${all.join(', ')}): open Claude Code once`);
  const plans = there.map((dir) => {
    const entriesOf = entriesFor(dir, repo, cat);
    return { dir, entriesOf, ...accountPlan(dir, entriesOf) };
  });
  return { plans, gone: all.filter((dir) => !there.includes(dir)) };
}

/** One after another, each with its record; a failure names its file and those written before it. @param {ReturnType<typeof plansFor>['plans']} open @param {import('../wizard.mjs').Io} io @param {(text: string) => void} say */
function writeAccounts(open, io, say) {
  const hold = holdActivation({ home: io.home, held: io.dryRun || !open.length });
  if (!hold) throw new Error(`the plugin: nothing written, since an update of this machine runs (it holds ${activationLock(io.home)}): once it ends`);
  /** @type {string[]} */
  const written = [];
  try {
    for (const p of open) {
      say(`${io.dryRun ? 'would write' : 'writes'} ${p.file}, every other line kept:`);
      p.lines.forEach((d) => say(`  ${d}`));
      if (!io.dryRun) writeAccount({ home: io.home, folder: p.dir, entriesOf: p.entriesOf, writer: 'setup, the plugin step' });
      written.push(p.file);
    }
  } catch (error) {
    throw new Error(`${wordsOf(error)}; ${written.length ? `written before it, and kept: ${written.join(', ')}` : 'no account was written'}`, { cause: error });
  } finally {
    hold.release();
  }
}

/** @param {Facts} f @param {import('../wizard.mjs').Io} io @returns {import('../wizard.mjs').Applied} */
function applyUser(f, io) {
  /** @type {{ mark: string, text: string }[]} */
  const lines = [];
  const say = (/** @type {string} */ text, mark = '') => lines.push({ mark, text });
  const ended = (/** @type {string} */ text) => (say(text, MARK.bad), { lines, status: 1 });
  if (f.behind?.length) return ended(`the plugin: nothing written, since ${notOffered(f.behind)}`);
  const cat = catalog();
  let read;
  try {
    read = plansFor(io, String(f.repo), cat);
  } catch (error) {
    return ended(`the plugin: nothing written in any account: ${wordsOf(error)}, ${AGAIN}`);
  }
  const { plans, gone } = read;
  for (const dir of gone) say(`skipped: ${dir} is not there`, MARK.notMine);
  const open = plans.filter((p) => p.lines.length);
  try {
    writeAccounts(open, io, say);
  } catch (error) {
    return ended(`${String(/** @type {Error} */ (error).message)}, ${AGAIN}`);
  }
  if (f.enabled) say(`the plugin is registered in ${CLAUDE_SETTINGS} too, which stays, for everyone who opens this product; to leave it to each person's own account, take ${cat.key} out of its enabledPlugins and ${cat.marketplace} out of its extraKnownMarketplaces, then ${ruledEntries(cat)} out of its skillOverrides, or the skills stay hidden from everyone without the plugin, any other entry kept, and commit it`, MARK.notMine);
  if (io.dryRun && open.length) return { lines, status: 0 };
  const next = plans.flatMap((p) => leftIn(io, p.dir, p.after, cat).map((argv) => ({ step: null, what: `you, once, from any folder, for the Claude account in ${p.dir}`, argv })));
  say(`the plugin: on in ${plans.map((p) => p.file).join(', ')}, for you alone${open.length ? '' : '; nothing written'}${next.length ? "; no session lists the trains' skills until the commands in the Next steps have run" : ''}`, MARK.ok);
  return { lines, status: 0, ...(next.length ? { next } : {}) };
}

/** @param {Facts} f @param {Record<string, unknown>} answers @param {import('../wizard.mjs').Io} io @returns {import('../wizard.mjs').Applied} */
function apply(f, answers, io) {
  /** @type {{ mark: string, text: string }[]} */
  const lines = [];
  const say = (/** @type {string} */ text, mark = '') => lines.push({ mark, text });
  const done = () => ({ lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands: [] });
  if (f.refused || !io.root) return say(f.refused ?? NO_PRODUCT, MARK.bad), done();
  if (f.own) return say(`the plugin: ${OWN_REPOSITORY}; nothing written`, MARK.notMine), done();
  if (f.on && f.ruled && !Object.hasOwn(answers, 'register')) return say(`the plugin: registered in ${CLAUDE_SETTINGS}, each skill listed once; nothing written`, MARK.ok), done();
  const answer = WAS[String(answers.register)] ?? answers.register;
  if (answer === 'user') return applyUser(f, io);
  if (answer !== 'project') return say(...declined(f)), done();
  try {
    const cat = catalog();
    const before = readClaudeSettings(io.root);
    const after = merged(before, pluginEntries(String(f.repo), skillsIn(systemRoot()), cat, copyRelease(path.join(io.root, SYSTEM_DIR))));
    const diff = changeLines(before, after);
    if (!diff.length) return say(`the plugin: registered in ${CLAUDE_SETTINGS}, each skill listed once; nothing written`, MARK.ok), done();
    const rule = ignoreRule(io, CLAUDE_SETTINGS);
    if (rule) return say(`the plugin: nothing written, since git ignores ${CLAUDE_SETTINGS} (${rule}) and it would never reach main for your team: change that rule, ${AGAIN}`, MARK.bad), done();
    say(`${io.dryRun ? 'would write' : 'writes'} ${CLAUDE_SETTINGS}, every other line kept:`);
    for (const d of diff) say(`  ${d}`);
    if (io.dryRun) return done();
    writeClaudeSettings(io.root, after);
    // A new file known to git, so the machine-install step's commit of the wizard's files can name it.
    const added = before ? null : io.run('git', ['-C', io.root, 'add', '--intent-to-add', '--', CLAUDE_SETTINGS]);
    if (added && added.status !== 0) return say(`${CLAUDE_SETTINGS} was written, but git did not take it as a new file (${added.stderr.trim().split('\n')[0] || `exit ${added.status}`}), so the machine-install step cannot commit it: git -C ${io.root} add --intent-to-add -- ${CLAUDE_SETTINGS}, ${AGAIN}`, MARK.bad), done();
    const read = readClaudeSettings(io.root);
    if (!registered(read, cat) || unruled(read, skillsIn(systemRoot()), cat).length) return say(`${CLAUDE_SETTINGS} was written, but the plugin does not read back as registered: ${AGAIN}`, MARK.bad), done();
    const [add, install] = teammateSteps(cat, String(pinnedSource(read, cat)));
    if (f.user && !f.mine) say(`Claude Desktop installed the plugin for your user; the project entry is added so this repository pins v${copyRelease(path.join(io.root, SYSTEM_DIR))}`, MARK.ok);
    say(`read back: the plugin is registered; once ${CLAUDE_SETTINGS} is on main, which the machine-install step offers to commit and push, each teammate runs \`${add.join(' ')}\`, then \`${install.join(' ')}\`, in the trusted folder, with ${access(String(f.repo))}; ${heldAlready(cat)}`, MARK.ok);
    const who = `your teammates, each once ${CLAUDE_SETTINGS} is on main, in the product's folder trusted in Claude Code, with ${access(String(f.repo))}`;
    return {
      ...done(),
      next: [
        { step: null, what: `${who}: first the marketplace, at the release ${CLAUDE_SETTINGS} pins (or \`/plugin marketplace add ${add.at(-1)}\` in Claude Code); ${heldAlready(cat)}`, argv: add },
        { step: null, what: `${who}: then the plugin (or \`/plugin install ${cat.key}\` in Claude Code)`, argv: install },
      ],
    };
  } catch (error) {
    say(`${String(/** @type {Error} */ (error).message)}, ${AGAIN}`, MARK.bad);
  }
  return done();
}

/** @type {import('../wizard.mjs').Step} */
export const step = { id: 'plugin', title: "The plugin: the trains' skills in Claude Code, for your team or for you alone", detect, questions, settled, apply };
