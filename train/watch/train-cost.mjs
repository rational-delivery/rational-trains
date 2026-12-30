#!/usr/bin/env node
// node train-cost.mjs <train number> <output file>   read only: one train's session cost, live, rewritten every 3 s
// Every API request counted once, by its request id, as quality/sessions.mjs reduces and prices it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { isMain } from '../../lib/main.mjs';
import { conductorsDir, deploymentOf, readJson, stateDir } from '../../lib/files.mjs';
import { primaryCheckout } from '../../lib/settings.mjs';
import { productRoot } from '../../lib/system-root.mjs';

const MAIN = isMain(import.meta.url);
const [, , trainArg, outFile] = process.argv;
const N = Number(trainArg);
if (MAIN && (!Number.isInteger(N) || !outFile)) { console.error('usage: train-cost.mjs <train number> <output file>'); process.exit(64); }

/** @type {any} */
let S = null;
let unloaded = null;
try { S = await import('../../quality/sessions.mjs'); } catch (e) { unloaded = String(e?.message ?? e).split('\n')[0].slice(0, 120); }

const human = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}G` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const shortModel = (m) => String(m).replace(/^claude-/, '');

/** Train n's asked-for roles in the snapshot (snapshot.mjs rolesOf); null with none. */
export const askedOf = (snap, n) => (Array.isArray(snap?.status?.trains) ? snap.status.trains.find((t) => Number(t?.train) === n)?.roles ?? null : null);

/**
 * #1106: each role as its transcript reads it; before one, as the dispatcher's start asked for it, marked so.
 * @param {{ conductor: { models: string, effort: string | null }, car: { models: string, effort: string | null } }} seen
 * @param {{ conductor?: { model: string, effort: string }, developers?: { model: string, effort: string }, executor?: string | null } | null} asked
 */
export function rolesLine(seen, asked) {
  const by = asked?.executor && asked.executor !== 'claude' ? asked.executor : null;
  const said = (ask) => `${ask.model === 'CODEX_MODEL' ? "CODEX_MODEL, Codex's default" : shortModel(ask.model)}${ask.effort ? ` (${ask.effort})` : ''}`;
  const part = (label, read, ask) => {
    if (read.models) return `${label}: ${read.models}${read.effort ? ` (${read.effort})` : ''}`;
    return ask?.model ? `${label} asked for: ${said(ask)}` : null;
  };
  // A Codex developer leaves no transcript here: the subagents' are the conductor's Claude helpers' (#2600).
  const lanes = by ? [asked.developers?.model && `car asked for: ${by} ${said(asked.developers)}`, part('helpers', seen.car)] : [part('car', seen.car, asked?.developers)];
  return [part('conductor', seen.conductor, asked?.conductor), ...lanes].filter(Boolean).join(' · ');
}

const START = /^стартуй #(\d+)\b/;
const RECENT_MS = 4 * 864e5;

/** A user line's said text, '' for none; null for any other line. */
function saidOf(line) {
  if (!line.includes('"user"')) return null;
  let j; try { j = JSON.parse(line); } catch { return null; }
  if (j.type !== 'user') return null;
  const c = j.message?.content;
  return (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text ?? '').join('\n') : '').trim();
}

/** The train a transcript's first said message starts, 0 for none; null while it has said none yet (read again later). */
async function headOf(p) {
  const rl = readline.createInterface({ input: fs.createReadStream(p, { encoding: 'utf8', end: 200000 }), crlfDelay: Infinity });
  let seen = 0;
  try {
    for await (const line of rl) {
      if (++seen > 40) return 0;
      const text = saidOf(line);
      if (text) return Number(START.exec(text)?.[1] ?? 0);
    }
  } catch { return null; } finally { rl.close(); }
  return null;
}

const jsonlIn = (d) => S.entriesOf(d).map((e) => e.name).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(d, f));
const mtimeOf = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return null; } };

/** Claude Code's folder name for a working directory. @param {string} dir */
export const projectOf = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');

const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

/** #1376 C15: conductorPlace's two places, never another deployment's. @param {number} n @param {{ env?: NodeJS.ProcessEnv, home?: string, deployment?: string | null }} [o] */
export function conductorPlaces(n, { env = process.env, home = env.HOME || os.homedir(), deployment = deploymentOf(env) } = {}) {
  let checkout = null;
  try { checkout = env.DISPATCH_CHECKOUT || primaryCheckout(productRoot(env)); } catch { /* no primary checkout: the conductors' folder alone */ }
  return [...new Set([path.join(conductorsDir(home, deployment), String(n)), checkout].filter(Boolean).flatMap((d) => [d, real(d)]))];
}

function recentFiles(folders, now) {
  const files = [];
  for (const d of folders) {
    for (const p of jsonlIn(d)) {
      const m = mtimeOf(p);
      if (m != null && now - m < RECENT_MS) files.push({ p, m });
    }
  }
  return files;
}

/** #1376 C14: every one, a restarted conductor's too. */
async function conductorFiles(n, heads, { folders, now }) {
  const files = recentFiles(folders, now);
  for (const p of Object.keys(heads)) { const m = mtimeOf(p); if (m == null || now - m >= RECENT_MS) delete heads[p]; }
  const mine = [];
  for (const { p } of files) {
    if (heads[p] == null) { const h = await headOf(p); if (h != null) heads[p] = h; }
    if (heads[p] === n) mine.push(p);
  }
  return mine;
}

/** One train's reading, kept between ticks: each file's offset, each request's kept usage, the sums over them. */
const newTally = () => ({ files: /** @type {string[]} */ ([]), offsets: {}, requests: new Map(), tot: { req: 0, input: 0, w5: 0, w1: 0, read: 0, out: 0, think: 0, usd: 0, unpriced: 0 }, models: { conductor: new Map(), car: new Map() }, effort: { conductor: null, car: null } });

const TOKENS = ['input', 'w5', 'w1', 'read', 'out'];
const sum = (tot, e, sign) => {
  TOKENS.forEach((k, i) => (tot[k] += sign * e.t[i]));
  tot.think += sign * e.k;
  if (e.usd == null) tot.unpriced += sign;
  else tot.usd += sign * e.usd;
};

// Tracked per role, never merged: the conductor and a developer on one model would read as one ambiguous effort.
function eat(t, line, role) {
  const said = line.match(/"perTurnEffort":"([a-z]+)"/);
  if (said) t.effort[role] = said[1];
  if (!line.includes('"usage"')) return;
  let j; try { j = JSON.parse(line); } catch { return; }
  const got = S.usageEntry(j);
  if (!got) return;
  const e = { t: got.t, k: Number(j.message.usage.output_tokens_details?.thinking_tokens ?? 0), usd: S.entryPrice(got) };
  const kept = S.keepGreatest(t.requests, got.r, e, { role });
  if (!kept) return;
  if (kept.was) sum(t.tot, kept.was, -1);
  else {
    const models = t.models[kept.kept.role];
    const m = got.m ?? 'unknown';
    models.set(m, (models.get(m) ?? 0) + 1);
    t.tot.req += 1;
  }
  sum(t.tot, e, 1);
}

const CHUNK = 4 << 20;

/** Reads on from its offset to the last whole line, in chunks: a partial line waits for the next tick. Returns the bytes taken. */
function follow(t, p, role) {
  let size; try { size = fs.statSync(p).size; } catch { return 0; }
  let off = t.offsets[p] ?? 0;
  if (size < off) off = 0;
  const start = off;
  const fd = fs.openSync(p, 'r');
  try {
    for (let want = CHUNK; off < size;) {
      const buf = Buffer.alloc(Math.min(want, size - off));
      const got = fs.readSync(fd, buf, 0, buf.length, off);
      const nl = got > 0 ? buf.lastIndexOf(0x0a, got - 1) : -1;
      if (nl < 0) { if (got <= 0 || off + got >= size) break; want *= 2; continue; }
      for (const l of buf.toString('utf8', 0, nl).split('\n')) eat(t, l, role);
      off += nl + 1;
      want = CHUNK;
    }
  } finally { fs.closeSync(fd); }
  t.offsets[p] = off;
  return off - start;
}

/**
 * #1265: train n's session, its lanes' subagents with it, read on from the last tick. `cache` is `{ heads, trains }`.
 * `projects` is one folder of transcripts or several, every account's by default (#2863); unreadable accounts are its `why`, never one account's figure.
 * @returns {Promise<{ t: ReturnType<typeof newTally> | null, bytes: number, why: string | null }>}
 */
export async function readTrain(cache, n, { projects = null, env = process.env, now = Date.now(), places = conductorPlaces(n) } = {}) {
  if (!S) return { t: null, bytes: 0, why: `the transcript reader could not load (${unloaded})` };
  let roots;
  try { roots = [projects ?? S.transcriptRoots(env)].flat(); } catch (e) { return { t: null, bytes: 0, why: String(e?.message ?? e).split('\n')[0].slice(0, 200) }; }
  const t = (cache.trains[n] ??= newTally());
  const found = await conductorFiles(n, cache.heads, { folders: roots.flatMap((r) => places.map((d) => path.join(r, projectOf(d)))), now });
  t.files = [...new Set([...t.files.filter((p) => fs.existsSync(p)), ...found])];
  if (!t.files.length) return { t, bytes: 0, why: `no transcript of the last 4 days here starts train #${n}` };
  let bytes = 0;
  for (const file of S.onceEach(t.files)) bytes += follow(t, file, 'conductor');
  // Every path of a linked transcript: its lanes may lie beside one of them alone.
  const lanes = t.files.flatMap((file) => jsonlIn(path.join(file.replace(/\.jsonl$/, ''), 'subagents')));
  for (const file of S.onceEach(lanes)) bytes += follow(t, file, 'car');
  return { t, bytes, why: null };
}

const SPEND_V = 3;
// #1376 C16: each request's usd is priced when read, so other rates start the cache empty.
const RATES_DIGEST = S ? crypto.createHash('sha256').update(JSON.stringify(S.RATES)).digest('hex') : null;

/** A cache that cannot be read starts empty: its trains are read again from their start. */
export function loadSpend(file) {
  const c = readJson(file, null);
  const mine = c?.v === SPEND_V && c.rates === RATES_DIGEST ? c : null;
  const mapOf = (o) => new Map(Object.entries(o && typeof o === 'object' ? o : {}));
  const tally = (t) => ({ ...newTally(), ...t, files: Array.isArray(t?.files) ? t.files : [], requests: mapOf(t?.requests), models: { conductor: mapOf(t?.models?.conductor), car: mapOf(t?.models?.car) } });
  const trains = Object.fromEntries(Object.entries(mine?.trains && typeof mine.trains === 'object' ? mine.trains : {}).map(([n, t]) => [n, tally(t)]));
  return { heads: mine?.heads && typeof mine.heads === 'object' ? mine.heads : {}, trains };
}

/** Whole, by a rename; only the trains asked for this time are kept. */
export function saveSpend(file, cache, trains) {
  const kept = Object.fromEntries(trains.filter((n) => cache.trains[n]).map((n) => [n, { ...cache.trains[n], requests: Object.fromEntries(cache.trains[n].requests), models: { conductor: Object.fromEntries(cache.trains[n].models.conductor), car: Object.fromEntries(cache.trains[n].models.car) } }]));
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ v: SPEND_V, rates: RATES_DIGEST, heads: cache.heads, trains: kept }));
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(tmp, { force: true });
  }
}

function write(line) { try { fs.writeFileSync(outFile + '.tmp', line + '\n'); fs.renameSync(outFile + '.tmp', outFile); } catch { /* the viewer is gone */ } }

const fmtModels = (models) => [...models.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => shortModel(k)).join(', ');

function roles(t) {
  const seen = { conductor: { models: fmtModels(t?.models.conductor ?? new Map()), effort: t?.effort.conductor ?? null }, car: { models: fmtModels(t?.models.car ?? new Map()), effort: t?.effort.car ?? null } };
  let snap = null;
  try { snap = readJson(path.join(process.env.TRAIN_WATCH_STATE_DIR || stateDir(), 'snapshot.json'), null); } catch { /* a deployment name the loader refuses: no snapshot */ }
  return rolesLine(seen, askedOf(snap, N));
}

const live = { heads: {}, trains: {} };

async function tick() {
  const { t, why } = await readTrain(live, N);
  if (!t) { write(`cost: ${why}`); return; }
  if (!t.files.length) { const r = roles(t); write(`looking for train #${N}'s session…${r ? ` · ${r}` : ''}`); return; }
  const { tot } = t;
  const cost = `≈ $${tot.usd.toFixed(2)} at API list prices${tot.unpriced ? ` (+${tot.unpriced} unpriced)` : ''}`;
  const r = roles(t);
  write(`${tot.req} requests · in ${human(tot.input)} · cache write ${human(tot.w5 + tot.w1)} · cache read ${human(tot.read)} · out ${human(tot.out)}${tot.out ? ` (thinking ${Math.round((100 * tot.think) / tot.out)}%)` : ''} · ${cost}${r ? ` · ${r}` : ''}`);
}

while (MAIN) { try { await tick(); } catch (e) { write(`cost: ${String(e.message ?? e).slice(0, 60)}`); } await new Promise((r) => setTimeout(r, 3000)); }
