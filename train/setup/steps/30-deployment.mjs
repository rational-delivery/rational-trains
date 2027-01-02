// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planLogin } from '../../../cloud-reviewer/codex-train.mjs';
import { ignoredFiles } from '../../../ci/copy-integrity.mjs';
import { chosenHost, hostFor, portsAt, valueOf } from '../../../lib/code-host/hosts.mjs';
import { ownLogin } from '../../../lib/code-host/words.mjs';
import { ownGitEnv } from '../../../lib/code-host/own-git.mjs';
import { checkSettings } from '../../../lib/config.mjs';
import { installOf, otherInstall, recordInstall } from '../../../lib/files.mjs';
import { DIRECTION_DOCS, directionFilesAt } from '../../../lib/instructions.mjs';
import { reviewerOf } from '../../../lib/reviewers.mjs';
import { systemPrefix } from '../../../lib/system-root.mjs';
import { ConfigError, ENV_FILE, googleCloudOff, isDeployment, localFilesOf, NONE, parseEnvFile, parseEnvLines, parseRemote, PRODUCT_FILE, readIfThere, REGISTRY, RESERVED_DEPLOYMENTS, stateFolder, SYSTEM_NAME } from '../../../lib/settings.mjs';
import { GEMINI_JOB, MARK } from '../../deployment.mjs';
import { TODO_ON_BRANCH } from '../../ops/core/todo.mjs';
import { ratesVerdict } from '../../rates-verdict.mjs';
import { placeOf, readList } from '../../todo-list.mjs';
import { ATTEMPT_FILE, BoardError, boardTitle, createBoard, dropAttempt, ghResult, readAttempt } from '../board.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';
import { AGAIN, NO_PRODUCT, settingsRefused } from './40-product.mjs';

const BAD = MARK.bad;
const KEPT = Object.freeze(['RT_DEPLOYMENT', 'RT_SYSTEM_NAME', 'RT_GCP_PROJECT', 'RT_DATASET', 'RT_GCP_REGION', 'RT_BOARD_NUMBER', 'RT_STATE_STORE']);
/** #2158: the deployment's facts every operator shares, which the product file may hold for a machine whose env file has none. */
const SHARED = Object.freeze(['RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_GCP_PROJECT', 'RT_DATASET', 'RT_GCP_REGION', 'RT_BOARD_NUMBER', 'RT_TODO_LIST']);
/** A fact this machine's env file keeps, else the team's from the product file; facts read before #2158 hold no team's. @param {any} f @param {string} variable @returns {string | null} */
const factOf = (f, variable) => f.kept[variable] ?? f.shared?.[variable] ?? null;
/** @param {any} f @param {string} variable */
const factWhy = (f, variable) => (f.shared?.[variable] == null ? `kept from ${ENV_FILE}` : `kept from ${PRODUCT_FILE}, the team's`);
/** Where a fact was kept, else `otherwise`. @param {any} f @param {string} variable @param {string} otherwise */
const whyOf = (f, variable, otherwise) => (factOf(f, variable) ? factWhy(f, variable) : otherwise);
const DATASET = 'rational_trains';
const NEW_MACHINE = 'E2_HIGHCPU_8';
const YES_NO = /^(?:yes|no)$/;
const START = /^(?:clean|keep)$/;
const TODO_BRANCH = 'rt/todo';
const todoValid = /** @type {(value: string) => boolean} */ (REGISTRY.find((e) => e.variable === 'RT_TODO_LIST')?.valid);
/** @param {unknown} answer @param {string | null} kept @returns {string} */
const todoPlace = (answer, kept) => {
  const given = answer ?? kept ?? NONE;
  return given === TODO_BRANCH ? TODO_ON_BRANCH : String(given).trim();
};
const ownersValid = /** @type {(value: string) => boolean} */ (REGISTRY.find((e) => e.variable === 'RT_OWNERS')?.valid);
/** The host each reading's facts are of, for what is asked of the facts alone. @type {WeakMap<object, import('../../../lib/code-host/hosts.mjs').Adapter>} */
const HOST_OF = new WeakMap();
/** RT_OWNERS as the facts' host compares its logins. @param {any} f @param {unknown} raw */
const ownersLine = (f, raw) => (HOST_OF.get(f) ?? chosenHost()).setup.ownersLine(raw);
/** #1979: the person running the wizard, as the code host's own tool is signed in, never the factory's own account (#2960); null where it does not say. @param {Io} io @param {{ owner: string, name: string } | null} origin */
const whoAmI = (io, origin) => {
  if (!origin) return null;
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {object | undefined} */ opts) => io.gh(args, input, { ...opts, timeout: 30_000, waits: [], as: 'person' });
  const { tracker } = portsAt(hostFor(io), `${origin.owner}/${origin.name}`, { gh, env: io.env });
  try {
    return valueOf(tracker.identity(valueOf(tracker.account()).login));
  } catch {
    return null;
  }
};
/** #1979: whose go a train accepts, kept, else the person running the wizard; not asked where neither is read, unless the factory has an account of its own, with which nobody named is nobody's go. @param {any} f @returns {import('../wizard.mjs').Question[]} */
function ownersQuestion(f) {
  const { kept = null, you = null, app = false } = f.owners ?? {};
  if (!kept && !you && !app) return [];
  const why = kept ? `kept from ${PRODUCT_FILE}` : you ? 'you: the login gh is signed in with' : "nobody is named yet, and the trains' own account on GitHub never gives a go";
  const text = 'Whose go a train accepts: GitHub logins separated by commas. A go anyone else ticks holds the train';
  return [{ id: 'RT_OWNERS', text, default: kept ?? you, ...(kept ? { current: kept } : {}), why, valid: (/** @type {string} */ v) => ownersValid(ownersLine(f, v)) }];
}
/** @param {any} f @param {Record<string, unknown>} answers @returns {string | null} */
const ownersOfAnswer = (f, answers) => (answers.RT_OWNERS != null ? ownersLine(f, answers.RT_OWNERS) : (f.owners?.kept ?? f.owners?.you ?? null));
/** @param {string | null} owners @param {{ app?: boolean }} [f] the facts' */
const ownersSaid = (owners, f) => {
  const nobody = f?.app ? "nobody, until you name them here: the trains' own account on GitHub never gives a go" : "anyone, as before, until you name them here: each check says so, for this release only; with an account of the trains' own on GitHub, nobody until then";
  return `whose go a train accepts: ${owners ? owners.split(',').join(', ') : nobody}`;
};
/** @param {Record<string, string>} env @param {Record<string, string>} shared */
const keptTodo = (env, shared) => env.RT_TODO_LIST ?? shared.RT_TODO_LIST ?? null;
/** @param {string} todo */
const todoSaid = (todo) => {
  if (todo === NONE) return 'the to-do list: none; the sessions say what is left in their final report';
  return `the to-do list: ${todo}${todo.startsWith('git ') ? `; \`node ${systemPrefix()}train/todo-list.mjs --init\` makes it where it is not there yet` : ''}`;
};
const TODO_CLI = fileURLToPath(new URL('../../todo-list.mjs', import.meta.url));
/** #2305: the list at the effective place, read now; only a git place can be missing. @param {Io} io @param {string | null | undefined} value */
function todoState(io, value) {
  const root = /** @type {string} */ (io.root);
  const place = placeOf(value ?? NONE);
  if (place.kind !== 'git') return { place, state: 'not git' };
  try {
    return { place, state: readList(root, place, ownGitEnv({ env: io.env, settings: () => io.settings(), cwd: root, unread: true })).body == null ? 'missing' : 'there' };
  } catch (error) {
    return { place, state: 'unread', why: /** @type {Error} */ (error).message.split('\n')[0] };
  }
}
/** #2305: the list's init, on a yes, where the effective RT_TODO_LIST is a git place that holds no list yet. @param {Io} io @param {string | null | undefined} value @param {(text: string, mark?: string) => void} say @returns {import('../wizard.mjs').Command[]} */
function todoOffer(io, value, say) {
  const root = /** @type {string} */ (io.root);
  const { place, state, why } = todoState(io, value);
  if (state === 'unread') say(`the to-do list at ${place.value} was not read (${why}), so its init is not offered: \`node ${systemPrefix()}train/todo-list.mjs --init\` once it can be`, MARK.notMine);
  if (state !== 'missing') return [];
  return [{ id: 'todo-init', kind: 'yes', argv: [process.execPath, TODO_CLI, '--init', '--repo', root, '--place', String(place.value)], why: `${place.value} holds no list yet: this starts it there`, timeoutMs: 120_000 }];
}
/** #2305: an offered init stays a next step until it has run. @param {import('../wizard.mjs').Command[]} offered @returns {NonNullable<import('../wizard.mjs').Applied['next']>} */
const todoLeft = (offered) =>
  offered.map((c) => ({ what: `the to-do list: ${c.argv.at(-1)} holds no list yet, and its init waits for your yes`, step: 'deployment', tool: ['train/setup/wizard.mjs', '--only', 'deployment', '--yes', `deployment.${c.id}`], unless: c.id }));
/** #2305: the step read again once the init ran; green only where the place holds the list. @param {Io} io @returns {import('../wizard.mjs').Applied} */
function todoAfter(io) {
  const { place, state } = todoState(io, io.settings().get('todoList'));
  if (state === 'there') return { lines: [{ mark: MARK.ok, text: `the to-do list: ${place.value} holds it now` }], status: 0 };
  return { lines: [{ mark: BAD, text: `the to-do list: ${place.value ?? 'none'} holds no list (${state}): \`node ${systemPrefix()}train/todo-list.mjs --init\`, ${AGAIN}` }], status: 1 };
}
/** @param {string | null} kept @param {boolean} installed @param {string} keptWhy @returns {import('../wizard.mjs').Question} */
const todoQuestion = (kept, installed, keptWhy) => ({
  id: 'RT_TODO_LIST',
  text: "Where this installation's to-do list lives: rt/todo (the file TODO.md on the branch rt/todo of your repository, never merged), git <remote> <branch> <path>.md, a GitHub Discussion's address, or none",
  default: kept ?? NONE,
  ...(kept ?? installed ? { current: kept ?? NONE } : {}),
  why: kept ? keptWhy : 'none: the sessions keep no list, and say what is left in their final report; rt/todo keeps one, each change a commit of its own',
  valid: (/** @type {string} */ v) => v === TODO_BRANCH || todoValid(v),
  essential: true,
});
/** The local line, null where none is written. @param {string} todo @param {string | null} kept */
const todoEntry = (todo, kept) => (todo !== NONE || kept != null ? [{ variable: 'RT_TODO_LIST', value: todo }] : []);
/** @type {Record<string, string>} */
const DOC_ASKED = { product: "Where your product's direction is written (what exists, where it is going, who it is for): a Markdown file of your repository, or none", principles: 'Where your principles are written (why the work is done this way; they change rarely): a Markdown file of your repository, or none' };
/** A document's place kept in the product file and the system's; facts read before #1578 hold neither. @param {any} f @param {string} name @returns {{ kept: string | null, base: string }} */
const docOf = (f, name) => f.docs?.[name] ?? { kept: null, base: NONE };
/** #1578: each document's question, kept from the product file, else the system's place. @param {any} f @param {boolean} installed */
const docQuestions = (f, installed) =>
  DIRECTION_DOCS.map((d) => {
    const { kept, base } = docOf(f, d.name);
    const valid = /** @type {(value: string) => boolean} */ (REGISTRY.find((e) => e.variable === d.variable)?.valid);
    return { id: d.variable, text: DOC_ASKED[d.name], default: kept ?? base, ...(kept ?? installed ? { current: kept ?? base } : {}), why: kept ? `kept from ${PRODUCT_FILE}` : 'a draft is written there where no file is, for you to write and approve; every plan is checked against it', valid };
  });
/** The documents' places, and the product file's lines: one written only where it moves off the system's place. @param {any} f @param {Record<string, unknown>} answers */
function docPlaces(f, answers) {
  /** @type {Record<string, string | null>} */
  const places = {};
  /** @type {{ variable: string, value: string }[]} */
  const lines = [];
  for (const d of DIRECTION_DOCS) {
    const { kept, base } = docOf(f, d.name);
    const value = String(answers[d.variable] ?? kept ?? base).trim();
    places[d.name] = value === NONE ? null : value;
    if (value !== base || kept != null) lines.push({ variable: d.variable, value });
  }
  return { places: /** @type {import('../../../lib/instructions.mjs').Places} */ (places), lines };
}
/** @param {import('../../../lib/instructions.mjs').Places} places */
const docsSaid = (places) => `the direction: ${places.product ?? 'none'}; the principles: ${places.principles ?? 'none'}`;
/** The drafts where none is, and AGENTS.md's pointer; a file the product ignores stays its own. @param {Io} io @param {import('../../../lib/instructions.mjs').Places} places @param {(text: string, mark?: string) => void} say */
function layDocs(io, places, say) {
  const root = /** @type {string} */ (io.root);
  const files = directionFilesAt(root, places);
  const ignored = ignoredFiles(root, Object.keys(files));
  const due = Object.entries(files).filter(([rel]) => !ignored.includes(rel));
  for (const rel of ignored) say(`${rel}: your repository ignores it, so it is left as it is`, MARK.notMine);
  if (!due.length) return;
  const what = due.map(([rel]) => (rel === 'AGENTS.md' ? "AGENTS.md's pointer to them" : `a draft of ${rel}`)).join(', ');
  say(`${io.dryRun ? 'would write' : 'writes'} ${what}: the machine-install step offers ${due.length === 1 ? 'it' : 'them'} with your settings file in its commit`);
  if (io.dryRun) return;
  for (const [rel, text] of due) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  // #1702: new files known to git, so the machine-install step's commit of the wizard's files can name them.
  const laid = due.map(([rel]) => rel);
  const added = io.run('git', ['-C', root, 'add', '--intent-to-add', '--', ...laid]);
  if (added.status !== 0) say(`${laid.join(', ')} written, but git did not take them as new files (${added.stderr.trim().split('\n')[0] || `exit ${added.status}`}), so the machine-install step cannot commit them: git -C ${root} add --intent-to-add -- ${laid.join(' ')}, ${AGAIN}`, BAD);
}
/** name: the key #197 found, or null for the Gemini job (#185). */
const OFFERS = Object.freeze({
  closeout: { variable: 'RT_CLOSEOUT_REVIEWERS', key: 'closeoutReviewers', base: 'claude', where: 'at the close-out', asked: 'of each whole train, before its release', of: { codex: 'codex', deepseek: 'deepseek' } },
  car: {
    variable: 'RT_CAR_REVIEWERS',
    key: 'carReviewers',
    base: 'sonnet',
    where: 'per car',
    asked: 'of each change (each car)',
    of: {
      codex: 'codex',
      deepseek_agentic: 'deepseek',
      kimi_agentic: 'kimi',
      gemini: null,
    },
  },
});
/** @param {string} key */
const nameOf = (key) => reviewerOf(key)?.model.split(' ')[0] ?? key;
/** #1639: Codex is one question, per car and at the close-out. */
const CODEX = 'codex';
const NO_LOGINS = Object.freeze(Object.fromEntries(['claude', 'gcloud', 'codex', 'wrangler', 'deepseekFile', 'kimiFile', 'supabaseFile'].map((n) => [n, () => null])));

/**
 * @typedef {import('../wizard.mjs').Io & { catalog?: import('../../../quality/rates/index.mjs').Catalog }} Io  catalog: a test's, in place of the shipped rates (#2594)
 * @typedef {keyof typeof OFFERS} List
 * @typedef {{ name: string, via: string }} Offer
 */

/** @param {string} name @returns {string | null} */
export function shortName(name) {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 40).replace(/-+$/, '');
  return isDeployment(s) ? s : null;
}

/** @param {string} line @returns {string[]} */
const namesOf = (line) => line.split(',').map((n) => n.trim());

/** @param {string} file @returns {Record<string, string>} */
const linesOf = (file) => Object.fromEntries(Object.entries(parseEnvFile(readIfThere(file) ?? '', path.basename(file))).filter(([, v]) => v !== ''));

/** RT_STATE_STORE as the files of the machine's state folder give it to the deployment `name`, null the first. @param {string | null} dir @param {string | null} name */
function storeBeside(dir, name) {
  if (dir == null || (name != null && !isDeployment(name))) return null;
  for (const file of localFilesOf(name).map((n) => path.join(dir, n))) {
    const value = parseEnvLines(readIfThere(file) ?? '', file, { quote: false }).findLast((l) => l.name === 'RT_STATE_STORE')?.value;
    if (value) return { value, file: path.basename(file) };
  }
  return null;
}

/** @param {Io} io @param {import('../wizard.mjs').Ctx} ctx */
function detect(io, ctx) {
  const root = io.root;
  if (!root) return { refused: NO_PRODUCT };
  let settings;
  let env;
  let product;
  let store;
  let region;
  let testMachine;
  let template;
  /** @type {Record<string, string>} */
  let shared;
  try {
    settings = io.settings();
    region = settings.get('region');
    template = settings.get('boardTemplate');
    // The tracker asked below reads these two, past this step's refusal.
    for (const key of ['boardNumber', 'codeHostTransport']) settings.get(key);
    env = linesOf(settings.envFile() ?? path.join(root, ENV_FILE));
    product = linesOf(path.join(root, PRODUCT_FILE));
    store = settings.resolve('stateStore');
    testMachine = settings.resolve('testMachine');
    const fromProduct = (/** @type {string} */ v) => settings.atLevel(v, 'project');
    shared = Object.fromEntries(SHARED.flatMap((v) => ((value) => (env[v] == null && value ? [[v, value]] : []))(fromProduct(v))));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { refused: settingsRefused(error) };
  }
  const kept = Object.fromEntries(KEPT.filter((v) => env[v] != null).map((v) => [v, env[v]]));
  const origin = parseRemote(io.run('git', ['-C', root, 'remote', 'get-url', 'origin']).stdout);
  // A file naming another repository is a copy of another installation's, never this one's: #733
  const theirs = origin != null && env.RT_REPO_NAME != null && `${env.RT_REPO_OWNER ?? origin.owner}/${env.RT_REPO_NAME}`.toLowerCase() !== `${origin.owner}/${origin.name}`.toLowerCase();
  // Only the deployment's own settings mark it installed: the steps before and after it write their own lines to the env file (#681).
  const unnamed = kept.RT_DEPLOYMENT == null && !theirs && (Object.keys(kept).length > 0 || env.RT_REPO_NAME != null);
  const exported = io.env.RT_DEPLOYMENT?.trim();
  if (unnamed && exported) return { refused: `your shell exports \`RT_DEPLOYMENT=${exported}\`, and ${ENV_FILE} names no installation, so this is the first one, unnamed: this run would read and write another installation's files: \`unset RT_DEPLOYMENT\` in your shell and in its profile, ${AGAIN}` };
  const deployment = kept.RT_DEPLOYMENT ?? (origin && !unnamed ? shortName(origin.name) : null);
  const machine = /** @type {any} */ (ctx.facts.machine);
  const keys = /** @type {any} */ (ctx.facts.keys);
  const ownProject = factOf({ kept, shared }, 'RT_GCP_PROJECT');
  const keptProject = ownProject != null && ownProject !== NONE ? ownProject : null;
  const project = keptProject ?? (machine?.cloud ? machine.gcloud.project : null);
  const machineKept = testMachine && (testMachine.level !== 'system' || keptProject) ? { level: testMachine.level, where: testMachine.file ? path.basename(testMachine.file) : 'the environment' } : null;
  const job = Boolean(project && machine?.gcloud?.account) && io.run('gcloud', ['run', 'jobs', 'describe', GEMINI_JOB, '--project', project, '--region', String(region), '--format', 'value(metadata.name)']).stdout.trim() === GEMINI_JOB;
  /** @type {Record<string, { line: string | null, base: string, offers: Offer[] }>} */
  const reviewers = {};
  for (const [list, o] of Object.entries(OFFERS)) {
    const offers = Object.entries(o.of).flatMap(([name, key]) => {
      if (key == null) return job ? [{ name, via: `the Gemini job answers in ${project}` }] : [];
      return keys?.[key] === 'found' ? [{ name, via: keys.via?.[key] ?? key }] : [];
    });
    reviewers[list] = { line: product[o.variable] ?? null, base: settings.atLevel(o.key, 'system') ?? o.base, offers };
  }
  const other = deployment && origin ? leftBy(io, deployment, origin, kept) : null;
  // #1104 G5: --only deployment has no machine facts, so the scope is read here
  const host = hostFor(io);
  const signedIn = host.setup.signIn(io, machine);
  const ghProject = signedIn.board;
  const boardFree = host.boards != null && origin != null && factOf({ kept, shared }, 'RT_BOARD_NUMBER') == null && !io.env.RT_BOARD_NUMBER?.trim();
  const facts = {
    origin,
    deployment,
    other,
    recorded: deployment && origin && !other ? (installOf(io.home, deployment)?.at ?? null) : null,
    reinstall: reinstalled(io.home, deployment, origin, other),
    unnamed,
    kept,
    shared,
    exportedBoard: io.env.RT_BOARD_NUMBER?.trim() || null,
    envStore: store?.level === 'env' ? store.value : null,
    systemStore: store?.level === 'system' ? store.value : null,
    localStore: store?.level === 'local' && store.file ? { value: store.value, file: path.basename(store.file) } : null,
    machineDir: settings.filesOf('local').filter((file) => path.basename(file) !== ENV_FILE).map((file) => path.dirname(file))[0] ?? null,
    cloud: { possible: Boolean(project), project, job, region: kept.RT_GCP_REGION ?? region, machine: machineKept ? testMachine?.value : NEW_MACHINE, resolved: testMachine?.value ?? null, machineKept },
    ghProject,
    board: boardFree ? boardFacts(io, deployment, origin, ghProject, template) : null,
    known: { machine: Boolean(machine), keys: Boolean(keys) },
    reviewers,
    codexPlan: codexOnPlan(io, keys),
    codexChosen: codexChosen(io, deployment, other),
    todo: keptTodo(env, shared),
    docs: Object.fromEntries(DIRECTION_DOCS.map((d) => [d.name, { kept: product[d.variable] ?? null, base: String(settings.atLevel(d.key, 'system') ?? NONE) }])),
    productName: product.RT_SYSTEM_NAME,
    owners: { kept: product.RT_OWNERS ?? null, you: machine && !signedIn.signedIn ? null : whoAmI(io, origin), app: ownLogin(hostFor(io), { env: io.env, settings }) != null },
  };
  HOST_OF.set(facts, host);
  return facts;
}

/** #1950: this installation's Codex answer, kept beside its other records; an earlier installation's under the name is not its own. */
const CODEX_CHOICE = 'codex-choice.json';

/** @param {Io} io @param {string | null} deployment @param {string | null} other */
const codexChosen = (io, deployment, other) => other == null && fs.existsSync(path.join(stateFolder(io.home, deployment), CODEX_CHOICE));

/** @param {Io} io @param {string | null} name @param {Record<string, unknown>} answers */
function keepCodexChoice(io, name, answers) {
  if (answers[CODEX] == null) return;
  const dir = stateFolder(io.home, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, CODEX_CHOICE), `${JSON.stringify({ answer: [true, 'yes'].includes(/** @type {any} */ (answers[CODEX])) ? 'yes' : 'no', at: new Date().toISOString() })}\n`);
}

/** #1639: Codex is on a ChatGPT plan by its own login status, read for its kind alone; an auth file may hold an API key. @param {Io} io @param {any} keys */
function codexOnPlan(io, keys) {
  if (keys?.codex !== 'found') return false;
  const status = () => {
    const r = io.run('codex', ['login', 'status'], { timeoutMs: 30_000 });
    return r.status === 0 ? `${r.stdout}\n${r.stderr}` : null;
  };
  return planLogin({ status }).login != null;
}

/** pending: an attempt file, with or without a board saved yet (a copy whose answer was lost has none). @param {Io} io @param {string | null} deployment @param {{ owner: string, name: string }} origin @param {boolean} offered @param {string | null} template */
function boardFacts(io, deployment, origin, offered, template) {
  const attempt = readAttempt(stateFolder(io.home, deployment), `${origin.owner}/${origin.name}`);
  return { offered, template, pending: attempt != null, attempt: attempt?.board?.number ?? null };
}

/** #1982: an uninstall --keep-journal of this repository left the records for this reinstall. @param {string} home @param {string | null} name @param {any} origin @param {string | null} other */
function reinstalled(home, name, origin, other) {
  const left = other ? installOf(home, String(name)) : null;
  return Boolean(left?.keep && left.repo?.toLowerCase() === `${origin?.owner}/${origin?.name}`.toLowerCase());
}

/** #674's question, keep by default for a reinstall that kept the records (#1982). @param {any} f */
const startQuestion = (f) => ({
  id: 'start',
  text: `This machine still holds the records of an earlier installation named ${f.deployment}: start clean, with records of its own, or keep and carry on with them?`,
  default: f.reinstall ? 'keep' : 'clean',
  why: f.reinstall ? `left by ${f.other} for this reinstall (uninstall.mjs --keep-journal, #1982): keep carries on with its install id and its journal` : `left by ${f.other}; clean leaves them where they are, unread`,
  valid: START,
  essential: true,
});

/**
 * #674: whose records the name's state folder on this machine holds, when not this installation's.
 * @param {Io} io @param {string} name @param {{ owner: string, name: string }} origin @param {Record<string, string>} kept @returns {string | null}
 */
function leftBy(io, name, origin, kept) {
  try {
    return otherInstall(io.home, name, { repo: `${origin.owner}/${origin.name}`, named: kept.RT_DEPLOYMENT === name });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return null;
  }
}

/** @param {any} f @param {List} list @param {string} name */
const listed = (f, list, name) => namesOf(f.reviewers[list].line ?? f.reviewers[list].base).includes(name);

/** @param {{ level: string, where: string } | null} kept */
const machineWhy = (kept) => {
  if (kept == null) return "E2_HIGHCPU_32, the system's default, is sized for thousands of tests; 8 processors cost a quarter of it a minute";
  if (kept.level === 'system') return `the system's default (${kept.where}), which this installation already runs on: ${NEW_MACHINE} is proposed to a new one only`;
  return `kept from ${kept.where}`;
};

const FIRST = `this is the first installation on this machine, and it keeps no name, since a name moves its folders and files; to name it, add \`RT_DEPLOYMENT=<name>\` to ${ENV_FILE} by hand`;

/** @param {any} f @returns {Record<string, string>} */
const settled = (f) => ({ ...(f.unnamed ? { RT_DEPLOYMENT: FIRST } : {}), ...(f.recorded ? { start: `this installation's own records, since ${f.recorded.slice(0, 10)}` } : {}) });

/** @param {any} f @returns {import('../wizard.mjs').Question[]} */
export function questions(f) {
  if (f.refused) return [];
  const kept = `kept from ${ENV_FILE}`;
  const why = f.kept.RT_DEPLOYMENT ? kept : f.origin ? `from your repository's name, ${f.origin.name}` : "your repository's remote names no GitHub repository";
  const cloud = factOf(f, 'RT_GCP_PROJECT') === NONE ? 'local' : 'cloud';
  // RT_GCP_PROJECT is always written, here or in the team's product file, so it marks an installation: #687, #2158
  const installed = factOf(f, 'RT_GCP_PROJECT') != null;
  const project = factOf(f, 'RT_GCP_PROJECT');
  const set = (/** @type {unknown} */ value) => (value == null ? {} : { current: String(value) });
  return [
    ...(f.unnamed ? [] : [{ id: 'RT_DEPLOYMENT', text: 'A short name for this installation (lowercase letters, digits and dashes): it keeps its folders and files on this machine apart from any other installation', default: f.deployment, ...set(f.kept.RT_DEPLOYMENT), why }]),
    ...(f.other ? [startQuestion(f)] : []),
    nameQuestion(f, kept),
    ...(f.cloud.possible
      ? [
          { id: 'journal', text: 'Where the trains keep their records and run their tests: cloud (Google BigQuery and Cloud Build, in your project) or local (a SQLite file, and the tests on this machine)', default: cloud, ...set(installed ? cloud : null), why: `gcloud on this machine is set to the project ${f.cloud.project}`, valid: /^(?:cloud|local)$/, essential: true },
          { id: 'RT_GCP_PROJECT', text: 'Which Google Cloud project to use (cloud only)', default: f.cloud.project, ...set(project === NONE ? null : project), why: project && project !== NONE ? factWhy(f, 'RT_GCP_PROJECT') : 'the project gcloud on this machine is set to' },
          { id: 'RT_DATASET', text: "The BigQuery dataset that keeps the trains' records (cloud only)", default: factOf(f, 'RT_DATASET') ?? DATASET, ...set(factOf(f, 'RT_DATASET')) },
          { id: 'RT_GCP_REGION', text: 'The Google Cloud region for the test builds and their storage (cloud only)', default: f.cloud.region, ...set(factOf(f, 'RT_GCP_REGION')), why: whyOf(f, 'RT_GCP_REGION', 'the default; if your organisation allows only some regions, pick one of them (gcloud compute regions list shows them)') },
          { id: 'RT_TEST_MACHINE', text: 'The machine type the tests run on in the cloud: E2_HIGHCPU_8 or E2_HIGHCPU_32', default: f.cloud.machine, ...set(f.cloud.machineKept ? f.cloud.machine : null), why: machineWhy(f.cloud.machineKept) },
        ]
      : []),
    ...(f.board?.offered ? [boardQuestion(f)] : []),
    { id: 'RT_BOARD_NUMBER', text: 'A GitHub Projects board to show your trains on: its number, or none', default: factOf(f, 'RT_BOARD_NUMBER') ?? NONE, ...set(factOf(f, 'RT_BOARD_NUMBER') ?? (installed ? NONE : null)), why: whyOf(f, 'RT_BOARD_NUMBER', 'none: no board is needed, the trains keep their own records') },
    todoQuestion(f.todo, installed, factWhy(f, 'RT_TODO_LIST')),
    ...docQuestions(f, installed),
    ...ownersQuestion(f),
    ...codexQuestion(f, installed),
    ...Object.entries(OFFERS).flatMap(([list, o]) =>
      f.reviewers[list].offers.filter((/** @type {Offer} */ r) => r.name !== CODEX).map((/** @type {Offer} */ r) => {
        const on = listed(f, /** @type {List} */ (list), r.name);
        return { id: `${list}-${r.name}`, text: `Add ${nameOf(r.name)} as a reviewer ${o.asked}?`, default: on, ...set(installed || f.reviewers[list].line != null ? (on ? 'yes' : 'no') : null), why: `it is set up here: ${r.via}`, valid: YES_NO };
      }),
    ),
  ];
}

/**
 * #1950: a choice is Codex named in a list, or its question answered on this installation (CODEX_CHOICE), never a list written for
 * another reviewer; with neither, a question that would leave Codex off takes only an explicit answer, so no default is kept as a no.
 * @param {any} f @param {boolean} installed @returns {import('../wizard.mjs').Question[]}
 */
function codexQuestion(f, installed) {
  const lists = /** @type {List[]} */ (Object.keys(OFFERS)).filter((list) => f.reviewers[list].offers.some((/** @type {Offer} */ r) => r.name === CODEX));
  if (!lists.length) return [];
  const on = lists.map((list) => listed(f, list, CODEX));
  const chose = on.some(Boolean) || f.codexChosen === true;
  const via = f.reviewers[lists[0]].offers.find((/** @type {Offer} */ r) => r.name === CODEX).via;
  const plan = f.codexPlan === true;
  const byDefault = on.some(Boolean) || (!installed && plan);
  return [
    {
      id: CODEX,
      text: 'Add Codex as a reviewer: of each car, in round 1 beside Sonnet and never blocking (`RT_CAR_REVIEWERS`), and of each whole train at its close-out (`RT_CLOSEOUT_REVIEWERS`)? A car is reviewed on your ChatGPT plan alone',
      default: byDefault,
      ...(chose && on.every((x) => x === on[0]) ? { current: on[0] ? 'yes' : 'no' } : {}),
      why: `it is set up here: ${via}${plan ? ', logged in with a ChatGPT plan' : '; no ChatGPT plan login is confirmed, and a car is never reviewed on an API key, only the close-out is'}`,
      valid: YES_NO,
      essential: true,
      ...(chose || byDefault ? {} : { consent: true }),
    },
  ];
}

/** @param {string[]} names @returns {string} */
const reviewersLater = (names) => {
  const example = names.includes(CODEX) ? 'add Codex on every car, I have the subscription' : 'add another reviewer on every car';
  return `the reviewers are \`RT_CAR_REVIEWERS\` and \`RT_CLOSEOUT_REVIEWERS\` in ${PRODUCT_FILE}; change them later in words, in a Claude Code session here, for example: "${example}"`;
};

/** @param {any} f @param {{ list: List, value: string | null }[]} lists @param {Io} io @param {(text: string, mark?: string) => void} say */
function reviewersSaid(f, lists, io, say) {
  for (const { list, value } of lists) say(`the reviewers ${OFFERS[list].where}: ${value ?? `${f.reviewers[list].base}, the default`}`);
  const named = lists.flatMap(({ list, value }) => namesOf(value ?? f.reviewers[list].base));
  const found = f.reviewers.car.offers.some((/** @type {Offer} */ r) => r.name === CODEX);
  say(reviewersLater(found ? [...named, CODEX] : named));
  ratesSaid(f, lists, io, say);
}

/** #2594. A settings file the loader refuses says nothing here: the write after it does. @param {any} f @param {{ list: List, value: string | null }[]} lists @param {Io} io @param {(text: string, mark?: string) => void} say */
function ratesSaid(f, lists, io, say) {
  const reviewers = lists.flatMap(({ list, value }) => namesOf(value ?? f.reviewers[list].base).map((n) => (list === 'closeout' ? `close-out ${n}` : n)));
  try {
    const rates = ratesVerdict({ settings: io.settings(), home: io.home, deployment: f.deployment ?? null, reviewers, catalog: io.catalog });
    say(`each role's model and its rate: ${rates.note}`, rates.warn ? MARK.warn : '');
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
  }
}

/** #1415: the product's name, kept from its file; a name of this machine's own, from the env file. @param {any} f @param {string} kept @returns {import('../wizard.mjs').Question} */
function nameQuestion(f, kept) {
  const now = f.kept.RT_SYSTEM_NAME ?? f.productName;
  const why = f.kept.RT_SYSTEM_NAME ? `${kept}: this machine's own name` : f.productName ? `kept from ${PRODUCT_FILE}` : `your repository's name, written to ${PRODUCT_FILE} for every machine`;
  return { id: 'RT_SYSTEM_NAME', text: "The name your trains go by: in the notices to your phone, on the board, in the Factory Center's header, in the window that shows a train at work, and in the trains' comments on GitHub", default: now ?? f.origin?.name ?? null, ...(now == null ? {} : { current: String(now) }), why, valid: SYSTEM_NAME };
}

/**
 * #1415: the answer goes into the product file, which the install's PR carries; where this machine keeps a line of its own,
 * there, an override. @param {any} f @param {Record<string, unknown>} answers
 */
function trainsName(f, answers) {
  const shown = String(answers.RT_SYSTEM_NAME ?? f.kept.RT_SYSTEM_NAME ?? f.productName ?? f.origin.name).trim();
  const entry = [{ variable: 'RT_SYSTEM_NAME', value: shown }];
  const own = f.kept.RT_SYSTEM_NAME != null;
  return { shown, local: own ? entry : [], product: own ? [] : entry, said: own ? `${shown}, this machine's own, kept in ${ENV_FILE} over the product's` : shown };
}

/** @param {any} f @returns {import('../wizard.mjs').Question} */
const boardQuestion = (f) => ({
  id: 'board',
  // #1104 asked for "a Train Guard board"; #653 keeps that factory word out of every question
  text: `Create a board for your trains on GitHub, for ${f.origin.owner}/${f.origin.name}?`,
  default: 'no',
  // #687: an installation's rerun keeps its no unasked; an unfinished board is asked again
  ...(f.kept.RT_GCP_PROJECT != null && !f.board.pending ? { current: 'no' } : {}),
  why: f.board.pending ? `an earlier run started ${f.board.attempt ? `board ${f.board.attempt}` : 'a board'} and did not finish it: yes looks for that one first and finishes it` : `yes copies the trains' board, its fields and its view, into ${f.origin.owner}'s GitHub Projects, links the repository to it and writes its number`,
  valid: YES_NO,
  essential: true,
});

/** null: no line, and the defaults hold. @param {any} f @param {List} list @param {Record<string, unknown>} answers @param {boolean} cloud */
export function reviewerList(f, list, answers, cloud) {
  const { line, base, offers } = f.reviewers[list];
  const offered = offers.map((/** @type {Offer} */ r) => r.name);
  const yes = (/** @type {string} */ name) => (name !== 'gemini' || cloud) && [true, 'yes'].includes(/** @type {any} */ (answers[name === CODEX ? CODEX : `${list}-${name}`]));
  const from = namesOf(line ?? base);
  const names = [...from.filter((n) => !offered.includes(n) || yes(n)), ...offered.filter((n) => yes(n) && !from.includes(n))];
  return line == null && names.join(',') === from.join(',') ? null : names.join(',');
}

/** @typedef {{ variable: string, value: string }} Line */

/**
 * The env file's lines this step writes; a fact the team's product file holds stays there (#2158), this machine's line only
 * for another answer, its own override, and `team` the facts left to the product file.
 * @param {any} f @param {{ name: string | null, trains: { local: Line[] }, cloud: boolean, project: string, dataset: string, region: string, machineLine: Line[], board: string, store: string | null, todo: string }} o
 * @returns {{ local: Line[], team: Line[] }}
 */
function localLines(f, { name, trains, cloud, project, dataset, region, machineLine, board, store, todo }) {
  /** @type {Line[]} */
  const team = [];
  const own = (/** @type {Line[]} */ entries) =>
    entries.filter((e) => {
      const theirs = f.shared?.[e.variable] === e.value;
      if (theirs) team.push(e);
      return !theirs;
    });
  const local = [
    ...(name == null ? [] : [{ variable: 'RT_DEPLOYMENT', value: name }]),
    ...own([{ variable: 'RT_REPO_OWNER', value: f.origin.owner }, { variable: 'RT_REPO_NAME', value: f.origin.name }]),
    ...trains.local,
    // Written, never left unset: unset borrows gcloud's project and stays cloud (#216, #213).
    ...own([{ variable: 'RT_GCP_PROJECT', value: cloud ? project : NONE }]),
    ...(cloud ? [...own([{ variable: 'RT_DATASET', value: dataset }, { variable: 'RT_GCP_REGION', value: region }]), ...machineLine] : []),
    ...(board !== NONE || factOf(f, 'RT_BOARD_NUMBER') != null ? own([{ variable: 'RT_BOARD_NUMBER', value: board }]) : []),
    ...(store == null ? [] : [{ variable: 'RT_STATE_STORE', value: store }]),
    ...own(todoEntry(todo, f.todo)),
  ];
  return { local, team };
}

/** @typedef {(io: Io) => { lines: string[], status: number }} Check */

/** @param {any} f @param {Record<string, unknown>} answers @param {Io} io @param {Check} check @returns {import('../wizard.mjs').Applied} */
export function apply(f, answers, io, check) {
  /** @type {{ mark: string, text: string }[]} */
  const lines = [];
  const say = (/** @type {string} */ text, mark = '') => lines.push({ mark, text });
  /** @type {NonNullable<import('../wizard.mjs').Applied['next']>} */
  let next = [];
  /** @type {import('../wizard.mjs').Command[]} */
  let commands = [];
  const done = () => {
    const status = lines.some((l) => l.mark === BAD) ? 1 : 0;
    return { lines, status, commands: status ? [] : commands, ...(next.length && !status ? { next } : {}) };
  };
  if (f.refused) return say(f.refused, BAD), done();
  const { needs, setup, web } = hostFor(io);
  if (!f.origin) return say(`your repository has no ${needs.name} address: git remote add origin ${web('<owner>/<name>').repository}, ${AGAIN}`, BAD), done();
  const name = f.unnamed || answers.RT_DEPLOYMENT == null ? null : String(answers.RT_DEPLOYMENT);
  const trains = trainsName(f, answers);
  if (!SYSTEM_NAME.test(trains.shown)) return say(`the name your trains go by must be one line of at most 100 characters, with no backtick: run this step again and give such a name`, BAD), done();
  if (!name && !f.unnamed) return say(`no short name for this installation comes from your repository's name ${f.origin.name} (${RESERVED_DEPLOYMENTS.join(' and ')} are kept for the first one): run this step again and give a short name of your own`, BAD), done();
  const cloud = f.cloud.possible && answers.journal === 'cloud';
  const project = String(answers.RT_GCP_PROJECT ?? NONE);
  if (cloud && project === NONE) return say(`cloud records need a Google Cloud project, and none was named: run this step again and name the project, or answer local`, BAD), done();
  const board = String(answers.RT_BOARD_NUMBER ?? NONE);
  const create = Boolean(f.board?.offered) && [true, 'yes'].includes(/** @type {any} */ (answers.board));
  if (create && board !== NONE) return say(`answer either a board's number or yes to a new board, not both: run this step again`, BAD), done();
  const dataset = String(answers.RT_DATASET ?? DATASET);
  const region = String(answers.RT_GCP_REGION ?? f.cloud.region);
  const machine = String(answers.RT_TEST_MACHINE ?? f.cloud.machine);
  const todo = todoPlace(answers.RT_TODO_LIST, f.todo);
  let beside;
  try {
    beside = storeBeside(f.machineDir, name);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return say(settingsRefused(error), BAD), done();
  }
  const systemKept = f.unnamed && f.systemStore != null ? { value: f.systemStore, file: "the system's defaults" } : null;
  const elsewhere = f.envStore != null ? { value: f.envStore, file: 'the environment' } : (beside ?? systemKept);
  const store = elsewhere?.value ?? f.localStore?.value ?? 'sqlite';
  const from = f.cloud.machineKept;
  const machineLeft = from?.level === 'local' && from.where !== ENV_FILE && !((name == null || isDeployment(name)) && localFilesOf(name).includes(from.where));
  const machineLine = cloud && (machine !== f.cloud.resolved || machineLeft) ? [{ variable: 'RT_TEST_MACHINE', value: machine }] : [];
  const { local, team } = localLines(f, { name, trains, cloud, project, dataset, region, machineLine, board, store: elsewhere == null ? store : null, todo });
  const repo = `${f.origin.owner}/${f.origin.name}`;
  let other = null;
  try {
    other = name == null ? null : otherInstall(io.home, name, { repo, named: f.kept.RT_DEPLOYMENT === name });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return say(settingsRefused(error), BAD), done();
  }
  // The start question is asked of the name detect() read; another name's answer never reaches here (#725).
  if (other != null && !(name === f.deployment && f.other != null)) return say(`the name ${name} holds records left on this machine by ${other}, and this run could not ask whether to start clean or keep them, as it read the name ${f.deployment ?? 'none'}: write \`RT_DEPLOYMENT=${name}\` into ${ENV_FILE} yourself, ${AGAIN}`, BAD), done();
  const clean = other != null && answers.start !== 'keep';
  const lists = /** @type {List[]} */ (Object.keys(OFFERS)).map((list) => ({ list, value: reviewerList(f, list, answers, cloud) }));
  const docs = docPlaces(f, answers);
  const owners = ownersOfAnswer(f, answers);
  const product = [...trains.product, ...lists.flatMap(({ list, value }) => (value == null ? [] : [{ variable: OFFERS[list].variable, value }])), ...docs.lines, ...(owners ? [{ variable: 'RT_OWNERS', value: owners }] : [])];

  if (!f.known.machine) say(`the machine step did not run: Google Cloud is offered only where ${ENV_FILE} names a project already`, MARK.notMine);
  if (!f.known.keys) say('the keys step did not run: no reviewer is offered, and a list already written is kept', MARK.notMine);
  say(`this installation: ${name ?? 'the first on this machine, unnamed'}, the repository ${repo} (its origin), its trains' name ${trains.said}`);
  if (other) say(clean ? `a clean start: the records left under ${name} on this machine by ${other} stay where they are, and this installation never reads them` : `kept: this installation carries on with the records left under ${name} on this machine by ${other}`);
  // A scheduled job's body keeps the install id of its last schedule or deploy: #733
  if (clean && cloud) say(`the nightly builds and the availability probe, where they were scheduled before, still mark their records as the earlier installation's, which this one never reads: \`bash ${systemPrefix()}ci/coverage-daily.sh schedule\` and \`bash ${systemPrefix()}quality/probe.sh deploy\` once this run is done`, MARK.warn);
  say(cloud ? `the records: Google Cloud, the project ${project}, the BigQuery dataset ${dataset}; the test builds in ${region}, on ${machine}` : 'the records: a SQLite file on this machine, and the tests run here');
  if (team.length) say(`the team's facts, kept in ${PRODUCT_FILE} for every operator: ${team.map((e) => e.variable).join(', ')}; nothing written for them into ${ENV_FILE}`);
  if (elsewhere != null) say(`this machine's state: ${store}, already set in ${elsewhere.file}: nothing written`, MARK.notMine);
  else if (f.localStore && f.localStore.file !== ENV_FILE) say(`this machine's state: ${store}, set in ${f.localStore.file}, which ${name ?? 'the first installation'} does not read: written into ${ENV_FILE}`);
  else say(store === 'sqlite' ? "this machine's state: a SQLite file in its state folder" : `this machine's state: ${store}, kept from ${ENV_FILE}`);
  const boardOf = (/** @type {string} */ b) => (b === NONE ? 'none' : `number ${b}`);
  if (f.exportedBoard != null && f.exportedBoard !== board) say(`the board: ${boardOf(f.exportedBoard)}, set in your shell's environment, wins over ${boardOf(board)}: \`unset RT_BOARD_NUMBER\` there and in your shell's profile, ${AGAIN}`, MARK.notMine);
  else if (!create) say(board === NONE ? 'the board: none; the trains keep their own records' : `the board: number ${board}`);
  // #1180: the rerun without --quick, whose board question a kept no would skip
  if (f.board && !f.board.offered) say(`a board for your trains needs gh's project permission: \`${setup.commands.boardAccess}\`, then \`node ${systemPrefix()}train/setup/wizard.mjs --only deployment\`, which asks the board question`, MARK.notMine);
  else if (f.board?.pending && !create) say(`${f.board.attempt ? `board ${f.board.attempt}` : 'a board'}, started by an earlier run, is not finished: answer yes to finish it${f.board.attempt ? ', or delete it on GitHub' : ''}`, MARK.notMine);
  const made = create ? boardMade(f, io, name, say) : null;
  if (made) local.push({ variable: 'RT_BOARD_NUMBER', value: String(made.number) });
  next = made?.next ?? [];
  if (board !== NONE && !f.ghProject) say(`gh cannot reach project boards yet, which a board needs: ${setup.commands.boardAccess}, ${AGAIN}`, MARK.notMine);
  if (!cloud && [true, 'yes'].includes(/** @type {any} */ (answers['car-gemini']))) say('Gemini: not added, it reviews in Google Cloud only', MARK.notMine);
  reviewersSaid(f, lists, io, say);
  say(todoSaid(todo));
  say(docsSaid(docs.places));
  say(ownersSaid(owners, f.owners));

  /** @type {ReturnType<typeof planFile>[]} */
  let plans;
  try {
    plans = [planFile({ file: path.join(/** @type {string} */ (io.root), ENV_FILE), level: 'local', entries: local })];
    if (product.length) plans.push(planFile({ file: path.join(/** @type {string} */ (io.root), PRODUCT_FILE), level: 'project', entries: product }));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return say(settingsRefused(error), BAD), done();
  }
  const verb = io.dryRun ? 'would write' : 'writes';
  for (const plan of plans) {
    const file = path.basename(plan.file);
    say(plan.changed ? `${verb} ${file}:` : `${file}: nothing to change`);
    for (const d of plan.diff) say(`  ${d}`);
  }
  if (io.dryRun) {
    layDocs(io, docs.places, say);
    commands = todoOffer(io, todo, say);
    next = [...next, ...todoLeft(commands)];
    return { ...done(), planned: Object.fromEntries([...local, ...product].map((e) => [e.variable, e.value])) };
  }
  try {
    for (const plan of plans) applyFile(plan);
    layDocs(io, docs.places, say);
    if (made) dropAttempt(made.dir);
    if (clean) fs.rmSync(path.join(stateFolder(io.home, name), CODEX_CHOICE), { force: true });
    keepCodexChoice(io, name, answers);
    if (name != null && (other != null || installOf(io.home, name) == null)) recordInstall(io.home, name, { repo, ...(clean ? {} : { id: installOf(io.home, name)?.id ?? null }) });
    readBack(io, [...local, ...team, ...product, ...(elsewhere == null ? [] : [{ variable: 'RT_STATE_STORE', value: store }]), ...(cloud && !machineLine.length ? [{ variable: 'RT_TEST_MACHINE', value: machine }] : [])], check, say);
    commands = todoOffer(io, io.settings().get('todoList'), say);
    next = [...next, ...todoLeft(commands)];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    say(settingsRefused(error), BAD);
  }
  return done();
}

/**
 * The board on the person's yes (#1104): the dry run's + lines, else the board whole, or a ❌ whose attempt the next run resumes.
 * @param {any} f @param {Io} io @param {string | null} name @param {(text: string, mark?: string) => void} say
 * @returns {{ number: number, dir: string, next: NonNullable<import('../wizard.mjs').Applied['next']> } | null}
 */
function boardMade(f, io, name, say) {
  const { owner, name: repo } = f.origin;
  const title = boardTitle(repo);
  const template = f.board.template === NONE ? null : f.board.template;
  if (io.dryRun) {
    say(`+ ${template ? `copies the trains' template board (RT_BOARD_TEMPLATE) into ${owner}'s GitHub Projects as "${title}": its fields and its view, no items` : `makes the board "${title}" in ${owner}'s GitHub Projects, field by field`}`);
    say(`+ links ${owner}/${repo} to it, and gives it every field and option the trains read`);
    say(`+ RT_BOARD_NUMBER, the new board's number, into ${ENV_FILE}`);
    return null;
  }
  const dir = stateFolder(io.home, name);
  try {
    const made = createBoard({ gh: ghResult((args, input, opts) => io.gh(args, input, { ...opts, timeout: 120_000, waits: [] })), dir, owner, name: repo, template });
    say(`the board: number ${made.number}, linked to ${owner}/${repo}, with every field the trains read: ${made.url}`, MARK.ok);
    if (made.copied) return { number: made.number, dir, next: [] };
    say(`the board was made field by field, ${template ? `as GitHub refused the template's copy (${made.refused.join('; ')})` : 'as `RT_BOARD_TEMPLATE` is none'}: its trains' view is left to you`, MARK.warn);
    const what = "the board's trains' view, the one step left by hand: group it by Train, sort it by Car # ascending and filter it -no:Train (GitHub's API makes no grouped or sorted view)";
    return { number: made.number, dir, next: [{ what, step: null, argv: hostFor(io).setup.commands.viewBoard(owner, made.number) }] };
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    say(`the board: ${error.message}; ${ATTEMPT_FILE} in ${dir} keeps the attempt, which this step's next run resumes before it makes any other: ${AGAIN}`, BAD);
    return null;
  }
}

/** @param {Io} io @param {{ variable: string, value: string }[]} written @param {Check} check @param {(text: string, mark?: string) => void} say */
function readBack(io, written, check, say) {
  const settings = io.settings();
  settings.check();
  const wrong = written.flatMap(({ variable, value }) => {
    const found = settings.resolve(variable);
    if (found?.value === value) return [];
    const fix = found?.level === 'env' ? `\`unset ${variable}\` in your shell` : found?.file ? `take that line out of ${path.basename(found.file)}` : `write \`${variable}=${value}\` into ${ENV_FILE}`;
    return [`\`${variable}=${value}\` was written, but ${found ? found.value : 'nothing'} is read back: ${fix}, ${AGAIN}`];
  });
  for (const line of wrong) say(line, BAD);
  for (const line of check(io).lines.filter((l) => /^settings: |^\s+refused\s/.test(l))) say(`a setting is refused (${line.trim().replace(/^settings: |^refused\s+/, '')}): correct that line, ${AGAIN}`, BAD);
  if (wrong.length) return;
  const reviewers = `${settings.get('carReviewers')} per car, ${settings.get('closeoutReviewers')} at the close-out`;
  say(`read back: ${settings.get('deployment') ?? 'the first installation'}, Google Cloud ${googleCloudOff(settings) ? 'off: the records are in SQLite' : 'on'}, the reviewers ${reviewers}`, MARK.ok);
}

/** The settings alone, no login asked. @param {Io} io */
const settingsAlone = (io) => {
  const { needs } = hostFor(io);
  return checkSettings({ env: io.env, root: io.root, logins: { ...NO_LOGINS, [needs.login.key]: () => null }, needs });
};

/** @param {Check} [check] @returns {import('../wizard.mjs').Step} */
export const deploymentStep = (check = settingsAlone) => ({
  id: 'deployment',
  title: 'This installation: its name and repository, the name your trains go by, cloud or local records, the board, and the reviewers your keys allow',
  detect,
  questions,
  settled,
  apply: (f, answers, io) => apply(f, answers, io, check),
  after: (f, io) => todoAfter(io),
});

export const step = deploymentStep();
