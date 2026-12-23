#!/usr/bin/env node
// @ts-check
// node quality/published.mjs [--post]: each release of the public source the journal lacks, as one `published` event of its
// release PR at the release's own moment (#2607); without --post it only prints them.
// Exit 0, a release whose PR is not read one `!!` line; 1 the releases or the journal not read, or not written; 2 usage.
import { parseArgs } from 'node:util';

import { publishedReleases, releasePr } from '../lib/code-host/github/releases.mjs';
import { repoOf } from '../lib/config.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { FACTORY_REPO, PUBLIC_SOURCE } from '../lib/system-root.mjs';
import { ghText } from './gh.mjs';
import { gcloudToken, ofRepo, query } from './journal.mjs';
import { qualityOff, record } from './record.mjs';
import { eventRow } from './reviews.mjs';

const STAGE = 'published';
const recordedSql = () => `SELECT event_id FROM \`{{project}}.{{dataset}}.car_events_latest\` WHERE stage = '${STAGE}' AND ${ofRepo()}`;

/** @param {unknown} error */
const why = (error) => String(/** @type {any} */ (error)?.stderr || /** @type {any} */ (error)?.message || error).trim().split('\n')[0].slice(0, 200);

/** @typedef {(args: string[]) => string} Gh */
/** @typedef {NonNullable<ReturnType<typeof eventRow>>} Event */

/** A release PR's number is the factory's, so in any other repository's journal it would name another PR. @param {string} repo */
const notHere = (repo) => (repo.toLowerCase() === FACTORY_REPO.toLowerCase() ? null : `the releases of ${PUBLIC_SOURCE} are ${FACTORY_REPO}'s, and this journal is ${repo}'s`);

/** @param {{ version: string, at: string, url: string }} release @param {Gh} gh @returns {Event} */
function eventOf({ version, at, url }, gh) {
  const pr = releasePr(gh, FACTORY_REPO, version);
  if (!pr) throw new Error(`the commit of ${FACTORY_REPO}'s v${version} names no pull request`);
  const row = eventRow({ id: `${pr}:${STAGE}:${version}`, stage: STAGE, ts: at, pr, detail: `${version}: published on ${PUBLIC_SOURCE}`, link: url, source: STAGE });
  if (!row) throw new Error(`its moment reads ${JSON.stringify(at)}`);
  return row;
}

/**
 * The events of the public releases not in `recorded`; one that cannot be told is said and left out.
 * @param {Set<string>} recorded versions @param {Gh} gh @param {(line: string) => void} log @returns {Event[]}
 */
function missing(recorded, gh, log) {
  return publishedReleases(gh, PUBLIC_SOURCE).filter((r) => !recorded.has(r.version)).flatMap((release) => {
    try {
      return [eventOf(release, gh)];
    } catch (error) {
      log(`!! ${release.version} is published on ${PUBLIC_SOURCE} and not recorded: ${why(error)}`);
      return [];
    }
  });
}

/**
 * @param {{ post?: boolean, repo?: string, off?: boolean, gh?: Gh, queryImpl?: typeof query, recordImpl?: typeof record, token?: () => string, log?: (line: string) => void }} [o]
 * @returns {Promise<Event[]>} the events recorded, or without `post` to record
 */
export async function recordPublished({ post = false, repo = repoOf(), off = qualityOff(), gh = ghText, queryImpl = query, recordImpl = record, token = gcloudToken, log = console.log } = {}) {
  const reason = off ? 'the journal is off here' : notHere(repo);
  if (reason) {
    log(`== no publication recorded: ${reason}`);
    return [];
  }
  const held = await queryImpl(recordedSql(), { token: token(), from: 'write' });
  const rows = missing(new Set(held.map((r) => String(r.event_id).split(`:${STAGE}:`)[1])), gh, log);
  if (post && rows.length) {
    // The recorder's own version would join v_cars' rt_versions of an old release, whose ride it had no part in.
    const done = await recordImpl({ car_events: rows }, { version: null, provenance: null });
    if (!done.ok) throw new Error(`the journal was not written: ${done.error}`);
  }
  for (const row of rows) log(`== ${post ? 'recorded' : 'would record'} PR #${row.pr}, ${row.detail} at ${row.ts}`);
  if (!rows.length) log(`== no publication to record from ${PUBLIC_SOURCE}`);
  return rows;
}

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv) {
  let post;
  try {
    ({ post } = parseArgs({ args: argv, options: { post: { type: 'boolean', default: false } } }).values);
  } catch (error) {
    console.error(`published: ${why(error)}\nnode quality/published.mjs [--post]`);
    return 2;
  }
  try {
    await recordPublished({ post });
    return 0;
  } catch (error) {
    console.error(`!! published: ${why(error)}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
