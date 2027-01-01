#!/usr/bin/env node
// node rational-trains/ci/flag-context.mjs [--out <file>]: what the flag guard (flagOwnership.test.js) needs of this
// branch: its base and the base's registry at the merge base, the train, and the ticked "Flags removed/changed" lines.
// Worked out here because the cloud build has neither .git nor a GitHub token; a part that cannot be read carries `error`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readSwitch } from '../lib/env-names.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';

// The repository asked of config.mjs's command, never imported: the app's type check takes this file in from its flag
// tests, and config.mjs is a Node module it cannot type.
const CONFIG_CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/config.mjs');
let repoAnswer = null;
/** owner/name, or a throw carrying the config's one message. */
export function deploymentRepo() {
  repoAnswer ??= (() => {
    try {
      return { repo: execFileSync(process.execPath, [CONFIG_CLI, 'repo'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).trim() };
    } catch (error) {
      return { error: String(error?.stderr || error?.message || error).trim() };
    }
  })();
  if (repoAnswer.error) throw new Error(repoAnswer.error);
  return repoAnswer.repo;
}

// The app's registry asked of product.mjs's command, for CONFIG_CLI's reason; a product that names none stops here.
const PRODUCT_CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/product.mjs');
export const REGISTRY = (() => {
  try {
    return execFileSync(process.execPath, [PRODUCT_CLI, 'flagRegistry'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).trim();
  } catch (error) {
    throw new Error(String(error?.stderr || error?.message || error).trim());
  }
})();
export const CONTEXT_FILE = `${systemPrefix()}ci/flag-context.json`;
/** The fields a train may not change in another's flag; `removal` is a note, and free. */
export const GUARDED = ['default', 'owner', 'train'];
/** A flag's name in a Flags line: kebab case with at least one dash (the registry's are `launch-…`). */
const NAME = /[a-z][a-z0-9]*(?:-[a-z0-9]+)+/g;
const ROOT = productRoot();

/** The body without its HTML comments and carriage returns: a template's notes never approve anything. */
const visible = (body) =>
  String(body ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/\r/g, '');

const plain = (line) => line.replace(/\*\*|__|`/g, '');

export function sectionLines(body, title) {
  const lines = visible(body).split('\n');
  const at = lines.findIndex((l) => new RegExp(`^##\\s+${title}\\b`, 'i').test(l.trim()));
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l.trim()));
  return lines.slice(at + 1, end < 0 ? undefined : end);
}

/** The Flags lines of `lines`; names are read before the first "(", so the owner issue and a note never name a flag. */
export function flagLines(lines) {
  const out = { removed: [], changed: [], unticked: { removed: [], changed: [] } };
  for (const line of lines ?? []) {
    const m = plain(line).match(/^\s*[-*+]\s+\[([ xX])\]\s+Flags\s+(removed|changed)\s*:\s*(.*)$/i);
    if (!m) continue;
    const names = [...m[3].split('(')[0].matchAll(NAME)].map((n) => n[0]);
    const kind = m[2].toLowerCase();
    (m[1] === ' ' ? out.unticked[kind] : out[kind]).push(...names);
  }
  return out;
}

/** A train issue's approvals: the Flags lines of its "Before the start" section only. */
export const trainApprovals = (body) => flagLines(sectionLines(body, 'Before the start') ?? []);

export const prApprovals = (body) => flagLines(visible(body).split('\n'));

/** A train issue's `**Version:**` line's leading number ("0.5.2"), versions.mjs's versionToken; null without one. */
export function versionOf(body) {
  for (const line of visible(body).split('\n')) {
    const m = plain(line).match(/^\s*Version\s*:\s*v?(\d+(?:\.\d+)*)(?=$|[\s,;:)\]—–]|\.(?:\s|$))/i);
    if (m) return m[1];
  }
  return null;
}

export const trainVersionOfRef = (ref) => String(ref ?? '').match(/^(?:origin\/)?train\/(\d+(?:\.\d+)*)$/)?.[1] ?? null;

/**
 * The base to compare with: RT_FLAG_BASE; the PR's base; main for a train branch or main; else the candidate
 * (`[{ ref, ahead }]`, main first) this branch is fewest commits ahead of, main on a tie.
 */
export function chooseBase({ branch, prBase = null, override = null, candidates = [] }) {
  if (override) return { ref: override, from: 'RT_FLAG_BASE' };
  if (prBase) return { ref: `origin/${prBase.ref}`, from: `PR #${prBase.number}` };
  if (branch === 'main' || trainVersionOfRef(branch)) return { ref: 'origin/main', from: branch === 'main' ? 'main itself' : 'a train branch releases into main' };
  let best = null;
  for (const c of candidates) if (Number.isFinite(c.ahead) && (!best || c.ahead < best.ahead)) best = c;
  return best ? { ref: best.ref, from: `the nearest branch (${best.ahead} commits ahead of it)` } : null;
}

export const trainVersion = ({ branch, baseRef }) => trainVersionOfRef(branch) ?? trainVersionOfRef(baseRef);

export function guarded(flags) {
  const out = {};
  for (const [name, f] of Object.entries(flags ?? {})) {
    out[name] = {};
    for (const k of GUARDED) if (f?.[k] !== undefined) out[name][k] = f[k];
  }
  return out;
}

const shown = (v) => (v === undefined ? 'nothing' : JSON.stringify(v));

/**
 * What this branch did to the flags against its base, and what of it is not allowed: a removal or a change needs its
 * ticked Flags line, an addition carries its train. `approvals` null: not read, and `unread` lists what waits for them.
 */
export function compareFlags({ base, head, approvals = null, train = null, source = 'the train issue' }) {
  const b = guarded(base);
  const h = guarded(head);
  const removedOk = new Set([...(approvals?.removed ?? []), ...(approvals?.changed ?? [])]);
  const changedOk = new Set(approvals?.changed ?? []);
  const changes = [];
  for (const [name, was] of Object.entries(b)) {
    if (!(name in h)) {
      changes.push({ name, kind: 'removed', was, approved: approvals ? removedOk.has(name) : null });
      continue;
    }
    const fields = GUARDED.filter((k) => was[k] !== undefined && was[k] !== h[name][k]);
    if (fields.length) changes.push({ name, kind: 'changed', fields, was, now: h[name], approved: approvals ? changedOk.has(name) : null });
  }
  for (const [name, now] of Object.entries(h)) {
    if (name in b) continue;
    const wrongTrain = train != null && now.train !== `#${train}` && !changedOk.has(name);
    changes.push({ name, kind: 'added', now, approved: !wrongTrain });
  }
  const who = (was) => [was.owner && `owner ${was.owner}`, was.train && `train ${was.train}`].filter(Boolean).join(', ');
  const problems = [];
  const unread = [];
  for (const c of changes) {
    if (c.approved === null) unread.push(c.name);
    if (c.approved !== false) continue;
    if (c.kind === 'removed') problems.push(`${c.name} (${who(c.was) || 'no owner'}) was removed with no ticked "Flags removed: ${c.name} (${c.was.owner ?? '#…'})" line in ${source}`);
    else if (c.kind === 'changed') problems.push(`${c.name} (${who(c.was) || 'no owner'}): ${c.fields.map((k) => `${k} ${shown(c.was[k])} -> ${shown(c.now[k])}`).join(', ')}, with no ticked "Flags changed: ${c.name} (${c.was.owner ?? '#…'})" line in ${source}`);
    else problems.push(`${c.name} was added with train ${shown(c.now.train)}, in train #${train}: a flag records the train that added it (train: '#${train}')`);
  }
  return { changes, problems, unread };
}

/** @param {string} cmd @param {string[]} args @param {{ cwd?: string, input?: string, timeout?: number }} [options] */
const run = (cmd, args, { cwd = ROOT, input, timeout = 15_000 } = {}) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', input, timeout, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).trim();

export const gitIn = (cwd = ROOT) => (args) => run('git', args, { cwd });

// The code host asked in a Node of its own, for CONFIG_CLI's reason: one read, never waiting a rate limit out.
const HOSTS_URL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/code-host/hosts.mjs')).href;
const ASK = `
const [url, repo, name, args] = process.argv.slice(1);
try {
  const { portsAt, productHost, valueOf } = await import(url);
  const host = productHost();
  const gh = (a, input, o) => host.runner(a, input, { ...o, timeout: 20_000, waits: [] });
  const { tracker } = portsAt(host, repo, { gh });
  const reads = new Map([['ownPr', (branch) => ({ ok: true, value: host.ownPr(gh, branch, repo) })], ['issue', tracker.issue], ['issues', tracker.issues]]);
  process.stdout.write(JSON.stringify(valueOf(reads.get(name)(...JSON.parse(args)))));
} catch (error) {
  process.stderr.write(String(error?.stderr || error?.message || error));
  process.exitCode = 1;
}`;
/** The host's answer by its read's name, or a throw. @typedef {(name: 'ownPr' | 'issue' | 'issues', ...args: any[]) => any} Ask */
/** @returns {Ask} */
export const askIn = (cwd = ROOT) => (name, ...args) => JSON.parse(run(process.execPath, ['--input-type=module', '-e', ASK, HOSTS_URL, deploymentRepo(), name, JSON.stringify(args)], { cwd, timeout: 60_000 }));

const why = (error) => String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 200);

/** The registry's FLAGS from its source, run in a plain Node (it is data: no imports). */
export function flagsFromSource(source, { node = process.execPath } = {}) {
  const out = run(node, ['--input-type=module'], { input: `${source}\n;process.stdout.write(JSON.stringify(typeof FLAGS === 'undefined' ? null : FLAGS));` });
  const flags = JSON.parse(out);
  if (!flags || typeof flags !== 'object') throw new Error(`${REGISTRY} has no FLAGS object`);
  return flags;
}

/** The branch, the base and its registry, the train, and with `withApprovals` the approvals; `git` and `ask` throw on failure. */
export function collect({ cwd = ROOT, env = process.env, git = gitIn(cwd), ask = askIn(cwd), withApprovals = true, fetchMissing = false } = {}) {
  const ctx = { version: 1, computedAt: new Date().toISOString(), branch: null, head: null, base: null, train: null, pr: null, approvals: null };
  try {
    ctx.branch = env.RT_RUN_BRANCH || git(['branch', '--show-current']) || null;
    ctx.head = git(['rev-parse', 'HEAD']);
  } catch (error) {
    ctx.base = { error: `not a git checkout: ${why(error)}` };
    return ctx;
  }

  // A hotfix's ticked line is in its PR's body, so the PR is read with RT_FLAG_BASE too; no host or no PR, the rest works.
  let prError = null;
  if (ctx.branch) {
    try {
      const { number, base, state, body } = ask('ownPr', ctx.branch);
      ctx.pr = { number, base, state, body };
    } catch (error) {
      prError = why(error);
    }
  }

  try {
    const candidates = [];
    const override = readSwitch('FLAG_BASE', env) || null;
    if (!ctx.pr && !override) {
      const refs = git(['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/main', 'refs/remotes/origin/train/']).split('\n').filter(Boolean);
      refs.sort((a, b) => (a === 'origin/main' ? -1 : b === 'origin/main' ? 1 : a.localeCompare(b)));
      for (const ref of refs) candidates.push({ ref, ahead: Number(git(['rev-list', '--count', `${ref}..HEAD`])) });
    }
    const chosen = chooseBase({ branch: ctx.branch, prBase: ctx.pr && { ref: ctx.pr.base, number: ctx.pr.number }, override, candidates });
    if (!chosen) throw new Error(`no base to compare with: no PR${prError ? ` (${prError})` : ''}, and neither origin/main nor an origin/train/* branch here`);
    let tip;
    try {
      tip = git(['rev-parse', '--verify', `${chosen.ref}^{commit}`]);
    } catch (error) {
      const remote = chosen.ref.match(/^origin\/(.+)$/)?.[1];
      if (!fetchMissing || !remote) throw new Error(`${chosen.ref} is not here (git fetch origin ${remote ?? chosen.ref}): ${why(error)}`);
      git(['fetch', '--quiet', 'origin', remote]);
      tip = git(['rev-parse', '--verify', `${chosen.ref}^{commit}`]);
    }
    const mergeBase = git(['merge-base', 'HEAD', tip]);
    let flags = {};
    let registry = true;
    try {
      git(['cat-file', '-e', `${mergeBase}:${REGISTRY}`]);
    } catch {
      registry = false;
    }
    if (registry) flags = guarded(flagsFromSource(git(['show', `${mergeBase}:${REGISTRY}`])));
    ctx.base = { ref: chosen.ref, from: chosen.from, tip, mergeBase, registry, flags };
  } catch (error) {
    ctx.base = { error: why(error) };
  }

  const version = trainVersion({ branch: ctx.branch, baseRef: ctx.base?.ref });
  const train = readSwitch('TRAIN', env);
  if (train) ctx.train = { issue: Number(String(train).replace(/^#/, '')), version, from: 'RT_TRAIN' };
  else if (version) ctx.train = { issue: null, version, from: `train/${version}` };

  if (withApprovals) ctx.approvals = readApprovals(ctx, { ask });
  return ctx;
}

/** The context as it goes up: the PR's body stays here (only its Flags lines, in `approvals`, are needed). */
export const forUpload = (ctx) => ({ ...ctx, pr: ctx.pr && { number: ctx.pr.number, base: ctx.pr.base, state: ctx.pr.state } });

/** The approvals for `ctx`: the train issue's (found by its Version line when only the version is known), else the PR's. @param {any} ctx @param {{ ask: Ask }} o */
export function readApprovals(ctx, { ask }) {
  try {
    if (ctx.train) {
      let body;
      if (ctx.train.issue) {
        const issue = ask('issue', ctx.train.issue, ['body']);
        if (!issue) throw new Error(`there is no issue #${ctx.train.issue}`);
        body = issue.body;
        const said = versionOf(body);
        if (ctx.train.version && said && said !== ctx.train.version) throw new Error(`RT_TRAIN=#${ctx.train.issue} says Version ${said}, but this is train/${ctx.train.version}`);
      } else {
        const trains = ask('issues', { state: 'all', text: ctx.train.version }, ['number', 'body']).filter((i) => versionOf(i.body) === ctx.train.version);
        if (trains.length !== 1) throw new Error(trains.length ? `issues ${trains.map((t) => `#${t.number}`).join(', ')} all say Version ${ctx.train.version}: set RT_TRAIN` : `no issue says **Version:** ${ctx.train.version} (set RT_TRAIN)`);
        ctx.train.issue = trains[0].number;
        body = trains[0].body;
      }
      return { source: `train #${ctx.train.issue}`, ...trainApprovals(body) };
    }
    if (ctx.pr) return { source: `PR #${ctx.pr.number}`, ...prApprovals(ctx.pr.body) };
    return { source: null, error: 'outside a train, and no PR for this branch: the approval line goes in the PR body' };
  } catch (error) {
    return { source: ctx.train ? `train ${ctx.train.issue ? `#${ctx.train.issue}` : ctx.train.version}` : 'the PR', error: why(error) };
  }
}

export function summaryLine(ctx, headFlags) {
  if (ctx.base?.error) return `== flag context: NO BASE (${ctx.base.error}); the flag guard will fail in the cloud`;
  const r = compareFlags({ base: ctx.base.flags, head: headFlags, approvals: ctx.approvals?.error ? null : ctx.approvals, train: ctx.train?.issue ?? null, source: ctx.approvals?.source ?? 'the approvals' });
  const train = ctx.train ? `train #${ctx.train.issue ?? `? (${ctx.train.version})`}` : 'no train';
  const base = `${ctx.base.ref} (${ctx.base.from}) at ${ctx.base.mergeBase.slice(0, 8)}`;
  const what = r.problems.length ? `NOT ALLOWED: ${r.problems.join('; ')}` : r.changes.length ? r.changes.map((c) => `${c.name} ${c.kind}`).join(', ') : 'no flag removed or changed';
  const approvals = ctx.approvals?.error ? `; approvals unread: ${ctx.approvals.error}` : '';
  return `== flag context: ${base}, ${train}; ${what}${approvals}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--out');
  const out = at > 0 ? process.argv[at + 1] : null;
  const ctx = collect({ fetchMissing: true });
  let headFlags = {};
  try {
    headFlags = flagsFromSource(fs.readFileSync(path.join(ROOT, REGISTRY), 'utf8'));
  } catch {
    // The test reads the tree's registry itself; the line below is a preview.
  }
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(forUpload(ctx), null, 2)}\n`);
    console.log(summaryLine(ctx, headFlags));
  } else {
    console.log(JSON.stringify(forUpload(ctx), null, 2));
  }
}
