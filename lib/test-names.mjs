// @ts-check
// Made-up names put in the environment on import (both node --test lanes `--import` it), so no test reads a real
// rational-trains.env, gcloud or remote; the real RT_* names are kept in REAL_ENV for names-944.test.mjs.
// Of the system it imports env-names.mjs and system-root.mjs alone: a change to a file it reaches runs every lane test: rt#2609
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseEnvFile, readSwitch, TEST_CHECKOUT, TEST_REAL_HOME } from './env-names.mjs';
import { checkoutRoot } from './system-root.mjs';

/** The variables of config.mjs's KEYS, a copy lane-setup-2609.test.mjs holds equal. */
const VARIABLES = Object.freeze({
  project: 'RT_GCP_PROJECT',
  dataset: 'RT_DATASET',
  repoOwner: 'RT_REPO_OWNER',
  repoName: 'RT_REPO_NAME',
  boardNumber: 'RT_BOARD_NUMBER',
  supabaseDev: 'RT_SUPABASE_DEV',
  supabaseProd: 'RT_SUPABASE_PROD',
  systemName: 'RT_SYSTEM_NAME',
});

/** @type {Readonly<Record<keyof typeof VARIABLES, string>>} */
export const FAKE = Object.freeze({
  project: 'example-project',
  dataset: 'example_dataset',
  repoOwner: 'example-owner',
  repoName: 'example-repo',
  boardNumber: '2',
  supabaseDev: 'exampledevprojectref',
  supabaseProd: 'exampleprodprojectrf',
  systemName: 'Example Trains',
});

export const NAMES_ENV = Object.freeze(Object.fromEntries(Object.entries(VARIABLES).map(([key, variable]) => [variable, FAKE[/** @type {keyof typeof VARIABLES} */ (key)]])));

export const REPO = `${FAKE.repoOwner}/${FAKE.repoName}`;

export const REAL_ENV = Object.freeze(Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('RT_'))));

Object.assign(process.env, NAMES_ENV);
// The first deployment's stand-in board (#470: no pinned board), which train/board-id.mjs reads here, so no test's gh is asked for its id.
Object.assign(globalThis, { [Symbol.for('rational-trains.test-board')]: Object.freeze({ repoOwner: FAKE.repoOwner, boardNumber: Number(FAKE.boardNumber), id: 'PVT_kwDOexampleboard2' }) });
// The lanes' fixtures were written on the 0.5 line; a test of the line itself passes its own.
export const VERSION_LINE_ENV = Object.freeze({ RT_VERSION_LINE: '0.5' });
Object.assign(process.env, VERSION_LINE_ENV);
// Their release files and production are the fixture product's, whatever the checkout's own file says: rt#2208
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PRODUCT = path.resolve(HERE, '../ci/test/fixtures/product/rational-trains.product.conf');
// …and so are the facts this repository's own file sets to none, which its tests were written against as the first product's: rt#92
const PINNED_FACTS = ['RT_VERSION_FILE', 'RT_VERSION_MANIFEST', 'RT_NOTES_CHANGELOG', 'RT_NOTES_CLIENT', 'RT_NOTES_GENERATE', 'RT_NOTES_GENERATED', 'RT_PRODUCTION_URL', 'RT_PREVIEW_PROJECT',
  'RT_MIGRATIONS_DIR', 'RT_FUNCTIONS_DIR', 'RT_IMPORT_ROOTS'];
export const PRODUCT_FACTS_ENV = Object.freeze(fs.existsSync(FIXTURE_PRODUCT) ? Object.fromEntries(Object.entries(parseEnvFile(fs.readFileSync(FIXTURE_PRODUCT, 'utf8'), FIXTURE_PRODUCT)).filter(([name]) => PINNED_FACTS.includes(name))) : {});
Object.assign(process.env, PRODUCT_FACTS_ENV);
delete process.env.RT_DEPLOYMENT;
delete process.env.RT_INSTALL_ID;
// Its folders are the account's own Claude config, which a skill pointers prune would empty: #1457
delete process.env.RT_CLAUDE_ACCOUNTS;
// The checkout under test, kept by a child: its rational-trains.env names the primary's deployment, which no cloud run reads (#650).
process.env[TEST_CHECKOUT] ||= checkoutRoot(HERE) ?? '';
delete process.env.RUN_SURVEY;
delete process.env.RUN_SURVEY_MINUTES;
// The journal, leases, ledger and push are off in every test and child; a test of one passes its own env or stand-in.
process.env.RT_QUALITY_OFF = '1';
process.env.RT_LEASES_OFF = '1';
process.env.RT_LEDGER_OFF = '1';
// A test's hub fetches no release from the network: #2674
process.env.RT_RELEASE_FETCH = 'off';
// The health check's retry runs at once: a stub gh's unread signal waited a real 60 s in every update test (#1226).
process.env.RT_TEST_HEALTH_RETRY_MS = '0';
delete process.env.WATCHDOG_NOTIFY_CMD;

/** The stand-ins for the tools that reach an account, a service manager or the crontab (#2808), first on PATH in every test and child; ci/test/fixtures/stubs.mjs says how a test opts one back in. */
export const STUBS = path.resolve(HERE, '../ci/test/fixtures/bin');
const SERVICE_TOOLS = ['systemctl', 'systemd-run', 'loginctl', 'launchctl', 'crontab'];
export const STUB_TOOLS = Object.freeze(['gh', 'gcloud', 'bq', 'claude', 'codex', 'gemini', 'pnpm', ...SERVICE_TOOLS]);
if (fs.existsSync(STUBS) && !(process.env.PATH ?? '').split(path.delimiter).includes(STUBS)) {
  process.env.PATH = [STUBS, process.env.PATH].filter(Boolean).join(path.delimiter);
}
// A test file's process gets its own HOME under os.tmpdir(), removed at exit and inherited by its children, and no
// variable pointing a tool back into the person's; the settings loader reads no config there (TEST_REAL_HOME).
if (!readSwitch('TEST_REAL_HOME')) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-test-home-'));
  process.env.HOME = home;
  process.env[TEST_REAL_HOME] = home;
  for (const name of ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'CLOUDSDK_CONFIG', 'GH_CONFIG_DIR', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) delete process.env[name];
  const reached = path.join(home, '.rt-stub-reached');
  process.env.RT_STUB_REACHED = reached;
  process.once('exit', () => {
    if (fs.existsSync(reached)) {
      for (const call of fs.readFileSync(reached, 'utf8').split('\0')) {
        const tool = call.split(' ', 1)[0];
        if (SERVICE_TOOLS.includes(tool)) process.stderr.write(`reached the stand-in of ${tool}: ${call.replaceAll('\n', ' ')}\n`);
      }
    }
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {
      // a child still writing into it: the folder stays under os.tmpdir()
    }
  });
}
