// @ts-check
// #1265: what only the writer's machine knows: the usage windows, each running train's conductor pane and spend.
// Every reader is imported lazily and softly, so a fact that cannot be read is null with its reason, never the snapshot's failure.
import os from 'node:os';
import path from 'node:path';

/** @param {unknown} e */
const messageOf = (e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0].slice(0, 200);
/** @param {unknown} v @returns {string | null} */
const isoOf = (v) => {
  const ms = typeof v === 'number' ? v : typeof v === 'string' && v !== '?' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const round = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;

/** @template T @param {T} value */
const read = (value) => ({ value, why: /** @type {string | null} */ (null) });
/** @param {string} why */
const unread = (why) => ({ value: null, why });
/** @template T @param {() => Promise<{ value: T | null, why: string | null }>} reader @param {string} what @returns {Promise<{ value: T | null, why: string | null }>} */
const soft = async (reader, what) => {
  try {
    return await reader();
  } catch (error) {
    return unread(`${what} could not be read (${messageOf(error)})`);
  }
};

/** @param {any} w */
const windowOf = (w) => ({ left: typeof w?.left === 'number' && Number.isFinite(w.left) ? w.left : null, resets_at: isoOf(w?.resets_at), none: w?.none === true });

/** The gate's own cache (train/usage.mjs), never the endpoint: a snapshot asks no network for it. @param {NodeJS.ProcessEnv} env @param {Date} now */
async function windowsOf(env, now) {
  const [U, L] = await Promise.all([import('../usage.mjs'), import('../../lib/settings.mjs')]);
  if (L.claudeAccess(L.loadSettings({ env })) === L.API_KEY) return unread('an API key has no usage window');
  const account = U.pickAccount(U.accountsOf(env), { configDir: env.CLAUDE_CONFIG_DIR ?? null, env });
  const got = U.cacheStore(env).read(now.getTime(), U.cacheKey(account, env));
  if (!got) return unread(`no usage reading of account ${account.name} on this machine: the gate writes one when it runs`);
  return read({ account: account.name, read_at: isoOf(Number(got.c.read_at) * 1000), five_hour: windowOf(got.c.five_hour), seven_day: windowOf(got.c.seven_day) });
}

/** The reserves without the lanes, which the builder adds from `lane`, one lane's share by its executor. @param {NodeJS.ProcessEnv} env */
async function reservesOf(env) {
  const S = await import('../settings.mjs');
  const settings = S.settingsOf(env);
  const { reserve, weekly } = S.reservesOf(settings);
  return read({ five_hour: reserve.value, weekly: weekly.value, lane: S.laneShares(settings) });
}

/** A moment, never seconds: the snapshot is read up to minutes after it was written. @param {{ tmux: string, deployment: string | null, stateDir: string }} c @param {number} n @param {Date} now */
async function paneOf(c, n, now) {
  const [P, R] = await Promise.all([import('../conductor-pane.mjs'), import('../../lib/command-result.mjs')]);
  const alive = P.sessionAlive(c, R.runner, n);
  if (alive !== true) return unread(alive === false ? `no session train-${n} on this machine` : 'tmux could not be asked');
  const s = P.silenceOf(c, R.runner, n, now);
  if (s.why) return unread(s.why);
  return read({ active_at: new Date((Math.floor(now.getTime() / 1000) - s.seconds) * 1000).toISOString(), attached: s.attached });
}

/** @param {any} t train-cost.mjs's tally */
const spendOf = (t) => ({
  requests: t.tot.req,
  tokens: { input: t.tot.input, cache_write: t.tot.w5 + t.tot.w1, cache_read: t.tot.read, output: t.tot.out },
  usd: t.tot.unpriced ? null : round(t.tot.usd),
  unpriced: t.tot.unpriced,
});

/** One read of every train's transcripts on from the last tick's offsets (train-cost.mjs), kept in one cache file. @param {number[]} trains @param {{ file: string, projects: string, now: Date, env: NodeJS.ProcessEnv, deployment: string | null }} o */
async function spendsOf(trains, { file, projects, now, env, deployment }) {
  const C = await import('../watch/train-cost.mjs');
  const cache = C.loadSpend(file);
  /** @type {Map<number, { value: ReturnType<typeof spendOf> | null, why: string | null }>} */
  const out = new Map();
  for (const n of trains) {
    const { t, why } = await C.readTrain(cache, n, { projects, now: now.getTime(), places: C.conductorPlaces(n, { env, deployment }) });
    out.set(n, t?.files.length ? read(spendOf(t)) : unread(String(why)));
  }
  C.saveSpend(file, cache, trains);
  return read(out);
}

const STATES = ['on', 'missing', 'unknown'];
const textOr = (/** @type {unknown} */ v) => (typeof v === 'string' && v ? v : null);

/**
 * #2256: the remote-access fact the dispatcher's host adapter wrote into the lock, host-neutral; unknown is null with its reason.
 * @param {string} dir @param {number} n
 */
async function remoteOf(dir, n) {
  const F = await import('../../lib/files.mjs');
  const lock = /** @type {any} */ (F.readJson(F.trainLock(dir), null));
  if (Number(lock?.train) !== n) return unread(`no dispatcher's lock of #${n} here: a conductor started by hand says nothing of its remote access`);
  const r = lock.remote;
  if (!r || typeof r !== 'object') return unread(`#${n}'s lock carries no remote-access fact: a dispatcher older than #2256 started it`);
  const applicable = r.applicable === true;
  return read({ host: textOr(r.host), applicable, state: applicable && STATES.includes(r.state) ? r.state : applicable ? 'unknown' : 'unsupported', label: textOr(r.label), account: textOr(r.account), remedy: textOr(r.remedy), since: isoOf(r.since) });
}

/** @param {NodeJS.ProcessEnv} env @param {string | null} deployment */
const spendFile = async (env, deployment) => path.join((await import('../../lib/files.mjs')).cacheDir('quality', { env, deployment }), 'conductor-spend.json');

/**
 * Never throws. `trains` are the running ones whose conductor would run here.
 * `lockDir`: the dispatcher's state folder, where its lock is (#1857 C3), `dir` where it names none.
 * @param {{ trains?: number[], dir: string, lockDir?: string | null, deployment?: string | null, env?: NodeJS.ProcessEnv, now?: Date, projects?: string, cacheFile?: string }} o
 */
export async function localFacts({ trains = [], dir, lockDir = null, deployment = null, env = process.env, now = new Date(), projects = path.join(env.HOME || os.homedir(), '.claude', 'projects'), cacheFile }) {
  const windows = await soft(() => windowsOf(env, now), 'the usage windows');
  const reserves = await soft(() => reservesOf(env), 'the reserves');
  const c = { tmux: env.DISPATCH_TMUX || 'tmux', deployment, stateDir: dir };
  const spends = await soft(async () => spendsOf(trains, { file: cacheFile ?? (await spendFile(env, deployment)), projects, now, env, deployment }), 'the spend');
  const conductors = [];
  for (const n of trains) {
    const pane = await soft(() => paneOf(c, n, now), 'the pane');
    const spend = spends.value?.get(n) ?? unread(String(spends.why));
    const remote = await soft(() => remoteOf(lockDir || dir, n), 'the remote access');
    conductors.push({ train: n, active_at: pane.value?.active_at ?? null, attached: pane.value?.attached ?? null, active_why: pane.why, spend: spend.value, spend_why: spend.why, remote: remote.value, remote_why: remote.why });
  }
  return { windows: windows.value, windows_why: windows.why, reserves: reserves.value, reserves_why: reserves.why, conductors };
}

/**
 * The gate's count (#2597): each running lane's share by its train's executor, Claude's for one not recorded.
 * @param {Awaited<ReturnType<typeof localFacts>> | null | undefined} m @param {(string | null)[]} executors one per running lane
 */
export function machineOf(m, executors) {
  if (!m?.reserves) return m ? { ...m, reserves: null } : null;
  const { five_hour, weekly, lane } = m.reserves;
  return { ...m, reserves: { five_hour: executors.reduce((sum, executor) => sum + (lane[String(executor)] ?? lane.claude), five_hour), weekly, lanes: executors.length } };
}
