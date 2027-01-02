// @ts-check
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';

import { chosenHost, hostFor, portsAt, valueOf } from '../../../lib/code-host/hosts.mjs';
import { appFile, CLIENT_ID, readApp, rsaKey } from '../../../lib/code-host/github/app/account.mjs';
import { HOST } from '../../../lib/code-host/github/web.mjs';
import { ConfigError, ENV_FILE, parseRemote, PRODUCT_FILE, REGISTRY } from '../../../lib/settings.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';
import { systemPrefix } from '../../../lib/system-root.mjs';
import { MARK } from '../../deployment.mjs';
import { LIMIT_MS, oneExchange } from '../github-app/exchange.mjs';
import { appsOf, candidate, heldOf, keepNew, keyIn, named, readyFolder } from '../github-app/files.mjs';
import { appAt, converted, formAt, installAt, isOn, kindOf, manifestOf, pageOf } from '../github-app/github.mjs';
import { AGAIN, settingsRefused } from './40-product.mjs';
import { plainWords } from './90-check.mjs';

/** @typedef {import('../wizard.mjs').Io} Io */
/** @typedef {import('../wizard.mjs').Applied} Applied */
/** @typedef {{ mark: string, text: string }} Line */
/** @typedef {{ refused?: string, offered: boolean, repo: string | null, connected: string | null, reuse: import('../github-app/files.mjs').Known | null, kept: import('../github-app/files.mjs').Known | null, owners: 'named' | 'asked' | 'nobody' }} Facts owners: asked, where the deployment step asks it in this run */
/** An App to check: `lay` gives the file the checks read, `keep` puts a brought key in its place and `drop` takes it away. @typedef {{ app: import('../../../lib/code-host/github/app/account.mjs').App, place: string, lay: () => string, keep: () => void, drop: () => void, said: string[] }} Found */
/** @typedef {{ io: Io, f: Facts, repo: string, answers: Record<string, unknown>, lines: Line[] }} Run */
/** @typedef {{ checkouts?: (machine: { home: string, env: Record<string, string | undefined> }) => string[], limitMs?: number, napMs?: number }} Seams a test's: the machine's other checkouts, and its own times */

const VARIABLE = 'RT_GITHUB_APP_FILE';
const ON = Object.freeze(['reuse', 'kept', 'connect', 'make']);
/** The answers there are, by which Apps this machine holds. @param {Facts} f */
const answersOf = ({ reuse, kept }) => (reuse && kept ? /^(?:reuse|kept|connect|make|skip)$/ : reuse ? /^(?:reuse|connect|make|skip)$/ : kept ? /^(?:kept|connect|make|skip)$/ : /^(?:connect|make|skip)$/);
const WIZARD = `node ${systemPrefix()}train/setup/wizard.mjs`;
const ONLY = `\`${WIZARD} --only github-app\``;
const UNDO = `\`node ${systemPrefix()}train/setup/github-app/undo.mjs\``;
const UNCHANGED = 'nothing is switched on, and the trains sign in as they did before';
const ownersValid = /** @type {(value: string) => boolean} */ (REGISTRY.find((e) => e.variable === 'RT_OWNERS')?.valid);
const ownersLine = (/** @type {unknown} */ raw) => chosenHost().setup.ownersLine(raw);
/** @param {string | null} owners */
const someone = (owners) => Boolean(owners?.split(',').some((o) => o.trim()));

/** @param {Io} io */
function repoOf(io) {
  const s = io.settings();
  const [owner, name] = [s.get('repoOwner'), s.get('repoName')];
  const origin = owner && name ? { owner, name } : io.root ? parseRemote(io.run('git', ['-C', io.root, 'remote', 'get-url', 'origin']).stdout) : null;
  return origin && `${origin.owner}/${origin.name}`;
}

/** The App in use, by its name; one that does not read is the check's to say. @param {string | null} file */
function slugIn(file) {
  try {
    return file && readApp(file).slug;
  } catch {
    return path.basename(String(file));
  }
}

/** @param {Io} io @param {import('../wizard.mjs').Ctx} ctx @param {Seams} seams @returns {Promise<Facts>} */
async function detect(io, ctx, { checkouts }) {
  /** @type {Facts} */
  const none = { offered: false, repo: null, connected: null, reuse: null, kept: null, owners: 'nobody' };
  if (hostFor(io).host !== HOST) return none;
  try {
    const settings = io.settings();
    const repo = repoOf(io);
    const file = appFile(settings, io.env);
    const asked = /** @type {any} */ (ctx.facts.deployment)?.owners;
    const owners = someone(settings.get('owners')) ? 'named' : asked?.kept || asked?.you || asked?.app ? 'asked' : 'nobody';
    const { reuse, kept } = repo ? await appsOf({ home: io.home, env: io.env, owner: repo.split('/')[0], but: file, checkouts }) : none;
    return { offered: true, repo, connected: slugIn(file), reuse, kept, owners };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { ...none, refused: settingsRefused(error) };
  }
}

/** @param {Facts} f @returns {import('../wizard.mjs').Question[]} */
function questions(f) {
  if (!f.offered) return [];
  const owner = f.repo?.split('/')[0] ?? 'the repository';
  const reuse = f.reuse ? `reuse: the App ${f.reuse.slug}, which another repository on this machine uses, with this one added to it; ` : '';
  const kept = f.kept ? `kept: the App ${f.kept.slug}, whose key this machine keeps and no repository here uses yet; ` : '';
  const only = '(only to connect one)';
  const connecting = { question: 'app', is: ['connect'] };
  return [
    {
      id: 'app',
      text: `Should the trains have an account of their own on GitHub, a GitHub App? Their comments, pushes and pull requests then carry its name and use a limit of their own, not your login's. ${reuse}${kept}connect: an App of ${owner} that you have, by its client ID and a key you downloaded; make: a new one, confirmed in your browser; skip: leave it as it is`,
      default: 'skip',
      ...(f.connected ? { current: 'skip' } : {}),
      why: f.connected ? `connected now: ${f.connected}` : `optional, and your login goes on working without it. Who may make one: ${f.repo ? `${owner}, or, where that is an organisation, its owners and whoever they let manage its Apps` : "the repository's owner"}`,
      valid: answersOf(f),
      fresh: true,
    },
    { id: 'clientId', text: `The App's client ID, from its page on GitHub ${only}`, default: null, when: connecting, consent: true, valid: CLIENT_ID, invalid: 'is not a client ID: letters, digits, dots and dashes, as Iv23…' },
    { id: 'key', text: `Where the private key you downloaded from the App's page is: a path on this machine, never the key itself ${only}`, default: null, when: connecting, consent: true, valid: /^(?:~\/|\/)[^\r\n]{1,1000}$/, invalid: 'is not a path that begins with / or ~/' },
    { id: 'replace', text: `If this machine holds another key of that App already, put this one in its place? ${only}`, default: 'no', when: connecting, why: 'every installation here that uses that file then signs in with the new key', valid: /^(?:yes|no)$/, fresh: true },
    ...(f.owners === 'nobody' ? [{ id: 'RT_OWNERS', text: 'Who gives a train its go: the GitHub logins of people, separated by commas. Nobody is named yet, and an App never gives one (not asked to skip)', default: null, when: { question: 'app', is: ON }, consent: true, valid: (/** @type {string} */ v) => ownersValid(ownersLine(v)) }] : []),
  ];
}

/** @param {Facts} f @returns {Record<string, string>} */
const settled = (f) => (!f.offered ? { app: 'your repository is not on GitHub' } : f.owners === 'nobody' ? {} : { RT_OWNERS: f.owners === 'named' ? `named in ${PRODUCT_FILE} already` : 'asked with this installation' });

/** What a person's own gh answers, null where it does not. @param {Io} io */
const asPerson = (io) => (/** @type {string[]} */ args) => {
  try {
    return String(io.gh(args, undefined, { as: 'person', timeout: 30_000, waits: [] }));
  } catch {
    return null;
  }
};

/** The person's own login, null where gh has none. @param {Io} io @param {string} repo */
function whoIs(io, repo) {
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {object | undefined} */ opts) => io.gh(args, input, { ...opts, timeout: 30_000, waits: [], as: 'person' });
  try {
    return valueOf(portsAt(hostFor(io), repo, { gh, env: io.env }).tracker.account()).login;
  } catch {
    return null;
  }
}

/**
 * Why this person may not register an App for the repository's owner, null where they may or nothing says: who can is named.
 * @param {Io} io @param {string} repo @param {import('../github-app/github.mjs').Kind} ownedBy @returns {Promise<string | null>}
 */
async function mayNot(io, repo, ownedBy) {
  const owner = repo.split('/')[0];
  const you = whoIs(io, repo);
  if (!you || you.toLowerCase() === owner.toLowerCase()) return null;
  if (ownedBy === 'person') return `only ${owner} can make an App for a repository of ${owner}, and gh is signed in here as ${you}: ask ${owner} to run this step, or skip it, as your own login goes on working`;
  const role = asPerson(io)(['api', `user/memberships/orgs/${owner}`, '--jq', '.role'])?.trim();
  if (role !== 'member') return null;
  const who = `an owner of ${owner} can make an App for it, and so can a member they let manage its GitHub Apps; you, ${you}, are a member`;
  if (await io.ask(`${who}. Do they let you? [y/N] `)) return null;
  return `${who}: its owners are at https://${HOST}/orgs/${owner}/people?query=role%3Aowner; ask one to run this step, or skip it, as your own login goes on working`;
}

/** @param {Io} io @param {string} line */
const note = (io, line) => (io.note ?? io.say)(line);

/** A new App, made in the person's browser; null with a line that says why there is none. @param {Run} run @param {Seams} seams @returns {Promise<Found | null>} */
async function made({ io, repo, lines }, { limitMs = LIMIT_MS }) {
  const [owner] = repo.split('/');
  const ownedBy = await kindOf(owner, asPerson(io));
  if (!ownedBy) throw new ConfigError(`GitHub did not say whether ${owner} is a person or an organisation, and each makes an App at its own address`);
  const why = await mayNot(io, repo, ownedBy);
  if (why) return lines.push({ mark: MARK.notMine, text: `${why}; ${UNCHANGED}` }), null;
  const folder = readyFolder(io.home);
  const board = (io.settings().get('boardNumber') ?? 'none') !== 'none';
  const take = async (/** @type {string} */ code) => {
    const held = heldOf(await converted(code));
    return { slug: held.slug, file: keepNew(folder, held), location: installAt(held.slug) };
  };
  const got = await oneExchange({
    limitMs,
    take,
    form: ({ redirect, state }) => ({
      title: 'An account of their own for your trains',
      text: `GitHub opens next with everything filled in: read what the App may do, change its name if you like, and confirm. You have to be signed in there as ${ownedBy === 'person' ? owner : `an owner of ${owner}, or as someone they let manage its Apps`}.`,
      action: formAt(owner, ownedBy, state),
      manifest: manifestOf({ repo, redirect, board, ownedBy }),
      button: 'Make the App on GitHub',
    }),
    ready: (url) => {
      note(io, `Open this address in a browser on this machine, within ${Math.round(limitMs / 60_000)} minutes, and press its one button:`);
      note(io, `  ${url}`);
      const { port } = new URL(url);
      note(io, `Where your browser is on another machine, run this there first, with the name you sign in to this one by, and keep it open: ssh -L ${port}:127.0.0.1:${port} you@this-machine`);
      note(io, 'If the browser ends on a page it cannot open, paste the address it ended on here (it is not shown as you type); Ctrl+C stops.');
    },
    paste: (signal) => io.prompt('> ', { hidden: true, signal }),
    note: (line) => note(io, `${MARK.bad} ${line}`),
  });
  return { ...kept(got.file), said: [`the App ${got.slug} is made, and its key is kept in ${named(io.home, got.file)}, which only you can read; your browser asked for nothing else, and no other secret of it is kept`] };
}

/** An App whose key is in its place already. @param {string} file */
const kept = (file) => ({ app: readApp(file), place: file, lay: () => file, keep: () => {}, drop: () => {} });

/** The App a person brought, by its client ID and a key of its own. @param {Run} run @returns {Promise<Found>} */
async function brought({ io, repo, answers }) {
  const [client_id, given] = [String(answers.clientId ?? ''), String(answers.key ?? '')];
  if (!client_id || !given) throw new ConfigError(`to connect an App, give its client ID and the path of a key you downloaded from its page: ${ONLY} asks both`);
  const pem = keyIn(io.home, given);
  const key = /** @type {import('node:crypto').KeyObject} */ (rsaKey(pem));
  const { slug, owner } = await appAt({ clientId: client_id, slug: '', key });
  const whose = repo.split('/')[0];
  if (owner.toLowerCase() !== whose.toLowerCase()) throw new ConfigError(`the App ${slug} is ${owner}'s, and a private App goes on its own account's repositories alone: one for ${repo} has to be ${whose}'s`);
  const held = candidate(readyFolder(io.home), heldOf({ client_id, slug, pem }));
  const place = named(io.home, held.place);
  if (held.there === 'other' && answers.replace !== 'yes') throw new ConfigError(`${place} holds another key of the App ${slug} already, and it is not written over without your yes: run this step again and answer yes to put this key in its place`);
  return { ...held, app: { clientId: client_id, slug, key }, said: [`the key of ${slug} is kept in ${place}, which only you can read: the file you downloaded, ${given}, is not needed any more, so delete it`] };
}

/** The App this machine holds already, as the answer names it. @param {Facts} f @param {unknown} answer */
const heldBy = (f, answer) => (answer === 'reuse' ? f.reuse : answer === 'kept' ? f.kept : null);

/** @param {Run} run @returns {Found} */
function had({ f, answers }) {
  const held = heldBy(f, answers.app);
  if (!held) throw new ConfigError('this machine holds no App to use again');
  const { file, slug } = held;
  return { ...kept(file), said: [`the App ${slug}, which this machine had: no new App and no new key`] };
}

/** Until the App is on the repository, for a person who is there to add it. @param {Run} run @param {Found} found @param {Seams} seams */
async function addedTo({ io, repo }, { app }, { limitMs = LIMIT_MS, napMs = 3000 }) {
  if ((await isOn(app, repo)) || !io.tty) return;
  note(io, `Add ${repo} to the App ${app.slug} now, if your browser has not opened it already: ${installAt(app.slug)}`);
  note(io, `This goes on by itself once GitHub says it is there (Ctrl+C stops; ${Math.round(limitMs / 60_000)} minutes at most).`);
  for (const until = Date.now() + limitMs; Date.now() < until && !(await isOn(app, repo)); ) await sleep(napMs);
}

/** The owners and the App into their files: both are planned before either is written. @param {Run} run @param {string} file @param {string | null} owners null: named already @returns {string[]} what was written */
function switchedOn({ io }, file, owners) {
  const root = /** @type {string} */ (io.root);
  const plans = [
    ...(owners ? [planFile({ file: path.join(root, PRODUCT_FILE), level: 'project', entries: [{ variable: 'RT_OWNERS', value: owners }] })] : []),
    planFile({ file: path.join(root, ENV_FILE), level: 'local', entries: [{ variable: VARIABLE, value: named(io.home, file) }] }),
  ];
  for (const plan of plans) applyFile(plan);
  return plans.flatMap((plan) => plan.diff.map((d) => `  ${path.basename(plan.file)}: ${d}`));
}

/** What an answer other than skip needs before anything is asked of GitHub: who gives a go, and no other App in the way. @param {Run} run @returns {string | null} the owners to name, null where they are named */
function ownersFor({ io, answers }) {
  const exported = io.env[VARIABLE]?.trim();
  if (exported) throw new ConfigError(`your shell exports \`${VARIABLE}=${exported}\`, which wins over this step's: \`unset ${VARIABLE}\` there and in its profile`);
  if (someone(io.settings().get('owners'))) return null;
  const owners = answers.RT_OWNERS == null ? '' : ownersLine(answers.RT_OWNERS);
  if (!someone(owners)) throw new ConfigError('with an App someone has to be named who gives a train its go, since an App never does, and nobody is: give the GitHub logins of those people');
  return owners;
}

const CHECKED = Object.freeze({ ok: MARK.ok, warn: MARK.warn, fail: MARK.bad });

/** The App read with the owners by the doctor's own lines; true where nothing keeps it from working. @param {Run} run @param {string} file @param {string | null} owners */
function works({ io, repo, lines }, file, owners) {
  const settings = io.settings();
  const said = hostFor(io).setup.account?.({ env: io.env, settings, repo, file, owners: owners ?? settings.get('owners') })?.lines ?? [];
  for (const l of said) lines.push({ mark: CHECKED[l.level], text: plainWords(`${l.label}: ${l.found}${l.fix ? `: ${l.fix}` : ''}`) });
  return said.length > 0 && said.every((l) => l.level !== 'fail');
}

/** @param {Run} run @param {Seams} seams @param {import('../wizard.mjs').Ctx} ctx @returns {Promise<Applied>} */
async function connected(run, seams, ctx) {
  const { io, answers, lines } = run;
  const owners = ownersFor(run);
  if (answers.app === 'make' && !io.tty) {
    lines.push({ mark: MARK.bad, text: `a new App is confirmed in your browser, and this run has no terminal to lead you there; ${UNCHANGED}` });
    return { lines, status: 1, next: [{ what: 'make the App: answer make, in your own terminal', step: 'github-app' }] };
  }
  /** @type {Found | null} */
  const found = answers.app === 'make' ? await made(run, seams) : answers.app === 'connect' ? await brought(run) : had(run);
  if (!found) return { lines, status: 0 };
  await addedTo(run, found, seams);
  try {
    if (!works(run, found.lay(), owners)) {
      const again = answers.app === 'make' ? `; the App is made and its key is kept in ${named(io.home, found.place)}: mend what is said above, then ${ONLY} and answer kept` : '';
      lines.push({ mark: '', text: `${UNCHANGED}${again}` });
      return { lines, status: 1 };
    }
    found.keep();
  } finally {
    found.drop();
  }
  lines.push(...found.said.map((text) => ({ mark: MARK.ok, text })));
  const wrote = switchedOn(run, found.place, owners);
  lines.push({ mark: MARK.ok, text: `the trains act as ${found.app.slug}[bot] from now on:` }, ...wrote.map((text) => ({ mark: '', text })));
  if (owners && !ctx.steps.includes('machine-install')) lines.push({ mark: MARK.notMine, text: `who gives a go counts once ${PRODUCT_FILE} is on your main branch: \`${WIZARD} --only machine-install\` offers its commit` });
  lines.push({ mark: '', text: `to undo it: ${UNDO}` });
  return { lines, status: 0, reread: ['machine', 'machine-install'] };
}

/** What a run would do, said before it. @param {Run} run @returns {Line[]} */
function wouldDo({ f, answers }) {
  const how = {
    make: `would make an App for ${f.repo} with you, in your browser, and keep its key in a file of this machine that only you can read`,
    connect: `would read the App ${answers.clientId ?? '(no client ID given)'} with the key at ${answers.key ?? '(no path given)'}, and keep a copy only you can read`,
  }[String(answers.app)] ?? `would add ${f.repo} to the App ${heldBy(f, answers.app)?.slug} with you, in your browser: no new App and no new key`;
  const names = f.owners === 'nobody' ? `, and ${answers.RT_OWNERS ?? '(nobody given)'} as who gives a go into ${PRODUCT_FILE}` : '';
  return [{ mark: MARK.notMine, text: `${how}; then, only once every check of it passes, would write its place into ${ENV_FILE}${names}` }];
}

/** The facts read again where the deployment's step has corrected the repository since (#2988). @param {Facts} f @param {Io} io @param {{ ctx: import('../wizard.mjs').Ctx, seams: Seams }} o */
const factsNow = async (f, io, { ctx, seams }) => (repoOf(io)?.toLowerCase() === f.repo?.toLowerCase() ? f : detect(io, ctx, seams));

/** An App is taken only for the repository it was offered for. @param {Facts} f @param {Facts} now @param {unknown} answer */
function heldTo(f, now, answer) {
  const held = heldBy(f, answer);
  if (held && now !== f) throw new ConfigError(`${answer} was your answer for the App ${held.slug} and ${f.repo}, and the repository is ${now.repo}: answer again, ${ONLY} shows which Apps there are for it`);
}

/** @param {Facts} f @param {Record<string, unknown>} answers @param {Io} io @param {{ ctx: import('../wizard.mjs').Ctx, seams: Seams }} o @returns {Promise<Applied>} */
async function apply(f, answers, io, { ctx, seams }) {
  const one = (/** @type {string} */ mark, /** @type {string} */ text, status = 0) => ({ lines: [{ mark, text }], status });
  if (f.refused) return one(MARK.bad, f.refused, 1);
  if (!f.offered) return one(MARK.notMine, 'not offered: your repository is not on GitHub');
  if (!ON.includes(String(answers.app))) return one(f.connected ? MARK.ok : MARK.notMine, f.connected ? `the App ${f.connected} stays as it is; to undo it: ${UNDO}` : `no App: the trains use your own login; ${ONLY} offers one again`);
  /** @type {Line[]} */
  const lines = [];
  try {
    const now = await factsNow(f, io, { ctx, seams });
    if (!now.repo || !io.root) return one(MARK.bad, `your repository has no GitHub address, so no App can be put on it: git remote add origin ${hostFor(io).web('<owner>/<name>').repository}, ${AGAIN}`, 1);
    heldTo(f, now, answers.app);
    const run = { io, f: now, repo: now.repo, answers, lines };
    return io.dryRun ? { lines: wouldDo(run), status: 0 } : await connected(run, seams, ctx);
  } catch (error) {
    if (!(error instanceof ConfigError) && !(/** @type {any} */ (error).noToken)) throw error;
    return { lines: [...lines, { mark: MARK.bad, text: `${/** @type {Error} */ (error).message}; ${UNCHANGED}` }], status: 1 };
  }
}

/** @param {Seams} [seams] @returns {import('../wizard.mjs').Step} */
export const githubAppStep = (seams = {}) => ({
  id: 'github-app',
  title: "The trains' own account on GitHub, a GitHub App (optional): without it they use your login",
  detect: (io, ctx) => detect(io, ctx, seams),
  questions,
  settled,
  apply: (f, answers, io, ctx) => apply(f, answers, io, { ctx, seams }),
});

export const step = githubAppStep();
