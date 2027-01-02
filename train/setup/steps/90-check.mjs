// @ts-check
import { chosenHost, hostFor } from '../../../lib/code-host/hosts.mjs';
import { systemPrefix } from '../../../lib/system-root.mjs';
import { quote } from '../../../lib/command-result.mjs';
import { checkDeployment, defaultIo, MARK } from '../../deployment.mjs';
import { doctor as runDoctor } from '../../doctor.mjs';

/** @typedef {import('../../../lib/code-host/hosts.mjs').Adapter} Adapter */

/** Each group's step, null the system's own code, no step's; the code host's group by its name. @param {Adapter} host @returns {Readonly<Record<string, string | null>>} */
const ownersOn = ({ needs }) => Object.freeze({
  'The checkout': 'deployment',
  "The product's file": 'product',
  [needs.name]: 'deployment',
  'Google Cloud': 'cloud',
  'This machine': 'machine-install',
  'In the code': null,
});
export const OWNERS = ownersOn(chosenHost());

/** #733: the items another step than their group's repairs, by the label's start. */
const OWNED = Object.freeze([
  ["the product's install (RT_INSTALL_COMMAND)", 'product'],
  ["the wizard's changes on origin/main", 'machine-install'],
]);
/** @param {string} label @param {string} group @param {Adapter} host @returns {string | null} */
const ownerOf = (label, group, host) => OWNED.find(([start]) => label.startsWith(start))?.[1] ?? ownersOn(host)[group] ?? null;

const LABELS = Object.freeze(['train/deployment.mjs', '--labels']);
/** @typedef {{ tool?: readonly string[], argv?: readonly string[], does: string }} Maker */

/** #723: the code host's items no step sets up, each with what makes it. tool: a system script, argv: a person's own command. @param {Adapter} host @returns {Readonly<Record<string, Maker>>} */
const makersOn = ({ needs: { name, login }, setup }) => Object.freeze({
  [login.label]: { argv: setup.commands.signIn, does: `signs ${login.key} in` },
  'the labels the tools file and look up by': { tool: LABELS, does: 'prints the commands that make them: run them' },
  'an open milestone (a train and its cars share one)': { tool: LABELS, does: 'prints the command that makes it: run it' },
  "the board's fields (Status, Train state, Train, Car #, the times and figures)": { does: `the board's own settings on ${name}: a board the wizard's deployment step makes has them all; on a board of your own, add what the check's words above name` },
  "the Gemini reviewer's token reaches the repository": { does: `the token's access on ${name}, which no step sets up: the check's words above say what it lacks` },
});
export const MAKERS = makersOn(chosenHost());

/** @typedef {Awaited<ReturnType<typeof checkDeployment>>} Checked */

/**
 * Each ❌ with its group's step or its maker; one that needs a setting first goes to the deployment step, which writes them all.
 * A check stopped by its settings has no verdicts, only its first line.
 * @param {Checked} checked @param {Adapter} [host] @returns {{ label: string, owner: string | null, make?: Maker }[]}
 */
export function failedItems({ lines, verdicts, status }, host = chosenHost()) {
  const makers = makersOn(host);
  const items = [];
  let group = '';
  for (const line of lines.slice(1)) {
    if (line.startsWith(' ')) items.push({ group, text: line.trim() });
    else group = line;
  }
  const failed = verdicts.flatMap((v, i) => {
    if (v.ok !== false) return [];
    const make = makers[v.label] ?? (v.fix ? { does: v.fix } : undefined);
    if (items[i].text.includes(`${v.label}: needs `) || !make) return [{ label: v.label, owner: ownerOf(v.label, items[i].group, host) }];
    return [{ label: v.label, owner: null, make }];
  });
  return failed.length || !status ? failed : [{ label: 'the settings', owner: 'deployment' }];
}

/** @typedef {readonly [RegExp, string][]} Rules */
/** The check's own bracketed settings and issue numbers, left out. @type {Rules} */
const DROPPED = Object.freeze([
  [/ \((?:[\w./-]*#\d+|decision \d+|[\w.-]+\.mjs's \w+)\)/g, ''],
  [/, (?:[\w.-]+\/[\w.-]+)?#\d+\)/g, ')'],
  [/ \(RT_[A-Z0-9_]+(?:(?:, | and |\/)RT_[A-Z0-9_]+)*\)/g, ''],
]);
/** A command or a setting left in the check's words, shown as code. @type {Rules} */
const CODE = Object.freeze([
  [/(?<![`\w./:-])((?:node |bash )?[\w.~/<>-]*\w\.(?:mjs|sh)\b(?: --only [\w-]+| --?[a-z][\w-]*(?:=[^\s,;:)]+)?)*)/g, '`$1`'],
  [/(?<![`\w])(RT_[A-Z0-9_]+(?:=[^\s,;:)]*)?)/g, '`$1`'],
]);
/** A path, a name or code the check prints whole keeps its words (#559): only the prose around it is said plainly. */
const WHOLE = /`[^`]*`|(?<!\S)[`'"(]*(?:~?\/|[\w.-]+\/)\S*|\S*\w[-_.](?:dispatcher|journal|worktree|lease)\S*|\S*(?:dispatcher|journal|worktree|lease)(?:[-_]|\.\w)\S*/gi;
/** @type {Rules} */
const WORDS = Object.freeze([
  [/Train Guard's board/g, "the trains' board"],
  [/, Train Guard's/g, ''],
  [/Train Guard/g, "the trains' board"],
  [/\bthe dispatcher's\b/g, "the schedule's"],
  [/\bdispatcher\b/g, 'schedule'],
  [/\bworktree\b/g, 'working copy'],
  [/\bworktrees\b/g, 'working copies'],
  [/\bthe journal opens\b/g, "the trains' records open"],
  [/\bthe journal is\b/g, "the trains' records are"],
  [/\bthe journal's\b/g, "the records'"],
  [/\bjournal\b/g, "trains' records"],
  [/\bloader\b/g, 'settings reader'],
  [/\blease\b/g, 'claim'],
  [/\bleases\b/g, 'claims'],
  [/\bthe first deployment\b/g, 'the first installation'],
  [/\ba named deployment\b/g, 'a named installation'],
]);
const applied = (/** @type {string} */ text, /** @type {Rules} */ rules) => rules.reduce((t, [from, to]) => t.replace(from, to), text);
/** The check's words a person reads plainly; --json keeps them as the check printed them (#685). @param {string} text */
export const plainWords = (text) => {
  /** @type {string[]} */
  const kept = [];
  const prose = applied(applied(text, DROPPED), CODE).replace(WHOLE, (m) => `\u0000${kept.push(m) - 1}\u0000`);
  return applied(prose, WORDS).replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
};

/** One line per item, its words for a ❌ or a ⚠️ alone; the check's own lines go to --json whole. @param {Checked} checked */
function shown({ lines, verdicts }) {
  if (!verdicts.length) return lines.map((text) => ({ mark: '', text: plainWords(text) }));
  let k = 0;
  const said = [`the deployment check, item by item; \`node ${systemPrefix()}train/deployment.mjs --check\` prints its own words for each:`];
  for (const line of lines.slice(1)) {
    const v = line.startsWith(' ') ? verdicts[k++] : null;
    const mark = v ? line.trim().split(' ')[0] : '';
    const note = v ? line.trim().slice(mark.length + 1 + v.label.length + 2) : '';
    said.push(v ? `  ${mark} ${plainWords(v.label)}${note && (mark === MARK.bad || mark === MARK.warn) ? `: ${plainWords(note)}` : ''}` : plainWords(line));
  }
  return said.map((text) => ({ mark: '', text }));
}

/** @typedef {ReturnType<typeof runDoctor>} Doctored */

const DOCTOR_MARK = Object.freeze({ ok: MARK.ok, warn: MARK.warn, fail: MARK.bad });

/** The doctor's lines, in the step's marks, a fix: line under each warn and FAIL (#1506). @param {Doctored} doctored @param {string[]} atRoot */
const doctorLines = ({ checks }, atRoot) =>
  checks.length
    ? [
        { mark: '', text: `the doctor, check by check; \`${['node', `${systemPrefix()}train/doctor.mjs`, ...atRoot].map(quote).join(' ')}\` prints the same:` },
        ...checks.flatMap((c) => [{ mark: DOCTOR_MARK[c.level], text: `${c.label}${c.found ? ` (${c.found})` : ''}` }, ...(c.fix ? [{ mark: '', text: `   fix: ${c.fix}` }] : [])]),
      ]
    : [];

/**
 * The doctor, then the deployment check, both in the target's root and environment, never this process's (#523, #1506).
 * @param {(root: string | null, env: Record<string, string | undefined>) => Promise<Checked>} [check]
 * @param {(root: string | null, env: Record<string, string | undefined>) => Doctored} [doctor]
 * @returns {import('../wizard.mjs').Step}
 */
export const checkStep = (check = (root, env) => checkDeployment(defaultIo({ root, env })), doctor = (root, env) => runDoctor({ root, env })) => ({
  id: 'check',
  title: 'The check: the doctor reads this machine, then the deployment check reads every item, each one ✅ or ➖',
  detect: () => ({}),
  questions: () => [],
  apply: async (_facts, _answers, io) => {
    if (io.dryRun) return { lines: [{ mark: MARK.notMine, text: "not run in a dry run: the check opens the trains' records, which counts as a write" }], status: 0, commands: [] };
    const doctored = doctor(io.root, io.env);
    const unwell = doctored.checks.filter((c) => c.level === 'fail');
    const checked = await check(io.root, io.env);
    const failed = failedItems(checked, hostFor(io)).map((f) => ({ ...f, label: plainWords(f.label) }));
    const wizard = `node ${systemPrefix()}train/setup/wizard.mjs`;
    const fix = (/** @type {(typeof failed)[number]} */ f) => {
      if (f.make?.tool) return `\`node ${systemPrefix()}${f.make.tool.join(' ')}\` ${f.make.does}`;
      if (f.make?.argv) return `\`${f.make.argv.join(' ')}\` ${f.make.does}`;
      if (f.make) return f.make.does;
      return f.owner ? `the wizard's ${f.owner} step sets it up: \`${wizard} --only ${f.owner}\`` : "Rational Trains' own code, which no step sets up: an update of Rational Trains fixes it";
    };
    return {
      lines: [...doctorLines(doctored, io.root ? ['--root', io.root] : []), ...shown(checked), ...failed.map((f) => ({ mark: MARK.bad, text: `${f.label}: ${fix(f)}, then run the check again` }))],
      status: failed.length || unwell.length ? 1 : 0,
      commands: [],
      next: [
        ...unwell.map((c) => ({ what: c.label, step: null, tool: ['train/doctor.mjs'] })),
        ...failed.map((f) => ({ what: f.label, step: f.owner, ...(f.make?.tool ? { tool: [...f.make.tool] } : {}), ...(f.make?.argv ? { argv: [...f.make.argv] } : {}) })),
      ],
      detail: checked.lines,
    };
  },
});

export const step = checkStep();
