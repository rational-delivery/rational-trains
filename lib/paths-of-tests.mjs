// @ts-check
const TEST_DIR = /(?:^|\/)(?:tests?|spec|__tests__|e2e)\//;
const TEST_NAME = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[^/]+|[^/]+_test\.[^/]+|test_[^/]*\.[^/]+)$/;
const PROSE = /\.(?:md|markdown|mdx)$/i;

/** A test by its path alone, in any language: a test folder or a test's file name; prose never. @param {string} file */
export const isTestPath = (file) => !PROSE.test(file) && (TEST_DIR.test(file) || TEST_NAME.test(file));

const FIXTURE_DIR = /(?:^|\/)(?:fixtures?|__fixtures__|testdata|__snapshots__)\//;
// Data by its extension, never code: a test in any language runs, whatever its runner reads (PR #2413 S1, C1).
const DATA = /\.(?:jsonc?|json5|jsonl|ndjson|ya?ml|toml|ini|cfg|conf|env|csv|tsv|txt|log|xml|html?|css|svg|png|jpe?g|gif|webp|ico|pdf|snap|lock|bin|dat|gz|br|zst|zip|tar|base64|b64|golden)$/i;

/** A test path a runner takes alone: a test folder's or a test name's file that is not data, never anything under a fixtures folder (rt#2412). @param {string} file */
export const isRunnableTest = (file) => isTestPath(file) && !FIXTURE_DIR.test(file) && !DATA.test(file);
