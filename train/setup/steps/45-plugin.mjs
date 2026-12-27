// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { COPY_FILE, SYSTEM_DIR } from '../../../ci/copy-integrity.mjs';
import { systemPrefix, systemRoot } from '../../../lib/system-root.mjs';
import { MARK } from '../../deployment.mjs';
import { ignoringRule } from '../../wizard-changes.mjs';
import { DEFAULT_SOURCE, localScope } from '../bootstrap.mjs';
import { catalog, changeLines, CLAUDE_SETTINGS, copyRelease, merged, OWN_REPOSITORY, pinnedSource, pluginEntries, readClaudeSettings, registered, skillsIn, teammateInstall, teammateSteps, unruled, writeClaudeSettings } from '../../../lib/plugin-settings.mjs';
import { AGAIN, NO_PRODUCT } from './40-product.mjs';

/** @typedef {{ refused?: string, own?: boolean, on?: boolean, ruled?: boolean, repo?: string, local?: string | null, user?: boolean }} Facts */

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

const again = () => `\`node ${systemPrefix()}train/setup/wizard.mjs --only plugin\``;
/** #871 F2, F3: what a teammate needs besides the folder's trust. @param {string} repo */
const access = (repo) => `read access to ${repo} on GitHub and git signed in to it (\`gh auth setup-git\`, or any credential helper)`;

/** @param {import('../wizard.mjs').Io} io @returns {Facts} */
function detect(io) {
  if (!io.root) return { refused: NO_PRODUCT };
  try {
    if (fs.realpathSync(io.root) === systemRoot()) return { own: true };
    const value = readClaudeSettings(io.root);
    const cat = catalog();
    const copy = path.join(io.root, COPY_FILE);
    const repo = (fs.existsSync(copy) && /^source (\S+)$/m.exec(fs.readFileSync(copy, 'utf8'))?.[1]) || DEFAULT_SOURCE;
    return { on: registered(value, cat), ruled: !unruled(value, skillsIn(systemRoot()), cat).length, repo, local: localScope(io.root), user: !registered(value, cat) && userScope(io, cat) };
  } catch (error) {
    return { refused: `${String(/** @type {Error} */ (error).message)}, ${AGAIN}` };
  }
}

/** Registered and each skill listed once: asked again only with --only plugin. @param {Facts} f @param {import('../wizard.mjs').Ctx} ctx @returns {Record<string, string>} */
const settled = (f, ctx) => (f.own ? { register: OWN_REPOSITORY } : f.on && f.ruled && ctx.steps.join() !== 'plugin' ? { register: `the plugin is registered in ${CLAUDE_SETTINGS}` } : {});

/** @param {Facts} f @param {import('../wizard.mjs').Ctx} ctx @returns {import('../wizard.mjs').Question[]} */
function questions(f, ctx) {
  if (f.refused || Object.keys(settled(f, ctx)).length) return [];
  return [
    {
      id: 'register',
      text: `Should everyone who opens this product in Claude Code get the Rational Trains plugin? It goes into your product's \`${CLAUDE_SETTINGS}\`, which your team shares once it is on main; then each teammate trusts the folder and runs two commands of their own, the marketplace's at your copy's release (\`claude plugin marketplace add ${f.repo}@v<release>\`) and \`${teammateInstall(catalog()).join(' ')}\`, with ${access(String(f.repo))}.`,
      default: 'yes',
      ...(f.on ? { current: 'yes' } : {}),
      why: `yes adds the plugin's marketplace to ${CLAUDE_SETTINGS}, turns the plugin on and lists each skill once, the plugin's, every other line of the file kept; no leaves the file as it is`,
      valid: /^(?:yes|no)$/,
      essential: true,
    },
  ];
}

/** #1176: a no leaves a local-scope install as it is, which reads ❌ with its repair. @param {Facts} f @returns {[string, string]} */
const declined = (f) =>
  f.local ? [`the plugin: not registered in ${CLAUDE_SETTINGS}, and ${f.local} (or ${again()}, and yes)`, MARK.bad] : [`the plugin: not registered, ${CLAUDE_SETTINGS} left as it is (${again()} asks again)`, MARK.notMine];

/** @param {Facts} f @param {Record<string, unknown>} answers @param {import('../wizard.mjs').Io} io @returns {import('../wizard.mjs').Applied} */
function apply(f, answers, io) {
  /** @type {{ mark: string, text: string }[]} */
  const lines = [];
  const say = (/** @type {string} */ text, mark = '') => lines.push({ mark, text });
  const done = () => ({ lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands: [] });
  if (f.refused || !io.root) return say(f.refused ?? NO_PRODUCT, MARK.bad), done();
  if (f.own) return say(`the plugin: ${OWN_REPOSITORY}; nothing written`, MARK.notMine), done();
  if (f.on && f.ruled && !Object.hasOwn(answers, 'register')) return say(`the plugin: registered in ${CLAUDE_SETTINGS}, each skill listed once; nothing written`, MARK.ok), done();
  if (![true, 'yes'].includes(/** @type {any} */ (answers.register))) return say(...declined(f)), done();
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
    if (f.user) say(`Claude Desktop installed the plugin for your user; the project entry is added so this repository pins v${copyRelease(path.join(io.root, SYSTEM_DIR))}`, MARK.ok);
    say(`read back: the plugin is registered; once ${CLAUDE_SETTINGS} is on main, which the machine-install step offers to commit and push, each teammate runs \`${add.join(' ')}\`, then \`${install.join(' ')}\`, in the trusted folder, with ${access(String(f.repo))}`, MARK.ok);
    const who = `your teammates, each once ${CLAUDE_SETTINGS} is on main, in the product's folder trusted in Claude Code, with ${access(String(f.repo))}`;
    return {
      ...done(),
      next: [
        { step: null, what: `${who}: first the marketplace, at the release ${CLAUDE_SETTINGS} pins (or \`/plugin marketplace add ${add.at(-1)}\` in Claude Code)`, argv: add },
        { step: null, what: `${who}: then the plugin (or \`/plugin install ${cat.key}\` in Claude Code)`, argv: install },
      ],
    };
  } catch (error) {
    say(`${String(/** @type {Error} */ (error).message)}, ${AGAIN}`, MARK.bad);
  }
  return done();
}

/** @type {import('../wizard.mjs').Step} */
export const step = { id: 'plugin', title: "The plugin: your team gets the trains' skills, each with two commands", detect, questions, settled, apply };
