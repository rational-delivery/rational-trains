// @ts-check
// The hub's part of rt upgrade (#2675): what a person's run left waiting for a tick, a train or a release goes on once that has ended.
import { whatRuns } from '../../lib/files.mjs';
import { readUpgrade } from '../upgrade-record.mjs';
import { startUpgrade } from '../upgrade-start.mjs';
import { inHand } from './core/upgrade.mjs';
import { FIRST } from './hub-address.mjs';

/** A start that changed nothing in the record is tried again only this long after. */
const AGAIN_MS = 10 * 60_000;

/**
 * The hub's look: at most one run started, and none while one is live. A merge is its owner's, and what the hub's own run left waiting is a person's to
 * start again, so neither goes on here; nor does one that a session has in hand (#2678).
 * @param {{ home: string, bare: NodeJS.ProcessEnv, known: () => string[], log: (line: string) => void, now?: () => number,
 *   runs?: typeof whatRuns, start?: typeof startUpgrade }} o  bare: env with no setting in it; known: the ids of the deployments the schedule names
 */
export function resumer({ home, bare, known, log, now = Date.now, runs = whatRuns, start = startUpgrade }) {
  /** @type {Map<string, number>} */
  const tried = new Map();
  return async () => {
    const record = readUpgrade(home);
    if (!record || record.live) return;
    const left = Object.entries(record.deployments).filter(([, e]) => e.state === 'waiting' && e.waits?.for === 'run' && e.by === 'person' && !inHand(e));
    if (!left.length) return;
    const ids = known();
    const free = left.find(([id, e]) => ids.includes(id) && (tried.get(`${id} ${e.since}`) ?? 0) <= now() && !runs({ home, env: bare, deployment: id === FIRST ? null : id }).length);
    if (!free) return;
    const [id, e] = free;
    tried.set(`${id} ${e.since}`, now() + AGAIN_MS);
    log(`rt upgrade goes on with ${id}, which waited for ${e.waits?.what}`);
    await start({ home, env: bare, to: e.to, args: ['--deployment', id, '--from-hub'] });
  };
}
